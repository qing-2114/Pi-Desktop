import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  GLOBAL_PROJECT_KEY,
  type MemoryScope,
  type MemorySource,
  type ObservationIndexItem,
  type ObservationRecord,
  type ObservationType,
  type PendingJobRecord,
  type PendingJobType,
  type SessionSummaryRecord
} from '../../../shared/pi-memory-types'
import { estimateTokens } from './guard'

interface RawObservationRow {
  id: number
  project_key: string
  project_path: string | null
  session_id: string | null
  source: string
  scope: string
  type: string
  title: string
  subtitle: string
  facts_json: string
  narrative: string
  concepts_json: string
  files_read_json: string
  files_modified_json: string
  importance: number
  pinned: number
  archived: number
  hit_count: number
  token_estimate: number
  created_at: number
  updated_at: number
}

interface RawSessionSummaryRow {
  id: number
  project_key: string
  session_id: string
  session_title: string
  request: string
  investigated: string
  learned: string
  completed: string
  next_steps: string
  observation_count: number
  created_at: number
  updated_at: number
}

interface RawPendingJobRow {
  id: number
  job_type: string
  project_key: string
  project_path: string | null
  session_id: string
  source: string
  payload_json: string
  status: string
  attempts: number
  last_error: string | null
  created_at: number
  updated_at: number
}

export interface InsertObservationParams {
  projectKey: string
  projectPath?: string
  sessionId?: string
  source: MemorySource
  scope: MemoryScope
  type: ObservationType
  title: string
  subtitle?: string
  facts?: string[]
  narrative?: string
  concepts?: string[]
  filesRead?: string[]
  filesModified?: string[]
  importance?: 1 | 2 | 3 | 4 | 5
  pinned?: boolean
}

export interface UpdateObservationParams {
  projectKey?: string
  scope?: MemoryScope
  type?: ObservationType
  title?: string
  subtitle?: string
  facts?: string[]
  narrative?: string
  concepts?: string[]
  filesRead?: string[]
  filesModified?: string[]
  importance?: 1 | 2 | 3 | 4 | 5
  pinned?: boolean
  archived?: boolean
  incrementHitCount?: boolean
}

export interface ListObservationsOptions {
  projectKey?: string
  scope?: 'project' | 'global' | 'all'
  type?: ObservationType
  pinnedOnly?: boolean
  includeArchived?: boolean
  limit?: number
  offset?: number
}

export interface FtsMatchRow {
  id: number
  rank: number
}

function safeParseStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed.filter((x): x is string => typeof x === 'string')
    }
  } catch {
    // ignore malformed json
  }
  return []
}

function clampImportance(v: unknown): 1 | 2 | 3 | 4 | 5 {
  const n = Math.round(Number(v))
  if (n <= 1) return 1
  if (n === 2) return 2
  if (n === 3) return 3
  if (n === 4) return 4
  if (n >= 5) return 5
  return 3
}

function rowToObservation(row: RawObservationRow): ObservationRecord {
  return {
    id: Number(row.id),
    projectKey: row.project_key,
    projectPath: row.project_path ?? undefined,
    sessionId: row.session_id ?? undefined,
    source: (row.source as MemorySource) || 'desktop',
    scope: row.scope === 'global' ? 'global' : 'project',
    type: (row.type as ObservationType) || 'discovery',
    title: row.title,
    subtitle: row.subtitle ?? '',
    facts: safeParseStringArray(row.facts_json),
    narrative: row.narrative ?? '',
    concepts: safeParseStringArray(row.concepts_json),
    filesRead: safeParseStringArray(row.files_read_json),
    filesModified: safeParseStringArray(row.files_modified_json),
    importance: clampImportance(row.importance),
    pinned: Boolean(row.pinned),
    archived: Boolean(row.archived),
    hitCount: Number(row.hit_count ?? 0),
    tokenEstimate: Number(row.token_estimate ?? 0),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at)
  }
}

export function observationToIndexItem(
  obs: ObservationRecord,
  score?: number
): ObservationIndexItem {
  return {
    id: obs.id,
    projectKey: obs.projectKey,
    scope: obs.scope,
    type: obs.type,
    title: obs.title,
    subtitle: obs.subtitle,
    filesModified: obs.filesModified,
    importance: obs.importance,
    pinned: obs.pinned,
    hitCount: obs.hitCount,
    tokenEstimate: obs.tokenEstimate,
    createdAt: obs.createdAt,
    updatedAt: obs.updatedAt,
    score
  }
}

function rowToSummary(row: RawSessionSummaryRow): SessionSummaryRecord {
  return {
    id: Number(row.id),
    projectKey: row.project_key,
    sessionId: row.session_id,
    sessionTitle: row.session_title ?? '',
    request: row.request ?? '',
    investigated: row.investigated ?? '',
    learned: row.learned ?? '',
    completed: row.completed ?? '',
    nextSteps: row.next_steps ?? '',
    observationCount: Number(row.observation_count ?? 0),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at)
  }
}

