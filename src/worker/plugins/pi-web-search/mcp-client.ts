import type {
  McpDiscoveredTool,
  WebSearchProviderConfig,
  WebSearchResultItem
} from '../../../shared/pi-web-search-types'
import {
  cleanSnippet,
  detectResponseSchema,
  getByDotPath,
  parseGenericResultList,
  renderTemplateString
} from './custom-engine'

export const DEFAULT_EXA_MCP_URL = 'https://mcp.exa.ai/mcp'

interface JsonRpcResponse {
  jsonrpc?: string
  id?: string | number | null
  result?: Record<string, unknown>
  error?: {
    code?: number
    message?: string
    data?: unknown
  }
}

let rpcSeq = 1
function nextRpcId(): number {
  rpcSeq = (rpcSeq % 1_000_000) + 1
  return rpcSeq
}

function parseSseOrJsonRpc(rawText: string, contentType: string): JsonRpcResponse {
  const trimmed = rawText.trim()
  if (!trimmed) {
    throw new Error('MCP 服务返回了空响应')
  }

  const isSse =
    contentType.toLowerCase().includes('text/event-stream') ||
    /^event:|^data:/m.test(trimmed)

  if (!isSse) {
    return JSON.parse(trimmed) as JsonRpcResponse
  }

  // Parse SSE stream: collect all `data:` JSON frames and return the JSON-RPC payload
  const lines = trimmed.split(/\r?\n/)
  const payloads: JsonRpcResponse[] = []
  let dataBuf: string[] = []

  const flush = () => {
    if (dataBuf.length === 0) return
    const joined = dataBuf.join('\n').trim()
    dataBuf = []
    if (!joined || joined === '[DONE]') return
    try {
      const parsed = JSON.parse(joined) as JsonRpcResponse
      if (parsed && typeof parsed === 'object') {
        payloads.push(parsed)
      }
    } catch {
      // Ignore non-JSON SSE control frames
    }
  }

  for (const line of lines) {
    if (line.startsWith('data:')) {
      dataBuf.push(line.slice(5).trimStart())
    } else if (line.trim() === '') {
      flush()
    }
  }
  flush()

  // Prefer the last frame that carries a result or error
  for (let i = payloads.length - 1; i >= 0; i--) {
    if (payloads[i].result !== undefined || payloads[i].error !== undefined) {
      return payloads[i]
    }
  }

  if (payloads.length > 0) {
    return payloads[payloads.length - 1]
  }

  throw new Error(`无法从 MCP SSE 响应中解析 JSON-RPC 结果：${trimmed.slice(0, 220)}`)
}

function buildMcpHeaders(
  apiKey: string,
  customHeaders?: Record<string, string>,
  isExa = false,
  sessionId?: string
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream'
  }

  const vars = {
    query: '',
    maxResults: 5,
    topic: 'general' as const,
    apiKey: apiKey.trim()
  }

  if (customHeaders && Object.keys(customHeaders).length > 0) {
    for (const [k, v] of Object.entries(customHeaders)) {
      const key = k.trim()
      if (!key) continue
      const rendered = renderTemplateString(v, vars).trim()
      if (!rendered || rendered === 'Bearer') continue
      headers[key] = rendered
    }
  } else if (apiKey.trim()) {
    if (isExa) {
      headers['x-api-key'] = apiKey.trim()
    } else {
      headers.Authorization = `Bearer ${apiKey.trim()}`
    }
  }

  if (sessionId) {
    headers['Mcp-Session-Id'] = sessionId
  }

  return headers
}

async function sendMcpRpcRequest(
  endpointUrl: string,
  method: string,
  params: Record<string, unknown>,
  headers: Record<string, string>,
  signal: AbortSignal
): Promise<{ response: JsonRpcResponse; sessionId?: string; status: number }> {
  const id = nextRpcId()
  const res = await fetch(endpointUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id,
      method,
      params
    }),
    signal
  })

  const sessionId = res.headers.get('mcp-session-id') ?? undefined
  const contentType = res.headers.get('content-type') ?? ''
  const text = await res.text()

  if (!res.ok) {
    throw new McpHttpError(res.status, text.slice(0, 280))
  }

  const parsed = parseSseOrJsonRpc(text, contentType)
  return { response: parsed, sessionId, status: res.status }
}

class McpHttpError extends Error {
  status: number
  constructor(status: number, body: string) {
    super(`MCP HTTP ${status}: ${body}`)
    this.status = status
  }
}

