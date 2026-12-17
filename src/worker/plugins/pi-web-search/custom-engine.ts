import type {
  WebSearchCustomConfig,
  WebSearchDetectedSchema,
  WebSearchProviderConfig,
  WebSearchResultItem
} from '../../../shared/pi-web-search-types'

export interface TemplateVars {
  query: string
  maxResults: number
  topic: 'general' | 'news'
  apiKey: string
}

export interface CustomSearchExecutionResult {
  results: WebSearchResultItem[]
  answer?: string
  detectedSchema?: WebSearchDetectedSchema
  rawPreview?: string
}

export function cleanSnippet(text: unknown, maxLen = 460): string {
  if (typeof text !== 'string') return ''
  const compact = text.replace(/\s+/g, ' ').trim()
  if (compact.length <= maxLen) return compact
  return `${compact.slice(0, maxLen - 1)}…`
}

/**
 * Resolve a dot-notation path against an object.
 * Supports fallback alternatives separated by `|` (e.g. "Summary|Snippet|Content")
 * and numeric array indices (e.g. "data.0.title").
 */
export function getByDotPath(obj: unknown, path?: string): unknown {
  if (!path || !path.trim()) return undefined
  const alternatives = path
    .split('|')
    .map((p) => p.trim())
    .filter(Boolean)

  for (const alt of alternatives) {
    const segments = alt
      .replace(/\[(\d+)\]/g, '.$1')
      .split('.')
      .map((s) => s.trim())
      .filter(Boolean)

    let curr: unknown = obj
    let matched = true
    for (const seg of segments) {
      if (curr === null || curr === undefined) {
        matched = false
        break
      }
      if (Array.isArray(curr)) {
        const idx = Number(seg)
        if (!Number.isInteger(idx) || idx < 0 || idx >= curr.length) {
          matched = false
          break
        }
        curr = curr[idx]
      } else if (typeof curr === 'object') {
        curr = (curr as Record<string, unknown>)[seg]
      } else {
        matched = false
        break
      }
    }

    if (matched && curr !== undefined && curr !== null && curr !== '') {
      return curr
    }
  }

  return undefined
}

export function renderTemplateString(template: string, vars: TemplateVars): string {
  return template
    .replace(/\{\{\s*query\s*\}\}|\{\s*query\s*\}/g, vars.query)
    .replace(
      /\{\{\s*(?:maxResults|max_results|numResults|count)\s*\}\}|\{\s*(?:maxResults|numResults)\s*\}/g,
      String(vars.maxResults)
    )
    .replace(/\{\{\s*topic\s*\}\}|\{\s*topic\s*\}/g, vars.topic)
    .replace(/\{\{\s*(?:apiKey|api_key)\s*\}\}|\{\s*apiKey\s*\}/g, vars.apiKey)
}

const EXACT_NUMBER_PLACEHOLDER_RE =
  /^\s*(?:\{\{\s*(?:maxResults|max_results|numResults|count)\s*\}\}|\{\s*(?:maxResults|numResults)\s*\})\s*$/

function walkJsonTemplate(node: unknown, vars: TemplateVars): unknown {
  if (typeof node === 'string') {
    if (EXACT_NUMBER_PLACEHOLDER_RE.test(node)) {
      return vars.maxResults
    }
    return renderTemplateString(node, vars)
  }
  if (Array.isArray(node)) {
    return node.map((item) => walkJsonTemplate(item, vars))
  }
  if (node && typeof node === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      out[k] = walkJsonTemplate(v, vars)
    }
    return out
  }
  return node
}

/**
 * Safely render a JSON body template while preserving numeric types for maxResults
 * and escaping query strings cleanly.
 */
