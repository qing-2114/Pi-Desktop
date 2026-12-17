import { EventEmitter } from 'node:events'
import * as undici from 'undici'
import type { PiWithoutTunMode } from '../../../shared/pi-without-tun-types'
import {
  formatProxyUrlForDisplay,
  isSocksProxyUrl,
  normalizeProxyUrl,
  shouldBypassProxy,
  type OriginalProxyEnvSnapshot,
  type PacRuntime
} from './system-proxy'

const DEFAULT_HTTP_IDLE_TIMEOUT_MS = 300_000
const DEFAULT_AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS = 2_000

const ignoreUndiciDispatcherError = (_error: unknown): void => {}

function withUndiciErrorListener<T>(dispatcher: T): T {
  if (dispatcher instanceof EventEmitter) {
    EventEmitter.prototype.on.call(dispatcher, 'error', ignoreUndiciDispatcherError)
  }
  return dispatcher
}

function createUndiciClient(origin: URL, options: Record<string, unknown>): undici.Dispatcher {
  return withUndiciErrorListener(new undici.Client(origin, options))
}

function createUndiciOriginDispatcher(
  origin: URL,
  options: Record<string, unknown>
): undici.Dispatcher {
  if (options.connections === 1) {
    return createUndiciClient(origin, options)
  }
  return withUndiciErrorListener(
    new undici.Pool(origin, {
      ...options,
      factory: createUndiciClient as never
    })
  )
}

function buildBasicAuthToken(username?: string, password?: string): string | undefined {
  const user = username?.trim() ?? ''
  const pass = password ?? ''
  if (!user && !pass) return undefined
  return `Basic ${Buffer.from(`${user}:${pass}`, 'utf-8').toString('base64')}`
}

function buildUrlWithAuth(
  proxyUrl: string,
  username?: string,
  password?: string
): string {
  const user = username?.trim() ?? ''
  const pass = password ?? ''
  if (!user && !pass) return proxyUrl
  try {
    const parsed = new URL(proxyUrl)
    if (!parsed.username && user) parsed.username = user
    if (!parsed.password && pass) parsed.password = pass
    return parsed.toString().replace(/\/+$/, '')
  } catch {
    return proxyUrl
  }
}

export interface ActiveProxyRoutingState {
  effectiveMode: PiWithoutTunMode
  httpProxy?: string
  httpsProxy?: string
  socksProxy?: string
  pacUrl?: string
  pacRuntime?: PacRuntime | null
  username?: string
  password?: string
  bypassList: string[]
  fallbackToDirectOnUnreachable: boolean
  proxyReachable?: boolean
}

export class DynamicProxyDispatcher extends undici.Dispatcher {
  private readonly directAgent: undici.Agent
  private readonly proxyAgents = new Map<string, undici.Dispatcher>()
  private installed = false
  private active = false
  private state: ActiveProxyRoutingState = {
    effectiveMode: 'direct',
    bypassList: [],
    fallbackToDirectOnUnreachable: false
  }

  constructor() {
    super()
    this.directAgent = withUndiciErrorListener(
      new undici.Agent({
        allowH2: false,
        headersTimeout: DEFAULT_HTTP_IDLE_TIMEOUT_MS,
        bodyTimeout: DEFAULT_HTTP_IDLE_TIMEOUT_MS,
        connect: {
          autoSelectFamilyAttemptTimeout: DEFAULT_AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS
        },
        factory: createUndiciOriginDispatcher as never
      })
    )
    withUndiciErrorListener(this)
  }

  ensureInstalled(): void {
    if (this.installed) return
    undici.setGlobalDispatcher(this)
    if (typeof undici.install === 'function') {
      undici.install()
    }
    this.installed = true
  }

  setActive(active: boolean): void {
    this.active = active
  }

  isActive(): boolean {
    return this.active
  }

