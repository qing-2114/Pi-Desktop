import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type {
  WorkspaceScheduledTask,
  WorkspaceScheduledTaskInput
} from '../shared/scheduled-task-types'

interface PersistedScheduledTasksFile {
  version: number
  tasks: WorkspaceScheduledTask[]
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf-8')
  renameSync(tmpPath, filePath)
}

function cloneTask(task: WorkspaceScheduledTask): WorkspaceScheduledTask {
  return {
    ...task,
    model: task.model ? { ...task.model } : task.model
  }
}

/**
 * Atomic JSON persistence for workspace (Code Agent) scheduled tasks.
 * Follows the same atomic write pattern as WorkerStateStore.
 */
export class WorkspaceScheduledTaskStore {
  private tasks: WorkspaceScheduledTask[] = []

  constructor(private readonly filePath: string) {
    this.load()
  }

  private load(): void {
    try {
      if (!existsSync(this.filePath)) {
        this.tasks = []
        return
      }
      const raw = readFileSync(this.filePath, 'utf-8')
      const parsed = JSON.parse(raw) as unknown
      const list = Array.isArray(parsed)
        ? (parsed as WorkspaceScheduledTask[])
        : ((parsed as PersistedScheduledTasksFile | null)?.tasks ?? [])
      this.tasks = Array.isArray(list)
        ? list
            .filter((t) => t && typeof t === 'object' && typeof t.id === 'string')
            .map((t) => cloneTask(t))
        : []
    } catch {
      this.tasks = []
    }
  }

  private save(): void {
    const payload: PersistedScheduledTasksFile = {
      version: 1,
      tasks: this.tasks
    }
    writeJsonAtomic(this.filePath, payload)
  }

  list(): WorkspaceScheduledTask[] {
    return this.tasks
      .map((t) => cloneTask(t))
      .sort((a, b) => b.createdAt - a.createdAt)
  }

  get(taskId: string): WorkspaceScheduledTask | undefined {
    const found = this.tasks.find((t) => t.id === taskId)
    return found ? cloneTask(found) : undefined
  }

  create(input: WorkspaceScheduledTaskInput): WorkspaceScheduledTask {
    const now = Date.now()
    const task: WorkspaceScheduledTask = {
      id: `wsched-${randomUUID().slice(0, 8)}`,
      workspaceId: input.workspaceId.trim(),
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
      runAt:
        input.scheduleType === 'once' && Number.isFinite(input.runAt)
          ? Number(input.runAt)
          : undefined,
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
    this.tasks = [task, ...this.tasks]
    this.save()
    return cloneTask(task)
  }

  update(
    taskId: string,
    patch: Partial<Omit<WorkspaceScheduledTask, 'id' | 'createdAt'>>
  ): WorkspaceScheduledTask {
    const idx = this.tasks.findIndex((t) => t.id === taskId)
    if (idx === -1) throw new Error(`未找到定时任务：${taskId}`)
    const cur = this.tasks[idx]
    const now = Date.now()
    const next: WorkspaceScheduledTask = {
      ...cur,
      updatedAt: now
    }

    if (patch.workspaceId !== undefined && patch.workspaceId.trim()) {
      next.workspaceId = patch.workspaceId.trim()
    }
    if (patch.title !== undefined) {
      next.title = patch.title.trim() || cur.title
    }
    if (patch.prompt !== undefined) {
      next.prompt = patch.prompt.trim()
    }
    if (patch.enabled !== undefined) {
      next.enabled = Boolean(patch.enabled)
    }
    if (patch.scheduleType !== undefined) {
      next.scheduleType = patch.scheduleType
    }
    if ('cronExpr' in patch) {
      next.cronExpr = patch.cronExpr?.trim() || undefined
    }
    if ('intervalMinutes' in patch) {
      next.intervalMinutes =
        patch.intervalMinutes !== undefined
          ? Math.max(1, Math.round(Number(patch.intervalMinutes) || 60))
          : undefined
    }
    if ('runAt' in patch) {
      next.runAt =
        patch.runAt !== undefined && Number.isFinite(patch.runAt)
          ? Number(patch.runAt)
          : undefined
    }
    if (next.scheduleType === 'cron') {
      next.intervalMinutes = undefined
      next.runAt = undefined
      if (!next.cronExpr) next.cronExpr = cur.cronExpr ?? '0 9 * * *'
    } else if (next.scheduleType === 'interval') {
      next.cronExpr = undefined
      next.runAt = undefined
      if (next.intervalMinutes === undefined) next.intervalMinutes = 60
    } else {
      next.cronExpr = undefined
      next.intervalMinutes = undefined
    }
    if (patch.sessionMode !== undefined) {
      next.sessionMode =
        patch.sessionMode === 'reuse_session' ? 'reuse_session' : 'new_session'
    }
    if ('targetSessionId' in patch) {
      next.targetSessionId = patch.targetSessionId?.trim() || undefined
    }
    if (next.sessionMode !== 'reuse_session') {
      next.targetSessionId = undefined
    }
    if ('model' in patch) {
      next.model = patch.model ? { ...patch.model } : null
    }
    if ('thinkingLevel' in patch) {
      next.thinkingLevel = patch.thinkingLevel
    }
    if (patch.forwardToFeishu !== undefined) {
      next.forwardToFeishu = Boolean(patch.forwardToFeishu)
    }
    if ('lastRunAt' in patch) {
      next.lastRunAt = patch.lastRunAt
    }
    if ('lastSessionId' in patch) {
      next.lastSessionId = patch.lastSessionId
    }
    if ('lastStatus' in patch) {
      next.lastStatus = patch.lastStatus
    }
    if ('lastSummary' in patch) {
      next.lastSummary = patch.lastSummary
    }

    this.tasks[idx] = next
    this.save()
    return cloneTask(next)
  }

  delete(taskId: string): boolean {
    const before = this.tasks.length
    this.tasks = this.tasks.filter((t) => t.id !== taskId)
    if (this.tasks.length === before) return false
    this.save()
    return true
  }

  removeByWorkspace(workspaceId: string): number {
    const before = this.tasks.length
    this.tasks = this.tasks.filter((t) => t.workspaceId !== workspaceId)
    const removed = before - this.tasks.length
    if (removed > 0) this.save()
    return removed
  }
}
