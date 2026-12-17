import { execFile } from 'node:child_process'
import { createConnection } from 'node:net'
import { promisify } from 'node:util'
import vm from 'node:vm'
import type {
  DetectedSystemProxy,
  ScannedLocalProxy
} from '../../../shared/pi-without-tun-types'

const execFileAsync = promisify(execFile)

export interface OriginalProxyEnvSnapshot {
  HTTP_PROXY?: string
  HTTPS_PROXY?: string
  ALL_PROXY?: string
  NO_PROXY?: string
  http_proxy?: string
  https_proxy?: string
  all_proxy?: string
  no_proxy?: string
}

export function captureOriginalProxyEnv(): OriginalProxyEnvSnapshot {
  return {
    HTTP_PROXY: process.env.HTTP_PROXY,
    HTTPS_PROXY: process.env.HTTPS_PROXY,
    ALL_PROXY: process.env.ALL_PROXY,
    NO_PROXY: process.env.NO_PROXY,
    http_proxy: process.env.http_proxy,
    https_proxy: process.env.https_proxy,
    all_proxy: process.env.all_proxy,
    no_proxy: process.env.no_proxy
  }
}

export function normalizeProxyUrl(
  raw: string | undefined,
  defaultScheme: 'http' | 'https' | 'socks5' = 'http'
): string | undefined {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return undefined

  let candidate = trimmed
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    candidate = `${defaultScheme}://${candidate}`
  }

  // undici Socks5ProxyAgent only accepts socks5:// or socks:// (not socks5h://)
  if (/^socks5h:\/\//i.test(candidate)) {
    candidate = candidate.replace(/^socks5h:\/\//i, 'socks5://')
  } else if (/^socks:\/\//i.test(candidate)) {
    candidate = candidate.replace(/^socks:\/\//i, 'socks5://')
  }

  try {
    const parsed = new URL(candidate)
    if (
      parsed.protocol !== 'http:' &&
      parsed.protocol !== 'https:' &&
      parsed.protocol !== 'socks5:'
    ) {
      return undefined
    }
    if (!parsed.hostname) return undefined
    // Strip trailing slash for clean display and cache keys
    return parsed.toString().replace(/\/+$/, '')
  } catch {
    return undefined
  }
}

export function isSocksProxyUrl(proxyUrl: string): boolean {
  return /^socks5?:\/\//i.test(proxyUrl)
}

export function formatProxyUrlForDisplay(proxyUrl: string): string {
  try {
    const parsed = new URL(proxyUrl)
    if (parsed.username || parsed.password) {
      parsed.username = parsed.username ? '***' : ''
      parsed.password = parsed.password ? '***' : ''
    }
    return parsed.toString().replace(/\/+$/, '')
  } catch {
    return proxyUrl
  }
}

export function parseProxyHostPort(
  proxyUrl: string | undefined
): { host: string; port: number } | null {
  if (!proxyUrl) return null
  try {
    const parsed = new URL(proxyUrl)
    if (!parsed.hostname) return null
    const defaultPort =
      parsed.protocol === 'https:'
        ? 443
        : parsed.protocol === 'socks5:'
          ? 1080
          : 80
    const port = parsed.port ? Number.parseInt(parsed.port, 10) : defaultPort
    if (!Number.isFinite(port) || port <= 0 || port > 65535) return null
    return { host: parsed.hostname.replace(/^\[|\]$/g, ''), port }
  } catch {
    return null
  }
}

export function splitBypassList(raw: string | undefined): string[] {
  if (!raw) return []
  return raw
    .split(/[;,\s]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

function parseIpv4ToInt(ip: string): number | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  let num = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const octet = Number.parseInt(part, 10)
    if (octet < 0 || octet > 255) return null
    num = (num << 8) | octet
  }
  return num >>> 0
}

function matchIpv4Cidr(ip: string, cidr: string): boolean {
  const [baseIp, maskStr] = cidr.split('/')
  if (!baseIp || !maskStr) return false
  const ipInt = parseIpv4ToInt(ip)
  const baseInt = parseIpv4ToInt(baseIp)
  const prefix = Number.parseInt(maskStr, 10)
  if (ipInt === null || baseInt === null || !Number.isFinite(prefix)) return false
  if (prefix < 0 || prefix > 32) return false
  if (prefix === 0) return true
  const mask = (~0 << (32 - prefix)) >>> 0
  return (ipInt & mask) === (baseInt & mask)
}

function wildcardToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
  return new RegExp(`^${escaped}$`, 'i')
}

