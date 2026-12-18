import { randomUUID } from 'node:crypto'
import type {
  Attachment,
  BackgroundTaskItem,
  BackgroundTaskStatus
} from '../shared/models'
import type { AppToolDefinition } from '../shared/plugin-types'
import type { DirectToolExecutionResult } from './adapters/pi-adapter'

const MAX_RUNNING_PER_SESSION = 12
const MAX_FINISHED_PER_SESSION = 30
const MAX_PARTIAL_OUTPUT_CHARS = 12_000
const MAX_RESULT_TEXT_CHARS = 48_000
const MAX_CALLBACK_TEXT_CHARS = 12_000
const PROGRESS_BROADCAST_INTERVAL_MS = 350

export const BACKGROUND_TASK_TOOL_NAMES = new Set([
  'run_tool_async',
  'background_task_status',
  'background_task_wait',
  'background_task_cancel'
])

export interface BackgroundTaskHost {
  validateTool(
    sessionId: string,
    toolName: string,
    args: Record<string, unknown>
  ): { ok: true; preparedArgs: Record<string, unknown> } | { ok: false; error: string }
  getCallableToolNames(sessionId: string): string[]
  executeToolDirect(
    sessionId: string,
    toolName: string,
    args: Record<string, unknown>,
    opts: {
      toolCallId: string
      signal: AbortSignal
      onProgress: (output: string) => void
    }
  ): Promise<DirectToolExecutionResult>
  onTasksChanged(sessionId: string, tasks: BackgroundTaskItem[]): void
  onTaskSettled(sessionId: string, task: BackgroundTaskSnapshot): void
}

export interface BackgroundTaskSnapshot extends BackgroundTaskItem {
  images?: Array<{ data: string; mimeType: string }>
}

interface InternalBackgroundTask {
  id: string
  sessionId: string
  toolName: string
  label?: string
  args: Record<string, unknown>
  status: BackgroundTaskStatus
  notifyOnComplete: boolean
  startedAt: number
  endedAt?: number
  partialOutput?: string
  resultText?: string
  images?: Array<{ data: string; mimeType: string }>
  isError?: boolean
  errorMessage?: string
  timedOut?: boolean
  activeWaiters: number
  abortController: AbortController
  timeoutTimer?: ReturnType<typeof setTimeout>
  settledPromise: Promise<InternalBackgroundTask>
  resolveSettled: (task: InternalBackgroundTask) => void
}

function clampTail(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const omitted = text.length - maxChars
  return `…[前 ${omitted} 字符已省略]…\n${text.slice(-maxChars)}`
}

function clampHeadTail(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const headLen = Math.floor(maxChars * 0.45)
  const tailLen = maxChars - headLen
  const omitted = text.length - headLen - tailLen
  return `${text.slice(0, headLen)}\n\n…[中间 ${omitted} 字符已省略]…\n\n${text.slice(-tailLen)}`
}

