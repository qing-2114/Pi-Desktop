import { useEffect, useMemo, useState } from 'react'
import {
  Briefcase,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Fish,
  KeyRound,
  Link2Off,
  Loader2,
  QrCode,
  RefreshCw,
  Wifi,
  WifiOff
} from 'lucide-react'
import type { PiImDomain } from '@shared/pi-im-types'
import type { ThinkingLevel } from '@/types/models'
import type { RendererPlugin, RendererPluginContext } from '@/types/plugin'
import { useAppStore } from '@/stores/app-store'
import { CustomSelect, type SelectOption } from '@/components/common/CustomSelect'
import { getDesktopAPI } from '@/services/desktop-client'
import { FeishuIcon } from './FeishuIcon'
import { usePiImStore } from './pi-im-store'

const THINKING_OPTIONS: Array<SelectOption<ThinkingLevel>> = [
  { value: 'off', label: 'Off' },
  { value: 'minimal', label: 'Minimal' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'X-High' },
  { value: 'max', label: 'Max' }
]

const DOMAIN_OPTIONS: Array<SelectOption<PiImDomain>> = [
  { value: 'feishu', label: '飞书（中国大陆）' },
  { value: 'lark', label: 'Lark（国际版）' }
]

const FOLLOW_APP_DEFAULT_MODEL = '__app_default__'

/**
 * Rendered in Sidebar between "+ 新建会话" and the Feishu/Projects sections.
 * Displays the "工作 | 摸鱼" segmented toggle button.
 */
