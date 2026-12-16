import {
  GLOBAL_PROJECT_KEY,
  type ObservationRecord,
  type PiMemorySearchRequest,
  type PiMemorySearchResult,
  type PiMemoryTimelineResult
} from '../../../shared/pi-memory-types'
import { observationToIndexItem, type SqliteMemoryStore } from './sqlite-store'

const RRF_K = 60
const W_FTS = 0.55
const W_IMP = 0.18
const W_REC = 0.12
const W_PIN = 0.1
const W_FILE = 0.15
const RECENCY_LAMBDA = 0.03

interface ParsedQueryTokens {
  trigramTerms: string[]
  unicodeTerms: string[]
  likeTerms: string[]
}

function escapeFtsPhrase(term: string): string {
  return `"${term.replace(/"/g, '""')}"`
}

export function parseSearchQuery(rawQuery: string): ParsedQueryTokens {
  const clean = rawQuery.trim()
  if (!clean) {
    return { trigramTerms: [], unicodeTerms: [], likeTerms: [] }
  }

  const trigramSet = new Set<string>()
  const unicodeSet = new Set<string>()
  const likeSet = new Set<string>()

  // 1. CJK sequences
  const cjkMatches = clean.match(/[\u4e00-\u9fff\u3400-\u4dbf]+/g) ?? []
  for (const seq of cjkMatches) {
    if (seq.length >= 3) {
      trigramSet.add(seq)
      // Also add 2-char edge n-grams to LIKE only if needed? No, trigram handles >=3 natively.
      // But if user enters a long phrase like "双向隔离架构方案", also split into 3-char windows if long
      if (seq.length > 6) {
        for (let i = 0; i <= seq.length - 3; i += 2) {
          trigramSet.add(seq.slice(i, i + 3))
        }
      }
    } else if (seq.length >= 1) {
      // 1-2 char Chinese terms cannot match FTS5 trigram -> LIKE fallback
      likeSet.add(seq)
    }
  }

  // 2. Latin / numeric / code identifiers / filenames
  const asciiMatches = clean.match(/[A-Za-z0-9_.\-/]+/g) ?? []
  for (const rawTok of asciiMatches) {
    const tok = rawTok.replace(/^[.\-/]+|[.\-/]+$/g, '')
    if (!tok) continue
    if (tok.length >= 3) {
      trigramSet.add(tok)
    } else {
      likeSet.add(tok)
    }

    // Add whole token and sub-parts for unicode61
    const parts = tok
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .split(/[_\-./\\]+/)
      .map((p) => p.trim())
      .filter((p) => p.length >= 2)

    if (parts.length > 0) {
      for (const p of parts) {
        unicodeSet.add(p)
      }
    } else if (tok.length >= 2) {
      unicodeSet.add(tok)
    }

    // Keep exact token as unicode term if alphanumeric
    if (/^[A-Za-z0-9]+$/.test(tok) && tok.length >= 2) {
      unicodeSet.add(tok)
    }
  }

  // If the full query is short and nothing landed in any bucket, fall back to LIKE
  if (trigramSet.size === 0 && unicodeSet.size === 0 && likeSet.size === 0) {
    likeSet.add(clean)
  }

  return {
    trigramTerms: Array.from(trigramSet).slice(0, 12),
    unicodeTerms: Array.from(unicodeSet).slice(0, 16),
    likeTerms: Array.from(likeSet).slice(0, 10)
  }
}

function matchesFileFilter(obs: ObservationRecord, fileFilter: string): boolean {
  const needle = fileFilter.trim().toLowerCase().replace(/\\/g, '/')
  if (!needle) return true
  const allFiles = [...obs.filesModified, ...obs.filesRead]
  return allFiles.some((f) => f.toLowerCase().replace(/\\/g, '/').includes(needle))
}

function matchesQueryInFiles(obs: ObservationRecord, rawQuery: string): boolean {
  const needle = rawQuery.trim().toLowerCase().replace(/\\/g, '/')
  if (!needle) return false
  const allFiles = [...obs.filesModified, ...obs.filesRead]
  if (allFiles.length === 0) return false
  const tokens = needle.split(/\s+/).filter((t) => t.length >= 2)
  return allFiles.some((f) => {
    const norm = f.toLowerCase().replace(/\\/g, '/')
    return tokens.some((t) => norm.includes(t))
  })
}

export class HybridRetriever {
  constructor(private readonly store: SqliteMemoryStore) {}