function formatDurationMs(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`
  const sec = ms / 1000
  if (sec < 60) return `${sec.toFixed(1)}s`
  const mins = Math.floor(sec / 60)
  const rem = Math.round(sec % 60)
  return `${mins}m${rem}s`
}

function inferTaskLabel(toolName: string, args: Record<string, unknown>): string {
  const candidates = [
    args.command,
    args.cmd,
    args.task,
    args.prompt,
    args.query,
    args.url,
    args.path
  ]
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim()) {
      const compact = val.replace(/\s+/g, ' ').trim()
      return compact.length > 64 ? `${compact.slice(0, 64)}…` : compact
    }
  }
  return toolName
}

function toPublicItem(task: InternalBackgroundTask): BackgroundTaskItem {
  return {
    id: task.id,
    sessionId: task.sessionId,
    toolName: task.toolName,
    label: task.label,
    args: task.args,
    status: task.status,
    notifyOnComplete: task.notifyOnComplete,
    startedAt: task.startedAt,
    endedAt: task.endedAt,
    partialOutput: task.partialOutput,
    resultText: task.resultText,
    isError: task.isError,
    errorMessage: task.errorMessage
  }
}

function toSnapshot(task: InternalBackgroundTask): BackgroundTaskSnapshot {
  return {
    ...toPublicItem(task),
    images: task.images
  }
}

export function buildBackgroundCallbackPayload(tasks: BackgroundTaskSnapshot[]): {
  payload: string
  displayText: string
  attachments: Attachment[]
} {
  const attachments: Attachment[] = []
  const sections: string[] = []

  const header =
    tasks.length === 1
      ? `[后台异步工具已完成] ${tasks[0].toolName}${tasks[0].label && tasks[0].label !== tasks[0].toolName ? ` · ${tasks[0].label}` : ''} (${tasks[0].id})`
      : `[${tasks.length} 个后台异步工具已完成]`

  for (const task of tasks) {
    const duration = formatDurationMs((task.endedAt ?? Date.now()) - task.startedAt)
    const statusLabel =
      task.status === 'completed'
        ? '成功'
        : task.status === 'failed'
          ? '失败'
          : '已取消'
    const rawOutput =
      task.resultText?.trim() ||
      task.errorMessage?.trim() ||
      task.partialOutput?.trim() ||
      '(无文本输出)'
    const output =
      rawOutput.length > MAX_CALLBACK_TEXT_CHARS
        ? `${clampHeadTail(rawOutput, MAX_CALLBACK_TEXT_CHARS)}\n\n(输出较长已截断，可调用 background_task_status(taskId="${task.id}") 查看更多)`
        : rawOutput

    const lines = [
      `### 任务 \`${task.id}\` · \`${task.toolName}\`（${statusLabel}，耗时 ${duration}）`,
      task.label && task.label !== task.toolName ? `摘要：${task.label}` : '',
      `结果：\n${output}`
    ].filter(Boolean)

    if (task.images && task.images.length > 0) {
      let imgIdx = 0
      for (const img of task.images) {
        if (!img?.data) continue
        imgIdx++
        const mimeType = img.mimeType || 'image/png'
        const ext = mimeType.split('/')[1] || 'png'
        attachments.push({
          id: `att-bg-${task.id}-${imgIdx}`,
          kind: 'image',
          name: `${task.toolName}-${task.id}-${imgIdx}.${ext}`,
          mimeType,
          dataUrl: `data:${mimeType};base64,${img.data}`
        })
      }
      lines.push(`(附带 ${task.images.length} 张图片)`)
    }

    sections.push(lines.join('\n'))
  }

  const body = `${header}\n\n${sections.join('\n\n---\n\n')}\n\n请基于以上后台工具执行结果继续处理并向用户汇报关键结论。`

  return {
    payload: `<background_task_callback>\n${body}\n</background_task_callback>`,
    displayText: body,
    attachments
  }
}

export class BackgroundTaskManager {
  private tasksBySession = new Map<string, Map<string, InternalBackgroundTask>>()
  private broadcastTimers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(private readonly host: BackgroundTaskHost) {}

  listTasks(sessionId: string): BackgroundTaskItem[] {
    const map = this.tasksBySession.get(sessionId)
    if (!map || map.size === 0) return []
    return Array.from(map.values())
      .sort((a, b) => {
        const aRunning = a.status === 'running' ? 0 : 1
        const bRunning = b.status === 'running' ? 0 : 1
        if (aRunning !== bRunning) return aRunning - bRunning
        return b.startedAt - a.startedAt
      })
      .map(toPublicItem)
  }

  getTask(sessionId: string, taskId: string): BackgroundTaskItem | undefined {
    const task = this.tasksBySession.get(sessionId)?.get(taskId)
    return task ? toPublicItem(task) : undefined
  }

  hasRunningTasks(sessionId: string): boolean {
    const map = this.tasksBySession.get(sessionId)
    if (!map) return false
    for (const task of map.values()) {
      if (task.status === 'running') return true
    }
    return false
  }

