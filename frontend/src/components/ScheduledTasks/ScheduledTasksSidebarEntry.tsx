import { useEffect } from 'react'
import { Clock, ChevronRight, Loader2 } from 'lucide-react'
import { useAppStore } from '@/stores/app-store'
import { useScheduledTaskStore } from '@/stores/scheduled-task-store'
import { usePiBotStore } from '@/plugins/pi-bot/pi-bot-store'
import { isPluginEnabled } from '@/plugins/registry'

/**
 * Unified "定时任务" entry rendered in both the Workbench Sidebar and the Bots sidebar,
 * right above the `工作 | 摸鱼` segmented toggle. Works even when pi-im is disabled.
 */
export function ScheduledTasksSidebarEntry({ tab }: { tab: 'workspace' | 'bots' }) {
  const open = useAppStore((s) => s.scheduledTasksOpen)
  const toggleScheduledTasksOpen = useAppStore((s) => s.toggleScheduledTasksOpen)
  const enabledPlugins = useAppStore((s) => s.settings.enabledPlugins)
  const deletedPlugins = useAppStore((s) => s.settings.deletedPlugins)
  const piBotEnabled = isPluginEnabled('pi-bot', enabledPlugins, deletedPlugins)

  const workspaceTasks = useScheduledTaskStore((s) => s.tasks)
  const tasksLoaded = useScheduledTaskStore((s) => s.loaded)
  const fetchTasks = useScheduledTaskStore((s) => s.fetchTasks)
  const runningTaskIds = useScheduledTaskStore((s) => s.runningTaskIds)

  const piBotRoutines = usePiBotStore((s) => s.snapshot.routines)
  const piBotLoaded = usePiBotStore((s) => s.loaded)
  const fetchPiBotSnapshot = usePiBotStore((s) => s.fetchSnapshot)

  useEffect(() => {
    if (!tasksLoaded) void fetchTasks()
    if (piBotEnabled && !piBotLoaded) void fetchPiBotSnapshot()
  }, [tasksLoaded, fetchTasks, piBotEnabled, piBotLoaded, fetchPiBotSnapshot])

  const enabledWorkspaceCount = workspaceTasks.filter((t) => t.enabled).length
  const enabledBotCount = piBotEnabled
    ? piBotRoutines.filter((r) => r.enabled).length
    : 0
  const enabledCount = enabledWorkspaceCount + enabledBotCount
  const runningCount = Object.values(runningTaskIds).filter(Boolean).length

  const isActive = open

  return (
    <div className="shrink-0 px-3 pb-2">
      <button
        type="button"
        onClick={() => toggleScheduledTasksOpen(piBotEnabled ? tab : 'workspace')}
        aria-pressed={isActive}
        title={
          piBotEnabled
            ? `定时任务：${enabledWorkspaceCount} 个工作区任务、${enabledBotCount} 个 Bot 任务已启用`
            : `定时任务：${enabledWorkspaceCount} 个工作区任务已启用`
        }
        className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-[12.5px] font-medium transition-colors ${
          isActive
            ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
        }`}
      >
        <span className="flex min-w-0 items-center gap-2">
          <Clock
            className={`h-4 w-4 shrink-0 ${
              isActive ? 'text-sky-400' : 'text-[var(--text-muted)]'
            }`}
          />
          <span className="truncate">定时任务</span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          {runningCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-400">
              <Loader2 className="h-2.5 w-2.5 animate-spin" />
              {runningCount} 运行中
            </span>
          )}
          {enabledCount > 0 && (
            <span className="rounded-full bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[var(--text-secondary)]">
              {enabledCount}
            </span>
          )}
          <ChevronRight
            className={`h-3.5 w-3.5 transition-transform ${
              isActive ? 'rotate-90 text-[var(--text-secondary)]' : 'text-[var(--text-muted)]'
            }`}
          />
        </span>
      </button>
    </div>
  )
}
