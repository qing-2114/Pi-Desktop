import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { BrowserTabInfo } from '../../../shared/pi-browser-control-types'
import type {
  ConsoleLogEntry,
  ExternalBrowserKind,
  NetworkRequestEntry
} from './extension-bridge'

export interface DiscoveredCdpEndpoint {
  browser: ExternalBrowserKind
  wsUrl: string
  displayEndpoint: string
  source: 'devtools-active-port' | 'http-endpoint'
  browserVersion?: string
}

interface PendingCdpCall {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

interface CdpBrowserConnection {
  browser: ExternalBrowserKind
  endpoint: DiscoveredCdpEndpoint
  ws: WebSocket
  cmdSeq: number
  pending: Map<number, PendingCdpCall>
  sessionsByTarget: Map<string, string> // targetId -> sessionId
  targetBySession: Map<string, string> // sessionId -> targetId
  enabledDomains: Map<string, Set<string>> // targetId -> domains
  consoleByTarget: Map<string, ConsoleLogEntry[]>
  networkByTarget: Map<string, { map: Map<string, NetworkRequestEntry>; order: string[] }>
}

const MAX_LOG_ITEMS = 150

function getUserDataDirs(browser: ExternalBrowserKind): string[] {
  const dirs: string[] = []
  if (process.platform === 'win32') {
    const localAppData = process.env['LOCALAPPDATA'] || join(homedir(), 'AppData', 'Local')
    if (browser === 'chrome') {
      dirs.push(
        join(localAppData, 'Google', 'Chrome', 'User Data'),
        join(localAppData, 'Google', 'Chrome Beta', 'User Data'),
        join(localAppData, 'Google', 'Chrome SxS', 'User Data')
      )
    } else {
      dirs.push(
        join(localAppData, 'Microsoft', 'Edge', 'User Data'),
        join(localAppData, 'Microsoft', 'Edge Beta', 'User Data')
      )
    }
  } else if (process.platform === 'darwin') {
    const appSupport = join(homedir(), 'Library', 'Application Support')
    if (browser === 'chrome') {
      dirs.push(
        join(appSupport, 'Google', 'Chrome'),
        join(appSupport, 'Google', 'Chrome Beta'),
        join(appSupport, 'Google', 'Chrome Canary')
      )
    } else {
      dirs.push(join(appSupport, 'Microsoft Edge'))
    }
  } else {
    const configDir = process.env['XDG_CONFIG_HOME'] || join(homedir(), '.config')
    if (browser === 'chrome') {
      dirs.push(join(configDir, 'google-chrome'), join(configDir, 'chromium'))
    } else {
      dirs.push(join(configDir, 'microsoft-edge'))
    }
  }
  return dirs
}

function readDevToolsActivePort(browser: ExternalBrowserKind): DiscoveredCdpEndpoint | null {
  for (const dir of getUserDataDirs(browser)) {
    const portFile = join(dir, 'DevToolsActivePort')
    if (!existsSync(portFile)) continue
    try {
      const raw = readFileSync(portFile, 'utf-8').trim()
      const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
      if (lines.length < 2) continue
      const port = Number(lines[0])
      const wsPath = lines[1]
      if (!Number.isFinite(port) || port <= 0 || !wsPath.startsWith('/')) continue
      return {
        browser,
        wsUrl: `ws://127.0.0.1:${port}${wsPath}`,
        displayEndpoint: `127.0.0.1:${port} (DevToolsActivePort)`,
        source: 'devtools-active-port'
      }
    } catch {
      // ignore unreadable file
    }
  }
  return null
}

async function probeHttpCdpEndpoint(
  browser: ExternalBrowserKind,
  httpUrl: string
): Promise<DiscoveredCdpEndpoint | null> {
  const clean = httpUrl.trim().replace(/\/+$/, '')
  if (!clean) return null

  // Direct ws:// URL support
  if (/^wss?:\/\//i.test(clean)) {
    return {
      browser,
      wsUrl: clean,
      displayEndpoint: clean,
      source: 'http-endpoint'
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 1400)
  try {
    const res = await fetch(`${clean}/json/version`, {
      method: 'GET',
      signal: controller.signal
    })
    if (!res.ok) return null
    const json = (await res.json()) as Record<string, unknown>
    const wsUrl = typeof json.webSocketDebuggerUrl === 'string'
      ? json.webSocketDebuggerUrl.trim()
      : ''
    if (!wsUrl) return null
    const version = typeof json.Browser === 'string' ? json.Browser : undefined
    return {
      browser,
      wsUrl,
      displayEndpoint: clean,
      source: 'http-endpoint',
      browserVersion: version
    }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export class CdpDirectManager {
  private connections = new Map<ExternalBrowserKind, CdpBrowserConnection>()
  private discoveredCache = new Map<ExternalBrowserKind, DiscoveredCdpEndpoint | null>()

  async discover(
    browser: ExternalBrowserKind,
    httpUrl: string,
    autoDiscoverActivePort: boolean
  ): Promise<DiscoveredCdpEndpoint | null> {
    // 1. Check configured HTTP CDP endpoint first (e.g. --remote-debugging-port=9222)
    const fromHttp = await probeHttpCdpEndpoint(browser, httpUrl)
    if (fromHttp) {
      this.discoveredCache.set(browser, fromHttp)
      return fromHttp
    }

    // 2. Check Chrome 144+ / Edge DevToolsActivePort (chrome://inspect/#remote-debugging)
    if (autoDiscoverActivePort) {
      const fromActivePort = readDevToolsActivePort(browser)
      if (fromActivePort) {
        this.discoveredCache.set(browser, fromActivePort)
        return fromActivePort
      }
    }

    this.discoveredCache.set(browser, null)
    return null
  }

  getCachedEndpoint(browser: ExternalBrowserKind): DiscoveredCdpEndpoint | null {
    return this.discoveredCache.get(browser) ?? null
  }

  isConnected(browser: ExternalBrowserKind): boolean {
    const conn = this.connections.get(browser)
    return Boolean(conn && conn.ws.readyState === WebSocket.OPEN)
  }

  async ensureConnected(
    browser: ExternalBrowserKind,
    httpUrl: string,
    autoDiscoverActivePort: boolean
  ): Promise<CdpBrowserConnection> {
    const existing = this.connections.get(browser)
    if (existing && existing.ws.readyState === WebSocket.OPEN) {
      return existing
    }

    const endpoint = await this.discover(browser, httpUrl, autoDiscoverActivePort)
    if (!endpoint) {
      throw new Error(
        `未检测到 ${browser === 'edge' ? 'Microsoft Edge' : 'Google Chrome'} 的 CDP 远程调试端口，请安装伴侣扩展或开启远程调试。`
      )
    }

    if (typeof WebSocket !== 'function') {
      throw new Error('当前 Node 运行时不支持原生 WebSocket 客户端')
    }

    const conn = await new Promise<CdpBrowserConnection>((resolve, reject) => {
      const ws = new WebSocket(endpoint.wsUrl)
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        try {
          ws.close()
        } catch {
          // ignore
        }
        reject(new Error(`连接 CDP 端点超时 (${endpoint.displayEndpoint})`))
      }, 6000)

      const record: CdpBrowserConnection = {
        browser,
        endpoint,
        ws,
        cmdSeq: 0,
        pending: new Map(),
        sessionsByTarget: new Map(),
        targetBySession: new Map(),
        enabledDomains: new Map(),
        consoleByTarget: new Map(),
        networkByTarget: new Map()
      }

      ws.addEventListener('open', () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.connections.set(browser, record)
        resolve(record)
      })

      ws.addEventListener('error', () => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          reject(
            new Error(
              `无法连接到 ${endpoint.displayEndpoint}（如使用 Chrome 远程调试，请在浏览器弹窗中点击允许）`
            )
          )
        }
      })

      ws.addEventListener('message', (ev) => {
        this.handleWsMessage(record, String(ev.data))
      })

      ws.addEventListener('close', () => {
        if (this.connections.get(browser) === record) {
          this.connections.delete(browser)
        }
        for (const [id, p] of record.pending.entries()) {
          clearTimeout(p.timer)
          p.reject(new Error('CDP WebSocket 连接已关闭'))
          record.pending.delete(id)
        }
      })
    })

