import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUp,
  FileCode,
  Image as ImageIcon,
  Layers,
  Paperclip,
  Quote,
  Square,
  Upload,
  X,
  Zap
} from 'lucide-react'
import type {
  Attachment,
  BackgroundTaskItem,
  MessageSendMode,
  ModelInfo,
  QueuedMessage,
  SessionDetail,
  ThinkingLevel
} from '@/types/models'
import type { SlashCommandDefinition } from '@/types/plugin'
import { useAppStore } from '@/stores/app-store'
import {
  abortSession,
  cancelBackgroundTask,
  clearCompletedBackgroundTasks,
  compactSession,
  dismissBackgroundTask,
  followUpSession,
  removeQueuedMessage,
  sendPrompt,
  steerQueuedMessage,
  steerSession
} from '@/services/session-runtime'
import { getPluginSlashCommands } from '@/plugins/registry'
import { createPluginContext } from '@/plugins/context'
import { getDesktopAPI } from '@/services/desktop-client'
import {
  createBuiltinSlashCommands,
  getBuiltinArgumentCompletions,
  getThinkingShortZh,
  mapPiDynamicCommands,
  THINKING_LEVEL_OPTIONS
} from '@/services/slash-commands'
import { formatTokens } from '@/utils/format'
import {
  extractDroppedAttachments,
  filesToAttachments,
  formatQuotedPrompt,
  handleComposerPaste,
  hasDraggableFiles,
  registerComposerPasteTarget
} from '@/utils/clipboard'
import {
  InlineOptionPicker,
  type InlinePickerOption
} from './InlineOptionPicker'
import {
  getSupportedThinkingStops,
  ModelThinkingControl
} from './ModelThinkingControl'
import {
  openImageContextMenu,
  openImageLightbox
} from '@/components/common/ImageLightbox'
import { BackgroundTasksDock } from './BackgroundTasksDock'
import { QueuedMessagesDock } from './QueuedMessagesDock'

const RECENT_MODELS_KEY = 'pi-desktop-recent-models-v1'

interface RecentModelEntry {
  provider: string
  id: string
  thinkingLevel?: ThinkingLevel
}

function loadRecentModels(): RecentModelEntry[] {
  try {
    const raw = localStorage.getItem(RECENT_MODELS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as RecentModelEntry[]) : []
  } catch {
    return []
  }
}

function recordRecentModel(
  provider: string,
  id: string,
  thinkingLevel?: ThinkingLevel
): RecentModelEntry[] {
  const prev = loadRecentModels().filter(
    (item) => !(item.provider === provider && item.id === id)
  )
  const next = [{ provider, id, thinkingLevel }, ...prev].slice(0, 12)
  try {
    localStorage.setItem(RECENT_MODELS_KEY, JSON.stringify(next))
  } catch {
    // ignore storage errors
  }
  return next
}

export interface ComposerProps {
  sessionOverride?: SessionDetail
  placeholderOverride?: string
  onSelectModelOverride?: (model: ModelInfo) => void
  onSelectThinkingOverride?: (level: ThinkingLevel) => void
}