function rowToPendingJob(row: RawPendingJobRow): PendingJobRecord {
  return {
    id: Number(row.id),
    jobType: row.job_type as PendingJobType,
    projectKey: row.project_key,
    projectPath: row.project_path ?? undefined,
    sessionId: row.session_id,
    source: row.source,
    payloadJson: row.payload_json,
    status: row.status as PendingJobRecord['status'],
    attempts: Number(row.attempts ?? 0),
    lastError: row.last_error ?? undefined,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at)
  }
}

function computeObservationTokens(obs: {
  title: string
  subtitle: string
  facts: string[]
  narrative: string
  concepts: string[]
  filesRead: string[]
  filesModified: string[]
}): number {
  const combined = [
    obs.title,
    obs.subtitle,
    obs.facts.join('\n'),
    obs.narrative,
    obs.concepts.join(' '),
    obs.filesRead.join(' '),
    obs.filesModified.join(' ')
  ].join('\n')
  return estimateTokens(combined)
}

function splitCamelAndSnake(text: string): string {
  // Help unicode61 match both full identifiers (WorkerPluginHost) and subwords (Worker Plugin Host)
  const extra = text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-./\\:]+/g, ' ')
  return `${text} ${extra}`
}

export class SqliteMemoryStore {
  private db: DatabaseSync
  private closed = false
  public readonly dbPath: string

  constructor(dbPathOrDir: string, options?: { isFilePath?: boolean }) {
    if (dbPathOrDir === ':memory:') {
      this.dbPath = ':memory:'
    } else if (options?.isFilePath) {
      this.dbPath = dbPathOrDir
      mkdirSync(dirname(this.dbPath), { recursive: true })
    } else {
      mkdirSync(dbPathOrDir, { recursive: true })
      this.dbPath = join(dbPathOrDir, 'memory.db')
    }

    this.db = new DatabaseSync(this.dbPath)
    this.initPragmas()
    this.migrate()
  }