/**
 * Call an MCP JSON-RPC method over Streamable HTTP.
 * Automatically falls back to an `initialize` handshake if the server requires a session ID.
 */
async function callMcpWithAutoSession(
  endpointUrl: string,
  method: string,
  params: Record<string, unknown>,
  apiKey: string,
  customHeaders: Record<string, string> | undefined,
  isExa: boolean,
  signal: AbortSignal
): Promise<Record<string, unknown>> {
  const initialHeaders = buildMcpHeaders(apiKey, customHeaders, isExa)

  const runDirect = async (headers: Record<string, string>) => {
    const { response } = await sendMcpRpcRequest(endpointUrl, method, params, headers, signal)
    if (response.error) {
      throw new Error(
        `MCP 错误 (${response.error.code ?? 'unknown'}): ${response.error.message ?? '未知错误'}`
      )
    }
    return response.result ?? {}
  }

  try {
    return await runDirect(initialHeaders)
  } catch (err) {
    // Retry once with explicit MCP initialize handshake if server rejected stateless call
    const shouldHandshake =
      (err instanceof McpHttpError && (err.status === 400 || err.status === 404 || err.status === 406)) ||
      (err instanceof Error && /session|initializ/i.test(err.message))

    if (!shouldHandshake || signal.aborted) {
      throw err
    }

    const init = await sendMcpRpcRequest(
      endpointUrl,
      'initialize',
      {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'pi-desktop-web-search', version: '0.2.0' }
      },
      initialHeaders,
      signal
    )

    const sessionHeaders = buildMcpHeaders(apiKey, customHeaders, isExa, init.sessionId)
    // Best-effort notifications/initialized
    fetch(endpointUrl, {
      method: 'POST',
      headers: sessionHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      signal
    }).catch(() => undefined)

    return runDirect(sessionHeaders)
  }
}

/**
 * Parse Exa MCP / general MCP text output into structured WebSearchResultItem[].
 */