  updateRoutingState(next: ActiveProxyRoutingState): void {
    const prevKeys = new Set(this.proxyAgents.keys())
    const keepUrls = new Set<string>()
    for (const u of [next.httpProxy, next.httpsProxy, next.socksProxy]) {
      if (u) keepUrls.add(this.makeAgentKey(u, next.username, next.password))
    }

    this.state = next

    // Evict stale proxy agent pools when proxy URI or credentials changed
    if (!next.pacRuntime) {
      for (const key of prevKeys) {
        if (!keepUrls.has(key)) {
          const old = this.proxyAgents.get(key)
          this.proxyAgents.delete(key)
          if (old) {
            void old.close().catch(() => {})
          }
        }
      }
    }
  }

  private makeAgentKey(proxyUrl: string, username?: string, password?: string): string {
    return `${proxyUrl}::${username ?? ''}::${password ?? ''}`
  }

  createProxyAgent(
    rawProxyUrl: string,
    username?: string,
    password?: string
  ): undici.Dispatcher {
    const normalized = normalizeProxyUrl(
      rawProxyUrl,
      /^socks/i.test(rawProxyUrl.trim()) ? 'socks5' : 'http'
    )
    if (!normalized) {
      throw new Error(`无效的代理地址：${rawProxyUrl}`)
    }

    if (isSocksProxyUrl(normalized)) {
      const parsed = new URL(normalized)
      const effectiveUser = username?.trim() || (parsed.username ? decodeURIComponent(parsed.username) : undefined)
      const effectivePass = password || (parsed.password ? decodeURIComponent(parsed.password) : undefined)
      const cleanUrl = `${parsed.protocol}//${parsed.host}`
      return withUndiciErrorListener(
        new undici.Socks5ProxyAgent(cleanUrl, {
          allowH2: false,
          headersTimeout: DEFAULT_HTTP_IDLE_TIMEOUT_MS,
          bodyTimeout: DEFAULT_HTTP_IDLE_TIMEOUT_MS,
          ...(effectiveUser ? { username: effectiveUser } : {}),
          ...(effectivePass ? { password: effectivePass } : {})
        })
      )
    }

    const parsed = new URL(normalized)
    const effectiveUser =
      username?.trim() || (parsed.username ? decodeURIComponent(parsed.username) : undefined)
    const effectivePass =
      password || (parsed.password ? decodeURIComponent(parsed.password) : undefined)
    const token = buildBasicAuthToken(effectiveUser, effectivePass)
    const cleanUri = `${parsed.protocol}//${parsed.host}`

    return withUndiciErrorListener(
      new undici.ProxyAgent({
        uri: cleanUri,
        ...(token ? { token } : {}),
        allowH2: false,
        headersTimeout: DEFAULT_HTTP_IDLE_TIMEOUT_MS,
        bodyTimeout: DEFAULT_HTTP_IDLE_TIMEOUT_MS,
        connect: {
          autoSelectFamilyAttemptTimeout: DEFAULT_AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS
        },
        clientFactory: createUndiciClient as never,
        factory: createUndiciOriginDispatcher as never
      })
    )
  }

  private getOrCreateProxyAgent(
    proxyUrl: string,
    username?: string,
    password?: string
  ): undici.Dispatcher {
    const key = this.makeAgentKey(proxyUrl, username, password)
    const cached = this.proxyAgents.get(key)
    if (cached) return cached
    const agent = this.createProxyAgent(proxyUrl, username, password)
    this.proxyAgents.set(key, agent)
    return agent
  }

  resolveProxyForTarget(targetUrl: string): string | undefined {
    if (!this.active || this.state.effectiveMode === 'direct') {
      return undefined
    }
    if (this.state.fallbackToDirectOnUnreachable && this.state.proxyReachable === false) {
      return undefined
    }

    let parsed: URL
    try {
      parsed = new URL(targetUrl)
    } catch {
      return undefined
    }

    if (this.state.pacUrl && targetUrl === this.state.pacUrl) {
      return undefined
    }

    if (shouldBypassProxy(parsed, this.state.bypassList)) {
      return undefined
    }

    if (this.state.pacRuntime) {
      const pacResult = this.state.pacRuntime.findProxyForUrl(
        parsed.toString(),
        parsed.hostname
      )
      if (pacResult === 'DIRECT') return undefined
      if (pacResult) return pacResult
    }

    if (parsed.protocol === 'https:') {
      return this.state.httpsProxy || this.state.httpProxy || this.state.socksProxy
    }
    return this.state.httpProxy || this.state.httpsProxy || this.state.socksProxy
  }

