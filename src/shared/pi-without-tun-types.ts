export type PiWithoutTunMode = 'system' | 'manual' | 'direct'

export type SystemProxySource =
  | 'windows-registry'
  | 'macos-scutil'
  | 'linux-gsettings'
  | 'env'
  | 'none'

export interface PiWithoutTunConfig {
  /**
   * system: 自动跟随操作系统系统代理（支持 HTTP/HTTPS/SOCKS5 及 PAC）
   * manual: 手动指定代理地址（无需开启系统代理或 TUN 模式）
   * direct: 临时直连（暂停代理转发）
   */
  mode: PiWithoutTunMode
  /** 手动模式下的代理地址，例如 http://127.0.0.1:7897 或 socks5://127.0.0.1:10808 */
  manualProxyUrl: string
  /** 可选：手动代理认证用户名 */
  manualUsername?: string
  /** 可选：手动代理认证密码 */
  manualPassword?: string
  /** 始终直连的域名/IP 绕过列表（支持 *.domain、CIDR、通配符） */
  bypassList: string[]
  /** 是否合并操作系统自带的代理忽略列表（如 Windows ProxyOverride） */
  respectSystemBypass: boolean
  /** 是否同步 HTTP_PROXY / HTTPS_PROXY / ALL_PROXY / NO_PROXY 给 SDK 与子进程 */
  syncProcessEnv: boolean
  /** 系统代理自动刷新间隔（秒），方便在不重启应用的情况下感知 Clash/v2rayN 开关变化 */
  autoRefreshIntervalSec: number
  /** 当检测到本地代理端口不可达时，是否自动回退直连 */
  fallbackToDirectOnUnreachable: boolean
}

export type PiWithoutTunConfigPatch = Partial<PiWithoutTunConfig>

export interface DetectedSystemProxy {
  source: SystemProxySource
  enabled: boolean
  httpProxy?: string
  httpsProxy?: string
  socksProxy?: string
  pacUrl?: string
  bypassList: string[]
  rawServer?: string
  detectedAt: number
  reachable?: boolean
  latencyMs?: number
  error?: string
}

export interface PiWithoutTunStatus {
  pluginActive: boolean
  config: PiWithoutTunConfig
  effectiveMode: PiWithoutTunMode
  effectiveHttpProxy?: string
  effectiveHttpsProxy?: string
  effectiveSocksProxy?: string
  effectivePacUrl?: string
  effectiveBypassList: string[]
  proxyReachable?: boolean
  proxyLatencyMs?: number
  systemProxy: DetectedSystemProxy
  lastUpdatedAt: number
  summary: string
}

export interface ScannedLocalProxy {
  host: string
  port: number
  protocol: 'http' | 'socks5'
  url: string
  label: string
  latencyMs: number
}

export interface ProxyConnectivityTestRequest {
  targetUrl?: string
  /** 可选：用草稿代理地址测试而不影响当前已保存配置 */
  overrideProxyUrl?: string
  overrideMode?: PiWithoutTunMode
  overrideUsername?: string
  overridePassword?: string
}

export interface ProxyConnectivityTestResult {
  ok: boolean
  targetUrl: string
  statusCode?: number
  latencyMs: number
  usedProxy: string
  message: string
}

export const DEFAULT_BYPASS_LIST: string[] = [
  'localhost',
  '127.0.0.1',
  '::1',
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '*.local'
]

export const DEFAULT_PI_WITHOUT_TUN_CONFIG: PiWithoutTunConfig = {
  mode: 'system',
  manualProxyUrl: 'http://127.0.0.1:7897',
  manualUsername: '',
  manualPassword: '',
  bypassList: [...DEFAULT_BYPASS_LIST],
  respectSystemBypass: true,
  syncProcessEnv: true,
  autoRefreshIntervalSec: 10,
  fallbackToDirectOnUnreachable: false
}

export const COMMON_PROXY_PRESETS: Array<{
  label: string
  url: string
  note: string
}> = [
  {
    label: 'Clash Verge / Mihomo',
    url: 'http://127.0.0.1:7897',
    note: '默认混合端口 7897'
  },
  {
    label: 'Clash / FlClash',
    url: 'http://127.0.0.1:7890',
    note: '经典混合端口 7890'
  },
  {
    label: 'v2rayN (HTTP)',
    url: 'http://127.0.0.1:10809',
    note: 'v2rayN 默认 HTTP 端口'
  },
  {
    label: 'v2rayN (SOCKS5)',
    url: 'socks5://127.0.0.1:10808',
    note: 'v2rayN 默认 SOCKS5 端口'
  },
  {
    label: 'Clash (SOCKS5)',
    url: 'socks5://127.0.0.1:7891',
    note: '经典 SOCKS5 端口 7891'
  }
]

export const DOMESTIC_BYPASS_SUGGESTIONS: Array<{
  domain: string
  label: string
}> = [
  { domain: 'open.feishu.cn', label: '飞书开放平台' },
  { domain: 'api.deepseek.com', label: 'DeepSeek' },
  { domain: 'dashscope.aliyuncs.com', label: '阿里云百炼' },
  { domain: 'open.bigmodel.cn', label: '智谱 GLM' },
  { domain: 'api.moonshot.cn', label: 'Moonshot / Kimi' },
  { domain: 'ark.cn-beijing.volces.com', label: '火山方舟' },
  { domain: 'api.siliconflow.cn', label: '硅基流动' }
]

export const PROXY_TEST_TARGETS: Array<{
  label: string
  url: string
}> = [
  { label: 'OpenAI', url: 'https://api.openai.com/v1/models' },
  { label: 'Anthropic', url: 'https://api.anthropic.com/v1/models' },
  { label: 'Google Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/models' },
  { label: 'OpenRouter', url: 'https://openrouter.ai/api/v1/models' },
  { label: 'GitHub API', url: 'https://api.github.com' }
]
