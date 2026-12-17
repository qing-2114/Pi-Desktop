import { useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  FolderOpen,
  Globe,
  Loader2,
  Monitor,
  Plug,
  PlugZap,
  Puzzle,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Unplug
} from 'lucide-react'
import {
  DEFAULT_PI_BROWSER_CONTROL_CONFIG,
  type BrowserChannelStatus,
  type BrowserExtensionInstallResult,
  type BrowserPreferredTarget,
  type BrowserTargetKind,
  type PiBrowserControlConfig,
  type PiBrowserControlStatus
} from '@shared/pi-browser-control-types'
import type { RendererPluginContext } from '@/types/plugin'
import { CustomSelect, type SelectOption } from '@/components/common/CustomSelect'
import { useRightPanelStore } from '@/stores/right-panel-store'

const TARGET_OPTIONS: Array<SelectOption<BrowserPreferredTarget>> = [
  {
    value: 'auto',
    label: '自动选择（推荐）',
    meta: 'Chrome/Edge 扩展 → CDP → 内置'
  },
  { value: 'chrome', label: 'Google Chrome', meta: '优先控制 Chrome' },
  { value: 'edge', label: 'Microsoft Edge', meta: '优先控制 Edge' },
  { value: 'builtin', label: '软件内置浏览器', meta: '右侧边栏 Webview' }
]

