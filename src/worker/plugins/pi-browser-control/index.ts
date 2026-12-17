import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  DEFAULT_PI_BROWSER_CONTROL_CONFIG,
  type BrowserChannelStatus,
  type BrowserConnectionMode,
  type BrowserExtensionInstallResult,
  type BrowserLaunchResult,
  type BrowserPreferredTarget,
  type BrowserTabInfo,
  type BrowserTargetKind,
  type BrowserToolDetails,
  type PiBrowserControlConfig,
  type PiBrowserControlConfigPatch,
  type PiBrowserControlStatus
} from '../../../shared/pi-browser-control-types'
import type {
  AppToolDefinition,
  AppToolResult,
  WorkerPlugin,
  WorkerPluginContext
} from '../../../shared/plugin-types'
import {
  buildAccessibilitySnapshot,
  capturePageScreenshot,
  evaluatePageScript,
  extractPageText,
  getPageMeta,
  performClick,
  performFillOrType,
  performHandleDialog,
  performHover,
  performPressKey,
  performScroll,
  performSelectOption,
  performWaitFor,
  type CdpAdapter,
  type ElementRefMap
} from './cdp-actions'
import { CdpDirectManager } from './cdp-direct'
import {
  ExtensionBridge,
  type ConsoleLogEntry,
  type ExternalBrowserKind,
  type NetworkRequestEntry
} from './extension-bridge'

const STORAGE_CONFIG_KEY = 'config'
const VALID_TARGETS = new Set<BrowserPreferredTarget>(['auto', 'chrome', 'edge', 'builtin'])

function clampInt(val: unknown, fallback: number, min: number, max: number): number {
  const n = Number(val)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

function normalizeConfig(
  raw?: Partial<PiBrowserControlConfig> | null
): PiBrowserControlConfig {
  const defaultTarget: BrowserPreferredTarget =
    raw?.defaultTarget && VALID_TARGETS.has(raw.defaultTarget)
      ? raw.defaultTarget
      : DEFAULT_PI_BROWSER_CONTROL_CONFIG.defaultTarget

  return {
    defaultTarget,
    bridgePort: clampInt(
      raw?.bridgePort,
      DEFAULT_PI_BROWSER_CONTROL_CONFIG.bridgePort,
      1024,
      65535
    ),
    bridgeToken:
      typeof raw?.bridgeToken === 'string' ? raw.bridgeToken.trim() : '',
    chromeCdpUrl:
      typeof raw?.chromeCdpUrl === 'string' && raw.chromeCdpUrl.trim()
        ? raw.chromeCdpUrl.trim()
        : DEFAULT_PI_BROWSER_CONTROL_CONFIG.chromeCdpUrl,
    edgeCdpUrl:
      typeof raw?.edgeCdpUrl === 'string' && raw.edgeCdpUrl.trim()
        ? raw.edgeCdpUrl.trim()
        : DEFAULT_PI_BROWSER_CONTROL_CONFIG.edgeCdpUrl,
    autoDiscoverDevToolsActivePort:
      typeof raw?.autoDiscoverDevToolsActivePort === 'boolean'
        ? raw.autoDiscoverDevToolsActivePort
        : DEFAULT_PI_BROWSER_CONTROL_CONFIG.autoDiscoverDevToolsActivePort,
    autoLaunchDebugFallback:
      typeof raw?.autoLaunchDebugFallback === 'boolean'
        ? raw.autoLaunchDebugFallback
        : DEFAULT_PI_BROWSER_CONTROL_CONFIG.autoLaunchDebugFallback,
    autoOpenBuiltinPanel:
      typeof raw?.autoOpenBuiltinPanel === 'boolean'
        ? raw.autoOpenBuiltinPanel
        : DEFAULT_PI_BROWSER_CONTROL_CONFIG.autoOpenBuiltinPanel,
    attachScreenshotToModel:
      typeof raw?.attachScreenshotToModel === 'boolean'
        ? raw.attachScreenshotToModel
        : DEFAULT_PI_BROWSER_CONTROL_CONFIG.attachScreenshotToModel,
    actionTimeoutMs: clampInt(
      raw?.actionTimeoutMs,
      DEFAULT_PI_BROWSER_CONTROL_CONFIG.actionTimeoutMs,
      3000,
      60000
    )
  }
}

function resolveExtensionDirectory(): string {
  const resourcesRoot = process.env.PI_APP_RESOURCES_PATH?.trim()
  const candidates = [
    ...(resourcesRoot
      ? [join(resourcesRoot, 'extensions', 'pi-browser-control-extension')]
      : []),
    join(process.cwd(), 'extensions', 'pi-browser-control-extension'),
    resolve(process.cwd(), '..', 'extensions', 'pi-browser-control-extension')
  ]
  for (const dir of candidates) {
    if (existsSync(join(dir, 'manifest.json'))) {
      return dir
    }
  }
  return candidates[0]
}

function browserLabel(browser: BrowserTargetKind): string {
  if (browser === 'chrome') return 'Google Chrome'
  if (browser === 'edge') return 'Microsoft Edge'
  return '软件内置浏览器'
}

function normalizeUrlInput(raw: string): string {
  const clean = raw.trim()
  if (!clean) return clean
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(clean)) return clean
  if (/^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(clean)) {
    return `http://${clean}`
  }
  return `https://${clean}`
}

interface ResolvedSession {
  browser: BrowserTargetKind
  mode: BrowserConnectionMode
  tabId: string
  cdp: CdpAdapter
}

interface BuiltinStatusPayload {
  mounted: boolean
  attached: boolean
  tabId: string
  title: string
  url: string
}

