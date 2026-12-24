import { memo, useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowDown,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode,
  Image as ImageIcon,
  Layers,
  Loader2,
  Pencil,
  Sparkles,
  X
} from 'lucide-react'
import type {
  AssistantMessage,
  Attachment,
  ChatMessage,
  SessionDetail,
  SystemNoticeMessage,
  UserMessage
} from '@/types/models'
import { useAppStore } from '@/stores/app-store'
import { useRightPanelStore } from '@/stores/right-panel-store'
import { editUserMessage } from '@/services/session-runtime'
import { PiLogo } from '@/components/common/PiLogo'
import {
  openImageContextMenu,
  openImageLightbox,
  type ImageLightboxItem
} from '@/components/common/ImageLightbox'
import { MarkdownRenderer } from './MarkdownRenderer'
import { ProcessGroup, type ProcessStepBlock } from './ProcessGroup'
import { SelectionQuoteBar } from './SelectionQuoteBar'
import { formatElapsedDuration, formatMessageTime } from '@/utils/format'

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // fall through to legacy fallback
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    ta.style.pointerEvents = 'none'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch {
    return false
  }
}

const UserMessageView = memo(function UserMessageView({
  msg,
  userMessageIndex,
  sessionId,
  cwd,
  canEdit,
  isEditing,
  onStartEdit,
  onCancelEdit,
  onSubmitEdit
}: {
  msg: UserMessage
  userMessageIndex: number
  sessionId: string
  cwd: string
  canEdit: boolean
  isEditing: boolean
  onStartEdit: (messageId: string) => void
  onCancelEdit: () => void
  onSubmitEdit: (
    msg: UserMessage,
    userMessageIndex: number,
    nextText: string,
    nextAttachments?: Attachment[]
  ) => Promise<boolean>
}) {
  const sendShortcut = useAppStore((s) => s.settings.sendShortcut)
  const [copied, setCopied] = useState(false)
  const [bgExpanded, setBgExpanded] = useState(false)
  const [draft, setDraft] = useState(msg.content)
  const [draftAttachments, setDraftAttachments] = useState<Attachment[]>(
    msg.attachments ?? []
  )
  const [submitting, setSubmitting] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const copyTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

  // Initialize edit draft and focus textarea when entering edit mode
  useEffect(() => {
    if (!isEditing) {
      setSubmitting(false)
      return
    }
    setDraft(msg.content)
    setDraftAttachments(msg.attachments ?? [])
    const raf = window.requestAnimationFrame(() => {
      const el = textareaRef.current
      if (!el) return
      el.focus()
      const len = el.value.length
      el.setSelectionRange(len, len)
      el.style.height = 'auto'
      el.style.height = `${Math.min(el.scrollHeight, 320)}px`
    })
    return () => window.cancelAnimationFrame(raf)
  }, [isEditing, msg.content, msg.attachments])

  // Auto-resize edit textarea as draft changes
  useEffect(() => {
    if (!isEditing) return
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 320)}px`
  }, [draft, isEditing])

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(msg.content)
    if (!ok) return
    setCopied(true)
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current)
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopied(false)
      copyTimerRef.current = null
    }, 1800)
  }

  const canSubmitEdit =
    !submitting && (draft.trim().length > 0 || draftAttachments.length > 0)

  const handleConfirmEdit = async () => {
    if (!canSubmitEdit) return
    setSubmitting(true)
    try {
      const ok = await onSubmitEdit(
        msg,
        userMessageIndex,
        draft.trim(),
        draftAttachments.length > 0 ? draftAttachments : undefined
      )
      if (!ok) {
        setSubmitting(false)
      }
    } catch {
      setSubmitting(false)
    }
  }

  const handleEditKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      if (!submitting) onCancelEdit()
      return
    }
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      const isMod = e.ctrlKey || e.metaKey
      if (isMod || (sendShortcut === 'enter' && !e.shiftKey)) {
        e.preventDefault()
        void handleConfirmEdit()
      }
    }
  }

  if (isEditing) {
    return (
      <div className="flex justify-end">
        <div className="w-full rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-4 pt-3 pb-3 shadow-xs transition-colors focus-within:border-[var(--accent-border)]">
          <textarea
            ref={textareaRef}
            rows={1}
            value={draft}
            disabled={submitting}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleEditKeyDown}
            placeholder="编辑消息内容..."
            className="block max-h-[320px] w-full resize-none overflow-y-auto bg-transparent text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none disabled:opacity-60"
            style={{
              fontSize: 'var(--chat-font-size, 14.5px)',
              lineHeight: 'var(--chat-line-height, 1.65)'
            }}
          />

          {draftAttachments.length > 0 && (
            <div className="mt-2.5 flex flex-wrap gap-2">
              {draftAttachments.map((att) => (
                <div
                  key={att.id}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-xs text-[var(--text-secondary)]"
                >
                  {att.kind === 'image' && att.dataUrl ? (
                    <img
                      src={att.dataUrl}
                      alt={att.name}
                      className="h-5 w-5 rounded object-cover"
                    />
                  ) : att.kind === 'image' ? (
                    <ImageIcon className="h-3.5 w-3.5 text-[var(--accent)]" />
                  ) : (
                    <FileCode className="h-3.5 w-3.5 text-[var(--accent)]" />
                  )}
                  <span className="max-w-[160px] truncate">{att.name}</span>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() =>
                      setDraftAttachments((prev) =>
                        prev.filter((item) => item.id !== att.id)
                      )
                    }
                    title="移除附件"
                    aria-label={`移除附件 ${att.name}`}
                    className="ml-0.5 rounded p-0.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] disabled:opacity-40"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="mt-3 flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={onCancelEdit}
              className="rounded-full bg-[var(--bg-surface-hover)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--border-subtle)] disabled:opacity-45"
            >
              取消
            </button>
            <button
              type="button"
              disabled={!canSubmitEdit}
              onClick={() => void handleConfirmEdit()}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 py-1.5 text-xs font-medium text-[var(--accent-foreground)] transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              {submitting && <Loader2 className="h-3 w-3 animate-spin" />}
              <span>发送</span>
            </button>
          </div>
        </div>
      </div>
    )
  }

  const timeLabel = formatMessageTime(msg.createdAt)

  if (msg.deliveryMode === 'background_task') {
    const firstLine =
      msg.content
        .split('\n')
        .map((line) => line.trim())
        .find(Boolean) || '后台异步工具执行完成'
    return (
      <div className="flex justify-center">
        <div className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 text-xs text-[var(--text-secondary)]">
          <button
            type="button"
            onClick={() => setBgExpanded((prev) => !prev)}
            className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors hover:text-[var(--text-primary)]"
          >
            <span className="flex min-w-0 items-center gap-2">
              {bgExpanded ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
              )}
              <span className="shrink-0 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent)]">
                后台回调
              </span>
              <span className="truncate font-medium text-[var(--text-primary)]">
                {firstLine}
              </span>
            </span>
            {timeLabel && (
              <span className="shrink-0 tabular-nums text-[11px] text-[var(--text-muted)]">
                {timeLabel}
              </span>
            )}
          </button>

          {bgExpanded && (
            <div className="border-t border-[var(--border-subtle)] px-3 py-2.5">
              <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                {msg.content}
              </pre>
              {msg.attachments && msg.attachments.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {msg.attachments.map((att) => {
                    const imgItem: ImageLightboxItem | null =
                      att.kind === 'image' && att.dataUrl
                        ? {
                            src: att.dataUrl,
                            title: att.name,
                            filePath: att.path,
                            baseDir: cwd,
                            mimeType: att.mimeType,
                            sizeBytes: att.sizeBytes,
                            sessionId
                          }
                        : null
                    return (
                      <button
                        key={att.id}
                        type="button"
                        onClick={() => {
                          if (imgItem) {
                            openImageLightbox(imgItem)
                          }
                        }}
                        onContextMenu={(e) => {
                          if (!imgItem) return
                          e.preventDefault()
                          e.stopPropagation()
                          openImageContextMenu({
                            x: e.clientX,
                            y: e.clientY,
                            image: imgItem
                          })
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-xs text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                      >
                        {att.kind === 'image' && att.dataUrl ? (
                          <img
                            src={att.dataUrl}
                            alt={att.name}
                            draggable={false}
                            className="h-5 w-5 rounded object-cover"
                          />
                        ) : (
                          <ImageIcon className="h-3.5 w-3.5 text-[var(--accent)]" />
                        )}
                        <span className="max-w-[160px] truncate">{att.name}</span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    )
  }

  const allAttachments = msg.attachments ?? []
  const imageAttachments = allAttachments.filter(
    (att): att is Attachment & { dataUrl: string } =>
      att.kind === 'image' && Boolean(att.dataUrl)
  )
  const otherAttachments = allAttachments.filter(
    (att) => !(att.kind === 'image' && Boolean(att.dataUrl))
  )
  const imageLightboxItems: ImageLightboxItem[] = imageAttachments.map((att) => ({
    src: att.dataUrl,
    title: att.name,
    filePath: att.path,
    baseDir: cwd,
    mimeType: att.mimeType,
    sizeBytes: att.sizeBytes,
    sessionId
  }))
  const hasText = msg.content.trim().length > 0

  return (
    <div className="group flex flex-col items-end">
      <div className="flex max-w-[82%] flex-col items-end gap-2">
        {msg.deliveryMode && msg.deliveryMode !== 'normal' && (
          <div className="flex justify-end">
            <span
              className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                msg.deliveryMode === 'steer'
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'bg-[var(--status-warning-soft)] text-[var(--status-warning)]'
              }`}
            >
              {msg.deliveryMode === 'steer' ? 'Steer · 运行中插话' : 'Follow-up · 排队追问'}
            </span>
          </div>
        )}

        {imageAttachments.length > 0 && (
          <div className="flex flex-wrap justify-end gap-2">
            {imageAttachments.map((att, idx) => (
              <button
                key={att.id}
                type="button"
                onClick={() => openImageLightbox(imageLightboxItems, idx)}
                onContextMenu={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  openImageContextMenu({
                    x: e.clientX,
                    y: e.clientY,
                    image: imageLightboxItems[idx]
                  })
                }}
                title={`${att.name}（点击查看大图，右键更多操作）`}
                className="group/thumb relative h-[88px] w-[88px] cursor-zoom-in overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xs transition-all hover:border-[var(--border-strong)] hover:brightness-105"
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
          <div className="w-fit max-w-full rounded-[22px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5 text-[var(--text-primary)] shadow-xs">
            {hasText && (
              <div
                className="whitespace-pre-wrap break-words"
                style={{
                  fontSize: 'var(--chat-font-size, 14.5px)',
                  lineHeight: 'var(--chat-line-height, 1.65)'
                }}
              >
                {msg.content}
              </div>
            )}
            {otherAttachments.length > 0 && (
              <div className={`${hasText ? 'mt-2.5' : ''} flex flex-wrap gap-2`}>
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
                    title="点击在右侧边栏预览"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-xs text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                  >
                    {att.kind === 'image' ? (
                      <ImageIcon className="h-3.5 w-3.5 text-[var(--accent)]" />
                    ) : (
                      <FileCode className="h-3.5 w-3.5 text-[var(--accent)]" />
                    )}
                    <span className="max-w-[160px] truncate">{att.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Hover action bar: timestamp + copy + edit */}
      <div
        className={`mt-1 -mb-3 flex h-6 items-center justify-end gap-1 transition-opacity duration-150 ${
          copied
            ? 'opacity-100'
            : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
        }`}
      >
        {timeLabel && (
          <span className="mr-1 select-none text-[11.5px] tabular-nums text-[var(--text-muted)]">
            {timeLabel}
          </span>
        )}
        <button
          type="button"
          onClick={() => void handleCopy()}
          title={copied ? '已复制' : '复制'}
          aria-label={copied ? '已复制' : '复制消息'}
          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
        >
          {copied ? (
            <Check className="h-3.5 w-3.5 text-[var(--text-primary)]" />
          ) : (
            <Copy className="h-3.5 w-3.5" />
          )}
        </button>
        {canEdit && (
          <button
            type="button"
            onClick={() => onStartEdit(msg.id)}
            title="编辑"
            aria-label="编辑消息"
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  )
})

type RenderSegment =
  | { kind: 'process'; id: string; blocks: ProcessStepBlock[] }
  | { kind: 'single'; id: string; block: Exclude<AssistantMessage['blocks'][number], ProcessStepBlock> }

function groupAssistantBlocks(blocks: AssistantMessage['blocks']): RenderSegment[] {
  const segments: RenderSegment[] = []
  let currentProcess: ProcessStepBlock[] = []

  const flushProcess = () => {
    if (currentProcess.length > 0) {
      segments.push({
        kind: 'process',
        id: `proc-${currentProcess[0].blockId}`,
        blocks: currentProcess
      })
      currentProcess = []
    }
  }

  for (const block of blocks) {
    if (block.type === 'thinking' || block.type === 'tool_call') {
      currentProcess.push(block)
    } else {
      flushProcess()
      segments.push({ kind: 'single', id: block.blockId, block })
    }
  }
  flushProcess()

  return segments
}

function renderSegments(
  segments: RenderSegment[],
  sessionId: string,
  cwd: string,
  isTurnStreaming = false
) {
  return segments.map((seg, idx) => {
    const isLatestSegment = idx === segments.length - 1
    if (seg.kind === 'process') {
      return (
        <ProcessGroup
          key={seg.id}
          blocks={seg.blocks}
          sessionId={sessionId}
          cwd={cwd}
          isTurnStreaming={isTurnStreaming && isLatestSegment}
        />
      )
    }
    const { block } = seg
    if (block.type === 'error') {
      return (
        <div
          key={block.blockId}
          className="my-2 flex items-start gap-2.5 rounded-xl border border-[var(--status-danger-soft)] bg-[var(--status-danger-soft)] px-3.5 py-2.5 text-xs text-[var(--status-danger)]"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <div className="font-semibold">执行出错</div>
            <div className="mt-0.5 opacity-90">{block.message}</div>
          </div>
        </div>
      )
    }
    return (
      <div key={block.blockId} className="pt-1">
        <MarkdownRenderer
          content={block.content}
          isStreaming={block.isStreaming}
          cwd={cwd}
        />
      </div>
    )
  })
}

const AssistantMessageView = memo(function AssistantMessageView({
  msg,
  sessionId,
  cwd
}: {
  msg: AssistantMessage
  sessionId: string
  cwd: string
}) {
  const isCompleted = Boolean(msg.completedAt)
  const [traceExpanded, setTraceExpanded] = useState(false)

  // Auto-collapse intermediate streaming trace once the turn finishes
  useEffect(() => {
    if (isCompleted) {
      setTraceExpanded(false)
    }
  }, [isCompleted])

  if (msg.blocks.length === 0) {
    if (isCompleted) return null
    return (
      <div className="flex items-center gap-2 py-2 text-xs text-[var(--text-muted)] animate-fade-pulse">
        <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)] animate-pulse-dot" />
        <span>正在响应...</span>
      </div>
    )
  }

  // While actively streaming, show the full live timeline uncollapsed
  if (!isCompleted) {
    const liveSegments = groupAssistantBlocks(msg.blocks)
    return (
      <div className="min-w-0 space-y-1.5">
        {renderSegments(liveSegments, sessionId, cwd, true)}
      </div>
    )
  }

  // Once completed, split into [traceBlocks before final answer/error] + [finalBlocks]
  // Never hide error blocks inside the collapsed trace!
  let lastFinalIdx = -1
  for (let i = msg.blocks.length - 1; i >= 0; i--) {
    if (msg.blocks[i].type === 'text' || msg.blocks[i].type === 'error') {
      lastFinalIdx = i
      break
    }
  }

  const rawTrace =
    lastFinalIdx > 0
      ? msg.blocks.slice(0, lastFinalIdx)
      : lastFinalIdx === -1
        ? msg.blocks
        : []
  const errorBlocksFromTrace = rawTrace.filter((b) => b.type === 'error')
  const traceBlocks = rawTrace.filter((b) => b.type !== 'error')
  const finalBlocks = [
    ...errorBlocksFromTrace,
    ...(lastFinalIdx >= 0 ? msg.blocks.slice(lastFinalIdx) : [])
  ]
  const hasTrace = traceBlocks.length > 0

  const traceSegments = groupAssistantBlocks(traceBlocks)
  const finalSegments = groupAssistantBlocks(finalBlocks)

  const elapsedMs =
    msg.completedAt && msg.createdAt
      ? Math.max(1000, msg.completedAt - msg.createdAt)
      : 1000

  return (
    <div className="min-w-0 space-y-2">
      {hasTrace && traceSegments.length > 0 && (
        <div>
          <button
            type="button"
            onClick={() => setTraceExpanded((v) => !v)}
            aria-expanded={traceExpanded}
            className="inline-flex items-center gap-1 py-0.5 text-[13px] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
          >
            <span>用时 {formatElapsedDuration(elapsedMs)}</span>
            {traceExpanded ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
          </button>

          {traceExpanded && (
            <div className="mt-2 space-y-2 pb-1">
              {renderSegments(traceSegments, sessionId, cwd)}
            </div>
          )}
        </div>
      )}

      {finalSegments.length > 0 && (
        <div className="space-y-1.5">
          {renderSegments(finalSegments, sessionId, cwd)}
        </div>
      )}
    </div>
  )
})

const SystemNoticeView = memo(function SystemNoticeView({
  msg
}: {
  msg: SystemNoticeMessage
}) {
  if (msg.markdown || (msg.title && msg.content.includes('\n'))) {
    return (
      <div className="py-1">
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-4 py-3 text-xs text-[var(--text-secondary)]">
          {msg.title && (
            <div className="mb-2 flex items-center gap-2 border-b border-[var(--border-subtle)] pb-2 text-xs font-semibold text-[var(--text-primary)]">
              {msg.kind === 'compaction' ? (
                <Layers className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
              ) : msg.kind === 'warning' ? (
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--status-warning)]" />
              ) : (
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
              )}
              <span>{msg.title}</span>
            </div>
          )}
          <div className="max-h-[420px] overflow-y-auto pr-1 text-[13px] text-[var(--text-primary)]">
            <MarkdownRenderer content={msg.content} />
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="flex justify-center py-1">
      <div className="inline-flex max-w-[90%] items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-1.5 text-xs text-[var(--text-secondary)]">
        {msg.kind === 'compaction' ? (
          <Layers className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
        ) : msg.kind === 'warning' ? (
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--status-warning)]" />
        ) : (
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
        )}
        <span>{msg.content}</span>
      </div>
    </div>
  )
})

const MessageItem = memo(function MessageItem({
  msg,
  userMessageIndex,
  sessionId,
  cwd,
  canEdit,
  isEditing,
  onStartEdit,
  onCancelEdit,
  onSubmitEdit
}: {
  msg: ChatMessage
  userMessageIndex: number
  sessionId: string
  cwd: string
  canEdit: boolean
  isEditing: boolean
  onStartEdit: (messageId: string) => void
  onCancelEdit: () => void
  onSubmitEdit: (
    msg: UserMessage,
    userMessageIndex: number,
    nextText: string,
    nextAttachments?: Attachment[]
  ) => Promise<boolean>
}) {
  if (msg.role === 'user') {
    return (
      <UserMessageView
        msg={msg}
        userMessageIndex={userMessageIndex}
        sessionId={sessionId}
        cwd={cwd}
        canEdit={canEdit}
        isEditing={isEditing}
        onStartEdit={onStartEdit}
        onCancelEdit={onCancelEdit}
        onSubmitEdit={onSubmitEdit}
      />
    )
  }
  if (msg.role === 'system') return <SystemNoticeView msg={msg} />
  return <AssistantMessageView msg={msg} sessionId={sessionId} cwd={cwd} />
})

export function ChatView({ sessionOverride }: { sessionOverride?: SessionDetail } = {}) {
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  const storeSession = useAppStore((s) => s.sessions[s.activeSessionId])
  const session = sessionOverride ?? storeSession
  const effectiveSessionId = session?.id ?? activeSessionId

  const scrollRef = useRef<HTMLDivElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const [showScrollBtn, setShowScrollBtn] = useState(false)
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null)
  const stickToBottomRef = useRef(true)

  const handleScroll = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight
    const isNearBottom = dist < 80
    stickToBottomRef.current = isNearBottom
    setShowScrollBtn(!isNearBottom)
  }, [])

  const scrollToBottom = useCallback((smooth = true) => {
    bottomRef.current?.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto' })
    stickToBottomRef.current = true
    setShowScrollBtn(false)
  }, [])

  useEffect(() => {
    if (stickToBottomRef.current) {
      scrollToBottom(false)
    }
  }, [session?.messages, session?.status, scrollToBottom])

  useEffect(() => {
    stickToBottomRef.current = true
    setEditingMessageId(null)
    scrollToBottom(false)
  }, [effectiveSessionId, scrollToBottom])

  const handleStartEdit = useCallback((messageId: string) => {
    setEditingMessageId(messageId)
  }, [])

  const handleCancelEdit = useCallback(() => {
    setEditingMessageId(null)
  }, [])

  const handleSubmitEdit = useCallback(
    async (
      msg: UserMessage,
      userMessageIndex: number,
      nextText: string,
      nextAttachments?: Attachment[]
    ): Promise<boolean> => {
      if (!effectiveSessionId) return false
      const ok = await editUserMessage({
        sessionId: effectiveSessionId,
        messageId: msg.id,
        entryId: msg.entryId,
        userMessageIndex,
        text: nextText,
        attachments: nextAttachments
      })
      if (ok) {
        setEditingMessageId(null)
        stickToBottomRef.current = true
      }
      return ok
    },
    [effectiveSessionId]
  )

  if (!session) return null

  const canEditMessages = !sessionOverride
  let userMessageCounter = 0

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* Scrollable Message Stream */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        data-quote-area="chat"
        data-quote-session-id={effectiveSessionId}
        className="flex-1 overflow-y-auto px-4 sm:px-6"
      >
        <div className="mx-auto flex min-h-full w-full max-w-[820px] flex-col py-6">
          {session.messages.length === 0 ? (
            /* Empty Welcome State */
            <div className="flex flex-1 flex-col items-center justify-center pb-8 text-center select-none">
              <PiLogo
                variant="subtle-gradient"
                className="h-14 w-14 sm:h-[60px] sm:w-[60px]"
              />
              <h2 className="mt-7 text-[24px] font-normal tracking-[-0.015em] text-[var(--text-primary)] sm:text-[26px]">
                我们要构建什么？
              </h2>
            </div>
          ) : (
            <div className="space-y-6 pb-6">
              {session.messages.map((msg) => {
                const userIdx = msg.role === 'user' ? userMessageCounter++ : -1
                return (
                  <MessageItem
                    key={msg.id}
                    msg={msg}
                    userMessageIndex={userIdx}
                    sessionId={session.id}
                    cwd={session.cwd}
                    canEdit={canEditMessages}
                    isEditing={editingMessageId === msg.id}
                    onStartEdit={handleStartEdit}
                    onCancelEdit={handleCancelEdit}
                    onSubmitEdit={handleSubmitEdit}
                  />
                )
              })}
              <div ref={bottomRef} />
            </div>
          )}
        </div>
      </div>

      {/* Floating Selection Toolbar: Quote / Side Chat / Copy */}
      <SelectionQuoteBar
        containerRef={scrollRef}
        sessionId={effectiveSessionId}
      />

      {/* Floating Scroll to Bottom Button */}
      {showScrollBtn && (
        <button
          type="button"
          onClick={() => scrollToBottom(true)}
          aria-label="回到底部"
          className="absolute bottom-4 left-1/2 z-20 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-transform hover:scale-[1.02]"
          style={{ boxShadow: 'var(--shadow-md)' }}
        >
          <ArrowDown className="h-3.5 w-3.5" />
          <span>回到底部</span>
        </button>
      )}
    </div>
  )
}
