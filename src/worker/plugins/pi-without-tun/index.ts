import {
  DEFAULT_BYPASS_LIST,
  DEFAULT_PI_WITHOUT_TUN_CONFIG,
  type DetectedSystemProxy,
  type PiWithoutTunConfig,
  type PiWithoutTunConfigPatch,
  type PiWithoutTunMode,
  type PiWithoutTunStatus,
  type ProxyConnectivityTestRequest,
  type ProxyConnectivityTestResult
} from '../../../shared/pi-without-tun-types'
import type { WorkerPlugin, WorkerPluginContext } from '../../../shared/plugin-types'
import {
  DynamicProxyDispatcher,
  restoreProcessProxyEnv,
  syncProcessProxyEnv
} from './proxy-dispatcher'
import {
  captureOriginalProxyEnv,
  compilePacScript,
  detectSystemProxy,
  formatProxyUrlForDisplay,
  isSocksProxyUrl,
  normalizeProxyUrl,
  parseProxyHostPort,
  probeTcpReachable,
  scanCommonLocalProxies,
  type PacRuntime
} from './system-proxy'

const STORAGE_CONFIG_KEY = 'config'
const VALID_MODES = new Set<PiWithoutTunMode>(['system', 'manual', 'direct'])

const originalEnvSnapshot = captureOriginalProxyEnv()
const sharedDispatcher = new DynamicProxyDispatcher()

function clampInt(val: unknown, fallback: number, min: number, max: number): number {
  const n = Number(val)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

function dedupeStrings(items: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of items) {
    const clean = item.trim()
    if (!clean) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(clean)
  }
  return out
}

function normalizeConfig(raw?: Partial<PiWithoutTunConfig> | null): PiWithoutTunConfig {
  const mode: PiWithoutTunMode =
    raw?.mode && VALID_MODES.has(raw.mode)
      ? raw.mode
      : DEFAULT_PI_WITHOUT_TUN_CONFIG.mode

  const manualProxyUrl =
    typeof raw?.manualProxyUrl === 'string' && raw.manualProxyUrl.trim()
      ? raw.manualProxyUrl.trim()
      : DEFAULT_PI_WITHOUT_TUN_CONFIG.manualProxyUrl

  const bypassList = Array.isArray(raw?.bypassList)
    ? dedupeStrings(raw.bypassList.map((s) => String(s ?? '')))
    : [...DEFAULT_BYPASS_LIST]

  return {
    mode,
    manualProxyUrl,
    manualUsername:
      typeof raw?.manualUsername === 'string' ? raw.manualUsername.trim() : '',
    manualPassword:
      typeof raw?.manualPassword === 'string' ? raw.manualPassword : '',
    bypassList,
    respectSystemBypass:
      typeof raw?.respectSystemBypass === 'boolean'
        ? raw.respectSystemBypass
        : DEFAULT_PI_WITHOUT_TUN_CONFIG.respectSystemBypass,
    syncProcessEnv:
      typeof raw?.syncProcessEnv === 'boolean'
        ? raw.syncProcessEnv
        : DEFAULT_PI_WITHOUT_TUN_CONFIG.syncProcessEnv,
    autoRefreshIntervalSec: clampInt(
      raw?.autoRefreshIntervalSec,
      DEFAULT_PI_WITHOUT_TUN_CONFIG.autoRefreshIntervalSec,
      3,
      60
    ),
    fallbackToDirectOnUnreachable:
      typeof raw?.fallbackToDirectOnUnreachable === 'boolean'
        ? raw.fallbackToDirectOnUnreachable
        : DEFAULT_PI_WITHOUT_TUN_CONFIG.fallbackToDirectOnUnreachable
  }
}

function formatErrorChain(err: unknown): string {
  if (!(err instanceof Error)) return String(err)
  if (err.name === 'AbortError') return '连接超时 (12s)'
  const parts: string[] = []
  let cur: unknown = err
  let depth = 0
  while (cur instanceof Error && depth < 4) {
    const code = (cur as Error & { code?: string }).code
    const msg = cur.message?.trim()
    const piece = code && msg && !msg.includes(code) ? `${code}: ${msg}` : msg || code || ''
    if (piece && !parts.includes(piece)) {
      parts.push(piece)
    }
    cur = (cur as Error & { cause?: unknown }).cause
    depth++
  }
  return parts.join(' → ') || err.message || '网络请求失败'
}

