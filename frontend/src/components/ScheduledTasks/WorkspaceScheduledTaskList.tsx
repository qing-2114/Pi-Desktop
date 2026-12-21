import { useMemo, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  FolderOpen,
  Loader2,
  Pencil,
  Play,
  RefreshCw,
  Trash2,
  XCircle
} from 'lucide-react'
import {
  computeNextRunAt,
  formatRelativeScheduleTime,
  formatScheduleHumanReadable,
  formatScheduleTimestamp
} from '@shared/schedule-utils'
import type { WorkspaceScheduledTask } from '@shared/scheduled-task-types'
import { useAppStore } from '@/stores/app-store'
import { useScheduledTaskStore } from '@/stores/scheduled-task-store'
import { openWorkspaceSessionFromSchedule } from './navigation'

function statusBadge(task: WorkspaceScheduledTask) {
  if (!task.lastStatus) return null
  if (task.lastStatus === 'ok') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-medium text-emerald-400">
        <CheckCircle2 className="h-3 w-3" />
        上次成功
      </span>
    )
  }
  if (task.lastStatus === 'skipped') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10.5px] font-medium text-amber-400">
        <AlertTriangle className="h-3 w-3" />
        上次跳过
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2 py-0.5 text-[10.5px] font-medium text-rose-400">
      <XCircle className="h-3 w-3" />
      上次异常
    </span>
  )
}

