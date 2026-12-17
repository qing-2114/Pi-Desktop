/* Pi Browser Control — Chrome & Edge MV3 Companion Extension
 * Architecture inspired by BrowserMCP, Playwright MCP Bridge & chrome-devtools-mcp.
 * Relays chrome.tabs + chrome.debugger (CDP 1.3) over loopback WebSocket to Pi Desktop.
 */

const DEFAULT_CONFIG = {
  bridgePort: 19222,
  bridgeToken: '',
  autoConnect: true
}

const KEEPALIVE_ALARM = 'pi-browser-control-keepalive'
const EXTENSION_VERSION = chrome.runtime.getManifest().version || '1.0.0'

let config = { ...DEFAULT_CONFIG }
let ws = null
let connectionState = 'disconnected' // 'disconnected' | 'connecting' | 'connected'
let lastError = ''
let reconnectTimer = null
let pingTimer = null
let reconnectAttempt = 0
let tabSyncTimer = null

const attachedTabs = new Set()
const enabledDomainsByTab = new Map()

function detectBrowserKind() {
  const ua = navigator.userAgent || ''
  if (/\bEdg\//i.test(ua)) return 'edge'
  return 'chrome'
}

function detectBrowserVersion() {
  const ua = navigator.userAgent || ''
  const edgeMatch = /\bEdg\/([\d.]+)/i.exec(ua)
  if (edgeMatch) return `Edge ${edgeMatch[1]}`
  const chromeMatch = /\bChrome\/([\d.]+)/i.exec(ua)
  if (chromeMatch) return `Chrome ${chromeMatch[1]}`
  return ua.slice(0, 64)
}

const BROWSER_KIND = detectBrowserKind()
const BROWSER_VERSION = detectBrowserVersion()

function updateBadge() {
  try {
    if (attachedTabs.size > 0) {
      chrome.action.setBadgeText({ text: 'DBG' })
      chrome.action.setBadgeBackgroundColor({ color: '#2563eb' })
    } else if (connectionState === 'connected') {
      chrome.action.setBadgeText({ text: 'ON' })
      chrome.action.setBadgeBackgroundColor({ color: '#16a34a' })
    } else if (connectionState === 'connecting') {
      chrome.action.setBadgeText({ text: '...' })
      chrome.action.setBadgeBackgroundColor({ color: '#d97706' })
    } else {
      chrome.action.setBadgeText({ text: '' })
    }
  } catch {
    // ignore badge errors
  }
}

async function loadConfig() {
  try {
    const stored = await chrome.storage.local.get(['bridgePort', 'bridgeToken', 'autoConnect'])
    const port = Number(stored.bridgePort)
    config = {
      bridgePort: Number.isFinite(port) && port >= 1024 && port <= 65535 ? Math.round(port) : DEFAULT_CONFIG.bridgePort,
      bridgeToken: typeof stored.bridgeToken === 'string' ? stored.bridgeToken.trim() : '',
      autoConnect: typeof stored.autoConnect === 'boolean' ? stored.autoConnect : true
    }
  } catch {
    config = { ...DEFAULT_CONFIG }
  }
  return config
}

async function listAllTabs() {
  const tabs = await chrome.tabs.query({})
  return tabs
    .filter((t) => typeof t.id === 'number')
    .map((t) => ({
      tabId: String(t.id),
      windowId: t.windowId,
      title: t.title || '(无标题)',
      url: t.url || t.pendingUrl || 'about:blank',
      active: Boolean(t.active),
      attached: attachedTabs.has(t.id),
      favIconUrl: t.favIconUrl || ''
    }))
}

function sendSocketMessage(payload) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false
  try {
    ws.send(JSON.stringify(payload))
    return true
  } catch {
    return false
  }
}

function scheduleTabSync() {
  if (connectionState !== 'connected') return
  if (tabSyncTimer) clearTimeout(tabSyncTimer)
  tabSyncTimer = setTimeout(async () => {
    tabSyncTimer = null
    if (connectionState !== 'connected') return
    try {
      const tabs = await listAllTabs()
      sendSocketMessage({
        type: 'tabs.updated',
        browser: BROWSER_KIND,
        tabs
      })
    } catch {
      // ignore
    }
  }, 250)
}