export function Composer({
  sessionOverride,
  placeholderOverride,
  onSelectModelOverride,
  onSelectThinkingOverride
}: ComposerProps = {}) {
  const {
    activeSessionId,
    sessions,
    models,
    settings,
    composerDraft: storeComposerDraft,
    composerAutoSubmitNonce,
    composerQuotesBySession,
    composerAttachmentsBySession,
    composerFocusNonce,
    inlinePickerMode,
    inlinePickerQuery,
    openInlinePicker,
    piDynamicCommands,
    setPiDynamicCommands,
    setComposerDraft: setStoreComposerDraft,
    removeComposerQuote,
    clearComposerQuotes,
    addComposerAttachments,
    removeComposerAttachment,
    clearComposerAttachments,
    setSessionModel,
    setSessionThinking,
    pushToast
  } = useAppStore()

  const isOverride = Boolean(sessionOverride)
  const [localDrafts, setLocalDrafts] = useState<Record<string, string>>({})
  const session = sessionOverride ?? sessions[activeSessionId]
  const effectiveSessionId = session?.id ?? activeSessionId

  const composerDraft = isOverride
    ? (localDrafts[effectiveSessionId] ?? '')
    : storeComposerDraft

  const setComposerDraft = useCallback(
    (next: string) => {
      if (isOverride) {
        setLocalDrafts((prev) => ({ ...prev, [effectiveSessionId]: next }))
      } else {
        setStoreComposerDraft(next)
      }
    },
    [isOverride, effectiveSessionId, setStoreComposerDraft]
  )
  const [isDragOver, setIsDragOver] = useState(false)
  const [slashIndex, setSlashIndex] = useState(0)
  const [pickerIndex, setPickerIndex] = useState(0)
  const [slashDismissed, setSlashDismissed] = useState(false)
  const [contextOpen, setContextOpen] = useState(false)
  const [modelThinkingOpen, setModelThinkingOpen] = useState(false)
  const [recentModels, setRecentModels] = useState<RecentModelEntry[]>(() =>
    loadRecentModels()
  )

  const composerWrapRef = useRef<HTMLDivElement>(null)
  const composerCardRef = useRef<HTMLDivElement>(null)
  const dragDepthRef = useRef(0)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const contextPopoverRef = useRef<HTMLDivElement>(null)
  const slashListRef = useRef<HTMLDivElement>(null)

  const quoteSessionKey = effectiveSessionId || '__default__'
  const quotedItems = composerQuotesBySession[quoteSessionKey] ?? []
  const attachments = composerAttachmentsBySession[quoteSessionKey] ?? []

  const appendAttachments = useCallback(
    (items: Attachment[]) => {
      if (!items.length) return
      addComposerAttachments(items, { sessionId: quoteSessionKey, focus: false })
    },
    [addComposerAttachments, quoteSessionKey]
  )

  // Register this composer card for global right-click Paste (text / image / files)
  useEffect(() => {
    return registerComposerPasteTarget(composerCardRef.current, {
      getTextarea: () => textareaRef.current,
      onAttachments: appendAttachments
    })
  }, [appendAttachments])

  // Focus textarea when a new quote or attachment is added for this session
  const lastFocusNonceRef = useRef(composerFocusNonce)
  useEffect(() => {
    if (composerFocusNonce !== lastFocusNonceRef.current) {
      lastFocusNonceRef.current = composerFocusNonce
      if (quotedItems.length > 0 || attachments.length > 0) {
        window.requestAnimationFrame(() => {
          textareaRef.current?.focus()
        })
      }
    }
  }, [composerFocusNonce, quotedItems.length, attachments.length])

  const activeModelInfo = useMemo(() => {
    if (!session?.model) return undefined
    return (
      models.find(
        (m) =>
          m.id === session.model!.id &&
          (m.provider === session.model!.provider ||
            m.providerId === session.model!.provider)
      ) ?? models.find((m) => m.id === session.model!.id)
    )
  }, [session?.model, models])

  const handleSelectModelAndRemember = useCallback(
    (m: ModelInfo) => {
      if (!session) return
      if (onSelectModelOverride) {
        onSelectModelOverride(m)
      } else {
        setSessionModel(session.id, m)
      }
      setRecentModels(recordRecentModel(m.provider, m.id, session.thinkingLevel))
    },
    [session, onSelectModelOverride, setSessionModel]
  )

  const handleSelectThinkingAndRemember = useCallback(
    (lvl: ThinkingLevel) => {
      if (!session) return
      if (onSelectThinkingOverride) {
        onSelectThinkingOverride(lvl)
      } else {
        setSessionThinking(session.id, lvl)
      }
      if (session.model) {
        setRecentModels(recordRecentModel(session.model.provider, session.model.id, lvl))
      }
    },
    [session, onSelectThinkingOverride, setSessionThinking]
  )

  // Global shortcuts: Alt+M (model picker), Alt+T (thinking picker)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      const key = e.key.toLowerCase()
      if (key === 'm') {
        e.preventDefault()
        const cur = useAppStore.getState().inlinePickerMode
        openInlinePicker(cur === 'model' ? null : 'model')
        if (cur !== 'model') {
          setContextOpen(false)
          setModelThinkingOpen(false)
          textareaRef.current?.focus()
        }
      } else if (key === 't') {
        e.preventDefault()
        const cur = useAppStore.getState().inlinePickerMode
        openInlinePicker(cur === 'thinking' ? null : 'thinking')
        if (cur !== 'thinking') {
          setContextOpen(false)
          setModelThinkingOpen(false)
          textareaRef.current?.focus()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [openInlinePicker])

  // Close inline picker on outside click
  useEffect(() => {
    if (!inlinePickerMode) return
    const onPointerDown = (e: MouseEvent) => {
      if (
        composerWrapRef.current &&
        !composerWrapRef.current.contains(e.target as Node)
      ) {
        openInlinePicker(null)
      }
    }
    window.addEventListener('mousedown', onPointerDown)
    return () => window.removeEventListener('mousedown', onPointerDown)
  }, [inlinePickerMode, openInlinePicker])

  // Focus textarea whenever inline picker opens
  useEffect(() => {
    if (inlinePickerMode) {
      textareaRef.current?.focus()
    }
  }, [inlinePickerMode])

  // Lazily fetch Pi SDK dynamic slash commands (extensions, prompt templates, skills) for the active session
  useEffect(() => {
    if (isOverride || !activeSessionId) return
    if (piDynamicCommands[activeSessionId] !== undefined) return
    const api = getDesktopAPI()
    if (!api) return
    let cancelled = false
    void api.session
      .getCommands(activeSessionId)
      .then((cmds) => {
        if (!cancelled) {
          setPiDynamicCommands(activeSessionId, cmds)
        }
      })
      .catch(() => {
        // ignore background command discovery errors
      })
    return () => {
      cancelled = true
    }
  }, [isOverride, activeSessionId, piDynamicCommands, setPiDynamicCommands])

  useEffect(() => {
    if (!contextOpen) return
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (
        contextPopoverRef.current &&
        !contextPopoverRef.current.contains(target)
      ) {
        setContextOpen(false)
      }
    }
    window.addEventListener('mousedown', onPointerDown)
    return () => window.removeEventListener('mousedown', onPointerDown)
  }, [contextOpen])

  const contextPct = session
    ? Math.min(
        100,
        Math.round(
          (session.usage.contextUsed / Math.max(1, session.usage.contextWindow)) *
            100
        )
      )
    : 0

  const contextTone =
    contextPct >= 85
      ? 'text-[var(--status-danger)] border-[var(--status-danger-soft)] bg-[var(--status-danger-soft)]'
      : contextPct >= 65
        ? 'text-[var(--status-warning)] border-[var(--status-warning-soft)] bg-[var(--status-warning-soft)]'
        : 'text-[var(--text-secondary)] border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'

  const isStreaming =
    session?.status === 'streaming' || session?.status === 'waiting_ui'

  // Built-in (migrated from Pi) + enabled Desktop plugin + Pi SDK dynamic (extension/prompt/skill) slash commands
  const builtinCommands = useMemo(() => createBuiltinSlashCommands(), [])

  const allCommands = useMemo<
    Array<SlashCommandDefinition & { pluginId?: string }>
  >(() => {
    const builtinNames = new Set(builtinCommands.map((c) => c.name.toLowerCase()))
    const pluginCmds = getPluginSlashCommands(
      settings.enabledPlugins,
      settings.deletedPlugins
    )
    const dynamicRaw = activeSessionId ? (piDynamicCommands[activeSessionId] ?? []) : []
    const dynamicCmds = mapPiDynamicCommands(dynamicRaw, builtinNames)
    return [...builtinCommands, ...pluginCmds, ...dynamicCmds]
  }, [
    activeSessionId,
    builtinCommands,
    piDynamicCommands,
    settings.enabledPlugins,
    settings.deletedPlugins
  ])

  // Detect active inline picker: either explicitly opened (via /model, /thinking, Alt+M, Alt+T)
  // or live while typing `/model ...` or `/thinking ...` with a space.
  const activeInlinePicker = useMemo<{
    kind: 'model' | 'thinking'
    viaDraft: boolean
    query: string
    title: string
    shortcutHint: string
    options: InlinePickerOption[]
    modelsList?: ModelInfo[]
    levelsList?: ThinkingLevel[]
  } | null>(() => {
    let kind: 'model' | 'thinking' | null = null
    let viaDraft = false
    let query = ''

    if (!slashDismissed && composerDraft.startsWith('/') && !composerDraft.includes('\n')) {
      const spaceIdx = composerDraft.indexOf(' ')
      if (spaceIdx !== -1) {
        const token = composerDraft.slice(1, spaceIdx).trim().toLowerCase()
        if (token === 'model' || token === 'thinking') {
          kind = token
          viaDraft = true
          query = composerDraft.slice(spaceIdx + 1).trim()
        }
      }
    }

    if (!kind && inlinePickerMode) {
      kind = inlinePickerMode
      viaDraft = false
      query = composerDraft.trim() || inlinePickerQuery.trim()
    }

    if (!kind) return null

    if (kind === 'model') {
      const q = query.toLowerCase()
      const recentRank = new Map<string, { idx: number; thinkingLevel?: ThinkingLevel }>()
      recentModels.forEach((r, idx) => {
        recentRank.set(`${r.provider}::${r.id}`, { idx, thinkingLevel: r.thinkingLevel })
      })

      const filtered = models
        .filter(
          (m) =>
            !q ||
            `${m.provider}/${m.id}`.toLowerCase().includes(q) ||
            m.id.toLowerCase().includes(q) ||
            m.name.toLowerCase().includes(q)
        )
        .sort((a, b) => {
          const aCur =
            session?.model?.id === a.id && session?.model?.provider === a.provider ? 0 : 1
          const bCur =
            session?.model?.id === b.id && session?.model?.provider === b.provider ? 0 : 1
          if (aCur !== bCur) return aCur - bCur
          const aRec = recentRank.get(`${a.provider}::${a.id}`)?.idx ?? 999
          const bRec = recentRank.get(`${b.provider}::${b.id}`)?.idx ?? 999
          if (aRec !== bRec) return aRec - bRec
          return 0
        })

      const options: InlinePickerOption[] = filtered.map((m) => {
        const isCurrent =
          session?.model?.id === m.id && session?.model?.provider === m.provider
        const rec = recentRank.get(`${m.provider}::${m.id}`)
        const secondary = isCurrent && session
          ? getThinkingShortZh(session.thinkingLevel)
          : rec?.thinkingLevel
            ? getThinkingShortZh(rec.thinkingLevel)
            : m.reasoning
              ? '推理'
              : undefined
        return {
          id: `${m.providerId ?? m.provider}::${m.id}`,
          primary: m.name || m.id,
          secondary,
          rightLabel: m.provider || '标准',
          isCurrent
        }
      })

      const hasRecents = recentModels.length > 0 && !q
      return {
        kind: 'model',
        viaDraft,
        query,
        title: q
          ? `切换模型 · 匹配 "${query}"`
          : hasRecents
            ? '最近使用的模型'
            : '切换模型',
        shortcutHint: 'Alt+M',
        options,
        modelsList: filtered
      }
    }

    // kind === 'thinking'
    const q = query.toLowerCase()
    const supported = getSupportedThinkingStops(activeModelInfo)
    const supportedSet = new Set(supported.map((s) => s.level))
    const filteredLevels = THINKING_LEVEL_OPTIONS.filter(
      (opt) =>
        supportedSet.has(opt.level) &&
        (!q ||
          opt.level.includes(q) ||
          opt.label.toLowerCase().includes(q) ||
          opt.zhLabel.includes(q) ||
          opt.description.toLowerCase().includes(q))
    )

    const options: InlinePickerOption[] = filteredLevels.map((opt) => ({
      id: opt.level,
      primary: opt.zhLabel,
      secondary: opt.label,
      rightLabel: opt.description,
      isCurrent: session?.thinkingLevel === opt.level
    }))

    return {
      kind: 'thinking',
      viaDraft,
      query,
      title: activeModelInfo
        ? `思考强度 · ${activeModelInfo.name}`
        : '思考强度',
      shortcutHint: 'Alt+T',
      options,
      levelsList: filteredLevels.map((o) => o.level)
    }
  }, [
    activeModelInfo,
    composerDraft,
    inlinePickerMode,
    inlinePickerQuery,
    models,
    recentModels,
    session,
    slashDismissed
  ])

  // Sync highlighted index when inline picker opens or changes
  useEffect(() => {
    if (!activeInlinePicker) {
      setPickerIndex(0)
      return
    }
    const currentIdx = activeInlinePicker.options.findIndex((o) => o.isCurrent)
    setPickerIndex(currentIdx >= 0 ? currentIdx : 0)
  }, [activeInlinePicker?.kind, activeInlinePicker?.query, activeInlinePicker?.options.length])

  const commitInlinePickerSelection = useCallback(
    (index: number) => {
      if (!activeInlinePicker || !session) return
      if (activeInlinePicker.kind === 'model') {
        const chosen = activeInlinePicker.modelsList?.[index]
        if (!chosen) return
        handleSelectModelAndRemember(chosen)
        pushToast(
          `已切换模型为 ${chosen.name || chosen.id} (${chosen.provider})`,
          'success'
        )
      } else {
        const chosenLevel = activeInlinePicker.levelsList?.[index]
        if (!chosenLevel) return
        handleSelectThinkingAndRemember(chosenLevel)
        const opt = THINKING_LEVEL_OPTIONS.find((o) => o.level === chosenLevel)
        pushToast(
          `思考强度已设为 ${opt ? `${opt.zhLabel} (${opt.label})` : chosenLevel}`,
          'success'
        )
      }
      openInlinePicker(null)
      setComposerDraft('')
      setSlashDismissed(false)
      textareaRef.current?.focus()
    },
    [
      activeInlinePicker,
      handleSelectModelAndRemember,
      handleSelectThinkingAndRemember,
      openInlinePicker,
      pushToast,
      session,
      setComposerDraft
    ]
  )

  const slashPopup = useMemo(() => {
    if (activeInlinePicker) return null
    if (slashDismissed) return null
    if (!composerDraft.startsWith('/')) return null
    if (composerDraft.includes('\n')) return null

    const spaceIdx = composerDraft.indexOf(' ')
    if (spaceIdx !== -1) {
      const cmdToken = composerDraft.slice(1, spaceIdx).trim()
      const argPrefix = composerDraft.slice(spaceIdx + 1)
      const argsList = getBuiltinArgumentCompletions(cmdToken, argPrefix, models)
      if (!argsList || argsList.length === 0) return null
      return {
        mode: 'args' as const,
        commandName: cmdToken,
        items: argsList
      }
    }

    const query = composerDraft.slice(1).toLowerCase()
    const filtered = allCommands
      .filter(
        (c) =>
          !query ||
          c.name.toLowerCase().includes(query) ||
          c.description.toLowerCase().includes(query)
      )
      .sort((a, b) => {
        if (!query) return 0
        const aPrefix = a.name.toLowerCase().startsWith(query) ? 0 : 1
        const bPrefix = b.name.toLowerCase().startsWith(query) ? 0 : 1
        if (aPrefix !== bPrefix) return aPrefix - bPrefix
        const aNameHit = a.name.toLowerCase().includes(query) ? 0 : 1
        const bNameHit = b.name.toLowerCase().includes(query) ? 0 : 1
        return aNameHit - bNameHit
      })

    if (filtered.length === 0) return null
    return {
      mode: 'commands' as const,
      items: filtered
    }
  }, [activeInlinePicker, composerDraft, allCommands, models, slashDismissed])

  const slashItemCount = slashPopup?.items.length ?? 0

  useEffect(() => {
    setSlashIndex(0)
  }, [slashItemCount, slashPopup?.mode])

  useEffect(() => {
    const container = slashListRef.current
    if (!container || !slashPopup) return
    const activeEl = container.children[slashIndex] as HTMLElement | undefined
    activeEl?.scrollIntoView({ block: 'nearest' })
  }, [slashIndex, slashPopup])

  // Auto-resize textarea height
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 196)}px`
  }, [composerDraft])

  const defaultStreamMode: MessageSendMode =
    settings.defaultMessageSendMode === 'follow_up' ? 'follow_up' : 'steer'
  const alternateStreamMode: MessageSendMode =
    defaultStreamMode === 'steer' ? 'follow_up' : 'steer'

  const executeSubmit = async (
    overrideText?: string,
    streamMode: MessageSendMode = defaultStreamMode
  ) => {
    const raw = (overrideText ?? composerDraft).trim()
    if (!raw && attachments.length === 0 && quotedItems.length === 0) return
    if (!session) return

    // Check if it's a slash command (only when no quotes are attached or explicitly invoking)
    if (raw.startsWith('/')) {
      const firstSpace = raw.search(/\s/)
      const cmdToken = firstSpace === -1 ? raw.slice(1) : raw.slice(1, firstSpace)
      const argString = firstSpace === -1 ? '' : raw.slice(firstSpace + 1).trim()
      const matched = allCommands.find(
        (c) => c.name.toLowerCase() === cmdToken.toLowerCase()
      )
      if (matched) {
        setComposerDraft('')
        setSlashDismissed(false)
        await matched.run(
          argString,
          createPluginContext(matched.pluginId ?? 'builtin')
        )
        return
      }
    }

    const currentAttachments = [...attachments]
    const finalText = formatQuotedPrompt(quotedItems, raw)
    const promptText = finalText || '请查看我发送的附件'
    setComposerDraft('')
    if (currentAttachments.length > 0) {
      clearComposerAttachments(quoteSessionKey)
    }
    if (quotedItems.length > 0) {
      clearComposerQuotes(quoteSessionKey)
    }
    setSlashDismissed(false)

    if (isStreaming) {
      if (streamMode === 'follow_up') {
        void followUpSession(session.id, promptText, currentAttachments)
      } else {
        void steerSession(session.id, promptText, currentAttachments)
      }
      return
    }

    void sendPrompt(session.id, promptText, currentAttachments)
  }

  const queuedMessages = session?.queuedMessages ?? []
  const backgroundTasks = session?.backgroundTasks ?? []

  const handleCancelBackgroundTask = async (task: BackgroundTaskItem) => {
    if (!session) return
    await cancelBackgroundTask(session.id, task.id)
  }

  const handleDismissBackgroundTask = async (task: BackgroundTaskItem) => {
    if (!session) return
    await dismissBackgroundTask(session.id, task.id)
  }

  const handleClearCompletedBackgroundTasks = async () => {
    if (!session) return
    await clearCompletedBackgroundTasks(session.id)
  }

  const handleRestoreQueued = async (item: QueuedMessage) => {
    if (!session) return
    const removed = await removeQueuedMessage(session.id, item.id)
    if (!removed) return
    const existing = composerDraft.trim()
    setComposerDraft(existing ? `${item.content}\n${existing}` : item.content)
    if (item.attachments && item.attachments.length > 0) {
      appendAttachments(item.attachments)
    }
    textareaRef.current?.focus()
  }

  const handleSteerQueuedNow = async (item: QueuedMessage) => {
    if (!session) return
    await steerQueuedMessage(session.id, item.id)
  }

  const handleRemoveQueued = async (item: QueuedMessage) => {
    if (!session) return
    await removeQueuedMessage(session.id, item.id)
  }

  // Handle plugin autoSubmit request (main session only)
  const lastNonceRef = useRef(composerAutoSubmitNonce)
  useEffect(() => {
    if (isOverride) return
    if (composerAutoSubmitNonce !== lastNonceRef.current) {
      lastNonceRef.current = composerAutoSubmitNonce
      if (composerDraft.trim()) {
        void executeSubmit(composerDraft)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [composerAutoSubmitNonce, isOverride])

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (activeInlinePicker) {
      const count = activeInlinePicker.options.length
      if (e.key === 'ArrowDown' && count > 0) {
        e.preventDefault()
        setPickerIndex((i) => (i + 1) % count)
        return
      }
      if (e.key === 'ArrowUp' && count > 0) {
        e.preventDefault()
        setPickerIndex((i) => (i - 1 + count) % count)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        if (activeInlinePicker.viaDraft) {
          setSlashDismissed(true)
        } else {
          openInlinePicker(null)
        }
        return
      }
      // Number keys 1-9 quickly select when no search query has been typed yet
      if (
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        /^[1-9]$/.test(e.key) &&
        activeInlinePicker.query === '' &&
        count > 0
      ) {
        const numIdx = Number(e.key) - 1
        if (numIdx < count) {
          e.preventDefault()
          commitInlinePickerSelection(numIdx)
          return
        }
      }
      if (e.key === 'Tab' && count > 0) {
        e.preventDefault()
        if (activeInlinePicker.kind === 'model') {
          const chosen = activeInlinePicker.modelsList?.[pickerIndex]
          if (chosen) {
            openInlinePicker(null)
            setComposerDraft(`/model ${chosen.provider}/${chosen.id}`)
          }
        } else {
          const chosenLevel = activeInlinePicker.levelsList?.[pickerIndex]
          if (chosenLevel) {
            openInlinePicker(null)
            setComposerDraft(`/thinking ${chosenLevel}`)
          }
        }
        return
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault()
        if (count > 0) {
          commitInlinePickerSelection(pickerIndex)
        }
        return
      }
    }

    if (slashPopup) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setSlashIndex((i) => (i + 1) % slashPopup.items.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setSlashIndex((i) => (i - 1 + slashPopup.items.length) % slashPopup.items.length)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setSlashDismissed(true)
        return
      }
      if (e.key === 'Tab') {
        e.preventDefault()
        if (slashPopup.mode === 'args') {
          const picked = slashPopup.items[slashIndex]
          if (picked) {
            setComposerDraft(`/${slashPopup.commandName} ${picked.value}`)
          }
        } else {
          const picked = slashPopup.items[slashIndex]
          if (picked) {
            setComposerDraft(`/${picked.name} `)
          }
        }
        return
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault()
        if (slashPopup.mode === 'args') {
          const picked = slashPopup.items[slashIndex]
          if (picked) {
            void executeSubmit(`/${slashPopup.commandName} ${picked.value}`)
          }
        } else {
          const picked = slashPopup.items[slashIndex]
          if (picked) {
            if (
              picked.source === 'plugin' &&
              (picked.usage?.includes('[') || picked.usage?.includes('<'))
            ) {
              setComposerDraft(`/${picked.name} `)
            } else if (
              (picked.source === 'prompt' || picked.source === 'skill') &&
              picked.argumentHint
            ) {
              setComposerDraft(`/${picked.name} `)
            } else {
              void executeSubmit(`/${picked.name}`)
            }
          }
        }
        return
      }
    }

    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      const isMod = e.ctrlKey || e.metaKey
      if (isStreaming) {
        if (isMod) {
          e.preventDefault()
          void executeSubmit(undefined, alternateStreamMode)
        } else if (!e.shiftKey) {
          e.preventDefault()
          void executeSubmit(undefined, defaultStreamMode)
        }
        return
      }

      if (settings.sendShortcut === 'enter') {
        if (!e.shiftKey) {
          e.preventDefault()
          void executeSubmit()
        }
      } else if (isMod) {
        e.preventDefault()
        void executeSubmit()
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

  return (
    <div className="shrink-0 bg-[var(--bg-canvas)] px-4 pb-4 pt-1 sm:px-6">
      <div ref={composerWrapRef} className="relative mx-auto w-full max-w-[820px]">
        {/* Inline Model / Thinking Option Picker (Screenshot-style numbered card) */}
        {activeInlinePicker && (
          <InlineOptionPicker
            title={activeInlinePicker.title}
            shortcutHint={activeInlinePicker.shortcutHint}
            options={activeInlinePicker.options}
            activeIndex={pickerIndex}
            onActiveIndexChange={setPickerIndex}
            onSelect={(_opt, idx) => commitInlinePickerSelection(idx)}
            emptyText={
              activeInlinePicker.kind === 'model'
                ? '未找到匹配的模型'
                : '当前模型没有匹配的思考强度档位'
            }
          />
        )}

        {/* Slash Command / Argument Completion Popover */}
        {slashPopup && (
          <div
            className="absolute bottom-full left-0 right-0 z-30 mb-2 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1.5 animate-fade-in-up"
            style={{ boxShadow: 'var(--shadow-lg)' }}
          >
            <div className="flex items-center justify-between px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              <span>
                {slashPopup.mode === 'args'
                  ? `/${slashPopup.commandName} 参数补全`
                  : `斜杠命令 · Slash Commands (${slashPopup.items.length})`}
              </span>
              <span className="font-normal">
                ↑↓ 选择 · Tab 补全 · Enter 执行
              </span>
            </div>
            <div ref={slashListRef} className="max-h-64 overflow-y-auto">
              {slashPopup.mode === 'args'
                ? slashPopup.items.map((item, idx) => {
                    const active = idx === slashIndex
                    return (
                      <button
                        key={item.value}
                        type="button"
                        onMouseEnter={() => setSlashIndex(idx)}
                        onClick={() => {
                          void executeSubmit(`/${slashPopup.commandName} ${item.value}`)
                          textareaRef.current?.focus()
                        }}
                        className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition-colors ${
                          active
                            ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                            : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface)]'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="font-mono text-xs font-semibold">
                            {item.label}
                          </div>
                          {item.description && (
                            <div className="mt-0.5 truncate text-[11.5px] text-[var(--text-secondary)]">
                              {item.description}
                            </div>
                          )}
                        </div>
                        <span className="hidden shrink-0 font-mono text-[10.5px] text-[var(--text-muted)] sm:inline">
                          {item.value}
                        </span>
                      </button>
                    )
                  })
                : slashPopup.items.map((cmd, idx) => {
                    const active = idx === slashIndex
                    const badgeLabel =
                      cmd.source === 'plugin'
                        ? (cmd.pluginName ?? '插件')
                        : cmd.source === 'extension'
                          ? 'Pi 扩展'
                          : cmd.source === 'prompt'
                            ? 'Prompt 模板'
                            : cmd.source === 'skill'
                              ? 'Skill'
                              : null
                    return (
                      <button
                        key={`${cmd.source ?? 'builtin'}-${cmd.name}`}
                        type="button"
                        onMouseEnter={() => setSlashIndex(idx)}
                        onClick={() => {
                          if (
                            cmd.source === 'plugin' &&
                            (cmd.usage?.includes('[') || cmd.usage?.includes('<'))
                          ) {
                            setComposerDraft(`/${cmd.name} `)
                            textareaRef.current?.focus()
                          } else if (
                            (cmd.source === 'prompt' || cmd.source === 'skill') &&
                            cmd.argumentHint
                          ) {
                            setComposerDraft(`/${cmd.name} `)
                            textareaRef.current?.focus()
                          } else {
                            void executeSubmit(`/${cmd.name}`)
                          }
                        }}
                        className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition-colors ${
                          active
                            ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                            : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface)]'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs font-semibold">
                              /{cmd.name}
                            </span>
                            {badgeLabel && (
                              <span className="rounded bg-[var(--bg-surface)] px-1.5 py-0.2 text-[10px] font-medium text-[var(--text-secondary)]">
                                {badgeLabel}
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 truncate text-[11.5px] text-[var(--text-secondary)]">
                            {cmd.description}
                          </div>
                        </div>
                        {cmd.usage && (
                          <span className="hidden shrink-0 font-mono text-[10.5px] text-[var(--text-muted)] sm:inline">
                            {cmd.usage}
                          </span>
                        )}
                      </button>
                    )
                  })}
            </div>
          </div>
        )}

        {/* Background Async Tools Dock */}
        <BackgroundTasksDock
          items={backgroundTasks}
          onCancel={handleCancelBackgroundTask}
          onDismiss={handleDismissBackgroundTask}
          onClearCompleted={handleClearCompletedBackgroundTasks}
        />

        {/* Pending Queued Messages Dock */}
        <QueuedMessagesDock
          items={queuedMessages}
          cwd={session?.cwd}
          onSteerNow={handleSteerQueuedNow}
          onEdit={handleRestoreQueued}
          onRemove={handleRemoveQueued}
        />

        {/* Composer Card */}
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

          {/* Quoted Snippets Strip */}
          {quotedItems.length > 0 && (
            <div className="space-y-1.5 border-b border-[var(--border-subtle)] px-3.5 pt-2.5 pb-2">
              {quotedItems.map((q) => (
                <div
                  key={q.id}
                  title={q.text}
                  className="group flex items-start gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs"
                >
                  <Quote className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                  <div className="min-w-0 flex-1">
                    {q.source && (
                      <div className="mb-0.5 truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                        {q.source}
                      </div>
                    )}
                    <div className="line-clamp-2 whitespace-pre-wrap break-words text-[12px] leading-snug text-[var(--text-secondary)]">
                      {q.text}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label="移除引用"
                    title="移除引用"
                    onClick={() => removeComposerQuote(quoteSessionKey, q.id)}
                    className="shrink-0 rounded p-0.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Attachments Strip */}
          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-2 border-b border-[var(--border-subtle)] px-3.5 pt-3 pb-2.5">
              {attachments.map((att) => {
                const isImagePreviewable = att.kind === 'image' && Boolean(att.dataUrl)
                const imageItem = isImagePreviewable
                  ? {
                      src: att.dataUrl!,
                      title: att.name,
                      filePath: att.path,
                      baseDir: session?.cwd,
                      mimeType: att.mimeType,
                      sizeBytes: att.sizeBytes,
                      sessionId: quoteSessionKey
                    }
                  : null
                return (
                  <div
                    key={att.id}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-xs text-[var(--text-primary)]"
                  >
                    {imageItem ? (
                      <button
                        type="button"
                        onClick={() => openImageLightbox(imageItem)}
                        onContextMenu={(e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          openImageContextMenu({
                            x: e.clientX,
                            y: e.clientY,
                            image: imageItem
                          })
                        }}
                        title="点击查看大图，右键更多操作"
                        className="inline-flex items-center gap-1.5 text-left"
                      >
                        <img
                          src={att.dataUrl}
                          alt={att.name}
                          draggable={false}
                          className="h-6 w-6 rounded object-cover"
                        />
                        <span className="max-w-[150px] truncate">{att.name}</span>
                      </button>
                    ) : (
                      <>
                        {att.kind === 'image' ? (
                          <ImageIcon className="h-3.5 w-3.5 text-[var(--accent)]" />
                        ) : (
                          <FileCode className="h-3.5 w-3.5 text-[var(--accent)]" />
                        )}
                        <span className="max-w-[150px] truncate">{att.name}</span>
                      </>
                    )}
                    <button
                      type="button"
                      aria-label={`移除附件 ${att.name}`}
                      onClick={() =>
                        removeComposerAttachment(quoteSessionKey, att.id)
                      }
                      className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )
              })}
            </div>
          )}

          {/* Textarea */}
          <textarea
            ref={textareaRef}
            rows={2}
            value={composerDraft}
            onChange={(e) => {
              const nextVal = e.target.value
              setComposerDraft(nextVal)
              if (inlinePickerMode && nextVal.startsWith('/')) {
                openInlinePicker(null)
              }
              if (slashDismissed && !nextVal.startsWith('/')) {
                setSlashDismissed(false)
              }
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={
              isStreaming
                ? defaultStreamMode === 'follow_up'
                  ? '运行中：Enter 排队发送，Ctrl+Enter 引导插话...'
                  : '运行中：Enter 引导插话，Ctrl+Enter 排队发送...'
                : (placeholderOverride ??
                  '输入指令，键入 / 唤起命令，支持粘贴图片或添加附件...')
            }
            className="block max-h-48 w-full resize-none bg-transparent px-4 pt-3 pb-2 text-sm leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />

          {/* Action Toolbar */}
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
            </div>

            <div className="flex items-center gap-1.5">
              {session && (
                <>
                  {/* Combined Model & Thinking Level Control */}
                  <ModelThinkingControl
                    open={modelThinkingOpen}
                    onOpenChange={(nextOpen) => {
                      setModelThinkingOpen(nextOpen)
                      if (nextOpen) setContextOpen(false)
                    }}
                    model={session.model}
                    models={models}
                    thinkingLevel={session.thinkingLevel}
                    onSelectModel={handleSelectModelAndRemember}
                    onSelectThinking={handleSelectThinkingAndRemember}
                  />

                  {/* Context Usage Pill */}
                  <div ref={contextPopoverRef} className="relative">
                    <button
                      type="button"
                      onClick={() => {
                        setContextOpen((v) => !v)
                        setModelThinkingOpen(false)
                      }}
                      title={`上下文占用 ${formatTokens(session.usage.contextUsed)} / ${formatTokens(session.usage.contextWindow)}`}
                      className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2 font-mono text-xs font-medium transition-colors ${contextTone}`}
                    >
                      <Zap className="h-3 w-3" />
                      <span>{contextPct}%</span>
                    </button>

                  {contextOpen && (
                    <div
                      className="absolute bottom-10 right-0 z-40 w-60 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3 text-xs animate-fade-in-up"
                      style={{ boxShadow: 'var(--shadow-lg)' }}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-[var(--text-primary)]">
                          上下文占用
                        </span>
                        <span className="font-mono font-semibold text-[var(--accent)]">
                          {contextPct}%
                        </span>
                      </div>
                      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-surface)]">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${
                            contextPct >= 85
                              ? 'bg-[var(--status-danger)]'
                              : contextPct >= 65
                                ? 'bg-[var(--status-warning)]'
                                : 'bg-[var(--accent)]'
                          }`}
                          style={{ width: `${Math.max(contextPct, 2)}%` }}
                        />
                      </div>
                      <div className="mt-2 flex items-center justify-between font-mono text-[11px] text-[var(--text-secondary)]">
                        <span>{formatTokens(session.usage.contextUsed)} used</span>
                        <span>{formatTokens(session.usage.contextWindow)} max</span>
                      </div>
                      <div className="mt-2.5 grid grid-cols-2 gap-1.5 border-t border-[var(--border-subtle)] pt-2.5 text-[11px]">
                        <div className="rounded-md bg-[var(--bg-surface)] px-2 py-1">
                          <span className="text-[var(--text-muted)]">In </span>
                          <span className="font-mono text-[var(--text-primary)]">
                            {formatTokens(session.usage.inputTokens)}
                          </span>
                        </div>
                        <div className="rounded-md bg-[var(--bg-surface)] px-2 py-1">
                          <span className="text-[var(--text-muted)]">Out </span>
                          <span className="font-mono text-[var(--text-primary)]">
                            {formatTokens(session.usage.outputTokens)}
                          </span>
                        </div>
                      </div>
                      {session.messages.length > 0 && session.status === 'idle' && (
                        <button
                          type="button"
                          onClick={() => {
                            setContextOpen(false)
                            void compactSession(session.id)
                          }}
                          className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]"
                        >
                          <Layers className="h-3.5 w-3.5 text-[var(--accent)]" />
                          <span>压缩上下文</span>
                        </button>
                      )}
                    </div>
                  )}
                  </div>
                </>
              )}

              {isStreaming ? (
                <button
                  type="button"
                  onClick={() => session && abortSession(session.id)}
                  title="停止生成"
                  aria-label="停止生成"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--status-danger)] text-[var(--accent-foreground)] transition-opacity hover:opacity-85"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void executeSubmit()}
                  disabled={
                    !composerDraft.trim() &&
                    attachments.length === 0 &&
                    quotedItems.length === 0
                  }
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
  )
}
