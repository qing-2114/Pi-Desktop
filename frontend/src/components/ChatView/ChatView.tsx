import { memo, useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowDown,
  ChevronDown,
  ChevronRight,
  FileCode,
  Image as ImageIcon,
  Layers,
  Sparkles
} from 'lucide-react'
import type {
  AssistantMessage,
  ChatMessage,
  SessionDetail,
  SystemNoticeMessage,
  UserMessage
} from '@/types/models'
import { useAppStore } from '@/stores/app-store'
import { useRightPanelStore } from '@/stores/right-panel-store'
import { PiLogo } from '@/components/common/PiLogo'
import { MarkdownRenderer } from './MarkdownRenderer'
import { ProcessGroup, type ProcessStepBlock } from './ProcessGroup'
import { formatElapsedDuration } from '@/utils/format'

const UserMessageView = memo(function UserMessageView({
  msg,
  cwd
}: {
  msg: UserMessage
  cwd: string
}) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[82%] space-y-2">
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
        <div className="rounded-2xl rounded-tr-sm border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5 text-[var(--text-primary)] shadow-xs">
          <div
            className="whitespace-pre-wrap break-words"
            style={{
              fontSize: 'var(--chat-font-size, 14.5px)',
              lineHeight: 'var(--chat-line-height, 1.65)'
            }}
          >
            {msg.content}
          </div>
          {msg.attachments && msg.attachments.length > 0 && (
            <div className="mt-2.5 flex flex-wrap gap-2">
              {msg.attachments.map((att) => (
                <button
                  key={att.id}
                  type="button"
                  onClick={() => {
                    if (att.kind === 'image' && att.dataUrl) {
                      useRightPanelStore.getState().openImagePreview({
                        title: att.name,
                        src: att.dataUrl,
                        filePath: att.path
                      })
                    } else if (att.path) {
                      void useRightPanelStore
                        .getState()
                        .openFilePreview(att.path, { baseDir: cwd })
                    }
                  }}
                  title="点击在右侧边栏预览"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-xs text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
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
                </button>
              ))}
            </div>
          )}
        </div>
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
  sessionId,
  cwd
}: {
  msg: ChatMessage
  sessionId: string
  cwd: string
}) {
  if (msg.role === 'user') return <UserMessageView msg={msg} cwd={cwd} />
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
    scrollToBottom(false)
  }, [effectiveSessionId, scrollToBottom])

  if (!session) return null

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* Scrollable Message Stream */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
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
              {session.messages.map((msg) => (
                <MessageItem
                  key={msg.id}
                  msg={msg}
                  sessionId={session.id}
                  cwd={session.cwd}
                />
              ))}
              <div ref={bottomRef} />
            </div>
          )}
        </div>
      </div>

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