export function createPiBrowserControlWorkerPlugin(): WorkerPlugin {
  let ctxRef: WorkerPluginContext | null = null
  let pluginActive = false
  let config: PiBrowserControlConfig = normalizeConfig(null)
  const extensionBridge = new ExtensionBridge()
  const cdpDirect = new CdpDirectManager()

  const lastTabByBrowser = new Map<BrowserTargetKind, string>()
  const refMapsByKey = new Map<string, ElementRefMap>()
  const launchingByBrowser = new Map<ExternalBrowserKind, Promise<boolean>>()
  let detectedExecutables: { chrome?: string; edge?: string } = {}
  let statusEmitTimer: ReturnType<typeof setTimeout> | null = null

  const refKey = (browser: BrowserTargetKind, tabId: string) => `${browser}::${tabId}`

  const loadConfig = async (
    ctx: WorkerPluginContext
  ): Promise<PiBrowserControlConfig> => {
    const stored = await ctx.storage.get<Partial<PiBrowserControlConfig>>(
      STORAGE_CONFIG_KEY
    )
    config = normalizeConfig(stored)
    return config
  }

  const getCdpUrlFor = (browser: ExternalBrowserKind): string =>
    browser === 'edge' ? config.edgeCdpUrl : config.chromeCdpUrl

  const getCdpPortFor = (browser: ExternalBrowserKind): number => {
    const fallback = browser === 'edge' ? 9223 : 9222
    try {
      const parsed = new URL(getCdpUrlFor(browser))
      if (parsed.port) {
        const n = Number(parsed.port)
        if (Number.isFinite(n) && n > 0) return n
      }
    } catch {
      // ignore
    }
    return fallback
  }

  const autoLaunchDebugService = async (
    browser: ExternalBrowserKind
  ): Promise<boolean> => {
    if (!ctxRef) return false
    const inFlight = launchingByBrowser.get(browser)
    if (inFlight) return inFlight

    const task = (async (): Promise<boolean> => {
      const port = getCdpPortFor(browser)
      const launchRes = await ctxRef!.host
        .callMain<BrowserLaunchResult>('browserControl.launchBrowser', {
          browser,
          port
        })
        .catch(() => null)

      if (!launchRes?.ok) {
        return false
      }

      const deadline = Date.now() + 10_000
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 350))
        const found = await cdpDirect
          .discover(browser, getCdpUrlFor(browser), config.autoDiscoverDevToolsActivePort)
          .catch(() => null)
        if (found) {
          scheduleEmitStatus()
          return true
        }
      }
      return false
    })()

    launchingByBrowser.set(browser, task)
    try {
      return await task
    } finally {
      if (launchingByBrowser.get(browser) === task) {
        launchingByBrowser.delete(browser)
      }
    }
  }

  const detectExecutablesSafe = async (): Promise<{ chrome?: string; edge?: string }> => {
    if (!ctxRef) return detectedExecutables
    try {
      detectedExecutables = await ctxRef.host.callMain<{
        chrome?: string
        edge?: string
      }>('browserControl.detectExecutables', {}, 4000)
    } catch {
      // ignore
    }
    return detectedExecutables
  }

  const getBuiltinStatusSafe = async (): Promise<BuiltinStatusPayload> => {
    if (!ctxRef) {
      return {
        mounted: false,
        attached: false,
        tabId: 'builtin-main',
        title: '软件内置浏览器',
        url: 'about:blank'
      }
    }
    try {
      return await ctxRef.host.callMain<BuiltinStatusPayload>(
        'builtinBrowser.status',
        {},
        4000
      )
    } catch {
      return {
        mounted: false,
        attached: false,
        tabId: 'builtin-main',
        title: '软件内置浏览器',
        url: 'about:blank'
      }
    }
  }

  const buildExternalChannelStatus = async (
    browser: ExternalBrowserKind,
    probeCdp: boolean
  ): Promise<BrowserChannelStatus> => {
    const extInfo = extensionBridge.getClientInfo(browser)
    const cdpUrl = getCdpUrlFor(browser)

    let discovered = cdpDirect.getCachedEndpoint(browser)
    if (probeCdp) {
      discovered = await cdpDirect
        .discover(browser, cdpUrl, config.autoDiscoverDevToolsActivePort)
        .catch(() => null)
    }

    let tabs: BrowserTabInfo[] = []
    let mode: BrowserConnectionMode | 'disconnected' = 'disconnected'
    let browserVersion = extInfo.browserVersion || discovered?.browserVersion
    let cdpConnected = Boolean(discovered) || cdpDirect.isConnected(browser)
    let error: string | undefined

    if (extInfo.connected) {
      mode = 'extension'
      try {
        tabs = await extensionBridge.refreshTabs(browser)
      } catch {
        tabs = extInfo.tabs
      }
    } else if (discovered || cdpDirect.isConnected(browser)) {
      mode = 'cdp'
      cdpConnected = true
      if (cdpDirect.isConnected(browser)) {
        try {
          tabs = await cdpDirect.listTabs(
            browser,
            cdpUrl,
            config.autoDiscoverDevToolsActivePort
          )
        } catch (err) {
          error = err instanceof Error ? err.message : String(err)
        }
      } else if (discovered?.source === 'http-endpoint' && /^https?:\/\//i.test(cdpUrl)) {
        // Lightweight tab count preview via /json/list without forcing a WebSocket attach
        try {
          const controller = new AbortController()
          const t = setTimeout(() => controller.abort(), 1200)
          const res = await fetch(`${cdpUrl.replace(/\/+$/, '')}/json/list`, {
            signal: controller.signal
          })
          clearTimeout(t)
          if (res.ok) {
            const arr = (await res.json()) as Array<Record<string, unknown>>
            tabs = arr
              .filter(
                (item) =>
                  item.type === 'page' &&
                  typeof item.id === 'string' &&
                  !String(item.url || '').startsWith('devtools://')
              )
              .map((item, idx) => ({
                tabId: String(item.id),
                browser,
                mode: 'cdp' as const,
                title: String(item.title || '(无标题)'),
                url: String(item.url || 'about:blank'),
                active: idx === 0,
                attached: false
              }))
          }
        } catch {
          // ignore
        }
      }
    }

    return {
      browser,
      label: browserLabel(browser),
      connected: extInfo.connected || cdpConnected,
      mode,
      extensionConnected: extInfo.connected,
      cdpConnected,
      cdpEndpoint: discovered?.displayEndpoint,
      cdpSource: discovered?.source,
      browserVersion,
      tabCount: tabs.length,
      attachedTabCount: tabs.filter((t) => t.attached).length,
      tabs,
      executablePath:
        browser === 'chrome' ? detectedExecutables.chrome : detectedExecutables.edge,
      error
    }
  }

  const buildStatusSnapshot = async (
    probeCdp = true
  ): Promise<PiBrowserControlStatus> => {
    const [chromeCh, edgeCh, builtinRaw] = await Promise.all([
      buildExternalChannelStatus('chrome', probeCdp),
      buildExternalChannelStatus('edge', probeCdp),
      getBuiltinStatusSafe()
    ])

    const builtinTab: BrowserTabInfo = {
      tabId: builtinRaw.tabId || 'builtin-main',
      browser: 'builtin',
      mode: 'builtin',
      title: builtinRaw.title || '软件内置浏览器',
      url: builtinRaw.url || 'about:blank',
      active: true,
      attached: builtinRaw.attached
    }

    const builtinCh: BrowserChannelStatus = {
      browser: 'builtin',
      label: '软件内置浏览器',
      connected: true,
      mode: 'builtin',
      extensionConnected: false,
      cdpConnected: builtinRaw.mounted,
      browserVersion: 'Electron Chromium Webview',
      tabCount: 1,
      attachedTabCount: builtinRaw.attached ? 1 : 0,
      tabs: [builtinTab]
    }

    let activeTarget: BrowserTargetKind | null = null
    if (config.defaultTarget !== 'auto') {
      activeTarget = config.defaultTarget
    } else if (chromeCh.extensionConnected) {
      activeTarget = 'chrome'
    } else if (edgeCh.extensionConnected) {
      activeTarget = 'edge'
    } else if (chromeCh.cdpConnected) {
      activeTarget = 'chrome'
    } else if (edgeCh.cdpConnected) {
      activeTarget = 'edge'
    } else {
      activeTarget = 'builtin'
    }

    const extensionDir = resolveExtensionDirectory()

    return {
      pluginActive,
      config: { ...config },
      bridgeListening: extensionBridge.isListening,
      bridgeHost: '127.0.0.1',
      bridgePort: config.bridgePort,
      bridgeUrl: `ws://127.0.0.1:${config.bridgePort}/extension`,
      bridgeError: extensionBridge.error,
      extensionDir,
      extensionExists: existsSync(join(extensionDir, 'manifest.json')),
      activeTarget,
      channels: {
        chrome: chromeCh,
        edge: edgeCh,
        builtin: builtinCh
      },
      lastUpdatedAt: Date.now()
    }
  }

  const scheduleEmitStatus = () => {
    if (!ctxRef) return
    if (statusEmitTimer) clearTimeout(statusEmitTimer)
    statusEmitTimer = setTimeout(() => {
      statusEmitTimer = null
      void buildStatusSnapshot(false)
        .then((snap) => {
          ctxRef?.emit('status_updated', snap)
        })
        .catch(() => {})
    }, 200)
  }

  extensionBridge.setOnStateChange(() => {
    scheduleEmitStatus()
  })

  const pickPreferredBrowser = async (
    requested?: string
  ): Promise<{ browser: BrowserTargetKind; mode: BrowserConnectionMode }> => {
    const clean = (requested || '').trim().toLowerCase() as BrowserPreferredTarget
    const target: BrowserPreferredTarget =
      clean && VALID_TARGETS.has(clean) ? clean : config.defaultTarget

    const resolveExternal = async (
      b: ExternalBrowserKind,
      strict: boolean
    ): Promise<{ browser: ExternalBrowserKind; mode: BrowserConnectionMode } | null> => {
      if (extensionBridge.isConnected(b)) {
        return { browser: b, mode: 'extension' }
      }
      const discovered = await cdpDirect
        .discover(b, getCdpUrlFor(b), config.autoDiscoverDevToolsActivePort)
        .catch(() => null)
      if (discovered || cdpDirect.isConnected(b)) {
        return { browser: b, mode: 'cdp' }
      }
      if (strict && config.autoLaunchDebugFallback) {
        const launched = await autoLaunchDebugService(b)
        if (launched) {
          return { browser: b, mode: 'cdp' }
        }
      }
      if (strict) {
        const name = browserLabel(b)
        throw new Error(
          `未能连接到 ${name}（未检测到已安装的伴侣扩展，且自动拉起调试模式失败）。\n建议在「设置 → 浏览器控制」点击 ${name} 卡片上的「安装扩展」以接管日常已登录的浏览器，或改用内置浏览器（browser: "builtin"）。`
        )
      }
      return null
    }

    if (target === 'builtin') {
      return { browser: 'builtin', mode: 'builtin' }
    }
    if (target === 'chrome') {
      return (await resolveExternal('chrome', true))!
    }
    if (target === 'edge') {
      return (await resolveExternal('edge', true))!
    }

    // auto priority: connected Chrome ext -> connected Edge ext -> Chrome CDP -> Edge CDP -> Builtin
    if (extensionBridge.isConnected('chrome')) {
      return { browser: 'chrome', mode: 'extension' }
    }
    if (extensionBridge.isConnected('edge')) {
      return { browser: 'edge', mode: 'extension' }
    }
    const chromeCdp = await resolveExternal('chrome', false)
    if (chromeCdp) return chromeCdp
    const edgeCdp = await resolveExternal('edge', false)
    if (edgeCdp) return edgeCdp

    return { browser: 'builtin', mode: 'builtin' }
  }

  const listTabsFor = async (
    browser: BrowserTargetKind,
    mode: BrowserConnectionMode
  ): Promise<BrowserTabInfo[]> => {
    if (browser === 'builtin') {
      const s = await getBuiltinStatusSafe()
      return [
        {
          tabId: s.tabId || 'builtin-main',
          browser: 'builtin',
          mode: 'builtin',
          title: s.title || '软件内置浏览器',
          url: s.url || 'about:blank',
          active: true,
          attached: s.attached
        }
      ]
    }
    if (mode === 'extension') {
      return extensionBridge.refreshTabs(browser)
    }
    return cdpDirect.listTabs(
      browser,
      getCdpUrlFor(browser),
      config.autoDiscoverDevToolsActivePort
    )
  }

  const resolveTabSession = async (
    requestedBrowser?: string,
    requestedTabId?: string,
    opts?: { allowRestrictedActive?: boolean }
  ): Promise<ResolvedSession> => {
    const { browser, mode } = await pickPreferredBrowser(requestedBrowser)

    if (browser === 'builtin') {
      if (!ctxRef) throw new Error('插件上下文未初始化')
      const cdp: CdpAdapter = {
        send: async <T = unknown>(
          method: string,
          params?: Record<string, unknown>,
          timeoutMs?: number
        ): Promise<T> => {
          return ctxRef!.host.callMain<T>(
            'builtinBrowser.cdpSend',
            {
              method,
              params: params ?? {},
              autoOpen: config.autoOpenBuiltinPanel
            },
            timeoutMs ?? config.actionTimeoutMs
          )
        }
      }
      return { browser: 'builtin', mode: 'builtin', tabId: 'builtin-main', cdp }
    }

    const tabs = await listTabsFor(browser, mode)
    let tabId = requestedTabId?.trim() || ''

    if (!tabId) {
      const remembered = lastTabByBrowser.get(browser)
      if (remembered && tabs.some((t) => t.tabId === remembered)) {
        tabId = remembered
      }
    }

    if (!tabId) {
      const isNormal = (u: string) => /^https?:\/\//i.test(u)
      const picked =
        (opts?.allowRestrictedActive
          ? tabs.find((t) => t.active)
          : tabs.find((t) => t.active && isNormal(t.url)) ??
            tabs.find((t) => isNormal(t.url)) ??
            tabs.find((t) => t.active)) ?? tabs[0]

      if (picked) {
        tabId = picked.tabId
      } else {
        // Create a fresh tab if browser has no pages
        if (mode === 'extension') {
          const created = await extensionBridge.request<{ tabId: string }>(
            browser,
            'tabs.create',
            { url: 'about:blank', active: true, waitUntilLoad: false }
          )
          tabId = created.tabId
        } else {
          const created = await cdpDirect.createTab(
            browser,
            'about:blank',
            getCdpUrlFor(browser),
            config.autoDiscoverDevToolsActivePort
          )
          tabId = created.tabId
        }
      }
    }

    lastTabByBrowser.set(browser, tabId)

    const cdp: CdpAdapter =
      mode === 'extension'
        ? {
            send: <T = unknown>(
              method: string,
              params?: Record<string, unknown>,
              timeoutMs?: number
            ) =>
              extensionBridge.sendCdpCommand<T>(
                browser,
                tabId,
                method,
                params,
                timeoutMs ?? config.actionTimeoutMs
              )
          }
        : {
            send: <T = unknown>(
              method: string,
              params?: Record<string, unknown>,
              timeoutMs?: number
            ) =>
              cdpDirect.sendCdpCommand<T>(
                browser,
                tabId,
                method,
                params,
                getCdpUrlFor(browser),
                config.autoDiscoverDevToolsActivePort,
                timeoutMs ?? config.actionTimeoutMs
              )
          }

    return { browser, mode, tabId, cdp }
  }

  const commonBrowserParam = {
    browser: {
      type: 'string' as const,
      enum: ['auto', 'chrome', 'edge', 'builtin'],
      description:
        '目标浏览器：auto（默认自动选择已连接的 Chrome/Edge 或内置浏览器）、chrome、edge、builtin（软件右侧内置浏览器）。'
    },
    tabId: {
      type: 'string' as const,
      description: '可选标签页 ID（来自 browser_tabs 或 browser_status），不传则默认操作当前活动标签页。'
    }
  }

  const tools: AppToolDefinition[] = [
    {
      name: 'browser_status',
      label: '浏览器连接状态',
      scope: 'all',
      description:
        '查看 Chrome、Edge 与软件内置浏览器的连接状态、连接方式（伴侣扩展 / CDP 远程调试 / 内置 Webview）以及全部已打开标签页列表。',
      parameters: {
        type: 'object',
        properties: {
          refresh: {
            type: 'boolean',
            description: '是否重新探测 CDP 端口与刷新标签页列表，默认 true。'
          }
        }
      },
      async execute(args): Promise<AppToolResult> {
        const snap = await buildStatusSnapshot(args.refresh !== false)
        const lines: string[] = [
          `当前推荐目标: ${snap.activeTarget ? browserLabel(snap.activeTarget) : '无'}`,
          `扩展桥接服务: ${snap.bridgeListening ? `监听中 (${snap.bridgeUrl})` : `未启动 (${snap.bridgeError || '未知'})`}`,
          ''
        ]

        let totalTabs = 0
        for (const key of ['chrome', 'edge', 'builtin'] as const) {
          const ch = snap.channels[key]
          totalTabs += ch.tabCount
          const modeLabel =
            ch.mode === 'extension'
              ? '伴侣扩展 (chrome.debugger)'
              : ch.mode === 'cdp'
                ? `原生 CDP (${ch.cdpEndpoint || '已连接'})`
                : ch.mode === 'builtin'
                  ? 'Electron 内置 Webview (CDP)'
                  : '未连接'
          lines.push(
            `### ${ch.label} [${key}] — ${ch.connected ? '已就绪' : '未连接'} (${modeLabel})`
          )
          if (ch.browserVersion) lines.push(`版本: ${ch.browserVersion}`)
          if (ch.tabs.length > 0) {
            for (const t of ch.tabs.slice(0, 20)) {
              const flags = [
                t.active ? 'active' : '',
                t.attached ? 'debugging' : ''
              ]
                .filter(Boolean)
                .join(', ')
              lines.push(
                `- [tabId=${t.tabId}] ${t.title} — ${t.url}${flags ? ` (${flags})` : ''}`
              )
            }
            if (ch.tabs.length > 20) {
              lines.push(`- ... 另有 ${ch.tabs.length - 20} 个标签页`)
            }
          } else if (ch.connected) {
            lines.push('- 暂无打开的网页标签页')
          }
          lines.push('')
        }

        const details: BrowserToolDetails = {
          tool: 'browser_status',
          action: 'status',
          browser: snap.activeTarget ?? undefined,
          tabCount: totalTabs,
          message: `Chrome ${snap.channels.chrome.connected ? '已连' : '未连'} · Edge ${snap.channels.edge.connected ? '已连' : '未连'} · 内置就绪`
        }

        return {
          content: lines.join('\n').trim(),
          details
        }
      }
    },

    {
      name: 'browser_tabs',
      label: '浏览器标签页管理',
      scope: 'all',
      description:
        '管理浏览器标签页：list（列出全部标签页）、new（新建标签页并打开 URL）、switch（切换并激活指定标签页）、close（关闭标签页）。',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['list', 'new', 'switch', 'close'],
            description: '标签页操作类型'
          },
          browser: commonBrowserParam.browser,
          tabId: commonBrowserParam.tabId,
          url: {
            type: 'string',
            description: '仅 action=new 时使用，新建标签页要打开的网址'
          }
        },
        required: ['action']
      },
      async execute(args): Promise<AppToolResult> {
        const action = String(args.action || 'list')
        const { browser, mode } = await pickPreferredBrowser(
          args.browser as string | undefined
        )

        if (browser === 'builtin') {
          if (action === 'new' && typeof args.url === 'string' && args.url.trim()) {
            const nav = await ctxRef!.host.callMain<{ title: string; url: string }>(
              'builtinBrowser.navigate',
              {
                url: normalizeUrlInput(args.url),
                autoOpen: config.autoOpenBuiltinPanel,
                timeoutMs: config.actionTimeoutMs
              }
            )
            return {
              content: `内置浏览器为单标签视图，已在内置浏览器打开：${nav.title} (${nav.url})`,
              details: {
                tool: 'browser_tabs',
                action,
                browser,
                mode,
                tabId: 'builtin-main',
                title: nav.title,
                url: nav.url,
                tabCount: 1
              } satisfies BrowserToolDetails
            }
          }
          const tabs = await listTabsFor('builtin', 'builtin')
          return {
            content: `软件内置浏览器当前页面：[tabId=${tabs[0].tabId}] ${tabs[0].title} — ${tabs[0].url}`,
            details: {
              tool: 'browser_tabs',
              action,
              browser,
              mode,
              tabId: tabs[0].tabId,
              title: tabs[0].title,
              url: tabs[0].url,
              tabCount: 1
            } satisfies BrowserToolDetails
          }
        }

        if (action === 'list') {
          const tabs = await listTabsFor(browser, mode)
          const text =
            tabs.length === 0
              ? `${browserLabel(browser)} 当前没有打开的标签页。`
              : `${browserLabel(browser)} 共 ${tabs.length} 个标签页：\n` +
                tabs
                  .map(
                    (t, i) =>
                      `${i + 1}. [tabId=${t.tabId}] ${t.title} — ${t.url}${t.active ? ' [当前]' : ''}${t.attached ? ' [调试中]' : ''}`
                  )
                  .join('\n')
          return {
            content: text,
            details: {
              tool: 'browser_tabs',
              action,
              browser,
              mode,
              tabCount: tabs.length,
              message: `共 ${tabs.length} 个标签页`
            } satisfies BrowserToolDetails
          }
        }

        if (action === 'new') {
          const targetUrl =
            typeof args.url === 'string' && args.url.trim()
              ? normalizeUrlInput(args.url)
              : 'about:blank'
          let createdTab: BrowserTabInfo
          if (mode === 'extension') {
            const res = await extensionBridge.request<{
              tabId: string
              title?: string
              url?: string
            }>(browser, 'tabs.create', {
              url: targetUrl,
              active: true,
              timeoutMs: config.actionTimeoutMs
            })
            createdTab = {
              tabId: res.tabId,
              browser,
              mode,
              title: res.title || '',
              url: res.url || targetUrl,
              active: true,
              attached: false
            }
          } else {
            createdTab = await cdpDirect.createTab(
              browser,
              targetUrl,
              getCdpUrlFor(browser),
              config.autoDiscoverDevToolsActivePort
            )
          }
          lastTabByBrowser.set(browser, createdTab.tabId)
          return {
            content: `已在 ${browserLabel(browser)} 新建标签页 [tabId=${createdTab.tabId}]：${createdTab.title || '(加载中)'} — ${createdTab.url}`,
            details: {
              tool: 'browser_tabs',
              action,
              browser,
              mode,
              tabId: createdTab.tabId,
              title: createdTab.title,
              url: createdTab.url
            } satisfies BrowserToolDetails
          }
        }

        const targetTabId = String(args.tabId ?? '').trim()
        if (!targetTabId) {
          throw new Error(`action=${action} 需要提供 tabId 参数（可先通过 browser_tabs action=list 获取）。`)
        }

        if (action === 'switch') {
          if (mode === 'extension') {
            await extensionBridge.request(browser, 'tabs.activate', {
              tabId: targetTabId
            })
          } else {
            await cdpDirect.activateTab(
              browser,
              targetTabId,
              getCdpUrlFor(browser),
              config.autoDiscoverDevToolsActivePort
            )
          }
          lastTabByBrowser.set(browser, targetTabId)
          const tabs = await listTabsFor(browser, mode)
          const current = tabs.find((t) => t.tabId === targetTabId)
          return {
            content: `已切换到 ${browserLabel(browser)} 标签页 [tabId=${targetTabId}]：${current?.title ?? ''} (${current?.url ?? ''})`,
            details: {
              tool: 'browser_tabs',
              action,
              browser,
              mode,
              tabId: targetTabId,
              title: current?.title,
              url: current?.url
            } satisfies BrowserToolDetails
          }
        }

        if (action === 'close') {
          if (mode === 'extension') {
            await extensionBridge.request(browser, 'tabs.close', {
              tabId: targetTabId
            })
          } else {
            await cdpDirect.closeTab(
              browser,
              targetTabId,
              getCdpUrlFor(browser),
              config.autoDiscoverDevToolsActivePort
            )
          }
          if (lastTabByBrowser.get(browser) === targetTabId) {
            lastTabByBrowser.delete(browser)
          }
          refMapsByKey.delete(refKey(browser, targetTabId))
          return {
            content: `已关闭 ${browserLabel(browser)} 标签页 [tabId=${targetTabId}]。`,
            details: {
              tool: 'browser_tabs',
              action,
              browser,
              mode,
              tabId: targetTabId
            } satisfies BrowserToolDetails
          }
        }

        throw new Error(`不支持的标签页操作：${action}`)
      }
    },

    {
      name: 'browser_navigate',
      label: '浏览器页面导航',
      scope: 'all',
      description:
        '在指定浏览器标签页中打开网页 URL，或执行后退（back）、前进（forward）、刷新（reload）操作。',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['goto', 'back', 'forward', 'reload'],
            description: '导航动作，默认 goto'
          },
          url: {
            type: 'string',
            description: '当 action=goto 时必填，要访问的目标网址'
          },
          bypassCache: {
            type: 'boolean',
            description: '仅 reload 时有效，是否忽略缓存强制刷新'
          },
          browser: commonBrowserParam.browser,
          tabId: commonBrowserParam.tabId
        }
      },
      async execute(args, ctx): Promise<AppToolResult> {
        const action = String(args.action || (args.url ? 'goto' : 'reload'))
        const session = await resolveTabSession(
          args.browser as string | undefined,
          args.tabId as string | undefined,
          { allowRestrictedActive: true }
        )

        ctx.onProgress(
          `正在 ${browserLabel(session.browser)} 中执行 ${action}${args.url ? ` → ${args.url}` : ''}…`,
          'replace'
        )

        let title = ''
        let url = ''

        if (session.browser === 'builtin') {
          if (action === 'goto') {
            const rawUrl = String(args.url ?? '').trim()
            if (!rawUrl) throw new Error('goto 操作必须提供 url 参数')
            const res = await ctxRef!.host.callMain<{ title: string; url: string }>(
              'builtinBrowser.navigate',
              {
                url: normalizeUrlInput(rawUrl),
                autoOpen: config.autoOpenBuiltinPanel,
                timeoutMs: config.actionTimeoutMs
              },
              config.actionTimeoutMs + 5000
            )
            title = res.title
            url = res.url
          } else if (action === 'back') {
            const res = await ctxRef!.host.callMain<{ title: string; url: string }>(
              'builtinBrowser.goBack',
              { autoOpen: config.autoOpenBuiltinPanel }
            )
            title = res.title
            url = res.url
          } else if (action === 'forward') {
            const res = await ctxRef!.host.callMain<{ title: string; url: string }>(
              'builtinBrowser.goForward',
              { autoOpen: config.autoOpenBuiltinPanel }
            )
            title = res.title
            url = res.url
          } else {
            const res = await ctxRef!.host.callMain<{ title: string; url: string }>(
              'builtinBrowser.reload',
              {
                bypassCache: Boolean(args.bypassCache),
                autoOpen: config.autoOpenBuiltinPanel
              }
            )
            title = res.title
            url = res.url
          }
        } else if (session.mode === 'extension') {
          if (action === 'goto') {
            const rawUrl = String(args.url ?? '').trim()
            if (!rawUrl) throw new Error('goto 操作必须提供 url 参数')
            const res = await extensionBridge.request<{ title: string; url: string }>(
              session.browser,
              'tabs.navigate',
              {
                tabId: session.tabId,
                url: normalizeUrlInput(rawUrl),
                timeoutMs: config.actionTimeoutMs
              },
              config.actionTimeoutMs + 5000
            )
            title = res.title
            url = res.url
          } else if (action === 'back') {
            const res = await extensionBridge.request<{ title: string; url: string }>(
              session.browser,
              'tabs.goBack',
              { tabId: session.tabId }
            )
            title = res.title
            url = res.url
          } else if (action === 'forward') {
            const res = await extensionBridge.request<{ title: string; url: string }>(
              session.browser,
              'tabs.goForward',
              { tabId: session.tabId }
            )
            title = res.title
            url = res.url
          } else {
            const res = await extensionBridge.request<{ title: string; url: string }>(
              session.browser,
              'tabs.reload',
              {
                tabId: session.tabId,
                bypassCache: Boolean(args.bypassCache),
                timeoutMs: config.actionTimeoutMs
              },
              config.actionTimeoutMs + 5000
            )
            title = res.title
            url = res.url
          }
        } else {
          // Direct CDP
          if (action === 'goto') {
            const rawUrl = String(args.url ?? '').trim()
            if (!rawUrl) throw new Error('goto 操作必须提供 url 参数')
            await session.cdp.send('Page.navigate', {
              url: normalizeUrlInput(rawUrl)
            })
            await new Promise((r) => setTimeout(r, 900))
          } else if (action === 'reload') {
            await session.cdp.send('Page.reload', {
              ignoreCache: Boolean(args.bypassCache)
            })
            await new Promise((r) => setTimeout(r, 800))
          } else if (action === 'back') {
            await session.cdp.send('Runtime.evaluate', { expression: 'history.back()' })
            await new Promise((r) => setTimeout(r, 600))
          } else if (action === 'forward') {
            await session.cdp.send('Runtime.evaluate', { expression: 'history.forward()' })
            await new Promise((r) => setTimeout(r, 600))
          }
          const meta = await getPageMeta(session.cdp)
          title = meta.title
          url = meta.url
        }

        // Invalidate stale element refs on navigation
        refMapsByKey.delete(refKey(session.browser, session.tabId))

        return {
          content: `导航完成（${browserLabel(session.browser)} · tabId=${session.tabId}）\n标题: ${title || '(无标题)'}\nURL: ${url}`,
          details: {
            tool: 'browser_navigate',
            action,
            browser: session.browser,
            mode: session.mode,
            tabId: session.tabId,
            title,
            url
          } satisfies BrowserToolDetails
        }
      }
    },

    {
      name: 'browser_snapshot',
      label: '获取页面无障碍快照',
      scope: 'all',
      description:
        '捕获当前页面的结构化无障碍树快照（Accessibility Snapshot），为所有可交互元素分配简短编号 [ref=e1]、[ref=e2]…。随后可将 ref 传入 browser_interact 进行精准点击、输入与表单填写。',
      parameters: {
        type: 'object',
        properties: {
          interactiveOnly: {
            type: 'boolean',
            description: '是否仅输出可交互元素（按钮、链接、输入框、选项等），适合复杂长页面，默认 false。'
          },
          maxChars: {
            type: 'integer',
            description: '最大返回字符数，默认 16000。'
          },
          browser: commonBrowserParam.browser,
          tabId: commonBrowserParam.tabId
        }
      },
      async execute(args, ctx): Promise<AppToolResult> {
        const session = await resolveTabSession(
          args.browser as string | undefined,
          args.tabId as string | undefined
        )
        ctx.onProgress(
          `正在提取 ${browserLabel(session.browser)} 页面无障碍结构快照…`,
          'replace'
        )
        const snap = await buildAccessibilitySnapshot(session.cdp, {
          interactiveOnly: Boolean(args.interactiveOnly),
          maxChars: typeof args.maxChars === 'number' ? args.maxChars : 16000
        })

        refMapsByKey.set(refKey(session.browser, session.tabId), snap.refMap)

        return {
          content: `[${browserLabel(session.browser)} · ${session.mode} · tabId=${session.tabId}]\n${snap.snapshotText}`,
          details: {
            tool: 'browser_snapshot',
            action: args.interactiveOnly ? 'interactive_snapshot' : 'snapshot',
            browser: session.browser,
            mode: session.mode,
            tabId: session.tabId,
            title: snap.title,
            url: snap.url,
            refCount: snap.refCount,
            snapshotPreview: snap.snapshotText.slice(0, 1200)
          } satisfies BrowserToolDetails
        }
      }
    },

    {
      name: 'browser_interact',
      label: '浏览器页面交互',
      scope: 'all',
      description:
        '对网页执行真实交互动作：click（点击）、double_click（双击）、right_click（右键）、hover（悬停）、fill（清空并输入文本）、type（追加输入文本）、press_key（按下按键或组合键如 Enter / Control+a）、select（选择下拉框）、scroll（滚动）、wait（等待元素/文本/时间）、dialog（确认或取消 alert/confirm/prompt 弹窗）。优先使用 browser_snapshot 返回的 ref（如 e12），也可使用 CSS selector 或坐标 (x, y)。',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: [
              'click',
              'double_click',
              'right_click',
              'hover',
              'fill',
              'type',
              'press_key',
              'select',
              'scroll',
              'wait',
              'dialog'
            ],
            description: '交互动作类型'
          },
          ref: {
            type: 'string',
            description: '来自 browser_snapshot 的元素编号，例如 e5'
          },
          selector: {
            type: 'string',
            description: '可选 CSS 选择器（当未提供 ref 时使用）'
          },
          x: {
            type: 'number',
            description: '可选视口 X 坐标（像素）'
          },
          y: {
            type: 'number',
            description: '可选视口 Y 坐标（像素）'
          },
          text: {
            type: 'string',
            description: 'fill/type 时要输入的文本；wait 时要等待页面出现的文本；dialog 时为 prompt 输入内容'
          },
          submit: {
            type: 'boolean',
            description: 'fill/type 后是否自动按下 Enter 提交'
          },
          key: {
            type: 'string',
            description: 'press_key 时的按键名称，例如 Enter、Tab、Escape、Control+a、ArrowDown'
          },
          value: {
            type: 'string',
            description: 'select 时要选中的选项值或文本'
          },
          direction: {
            type: 'string',
            enum: ['down', 'up', 'left', 'right', 'top', 'bottom'],
            description: 'scroll 时的滚动方向，默认 down'
          },
          amount: {
            type: 'number',
            description: 'scroll 时的滚动像素量，默认 600'
          },
          ms: {
            type: 'number',
            description: 'wait 时的固定等待毫秒数（如 1000）'
          },
          urlIncludes: {
            type: 'string',
            description: 'wait 时等待 URL 包含指定子串'
          },
          accept: {
            type: 'boolean',
            description: 'dialog 时是否点击确定（true）或取消（false），默认 true'
          },
          browser: commonBrowserParam.browser,
          tabId: commonBrowserParam.tabId
        },
        required: ['action']
      },
      async execute(args, ctx): Promise<AppToolResult> {
        const action = String(args.action || '')
        const session = await resolveTabSession(
          args.browser as string | undefined,
          args.tabId as string | undefined
        )
        const refMap = refMapsByKey.get(refKey(session.browser, session.tabId))

        let summary = ''
        switch (action) {
          case 'click':
            summary = await performClick(session.cdp, refMap, {
              ref: args.ref as string | undefined,
              selector: args.selector as string | undefined,
              x: typeof args.x === 'number' ? args.x : undefined,
              y: typeof args.y === 'number' ? args.y : undefined,
              button: 'left',
              clickCount: 1
            })
            break
          case 'double_click':
            summary = await performClick(session.cdp, refMap, {
              ref: args.ref as string | undefined,
              selector: args.selector as string | undefined,
              x: typeof args.x === 'number' ? args.x : undefined,
              y: typeof args.y === 'number' ? args.y : undefined,
              button: 'left',
              clickCount: 2
            })
            break
          case 'right_click':
            summary = await performClick(session.cdp, refMap, {
              ref: args.ref as string | undefined,
              selector: args.selector as string | undefined,
              x: typeof args.x === 'number' ? args.x : undefined,
              y: typeof args.y === 'number' ? args.y : undefined,
              button: 'right',
              clickCount: 1
            })
            break
          case 'hover':
            summary = await performHover(session.cdp, refMap, {
              ref: args.ref as string | undefined,
              selector: args.selector as string | undefined,
              x: typeof args.x === 'number' ? args.x : undefined,
              y: typeof args.y === 'number' ? args.y : undefined
            })
            break
          case 'fill':
          case 'type':
            summary = await performFillOrType(session.cdp, refMap, {
              ref: args.ref as string | undefined,
              selector: args.selector as string | undefined,
              text: String(args.text ?? ''),
              clear: action === 'fill',
              submit: Boolean(args.submit)
            })
            break
          case 'press_key':
            summary = await performPressKey(session.cdp, String(args.key ?? ''))
            break
          case 'select':
            summary = await performSelectOption(session.cdp, refMap, {
              ref: args.ref as string | undefined,
              selector: args.selector as string | undefined,
              value: String(args.value ?? args.text ?? '')
            })
            break
          case 'scroll':
            summary = await performScroll(session.cdp, refMap, {
              direction: args.direction as
                | 'down'
                | 'up'
                | 'left'
                | 'right'
                | 'top'
                | 'bottom'
                | undefined,
              amount: typeof args.amount === 'number' ? args.amount : undefined,
              ref: args.ref as string | undefined,
              selector: args.selector as string | undefined
            })
            break
          case 'wait':
            summary = await performWaitFor(session.cdp, {
              ms: typeof args.ms === 'number' ? args.ms : undefined,
              selector: args.selector as string | undefined,
              text: args.text as string | undefined,
              urlIncludes: args.urlIncludes as string | undefined,
              timeoutMs: config.actionTimeoutMs,
              signal: ctx.signal
            })
            break
          case 'dialog':
            summary = await performHandleDialog(
              session.cdp,
              args.accept !== false,
              typeof args.text === 'string' ? args.text : undefined
            )
            break
          default:
            throw new Error(`未知交互动作：${action}`)
        }

        const meta = await getPageMeta(session.cdp)
        return {
          content: `${summary}\n当前页面: ${meta.title || '(无标题)'} (${meta.url})`,
          details: {
            tool: 'browser_interact',
            action,
            browser: session.browser,
            mode: session.mode,
            tabId: session.tabId,
            title: meta.title,
            url: meta.url,
            message: summary
          } satisfies BrowserToolDetails
        }
      }
    },

    {
      name: 'browser_screenshot',
      label: '浏览器页面截图',
      scope: 'all',
      description:
        '截取当前浏览器页面（可视区域或整页）的截图。默认会将截图直接回传给模型查看，也可指定 savePath 保存到本地磁盘。',
      parameters: {
        type: 'object',
        properties: {
          fullPage: {
            type: 'boolean',
            description: '是否截取完整滚动长图，默认 false（仅可视区域）。'
          },
          format: {
            type: 'string',
            enum: ['jpeg', 'png'],
            description: '图片格式，默认 jpeg（体积更小，适合模型快速查看）。'
          },
          savePath: {
            type: 'string',
            description: '可选保存路径（相对当前工作区或绝对路径），例如 screenshots/page.png。'
          },
          browser: commonBrowserParam.browser,
          tabId: commonBrowserParam.tabId
        }
      },
      async execute(args, ctx): Promise<AppToolResult> {
        const session = await resolveTabSession(
          args.browser as string | undefined,
          args.tabId as string | undefined
        )
        ctx.onProgress(`正在截取 ${browserLabel(session.browser)} 页面画面…`, 'replace')

        const [meta, shot] = await Promise.all([
          getPageMeta(session.cdp),
          capturePageScreenshot(session.cdp, {
            fullPage: Boolean(args.fullPage),
            format: args.format as 'jpeg' | 'png' | undefined,
            savePath: args.savePath as string | undefined,
            cwd: ctx.cwd
          })
        ])

        const kb = Math.max(1, Math.round(shot.bytes / 1024))
        const dataUrl = `data:${shot.mimeType};base64,${shot.base64}`
        const lines = [
          `已截取 ${browserLabel(session.browser)} ${args.fullPage ? '整页' : '视口'}截图 (${kb} KB)`,
          `页面: ${meta.title || '(无标题)'} (${meta.url})`
        ]
        if (shot.savedPath) {
          lines.push(`已保存到: ${shot.savedPath}`)
        }

        return {
          content: lines.join('\n'),
          images: config.attachScreenshotToModel
            ? [{ data: shot.base64, mimeType: shot.mimeType }]
            : undefined,
          details: {
            tool: 'browser_screenshot',
            action: args.fullPage ? 'full_page' : 'viewport',
            browser: session.browser,
            mode: session.mode,
            tabId: session.tabId,
            title: meta.title,
            url: meta.url,
            screenshotDataUrl: dataUrl,
            screenshotPath: shot.savedPath,
            message: `${kb} KB`
          } satisfies BrowserToolDetails
        }
      }
    },

    {
      name: 'browser_evaluate',
      label: '执行页面 JavaScript',
      scope: 'all',
      description:
        '在目标浏览器页面上下文中执行任意 JavaScript 代码或表达式（支持 async/await），并返回序列化后的执行结果。',
      parameters: {
        type: 'object',
        properties: {
          expression: {
            type: 'string',
            description: '要执行的 JavaScript 表达式或 IIFE 函数，例如 document.title 或 (() => ...)()'
          },
          browser: commonBrowserParam.browser,
          tabId: commonBrowserParam.tabId
        },
        required: ['expression']
      },
      async execute(args): Promise<AppToolResult> {
        const session = await resolveTabSession(
          args.browser as string | undefined,
          args.tabId as string | undefined
        )
        const expression = String(args.expression ?? '')
        const res = await evaluatePageScript(
          session.cdp,
          expression,
          config.actionTimeoutMs
        )
        const meta = await getPageMeta(session.cdp)
        return {
          content: res.valueText,
          isError: res.isError,
          details: {
            tool: 'browser_evaluate',
            action: 'evaluate',
            browser: session.browser,
            mode: session.mode,
            tabId: session.tabId,
            title: meta.title,
            url: meta.url,
            evalResultPreview: res.valueText.slice(0, 1200)
          } satisfies BrowserToolDetails
        }
      }
    },

    {
      name: 'browser_inspect',
      label: '页面内容与调试信息检查',
      scope: 'all',
      description:
        '提取页面纯文本与链接（mode=text），或查看控制台日志（mode=console）与网络请求记录（mode=network）。',
      parameters: {
        type: 'object',
        properties: {
          mode: {
            type: 'string',
            enum: ['text', 'console', 'network'],
            description: '检查模式：text（页面正文与链接）、console（控制台输出）、network（网络请求列表）'
          },
          selector: {
            type: 'string',
            description: '仅 mode=text 时可选，限定提取指定 CSS 容器内的文本'
          },
          limit: {
            type: 'integer',
            description: '返回的最大日志/请求条数，默认 40'
          },
          clear: {
            type: 'boolean',
            description: '读取 console/network 后是否清空缓冲，默认 false'
          },
          browser: commonBrowserParam.browser,
          tabId: commonBrowserParam.tabId
        },
        required: ['mode']
      },
      async execute(args): Promise<AppToolResult> {
        const inspectMode = String(args.mode || 'text')
        const limit = clampInt(args.limit, 40, 1, 150)
        const session = await resolveTabSession(
          args.browser as string | undefined,
          args.tabId as string | undefined
        )

        if (inspectMode === 'text') {
          const extracted = await extractPageText(
            session.cdp,
            args.selector as string | undefined
          )
          const linkLines = extracted.links
            .slice(0, 25)
            .map((l) => `- ${l.text || l.href}: ${l.href}`)
          const content = [
            `页面: ${extracted.title || '(无标题)'}`,
            `URL: ${extracted.url}`,
            '',
            extracted.text || '(无正文内容)',
            ...(linkLines.length > 0 ? ['', '### 页面主要链接', ...linkLines] : [])
          ].join('\n')
          return {
            content,
            details: {
              tool: 'browser_inspect',
              action: 'text',
              browser: session.browser,
              mode: session.mode,
              tabId: session.tabId,
              title: extracted.title,
              url: extracted.url,
              snapshotPreview: content.slice(0, 1200)
            } satisfies BrowserToolDetails
          }
        }

        let logs: { console: ConsoleLogEntry[]; network: NetworkRequestEntry[] }
        if (session.browser === 'builtin') {
          logs = await ctxRef!.host.callMain<{
            console: ConsoleLogEntry[]
            network: NetworkRequestEntry[]
          }>('builtinBrowser.getLogs', { clear: Boolean(args.clear) })
        } else if (session.mode === 'extension') {
          logs = extensionBridge.getTabLogs(
            session.browser,
            session.tabId,
            Boolean(args.clear)
          )
        } else {
          logs = cdpDirect.getLogs(
            session.browser,
            session.tabId,
            Boolean(args.clear)
          )
        }

        const meta = await getPageMeta(session.cdp)
        if (inspectMode === 'console') {
          const items = logs.console.slice(-limit)
          const text =
            items.length === 0
              ? '当前暂无捕获到的控制台日志。'
              : items
                  .map(
                    (c) =>
                      `[${new Date(c.timestamp).toLocaleTimeString()}] [${c.level.toUpperCase()}] ${c.text}${c.url ? ` (${c.url}${c.lineNumber ? `:${c.lineNumber}` : ''})` : ''}`
                  )
                  .join('\n')
          return {
            content: text,
            details: {
              tool: 'browser_inspect',
              action: 'console',
              browser: session.browser,
              mode: session.mode,
              tabId: session.tabId,
              title: meta.title,
              url: meta.url,
              consoleCount: items.length
            } satisfies BrowserToolDetails
          }
        }

        const reqs = logs.network.slice(-limit)
        const text =
          reqs.length === 0
            ? '当前暂无捕获到的网络请求记录。'
            : reqs
                .map(
                  (r) =>
                    `[${r.method}] ${r.status ?? (r.errorText ? `ERR:${r.errorText}` : 'PENDING')} ${r.resourceType ? `(${r.resourceType}) ` : ''}${r.url}`
                )
                .join('\n')
        return {
          content: text,
          details: {
            tool: 'browser_inspect',
            action: 'network',
            browser: session.browser,
            mode: session.mode,
            tabId: session.tabId,
            title: meta.title,
            url: meta.url,
            networkCount: reqs.length
          } satisfies BrowserToolDetails
        }
      }
    }
  ]

  return {
    manifest: {
      id: 'pi-browser-control',
      name: '浏览器控制 (pi-browser-control)',
      version: '0.1.0',
      description:
        '基于 chrome.debugger 伴侣扩展与原生 CDP 协议，统一控制 Google Chrome、Microsoft Edge（完整接管已登录会话与全部标签页）以及软件内置浏览器。',
      author: 'Pi-App',
      defaultEnabled: true
    },

    tools,

    systemPromptSection() {
      const chromeConnected = extensionBridge.isConnected('chrome')
      const edgeConnected = extensionBridge.isConnected('edge')
      const liveHint = [
        chromeConnected ? 'Chrome（扩展已连接）' : null,
        edgeConnected ? 'Edge（扩展已连接）' : null,
        '软件内置浏览器（随时可用）'
      ]
        .filter(Boolean)
        .join('、')

      return [
        '## Browser Control (pi-browser-control)',
        `当前可用浏览器通道：${liveHint}。默认目标配置为 \`${config.defaultTarget}\`。`,
        '当用户要求打开网页、查看页面、操作 Chrome / Edge 或软件内置浏览器、填写表单、调试前端页面、抓取登录态页面内容时，优先使用 `browser_*` 工具：',
        '1. 先调用 `browser_status` 或 `browser_tabs(action="list")` 了解可用浏览器和标签页，或用 `browser_navigate` 打开网址。',
        '2. 交互前先调用 `browser_snapshot` 获取带 `[ref=eN]` 编号的无障碍页面快照，再用 `browser_interact`（传入 `ref`）进行精准点击、填充、按键或滚动。',
        '3. 需要视觉确认布局/图片或排查样式时，调用 `browser_screenshot`；需要调试报错/接口时调用 `browser_inspect(mode="console"|"network")` 或 `browser_evaluate`。',
        '4. 若用户明确指定控制 Chrome、Edge 或内置浏览器，请相应传入 `browser: "chrome" | "edge" | "builtin"`（若 Chrome/Edge 未安装扩展，插件会自动拉起调试模式服务兜底）。'
      ].join('\n')
    },

    async onActivate(ctx) {
      ctxRef = ctx
      pluginActive = true
      await loadConfig(ctx)
      await detectExecutablesSafe()
      await extensionBridge.start(config.bridgePort, config.bridgeToken)
      scheduleEmitStatus()
    },

    async onDeactivate() {
      pluginActive = false
      if (statusEmitTimer) {
        clearTimeout(statusEmitTimer)
        statusEmitTimer = null
      }
      await extensionBridge.detachAll().catch(() => {})
      await extensionBridge.stop().catch(() => {})
      await cdpDirect.detachAll().catch(() => {})
      if (ctxRef) {
        await ctxRef.host.callMain('builtinBrowser.detach', {}, 3000).catch(() => {})
      }
    },

    actions: {
      async getConfig(_payload, ctx) {
        ctxRef = ctx
        return loadConfig(ctx)
      },

      async getStatus(_payload, ctx) {
        ctxRef = ctx
        await loadConfig(ctx)
        await detectExecutablesSafe()
        return buildStatusSnapshot(true)
      },

      async refresh(_payload, ctx) {
        ctxRef = ctx
        await loadConfig(ctx)
        await detectExecutablesSafe()
        const snap = await buildStatusSnapshot(true)
        ctx.emit('status_updated', snap)
        return snap
      },

      async updateConfig(payload, ctx) {
        ctxRef = ctx
        await loadConfig(ctx)
        const patch = (payload ?? {}) as PiBrowserControlConfigPatch
        const prevPort = config.bridgePort
        const prevToken = config.bridgeToken
        config = normalizeConfig({ ...config, ...patch })
        await ctx.storage.set(STORAGE_CONFIG_KEY, config)

        if (
          pluginActive &&
          (config.bridgePort !== prevPort || config.bridgeToken !== prevToken || !extensionBridge.isListening)
        ) {
          await extensionBridge.start(config.bridgePort, config.bridgeToken)
        }

        const snap = await buildStatusSnapshot(true)
        ctx.emit('status_updated', snap)
        return snap
      },

      async openExtensionFolder(_payload, ctx) {
        ctxRef = ctx
        const extDir = resolveExtensionDirectory()
        await ctx.host.callMain('browserControl.openPath', { targetPath: extDir })
        return { ok: true, path: extDir }
      },

      async installExtension(
        payload,
        ctx
      ): Promise<BrowserExtensionInstallResult> {
        ctxRef = ctx
        const p = (payload ?? {}) as { browser?: 'chrome' | 'edge' }
        const browser = p.browser === 'edge' ? 'edge' : 'chrome'
        const extDir = resolveExtensionDirectory()
        return ctx.host.callMain<BrowserExtensionInstallResult>(
          'browserControl.installExtension',
          { browser, extensionDir: extDir }
        )
      },

      async launchBrowser(payload, ctx): Promise<BrowserLaunchResult> {
        ctxRef = ctx
        await loadConfig(ctx)
        const p = (payload ?? {}) as { browser?: 'chrome' | 'edge'; url?: string }
        const browser = p.browser === 'edge' ? 'edge' : 'chrome'
        const port = getCdpPortFor(browser)
        return ctx.host.callMain<BrowserLaunchResult>('browserControl.launchBrowser', {
          browser,
          port,
          url: p.url
        })
      },

      async detachAll(payload, ctx) {
        ctxRef = ctx
        const p = (payload ?? {}) as { browser?: BrowserTargetKind }
        if (!p.browser || p.browser === 'chrome' || p.browser === 'edge') {
          const target = p.browser === 'chrome' || p.browser === 'edge' ? p.browser : undefined
          await extensionBridge.detachAll(target).catch(() => {})
          await cdpDirect.detachAll(target).catch(() => {})
        }
        if (!p.browser || p.browser === 'builtin') {
          await ctx.host.callMain('builtinBrowser.detach', {}, 3000).catch(() => {})
        }
        refMapsByKey.clear()
        const snap = await buildStatusSnapshot(false)
        ctx.emit('status_updated', snap)
        return snap
      },

      async openBuiltinBrowser(payload, ctx) {
        ctxRef = ctx
        const p = (payload ?? {}) as { url?: string }
        await ctx.host.callMain('builtinBrowser.ensureOpen', {
          autoOpen: true,
          url: p.url
        })
        const snap = await buildStatusSnapshot(false)
        ctx.emit('status_updated', snap)
        return snap
      }
    }
  }
}
