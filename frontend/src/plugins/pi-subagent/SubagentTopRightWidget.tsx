import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertCircle,
  ArrowLeft,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Layers,
  Loader2,
  MessageSquare,
  Settings,
  Square,
  Trash2,
  X,
  XCircle
} from 'lucide-react'
import type { SubagentRunRecord } from '@shared/pi-subagent-types'
import { useAppStore } from '@/stores/app-store'
import { formatDuration } from '@/utils/format'
import { useSubagentStore } from './subagent-store'

const DYNAMIC_ROLE_BADGE_PALETTE = [
  'border-indigo-500/30 bg-indigo-500/12 text-indigo-400',
  'border-rose-500/30 bg-rose-500/12 text-rose-400',
  'border-teal-500/30 bg-teal-500/12 text-teal-400',
  'border-fuchsia-500/30 bg-fuchsia-500/12 text-fuchsia-400',
  'border-orange-500/30 bg-orange-500/12 text-orange-400',
  'border-blue-500/30 bg-blue-500/12 text-blue-400',
  'border-lime-500/30 bg-lime-500/12 text-lime-500'
]

export function getRoleBadgeClass(roleName: string): string {
  const key = roleName.toLowerCase()
  switch (key) {
    case 'scout':
      return 'border-sky-500/30 bg-sky-500/12 text-sky-400'
    case 'planner':
      return 'border-violet-500/30 bg-violet-500/12 text-violet-400'
    case 'worker':
      return 'border-emerald-500/30 bg-emerald-500/12 text-emerald-400'
    case 'reviewer':
      return 'border-amber-500/30 bg-amber-500/12 text-amber-400'
    case 'researcher':
      return 'border-cyan-500/30 bg-cyan-500/12 text-cyan-400'
    default: {
      let hash = 0
      for (let i = 0; i < key.length; i++) {
        hash = (hash * 31 + key.charCodeAt(i)) >>> 0
      }
      return DYNAMIC_ROLE_BADGE_PALETTE[hash % DYNAMIC_ROLE_BADGE_PALETTE.length]
    }
  }
}

export function RunStatusIcon({
  status,
  className = 'h-3.5 w-3.5'
}: {
  status: SubagentRunRecord['status']
  className?: string
}) {
  if (status === 'running' || status === 'pending') {
    return <Loader2 className={`${className} shrink-0 animate-spin text-[var(--accent)]`} />
  }
  if (status === 'completed') {
    return <CheckCircle2 className={`${className} shrink-0 text-[var(--status-success)]`} />
  }
  if (status === 'failed') {
    return <AlertCircle className={`${className} shrink-0 text-[var(--status-danger)]`} />
  }
  return <XCircle className={`${className} shrink-0 text-[var(--status-warning)]`} />
}

function useLiveNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [active])
  return now
}

interface SwitcherPillProps {
  parentSessionId: string
  runs: SubagentRunRecord[]
  runningCount: number
  activeSubagentId: string | null
  floating?: boolean
}

