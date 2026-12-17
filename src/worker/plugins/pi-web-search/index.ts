import {
  DEFAULT_PI_WEB_FETCH_CONFIG,
  DEFAULT_PI_WEB_SEARCH_CONFIG,
  WEB_SEARCH_PROVIDER_PRESETS,
  type McpDiscoveredTool,
  type PiWebFetchConfig,
  type PiWebFetchToolDetails,
  type PiWebSearchConfig,
  type PiWebSearchConfigPatch,
  type PiWebSearchToolDetails,
  type WebSearchAttemptLog,
  type WebSearchCustomConfig,
  type WebSearchDetectedSchema,
  type WebSearchMcpConfig,
  type WebSearchProviderConfig,
  type WebSearchProviderInput,
  type WebSearchProviderType,
  type WebSearchResultItem,
  type WebSearchTestResult
} from '../../../shared/pi-web-search-types'
import type {
  AppToolDefinition,
  WorkerPlugin,
  WorkerPluginContext
} from '../../../shared/plugin-types'
import { fetchSingleWebContent } from './content-fetcher'
import {
  executeCustomHttpSearch,
  parseGenericResultList
} from './custom-engine'
import {
  DEFAULT_EXA_MCP_URL,
  discoverMcpTools,
  executeExaMcpSearch,
  executeGenericMcpSearch
} from './mcp-client'

const STORAGE_CONFIG_KEY = 'config'

const VALID_PROVIDER_TYPES = new Set<WebSearchProviderType>([
  'exa_mcp',
  'doubao',
  'deepseek',
  'zhihu',
  'keenable',
  'tinyfish',
  'tavily',
  'bocha',
  'exa',
  'serper',
  'brave',
  'searxng',
  'mcp',
  'custom'
])

function clampInt(val: unknown, fallback: number, min: number, max: number): number {
  const n = Number(val)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

function normalizeUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '')
}

function normalizeStringRecord(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim()
    if (!key || v === undefined || v === null) continue
    out[key] = String(v)
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function cleanOptionalString(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined
  const trimmed = val.trim()
  return trimmed ? trimmed : undefined
}

function normalizeCustomConfig(raw?: WebSearchCustomConfig | null): WebSearchCustomConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const next: WebSearchCustomConfig = {
    headers: normalizeStringRecord(raw.headers),
    queryParams: normalizeStringRecord(raw.queryParams),
    bodyTemplate: cleanOptionalString(raw.bodyTemplate),
    resultsPath: cleanOptionalString(raw.resultsPath),
    titlePath: cleanOptionalString(raw.titlePath),
    urlPath: cleanOptionalString(raw.urlPath),
    snippetPath: cleanOptionalString(raw.snippetPath),
    datePath: cleanOptionalString(raw.datePath),
    sourcePath: cleanOptionalString(raw.sourcePath),
    answerPath: cleanOptionalString(raw.answerPath),
    errorPath: cleanOptionalString(raw.errorPath)
  }
  const hasAny = Object.values(next).some((v) => v !== undefined)
  return hasAny ? next : undefined
}

function normalizeMcpConfig(raw?: WebSearchMcpConfig | null): WebSearchMcpConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const toolName = cleanOptionalString(raw.toolName) ?? ''
  const queryParam = cleanOptionalString(raw.queryParam)
  const maxResultsParam = cleanOptionalString(raw.maxResultsParam)
  const headers = normalizeStringRecord(raw.headers)
  const extraArgs =
    raw.extraArgs && typeof raw.extraArgs === 'object' && !Array.isArray(raw.extraArgs)
      ? (raw.extraArgs as Record<string, unknown>)
      : undefined

  if (!toolName && !queryParam && !maxResultsParam && !headers && !extraArgs) {
    return undefined
  }
  return {
    toolName,
    queryParam,
    maxResultsParam,
    extraArgs,
    headers
  }
}

function normalizeFetchConfig(raw?: Partial<PiWebFetchConfig> | null): PiWebFetchConfig {
  return {
    enabled:
      typeof raw?.enabled === 'boolean' ? raw.enabled : DEFAULT_PI_WEB_FETCH_CONFIG.enabled,
    defaultMaxChars: clampInt(
      raw?.defaultMaxChars,
      DEFAULT_PI_WEB_FETCH_CONFIG.defaultMaxChars,
      2000,
      60000
    ),
    timeoutSeconds: clampInt(
      raw?.timeoutSeconds,
      DEFAULT_PI_WEB_FETCH_CONFIG.timeoutSeconds,
      5,
      60
    ),
    enableJinaFallback:
      typeof raw?.enableJinaFallback === 'boolean'
        ? raw.enableJinaFallback
        : DEFAULT_PI_WEB_FETCH_CONFIG.enableJinaFallback,
    jinaApiKey: typeof raw?.jinaApiKey === 'string' ? raw.jinaApiKey.trim() : '',
    enableExaFallback:
      typeof raw?.enableExaFallback === 'boolean'
        ? raw.enableExaFallback
        : DEFAULT_PI_WEB_FETCH_CONFIG.enableExaFallback,
    enablePdfExtraction:
      typeof raw?.enablePdfExtraction === 'boolean'
        ? raw.enablePdfExtraction
        : DEFAULT_PI_WEB_FETCH_CONFIG.enablePdfExtraction
  }
}

