import { spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, clipboard, shell, webContents, type WebContents } from 'electron'
import type {
  BrowserExtensionInstallResult,
  BrowserLaunchResult
} from '../shared/pi-browser-control-types'
import type { WorkerHost } from './worker-host'

export interface BuiltinConsoleEntry {
  level: string
  text: string
  timestamp: number
  url?: string
  lineNumber?: number
}

export interface BuiltinNetworkEntry {
  requestId: string
  url: string
  method: string
  status?: number
  statusText?: string
  resourceType?: string
  errorText?: string
  timestamp: number
}

const MAX_LOG_ENTRIES = 150

function findBrowserExecutable(browser: 'chrome' | 'edge'): string | undefined {
  const candidates: string[] = []
  if (process.platform === 'win32') {
    const pf = process.env['PROGRAMFILES'] || 'C:\\Program Files'
    const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)'
    const localAppData = process.env['LOCALAPPDATA'] || ''
    if (browser === 'chrome') {
      candidates.push(
        join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        ...(localAppData
          ? [join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe')]
          : [])
      )
    } else {
      candidates.push(
        join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        ...(localAppData
          ? [join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe')]
          : [])
      )
    }
  } else if (process.platform === 'darwin') {
    if (browser === 'chrome') {
      candidates.push(
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary'
      )
    } else {
      candidates.push(
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
      )
    }
  } else {
    if (browser === 'chrome') {
      candidates.push(
        '/usr/bin/google-chrome',
        '/usr/bin/google-chrome-stable',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser'
      )
    } else {
      candidates.push(
        '/usr/bin/microsoft-edge',
        '/usr/bin/microsoft-edge-stable'
      )
    }
  }

  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) {
      return candidate
    }
  }
  return undefined
}

class BuiltinBrowserService {
  private webviewContents: WebContents | null = null
  private attachedWcId: number | null = null
  private enabledDomains = new Set<string>()
  private consoleLogs: BuiltinConsoleEntry[] = []
  private networkMap = new Map<string, BuiltinNetworkEntry>()
  private networkOrder: string[] = []
  private pendingWaiters: Array<(wc: WebContents) => void> = []
  private initialized = false

  init(): void {
    if (this.initialized) return
    this.initialized = true

    app.on('web-contents-created', (_event, wc) => {
      if (wc.getType() !== 'webview') return
      this.bindWebview(wc)
    })
  }

