export type WebSearchProviderType =
  | 'exa_mcp'
  | 'doubao'
  | 'deepseek'
  | 'zhihu'
  | 'keenable'
  | 'tinyfish'
  | 'tavily'
  | 'bocha'
  | 'exa'
  | 'serper'
  | 'brave'
  | 'searxng'
  | 'mcp'
  | 'custom'

export interface WebSearchCustomConfig {
  /** Custom HTTP headers; values support {{apiKey}} placeholder */
  headers?: Record<string, string>
  /** Extra query parameters; values support {{query}}, {{maxResults}}, {{topic}}, {{apiKey}} */
  queryParams?: Record<string, string>
  /** POST JSON body template string; supports {{query}}, {{maxResults}}, {{topic}}, {{apiKey}} */
  bodyTemplate?: string
  /** Dot-notation path to results array in response JSON (e.g. "Result.WebResults") */
  resultsPath?: string
  /** Dot-notation path to title inside each result item */
  titlePath?: string
  /** Dot-notation path to url/link inside each result item */
  urlPath?: string
  /** Dot-notation path to snippet/summary inside each result item */
  snippetPath?: string
  /** Dot-notation path to published date inside each result item */
  datePath?: string
  /** Dot-notation path to source/site name inside each result item */
  sourcePath?: string
  /** Dot-notation path to synthesized answer in root response JSON */
  answerPath?: string
  /** Dot-notation path to error message in root response JSON (for HTTP 200 business errors) */
  errorPath?: string
}

export interface WebSearchMcpConfig {
  /** Remote MCP tool name invoked via tools/call (e.g. "web_search_exa") */
  toolName: string
  /** Argument name for search query string (default: "query") */
  queryParam?: string
  /** Optional argument name for max results count (e.g. "numResults" or "count") */
  maxResultsParam?: string
  /** Extra static JSON arguments merged into tools/call arguments */
  extraArgs?: Record<string, unknown>
  /** Optional custom HTTP headers (supports {{apiKey}} placeholder) */
  headers?: Record<string, string>
}

export interface McpDiscoveredTool {
  name: string
  description?: string
  inputProperties?: string[]
  requiredProperties?: string[]
}

export interface WebSearchProviderConfig {
  id: string
  name: string
  type: WebSearchProviderType
  enabled: boolean
  baseUrl: string
  apiKey: string
  customMethod?: 'GET' | 'POST'
  customConfig?: WebSearchCustomConfig
  mcpConfig?: WebSearchMcpConfig
  note?: string
  createdAt: number
  updatedAt: number
}

export type WebSearchProviderInput = Omit<
  WebSearchProviderConfig,
  'id' | 'createdAt' | 'updatedAt'
>

export interface WebSearchProviderTemplate {
  schemaVersion: 1
  name: string
  type: WebSearchProviderType
  baseUrl: string
  customMethod?: 'GET' | 'POST'
  customConfig?: WebSearchCustomConfig
  mcpConfig?: WebSearchMcpConfig
  note?: string
}

export interface PiWebFetchConfig {
  enabled: boolean
  defaultMaxChars: number
  timeoutSeconds: number
  enableJinaFallback: boolean
  jinaApiKey?: string
  enableExaFallback: boolean
  enablePdfExtraction: boolean
}

export interface PiWebSearchConfig {
  /** Ordered by priority: index 0 has highest priority */
  providers: WebSearchProviderConfig[]
  defaultMaxResults: number
  timeoutSeconds: number
  autoFallback: boolean
  /** Marks whether initial zero-config Exa MCP seeding has been performed */
  zeroConfigSeeded?: boolean
  /** Settings for the companion fetch_content webpage extraction tool */
  fetchConfig: PiWebFetchConfig
}

export interface PiWebSearchConfigPatch {
  defaultMaxResults?: number
  timeoutSeconds?: number
  autoFallback?: boolean
  fetchConfig?: Partial<PiWebFetchConfig>
}

export interface WebSearchResultItem {
  title: string
  url: string
  snippet: string
  publishedDate?: string
  score?: number
  source?: string
}

export interface WebSearchAttemptLog {
  providerId: string
  providerName: string
  providerType: WebSearchProviderType
  ok: boolean
  latencyMs: number
  resultCount?: number
  error?: string
}