  search(
    req: PiMemorySearchRequest & { projectKey: string }
  ): PiMemorySearchResult {
    const projectKey = req.projectKey
    const scope = req.scope ?? 'all'
    const limit = Math.max(1, Math.min(req.limit ?? 20, 50))
    const query = (req.query ?? '').trim()
    const fileFilter = (req.file ?? '').trim()

    // Empty query: return recent / pinned filtered observations directly
    if (!query) {
      let rows = this.store.listObservations({
        projectKey,
        scope,
        type: req.type,
        limit: 200
      })
      if (fileFilter) {
        rows = rows.filter((obs) => matchesFileFilter(obs, fileFilter))
      }
      if (req.dateFrom) {
        rows = rows.filter((obs) => obs.createdAt >= req.dateFrom!)
      }
      const total = rows.length
      return {
        projectKey,
        items: rows.slice(0, limit).map((obs) => observationToIndexItem(obs)),
        total
      }
    }

    const parsed = parseSearchQuery(query)
    const rrfScores = new Map<number, number>()

    const addRankedIds = (ids: number[], weight = 1) => {
      for (let i = 0; i < ids.length; i++) {
        const id = ids[i]
        const contrib = weight / (RRF_K + i + 1)
        rrfScores.set(id, (rrfScores.get(id) ?? 0) + contrib)
      }
    }

    // Track 1: FTS5 trigram (>= 3 char CJK substrings & code substrings)
    if (parsed.trigramTerms.length > 0) {
      const expr = parsed.trigramTerms.map(escapeFtsPhrase).join(' OR ')
      const hits = this.store.searchFtsTrigram(expr, 80)
      addRankedIds(
        hits.map((h) => h.id),
        1.0
      )
    }

    // Track 2: FTS5 unicode61 (English words, camelCase parts, filenames)
    if (parsed.unicodeTerms.length > 0) {
      const expr = parsed.unicodeTerms
        .map((t) => `${escapeFtsPhrase(t)}*`)
        .join(' OR ')
      const hits = this.store.searchFtsUnicode(expr, 80)
      addRankedIds(
        hits.map((h) => h.id),
        1.0
      )
    }

    // Track 3: Short Chinese (1-2 chars) / fallback LIKE search
    if (parsed.likeTerms.length > 0 || rrfScores.size === 0) {
      const fallbackTerms =
        parsed.likeTerms.length > 0 ? parsed.likeTerms : [query]
      const likeIds = this.store.searchLikeFallback(
        fallbackTerms,
        projectKey,
        scope,
        80
      )
      addRankedIds(likeIds, 0.9)
    }

    if (rrfScores.size === 0) {
      return { projectKey, items: [], total: 0 }
    }

    const candidateIds = Array.from(rrfScores.keys())
    const candidates = this.store.getObservationsByIds(candidateIds)

    // Strict project/scope/type/file/date filtering
    const filtered = candidates.filter((obs) => {
      if (obs.archived) return false
      if (scope === 'global') {
        if (obs.scope !== 'global') return false
      } else if (scope === 'project') {
        if (obs.scope !== 'project' || obs.projectKey !== projectKey) return false
      } else {
        const inProject = obs.scope === 'project' && obs.projectKey === projectKey
        const isGlobal = obs.scope === 'global'
        if (!inProject && !isGlobal) return false
      }
      if (req.type && obs.type !== req.type) return false
      if (fileFilter && !matchesFileFilter(obs, fileFilter)) return false
      if (req.dateFrom && obs.createdAt < req.dateFrom) return false
      return true
    })

    if (filtered.length === 0) {
      return { projectKey, items: [], total: 0 }
    }

    // Normalize RRF into [0, 1] and compute hybrid fusion score
    let maxRrf = 0
    for (const obs of filtered) {
      const s = rrfScores.get(obs.id) ?? 0
      if (s > maxRrf) maxRrf = s
    }
    const now = Date.now()
    const scored = filtered.map((obs) => {
      const rrfNorm = maxRrf > 0 ? (rrfScores.get(obs.id) ?? 0) / maxRrf : 0
      const ageDays = Math.max(0, (now - obs.updatedAt) / (1000 * 60 * 60 * 24))
      const recency = Math.exp(-RECENCY_LAMBDA * ageDays)
      const fileMatch =
        (fileFilter ? matchesFileFilter(obs, fileFilter) : false) ||
        matchesQueryInFiles(obs, query)

      const score =
        W_FTS * rrfNorm +
        W_IMP * (obs.importance / 5) +
        W_REC * recency +
        W_PIN * (obs.pinned ? 1 : 0) +
        W_FILE * (fileMatch ? 1 : 0)

      return { obs, score }
    })

    scored.sort((a, b) => b.score - a.score || b.obs.updatedAt - a.obs.updatedAt)

    return {
      projectKey,
      items: scored
        .slice(0, limit)
        .map(({ obs, score }) =>
          observationToIndexItem(obs, Number(score.toFixed(4)))
        ),
      total: scored.length
    }
  }

  timeline(
    anchorId: number,
    projectKey: string,
    depthBefore = 3,
    depthAfter = 3
  ): PiMemoryTimelineResult | null {
    const raw = this.store.getTimelineAround(anchorId, depthBefore, depthAfter)
    if (!raw) return null

    // Enforce project isolation: anchor must belong to current project or global
    const allowed =
      raw.anchor.scope === 'global' ||
      raw.anchor.projectKey === GLOBAL_PROJECT_KEY ||
      raw.anchor.projectKey === projectKey
    if (!allowed) return null

    const sessionSummary = raw.anchor.sessionId
      ? (this.store.getSessionSummary(raw.anchor.sessionId) ?? undefined)
      : undefined

    return {
      anchor: raw.anchor,
      before: raw.before.map((o) => observationToIndexItem(o)),
      after: raw.after.map((o) => observationToIndexItem(o)),
      sessionSummary
    }
  }

  getObservations(ids: number[], projectKey: string): ObservationRecord[] {
    const capped = ids.slice(0, 10)
    const rows = this.store.getObservationsByIds(capped)
    const allowed = rows.filter(
      (obs) =>
        obs.scope === 'global' ||
        obs.projectKey === GLOBAL_PROJECT_KEY ||
        obs.projectKey === projectKey
    )
    if (allowed.length > 0) {
      this.store.incrementHitCounts(allowed.map((o) => o.id))
    }
    return allowed
  }
}