    return conn
  }

  private handleWsMessage(conn: CdpBrowserConnection, raw: string): void {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(raw) as Record<string, unknown>
    } catch {
      return
    }
    if (typeof msg.id === 'number') {
      const pending = conn.pending.get(msg.id)
      if (!pending) return
      clearTimeout(pending.timer)
      conn.pending.delete(msg.id)
      if (msg.error && typeof msg.error === 'object') {
        const errRec = msg.error as Record<string, unknown>
        pending.reject(new Error(String(errRec.message || 'CDP command error')))
      } else {
        pending.resolve(msg.result ?? {})
      }
      return
    }

    if (typeof msg.method === 'string' && typeof msg.sessionId === 'string') {
      const targetId = conn.targetBySession.get(msg.sessionId)
      if (!targetId) return
      const params = (msg.params ?? {}) as Record<string, unknown>
      this.recordEvent(conn, targetId, msg.method, params)
    }
  }

  private recordEvent(
    conn: CdpBrowserConnection,
    targetId: string,
    method: string,
    params: Record<string, unknown>
  ): void {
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
      const list = conn.consoleByTarget.get(targetId) ?? []
      list.push({ level: String(params.type ?? 'log'), text, timestamp: Date.now() })
      if (list.length > MAX_LOG_ITEMS) list.splice(0, list.length - MAX_LOG_ITEMS)
      conn.consoleByTarget.set(targetId, list)
      return
    }

    if (method === 'Log.entryAdded') {
      const e = (params.entry ?? {}) as Record<string, unknown>
      const list = conn.consoleByTarget.get(targetId) ?? []
      list.push({
        level: String(e.level ?? 'info'),
        text: String(e.text ?? ''),
        url: typeof e.url === 'string' ? e.url : undefined,
        lineNumber: typeof e.lineNumber === 'number' ? e.lineNumber : undefined,
        timestamp: Date.now()
      })
      if (list.length > MAX_LOG_ITEMS) list.splice(0, list.length - MAX_LOG_ITEMS)
      conn.consoleByTarget.set(targetId, list)
      return
    }

    if (
      method === 'Network.requestWillBeSent' ||
      method === 'Network.responseReceived' ||
      method === 'Network.loadingFailed'
    ) {
      let bucket = conn.networkByTarget.get(targetId)
      if (!bucket) {
        bucket = { map: new Map(), order: [] }
        conn.networkByTarget.set(targetId, bucket)
      }
      const requestId = String(params.requestId ?? '')
      if (!requestId) return
      const upsert = (item: NetworkRequestEntry) => {
        if (!bucket!.map.has(requestId)) {
          bucket!.order.push(requestId)
          if (bucket!.order.length > MAX_LOG_ITEMS) {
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

  private sendRaw<T = unknown>(
    conn: CdpBrowserConnection,
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
    timeoutMs = 20000
  ): Promise<T> {
    if (conn.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('CDP 连接已断开'))
    }
    const id = ++conn.cmdSeq
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        conn.pending.delete(id)
        reject(new Error(`CDP 命令 ${method} 超时 (${timeoutMs}ms)`))
      }, timeoutMs)

      conn.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer
      })

      const payload: Record<string, unknown> = {
        id,
        method,
        params: params ?? {}
      }
      if (sessionId) {
        payload.sessionId = sessionId
      }
      conn.ws.send(JSON.stringify(payload))
    })
  }

  async listTabs(
    browser: ExternalBrowserKind,
    httpUrl: string,
    autoDiscoverActivePort: boolean
  ): Promise<BrowserTabInfo[]> {
    const conn = await this.ensureConnected(browser, httpUrl, autoDiscoverActivePort)
    const res = await this.sendRaw<{
      targetInfos?: Array<{
        targetId: string
        type: string
        title: string
        url: string
        attached?: boolean
      }>
    }>(conn, 'Target.getTargets', {}, undefined, 6000)

    const pages = (res.targetInfos ?? []).filter(
      (t) =>
        t.type === 'page' &&
        !t.url.startsWith('devtools://') &&
        !t.url.startsWith('chrome-extension://')
    )
    return pages.map((t, idx) => ({
      tabId: t.targetId,
      browser,
      mode: 'cdp' as const,
      title: t.title || '(无标题)',
      url: t.url || 'about:blank',
      active: idx === 0,
      attached: conn.sessionsByTarget.has(t.targetId) || Boolean(t.attached)
    }))
  }

  async createTab(
    browser: ExternalBrowserKind,
    url: string,
    httpUrl: string,
    autoDiscoverActivePort: boolean
  ): Promise<BrowserTabInfo> {
    const conn = await this.ensureConnected(browser, httpUrl, autoDiscoverActivePort)
    const res = await this.sendRaw<{ targetId: string }>(conn, 'Target.createTarget', {
      url: url || 'about:blank'
    })
    await this.sendRaw(conn, 'Target.activateTarget', { targetId: res.targetId }).catch(() => {})
    return {
      tabId: res.targetId,
      browser,
      mode: 'cdp',
      title: '',
      url: url || 'about:blank',
      active: true,
      attached: false
    }
  }

  async activateTab(
    browser: ExternalBrowserKind,
    targetId: string,
    httpUrl: string,
    autoDiscoverActivePort: boolean
  ): Promise<void> {
    const conn = await this.ensureConnected(browser, httpUrl, autoDiscoverActivePort)
    await this.sendRaw(conn, 'Target.activateTarget', { targetId })
  }

  async closeTab(
    browser: ExternalBrowserKind,
    targetId: string,
    httpUrl: string,
    autoDiscoverActivePort: boolean
  ): Promise<void> {
    const conn = await this.ensureConnected(browser, httpUrl, autoDiscoverActivePort)
    const sessionId = conn.sessionsByTarget.get(targetId)
    if (sessionId) {
      conn.sessionsByTarget.delete(targetId)
      conn.targetBySession.delete(sessionId)
      conn.enabledDomains.delete(targetId)
    }
    await this.sendRaw(conn, 'Target.closeTarget', { targetId })
  }

  private async ensureTargetSession(
    conn: CdpBrowserConnection,
    targetId: string
  ): Promise<string> {
    const existing = conn.sessionsByTarget.get(targetId)
    if (existing) return existing

    const attached = await this.sendRaw<{ sessionId: string }>(
      conn,
      'Target.attachToTarget',
      { targetId, flatten: true }
    )
    const sessionId = attached.sessionId
    conn.sessionsByTarget.set(targetId, sessionId)
    conn.targetBySession.set(sessionId, targetId)

    const domains = new Set<string>()
    conn.enabledDomains.set(targetId, domains)
    for (const d of ['Page', 'Runtime', 'DOM', 'Network', 'Log']) {
      try {
        await this.sendRaw(conn, `${d}.enable`, {}, sessionId, 4000)
        domains.add(d)
      } catch {
        // ignore domain errors
      }
    }
    return sessionId
  }

  async sendCdpCommand<T = unknown>(
    browser: ExternalBrowserKind,
    targetId: string,
    method: string,
    params: Record<string, unknown> | undefined,
    httpUrl: string,
    autoDiscoverActivePort: boolean,
    timeoutMs = 20000
  ): Promise<T> {
    const conn = await this.ensureConnected(browser, httpUrl, autoDiscoverActivePort)
    const sessionId = await this.ensureTargetSession(conn, targetId)
    return this.sendRaw<T>(conn, method, params, sessionId, timeoutMs)
  }

  getLogs(
    browser: ExternalBrowserKind,
    targetId: string,
    clear = false
  ): { console: ConsoleLogEntry[]; network: NetworkRequestEntry[] } {
    const conn = this.connections.get(browser)
    if (!conn) return { console: [], network: [] }
    const consoleLogs = [...(conn.consoleByTarget.get(targetId) ?? [])]
    const bucket = conn.networkByTarget.get(targetId)
    const networkLogs = bucket
      ? bucket.order
          .map((id) => bucket.map.get(id))
          .filter((x): x is NetworkRequestEntry => Boolean(x))
      : []
    if (clear) {
      conn.consoleByTarget.delete(targetId)
      conn.networkByTarget.delete(targetId)
    }
    return { console: consoleLogs, network: networkLogs }
  }

  async detachAll(browser?: ExternalBrowserKind): Promise<void> {
    const targets: ExternalBrowserKind[] = browser ? [browser] : ['chrome', 'edge']
    for (const b of targets) {
      const conn = this.connections.get(b)
      if (!conn) continue
      this.connections.delete(b)
      try {
        conn.ws.close()
      } catch {
        // ignore
      }
    }
  }
}