export interface WebSearchDetectedSchema {
  resultsPath: string
  itemCount: number
  titlePath?: string
  urlPath?: string
  snippetPath?: string
  datePath?: string
  sourcePath?: string
  sampleKeys?: string[]
  sampleItem?: Record<string, string>
}

export interface WebSearchTestResult {
  ok: boolean
  latencyMs: number
  resultCount: number
  message: string
  sampleTitle?: string
  detectedSchema?: WebSearchDetectedSchema
  rawPreview?: string
}

export interface ParsedCurlDraft {
  baseUrl: string
  customMethod: 'GET' | 'POST'
  apiKey: string
  customConfig: WebSearchCustomConfig
  warnings: string[]
}

export interface PiWebSearchToolDetails {
  query: string
  usedProviderId?: string
  usedProviderName?: string
  usedProviderType?: WebSearchProviderType
  answer?: string
  results: WebSearchResultItem[]
  attempts: WebSearchAttemptLog[]
}

export type WebFetchStrategy =
  | 'direct-readability'
  | 'direct-raw'
  | 'github-api'
  | 'pdf-unpdf'
  | 'jina-reader'
  | 'exa-mcp'
  | 'cache'

export interface WebFetchItemDetail {
  url: string
  finalUrl?: string
  title?: string
  ok: boolean
  strategy?: WebFetchStrategy
  contentType?: string
  charCount?: number
  totalChars?: number
  truncated?: boolean
  latencyMs: number
  cached?: boolean
  error?: string
}

export interface PiWebFetchToolDetails {
  urls: string[]
  items: WebFetchItemDetail[]
}

export const WEB_SEARCH_PROVIDER_PRESETS: Record<
  WebSearchProviderType,
  {
    label: string
    defaultName: string
    defaultBaseUrl: string
    requiresKey: boolean
    keyPlaceholder: string
    urlPlaceholder: string
    description: string
  }