function isRestrictedUrl(url) {
  if (!url) return false
  return /^(chrome|edge|chrome-extension|devtools|about|view-source):/i.test(url)
}

async function attachDebugger(tabId) {
  const numTabId = Number(tabId)
  if (!Number.isFinite(numTabId)) {
    throw new Error(`无效的标签页 ID: ${tabId}`)
  }

  let tabInfo
  try {
    tabInfo = await chrome.tabs.get(numTabId)
  } catch {
    throw new Error(`未找到标签页 ${numTabId}`)
  }

  if (tabInfo?.url && isRestrictedUrl(tabInfo.url)) {
    throw new Error(
      `浏览器内部页面 (${tabInfo.url}) 不允许附加调试器，请先导航到普通网页（http:// 或 https://）或新建标签页。`
    )
  }

  if (!attachedTabs.has(numTabId)) {
    try {
      await chrome.debugger.attach({ tabId: numTabId }, '1.3')
    } catch (err) {
      const msg = err?.message || String(err)
      if (!/already attached/i.test(msg)) {
        throw new Error(`无法附加调试器到标签页 ${numTabId}: ${msg}`)
      }
    }
    attachedTabs.add(numTabId)
    enabledDomainsByTab.set(numTabId, new Set())
    updateBadge()
    scheduleTabSync()
  }

  // Enable core CDP domains lazily for console/network/page events
  const enabled = enabledDomainsByTab.get(numTabId) || new Set()
  enabledDomainsByTab.set(numTabId, enabled)
  for (const domain of ['Page', 'Runtime', 'DOM', 'Network', 'Log']) {
    if (enabled.has(domain)) continue
    try {
      await chrome.debugger.sendCommand({ tabId: numTabId }, `${domain}.enable`, {})
      enabled.add(domain)
    } catch {
      // Some domains may not be available on blank/transitional pages
    }
  }

  return {
    tabId: String(numTabId),
    attached: true,
    title: tabInfo?.title || '',
    url: tabInfo?.url || ''
  }
}

async function detachDebugger(tabId) {
  const numTabId = Number(tabId)
  if (!Number.isFinite(numTabId)) return { detached: false }
  try {
    await chrome.debugger.detach({ tabId: numTabId })
  } catch {
    // already detached
  }
  attachedTabs.delete(numTabId)
  enabledDomainsByTab.delete(numTabId)
  updateBadge()
  scheduleTabSync()
  return { tabId: String(numTabId), detached: true }
}

async function detachAllDebuggers() {
  const ids = Array.from(attachedTabs)
  for (const id of ids) {
    try {
      await chrome.debugger.detach({ tabId: id })
    } catch {
      // ignore
    }
  }
  attachedTabs.clear()
  enabledDomainsByTab.clear()
  updateBadge()
  scheduleTabSync()
  return { detachedCount: ids.length }
}

async function waitForTabComplete(tabId, timeoutMs = 12000) {
  const numTabId = Number(tabId)
  try {
    const cur = await chrome.tabs.get(numTabId)
    if (cur.status === 'complete') return cur
  } catch {
    return null
  }

  return new Promise((resolve) => {
    let settled = false
    const done = (tab) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      chrome.tabs.onUpdated.removeListener(onUpdated)
      resolve(tab)
    }
    const timer = setTimeout(async () => {
      try {
        done(await chrome.tabs.get(numTabId))
      } catch {
        done(null)
      }
    }, timeoutMs)

    const onUpdated = (updatedTabId, changeInfo, tab) => {
      if (updatedTabId === numTabId && changeInfo.status === 'complete') {
        done(tab)
      }
    }
    chrome.tabs.onUpdated.addListener(onUpdated)
  })
}