export function BrowserControlSettingsTab({
  ctx
}: {
  ctx: RendererPluginContext
}) {
  const ctxRef = useRef(ctx)
  ctxRef.current = ctx

  const [status, setStatus] = useState<PiBrowserControlStatus | null>(null)
  const [config, setConfig] = useState<PiBrowserControlConfig>(
    DEFAULT_PI_BROWSER_CONTROL_CONFIG
  )
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [installing, setInstalling] = useState<'chrome' | 'edge' | null>(null)
  const [showToken, setShowToken] = useState(false)

  const syncFromStatus = (next: PiBrowserControlStatus) => {
    setStatus(next)
    setConfig(next.config)
  }

  useEffect(() => {
    let active = true
    const load = async () => {
      if (!ctxRef.current.invoke) {
        setLoading(false)
        return
      }
      try {
        const res = await ctxRef.current.invoke<PiBrowserControlStatus>('getStatus')
        if (active && res) syncFromStatus(res)
      } catch (err) {
        if (active) {
          ctxRef.current.notify(
            err instanceof Error ? err.message : '加载浏览器控制状态失败',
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
      syncFromStatus(payload as PiBrowserControlStatus)
    })

    return () => {
      active = false
      unsub?.()
    }
  }, [])

  const applyPatch = async (
    patch: Partial<PiBrowserControlConfig>,
    successMsg?: string
  ) => {
    if (!ctx.invoke) return
    setSaving(true)
    try {
      const next = await ctx.invoke<PiBrowserControlStatus>('updateConfig', patch)
      syncFromStatus(next)
      if (successMsg) ctx.notify(successMsg, 'success')
    } catch (err) {
      ctx.notify(
        err instanceof Error ? err.message : '保存浏览器控制配置失败',
        'error'
      )
    } finally {
      setSaving(false)
    }
  }

  const handleRefresh = async () => {
    if (!ctx.invoke || refreshing) return
    setRefreshing(true)
    try {
      const next = await ctx.invoke<PiBrowserControlStatus>('refresh')
      syncFromStatus(next)
      ctx.notify('已刷新所有浏览器连接状态', 'info')
    } catch (err) {
      ctx.notify(
        err instanceof Error ? err.message : '刷新状态失败',
        'error'
      )
    } finally {
      setRefreshing(false)
    }
  }

  const handleOpenExtensionFolder = async () => {
    if (!ctx.invoke) return
    try {
      await ctx.invoke('openExtensionFolder')
    } catch (err) {
      ctx.notify(
        err instanceof Error ? err.message : '打开扩展目录失败',
        'error'
      )
    }
  }

  const handleCopyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text)
      ctx.notify(`已复制 ${label}`, 'success')
    } catch {
      ctx.notify('复制失败，请手动选中复制', 'warning')
    }
  }

  const handleInstallExtension = async (browser: 'chrome' | 'edge') => {
    if (!ctx.invoke || installing) return
    setInstalling(browser)
    try {
      const res = await ctx.invoke<BrowserExtensionInstallResult>(
        'installExtension',
        { browser }
      )
      ctx.notify(res.message, res.ok ? 'success' : 'error')
    } catch (err) {
      ctx.notify(
        err instanceof Error ? err.message : '跳转安装扩展失败',
        'error'
      )
    } finally {
      setInstalling(null)
    }
  }

  const handleDetach = async (browser?: BrowserTargetKind) => {
    if (!ctx.invoke) return
    try {
      const next = await ctx.invoke<PiBrowserControlStatus>('detachAll', { browser })
      syncFromStatus(next)
      ctx.notify(
        browser ? `已断开 ${browser} 调试会话` : '已断开全部浏览器调试会话',
        'info'
      )
    } catch (err) {
      ctx.notify(
        err instanceof Error ? err.message : '断开调试失败',
        'error'
      )
    }
  }

  const handleOpenBuiltin = async () => {
    useRightPanelStore.getState().openMode('browser')
    if (ctx.invoke) {
      const next = await ctx
        .invoke<PiBrowserControlStatus>('openBuiltinBrowser')
        .catch(() => null)
      if (next) syncFromStatus(next)
    }
    ctx.notify('已打开右侧内置浏览器面板', 'info')
  }

  const handleSaveNetworkSettings = async (e: React.FormEvent) => {
    e.preventDefault()
    await applyPatch(
      {
        bridgePort: config.bridgePort,
        bridgeToken: config.bridgeToken,
        chromeCdpUrl: config.chromeCdpUrl,
        edgeCdpUrl: config.edgeCdpUrl,
        actionTimeoutMs: config.actionTimeoutMs
      },
      '浏览器桥接与 CDP 配置已保存并生效'
    )
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16 text-xs text-[var(--text-muted)]">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        正在加载浏览器控制插件状态…
      </div>
    )
  }

  const channels = status?.channels

  const renderChannelCard = (ch?: BrowserChannelStatus) => {
    if (!ch) return null
    const isExternal = ch.browser === 'chrome' || ch.browser === 'edge'
    const shortTitle =
      ch.browser === 'chrome'
        ? 'Chrome'
        : ch.browser === 'edge'
          ? 'Edge'
          : '内置浏览器'
    const modeBadge =
      ch.mode === 'extension'
        ? {
            text: '扩展已连接',
            cls: 'border-[var(--status-success)]/35 bg-[var(--status-success)]/10 text-[var(--status-success)]'
          }
        : ch.mode === 'cdp'
          ? {
              text:
                ch.cdpSource === 'devtools-active-port'
                  ? '远程调试'
                  : '调试服务已连',
              cls: 'border-sky-500/35 bg-sky-500/10 text-sky-500'
            }
          : ch.mode === 'builtin'
            ? {
                text: ch.attachedTabCount > 0 ? '调试中' : '随时就绪',
                cls: 'border-violet-500/35 bg-violet-500/10 text-violet-500'
              }
            : {
                text: '未连接',
                cls: 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)]'
              }

    return (
      <div
        key={ch.browser}
        className="flex flex-col justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5"
      >
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              {ch.browser === 'builtin' ? (
                <Monitor className="h-4 w-4 shrink-0 text-violet-500" />
              ) : (
                <Globe
                  className={`h-4 w-4 shrink-0 ${
                    ch.browser === 'chrome' ? 'text-blue-500' : 'text-cyan-500'
                  }`}
                />
              )}
              <span
                className="truncate text-[13px] font-semibold text-[var(--text-primary)]"
                title={ch.label}
              >
                {shortTitle}
              </span>
            </div>
            <span
              className={`shrink-0 rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${modeBadge.cls}`}
            >
              {modeBadge.text}
            </span>
          </div>

          <div className="space-y-1 text-[11px] text-[var(--text-secondary)]">
            <div className="flex items-center justify-between">
              <span className="text-[var(--text-muted)]">标签页</span>
              <span className="font-mono">
                {ch.tabCount} 个
                {ch.attachedTabCount > 0 ? ` (${ch.attachedTabCount} 调试中)` : ''}
              </span>
            </div>
            {ch.browserVersion && (
              <div className="truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                {ch.browserVersion}
              </div>
            )}
            {ch.cdpEndpoint && !ch.extensionConnected && (
              <div className="truncate font-mono text-[10.5px] text-sky-500">
                {ch.cdpEndpoint}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[var(--border-subtle)]">
          {isExternal ? (
            <>
              <button
                type="button"
                disabled={installing !== null}
                onClick={() =>
                  void handleInstallExtension(ch.browser as 'chrome' | 'edge')
                }
                className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium transition-colors disabled:opacity-50 ${
                  ch.extensionConnected
                    ? 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
                    : 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-90'
                }`}
                title={`一键跳转 ${ch.label} 扩展管理页并打开扩展文件夹`}
              >
                {installing === ch.browser ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Puzzle className="h-3.5 w-3.5" />
                )}
                <span>{ch.extensionConnected ? '管理扩展' : '安装扩展'}</span>
              </button>
              {ch.attachedTabCount > 0 && (
                <button
                  type="button"
                  onClick={() => void handleDetach(ch.browser)}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-2 py-1.5 text-[11px] text-[var(--status-danger)] hover:opacity-90"
                  title="断开当前浏览器的所有调试会话"
                >
                  <Unplug className="h-3 w-3" />
                  <span>断开</span>
                </button>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => void handleOpenBuiltin()}
                className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface-hover)]"
              >
                <Monitor className="h-3 w-3" />
                <span>打开内置浏览器</span>
              </button>
              {ch.attachedTabCount > 0 && (
                <button
                  type="button"
                  onClick={() => void handleDetach('builtin')}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-2 py-1.5 text-[11px] text-[var(--status-danger)]"
                >
                  <Unplug className="h-3 w-3" />
                  <span>断开</span>
                </button>
              )}
            </>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-5 pb-6">
      {/* Header Status Banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3">
        <div className="flex items-center gap-2.5 min-w-0">
          {status?.bridgeListening ? (
            <PlugZap className="h-4.5 w-4.5 shrink-0 text-[var(--status-success)]" />
          ) : (
            <AlertCircle className="h-4.5 w-4.5 shrink-0 text-[var(--status-danger)]" />
          )}
          <div className="min-w-0">
            <div className="text-[13px] font-semibold text-[var(--text-primary)]">
              浏览器控制引擎 (pi-browser-control)
            </div>
            <div className="truncate font-mono text-[11px] text-[var(--text-muted)]">
              {status?.bridgeListening
                ? `扩展桥接监听中：${status.bridgeUrl}`
                : `桥接服务未启动：${status?.bridgeError || '请检查端口占用'}`}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleDetach()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
          >
            <Unplug className="h-3.5 w-3.5" />
            <span>断开全部调试</span>
          </button>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>刷新状态</span>
          </button>
        </div>
      </div>

      {/* 3 Browser Channels Grid */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {renderChannelCard(channels?.chrome)}
        {renderChannelCard(channels?.edge)}
        {renderChannelCard(channels?.builtin)}
      </div>

      {/* Companion Extension Setup Guide (Chrome & Edge) */}
      <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Plug className="h-4 w-4 text-[var(--accent)]" />
            <h3 className="text-[13px] font-semibold text-[var(--text-primary)]">
              Chrome / Edge 伴侣扩展接入（推荐 · 完整接管日常已登录浏览器）
            </h3>
          </div>
          {status?.extensionExists ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--status-success)]/30 bg-[var(--status-success)]/10 px-2 py-0.5 text-[10.5px] text-[var(--status-success)]">
              <CheckCircle2 className="h-3 w-3" />
              扩展包已内置
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--status-danger)]/30 bg-[var(--status-danger-soft)] px-2 py-0.5 text-[10.5px] text-[var(--status-danger)]">
              <AlertCircle className="h-3 w-3" />
              未找到扩展目录
            </span>
          )}
        </div>

        <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
          点击上方卡片的 <span className="font-medium text-[var(--text-primary)]">「安装扩展」</span> 会一键跳转对应浏览器的扩展页并选中扩展文件夹（同时自动复制路径）。安装一次后无需重启 Chrome/Edge，即可保留全部登录态并弹出原生的
          <span className="mx-1 rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-primary)]">
            “Pi Browser Control”开始调试此浏览器
          </span>
          横幅，直接操控所有已打开的标签页。若未安装扩展，AI 调用 Chrome/Edge 时插件会自动拉起调试模式服务作为兜底。
        </p>

        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--text-secondary)]">
            {status?.extensionDir || 'extensions/pi-browser-control-extension'}
          </span>
          <button
            type="button"
            onClick={() =>
              void handleCopyText(status?.extensionDir || '', '扩展目录路径')
            }
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]"
          >
            <Copy className="h-3 w-3" />
            <span>复制路径</span>
          </button>
          <button
            type="button"
            onClick={() => void handleOpenExtensionFolder()}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent)] hover:opacity-90"
          >
            <FolderOpen className="h-3 w-3" />
            <span>打开扩展目录</span>
          </button>
        </div>

        <ol className="list-decimal space-y-1.5 pl-4 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
          <li>
            在 Chrome 地址栏打开{' '}
            <button
              type="button"
              onClick={() => void handleCopyText('chrome://extensions', 'chrome://extensions')}
              className="rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--accent)] hover:underline"
            >
              chrome://extensions
            </button>{' '}
            或在 Edge 打开{' '}
            <button
              type="button"
              onClick={() => void handleCopyText('edge://extensions', 'edge://extensions')}
              className="rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--accent)] hover:underline"
            >
              edge://extensions
            </button>{' '}
            （点击可复制）。
          </li>
          <li>打开右上角（Edge 为左侧）的「开发者模式」开关。</li>
          <li>
            点击「加载已解压的扩展程序 / 加载解压缩的扩展」，选择上方扩展目录；扩展图标显示绿色{' '}
            <span className="font-mono font-semibold text-[var(--status-success)]">ON</span>{' '}
            即自动连上 Pi Desktop。
          </li>
        </ol>
      </div>

      {/* Preferences & Bridge/CDP Configuration */}
      <form
        onSubmit={(e) => void handleSaveNetworkSettings(e)}
        className="space-y-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
      >
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="h-4 w-4 text-[var(--accent)]" />
          <h3 className="text-[13px] font-semibold text-[var(--text-primary)]">
            默认目标、桥接端口与原生 CDP 设置
          </h3>
        </div>

        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[var(--text-secondary)]">
              默认控制浏览器
            </label>
            <CustomSelect
              value={config.defaultTarget}
              options={TARGET_OPTIONS}
              onChange={(val) => {
                setConfig((prev) => ({ ...prev, defaultTarget: val }))
                void applyPatch({ defaultTarget: val }, '已更新默认控制浏览器')
              }}
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[var(--text-secondary)]">
              操作超时时间（毫秒）
            </label>
            <input
              type="number"
              min={3000}
              max={60000}
              step={1000}
              value={config.actionTimeoutMs}
              onChange={(e) =>
                setConfig((prev) => ({
                  ...prev,
                  actionTimeoutMs: Number(e.target.value) || 15000
                }))
              }
              className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[var(--text-secondary)]">
              伴侣扩展桥接端口（127.0.0.1）
            </label>
            <input
              type="number"
              min={1024}
              max={65535}
              value={config.bridgePort}
              onChange={(e) =>
                setConfig((prev) => ({
                  ...prev,
                  bridgePort: Number(e.target.value) || 19222
                }))
              }
              className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[var(--text-secondary)]">
              扩展鉴权令牌 Token（可选）
            </label>
            <div className="relative">
              <input
                type={showToken ? 'text' : 'password'}
                value={config.bridgeToken}
                onChange={(e) =>
                  setConfig((prev) => ({ ...prev, bridgeToken: e.target.value }))
                }
                placeholder="留空表示仅限本机 127.0.0.1 免密连接"
                className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] pl-3 pr-9 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowToken((v) => !v)}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                {showToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[var(--text-secondary)]">
              Chrome CDP 远程调试地址（备选直连）
            </label>
            <input
              type="text"
              value={config.chromeCdpUrl}
              onChange={(e) =>
                setConfig((prev) => ({ ...prev, chromeCdpUrl: e.target.value }))
              }
              placeholder="http://127.0.0.1:9222"
              className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[var(--text-secondary)]">
              Edge CDP 远程调试地址（备选直连）
            </label>
            <input
              type="text"
              value={config.edgeCdpUrl}
              onChange={(e) =>
                setConfig((prev) => ({ ...prev, edgeCdpUrl: e.target.value }))
              }
              placeholder="http://127.0.0.1:9223"
              className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
            />
          </div>
        </div>

        {/* Toggles */}
        <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-3">
          <label className="flex cursor-pointer items-start gap-2.5 text-xs">
            <input
              type="checkbox"
              checked={config.autoLaunchDebugFallback}
              onChange={(e) => {
                const checked = e.target.checked
                setConfig((prev) => ({
                  ...prev,
                  autoLaunchDebugFallback: checked
                }))
                void applyPatch({ autoLaunchDebugFallback: checked })
              }}
              className="mt-0.5 rounded border-[var(--border-strong)]"
            />
            <div>
              <div className="font-medium text-[var(--text-primary)]">
                未安装扩展时自动拉起 Chrome / Edge 调试模式服务（推荐）
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                当 AI 操作 Chrome 或 Edge 且未检测到伴侣扩展时，由插件自动启动带远程调试端口的浏览器实例并接入，无需手动启动。
              </div>
            </div>
          </label>

          <label className="flex cursor-pointer items-start gap-2.5 text-xs">
            <input
              type="checkbox"
              checked={config.autoDiscoverDevToolsActivePort}
              onChange={(e) => {
                const checked = e.target.checked
                setConfig((prev) => ({
                  ...prev,
                  autoDiscoverDevToolsActivePort: checked
                }))
                void applyPatch({ autoDiscoverDevToolsActivePort: checked })
              }}
              className="mt-0.5 rounded border-[var(--border-strong)]"
            />
            <div>
              <div className="font-medium text-[var(--text-primary)]">
                自动发现 Chrome 144+ / Edge 原生远程调试（DevToolsActivePort）
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                在浏览器打开 chrome://inspect/#remote-debugging 或 edge://inspect/#remote-debugging 开启远程调试后，可免扩展自动接入。
              </div>
            </div>
          </label>

          <label className="flex cursor-pointer items-start gap-2.5 text-xs">
            <input
              type="checkbox"
              checked={config.autoOpenBuiltinPanel}
              onChange={(e) => {
                const checked = e.target.checked
                setConfig((prev) => ({ ...prev, autoOpenBuiltinPanel: checked }))
                void applyPatch({ autoOpenBuiltinPanel: checked })
              }}
              className="mt-0.5 rounded border-[var(--border-strong)]"
            />
            <div>
              <div className="font-medium text-[var(--text-primary)]">
                操作软件内置浏览器时自动展开右侧「浏览器」面板
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                当 AI 调用 builtin 浏览器工具时，自动切换到右侧内置浏览器视图以便实时观察。
              </div>
            </div>
          </label>

          <label className="flex cursor-pointer items-start gap-2.5 text-xs">
            <input
              type="checkbox"
              checked={config.attachScreenshotToModel}
              onChange={(e) => {
                const checked = e.target.checked
                setConfig((prev) => ({
                  ...prev,
                  attachScreenshotToModel: checked
                }))
                void applyPatch({ attachScreenshotToModel: checked })
              }}
              className="mt-0.5 rounded border-[var(--border-strong)]"
            />
            <div>
              <div className="font-medium text-[var(--text-primary)]">
                截图自动回传给多模态模型查看
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                调用 browser_screenshot 时将图片内容一并附带到工具结果中，方便视觉模型直接分析页面布局。
              </div>
            </div>
          </label>
        </div>

        <div className="flex justify-end pt-1">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {saving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            <span>保存桥接与 CDP 配置</span>
          </button>
        </div>
      </form>
    </div>
  )
}