  startTask(params: {
    sessionId: string
    toolName: string
    args: Record<string, unknown>
    label?: string
    notifyOnComplete?: boolean
    timeoutSeconds?: number
  }): { ok: true; task: BackgroundTaskItem } | { ok: false; error: string } {
    const toolName = params.toolName.trim()
    if (!toolName) {
      return { ok: false, error: 'tool 参数不能为空。' }
    }
    if (BACKGROUND_TASK_TOOL_NAMES.has(toolName)) {
      return {
        ok: false,
        error: `不能通过 run_tool_async 嵌套调用后台任务管理工具 "${toolName}"。`
      }
    }

    const sessionMap = this.getOrCreateSessionMap(params.sessionId)
    let runningCount = 0
    for (const existing of sessionMap.values()) {
      if (existing.status === 'running') runningCount++
    }
    if (runningCount >= MAX_RUNNING_PER_SESSION) {
      return {
        ok: false,
        error: `当前会话已有 ${runningCount} 个后台任务正在运行（上限 ${MAX_RUNNING_PER_SESSION}），请等待部分任务完成或取消后再启动新任务。`
      }
    }

    const validation = this.host.validateTool(params.sessionId, toolName, params.args)
    if (!validation.ok) {
      return { ok: false, error: validation.error }
    }

    const id = `bg-${randomUUID().slice(0, 8)}`
    const abortController = new AbortController()
    let resolveSettled!: (task: InternalBackgroundTask) => void
    const settledPromise = new Promise<InternalBackgroundTask>((resolve) => {
      resolveSettled = resolve
    })

    const task: InternalBackgroundTask = {
      id,
      sessionId: params.sessionId,
      toolName,
      label: params.label?.trim() || inferTaskLabel(toolName, validation.preparedArgs),
      args: validation.preparedArgs,
      status: 'running',
      notifyOnComplete: params.notifyOnComplete !== false,
      startedAt: Date.now(),
      activeWaiters: 0,
      abortController,
      settledPromise,
      resolveSettled
    }

    if (
      typeof params.timeoutSeconds === 'number' &&
      Number.isFinite(params.timeoutSeconds) &&
      params.timeoutSeconds > 0
    ) {
      const clampedSec = Math.min(3600, Math.max(1, params.timeoutSeconds))
      task.timeoutTimer = setTimeout(() => {
        if (task.status !== 'running') return
        task.timedOut = true
        task.abortController.abort()
      }, clampedSec * 1000)
    }

    sessionMap.set(id, task)
    this.broadcastImmediate(params.sessionId)

    void this.runTaskInBackground(task)

    return { ok: true, task: toPublicItem(task) }
  }

  private async runTaskInBackground(task: InternalBackgroundTask): Promise<void> {
    try {
      const result = await this.host.executeToolDirect(
        task.sessionId,
        task.toolName,
        task.args,
        {
          toolCallId: `async-${task.id}`,
          signal: task.abortController.signal,
          onProgress: (output) => {
            if (task.status !== 'running') return
            task.partialOutput = clampTail(output, MAX_PARTIAL_OUTPUT_CHARS)
            this.scheduleBroadcast(task.sessionId)
          }
        }
      )

      if (task.timeoutTimer) {
        clearTimeout(task.timeoutTimer)
        task.timeoutTimer = undefined
      }

      // Already finalized by cancelTask / cancelSessionTasks
      if (task.status !== 'running') {
        return
      }

      task.endedAt = Date.now()
      task.images = result.images

      if (task.timedOut) {
        task.status = 'failed'
        task.isError = true
        task.errorMessage = `后台任务执行超时已中止。`
        task.resultText = clampHeadTail(
          result.text || task.partialOutput || task.errorMessage,
          MAX_RESULT_TEXT_CHARS
        )
      } else if (task.abortController.signal.aborted) {
        task.status = 'aborted'
        task.isError = true
        task.errorMessage = '后台任务已被取消。'
        task.resultText = clampHeadTail(
          result.text || task.partialOutput || task.errorMessage,
          MAX_RESULT_TEXT_CHARS
        )
      } else if (result.isError) {
        task.status = 'failed'
        task.isError = true
        task.resultText = clampHeadTail(result.text || '(执行失败)', MAX_RESULT_TEXT_CHARS)
        task.errorMessage = result.text?.slice(0, 400) || '工具返回错误'
      } else {
        task.status = 'completed'
        task.isError = false
        task.resultText = clampHeadTail(result.text || '', MAX_RESULT_TEXT_CHARS)
      }
    } catch (err) {
      if (task.timeoutTimer) {
        clearTimeout(task.timeoutTimer)
        task.timeoutTimer = undefined
      }
      if (task.status !== 'running') {
        return
      }
      task.endedAt = Date.now()
      if (task.timedOut) {
        task.status = 'failed'
        task.isError = true
        task.errorMessage = '后台任务执行超时已中止。'
        task.resultText = task.partialOutput || task.errorMessage
      } else if (task.abortController.signal.aborted) {
        task.status = 'aborted'
        task.isError = true
        task.errorMessage = '后台任务已被取消。'
        task.resultText = task.partialOutput || task.errorMessage
      } else {
        const msg = err instanceof Error ? err.message : String(err)
        task.status = 'failed'
        task.isError = true
        task.errorMessage = msg
        task.resultText = msg
      }
    }

    this.pruneFinishedTasks(task.sessionId)
    const suppressCallback = task.activeWaiters > 0
    task.resolveSettled(task)
    this.broadcastImmediate(task.sessionId)

    if (task.notifyOnComplete && task.status !== 'aborted' && !suppressCallback) {
      this.host.onTaskSettled(task.sessionId, toSnapshot(task))
    }
  }