function parseBypassRule(rawRule: string): { hostPattern: string; port?: number } | null {
  const trimmed = rawRule.trim().toLowerCase()
  if (!trimmed) return null
  if (trimmed === '<local>' || trimmed === '*') {
    return { hostPattern: trimmed }
  }
  if (trimmed.includes('/')) {
    return { hostPattern: trimmed }
  }
  // Bracketed IPv6 with optional port: [::1]:8080 or [::1]
  const ipv6Match = /^\[([^\]]+)\](?::(\d+))?$/.exec(trimmed)
  if (ipv6Match) {
    return {
      hostPattern: ipv6Match[1],
      port: ipv6Match[2] ? Number.parseInt(ipv6Match[2], 10) : undefined
    }
  }
  // Bare IPv6 (multiple colons)
  const colonCount = (trimmed.match(/:/g) ?? []).length
  if (colonCount > 1) {
    return { hostPattern: trimmed }
  }
  if (colonCount === 1) {
    const idx = trimmed.lastIndexOf(':')
    const hostPart = trimmed.slice(0, idx)
    const portNum = Number.parseInt(trimmed.slice(idx + 1), 10)
    if (hostPart && Number.isFinite(portNum)) {
      return { hostPattern: hostPart, port: portNum }
    }
  }
  return { hostPattern: trimmed }
}

export function shouldBypassProxy(targetUrl: string | URL, bypassList: string[]): boolean {
  let parsed: URL
  try {
    parsed = targetUrl instanceof URL ? targetUrl : new URL(targetUrl)
  } catch {
    return false
  }

  const rawHost = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  const host =
    rawHost.length > 1 && rawHost.endsWith('.') ? rawHost.slice(0, -1) : rawHost
  const defaultPort =
    parsed.protocol === 'https:' || parsed.protocol === 'wss:' ? 443 : 80
  const port = parsed.port ? Number.parseInt(parsed.port, 10) : defaultPort

  for (const rawRule of bypassList) {
    const rule = parseBypassRule(rawRule)
    if (!rule) continue
    if (rule.port && rule.port !== port) continue

    const pattern = rule.hostPattern
    if (pattern === '*') return true

    // Windows / macOS <local> matches unqualified hostnames without dots (plus loopback)
    if (pattern === '<local>') {
      if (!host.includes('.') || host === '127.0.0.1' || host === '::1') {
        return true
      }
      continue
    }

    // CIDR match (e.g. 10.0.0.0/8, 192.168.0.0/16)
    if (pattern.includes('/')) {
      if (matchIpv4Cidr(host, pattern)) return true
      continue
    }

    // Leading dot or *.domain (e.g. .example.com or *.example.com)
    if (pattern.startsWith('*.')) {
      const suffix = pattern.slice(2)
      if (suffix && (host === suffix || host.endsWith(`.${suffix}`))) {
        return true
      }
      continue
    }

    if (pattern.startsWith('.')) {
      const suffix = pattern.slice(1)
      if (suffix && (host === suffix || host.endsWith(`.${suffix}`))) {
        return true
      }
      continue
    }

    // General wildcard (e.g. 127.*, 192.168.*, *.local)
    if (pattern.includes('*')) {
      if (wildcardToRegex(pattern).test(host)) return true
      continue
    }

    // Exact host or subdomain match (standard NO_PROXY semantics)
    if (host === pattern || host.endsWith(`.${pattern}`)) {
      return true
    }
  }

  return false
}