export function renderJsonBodyTemplate(template: string, vars: TemplateVars): string {
  const trimmed = template.trim()
  if (!trimmed) return ''

  // First try parsing as strict JSON (handles quoted "{{maxResults}}" cleanly)
  try {
    const parsed = JSON.parse(trimmed) as unknown
    const rendered = walkJsonTemplate(parsed, vars)
    return JSON.stringify(rendered)
  } catch {
    // Fallback for templates containing unquoted placeholders like `"Count": {{maxResults}}`
    const jsonEscapedQuery = JSON.stringify(vars.query).slice(1, -1)
    const jsonEscapedKey = JSON.stringify(vars.apiKey).slice(1, -1)
    return trimmed
      .replace(
        /"\{\{\s*(?:maxResults|max_results|numResults|count)\s*\}\}"|"\{\s*(?:maxResults|numResults)\s*\}"/g,
        String(vars.maxResults)
      )
      .replace(
        /\{\{\s*(?:maxResults|max_results|numResults|count)\s*\}\}|\{\s*(?:maxResults|numResults)\s*\}/g,
        String(vars.maxResults)
      )
      .replace(/\{\{\s*query\s*\}\}|\{\s*query\s*\}/g, jsonEscapedQuery)
      .replace(/\{\{\s*topic\s*\}\}|\{\s*topic\s*\}/g, vars.topic)
      .replace(/\{\{\s*(?:apiKey|api_key)\s*\}\}|\{\s*apiKey\s*\}/g, jsonEscapedKey)
  }
}

export function parseGenericResultList(
  rawList: unknown[],
  maxResults: number,
  mapping?: Pick<
    WebSearchCustomConfig,
    'titlePath' | 'urlPath' | 'snippetPath' | 'datePath' | 'sourcePath'
  >
): WebSearchResultItem[] {
  const items: WebSearchResultItem[] = []
  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object') continue
    const rec = entry as Record<string, unknown>

    const mappedUrl = mapping?.urlPath ? getByDotPath(rec, mapping.urlPath) : undefined
    const url = String(
      mappedUrl ?? rec.url ?? rec.Url ?? rec.link ?? rec.Link ?? rec.href ?? rec.Href ?? ''
    ).trim()

    const mappedTitle = mapping?.titlePath ? getByDotPath(rec, mapping.titlePath) : undefined
    const title = String(
      mappedTitle ??
        rec.title ??
        rec.Title ??
        rec.name ??
        rec.Name ??
        rec.heading ??
        url
    ).trim()

    const mappedSnippet = mapping?.snippetPath
      ? getByDotPath(rec, mapping.snippetPath)
      : undefined
    const snippetSource =
      mappedSnippet ??
      rec.summary ??
      rec.Summary ??
      rec.snippet ??
      rec.Snippet ??
      rec.ContentText ??
      rec.content ??
      rec.Content ??
      rec.description ??
      rec.Description ??
      rec.text ??
      rec.Text ??
      (Array.isArray(rec.highlights) ? rec.highlights.join(' ') : '')
    const snippet = cleanSnippet(
      Array.isArray(snippetSource) ? snippetSource.join(' ') : snippetSource
    )

    if (!title && !url) continue

    const mappedDate = mapping?.datePath ? getByDotPath(rec, mapping.datePath) : undefined
    const dateVal =
      mappedDate ??
      rec.publishedDate ??
      rec.published_date ??
      rec.published_at ??
      rec.PublishTime ??
      rec.publish_time ??
      rec.datePublished ??
      rec.edit_time ??
      rec.EditTime ??
      rec.date ??
      rec.age

    const mappedSource = mapping?.sourcePath ? getByDotPath(rec, mapping.sourcePath) : undefined
    const sourceVal =
      mappedSource ??
      rec.site_name ??
      rec.siteName ??
      rec.SiteName ??
      rec.AuthorName ??
      rec.author_name ??
      rec.engine ??
      rec.source ??
      rec.Source

    items.push({
      title: title || url,
      url,
      snippet,
      publishedDate:
        typeof dateVal === 'string' && dateVal.trim()
          ? dateVal.trim()
          : typeof dateVal === 'number' && Number.isFinite(dateVal)
            ? String(dateVal)
            : undefined,
      score:
        typeof rec.score === 'number'
          ? rec.score
          : typeof rec.rerank_score === 'number'
            ? rec.rerank_score
            : typeof rec.ranking_score === 'number'
              ? rec.ranking_score
              : typeof rec.RankingScore === 'number'
                ? rec.RankingScore
                : undefined,
      source: typeof sourceVal === 'string' && sourceVal.trim() ? sourceVal.trim() : undefined
    })

    if (items.length >= maxResults) break
  }
  return items
}