async function handleRpcRequest(method, params = {}) {
  switch (method) {
    case 'ping':
      return { ok: true, browser: BROWSER_KIND, version: BROWSER_VERSION }

    case 'tabs.list':
      return { tabs: await listAllTabs() }

    case 'tabs.create': {
      const url = typeof params.url === 'string' && params.url.trim() ? params.url.trim() : 'about:blank'
      const active = params.active !== false
      const created = await chrome.tabs.create({ url, active })
      if (created.id && url !== 'about:blank' && params.waitUntilLoad !== false) {
        await waitForTabComplete(created.id, Math.min(Number(params.timeoutMs) || 12000, 20000))
      }
      const latest = created.id ? await chrome.tabs.get(created.id).catch(() => created) : created
      scheduleTabSync()
      return {
        tabId: String(latest.id),
        windowId: latest.windowId,
        title: latest.title || '',
        url: latest.url || latest.pendingUrl || url,
        active: Boolean(latest.active),
        attached: latest.id ? attachedTabs.has(latest.id) : false
      }
    }

    case 'tabs.activate': {
      const numTabId = Number(params.tabId)
      const tab = await chrome.tabs.update(numTabId, { active: true })
      if (tab?.windowId !== undefined) {
        await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {})
      }
      scheduleTabSync()
      return {
        tabId: String(tab.id),
        title: tab.title || '',
        url: tab.url || '',
        active: true
      }
    }

    case 'tabs.close': {
      const numTabId = Number(params.tabId)
      if (attachedTabs.has(numTabId)) {
        await detachDebugger(numTabId)
      }
      await chrome.tabs.remove(numTabId)
      scheduleTabSync()
      return { closed: true, tabId: String(numTabId) }
    }

    case 'tabs.navigate': {
      const numTabId = Number(params.tabId)
      const url = String(params.url || '').trim()
      if (!url) throw new Error('缺少目标 URL')
      await chrome.tabs.update(numTabId, { url })
      const loaded = await waitForTabComplete(numTabId, Math.min(Number(params.timeoutMs) || 15000, 25000))
      scheduleTabSync()
      return {
        tabId: String(numTabId),
        title: loaded?.title || '',
        url: loaded?.url || url
      }
    }

    case 'tabs.reload': {
      const numTabId = Number(params.tabId)
      await chrome.tabs.reload(numTabId, { bypassCache: Boolean(params.bypassCache) })
      const loaded = await waitForTabComplete(numTabId, Math.min(Number(params.timeoutMs) || 15000, 25000))
      scheduleTabSync()
      return {
        tabId: String(numTabId),
        title: loaded?.title || '',
        url: loaded?.url || ''
      }
    }

    case 'tabs.goBack': {
      const numTabId = Number(params.tabId)
      await chrome.tabs.goBack(numTabId)
      await new Promise((r) => setTimeout(r, 450))
      const tab = await chrome.tabs.get(numTabId).catch(() => null)
      scheduleTabSync()
      return { tabId: String(numTabId), title: tab?.title || '', url: tab?.url || '' }
    }

    case 'tabs.goForward': {
      const numTabId = Number(params.tabId)
      await chrome.tabs.goForward(numTabId)
      await new Promise((r) => setTimeout(r, 450))
      const tab = await chrome.tabs.get(numTabId).catch(() => null)
      scheduleTabSync()
      return { tabId: String(numTabId), title: tab?.title || '', url: tab?.url || '' }
    }

    case 'debugger.attach':
      return attachDebugger(params.tabId)

    case 'debugger.detach':
      return detachDebugger(params.tabId)

    case 'debugger.detachAll':
      return detachAllDebuggers()

    case 'debugger.sendCommand': {
      const numTabId = Number(params.tabId)
      if (!Number.isFinite(numTabId)) {
        throw new Error(`无效的标签页 ID: ${params.tabId}`)
      }
      if (!attachedTabs.has(numTabId)) {
        await attachDebugger(numTabId)
      }
      const cdpMethod = String(params.method || '')
      if (!cdpMethod) throw new Error('缺少 CDP method')
      const cdpParams = params.params && typeof params.params === 'object' ? params.params : {}
      const result = await chrome.debugger.sendCommand({ tabId: numTabId }, cdpMethod, cdpParams)
      return result ?? {}
    }

    case 'cookies.getAll': {
      const details = {}
      if (params.url) details.url = String(params.url)
      if (params.domain) details.domain = String(params.domain)
      if (params.name) details.name = String(params.name)
      const cookies = await chrome.cookies.getAll(details)
      return { cookies }
    }

    default:
      throw new Error(`未知扩展命令: ${method}`)
  }
}

