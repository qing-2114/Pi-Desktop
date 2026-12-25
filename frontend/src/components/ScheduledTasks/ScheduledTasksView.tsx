import { useEffect, useMemo, useState } from 'react'
import { Calendar, Clock, Loader2, Plus, Search, X } from 'lucide-react'
import type { WorkspaceScheduledTask } from '@shared/scheduled-task-types'
import { useAppStore } from '@/stores/app-store'
import { useScheduledTaskStore } from '@/stores/scheduled-task-store'
import { CustomSelect, type SelectOption } from '@/components/common/CustomSelect'
import { WorkspaceScheduledTaskList } from './WorkspaceScheduledTaskList'
import {
  ScheduledTaskEditorModal,
  type ScheduledTaskEditorTarget
} from './ScheduledTaskEditorModal'

const ALL = '__all__'

export function ScheduledTasksView() {
  const closeView = useAppStore((s) => s.setScheduledTasksOpen)
  const workspaces = useAppStore((s) => s.workspaces)
  const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId)

  const tasks = useScheduledTaskStore((s) => s.tasks)
  const tasksLoaded = useScheduledTaskStore((s) => s.loaded)
  const tasksLoading = useScheduledTaskStore((s) => s.loading)
  const fetchTasks = useScheduledTaskStore((s) => s.fetchTasks)

  const [query, setQuery] = useState('')
  const [workspaceFilter, setWorkspaceFilter] = useState<string>(ALL)
  const [editorTarget, setEditorTarget] = useState<ScheduledTaskEditorTarget | null>(null)

  useEffect(() => {
    if (!tasksLoaded) void fetchTasks()
  }, [tasksLoaded, fetchTasks])

  const workspacesById = useMemo(
    () => new Map(workspaces.map((w) => [w.id, w])),
    [workspaces]
  )

  const q = query.trim().toLowerCase()

  const filteredWorkspaceTasks = useMemo(() => {
    return tasks.filter((task) => {
      if (workspaceFilter !== ALL && task.workspaceId !== workspaceFilter) return false
      if (!q) return true
      const wsName = workspacesById.get(task.workspaceId)?.name ?? ''
      return (
        task.title.toLowerCase().includes(q) ||
        task.prompt.toLowerCase().includes(q) ||
        wsName.toLowerCase().includes(q)
      )
    })
  }, [tasks, workspaceFilter, q, workspacesById])

  const workspaceOptions = useMemo<Array<SelectOption<string>>>(() => {
    const options: Array<SelectOption<string>> = [
      { value: ALL, label: `全部工作区（${tasks.length}）` }
    ]
    for (const w of workspaces) {
      const count = tasks.filter((t) => t.workspaceId === w.id).length
      options.push({ value: w.id, label: w.name, meta: `${count} 个任务` })
    }
    return options
  }, [workspaces, tasks])

  const enabledWorkspaceCount = tasks.filter((t) => t.enabled).length

  const openCreateEditor = () => {
    const defaultWorkspaceId =
      workspaceFilter !== ALL
        ? workspaceFilter
        : activeWorkspaceId || workspaces[0]?.id
    setEditorTarget({ defaultWorkspaceId })
  }

  const isLoading = !tasksLoaded && tasksLoading

  return (
    <section className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* Header */}
      <header className="flex shrink-0 flex-col gap-3 border-b border-[var(--border-subtle)] px-5 pt-4 pb-4 select-none">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80">
              <Clock className="h-4.5 w-4.5 text-sky-400" />
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-[15px] font-semibold text-[var(--text-primary)]">
                定时任务中心
              </h1>
              <p className="truncate text-[11.5px] text-[var(--text-muted)]">
                管理 Code Agent 工作区的定时任务 · 共 {enabledWorkspaceCount} 个已启用
              </p>
            </div>
          </div>
          <div className="app-no-drag flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={openCreateEditor}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 text-xs font-medium whitespace-nowrap text-[var(--accent-foreground)] transition-opacity hover:opacity-90"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>新建定时任务</span>
            </button>
            <button
              type="button"
              onClick={() => closeView(false)}
              title="关闭定时任务中心，返回会话"
              aria-label="关闭定时任务中心"
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/60 px-2.5 text-[11.5px] font-medium whitespace-nowrap text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
              返回
            </button>
          </div>
        </div>
      </header>

      {/* Toolbar: search & workspace filter */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/25 px-5 py-3">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索工作区定时任务标题、Prompt 或工作区…"
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-1.5 pr-2.5 pl-8 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
          />
        </div>

        <div className="w-[190px] shrink-0">
          <CustomSelect
            value={workspaceFilter}
            options={workspaceOptions}
            onChange={setWorkspaceFilter}
            ariaLabel="按工作区筛选"
            className="w-full"
          />
        </div>
      </div>

      {/* Task list */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {isLoading ? (
          <div className="flex items-center justify-center gap-2 py-16 text-xs text-[var(--text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" />
            正在加载定时任务…
          </div>
        ) : (
          <WorkspaceScheduledTaskList
            tasks={filteredWorkspaceTasks}
            onEdit={(task: WorkspaceScheduledTask) =>
              setEditorTarget({ workspaceTask: task })
            }
          />
        )}

        {tasksLoaded && filteredWorkspaceTasks.length === 0 && (
          <div className="mt-4 flex items-center justify-center gap-1.5 text-[11px] text-[var(--text-muted)]">
            <Calendar className="h-3.5 w-3.5" />
            工作区定时任务采用 Cron / 固定间隔 / 单次定时触发，到点自动在目标工作区执行。
          </div>
        )}
      </div>

      <ScheduledTaskEditorModal
        target={editorTarget}
        onClose={() => setEditorTarget(null)}
      />
    </section>
  )
}