interface CandidateArray {
  path: string
  items: Record<string, unknown>[]
  score: number
  titlePath?: string
  urlPath?: string
  snippetPath?: string
  datePath?: string
  sourcePath?: string
}

const URL_KEY_RE = /^(url|link|href|uri|web_?url|page_?url|source_?url)$/i
const TITLE_KEY_RE = /^(title|name|heading|headline|subject)$/i
const SNIPPET_KEY_RE =
  /^(summary|snippet|content|content_?text|description|desc|text|abstract|excerpt|body|highlights)$/i
const DATE_KEY_RE =
  /^(publish(?:ed)?_?(?:date|time|at)?|date_?published|date|time|edit_?time|created_?at|age)$/i
const SOURCE_KEY_RE = /^(site_?name|source|domain|host|author_?name|publisher|engine)$/i

function pickFieldName(
  sampleItems: Record<string, unknown>[],
  keyRegex: RegExp,
  preferOrder?: string[],
  valuePredicate?: (v: unknown) => boolean
): string | undefined {
  const keyScores = new Map<string, number>()

  for (const obj of sampleItems.slice(0, 5)) {
    for (const [k, v] of Object.entries(obj)) {
      if (v === null || v === undefined || v === '') continue
      let s = 0
      if (keyRegex.test(k)) s += 10
      if (valuePredicate && valuePredicate(v)) s += 8
      if (s > 0) {
        if (preferOrder) {
          const prefIdx = preferOrder.findIndex((p) => p.toLowerCase() === k.toLowerCase())
          if (prefIdx !== -1) s += (preferOrder.length - prefIdx) * 2
        }
        keyScores.set(k, (keyScores.get(k) ?? 0) + s)
      }
    }
  }

  let bestKey: string | undefined
  let bestScore = 0
  for (const [k, s] of keyScores.entries()) {
    if (s > bestScore) {
      bestScore = s
      bestKey = k
    }
  }
  return bestKey
}

/**
 * Recursively scan a JSON response to automatically detect the most likely
 * search results array path and field mappings.
 */
export function detectResponseSchema(json: unknown): WebSearchDetectedSchema | undefined {
  const candidates: CandidateArray[] = []

  const scan = (node: unknown, currentPath: string, depth: number) => {
    if (depth > 5 || node === null || node === undefined) return
    if (Array.isArray(node)) {
      const objects = node.filter(
        (item): item is Record<string, unknown> =>
          Boolean(item && typeof item === 'object' && !Array.isArray(item))
      )
      if (objects.length > 0) {
        const urlPath = pickFieldName(
          objects,
          URL_KEY_RE,
          ['url', 'Url', 'link', 'Link', 'href'],
          (v) => typeof v === 'string' && /^https?:\/\//i.test(v.trim())
        )
        const titlePath = pickFieldName(
          objects,
          TITLE_KEY_RE,
          ['title', 'Title', 'name', 'Name'],
          undefined
        )
        const snippetPath = pickFieldName(
          objects,
          SNIPPET_KEY_RE,
          ['Summary', 'summary', 'Snippet', 'snippet', 'Content', 'content', 'description', 'text'],
          undefined
        )
        const datePath = pickFieldName(objects, DATE_KEY_RE)
        const sourcePath = pickFieldName(objects, SOURCE_KEY_RE)

        let score = 0
        if (urlPath) score += 50
        if (titlePath) score += 30
        if (snippetPath) score += 20
        if (datePath) score += 5
        if (sourcePath) score += 5
        if (/result|web|doc|item|organic|page|hit/i.test(currentPath)) score += 12
        score += Math.min(objects.length, 10)

        if (score >= 40) {
          candidates.push({
            path: currentPath,
            items: objects,
            score,
            titlePath,
            urlPath,
            snippetPath,
            datePath,
            sourcePath
          })
        }
      }
      return
    }

    if (typeof node === 'object') {
      for (const [key, val] of Object.entries(node as Record<string, unknown>)) {
        const nextPath = currentPath ? `${currentPath}.${key}` : key
        scan(val, nextPath, depth + 1)
      }
    }
  }

  scan(json, '', 0)

  if (candidates.length === 0) return undefined
  candidates.sort((a, b) => b.score - a.score)
  const best = candidates[0]
  const firstObj = best.items[0]
  const sampleItem: Record<string, string> = {}
  for (const [k, v] of Object.entries(firstObj).slice(0, 8)) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      sampleItem[k] = String(v).slice(0, 120)
    }
  }

  return {
    resultsPath: best.path,
    itemCount: best.items.length,
    titlePath: best.titlePath,
    urlPath: best.urlPath,
    snippetPath: best.snippetPath,
    datePath: best.datePath,
    sourcePath: best.sourcePath,
    sampleKeys: Object.keys(firstObj).slice(0, 15),
    sampleItem
  }
}