export function parseWindowsProxyServer(rawServer: string): {
  httpProxy?: string
  httpsProxy?: string
  socksProxy?: string
} {
  const trimmed = rawServer.trim()
  if (!trimmed) return {}

  // Format A: "http=127.0.0.1:7890;https=127.0.0.1:7890;socks=127.0.0.1:7891"
  if (trimmed.includes('=')) {
    let httpProxy: string | undefined
    let httpsProxy: string | undefined
    let socksProxy: string | undefined

    for (const part of trimmed.split(';')) {
      const idx = part.indexOf('=')
      if (idx === -1) continue
      const key = part.slice(0, idx).trim().toLowerCase()
      const val = part.slice(idx + 1).trim()
      if (!val) continue

      if (key === 'http') {
        httpProxy = normalizeProxyUrl(val, 'http')
      } else if (key === 'https') {
        // In Windows registry, "https=127.0.0.1:7890" means an HTTP proxy handling HTTPS via CONNECT
        httpsProxy = normalizeProxyUrl(val, 'http')
      } else if (key === 'socks' || key === 'socks5' || key === 'socks4') {
        socksProxy = normalizeProxyUrl(val, 'socks5')
      }
    }
    return { httpProxy, httpsProxy, socksProxy }
  }

  // Format B: single address "127.0.0.1:7897" or "socks5://127.0.0.1:10808"
  if (/^socks/i.test(trimmed)) {
    const socksProxy = normalizeProxyUrl(trimmed, 'socks5')
    return { socksProxy }
  }
  const single = normalizeProxyUrl(trimmed, 'http')
  return {
    httpProxy: single,
    httpsProxy: single
  }
}

