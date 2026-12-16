import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AtSign,
  Bot,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  Edit3,
  Hash,
  Layers,
  Loader2,
  PanelRight,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Trash2,
  Wrench
} from 'lucide-react'
import type {
  BotHelperThreadData,
  BotProfile,
  BotTimelineMessage
} from '@shared/pi-bot-types'
import { useAppStore } from '@/stores/app-store'
import { isElectronRuntime } from '@/services/desktop-client'
import { MarkdownRenderer } from '@/components/ChatView/MarkdownRenderer'
import { usePiBotStore } from '../pi-bot-store'
import { BotAvatar } from './BotAvatar'

function formatTimeHHMM(ts: number): string {
  return new Date(ts).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit'
  })
}

function formatDuration(ms?: number): string {
  if (!ms || ms <= 0) return ''
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

function HelperThreadCard({
  helper,
  onAbort
}: {
  helper: BotHelperThreadData
  onAbort: (helperId: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const isRunning = helper.status === 'running'
  const isFailed = helper.status === 'failed'
  const isAborted = helper.status === 'aborted'

  const kindLabel =
    helper.kind === 'subtask'
      ? '跨模型子会话'
      : helper.kind === 'routine'
        ? '定时例程'
        : helper.kind === 'proactive'
          ? 'Muse 巡检'
          : '委派子任务'

  const totalTokens = (helper.inputTokens ?? 0) + (helper.outputTokens ?? 0)

  return (
    <div className="my-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          )}

          {isRunning ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-400" />
          ) : (
            <Layers
              className={`h-3.5 w-3.5 shrink-0 ${
                isFailed
                  ? 'text-rose-400'
                  : isAborted
                    ? 'text-amber-400'
                    : 'text-violet-400'
              }`}
            />
          )}

          <span className="rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
            {kindLabel}
          </span>

          <span className="truncate text-xs font-medium text-[var(--text-primary)]">
            {helper.title}
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-2 text-[10.5px] text-[var(--text-muted)]">
          {helper.modelLabel && (
            <span className="hidden items-center gap-1 rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono sm:inline-flex">
              <Cpu className="h-2.5 w-2.5" />
              {helper.modelLabel}
              {helper.thinkingLevel && helper.thinkingLevel !== 'off'
                ? ` · ${helper.thinkingLevel}`
                : ''}
            </span>
          )}
          {helper.durationMs ? (
            <span className="tabular-nums">{formatDuration(helper.durationMs)}</span>
          ) : null}
          {totalTokens > 0 && (
            <span className="hidden tabular-nums md:inline">
              {totalTokens.toLocaleString()} tok
            </span>
          )}
          {isRunning && (
            <button
              type="button"
              onClick={() => onAbort(helper.id)}
              className="inline-flex items-center gap-1 rounded-md bg-rose-500/15 px-2 py-0.5 text-[10.5px] font-medium text-rose-400 hover:bg-rose-500/25"
            >
              <Square className="h-2.5 w-2.5 fill-current" />
              中止
            </button>
          )}
        </div>
      </div>

      {expanded && (
        <div className="space-y-2 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50 px-3 py-2.5 text-xs">
          {helper.promptPreview && (
            <div>
              <div className="mb-0.5 text-[10.5px] font-medium text-[var(--text-muted)]">
                任务指令
              </div>
              <div className="rounded-lg bg-[var(--bg-surface)]/70 px-2.5 py-1.5 text-[11.5px] text-[var(--text-secondary)] whitespace-pre-wrap">
                {helper.promptPreview}
              </div>
            </div>
          )}

          {helper.toolCalls.length > 0 && (
            <div>
              <div className="mb-1 text-[10.5px] font-medium text-[var(--text-muted)]">
                工具调用记录 ({helper.toolCalls.length})
              </div>
              <div className="space-y-1">
                {helper.toolCalls.map((tc, idx) => (
                  <div
                    key={`${tc.toolName}-${idx}`}
                    className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 px-2.5 py-1.5"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="inline-flex items-center gap-1 font-mono font-medium text-[var(--text-primary)]">
                        <Wrench className="h-3 w-3 text-[var(--text-muted)]" />
                        {tc.toolName}
                      </span>
                      <span
                        className={`text-[10px] ${
                          tc.status === 'error'
                            ? 'text-rose-400'
                            : tc.status === 'running'
                              ? 'text-indigo-400'
                              : 'text-emerald-400'
                        }`}
                      >
                        {tc.status}
                      </span>
                    </div>
                    {tc.resultText && (
                      <pre className="mt-1 max-h-28 overflow-auto font-mono text-[10.5px] text-[var(--text-muted)] whitespace-pre-wrap">
                        {tc.resultText.slice(0, 600)}
                      </pre>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {helper.resultSummary && (
            <div>
              <div className="mb-0.5 text-[10.5px] font-medium text-[var(--text-muted)]">
                执行摘要
              </div>
              <div className="rounded-lg bg-[var(--bg-surface)]/60 px-2.5 py-2 text-[12px] text-[var(--text-primary)]">
                <MarkdownRenderer content={helper.resultSummary} />
              </div>
            </div>
          )}

          {helper.errorMessage && (
            <div className="rounded-lg bg-rose-500/10 px-2.5 py-1.5 text-[11.5px] text-rose-400">
              错误：{helper.errorMessage}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function FoldDividerItem({
  msg
}: {
  msg: Extract<BotTimelineMessage, { kind: 'fold_divider' }>
}) {
  const [open, setOpen] = useState(false)
  return (
    <div className="my-4">
      <div className="flex items-center gap-3">
        <div className="h-px flex-1 bg-[var(--border-subtle)]" />
        <button
          type="button"
          onClick={() => msg.handoffSummary && setOpen((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 px-3 py-1 text-[11px] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
        >
          <RotateCcw className="h-3 w-3" />
          <span>{msg.label}</span>
          {typeof msg.extractedMemoriesCount === 'number' &&
            msg.extractedMemoriesCount > 0 && (
              <span className="text-indigo-400">
                · +{msg.extractedMemoriesCount} 记忆
              </span>
            )}
          {msg.handoffSummary &&
            (open ? (
              <ChevronDown className="h-3 w-3" />
            ) : (
              <ChevronRight className="h-3 w-3" />
            ))}
        </button>
        <div className="h-px flex-1 bg-[var(--border-subtle)]" />
      </div>
      {open && msg.handoffSummary && (
        <div className="mx-auto mt-2 max-w-2xl rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/45 px-3.5 py-2.5 text-xs text-[var(--text-secondary)]">
          <div className="mb-1 text-[10.5px] font-semibold text-[var(--text-muted)]">
            轮转交接摘要（已自动载入新上下文）
          </div>
          <MarkdownRenderer content={msg.handoffSummary} />
        </div>
      )}
    </div>
  )
}

function BotMessageBubble({
  msg,
  bot
}: {
  msg: Extract<BotTimelineMessage, { kind: 'bot' }>
  bot?: BotProfile
}) {
  const [showThinking, setShowThinking] = useState(false)

  return (
    <div className="flex items-start gap-2.5">
      <BotAvatar
        spec={bot?.avatar}
        state={msg.isStreaming ? 'working' : 'idle'}
        size={34}
      />
      <div className="min-w-0 flex-1 max-w-[85%]">
        <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[11.5px]">
          <span className="font-semibold text-[var(--text-primary)]">
            {bot?.name ?? msg.botName}
          </span>
          <span className="text-[10.5px] tabular-nums text-[var(--text-muted)]">
            {formatTimeHHMM(msg.createdAt)}
          </span>
          {msg.badge === 'proactive' && (
            <span className="inline-flex items-center gap-0.5 rounded-full bg-violet-500/15 px-2 py-0.5 text-[10px] font-medium text-violet-300">
              <Sparkles className="h-2.5 w-2.5" />
              主动发现
            </span>
          )}
          {msg.badge === 'routine' && (
            <span className="inline-flex items-center gap-0.5 rounded-full bg-sky-500/15 px-2 py-0.5 text-[10px] font-medium text-sky-300">
              <Clock className="h-2.5 w-2.5" />
              定时例程
            </span>
          )}
          {msg.modelLabel && (
            <span className="rounded bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
              {msg.modelLabel}
            </span>
          )}
        </div>

        <div className="rounded-2xl rounded-tl-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 px-3.5 py-2.5">
          {/* Collapsible Thinking */}
          {msg.thinking && msg.thinking.trim() && (
            <div className="mb-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 px-2.5 py-1.5">
              <button
                type="button"
                onClick={() => setShowThinking((v) => !v)}
                className="flex items-center gap-1 text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                {showThinking ? (
                  <ChevronDown className="h-3 w-3" />
                ) : (
                  <ChevronRight className="h-3 w-3" />
                )}
                <span>思考过程</span>
              </button>
              {showThinking && (
                <div className="mt-1.5 max-h-48 overflow-y-auto text-[11.5px] leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap">
                  {msg.thinking}
                </div>
              )}
            </div>
          )}

          {/* Inline Tool Call Pills */}
          {msg.toolCalls && msg.toolCalls.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {msg.toolCalls.map((tc, idx) => (
                <span
                  key={`${tc.toolName}-${idx}`}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[10.5px] ${
                    tc.status === 'running'
                      ? 'border-indigo-400/50 bg-indigo-500/10 text-indigo-300'
                      : tc.status === 'error'
                        ? 'border-rose-400/40 bg-rose-500/10 text-rose-300'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]'
                  }`}
                >
                  {tc.status === 'running' ? (
                    <Loader2 className="h-2.5 w-2.5 animate-spin" />
                  ) : (
                    <Wrench className="h-2.5 w-2.5" />
                  )}
                  {tc.toolName}
                </span>
              ))}
            </div>
          )}

          {/* Main Content */}
          {msg.content ? (
            <MarkdownRenderer content={msg.content} isStreaming={msg.isStreaming} />
          ) : msg.isStreaming ? (
            <div className="flex items-center gap-2 py-0.5 text-xs text-[var(--text-muted)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-400" />
              <span>正在生成回复…</span>
            </div>
          ) : null}

          {msg.error && (
            <div className="mt-2 rounded-lg bg-rose-500/12 px-2.5 py-1.5 text-xs text-rose-400">
              {msg.error}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

export function BotChatPane({
  onEditBot
}: {
  onEditBot: (bot: BotProfile) => void
}) {
  const snapshot = usePiBotStore((s) => s.snapshot)
  const activeChatId = usePiBotStore((s) => s.activeChatId)
  const messagesByChat = usePiBotStore((s) => s.messagesByChat)
  const runningGroups = usePiBotStore((s) => s.runningGroups)
  const drawerOpen = usePiBotStore((s) => s.drawerOpen)
  const setDrawerOpen = usePiBotStore((s) => s.setDrawerOpen)
  const sendDm = usePiBotStore((s) => s.sendDm)
  const abortDm = usePiBotStore((s) => s.abortDm)
  const rotateBotContext = usePiBotStore((s) => s.rotateBotContext)
  const abortHelper = usePiBotStore((s) => s.abortHelper)
  const sendGroupMessage = usePiBotStore((s) => s.sendGroupMessage)
  const abortGroup = usePiBotStore((s) => s.abortGroup)
  const clearChat = usePiBotStore((s) => s.clearChat)

  const sendShortcut = useAppStore((s) => s.settings.sendShortcut)
  const models = useAppStore((s) => s.models)
  const isElectron = isElectronRuntime()

  const [draft, setDraft] = useState('')
  const [mentionMenuOpen, setMentionMenuOpen] = useState(false)
  const [mentionQuery, setMentionQuery] = useState('')
  const [rotating, setRotating] = useState(false)
  const endRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const isGroup = activeChatId.startsWith('group_')
  const activeBotId = !isGroup && activeChatId.startsWith('dm_') ? activeChatId.slice(3) : ''
  const activeGroupId = isGroup ? activeChatId.slice(6) : ''

  const botsMap = useMemo(
    () => new Map(snapshot.bots.map((b) => [b.id, b])),
    [snapshot.bots]
  )
  const activeBot = activeBotId ? botsMap.get(activeBotId) : undefined
  const activeGroup = activeGroupId
    ? snapshot.groups.find((g) => g.id === activeGroupId)
    : undefined

  const groupMembers = useMemo(() => {
    if (!activeGroup) return []
    return activeGroup.memberBotIds
      .map((id) => botsMap.get(id))
      .filter((b): b is BotProfile => Boolean(b))
  }, [activeGroup, botsMap])

  const messages = messagesByChat[activeChatId] ?? []
  const botState = activeBot ? (snapshot.runtimeStates[activeBot.id] ?? 'idle') : 'idle'
  const isBusy = isGroup
    ? Boolean(activeGroup && runningGroups[activeGroup.id])
    : botState === 'thinking' || botState === 'working'

  const contextUsage = activeBot ? snapshot.contextUsageByBot[activeBot.id] : undefined
  const contextPct =
    contextUsage && contextUsage.contextWindow > 0
      ? Math.min(
          100,
          Math.round((contextUsage.contextUsed / contextUsage.contextWindow) * 100)
        )
      : 0

  const resolvedModelName = useMemo(() => {
    if (!activeBot) return ''
    if (activeBot.defaultModel) {
      const m = models.find(
        (x) =>
          x.id === activeBot.defaultModel?.modelId &&
          (x.providerId === activeBot.defaultModel?.provider ||
            x.provider === activeBot.defaultModel?.provider)
      )
      return m?.name || activeBot.defaultModel.label || activeBot.defaultModel.modelId
    }
    return '跟随应用默认'
  }, [activeBot, models])

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [activeChatId, messages.length])

  const filteredMentionBots = useMemo(() => {
    const candidates = isGroup ? groupMembers : []
    const q = mentionQuery.trim().toLowerCase()
    if (!q) return candidates
    return candidates.filter((b) => b.name.toLowerCase().includes(q))
  }, [isGroup, groupMembers, mentionQuery])

  const insertMention = (bot: BotProfile) => {
    const el = textareaRef.current
    if (!el) {
      setDraft((d) => `${d}@${bot.name} `)
      setMentionMenuOpen(false)
      return
    }
    const pos = el.selectionStart ?? draft.length
    const before = draft.slice(0, pos)
    const after = draft.slice(pos)
    const replacedBefore = before.replace(/@[^\s@]*$/, `@${bot.name} `)
    const next =
      replacedBefore === before
        ? `${before}@${bot.name} ${after}`
        : `${replacedBefore}${after}`
    setDraft(next)
    setMentionMenuOpen(false)
    setMentionQuery('')
    requestAnimationFrame(() => el.focus())
  }

  const handleDraftChange = (val: string) => {
    setDraft(val)
    if (isGroup) {
      const m = /@([^\s@]*)$/.exec(val)
      if (m) {
        setMentionQuery(m[1])
        setMentionMenuOpen(true)
      } else {
        setMentionMenuOpen(false)
      }
    }
  }

  const handleSend = async () => {
    const text = draft.trim()
    if (!text) return
    setDraft('')
    setMentionMenuOpen(false)
    if (isGroup && activeGroup) {
      await sendGroupMessage(activeGroup.id, text)
    } else if (activeBot) {
      await sendDm(activeBot.id, text)
    }
  }

  const handleStop = async () => {
    if (isGroup && activeGroup) {
      await abortGroup(activeGroup.id)
    } else if (activeBot) {
      await abortDm(activeBot.id)
    }
  }

  const handleManualRotate = async () => {
    if (!activeBot || rotating || isBusy) return
    setRotating(true)
    try {
      await rotateBotContext(activeBot.id)
    } finally {
      setRotating(false)
    }
  }

  if (!activeBot && !activeGroup) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm text-[var(--text-muted)]">
        <Bot className="h-10 w-10 opacity-40" />
        <p>请从左侧选择一个 Bot 或群聊开始对话</p>
      </div>
    )
  }

  return (
    <section className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* Chat Header — matches TopBar height & Electron window overlay drag region */}
      <div
        className={`app-drag-region flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-4 select-none ${
          isElectron && !drawerOpen ? 'pr-[144px]' : ''
        }`}
      >
        {activeBot ? (
          <div className="flex min-w-0 items-center gap-2.5">
            <BotAvatar
              spec={activeBot.avatar}
              state={botState}
              size={34}
              showStatusDot
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="truncate text-sm font-semibold text-[var(--text-primary)]">
                  {activeBot.name}
                </h2>
                <span className="hidden rounded-md bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)] sm:inline-block">
                  {resolvedModelName} · {activeBot.defaultThinkingLevel}
                </span>
                {contextPct > 0 && (
                  <span
                    title={`上下文占用 ${contextUsage?.contextUsed.toLocaleString()} / ${contextUsage?.contextWindow.toLocaleString()} tokens`}
                    className={`hidden rounded-md px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums md:inline-block ${
                      contextPct >= 65
                        ? 'bg-amber-500/15 text-amber-400'
                        : 'bg-[var(--bg-surface)] text-[var(--text-muted)]'
                    }`}
                  >
                    CTX {contextPct}%
                  </span>
                )}
              </div>
              <p className="truncate text-[11.5px] text-[var(--text-muted)]">
                {activeBot.roleSummary}
              </p>
            </div>
          </div>
        ) : activeGroup ? (
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex -space-x-2">
              {groupMembers.slice(0, 4).map((m) => (
                <BotAvatar
                  key={m.id}
                  spec={m.avatar}
                  state={snapshot.runtimeStates[m.id] ?? 'idle'}
                  size={28}
                  className="ring-2 ring-[var(--bg-canvas)]"
                />
              ))}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Hash className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                <h2 className="truncate text-sm font-semibold text-[var(--text-primary)]">
                  {activeGroup.name}
                </h2>
                <span className="rounded bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-muted)]">
                  {groupMembers.length} 位 Bot · 最多 {activeGroup.maxHops} 轮接力
                </span>
              </div>
              <p className="truncate text-[11.5px] text-[var(--text-muted)]">
                {activeGroup.description || '输入 @ 可精准指定回复 Bot，直接发送由路由器自动分配'}
              </p>
            </div>
          </div>
        ) : null}

        <div className="app-no-drag flex shrink-0 items-center gap-1">
          {activeBot && (
            <>
              <button
                type="button"
                disabled={rotating || isBusy}
                onClick={() => void handleManualRotate()}
                title="开启新上下文（自动提炼记忆并生成交接摘要，不清空聊天记录）"
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-40"
              >
                <RotateCcw className={`h-3.5 w-3.5 ${rotating ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">新上下文</span>
              </button>
              <button
                type="button"
                onClick={() => onEditBot(activeBot)}
                title="编辑 Bot 配置与头像"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
              >
                <Edit3 className="h-4 w-4" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setDrawerOpen(!drawerOpen)}
            title={drawerOpen ? '收起详情抽屉' : '展开详情抽屉'}
            className={`inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
              drawerOpen
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]'
            }`}
          >
            <PanelRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Continuous Message Timeline */}
      <div className="flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto max-w-3xl space-y-4">
          {messages.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-center">
              {activeBot && (
                <BotAvatar spec={activeBot.avatar} state="idle" size={64} />
              )}
              <h3 className="mt-3 text-sm font-semibold text-[var(--text-primary)]">
                {activeBot
                  ? `开始和 ${activeBot.name} 对话`
                  : `欢迎来到 ${activeGroup?.name}`}
              </h3>
              <p className="mt-1 max-w-md text-xs text-[var(--text-muted)]">
                {activeBot
                  ? `${activeBot.roleSummary}。聊天时间线永久连续，底层会话支持自动折叠轮转与四层隔离记忆。`
                  : '在下方输入消息开始多 Bot 协作，输入 @ 可呼出指定 Bot。'}
              </p>
            </div>
          ) : (
            messages.map((msg) => {
              if (msg.kind === 'fold_divider') {
                return <FoldDividerItem key={msg.id} msg={msg} />
              }
              if (msg.kind === 'helper_card') {
                return (
                  <HelperThreadCard
                    key={msg.id}
                    helper={msg.helper}
                    onAbort={(hid) => void abortHelper(hid)}
                  />
                )
              }
              if (msg.kind === 'system') {
                return (
                  <div
                    key={msg.id}
                    className="mx-auto max-w-xl rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/45 px-3.5 py-2 text-center text-xs text-[var(--text-secondary)]"
                  >
                    {msg.content}
                  </div>
                )
              }
              if (msg.kind === 'user') {
                return (
                  <div key={msg.id} className="flex flex-col items-end">
                    <div className="mb-1 text-[10.5px] tabular-nums text-[var(--text-muted)]">
                      我 · {formatTimeHHMM(msg.createdAt)}
                    </div>
                    <div className="max-w-[82%] rounded-2xl rounded-tr-md bg-[var(--accent)] px-3.5 py-2 text-[13.5px] leading-relaxed text-[var(--accent-foreground)] whitespace-pre-wrap">
                      {msg.content}
                    </div>
                  </div>
                )
              }
              return (
                <BotMessageBubble
                  key={msg.id}
                  msg={msg}
                  bot={botsMap.get(msg.botId)}
                />
              )
            })
          )}
          <div ref={endRef} />
        </div>
      </div>

      {/* Composer */}
      <div className="relative shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-3">
        <div className="mx-auto max-w-3xl">
          {/* @Bot Autocomplete Popup in Group Chats */}
          {isGroup && mentionMenuOpen && filteredMentionBots.length > 0 && (
            <div
              className="mb-2 max-h-44 overflow-y-auto rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1.5"
              style={{ boxShadow: 'var(--shadow-md)' }}
            >
              <div className="px-2 py-1 text-[10.5px] font-medium text-[var(--text-muted)]">
                选择要 @ 的群成员 Bot
              </div>
              {filteredMentionBots.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => insertMention(b)}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-[var(--bg-surface)]"
                >
                  <BotAvatar spec={b.avatar} size={22} />
                  <span className="font-medium text-[var(--text-primary)]">
                    @{b.name}
                  </span>
                  <span className="truncate text-[11px] text-[var(--text-muted)]">
                    {b.roleSummary}
                  </span>
                </button>
              ))}
            </div>
          )}

          {/* Quick Action Strip */}
          <div className="mb-2 flex items-center justify-between gap-2 text-[11.5px]">
            <div className="flex items-center gap-1.5">
              {isGroup && (
                <button
                  type="button"
                  onClick={() => {
                    setMentionQuery('')
                    setMentionMenuOpen((v) => !v)
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 px-2 py-0.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <AtSign className="h-3 w-3" />
                  <span>呼出 Bot</span>
                </button>
              )}
              {activeBot && (
                <button
                  type="button"
                  disabled={rotating || isBusy}
                  onClick={() => void handleManualRotate()}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 px-2 py-0.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>/new 新上下文</span>
                </button>
              )}
            </div>

            {messages.length > 0 && (
              <button
                type="button"
                onClick={() => void clearChat(activeChatId)}
                title="清空当前前端聊天显示记录（不会删除 Bot 长期记忆）"
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
              >
                <Trash2 className="h-3 w-3" />
                <span>清屏</span>
              </button>
            )}
          </div>

          {/* Input Box */}
          <div className="flex items-end gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/60 p-2 focus-within:border-[var(--border-strong)]">
            <textarea
              ref={textareaRef}
              rows={2}
              value={draft}
              onChange={(e) => handleDraftChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Escape' && mentionMenuOpen) {
                  setMentionMenuOpen(false)
                  return
                }
                const shouldSend =
                  sendShortcut === 'mod+enter'
                    ? (e.ctrlKey || e.metaKey) && e.key === 'Enter'
                    : e.key === 'Enter' && !e.shiftKey
                if (shouldSend) {
                  e.preventDefault()
                  void handleSend()
                }
              }}
              placeholder={
                isGroup
                  ? `在「${activeGroup?.name}」发言，输入 @ 指定 Bot…`
                  : `给 ${activeBot?.name ?? 'Bot'} 发消息…（输入 /new 开启新上下文）`
              }
              className="max-h-36 min-h-[42px] flex-1 resize-none bg-transparent px-1.5 py-1 text-[13.5px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
            />

            {isBusy ? (
              <button
                type="button"
                onClick={() => void handleStop()}
                title="中止当前回复"
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-rose-500/90 px-3 text-xs font-medium text-white transition-opacity hover:opacity-90"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                <span>停止</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={!draft.trim()}
                onClick={() => void handleSend()}
                title="发送消息"
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 text-xs font-medium text-[var(--accent-foreground)] transition-opacity hover:opacity-90 disabled:opacity-35"
              >
                <Send className="h-3.5 w-3.5" />
                <span>发送</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
