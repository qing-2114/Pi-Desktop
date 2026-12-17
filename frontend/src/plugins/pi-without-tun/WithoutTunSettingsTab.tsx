import { useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Network,
  Radar,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  Wifi,
  Zap
} from 'lucide-react'
import {
  COMMON_PROXY_PRESETS,
  DEFAULT_BYPASS_LIST,
  DEFAULT_PI_WITHOUT_TUN_CONFIG,
  DOMESTIC_BYPASS_SUGGESTIONS,
  PROXY_TEST_TARGETS,
  type PiWithoutTunConfig,
  type PiWithoutTunMode,
  type PiWithoutTunStatus,
  type ProxyConnectivityTestResult,
  type ScannedLocalProxy,
  type SystemProxySource
} from '@shared/pi-without-tun-types'
import type { RendererPluginContext } from '@/types/plugin'
import { CustomSelect, type SelectOption } from '@/components/common/CustomSelect'

const REFRESH_INTERVAL_OPTIONS: Array<SelectOption<string>> = [
  { value: '5', label: '每 5 秒' },
  { value: '10', label: '每 10 秒（推荐）' },
  { value: '30', label: '每 30 秒' },
  { value: '60', label: '每 60 秒' }
]

const SOURCE_LABELS: Record<SystemProxySource, string> = {
  'windows-registry': 'Windows 系统代理 (注册表)',
  'macos-scutil': 'macOS 系统代理 (scutil)',
  'linux-gsettings': 'Linux 系统代理 (gsettings)',
  env: '进程环境变量',
  none: '未检测到系统代理'
}

function parseBypassText(text: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of text.split(/[\r\n,;]+/)) {
    const clean = part.trim()
    if (!clean) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(clean)
  }
  return out
}