const COMMON_RESULT_PATHS = [
  'results',
  'items',
  'organic',
  'data.webPages.value',
  'webPages.value',
  'web.results',
  'Result.WebResults',
  'Result.Documents',
  'result.webResults',
  'result.documents',
  'result.results',
  'data.results',
  'data.items',
  'data.Items',
  'Data.Items',
  'data'
]

export async function executeCustomHttpSearch(
  provider: WebSearchProviderConfig,
  query: string,
  maxResults: number,
  topic: 'general' | 'news',
  signal: AbortSignal,
  includeDebugPreview = false
): Promise<CustomSearchExecutionResult> {
  const cfg = provider.customConfig
  const apiKey = provider.apiKey.trim()
  const vars: TemplateVars = { query, maxResults, topic, apiKey }
  const baseUrl = provider.baseUrl.trim().replace(/\/+$/, '')

  const headers: Record<string, string> = {
    Accept: 'application/json'
  }

  const hasCustomHeaders = Boolean(cfg?.headers && Object.keys(cfg.headers).length > 0)
  if (hasCustomHeaders && cfg?.headers) {
    for (const [rawKey, rawVal] of Object.entries(cfg.headers)) {
      const key = rawKey.trim()
      if (!key) continue
      const renderedVal = renderTemplateString(rawVal, vars).trim()
      // Skip empty auth headers when apiKey is blank
      if (!renderedVal || renderedVal === 'Bearer') continue
      headers[key] = renderedVal
    }
  } else if (apiKey) {
    // Backward-compatible default auth headers when no custom headers are specified
    headers.Authorization = `Bearer ${apiKey}`
    headers['X-API-Key'] = apiKey
  }

  const hasUrlPlaceholder = /\{\{\s*query\s*\}\}|\{\s*query\s*\}/.test(baseUrl)
  const method: 'GET' | 'POST' =
    provider.customMethod === 'GET' || (hasUrlPlaceholder && !cfg?.bodyTemplate) ? 'GET' : 'POST'

  let targetUrl = baseUrl
  if (hasUrlPlaceholder) {
    targetUrl = baseUrl
      .replace(/\{\{\s*query\s*\}\}|\{\s*query\s*\}/g, encodeURIComponent(query))
      .replace(
        /\{\{\s*(?:maxResults|max_results|numResults|count)\s*\}\}|\{\s*(?:maxResults|numResults)\s*\}/g,
        encodeURIComponent(String(maxResults))
      )
      .replace(/\{\{\s*topic\s*\}\}|\{\s*topic\s*\}/g, encodeURIComponent(topic))
      .replace(/\{\{\s*(?:apiKey|api_key)\s*\}\}|\{\s*apiKey\s*\}/g, encodeURIComponent(apiKey))
  }

  if (cfg?.queryParams && Object.keys(cfg.queryParams).length > 0) {
    const urlObj = new URL(targetUrl)
    for (const [k, rawVal] of Object.entries(cfg.queryParams)) {
      const key = k.trim()
      if (!key) continue
      urlObj.searchParams.set(key, renderTemplateString(rawVal, vars))
    }
    targetUrl = urlObj.toString()
  } else if (method === 'GET' && !hasUrlPlaceholder) {
    const urlObj = new URL(targetUrl)
    urlObj.searchParams.set('q', query)
    urlObj.searchParams.set('count', String(maxResults))
    targetUrl = urlObj.toString()
  }

  let body: string | undefined
  if (method === 'POST') {
    const hasContentType = Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')
    if (!hasContentType) {
      headers['Content-Type'] = 'application/json'
    }
    if (cfg?.bodyTemplate && cfg.bodyTemplate.trim()) {
      body = renderJsonBodyTemplate(cfg.bodyTemplate, vars)
    } else {
      body = JSON.stringify({
        query,
        q: query,
        max_results: maxResults,
        count: maxResults,
        topic
      })
    }
  }

  const res = await fetch(targetUrl, {
    method,
    headers,
    body,
    signal
  })

  const text = await res.text()
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${text.slice(0, 280)}`)
  }

  let json: unknown
  try {
    json = JSON.parse(text) as unknown
  } catch {
    throw new Error(`接口返回的不是合法 JSON：${text.slice(0, 220)}`)
  }

  // Check configured business error path
  if (cfg?.errorPath) {
    const errVal = getByDotPath(json, cfg.errorPath)
    if (errVal !== undefined && errVal !== null && errVal !== '' && errVal !== 0 && errVal !== false) {
      const msg = typeof errVal === 'string' ? errVal : JSON.stringify(errVal)
      throw new Error(`接口业务错误：${msg.slice(0, 260)}`)
    }
  } else if (json && typeof json === 'object') {
    const metaErr = getByDotPath(json, 'ResponseMetadata.Error.Message|ResponseMetadata.Error')
    if (metaErr) {
      throw new Error(
        `接口业务错误：${typeof metaErr === 'string' ? metaErr : JSON.stringify(metaErr).slice(0, 260)}`
      )
    }
  }

  let rawList: unknown[] = []
  let usedDetectedSchema: WebSearchDetectedSchema | undefined

  if (cfg?.resultsPath && cfg.resultsPath.trim()) {
    const extracted = getByDotPath(json, cfg.resultsPath)
    if (Array.isArray(extracted)) {
      rawList = extracted
    }
  } else {
    if (Array.isArray(json)) {
      rawList = json
    } else {
      for (const path of COMMON_RESULT_PATHS) {
        const candidate = getByDotPath(json, path)
        if (Array.isArray(candidate) && candidate.length > 0) {
          rawList = candidate
          break
        }
      }
    }
  }

  let results = parseGenericResultList(rawList, maxResults, cfg)

  // Always compute detectedSchema when debugging or when configured/common paths returned 0 items
  const detectedSchema = detectResponseSchema(json)
  if (results.length === 0 && detectedSchema && !cfg?.resultsPath) {
    const fallbackList = detectedSchema.resultsPath
      ? getByDotPath(json, detectedSchema.resultsPath)
      : json
    if (Array.isArray(fallbackList)) {
      results = parseGenericResultList(fallbackList, maxResults, {
        titlePath: detectedSchema.titlePath,
        urlPath: detectedSchema.urlPath,
        snippetPath: detectedSchema.snippetPath,
        datePath: detectedSchema.datePath,
        sourcePath: detectedSchema.sourcePath
      })
      usedDetectedSchema = detectedSchema
    }
  } else if (includeDebugPreview && detectedSchema) {
    usedDetectedSchema = detectedSchema
  }

  const answerVal = cfg?.answerPath
    ? getByDotPath(json, cfg.answerPath)
    : getByDotPath(json, 'answer|Result.Summary|summary')
  const answer =
    typeof answerVal === 'string' && answerVal.trim() ? answerVal.trim() : undefined

  return {
    results,
    answer,
    detectedSchema: usedDetectedSchema ?? (includeDebugPreview ? detectedSchema : undefined),
    rawPreview: includeDebugPreview ? text.slice(0, 1200) : undefined
  }
}
