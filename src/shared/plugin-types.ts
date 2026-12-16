import type {
  AppSettings,
  ModelInfo,
  SessionDetail,
  SessionSource,
  SessionSummary,
  SystemNoticeMessage,
  ThinkingLevel,
  Workspace
} from './models'
import type { AppEvent, CreateSessionRequest, SendPromptRequest } from './protocol'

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
  /** Optional session scope filter; defaults to 'all' */
  scope?: 'all' | 'feishu'
  parameters: JsonSchemaObject
  execute(args: Record<string, unknown>, ctx: AppToolExecutionContext): Promise<AppToolResult>
}

export interface PluginStorage {
  get<T = unknown>(key: string): Promise<T | undefined>
  set<T = unknown>(key: string, value: T): Promise<void>
  delete(key: string): Promise<void>
}

export interface WorkerPluginHostAPI {
  listWorkspaces(): Workspace[]
  listModels(): ModelInfo[]
  getSettings(): AppSettings
  listSessions(workspaceId?: string): SessionSummary[]
  getSession(sessionId: string): Promise<SessionDetail>
  createSession(req: CreateSessionRequest): Promise<SessionDetail>
  prompt(req: SendPromptRequest): Promise<void>
  followUp(sessionId: string, text: string): Promise<void>
  steer(sessionId: string, text: string): Promise<void>
  abort(sessionId: string): Promise<void>
  emitSystemNotice(
    sessionId: string,
    notice: Omit<SystemNoticeMessage, 'id' | 'role' | 'createdAt'>
  ): void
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
    meta?: { sessionId: string; source?: SessionSource }
  ) => string | undefined
  onActivate?: (ctx: WorkerPluginContext) => void | Promise<void>
  onDeactivate?: () => void | Promise<void>
}
