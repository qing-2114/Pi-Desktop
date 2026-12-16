import { useMemo, useState } from 'react'
import {
  ArrowUpRight,
  Bot,
  ChevronDown,
  ChevronRight,
  GitMerge,
  Layers,
  Loader2,
  CheckCircle2,
  AlertCircle,
  XCircle
} from 'lucide-react'
import type {
  SubagentRunRecord,
  SubagentToolDetails,
  SubagentToolResultItem
} from '@shared/pi-subagent-types'
import type { ToolCardProps } from '@/types/plugin'
import { formatDuration } from '@/utils/format'
import { useSubagentStore } from './subagent-store'
import { getRoleBadgeClass, RunStatusIcon } from './SubagentTopRightWidget'

interface DisplaySubagentRow {
  key: string
  sessionId?: string
  agent: string
  title: string
  task: string
  status: SubagentRunRecord['status']
  activity?: string
  durationMs?: number
  step?: number
  errorMessage?: string
}

export function SubagentToolCard({ block, sessionId }: ToolCardProps) {
  const [expanded, setExpanded] = useState(true)
  const runsById = useSubagentStore((s) => s.runsById)
  const openSubagent = useSubagentStore((s) => s.openSubagent)

  const details = (block.result ?? block.meta) as SubagentToolDetails | undefined

  const mode: 'single' | 'parallel' | 'chain' = useMemo(() => {
    if (details?.mode) return details.mode
    if (Array.isArray(block.args.chain) && block.args.chain.length > 0) return 'chain'
    if (Array.isArray(block.args.tasks) && block.args.tasks.length > 0) return 'parallel'
    return 'single'
  }, [details?.mode, block.args])

  // Build rows from details if finished, or match live runs from store while running
  const rows = useMemo<DisplaySubagentRow[]>(() => {
    if (details?.results && details.results.length > 0) {
      return details.results.map((item: SubagentToolResultItem, idx) => {
        const live = item.sessionId ? runsById[item.sessionId] : undefined
        const status = live?.status ?? item.status
        const started = live?.startedAt ?? item.startedAt
        const ended = live?.endedAt ?? item.endedAt
        return {
          key: item.sessionId || `${item.agent}-${idx}`,
          sessionId: item.sessionId || undefined,
          agent: item.agent,
          title: live?.title ?? item.title,
          task: item.task,
          status,
          activity: live?.lastActivity ?? item.outputPreview ?? item.errorMessage,
          durationMs: started && ended ? Math.max(0, ended - started) : undefined,
          step: item.step,
          errorMessage: live?.errorMessage ?? item.errorMessage
        }
      })
    }

    // While running, try matching active runs belonging to this parentSessionId started around block.startedAt
    const matchingRuns = Object.values(runsById)
      .filter(
        (r) =>
          r.parentSessionId === sessionId &&
          r.mode === mode &&
          r.createdAt >= block.startedAt - 2000 &&
          (!block.endedAt || r.createdAt <= block.endedAt + 2000)
      )
      .sort((a, b) => (a.stepIndex ?? 0) - (b.stepIndex ?? 0) || a.createdAt - b.createdAt)

    if (matchingRuns.length > 0) {
      return matchingRuns.map((r) => ({
        key: r.id,
        sessionId: r.id,
        agent: r.agentName,
        title: r.title,
        task: r.task,
        status: r.status,
        activity: r.lastActivity ?? r.outputPreview,
        durationMs:
          r.startedAt && r.endedAt ? Math.max(0, r.endedAt - r.startedAt) : undefined,
        step: r.stepIndex,
        errorMessage: r.errorMessage
      }))
    }

    // Fallback to raw arguments while spinning up
    if (mode === 'parallel' && Array.isArray(block.args.tasks)) {
      return (block.args.tasks as Array<Record<string, unknown>>).map((t, idx) => ({
        key: `arg-p-${idx}`,
        agent: String(t.agent ?? 'worker'),
        title: String(t.title ?? t.task ?? '').slice(0, 40) || `Task #${idx + 1}`,
        task: String(t.task ?? ''),
        status: block.status === 'running' ? 'running' : 'completed',
        step: idx + 1
      }))
    }
    if (mode === 'chain' && Array.isArray(block.args.chain)) {
      return (block.args.chain as Array<Record<string, unknown>>).map((t, idx) => ({
        key: `arg-c-${idx}`,
        agent: String(t.agent ?? 'worker'),
        title: String(t.title ?? t.task ?? '').slice(0, 40) || `Step #${idx + 1}`,
        task: String(t.task ?? ''),
        status: block.status === 'running' ? (idx === 0 ? 'running' : 'pending') : 'completed',
        step: idx + 1
      }))
    }
    return [
      {
        key: 'arg-single',
        agent: String(block.args.agent ?? 'worker'),
        title:
          String(block.args.title ?? block.args.task ?? '').slice(0, 48) || 'Subagent 任务',
        task: String(block.args.task ?? ''),
        status:
          block.status === 'running'
            ? 'running'
            : block.status === 'error'
              ? 'failed'
              : block.status === 'aborted'
                ? 'aborted'
                : 'completed'
      }
    ]
  }, [details, runsById, sessionId, mode, block.startedAt, block.endedAt, block.args, block.status])

  const modeLabel =
    mode === 'parallel'
      ? `并行调度 ×${rows.length}`
      : mode === 'chain'
        ? `链式协作 · ${rows.length} 步`
        : 'Subagent 委派'

  const duration =
    block.endedAt && block.startedAt ? block.endedAt - block.startedAt : undefined

  const runningRows = rows.filter(
    (r) => r.status === 'running' || r.status === 'pending'
  ).length

  return (
    <div className="my-2 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] transition-colors">
      {/* Header */}
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-[var(--bg-surface-hover)]"
      >
        <div className="flex min-w-0 items-center gap-2">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          )}
          {mode === 'chain' ? (
            <GitMerge className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
          ) : mode === 'parallel' ? (
            <Layers className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
          ) : (
            <Bot className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
          )}
          <span className="shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--text-primary)]">
            subagent
          </span>
          <span className="truncate text-[11.5px] font-medium text-[var(--text-secondary)]">
            {modeLabel}
          </span>
          {runningRows > 0 && (
            <span className="rounded-full bg-[var(--accent-soft)] px-1.5 py-0.2 text-[10px] font-semibold text-[var(--accent)]">
              {runningRows} 工作中
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {duration !== undefined && block.status !== 'running' && (
            <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
              {formatDuration(duration)}
            </span>
          )}
          {block.status === 'running' && (
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span className="hidden sm:inline">运行中</span>
            </span>
          )}
          {block.status === 'success' && (
            <CheckCircle2 className="h-3.5 w-3.5 text-[var(--status-success)]" />
          )}
          {block.status === 'error' && (
            <AlertCircle className="h-3.5 w-3.5 text-[var(--status-danger)]" />
          )}
          {block.status === 'aborted' && (
            <XCircle className="h-3.5 w-3.5 text-[var(--status-warning)]" />
          )}
        </div>
      </button>

      {/* Subagent Rows */}
      {expanded && (
        <div className="space-y-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-2.5">
          {rows.map((row) => {
            const canInspect = Boolean(row.sessionId && runsById[row.sessionId])
            return (
              <div
                key={row.key}
                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 px-2.5 py-2 text-xs"
              >
                <div className="flex min-w-0 flex-1 items-start gap-2">
                  <div className="mt-0.5">
                    <RunStatusIcon status={row.status} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      {row.step !== undefined && mode !== 'single' && (
                        <span className="font-mono text-[10px] text-[var(--text-muted)]">
                          #{row.step}
                        </span>
                      )}
                      <span
                        className={`inline-flex shrink-0 items-center rounded border px-1.5 py-0.2 font-mono text-[10px] font-semibold ${getRoleBadgeClass(row.agent)}`}
                      >
                        {row.agent}
                      </span>
                      <span className="truncate font-medium text-[var(--text-primary)]">
                        {row.title}
                      </span>
                    </div>
                    {row.activity && (
                      <div className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                        {row.activity}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  {row.durationMs !== undefined && (
                    <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                      {formatDuration(row.durationMs)}
                    </span>
                  )}
                  {canInspect && row.sessionId && (
                    <button
                      type="button"
                      onClick={() => void openSubagent(sessionId, row.sessionId!)}
                      className="inline-flex h-6 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-border)] hover:text-[var(--accent)]"
                    >
                      <span>查看会话</span>
                      <ArrowUpRight className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
