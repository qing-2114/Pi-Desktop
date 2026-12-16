import { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowUp,
  Layers,
  Link2,
  MessageSquare,
  RotateCcw,
  Sparkles,
  Square
} from 'lucide-react'
import type { AssistantMessage, ChatMessage } from '@/types/models'
import { useAppStore } from '@/stores/app-store'
import { useRightPanelStore } from '@/stores/right-panel-store'
import { getDesktopAPI } from '@/services/desktop-client'
import {
  abortSession,
  followUpSession,
  sendPrompt,
  steerSession
} from '@/services/session-runtime'
import { MarkdownRenderer } from '@/components/ChatView/MarkdownRenderer'
import { ProcessGroup, type ProcessStepBlock } from '@/components/ChatView/ProcessGroup'
import { ModelThinkingControl } from '@/components/Composer/ModelThinkingControl'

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
  cwd
}: {
  msg: ChatMessage
  sessionId: string
  cwd: string
}) {
  if (msg.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[88%] rounded-2xl rounded-tr-sm border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[13px] leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap break-words">
          {msg.content}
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
  const { sessions, activeSessionId, models } = useAppStore()
  const {
    sideSessionsByParent,
    ensureSideSession,
    resetSideSession,
    setSideSessionModel,
    setSideSessionThinking,
    sendMockSidePrompt
  } = useRightPanelStore()

  const mainSession = activeSessionId ? sessions[activeSessionId] : undefined
  const sideSession = activeSessionId
    ? sideSessionsByParent[activeSessionId]
    : undefined

  const [modelOpen, setModelOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const bottomRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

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

  const handleSubmit = async (
    overrideText?: string,
    streamMode: 'steer' | 'follow_up' = 'steer'
  ) => {
    const clean = (overrideText ?? draft).trim()
    if (!clean || !mainSession || submitting) return

    setDraft('')
    setSubmitting(true)
    try {
      const api = getDesktopAPI()
      if (!api) {
        await sendMockSidePrompt(mainSession, clean)
        return
      }

      const target = sideSession ?? (await ensureSideSession(mainSession))
      if (!target) return

      if (isStreaming && target.id === sideSession?.id) {
        if (streamMode === 'follow_up') {
          await followUpSession(target.id, clean)
        } else {
          await steerSession(target.id, clean)
        }
        return
      }
      await sendPrompt(target.id, clean)
    } finally {
      setSubmitting(false)
    }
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
      <div className="flex-1 overflow-y-auto px-3.5 py-4">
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
              />
            ))}
            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {/* Compact Composer */}
      <div className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus-within:border-[var(--accent-border)] focus-within:bg-[var(--bg-canvas)]">
          <textarea
            ref={textareaRef}
            rows={2}
            value={draft}
            disabled={!mainSession}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                const isMod = e.ctrlKey || e.metaKey
                if (isStreaming) {
                  if (isMod) {
                    e.preventDefault()
                    void handleSubmit(undefined, 'follow_up')
                  } else if (!e.shiftKey) {
                    e.preventDefault()
                    void handleSubmit(undefined, 'steer')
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
                ? '运行中：Enter 插话，Ctrl+Enter 排队追问...'
                : '基于主会话上下文临时提问... (Enter 发送，不存入项目列表)'
            }
            className="block max-h-36 w-full resize-none bg-transparent px-3 pt-2.5 pb-1.5 text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />
          <div className="flex items-center justify-between gap-2 px-2 pb-2 pt-0.5">
            <div className="text-[10.5px] text-[var(--text-muted)]">
              临时询问 · 同步主会话上下文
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
                  disabled={!draft.trim() || !mainSession || submitting}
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