export function parseMcpToolResultText(
  result: Record<string, unknown>,
  maxResults: number
): { results: WebSearchResultItem[]; answer?: string } {
  // 1. Check structuredContent if present
  if (result.structuredContent && typeof result.structuredContent === 'object') {
    const detected = detectResponseSchema(result.structuredContent)
    if (detected) {
      const list = detected.resultsPath
        ? getByDotPath(result.structuredContent, detected.resultsPath)
        : result.structuredContent
      if (Array.isArray(list)) {
        const parsed = parseGenericResultList(list, maxResults, detected)
        if (parsed.length > 0) return { results: parsed }
      }
    }
  }

  // 2. Collect text blocks from MCP content array
  const contentBlocks = Array.isArray(result.content) ? result.content : []
  const textParts: string[] = []
  for (const block of contentBlocks) {
    if (block && typeof block === 'object') {
      const rec = block as Record<string, unknown>
      if (typeof rec.text === 'string' && rec.text.trim()) {
        textParts.push(rec.text.trim())
      }
    }
  }
  const fullText = textParts.join('\n\n').trim()
  if (!fullText) {
    return { results: [] }
  }

  // 3. Try parsing the text as JSON (many MCP servers return stringified JSON)
  if (fullText.startsWith('{') || fullText.startsWith('[')) {
    try {
      const parsedJson = JSON.parse(fullText) as unknown
      if (Array.isArray(parsedJson)) {
        const items = parseGenericResultList(parsedJson, maxResults)
        if (items.length > 0) return { results: items }
      } else if (parsedJson && typeof parsedJson === 'object') {
        const detected = detectResponseSchema(parsedJson)
        if (detected) {
          const list = detected.resultsPath
            ? getByDotPath(parsedJson, detected.resultsPath)
            : parsedJson
          if (Array.isArray(list)) {
            const items = parseGenericResultList(list, maxResults, detected)
            if (items.length > 0) return { results: items }
          }
        }
      }
    } catch {
      // Not valid JSON, continue to text block parsing
    }
  }

  // 4. Parse Exa MCP `Title: ... / URL: ... / Published Date: ... / Text: ...` blocks
  const exaItems = parseExaStyleBlocks(fullText, maxResults)
  if (exaItems.length > 0) {
    return { results: exaItems }
  }

  // 5. Parse Markdown link items: `- [Title](https://...)` or `1. **[Title](https://...)**`
  const mdItems = parseMarkdownLinkItems(fullText, maxResults)
  if (mdItems.length > 0) {
    return { results: mdItems }
  }

  // 6. Fallback: preserve raw MCP text as answer + one synthetic item if URL exists
  const firstUrl = fullText.match(/https?:\/\/[^\s)>"']+/)?.[0] ?? ''
  return {
    answer: cleanSnippet(fullText, 1200),
    results: firstUrl
      ? [
          {
            title: 'MCP 搜索结果',
            url: firstUrl,
            snippet: cleanSnippet(fullText, 460)
          }
        ]
      : []
  }
}

function parseExaStyleBlocks(text: string, maxResults: number): WebSearchResultItem[] {
  // Exa MCP separates entries by `Title:` at line starts
  const normalized = text.replace(/\r\n/g, '\n')
  if (!/^Title:\s*/m.test(normalized)) {
    return []
  }

  const chunks = normalized.split(/(?=^Title:\s*)/m).filter((c) => c.trim().startsWith('Title:'))
  const items: WebSearchResultItem[] = []

  for (const chunk of chunks) {
    const titleMatch = chunk.match(/^Title:\s*(.+)$/m)
    const urlMatch = chunk.match(/^URL:\s*(https?:\/\/\S+)$/im)
    const dateMatch = chunk.match(/^Published Date:\s*(.+)$/im)
    const authorMatch = chunk.match(/^Author:\s*(.+)$/im)
    const textMatch = chunk.match(/^(?:Text|Summary|Highlights|Snippet):\s*([\s\S]+)$/im)

    const title = titleMatch?.[1]?.trim() ?? ''
    const url = urlMatch?.[1]?.trim() ?? ''
    if (!title && !url) continue

    const snippet = cleanSnippet(textMatch?.[1] ?? '')
    const publishedDate = dateMatch?.[1]?.trim() || undefined
    const source = authorMatch?.[1]?.trim() || extractHostname(url)

    items.push({
      title: title || url,
      url,
      snippet,
      publishedDate,
      source
    })
    if (items.length >= maxResults) break
  }

  return items
}

function parseMarkdownLinkItems(text: string, maxResults: number): WebSearchResultItem[] {
  const items: WebSearchResultItem[] = []
  const seenUrls = new Set<string>()
  const lines = text.replace(/\r\n/g, '\n').split('\n')

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const match = line.match(/\[([^\]]{2,200})\]\((https?:\/\/[^)\s]+)\)/)
    if (!match) continue
    const title = match[1].replace(/\*\*/g, '').trim()
    const url = match[2].trim()
    if (seenUrls.has(url)) continue
    seenUrls.add(url)

    // Collect trailing snippet on same line or next non-link lines
    const afterLink = line.slice((match.index ?? 0) + match[0].length).replace(/^[\s\-—:：*]+/, '')
    const extraLines: string[] = afterLink ? [afterLink] : []
    for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
      const nextLine = lines[j].trim()
      if (!nextLine) break
      if (/\[([^\]]+)\]\(https?:\/\//.test(nextLine) || /^#+\s/.test(nextLine)) break
      extraLines.push(nextLine)
    }

    items.push({
      title,
      url,
      snippet: cleanSnippet(extraLines.join(' ')),
      source: extractHostname(url)
    })
    if (items.length >= maxResults) break
  }

  return items
}

function extractHostname(url: string): string | undefined {
  if (!url) return undefined
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return undefined
  }
}

export async function executeExaMcpSearch(
  provider: WebSearchProviderConfig,
  query: string,
  maxResults: number,
  signal: AbortSignal
): Promise<{ results: WebSearchResultItem[]; answer?: string }> {
  const endpoint = provider.baseUrl.trim() || DEFAULT_EXA_MCP_URL
  const result = await callMcpWithAutoSession(
    endpoint,
    'tools/call',
    {
      name: 'web_search_exa',
      arguments: {
        query,
        numResults: Math.min(20, Math.max(1, maxResults))
      }
    },
    provider.apiKey,
    undefined,
    true,
    signal
  )

  if (result.isError === true) {
    const errText = extractFirstText(result)
    throw new Error(`Exa MCP 搜索报错：${errText || '未知错误'}`)
  }

  return parseMcpToolResultText(result, maxResults)
}

