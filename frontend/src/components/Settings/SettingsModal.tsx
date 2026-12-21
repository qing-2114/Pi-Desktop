import { useEffect, useMemo, useState, type ComponentType } from 'react'
import {
  AlertCircle,
  Archive,
  CheckCircle2,
  Cpu,
  Download,
  ExternalLink,
  FileText,
  Info,
  Loader2,
  Monitor,
  Moon,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Sliders,
  Sun,
  Trash2,
  Volume2,
  X
} from 'lucide-react'
import type { AppTheme, MessageSendMode, ThinkingLevel } from '@/types/models'
import { getDesktopAPI } from '@/services/desktop-client'
import {
  hasAppUpdateBadge,
  resolveDefaultModel,
  useAppStore,
  type SettingsTabId
} from '@/stores/app-store'
import { ALL_PLUGINS } from '@/plugins/registry'
import { createPluginContext } from '@/plugins/context'
import { CustomSelect, type SelectOption } from '@/components/common/CustomSelect'
import { PiLogo } from '@/components/common/PiLogo'
import { ModelProvidersPanel } from '@/components/Settings/ModelProvidersPanel'
import { GlobalInstructionsPanel } from '@/components/Settings/GlobalInstructionsPanel'
import { ArchivedSessionsPanel } from '@/components/Settings/ArchivedSessionsPanel'
import { playNotificationSound } from '@/utils/notification-sound'

const SEND_SHORTCUT_OPTIONS: Array<SelectOption<'enter' | 'mod+enter'>> = [
  { value: 'enter', label: 'Enter 发送 / Shift+Enter 换行' },
  { value: 'mod+enter', label: 'Ctrl+Enter 发送 / Enter 换行' }
]

const MESSAGE_SEND_MODE_OPTIONS: Array<{
  id: MessageSendMode
  label: string
  tooltip: string
}> = [
  { id: 'steer', label: '引导', tooltip: '引导：运行中直接插话（Steer）' },
  {
    id: 'follow_up',
    label: '排队',
    tooltip: '排队：等模型最终回复之后再发送（Follow-up）'
  }
]

const THINKING_LEVEL_OPTIONS: Array<SelectOption<ThinkingLevel>> = [
  { value: 'off', label: 'Off' },
  { value: 'minimal', label: 'Minimal' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'X-High' },
  { value: 'max', label: 'Max' }
]

interface SettingsNavTab {
  id: SettingsTabId
  label: string
  icon: ComponentType<{ className?: string }>
}

const BASE_TABS_BEFORE_PLUGINS: SettingsNavTab[] = [
  { id: 'general', label: '通用设置', icon: Sliders },
  { id: 'models', label: '模型供应商', icon: Cpu },
  { id: 'plugins', label: '插件管理', icon: Puzzle }
]

const BASE_TABS_AFTER_PLUGINS: SettingsNavTab[] = [
  { id: 'instructions', label: '个性化指令', icon: FileText },
  { id: 'archived', label: '已归档会话', icon: Archive },
  { id: 'about', label: '关于版本', icon: Info }
]

