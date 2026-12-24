import type {
  AppSettings,
  Attachment,
  ModelInfo,
  SessionDetail,
  SessionSource,
  SessionSummary,
  SessionUsage,
  SystemNoticeMessage,
  ThinkingLevel,
  UIRequest,
  UIResponse,
  Workspace
} from './models'
import type {
  AppEvent,
  CreateSessionRequest,
  DesktopNotificationPayload,
  GlobalInstructionsData,
  SendPromptRequest
} from './protocol'
import type {
  WorkspaceScheduledTask,
  WorkspaceScheduledTaskInput,
  WorkspaceScheduledTaskPatch,
  WorkspaceScheduledTaskRunResult
} from './scheduled-task-types'

export interface JsonSchemaProperty {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object'
  description?: string
  enum?: Array<string | number | boolean>
  items?: JsonSchemaProperty
  properties?: Record<string, JsonSchemaProperty>
  required?: string[]
  default?: unknown
}

export interface JsonSchemaObject {
  type: 'object'
  properties: Record<string, JsonSchemaProperty>
  required?: string[]
  additionalProperties?: boolean
}

export interface PluginManifest {
  id: string
  name: string
  version: string
  description: string
  author?: string
  defaultEnabled?: boolean
}

export interface AppToolResult {
  content: string
  images?: Array<{ data: string; mimeType: string }>
  details?: unknown
  isError?: boolean
  meta?: Record<string, unknown>
}

export interface AppToolExecutionContext {
  sessionId: string
  cwd: string
  signal?: AbortSignal
  onProgress: (output: string, mode?: 'append' | 'replace') => void
}

export interface AppToolDefinition {
  name: string
  label: string
  description: string
  /** Optional session scope filter; defaults to 'all'. 'main_only' excludes child subagent sessions. 'non_bot' excludes pi-bot. 'main_only_non_bot' excludes pi-bot, subagent, and ephemeral side sessions. 'pi-bot' restricts strictly to pi-bot sessions. */
  scope?: 'all' | 'feishu' | 'main_only' | 'non_bot' | 'main_only_non_bot' | 'pi-bot'
  /** Optional fine-grained per-session predicate checked when mounting tools */
  matchSession?: (meta: {
    sessionId: string
    workspaceId?: string
    source?: SessionSource
    isSubagent?: boolean
    isEphemeral?: boolean
  }) => boolean
  parameters: JsonSchemaObject
  execute(args: Record<string, unknown>, ctx: AppToolExecutionContext): Promise<AppToolResult>
}

export interface PluginStorage {
  get<T = unknown>(key: string): Promise<T | undefined>
  set<T = unknown>(key: string, value: T): Promise<void>
  delete(key: string): Promise<void>
}

export interface CreateSubagentSessionRequest {
  id?: string
  parentSessionId: string
  roleName: string
  title: string
  cwd?: string
  tools?: string[]
  excludeTools?: string[]
  systemPrompt?: string
  model?: { provider: string; id: string }
  thinkingLevel?: ThinkingLevel
}

export interface RunSessionPromptResult {
  status: 'completed' | 'failed' | 'aborted'
  finalText: string
  errorMessage?: string
  turns: number
  toolCallCount: number
  model?: { provider: string; id: string; name: string }
  usage?: SessionUsage
  toolCalls?: Array<{
    toolName: string
    args: Record<string, unknown>
    status: string
    resultText?: string
    startedAt: number
    endedAt?: number
  }>
}

export interface WorkerPluginHostAPI {
  getAgentDir(): string
  listWorkspaces(): Workspace[]
  addWorkspace(path: string, name?: string): Workspace
  removeWorkspace(workspaceId: string): Promise<void>
  listModels(): ModelInfo[]
  getSettings(): AppSettings
  updateSettings(patch: Partial<AppSettings>): AppSettings
  getGlobalInstructions(): GlobalInstructionsData
  saveGlobalInstructions(content: string): Promise<GlobalInstructionsData>
  listPlugins(): Array<PluginManifest & { enabled: boolean }>
  setPluginEnabled(pluginId: string, enabled: boolean): Promise<void>
  listScheduledTasks(): WorkspaceScheduledTask[]
  createScheduledTask(input: WorkspaceScheduledTaskInput): WorkspaceScheduledTask
  updateScheduledTask(
    taskId: string,
    patch: WorkspaceScheduledTaskPatch
  ): WorkspaceScheduledTask
  deleteScheduledTask(taskId: string): boolean
  setScheduledTaskEnabled(taskId: string, enabled: boolean): WorkspaceScheduledTask
  runScheduledTaskNow(taskId: string): Promise<WorkspaceScheduledTaskRunResult>
  listPendingUIRequests(): UIRequest[]
  respondUI(requestId: string, response: UIResponse): boolean
  listSessions(workspaceId?: string): SessionSummary[]
  getSession(sessionId: string): Promise<SessionDetail>
  getSessionUsage(sessionId: string): Promise<SessionUsage | null>
  createSession(req: CreateSessionRequest): Promise<SessionDetail>
  createSubagentSession(req: CreateSubagentSessionRequest): Promise<SessionDetail>
  disposeSession(sessionId: string): Promise<void>
  deleteSession(sessionId: string): Promise<void>
  renameSession(sessionId: string, title: string): Promise<void>
  setSessionArchived(sessionId: string, archived: boolean): Promise<void>
  compactSession(sessionId: string, customInstructions?: string): Promise<void>
  setSessionModel(sessionId: string, provider: string, modelId: string): Promise<void>
  setSessionThinking(sessionId: string, level: ThinkingLevel): Promise<void>
  setSessionSystemPrompt(sessionId: string, systemPrompt: string): void
  prompt(req: SendPromptRequest): Promise<void>
  runSessionPromptAndWait(
    sessionId: string,
    text: string,
    signal?: AbortSignal,
    attachments?: Attachment[]
  ): Promise<RunSessionPromptResult>
  followUp(sessionId: string, text: string, attachments?: Attachment[]): Promise<void>
  steer(sessionId: string, text: string, attachments?: Attachment[]): Promise<void>
  abort(sessionId: string): Promise<void>
  emitSystemNotice(
    sessionId: string,
    notice: Omit<SystemNoticeMessage, 'id' | 'role' | 'createdAt'>
  ): void
  notifyDesktop(payload: DesktopNotificationPayload): void
  invokePlugin<T = unknown>(pluginId: string, action: string, payload?: unknown): Promise<T>
  callMain<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T>
  completeText(params: {
    providerId?: string
    modelId?: string
    thinkingLevel?: ThinkingLevel
    systemPrompt?: string
    prompt: string
    maxTokens?: number
    timeoutMs?: number
  }): Promise<string>
}

export interface WorkerPluginContext {
  pluginId: string
  pluginDataDir: string
  storage: PluginStorage
  emit(event: string, payload: unknown, sessionId?: string): void
  getSessionCwd(sessionId: string): string | undefined
  host: WorkerPluginHostAPI
}

export interface WorkerPlugin {
  manifest: PluginManifest
  tools?: AppToolDefinition[]
  actions?: Record<string, (payload: unknown, ctx: WorkerPluginContext) => Promise<unknown>>
  onEvent?: (event: AppEvent, ctx: WorkerPluginContext) => void | Promise<void>
  systemPromptSection?: (
    cwd: string,
    meta?: {
      sessionId: string
      workspaceId?: string
      source?: SessionSource
      isSubagent?: boolean
      isEphemeral?: boolean
    }
  ) => string | undefined
  onActivate?: (ctx: WorkerPluginContext) => void | Promise<void>
  onDeactivate?: () => void | Promise<void>
}