export async function executeGenericMcpSearch(
  provider: WebSearchProviderConfig,
  query: string,
  maxResults: number,
  signal: AbortSignal
): Promise<{ results: WebSearchResultItem[]; answer?: string }> {
  const endpoint = provider.baseUrl.trim()
  if (!endpoint) {
    throw new Error('未配置远程 MCP Server URL')
  }
  const mcpCfg = provider.mcpConfig
  const toolName = mcpCfg?.toolName?.trim()
  if (!toolName) {
    throw new Error('未配置 MCP 搜索工具名（可先点击「探测工具」自动选择）')
  }

  const queryParam = mcpCfg?.queryParam?.trim() || 'query'
  const args: Record<string, unknown> = {
    ...(mcpCfg?.extraArgs ?? {}),
    [queryParam]: query
  }
  if (mcpCfg?.maxResultsParam?.trim()) {
    args[mcpCfg.maxResultsParam.trim()] = maxResults
  }

  const result = await callMcpWithAutoSession(
    endpoint,
    'tools/call',
    {
      name: toolName,
      arguments: args
    },
    provider.apiKey,
    mcpCfg?.headers,
    false,
    signal
  )

  if (result.isError === true) {
    const errText = extractFirstText(result)
    throw new Error(`MCP 工具 ${toolName} 报错：${errText || '未知错误'}`)
  }

  return parseMcpToolResultText(result, maxResults)
}

export async function discoverMcpTools(
  endpointUrl: string,
  apiKey: string,
  customHeaders: Record<string, string> | undefined,
  signal: AbortSignal
): Promise<McpDiscoveredTool[]> {
  const url = endpointUrl.trim()
  if (!url) {
    throw new Error('请先填写远程 MCP Server URL')
  }
  const isExa = /mcp\.exa\.ai/i.test(url)
  const result = await callMcpWithAutoSession(
    url,
    'tools/list',
    {},
    apiKey,
    customHeaders,
    isExa,
    signal
  )

  const rawTools = Array.isArray(result.tools) ? result.tools : []
  const discovered: McpDiscoveredTool[] = []

  for (const raw of rawTools) {
    if (!raw || typeof raw !== 'object') continue
    const rec = raw as Record<string, unknown>
    const name = typeof rec.name === 'string' ? rec.name.trim() : ''
    if (!name) continue
    const schema = (rec.inputSchema ?? rec.input_schema) as Record<string, unknown> | undefined
    const propsObj = schema?.properties as Record<string, unknown> | undefined
    const reqArr = Array.isArray(schema?.required)
      ? schema.required.filter((r): r is string => typeof r === 'string')
      : undefined

    discovered.push({
      name,
      description: typeof rec.description === 'string' ? rec.description.trim() : undefined,
      inputProperties: propsObj ? Object.keys(propsObj) : undefined,
      requiredProperties: reqArr
    })
  }

  return discovered
}

/**
 * Fallback webpage fetcher using Exa MCP (`crawling_exa` / `web_fetch_exa`).
 */
export async function fetchPageViaExaMcp(
  targetUrl: string,
  apiKey: string,
  signal: AbortSignal
): Promise<{ title?: string; content: string } | null> {
  const toolCandidates: Array<{ name: string; arguments: Record<string, unknown> }> = [
    { name: 'web_fetch_exa', arguments: { url: targetUrl } },
    { name: 'crawling_exa', arguments: { url: targetUrl } }
  ]

  for (const candidate of toolCandidates) {
    try {
      const result = await callMcpWithAutoSession(
        DEFAULT_EXA_MCP_URL,
        'tools/call',
        candidate,
        apiKey,
        undefined,
        true,
        signal
      )
      if (result.isError === true) continue
      const text = extractFirstText(result)
      if (text && text.length >= 80) {
        const titleMatch = text.match(/^Title:\s*(.+)$/m)
        return {
          title: titleMatch?.[1]?.trim(),
          content: text
        }
      }
    } catch {
      if (signal.aborted) break
    }
  }

  return null
}

function extractFirstText(result: Record<string, unknown>): string {
  const contentBlocks = Array.isArray(result.content) ? result.content : []
  const parts: string[] = []
  for (const block of contentBlocks) {
    if (block && typeof block === 'object') {
      const text = (block as Record<string, unknown>).text
      if (typeof text === 'string' && text.trim()) {
        parts.push(text.trim())
      }
    }
  }
  return parts.join('\n\n').trim()
}