  private initPragmas(): void {
    this.db.exec('PRAGMA journal_mode = WAL;')
    this.db.exec('PRAGMA synchronous = NORMAL;')
    this.db.exec('PRAGMA busy_timeout = 3000;')
    this.db.exec('PRAGMA foreign_keys = ON;')
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at INTEGER NOT NULL
      );
    `)

    const currentRow = this.db
      .prepare('SELECT MAX(version) as v FROM schema_migrations')
      .get() as { v: number | null } | undefined
    const currentVersion = Number(currentRow?.v ?? 0)

    if (currentVersion < 1) {
      this.runInTransaction(() => {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS observations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            project_key TEXT NOT NULL,
            project_path TEXT,
            session_id TEXT,
            source TEXT NOT NULL DEFAULT 'desktop',
            scope TEXT NOT NULL DEFAULT 'project',
            type TEXT NOT NULL,
            title TEXT NOT NULL,
            subtitle TEXT NOT NULL DEFAULT '',
            facts_json TEXT NOT NULL DEFAULT '[]',
            narrative TEXT NOT NULL DEFAULT '',
            concepts_json TEXT NOT NULL DEFAULT '[]',
            files_read_json TEXT NOT NULL DEFAULT '[]',
            files_modified_json TEXT NOT NULL DEFAULT '[]',
            importance INTEGER NOT NULL DEFAULT 3,
            pinned INTEGER NOT NULL DEFAULT 0,
            archived INTEGER NOT NULL DEFAULT 0,
            hit_count INTEGER NOT NULL DEFAULT 0,
            token_estimate INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );

          CREATE INDEX IF NOT EXISTS idx_obs_project_time
            ON observations (project_key, archived, created_at DESC);
          CREATE INDEX IF NOT EXISTS idx_obs_scope_pinned
            ON observations (scope, project_key, pinned DESC, importance DESC, updated_at DESC);
          CREATE INDEX IF NOT EXISTS idx_obs_session
            ON observations (session_id, created_at ASC);

          CREATE TABLE IF NOT EXISTS session_summaries (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            project_key TEXT NOT NULL,
            session_id TEXT NOT NULL UNIQUE,
            session_title TEXT NOT NULL DEFAULT '',
            request TEXT NOT NULL DEFAULT '',
            investigated TEXT NOT NULL DEFAULT '',
            learned TEXT NOT NULL DEFAULT '',
            completed TEXT NOT NULL DEFAULT '',
            next_steps TEXT NOT NULL DEFAULT '',
            observation_count INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );

          CREATE INDEX IF NOT EXISTS idx_sum_project_time
            ON session_summaries (project_key, updated_at DESC);

          CREATE TABLE IF NOT EXISTS pending_jobs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            job_type TEXT NOT NULL,
            project_key TEXT NOT NULL,
            project_path TEXT,
            session_id TEXT NOT NULL,
            source TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending',
            attempts INTEGER NOT NULL DEFAULT 0,
            last_error TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );

          CREATE INDEX IF NOT EXISTS idx_jobs_status
            ON pending_jobs (status, created_at ASC);

          CREATE VIRTUAL TABLE IF NOT EXISTS observations_fts_trigram USING fts5(
            title,
            subtitle,
            facts,
            narrative,
            concepts,
            files,
            content='',
            contentless_delete=1,
            tokenize='trigram'
          );

          CREATE VIRTUAL TABLE IF NOT EXISTS observations_fts_unicode USING fts5(
            title,
            subtitle,
            facts,
            narrative,
            concepts,
            files,
            content='',
            contentless_delete=1,
            tokenize='unicode61 remove_diacritics 2'
          );

          CREATE TABLE IF NOT EXISTS observation_vectors (
            observation_id INTEGER PRIMARY KEY REFERENCES observations(id) ON DELETE CASCADE,
            model TEXT NOT NULL,
            dim INTEGER NOT NULL,
            vector BLOB NOT NULL,
            updated_at INTEGER NOT NULL
          );
        `)

        this.db
          .prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
          .run(1, Date.now())
      })
    }
  }

  private runInTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const res = fn()
      this.db.exec('COMMIT')
      return res
    } catch (err) {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        // ignore rollback error
      }
      throw err
    }
  }

  private insertFtsRow(obs: ObservationRecord): void {
    const factsText = obs.facts.join('\n')
    const conceptsText = obs.concepts.join(' ')
    const filesText = [...obs.filesModified, ...obs.filesRead].join(' ')

    this.db
      .prepare(
        `INSERT INTO observations_fts_trigram
          (rowid, title, subtitle, facts, narrative, concepts, files)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        obs.id,
        obs.title,
        obs.subtitle,
        factsText,
        obs.narrative,
        conceptsText,
        filesText
      )

    this.db
      .prepare(
        `INSERT INTO observations_fts_unicode
          (rowid, title, subtitle, facts, narrative, concepts, files)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        obs.id,
        splitCamelAndSnake(obs.title),
        splitCamelAndSnake(obs.subtitle),
        splitCamelAndSnake(factsText),
        splitCamelAndSnake(obs.narrative),
        splitCamelAndSnake(conceptsText),
        splitCamelAndSnake(filesText)
      )
  }

  private deleteFtsRow(id: number): void {
    this.db.prepare('DELETE FROM observations_fts_trigram WHERE rowid = ?').run(id)
    this.db.prepare('DELETE FROM observations_fts_unicode WHERE rowid = ?').run(id)
  }

  // ============================================================================
  // Observations CRUD
  // ============================================================================

  insertObservation(
    params: InsertObservationParams,
    maxPerProject = 2000
  ): ObservationRecord {
    const now = Date.now()
    const scope: MemoryScope = params.scope === 'global' ? 'global' : 'project'
    const projectKey = scope === 'global' ? GLOBAL_PROJECT_KEY : params.projectKey
    const facts = params.facts ?? []
    const concepts = params.concepts ?? []
    const filesRead = params.filesRead ?? []
    const filesModified = params.filesModified ?? []
    const subtitle = params.subtitle ?? ''
    const narrative = params.narrative ?? ''
    const importance = clampImportance(params.importance ?? 3)
    const tokenEstimate = computeObservationTokens({
      title: params.title,
      subtitle,
      facts,
      narrative,
      concepts,
      filesRead,
      filesModified
    })

    const created = this.runInTransaction(() => {
      const info = this.db
        .prepare(
          `INSERT INTO observations (
            project_key, project_path, session_id, source, scope, type,
            title, subtitle, facts_json, narrative, concepts_json,
            files_read_json, files_modified_json, importance, pinned,
            archived, hit_count, token_estimate, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)`
        )
        .run(
          projectKey,
          params.projectPath ?? null,
          params.sessionId ?? null,
          params.source,
          scope,
          params.type,
          params.title,
          subtitle,
          JSON.stringify(facts),
          narrative,
          JSON.stringify(concepts),
          JSON.stringify(filesRead),
          JSON.stringify(filesModified),
          importance,
          params.pinned ? 1 : 0,
          tokenEstimate,
          now,
          now
        )

      const id = Number(info.lastInsertRowid)
      const record: ObservationRecord = {
        id,
        projectKey,
        projectPath: params.projectPath,
        sessionId: params.sessionId,
        source: params.source,
        scope,
        type: params.type,
        title: params.title,
        subtitle,
        facts,
        narrative,
        concepts,
        filesRead,
        filesModified,
        importance,
        pinned: Boolean(params.pinned),
        archived: false,
        hitCount: 0,
        tokenEstimate,
        createdAt: now,
        updatedAt: now
      }
      this.insertFtsRow(record)

      if (scope === 'project' && maxPerProject > 0) {
        this.pruneColdObservationsInTx(projectKey, maxPerProject)
      }

      return record
    })

    return created
  }

  private pruneColdObservationsInTx(projectKey: string, maxPerProject: number): number {
    const countRow = this.db
      .prepare(
        'SELECT COUNT(*) as c FROM observations WHERE project_key = ? AND archived = 0'
      )
      .get(projectKey) as { c: number } | undefined
    const total = Number(countRow?.c ?? 0)
    if (total <= maxPerProject) return 0

    const excess = total - maxPerProject
    const candidates = this.db
      .prepare(
        `SELECT id FROM observations
         WHERE project_key = ? AND archived = 0 AND pinned = 0
         ORDER BY
           CASE WHEN importance <= 2 AND hit_count = 0 THEN 0 ELSE 1 END ASC,
           importance ASC,
           hit_count ASC,
           updated_at ASC
         LIMIT ?`
      )
      .all(projectKey, excess) as Array<{ id: number }>

    const now = Date.now()
    for (const row of candidates) {
      this.db
        .prepare('UPDATE observations SET archived = 1, updated_at = ? WHERE id = ?')
        .run(now, row.id)
      this.deleteFtsRow(Number(row.id))
    }
    return candidates.length
  }

  updateObservation(
    id: number,
    patch: UpdateObservationParams
  ): ObservationRecord | null {
    const existing = this.getObservationById(id)
    if (!existing) return null

    const nextScope: MemoryScope = patch.scope ?? existing.scope
    const nextProjectKey =
      nextScope === 'global'
        ? GLOBAL_PROJECT_KEY
        : patch.projectKey ??
          (existing.projectKey === GLOBAL_PROJECT_KEY ? '__standalone__' : existing.projectKey)

    const next: ObservationRecord = {
      ...existing,
      scope: nextScope,
      projectKey: nextProjectKey,
      type: patch.type ?? existing.type,
      title: patch.title !== undefined ? patch.title : existing.title,
      subtitle: patch.subtitle !== undefined ? patch.subtitle : existing.subtitle,
      facts: patch.facts !== undefined ? patch.facts : existing.facts,
      narrative: patch.narrative !== undefined ? patch.narrative : existing.narrative,
      concepts: patch.concepts !== undefined ? patch.concepts : existing.concepts,
      filesRead: patch.filesRead !== undefined ? patch.filesRead : existing.filesRead,
      filesModified:
        patch.filesModified !== undefined ? patch.filesModified : existing.filesModified,
      importance:
        patch.importance !== undefined
          ? clampImportance(patch.importance)
          : existing.importance,
      pinned: patch.pinned !== undefined ? patch.pinned : existing.pinned,
      archived: patch.archived !== undefined ? patch.archived : existing.archived,
      hitCount: existing.hitCount + (patch.incrementHitCount ? 1 : 0),
      updatedAt: Date.now()
    }

    next.tokenEstimate = computeObservationTokens(next)

    this.runInTransaction(() => {
      this.db
        .prepare(
          `UPDATE observations SET
            project_key = ?,
            scope = ?,
            type = ?,
            title = ?,
            subtitle = ?,
            facts_json = ?,
            narrative = ?,
            concepts_json = ?,
            files_read_json = ?,
            files_modified_json = ?,
            importance = ?,
            pinned = ?,
            archived = ?,
            hit_count = ?,
            token_estimate = ?,
            updated_at = ?
           WHERE id = ?`
        )
        .run(
          next.projectKey,
          next.scope,
          next.type,
          next.title,
          next.subtitle,
          JSON.stringify(next.facts),
          next.narrative,
          JSON.stringify(next.concepts),
          JSON.stringify(next.filesRead),
          JSON.stringify(next.filesModified),
          next.importance,
          next.pinned ? 1 : 0,
          next.archived ? 1 : 0,
          next.hitCount,
          next.tokenEstimate,
          next.updatedAt,
          id
        )

      this.deleteFtsRow(id)
      if (!next.archived) {
        this.insertFtsRow(next)
      }
    })

    return next
  }

  deleteObservation(id: number): boolean {
    return this.runInTransaction(() => {
      this.deleteFtsRow(id)
      const info = this.db.prepare('DELETE FROM observations WHERE id = ?').run(id)
      return Number(info.changes ?? 0) > 0
    })
  }

  getObservationById(id: number): ObservationRecord | null {
    const row = this.db
      .prepare('SELECT * FROM observations WHERE id = ?')
      .get(id) as RawObservationRow | undefined
    return row ? rowToObservation(row) : null
  }

  getObservationsByIds(ids: number[]): ObservationRecord[] {
    if (ids.length === 0) return []
    const unique = Array.from(new Set(ids.filter((n) => Number.isInteger(n) && n > 0)))
    if (unique.length === 0) return []
    const placeholders = unique.map(() => '?').join(', ')
    const rows = this.db
      .prepare(`SELECT * FROM observations WHERE id IN (${placeholders}) AND archived = 0`)
      .all(...unique) as unknown as RawObservationRow[]
    const byId = new Map<number, ObservationRecord>()
    for (const row of rows) {
      const obs = rowToObservation(row)
      byId.set(obs.id, obs)
    }
    return unique.map((id) => byId.get(id)).filter((x): x is ObservationRecord => Boolean(x))
  }

  incrementHitCounts(ids: number[]): void {
    const unique = Array.from(new Set(ids.filter((n) => Number.isInteger(n) && n > 0)))
    if (unique.length === 0) return
    const placeholders = unique.map(() => '?').join(', ')
    this.db
      .prepare(
        `UPDATE observations SET hit_count = hit_count + 1 WHERE id IN (${placeholders})`
      )
      .run(...unique)
  }

  listObservations(opts: ListObservationsOptions = {}): ObservationRecord[] {
    const clauses: string[] = []
    const params: Array<string | number> = []

    if (!opts.includeArchived) {
      clauses.push('archived = 0')
    }

    const scope = opts.scope ?? 'all'
    if (scope === 'global') {
      clauses.push("scope = 'global'")
    } else if (scope === 'project') {
      clauses.push("scope = 'project'")
      if (opts.projectKey) {
        clauses.push('project_key = ?')
        params.push(opts.projectKey)
      }
    } else if (opts.projectKey) {
      clauses.push("(project_key = ? OR scope = 'global')")
      params.push(opts.projectKey)
    }

    if (opts.type) {
      clauses.push('type = ?')
      params.push(opts.type)
    }

    if (opts.pinnedOnly) {
      clauses.push('pinned = 1')
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const limit = Math.max(1, Math.min(opts.limit ?? 200, 1000))
    const offset = Math.max(0, opts.offset ?? 0)

    const rows = this.db
      .prepare(
        `SELECT * FROM observations
         ${where}
         ORDER BY pinned DESC, updated_at DESC, id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset) as unknown as RawObservationRow[]

    return rows.map(rowToObservation)
  }

  listObservationsBySession(sessionId: string): ObservationRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM observations
         WHERE session_id = ? AND archived = 0
         ORDER BY created_at ASC, id ASC`
      )
      .all(sessionId) as unknown as RawObservationRow[]
    return rows.map(rowToObservation)
  }

  countObservationsBySession(sessionId: string): number {
    const row = this.db
      .prepare(
        'SELECT COUNT(*) as c FROM observations WHERE session_id = ? AND archived = 0'
      )
      .get(sessionId) as { c: number } | undefined
    return Number(row?.c ?? 0)
  }

  findRecentByProjectAndType(
    projectKey: string,
    type: ObservationType,
    withinDays = 30,
    limit = 30
  ): ObservationRecord[] {
    const cutoff = Date.now() - withinDays * 24 * 60 * 60 * 1000
    const rows = this.db
      .prepare(
        `SELECT * FROM observations
         WHERE project_key = ? AND type = ? AND archived = 0 AND updated_at >= ?
         ORDER BY updated_at DESC
         LIMIT ?`
      )
      .all(projectKey, type, cutoff, limit) as unknown as RawObservationRow[]
    return rows.map(rowToObservation)
  }

  getTimelineAround(
    anchorId: number,
    depthBefore = 3,
    depthAfter = 3
  ): {
    anchor: ObservationRecord
    before: ObservationRecord[]
    after: ObservationRecord[]
  } | null {
    const anchor = this.getObservationById(anchorId)
    if (!anchor || anchor.archived) return null

    const beforeRows = this.db
      .prepare(
        `SELECT * FROM observations
         WHERE project_key = ? AND archived = 0
           AND (created_at < ? OR (created_at = ? AND id < ?))
         ORDER BY created_at DESC, id DESC
         LIMIT ?`
      )
      .all(
        anchor.projectKey,
        anchor.createdAt,
        anchor.createdAt,
        anchor.id,
        Math.max(0, Math.min(depthBefore, 20))
      ) as unknown as RawObservationRow[]

    const afterRows = this.db
      .prepare(
        `SELECT * FROM observations
         WHERE project_key = ? AND archived = 0
           AND (created_at > ? OR (created_at = ? AND id > ?))
         ORDER BY created_at ASC, id ASC
         LIMIT ?`
      )
      .all(
        anchor.projectKey,
        anchor.createdAt,
        anchor.createdAt,
        anchor.id,
        Math.max(0, Math.min(depthAfter, 20))
      ) as unknown as RawObservationRow[]

    return {
      anchor,
      before: beforeRows.map(rowToObservation).reverse(),
      after: afterRows.map(rowToObservation)
    }
  }

  countByScope(projectKey: string): {
    projectCount: number
    globalCount: number
    summaryCount: number
  } {
    const pRow = this.db
      .prepare(
        "SELECT COUNT(*) as c FROM observations WHERE project_key = ? AND scope = 'project' AND archived = 0"
      )
      .get(projectKey) as { c: number } | undefined
    const gRow = this.db
      .prepare(
        "SELECT COUNT(*) as c FROM observations WHERE scope = 'global' AND archived = 0"
      )
      .get() as { c: number } | undefined
    const sRow = this.db
      .prepare('SELECT COUNT(*) as c FROM session_summaries WHERE project_key = ?')
      .get(projectKey) as { c: number } | undefined

    return {
      projectCount: Number(pRow?.c ?? 0),
      globalCount: Number(gRow?.c ?? 0),
      summaryCount: Number(sRow?.c ?? 0)
    }
  }

  clearProjectMemory(projectKey: string): { deletedObservations: number; deletedSummaries: number } {
    return this.runInTransaction(() => {
      const rows = this.db
        .prepare("SELECT id FROM observations WHERE project_key = ? AND scope = 'project'")
        .all(projectKey) as Array<{ id: number }>
      for (const r of rows) {
        this.deleteFtsRow(Number(r.id))
      }
      const obsInfo = this.db
        .prepare("DELETE FROM observations WHERE project_key = ? AND scope = 'project'")
        .run(projectKey)
      const sumInfo = this.db
        .prepare('DELETE FROM session_summaries WHERE project_key = ?')
        .run(projectKey)
      return {
        deletedObservations: Number(obsInfo.changes ?? 0),
        deletedSummaries: Number(sumInfo.changes ?? 0)
      }
    })
  }

  archiveProjectMemory(projectKey: string): number {
    return this.runInTransaction(() => {
      const rows = this.db
        .prepare(
          "SELECT id FROM observations WHERE project_key = ? AND scope = 'project' AND archived = 0"
        )
        .all(projectKey) as Array<{ id: number }>
      const now = Date.now()
      for (const r of rows) {
        this.deleteFtsRow(Number(r.id))
      }
      const info = this.db
        .prepare(
          "UPDATE observations SET archived = 1, updated_at = ? WHERE project_key = ? AND scope = 'project' AND archived = 0"
        )
        .run(now, projectKey)
      return Number(info.changes ?? 0)
    })
  }

  rebuildFtsIndexes(): number {
    return this.runInTransaction(() => {
      this.db.exec('DELETE FROM observations_fts_trigram;')
      this.db.exec('DELETE FROM observations_fts_unicode;')
      const rows = this.db
        .prepare('SELECT * FROM observations WHERE archived = 0 ORDER BY id ASC')
        .all() as unknown as RawObservationRow[]
      for (const row of rows) {
        this.insertFtsRow(rowToObservation(row))
      }
      return rows.length
    })
  }

  // ============================================================================
  // FTS5 & Fallback Search Queries
  // ============================================================================

  searchFtsTrigram(matchExpr: string, limit = 60): FtsMatchRow[] {
    if (!matchExpr.trim()) return []
    try {
      const rows = this.db
        .prepare(
          `SELECT rowid as id, bm25(observations_fts_trigram, 4.0, 2.0, 2.5, 1.0, 2.5, 1.5) as rank
           FROM observations_fts_trigram
           WHERE observations_fts_trigram MATCH ?
           ORDER BY rank ASC
           LIMIT ?`
        )
        .all(matchExpr, limit) as Array<{ id: number; rank: number }>
      return rows.map((r) => ({ id: Number(r.id), rank: Number(r.rank) }))
    } catch {
      return []
    }
  }

  searchFtsUnicode(matchExpr: string, limit = 60): FtsMatchRow[] {
    if (!matchExpr.trim()) return []
    try {
      const rows = this.db
        .prepare(
          `SELECT rowid as id, bm25(observations_fts_unicode, 4.0, 2.0, 2.5, 1.0, 2.5, 1.5) as rank
           FROM observations_fts_unicode
           WHERE observations_fts_unicode MATCH ?
           ORDER BY rank ASC
           LIMIT ?`
        )
        .all(matchExpr, limit) as Array<{ id: number; rank: number }>
      return rows.map((r) => ({ id: Number(r.id), rank: Number(r.rank) }))
    } catch {
      return []
    }
  }

  searchLikeFallback(
    terms: string[],
    projectKey: string | undefined,
    scope: 'project' | 'global' | 'all',
    limit = 60
  ): number[] {
    const cleanTerms = terms.map((t) => t.trim()).filter(Boolean)
    if (cleanTerms.length === 0) return []

    const clauses: string[] = ['archived = 0']
    const params: Array<string | number> = []

    if (scope === 'global') {
      clauses.push("scope = 'global'")
    } else if (scope === 'project') {
      clauses.push("scope = 'project'")
      if (projectKey) {
        clauses.push('project_key = ?')
        params.push(projectKey)
      }
    } else if (projectKey) {
      clauses.push("(project_key = ? OR scope = 'global')")
      params.push(projectKey)
    }

    const termClauses: string[] = []
    for (const term of cleanTerms) {
      const escaped = term.replace(/[\\%_]/g, '\\$&')
      const likePat = `%${escaped}%`
      termClauses.push(
        "(title LIKE ? ESCAPE '\\' OR subtitle LIKE ? ESCAPE '\\' OR facts_json LIKE ? ESCAPE '\\' OR narrative LIKE ? ESCAPE '\\' OR concepts_json LIKE ? ESCAPE '\\' OR files_modified_json LIKE ? ESCAPE '\\' OR files_read_json LIKE ? ESCAPE '\\')"
      )
      params.push(likePat, likePat, likePat, likePat, likePat, likePat, likePat)
    }
    clauses.push(`(${termClauses.join(' OR ')})`)

    const rows = this.db
      .prepare(
        `SELECT id FROM observations
         WHERE ${clauses.join(' AND ')}
         ORDER BY pinned DESC, importance DESC, updated_at DESC
         LIMIT ?`
      )
      .all(...params, limit) as Array<{ id: number }>

    return rows.map((r) => Number(r.id))
  }

  // ============================================================================
  // Session Summaries CRUD
  // ============================================================================

  upsertSessionSummary(params: {
    projectKey: string
    sessionId: string
    sessionTitle: string
    request: string
    investigated: string
    learned: string
    completed: string
    nextSteps: string
    observationCount: number
  }): SessionSummaryRecord {
    const now = Date.now()
    const existing = this.getSessionSummary(params.sessionId)
    if (existing) {
      this.db
        .prepare(
          `UPDATE session_summaries SET
            project_key = ?,
            session_title = ?,
            request = ?,
            investigated = ?,
            learned = ?,
            completed = ?,
            next_steps = ?,
            observation_count = ?,
            updated_at = ?
           WHERE session_id = ?`
        )
        .run(
          params.projectKey,
          params.sessionTitle,
          params.request,
          params.investigated,
          params.learned,
          params.completed,
          params.nextSteps,
          params.observationCount,
          now,
          params.sessionId
        )
      return {
        ...existing,
        ...params,
        updatedAt: now
      }
    }

    const info = this.db
      .prepare(
        `INSERT INTO session_summaries (
          project_key, session_id, session_title, request, investigated,
          learned, completed, next_steps, observation_count, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        params.projectKey,
        params.sessionId,
        params.sessionTitle,
        params.request,
        params.investigated,
        params.learned,
        params.completed,
        params.nextSteps,
        params.observationCount,
        now,
        now
      )

    return {
      id: Number(info.lastInsertRowid),
      ...params,
      createdAt: now,
      updatedAt: now
    }
  }

  getSessionSummary(sessionId: string): SessionSummaryRecord | null {
    const row = this.db
      .prepare('SELECT * FROM session_summaries WHERE session_id = ?')
      .get(sessionId) as RawSessionSummaryRow | undefined
    return row ? rowToSummary(row) : null
  }

  listSessionSummaries(projectKey: string, limit = 20): SessionSummaryRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM session_summaries
         WHERE project_key = ?
         ORDER BY updated_at DESC
         LIMIT ?`
      )
      .all(projectKey, Math.max(1, Math.min(limit, 100))) as unknown as RawSessionSummaryRow[]
    return rows.map(rowToSummary)
  }

  deleteSessionSummary(id: number): boolean {
    const info = this.db.prepare('DELETE FROM session_summaries WHERE id = ?').run(id)
    return Number(info.changes ?? 0) > 0
  }

  // ============================================================================
  // Pending Jobs Queue
  // ============================================================================

  enqueueJob(params: {
    jobType: PendingJobType
    projectKey: string
    projectPath?: string
    sessionId: string
    source: string
    payload: unknown
  }): PendingJobRecord {
    const now = Date.now()
    const payloadJson = JSON.stringify(params.payload)
    const info = this.db
      .prepare(
        `INSERT INTO pending_jobs (
          job_type, project_key, project_path, session_id, source,
          payload_json, status, attempts, last_error, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, NULL, ?, ?)`
      )
      .run(
        params.jobType,
        params.projectKey,
        params.projectPath ?? null,
        params.sessionId,
        params.source,
        payloadJson,
        now,
        now
      )

    return {
      id: Number(info.lastInsertRowid),
      jobType: params.jobType,
      projectKey: params.projectKey,
      projectPath: params.projectPath,
      sessionId: params.sessionId,
      source: params.source,
      payloadJson,
      status: 'pending',
      attempts: 0,
      createdAt: now,
      updatedAt: now
    }
  }

  resetStuckProcessingJobs(): number {
    const info = this.db
      .prepare(
        "UPDATE pending_jobs SET status = 'pending', updated_at = ? WHERE status = 'processing'"
      )
      .run(Date.now())
    return Number(info.changes ?? 0)
  }

  claimNextPendingJob(): PendingJobRecord | null {
    return this.runInTransaction(() => {
      const row = this.db
        .prepare(
          `SELECT * FROM pending_jobs
           WHERE status = 'pending'
           ORDER BY created_at ASC, id ASC
           LIMIT 1`
        )
        .get() as RawPendingJobRow | undefined
      if (!row) return null
      const now = Date.now()
      this.db
        .prepare(
          "UPDATE pending_jobs SET status = 'processing', updated_at = ? WHERE id = ?"
        )
        .run(now, row.id)
      return rowToPendingJob({
        ...row,
        status: 'processing',
        updated_at: now
      })
    })
  }

  claimAdditionalPendingTurnJobsForSession(
    sessionId: string,
    maxExtra = 4
  ): PendingJobRecord[] {
    return this.runInTransaction(() => {
      const rows = this.db
        .prepare(
          `SELECT * FROM pending_jobs
           WHERE status = 'pending' AND job_type = 'turn_digest' AND session_id = ?
           ORDER BY created_at ASC, id ASC
           LIMIT ?`
        )
        .all(sessionId, maxExtra) as unknown as RawPendingJobRow[]
      if (rows.length === 0) return []
      const now = Date.now()
      for (const r of rows) {
        this.db
          .prepare(
            "UPDATE pending_jobs SET status = 'processing', updated_at = ? WHERE id = ?"
          )
          .run(now, r.id)
      }
      return rows.map((r) =>
        rowToPendingJob({
          ...r,
          status: 'processing',
          updated_at: now
        })
      )
    })
  }

  completeJobs(ids: number[]): void {
    if (ids.length === 0) return
    const now = Date.now()
    const placeholders = ids.map(() => '?').join(', ')
    this.db
      .prepare(
        `UPDATE pending_jobs SET status = 'done', last_error = NULL, updated_at = ? WHERE id IN (${placeholders})`
      )
      .run(now, ...ids)
    this.pruneDoneJobs(200)
  }

  failJobs(ids: number[], errorMessage: string, maxAttempts = 3): boolean {
    if (ids.length === 0) return false
    const now = Date.now()
    let hasRetryable = false
    this.runInTransaction(() => {
      for (const id of ids) {
        const row = this.db
          .prepare('SELECT attempts FROM pending_jobs WHERE id = ?')
          .get(id) as { attempts: number } | undefined
        const nextAttempts = Number(row?.attempts ?? 0) + 1
        const nextStatus = nextAttempts >= maxAttempts ? 'failed' : 'pending'
        if (nextStatus === 'pending') hasRetryable = true
        this.db
          .prepare(
            'UPDATE pending_jobs SET status = ?, attempts = ?, last_error = ?, updated_at = ? WHERE id = ?'
          )
          .run(nextStatus, nextAttempts, errorMessage.slice(0, 600), now, id)
      }
    })
    return hasRetryable
  }

  getQueueCounts(): { pendingCount: number; processingCount: number; failedCount: number; lastError?: string } {
    const rows = this.db
      .prepare('SELECT status, COUNT(*) as c FROM pending_jobs GROUP BY status')
      .all() as Array<{ status: string; c: number }>
    let pendingCount = 0
    let processingCount = 0
    let failedCount = 0
    for (const r of rows) {
      if (r.status === 'pending') pendingCount = Number(r.c)
      else if (r.status === 'processing') processingCount = Number(r.c)
      else if (r.status === 'failed') failedCount = Number(r.c)
    }
    const errRow = this.db
      .prepare(
        "SELECT last_error FROM pending_jobs WHERE status = 'failed' AND last_error IS NOT NULL ORDER BY updated_at DESC LIMIT 1"
      )
      .get() as { last_error: string } | undefined
    return {
      pendingCount,
      processingCount,
      failedCount,
      lastError: errRow?.last_error
    }
  }

  clearFailedJobs(): number {
    const info = this.db
      .prepare("DELETE FROM pending_jobs WHERE status = 'failed'")
      .run()
    return Number(info.changes ?? 0)
  }

  retryFailedJobs(): number {
    const info = this.db
      .prepare(
        "UPDATE pending_jobs SET status = 'pending', attempts = 0, last_error = NULL, updated_at = ? WHERE status = 'failed'"
      )
      .run(Date.now())
    return Number(info.changes ?? 0)
  }

  private pruneDoneJobs(keepRecent = 200): void {
    this.db
      .prepare(
        `DELETE FROM pending_jobs
         WHERE status = 'done'
           AND id NOT IN (
             SELECT id FROM pending_jobs WHERE status = 'done' ORDER BY id DESC LIMIT ?
           )`
      )
      .run(keepRecent)
  }

  // ============================================================================
  // Markdown Export & Lifecycle
  // ============================================================================

  exportProjectMarkdown(projectKey: string, workspaceLabel?: string): string {
    const projectObs = this.listObservations({
      projectKey,
      scope: 'project',
      limit: 1000
    })
    const globalObs = this.listObservations({
      scope: 'global',
      limit: 500
    })
    const summaries = this.listSessionSummaries(projectKey, 50)

    const lines: string[] = [
      `# PI-Memory 导出 — ${workspaceLabel || projectKey}`,
      '',
      `> 导出时间：${new Date().toLocaleString('zh-CN')}  `,
      `> 项目记忆：${projectObs.length} 条 · 全局偏好：${globalObs.length} 条 · 会话摘要：${summaries.length} 条`,
      ''
    ]

    if (globalObs.length > 0) {
      lines.push('## 全局偏好（Global）', '')
      for (const obs of globalObs) {
        lines.push(`### ${obs.pinned ? '📌 ' : ''}[#${obs.id}][${obs.type}] ${obs.title}`)
        if (obs.subtitle) lines.push(`*${obs.subtitle}*`)
        if (obs.facts.length > 0) {
          lines.push('', ...obs.facts.map((f) => `- ${f}`))
        }
        if (obs.narrative) lines.push('', obs.narrative)
        lines.push('')
      }
    }

    if (projectObs.length > 0) {
      lines.push('## 工作区工程记忆（Project）', '')
      for (const obs of projectObs) {
        lines.push(`### ${obs.pinned ? '📌 ' : ''}[#${obs.id}][${obs.type}] ${obs.title}`)
        if (obs.subtitle) lines.push(`*${obs.subtitle}*`)
        if (obs.filesModified.length > 0) {
          lines.push(`- 涉及文件：\`${obs.filesModified.join('`, `')}\``)
        }
        if (obs.facts.length > 0) {
          lines.push('', ...obs.facts.map((f) => `- ${f}`))
        }
        if (obs.narrative) lines.push('', obs.narrative)
        lines.push('')
      }
    }

    if (summaries.length > 0) {
      lines.push('## 会话接续摘要（Session Summaries）', '')
      for (const s of summaries) {
        const dt = new Date(s.updatedAt).toISOString().slice(0, 10)
        lines.push(`### [${dt}] ${s.sessionTitle || s.sessionId}`)
        if (s.request) lines.push(`- **目标**：${s.request}`)
        if (s.investigated) lines.push(`- **调研**：${s.investigated}`)
        if (s.learned) lines.push(`- **发现**：${s.learned}`)
        if (s.completed) lines.push(`- **已完成**：${s.completed}`)
        if (s.nextSteps) lines.push(`- **下一步**：${s.nextSteps}`)
        lines.push('')
      }
    }

    return lines.join('\n')
  }

  isOpen(): boolean {
    return !this.closed
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    try {
      this.db.close()
    } catch {
      // ignore close errors
    }
  }
}