  async waitForTasks(
    sessionId: string,
    taskIds?: string[],
    timeoutSeconds = 60,
    signal?: AbortSignal
  ): Promise<{
    tasks: BackgroundTaskItem[]
    timedOut: boolean
    aborted: boolean
    missingIds: string[]
  }> {
    const map = this.tasksBySession.get(sessionId)
    const missingIds: string[] = []
    const targets: InternalBackgroundTask[] = []

    if (taskIds && taskIds.length > 0) {
      for (const rawId of taskIds) {
        const id = String(rawId).trim()
        if (!id) continue
        const found = map?.get(id)
        if (found) {
          targets.push(found)
        } else {
          missingIds.push(id)
        }
      }
    } else if (map) {
      for (const task of map.values()) {
        if (task.status === 'running') {
          targets.push(task)
        }
      }
    }

    const runningTargets = targets.filter((t) => t.status === 'running')
    if (runningTargets.length === 0) {
      return {
        tasks: targets.map(toPublicItem),
        timedOut: false,
        aborted: false,
        missingIds
      }
    }

    if (signal?.aborted) {
      return {
        tasks: targets.map(toPublicItem),
        timedOut: false,
        aborted: true,
        missingIds
      }
    }

    const clampedTimeoutMs = Math.min(600, Math.max(1, timeoutSeconds)) * 1000
    let timedOut = false
    let aborted = false
    let timer: ReturnType<typeof setTimeout> | undefined

    for (const t of runningTargets) {
      t.activeWaiters++
    }

    try {
      await new Promise<void>((resolve) => {
        const done = () => {
          if (timer) clearTimeout(timer)
          signal?.removeEventListener('abort', onAbort)
          resolve()
        }
        const onAbort = () => {
          aborted = true
          done()
        }
        signal?.addEventListener('abort', onAbort, { once: true })
        timer = setTimeout(() => {
          timedOut = true
          done()
        }, clampedTimeoutMs)

        void Promise.all(runningTargets.map((t) => t.settledPromise)).then(() => {
          done()
        })
      })
    } finally {
      for (const t of runningTargets) {
        t.activeWaiters = Math.max(0, t.activeWaiters - 1)
      }
    }

    return {
      tasks: targets.map(toPublicItem),
      timedOut,
      aborted,
      missingIds
    }
  }

  cancelTask(sessionId: string, taskId: string): boolean {
    const task = this.tasksBySession.get(sessionId)?.get(taskId)
    if (!task || task.status !== 'running') return false
    if (task.timeoutTimer) {
      clearTimeout(task.timeoutTimer)
      task.timeoutTimer = undefined
    }
    task.status = 'aborted'
    task.endedAt = Date.now()
    task.isError = true
    task.errorMessage = '已取消后台任务。'
    if (!task.resultText && task.partialOutput) {
      task.resultText = task.partialOutput
    }
    task.abortController.abort()
    task.resolveSettled(task)
    this.pruneFinishedTasks(sessionId)
    this.broadcastImmediate(sessionId)
    return true
  }

  dismissTask(sessionId: string, taskId: string): boolean {
    const map = this.tasksBySession.get(sessionId)
    if (!map) return false
    const task = map.get(taskId)
    if (!task) return false
    if (task.status === 'running') {
      this.cancelTask(sessionId, taskId)
    }
    map.delete(taskId)
    if (map.size === 0) {
      this.tasksBySession.delete(sessionId)
    }
    this.broadcastImmediate(sessionId)
    return true
  }