function PiImSidebarPresenceToggle(_props: { ctx: RendererPluginContext }) {
  const { snapshot, loaded, fetchStatus, setPresence } = usePiImStore()

  useEffect(() => {
    if (!loaded) {
      void fetchStatus()
    }
  }, [loaded, fetchStatus])

  const presence = snapshot.config.presence
  const isBound = Boolean(snapshot.config.appId && snapshot.config.hasAppSecret)
  const isConnected = snapshot.connectionState === 'connected'

  return (
    <div className="px-3 pb-2">
      <div
        role="group"
        aria-label="当前工作状态切换"
        title={
          isBound
            ? isConnected
              ? '飞书已连接 · 摸鱼模式下会话完成将自动推送 50 字摘要'
              : `飞书状态：${snapshot.connectionState}`
            : '尚未绑定飞书 · 请前往「设置 → 飞书IM助理」扫码绑定'
        }
        className="grid grid-cols-2 gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 p-1"
      >
        <button
          type="button"
          onClick={() => void setPresence('working')}
          aria-pressed={presence === 'working'}
          className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition-all ${
            presence === 'working'
              ? 'bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-xs'
              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          <Briefcase
            className={`h-3.5 w-3.5 shrink-0 ${
              presence === 'working'
                ? 'text-[var(--status-success)]'
                : 'text-[var(--text-muted)]'
            }`}
          />
          <span>工作</span>
        </button>

        <button
          type="button"
          onClick={() => void setPresence('slacking')}
          aria-pressed={presence === 'slacking'}
          className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition-all ${
            presence === 'slacking'
              ? 'bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-xs'
              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          <Fish
            className={`h-3.5 w-3.5 shrink-0 ${
              presence === 'slacking'
                ? 'text-[#3370FF]'
                : 'text-[var(--text-muted)]'
            }`}
          />
          <span>摸鱼</span>
          {presence === 'slacking' && (
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isConnected
                  ? 'bg-[#00D6B9] animate-pulse-dot'
                  : 'bg-[var(--status-warning)]'
              }`}
            />
          )}
        </button>
      </div>
    </div>
  )
}

function PiImSettingsTab({ ctx }: { ctx: RendererPluginContext }) {
  const {
    snapshot,
    busyAction,
    fetchStatus,
    updateConfig,
    startQrBind,
    cancelQrBind,
    manualBind,
    regeneratePairingCode,
    reconnect,
    unbind
  } = usePiImStore()
  const workspaces = useAppStore((s) => s.workspaces)
  const models = useAppStore((s) => s.models)

  const [showManual, setShowManual] = useState(false)
  const [manualAppId, setManualAppId] = useState('')
  const [manualAppSecret, setManualAppSecret] = useState('')
  const [manualOpenId, setManualOpenId] = useState('')
  const [confirmUnbind, setConfirmUnbind] = useState(false)

  useEffect(() => {
    void fetchStatus()
  }, [fetchStatus])

  const { config, connectionState, connectionError, qr } = snapshot
  const isBound = Boolean(config.appId && config.hasAppSecret)
  const isQrActive =
    qr.status === 'pending' || qr.status === 'polling' || qr.status === 'slow_down'

  const workspaceOptions = useMemo<Array<SelectOption<string>>>(() => {
    return [
      ...workspaces.map((ws) => ({
        value: ws.id,
        label: ws.name,
        meta: ws.path
      })),
      { value: '', label: '独立对话（不绑定项目）' }
    ]
  }, [workspaces])

  const modelOptions = useMemo<Array<SelectOption<string>>>(() => {
    return [
      { value: FOLLOW_APP_DEFAULT_MODEL, label: '跟随应用默认模型' },
      ...models.map((m) => ({
        value: `${m.providerId ?? m.provider}::${m.id}`,
        label: m.name || m.id,
        meta: m.provider
      }))
    ]
  }, [models])

  const selectedModelValue = useMemo(() => {
    if (!config.defaultModel) return FOLLOW_APP_DEFAULT_MODEL
    const matched = models.find(
      (m) =>
        m.id === config.defaultModel?.id &&
        (m.providerId === config.defaultModel?.provider ||
          m.provider === config.defaultModel?.provider)
    )
    if (matched) {
      return `${matched.providerId ?? matched.provider}::${matched.id}`
    }
    return `${config.defaultModel.provider}::${config.defaultModel.id}`
  }, [config.defaultModel, models])

  const handleModelChange = (encoded: string) => {
    if (encoded === FOLLOW_APP_DEFAULT_MODEL) {
      void updateConfig({ defaultModel: null })
      return
    }
    const picked = models.find(
      (m) => `${m.providerId ?? m.provider}::${m.id}` === encoded
    )
    if (!picked) return
    void updateConfig({
      defaultModel: {
        provider: picked.providerId ?? picked.provider,
        id: picked.id
      }
    })
  }

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const ok = await manualBind({
      appId: manualAppId.trim(),
      appSecret: manualAppSecret.trim(),
      domain: config.domain,
      boundOpenId: manualOpenId.trim() || undefined
    })
    if (ok) {
      setManualAppSecret('')
      setShowManual(false)
    }
  }

  const statusBadge = (() => {
    if (!isBound) {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)]">
          <WifiOff className="h-3 w-3" />
          未绑定
        </span>
      )
    }
    if (connectionState === 'connected') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--status-success)]/12 px-2 py-0.5 text-[10.5px] font-medium text-[var(--status-success)]">
          <Wifi className="h-3 w-3" />
          长连接已就绪
        </span>
      )
    }
    if (connectionState === 'connecting' || connectionState === 'reconnecting') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent)]">
          <Loader2 className="h-3 w-3 animate-spin" />
          {connectionState === 'connecting' ? '正在连接…' : '正在重连…'}
        </span>
      )
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--status-danger-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--status-danger)]">
        <WifiOff className="h-3 w-3" />
        连接异常
      </span>
    )
  })()

  return (
    <div className="space-y-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
      {/* Header & Connection Status */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FeishuIcon className="h-4 w-4 shrink-0" />
          <span className="text-xs font-semibold text-[var(--text-primary)]">
            飞书机器人绑定
          </span>
          {statusBadge}
        </div>

        <div className="flex items-center gap-1.5">
          {isBound && (
            <>
              <button
                type="button"
                disabled={busyAction === 'reconnect'}
                onClick={() => void reconnect()}
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3 w-3 ${busyAction === 'reconnect' ? 'animate-spin' : ''}`}
                />
                <span>重连</span>
              </button>

              {confirmUnbind ? (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setConfirmUnbind(false)}
                    className="h-7 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-secondary)]"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={busyAction === 'unbind'}
                    onClick={async () => {
                      await unbind()
                      setConfirmUnbind(false)
                    }}
                    className="h-7 rounded-lg bg-[var(--status-danger)] px-2 text-[11px] font-medium text-white hover:opacity-90"
                  >
                    确认解绑
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmUnbind(true)}
                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-secondary)] transition-colors hover:border-[var(--status-danger)]/40 hover:text-[var(--status-danger)]"
                >
                  <Link2Off className="h-3 w-3" />
                  <span>解绑</span>
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Bound Account Summary */}
      {isBound && (
        <div className="space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 px-3 py-2 text-[11.5px]">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[var(--text-secondary)]">App ID</span>
            <span className="font-mono text-[var(--text-primary)]">{config.appId}</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[var(--text-secondary)]">个人身份（open_id）</span>
            {config.boundOpenId ? (
              <span className="inline-flex items-center gap-1 font-mono text-[var(--status-success)]">
                <CheckCircle2 className="h-3 w-3" />
                {config.boundOpenId}
              </span>
            ) : (
              <span className="text-[var(--status-warning)]">等待飞书私聊配对</span>
            )}
          </div>
          {connectionError && (
            <div className="pt-1 text-[11px] text-[var(--status-danger)]">
              错误详情：{connectionError}
            </div>
          )}
        </div>
      )}

      {/* Pairing Code Banner when App is bound but open_id not yet paired */}
      {isBound && !config.boundOpenId && config.pairingCode && (
        <div className="rounded-lg border border-[var(--status-warning)]/35 bg-[var(--status-warning)]/8 p-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="font-medium text-[var(--text-primary)]">
              请完成个人身份配对
            </div>
            <button
              type="button"
              onClick={() => void regeneratePairingCode()}
              className="text-[11px] text-[var(--accent)] hover:underline"
            >
              重新生成
            </button>
          </div>
          <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
            打开手机/桌面飞书，搜索并私聊你刚绑定的机器人，发送下方 6 位配对码即可锁定个人控制权限并接收「摸鱼」通知：
          </p>
          <div className="mt-2 flex items-center gap-2">
            <code className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1 font-mono text-sm font-semibold tracking-widest text-[var(--text-primary)]">
              {config.pairingCode}
            </code>
            <button
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(config.pairingCode ?? '')
                  ctx.notify('已复制 6 位配对码', 'success')
                } catch {
                  ctx.notify('复制失败', 'error')
                }
              }}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <Copy className="h-3 w-3" />
              <span>复制</span>
            </button>
          </div>
        </div>
      )}

      {/* QR Code Binding Flow */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CustomSelect
              ariaLabel="飞书服务区域"
              value={config.domain}
              options={DOMAIN_OPTIONS}
              onChange={(domain) => void updateConfig({ domain })}
              className="min-w-[140px]"
            />
          </div>

          {isQrActive ? (
            <button
              type="button"
              onClick={() => void cancelQrBind()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <span>取消扫码</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={busyAction === 'startQrBind'}
              onClick={() => void startQrBind(config.domain)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#3370FF] px-3.5 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              {busyAction === 'startQrBind' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <QrCode className="h-3.5 w-3.5" />
              )}
              <span>{isBound ? '重新扫码绑定飞书' : '扫码绑定飞书'}</span>
            </button>
          )}
        </div>

        {/* Active QR Display */}
        {(isQrActive || qr.status === 'error' || qr.status === 'expired' || qr.status === 'success') && (
          <div className="flex flex-col items-center gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 p-4 text-center">
            {isQrActive && qr.qrDataUrl ? (
              <div className="rounded-xl bg-white p-2 shadow-xs">
                <img
                  src={qr.qrDataUrl}
                  alt="飞书扫码绑定二维码"
                  className="h-44 w-44 rounded-lg"
                />
              </div>
            ) : isQrActive ? (
              <div className="flex h-24 items-center justify-center">
                <Loader2 className="h-6 w-6 animate-spin text-[var(--accent)]" />
              </div>
            ) : null}

            {qr.message && (
              <div
                className={`text-xs ${
                  qr.status === 'error' || qr.status === 'expired'
                    ? 'text-[var(--status-danger)]'
                    : qr.status === 'success'
                      ? 'text-[var(--status-success)]'
                      : 'text-[var(--text-secondary)]'
                }`}
              >
                {qr.message}
              </div>
            )}

            {isQrActive && qr.url && (
              <button
                type="button"
                onClick={() => {
                  const api = getDesktopAPI()
                  if (api) {
                    void api.workspace.openExternal(qr.url!)
                  } else {
                    window.open(qr.url, '_blank', 'noopener,noreferrer')
                  }
                }}
                className="inline-flex items-center gap-1 text-[11px] text-[var(--accent)] hover:underline"
              >
                <ExternalLink className="h-3 w-3" />
                <span>在浏览器中打开授权页面</span>
              </button>
            )}
          </div>
        )}

        {/* Collapsible Manual Fallback */}
        <div>
          <button
            type="button"
            onClick={() => setShowManual((v) => !v)}
            className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
          >
            {showManual ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            <KeyRound className="h-3 w-3" />
            <span>已有飞书自建应用？手动填写 App ID / App Secret</span>
          </button>

          {showManual && (
            <form
              onSubmit={(e) => void handleManualSubmit(e)}
              className="mt-2 space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 p-3"
            >
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  type="text"
                  value={manualAppId}
                  onChange={(e) => setManualAppId(e.target.value)}
                  placeholder="App ID (cli_...)"
                  required
                  className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                />
                <input
                  type="password"
                  value={manualAppSecret}
                  onChange={(e) => setManualAppSecret(e.target.value)}
                  placeholder="App Secret"
                  required
                  className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={manualOpenId}
                  onChange={(e) => setManualOpenId(e.target.value)}
                  placeholder="可选：你的 open_id (ou_...)，留空则自动生成配对码"
                  className="h-8 min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={busyAction === 'manualBind'}
                  className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-[var(--accent)] px-3 text-xs font-medium text-[var(--accent-foreground)] hover:opacity-90 disabled:opacity-60"
                >
                  {busyAction === 'manualBind' && (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  )}
                  <span>保存并连接</span>
                </button>
              </div>
              <div className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                手动自建应用需开启机器人能力、长连接事件 <code className="font-mono">im.message.receive_v1</code>，以及 <code className="font-mono">im:message</code>、<code className="font-mono">im:resource</code>（用于双向收发图片与文件）权限。
              </div>
            </form>
          )}
        </div>
      </div>

      {/* Bidirectional Media Tip */}
      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/45 px-3 py-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
        <span className="font-medium text-[var(--text-primary)]">双向图片与文件传输：</span>
        支持从手机飞书直接发送图片、图文和文件给 AI，也可让 AI 将本地图片（≤10MB，超限或 SVG 自动改文件）与文件（≤30MB）直接推送到你的手机飞书。若此前已绑定过旧版机器人，请在飞书开放平台补充勾选{' '}
        <code className="rounded bg-[var(--bg-canvas)] px-1 py-0.5 font-mono text-[10.5px] text-[var(--text-primary)]">
          im:resource
        </code>{' '}
        权限并发布版本，或点击上方「重新扫码绑定飞书」。
      </div>

      {/* Execution Defaults: Workspace, Model, Thinking Level */}
      <div className="space-y-3 border-t border-[var(--border-subtle)] pt-3.5">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
          飞书任务与摸鱼摘要执行配置
        </div>

        {/* Workspace */}
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-[var(--text-primary)]">
              默认工作区
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              飞书 Bot 新建会话时默认绑定的本地项目目录
            </div>
          </div>
          <CustomSelect
            ariaLabel="飞书默认工作区"
            value={config.defaultWorkspaceId}
            options={workspaceOptions}
            onChange={(defaultWorkspaceId) => void updateConfig({ defaultWorkspaceId })}
            className="min-w-[160px] max-w-[230px]"
            menuMinWidth={220}
          />
        </div>

        {/* Default Model */}
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-[var(--text-primary)]">
              默认模型
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              用于飞书远程执行任务及「摸鱼」50 字结果摘要
            </div>
          </div>
          <CustomSelect
            ariaLabel="飞书默认模型"
            value={selectedModelValue}
            options={modelOptions}
            onChange={handleModelChange}
            className="min-w-[160px] max-w-[230px]"
            menuMinWidth={220}
          />
        </div>

        {/* Thinking Level */}
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-[var(--text-primary)]">
              思考强度
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              用于飞书会话与「摸鱼」摘要调用的推理深度
            </div>
          </div>
          <CustomSelect
            ariaLabel="飞书默认思考强度"
            value={config.defaultThinkingLevel}
            options={THINKING_OPTIONS}
            onChange={(defaultThinkingLevel) =>
              void updateConfig({ defaultThinkingLevel })
            }
            className="min-w-[116px]"
          />
        </div>
      </div>
    </div>
  )
}

export const piImPlugin: RendererPlugin = {
  manifest: {
    id: 'pi-im',
    name: '飞书 IM 助手 (pi-im)',
    version: '0.2.0',
    description:
      '扫码绑定飞书机器人：统一飞书总控会话跟踪各项目通知、支持双向收发图片与文件、按需查阅详情与跨项目派发任务，侧边栏支持「工作 | 摸鱼」状态切换。',
    author: 'Pi-App',
    defaultEnabled: true
  },
  sidebarTopSlot: PiImSidebarPresenceToggle,
  slashCommands: [
    {
      name: 'im',
      description: '打开飞书 IM (pi-im) 绑定与配置设置',
      usage: '/im',
      source: 'plugin',
      pluginName: '飞书 IM',
      run: () => {
        useAppStore.getState().setSettingsOpen(true, 'plugin:pi-im')
      }
    }
  ],
  settingsTab: PiImSettingsTab,
  settingsTabLabel: '飞书IM助理',
  settingsTabIcon: FeishuIcon
}
