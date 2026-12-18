import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  ArrowUp,
  AtSign,
  Bot,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  Edit3,
  FileCode,
  FileText,
  Hash,
  Image as ImageIcon,
  Layers,
  Loader2,
  PanelRight,
  Paperclip,
  RotateCcw,
  ScrollText,
  Sparkles,
  Square,
  Trash2,
  Upload,
  X,
  Zap
} from 'lucide-react'
import {
  resolveGroupMode,
  type BotGroupMode,
  type BotHelperThreadData,
  type BotProfile,
  type BotTimelineMessage
} from '@shared/pi-bot-types'
import type { Attachment } from '@/types/models'
import { useAppStore } from '@/stores/app-store'
import { getDesktopAPI, isElectronRuntime } from '@/services/desktop-client'
import { MarkdownRenderer } from '@/components/ChatView/MarkdownRenderer'
import {
  openImageContextMenu,
  openImageLightbox,
  type ImageLightboxItem
} from '@/components/common/ImageLightbox'
import {
  extractDroppedAttachments,
  filesToAttachments,
  handleComposerPaste,
  hasDraggableFiles,
  registerComposerPasteTarget
} from '@/utils/clipboard'
import { buildMentionRegex, splitTextByMentions } from '@/utils/mentions'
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
          : helper.kind === 'event'
            ? '事件触发'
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
  bot,
  botsMap,
  groupMembers,
  mentionNames
}: {
  msg: Extract<BotTimelineMessage, { kind: 'bot' }>
  bot?: BotProfile
  botsMap: Map<string, BotProfile>
  groupMembers?: BotProfile[]
  mentionNames?: readonly string[]
}) {
  const mentionedBots = useMemo(() => {
    const picked: BotProfile[] = []
    if (msg.mentionedBotIds?.length) {
      for (const id of msg.mentionedBotIds) {
        const b = botsMap.get(id)
        if (b && b.id !== msg.botId && !picked.some((x) => x.id === b.id)) {
          picked.push(b)
        }
      }
    }
    if (picked.length === 0 && groupMembers && groupMembers.length > 1 && msg.content) {
      const lower = msg.content.toLowerCase()
      for (const m of groupMembers) {
        if (m.id === msg.botId) continue
        if (
          lower.includes(`@${m.name.toLowerCase()}`) ||
          lower.includes(`@${m.id.toLowerCase()}`)
        ) {
          picked.push(m)
        }
      }
    }
    return picked
  }, [msg.mentionedBotIds, msg.content, msg.botId, botsMap, groupMembers])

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
          {mentionedBots.map((target) => (
            <span
              key={target.id}
              className="inline-flex items-center gap-0.5 rounded-full bg-indigo-500/12 px-2 py-0.5 text-[10.5px] font-medium text-indigo-400"
            >
              <ArrowRight className="h-2.5 w-2.5" />
              @{target.name}
            </span>
          ))}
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
          {msg.badge === 'delegation' && (
            <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-400">
              <Zap className="h-2.5 w-2.5" />
              主管派发
            </span>
          )}
          {msg.badge === 'report' && (
            <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-300">
              <Sparkles className="h-2.5 w-2.5" />
              主动汇报
            </span>
          )}
          {msg.badge === 'event' && (
            <span className="inline-flex items-center gap-0.5 rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] font-medium text-rose-300">
              <Zap className="h-2.5 w-2.5" />
              事件触发
            </span>
          )}
          {msg.modelLabel && (
            <span className="rounded bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
              {msg.modelLabel}
            </span>
          )}
        </div>

        <div className="rounded-2xl rounded-tl-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 px-3.5 py-2.5">
          {/* Main Content */}
          {msg.content ? (
            <MarkdownRenderer
              content={msg.content}
              isStreaming={msg.isStreaming}
              mentionNames={mentionNames}
            />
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
  const setGroupDrawerTab = usePiBotStore((s) => s.setGroupDrawerTab)
  const sendDm = usePiBotStore((s) => s.sendDm)
  const abortDm = usePiBotStore((s) => s.abortDm)
  const rotateBotContext = usePiBotStore((s) => s.rotateBotContext)
  const abortHelper = usePiBotStore((s) => s.abortHelper)
  const sendGroupMessage = usePiBotStore((s) => s.sendGroupMessage)
  const abortGroup = usePiBotStore((s) => s.abortGroup)
  const nudgeGroupBot = usePiBotStore((s) => s.nudgeGroupBot)
  const updateGroup = usePiBotStore((s) => s.updateGroup)
  const clearChat = usePiBotStore((s) => s.clearChat)

  const sendShortcut = useAppStore((s) => s.settings.sendShortcut)
  const models = useAppStore((s) => s.models)
  const pushToast = useAppStore((s) => s.pushToast)
  const isElectron = isElectronRuntime()

  const [draft, setDraft] = useState('')
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [isDragOver, setIsDragOver] = useState(false)
  const [mentionMenuOpen, setMentionMenuOpen] = useState(false)
  const [mentionQuery, setMentionQuery] = useState('')
  const [rotating, setRotating] = useState(false)
  const endRef = useRef<HTMLDivElement>(null)
  const composerCardRef = useRef<HTMLDivElement>(null)
  const dragDepthRef = useRef(0)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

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

  const activeGroupMode: BotGroupMode = activeGroup
    ? resolveGroupMode(activeGroup)
    : 'relay'
  const activeGroupArtifacts = activeGroup
    ? (snapshot.groupArtifactsByGroup?.[activeGroup.id] ?? [])
    : []
  const groupModeLabel =
    activeGroupMode === 'roundtable'
      ? '全员圆桌'
      : activeGroupMode === 'mention_only'
        ? '仅 @ 触发'
        : '接力协作'

  const messages = messagesByChat[activeChatId] ?? []

  const mentionNamesKey = (() => {
    const names = new Set<string>()
    for (const m of groupMembers) {
      if (m.name) names.add(m.name)
      if (m.id) names.add(m.id)
    }
    for (const b of snapshot.bots) {
      if (b.name) names.add(b.name)
      if (b.id) names.add(b.id)
    }
    for (const msg of messages) {
      if (msg.kind === 'bot' && msg.botName) {
        names.add(msg.botName)
      }
    }
    if (isGroup) {
      names.add('所有人')
      names.add('全体成员')
    }
    return Array.from(names).sort().join('\0')
  })()

  const mentionNames = useMemo(
    () => (mentionNamesKey ? mentionNamesKey.split('\0') : []),
    [mentionNamesKey]
  )

  const mentionRegex = useMemo(() => buildMentionRegex(mentionNames), [mentionNames])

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

  const appendAttachments = useCallback((items: Attachment[]) => {
    if (!items.length) return
    setAttachments((prev) => [...prev, ...items])
  }, [])

  const hasActiveChat = Boolean(activeBot || activeGroup)

  // Register this composer card for global right-click Paste (text / image / files)
  useEffect(() => {
    if (!hasActiveChat) return
    return registerComposerPasteTarget(composerCardRef.current, {
      getTextarea: () => textareaRef.current,
      onAttachments: appendAttachments
    })
  }, [appendAttachments, hasActiveChat])

  // Auto-resize textarea height (mirrors main Code Agent Composer)
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 196)}px`
  }, [draft, activeChatId])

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

  const handleFilePick = async (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return
    const next = await filesToAttachments(files)
    if (next.length > 0) {
      appendAttachments(next)
    }
  }

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    handleComposerPaste(e, {
      onAttachments: appendAttachments,
      onToast: (msg) => pushToast(msg, 'info')
    })
  }

  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (!hasDraggableFiles(e.dataTransfer)) return
    e.preventDefault()
    e.stopPropagation()
    dragDepthRef.current += 1
    setIsDragOver(true)
  }

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!hasDraggableFiles(e.dataTransfer)) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'copy'
    if (!isDragOver) setIsDragOver(true)
  }

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!hasDraggableFiles(e.dataTransfer)) return
    e.preventDefault()
    e.stopPropagation()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) {
      setIsDragOver(false)
    }
  }

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    if (!hasDraggableFiles(e.dataTransfer)) return
    e.preventDefault()
    e.stopPropagation()
    dragDepthRef.current = 0
    setIsDragOver(false)
    const dt = e.dataTransfer
    void extractDroppedAttachments(dt).then((dropped) => {
      if (dropped.length > 0) {
        appendAttachments(dropped)
        pushToast(`已添加 ${dropped.length} 个拖拽附件`, 'info')
        textareaRef.current?.focus()
      }
    })
  }

  const handleOpenAttachment = (att: Attachment) => {
    if (att.kind === 'image' && att.dataUrl) {
      openImageLightbox({
        src: att.dataUrl,
        title: att.name,
        filePath: att.path,
        mimeType: att.mimeType,
        sizeBytes: att.sizeBytes,
        onAddToChat: (nextAtt) => {
          appendAttachments([nextAtt])
          window.requestAnimationFrame(() => textareaRef.current?.focus())
        }
      })
      return
    }
    if (att.path) {
      void getDesktopAPI()?.workspace?.openWithDefaultApp(att.path)
    }
  }

  const handleSend = async () => {
    const text = draft.trim()
    if (!text && attachments.length === 0) return
    const currentAttachments = [...attachments]
    setDraft('')
    setAttachments([])
    setMentionMenuOpen(false)
    if (isGroup && activeGroup) {
      await sendGroupMessage(
        activeGroup.id,
        text,
        undefined,
        currentAttachments.length > 0 ? currentAttachments : undefined
      )
    } else if (activeBot) {
      await sendDm(
        activeBot.id,
        text,
        currentAttachments.length > 0 ? currentAttachments : undefined
      )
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
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Hash className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                <h2 className="truncate text-sm font-semibold text-[var(--text-primary)]">
                  {activeGroup.name}
                </h2>
                <div
                  role="radiogroup"
                  aria-label="群聊协作模式"
                  className="app-no-drag hidden items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 p-0.5 sm:inline-flex"
                >
                  {(
                    [
                      { id: 'relay', label: '接力协作' },
                      { id: 'roundtable', label: '全员圆桌' },
                      { id: 'mention_only', label: '仅 @' }
                    ] as const
                  ).map((item) => {
                    const selected = activeGroupMode === item.id
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() =>
                          void updateGroup(activeGroup.id, { mode: item.id })
                        }
                        className={`rounded-md px-2 py-0.5 text-[10.5px] font-medium transition-colors ${
                          selected
                            ? 'bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-2xs'
                            : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {item.label}
                      </button>
                    )
                  })}
                </div>
              </div>
              <p className="truncate text-[11.5px] text-[var(--text-muted)]">
                {activeGroup.description ||
                  (activeGroupMode === 'roundtable'
                    ? '全员圆桌：成员依次发言，无需补充时可自动沉默跳过'
                    : activeGroupMode === 'mention_only'
                      ? '仅 @ 触发：仅被 @ 的成员回复，可点击下方头像随时点名接话'
                      : `接力协作：自动选首棒并用 @ 接力（最多 ${activeGroup.maxHops} 轮）`)}
              </p>
            </div>
          </div>
        ) : null}

        <div className="app-no-drag flex shrink-0 items-center gap-1">
          {activeGroup && (
            <button
              type="button"
              onClick={() => {
                setGroupDrawerTab('artifacts')
                setDrawerOpen(true)
              }}
              title="查看群共享产物区（草稿、简报与协作文档）"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 px-2.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            >
              <FileText className="h-3.5 w-3.5 text-indigo-400" />
              <span className="hidden sm:inline">共享产物</span>
              {activeGroupArtifacts.length > 0 && (
                <span className="rounded-full bg-indigo-500/15 px-1.5 text-[10px] font-semibold text-indigo-400 tabular-nums">
                  {activeGroupArtifacts.length}
                </span>
              )}
            </button>
          )}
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

      {/* Click-to-Nudge Member Strip + Group SOP Shortcut (Group Chats Only) */}
      {isGroup && activeGroup && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/30 px-4 py-1.5">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
            <span className="shrink-0 text-[10.5px] text-[var(--text-muted)]">
              点名接话:
            </span>
            {groupMembers.map((m) => {
              const st = snapshot.runtimeStates[m.id] ?? 'idle'
              const working = st === 'thinking' || st === 'working'
              return (
                <button
                  key={m.id}
                  type="button"
                  disabled={isBusy}
                  onClick={() => void nudgeGroupBot(activeGroup.id, m.id)}
                  title={`点击让「${m.name}」基于当前群聊进展立刻接话`}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] transition-colors disabled:opacity-50 ${
                    working
                      ? 'border-indigo-400/50 bg-indigo-500/10 text-indigo-300'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <BotAvatar spec={m.avatar} state={st} size={18} />
                  <span className="max-w-[110px] truncate font-medium">{m.name}</span>
                </button>
              )
            })}
          </div>

          <button
            type="button"
            onClick={() => {
              setGroupDrawerTab('settings')
              setDrawerOpen(true)
            }}
            title={
              activeGroup.sop?.trim()
                ? `群协作 SOP：${activeGroup.sop.slice(0, 120)}`
                : '配置群协作规范（SOP），固定各 Bot 的分工与接力顺序'
            }
            className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition-colors ${
              activeGroup.sop?.trim()
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/15'
                : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
            }`}
          >
            <ScrollText className="h-3 w-3" />
            <span>{activeGroup.sop?.trim() ? 'SOP 已生效' : '设置 SOP'}</span>
          </button>
        </div>
      )}

      {/* Continuous Message Timeline */}
      <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-6">
        <div className="mx-auto max-w-[820px] space-y-4">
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
                  : '在下方输入消息开始多 Bot 协作，输入 @ 可呼出指定 Bot，群成员之间也会通过 @ 对方公开沟通接力。'}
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
                const segments = splitTextByMentions(msg.content, mentionRegex)
                const hasText = msg.content.trim().length > 0
                const msgAttachments = msg.attachments ?? []
                const imageAttachments = msgAttachments.filter(
                  (att): att is Attachment & { dataUrl: string } =>
                    att.kind === 'image' && Boolean(att.dataUrl)
                )
                const otherAttachments = msgAttachments.filter(
                  (att) => !(att.kind === 'image' && Boolean(att.dataUrl))
                )
                const lightboxItems: ImageLightboxItem[] = imageAttachments.map(
                  (att) => ({
                    src: att.dataUrl,
                    title: att.name,
                    filePath: att.path,
                    mimeType: att.mimeType,
                    sizeBytes: att.sizeBytes,
                    onAddToChat: (nextAtt) => {
                      appendAttachments([nextAtt])
                      window.requestAnimationFrame(() => textareaRef.current?.focus())
                    }
                  })
                )
                return (
                  <div key={msg.id} className="flex flex-col items-end">
                    <div className="mb-1 text-[10.5px] tabular-nums text-[var(--text-muted)]">
                      我 · {formatTimeHHMM(msg.createdAt)}
                    </div>
                    <div className="flex max-w-[82%] flex-col items-end gap-2">
                      {imageAttachments.length > 0 && (
                        <div className="flex flex-wrap justify-end gap-2">
                          {imageAttachments.map((att, idx) => (
                            <button
                              key={att.id}
                              type="button"
                              onClick={() => openImageLightbox(lightboxItems, idx)}
                              onContextMenu={(e) => {
                                e.preventDefault()
                                e.stopPropagation()
                                openImageContextMenu({
                                  x: e.clientX,
                                  y: e.clientY,
                                  image: lightboxItems[idx]
                                })
                              }}
                              title={`${att.name}（点击查看大图，右键更多操作）`}
                              className="h-[88px] w-[88px] cursor-zoom-in overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xs transition-all hover:border-[var(--border-strong)] hover:brightness-105"
                            >
                              <img
                                src={att.dataUrl}
                                alt={att.name}
                                draggable={false}
                                className="h-full w-full object-cover"
                              />
                            </button>
                          ))}
                        </div>
                      )}

                      {(hasText || otherAttachments.length > 0) && (
                        <div className="w-fit max-w-full rounded-[22px] bg-[var(--accent)] px-3.5 py-2 text-[13.5px] leading-relaxed text-[var(--accent-foreground)]">
                          {hasText && (
                            <div className="whitespace-pre-wrap break-words">
                              {segments.map((seg, idx) =>
                                seg.isMention ? (
                                  <span key={idx} className="pi-mention-on-accent">
                                    {seg.text}
                                  </span>
                                ) : (
                                  seg.text
                                )
                              )}
                            </div>
                          )}
                          {otherAttachments.length > 0 && (
                            <div
                              className={`${hasText ? 'mt-2' : ''} flex flex-wrap gap-1.5`}
                            >
                              {otherAttachments.map((att) => (
                                <button
                                  key={att.id}
                                  type="button"
                                  onClick={() => handleOpenAttachment(att)}
                                  title={att.path || att.name}
                                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/20 bg-black/15 px-2 py-1 text-xs text-[var(--accent-foreground)] transition-colors hover:bg-black/25"
                                >
                                  {att.kind === 'image' ? (
                                    <ImageIcon className="h-3.5 w-3.5 shrink-0 opacity-90" />
                                  ) : (
                                    <FileCode className="h-3.5 w-3.5 shrink-0 opacity-90" />
                                  )}
                                  <span className="max-w-[160px] truncate">{att.name}</span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )
              }
              return (
                <BotMessageBubble
                  key={msg.id}
                  msg={msg}
                  bot={botsMap.get(msg.botId)}
                  botsMap={botsMap}
                  groupMembers={isGroup ? groupMembers : undefined}
                  mentionNames={mentionNames}
                />
              )
            })
          )}
          <div ref={endRef} />
        </div>
      </div>

      {/* Composer — borderless floating style matching main workbench Composer */}
      <div className="shrink-0 bg-[var(--bg-canvas)] px-4 pb-4 pt-1 sm:px-6">
        <div className="relative mx-auto w-full max-w-[820px]">
          {/* @Bot Autocomplete Popup in Group Chats */}
          {isGroup && mentionMenuOpen && filteredMentionBots.length > 0 && (
            <div
              className="absolute bottom-full left-0 right-0 z-30 mb-2 max-h-44 overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1.5 animate-fade-in-up"
              style={{ boxShadow: 'var(--shadow-lg)' }}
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

          {/* Unified Floating Composer Card */}
          <div
            ref={composerCardRef}
            onDragEnter={handleDragEnter}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className={`relative rounded-2xl border transition-colors ${
              isDragOver
                ? 'border-[var(--accent)] bg-[var(--bg-canvas)] ring-2 ring-[var(--accent-soft)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] focus-within:border-[var(--accent-border)] focus-within:bg-[var(--bg-canvas)] focus-within:shadow-sm'
            }`}
          >
            {/* Drag-and-Drop Overlay */}
            {isDragOver && (
              <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-2xl bg-[var(--bg-canvas)]/88 backdrop-blur-[2px]">
                <div className="inline-flex items-center gap-2 rounded-xl border border-dashed border-[var(--accent-border)] bg-[var(--bg-elevated)] px-4 py-2 text-xs font-medium text-[var(--text-primary)] shadow-sm">
                  <Upload className="h-4 w-4 text-[var(--accent)]" />
                  <span>松开鼠标添加文件或图片附件</span>
                </div>
              </div>
            )}

            {/* Attachments Strip */}
            {attachments.length > 0 && (
              <div className="flex flex-wrap gap-2 border-b border-[var(--border-subtle)] px-3.5 pt-3 pb-2.5">
                {attachments.map((att) => (
                  <div
                    key={att.id}
                    title={att.path || att.name}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-xs text-[var(--text-primary)]"
                  >
                    {att.kind === 'image' && att.dataUrl ? (
                      <img
                        src={att.dataUrl}
                        alt={att.name}
                        onClick={() => handleOpenAttachment(att)}
                        className="h-5 w-5 cursor-pointer rounded object-cover"
                      />
                    ) : att.kind === 'image' ? (
                      <ImageIcon className="h-3.5 w-3.5 text-[var(--accent)]" />
                    ) : (
                      <FileCode className="h-3.5 w-3.5 text-[var(--accent)]" />
                    )}
                    <span className="max-w-[150px] truncate">{att.name}</span>
                    <button
                      type="button"
                      aria-label={`移除附件 ${att.name}`}
                      onClick={() =>
                        setAttachments((prev) => prev.filter((a) => a.id !== att.id))
                      }
                      className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <textarea
              ref={textareaRef}
              rows={2}
              value={draft}
              onChange={(e) => handleDraftChange(e.target.value)}
              onPaste={handlePaste}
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
                  ? `在「${activeGroup?.name}」发言，键入 @ 指定 Bot，支持粘贴或拖拽文件附件…`
                  : `给 ${activeBot?.name ?? 'Bot'} 发消息，键入 /new 开启新上下文，支持粘贴或拖拽文件附件…`
              }
              className="block max-h-48 w-full resize-none bg-transparent px-4 pt-3 pb-2 text-sm leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
            />

            {/* Bottom Action Toolbar inside card */}
            <div className="flex items-center justify-between gap-2 px-3 pb-2.5 pt-1">
              <div className="flex items-center gap-1">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    void handleFilePick(e.target.files)
                    e.target.value = ''
                  }}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  title="添加文件或图片附件"
                  className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
                >
                  <Paperclip className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">附件</span>
                </button>
                {isGroup && (
                  <button
                    type="button"
                    onClick={() => {
                      setMentionQuery('')
                      setMentionMenuOpen((v) => !v)
                    }}
                    className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
                  >
                    <AtSign className="h-3.5 w-3.5" />
                    <span>呼出 Bot</span>
                  </button>
                )}
                {activeBot && (
                  <button
                    type="button"
                    disabled={rotating || isBusy}
                    onClick={() => void handleManualRotate()}
                    title="开启新上下文（保留长期记忆与交接摘要）"
                    className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                  >
                    <RotateCcw className={`h-3.5 w-3.5 ${rotating ? 'animate-spin' : ''}`} />
                    <span className="hidden sm:inline">/new 新上下文</span>
                  </button>
                )}
                {messages.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void clearChat(activeChatId)}
                    title="清空当前聊天显示记录（不会删除 Bot 长期记忆）"
                    className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-xs text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">清屏</span>
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                {activeBot && (
                  <>
                    <button
                      type="button"
                      onClick={() => onEditBot(activeBot)}
                      title="点击修改该 Bot 的默认模型与思考强度"
                      className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-3 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)]"
                    >
                      <span className="max-w-[140px] truncate">{resolvedModelName}</span>
                      <span className="text-[11px] font-normal capitalize text-[var(--text-muted)]">
                        {activeBot.defaultThinkingLevel}
                      </span>
                    </button>
                    <div
                      title={
                        contextUsage
                          ? `上下文占用 ${contextUsage.contextUsed.toLocaleString()} / ${contextUsage.contextWindow.toLocaleString()}`
                          : '当前上下文占用 0%'
                      }
                      className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2 font-mono text-xs font-medium ${
                        contextPct >= 80
                          ? 'border-amber-500/40 bg-amber-500/10 text-amber-400'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 text-[var(--text-secondary)]'
                      }`}
                    >
                      <Zap className="h-3 w-3" />
                      <span>{contextPct}%</span>
                    </div>
                  </>
                )}

                {isGroup && activeGroup && (
                  <span className="hidden h-8 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-2.5 text-[11.5px] text-[var(--text-secondary)] sm:inline-flex">
                    {groupModeLabel} · 最多 {activeGroup.maxHops} 轮接力
                  </span>
                )}

                {isBusy ? (
                  <button
                    type="button"
                    onClick={() => void handleStop()}
                    title="停止生成"
                    aria-label="停止生成"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--status-danger)] text-[var(--accent-foreground)] transition-opacity hover:opacity-85"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!draft.trim() && attachments.length === 0}
                    onClick={() => void handleSend()}
                    title="发送消息"
                    aria-label="发送消息"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--accent-foreground)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-35"
                  >
                    <ArrowUp className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