  private buildFullUrlFromDispatchOptions(opts: undici.Dispatcher.DispatchOptions): string | null {
    const origin =
      typeof opts.origin === 'string'
        ? opts.origin
        : opts.origin instanceof URL
          ? opts.origin.toString()
          : ''
    if (!origin) return null
    const path = typeof opts.path === 'string' ? opts.path : '/'
    try {
      return new URL(path, origin).toString()
    } catch {
      return origin
    }
  }

  override dispatch(
    opts: undici.Dispatcher.DispatchOptions,
    handler: undici.Dispatcher.DispatchHandler
  ): boolean {
    const fullUrl = this.buildFullUrlFromDispatchOptions(opts)
    const proxyUrl = fullUrl ? this.resolveProxyForTarget(fullUrl) : undefined
    if (!proxyUrl) {
      return this.directAgent.dispatch(opts, handler)
    }
    try {
      const agent = this.getOrCreateProxyAgent(
        proxyUrl,
        this.state.username,
        this.state.password
      )
      return agent.dispatch(opts, handler)
    } catch {
      return this.directAgent.dispatch(opts, handler)
    }
  }

  async fetchDirect(
    url: string,
    init?: undici.RequestInit
  ): Promise<undici.Response> {
    return undici.fetch(url, {
      ...init,
      dispatcher: this.directAgent
    })
  }

  async fetchForTest(params: {
    targetUrl: string
    overrideMode?: PiWithoutTunMode
    overrideProxyUrl?: string
    overrideUsername?: string
    overridePassword?: string
    signal?: AbortSignal
  }): Promise<{ response: undici.Response; usedProxy: string }> {
    const {
      targetUrl,
      overrideMode,
      overrideProxyUrl,
      overrideUsername,
      overridePassword,
      signal
    } = params

    if (overrideMode === 'direct') {
      const response = await undici.fetch(targetUrl, {
        method: 'GET',
        headers: { Accept: 'application/json, text/plain, */*' },
        signal,
        dispatcher: this.directAgent
      })
      return { response, usedProxy: 'DIRECT' }
    }

    if (overrideMode === 'manual' && overrideProxyUrl?.trim()) {
      const tempAgent = this.createProxyAgent(
        overrideProxyUrl.trim(),
        overrideUsername,
        overridePassword
      )
      try {
        const response = await undici.fetch(targetUrl, {
          method: 'GET',
          headers: { Accept: 'application/json, text/plain, */*' },
          signal,
          dispatcher: tempAgent
        })
        return {
          response,
          usedProxy: formatProxyUrlForDisplay(
            normalizeProxyUrl(
              overrideProxyUrl.trim(),
              /^socks/i.test(overrideProxyUrl.trim()) ? 'socks5' : 'http'
            ) ?? overrideProxyUrl.trim()
          )
        }
      } finally {
        void tempAgent.close().catch(() => {})
      }
    }

    const resolvedProxy = this.resolveProxyForTarget(targetUrl)
    const response = await undici.fetch(targetUrl, {
      method: 'GET',
      headers: { Accept: 'application/json, text/plain, */*' },
      signal,
      dispatcher: this
    })
    return {
      response,
      usedProxy: resolvedProxy ? formatProxyUrlForDisplay(resolvedProxy) : 'DIRECT'
    }
  }

