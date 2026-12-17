import type { BrowserTabInfo } from '../../../shared/pi-browser-control-types'
import { LoopbackWsServer, type MinimalWsClient } from './ws-server'

export type ExternalBrowserKind = 'chrome' | 'edge'

export interface ConsoleLogEntry {
  level: string
  text: string
  timestamp: number
  url?: string
  lineNumber?: number
}

export interface NetworkRequestEntry {
  requestId: string
  url: string
  method: string
  status?: number
  statusText?: string
  resourceType?: string
  errorText?: string
  timestamp: number
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

interface ConnectedExtensionClient {
  browser: ExternalBrowserKind
  client: MinimalWsClient
  browserVersion: string
  extensionVersion: string
  tabs: BrowserTabInfo[]
  connectedAt: number
  lastSeenAt: number
  pending: Map<string, PendingRequest>
  consoleByTab: Map<string, ConsoleLogEntry[]>
  networkByTab: Map<string, { map: Map<string, NetworkRequestEntry>; order: string[] }>
}

const MAX_TAB_LOGS = 150

export class ExtensionBridge {
  private server = new LoopbackWsServer()
  private clients = new Map<ExternalBrowserKind, ConnectedExtensionClient>()
  private reqSeq = 0
  private port = 19222
  private token = ''
  private lastError: string | undefined
  private onStateChange?: () => void

  setOnStateChange(cb: () => void): void {
    this.onStateChange = cb
  }

  get isListening(): boolean {
    return this.server.isListening
  }

  get currentPort(): number {
    return this.port
  }

  get error(): string | undefined {
    return this.lastError
  }

  async start(port: number, token: string): Promise<void> {
    this.port = port
    this.token = token.trim()
    this.lastError = undefined

    try {
      await this.server.start({
        host: '127.0.0.1',
        port: this.port,
        validateConnection: (req) => {
          if (!this.token) return { ok: true }
          try {
            const parsed = new URL(req.url || '/', `http://127.0.0.1:${this.port}`)
            const provided = (parsed.searchParams.get('token') || '').trim()
            if (provided !== this.token) {
              return { ok: false, closeCode: 4001, reason: 'Invalid bridge token' }
            }
          } catch {
            return { ok: false, closeCode: 4001, reason: 'Invalid request URL' }
          }
          return { ok: true }
        },
        onHealthRequest: () => ({
          chromeConnected: this.isConnected('chrome'),
          edgeConnected: this.isConnected('edge')
        }),
        onConnection: (client) => {
          this.handleIncomingClient(client)
        }
      })
    } catch (err) {
      this.lastError =
        err instanceof Error
          ? err.message
          : `无法监听 127.0.0.1:${this.port}`
    }
  }

  async stop(): Promise<void> {
    for (const entry of this.clients.values()) {
      this.rejectPending(entry, new Error('扩展桥接服务已关闭'))
    }
    this.clients.clear()
    await this.server.stop()
  }

  isConnected(browser: ExternalBrowserKind): boolean {
    const entry = this.clients.get(browser)
    return Boolean(entry && entry.client.isOpen)
  }

  getClientInfo(browser: ExternalBrowserKind): {
    connected: boolean
    browserVersion?: string
    extensionVersion?: string
    tabs: BrowserTabInfo[]
  } {
    const entry = this.clients.get(browser)
    if (!entry || !entry.client.isOpen) {
      return { connected: false, tabs: [] }
    }
    return {
      connected: true,
      browserVersion: entry.browserVersion,
      extensionVersion: entry.extensionVersion,
      tabs: entry.tabs
    }
  }

  private normalizeTabs(
    browser: ExternalBrowserKind,
    rawTabs: unknown
  ): BrowserTabInfo[] {
    if (!Array.isArray(rawTabs)) return []
    return rawTabs
      .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
      .map((t) => ({
        tabId: String(t.tabId ?? ''),
        browser,
        mode: 'extension' as const,
        title: String(t.title ?? '(无标题)'),
        url: String(t.url ?? 'about:blank'),
        active: Boolean(t.active),
        attached: Boolean(t.attached),
        windowId: typeof t.windowId === 'number' ? t.windowId : undefined,
        favIconUrl: typeof t.favIconUrl === 'string' ? t.favIconUrl : undefined
      }))
      .filter((t) => Boolean(t.tabId))
  }

