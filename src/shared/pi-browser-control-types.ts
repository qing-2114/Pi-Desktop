export type BrowserTargetKind = 'chrome' | 'edge' | 'builtin'

export type BrowserPreferredTarget = 'auto' | BrowserTargetKind

export type BrowserConnectionMode = 'extension' | 'cdp' | 'builtin'

export interface PiBrowserControlConfig {
  defaultTarget: BrowserPreferredTarget
  bridgePort: number
  bridgeToken: string
  chromeCdpUrl: string
  edgeCdpUrl: string
  autoDiscoverDevToolsActivePort: boolean
  autoLaunchDebugFallback: boolean
  autoOpenBuiltinPanel: boolean
  attachScreenshotToModel: boolean
  actionTimeoutMs: number
}

export type PiBrowserControlConfigPatch = Partial<PiBrowserControlConfig>

export const DEFAULT_PI_BROWSER_CONTROL_CONFIG: PiBrowserControlConfig = {
  defaultTarget: 'auto',
  bridgePort: 19222,
  bridgeToken: '',
  chromeCdpUrl: 'http://127.0.0.1:9222',
  edgeCdpUrl: 'http://127.0.0.1:9223',
  autoDiscoverDevToolsActivePort: true,
  autoLaunchDebugFallback: true,
  autoOpenBuiltinPanel: true,
  attachScreenshotToModel: true,
  actionTimeoutMs: 15000
}

export interface BrowserTabInfo {
  tabId: string
  browser: BrowserTargetKind
  mode: BrowserConnectionMode
  title: string
  url: string
  active: boolean
  attached: boolean
  windowId?: number
  favIconUrl?: string
}

export interface BrowserChannelStatus {
  browser: BrowserTargetKind
  label: string
  connected: boolean
  mode: BrowserConnectionMode | 'disconnected'
  extensionConnected: boolean
  cdpConnected: boolean
  cdpEndpoint?: string
  cdpSource?: 'devtools-active-port' | 'http-endpoint'
  browserVersion?: string
  tabCount: number
  attachedTabCount: number
  tabs: BrowserTabInfo[]
  executablePath?: string
  error?: string
}

export interface PiBrowserControlStatus {
  pluginActive: boolean
  config: PiBrowserControlConfig
  bridgeListening: boolean
  bridgeHost: string
  bridgePort: number
  bridgeUrl: string
  bridgeError?: string
  extensionDir: string
  extensionExists: boolean
  activeTarget: BrowserTargetKind | null
  channels: {
    chrome: BrowserChannelStatus
    edge: BrowserChannelStatus
    builtin: BrowserChannelStatus
  }
  lastUpdatedAt: number
}

export interface BrowserLaunchResult {
  ok: boolean
  browser: 'chrome' | 'edge'
  port: number
  executablePath?: string
  userDataDir?: string
  message: string
}

export interface BrowserExtensionInstallResult {
  ok: boolean
  browser: 'chrome' | 'edge'
  extensionsUrl: string
  extensionDir: string
  copiedPath: boolean
  openedBrowser: boolean
  openedFolder: boolean
  message: string
}

export interface BrowserToolDetails {
  tool: string
  action?: string
  browser?: BrowserTargetKind
  mode?: BrowserConnectionMode
  tabId?: string
  title?: string
  url?: string
  tabCount?: number
  refCount?: number
  screenshotDataUrl?: string
  screenshotPath?: string
  snapshotPreview?: string
  evalResultPreview?: string
  consoleCount?: number
  networkCount?: number
  message?: string
}