  override close(): Promise<void>
  override close(callback: () => void): void
  override close(callback?: () => void): Promise<void> | void {
    const p = Promise.all([
      this.directAgent.close().catch(() => {}),
      ...Array.from(this.proxyAgents.values()).map((a) => a.close().catch(() => {}))
    ]).then(() => {
      this.proxyAgents.clear()
    })
    if (callback) {
      void p.finally(callback)
      return
    }
    return p
  }

  override destroy(): Promise<void>
  override destroy(err: Error | null): Promise<void>
  override destroy(callback: () => void): void
  override destroy(err: Error | null, callback: () => void): void
  override destroy(
    errOrCb?: Error | null | (() => void),
    maybeCb?: () => void
  ): Promise<void> | void {
    const err = typeof errOrCb === 'function' ? null : (errOrCb ?? null)
    const cb = typeof errOrCb === 'function' ? errOrCb : maybeCb
    const p = Promise.all([
      this.directAgent.destroy(err).catch(() => {}),
      ...Array.from(this.proxyAgents.values()).map((a) => a.destroy(err).catch(() => {}))
    ]).then(() => {
      this.proxyAgents.clear()
    })
    if (cb) {
      void p.finally(cb)
      return
    }
    return p
  }
}

function setOrDeleteEnv(key: string, value: string | undefined): void {
  if (value) {
    process.env[key] = value
  } else {
    delete process.env[key]
  }
}

export function restoreProcessProxyEnv(snapshot: OriginalProxyEnvSnapshot): void {
  setOrDeleteEnv('HTTP_PROXY', snapshot.HTTP_PROXY)
  setOrDeleteEnv('HTTPS_PROXY', snapshot.HTTPS_PROXY)
  setOrDeleteEnv('ALL_PROXY', snapshot.ALL_PROXY)
  setOrDeleteEnv('NO_PROXY', snapshot.NO_PROXY)
  setOrDeleteEnv('http_proxy', snapshot.http_proxy)
  setOrDeleteEnv('https_proxy', snapshot.https_proxy)
  setOrDeleteEnv('all_proxy', snapshot.all_proxy)
  setOrDeleteEnv('no_proxy', snapshot.no_proxy)
}

export function syncProcessProxyEnv(
  snapshot: OriginalProxyEnvSnapshot,
  params: {
    enabled: boolean
    syncProcessEnv: boolean
    httpProxy?: string
    httpsProxy?: string
    socksProxy?: string
    username?: string
    password?: string
    bypassList: string[]
  }
): void {
  if (!params.enabled || !params.syncProcessEnv) {
    restoreProcessProxyEnv(snapshot)
    return
  }

  const httpVal = params.httpProxy
    ? buildUrlWithAuth(params.httpProxy, params.username, params.password)
    : undefined
  const httpsVal = params.httpsProxy
    ? buildUrlWithAuth(params.httpsProxy, params.username, params.password)
    : httpVal
  const socksVal = params.socksProxy
    ? buildUrlWithAuth(params.socksProxy, params.username, params.password)
    : undefined

  if (!httpVal && !httpsVal && !socksVal) {
    restoreProcessProxyEnv(snapshot)
    return
  }

  const effectiveHttp = httpVal ?? httpsVal
  const effectiveHttps = httpsVal ?? httpVal
  const effectiveAll = socksVal ?? effectiveHttps ?? effectiveHttp
  const noProxyVal = params.bypassList
    .filter((entry) => entry && entry !== '<local>')
    .join(',')

  setOrDeleteEnv('HTTP_PROXY', effectiveHttp)
  setOrDeleteEnv('http_proxy', effectiveHttp)
  setOrDeleteEnv('HTTPS_PROXY', effectiveHttps)
  setOrDeleteEnv('https_proxy', effectiveHttps)
  setOrDeleteEnv('ALL_PROXY', effectiveAll)
  setOrDeleteEnv('all_proxy', effectiveAll)
  setOrDeleteEnv('NO_PROXY', noProxyVal || undefined)
  setOrDeleteEnv('no_proxy', noProxyVal || undefined)
}