function TaskCard({
  task,
  onEdit
}: {
  task: WorkspaceScheduledTask
  onEdit: (task: WorkspaceScheduledTask) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const workspaces = useAppStore((s) => s.workspaces)
  const sessions = useAppStore((s) => s.sessions)
  const toggleTask = useScheduledTaskStore((s) => s.toggleTask)
  const deleteTask = useScheduledTaskStore((s) => s.deleteTask)
  const runTaskNow = useScheduledTaskStore((s) => s.runTaskNow)
  const running = useScheduledTaskStore((s) => Boolean(s.runningTaskIds[task.id]))

  const workspace = workspaces.find((w) => w.id === task.workspaceId)
  const targetSession = task.targetSessionId
    ? sessions[task.targetSessionId]
    : undefined
  const lastSession = task.lastSessionId ? sessions[task.lastSessionId] : undefined

  const humanSchedule = useMemo(
    () =>
      formatScheduleHumanReadable({
        scheduleType: task.scheduleType,
        cronExpr: task.cronExpr,
        intervalMinutes: task.intervalMinutes,
        runAt: task.runAt
      }),
    [task.scheduleType, task.cronExpr, task.intervalMinutes, task.runAt]
  )

  const rawScheduleTooltip =
    task.scheduleType === 'cron'
      ? `原始 Cron 表达式：${task.cronExpr ?? ''}`
      : task.scheduleType === 'interval'
        ? `固定间隔：每 ${task.intervalMinutes ?? 60} 分钟`
        : `单次时间戳：${task.runAt ? formatScheduleTimestamp(task.runAt) : '未设置'}`

  const nextRunAt = useMemo(
    () =>
      task.enabled
        ? computeNextRunAt(
            {
              scheduleType: task.scheduleType,
              cronExpr: task.cronExpr,
              intervalMinutes: task.intervalMinutes,
              runAt: task.runAt,
              createdAt: task.createdAt,
              lastRunAt: task.lastRunAt
            },
            new Date()
          )
        : null,
    [
      task.enabled,
      task.scheduleType,
      task.cronExpr,
      task.intervalMinutes,
      task.runAt,
      task.createdAt,
      task.lastRunAt
    ]
  )

  const modelLabel = task.model
    ? task.model.label || `${task.model.provider} · ${task.model.id}`
    : '跟随会话默认'

  return (
    <div
      className={`rounded-2xl border transition-colors ${
        task.enabled
          ? 'border-[var(--border-subtle)] bg-[var(--bg-surface)]/60'
          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]/30 opacity-75'
      }`}
    >
      <div className="flex flex-wrap items-start gap-3 p-4">
        <div className="flex min-w-[230px] flex-1 items-start gap-2">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            aria-label={expanded ? '收起任务详情' : '展开任务详情'}
            className="mt-0.5 rounded-lg p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
          >
            {expanded ? (
              <ChevronDown className="h-4 w-4" />
            ) : (
              <ChevronRight className="h-4 w-4" />
            )}
          </button>

          <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-canvas)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
              <FolderOpen className="h-3 w-3 text-amber-400" />
              {workspace?.name ?? task.workspaceId}
            </span>
            <span
              className={`inline-flex items-center rounded-md px-2 py-0.5 text-[10.5px] font-medium ${
                task.sessionMode === 'reuse_session'
                  ? 'bg-indigo-500/15 text-indigo-300'
                  : 'bg-sky-500/15 text-sky-300'
              }`}
            >
              {task.sessionMode === 'reuse_session' ? '复用固定会话' : '新建会话'}
            </span>
            {statusBadge(task)}
            {!task.enabled && (
              <span className="rounded-md bg-[var(--bg-canvas)] px-2 py-0.5 text-[10.5px] text-[var(--text-muted)]">
                已停用
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="mt-1 block max-w-full truncate text-left text-[14px] font-semibold text-[var(--text-primary)] hover:underline"
          >
            {task.title}
          </button>

          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] text-[var(--text-secondary)]">
            <span
              title={rawScheduleTooltip}
              className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]"
            >
              <Clock className="h-3.5 w-3.5 text-sky-400" />
              {humanSchedule}
            </span>
            <span className="text-[var(--text-muted)]">·</span>
            {task.enabled ? (
              nextRunAt ? (
                <span className="text-[var(--text-muted)]">
                  下次执行：
                  <span className="text-[var(--text-secondary)]">
                    {formatScheduleTimestamp(nextRunAt)}
                  </span>
                  <span className="ml-1 text-[var(--text-muted)]">
                    ({formatRelativeScheduleTime(nextRunAt)})
                  </span>
                </span>
              ) : (
                <span className="text-[var(--text-muted)]">暂无下次执行计划</span>
              )
            ) : (
              <span className="text-[var(--text-muted)]">启用后恢复调度</span>
            )}
          </div>
        </div>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <label
            className="relative inline-flex cursor-pointer items-center"
            title={task.enabled ? '停用任务' : '启用任务'}
          >
            <input
              type="checkbox"
              checked={task.enabled}
              onChange={(e) => void toggleTask(task.id, e.target.checked)}
              className="peer sr-only"
            />
            <span className="h-5 w-9 rounded-full bg-[var(--border-strong)] transition-colors peer-checked:bg-[var(--accent)]" />
            <span className="absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow-xs transition-transform peer-checked:translate-x-4" />
          </label>
          <button
            type="button"
            disabled={running}
            onClick={() => void runTaskNow(task.id)}
            title="立即执行"
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] disabled:opacity-50"
          >
            {running ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">{running ? '执行中' : '立即执行'}</span>
          </button>
          <button
            type="button"
            onClick={() => onEdit(task)}
            title="编辑任务"
            aria-label="编辑任务"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void deleteTask(task.id)}
            title="删除任务"
            aria-label="删除任务"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-rose-500/10 hover:text-rose-400"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {expanded && (
        <div className="space-y-3 border-t border-[var(--border-subtle)] px-4 py-3.5 pl-11 text-xs">
          <div>
            <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-secondary)]">
              <RefreshCw className="h-3 w-3" />
              完整 Prompt
            </div>
            <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 font-sans text-[11.5px] leading-relaxed text-[var(--text-primary)]">
              {task.prompt}
            </pre>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2.5">
              <div className="text-[10.5px] text-[var(--text-muted)]">执行模式</div>
              <div className="mt-0.5 font-medium text-[var(--text-primary)]">
                {task.sessionMode === 'reuse_session' ? '复用固定会话' : '每次新建会话'}
              </div>
              {task.sessionMode === 'reuse_session' && (
                <div className="mt-1 truncate text-[10.5px] text-[var(--text-muted)]">
                  {targetSession
                    ? `绑定会话：${targetSession.title}`
                    : '首次运行时自动创建并绑定固定会话'}
                </div>
              )}
              {task.sessionMode === 'reuse_session' && targetSession && (
                <button
                  type="button"
                  onClick={() =>
                    void openWorkspaceSessionFromSchedule(targetSession.id)
                  }
                  className="mt-1 inline-flex items-center gap-1 text-[10.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  打开绑定会话
                  <ExternalLink className="h-2.5 w-2.5" />
                </button>
              )}
            </div>
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2.5">
              <div className="text-[10.5px] text-[var(--text-muted)]">模型 / 思考强度</div>
              <div className="mt-0.5 font-medium text-[var(--text-primary)]">{modelLabel}</div>
              <div className="mt-1 text-[10.5px] text-[var(--text-muted)]">
                思考强度：{task.thinkingLevel ?? '跟随会话默认'}
              </div>
            </div>
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2.5">
              <div className="text-[10.5px] text-[var(--text-muted)]">触发规则</div>
              <div className="mt-0.5 font-medium text-[var(--text-primary)]">{humanSchedule}</div>
              <div
                title={rawScheduleTooltip}
                className="mt-1 truncate font-mono text-[10.5px] text-[var(--text-muted)]"
              >
                {task.scheduleType === 'cron'
                  ? `Cron: ${task.cronExpr}`
                  : task.scheduleType === 'interval'
                    ? `间隔: ${task.intervalMinutes} 分钟`
                    : `单次: ${task.runAt ? formatScheduleTimestamp(task.runAt) : '—'}`}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-muted)]">
            <span>
              飞书转发：
              <span className="text-[var(--text-secondary)]">
                {task.forwardToFeishu ? '摸鱼模式转发' : '不转发'}
              </span>
            </span>
            <span>·</span>
            <span>创建于 {formatScheduleTimestamp(task.createdAt)}</span>
            <span>·</span>
            <span>更新于 {formatScheduleTimestamp(task.updatedAt)}</span>
          </div>

          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-3">
            <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                最近执行记录
              </span>
              <div className="flex items-center gap-2">
                {statusBadge(task)}
                {task.lastSessionId && (
                  <button
                    type="button"
                    onClick={() =>
                      void openWorkspaceSessionFromSchedule(task.lastSessionId!)
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)]"
                  >
                    <ExternalLink className="h-3 w-3" />
                    {lastSession ? `查看会话：${lastSession.title}` : '跳转到执行会话'}
                  </button>
                )}
              </div>
            </div>
            {task.lastRunAt ? (
              <>
                <div className="text-[10.5px] text-[var(--text-muted)]">
                  最近运行时间：{formatScheduleTimestamp(task.lastRunAt)}
                </div>
                {task.lastSummary && (
                  <p className="mt-1.5 whitespace-pre-wrap text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                    {task.lastSummary}
                  </p>
                )}
              </>
            ) : (
              <p className="text-[11px] text-[var(--text-muted)]">该任务尚未执行过。</p>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export function WorkspaceScheduledTaskList({
  tasks,
  onEdit
}: {
  tasks: WorkspaceScheduledTask[]
  onEdit: (task: WorkspaceScheduledTask) => void
}) {
  if (tasks.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)]/30 p-10 text-center">
        <Clock className="mx-auto h-8 w-8 text-[var(--text-muted)]" />
        <div className="mt-3 text-sm font-medium text-[var(--text-primary)]">
          暂无匹配的工作区定时任务
        </div>
        <p className="mt-1 text-xs text-[var(--text-muted)]">
          点击右上角「+ 新建定时任务」，为任意本地工作区按 Cron / 固定间隔 / 单次定时自动执行 Prompt。
        </p>
      </div>
    )
  }

  return (
    <div className="space-y-3">
      {tasks.map((task) => (
        <TaskCard key={task.id} task={task} onEdit={onEdit} />
      ))}
    </div>
  )
}
