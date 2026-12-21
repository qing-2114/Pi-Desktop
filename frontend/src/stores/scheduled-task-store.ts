import { create } from 'zustand'
import type {
  WorkspaceScheduledTask,
  WorkspaceScheduledTaskInput,
  WorkspaceScheduledTaskPatch,
  WorkspaceScheduledTaskRunResult
} from '@shared/scheduled-task-types'
import type { SessionDetail } from '@shared/models'
import { getDesktopAPI, getSchedulerAPI } from '@/services/desktop-client'
import { useAppStore } from '@/stores/app-store'
import * as mockSimulator from '@/mock/simulator'
import { MOCK_SESSIONS, MOCK_WORKSPACES } from '@/mock/seed'

const MOCK_STORAGE_KEY = 'pi-desktop-mock-scheduled-tasks-v1'

function buildMockSeedTasks(): WorkspaceScheduledTask[] {
  const now = Date.now()
  const buildSession = MOCK_SESSIONS.find((s) => s.id === 'sess-build-check')
  return [
    {
      id: 'wsched-mock-health',
      workspaceId: MOCK_WORKSPACES[0]?.id ?? 'ws-pi-app',
      title: '每日代码健康巡检',
      prompt:
        '请检查最近 24 小时内的 git 提交与改动，梳理潜在回归风险、未覆盖的边界情况与 TODO，并给出 3 条以内可执行的改进建议。',
      enabled: true,
      scheduleType: 'cron',
      cronExpr: '0 9 * * 1-5',
      sessionMode: 'reuse_session',
      targetSessionId: buildSession?.id,
      model: null,
      thinkingLevel: 'medium',
      forwardToFeishu: true,
      lastRunAt: now - 3 * 3600_000,
      lastSessionId: buildSession?.id,
      lastStatus: 'ok',
      lastSummary: '已完成巡检：发现 1 处构建脚本兼容性风险，建议为 Windows 路径补充规范化处理。',
      createdAt: now - 5 * 24 * 3600_000,
      updatedAt: now - 3 * 3600_000
    },
    {
      id: 'wsched-mock-notes',
      workspaceId: MOCK_WORKSPACES[1]?.id ?? 'ws-notes',
      title: '每 2 小时自动整理笔记待办',
      prompt:
        '扫描工作区 inbox/ 与 notes/ 目录中新增的 Markdown，提取其中包含 TODO / 待办 / 截止日期的条目，输出一份精简的今日待办清单。',
      enabled: true,
      scheduleType: 'interval',
      intervalMinutes: 120,
      sessionMode: 'new_session',
      model: null,
      thinkingLevel: 'low',
      forwardToFeishu: false,
      lastRunAt: now - 2 * 3600_000,
      lastStatus: 'ok',
      lastSummary: '已生成今日待办 4 条，其中 1 条已逾期。',
      createdAt: now - 2 * 24 * 3600_000,
      updatedAt: now - 2 * 3600_000
    },
    {
      id: 'wsched-mock-release',
      workspaceId: MOCK_WORKSPACES[2]?.id ?? 'ws-api',
      title: '发版前依赖安全检查',
      prompt:
        '在发布前检查 package.json 与 lockfile 的依赖变更，确认是否存在高危漏洞或重复依赖，并输出检查结论。',
      enabled: false,
      scheduleType: 'once',
      runAt: now + 18 * 3600_000,
      sessionMode: 'new_session',
      model: null,
      thinkingLevel: 'high',
      forwardToFeishu: true,
      createdAt: now - 3600_000,
      updatedAt: now - 3600_000
    }
  ]
}

function loadMockTasks(): WorkspaceScheduledTask[] {
  try {
    const raw = window.localStorage.getItem(MOCK_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as unknown
      if (Array.isArray(parsed)) {
        return parsed.filter(
          (t): t is WorkspaceScheduledTask =>
            Boolean(t) && typeof t === 'object' && typeof (t as WorkspaceScheduledTask).id === 'string'
        )
      }
    }
  } catch {
    // ignore corrupted preview storage
  }
  return buildMockSeedTasks()
}

function persistMockTasks(tasks: WorkspaceScheduledTask[]): void {
  try {
    window.localStorage.setItem(MOCK_STORAGE_KEY, JSON.stringify(tasks))
  } catch {
    // ignore storage quota / privacy mode errors
  }
}