  clearCompletedTasks(sessionId: string): number {
    const map = this.tasksBySession.get(sessionId)
    if (!map) return 0
    let removed = 0
    for (const [id, task] of Array.from(map.entries())) {
      if (task.status !== 'running') {
        map.delete(id)
        removed++
      }
    }
    if (map.size === 0) {
      this.tasksBySession.delete(sessionId)
    }
    if (removed > 0) {
      this.broadcastImmediate(sessionId)
    }
    return removed
  }

  cancelSessionTasks(sessionId: string, clearAll = true): void {
    const timer = this.broadcastTimers.get(sessionId)
    if (timer) {
      clearTimeout(timer)
      this.broadcastTimers.delete(sessionId)
    }
    const map = this.tasksBySession.get(sessionId)
    if (!map) return
    for (const task of map.values()) {
      if (task.timeoutTimer) {
        clearTimeout(task.timeoutTimer)
        task.timeoutTimer = undefined
      }
      if (task.status === 'running') {
        task.notifyOnComplete = false
        task.status = 'aborted'
        task.endedAt = Date.now()
        task.isError = true
        task.errorMessage = '会话已重置或关闭，后台任务已中止。'
        task.abortController.abort()
        task.resolveSettled(task)
      }
    }
    if (clearAll) {
      this.tasksBySession.delete(sessionId)
    }
    this.host.onTasksChanged(sessionId, this.listTasks(sessionId))
  }

  disposeAll(): void {
    for (const sessionId of Array.from(this.tasksBySession.keys())) {
      this.cancelSessionTasks(sessionId, true)
    }
    for (const timer of this.broadcastTimers.values()) {
      clearTimeout(timer)
    }
    this.broadcastTimers.clear()
  }

  getSystemPromptSection(): string {
    return [
      '## 异步后台工具调用（Background Async Tools）',
      '当你需要执行耗时较长的工具（如构建、测试、安装依赖、长时间命令、批量抓取网页、图片生成、浏览器自动化、子代理等），且不希望阻塞当前对话轮次时，可以使用异步后台工具：',
      '- `run_tool_async({ tool, args, label?, notifyOnComplete?, timeoutSeconds? })`：把当前会话中任意可用工具（如 `bash`、`powershell`、`web_fetch`、`web_search`、`image_gen`、`subagent` 等）放到后台异步执行，并立即返回 `taskId`，当前轮次可继续其他工作或先回复用户。',
      '- 默认 `notifyOnComplete: true`：后台任务完成后，系统会自动把结果以 `<background_task_callback>` 回调消息推送回当前会话（若会话正在执行则自动注入，若空闲则自动唤醒你继续处理），**无需循环轮询**。',
      '- `background_task_status({ taskId? })`：查看某个任务或当前会话所有后台任务的实时状态与输出。',
      '- `background_task_wait({ taskIds?, timeoutSeconds? })`：当你希望在同一轮次内显式汇合等待一个或多个后台任务完成时调用。',
      '- `background_task_cancel({ taskId })`：中止仍在运行的后台任务。',
      '- 简短快速的工具调用（如单次 `read`、`edit`、`ls`、`grep`）请直接同步调用，不要过度使用 `run_tool_async`。'
    ].join('\n')
  }