  private broadcastPluginEvent(event: string, payload: unknown): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('pi-desktop:event', {
          type: 'plugin.event',
          pluginId: 'pi-browser-control',
          event,
          payload,
          seq: 0,
          timestamp: Date.now()
        })
      }
    }
  }

  private bindWebview(wc: WebContents): void {
    this.webviewContents = wc

    wc.on('destroyed', () => {
      if (this.webviewContents === wc) {
        this.webviewContents = null
      }
      if (this.attachedWcId === wc.id) {
        this.attachedWcId = null
        this.enabledDomains.clear()
        this.broadcastPluginEvent('builtin_debug_state', { attached: false })
      }
    })

    const waiters = this.pendingWaiters.splice(0, this.pendingWaiters.length)
    for (const resolve of waiters) {
      resolve(wc)
    }
  }

  private getWebview(): WebContents | null {
    if (this.webviewContents && !this.webviewContents.isDestroyed()) {
      return this.webviewContents
    }
    const found = webContents
      .getAllWebContents()
      .find((wc) => !wc.isDestroyed() && wc.getType() === 'webview')
    if (found) {
      this.bindWebview(found)
      return found
    }
    return null
  }

  private pushConsole(entry: BuiltinConsoleEntry): void {
    this.consoleLogs.push(entry)
    if (this.consoleLogs.length > MAX_LOG_ENTRIES) {
      this.consoleLogs.splice(0, this.consoleLogs.length - MAX_LOG_ENTRIES)
    }
  }

  private upsertNetwork(entry: BuiltinNetworkEntry): void {
    if (!this.networkMap.has(entry.requestId)) {
      this.networkOrder.push(entry.requestId)
      if (this.networkOrder.length > MAX_LOG_ENTRIES) {
        const oldest = this.networkOrder.shift()
        if (oldest) this.networkMap.delete(oldest)
      }
    }
    const prev = this.networkMap.get(entry.requestId)
    this.networkMap.set(entry.requestId, prev ? { ...prev, ...entry } : entry)
  }

  private attachDebuggerListeners(wc: WebContents): void {
    wc.debugger.removeAllListeners('message')
    wc.debugger.removeAllListeners('detach')

    wc.debugger.on('message', (_e, method, params) => {
      const p = (params ?? {}) as Record<string, unknown>
      if (method === 'Runtime.consoleAPICalled') {
        const args = Array.isArray(p.args) ? p.args : []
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
        this.pushConsole({
          level: String(p.type ?? 'log'),
          text,
          timestamp: Date.now()
        })
      } else if (method === 'Log.entryAdded') {
        const entry = (p.entry ?? {}) as Record<string, unknown>
        this.pushConsole({
          level: String(entry.level ?? 'info'),
          text: String(entry.text ?? ''),
          url: typeof entry.url === 'string' ? entry.url : undefined,
          lineNumber:
            typeof entry.lineNumber === 'number' ? entry.lineNumber : undefined,
          timestamp: Date.now()
        })
      } else if (method === 'Network.requestWillBeSent') {
        const req = (p.request ?? {}) as Record<string, unknown>
        const requestId = String(p.requestId ?? '')
        if (requestId) {
          this.upsertNetwork({
            requestId,
            url: String(req.url ?? ''),
            method: String(req.method ?? 'GET'),
            resourceType:
              typeof p.type === 'string' ? p.type : undefined,
            timestamp: Date.now()
          })
        }
      } else if (method === 'Network.responseReceived') {
        const res = (p.response ?? {}) as Record<string, unknown>
        const requestId = String(p.requestId ?? '')
        if (requestId) {
          const prev = this.networkMap.get(requestId)
          this.upsertNetwork({
            requestId,
            url: prev?.url || String(res.url ?? ''),
            method: prev?.method || 'GET',
            status: typeof res.status === 'number' ? res.status : undefined,
            statusText:
              typeof res.statusText === 'string' ? res.statusText : undefined,
            resourceType:
              prev?.resourceType ||
              (typeof p.type === 'string' ? p.type : undefined),
            timestamp: prev?.timestamp || Date.now()
          })
        }
      } else if (method === 'Network.loadingFailed') {
        const requestId = String(p.requestId ?? '')
        if (requestId) {
          const prev = this.networkMap.get(requestId)
          if (prev) {
            this.upsertNetwork({
              ...prev,
              errorText: String(p.errorText ?? 'Failed')
            })
          }
        }
      }
    })

    wc.debugger.on('detach', () => {
      if (this.attachedWcId === wc.id) {
        this.attachedWcId = null
        this.enabledDomains.clear()
        this.broadcastPluginEvent('builtin_debug_state', { attached: false })
      }
    })
  }

  async ensureOpen(autoOpen = true, url?: string): Promise<WebContents> {
    const existing = this.getWebview()
    if (existing) {
      if (autoOpen) {
        this.broadcastPluginEvent('open_builtin_browser', {
          url: undefined,
          focusOnly: true
        })
      }
      return existing
    }

    if (!autoOpen) {
      throw new Error(
        '软件内置浏览器面板尚未打开，请点击右侧边栏的「浏览器」标签页或开启自动打开选项。'
      )
    }

    this.broadcastPluginEvent('open_builtin_browser', {
      url: url || undefined,
      focusOnly: false
    })

    return new Promise<WebContents>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.pendingWaiters.indexOf(onReady)
        if (idx >= 0) this.pendingWaiters.splice(idx, 1)
        const late = this.getWebview()
        if (late) {
          resolve(late)
        } else {
          reject(new Error('等待内置浏览器 Webview 挂载超时，请手动点击右侧边栏的「浏览器」面板。'))
        }
      }, 4500)

      const onReady = (wc: WebContents) => {
        clearTimeout(timer)
        // Give the webview 180ms to finish guest attachment
        setTimeout(() => resolve(wc), 180)
      }

      this.pendingWaiters.push(onReady)
    })
  }

  async ensureAttached(autoOpen = true): Promise<WebContents> {
    const wc = await this.ensureOpen(autoOpen)
    if (!wc.debugger.isAttached()) {
      try {
        wc.debugger.attach('1.3')
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (!/already attached/i.test(msg)) {
          throw new Error(`附加内置浏览器调试器失败：${msg}`)
        }
      }
      this.attachedWcId = wc.id
      this.enabledDomains.clear()
      this.attachDebuggerListeners(wc)
      this.broadcastPluginEvent('builtin_debug_state', {
        attached: true,
        url: wc.getURL(),
        title: wc.getTitle()
      })
    } else if (this.attachedWcId !== wc.id) {
      this.attachedWcId = wc.id
      this.attachDebuggerListeners(wc)
    }

    for (const domain of ['Page', 'Runtime', 'DOM', 'Network', 'Log']) {
      if (this.enabledDomains.has(domain)) continue
      try {
        await wc.debugger.sendCommand(`${domain}.enable`, {})
        this.enabledDomains.add(domain)
      } catch {
        // ignore domain errors on transitional state
      }
    }

    return wc
  }

  getStatus(): {
    mounted: boolean
    attached: boolean
    tabId: string
    title: string
    url: string
  } {
    const wc = this.getWebview()
    if (!wc) {
      return {
        mounted: false,
        attached: false,
        tabId: 'builtin-main',
        title: '内置浏览器（未打开）',
        url: 'about:blank'
      }
    }
    return {
      mounted: true,
      attached: wc.debugger.isAttached(),
      tabId: 'builtin-main',
      title: wc.getTitle() || '内置浏览器',
      url: wc.getURL() || 'about:blank'
    }
  }

  async cdpSend(
    method: string,
    params?: Record<string, unknown>,
    autoOpen = true
  ): Promise<unknown> {
    const wc = await this.ensureAttached(autoOpen)
    return wc.debugger.sendCommand(method, params ?? {})
  }

  async navigate(
    url: string,
    autoOpen = true,
    timeoutMs = 15000
  ): Promise<{ title: string; url: string }> {
    const wc = await this.ensureAttached(autoOpen)
    const targetUrl = /^https?:\/\//i.test(url) || /^(about|file|data):/i.test(url)
      ? url
      : `https://${url}`

    const loadDone = new Promise<void>((resolve) => {
      let settled = false
      const finish = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        wc.removeListener('did-finish-load', finish)
        wc.removeListener('did-stop-loading', finish)
        wc.removeListener('did-fail-load', finish)
        resolve()
      }
      const timer = setTimeout(finish, Math.max(2000, timeoutMs))
      wc.once('did-finish-load', finish)
      wc.once('did-stop-loading', finish)
      wc.once('did-fail-load', finish)
    })

    await wc.loadURL(targetUrl).catch(() => {
      // Some SPAs abort previous navigation with ERR_ABORTED (-3)
    })
    await loadDone
    this.broadcastPluginEvent('builtin_debug_state', {
      attached: wc.debugger.isAttached(),
      url: wc.getURL(),
      title: wc.getTitle()
    })
    return {
      title: wc.getTitle() || '',
      url: wc.getURL() || targetUrl
    }
  }

  async goBack(autoOpen = true): Promise<{ title: string; url: string }> {
    const wc = await this.ensureOpen(autoOpen)
    if (wc.navigationHistory.canGoBack()) {
      wc.navigationHistory.goBack()
      await new Promise((r) => setTimeout(r, 450))
    }
    return { title: wc.getTitle() || '', url: wc.getURL() || '' }
  }

  async goForward(autoOpen = true): Promise<{ title: string; url: string }> {
    const wc = await this.ensureOpen(autoOpen)
    if (wc.navigationHistory.canGoForward()) {
      wc.navigationHistory.goForward()
      await new Promise((r) => setTimeout(r, 450))
    }
    return { title: wc.getTitle() || '', url: wc.getURL() || '' }
  }

  async reload(
    bypassCache = false,
    autoOpen = true
  ): Promise<{ title: string; url: string }> {
    const wc = await this.ensureOpen(autoOpen)
    if (bypassCache) {
      wc.reloadIgnoringCache()
    } else {
      wc.reload()
    }
    await new Promise((r) => setTimeout(r, 600))
    return { title: wc.getTitle() || '', url: wc.getURL() || '' }
  }

  detach(): { detached: boolean } {
    const wc = this.getWebview()
    if (wc && wc.debugger.isAttached()) {
      try {
        wc.debugger.detach()
      } catch {
        // ignore
      }
    }
    this.attachedWcId = null
    this.enabledDomains.clear()
    this.broadcastPluginEvent('builtin_debug_state', { attached: false })
    return { detached: true }
  }

  getLogs(opts?: { clear?: boolean }): {
    console: BuiltinConsoleEntry[]
    network: BuiltinNetworkEntry[]
  } {
    const consoleCopy = [...this.consoleLogs]
    const networkCopy = this.networkOrder
      .map((id) => this.networkMap.get(id))
      .filter((x): x is BuiltinNetworkEntry => Boolean(x))
    if (opts?.clear) {
      this.consoleLogs = []
      this.networkMap.clear()
      this.networkOrder = []
    }
    return { console: consoleCopy, network: networkCopy }
  }

  launchExternalBrowser(params: {
    browser: 'chrome' | 'edge'
    port?: number
    url?: string
  }): BrowserLaunchResult {
    const browser = params.browser === 'edge' ? 'edge' : 'chrome'
    const port = params.port && Number.isFinite(params.port)
      ? Math.round(params.port)
      : browser === 'edge'
        ? 9223
        : 9222
    const exe = findBrowserExecutable(browser)
    const label = browser === 'edge' ? 'Microsoft Edge' : 'Google Chrome'
    if (!exe) {
      return {
        ok: false,
        browser,
        port,
        message: `未在常见安装路径找到 ${label} 可执行文件，请确认已安装或使用扩展模式连接。`
      }
    }

    const profileDir = join(
      app.getPath('userData'),
      'pi-browser-profiles',
      browser
    )
    mkdirSync(profileDir, { recursive: true })

    const args = [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      ...(params.url ? [params.url] : [])
    ]

    try {
      const child = spawn(exe, args, {
        detached: true,
        stdio: 'ignore'
      })
      child.unref()
      return {
        ok: true,
        browser,
        port,
        executablePath: exe,
        userDataDir: profileDir,
        message: `已启动 ${label}（远程调试端口 ${port}），数秒后点击刷新即可连接。`
      }
    } catch (err) {
      return {
        ok: false,
        browser,
        port,
        executablePath: exe,
        message: `启动 ${label} 失败：${err instanceof Error ? err.message : String(err)}`
      }
    }
  }

  openExtensionInstall(params: {
    browser: 'chrome' | 'edge'
    extensionDir: string
  }): BrowserExtensionInstallResult {
    const browser = params.browser === 'edge' ? 'edge' : 'chrome'
    const label = browser === 'edge' ? 'Microsoft Edge' : 'Google Chrome'
    const extensionsUrl =
      browser === 'edge' ? 'edge://extensions' : 'chrome://extensions'
    const extensionDir = params.extensionDir

    if (!extensionDir || !existsSync(extensionDir)) {
      return {
        ok: false,
        browser,
        extensionsUrl,
        extensionDir,
        copiedPath: false,
        openedBrowser: false,
        openedFolder: false,
        message: `未找到内置扩展目录：${extensionDir || '(空)'}`
      }
    }

    let copiedPath = false
    try {
      clipboard.writeText(extensionDir)
      copiedPath = true
    } catch {
      // ignore clipboard errors
    }

    let openedFolder = false
    try {
      shell.showItemInFolder(extensionDir)
      openedFolder = true
    } catch {
      try {
        void shell.openPath(extensionDir)
        openedFolder = true
      } catch {
        // ignore
      }
    }

    const exe = findBrowserExecutable(browser)
    let openedBrowser = false
    if (exe) {
      try {
        const child = spawn(exe, [extensionsUrl], {
          detached: true,
          stdio: 'ignore'
        })
        child.unref()
        openedBrowser = true
      } catch {
        openedBrowser = false
      }
    }

    if (openedBrowser) {
      return {
        ok: true,
        browser,
        extensionsUrl,
        extensionDir,
        copiedPath,
        openedBrowser,
        openedFolder,
        message: `已打开 ${label} 扩展管理页（${extensionsUrl}）并选中扩展文件夹（路径已复制）：打开「开发者模式」后直接将文件夹拖入浏览器，或点击加载并粘贴路径即可。`
      }
    }

    return {
      ok: true,
      browser,
      extensionsUrl,
      extensionDir,
      copiedPath,
      openedBrowser: false,
      openedFolder,
      message: `未在默认路径检测到 ${label}，已打开扩展目录并复制路径。请手动在 ${label} 地址栏打开 ${extensionsUrl} 加载该扩展。`
    }
  }
}

