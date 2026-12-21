import {
  computeNextRunAt,
  isValidCronExpression,
  matchesCronExpression
} from '../shared/schedule-utils'
import type {
  WorkspaceScheduledTask,
  WorkspaceScheduledTaskInput,
  WorkspaceScheduledTaskPatch,
  WorkspaceScheduledTaskRunResult
} from '../shared/scheduled-task-types'
import type { WorkspaceScheduledTaskStore } from './scheduled-task-store'
import {
  isScheduledTaskSession,
  markScheduledTaskSession,
  unmarkScheduledTaskSession
} from './scheduled-session-registry'
import type { SessionHub } from './session-hub'

const TICK_INTERVAL_MS = 30_000
const INITIAL_TICK_DELAY_MS = 3_000
const RUN_TIMEOUT_MS = 30 * 60_000

function localDateKey(d = new Date()): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function minuteKey(d = new Date()): string {
  return `${localDateKey(d)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function summarizeText(text: string, maxLength = 200): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  return clean.length > maxLength ? `${clean.slice(0, maxLength)}…` : clean
}

export class WorkspaceScheduler {
  private timer: ReturnType<typeof setInterval> | null = null
  private initialTimer: ReturnType<typeof setTimeout> | null = null
  private runningIds = new Set<string>()
  private lastCronFireKey = new Map<string, string>()

  constructor(
    private readonly hub: SessionHub,
    private readonly store: WorkspaceScheduledTaskStore
  ) {}

  start(): void {
    this.stop()
    this.initialTimer = setTimeout(() => {
      this.initialTimer = null
      void this.tick()
    }, INITIAL_TICK_DELAY_MS)
    this.timer = setInterval(() => {
      void this.tick()
    }, TICK_INTERVAL_MS)
  }

  stop(): void {
    if (this.initialTimer) {
      clearTimeout(this.initialTimer)
      this.initialTimer = null
    }
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  // ============================================================================
  // CRUD / Snapshot broadcasting
  // ============================================================================

  listTasks(): WorkspaceScheduledTask[] {
    return this.store.list()
  }

  createTask(input: WorkspaceScheduledTaskInput): WorkspaceScheduledTask {
    this.validateInput(input)
    const task = this.store.create(input)
    this.broadcast()
    return task
  }

  updateTask(
    taskId: string,
    patch: WorkspaceScheduledTaskPatch
  ): WorkspaceScheduledTask {
    const cur = this.store.get(taskId)
    if (!cur) throw new Error(`未找到定时任务：${taskId}`)

    const workspaceId = patch.workspaceId ?? cur.workspaceId
    const scheduleType = patch.scheduleType ?? cur.scheduleType
    const cronExpr =
      scheduleType === 'cron'
        ? (patch.cronExpr ?? cur.cronExpr ?? '')
        : undefined
    const intervalMinutes =
      scheduleType === 'interval'
        ? (patch.intervalMinutes ?? cur.intervalMinutes)
        : undefined
    const runAt = scheduleType === 'once' ? (patch.runAt ?? cur.runAt) : undefined
    const sessionMode = patch.sessionMode ?? cur.sessionMode
    const targetSessionId =
      sessionMode === 'reuse_session'
        ? patch.targetSessionId !== undefined
          ? patch.targetSessionId?.trim() || undefined
          : cur.targetSessionId
        : undefined
    const model =
      patch.model !== undefined ? patch.model : cur.model ?? null
    const thinkingLevel =
      patch.thinkingLevel !== undefined
        ? patch.thinkingLevel ?? undefined
        : cur.thinkingLevel

    const merged: WorkspaceScheduledTaskInput = {
      workspaceId,
      title: patch.title ?? cur.title,
      prompt: patch.prompt ?? cur.prompt,
      enabled: patch.enabled ?? cur.enabled,
      scheduleType,
      cronExpr,
      intervalMinutes,
      runAt,
      sessionMode,
      targetSessionId,
      model,
      thinkingLevel,
      forwardToFeishu:
        patch.forwardToFeishu !== undefined
          ? patch.forwardToFeishu
          : cur.forwardToFeishu
    }
    this.validateInput(merged)

    const updated = this.store.update(taskId, {
      workspaceId,
      title: merged.title,
      prompt: merged.prompt,
      enabled: merged.enabled,
      scheduleType,
      cronExpr,
      intervalMinutes,
      runAt,
      sessionMode,
      targetSessionId,
      model,
      thinkingLevel,
      forwardToFeishu: merged.forwardToFeishu
    })
    this.broadcast()
    return updated
  }

  deleteTask(taskId: string): boolean {
    const removed = this.store.delete(taskId)
    if (removed) {
      this.lastCronFireKey.delete(taskId)
      this.broadcast()
    }
    return removed
  }

  setTaskEnabled(taskId: string, enabled: boolean): WorkspaceScheduledTask {
    const cur = this.store.get(taskId)
    if (!cur) throw new Error(`未找到定时任务：${taskId}`)
    const updated = this.store.update(taskId, { enabled: Boolean(enabled) })
    this.broadcast()
    return updated
  }

  handleWorkspaceRemoved(workspaceId: string): number {
    const removed = this.store.removeByWorkspace(workspaceId)
    if (removed > 0) {
      for (const id of Array.from(this.lastCronFireKey.keys())) {
        if (!this.store.get(id)) this.lastCronFireKey.delete(id)
      }
      this.broadcast()
    }
    return removed
  }

  private validateInput(input: WorkspaceScheduledTaskInput): void {
    if (!input.workspaceId?.trim()) {
      throw new Error('请选择所属工作区')
    }
    const ws = this.hub
      .listWorkspaces()
      .find((w) => w.id === input.workspaceId.trim())
    if (!ws) {
      throw new Error(`未找到工作区：${input.workspaceId}`)
    }
    if (!input.title?.trim()) {
      throw new Error('任务标题不能为空')
    }
    if (!input.prompt?.trim()) {
      throw new Error('任务 Prompt 不能为空')
    }
    if (input.scheduleType === 'cron') {
      const expr = input.cronExpr?.trim() ?? ''
      if (!expr || !isValidCronExpression(expr)) {
        throw new Error('Cron 表达式无效，需为 5 段格式（分 时 日 月 周），例如 0 9 * * *')
      }
    } else if (input.scheduleType === 'interval') {
      const minutes = Number(input.intervalMinutes)
      if (!Number.isFinite(minutes) || minutes < 1) {
        throw new Error('间隔时间需为不小于 1 的整数分钟')
      }
    } else if (input.scheduleType === 'once') {
      if (
        input.runAt === undefined ||
        input.runAt === null ||
        !Number.isFinite(Number(input.runAt))
      ) {
        throw new Error('请设置单次定时触发时间')
      }
    } else {
      throw new Error('不支持的调度类型')
    }
    if (
      input.sessionMode !== 'new_session' &&
      input.sessionMode !== 'reuse_session'
    ) {
      throw new Error('不支持的会话策略')
    }
    if (input.sessionMode === 'reuse_session' && input.targetSessionId?.trim()) {
      const targetSid = input.targetSessionId.trim()
      if (
        this.hub.hasSession(targetSid) &&
        !this.hub.hasSession(targetSid, input.workspaceId.trim())
      ) {
        throw new Error('目标固定会话不属于当前所选工作区')
      }
    }
  }

  private broadcast(): void {
    const tasks = this.store.list()
    this.hub.emit({
      type: 'scheduler.updated',
      tasks
    })
  }

  // ============================================================================
  // Scheduling loop
  // ============================================================================

  private async tick(): Promise<void> {
    const now = new Date()
    const nowMs = now.getTime()
    const curMinKey = minuteKey(now)
    const tasks = this.store.list()

    for (const task of tasks) {
      if (!task.enabled) continue
      if (this.runningIds.has(task.id)) continue

      let shouldFire = false
      if (task.scheduleType === 'cron') {
        if (
          task.cronExpr &&
          this.lastCronFireKey.get(task.id) !== curMinKey &&
          matchesCronExpression(task.cronExpr, now)
        ) {
          this.lastCronFireKey.set(task.id, curMinKey)
          shouldFire = true
        }
      } else if (task.scheduleType === 'interval') {
        const intervalMs = Math.max(1, task.intervalMinutes ?? 60) * 60_000
        const lastRun = task.lastRunAt ?? task.createdAt
        if (nowMs - lastRun >= intervalMs) {
          shouldFire = true
        }
      } else if (task.scheduleType === 'once') {
        if (
          task.runAt &&
          nowMs >= task.runAt &&
          (!task.lastRunAt || task.lastRunAt < task.runAt)
        ) {
          shouldFire = true
        }
      }

      if (shouldFire) {
        void this.executeTask(task.id, false)
      }
    }
  }

  async runTaskNow(taskId: string): Promise<WorkspaceScheduledTaskRunResult> {
    return this.executeTask(taskId, true)
  }

  private async executeTask(
    taskId: string,
    manualTrigger: boolean
  ): Promise<WorkspaceScheduledTaskRunResult> {
    if (this.runningIds.has(taskId)) {
      return { status: 'skipped', summary: '该任务正在执行中' }
    }
    const task = this.store.get(taskId)
    if (!task) {
      return { status: 'error', summary: `未找到定时任务：${taskId}` }
    }
    const ws = this.hub.listWorkspaces().find((w) => w.id === task.workspaceId)
    if (!ws) {
      const summary = `所属工作区已不存在：${task.workspaceId}`
      const updated = this.store.update(taskId, {
        lastRunAt: Date.now(),
        lastStatus: 'error',
        lastSummary: summary
      })
      this.broadcast()
      return { status: 'error', summary, task: updated }
    }

    this.runningIds.add(taskId)
    let scheduledSessionId: string | undefined
    try {
      // 1. Resolve target session according to sessionMode
      let sessionId: string
      let createdNew = false

      if (
        task.sessionMode === 'reuse_session' &&
        task.targetSessionId &&
        this.hub.hasSession(task.targetSessionId, task.workspaceId)
      ) {
        if (
          this.hub.isSessionBusy(task.targetSessionId) ||
          isScheduledTaskSession(task.targetSessionId)
        ) {
          const summary = '目标会话正忙，本次执行已跳过'
          const updated = this.store.update(taskId, {
            lastRunAt: Date.now(),
            lastStatus: 'skipped',
            lastSummary: summary
          })
          this.broadcast()
          if (!manualTrigger) {
            this.hub.emit({
              type: 'ui.notify',
              level: 'warning',
              title: '定时任务已跳过',
              message: `「${task.title}」${summary}`
            })
          }
          return { status: 'skipped', summary, sessionId: task.targetSessionId, task: updated }
        }
        sessionId = task.targetSessionId
        // Claim synchronously before any await to prevent concurrent tasks sharing targetSessionId
        scheduledSessionId = sessionId
        markScheduledTaskSession(sessionId)
      } else {
        const created = await this.hub.createSession({
          workspaceId: task.workspaceId,
          cwd: ws.path,
          title: `[定时] ${task.title}`,
          model: task.model
            ? { provider: task.model.provider, id: task.model.id }
            : undefined,
          thinkingLevel: task.thinkingLevel,
          notifyCreated: true,
          skipEmptyCleanup: true
        })
        sessionId = created.id
        createdNew = true
        scheduledSessionId = sessionId
        markScheduledTaskSession(sessionId)
        if (task.sessionMode === 'reuse_session') {
          this.store.update(taskId, { targetSessionId: sessionId })
        }
      }

      // 2. Apply per-task overrides on reused sessions
      if (!createdNew) {
        if (task.model) {
          try {
            await this.hub.setModel(sessionId, task.model.provider, task.model.id)
          } catch (err) {
            console.warn('[workspace-scheduler] Failed to set model override:', err)
          }
        }
        if (task.thinkingLevel) {
          await this.hub.setThinking(sessionId, task.thinkingLevel)
        }
      }

      // 3. Execute prompt and wait for completion (with safety timeout)
      const abortController = new AbortController()
      const timeout = setTimeout(() => {
        abortController.abort()
      }, RUN_TIMEOUT_MS)
      let result
      try {
        result = await this.hub.runSessionPromptAndWait(
          sessionId,
          task.prompt,
          abortController.signal
        )
      } finally {
        clearTimeout(timeout)
      }

      const finishedAt = Date.now()
      let status: 'ok' | 'skipped' | 'error' = 'ok'
      let summary = ''
      if (result.status === 'completed') {
        status = 'ok'
        summary = summarizeText(result.finalText) || '（执行完成，无文本输出）'
      } else if (result.status === 'aborted') {
        status = 'error'
        summary = summarizeText(result.errorMessage ?? '') || '执行被中止（可能超时）'
      } else {
        status = 'error'
        summary = summarizeText(result.errorMessage ?? '') || '定时任务执行失败'
      }

      const finishPatch: Partial<WorkspaceScheduledTask> = {
        lastRunAt: finishedAt,
        lastSessionId: sessionId,
        lastStatus: status,
        lastSummary: summary
      }
      if (
        task.scheduleType === 'once' &&
        status === 'ok' &&
        (!manualTrigger || (task.runAt !== undefined && finishedAt >= task.runAt))
      ) {
        finishPatch.enabled = false
      }
      const updated = this.store.update(taskId, finishPatch)
      this.broadcast()

      // 4. Native desktop notification + toast + Feishu forward (slacking mode)
      this.hub.notifyDesktop({
        title:
          status === 'ok'
            ? `定时任务完成 · ${task.title}`
            : `定时任务异常 · ${task.title}`,
        body: `${ws.name} · ${summary}`.slice(0, 220),
        pluginId: 'scheduler',
        navigateTo: {
          sessionId,
          workspaceId: task.workspaceId
        }
      })

      if (!manualTrigger) {
        this.hub.emit({
          type: 'ui.notify',
          level: status === 'ok' ? 'success' : 'error',
          title: status === 'ok' ? '定时任务完成' : '定时任务异常',
          message: `「${task.title}」${summary}`
        })
      }

      if (task.forwardToFeishu) {
        this.hub.emit({
          type: 'plugin.event',
          pluginId: 'scheduler',
          event: 'workspace.notification',
          sessionId,
          payload: {
            notificationId: `ws-sched-${task.id}-${finishedAt}`,
            taskId: task.id,
            taskTitle: task.title,
            workspaceId: task.workspaceId,
            workspaceName: ws.name,
            cwd: ws.path,
            sessionId,
            status,
            summary,
            forwardToFeishu: true,
            timestamp: finishedAt
          }
        })
      }

      return { status, summary, sessionId, task: updated }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const summary = summarizeText(message) || '定时任务执行失败'
      let updated: WorkspaceScheduledTask | undefined
      try {
        updated = this.store.update(taskId, {
          lastRunAt: Date.now(),
          lastStatus: 'error',
          lastSummary: summary
        })
        this.broadcast()
      } catch {
        // task may have been deleted concurrently
      }
      return { status: 'error', summary, task: updated }
    } finally {
      this.runningIds.delete(taskId)
      if (scheduledSessionId) {
        unmarkScheduledTaskSession(scheduledSessionId)
      }
    }
  }
}

/**
 * Expose next-run computation helper for callers that need a snapshot timestamp.
 */
export function getWorkspaceTaskNextRunAt(
  task: WorkspaceScheduledTask,
  fromDate: Date = new Date()
): number | null {
  return computeNextRunAt(
    {
      scheduleType: task.scheduleType,
      cronExpr: task.cronExpr,
      intervalMinutes: task.intervalMinutes,
      runAt: task.runAt,
      createdAt: task.createdAt,
      lastRunAt: task.lastRunAt
    },
    fromDate
  )
}
