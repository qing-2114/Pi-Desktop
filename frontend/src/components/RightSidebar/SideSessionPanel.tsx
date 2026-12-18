import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowUp,
  FileCode,
  Image as ImageIcon,
  Layers,
  Link2,
  MessageSquare,
  Paperclip,
  Quote,
  RotateCcw,
  Sparkles,
  Square,
  Upload,
  X
} from 'lucide-react'
import type {
  AssistantMessage,
  Attachment,
  ChatMessage,
  MessageSendMode,
  QueuedMessage
} from '@/types/models'
import { useAppStore } from '@/stores/app-store'
import { useRightPanelStore } from '@/stores/right-panel-store'
import { getDesktopAPI } from '@/services/desktop-client'
import {
  abortSession,
  cancelBackgroundTask,
  clearCompletedBackgroundTasks,
  dismissBackgroundTask,
  followUpSession,
  removeQueuedMessage,
  sendPrompt,
  steerQueuedMessage,
  steerSession
} from '@/services/session-runtime'
import { MarkdownRenderer } from '@/components/ChatView/MarkdownRenderer'
import { ProcessGroup, type ProcessStepBlock } from '@/components/ChatView/ProcessGroup'
import {
  openImageContextMenu,
  openImageLightbox,
  type ImageLightboxItem
} from '@/components/common/ImageLightbox'
import { SelectionQuoteBar } from '@/components/ChatView/SelectionQuoteBar'
import { BackgroundTasksDock } from '@/components/Composer/BackgroundTasksDock'
import { ModelThinkingControl } from '@/components/Composer/ModelThinkingControl'
import { QueuedMessagesDock } from '@/components/Composer/QueuedMessagesDock'
import {
  extractDroppedAttachments,
  filesToAttachments,
  formatQuotedPrompt,
  handleComposerPaste,
  hasDraggableFiles,
  registerComposerPasteTarget
} from '@/utils/clipboard'

type Segment =
  | { kind: 'process'; id: string; blocks: ProcessStepBlock[] }
  | {
      kind: 'single'
      id: string
      block: Exclude<AssistantMessage['blocks'][number], ProcessStepBlock>
    }

function groupBlocks(blocks: AssistantMessage['blocks']): Segment[] {
  const segs: Segment[] = []
  let proc: ProcessStepBlock[] = []
  const flush = () => {
    if (proc.length > 0) {
      segs.push({ kind: 'process', id: `sp-${proc[0].blockId}`, blocks: proc })
      proc = []
    }
  }
  for (const b of blocks) {
    if (b.type === 'thinking' || b.type === 'tool_call') {
      proc.push(b)
    } else {
      flush()
      segs.push({ kind: 'single', id: b.blockId, block: b })
    }
  }
  flush()
  return segs
}