async function detectWindowsSystemProxy(): Promise<DetectedSystemProxy> {
  const detectedAt = Date.now()
  try {
    const { stdout } = await execFileAsync(
      'reg',
      [
        'query',
        'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
      ],
      { windowsHide: true, timeout: 3000 }
    )

    const values: Record<string, string> = {}
    for (const line of stdout.split(/\r?\n/)) {
      const match = /^\s*(\S+)\s+REG_[A-Z_]+\s+(.*)$/.exec(line)
      if (!match) continue
      values[match[1]] = match[2].trim()
    }

    const proxyEnableRaw = values.ProxyEnable ?? '0x0'
    const proxyEnable = Number.parseInt(proxyEnableRaw, 0) !== 0
    const rawServer = values.ProxyServer?.trim() || undefined
    const bypassList = splitBypassList(values.ProxyOverride)
    const pacUrl = values.AutoConfigURL?.trim() || undefined

    const parsedServers =
      proxyEnable && rawServer ? parseWindowsProxyServer(rawServer) : {}

    const enabled = Boolean(
      (proxyEnable &&
        (parsedServers.httpProxy ||
          parsedServers.httpsProxy ||
          parsedServers.socksProxy)) ||
        pacUrl
    )

    return {
      source: 'windows-registry',
      enabled,
      httpProxy: parsedServers.httpProxy,
      httpsProxy: parsedServers.httpsProxy,
      socksProxy: parsedServers.socksProxy,
      pacUrl,
      bypassList,
      rawServer,
      detectedAt
    }
  } catch (err) {
    return {
      source: 'windows-registry',
      enabled: false,
      bypassList: [],
      detectedAt,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

async function detectMacOsSystemProxy(): Promise<DetectedSystemProxy> {
  const detectedAt = Date.now()
  try {
    const { stdout } = await execFileAsync('scutil', ['--proxy'], {
      timeout: 3000
    })

    const map: Record<string, string> = {}
    const exceptions: string[] = []
    let inExceptions = false

    for (const line of stdout.split(/\r?\n/)) {
      if (line.includes('ExceptionsList : {')) {
        inExceptions = true
        continue
      }
      if (inExceptions) {
        if (line.trim() === '}') {
          inExceptions = false
          continue
        }
        const exMatch = /^\s*\d+\s*:\s*(.+)$/.exec(line)
        if (exMatch) exceptions.push(exMatch[1].trim())
        continue
      }
      const kv = /^\s*([A-Za-z0-9_]+)\s*:\s*(.+)$/.exec(line)
      if (kv) {
        map[kv[1]] = kv[2].trim()
      }
    }

    const httpEnabled = map.HTTPEnable === '1'
    const httpsEnabled = map.HTTPSEnable === '1'
    const socksEnabled = map.SOCKSEnable === '1'
    const pacEnabled = map.ProxyAutoConfigEnable === '1'

    const httpProxy =
      httpEnabled && map.HTTPProxy && map.HTTPPort
        ? normalizeProxyUrl(`${map.HTTPProxy}:${map.HTTPPort}`, 'http')
        : undefined
    const httpsProxy =
      httpsEnabled && map.HTTPSProxy && map.HTTPSPort
        ? normalizeProxyUrl(`${map.HTTPSProxy}:${map.HTTPSPort}`, 'http')
        : undefined
    const socksProxy =
      socksEnabled && map.SOCKSProxy && map.SOCKSPort
        ? normalizeProxyUrl(`${map.SOCKSProxy}:${map.SOCKSPort}`, 'socks5')
        : undefined
    const pacUrl =
      pacEnabled && map.ProxyAutoConfigURLString
        ? map.ProxyAutoConfigURLString.trim()
        : undefined

    const enabled = Boolean(httpProxy || httpsProxy || socksProxy || pacUrl)
    return {
      source: 'macos-scutil',
      enabled,
      httpProxy,
      httpsProxy,
      socksProxy,
      pacUrl,
      bypassList: exceptions,
      rawServer: httpsProxy || httpProxy || socksProxy || pacUrl,
      detectedAt
    }
  } catch (err) {
    return {
      source: 'macos-scutil',
      enabled: false,
      bypassList: [],
      detectedAt,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

async function detectLinuxSystemProxy(): Promise<DetectedSystemProxy> {
  const detectedAt = Date.now()
  try {
    const readGsetting = async (schema: string, key: string): Promise<string> => {
      const { stdout } = await execFileAsync('gsettings', ['get', schema, key], {
        timeout: 2000
      })
      return stdout.trim().replace(/^'|'$/g, '')
    }

    const mode = await readGsetting('org.gnome.system.proxy', 'mode')
    if (mode === 'manual') {
      const [httpHost, httpPort, httpsHost, httpsPort, socksHost, socksPort, ignoreRaw] =
        await Promise.all([
          readGsetting('org.gnome.system.proxy.http', 'host').catch(() => ''),
          readGsetting('org.gnome.system.proxy.http', 'port').catch(() => '0'),
          readGsetting('org.gnome.system.proxy.https', 'host').catch(() => ''),
          readGsetting('org.gnome.system.proxy.https', 'port').catch(() => '0'),
          readGsetting('org.gnome.system.proxy.socks', 'host').catch(() => ''),
          readGsetting('org.gnome.system.proxy.socks', 'port').catch(() => '0'),
          readGsetting('org.gnome.system.proxy', 'ignore-hosts').catch(() => '')
        ])

      const httpProxy =
        httpHost && Number(httpPort) > 0
          ? normalizeProxyUrl(`${httpHost}:${httpPort}`, 'http')
          : undefined
      const httpsProxy =
        httpsHost && Number(httpsPort) > 0
          ? normalizeProxyUrl(`${httpsHost}:${httpsPort}`, 'http')
          : undefined
      const socksProxy =
        socksHost && Number(socksPort) > 0
          ? normalizeProxyUrl(`${socksHost}:${socksPort}`, 'socks5')
          : undefined
      const bypassList = ignoreRaw
        .replace(/^\[|\]$/g, '')
        .split(',')
        .map((s) => s.trim().replace(/^'|'$/g, ''))
        .filter(Boolean)

      return {
        source: 'linux-gsettings',
        enabled: Boolean(httpProxy || httpsProxy || socksProxy),
        httpProxy,
        httpsProxy,
        socksProxy,
        bypassList,
        rawServer: httpsProxy || httpProxy || socksProxy,
        detectedAt
      }
    }

    if (mode === 'auto') {
      const pacUrl = await readGsetting('org.gnome.system.proxy', 'autoconfig-url').catch(
        () => ''
      )
      return {
        source: 'linux-gsettings',
        enabled: Boolean(pacUrl),
        pacUrl: pacUrl || undefined,
        bypassList: [],
        rawServer: pacUrl || undefined,
        detectedAt
      }
    }

    return {
      source: 'linux-gsettings',
      enabled: false,
      bypassList: [],
      detectedAt
    }
  } catch {
    return {
      source: 'none',
      enabled: false,
      bypassList: [],
      detectedAt
    }
  }
}

function detectEnvProxy(env: OriginalProxyEnvSnapshot): DetectedSystemProxy {
  const detectedAt = Date.now()
  const rawHttp = env.https_proxy || env.HTTPS_PROXY ? env.http_proxy || env.HTTP_PROXY : env.http_proxy || env.HTTP_PROXY
  const rawHttps = env.https_proxy || env.HTTPS_PROXY
  const rawAll = env.all_proxy || env.ALL_PROXY
  const rawNo = env.no_proxy || env.NO_PROXY

  let httpProxy = normalizeProxyUrl(rawHttp, 'http')
  let httpsProxy = normalizeProxyUrl(rawHttps, 'http')
  let socksProxy: string | undefined

  if (rawAll) {
    const normalizedAll = normalizeProxyUrl(
      rawAll,
      /^socks/i.test(rawAll.trim()) ? 'socks5' : 'http'
    )
    if (normalizedAll) {
      if (isSocksProxyUrl(normalizedAll)) {
        socksProxy = normalizedAll
      } else {
        httpProxy = httpProxy ?? normalizedAll
        httpsProxy = httpsProxy ?? normalizedAll
      }
    }
  }

  if (httpProxy && isSocksProxyUrl(httpProxy)) {
    socksProxy = socksProxy ?? httpProxy
    httpProxy = undefined
  }
  if (httpsProxy && isSocksProxyUrl(httpsProxy)) {
    socksProxy = socksProxy ?? httpsProxy
    httpsProxy = undefined
  }

  const enabled = Boolean(httpProxy || httpsProxy || socksProxy)
  return {
    source: enabled ? 'env' : 'none',
    enabled,
    httpProxy,
    httpsProxy,
    socksProxy,
    bypassList: splitBypassList(rawNo),
    rawServer: httpsProxy || httpProxy || socksProxy,
    detectedAt
  }
}

export async function probeTcpReachable(
  host: string,
  port: number,
  timeoutMs = 600
): Promise<{ reachable: boolean; latencyMs: number }> {
  const startedAt = Date.now()
  return new Promise((resolve) => {
    let settled = false
    const finish = (reachable: boolean) => {
      if (settled) return
      settled = true
      resolve({
        reachable,
        latencyMs: Math.max(1, Date.now() - startedAt)
      })
    }

    const socket = createConnection({ host, port })
    socket.setTimeout(timeoutMs)

    socket.once('connect', () => {
      socket.destroy()
      finish(true)
    })
    socket.once('timeout', () => {
      socket.destroy()
      finish(false)
    })
    socket.once('error', () => {
      socket.destroy()
      finish(false)
    })
  })
}

export async function detectSystemProxy(
  originalEnv: OriginalProxyEnvSnapshot,
  opts?: { probeReachability?: boolean }
): Promise<DetectedSystemProxy> {
  let detected: DetectedSystemProxy

  if (process.platform === 'win32') {
    detected = await detectWindowsSystemProxy()
  } else if (process.platform === 'darwin') {
    detected = await detectMacOsSystemProxy()
  } else {
    detected = await detectLinuxSystemProxy()
  }

  // Fallback to launch-time environment proxy if OS proxy is not enabled
  if (!detected.enabled) {
    const envDetected = detectEnvProxy(originalEnv)
    if (envDetected.enabled) {
      detected = envDetected
    }
  }

  if (opts?.probeReachability && detected.enabled) {
    const primaryUrl =
      detected.httpsProxy || detected.httpProxy || detected.socksProxy || detected.pacUrl
    const hp = parseProxyHostPort(primaryUrl)
    if (hp) {
      const probe = await probeTcpReachable(hp.host, hp.port, 650)
      detected.reachable = probe.reachable
      detected.latencyMs = probe.latencyMs
    }
  }

  return detected
}

const LOCAL_SCAN_CANDIDATES: Array<{
  port: number
  protocol: 'http' | 'socks5'
  label: string
}> = [
  { port: 7897, protocol: 'http', label: 'Clash Verge / Mihomo 混合端口' },
  { port: 7890, protocol: 'http', label: 'Clash / FlClash 混合端口' },
  { port: 7891, protocol: 'socks5', label: 'Clash SOCKS5 端口' },
  { port: 10809, protocol: 'http', label: 'v2rayN HTTP 端口' },
  { port: 10808, protocol: 'socks5', label: 'v2rayN SOCKS5 端口' },
  { port: 20171, protocol: 'http', label: 'v2rayA / 常见 HTTP 端口' },
  { port: 20170, protocol: 'socks5', label: 'v2rayA / 常见 SOCKS5 端口' },
  { port: 1080, protocol: 'socks5', label: '通用 SOCKS5 端口' },
  { port: 1081, protocol: 'http', label: '通用 HTTP 代理端口' },
  { port: 8888, protocol: 'http', label: '通用本地代理端口 (8888)' },
  { port: 8080, protocol: 'http', label: '通用本地代理端口 (8080)' }
]

export async function scanCommonLocalProxies(): Promise<ScannedLocalProxy[]> {
  const results = await Promise.all(
    LOCAL_SCAN_CANDIDATES.map(async (item) => {
      const probe = await probeTcpReachable('127.0.0.1', item.port, 350)
      if (!probe.reachable) return null
      return {
        host: '127.0.0.1',
        port: item.port,
        protocol: item.protocol,
        url: `${item.protocol}://127.0.0.1:${item.port}`,
        label: item.label,
        latencyMs: probe.latencyMs
      } satisfies ScannedLocalProxy
    })
  )
  return results.filter((x): x is ScannedLocalProxy => x !== null)
}

export interface PacRuntime {
  pacUrl: string
  findProxyForUrl: (url: string, host: string) => string | undefined
}

export function compilePacScript(pacUrl: string, scriptSource: string): PacRuntime | null {
  try {
    const sandbox: Record<string, unknown> = {
      isPlainHostName: (host: string) => !String(host ?? '').includes('.'),
      dnsDomainIs: (host: string, domain: string) => {
        const h = String(host ?? '').toLowerCase()
        const d = String(domain ?? '').toLowerCase()
        return h === d || h.endsWith(d.startsWith('.') ? d : `.${d}`)
      },
      localHostOrDomainIs: (host: string, hostdom: string) => {
        const h = String(host ?? '').toLowerCase()
        const hd = String(hostdom ?? '').toLowerCase()
        return h === hd || hd.startsWith(`${h}.`)
      },
      shExpMatch: (str: string, shexp: string) => {
        const escaped = String(shexp ?? '')
          .replace(/[.+^${}()|[\]\\]/g, '\\$&')
          .replace(/\*/g, '.*')
          .replace(/\?/g, '.')
        return new RegExp(`^${escaped}$`, 'i').test(String(str ?? ''))
      },
      isInNet: (host: string, pattern: string, mask: string) => {
        const h = parseIpv4ToInt(String(host ?? ''))
        const p = parseIpv4ToInt(String(pattern ?? ''))
        const m = parseIpv4ToInt(String(mask ?? ''))
        if (h === null || p === null || m === null) return false
        return (h & m) === (p & m)
      },
      dnsDomainLevels: (host: string) => (String(host ?? '').match(/\./g) ?? []).length,
      myIpAddress: () => '127.0.0.1',
      dnsResolve: (host: string) => (parseIpv4ToInt(String(host ?? '')) !== null ? host : ''),
      isResolvable: () => true
    }

    const context = vm.createContext(sandbox)
    const script = new vm.Script(`${scriptSource}\n;typeof FindProxyForURL === 'function' ? FindProxyForURL : null`)
    const fn = script.runInContext(context, { timeout: 500 }) as
      | ((url: string, host: string) => string)
      | null
    if (typeof fn !== 'function') return null

    return {
      pacUrl,
      findProxyForUrl(url: string, host: string): string | undefined {
        try {
          const raw = String(fn(url, host) ?? '').trim()
          if (!raw) return undefined
          for (const segment of raw.split(';')) {
            const parts = segment.trim().split(/\s+/)
            const kind = (parts[0] ?? '').toUpperCase()
            const target = parts[1]?.trim()
            if (kind === 'DIRECT') return 'DIRECT'
            if ((kind === 'PROXY' || kind === 'HTTP') && target) {
              return normalizeProxyUrl(target, 'http')
            }
            if (kind === 'HTTPS' && target) {
              return normalizeProxyUrl(target, 'https')
            }
            if ((kind === 'SOCKS' || kind === 'SOCKS5' || kind === 'SOCKS4') && target) {
              return normalizeProxyUrl(target, 'socks5')
            }
          }
          return undefined
        } catch {
          return undefined
        }
      }
    }
  } catch {
    return null
  }
}