  createTools(): AppToolDefinition[] {
    return [
      {
        name: 'run_tool_async',
        label: '异步后台调用工具',
        description:
          '在后台异步执行当前会话中的任意其他工具（如 bash、powershell、web_fetch、web_search、image_gen、subagent 等），立即返回 taskId 而不阻塞当前轮次。任务完成后默认会自动回调通知并唤醒会话。',
        parameters: {
          type: 'object',
          properties: {
            tool: {
              type: 'string',
              description: '要异步执行的目标工具名称（例如 "bash"、"powershell"、"web_fetch"、"image_gen"、"subagent"）'
            },
            args: {
              type: 'object',
              description: '传递给目标工具的参数对象（与直接调用该工具时的参数结构一致）',
              properties: {}
            },
            label: {
              type: 'string',
              description: '可选的简短任务标题，用于 UI 展示和回调提示（例如 "运行单测"、"抓取文档"）'
            },
            notifyOnComplete: {
              type: 'boolean',
              description: '任务完成后是否自动将结果推送并唤醒会话（默认 true）',
              default: true
            },
            timeoutSeconds: {
              type: 'number',
              description: '可选的超时时间（秒，范围 1~3600），超时后自动中止任务'
            }
          },
          required: ['tool', 'args']
        },
        execute: async (rawArgs, ctx) => {
          const toolName = String(rawArgs.tool ?? '').trim()
          const targetArgs =
            rawArgs.args && typeof rawArgs.args === 'object' && !Array.isArray(rawArgs.args)
              ? (rawArgs.args as Record<string, unknown>)
              : {}
          const label = typeof rawArgs.label === 'string' ? rawArgs.label : undefined
          const notifyOnComplete =
            typeof rawArgs.notifyOnComplete === 'boolean' ? rawArgs.notifyOnComplete : true
          const timeoutSeconds =
            typeof rawArgs.timeoutSeconds === 'number' ? rawArgs.timeoutSeconds : undefined

          const started = this.startTask({
            sessionId: ctx.sessionId,
            toolName,
            args: targetArgs,
            label,
            notifyOnComplete,
            timeoutSeconds
          })

          if (!started.ok) {
            return {
              content: started.error,
              isError: true,
              details: { error: started.error }
            }
          }

          const task = started.task
          return {
            content: JSON.stringify(
              {
                taskId: task.id,
                tool: task.toolName,
                label: task.label,
                status: task.status,
                notifyOnComplete: task.notifyOnComplete,
                message: task.notifyOnComplete
                  ? '后台任务已启动，当前轮次不会被阻塞。任务完成后将自动推送结果并唤醒会话，无需轮询。'
                  : '后台任务已启动（已关闭自动通知），稍后可通过 background_task_status 或 background_task_wait 获取结果。'
              },
              null,
              2
            ),
            details: {
              taskId: task.id,
              toolName: task.toolName,
              label: task.label,
              status: task.status,
              notifyOnComplete: task.notifyOnComplete
            }
          }
        }
      },
      {
        name: 'background_task_status',
        label: '查看后台任务状态',
        description:
          '查看指定 taskId 的后台任务详情、实时输出或最终结果；不传 taskId 时列出当前会话的所有后台任务。',
        parameters: {
          type: 'object',
          properties: {
            taskId: {
              type: 'string',
              description: '可选的任务 ID；留空则列出当前会话的全部后台任务'
            }
          }
        },
        execute: async (rawArgs, ctx) => {
          const taskId = typeof rawArgs.taskId === 'string' ? rawArgs.taskId.trim() : ''
          if (taskId) {
            const task = this.getTask(ctx.sessionId, taskId)
            if (!task) {
              return {
                content: `未找到后台任务 "${taskId}"。`,
                isError: true
              }
            }
            const duration = formatDurationMs((task.endedAt ?? Date.now()) - task.startedAt)
            return {
              content: JSON.stringify(
                {
                  taskId: task.id,
                  tool: task.toolName,
                  label: task.label,
                  status: task.status,
                  duration,
                  notifyOnComplete: task.notifyOnComplete,
                  output:
                    task.status === 'running'
                      ? task.partialOutput || '(尚无输出)'
                      : task.resultText || task.errorMessage || '(无输出)',
                  errorMessage: task.errorMessage
                },
                null,
                2
              ),
              details: task
            }
          }

          const tasks = this.listTasks(ctx.sessionId)
          if (tasks.length === 0) {
            return {
              content: '当前会话暂无后台任务。',
              details: { tasks: [] }
            }
          }
          const summary = tasks.map((t) => ({
            taskId: t.id,
            tool: t.toolName,
            label: t.label,
            status: t.status,
            duration: formatDurationMs((t.endedAt ?? Date.now()) - t.startedAt),
            notifyOnComplete: t.notifyOnComplete,
            preview: (t.status === 'running' ? t.partialOutput : t.resultText || t.errorMessage)?.slice(
              0,
              240
            )
          }))
          return {
            content: JSON.stringify(summary, null, 2),
            details: { tasks }
          }
        }
      },
      {
        name: 'background_task_wait',
        label: '等待后台任务完成',
        description:
          '阻塞等待指定的一个或多个后台任务完成（不传 taskIds 则等待当前所有运行中的后台任务），返回它们的执行结果。',
        parameters: {
          type: 'object',
          properties: {
            taskIds: {
              type: 'array',
              description: '要等待的 taskId 列表；留空则等待当前会话所有运行中的后台任务',
              items: { type: 'string' }
            },
            timeoutSeconds: {
              type: 'number',
              description: '最长等待秒数（默认 60，最大 600）；超时后仅结束等待，不会取消后台任务',
              default: 60
            }
          }
        },
        execute: async (rawArgs, ctx) => {
          const taskIds = Array.isArray(rawArgs.taskIds)
            ? rawArgs.taskIds.map((x) => String(x)).filter(Boolean)
            : undefined
          const timeoutSeconds =
            typeof rawArgs.timeoutSeconds === 'number' && Number.isFinite(rawArgs.timeoutSeconds)
              ? rawArgs.timeoutSeconds
              : 60

          const waited = await this.waitForTasks(
            ctx.sessionId,
            taskIds,
            timeoutSeconds,
            ctx.signal
          )

          return {
            content: JSON.stringify(
              {
                timedOut: waited.timedOut,
                aborted: waited.aborted,
                missingIds: waited.missingIds.length > 0 ? waited.missingIds : undefined,
                tasks: waited.tasks.map((t) => ({
                  taskId: t.id,
                  tool: t.toolName,
                  label: t.label,
                  status: t.status,
                  duration: formatDurationMs((t.endedAt ?? Date.now()) - t.startedAt),
                  output:
                    t.status === 'running'
                      ? t.partialOutput || '(仍在运行，尚无输出)'
                      : t.resultText || t.errorMessage || '(无输出)'
                }))
              },
              null,
              2
            ),
            details: waited
          }
        }
      },
      {
        name: 'background_task_cancel',
        label: '取消后台任务',
        description: '取消当前会话中正在运行的指定后台任务。',
        parameters: {
          type: 'object',
          properties: {
            taskId: {
              type: 'string',
              description: '要取消的后台任务 ID'
            }
          },
          required: ['taskId']
        },
        execute: async (rawArgs, ctx) => {
          const taskId = String(rawArgs.taskId ?? '').trim()
          if (!taskId) {
            return { content: '请提供有效的 taskId。', isError: true }
          }
          const cancelled = this.cancelTask(ctx.sessionId, taskId)
          if (!cancelled) {
            return {
              content: `后台任务 "${taskId}" 不存在或已结束，无法取消。`,
              isError: true
            }
          }
          return {
            content: `已取消后台任务 "${taskId}"。`,
            details: { taskId, status: 'aborted' }
          }
        }
      }
    ]
  }