export function WithoutTunSettingsTab({ ctx }: { ctx: RendererPluginContext }) {
  const ctxRef = useRef(ctx)
  ctxRef.current = ctx

  const [status, setStatus] = useState<PiWithoutTunStatus | null>(null)
  const [config, setConfig] = useState<PiWithoutTunConfig>(DEFAULT_PI_WITHOUT_TUN_CONFIG)
  const [bypassText, setBypassText] = useState(DEFAULT_BYPASS_LIST.join('\n'))
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [showPassword, setShowPassword] = useState(false)

  // Local port scan state
  const [scanning, setScanning] = useState(false)
  const [scannedProxies, setScannedProxies] = useState<ScannedLocalProxy[] | null>(null)

  // Connectivity test state
  const [testUrl, setTestUrl] = useState(PROXY_TEST_TARGETS[0].url)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<ProxyConnectivityTestResult | null>(null)

  const syncFromStatus = (next: PiWithoutTunStatus) => {
    setStatus(next)
    setConfig(next.config)
    setBypassText(next.config.bypassList.join('\n'))
  }

  useEffect(() => {
    let active = true
    const load = async () => {
      const invoke = ctxRef.current.invoke
      if (!invoke) {
        setLoading(false)
        return
      }
      try {
        const loaded = await invoke<PiWithoutTunStatus>('getStatus')
        if (active && loaded) {
          syncFromStatus(loaded)
        }
      } catch (err) {
        if (active) {
          ctxRef.current.notify(
            err instanceof Error ? err.message : '加载免 TUN 代理状态失败',
            'error'
          )
        }
      } finally {
        if (active) setLoading(false)
      }
    }
    void load()

    const unsub = ctxRef.current.onEvent?.('status_updated', (payload) => {
      if (!active || !payload || typeof payload !== 'object') return
      syncFromStatus(payload as PiWithoutTunStatus)
    })

    return () => {
      active = false
      unsub?.()
    }
  }, [])

  const applyPatch = async (
    patch: Partial<PiWithoutTunConfig>,
    successMsg?: string
  ) => {
    if (!ctx.invoke) return
    setSaving(true)
    try {
      const next = await ctx.invoke<PiWithoutTunStatus>('updateConfig', patch)
      syncFromStatus(next)
      if (successMsg) {
        ctx.notify(successMsg, 'success')
      }
    } catch (err) {
      ctx.notify(
        err instanceof Error ? err.message : '保存代理配置失败',
        'error'
      )
    } finally {
      setSaving(false)
    }
  }

  const handleModeChange = (mode: PiWithoutTunMode) => {
    setTestResult(null)
    setConfig((prev) => ({ ...prev, mode }))
    if (mode !== 'manual') {
      void applyPatch(
        { mode },
        mode === 'system'
          ? '已切换为自动跟随系统代理（免 TUN）'
          : '已切换为临时直连模式'
      )
    } else {
      void applyPatch(
        {
          mode: 'manual',
          manualProxyUrl: config.manualProxyUrl,
          manualUsername: config.manualUsername,
          manualPassword: config.manualPassword
        },
        '已切换为手动代理模式（免 TUN）'
      )
    }
  }

  const handleSaveManual = async (e: React.FormEvent) => {
    e.preventDefault()
    await applyPatch(
      {
        mode: 'manual',
        manualProxyUrl: config.manualProxyUrl.trim(),
        manualUsername: config.manualUsername?.trim() || '',
        manualPassword: config.manualPassword || ''
      },
      '手动代理配置已保存并立即生效'
    )
  }

  const handleSaveBypass = async () => {
    const parsed = parseBypassText(bypassText)
    await applyPatch({ bypassList: parsed }, `已保存 ${parsed.length} 条直连绕过规则`)
  }

  const handleToggleBypassSuggestion = (domain: string) => {
    const current = parseBypassText(bypassText)
    const exists = current.some((d) => d.toLowerCase() === domain.toLowerCase())
    const next = exists
      ? current.filter((d) => d.toLowerCase() !== domain.toLowerCase())
      : [...current, domain]
    setBypassText(next.join('\n'))
    void applyPatch({ bypassList: next })
  }

  const handleResetBypass = () => {
    setBypassText(DEFAULT_BYPASS_LIST.join('\n'))
    void applyPatch({ bypassList: [...DEFAULT_BYPASS_LIST] }, '已恢复默认直连规则')
  }

  const handleRefreshSystemProxy = async () => {
    if (!ctx.invoke || refreshing) return
    setRefreshing(true)
    try {
      const next = await ctx.invoke<PiWithoutTunStatus>('refreshSystemProxy')
      syncFromStatus(next)
      ctx.notify(next.summary, next.effectiveMode === 'direct' ? 'info' : 'success')
    } catch (err) {
      ctx.notify(
        err instanceof Error ? err.message : '重新检测系统代理失败',
        'error'
      )
    } finally {
      setRefreshing(false)
    }
  }

  const handleScanLocalProxies = async () => {
    if (!ctx.invoke || scanning) return
    setScanning(true)
    try {
      const found = await ctx.invoke<ScannedLocalProxy[]>('scanLocalProxies')
      setScannedProxies(found ?? [])
      if (!found || found.length === 0) {
        ctx.notify('未在本机常见端口发现正在监听的代理服务', 'warning')
      } else {
        ctx.notify(`发现 ${found.length} 个本机可用代理端口`, 'success')
      }
    } catch (err) {
      ctx.notify(
        err instanceof Error ? err.message : '扫描本机代理端口失败',
        'error'
      )
    } finally {
      setScanning(false)
    }
  }

  const handleApplyScannedProxy = (item: ScannedLocalProxy) => {
    setConfig((prev) => ({
      ...prev,
      mode: 'manual',
      manualProxyUrl: item.url
    }))
    void applyPatch(
      {
        mode: 'manual',
        manualProxyUrl: item.url
      },
      `已切换至本机代理 ${item.url}`
    )
  }

  const handleTestConnectivity = async () => {
    if (!ctx.invoke || testing) return
    setTesting(true)
    setTestResult(null)
    try {
      const res = await ctx.invoke<ProxyConnectivityTestResult>('testConnectivity', {
        targetUrl: testUrl.trim(),
        ...(config.mode === 'manual'
          ? {
              overrideMode: 'manual' as const,
              overrideProxyUrl: config.manualProxyUrl.trim(),
              overrideUsername: config.manualUsername?.trim() || '',
              overridePassword: config.manualPassword || ''
            }
          : {})
      })
      setTestResult(res)
    } catch (err) {
      setTestResult({
        ok: false,
        targetUrl: testUrl.trim(),
        latencyMs: 0,
        usedProxy: 'DIRECT',
        message: err instanceof Error ? err.message : '连通性测试失败'
      })
    } finally {
      setTesting(false)
    }
  }

  if (loading) {
    return (
      <div className="flex h-40 items-center justify-center text-xs text-[var(--text-secondary)]">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        正在检测系统代理状态…
      </div>
    )
  }

  const currentBypassList = parseBypassText(bypassText)
  const isProxyActive = Boolean(status && status.effectiveMode !== 'direct')
  const isReachableWarning = isProxyActive && status?.proxyReachable === false

  const activeProxyEndpoint =
    status?.effectiveHttpsProxy ||
    status?.effectiveHttpProxy ||
    status?.effectiveSocksProxy ||
    status?.effectivePacUrl

  return (
    <div className="space-y-4">
      {/* Live Status Banner */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/60 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                  isReachableWarning
                    ? 'bg-[var(--status-danger)]'
                    : isProxyActive
                      ? 'bg-[var(--status-success)]'
                      : 'bg-[var(--text-muted)]'
                }`}
              />
              <span className="text-xs font-semibold text-[var(--text-primary)]">
                免 TUN 代理状态
              </span>
              <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                {status?.effectiveMode === 'system'
                  ? '系统代理已接管'
                  : status?.effectiveMode === 'manual'
                    ? '手动代理已生效'
                    : '当前直连'}
              </span>
              {typeof status?.proxyReachable === 'boolean' && isProxyActive && (
                <span
                  className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] ${
                    status.proxyReachable
                      ? 'bg-[var(--status-success)]/12 text-[var(--status-success)]'
                      : 'bg-[var(--status-danger-soft)] text-[var(--status-danger)]'
                  }`}
                >
                  {status.proxyReachable
                    ? `代理端口可达 (${status.proxyLatencyMs ?? 1}ms)`
                    : '代理端口不可达'}
                </span>
              )}
            </div>

            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
              {status?.summary ?? '开启后无需打开代理软件的 TUN 模式，自动让所有境外大模型请求走系统代理。'}
            </p>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5 text-[11px] text-[var(--text-muted)]">
              <span>
                检测来源：
                <strong className="font-medium text-[var(--text-secondary)]">
                  {SOURCE_LABELS[status?.systemProxy.source ?? 'none']}
                </strong>
              </span>
              {activeProxyEndpoint && (
                <span>
                  生效代理：
                  <code className="rounded bg-[var(--bg-canvas)] px-1 py-0.5 font-mono text-[10.5px] text-[var(--accent)]">
                    {activeProxyEndpoint}
                  </code>
                </span>
              )}
              {status?.effectiveSocksProxy &&
                status.effectiveSocksProxy !== activeProxyEndpoint && (
                  <span>
                    SOCKS5：
                    <code className="rounded bg-[var(--bg-canvas)] px-1 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
                      {status.effectiveSocksProxy}
                    </code>
                  </span>
                )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void handleRefreshSystemProxy()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>重新检测</span>
            </button>
          </div>
        </div>

        {/* Helpful hint when system proxy is off in system mode */}
        {config.mode === 'system' && status && !status.systemProxy.enabled && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[11px] text-[var(--text-secondary)]">
            <span>
              提示：请先在 Clash / v2rayN 等客户端开启「系统代理」，或点击右侧扫描本机已监听的代理端口以手动直连该端口。
            </span>
            <button
              type="button"
              disabled={scanning}
              onClick={() => void handleScanLocalProxies()}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2.5 text-[11px] font-medium text-[var(--accent)] hover:opacity-90 disabled:opacity-50"
            >
              {scanning ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Radar className="h-3 w-3" />
              )}
              <span>扫描本机代理端口</span>
            </button>
          </div>
        )}
      </div>

      {/* Mode Selector */}
      <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-[var(--accent)]" />
          <span className="text-xs font-semibold text-[var(--text-primary)]">
            代理工作模式
          </span>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {(
            [
              {
                id: 'system' as const,
                title: '自动跟随系统代理',
                badge: '推荐',
                desc: '自动读取 Windows/macOS 系统代理与 PAC，无需开启 TUN 模式'
              },
              {
                id: 'manual' as const,
                title: '手动指定代理',
                badge: 'HTTP / SOCKS5',
                desc: '无需开启系统代理或 TUN，独立指定本地代理端口供 Pi 使用'
              },
              {
                id: 'direct' as const,
                title: '临时直连',
                badge: '暂停代理',
                desc: '所有大模型与插件请求均直接连接，不经过任何代理'
              }
            ] as const
          ).map((item) => {
            const selected = config.mode === item.id
            return (
              <button
                key={item.id}
                type="button"
                disabled={saving}
                onClick={() => handleModeChange(item.id)}
                className={`flex flex-col items-start rounded-xl border p-3 text-left transition-all ${
                  selected
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 hover:border-[var(--border-strong)]'
                }`}
              >
                <div className="flex w-full items-center justify-between gap-1">
                  <span className="text-xs font-semibold text-[var(--text-primary)]">
                    {item.title}
                  </span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                      selected
                        ? 'bg-[var(--accent)] text-[var(--accent-foreground)]'
                        : 'border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)]'
                    }`}
                  >
                    {item.badge}
                  </span>
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                  {item.desc}
                </p>
              </button>
            )
          })}
        </div>
      </div>

      {/* Scanned Local Proxy Results (shown whenever user ran a scan) */}
      {scannedProxies !== null && (
        <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 p-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
              <Radar className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>本机代理端口扫描结果</span>
            </div>
            <button
              type="button"
              onClick={() => setScannedProxies(null)}
              className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              收起
            </button>
          </div>
          {scannedProxies.length === 0 ? (
            <p className="text-[11px] text-[var(--text-secondary)]">
              未检测到常见本地代理端口（7897 / 7890 / 7891 / 10809 / 10808 等），请确认代理客户端已启动。
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {scannedProxies.map((item) => (
                <button
                  key={`${item.protocol}-${item.port}`}
                  type="button"
                  onClick={() => handleApplyScannedProxy(item)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-left text-[11px] transition-colors hover:border-[var(--accent)]"
                >
                  <Zap className="h-3 w-3 text-[var(--status-success)]" />
                  <span className="font-mono font-medium text-[var(--text-primary)]">
                    {item.url}
                  </span>
                  <span className="text-[var(--text-muted)]">
                    · {item.label} ({item.latencyMs}ms)
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Manual Proxy Form */}
      {config.mode === 'manual' && (
        <form
          onSubmit={(e) => void handleSaveManual(e)}
          className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Network className="h-4 w-4 text-[var(--accent)]" />
              <span className="text-xs font-semibold text-[var(--text-primary)]">
                手动代理配置
              </span>
            </div>
            <button
              type="button"
              disabled={scanning}
              onClick={() => void handleScanLocalProxies()}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
            >
              {scanning ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Radar className="h-3 w-3" />
              )}
              <span>自动扫描本机端口</span>
            </button>
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-[var(--text-secondary)]">
              代理服务器地址（支持 http://、https://、socks5://）
            </label>
            <input
              type="text"
              value={config.manualProxyUrl}
              onChange={(e) =>
                setConfig((prev) => ({ ...prev, manualProxyUrl: e.target.value }))
              }
              placeholder="http://127.0.0.1:7897 或 socks5://127.0.0.1:10808"
              required
              className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 px-2.5 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-[var(--text-muted)]">常用快捷填充：</span>
            {COMMON_PROXY_PRESETS.map((preset) => (
              <button
                key={preset.url}
                type="button"
                title={preset.note}
                onClick={() =>
                  setConfig((prev) => ({ ...prev, manualProxyUrl: preset.url }))
                }
                className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]/60 px-2 py-0.5 text-[10.5px] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-[var(--text-secondary)]">
                用户名（可选）
              </label>
              <input
                type="text"
                value={config.manualUsername ?? ''}
                onChange={(e) =>
                  setConfig((prev) => ({ ...prev, manualUsername: e.target.value }))
                }
                placeholder="如无代理鉴权请留空"
                className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-[var(--text-secondary)]">
                密码（可选）
              </label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={config.manualPassword ?? ''}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, manualPassword: e.target.value }))
                  }
                  placeholder="如无代理鉴权请留空"
                  className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 pl-2.5 pr-8 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  {showPassword ? (
                    <EyeOff className="h-3.5 w-3.5" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            </div>
          </div>

          <div className="flex justify-end pt-1">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 text-xs font-medium text-[var(--accent-foreground)] transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              <span>保存并应用代理</span>
            </button>
          </div>
        </form>
      )}

      {/* Connectivity Test Card */}
      <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
        <div className="flex items-center gap-2">
          <Wifi className="h-4 w-4 text-[var(--accent)]" />
          <span className="text-xs font-semibold text-[var(--text-primary)]">
            境外大模型接口连通性测试
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {PROXY_TEST_TARGETS.map((target) => {
            const active = testUrl.trim() === target.url
            return (
              <button
                key={target.url}
                type="button"
                onClick={() => {
                  setTestUrl(target.url)
                  setTestResult(null)
                }}
                className={`rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {target.label}
              </button>
            )
          })}
        </div>

        <div className="flex items-center gap-2">
          <input
            type="text"
            value={testUrl}
            onChange={(e) => {
              setTestUrl(e.target.value)
              setTestResult(null)
            }}
            placeholder="https://api.openai.com/v1/models"
            className="h-8 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 px-2.5 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
          />
          <button
            type="button"
            disabled={testing || !testUrl.trim()}
            onClick={() => void handleTestConnectivity()}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 text-xs font-medium text-[var(--accent-foreground)] transition-opacity hover:opacity-90 disabled:opacity-55"
          >
            {testing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Wifi className="h-3.5 w-3.5" />
            )}
            <span>{testing ? '测试中…' : '测试连通性'}</span>
          </button>
        </div>

        {testResult && (
          <div
            className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-[11.5px] ${
              testResult.ok
                ? 'border-[var(--status-success)]/35 bg-[var(--status-success)]/10 text-[var(--status-success)]'
                : 'border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] text-[var(--status-danger)]'
            }`}
          >
            {testResult.ok ? (
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            ) : (
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            )}
            <div className="min-w-0 flex-1 space-y-0.5 break-words">
              <div>
                {testResult.message}
                {testResult.latencyMs > 0 && (
                  <span className="ml-1.5 font-mono opacity-85">
                    ({testResult.latencyMs}ms)
                  </span>
                )}
              </div>
              <div className="font-mono text-[10.5px] opacity-80">
                路由路径：
                {testResult.usedProxy === 'DIRECT'
                  ? '直连 (DIRECT)'
                  : `经由代理 ${testResult.usedProxy}`}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Bypass / NO_PROXY Rules */}
      <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-xs font-semibold text-[var(--text-primary)]">
              直连绕过列表 (NO_PROXY)
            </div>
            <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
              匹配下列域名或网段的请求将始终直连（本地模型 Ollama / 局域网 / 国内接口推荐加入），每行一条。
            </p>
          </div>
          <button
            type="button"
            onClick={handleResetBypass}
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <RotateCcw className="h-3 w-3" />
            <span>恢复默认</span>
          </button>
        </div>

        <textarea
          value={bypassText}
          onChange={(e) => setBypassText(e.target.value)}
          rows={4}
          spellCheck={false}
          className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 p-2.5 font-mono text-[11.5px] leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-[var(--text-muted)]">国内接口一键直连：</span>
            {DOMESTIC_BYPASS_SUGGESTIONS.map((item) => {
              const active = currentBypassList.some(
                (d) => d.toLowerCase() === item.domain.toLowerCase()
              )
              return (
                <button
                  key={item.domain}
                  type="button"
                  onClick={() => handleToggleBypassSuggestion(item.domain)}
                  className={`rounded-md border px-2 py-0.5 text-[10.5px] transition-colors ${
                    active
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {active ? '✓ ' : '+ '}
                  {item.label}
                </button>
              )
            })}
          </div>

          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSaveBypass()}
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-[var(--accent)] px-3 text-[11px] font-medium text-[var(--accent-foreground)] hover:opacity-90 disabled:opacity-60"
          >
            <Save className="h-3 w-3" />
            <span>保存绕过列表</span>
          </button>
        </div>
      </div>

      {/* Advanced Options */}
      <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="h-4 w-4 text-[var(--accent)]" />
          <span className="text-xs font-semibold text-[var(--text-primary)]">
            高级代理策略
          </span>
        </div>

        <div className="space-y-2.5">
          <label className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 px-3 py-2.5">
            <div>
              <div className="text-xs font-medium text-[var(--text-primary)]">
                同步代理环境变量给 SDK 与终端工具
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                自动写入 HTTP_PROXY / HTTPS_PROXY / ALL_PROXY / NO_PROXY，使 Bedrock、WebSocket 与 Agent 执行的 git / curl / npm 也可免 TUN 访问境外服务
              </div>
            </div>
            <input
              type="checkbox"
              checked={config.syncProcessEnv}
              onChange={(e) => {
                const syncProcessEnv = e.target.checked
                setConfig((prev) => ({ ...prev, syncProcessEnv }))
                void applyPatch({ syncProcessEnv })
              }}
              className="h-4 w-4 shrink-0 accent-[var(--accent)]"
            />
          </label>

          {config.mode === 'system' && (
            <label className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 px-3 py-2.5">
              <div>
                <div className="text-xs font-medium text-[var(--text-primary)]">
                  合并操作系统代理忽略列表 (ProxyOverride)
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  自动继承 Windows / macOS 系统代理设置中的局域网与本地例外规则
                </div>
              </div>
              <input
                type="checkbox"
                checked={config.respectSystemBypass}
                onChange={(e) => {
                  const respectSystemBypass = e.target.checked
                  setConfig((prev) => ({ ...prev, respectSystemBypass }))
                  void applyPatch({ respectSystemBypass })
                }}
                className="h-4 w-4 shrink-0 accent-[var(--accent)]"
              />
            </label>
          )}

          <label className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 px-3 py-2.5">
            <div>
              <div className="text-xs font-medium text-[var(--text-primary)]">
                本地代理端口不可达时自动回退直连
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                若关闭代理软件后忘记关闭系统代理，开启此项可避免全部请求直接报错
              </div>
            </div>
            <input
              type="checkbox"
              checked={config.fallbackToDirectOnUnreachable}
              onChange={(e) => {
                const fallbackToDirectOnUnreachable = e.target.checked
                setConfig((prev) => ({ ...prev, fallbackToDirectOnUnreachable }))
                void applyPatch({ fallbackToDirectOnUnreachable })
              }}
              className="h-4 w-4 shrink-0 accent-[var(--accent)]"
            />
          </label>

          {config.mode === 'system' && (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 px-3 py-2.5">
              <div>
                <div className="text-xs font-medium text-[var(--text-primary)]">
                  系统代理自动同步频率
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  后台定期检测系统代理开关或端口变更，切换代理无需重启 Pi Desktop
                </div>
              </div>
              <div className="w-36 shrink-0">
                <CustomSelect
                  ariaLabel="系统代理自动同步频率"
                  value={String(config.autoRefreshIntervalSec)}
                  options={REFRESH_INTERVAL_OPTIONS}
                  onChange={(val) => {
                    const autoRefreshIntervalSec = Number(val)
                    setConfig((prev) => ({ ...prev, autoRefreshIntervalSec }))
                    void applyPatch({ autoRefreshIntervalSec })
                  }}
                  className="w-full"
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