  private handleIncomingClient(wsClient: MinimalWsClient): void {
    let boundEntry: ConnectedExtensionClient | null = null

    wsClient.onMessage((raw) => {
      let msg: Record<string, unknown>
      try {
        msg = JSON.parse(raw) as Record<string, unknown>
      } catch {
        return
      }
      if (!msg || typeof msg !== 'object') return

      if (msg.type === 'ping') {
        if (boundEntry) boundEntry.lastSeenAt = Date.now()
        wsClient.sendText(JSON.stringify({ type: 'pong', ts: Date.now() }))
        return
      }

      if (msg.type === 'hello') {
        const browser: ExternalBrowserKind = msg.browser === 'edge' ? 'edge' : 'chrome'
        const existing = this.clients.get(browser)
        if (existing && existing.client !== wsClient) {
          this.rejectPending(existing, new Error('新的浏览器扩展连接已接管'))
          existing.client.close(1000, 'Replaced by newer connection')
        }
        boundEntry = {
          browser,
          client: wsClient,
          browserVersion: String(msg.browserVersion ?? ''),
          extensionVersion: String(msg.extensionVersion ?? '1.0.0'),
          tabs: this.normalizeTabs(browser, msg.tabs),
          connectedAt: Date.now(),
          lastSeenAt: Date.now(),
          pending: new Map(),
          consoleByTab: new Map(),
          networkByTab: new Map()
        }
        this.clients.set(browser, boundEntry)
        this.onStateChange?.()
        return
      }

      if (!boundEntry) return
      boundEntry.lastSeenAt = Date.now()

      if (msg.type === 'tabs.updated') {
        boundEntry.tabs = this.normalizeTabs(boundEntry.browser, msg.tabs)
        this.onStateChange?.()
        return
      }

      if (msg.type === 'response' && typeof msg.id === 'string') {
        const req = boundEntry.pending.get(msg.id)
        if (!req) return
        clearTimeout(req.timer)
        boundEntry.pending.delete(msg.id)
        if (msg.ok) {
          req.resolve(msg.result)
        } else {
          req.reject(new Error(String(msg.error || '浏览器扩展执行失败')))
        }
        return
      }

      if (msg.type === 'cdp.event') {
        this.recordCdpEvent(
          boundEntry,
          String(msg.tabId ?? ''),
          String(msg.method ?? ''),
          (msg.params ?? {}) as Record<string, unknown>
        )
        return
      }

      if (msg.type === 'debugger.detached') {
        const detachedId = String(msg.tabId ?? '')
        boundEntry.tabs = boundEntry.tabs.map((t) =>
          t.tabId === detachedId ? { ...t, attached: false } : t
        )
        this.onStateChange?.()
      }
    })

    wsClient.onClose(() => {
      if (boundEntry && this.clients.get(boundEntry.browser) === boundEntry) {
        this.rejectPending(boundEntry, new Error(`${boundEntry.browser} 扩展连接已断开`))
        this.clients.delete(boundEntry.browser)
        this.onStateChange?.()
      }
    })
  }

  private rejectPending(entry: ConnectedExtensionClient, err: Error): void {
    for (const [id, req] of entry.pending.entries()) {
      clearTimeout(req.timer)
      req.reject(err)
      entry.pending.delete(id)
    }
  }