  private getOrCreateSessionMap(sessionId: string): Map<string, InternalBackgroundTask> {
    let map = this.tasksBySession.get(sessionId)
    if (!map) {
      map = new Map()
      this.tasksBySession.set(sessionId, map)
    }
    return map
  }

  private pruneFinishedTasks(sessionId: string): void {
    const map = this.tasksBySession.get(sessionId)
    if (!map) return
    const finished = Array.from(map.values())
      .filter((t) => t.status !== 'running')
      .sort((a, b) => (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt))
    if (finished.length <= MAX_FINISHED_PER_SESSION) return
    for (const stale of finished.slice(MAX_FINISHED_PER_SESSION)) {
      map.delete(stale.id)
    }
  }

  private scheduleBroadcast(sessionId: string): void {
    if (this.broadcastTimers.has(sessionId)) return
    const timer = setTimeout(() => {
      this.broadcastTimers.delete(sessionId)
      this.host.onTasksChanged(sessionId, this.listTasks(sessionId))
    }, PROGRESS_BROADCAST_INTERVAL_MS)
    this.broadcastTimers.set(sessionId, timer)
  }

  private broadcastImmediate(sessionId: string): void {
    const pending = this.broadcastTimers.get(sessionId)
    if (pending) {
      clearTimeout(pending)
      this.broadcastTimers.delete(sessionId)
    }
    this.host.onTasksChanged(sessionId, this.listTasks(sessionId))
  }
}