function CompactMessage({
  msg,
  sessionId,
  cwd,
  onAddImageToChat
}: {
  msg: ChatMessage
  sessionId: string
  cwd: string
  onAddImageToChat?: (attachment: Attachment) => void
}) {
  if (msg.role === 'user') {
    const allAttachments = msg.attachments ?? []
    const imageAttachments = allAttachments.filter(
      (att): att is Attachment & { dataUrl: string } =>
        att.kind === 'image' && Boolean(att.dataUrl)
    )
    const otherAttachments = allAttachments.filter(
      (att) => !(att.kind === 'image' && Boolean(att.dataUrl))
    )
    const lightboxItems: ImageLightboxItem[] = imageAttachments.map((att) => ({
      src: att.dataUrl,
      title: att.name,
      filePath: att.path,
      baseDir: cwd,
      mimeType: att.mimeType,
      sizeBytes: att.sizeBytes,
      onAddToChat: onAddImageToChat
    }))
    const hasText = msg.content.trim().length > 0

    return (
      <div className="flex flex-col items-end">
        <div className="flex max-w-[88%] flex-col items-end gap-1.5">
          {imageAttachments.length > 0 && (
            <div className="flex flex-wrap justify-end gap-1.5">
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
                  className="h-20 w-20 cursor-zoom-in overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xs transition-all hover:border-[var(--border-strong)] hover:brightness-105"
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
            <div className="w-fit max-w-full rounded-[20px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[13px] leading-relaxed text-[var(--text-primary)]">
              {hasText && (
                <div className="whitespace-pre-wrap break-words">{msg.content}</div>
              )}
              {otherAttachments.length > 0 && (
                <div className={`${hasText ? 'mt-2' : ''} flex flex-wrap gap-1.5`}>
                  {otherAttachments.map((att) => (
                    <button
                      key={att.id}
                      type="button"
                      onClick={() => {
                        if (att.path) {
                          void useRightPanelStore
                            .getState()
                            .openFilePreview(att.path, { baseDir: cwd })
                        }
                      }}
                      title="点击预览附件"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                    >
                      {att.kind === 'image' ? (
                        <ImageIcon className="h-3 w-3 text-[var(--accent)]" />
                      ) : (
                        <FileCode className="h-3 w-3 text-[var(--accent)]" />
                      )}
                      <span className="max-w-[130px] truncate">{att.name}</span>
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

  if (msg.role === 'system') {
    return (
      <div className="flex justify-center py-0.5">
        <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)]">
          {msg.kind === 'compaction' ? (
            <Layers className="h-3 w-3 text-[var(--accent)]" />
          ) : msg.kind === 'warning' ? (
            <AlertTriangle className="h-3 w-3 text-[var(--status-warning)]" />
          ) : (
            <Sparkles className="h-3 w-3 text-[var(--accent)]" />
          )}
          <span>{msg.content}</span>
        </div>
      </div>
    )
  }

  if (msg.blocks.length === 0) {
    return (
      <div className="flex items-center gap-2 py-1 text-xs text-[var(--text-muted)]">
        <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)] animate-pulse-dot" />
        <span>正在基于主会话上下文响应...</span>
      </div>
    )
  }

  const segs = groupBlocks(msg.blocks)
  const isTurnStreaming = !msg.completedAt
  return (
    <div className="min-w-0 space-y-1.5 text-[13px]">
      {segs.map((seg, idx) => {
        if (seg.kind === 'process') {
          return (
            <ProcessGroup
              key={seg.id}
              blocks={seg.blocks}
              sessionId={sessionId}
              cwd={cwd}
              isTurnStreaming={isTurnStreaming && idx === segs.length - 1}
            />
          )
        }
        const { block } = seg
        if (block.type === 'error') {
          return (
            <div
              key={block.blockId}
              className="flex items-start gap-2 rounded-xl border border-[var(--status-danger-soft)] bg-[var(--status-danger-soft)] px-3 py-2 text-xs text-[var(--status-danger)]"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{block.message}</span>
            </div>
          )
        }
        return (
          <MarkdownRenderer
            key={block.blockId}
            content={block.content}
            isStreaming={block.isStreaming}
            cwd={cwd}
          />
        )
      })}
    </div>
  )
}

const QUICK_PROMPTS = [
  '总结一下主会话目前的重点和结论',
  '解释主会话里提到的关键实现细节',
  '检查主会话当前方案有没有遗漏或潜在风险'
]

export function SideSessionPanel() {
  const { sessions, activeSessionId, models, settings, pushToast } = useAppStore()
  const {
    sideSessionsByParent,
    sideQuotesByParent,
    sideFocusNonce,
    ensureSideSession,
    resetSideSession,
    setSideSessionModel,
    setSideSessionThinking,
    sendMockSidePrompt,
    removeSideQuote,
    clearSideQuotes
  } = useRightPanelStore()

  const mainSession = activeSessionId ? sessions[activeSessionId] : undefined
  const sideSession = activeSessionId
    ? sideSessionsByParent[activeSessionId]
    : undefined
  const parentQuoteKey = activeSessionId || '__default__'
  const quotedItems = sideQuotesByParent[parentQuoteKey] ?? []

  const [modelOpen, setModelOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [isDragOver, setIsDragOver] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  const messagesScrollRef = useRef<HTMLDivElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const composerCardRef = useRef<HTMLDivElement>(null)
  const dragDepthRef = useRef(0)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const appendAttachments = useCallback((items: Attachment[]) => {
    if (!items.length) return
    setAttachments((prev) => [...prev, ...items])
  }, [])

  // Register side-chat composer card for right-click Paste (text / image / files)
  useEffect(() => {
    return registerComposerPasteTarget(composerCardRef.current, {
      getTextarea: () => textareaRef.current,
      onAttachments: appendAttachments
    })
  }, [appendAttachments])

  // Focus textarea whenever text is quoted into SideSessionPanel
  const lastSideFocusNonceRef = useRef(sideFocusNonce)
  useEffect(() => {
    if (sideFocusNonce !== lastSideFocusNonceRef.current) {
      lastSideFocusNonceRef.current = sideFocusNonce
      window.requestAnimationFrame(() => {
        textareaRef.current?.focus()
      })
    }
  }, [sideFocusNonce])

  // Also focus textarea on mount if quotes are already waiting
  useEffect(() => {
    if (quotedItems.length > 0) {
      window.requestAnimationFrame(() => {
        textareaRef.current?.focus()
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'auto' })
  }, [sideSession?.messages, sideSession?.status, activeSessionId])

  const isStreaming =
    sideSession?.status === 'streaming' || sideSession?.status === 'waiting_ui'

  const effectiveModel =
    sideSession?.model ??
    mainSession?.model ??
    models.find((m) => m.isDefault) ??
    models[0]

  const effectiveThinking =
    sideSession?.thinkingLevel ?? mainSession?.thinkingLevel ?? 'medium'

  const defaultStreamMode: MessageSendMode =
    settings.defaultMessageSendMode === 'follow_up' ? 'follow_up' : 'steer'
  const alternateStreamMode: MessageSendMode =
    defaultStreamMode === 'steer' ? 'follow_up' : 'steer'

  const handleSubmit = async (
    overrideText?: string,
    streamMode: MessageSendMode = defaultStreamMode
  ) => {
    const raw = (overrideText ?? draft).trim()
    const useQuotes = overrideText === undefined ? quotedItems : []
    const currentAttachments = overrideText === undefined ? [...attachments] : []
    if (!raw && currentAttachments.length === 0 && useQuotes.length === 0) return
    if (!mainSession || submitting) return

    const finalText = formatQuotedPrompt(useQuotes, raw)
    setDraft('')
    if (overrideText === undefined) {
      setAttachments([])
      if (useQuotes.length > 0) {
        clearSideQuotes(parentQuoteKey)
      }
    }
    setSubmitting(true)
    try {
      const promptText = finalText || '请查看我发送的附件'
      const api = getDesktopAPI()
      if (!api) {
        await sendMockSidePrompt(mainSession, promptText, currentAttachments)
        return
      }

      const target = sideSession ?? (await ensureSideSession(mainSession))
      if (!target) return

      if (isStreaming && target.id === sideSession?.id) {
        if (streamMode === 'follow_up') {
          await followUpSession(target.id, promptText, currentAttachments)
        } else {
          await steerSession(target.id, promptText, currentAttachments)
        }
        return
      }
      await sendPrompt(target.id, promptText, currentAttachments)
    } finally {
      setSubmitting(false)
    }
  }

  const sideQueuedMessages = sideSession?.queuedMessages ?? []

  const handleRestoreSideQueued = async (item: QueuedMessage) => {
    if (!sideSession) return
    const removed = await removeQueuedMessage(sideSession.id, item.id)
    if (!removed) return
    const existing = draft.trim()
    setDraft(existing ? `${item.content}\n${existing}` : item.content)
    if (item.attachments && item.attachments.length > 0) {
      appendAttachments(item.attachments)
    }
    textareaRef.current?.focus()
  }

  const handleSteerSideQueuedNow = async (item: QueuedMessage) => {
    if (!sideSession) return
    await steerQueuedMessage(sideSession.id, item.id)
  }

  const handleRemoveSideQueued = async (item: QueuedMessage) => {
    if (!sideSession) return
    await removeQueuedMessage(sideSession.id, item.id)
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

  const handleSelectModel = async (m: (typeof models)[number]) => {
    if (!mainSession) return
    if (!sideSession) {
      const created = await ensureSideSession(mainSession)
      if (!created) return
    }
    setSideSessionModel(mainSession.id, m)
  }

  const handleSelectThinking = async (level: typeof effectiveThinking) => {
    if (!mainSession) return
    if (!sideSession) {
      const created = await ensureSideSession(mainSession)
      if (!created) return
    }
    setSideSessionThinking(mainSession.id, level)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* Side Inquiry Context Banner (no project-folder persistence) */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-3 py-2 select-none">
        <div className="flex min-w-0 items-center gap-1.5 text-xs">
          <span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full border border-sky-500/35 bg-sky-500/12 px-2 text-[10.5px] font-medium text-sky-400">
            <Link2 className="h-3 w-3" />
            <span>已同步主会话</span>
          </span>
          <span
            className="truncate text-[11.5px] font-medium text-[var(--text-primary)]"
            title={mainSession?.title}
          >
            {mainSession?.title ?? '未选中主会话'}
          </span>
          {mainSession && (
            <span className="shrink-0 font-mono text-[10.5px] text-[var(--text-muted)]">
              ({mainSession.messages.length} 条)
            </span>
          )}
        </div>

        <button
          type="button"
          disabled={!sideSession || sideSession.messages.length === 0}
          onClick={() => mainSession && void resetSideSession(mainSession.id)}
          title="清空当前临时侧边询问"
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] disabled:opacity-35"
        >
          <RotateCcw className="h-3 w-3" />
          <span>清空</span>
        </button>
      </div>

      {/* Messages Area */}
      <div
        ref={messagesScrollRef}
        data-quote-area="side-chat"
        data-quote-session-id={activeSessionId || undefined}
        className="flex-1 overflow-y-auto px-3.5 py-4"
      >
        {!sideSession || sideSession.messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3.5 text-center select-none">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]">
              <MessageSquare className="h-5 w-5" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium text-[var(--text-primary)]">
                临时侧边询问
              </p>
              <p className="max-w-[270px] text-xs leading-relaxed text-[var(--text-muted)]">
                自动感知当前主会话的全部对话内容，随时追问细节、查漏补缺；本询问仅临时存在，不会保存到左侧项目会话列表。
              </p>
            </div>
            {mainSession && (
              <div className="mt-1 flex w-full max-w-[280px] flex-col gap-1.5">
                {QUICK_PROMPTS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => void handleSubmit(q)}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-left text-[11.5px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
                  >
                    {q}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            {sideSession.messages.map((m) => (
              <CompactMessage
                key={m.id}
                msg={m}
                sessionId={sideSession.id}
                cwd={sideSession.cwd}
                onAddImageToChat={(att) => {
                  appendAttachments([att])
                  window.requestAnimationFrame(() => textareaRef.current?.focus())
                }}
              />
            ))}
            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {/* Selection Floating Bar for Side Messages */}
      <SelectionQuoteBar
        containerRef={messagesScrollRef}
        sessionId={activeSessionId || undefined}
      />

      {/* Compact Composer */}
      <div className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
        <BackgroundTasksDock
          compact
          items={sideSession?.backgroundTasks ?? []}
          onCancel={async (task) => {
            if (!sideSession) return
            await cancelBackgroundTask(sideSession.id, task.id)
          }}
          onDismiss={async (task) => {
            if (!sideSession) return
            await dismissBackgroundTask(sideSession.id, task.id)
          }}
          onClearCompleted={async () => {
            if (!sideSession) return
            await clearCompletedBackgroundTasks(sideSession.id)
          }}
        />
        <QueuedMessagesDock
          compact
          items={sideQueuedMessages}
          cwd={sideSession?.cwd ?? mainSession?.cwd}
          onSteerNow={handleSteerSideQueuedNow}
          onEdit={handleRestoreSideQueued}
          onRemove={handleRemoveSideQueued}
        />
        <div
          ref={composerCardRef}
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`relative rounded-xl border transition-colors ${
            isDragOver
              ? 'border-[var(--accent)] bg-[var(--bg-canvas)] ring-2 ring-[var(--accent-soft)]'
              : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] focus-within:border-[var(--accent-border)] focus-within:bg-[var(--bg-canvas)]'
          }`}
        >
          {isDragOver && (
            <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-xl bg-[var(--bg-canvas)]/88 backdrop-blur-[2px]">
              <div className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-[var(--accent-border)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--text-primary)] shadow-sm">
                <Upload className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>松开添加附件</span>
              </div>
            </div>
          )}

          {/* Quoted Snippets Strip */}
          {quotedItems.length > 0 && (
            <div className="space-y-1.5 border-b border-[var(--border-subtle)] px-2.5 pt-2 pb-1.5">
              {quotedItems.map((q) => (
                <div
                  key={q.id}
                  title={q.text}
                  className="flex items-start gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1.5 text-[11.5px]"
                >
                  <Quote className="mt-0.5 h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                  <div className="min-w-0 flex-1">
                    {q.source && (
                      <div className="mb-0.5 truncate font-mono text-[10px] text-[var(--text-muted)]">
                        {q.source}
                      </div>
                    )}
                    <div className="line-clamp-2 whitespace-pre-wrap break-words leading-snug text-[var(--text-secondary)]">
                      {q.text}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label="移除引用"
                    title="移除引用"
                    onClick={() => removeSideQuote(parentQuoteKey, q.id)}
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
            <div className="flex flex-wrap gap-1.5 border-b border-[var(--border-subtle)] px-2.5 pt-2 pb-1.5">
              {attachments.map((att) => (
                <div
                  key={att.id}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--text-primary)]"
                >
                  {att.kind === 'image' && att.dataUrl ? (
                    <img
                      src={att.dataUrl}
                      alt={att.name}
                      className="h-4 w-4 rounded object-cover"
                    />
                  ) : att.kind === 'image' ? (
                    <ImageIcon className="h-3 w-3 text-[var(--accent)]" />
                  ) : (
                    <FileCode className="h-3 w-3 text-[var(--accent)]" />
                  )}
                  <span className="max-w-[120px] truncate">{att.name}</span>
                  <button
                    type="button"
                    aria-label={`移除附件 ${att.name}`}
                    onClick={() =>
                      setAttachments((prev) => prev.filter((a) => a.id !== att.id))
                    }
                    className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <textarea
            ref={textareaRef}
            rows={2}
            value={draft}
            disabled={!mainSession}
            onChange={(e) => setDraft(e.target.value)}
            onPaste={handlePaste}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                const isMod = e.ctrlKey || e.metaKey
                if (isStreaming) {
                  if (isMod) {
                    e.preventDefault()
                    void handleSubmit(undefined, alternateStreamMode)
                  } else if (!e.shiftKey) {
                    e.preventDefault()
                    void handleSubmit(undefined, defaultStreamMode)
                  }
                  return
                }
                if (!e.shiftKey) {
                  e.preventDefault()
                  void handleSubmit()
                }
              }
            }}
            placeholder={
              isStreaming
                ? defaultStreamMode === 'follow_up'
                  ? '运行中：Enter 排队发送，Ctrl+Enter 引导插话...'
                  : '运行中：Enter 引导插话，Ctrl+Enter 排队发送...'
                : '基于主会话上下文临时提问... (支持粘贴图片/文件或拖拽附件)'
            }
            className="block max-h-36 w-full resize-none bg-transparent px-3 pt-2.5 pb-1.5 text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />
          <div className="flex items-center justify-between gap-2 px-2 pb-2 pt-0.5">
            <div className="flex items-center gap-1.5">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  const files = e.target.files
                  if (files && files.length > 0) {
                    void filesToAttachments(files).then(appendAttachments)
                  }
                  e.target.value = ''
                }}
              />
              <button
                type="button"
                disabled={!mainSession}
                onClick={() => fileInputRef.current?.click()}
                title="添加文件或图片附件"
                aria-label="添加文件或图片附件"
                className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-35"
              >
                <Paperclip className="h-3 w-3" />
                <span>附件</span>
              </button>
            </div>
            <div className="flex items-center gap-1.5">
              {mainSession && (
                <ModelThinkingControl
                  open={modelOpen}
                  onOpenChange={setModelOpen}
                  model={effectiveModel}
                  models={models}
                  thinkingLevel={effectiveThinking}
                  onSelectModel={(m) => void handleSelectModel(m)}
                  onSelectThinking={(lvl) => void handleSelectThinking(lvl)}
                />
              )}
              {isStreaming && sideSession ? (
                <button
                  type="button"
                  onClick={() => void abortSession(sideSession.id)}
                  title="停止生成"
                  aria-label="停止生成"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--status-danger)] text-[var(--accent-foreground)]"
                >
                  <Square className="h-3 w-3 fill-current" />
                </button>
              ) : (
                <button
                  type="button"
                  disabled={
                    (!draft.trim() &&
                      attachments.length === 0 &&
                      quotedItems.length === 0) ||
                    !mainSession ||
                    submitting
                  }
                  onClick={() => void handleSubmit()}
                  title="发送侧边询问"
                  aria-label="发送侧边询问"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--accent-foreground)] transition-opacity disabled:opacity-35"
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