function createZeroConfigExaProvider(now: number): WebSearchProviderConfig {
  const preset = WEB_SEARCH_PROVIDER_PRESETS.exa_mcp
  return {
    id: 'ws-exa-mcp-default',
    name: preset.defaultName,
    type: 'exa_mcp',
    enabled: true,
    baseUrl: DEFAULT_EXA_MCP_URL,
    apiKey: '',
    customMethod: 'POST',
    note: '开箱即用免 Key 兜底源，可拖拽调序或关闭',
    createdAt: now,
    updatedAt: now
  }
}

function normalizeProvider(
  raw: Partial<WebSearchProviderConfig>,
  index: number
): WebSearchProviderConfig {
  const now = Date.now()
  const type: WebSearchProviderType =
    raw.type && VALID_PROVIDER_TYPES.has(raw.type) ? raw.type : 'tavily'
  const preset = WEB_SEARCH_PROVIDER_PRESETS[type]
  const id =
    typeof raw.id === 'string' && raw.id.trim()
      ? raw.id.trim()
      : `ws-${type}-${now.toString(36)}-${index}`
  const name =
    typeof raw.name === 'string' && raw.name.trim()
      ? raw.name.trim()
      : preset.defaultName
  const baseUrl =
    typeof raw.baseUrl === 'string' && raw.baseUrl.trim()
      ? normalizeUrl(raw.baseUrl)
      : preset.defaultBaseUrl

  return {
    id,
    name,
    type,
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
    baseUrl,
    apiKey: typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '',
    customMethod: raw.customMethod === 'GET' ? 'GET' : 'POST',
    customConfig: normalizeCustomConfig(raw.customConfig),
    mcpConfig: normalizeMcpConfig(raw.mcpConfig),
    note: cleanOptionalString(raw.note),
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : now
  }
}

function normalizeConfig(raw?: Partial<PiWebSearchConfig> | null): PiWebSearchConfig {
  const providers = Array.isArray(raw?.providers)
    ? (raw.providers as unknown[])
        .filter((p): p is Partial<WebSearchProviderConfig> => Boolean(p && typeof p === 'object'))
        .map((p, idx) => normalizeProvider(p, idx))
    : []

  return {
    providers,
    defaultMaxResults: clampInt(
      raw?.defaultMaxResults,
      DEFAULT_PI_WEB_SEARCH_CONFIG.defaultMaxResults,
      1,
      15
    ),
    timeoutSeconds: clampInt(
      raw?.timeoutSeconds,
      DEFAULT_PI_WEB_SEARCH_CONFIG.timeoutSeconds,
      5,
      60
    ),
    autoFallback:
      typeof raw?.autoFallback === 'boolean'
        ? raw.autoFallback
        : DEFAULT_PI_WEB_SEARCH_CONFIG.autoFallback,
    zeroConfigSeeded: Boolean(raw?.zeroConfigSeeded),
    fetchConfig: normalizeFetchConfig(raw?.fetchConfig)
  }
}

function createLinkedAbortSignal(
  timeoutMs: number,
  outerSignal?: AbortSignal
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort(new Error(`请求超时 (${Math.round(timeoutMs / 1000)}s)`))
  }, timeoutMs)

  const onOuterAbort = () => {
    controller.abort(outerSignal?.reason ?? new Error('请求已中止'))
  }
  if (outerSignal) {
    if (outerSignal.aborted) {
      onOuterAbort()
    } else {
      outerSignal.addEventListener('abort', onOuterAbort, { once: true })
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      if (outerSignal) {
        outerSignal.removeEventListener('abort', onOuterAbort)
      }
    }
  }
}

interface ProviderSearchResponse {
  results: WebSearchResultItem[]
  answer?: string
  detectedSchema?: WebSearchDetectedSchema
  rawPreview?: string
}

