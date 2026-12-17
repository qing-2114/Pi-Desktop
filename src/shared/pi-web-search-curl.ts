import type { ParsedCurlDraft, WebSearchCustomConfig } from './pi-web-search-types'

const QUERY_KEY_RE = /^(query|q|keyword|keywords|search|search_?query|prompt|term|input|text)$/i
const COUNT_KEY_RE =
  /^(count|doc_?count|max_?results?|num_?results?|limit|size|top_?k|num|page_?size)$/i
const API_KEY_FIELD_RE = /^(api_?key|apikey|token|access_?token|secret)$/i
const AUTH_HEADER_RE = /^(authorization|x-api-key|api-key|x-subscription-token|x-auth-token)$/i
const SKIP_HEADER_RE = /^(content-length|host|accept-encoding|connection|user-agent)$/i

/**
 * Tokenize a shell / CMD curl snippet into arguments while respecting quotes and escapes.
 */
function tokenizeCurlCommand(raw: string): string[] {
  // Normalize Windows CMD `^` and Unix `\` line continuations
  const normalized = raw
    .replace(/\r\n/g, '\n')
    .replace(/\\\n/g, ' ')
    .replace(/\^\n/g, ' ')
    .trim()

  const tokens: string[] = []
  let current = ''
  let quote: "'" | '"' | null = null
  let inToken = false

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i]

    if (quote === "'") {
      if (ch === "'") {
        quote = null
      } else {
        current += ch
      }
      continue
    }

    if (quote === '"') {
      if (ch === '\\' && i + 1 < normalized.length) {
        const next = normalized[i + 1]
        if (next === '"' || next === '\\' || next === '$' || next === '`') {
          current += next
          i++
          continue
        }
        if (next === 'n') {
          current += '\n'
          i++
          continue
        }
        if (next === 't') {
          current += '\t'
          i++
          continue
        }
      }
      if (ch === '"') {
        quote = null
      } else {
        current += ch
      }
      continue
    }

    // Unquoted state
    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current)
        current = ''
        inToken = false
      }
      continue
    }

    // Handle $'...' ANSI-C quoting
    if (ch === '$' && normalized[i + 1] === "'") {
      quote = "'"
      inToken = true
      i++
      continue
    }

    if (ch === "'" || ch === '"') {
      quote = ch
      inToken = true
      continue
    }

    if (ch === '\\' && i + 1 < normalized.length) {
      current += normalized[i + 1]
      inToken = true
      i++
      continue
    }

    current += ch
    inToken = true
  }

  if (inToken) {
    tokens.push(current)
  }

  return tokens
}

function isPlaceholderToken(val: string): boolean {
  const trimmed = val.trim()
  if (!trimmed) return true
  return (
    /^<[^>]+>$/.test(trimmed) ||
    /^\$\{?[A-Z0-9_]+\}?$/i.test(trimmed) ||
    /^(your[_-]?api[_-]?key|api[_-]?key|token|xxx+|\*+)$/i.test(trimmed)
  )
}

function templatizeJsonBody(
  node: unknown,
  extracted: { apiKey: string; replacedQuery: boolean; replacedCount: boolean },
  depth = 0
): unknown {
  if (depth > 3 || node === null || typeof node !== 'object') {
    return node
  }
  if (Array.isArray(node)) {
    return node.map((item) => templatizeJsonBody(item, extracted, depth + 1))
  }

  const out: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(node as Record<string, unknown>)) {
    if (typeof val === 'string' && QUERY_KEY_RE.test(key) && !extracted.replacedQuery) {
      out[key] = '{{query}}'
      extracted.replacedQuery = true
      continue
    }
    if (
      (typeof val === 'number' || (typeof val === 'string' && /^\d+$/.test(val.trim()))) &&
      COUNT_KEY_RE.test(key) &&
      !extracted.replacedCount
    ) {
      out[key] = '{{maxResults}}'
      extracted.replacedCount = true
      continue
    }
    if (typeof val === 'string' && API_KEY_FIELD_RE.test(key)) {
      if (!extracted.apiKey && !isPlaceholderToken(val)) {
        extracted.apiKey = val.trim()
      }
      out[key] = '{{apiKey}}'
      continue
    }
    out[key] = templatizeJsonBody(val, extracted, depth + 1)
  }
  return out
}

/**
 * Parse a copied `curl` command into a declarative custom search provider draft.
 */
