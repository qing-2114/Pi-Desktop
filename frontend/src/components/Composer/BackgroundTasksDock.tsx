import { useEffect, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  Loader2,
  Square,
  Trash2,
  X,
  XCircle
} from 'lucide-react'
import type { BackgroundTaskItem } from '@/types/models'
import { formatDuration } from '@/utils/format'

interface BackgroundTasksDockProps {
  items: BackgroundTaskItem[]
  compact?: boolean
  onCancel?: (task: BackgroundTaskItem) => Promise<void> | void
  onDismiss?: (task: BackgroundTaskItem) => Promise<void> | void
  onClearCompleted?: () => Promise<void> | void
}

function useLiveClock(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [active])
  return now
}

function TaskStatusIcon({ status }: { status: BackgroundTaskItem['status'] }) {
  if (status === 'running') {
    return <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
  }
  if (status === 'completed') {
    return <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-success)]" />
  }
  if (status === 'failed') {
    return <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[var(--status-danger)]" />
  }
  return <XCircle className="h-3.5 w-3.5 shrink-0 text-[var(--status-warning)]" />
}

export function BackgroundTasksDock({
  items,
  compact = false,
  onCancel,
  onDismiss,
  onClearCompleted
}: BackgroundTasksDockProps) {
  const [collapsed, setCollapsed] = useState(false)
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({})
  const [busyIds, setBusyIds] = useState<Record<string, boolean>>({})

  const runningCount = items.filter((t) => t.status === 'running').length
  const completedCount = items.length - runningCount
  const now = useLiveClock(runningCount > 0)

  if (items.length === 0) return null

  const runAction = async (id: string, fn?: () => Promise<void> | void) => {
    if (!fn || busyIds[id]) return
    setBusyIds((prev) => ({ ...prev, [id]: true }))
    try {
      await fn()
    } finally {
      setBusyIds((prev) => {
        const next = { ...prev }
        delete next[id]
        return next
      })
    }
  }

  return (
    <div
      className={`${
        compact ? 'mx-2 rounded-t-lg' : 'mx-3 rounded-t-xl'
      } overflow-hidden border border-b-0 border-[var(--border-subtle)] bg-[var(--bg-elevated)]/95`}
    >
      <div
        className={`flex items-center justify-between gap-2 border-b border-[var(--border-subtle)]/70 ${
          compact ? 'px-2.5 py-1 text-[10.5px]' : 'px-3 py-1.5 text-[11px]'
        }`}
      >
        <button
          type="button"
          onClick={() => setCollapsed((prev) => !prev)}
          className="flex min-w-0 items-center gap-1.5 font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
        >
          {collapsed ? (
            <ChevronRight className="h-3 w-3 shrink-0" />
          ) : (
            <ChevronDown className="h-3 w-3 shrink-0" />
          )}
          <Cpu
            className={`h-3 w-3 shrink-0 ${
              runningCount > 0 ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
            }`}
          />
          <span className="truncate">
            后台异步工具
            {runningCount > 0 ? ` (${runningCount} 运行中)` : ` (${items.length})`}
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-2">
          <span className="hidden truncate text-[10.5px] text-[var(--text-muted)] sm:inline">
            {runningCount > 0 ? '完成后自动回传会话' : '已全部结束'}
          </span>
          {completedCount > 0 && onClearCompleted && (
            <button
              type="button"
              onClick={() => void onClearCompleted()}
              title="清理已结束的后台任务"
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
            >
              <Trash2 className="h-3 w-3" />
              <span>清理</span>
            </button>
          )}
        </div>
      </div>

      {!collapsed && (
        <div
          className={`${
            compact ? 'max-h-36' : 'max-h-48'
          } divide-y divide-[var(--border-subtle)]/60 overflow-y-auto`}
        >
          {items.map((task) => {
            const busy = Boolean(busyIds[task.id])
            const expanded = Boolean(expandedIds[task.id])
            const durationMs = Math.max(0, (task.endedAt ?? now) - task.startedAt)
            const previewText =
              task.status === 'running'
                ? task.partialOutput
                : task.resultText || task.errorMessage || task.partialOutput

            return (
              <div
                key={task.id}
                className={`transition-colors hover:bg-[var(--bg-surface)]/75 ${
                  compact ? 'px-2.5 py-1.5' : 'px-3 py-2'
                }`}
              >
                <div className="flex items-center gap-2">
                  <TaskStatusIcon status={task.status} />

                  <button
                    type="button"
                    onClick={() =>
                      setExpandedIds((prev) => ({ ...prev, [task.id]: !prev[task.id] }))
                    }
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                    title={task.label || task.toolName}
                  >
                    <span className="shrink-0 rounded bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-[var(--text-primary)]">
                      {task.toolName}
                    </span>
                    {task.label && task.label !== task.toolName && (
                      <span
                        className={`truncate text-[var(--text-secondary)] ${
                          compact ? 'text-[11px]' : 'text-xs'
                        }`}
                      >
                        {task.label}
                      </span>
                    )}
                    <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                      {formatDuration(durationMs)}
                    </span>
                  </button>

                  <div className="flex shrink-0 items-center gap-0.5">
                    {task.status === 'running' && onCancel && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void runAction(task.id, () => onCancel(task))}
                        title="中止后台任务"
                        aria-label="中止后台任务"
                        className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--status-danger)] disabled:opacity-40"
                      >
                        <Square className="h-3 w-3" />
                      </button>
                    )}
                    {task.status !== 'running' && onDismiss && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void runAction(task.id, () => onDismiss(task))}
                        title="移除记录"
                        aria-label="移除记录"
                        className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>

                {expanded && (
                  <div className="mt-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--code-bg)] px-2.5 py-2 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
                    <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--text-muted)]">
                      <span>ID: {task.id}</span>
                      <span>
                        {task.notifyOnComplete ? '完成后自动回传' : '静默后台执行'}
                      </span>
                    </div>
                    <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-words">
                      {previewText?.trim() ||
                        (task.status === 'running' ? '正在执行中，暂无输出…' : '(无文本输出)')}
                    </pre>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
