import { useEffect, useMemo, useState } from 'react'
import {
  Bot,
  Calendar,
  Clock,
  FolderOpen,
  Loader2,
  Plus,
  Search,
  X
} from 'lucide-react'
import type { BotRoutine } from '@shared/pi-bot-types'
import type { WorkspaceScheduledTask } from '@shared/scheduled-task-types'
import { useAppStore } from '@/stores/app-store'
import { useScheduledTaskStore } from '@/stores/scheduled-task-store'
import { usePiBotStore } from '@/plugins/pi-bot/pi-bot-store'
import { isPluginEnabled } from '@/plugins/registry'
import { isElectronRuntime } from '@/services/desktop-client'
import { CustomSelect, type SelectOption } from '@/components/common/CustomSelect'
import { WorkspaceScheduledTaskList } from './WorkspaceScheduledTaskList'
import { BotScheduledTaskList } from './BotScheduledTaskList'
import {
  ScheduledTaskEditorModal,
  type ScheduledTaskEditorTarget
} from './ScheduledTaskEditorModal'

const ALL = '__all__'

export function ScheduledTasksView({
  standaloneTopBar = false
}: {
  /** True when rendered at the top of the window without TopBar (e.g. inside BotsWorkspace) */
  standaloneTopBar?: boolean
} = {}) {
  const isElectron = isElectronRuntime()
  const tab = useAppStore((s) => s.scheduledTasksTab)
  const setTab = useAppStore((s) => s.setScheduledTasksTab)
  const closeView = useAppStore((s) => s.setScheduledTasksOpen)
  const workspaces = useAppStore((s) => s.workspaces)
  const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId)
  const enabledPlugins = useAppStore((s) => s.settings.enabledPlugins)
  const deletedPlugins = useAppStore((s) => s.settings.deletedPlugins)
  const piBotEnabled = isPluginEnabled('pi-bot', enabledPlugins, deletedPlugins)
  const effectiveTab = piBotEnabled ? tab : 'workspace'

  const tasks = useScheduledTaskStore((s) => s.tasks)
  const tasksLoaded = useScheduledTaskStore((s) => s.loaded)
  const tasksLoading = useScheduledTaskStore((s) => s.loading)
  const fetchTasks = useScheduledTaskStore((s) => s.fetchTasks)

  const routines = usePiBotStore((s) => s.snapshot.routines)
  const bots = usePiBotStore((s) => s.snapshot.bots)
  const groups = usePiBotStore((s) => s.snapshot.groups)
  const piBotLoaded = usePiBotStore((s) => s.loaded)
  const fetchPiBotSnapshot = usePiBotStore((s) => s.fetchSnapshot)

  const [query, setQuery] = useState('')
  const [workspaceFilter, setWorkspaceFilter] = useState<string>(ALL)
  const [botFilter, setBotFilter] = useState<string>(ALL)
  const [kindFilter, setKindFilter] = useState<'all' | 'routine' | 'proactive'>('all')
  const [editorTarget, setEditorTarget] = useState<ScheduledTaskEditorTarget | null>(null)

  useEffect(() => {
    if (!tasksLoaded) void fetchTasks()
  }, [tasksLoaded, fetchTasks])

  useEffect(() => {
    if (piBotEnabled && !piBotLoaded) void fetchPiBotSnapshot()
  }, [piBotEnabled, piBotLoaded, fetchPiBotSnapshot])

  useEffect(() => {
    if (!piBotEnabled && tab === 'bots') {
      setTab('workspace')
    }
  }, [piBotEnabled, tab, setTab])

  useEffect(() => {
    if (!piBotEnabled && editorTarget?.scope === 'bot') {
      setEditorTarget(null)
    }
  }, [piBotEnabled, editorTarget])

  const botsById = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots])
  const groupsById = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups])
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

  const filteredBotRoutines = useMemo<BotRoutine[]>(() => {
    return routines
      .filter((routine) => {
        if (botFilter !== ALL && routine.botId !== botFilter) return false
        if (kindFilter !== 'all' && routine.kind !== kindFilter) return false
        if (!q) return true
        const botName = botsById.get(routine.botId)?.name ?? ''
        const chatId = routine.targetChatId ?? ''
        const groupName = chatId.startsWith('group_')
          ? groupsById.get(chatId.slice(6))?.name ?? ''
          : ''
        return (
          routine.name.toLowerCase().includes(q) ||
          routine.prompt.toLowerCase().includes(q) ||
          botName.toLowerCase().includes(q) ||
          groupName.toLowerCase().includes(q)
        )
      })
      .sort((a, b) => b.createdAt - a.createdAt)
  }, [routines, botFilter, kindFilter, q, botsById, groupsById])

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

  const botFilterOptions = useMemo<Array<SelectOption<string>>>(() => {
    const options: Array<SelectOption<string>> = [
      { value: ALL, label: `全部 Bots（${routines.length}）` }
    ]
    for (const b of bots) {
      const count = routines.filter((r) => r.botId === b.id).length
      options.push({ value: b.id, label: b.name, meta: `${count} 个任务` })
    }
    return options
  }, [bots, routines])

  const kindOptions: Array<SelectOption<'all' | 'routine' | 'proactive'>> = [
    { value: 'all', label: '全部类型' },
    { value: 'routine', label: '定时必达' },
    { value: 'proactive', label: 'Muse 主动发现' }
  ]

  const enabledWorkspaceCount = tasks.filter((t) => t.enabled).length
  const enabledBotCount = piBotEnabled ? routines.filter((r) => r.enabled).length : 0

  const openCreateEditor = () => {
    if (effectiveTab === 'workspace') {
      const defaultWorkspaceId =
        workspaceFilter !== ALL
          ? workspaceFilter
          : activeWorkspaceId || workspaces[0]?.id
      setEditorTarget({ scope: 'workspace', defaultWorkspaceId })
    } else {
      const defaultBotId =
        botFilter !== ALL ? botFilter : bots.find((b) => b.isChief)?.id ?? bots[0]?.id
      setEditorTarget({ scope: 'bot', defaultBotId })
    }
  }

  const isLoading =
    effectiveTab === 'workspace' ? !tasksLoaded && tasksLoading : !piBotLoaded

  return (
    <section className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* Header */}
      <header
        className={`flex shrink-0 flex-col gap-3 border-b border-[var(--border-subtle)] px-5 pt-4 pb-4 select-none ${
          standaloneTopBar ? 'app-drag-region' : ''
        }`}
      >
        <div
          className={`flex items-start justify-between gap-3 ${
            standaloneTopBar && isElectron ? 'pr-[144px]' : ''
          }`}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80">
              <Clock className="h-4.5 w-4.5 text-sky-400" />
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-[15px] font-semibold text-[var(--text-primary)]">
                定时任务中心
              </h1>
              <p className="truncate text-[11.5px] text-[var(--text-muted)]">
                {piBotEnabled
                  ? `统一管理 Code Agent 工作区与 Bots 的定时任务 · 共 ${enabledWorkspaceCount + enabledBotCount} 个已启用`
                  : `管理 Code Agent 工作区的定时任务 · 共 ${enabledWorkspaceCount} 个已启用`}
              </p>
            </div>
          </div>
          <div className="app-no-drag flex shrink-0 items-center gap-2">
            {!piBotEnabled && (
              <button
                type="button"
                onClick={openCreateEditor}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 text-xs font-medium whitespace-nowrap text-[var(--accent-foreground)] transition-opacity hover:opacity-90"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>新建定时任务</span>
              </button>
            )}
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

        {piBotEnabled && (
          <div className="app-no-drag flex flex-wrap items-center justify-between gap-3">
            {/* Segmented tabs */}
            <div
              role="tablist"
              aria-label="定时任务作用域"
              className="inline-flex items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 p-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={effectiveTab === 'workspace'}
                onClick={() => setTab('workspace')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-all ${
                  effectiveTab === 'workspace'
                    ? 'bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <FolderOpen className="h-3.5 w-3.5 shrink-0" />
                <span>工作区</span>
                <span className="rounded-full bg-[var(--bg-surface)] px-1.5 text-[10px] tabular-nums text-[var(--text-muted)]">
                  {enabledWorkspaceCount}/{tasks.length}
                </span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={effectiveTab === 'bots'}
                onClick={() => setTab('bots')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-all ${
                  effectiveTab === 'bots'
                    ? 'bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Bot className="h-3.5 w-3.5 shrink-0" />
                <span>Bots</span>
                <span className="rounded-full bg-[var(--bg-surface)] px-1.5 text-[10px] tabular-nums text-[var(--text-muted)]">
                  {enabledBotCount}/{routines.length}
                </span>
              </button>
            </div>

            <button
              type="button"
              onClick={openCreateEditor}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium whitespace-nowrap text-[var(--accent-foreground)] transition-opacity hover:opacity-90"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>新建定时任务</span>
            </button>
          </div>
        )}
      </header>

      {/* Toolbar: search & scope filters */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/25 px-5 py-3">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              effectiveTab === 'workspace'
                ? '搜索工作区定时任务标题、Prompt 或工作区…'
                : '搜索 Bot 定时任务名称、Prompt 或归属 Bot…'
            }
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-1.5 pr-2.5 pl-8 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
          />
        </div>

        {effectiveTab === 'workspace' ? (
          <div className="w-[190px] shrink-0">
            <CustomSelect
              value={workspaceFilter}
              options={workspaceOptions}
              onChange={setWorkspaceFilter}
              ariaLabel="按工作区筛选"
              className="w-full"
            />
          </div>
        ) : (
          <>
            <div className="w-[190px] shrink-0">
              <CustomSelect
                value={botFilter}
                options={botFilterOptions}
                onChange={setBotFilter}
                ariaLabel="按 Bot 筛选"
                className="w-full"
              />
            </div>
            <div className="w-[150px] shrink-0">
              <CustomSelect
                value={kindFilter}
                options={kindOptions}
                onChange={setKindFilter}
                ariaLabel="按类型筛选"
                className="w-full"
              />
            </div>
          </>
        )}
      </div>

      {/* Task list */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {isLoading ? (
          <div className="flex items-center justify-center gap-2 py-16 text-xs text-[var(--text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" />
            正在加载定时任务…
          </div>
        ) : effectiveTab === 'workspace' ? (
          <WorkspaceScheduledTaskList
            tasks={filteredWorkspaceTasks}
            onEdit={(task: WorkspaceScheduledTask) =>
              setEditorTarget({ scope: 'workspace', workspaceTask: task })
            }
          />
        ) : (
          <BotScheduledTaskList
            routines={filteredBotRoutines}
            onEdit={(routine: BotRoutine) =>
              setEditorTarget({ scope: 'bot', botRoutine: routine })
            }
          />
        )}

        {effectiveTab === 'workspace' && tasksLoaded && filteredWorkspaceTasks.length === 0 && (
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