export const builtinBrowserService = new BuiltinBrowserService()

export function registerBrowserControlMainHandlers(workerHost: WorkerHost): void {
  builtinBrowserService.init()

  workerHost.registerMainRpcHandler('builtinBrowser.status', () =>
    builtinBrowserService.getStatus()
  )

  workerHost.registerMainRpcHandler('builtinBrowser.ensureOpen', async (params) => {
    const p = (params ?? {}) as { autoOpen?: boolean; url?: string }
    await builtinBrowserService.ensureOpen(p.autoOpen !== false, p.url)
    return builtinBrowserService.getStatus()
  })

  workerHost.registerMainRpcHandler('builtinBrowser.cdpSend', async (params) => {
    const p = (params ?? {}) as {
      method?: string
      params?: Record<string, unknown>
      autoOpen?: boolean
    }
    if (!p.method) throw new Error('缺少 CDP method')
    return builtinBrowserService.cdpSend(p.method, p.params, p.autoOpen !== false)
  })

  workerHost.registerMainRpcHandler('builtinBrowser.navigate', async (params) => {
    const p = (params ?? {}) as {
      url?: string
      autoOpen?: boolean
      timeoutMs?: number
    }
    if (!p.url) throw new Error('缺少 URL')
    return builtinBrowserService.navigate(p.url, p.autoOpen !== false, p.timeoutMs)
  })

  workerHost.registerMainRpcHandler('builtinBrowser.goBack', async (params) => {
    const p = (params ?? {}) as { autoOpen?: boolean }
    return builtinBrowserService.goBack(p.autoOpen !== false)
  })

  workerHost.registerMainRpcHandler('builtinBrowser.goForward', async (params) => {
    const p = (params ?? {}) as { autoOpen?: boolean }
    return builtinBrowserService.goForward(p.autoOpen !== false)
  })

  workerHost.registerMainRpcHandler('builtinBrowser.reload', async (params) => {
    const p = (params ?? {}) as { bypassCache?: boolean; autoOpen?: boolean }
    return builtinBrowserService.reload(Boolean(p.bypassCache), p.autoOpen !== false)
  })

  workerHost.registerMainRpcHandler('builtinBrowser.detach', () =>
    builtinBrowserService.detach()
  )

  workerHost.registerMainRpcHandler('builtinBrowser.getLogs', (params) => {
    const p = (params ?? {}) as { clear?: boolean }
    return builtinBrowserService.getLogs(p)
  })

  workerHost.registerMainRpcHandler('browserControl.openPath', async (params) => {
    const p = (params ?? {}) as { targetPath?: string }
    if (!p.targetPath || !existsSync(p.targetPath)) {
      throw new Error(`找不到目录：${p.targetPath || ''}`)
    }
    const err = await shell.openPath(p.targetPath)
    if (err) throw new Error(err)
    return { ok: true }
  })

  workerHost.registerMainRpcHandler('browserControl.detectExecutables', () => ({
    chrome: findBrowserExecutable('chrome'),
    edge: findBrowserExecutable('edge')
  }))

  workerHost.registerMainRpcHandler('browserControl.launchBrowser', (params) => {
    const p = (params ?? {}) as {
      browser?: 'chrome' | 'edge'
      port?: number
      url?: string
    }
    return builtinBrowserService.launchExternalBrowser({
      browser: p.browser === 'edge' ? 'edge' : 'chrome',
      port: p.port,
      url: p.url
    })
  })

  workerHost.registerMainRpcHandler('browserControl.installExtension', (params) => {
    const p = (params ?? {}) as {
      browser?: 'chrome' | 'edge'
      extensionDir?: string
    }
    return builtinBrowserService.openExtensionInstall({
      browser: p.browser === 'edge' ? 'edge' : 'chrome',
      extensionDir: String(p.extensionDir ?? '')
    })
  })
}