export function SettingsModal() {
  const {
    settingsOpen,
    settingsTab,
    settings,
    models,
    sessions,
    activeSessionId,
    runtimeInfo,
    updateState,
    setUpdateState,
    setSettingsOpen,
    updateSettings,
    setSessionModel,
    togglePlugin,
    deletePlugin,
    pushToast
  } = useAppStore()

  const defaultModelOptions: Array<SelectOption<string>> = models.map((m) => ({
    value: `${m.providerId ?? m.provider}::${m.id}`,
    label: m.name || m.id,
    meta: m.provider
  }))

  const activeDefaultModel = resolveDefaultModel(models, settings.defaultModel)
  const selectedDefaultModelValue = activeDefaultModel
    ? `${activeDefaultModel.providerId ?? activeDefaultModel.provider}::${activeDefaultModel.id}`
    : ''

  const handleSelectDefaultModel = (encoded: string) => {
    const picked = models.find(
      (m) => `${m.providerId ?? m.provider}::${m.id}` === encoded
    )
    if (!picked) return
    updateSettings({
      defaultModel: {
        provider: picked.providerId ?? picked.provider,
        id: picked.id
      }
    })
    const activeSess = sessions[activeSessionId]
    if (
      activeSess &&
      activeSess.status === 'idle' &&
      activeSess.messageCount === 0 &&
      activeSess.messages.length === 0
    ) {
      setSessionModel(activeSess.id, picked)
    }
  }
  const [confirmDeletePluginId, setConfirmDeletePluginId] = useState<string | null>(null)
  const hasUpdate = hasAppUpdateBadge(updateState)

  const enabledPluginSettingsTabs = useMemo(() => {
    const deletedSet = new Set(settings.deletedPlugins ?? [])
    return ALL_PLUGINS.filter((plugin) => {
      if (deletedSet.has(plugin.manifest.id)) return false
      if (!plugin.settingsTab) return false
      return (
        settings.enabledPlugins[plugin.manifest.id] ??
        plugin.manifest.defaultEnabled ??
        false
      )
    })
  }, [settings.deletedPlugins, settings.enabledPlugins])

  const navTabs = useMemo<SettingsNavTab[]>(() => {
    const pluginNavTabs: SettingsNavTab[] = enabledPluginSettingsTabs.map((plugin) => ({
      id: `plugin:${plugin.manifest.id}`,
      label: plugin.settingsTabLabel ?? plugin.manifest.name,
      icon: plugin.settingsTabIcon ?? Puzzle
    }))
    return [
      ...BASE_TABS_BEFORE_PLUGINS,
      ...pluginNavTabs,
      ...BASE_TABS_AFTER_PLUGINS
    ]
  }, [enabledPluginSettingsTabs])

  const activePluginForTab = useMemo(() => {
    if (!settingsTab.startsWith('plugin:')) return null
    const pluginId = settingsTab.slice('plugin:'.length)
    return (
      enabledPluginSettingsTabs.find((p) => p.manifest.id === pluginId) ?? null
    )
  }, [settingsTab, enabledPluginSettingsTabs])

  useEffect(() => {
    if (settingsTab.startsWith('plugin:') && !activePluginForTab) {
      setSettingsOpen(true, 'plugins')
    }
  }, [settingsTab, activePluginForTab, setSettingsOpen])

  const handleCheckUpdate = async () => {
    if (updateState.status === 'checking' || updateState.status === 'downloading') return
    const api = getDesktopAPI()
    if (!api) {
      pushToast('当前为浏览器预览模式，不支持自动更新', 'info')
      return
    }
    setUpdateState((prev) => ({
      ...prev,
      status: 'checking',
      message: '正在连接 GitHub Releases 检查更新…'
    }))
    try {
      const next = await api.app.checkForUpdates()
      setUpdateState(next)
      if (next.status === 'not-available') {
        pushToast(`当前已是最新版本（v${next.currentVersion}）`, 'success')
      } else if (next.status === 'available' && next.latestVersion) {
        pushToast(`发现新版本 v${next.latestVersion}，点击即可下载安装`, 'info')
      } else if (next.status === 'error') {
        pushToast(next.message || '检查更新失败', 'error')
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '检查更新失败'
      setUpdateState((prev) => ({ ...prev, status: 'error', message: msg }))
      pushToast(msg, 'error')
    }
  }

  const handleDownloadUpdate = async () => {
    const api = getDesktopAPI()
    if (!api) return
    try {
      await api.app.downloadUpdate()
    } catch (err) {
      const msg = err instanceof Error ? err.message : '下载更新失败'
      setUpdateState((prev) => ({ ...prev, status: 'error', message: msg }))
      pushToast(msg, 'error')
    }
  }

  const handleInstallUpdate = async () => {
    const api = getDesktopAPI()
    if (!api) return
    await api.app.quitAndInstallUpdate()
  }

  useEffect(() => {
    if (!settingsOpen) {
      setConfirmDeletePluginId(null)
    }
  }, [settingsOpen, settingsTab])

  useEffect(() => {
    if (!settingsOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSettingsOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [settingsOpen, setSettingsOpen])

  if (!settingsOpen) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="应用设置"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setSettingsOpen(false)
      }}
    >
      <div
        className="flex h-[600px] max-h-[88vh] w-full max-w-3xl overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] animate-fade-in-up"
        style={{ boxShadow: 'var(--shadow-lg)' }}
      >
        {/* Left Navigation */}
        <nav className="flex w-48 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-3">
          <div className="px-2.5 pb-3 pt-1 text-xs font-semibold text-[var(--text-primary)]">
            Pi Desktop 设置
          </div>
          <div className="space-y-1">
            {navTabs.map((t) => {
              const Icon = t.icon
              const active = settingsTab === t.id
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSettingsOpen(true, t.id)}
                  className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors ${
                    active
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{t.label}</span>
                  {t.id === 'about' && hasUpdate && (
                    <span
                      aria-label="发现新版本"
                      className="ml-auto h-2 w-2 shrink-0 rounded-full bg-red-500"
                    />
                  )}
                </button>
              )
            })}
          </div>
        </nav>

        {/* Right Content */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-5">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              {navTabs.find((t) => t.id === settingsTab)?.label}
            </h2>
            <button
              type="button"
              onClick={() => setSettingsOpen(false)}
              aria-label="关闭设置"
              className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {settingsTab === 'models' ? (
            <div className="min-h-0 flex-1 overflow-hidden">
              <ModelProvidersPanel />
            </div>
          ) : settingsTab === 'instructions' ? (
            <div className="min-h-0 flex-1 overflow-hidden">
              <GlobalInstructionsPanel />
            </div>
          ) : settingsTab === 'archived' ? (
            <div className="min-h-0 flex-1 overflow-hidden">
              <ArchivedSessionsPanel />
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto p-5">
              {settingsTab === 'general' && (
              <div className="space-y-6">
                {/* Theme */}
                <div>
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    外观主题
                  </div>
                  <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                    切换深色、浅色或跟随操作系统外观（瞬时生效）。
                  </p>
                  <div className="mt-2.5 grid grid-cols-3 gap-2">
                    {(
                      [
                        { id: 'light', label: '浅色 Light', icon: Sun },
                        { id: 'dark', label: '深色 Dark', icon: Moon },
                        { id: 'system', label: '跟随系统', icon: Monitor }
                      ] as Array<{ id: AppTheme; label: string; icon: typeof Sun }>
                    ).map((opt) => {
                      const Icon = opt.icon
                      const selected = settings.theme === opt.id
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => updateSettings({ theme: opt.id })}
                          className={`flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-xs font-medium transition-colors ${
                            selected
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]/60 text-[var(--text-primary)] hover:border-[var(--border-strong)]'
                          }`}
                        >
                          <Icon className="h-3.5 w-3.5" />
                          <span>{opt.label}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>

                {/* Font Size */}
                <div className="flex items-center justify-between gap-4 border-t border-[var(--border-subtle)] pt-5">
                  <div>
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                      对话正文宇号
                    </div>
                    <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      调整消息流与 Markdown 阅读字号
                    </div>
                  </div>
                  <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-xs">
                    {(['sm', 'md', 'lg'] as const).map((sz) => (
                      <button
                        key={sz}
                        type="button"
                        onClick={() => updateSettings({ fontSize: sz })}
                        className={`rounded-md px-3 py-1 font-medium transition-colors ${
                          settings.fontSize === sz
                            ? 'bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-xs'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {sz === 'sm' ? '小' : sz === 'md' ? '标准' : '大'}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Send Shortcut */}
                <div className="flex items-center justify-between gap-4 border-t border-[var(--border-subtle)] pt-5">
                  <div>
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                      发送快捷键
                    </div>
                    <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      配置主输入框提交消息的按键习惯
                    </div>
                  </div>
                  <CustomSelect
                    ariaLabel="发送快捷键"
                    value={settings.sendShortcut}
                    options={SEND_SHORTCUT_OPTIONS}
                    onChange={(sendShortcut) => updateSettings({ sendShortcut })}
                  />
                </div>

                {/* Notification Sound */}
                <div className="flex items-center justify-between gap-4 border-t border-[var(--border-subtle)] pt-5">
                  <div>
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                      消息提示音
                    </div>
                    <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      后台会话回复完成、等待确认或 Bot 推送提醒时播放柔和提示音（不与系统通知音叠加）
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => playNotificationSound({ force: true })}
                      aria-label="试听消息提示音"
                      className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                    >
                      <Volume2 className="h-3.5 w-3.5" />
                      <span>试听</span>
                    </button>
                    <label className="relative inline-flex cursor-pointer items-center">
                      <input
                        type="checkbox"
                        checked={settings.notificationSoundEnabled !== false}
                        onChange={(e) =>
                          updateSettings({
                            notificationSoundEnabled: e.target.checked
                          })
                        }
                        aria-label="消息提示音"
                        className="peer sr-only"
                      />
                      <div className="h-5 w-9 rounded-full bg-[var(--border-strong)] transition-colors peer-checked:bg-[var(--accent)] after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-[var(--bg-canvas)] after:transition-transform peer-checked:after:translate-x-4" />
                    </label>
                  </div>
                </div>

                {/* Default Streaming Message Send Mode */}
                <div className="flex items-center justify-between gap-4 border-t border-[var(--border-subtle)] pt-5">
                  <div>
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                      默认消息发送模式
                    </div>
                    <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      引导为直接插话，排队为等模型最终回复后再发送（当前 Enter{' '}
                      {settings.defaultMessageSendMode === 'follow_up' ? '排队' : '引导'}
                      ，Ctrl+Enter{' '}
                      {settings.defaultMessageSendMode === 'follow_up' ? '引导' : '排队'}）
                    </div>
                  </div>
                  <div className="inline-flex shrink-0 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-xs">
                    {MESSAGE_SEND_MODE_OPTIONS.map((opt) => {
                      const selected =
                        (settings.defaultMessageSendMode ?? 'steer') === opt.id
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          title={opt.tooltip}
                          onClick={() =>
                            updateSettings({ defaultMessageSendMode: opt.id })
                          }
                          className={`rounded-md px-3 py-1 font-medium transition-colors ${
                            selected
                              ? 'bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-xs'
                              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      )
                    })}
                  </div>
                </div>

                {/* Default Model */}
                <div className="flex items-center justify-between gap-4 border-t border-[var(--border-subtle)] pt-5">
                  <div>
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                      默认模型
                    </div>
                    <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      新建会话时自动应用的默认对话模型
                    </div>
                  </div>
                  <CustomSelect
                    ariaLabel="默认模型"
                    value={selectedDefaultModelValue}
                    options={defaultModelOptions}
                    onChange={handleSelectDefaultModel}
                    disabled={defaultModelOptions.length === 0}
                    placeholder="暂无可用模型"
                    className="min-w-[160px] max-w-[240px]"
                    menuMinWidth={220}
                  />
                </div>

                {/* Default Thinking Level */}
                <div className="flex items-center justify-between gap-4 border-t border-[var(--border-subtle)] pt-5">
                  <div>
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                      新会话默认 Thinking 深度
                    </div>
                    <div className="mt-0.5 text-xs text-[var(--text-secondary)]">
                      新建会话时自动应用的推理思考等级
                    </div>
                  </div>
                  <CustomSelect
                    ariaLabel="新会话默认 Thinking 深度"
                    value={settings.defaultThinkingLevel}
                    options={THINKING_LEVEL_OPTIONS}
                    onChange={(defaultThinkingLevel) =>
                      updateSettings({ defaultThinkingLevel })
                    }
                    className="min-w-[112px]"
                  />
                </div>
              </div>
            )}

            {settingsTab === 'plugins' && (
              <div className="space-y-3">
                {(() => {
                  const deletedSet = new Set(settings.deletedPlugins ?? [])
                  const visiblePlugins = ALL_PLUGINS.filter(
                    (p) => !deletedSet.has(p.manifest.id)
                  )

                  if (visiblePlugins.length === 0) {
                    return (
                      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 px-6 py-10 text-center">
                        <div className="text-xs font-medium text-[var(--text-primary)]">
                          暂无已安装的插件
                        </div>
                        <p className="mt-1 text-[11.5px] text-[var(--text-secondary)]">
                          后续可将自定义插件配置放入项目根目录 plugins/ 文件夹中加载。
                        </p>
                      </div>
                    )
                  }

                  return visiblePlugins.map((plugin) => {
                    const enabled =
                      settings.enabledPlugins[plugin.manifest.id] ??
                      plugin.manifest.defaultEnabled ??
                      false
                    const isConfirmingDelete =
                      confirmDeletePluginId === plugin.manifest.id

                    return (
                      <div
                        key={plugin.manifest.id}
                        className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/60 p-4"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-xs font-semibold text-[var(--text-primary)]">
                                {plugin.manifest.name}
                              </span>
                              <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                                v{plugin.manifest.version}
                              </span>
                              <span className="rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)] border border-[var(--border-subtle)]">
                                {plugin.manifest.id}
                              </span>
                            </div>
                            <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                              {plugin.manifest.description}
                            </p>
                          </div>

                          <div className="flex shrink-0 flex-col items-end gap-2">
                            <label className="relative inline-flex cursor-pointer items-center">
                              <input
                                type="checkbox"
                                checked={enabled}
                                onChange={(e) =>
                                  togglePlugin(plugin.manifest.id, e.target.checked)
                                }
                                aria-label={`启用或停用插件 ${plugin.manifest.name}`}
                                className="peer sr-only"
                              />
                              <div className="h-5 w-9 rounded-full bg-[var(--border-strong)] transition-colors peer-checked:bg-[var(--accent)] after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-[var(--bg-canvas)] after:transition-transform peer-checked:after:translate-x-4" />
                            </label>

                            {isConfirmingDelete ? (
                              <div className="flex items-center gap-1 animate-fade-in-up">
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeletePluginId(null)}
                                  className="h-6 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[10.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                >
                                  取消
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    deletePlugin(plugin.manifest.id, plugin.manifest.name)
                                    setConfirmDeletePluginId(null)
                                  }}
                                  className="h-6 rounded-md bg-[var(--accent)] px-2 text-[10.5px] font-medium text-[var(--accent-foreground)] hover:opacity-90"
                                >
                                  确认删除
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeletePluginId(plugin.manifest.id)}
                                aria-label={`删除插件 ${plugin.manifest.name}`}
                                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
                              >
                                <Trash2 className="h-3 w-3" />
                                <span>删除</span>
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    )
                  })
                })()}
              </div>
            )}

            {activePluginForTab?.settingsTab && (() => {
              const PluginSettingsComp = activePluginForTab.settingsTab
              return (
                <PluginSettingsComp
                  ctx={createPluginContext(activePluginForTab.manifest.id)}
                />
              )
            })()}

            {settingsTab === 'about' && (
              <div className="space-y-5">
                {/* App Version & Update Card */}
                <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/60 p-5">
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3.5">
                      <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)]">
                        <PiLogo className="h-6 w-6" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-semibold text-[var(--text-primary)]">
                            Pi Desktop
                          </span>
                          <span className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]">
                            v{runtimeInfo.appVersion}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-[var(--text-secondary)]">
                          基于 Pi Coding Agent 构建的桌面端 AI 编码工作台
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={
                        updateState.status === 'checking' ||
                        updateState.status === 'downloading'
                      }
                      onClick={() => void handleCheckUpdate()}
                      className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 text-xs font-medium text-[var(--accent-foreground)] transition-opacity hover:opacity-90 disabled:opacity-60"
                    >
                      {updateState.status === 'checking' ||
                      updateState.status === 'downloading' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {updateState.status === 'checking'
                          ? '正在检查...'
                          : updateState.status === 'downloading'
                            ? '正在下载...'
                            : '检查更新'}
                      </span>
                    </button>
                  </div>

                  {updateState.status === 'not-available' && (
                    <div className="mt-4 flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs animate-fade-in-up">
                      <div className="flex items-center gap-2 text-[var(--status-success)]">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        <span>
                          {updateState.message ||
                            `当前已是最新版本（v${runtimeInfo.appVersion}）`}
                        </span>
                      </div>
                      {updateState.checkedAt && (
                        <span className="font-mono text-[11px] text-[var(--text-muted)]">
                          {updateState.checkedAt}
                        </span>
                      )}
                    </div>
                  )}

                  {updateState.status === 'available' && (
                    <div className="mt-4 space-y-2.5 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)]/50 p-3 text-xs animate-fade-in-up">
                      <div className="flex items-center justify-between gap-2">
                        <div className="font-semibold text-[var(--text-primary)]">
                          发现新版本 v{updateState.latestVersion}
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleDownloadUpdate()}
                          className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 text-[11.5px] font-medium text-[var(--accent-foreground)] hover:opacity-90"
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span>立即下载更新</span>
                        </button>
                      </div>
                      {updateState.releaseNotes && (
                        <p className="whitespace-pre-wrap text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                          {updateState.releaseNotes}
                        </p>
                      )}
                    </div>
                  )}

                  {updateState.status === 'downloading' && (
                    <div className="mt-4 space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-xs animate-fade-in-up">
                      <div className="flex items-center justify-between text-[11.5px]">
                        <span className="text-[var(--text-primary)]">
                          正在下载 v{updateState.latestVersion ?? '新版本'}…
                        </span>
                        <span className="font-mono text-[var(--accent)]">
                          {Math.round(updateState.progress?.percent ?? 0)}%
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-surface)]">
                        <div
                          className="h-full rounded-full bg-[var(--accent)] transition-all duration-200"
                          style={{
                            width: `${Math.max(2, Math.min(100, updateState.progress?.percent ?? 0))}%`
                          }}
                        />
                      </div>
                      {updateState.progress && updateState.progress.total > 0 && (
                        <div className="flex items-center justify-between font-mono text-[10.5px] text-[var(--text-muted)]">
                          <span>
                            {(updateState.progress.transferred / 1024 / 1024).toFixed(1)} MB /{' '}
                            {(updateState.progress.total / 1024 / 1024).toFixed(1)} MB
                          </span>
                          {updateState.progress.bytesPerSecond > 0 && (
                            <span>
                              {(updateState.progress.bytesPerSecond / 1024 / 1024).toFixed(2)} MB/s
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {updateState.status === 'downloaded' && (
                    <div className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-[var(--status-success)]/35 bg-[var(--status-success)]/10 p-3 text-xs animate-fade-in-up">
                      <div className="flex items-center gap-2 text-[var(--status-success)]">
                        <CheckCircle2 className="h-4 w-4 shrink-0" />
                        <span className="font-medium">
                          v{updateState.latestVersion} 已下载完成，重启即可自动覆盖更新
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleInstallUpdate()}
                        className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 text-[11.5px] font-medium text-[var(--accent-foreground)] hover:opacity-90"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>重启并安装</span>
                      </button>
                    </div>
                  )}

                  {(updateState.status === 'error' ||
                    updateState.status === 'unsupported') && (
                    <div
                      className={`mt-4 flex items-start gap-2 rounded-lg border px-3 py-2 text-xs animate-fade-in-up ${
                        updateState.status === 'error'
                          ? 'border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] text-[var(--status-danger)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]'
                      }`}
                    >
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span className="break-words">{updateState.message}</span>
                    </div>
                  )}

                  <div className="mt-3 flex items-center justify-between border-t border-[var(--border-subtle)] pt-3 text-[11px] text-[var(--text-muted)]">
                    <span>更新通道：GitHub Releases (qing-2114/Pi-Desktop)</span>
                    <button
                      type="button"
                      onClick={() => {
                        const url = 'https://github.com/qing-2114/Pi-Desktop/releases'
                        const api = getDesktopAPI()
                        if (api) {
                          void api.workspace.openExternal(url)
                        } else {
                          window.open(url, '_blank', 'noopener,noreferrer')
                        }
                      }}
                      className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline"
                    >
                      <span>查看发布页</span>
                      <ExternalLink className="h-3 w-3" />
                    </button>
                  </div>
                </section>

                {/* Runtime & Environment Info */}
                <section className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                  <div className="divide-y divide-[var(--border-subtle)] text-xs">
                    <div className="flex items-center justify-between px-4 py-3">
                      <span className="text-[var(--text-secondary)]">当前 APP 版本</span>
                      <span className="font-mono font-medium text-[var(--text-primary)]">
                        v{runtimeInfo.appVersion}
                      </span>
                    </div>
                    <div className="flex items-center justify-between px-4 py-3">
                      <span className="text-[var(--text-secondary)]">运行模式</span>
                      <span className="font-mono text-[var(--text-primary)]">
                        {runtimeInfo.mode === 'mock'
                          ? 'Mock Browser Preview'
                          : 'Electron + UtilityProcess'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between px-4 py-3">
                      <span className="text-[var(--text-secondary)]">Pi SDK 目标版本</span>
                      <span className="font-mono text-[var(--text-primary)]">
                        {runtimeInfo.piSdkVersion ?? '-'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-4 px-4 py-3">
                      <span className="shrink-0 text-[var(--text-secondary)]">本地隔离目录</span>
                      <span className="truncate font-mono text-[var(--text-primary)]">
                        {runtimeInfo.piConfigDir ?? './models · ./plugins · ./sessions · ./skills'}
                      </span>
                    </div>
                  </div>
                </section>
              </div>
            )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