  private recordCdpEvent(
    entry: ConnectedExtensionClient,
    tabId: string,
    method: string,
    params: Record<string, unknown>
  ): void {
    if (!tabId) return
    if (method === 'Runtime.consoleAPICalled') {
      const args = Array.isArray(params.args) ? params.args : []
      const text = args
        .map((arg) => {
          if (!arg || typeof arg !== 'object') return String(arg)
          const rec = arg as Record<string, unknown>
          if (rec.value !== undefined) {
            return typeof rec.value === 'string'
              ? rec.value
              : JSON.stringify(rec.value)
          }
          return String(rec.description ?? rec.type ?? '')
        })
        .join(' ')
      const list = entry.consoleByTab.get(tabId) ?? []
      list.push({
        level: String(params.type ?? 'log'),
        text,
        timestamp: Date.now()
      })
      if (list.length > MAX_TAB_LOGS) {
        list.splice(0, list.length - MAX_TAB_LOGS)
      }
      entry.consoleByTab.set(tabId, list)
      return
    }

    if (method === 'Log.entryAdded') {
      const logEntry = (params.entry ?? {}) as Record<string, unknown>
      const list = entry.consoleByTab.get(tabId) ?? []
      list.push({
        level: String(logEntry.level ?? 'info'),
        text: String(logEntry.text ?? ''),
        url: typeof logEntry.url === 'string' ? logEntry.url : undefined,
        lineNumber:
          typeof logEntry.lineNumber === 'number' ? logEntry.lineNumber : undefined,
        timestamp: Date.now()
      })
      if (list.length > MAX_TAB_LOGS) {
        list.splice(0, list.length - MAX_TAB_LOGS)
      }
      entry.consoleByTab.set(tabId, list)
      return
    }

    if (
      method === 'Network.requestWillBeSent' ||
      method === 'Network.responseReceived' ||
      method === 'Network.loadingFailed'
    ) {
      let bucket = entry.networkByTab.get(tabId)
      if (!bucket) {
        bucket = { map: new Map(), order: [] }
        entry.networkByTab.set(tabId, bucket)
      }
      const requestId = String(params.requestId ?? '')
      if (!requestId) return

      const upsert = (item: NetworkRequestEntry) => {
        if (!bucket!.map.has(requestId)) {
          bucket!.order.push(requestId)
          if (bucket!.order.length > MAX_TAB_LOGS) {
            const oldest = bucket!.order.shift()
            if (oldest) bucket!.map.delete(oldest)
          }
        }
        const prev = bucket!.map.get(requestId)
        bucket!.map.set(requestId, prev ? { ...prev, ...item } : item)
      }

      if (method === 'Network.requestWillBeSent') {
        const req = (params.request ?? {}) as Record<string, unknown>
        upsert({
          requestId,
          url: String(req.url ?? ''),
          method: String(req.method ?? 'GET'),
          resourceType: typeof params.type === 'string' ? params.type : undefined,
          timestamp: Date.now()
        })
      } else if (method === 'Network.responseReceived') {
        const res = (params.response ?? {}) as Record<string, unknown>
        const prev = bucket.map.get(requestId)
        upsert({
          requestId,
          url: prev?.url || String(res.url ?? ''),
          method: prev?.method || 'GET',
          status: typeof res.status === 'number' ? res.status : undefined,
          statusText:
            typeof res.statusText === 'string' ? res.statusText : undefined,
          resourceType:
            prev?.resourceType ||
            (typeof params.type === 'string' ? params.type : undefined),
          timestamp: prev?.timestamp || Date.now()
        })
      } else if (method === 'Network.loadingFailed') {
        const prev = bucket.map.get(requestId)
        if (prev) {
          upsert({
            ...prev,
            errorText: String(params.errorText ?? 'Failed')
          })
        }
      }
    }
  }

  async request<T = unknown>(
    browser: ExternalBrowserKind,
    method: string,
    params?: Record<string, unknown>,
    timeoutMs = 20000
  ): Promise<T> {
    const entry = this.clients.get(browser)
    if (!entry || !entry.client.isOpen) {
      throw new Error(
        `${browser === 'edge' ? 'Microsoft Edge' : 'Google Chrome'} 伴侣扩展未连接，请确认已加载 Pi Browser Control 扩展。`
      )
    }

    const id = `ext-req-${++this.reqSeq}-${Date.now()}`
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        entry.pending.delete(id)
        reject(new Error(`扩展命令 ${method} 超时 (${timeoutMs}ms)`))
      }, timeoutMs)

      entry.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer
      })

      entry.client.sendText(
        JSON.stringify({
          type: 'request',
          id,
          method,
          params: params ?? {}
        })
      )
    })
  }

  async refreshTabs(browser: ExternalBrowserKind): Promise<BrowserTabInfo[]> {
    const entry = this.clients.get(browser)
    if (!entry || !entry.client.isOpen) return []
    const res = await this.request<{ tabs?: unknown[] }>(browser, 'tabs.list', {}, 6000)
    entry.tabs = this.normalizeTabs(browser, res?.tabs)
    return entry.tabs
  }

  async sendCdpCommand<T = unknown>(
    browser: ExternalBrowserKind,
    tabId: string,
    method: string,
    params?: Record<string, unknown>,
    timeoutMs = 20000
  ): Promise<T> {
    return this.request<T>(
      browser,
      'debugger.sendCommand',
      { tabId, method, params: params ?? {} },
      timeoutMs
    )
  }

  getTabLogs(
    browser: ExternalBrowserKind,
    tabId: string,
    clear = false
  ): { console: ConsoleLogEntry[]; network: NetworkRequestEntry[] } {
    const entry = this.clients.get(browser)
    if (!entry) return { console: [], network: [] }
    const consoleLogs = [...(entry.consoleByTab.get(tabId) ?? [])]
    const bucket = entry.networkByTab.get(tabId)
    const networkLogs = bucket
      ? bucket.order
          .map((id) => bucket.map.get(id))
          .filter((x): x is NetworkRequestEntry => Boolean(x))
      : []

    if (clear) {
      entry.consoleByTab.delete(tabId)
      entry.networkByTab.delete(tabId)
    }
    return { console: consoleLogs, network: networkLogs }
  }

  async detachAll(browser?: ExternalBrowserKind): Promise<void> {
    const targets: ExternalBrowserKind[] = browser ? [browser] : ['chrome', 'edge']
    for (const b of targets) {
      if (!this.isConnected(b)) continue
      await this.request(b, 'debugger.detachAll', {}, 5000).catch(() => {})
    }
  }
}