function clearTimers() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  if (pingTimer) {
    clearInterval(pingTimer)
    pingTimer = null
  }
}

function scheduleReconnect() {
  if (!config.autoConnect) return
  if (reconnectTimer) return
  const delay = Math.min(1000 * Math.pow(1.6, reconnectAttempt), 10000)
  reconnectAttempt = Math.min(reconnectAttempt + 1, 8)
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    void connectBridge()
  }, delay)
}

async function connectBridge() {
  await loadConfig()
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return
  }

  clearTimers()
  connectionState = 'connecting'
  lastError = ''
  updateBadge()

  const tokenQuery = config.bridgeToken
    ? `?token=${encodeURIComponent(config.bridgeToken)}`
    : ''
  const url = `ws://127.0.0.1:${config.bridgePort}/extension${tokenQuery}`

  try {
    const socket = new WebSocket(url)
    ws = socket

    socket.onopen = async () => {
      if (ws !== socket) return
      connectionState = 'connected'
      reconnectAttempt = 0
      lastError = ''
      updateBadge()

      const tabs = await listAllTabs().catch(() => [])
      sendSocketMessage({
        type: 'hello',
        browser: BROWSER_KIND,
        browserVersion: BROWSER_VERSION,
        extensionVersion: EXTENSION_VERSION,
        userAgent: navigator.userAgent,
        tabs
      })

      pingTimer = setInterval(() => {
        if (ws === socket && socket.readyState === WebSocket.OPEN) {
          sendSocketMessage({ type: 'ping', ts: Date.now() })
        }
      }, 15000)
    }

    socket.onmessage = (event) => {
      if (ws !== socket) return
      let msg
      try {
        msg = JSON.parse(String(event.data))
      } catch {
        return
      }
      if (!msg || typeof msg !== 'object') return
      if (msg.type === 'pong') return

      if (msg.type === 'request' && msg.id) {
        void handleRpcRequest(msg.method, msg.params)
          .then((result) => {
            sendSocketMessage({
              type: 'response',
              id: msg.id,
              ok: true,
              result
            })
          })
          .catch((err) => {
            sendSocketMessage({
              type: 'response',
              id: msg.id,
              ok: false,
              error: err?.message || String(err)
            })
          })
      }
    }

    socket.onerror = () => {
      if (ws !== socket) return
      lastError = `无法连接到 ws://127.0.0.1:${config.bridgePort}（请确认 Pi Desktop 已启动且插件已启用）`
    }

    socket.onclose = (ev) => {
      if (ws !== socket) return
      ws = null
      clearTimers()
      connectionState = 'disconnected'
      if (ev.code === 4001) {
        lastError = '鉴权令牌不匹配，请检查 Pi Desktop 与扩展的 Token 配置'
      } else if (!lastError && ev.reason) {
        lastError = ev.reason
      }
      updateBadge()
      scheduleReconnect()
    }
  } catch (err) {
    ws = null
    connectionState = 'disconnected'
    lastError = err?.message || String(err)
    updateBadge()
    scheduleReconnect()
  }
}

function disconnectBridge() {
  clearTimers()
  if (ws) {
    const old = ws
    ws = null
    try {
      old.close(1000, 'Manual disconnect')
    } catch {
      // ignore
    }
  }
  connectionState = 'disconnected'
  updateBadge()
}

// Forward CDP debugger events to Pi Desktop
chrome.debugger.onEvent.addListener((source, method, params) => {
  if (!source?.tabId) return
  if (
    method === 'Runtime.consoleAPICalled' ||
    method === 'Log.entryAdded' ||
    method === 'Network.requestWillBeSent' ||
    method === 'Network.responseReceived' ||
    method === 'Network.loadingFailed' ||
    method === 'Page.javascriptDialogOpening' ||
    method === 'Page.loadEventFired'
  ) {
    sendSocketMessage({
      type: 'cdp.event',
      browser: BROWSER_KIND,
      tabId: String(source.tabId),
      method,
      params: params || {}
    })
  }
})