async function executeProviderSearch(
  provider: WebSearchProviderConfig,
  query: string,
  maxResults: number,
  topic: 'general' | 'news',
  signal: AbortSignal,
  includeDebugPreview = false
): Promise<ProviderSearchResponse> {
  const preset = WEB_SEARCH_PROVIDER_PRESETS[provider.type]
  const baseUrl = normalizeUrl(provider.baseUrl || preset.defaultBaseUrl)
  const apiKey = provider.apiKey.trim()

  if (!baseUrl) {
    throw new Error('未配置搜索接口 URL')
  }
  if (preset.requiresKey && !apiKey) {
    throw new Error('未配置 API Key')
  }

  switch (provider.type) {
    case 'exa_mcp': {
      return executeExaMcpSearch(provider, query, maxResults, signal)
    }

    case 'mcp': {
      return executeGenericMcpSearch(provider, query, maxResults, signal)
    }

    case 'doubao': {
      const endpoint = /\/web_search$/i.test(baseUrl)
        ? baseUrl
        : `${baseUrl}/search_api/web_search`
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${apiKey}`,
          'X-Traffic-Tag': 'custom_search_client'
        },
        body: JSON.stringify({
          Query: query,
          SearchType: 'web',
          Count: Math.min(50, Math.max(1, maxResults)),
          NeedSummary: true
        }),
        signal
      })
      const text = await res.text()
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 260)}`)
      }
      const json = JSON.parse(text) as Record<string, unknown>
      const meta = json.ResponseMetadata as Record<string, unknown> | undefined
      const metaErr = meta?.Error as Record<string, unknown> | string | null | undefined
      if (metaErr) {
        const msg =
          typeof metaErr === 'string'
            ? metaErr
            : `${String(metaErr.Code ?? '')} ${String(metaErr.Message ?? JSON.stringify(metaErr))}`.trim()
        throw new Error(`豆包搜索错误：${msg}`)
      }
      const resultObj = (json.Result ?? json.result ?? {}) as Record<string, unknown>
      const rawResults = Array.isArray(resultObj.WebResults)
        ? resultObj.WebResults
        : Array.isArray(resultObj.Documents)
          ? resultObj.Documents
          : Array.isArray(resultObj.web_results)
            ? resultObj.web_results
            : []
      return {
        results: parseGenericResultList(rawResults, maxResults, {
          titlePath: 'Title|title',
          urlPath: 'Url|url',
          snippetPath: 'Summary|Snippet|Content|summary|snippet',
          datePath: 'PublishTime|publish_time',
          sourcePath: 'SiteName|site_name'
        })
      }
    }

    case 'deepseek': {
      const endpoint = /\/tools\/search$/i.test(baseUrl)
        ? baseUrl
        : /\/v1$/i.test(baseUrl)
          ? `${baseUrl}/tools/search`
          : `${baseUrl}/v1/tools/search`
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          query: query.slice(0, 128),
          count: Math.min(50, Math.max(1, maxResults)),
          need_content: false
        }),
        signal
      })
      const text = await res.text()
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 260)}`)
      }
      const json = JSON.parse(text) as Record<string, unknown>
      const rawResults = Array.isArray(json.results) ? json.results : []
      return {
        results: parseGenericResultList(rawResults, maxResults)
      }
    }

    case 'zhihu': {
      const endpoint = /\/(global_search|zhihu_search)$/i.test(baseUrl)
        ? baseUrl
        : `${baseUrl}/api/v1/content/global_search`
      const urlObj = new URL(endpoint)
      urlObj.searchParams.set('Query', query)
      urlObj.searchParams.set('Count', String(Math.min(20, Math.max(1, maxResults))))
      const res = await fetch(urlObj.toString(), {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          'X-Request-Timestamp': String(Math.floor(Date.now() / 1000))
        },
        signal
      })
      const text = await res.text()
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 260)}`)
      }
      const json = JSON.parse(text) as Record<string, unknown>
      const code = json.Code ?? json.code
      if (typeof code === 'number' && code !== 0) {
        throw new Error(
          `知乎接口错误 (${code}): ${String(json.Message ?? json.message ?? '未知错误')}`
        )
      }
      const dataObj = (json.Data ?? json.data ?? {}) as Record<string, unknown>
      const rawItems = Array.isArray(dataObj.Items)
        ? dataObj.Items
        : Array.isArray(dataObj.items)
          ? dataObj.items
          : []
      return {
        results: parseGenericResultList(rawItems, maxResults)
      }
    }

    case 'keenable': {
      let endpoint = baseUrl
      if (!apiKey && /\/v1\/search$/i.test(endpoint)) {
        endpoint = `${endpoint}/public`
      } else if (!/\/search(\/public)?$/i.test(endpoint)) {
        endpoint = apiKey ? `${endpoint}/v1/search` : `${endpoint}/v1/search/public`
      }
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json'
      }
      if (apiKey) {
        headers['X-API-Key'] = apiKey
      } else {
        headers['X-Keenable-Title'] = 'Pi-Desktop'
      }
      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          query,
          max_results: Math.min(50, Math.max(1, maxResults))
        }),
        signal
      })
      const text = await res.text()
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 260)}`)
      }
      const json = JSON.parse(text) as Record<string, unknown>
      const rawResults = Array.isArray(json.results) ? json.results : []
      return {
        results: parseGenericResultList(rawResults, maxResults)
      }
    }

    case 'tinyfish': {
      const urlObj = new URL(baseUrl)
      urlObj.searchParams.set('query', query)
      const res = await fetch(urlObj.toString(), {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-API-Key': apiKey
        },
        signal
      })
      const text = await res.text()
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 260)}`)
      }
      const json = JSON.parse(text) as Record<string, unknown>
      const rawResults = Array.isArray(json.results) ? json.results : []
      return {
        results: parseGenericResultList(rawResults, maxResults)
      }
    }

    case 'tavily': {
      const endpoint = /\/search$/i.test(baseUrl) ? baseUrl : `${baseUrl}/search`
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json'
      }
      if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`
      }
      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          api_key: apiKey,
          query,
          max_results: maxResults,
          topic,
          include_answer: true
        }),
        signal
      })
      const text = await res.text()
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 260)}`)
      }
      const json = JSON.parse(text) as Record<string, unknown>
      const rawResults = Array.isArray(json.results) ? json.results : []
      return {
        answer: typeof json.answer === 'string' && json.answer.trim() ? json.answer.trim() : undefined,
        results: parseGenericResultList(rawResults, maxResults)
      }
    }

    case 'bocha': {
      const endpoint = /\/web-search$/i.test(baseUrl) ? baseUrl : `${baseUrl}/v1/web-search`
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          query,
          count: maxResults,
          summary: true
        }),
        signal
      })
      const text = await res.text()
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 260)}`)
      }
      const json = JSON.parse(text) as Record<string, unknown>
      const dataObj = (json.data ?? json) as Record<string, unknown>
      const webPages = (dataObj.webPages ?? json.webPages) as Record<string, unknown> | undefined
      const rawList = Array.isArray(webPages?.value)
        ? webPages.value
        : Array.isArray(dataObj.results)
          ? dataObj.results
          : []
      return {
        results: parseGenericResultList(rawList, maxResults)
      }
    }

    case 'exa': {
      const endpoint = /\/search$/i.test(baseUrl) ? baseUrl : `${baseUrl}/search`
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'x-api-key': apiKey
        },
        body: JSON.stringify({
          query,
          numResults: maxResults,
          contents: {
            text: { maxCharacters: 600 },
            highlights: true
          }
        }),
        signal
      })
      const text = await res.text()
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 260)}`)
      }
      const json = JSON.parse(text) as Record<string, unknown>
      const rawResults = Array.isArray(json.results) ? json.results : []
      return {
        results: parseGenericResultList(rawResults, maxResults)
      }
    }

    case 'serper': {
      let endpoint = baseUrl
      if (topic === 'news' && /\/search$/i.test(endpoint)) {
        endpoint = endpoint.replace(/\/search$/i, '/news')
      } else if (!/\/(search|news)$/i.test(endpoint)) {
        endpoint = `${endpoint}/${topic === 'news' ? 'news' : 'search'}`
      }
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-API-KEY': apiKey
        },
        body: JSON.stringify({
          q: query,
          num: maxResults
        }),
        signal
      })
      const text = await res.text()
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 260)}`)
      }
      const json = JSON.parse(text) as Record<string, unknown>
      const answerBox = json.answerBox as Record<string, unknown> | undefined
      const answer =
        typeof answerBox?.answer === 'string'
          ? answerBox.answer
          : typeof answerBox?.snippet === 'string'
            ? answerBox.snippet
            : undefined
      const rawResults = Array.isArray(json.organic)
        ? json.organic
        : Array.isArray(json.news)
          ? json.news
          : []
      return {
        answer,
        results: parseGenericResultList(rawResults, maxResults)
      }
    }

    case 'brave': {
      const urlObj = new URL(baseUrl)
      urlObj.searchParams.set('q', query)
      urlObj.searchParams.set('count', String(maxResults))
      const res = await fetch(urlObj.toString(), {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-Subscription-Token': apiKey
        },
        signal
      })
      const text = await res.text()
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 260)}`)
      }
      const json = JSON.parse(text) as Record<string, unknown>
      const webObj = json.web as Record<string, unknown> | undefined
      const rawResults = Array.isArray(webObj?.results)
        ? webObj.results
        : Array.isArray(json.results)
          ? json.results
          : []
      return {
        results: parseGenericResultList(rawResults, maxResults)
      }
    }

    case 'searxng': {
      const endpoint = /\/search$/i.test(baseUrl) ? baseUrl : `${baseUrl}/search`
      const urlObj = new URL(endpoint)
      urlObj.searchParams.set('q', query)
      urlObj.searchParams.set('format', 'json')
      if (topic === 'news') {
        urlObj.searchParams.set('categories', 'news')
      }
      const headers: Record<string, string> = {
        Accept: 'application/json'
      }
      if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`
      }
      const res = await fetch(urlObj.toString(), {
        method: 'GET',
        headers,
        signal
      })
      const text = await res.text()
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 260)}`)
      }
      const json = JSON.parse(text) as Record<string, unknown>
      const rawResults = Array.isArray(json.results) ? json.results : []
      return {
        results: parseGenericResultList(rawResults, maxResults)
      }
    }

    case 'custom': {
      return executeCustomHttpSearch(
        provider,
        query,
        maxResults,
        topic,
        signal,
        includeDebugPreview
      )
    }
  }
}