export function SubagentSwitcherPill({
  parentSessionId,
  runs,
  runningCount,
  activeSubagentId,
  floating = false
}: SwitcherPillProps) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const [popoverPos, setPopoverPos] = useState<{ top: number; right: number }>({
    top: 56,
    right: 16
  })
  const mainSession = useAppStore((s) => s.sessions[parentSessionId])
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen)
  const { openSubagent, closeSubagent, abortRun, dismissRun, clearCompletedRuns } =
    useSubagentStore()

  const now = useLiveNow(runningCount > 0 && open)

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return
    const updatePosition = () => {
      if (!triggerRef.current) return
      const rect = triggerRef.current.getBoundingClientRect()
      const rightOffset = Math.max(12, window.innerWidth - rect.right)
      const topOffset = Math.min(window.innerHeight - 120, rect.bottom + 8)
      setPopoverPos({ top: topOffset, right: rightOffset })
    }
    updatePosition()
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (
        triggerRef.current?.contains(target) ||
        popoverRef.current?.contains(target)
      ) {
        return
      }
      setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const completedCount = runs.filter(
    (r) => r.status !== 'running' && r.status !== 'pending'
  ).length

  if (runs.length === 0) return null

  return (
    <div
      className={floating ? 'absolute top-3 right-4 z-30' : 'relative z-30 shrink-0'}
    >
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="点击查看并切换 Subagent 会话"
        className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium backdrop-blur-md transition-all ${
          runningCount > 0
            ? 'border-[var(--accent-border)] bg-[var(--bg-elevated)]/95 text-[var(--text-primary)] shadow-sm hover:border-[var(--accent)]'
            : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)]/90 text-[var(--text-secondary)] shadow-xs hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
        }`}
        style={{ boxShadow: 'var(--shadow-sm)' }}
      >
        {runningCount > 0 ? (
          <span className="relative flex h-2 w-2 shrink-0">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[var(--accent)] opacity-75" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-[var(--accent)]" />
          </span>
        ) : (
          <Bot className="h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />
        )}

        <span className="whitespace-nowrap">
          {runningCount > 0 ? (
            <>
              <span className="font-semibold text-[var(--accent)]">{runningCount}</span> 个
              Agent 工作中
              {runs.length > runningCount && (
                <span className="ml-1 text-[var(--text-muted)]">· 共 {runs.length}</span>
              )}
            </>
          ) : (
            <>
              <span className="font-semibold text-[var(--text-primary)]">
                {runs.length}
              </span>{' '}
              个 Agent
            </>
          )}
        </span>

        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open &&
        createPortal(
          <div
            ref={popoverRef}
            className="fixed z-[120] w-[340px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] animate-fade-in-up"
            style={{
              top: `${popoverPos.top}px`,
              right: `${popoverPos.right}px`,
              boxShadow: 'var(--shadow-lg)'
            }}
          >
            {/* Popover Header */}
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3.5 py-2.5">
              <div className="flex items-center gap-2">
                <Layers className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span className="text-xs font-semibold text-[var(--text-primary)]">
                  Subagent 工作台
                </span>
                {runningCount > 0 && (
                  <span className="rounded-full bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--accent)]">
                    {runningCount} 运行中
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1">
                {completedCount > 0 && (
                  <button
                    type="button"
                    onClick={() => void clearCompletedRuns(parentSessionId)}
                    title="清理已完成的 Subagent"
                    className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[10.5px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>清理</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false)
                    setSettingsOpen(true, 'plugin:pi-subagent')
                  }}
                  title="配置 Subagent 角色与并发"
                  className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
                >
                  <Settings className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* Agent List */}
            <div className="max-h-[380px] overflow-y-auto p-1.5 space-y-1">
              {/* Main Session shortcut when viewing a subagent */}
              {activeSubagentId && (
                <button
                  type="button"
                  onClick={() => {
                    closeSubagent(parentSessionId)
                    setOpen(false)
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 px-2.5 py-2 text-left transition-colors hover:border-[var(--accent-border)] hover:bg-[var(--bg-surface)]"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <ArrowLeft className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                        返回主会话
                      </div>
                      <div className="truncate text-[11px] text-[var(--text-muted)]">
                        {mainSession?.title ?? '主会话'}
                      </div>
                    </div>
                  </div>
                  {mainSession && mainSession.status !== 'idle' && (
                    <span className="shrink-0 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--accent)]">
                      运行中
                    </span>
                  )}
                </button>
              )}

              {runs.map((run) => {
                const isSelected = activeSubagentId === run.id
                const isRunning = run.status === 'running' || run.status === 'pending'
                const elapsedMs = run.startedAt
                  ? Math.max(0, (run.endedAt ?? now) - run.startedAt)
                  : 0

                return (
                  <div
                    key={run.id}
                    className={`group flex items-start gap-2 rounded-xl border p-2 transition-colors ${
                      isSelected
                        ? 'border-[var(--accent-border)] bg-[var(--accent-soft)]/60'
                        : 'border-transparent hover:border-[var(--border-subtle)] hover:bg-[var(--bg-surface)]/80'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        void openSubagent(parentSessionId, run.id)
                        setOpen(false)
                      }}
                      className="flex min-w-0 flex-1 items-start gap-2 text-left"
                    >
                      <div className="mt-0.5">
                        <RunStatusIcon status={run.status} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.2 font-mono text-[10px] font-semibold ${getRoleBadgeClass(run.agentName)}`}
                          >
                            {run.agentName}
                          </span>
                          <span className="truncate text-xs font-medium text-[var(--text-primary)]">
                            {run.title}
                          </span>
                        </div>

                        <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                          <span className="truncate">
                            {run.lastActivity ||
                              (isRunning ? '执行中…' : run.outputPreview || '已完成')}
                          </span>
                          <span className="shrink-0 font-mono text-[10px] tabular-nums">
                            {elapsedMs > 0 ? formatDuration(elapsedMs) : ''}
                          </span>
                        </div>
                      </div>
                    </button>

                    <div className="flex shrink-0 items-center gap-0.5 pt-0.5">
                      {isRunning ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            void abortRun(run.id)
                          }}
                          title="中止此 Agent"
                          aria-label="中止此 Agent"
                          className="rounded-md p-1 text-[var(--text-muted)] opacity-0 transition-all hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] group-hover:opacity-100"
                        >
                          <Square className="h-3 w-3 fill-current" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            void dismissRun(run.id)
                          }}
                          title="关闭此 Subagent 记录"
                          aria-label="关闭此 Subagent 记录"
                          className="rounded-md p-1 text-[var(--text-muted)] opacity-0 transition-all hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)] group-hover:opacity-100"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>

            <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/45 px-3.5 py-2 text-[10.5px] text-[var(--text-muted)]">
              点击任意 Agent 切换到它的专属会话页面，支持实时查看与输入框直接对话
            </div>
          </div>,
          document.body
        )}
    </div>
  )
}

interface SubagentPageHeaderProps {
  parentSessionId: string
  run: SubagentRunRecord
  allRuns: SubagentRunRecord[]
  runningCount: number
}

export function SubagentPageHeader({
  parentSessionId,
  run,
  allRuns,
  runningCount
}: SubagentPageHeaderProps) {
  const { closeSubagent, abortRun } = useSubagentStore()
  const [taskExpanded, setTaskExpanded] = useState(false)
  const isRunning = run.status === 'running' || run.status === 'pending'
  const now = useLiveNow(isRunning)
  const elapsedMs = run.startedAt
    ? Math.max(0, (run.endedAt ?? now) - run.startedAt)
    : 0

  const statusBadge = useMemo(() => {
    if (isRunning) {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent)]">
          <Loader2 className="h-3 w-3 animate-spin" />
          <span>工作中</span>
        </span>
      )
    }
    if (run.status === 'completed') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--status-success)]/12 px-2 py-0.5 text-[10.5px] font-medium text-[var(--status-success)]">
          <CheckCircle2 className="h-3 w-3" />
          <span>已完成</span>
        </span>
      )
    }
    if (run.status === 'failed') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--status-danger-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--status-danger)]">
          <AlertCircle className="h-3 w-3" />
          <span>执行失败</span>
        </span>
      )
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--status-warning-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--status-warning)]">
        <XCircle className="h-3 w-3" />
        <span>已中止</span>
      </span>
    )
  }, [isRunning, run.status])

  return (
    <div className="relative z-20 shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/90 px-3.5 py-2 backdrop-blur-sm">
      <div className="flex items-center justify-between gap-2">
        {/* Left: Back to main + role + title + status */}
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() => closeSubagent(parentSessionId)}
            className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>返回主会话</span>
          </button>

          <span
            className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px] font-semibold ${getRoleBadgeClass(run.agentName)}`}
          >
            <Bot className="h-3 w-3" />
            <span>{run.agentName}</span>
          </span>

          <span
            className="truncate text-xs font-semibold text-[var(--text-primary)]"
            title={run.title}
          >
            {run.title}
          </span>

          {statusBadge}

          {elapsedMs > 0 && (
            <span className="hidden shrink-0 font-mono text-[11px] tabular-nums text-[var(--text-muted)] md:inline">
              {formatDuration(elapsedMs)}
            </span>
          )}

          {run.model && (
            <span className="hidden shrink-0 items-center gap-1 rounded-md bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-muted)] lg:inline-flex">
              <Cpu className="h-3 w-3" />
              <span className="max-w-[120px] truncate">
                {run.model.name || run.model.id}
              </span>
            </span>
          )}
        </div>

        {/* Right: Stop button (if running) + Top-right switcher pill */}
        <div className="flex shrink-0 items-center gap-2">
          {isRunning && (
            <button
              type="button"
              onClick={() => void abortRun(run.id)}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-2.5 text-[11.5px] font-medium text-[var(--status-danger)] transition-opacity hover:opacity-85"
            >
              <Square className="h-3 w-3 fill-current" />
              <span>中止</span>
            </button>
          )}

          <SubagentSwitcherPill
            parentSessionId={parentSessionId}
            runs={allRuns}
            runningCount={runningCount}
            activeSubagentId={run.id}
            floating={false}
          />
        </div>
      </div>

      {/* Collapsible delegated task bar */}
      {run.task && (
        <div className="mt-1.5 flex items-start justify-between gap-2 rounded-lg border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/70 px-2.5 py-1.5 text-[11.5px] text-[var(--text-secondary)]">
          <div className="flex min-w-0 flex-1 items-start gap-1.5">
            <MessageSquare className="mt-0.5 h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            <div className={taskExpanded ? 'whitespace-pre-wrap break-words' : 'truncate'}>
              <span className="font-medium text-[var(--text-muted)]">分派任务：</span>
              {run.task}
            </div>
          </div>
          {run.task.length > 80 && (
            <button
              type="button"
              onClick={() => setTaskExpanded((v) => !v)}
              className="inline-flex shrink-0 items-center gap-0.5 text-[10.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              {taskExpanded ? (
                <>
                  <span>收起</span>
                  <ChevronUp className="h-3 w-3" />
                </>
              ) : (
                <>
                  <span>展开</span>
                  <ChevronDown className="h-3 w-3" />
                </>
              )}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