function makeMockId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `wsched-${crypto.randomUUID().slice(0, 8)}`
    }
  } catch {
    // ignore
  }
  return `wsched-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
}

function sortTasks(tasks: WorkspaceScheduledTask[]): WorkspaceScheduledTask[] {
  return [...tasks].sort((a, b) => b.createdAt - a.createdAt)
}

function mockCreateTask(input: WorkspaceScheduledTaskInput): WorkspaceScheduledTask {
  const now = Date.now()
  return {
    id: makeMockId(),
    workspaceId: input.workspaceId,
    title: input.title.trim() || '未命名定时任务',
    prompt: input.prompt.trim(),
    enabled: input.enabled ?? true,
    scheduleType: input.scheduleType,
    cronExpr:
      input.scheduleType === 'cron'
        ? input.cronExpr?.trim() || '0 9 * * *'
        : undefined,
    intervalMinutes:
      input.scheduleType === 'interval'
        ? Math.max(1, Math.round(Number(input.intervalMinutes ?? 60) || 60))
        : undefined,
    runAt: input.scheduleType === 'once' ? input.runAt : undefined,
    sessionMode: input.sessionMode === 'reuse_session' ? 'reuse_session' : 'new_session',
    targetSessionId:
      input.sessionMode === 'reuse_session'
        ? input.targetSessionId?.trim() || undefined
        : undefined,
    model: input.model ? { ...input.model } : null,
    thinkingLevel: input.thinkingLevel ?? undefined,
    forwardToFeishu: input.forwardToFeishu ?? true,
    createdAt: now,
    updatedAt: now
  }
}

function mockApplyPatch(
  cur: WorkspaceScheduledTask,
  patch: WorkspaceScheduledTaskPatch
): WorkspaceScheduledTask {
  const {
    workspaceId,
    title,
    prompt,
    enabled,
    scheduleType,
    cronExpr,
    intervalMinutes,
    runAt,
    sessionMode,
    targetSessionId,
    model,
    thinkingLevel,
    forwardToFeishu
  } = patch
  const nextScheduleType = scheduleType ?? cur.scheduleType
  return {
    ...cur,
    workspaceId: workspaceId?.trim() || cur.workspaceId,
    title: title !== undefined ? title.trim() || cur.title : cur.title,
    prompt: prompt !== undefined ? prompt.trim() : cur.prompt,
    enabled: enabled ?? cur.enabled,
    scheduleType: nextScheduleType,
    cronExpr:
      nextScheduleType === 'cron'
        ? cronExpr !== undefined
          ? cronExpr.trim()
          : cur.cronExpr ?? '0 9 * * *'
        : undefined,
    intervalMinutes:
      nextScheduleType === 'interval'
        ? intervalMinutes !== undefined
          ? Math.max(1, Math.round(Number(intervalMinutes) || 60))
          : cur.intervalMinutes ?? 60
        : undefined,
    runAt: nextScheduleType === 'once' ? runAt ?? cur.runAt : undefined,
    sessionMode: sessionMode ?? cur.sessionMode,
    targetSessionId:
      (sessionMode ?? cur.sessionMode) === 'reuse_session'
        ? targetSessionId !== undefined
          ? targetSessionId?.trim() || undefined
          : cur.targetSessionId
        : undefined,
    model: model !== undefined ? (model ? { ...model } : null) : cur.model,
    thinkingLevel:
      thinkingLevel !== undefined ? thinkingLevel ?? undefined : cur.thinkingLevel,
    forwardToFeishu: forwardToFeishu ?? cur.forwardToFeishu,
    updatedAt: Date.now()
  }
}

function mockCreateSessionForTask(task: WorkspaceScheduledTask): string {
  const appState = useAppStore.getState()
  const ws = appState.workspaces.find((w) => w.id === task.workspaceId)
  const now = Date.now()
  const model =
    (task.model
      ? appState.models.find(
          (m) =>
            m.id === task.model?.id &&
            (m.providerId === task.model.provider || m.provider === task.model.provider)
        )
      : undefined) ??
    appState.models.find((m) => m.isDefault) ??
    appState.models[0]
  const detail: SessionDetail = {
    id: makeMockId(),
    workspaceId: task.workspaceId,
    cwd: ws?.path ?? '~',
    title: `[定时] ${task.title}`,
    status: 'idle',
    model: model
      ? { provider: model.provider, id: model.id, name: model.name || model.id }
      : undefined,
    thinkingLevel: task.thinkingLevel ?? appState.settings.defaultThinkingLevel,
    messageCount: 0,
    createdAt: now,
    updatedAt: now,
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      contextUsed: 0,
      contextWindow: model?.contextWindow ?? 200000
    },
    messages: []
  }
  useAppStore.getState().upsertAndSelectSession(detail, false)
  return detail.id
}

function extractLastAssistantText(sessionId: string): string {
  const sess = useAppStore.getState().sessions[sessionId]
  if (!sess) return ''
  for (let i = sess.messages.length - 1; i >= 0; i--) {
    const m = sess.messages[i]
    if (m.role !== 'assistant') continue
    const texts: string[] = []
    for (const blk of m.blocks) {
      if (blk.type === 'text' && blk.content.trim()) texts.push(blk.content.trim())
    }
    if (texts.length > 0) return texts.join('\n')
  }
  return ''
}

export interface ScheduledTaskStoreState {
  tasks: WorkspaceScheduledTask[]
  loaded: boolean
  loading: boolean
  runningTaskIds: Record<string, boolean>
  fetchTasks: () => Promise<void>
  syncTasks: (tasks: WorkspaceScheduledTask[]) => void
  createTask: (input: WorkspaceScheduledTaskInput) => Promise<WorkspaceScheduledTask | null>
  updateTask: (
    taskId: string,
    patch: WorkspaceScheduledTaskPatch
  ) => Promise<WorkspaceScheduledTask | null>
  deleteTask: (taskId: string) => Promise<void>
  toggleTask: (taskId: string, enabled: boolean) => Promise<void>
  runTaskNow: (taskId: string) => Promise<WorkspaceScheduledTaskRunResult | null>
  removeTasksForWorkspace: (workspaceId: string) => void
}

export const useScheduledTaskStore = create<ScheduledTaskStoreState>((set, get) => ({
  tasks: [],
  loaded: false,
  loading: false,
  runningTaskIds: {},

  fetchTasks: async () => {
    if (get().loading) return
    const scheduler = getSchedulerAPI()
    if (!scheduler) {
      set({ tasks: sortTasks(loadMockTasks()), loaded: true, loading: false })
      return
    }
    set({ loading: true })
    try {
      const tasks = await scheduler.list()
      set({ tasks: sortTasks(Array.isArray(tasks) ? tasks : []), loaded: true, loading: false })
    } catch (err) {
      set({ loaded: true, loading: false })
      useAppStore
        .getState()
        .pushToast(
          `加载工作区定时任务失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
  },

  syncTasks: (tasks) =>
    set({
      tasks: sortTasks(Array.isArray(tasks) ? tasks : []),
      loaded: true
    }),

  createTask: async (input) => {
    const scheduler = getSchedulerAPI()
    if (!scheduler) {
      const created = mockCreateTask(input)
      const next = sortTasks([created, ...get().tasks])
      set({ tasks: next, loaded: true })
      persistMockTasks(next)
      useAppStore.getState().pushToast(`已创建定时任务「${created.title}」`, 'success')
      return created
    }
    try {
      const created = await scheduler.create(input)
      set((s) => ({
        tasks: sortTasks([created, ...s.tasks.filter((t) => t.id !== created.id)]),
        loaded: true
      }))
      useAppStore.getState().pushToast(`已创建定时任务「${created.title}」`, 'success')
      return created
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `创建定时任务失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
      return null
    }
  },

  updateTask: async (taskId, patch) => {
    const scheduler = getSchedulerAPI()
    if (!scheduler) {
      const cur = get().tasks.find((t) => t.id === taskId)
      if (!cur) return null
      const updated = mockApplyPatch(cur, patch)
      const next = get().tasks.map((t) => (t.id === taskId ? updated : t))
      set({ tasks: next })
      persistMockTasks(next)
      useAppStore.getState().pushToast(`已更新定时任务「${updated.title}」`, 'success')
      return updated
    }
    try {
      const updated = await scheduler.update(taskId, patch)
      set((s) => ({
        tasks: s.tasks.map((t) => (t.id === taskId ? updated : t))
      }))
      useAppStore.getState().pushToast(`已更新定时任务「${updated.title}」`, 'success')
      return updated
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `更新定时任务失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
      return null
    }
  },

  deleteTask: async (taskId) => {
    const scheduler = getSchedulerAPI()
    if (!scheduler) {
      const next = get().tasks.filter((t) => t.id !== taskId)
      set({ tasks: next })
      persistMockTasks(next)
      useAppStore.getState().pushToast('已删除定时任务', 'info')
      return
    }
    try {
      await scheduler.delete(taskId)
      set((s) => ({ tasks: s.tasks.filter((t) => t.id !== taskId) }))
      useAppStore.getState().pushToast('已删除定时任务', 'info')
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `删除定时任务失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
  },

  toggleTask: async (taskId, enabled) => {
    const scheduler = getSchedulerAPI()
    if (!scheduler) {
      const next = get().tasks.map((t) =>
        t.id === taskId ? { ...t, enabled, updatedAt: Date.now() } : t
      )
      set({ tasks: next })
      persistMockTasks(next)
      return
    }
    try {
      const updated = await scheduler.toggle(taskId, enabled)
      set((s) => ({
        tasks: s.tasks.map((t) => (t.id === taskId ? updated : t))
      }))
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `${enabled ? '启用' : '停用'}定时任务失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
  },

  runTaskNow: async (taskId) => {
    const appStore = useAppStore.getState()
    set((s) => ({ runningTaskIds: { ...s.runningTaskIds, [taskId]: true } }))
    try {
      const scheduler = getSchedulerAPI()
      if (!scheduler) {
        const task = get().tasks.find((t) => t.id === taskId)
        if (!task) return null
        let sessionId: string
        if (
          task.sessionMode === 'reuse_session' &&
          task.targetSessionId &&
          appStore.sessions[task.targetSessionId]
        ) {
          const target = appStore.sessions[task.targetSessionId]
          if (target.status !== 'idle') {
            const summary = '目标会话正忙，本次执行已跳过'
            const updated = { ...task, lastRunAt: Date.now(), lastStatus: 'skipped' as const, lastSummary: summary }
            const next = get().tasks.map((t) => (t.id === taskId ? updated : t))
            set({ tasks: next })
            persistMockTasks(next)
            appStore.pushToast(summary, 'warning', '定时任务已跳过')
            return { status: 'skipped', summary, sessionId: target.id, task: updated }
          }
          sessionId = task.targetSessionId
        } else {
          sessionId = mockCreateSessionForTask(task)
          if (task.sessionMode === 'reuse_session') {
            const next = get().tasks.map((t) =>
              t.id === taskId ? { ...t, targetSessionId: sessionId } : t
            )
            set({ tasks: next })
            persistMockTasks(next)
          }
        }
        await mockSimulator.sendPrompt(sessionId, task.prompt)
        const text = extractLastAssistantText(sessionId)
        const summary = text
          ? text.replace(/\s+/g, ' ').trim().slice(0, 140)
          : '（模拟）执行完成，无文本输出'
        const cur = get().tasks.find((t) => t.id === taskId)
        if (!cur) return null
        const updated: WorkspaceScheduledTask = {
          ...cur,
          lastRunAt: Date.now(),
          lastSessionId: sessionId,
          lastStatus: 'ok',
          lastSummary: summary,
          enabled:
            cur.scheduleType === 'once' &&
            cur.enabled &&
            cur.runAt !== undefined &&
            Date.now() >= cur.runAt
              ? false
              : cur.enabled,
          updatedAt: Date.now()
        }
        const next = get().tasks.map((t) => (t.id === taskId ? updated : t))
        set({ tasks: next })
        persistMockTasks(next)
        appStore.pushToast(`执行完成：${summary}`, 'success', '定时任务完成')
        return { status: 'ok', summary, sessionId, task: updated }
      }

      const res = await scheduler.runNow(taskId)
      if (res?.task) {
        set((s) => ({
          tasks: s.tasks.map((t) => (t.id === taskId ? res.task! : t))
        }))
      }
      if (res) {
        appStore.pushToast(
          res.status === 'skipped'
            ? `已跳过：${res.summary}`
            : res.status === 'error'
              ? `执行异常：${res.summary}`
              : `执行完成：${res.summary}`,
          res.status === 'error' ? 'error' : res.status === 'skipped' ? 'warning' : 'success',
          '定时任务'
        )
      }
      return res
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      appStore.pushToast(`触发执行失败：${message}`, 'error')
      return null
    } finally {
      set((s) => {
        const next = { ...s.runningTaskIds }
        delete next[taskId]
        return { runningTaskIds: next }
      })
    }
  },

  removeTasksForWorkspace: (workspaceId) => {
    const next = get().tasks.filter((t) => t.workspaceId !== workspaceId)
    if (next.length === get().tasks.length) return
    set({ tasks: next })
    if (!getDesktopAPI()) persistMockTasks(next)
  }
}))

// Keep preview tasks in sync when a workspace is removed from the local workspace list
useAppStore.subscribe((state, prevState) => {
  if (state.workspaces === prevState.workspaces) return
  if (state.workspaces.length === 0) return
  const validIds = new Set(state.workspaces.map((w) => w.id))
  const schedulerState = useScheduledTaskStore.getState()
  const hasStale = schedulerState.tasks.some((t) => !validIds.has(t.workspaceId))
  if (!hasStale) return
  const next = schedulerState.tasks.filter((t) => validIds.has(t.workspaceId))
  useScheduledTaskStore.setState({ tasks: next })
  if (!getDesktopAPI()) persistMockTasks(next)
})