export function createPiWebSearchWorkerPlugin(): WorkerPlugin {
  let ctxRef: WorkerPluginContext | null = null
  let config: PiWebSearchConfig = normalizeConfig(null)

  const persistConfig = async (
    ctx: WorkerPluginContext,
    next: PiWebSearchConfig
  ): Promise<PiWebSearchConfig> => {
    config = normalizeConfig(next)
    await ctx.storage.set(STORAGE_CONFIG_KEY, config)
    ctx.emit('config_updated', { config })
    return config
  }

  const loadConfig = async (ctx: WorkerPluginContext): Promise<PiWebSearchConfig> => {
    const stored = await ctx.storage.get<Partial<PiWebSearchConfig>>(STORAGE_CONFIG_KEY)
    const normalized = normalizeConfig(stored)

    // Pre-seed zero-config Exa MCP once when providers list is empty on first use
    if (normalized.providers.length === 0 && !normalized.zeroConfigSeeded) {
      const seeded: PiWebSearchConfig = {
        ...normalized,
        zeroConfigSeeded: true,
        providers: [createZeroConfigExaProvider(Date.now())]
      }
      return persistConfig(ctx, seeded)
    }

    config = normalized
    return config
  }

  const tools: AppToolDefinition[] = [
    {
      name: 'web_search',
      label: '联网搜索',
      scope: 'all',
      description:
        '按用户配置的搜索 API（含免 Key 零配置 Exa MCP、内置厂商源、自定义 HTTP 模板和远程 MCP 服务）优先级依次执行联网搜索，失败时自动降级，返回网页标题、链接与摘要。',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '要搜索的关键词、问题或最新资讯查询词。'
          },
          maxResults: {
            type: 'integer',
            description: '最多返回的搜索结果条数（1~15，留空使用插件默认值）。'
          },
          topic: {
            type: 'string',
            enum: ['general', 'news'],
            description: '搜索主题类型：general（综合网页）或 news（新闻资讯），默认 general。'
          },
          provider: {
            type: 'string',
            description:
              '可选指定某个搜索 API 的名称或 ID；留空时严格按用户设定的优先级顺序尝试并自动降级。'
          }
        },
        required: ['query']
      },
      async execute(args, toolCtx) {
        if (ctxRef) {
          await loadConfig(ctxRef)
        }
        const query = String(args.query ?? '').trim()
        if (!query) {
          return {
            content: '错误：query 搜索关键词不能为空。',
            isError: true
          }
        }

        const maxResults = clampInt(args.maxResults, config.defaultMaxResults, 1, 15)
        const topic: 'general' | 'news' = args.topic === 'news' ? 'news' : 'general'
        const requestedProvider =
          typeof args.provider === 'string' ? args.provider.trim().toLowerCase() : ''

        let candidates = config.providers.filter((p) => p.enabled)
        if (requestedProvider) {
          const matched = candidates.find(
            (p) =>
              p.id.toLowerCase() === requestedProvider ||
              p.name.toLowerCase() === requestedProvider ||
              p.type.toLowerCase() === requestedProvider
          )
          if (matched) {
            candidates = config.autoFallback
              ? [matched, ...candidates.filter((p) => p.id !== matched.id)]
              : [matched]
          }
        }

        if (candidates.length === 0) {
          return {
            content:
              '错误：尚未配置或启用任何联网搜索源。请前往「设置 → 联网搜索」启用 Exa MCP（零配置）或添加搜索 API。',
            isError: true
          }
        }

        const attempts: WebSearchAttemptLog[] = []
        const providersToTry = config.autoFallback ? candidates : candidates.slice(0, 1)

        for (let idx = 0; idx < providersToTry.length; idx++) {
          const prov = providersToTry[idx]
          toolCtx.onProgress(
            `正在使用第 ${idx + 1} 优先级搜索源「${prov.name}」检索「${query}」…`
          )

          const startedAt = Date.now()
          const { signal, cleanup } = createLinkedAbortSignal(
            config.timeoutSeconds * 1000,
            toolCtx.signal
          )

          try {
            const response = await executeProviderSearch(
              prov,
              query,
              maxResults,
              topic,
              signal
            )
            const latencyMs = Date.now() - startedAt
            attempts.push({
              providerId: prov.id,
              providerName: prov.name,
              providerType: prov.type,
              ok: true,
              latencyMs,
              resultCount: response.results.length
            })

            const lines: string[] = [
              `搜索词：「${query}」 | 命中搜索源：${prov.name} (${prov.type}) | 共 ${response.results.length} 条结果`
            ]
            if (attempts.length > 1) {
              const failedNames = attempts
                .slice(0, -1)
                .map((a) => `${a.providerName}(${a.error ?? '失败'})`)
                .join('、')
              lines.push(`（已自动降级：前序失败 ${failedNames}）`)
            }
            if (response.answer) {
              lines.push('', `摘要回答：${response.answer}`)
            }
            if (response.results.length === 0) {
              lines.push('', '未找到相关网页结果。')
            } else {
              lines.push('')
              response.results.forEach((item, i) => {
                const dateTag = item.publishedDate ? ` [${item.publishedDate}]` : ''
                const srcTag = item.source ? ` (${item.source})` : ''
                lines.push(`${i + 1}. **${item.title}**${srcTag}${dateTag}`)
                if (item.url) lines.push(`   URL: ${item.url}`)
                if (item.snippet) lines.push(`   ${item.snippet}`)
              })
            }

            const details: PiWebSearchToolDetails = {
              query,
              usedProviderId: prov.id,
              usedProviderName: prov.name,
              usedProviderType: prov.type,
              answer: response.answer,
              results: response.results,
              attempts
            }

            return {
              content: lines.join('\n'),
              details
            }
          } catch (err) {
            const latencyMs = Date.now() - startedAt
            const message = err instanceof Error ? err.message : String(err)
            attempts.push({
              providerId: prov.id,
              providerName: prov.name,
              providerType: prov.type,
              ok: false,
              latencyMs,
              error: message
            })

            if (toolCtx.signal?.aborted) {
              break
            }
          } finally {
            cleanup()
          }
        }

        const failureSummary = attempts
          .map((a, i) => `${i + 1}. ${a.providerName} (${a.providerType}): ${a.error ?? '未知错误'}`)
          .join('\n')

        const details: PiWebSearchToolDetails = {
          query,
          results: [],
          attempts
        }

        return {
          content: `联网搜索失败（查询：「${query}」），已尝试 ${attempts.length} 个搜索源均未成功：\n${failureSummary}`,
          isError: true,
          details
        }
      }
    },
    {
      name: 'fetch_content',
      label: '网页正文抓取',
      scope: 'all',
      description:
        '抓取并提取指定网页、GitHub 仓库/文件或 PDF 链接的干净 Markdown 正文（自动经过 Readability 正文提纯，反爬/动态页自动降级到 Jina Reader 或 Exa MCP，支持分页续读）。',
      parameters: {
        type: 'object',
        properties: {
          url: {
            type: 'string',
            description: '要抓取正文的单个网页/PDF/GitHub URL。'
          },
          urls: {
            type: 'array',
            items: { type: 'string' },
            description: '可选：批量抓取多个 URL（最多 5 个）。与 url 二选一。'
          },
          maxChars: {
            type: 'integer',
            description: '每个页面返回的最大字符数（2000~60000，留空使用插件默认值）。'
          },
          offset: {
            type: 'integer',
            description: '分页续读起始字符偏移量（默认 0，仅在正文截断后继续阅读后续内容时传入）。'
          },
          forceRefresh: {
            type: 'boolean',
            description: '是否强制忽略同会话缓存重新抓取（默认 false）。'
          }
        }
      },
      async execute(args, toolCtx) {
        if (ctxRef) {
          await loadConfig(ctxRef)
        }
        const fetchCfg = config.fetchConfig
        if (!fetchCfg.enabled) {
          return {
            content: '错误：网页正文抓取（fetch_content）已在「设置 → 联网搜索」中被停用。',
            isError: true
          }
        }

        const rawUrls: string[] = []
        if (typeof args.url === 'string' && args.url.trim()) {
          rawUrls.push(args.url.trim())
        }
        if (Array.isArray(args.urls)) {
          for (const u of args.urls) {
            if (typeof u === 'string' && u.trim()) {
              rawUrls.push(u.trim())
            }
          }
        }
        const uniqueUrls = Array.from(new Set(rawUrls)).slice(0, 5)
        if (uniqueUrls.length === 0) {
          return {
            content: '错误：请提供至少一个有效的 url 或 urls 参数。',
            isError: true
          }
        }

        const maxChars = clampInt(args.maxChars, fetchCfg.defaultMaxChars, 2000, 60000)
        const offset = clampInt(args.offset, 0, 0, 5_000_000)
        const forceRefresh = Boolean(args.forceRefresh)

        // Reuse configured Exa / Exa MCP key if available for Exa fallback
        const exaProvider = config.providers.find(
          (p) => (p.type === 'exa_mcp' || p.type === 'exa') && p.apiKey.trim()
        )
        const exaApiKey = exaProvider?.apiKey.trim() ?? ''

        toolCtx.onProgress(
          uniqueUrls.length === 1
            ? `正在抓取网页正文：${uniqueUrls[0]}…`
            : `正在并发抓取 ${uniqueUrls.length} 个网页正文…`
        )

        const { signal, cleanup } = createLinkedAbortSignal(
          fetchCfg.timeoutSeconds * 1000,
          toolCtx.signal
        )

        try {
          const perUrlMaxChars =
            uniqueUrls.length > 1
              ? Math.max(3000, Math.floor(maxChars / uniqueUrls.length))
              : maxChars

          const results = await Promise.all(
            uniqueUrls.map((targetUrl) =>
              fetchSingleWebContent({
                url: targetUrl,
                maxChars: perUrlMaxChars,
                offset: uniqueUrls.length === 1 ? offset : 0,
                forceRefresh,
                fetchConfig: fetchCfg,
                exaApiKey,
                signal
              })
            )
          )

          const items = results.map((r) => r.detail)
          const allFailed = items.every((it) => !it.ok)
          const details: PiWebFetchToolDetails = {
            urls: uniqueUrls,
            items
          }

          return {
            content: results.map((r) => r.formattedText).join('\n\n---\n\n'),
            isError: allFailed,
            details
          }
        } finally {
          cleanup()
        }
      }
    }
  ]

  return {
    manifest: {
      id: 'pi-web-search',
      name: '联网搜索与正文抓取 (pi-web-search)',
      version: '0.2.0',
      description:
        '支持零配置 Exa MCP、多搜索 API 优先级拖拽与自动降级、声明式自定义 HTTP/MCP 适配及网页/GitHub/PDF 正文抓取（web_search + fetch_content）。',
      author: 'Pi-App',
      defaultEnabled: true
    },

    tools,

    systemPromptSection() {
      const activeProviders = config.providers.filter((p) => p.enabled)
      const lines: string[] = ['## 联网搜索与网页阅读能力 (pi-web-search)']
      if (activeProviders.length > 0) {
        const chain = activeProviders
          .map((p, idx) => `${idx + 1}. ${p.name}(${p.type})`)
          .join(' → ')
        lines.push(
          `- 你拥有 \`web_search\` 工具，当前已按优先级启用 ${activeProviders.length} 个搜索源：${chain}。`,
          '- 当需要查询最新文档、新闻、版本发布、报错解决方案或实时互联网信息时，请主动调用 `web_search` 并在回答中注明来源链接。'
        )
      } else {
        lines.push(
          '- `web_search` 工具已启用，但当前没有启用的搜索源；如需联网检索请提示用户前往「设置 → 联网搜索」开启或添加搜索源。'
        )
      }

      if (config.fetchConfig.enabled) {
        lines.push(
          '- 你还拥有 `fetch_content` 工具：当搜索摘要信息不足、需要深入阅读具体文档/文章、GitHub 仓库/代码文件或 PDF 链接全文时，请主动调用 `fetch_content` 抓取完整正文（支持分页 `offset` 续读）。'
        )
      }
      return lines.join('\n')
    },

    async onActivate(ctx) {
      ctxRef = ctx
      await loadConfig(ctx)
    },

    async onDeactivate() {
      ctxRef = null
    },

    actions: {
      async getConfig(_payload, ctx) {
        ctxRef = ctx
        return loadConfig(ctx)
      },

      async updateConfig(payload, ctx) {
        ctxRef = ctx
        const current = await loadConfig(ctx)
        const patch = (payload ?? {}) as PiWebSearchConfigPatch
        return persistConfig(ctx, {
          ...current,
          defaultMaxResults:
            patch.defaultMaxResults !== undefined
              ? clampInt(patch.defaultMaxResults, current.defaultMaxResults, 1, 15)
              : current.defaultMaxResults,
          timeoutSeconds:
            patch.timeoutSeconds !== undefined
              ? clampInt(patch.timeoutSeconds, current.timeoutSeconds, 5, 60)
              : current.timeoutSeconds,
          autoFallback:
            typeof patch.autoFallback === 'boolean'
              ? patch.autoFallback
              : current.autoFallback,
          fetchConfig: patch.fetchConfig
            ? normalizeFetchConfig({ ...current.fetchConfig, ...patch.fetchConfig })
            : current.fetchConfig
        })
      },

      async addProvider(payload, ctx) {
        ctxRef = ctx
        const current = await loadConfig(ctx)
        const input = (payload ?? {}) as Partial<WebSearchProviderInput>
        const now = Date.now()
        const type: WebSearchProviderType =
          input.type && VALID_PROVIDER_TYPES.has(input.type) ? input.type : 'tavily'
        const preset = WEB_SEARCH_PROVIDER_PRESETS[type]
        const created: WebSearchProviderConfig = {
          id: `ws-${type}-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          name: (input.name ?? '').trim() || preset.defaultName,
          type,
          enabled: typeof input.enabled === 'boolean' ? input.enabled : true,
          baseUrl: normalizeUrl(input.baseUrl || preset.defaultBaseUrl),
          apiKey: (input.apiKey ?? '').trim(),
          customMethod: input.customMethod === 'GET' ? 'GET' : 'POST',
          customConfig: normalizeCustomConfig(input.customConfig),
          mcpConfig: normalizeMcpConfig(input.mcpConfig),
          note: cleanOptionalString(input.note),
          createdAt: now,
          updatedAt: now
        }
        return persistConfig(ctx, {
          ...current,
          zeroConfigSeeded: true,
          providers: [...current.providers, created]
        })
      },

      async updateProvider(payload, ctx) {
        ctxRef = ctx
        const current = await loadConfig(ctx)
        const req = (payload ?? {}) as {
          providerId?: string
          input?: Partial<WebSearchProviderInput>
        }
        const providerId = String(req.providerId ?? '').trim()
        const input = req.input ?? {}
        const idx = current.providers.findIndex((p) => p.id === providerId)
        if (idx === -1) {
          throw new Error(`未找到搜索源：${providerId}`)
        }
        const existing = current.providers[idx]
        const nextType: WebSearchProviderType =
          input.type && VALID_PROVIDER_TYPES.has(input.type) ? input.type : existing.type
        const preset = WEB_SEARCH_PROVIDER_PRESETS[nextType]
        const updated: WebSearchProviderConfig = {
          ...existing,
          name:
            typeof input.name === 'string' && input.name.trim()
              ? input.name.trim()
              : existing.name || preset.defaultName,
          type: nextType,
          enabled:
            typeof input.enabled === 'boolean' ? input.enabled : existing.enabled,
          baseUrl:
            typeof input.baseUrl === 'string'
              ? normalizeUrl(input.baseUrl || preset.defaultBaseUrl)
              : existing.baseUrl,
          apiKey:
            typeof input.apiKey === 'string' ? input.apiKey.trim() : existing.apiKey,
          customMethod:
            input.customMethod === 'GET' || input.customMethod === 'POST'
              ? input.customMethod
              : existing.customMethod,
          customConfig:
            input.customConfig !== undefined
              ? normalizeCustomConfig(input.customConfig)
              : existing.customConfig,
          mcpConfig:
            input.mcpConfig !== undefined
              ? normalizeMcpConfig(input.mcpConfig)
              : existing.mcpConfig,
          note:
            input.note !== undefined
              ? cleanOptionalString(input.note)
              : existing.note,
          updatedAt: Date.now()
        }
        const providers = [...current.providers]
        providers[idx] = updated
        return persistConfig(ctx, { ...current, providers })
      },

      async deleteProvider(payload, ctx) {
        ctxRef = ctx
        const current = await loadConfig(ctx)
        const providerId = String(
          ((payload ?? {}) as { providerId?: string }).providerId ?? ''
        ).trim()
        return persistConfig(ctx, {
          ...current,
          zeroConfigSeeded: true,
          providers: current.providers.filter((p) => p.id !== providerId)
        })
      },

      async toggleProvider(payload, ctx) {
        ctxRef = ctx
        const current = await loadConfig(ctx)
        const req = (payload ?? {}) as { providerId?: string; enabled?: boolean }
        const providerId = String(req.providerId ?? '').trim()
        const providers = current.providers.map((p) =>
          p.id === providerId
            ? { ...p, enabled: Boolean(req.enabled), updatedAt: Date.now() }
            : p
        )
        return persistConfig(ctx, { ...current, providers })
      },

      async reorderProviders(payload, ctx) {
        ctxRef = ctx
        const current = await loadConfig(ctx)
        const req = (payload ?? {}) as { providerIds?: string[] }
        const order = Array.isArray(req.providerIds) ? req.providerIds : []
        const byId = new Map(current.providers.map((p) => [p.id, p]))
        const reordered: WebSearchProviderConfig[] = []
        const seen = new Set<string>()
        for (const id of order) {
          const item = byId.get(id)
          if (item && !seen.has(id)) {
            reordered.push(item)
            seen.add(id)
          }
        }
        for (const item of current.providers) {
          if (!seen.has(item.id)) {
            reordered.push(item)
          }
        }
        return persistConfig(ctx, { ...current, providers: reordered })
      },

      async discoverMcpTools(payload, ctx): Promise<McpDiscoveredTool[]> {
        ctxRef = ctx
        const current = await loadConfig(ctx)
        const req = (payload ?? {}) as {
          baseUrl?: string
          apiKey?: string
          headers?: Record<string, string>
        }
        const { signal, cleanup } = createLinkedAbortSignal(
          Math.min(current.timeoutSeconds, 20) * 1000
        )
        try {
          return await discoverMcpTools(
            String(req.baseUrl ?? ''),
            String(req.apiKey ?? ''),
            normalizeStringRecord(req.headers),
            signal
          )
        } finally {
          cleanup()
        }
      },

      async testProvider(payload, ctx): Promise<WebSearchTestResult> {
        ctxRef = ctx
        const current = await loadConfig(ctx)
        const req = (payload ?? {}) as {
          providerId?: string
          draft?: Partial<WebSearchProviderInput>
          query?: string
        }
        let target: WebSearchProviderConfig | undefined
        if (req.providerId) {
          target = current.providers.find((p) => p.id === req.providerId)
        } else if (req.draft) {
          target = normalizeProvider(req.draft, 0)
        }
        if (!target) {
          throw new Error('未找到待测试的搜索源配置')
        }

        const query = (req.query ?? '').trim() || 'OpenAI'
        const startedAt = Date.now()
        const { signal, cleanup } = createLinkedAbortSignal(
          Math.min(current.timeoutSeconds, 20) * 1000
        )

        try {
          const includeDebug = target.type === 'custom'
          const res = await executeProviderSearch(
            target,
            query,
            3,
            'general',
            signal,
            includeDebug
          )
          const latencyMs = Date.now() - startedAt
          return {
            ok: true,
            latencyMs,
            resultCount: res.results.length,
            sampleTitle: res.results[0]?.title,
            detectedSchema: res.detectedSchema,
            rawPreview: res.rawPreview,
            message:
              res.results.length > 0
                ? `连接正常，返回 ${res.results.length} 条结果`
                : res.detectedSchema
                  ? `接口可连通，当前映射未提取到结果，但自动探测到了 ${res.detectedSchema.resultsPath || '根数组'}（${res.detectedSchema.itemCount} 条），可一键应用路径`
                  : '接口可连通，但该测试词未返回结果'
          }
        } catch (err) {
          return {
            ok: false,
            latencyMs: Date.now() - startedAt,
            resultCount: 0,
            message: err instanceof Error ? err.message : String(err)
          }
        } finally {
          cleanup()
        }
      }
    }
  }
}
