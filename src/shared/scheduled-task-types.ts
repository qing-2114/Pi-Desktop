import type { ThinkingLevel } from './models'

export type WorkspaceScheduleType = 'cron' | 'interval' | 'once'

export type WorkspaceSessionMode = 'new_session' | 'reuse_session'

export type WorkspaceScheduleStatus = 'ok' | 'skipped' | 'error'

export interface WorkspaceScheduledTaskModelRef {
  provider: string
  id: string
  label?: string
}

export interface WorkspaceScheduledTask {
  id: string
  workspaceId: string
  title: string
  prompt: string
  enabled: boolean
  scheduleType: WorkspaceScheduleType
  cronExpr?: string
  intervalMinutes?: number
  runAt?: number
  sessionMode: WorkspaceSessionMode
  targetSessionId?: string
  model?: WorkspaceScheduledTaskModelRef | null
  thinkingLevel?: ThinkingLevel
  forwardToFeishu?: boolean
  lastRunAt?: number
  lastSessionId?: string
  lastStatus?: WorkspaceScheduleStatus
  lastSummary?: string
  createdAt: number
  updatedAt: number
}

export interface WorkspaceScheduledTaskInput {
  workspaceId: string
  title: string
  prompt: string
  enabled?: boolean
  scheduleType: WorkspaceScheduleType
  cronExpr?: string
  intervalMinutes?: number
  runAt?: number
  sessionMode: WorkspaceSessionMode
  targetSessionId?: string | null
  model?: WorkspaceScheduledTaskModelRef | null
  thinkingLevel?: ThinkingLevel | null
  forwardToFeishu?: boolean
}

export type WorkspaceScheduledTaskPatch = Partial<WorkspaceScheduledTaskInput>

export interface WorkspaceScheduledTaskRunResult {
  status: WorkspaceScheduleStatus
  summary: string
  sessionId?: string
  task?: WorkspaceScheduledTask
}
