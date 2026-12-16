export type WebSearchProviderType =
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
  | 'custom'

export interface WebSearchProviderConfig {
  id: string
  name: string
  type: WebSearchProviderType
  enabled: boolean
  baseUrl: string
  apiKey: string
  customMethod?: 'GET' | 'POST'
  note?: string
  createdAt: number
  updatedAt: number
}

export type WebSearchProviderInput = Omit<
  WebSearchProviderConfig,
  'id' | 'createdAt' | 'updatedAt'
>

export interface PiWebSearchConfig {
  /** Ordered by priority: index 0 has highest priority */
  providers: WebSearchProviderConfig[]
  defaultMaxResults: number
  timeoutSeconds: number
  autoFallback: boolean
}

export interface PiWebSearchConfigPatch {
  defaultMaxResults?: number
  timeoutSeconds?: number
  autoFallback?: boolean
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

export interface WebSearchTestResult {
  ok: boolean
  latencyMs: number
  resultCount: number
  message: string
  sampleTitle?: string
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
  custom: {
    label: '自定义 HTTP 搜索 API',
    defaultName: '自定义搜索',
    defaultBaseUrl: '',
    requiresKey: false,
    keyPlaceholder: '可选：Bearer API Key',
    urlPlaceholder: 'https://api.example.com/search 或含 {{query}} 占位符',
    description: '支持 GET/POST 自定义搜索接口，自动解析常见 JSON 结果结构'
  }
}

export const DEFAULT_PI_WEB_SEARCH_CONFIG: PiWebSearchConfig = {
  providers: [],
  defaultMaxResults: 5,
  timeoutSeconds: 20,
  autoFallback: true
}