export function createPiWithoutTunWorkerPlugin(): WorkerPlugin {
  let ctxRef: WorkerPluginContext | null = null
  let pluginActive = false
  let config: PiWithoutTunConfig = normalizeConfig(null)
  let systemProxy: DetectedSystemProxy = {
    source: 'none',
    enabled: false,
    bypassList: [],
    detectedAt: 0
  }
  let cachedPac: { url: string; fetchedAt: number; runtime: PacRuntime | null } | null = null
  let lastUpdatedAt = Date.now()
  let lastEffectiveProxyReachable: boolean | undefined
  let lastEffectiveProxyLatencyMs: number | undefined
  let refreshTimer: ReturnType<typeof setInterval> | null = null
  let refreshInFlight = false

  const loadPacIfNeeded = async (pacUrl?: string): Promise<PacRuntime | null> => {
    if (!pacUrl) {
      cachedPac = null
      return null
    }
    const now = Date.now()
    if (cachedPac && cachedPac.url === pacUrl && now - cachedPac.fetchedAt < 60_000) {
      return cachedPac.runtime
    }
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 3000)
      try {
        const res = await sharedDispatcher.fetchDirect(pacUrl, {
          method: 'GET',
          signal: controller.signal
        })
        if (!res.ok) {
          cachedPac = { url: pacUrl, fetchedAt: now, runtime: null }
          return null
        }
        const source = await res.text()
        const runtime = compilePacScript(pacUrl, source)
        cachedPac = { url: pacUrl, fetchedAt: now, runtime }
        return runtime
      } finally {
        clearTimeout(timer)
      }
    } catch {
      cachedPac = { url: pacUrl, fetchedAt: now, runtime: null }
      return null
    }
  }

  const buildStatusSnapshot = (): PiWithoutTunStatus => {
    let effectiveMode: PiWithoutTunMode = 'direct'
    let effectiveHttpProxy: string | undefined
    let effectiveHttpsProxy: string | undefined
    let effectiveSocksProxy: string | undefined
    let effectivePacUrl: string | undefined

    const mergedBypass = dedupeStrings([
      ...config.bypassList,
      ...(config.mode === 'system' && config.respectSystemBypass
        ? systemProxy.bypassList
        : [])
    ])

    if (pluginActive && config.mode === 'system' && systemProxy.enabled) {
      effectiveMode = 'system'
      effectiveHttpProxy = systemProxy.httpProxy
      effectiveHttpsProxy = systemProxy.httpsProxy
      effectiveSocksProxy = systemProxy.socksProxy
      effectivePacUrl = systemProxy.pacUrl
    } else if (pluginActive && config.mode === 'manual') {
      const normalized = normalizeProxyUrl(
        config.manualProxyUrl,
        /^socks/i.test(config.manualProxyUrl.trim()) ? 'socks5' : 'http'
      )
      if (normalized) {
        effectiveMode = 'manual'
        if (isSocksProxyUrl(normalized)) {
          effectiveSocksProxy = normalized
        } else {
          effectiveHttpProxy = normalized
          effectiveHttpsProxy = normalized
        }
      }
    }

    const displayPrimary =
      effectiveHttpsProxy || effectiveHttpProxy || effectiveSocksProxy || effectivePacUrl

    let summary = '代理未启用（直连模式）'
    if (!pluginActive) {
      summary = '插件已停用，所有请求直连'
    } else if (config.mode === 'direct') {
      summary = '已切换为临时直连模式'
    } else if (config.mode === 'system') {
      if (!systemProxy.enabled) {
        summary = '系统代理当前未开启，请求将直连（检测到系统代理开启后自动切换）'
      } else if (effectivePacUrl && !effectiveHttpsProxy && !effectiveHttpProxy && !effectiveSocksProxy) {
        summary = `已跟随系统 PAC 自动代理：${effectivePacUrl}`
      } else {
        const shown = displayPrimary ? formatProxyUrlForDisplay(displayPrimary) : '系统代理'
        summary =
          lastEffectiveProxyReachable === false
            ? `已检测到系统代理 ${shown}，但本地代理端口当前不可达`
            : `已自动跟随系统代理（免 TUN）：${shown}`
      }
    } else if (config.mode === 'manual') {
      if (!displayPrimary) {
        summary = '手动代理地址格式无效，当前直连'
      } else {
        const shown = formatProxyUrlForDisplay(displayPrimary)
        summary =
          lastEffectiveProxyReachable === false
            ? `已配置手动代理 ${shown}，但代理端口当前不可达`
            : `已启用手动代理（免 TUN）：${shown}`
      }
    }

    return {
      pluginActive,
      config: {
        ...config,
        bypassList: [...config.bypassList]
      },
      effectiveMode,
      effectiveHttpProxy: effectiveHttpProxy
        ? formatProxyUrlForDisplay(effectiveHttpProxy)
        : undefined,
      effectiveHttpsProxy: effectiveHttpsProxy
        ? formatProxyUrlForDisplay(effectiveHttpsProxy)
        : undefined,
      effectiveSocksProxy: effectiveSocksProxy
        ? formatProxyUrlForDisplay(effectiveSocksProxy)
        : undefined,
      effectivePacUrl,
      effectiveBypassList: mergedBypass,
      proxyReachable: lastEffectiveProxyReachable,
      proxyLatencyMs: lastEffectiveProxyLatencyMs,
      systemProxy: {
        ...systemProxy,
        bypassList: [...systemProxy.bypassList]
      },
      lastUpdatedAt,
      summary
    }
  }

  const applyRuntime = async (opts?: {
    refreshSystem?: boolean
    probeReachability?: boolean
    emitUpdate?: boolean
  }): Promise<PiWithoutTunStatus> => {
    sharedDispatcher.ensureInstalled()

    if (opts?.refreshSystem || (config.mode === 'system' && systemProxy.detectedAt === 0)) {
      systemProxy = await detectSystemProxy(originalEnvSnapshot, {
        probeReachability: Boolean(opts?.probeReachability)
      })
    }

    let effectiveMode: PiWithoutTunMode = 'direct'
    let httpProxy: string | undefined
    let httpsProxy: string | undefined
    let socksProxy: string | undefined
    let pacUrl: string | undefined
    let pacRuntime: PacRuntime | null = null
    let username: string | undefined
    let password: string | undefined

    const bypassList = dedupeStrings([
      ...config.bypassList,
      ...(config.mode === 'system' && config.respectSystemBypass
        ? systemProxy.bypassList
        : [])
    ])

    lastEffectiveProxyReachable = undefined
    lastEffectiveProxyLatencyMs = undefined

    if (pluginActive && config.mode === 'system' && systemProxy.enabled) {
      effectiveMode = 'system'
      httpProxy = systemProxy.httpProxy
      httpsProxy = systemProxy.httpsProxy
      socksProxy = systemProxy.socksProxy
      pacUrl = systemProxy.pacUrl
      if (pacUrl) {
        pacRuntime = await loadPacIfNeeded(pacUrl)
      }
      if (opts?.probeReachability) {
        if (typeof systemProxy.reachable === 'boolean') {
          lastEffectiveProxyReachable = systemProxy.reachable
          lastEffectiveProxyLatencyMs = systemProxy.latencyMs
        } else {
          const primary = httpsProxy || httpProxy || socksProxy || pacUrl
          const hp = parseProxyHostPort(primary)
          if (hp) {
            const probe = await probeTcpReachable(hp.host, hp.port, 650)
            lastEffectiveProxyReachable = probe.reachable
            lastEffectiveProxyLatencyMs = probe.latencyMs
            systemProxy.reachable = probe.reachable
            systemProxy.latencyMs = probe.latencyMs
          }
        }
      } else {
        lastEffectiveProxyReachable = systemProxy.reachable
        lastEffectiveProxyLatencyMs = systemProxy.latencyMs
      }
    } else if (pluginActive && config.mode === 'manual') {
      const normalized = normalizeProxyUrl(
        config.manualProxyUrl,
        /^socks/i.test(config.manualProxyUrl.trim()) ? 'socks5' : 'http'
      )
      if (normalized) {
        effectiveMode = 'manual'
        if (isSocksProxyUrl(normalized)) {
          socksProxy = normalized
        } else {
          httpProxy = normalized
          httpsProxy = normalized
        }
        username = config.manualUsername || undefined
        password = config.manualPassword || undefined

        if (opts?.probeReachability) {
          const hp = parseProxyHostPort(normalized)
          if (hp) {
            const probe = await probeTcpReachable(hp.host, hp.port, 650)
            lastEffectiveProxyReachable = probe.reachable
            lastEffectiveProxyLatencyMs = probe.latencyMs
          }
        }
      }
    }

    sharedDispatcher.setActive(pluginActive && effectiveMode !== 'direct')
    sharedDispatcher.updateRoutingState({
      effectiveMode,
      httpProxy,
      httpsProxy,
      socksProxy,
      pacUrl,
      pacRuntime,
      username,
      password,
      bypassList,
      fallbackToDirectOnUnreachable: config.fallbackToDirectOnUnreachable,
      proxyReachable: lastEffectiveProxyReachable
    })

    const shouldSyncEnv =
      pluginActive &&
      effectiveMode !== 'direct' &&
      !(config.fallbackToDirectOnUnreachable && lastEffectiveProxyReachable === false)

    syncProcessProxyEnv(originalEnvSnapshot, {
      enabled: shouldSyncEnv,
      syncProcessEnv: config.syncProcessEnv,
      httpProxy,
      httpsProxy,
      socksProxy,
      username,
      password,
      bypassList
    })

    lastUpdatedAt = Date.now()
    const status = buildStatusSnapshot()
    if (opts?.emitUpdate && ctxRef) {
      ctxRef.emit('status_updated', status)
    }
    return status
  }

  const stopAutoRefreshTimer = (): void => {
    if (refreshTimer) {
      clearInterval(refreshTimer)
      refreshTimer = null
    }
  }

  const syncAutoRefreshTimer = (): void => {
    stopAutoRefreshTimer()
    if (!pluginActive || config.mode !== 'system') return

    const intervalMs = Math.max(3, Math.min(60, config.autoRefreshIntervalSec)) * 1000
    refreshTimer = setInterval(() => {
      if (!pluginActive || config.mode !== 'system' || refreshInFlight) return
      refreshInFlight = true
      const prevSig = JSON.stringify({
        enabled: systemProxy.enabled,
        httpProxy: systemProxy.httpProxy,
        httpsProxy: systemProxy.httpsProxy,
        socksProxy: systemProxy.socksProxy,
        pacUrl: systemProxy.pacUrl,
        bypassList: systemProxy.bypassList
      })
      void detectSystemProxy(originalEnvSnapshot, {
        probeReachability: config.fallbackToDirectOnUnreachable
      })
        .then(async (nextDetected) => {
          const nextSig = JSON.stringify({
            enabled: nextDetected.enabled,
            httpProxy: nextDetected.httpProxy,
            httpsProxy: nextDetected.httpsProxy,
            socksProxy: nextDetected.socksProxy,
            pacUrl: nextDetected.pacUrl,
            bypassList: nextDetected.bypassList
          })
          const reachabilityChanged =
            config.fallbackToDirectOnUnreachable &&
            nextDetected.reachable !== systemProxy.reachable
          systemProxy = nextDetected
          if (nextSig !== prevSig || reachabilityChanged) {
            await applyRuntime({
              refreshSystem: false,
              probeReachability: false,
              emitUpdate: true
            })
          }
        })
        .catch(() => {})
        .finally(() => {
          refreshInFlight = false
        })
    }, intervalMs)
    refreshTimer.unref?.()
  }

  const loadConfig = async (ctx: WorkerPluginContext): Promise<PiWithoutTunConfig> => {
    const stored = await ctx.storage.get<Partial<PiWithoutTunConfig>>(STORAGE_CONFIG_KEY)
    config = normalizeConfig(stored)
    return config
  }

  return {
    manifest: {
      id: 'pi-without-tun',
      name: '免 TUN 系统代理 (pi-without-tun)',
      version: '0.1.0',
      description:
        '开启后无需启用代理软件的 TUN 虚拟网卡模式，自动接管系统代理（HTTP/HTTPS/SOCKS5/PAC）或手动代理，使境外大模型 API 与联网请求正常访问。',
      author: 'Pi-App',
      defaultEnabled: true
    },

    async onActivate(ctx) {
      ctxRef = ctx
      pluginActive = true
      await loadConfig(ctx)
      await applyRuntime({
        refreshSystem: true,
        probeReachability: true,
        emitUpdate: false
      })
      syncAutoRefreshTimer()
    },

    async onDeactivate() {
      pluginActive = false
      stopAutoRefreshTimer()
      sharedDispatcher.setActive(false)
      sharedDispatcher.updateRoutingState({
        effectiveMode: 'direct',
        bypassList: [],
        fallbackToDirectOnUnreachable: false
      })
      restoreProcessProxyEnv(originalEnvSnapshot)
      lastEffectiveProxyReachable = undefined
      lastEffectiveProxyLatencyMs = undefined
      lastUpdatedAt = Date.now()
    },

    actions: {
      async getConfig(_payload, ctx) {
        ctxRef = ctx
        return loadConfig(ctx)
      },

      async getStatus(_payload, ctx) {
        ctxRef = ctx
        await loadConfig(ctx)
        return applyRuntime({
          refreshSystem: true,
          probeReachability: true,
          emitUpdate: false
        })
      },

      async updateConfig(payload, ctx) {
        ctxRef = ctx
        const patch = (payload ?? {}) as PiWithoutTunConfigPatch
        await loadConfig(ctx)

        const merged = normalizeConfig({
          ...config,
          ...patch,
          bypassList:
            patch.bypassList !== undefined ? patch.bypassList : config.bypassList
        })

        if (merged.mode === 'manual') {
          const valid = normalizeProxyUrl(
            merged.manualProxyUrl,
            /^socks/i.test(merged.manualProxyUrl.trim()) ? 'socks5' : 'http'
          )
          if (!valid) {
            throw new Error(
              '代理地址格式无效，请填写如 http://127.0.0.1:7897 或 socks5://127.0.0.1:10808'
            )
          }
          merged.manualProxyUrl = valid
        }

        config = merged
        await ctx.storage.set(STORAGE_CONFIG_KEY, config)
        const status = await applyRuntime({
          refreshSystem: config.mode === 'system',
          probeReachability: true,
          emitUpdate: true
        })
        syncAutoRefreshTimer()
        return status
      },

      async refreshSystemProxy(_payload, ctx) {
        ctxRef = ctx
        cachedPac = null
        return applyRuntime({
          refreshSystem: true,
          probeReachability: true,
          emitUpdate: true
        })
      },

      async scanLocalProxies() {
        return scanCommonLocalProxies()
      },

      async testConnectivity(payload, ctx): Promise<ProxyConnectivityTestResult> {
        ctxRef = ctx
        const req = (payload ?? {}) as ProxyConnectivityTestRequest
        const targetUrl = (req.targetUrl?.trim() || 'https://api.openai.com/v1/models').trim()

        try {
          const parsed = new URL(targetUrl)
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            throw new Error('测试地址必须以 http:// 或 https:// 开头')
          }
        } catch (err) {
          return {
            ok: false,
            targetUrl,
            latencyMs: 0,
            usedProxy: 'DIRECT',
            message: err instanceof Error ? err.message : '测试 URL 格式无效'
          }
        }

        // Refresh system proxy before testing in system mode so test reflects current OS state
        if (!req.overrideMode && config.mode === 'system') {
          await applyRuntime({
            refreshSystem: true,
            probeReachability: true,
            emitUpdate: false
          })
        }

        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 12_000)
        const startedAt = Date.now()

        try {
          const { response, usedProxy } = await sharedDispatcher.fetchForTest({
            targetUrl,
            overrideMode: req.overrideMode,
            overrideProxyUrl: req.overrideProxyUrl,
            overrideUsername: req.overrideUsername,
            overridePassword: req.overridePassword,
            signal: controller.signal
          })
          const latencyMs = Math.max(1, Date.now() - startedAt)
          // Drain body to release connection back to pool cleanly
          await response.arrayBuffer().catch(() => {})

          const status = response.status
          let message = `连通成功 (HTTP ${status})`
          if (status === 401 || status === 403) {
            message = `网络已连通 (HTTP ${status}，未附带 API Key 触发鉴权属正常现象)`
          } else if (status === 404 || status === 405) {
            message = `网络已连通 (HTTP ${status}，已成功到达目标服务器)`
          } else if (status >= 500) {
            message = `已到达目标服务器，但对方返回 HTTP ${status}`
          }

          return {
            ok: true,
            targetUrl,
            statusCode: status,
            latencyMs,
            usedProxy,
            message
          }
        } catch (err) {
          const latencyMs = Math.max(1, Date.now() - startedAt)
          const route =
            req.overrideMode === 'direct'
              ? 'DIRECT'
              : req.overrideMode === 'manual' && req.overrideProxyUrl
                ? formatProxyUrlForDisplay(req.overrideProxyUrl)
                : sharedDispatcher.resolveProxyForTarget(targetUrl) || 'DIRECT'
          return {
            ok: false,
            targetUrl,
            latencyMs,
            usedProxy: route === 'DIRECT' ? 'DIRECT' : formatProxyUrlForDisplay(route),
            message: `连接失败：${formatErrorChain(err)}`
          }
        } finally {
          clearTimeout(timer)
        }
      }
    }
  }
}
