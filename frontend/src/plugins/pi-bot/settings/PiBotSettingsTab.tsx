import { useEffect, useMemo, useState } from 'react'
import { Bell, Bot, Brain, Cpu, Moon, RefreshCw, Save, ShieldCheck, Sparkles, Webhook } from 'lucide-react'
import type { ThinkingLevel } from '@/types/models'
import type { BotModelRef } from '@shared/pi-bot-types'
import type { RendererPluginContext } from '@/types/plugin'
import { useAppStore } from '@/stores/app-store'
import { CustomSelect, type SelectOption } from '@/components/common/CustomSelect'
import { usePiBotStore } from '../pi-bot-store'

const FOLLOW_APP_DEFAULT = '__app_default__'

const THINKING_OPTIONS: Array<SelectOption<ThinkingLevel>> = [
  { value: 'off', label: 'Off（关闭思考）' },
  { value: 'minimal', label: 'Minimal' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium（推荐）' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'X-High' },
  { value: 'max', label: 'Max' }
]

export function PiBotSettingsTab(_props: { ctx: RendererPluginContext }) {
  const snapshot = usePiBotStore((s) => s.snapshot)
  const loaded = usePiBotStore((s) => s.loaded)
  const fetchSnapshot = usePiBotStore((s) => s.fetchSnapshot)
  const updateConfig = usePiBotStore((s) => s.updateConfig)
  const applyDefaultsToAllBots = usePiBotStore((s) => s.applyDefaultsToAllBots)
  const updateSharedUserProfile = usePiBotStore((s) => s.updateSharedUserProfile)

  const models = useAppStore((s) => s.models)
  const [profileDraft, setProfileDraft] = useState('')
  const [savingProfile, setSavingProfile] = useState(false)
  const [syncingBots, setSyncingBots] = useState(false)

  useEffect(() => {
    if (!loaded) void fetchSnapshot()
  }, [loaded, fetchSnapshot])

  useEffect(() => {
    setProfileDraft(snapshot.sharedUserProfile)
  }, [snapshot.sharedUserProfile])

  const cfg = snapshot.config

  const modelOptions = useMemo<Array<SelectOption<string>>>(() => {
    return [
      { value: FOLLOW_APP_DEFAULT, label: '跟随应用默认模型' },
      ...models.map((m) => ({
        value: `${m.providerId ?? m.provider}::${m.id}`,
        label: m.name || m.id,
        meta: m.provider
      }))
    ]
  }, [models])

  const selectedDefaultBotModelValue = cfg.defaultBotModel
    ? `${cfg.defaultBotModel.provider}::${cfg.defaultBotModel.modelId}`
    : FOLLOW_APP_DEFAULT

  const handleDefaultBotModelChange = (val: string) => {
    if (val === FOLLOW_APP_DEFAULT) {
      void updateConfig({ defaultBotModel: null })
      return
    }
    const picked = models.find(
      (m) => `${m.providerId ?? m.provider}::${m.id}` === val
    )
    if (!picked) return
    const ref: BotModelRef = {
      provider: picked.providerId ?? picked.provider,
      modelId: picked.id,
      label: picked.name || picked.id
    }
    void updateConfig({ defaultBotModel: ref })
  }

  const selectedRouterValue = cfg.routerModel
    ? `${cfg.routerModel.provider}::${cfg.routerModel.modelId}`
    : FOLLOW_APP_DEFAULT

  const handleRouterModelChange = (val: string) => {
    if (val === FOLLOW_APP_DEFAULT) {
      void updateConfig({ routerModel: null })
      return
    }
    const picked = models.find(
      (m) => `${m.providerId ?? m.provider}::${m.id}` === val
    )
    if (!picked) return
    const ref: BotModelRef = {
      provider: picked.providerId ?? picked.provider,
      modelId: picked.id,
      label: picked.name || picked.id
    }
    void updateConfig({ routerModel: ref })
  }

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 p-4">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-400">
            <Bot className="h-5 w-5" />
          </div>
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              Pi-Bot 智能体团队设置
            </h3>
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
              所有 Bot 人设、四层记忆、笔记与聊天记录均物理隔离存储在{' '}
              <code className="rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[11px]">
                plugins/pi-bot/
              </code>
              ，绝不被常规编程工作区主会话读取或注入。
            </p>
          </div>
        </div>
      </div>

      {/* Model, Thinking & Runtime Lifecycle */}
      <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
            <Cpu className="h-4 w-4 text-sky-400" />
            <span>默认模型、思考强度与底层会话轮转</span>
          </div>
          {snapshot.bots.length > 0 && (
            <button
              type="button"
              disabled={syncingBots}
              onClick={async () => {
                setSyncingBots(true)
                try {
                  await applyDefaultsToAllBots()
                } finally {
                  setSyncingBots(false)
                }
              }}
              title="清除所有 Bot 的单独覆盖配置，使其统一跟随此处的 Bot 默认模型与思考强度"
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${syncingBots ? 'animate-spin' : ''}`} />
              <span>应用到全部 Bot</span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 items-stretch gap-3 sm:grid-cols-2">
          <div className="flex min-w-0 flex-col justify-between">
            <label className="mb-1 block text-xs text-[var(--text-secondary)]">
              Bot 默认模型（单聊 / 群聊 / 例程）
            </label>
            <CustomSelect
              value={selectedDefaultBotModelValue}
              options={modelOptions}
              onChange={handleDefaultBotModelChange}
              className="h-8 w-full"
            />
          </div>

          <div className="flex min-w-0 flex-col justify-between">
            <label className="mb-1 block text-xs text-[var(--text-secondary)]">
              Bot 默认思考强度（Thinking Level）
            </label>
            <CustomSelect
              value={cfg.defaultBotThinkingLevel ?? 'medium'}
              options={THINKING_OPTIONS}
              onChange={(val) =>
                void updateConfig({ defaultBotThinkingLevel: val })
              }
              className="h-8 w-full"
            />
          </div>
        </div>
        <p className="text-[11px] text-[var(--text-muted)]">
          新建 Bot 及未单独指定模型或思考强度的 Bot 将自动继承此默认配置；若已有 Bot 曾单独设置过思考强度，可点击右上角「应用到全部 Bot」一键同步。
        </p>

        <div className="grid grid-cols-1 items-stretch gap-3 border-t border-[var(--border-subtle)] pt-3 sm:grid-cols-2">
          <div className="flex min-w-0 flex-col justify-between">
            <label className="mb-1 block text-xs text-[var(--text-secondary)]">
              群聊路由 / 记忆提炼模型（建议选轻量快模型）
            </label>
            <CustomSelect
              value={selectedRouterValue}
              options={modelOptions}
              onChange={handleRouterModelChange}
              className="h-8 w-full"
            />
          </div>

          <div className="grid min-w-0 grid-cols-2 grid-rows-1 items-stretch gap-2">
            <div className="flex min-w-0 flex-col justify-between">
              <label className="mb-1 block text-xs text-[var(--text-secondary)]">
                Fold 自动轮转阈值 (%)
              </label>
              <input
                type="number"
                min={40}
                max={95}
                value={Math.round(cfg.foldThresholdRatio * 100)}
                onChange={(e) => {
                  const pct = Math.min(95, Math.max(40, Number(e.target.value) || 75))
                  void updateConfig({ foldThresholdRatio: pct / 100 })
                }}
                className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
              />
            </div>
            <div className="flex min-w-0 flex-col justify-between">
              <label className="mb-1 block text-xs text-[var(--text-secondary)]">
                空闲回收超时 (分钟)
              </label>
              <input
                type="number"
                min={1}
                max={60}
                value={cfg.idleDisposeMinutes}
                onChange={(e) =>
                  void updateConfig({
                    idleDisposeMinutes: Math.min(
                      60,
                      Math.max(1, Number(e.target.value) || 5)
                    )
                  })
                }
                className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
              />
            </div>
          </div>
        </div>
      </div>

      {/* Automatic Memory Extraction & Sleep-Time Consolidation */}
      <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
        <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
          <Brain className="h-4 w-4 text-emerald-400" />
          <span>长期记忆自动提炼与定期整理</span>
        </div>

        <div className="space-y-2.5 text-xs">
          <label className="flex cursor-pointer items-center justify-between">
            <div>
              <div className="font-medium text-[var(--text-primary)]">
                单聊后台增量提炼（带冲突对账）
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                日常单聊结束后自动防抖批处理提炼长期事实，遇到偏好或结论变更自动原地更新旧记忆
              </div>
            </div>
            <input
              type="checkbox"
              checked={cfg.autoExtractDmMemory ?? true}
              onChange={(e) =>
                void updateConfig({ autoExtractDmMemory: e.target.checked })
              }
              className="h-4 w-4 accent-indigo-500"
            />
          </label>

          <label className="flex cursor-pointer items-center justify-between border-t border-[var(--border-subtle)] pt-2.5">
            <div>
              <div className="font-medium text-[var(--text-primary)]">
                群聊按角色自动沉淀个人记忆
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                群聊讨论结束后，仅针对参与发言的 Bot 提炼与其职责相关的个人记忆，不互相污染
              </div>
            </div>
            <input
              type="checkbox"
              checked={cfg.autoExtractGroupMemory ?? true}
              onChange={(e) =>
                void updateConfig({ autoExtractGroupMemory: e.target.checked })
              }
              className="h-4 w-4 accent-indigo-500"
            />
          </label>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-2.5">
            <label className="flex flex-1 cursor-pointer items-center justify-between gap-3">
              <div>
                <div className="font-medium text-[var(--text-primary)]">
                  空闲期自动反思与整理（合并重复 / 清理冲突）
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  Bot 空闲时由模型合并语义重复项、按时间解决新旧冲突并清理过时噪音（置顶记忆受保护）
                </div>
              </div>
              <input
                type="checkbox"
                checked={cfg.autoConsolidateMemory ?? true}
                onChange={(e) =>
                  void updateConfig({ autoConsolidateMemory: e.target.checked })
                }
                className="h-4 w-4 accent-indigo-500"
              />
            </label>

            {(cfg.autoConsolidateMemory ?? true) && (
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-[var(--text-muted)]">整理周期 (小时)</span>
                <input
                  type="number"
                  min={1}
                  max={168}
                  value={cfg.memoryConsolidationIntervalHours ?? 12}
                  onChange={(e) =>
                    void updateConfig({
                      memoryConsolidationIntervalHours: Math.min(
                        168,
                        Math.max(1, Number(e.target.value) || 12)
                      )
                    })
                  }
                  className="w-20 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-primary)]"
                />
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Muse Proactive Defaults */}
      <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
        <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
          <Sparkles className="h-4 w-4 text-violet-400" />
          <span>Muse 主动发现默认防打扰门控</span>
        </div>

        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className="mb-1 block text-xs text-[var(--text-secondary)]">
              最低价值评分 (1-10)
            </label>
            <input
              type="number"
              min={1}
              max={10}
              value={cfg.defaultProactiveMinScore}
              onChange={(e) =>
                void updateConfig({
                  defaultProactiveMinScore: Math.min(
                    10,
                    Math.max(1, Number(e.target.value) || 7)
                  )
                })
              }
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-[var(--text-secondary)]">
              冷却时间 (分钟)
            </label>
            <input
              type="number"
              min={5}
              max={1440}
              value={cfg.defaultProactiveCooldownMinutes}
              onChange={(e) =>
                void updateConfig({
                  defaultProactiveCooldownMinutes: Math.max(
                    5,
                    Number(e.target.value) || 120
                  )
                })
              }
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-[var(--text-secondary)]">
              单 Bot 每日配额
            </label>
            <input
              type="number"
              min={1}
              max={20}
              value={cfg.defaultProactiveDailyCap}
              onChange={(e) =>
                void updateConfig({
                  defaultProactiveDailyCap: Math.min(
                    20,
                    Math.max(1, Number(e.target.value) || 4)
                  )
                })
              }
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs"
            />
          </div>
        </div>
      </div>

      {/* Notifications & Quiet Hours & Feishu Slacking Integration */}
      <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
        <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
          <Bell className="h-4 w-4 text-amber-400" />
          <span>通知通道、勿扰时段与飞书摸鱼联动</span>
        </div>

        <div className="space-y-2.5 text-xs">
          <label className="flex cursor-pointer items-center justify-between">
            <div>
              <div className="font-medium text-[var(--text-primary)]">
                Electron 原生桌面系统通知
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                点击系统通知直接唤起窗口并定位到对应 Bot 会话
              </div>
            </div>
            <input
              type="checkbox"
              checked={cfg.enableDesktopNotifications}
              onChange={(e) =>
                void updateConfig({ enableDesktopNotifications: e.target.checked })
              }
              className="h-4 w-4 accent-indigo-500"
            />
          </label>

          <label className="flex cursor-pointer items-center justify-between border-t border-[var(--border-subtle)] pt-2.5">
            <div>
              <div className="font-medium text-[var(--text-primary)]">
                与 pi-im 飞书插件摸鱼联动
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                当侧边栏处于「摸鱼」模式时，自动将 Bot 主动发现、定时汇报以飞书卡片推送
              </div>
            </div>
            <input
              type="checkbox"
              checked={cfg.enableFeishuForwardOnSlacking}
              onChange={(e) =>
                void updateConfig({
                  enableFeishuForwardOnSlacking: e.target.checked
                })
              }
              className="h-4 w-4 accent-indigo-500"
            />
          </label>

          {/* Quiet Hours */}
          <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2.5">
            <label className="flex cursor-pointer items-center justify-between">
              <div className="flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                <Moon className="h-3.5 w-3.5 text-indigo-400" />
                <span>勿扰时段（静默写入消息流，不弹窗不推飞书）</span>
              </div>
              <input
                type="checkbox"
                checked={cfg.quietHours.enabled}
                onChange={(e) =>
                  void updateConfig({
                    quietHours: { ...cfg.quietHours, enabled: e.target.checked }
                  })
                }
                className="h-4 w-4 accent-indigo-500"
              />
            </label>

            {cfg.quietHours.enabled && (
              <div className="flex flex-wrap items-center gap-3 pl-5">
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] text-[var(--text-muted)]">开始</span>
                  <input
                    type="time"
                    value={cfg.quietHours.start}
                    onChange={(e) =>
                      void updateConfig({
                        quietHours: { ...cfg.quietHours, start: e.target.value }
                      })
                    }
                    className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs"
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] text-[var(--text-muted)]">结束</span>
                  <input
                    type="time"
                    value={cfg.quietHours.end}
                    onChange={(e) =>
                      void updateConfig({
                        quietHours: { ...cfg.quietHours, end: e.target.value }
                      })
                    }
                    className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs"
                  />
                </div>
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                  <input
                    type="checkbox"
                    checked={cfg.quietHours.allowHighUrgencyBypass}
                    onChange={(e) =>
                      void updateConfig({
                        quietHours: {
                          ...cfg.quietHours,
                          allowHighUrgencyBypass: e.target.checked
                        }
                      })
                    }
                    className="accent-indigo-500"
                  />
                  紧急通知（high）穿透勿扰
                </label>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Local Webhook Server Settings */}
      <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
            <Webhook className="h-4 w-4 text-rose-400" />
            <span>事件驱动 · 本地 Webhook 接收服务</span>
          </div>
          <span
            className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
              snapshot.webhookServer?.running
                ? 'bg-emerald-500/15 text-emerald-400'
                : 'bg-[var(--bg-surface)] text-[var(--text-muted)]'
            }`}
          >
            {snapshot.webhookServer?.running
              ? `运行中 · ${snapshot.webhookServer.baseUrl}`
              : snapshot.webhookServer?.error
                ? '启动异常'
                : '按需待机'}
          </span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
          <label className="flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={cfg.webhookServerEnabled ?? true}
              onChange={(e) =>
                void updateConfig({ webhookServerEnabled: e.target.checked })
              }
              className="h-4 w-4 accent-indigo-500"
            />
            <span className="text-[var(--text-primary)]">
              启用本地 Webhook 回调服务（仅监听 127.0.0.1，有启用的 Webhook 触发器时自动拉起）
            </span>
          </label>
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-[var(--text-muted)]">监听端口</span>
            <input
              type="number"
              min={1024}
              max={65535}
              value={cfg.webhookServerPort ?? 19820}
              onChange={(e) =>
                void updateConfig({
                  webhookServerPort: Math.min(
                    65535,
                    Math.max(1024, Number(e.target.value) || 19820)
                  )
                })
              }
              className="w-24 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-xs"
            />
          </div>
        </div>
        {snapshot.webhookServer?.error && (
          <div className="rounded-lg bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-400">
            {snapshot.webhookServer.error}
          </div>
        )}
      </div>

      {/* Pi-Bot Exclusive Shared User Profile */}
      <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            <span>Pi-Bot 专属用户画像（shared/user-profile.md）</span>
          </div>
          <button
            type="button"
            disabled={savingProfile}
            onClick={async () => {
              setSavingProfile(true)
              try {
                await updateSharedUserProfile(profileDraft)
              } finally {
                setSavingProfile(false)
              }
            }}
            className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1 text-xs font-medium text-[var(--accent-foreground)] disabled:opacity-40"
          >
            <Save className="h-3.5 w-3.5" />
            保存画像
          </button>
        </div>
        <p className="text-[11px] text-[var(--text-muted)]">
          仅在 Pi-Bot 内部各 Bot 间共享（例如你的作息、语言偏好、关注领域），绝不注入常规编程工作区。
        </p>
        <textarea
          rows={4}
          value={profileDraft}
          onChange={(e) => setProfileDraft(e.target.value)}
          placeholder="例如：偏好简洁中文回复；关注 AI Agent 与前端工程；工作日 9:30 看晨报…"
          className="w-full resize-y rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 p-2.5 text-xs leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
        />
      </div>
    </div>
  )
}