chrome.debugger.onDetach.addListener((source, reason) => {
  if (!source?.tabId) return
  attachedTabs.delete(source.tabId)
  enabledDomainsByTab.delete(source.tabId)
  updateBadge()
  sendSocketMessage({
    type: 'debugger.detached',
    browser: BROWSER_KIND,
    tabId: String(source.tabId),
    reason: reason || 'detached'
  })
  scheduleTabSync()
})

// Keep tab list in sync
chrome.tabs.onCreated.addListener(() => {
  scheduleTabSync()
  if (connectionState === 'disconnected' && config.autoConnect) void connectBridge()
})
chrome.tabs.onUpdated.addListener((_tabId, changeInfo) => {
  if (changeInfo.status === 'complete' || changeInfo.title || changeInfo.url) {
    scheduleTabSync()
  }
})
chrome.tabs.onActivated.addListener(() => {
  scheduleTabSync()
})
chrome.tabs.onRemoved.addListener((tabId) => {
  attachedTabs.delete(tabId)
  enabledDomainsByTab.delete(tabId)
  updateBadge()
  scheduleTabSync()
})

// Periodic keepalive alarm for MV3 Service Worker
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEPALIVE_ALARM) {
    if (connectionState === 'disconnected' && config.autoConnect) {
      void connectBridge()
    } else if (ws && ws.readyState === WebSocket.OPEN) {
      sendSocketMessage({ type: 'ping', ts: Date.now() })
    }
  }
})

function ensureKeepaliveAlarm() {
  try {
    chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.4 })
  } catch {
    // ignore
  }
}

chrome.runtime.onInstalled.addListener(() => {
  ensureKeepaliveAlarm()
  void connectBridge()
})

chrome.runtime.onStartup.addListener(() => {
  ensureKeepaliveAlarm()
  void connectBridge()
})

// Popup messaging
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  ;(async () => {
    await loadConfig()
    if (msg?.type === 'getState') {
      const tabs = await listAllTabs().catch(() => [])
      sendResponse({
        browser: BROWSER_KIND,
        browserVersion: BROWSER_VERSION,
        extensionVersion: EXTENSION_VERSION,
        connectionState,
        lastError,
        config,
        attachedTabCount: attachedTabs.size,
        tabs
      })
      return
    }
    if (msg?.type === 'saveConfig') {
      const port = Number(msg.bridgePort)
      const next = {
        bridgePort: Number.isFinite(port) && port >= 1024 && port <= 65535 ? Math.round(port) : DEFAULT_CONFIG.bridgePort,
        bridgeToken: typeof msg.bridgeToken === 'string' ? msg.bridgeToken.trim() : '',
        autoConnect: typeof msg.autoConnect === 'boolean' ? msg.autoConnect : true
      }
      await chrome.storage.local.set(next)
      config = next
      disconnectBridge()
      if (config.autoConnect) {
        reconnectAttempt = 0
        await connectBridge()
      }
      sendResponse({ ok: true, config })
      return
    }
    if (msg?.type === 'reconnect') {
      reconnectAttempt = 0
      disconnectBridge()
      await connectBridge()
      sendResponse({ ok: true })
      return
    }
    if (msg?.type === 'disconnect') {
      await chrome.storage.local.set({ autoConnect: false })
      config.autoConnect = false
      disconnectBridge()
      sendResponse({ ok: true })
      return
    }
    if (msg?.type === 'detachAll') {
      const res = await detachAllDebuggers()
      sendResponse({ ok: true, ...res })
      return
    }
    if (msg?.type === 'attachActiveTab') {
      const [active] = await chrome.tabs.query({ active: true, currentWindow: true })
      if (!active?.id) {
        sendResponse({ ok: false, error: '未找到当前活动标签页' })
        return
      }
      try {
        const res = await attachDebugger(active.id)
        sendResponse({ ok: true, ...res })
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || String(err) })
      }
      return
    }
    sendResponse({ ok: false, error: 'Unknown action' })
  })()
  return true
})

// Boot immediately when Service Worker loads
ensureKeepaliveAlarm()
void connectBridge()