export function parseCurlCommand(rawCurl: string): ParsedCurlDraft {
  const tokens = tokenizeCurlCommand(rawCurl)
  if (tokens.length === 0) {
    throw new Error('请输入有效的 cURL 命令')
  }

  let idx = 0
  if (/^curl(\.exe)?$/i.test(tokens[0])) {
    idx = 1
  }

  let rawUrl = ''
  let explicitMethod: 'GET' | 'POST' | null = null
  let forceGet = false
  const headers: Record<string, string> = {}
  const dataParts: string[] = []
  let extractedApiKey = ''
  const warnings: string[] = []

  const takeValue = (currentFlag: string): string => {
    if (idx + 1 >= tokens.length) {
      throw new Error(`参数 ${currentFlag} 缺少取值`)
    }
    idx += 1
    return tokens[idx]
  }

  for (; idx < tokens.length; idx++) {
    const tok = tokens[idx]

    if (tok === '-X' || tok === '--request') {
      const m = takeValue(tok).toUpperCase()
      if (m === 'GET' || m === 'POST') {
        explicitMethod = m
      } else {
        warnings.push(`检测到 HTTP 方法 ${m}，已回退为 POST`)
        explicitMethod = 'POST'
      }
      continue
    }

    if (tok === '-G' || tok === '--get') {
      forceGet = true
      continue
    }

    if (tok === '--url') {
      rawUrl = takeValue(tok)
      continue
    }

    if (tok === '-H' || tok === '--header') {
      const headerLine = takeValue(tok)
      const colonIdx = headerLine.indexOf(':')
      if (colonIdx > 0) {
        const name = headerLine.slice(0, colonIdx).trim()
        let value = headerLine.slice(colonIdx + 1).trim()
        if (!SKIP_HEADER_RE.test(name)) {
          if (AUTH_HEADER_RE.test(name)) {
            if (/^bearer\s+/i.test(value)) {
              const tokenVal = value.replace(/^bearer\s+/i, '').trim()
              if (!extractedApiKey && !isPlaceholderToken(tokenVal)) {
                extractedApiKey = tokenVal
              }
              value = 'Bearer {{apiKey}}'
            } else {
              if (!extractedApiKey && !isPlaceholderToken(value)) {
                extractedApiKey = value
              }
              value = '{{apiKey}}'
            }
          }
          headers[name] = value
        }
      }
      continue
    }

    if (
      tok === '-d' ||
      tok === '--data' ||
      tok === '--data-raw' ||
      tok === '--data-binary' ||
      tok === '--data-ascii' ||
      tok === '--data-urlencode'
    ) {
      dataParts.push(takeValue(tok))
      continue
    }

    if (tok === '--json') {
      dataParts.push(takeValue(tok))
      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
        headers['Content-Type'] = 'application/json'
      }
      continue
    }

    // Ignore common flags that take one argument
    if (
      tok === '-u' ||
      tok === '--user' ||
      tok === '-A' ||
      tok === '--user-agent' ||
      tok === '-e' ||
      tok === '--referer' ||
      tok === '-b' ||
      tok === '--cookie' ||
      tok === '-o' ||
      tok === '--output' ||
      tok === '-m' ||
      tok === '--max-time' ||
      tok === '--connect-timeout' ||
      tok === '-x' ||
      tok === '--proxy'
    ) {
      if (idx + 1 < tokens.length) idx += 1
      continue
    }

    // Skip single-token flags (-s, -S, -L, -i, -v, --location, --compressed, etc.)
    if (tok.startsWith('-')) {
      continue
    }

    if (!rawUrl && /^https?:\/\//i.test(tok)) {
      rawUrl = tok
    } else if (!rawUrl && /^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(tok)) {
      rawUrl = `https://${tok}`
    }
  }

  if (!rawUrl) {
    throw new Error('未能从 cURL 命令中解析出请求 URL')
  }

  let parsedUrl: URL
  try {
    parsedUrl = new URL(rawUrl)
  } catch {
    throw new Error(`解析到的 URL 无效：${rawUrl}`)
  }

  const customMethod: 'GET' | 'POST' = forceGet
    ? 'GET'
    : explicitMethod ?? (dataParts.length > 0 ? 'POST' : 'GET')

  const queryParams: Record<string, string> = {}
  let replacedQuery = false
  let replacedCount = false

  for (const [k, v] of parsedUrl.searchParams.entries()) {
    if (QUERY_KEY_RE.test(k) && !replacedQuery) {
      queryParams[k] = '{{query}}'
      replacedQuery = true
    } else if (COUNT_KEY_RE.test(k) && !replacedCount) {
      queryParams[k] = '{{maxResults}}'
      replacedCount = true
    } else if (API_KEY_FIELD_RE.test(k)) {
      if (!extractedApiKey && !isPlaceholderToken(v)) {
        extractedApiKey = v.trim()
      }
      queryParams[k] = '{{apiKey}}'
    } else {
      queryParams[k] = v
    }
  }

  const baseUrl = `${parsedUrl.origin}${parsedUrl.pathname}`.replace(/\/+$/, '')

  let bodyTemplate: string | undefined
  if (dataParts.length > 0) {
    const joined = dataParts.join('&').trim()
    if (customMethod === 'GET') {
      const formParams = new URLSearchParams(joined)
      for (const [k, v] of formParams.entries()) {
        if (QUERY_KEY_RE.test(k) && !replacedQuery) {
          queryParams[k] = '{{query}}'
          replacedQuery = true
        } else if (COUNT_KEY_RE.test(k) && !replacedCount) {
          queryParams[k] = '{{maxResults}}'
          replacedCount = true
        } else {
          queryParams[k] = v
        }
      }
    } else {
      try {
        const parsedJson = JSON.parse(joined) as unknown
        const tracker = {
          apiKey: extractedApiKey,
          replacedQuery,
          replacedCount
        }
        const templated = templatizeJsonBody(parsedJson, tracker)
        extractedApiKey = tracker.apiKey
        replacedQuery = tracker.replacedQuery
        replacedCount = tracker.replacedCount
        bodyTemplate = JSON.stringify(templated, null, 2)
      } catch {
        bodyTemplate = joined
        warnings.push('请求体不是标准 JSON，已原样保留，请手动将搜索关键词替换为 {{query}}')
      }
    }
  }

  if (!replacedQuery) {
    warnings.push('未自动识别到搜索词字段，请在 Body 模板或查询参数中将关键词替换为 {{query}}')
  }

  const customConfig: WebSearchCustomConfig = {}
  if (Object.keys(headers).length > 0) {
    customConfig.headers = headers
  }
  if (Object.keys(queryParams).length > 0) {
    customConfig.queryParams = queryParams
  }
  if (bodyTemplate) {
    customConfig.bodyTemplate = bodyTemplate
  }

  return {
    baseUrl,
    customMethod,
    apiKey: extractedApiKey,
    customConfig,
    warnings
  }
}