> = {
  exa_mcp: {
    label: 'Exa MCP（零配置）',
    defaultName: 'Exa MCP（零配置）',
    defaultBaseUrl: 'https://mcp.exa.ai/mcp',
    requiresKey: false,
    keyPlaceholder: '可选：Exa API Key（留空即免 Key 免费使用）',
    urlPlaceholder: 'https://mcp.exa.ai/mcp',
    description: '免 API Key 开箱即用的 Exa 远程 MCP 语义搜索，可作为默认或兜底搜索源'
  },
  doubao: {
    label: '火山引擎豆包搜索',
    defaultName: '豆包搜索',
    defaultBaseUrl: 'https://open.feedcoopapi.com/search_api/web_search',
    requiresKey: true,
    keyPlaceholder: '火山引擎豆包搜索 API Key',
    urlPlaceholder: 'https://open.feedcoopapi.com/search_api/web_search',
    description: '火山引擎豆包搜索 Custom API，支持中文网页检索与长摘要返回'
  },
  deepseek: {
    label: 'DeepSeek 官方搜索',
    defaultName: 'DeepSeek 官方搜索',
    defaultBaseUrl: 'https://api.deepseek.com/v1/tools/search',
    requiresKey: true,
    keyPlaceholder: 'sk-...',
    urlPlaceholder: 'https://api.deepseek.com/v1/tools/search',
    description: 'DeepSeek 官方 Agent 搜索接口，响应迅速、中英文与摘要质量高'
  },
  zhihu: {
    label: '知乎开放平台',
    defaultName: '知乎开放平台',
    defaultBaseUrl: 'https://developer.zhihu.com/api/v1/content/global_search',
    requiresKey: true,
    keyPlaceholder: 'Access Secret',
    urlPlaceholder: 'https://developer.zhihu.com/api/v1/content/global_search',
    description: '知乎数据开放平台搜索接口（支持 global_search 全网搜索 / zhihu_search 站内搜索）'
  },
  keenable: {
    label: 'Keenable Search',
    defaultName: 'Keenable',
    defaultBaseUrl: 'https://api.keenable.ai/v1/search',
    requiresKey: false,
    keyPlaceholder: 'keen_...（留空将使用公开限频端点）',
    urlPlaceholder: 'https://api.keenable.ai/v1/search',
    description: '面向 AI Agent 的独立网页搜索索引 API，返回干净摘要片段'
  },
  tinyfish: {
    label: 'TinyFish Search',
    defaultName: 'TinyFish',
    defaultBaseUrl: 'https://api.search.tinyfish.ai',
    requiresKey: true,
    keyPlaceholder: 'sk-tinyfish-...',
    urlPlaceholder: 'https://api.search.tinyfish.ai',
    description: 'TinyFish Web Agent 网页搜索 API（X-API-Key 鉴权）'
  },
  tavily: {
    label: 'Tavily Search',
    defaultName: 'Tavily',
    defaultBaseUrl: 'https://api.tavily.com/search',
    requiresKey: true,
    keyPlaceholder: 'tvly-...',
    urlPlaceholder: 'https://api.tavily.com/search',
    description: '专为 AI Agent 优化的高质量网页搜索 API'
  },
  bocha: {
    label: '博查 Bocha Search',
    defaultName: '博查搜索',
    defaultBaseUrl: 'https://api.bochaai.com/v1/web-search',
    requiresKey: true,
    keyPlaceholder: 'sk-...',
    urlPlaceholder: 'https://api.bochaai.com/v1/web-search',
    description: '中文检索表现优秀，国内网络直连稳定'
  },
  exa: {
    label: 'Exa Search',
    defaultName: 'Exa',
    defaultBaseUrl: 'https://api.exa.ai/search',
    requiresKey: true,
    keyPlaceholder: 'Exa API Key',
    urlPlaceholder: 'https://api.exa.ai/search',
    description: '语义搜索能力强，适合技术文档与论文检索'
  },
  serper: {
    label: 'Serper (Google)',
    defaultName: 'Serper Google',
    defaultBaseUrl: 'https://google.serper.dev/search',
    requiresKey: true,
    keyPlaceholder: 'Serper API Key',
    urlPlaceholder: 'https://google.serper.dev/search',
    description: '高速 Google 搜索结果 JSON 接口'
  },
  brave: {
    label: 'Brave Search',
    defaultName: 'Brave Search',
    defaultBaseUrl: 'https://api.search.brave.com/res/v1/web/search',
    requiresKey: true,
    keyPlaceholder: 'BSA...',
    urlPlaceholder: 'https://api.search.brave.com/res/v1/web/search',
    description: '独立索引的 Brave 网页搜索接口'
  },
  searxng: {
    label: 'SearXNG 实例',
    defaultName: 'SearXNG',
    defaultBaseUrl: 'http://127.0.0.1:8080/search',
    requiresKey: false,
    keyPlaceholder: '可选：Bearer Token / Header Key',
    urlPlaceholder: 'https://your-searxng.example.com/search',
    description: '开源自托管元搜索引擎（需开启 JSON 输出）'
  },
  mcp: {
    label: '远程 MCP 搜索服务',
    defaultName: 'MCP 搜索',
    defaultBaseUrl: '',
    requiresKey: false,
    keyPlaceholder: '可选：Bearer Token / API Key',
    urlPlaceholder: 'https://your-mcp-server.example.com/mcp',
    description: '通过标准 Streamable HTTP MCP 协议调用任意远程搜索工具（支持自动探测工具列表）'
  },
  custom: {
    label: '自定义 HTTP 搜索 API',
    defaultName: '自定义搜索',
    defaultBaseUrl: '',
    requiresKey: false,
    keyPlaceholder: '可选：API Key（可在 Headers/Body 中用 {{apiKey}} 引用）',
    urlPlaceholder: 'https://api.example.com/search 或含 {{query}} 占位符',
    description: '声明式通用 HTTP 适配器：支持自定义 Headers、JSON Body 模板、点路径提取与 cURL 一键导入'
  }
}

export const DEFAULT_PI_WEB_FETCH_CONFIG: PiWebFetchConfig = {
  enabled: true,
  defaultMaxChars: 16000,
  timeoutSeconds: 25,
  enableJinaFallback: true,
  jinaApiKey: '',
  enableExaFallback: true,
  enablePdfExtraction: true
}

export const DEFAULT_PI_WEB_SEARCH_CONFIG: PiWebSearchConfig = {
  providers: [],
  defaultMaxResults: 5,
  timeoutSeconds: 20,
  autoFallback: true,
  zeroConfigSeeded: false,
  fetchConfig: DEFAULT_PI_WEB_FETCH_CONFIG
}
