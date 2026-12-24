export type AppTheme = 'light' | 'dark' | 'system'

export type ThinkingLevel =
  | 'off'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'
  | 'max'

export type SessionStatus =
  | 'idle'
  | 'streaming'
  | 'waiting_ui'
  | 'compacting'
  | 'error'

export interface Workspace {
  id: string
  name: string
  path: string
  createdAt: number
  lastOpenedAt: number
}

export type ProviderApiFormat =
  | 'openai-completions'
  | 'openai-responses'
  | 'anthropic-messages'
  | 'google-generative-ai'

export type ThinkingLevelMapKey =
  | 'off'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'
  | 'max'

export type ThinkingLevelMap = Partial<Record<ThinkingLevelMapKey, string | null>>

export interface ProviderModelConfig {
  id: string
  name: string
  reasoning: boolean
  contextWindow?: number
  maxTokens?: number
  inputModalities?: Array<'text' | 'image'>
  thinkingLevelMap?: ThinkingLevelMap
  ownedBy?: string
  isDefault?: boolean
}

export interface ModelProvider {
  id: string
  name: string
  note?: string
  apiFormat: ProviderApiFormat
  apiKey: string
  baseUrl: string
  models: ProviderModelConfig[]
  createdAt: number
  updatedAt: number
}

export type ModelProviderInput = Omit<ModelProvider, 'id' | 'createdAt' | 'updatedAt'>

export interface ModelInfo {
  provider: string
  providerId?: string
  id: string
  name: string
  reasoning: boolean
  contextWindow?: number
  maxTokens?: number
  inputModalities?: Array<'text' | 'image'>
  thinkingLevelMap?: ThinkingLevelMap
  isDefault?: boolean
}

export interface SessionUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  costUsd?: number
  contextUsed: number
  contextWindow: number
}

export type SessionSource = 'desktop' | 'feishu' | 'pi-bot'

export interface SessionSummary {
  id: string
  workspaceId: string
  cwd: string
  title: string
  source?: SessionSource
  status: SessionStatus
  model?: Pick<ModelInfo, 'provider' | 'id' | 'name'>
  thinkingLevel: ThinkingLevel
  messageCount: number
  archived?: boolean
  archivedAt?: number
  updatedAt: number
  createdAt: number
}

export interface Attachment {
  id: string
  kind: 'image' | 'file'
  name: string
  path?: string
  mimeType?: string
  dataUrl?: string
  sizeBytes?: number
}

export type ToolCallStatus = 'running' | 'success' | 'error' | 'aborted'

export interface ToolCallBlock {
  type: 'tool_call'
  blockId: string
  toolCallId: string
  toolName: string
  args: Record<string, unknown>
  status: ToolCallStatus
  partialOutput?: string
  result?: unknown
  resultText?: string
  isError?: boolean
  startedAt: number
  endedAt?: number
  meta?: Record<string, unknown>
}

export interface ThinkingBlock {
  type: 'thinking'
  blockId: string
  content: string
  isStreaming: boolean
  durationMs?: number
}

export interface TextBlock {
  type: 'text'
  blockId: string
  content: string
  isStreaming: boolean
}

export interface ErrorBlock {
  type: 'error'
  blockId: string
  message: string
  code?: string
}

export type AssistantBlock =
  | ThinkingBlock
  | TextBlock
  | ToolCallBlock
  | ErrorBlock

export interface UserMessage {
  id: string
  entryId?: string
  role: 'user'
  content: string
  attachments?: Attachment[]
  createdAt: number
  deliveryMode?: 'normal' | 'steer' | 'follow_up' | 'background_task'
}

export interface AssistantMessage {
  id: string
  role: 'assistant'
  blocks: AssistantBlock[]
  model?: Pick<ModelInfo, 'provider' | 'id' | 'name'>
  createdAt: number
  completedAt?: number
}

export interface SystemNoticeMessage {
  id: string
  role: 'system'
  kind: 'compaction' | 'info' | 'warning'
  title?: string
  markdown?: boolean
  content: string
  createdAt: number
}

export type ChatMessage = UserMessage | AssistantMessage | SystemNoticeMessage

export type UIRequestPayload =
  | {
      kind: 'confirm'
      title: string
      message: string
      confirmLabel?: string
      cancelLabel?: string
      destructive?: boolean
    }
  | {
      kind: 'select'
      title: string
      message?: string
      options: Array<{ value: string; label: string; description?: string }>
      defaultValue?: string
    }
  | {
      kind: 'input'
      title: string
      message?: string
      placeholder?: string
      defaultValue?: string
      password?: boolean
    }
  | {
      kind: 'editor'
      title: string
      message?: string
      initialText?: string
      language?: string
    }

export interface UIRequest {
  requestId: string
  sessionId: string
  source?: string
  payload: UIRequestPayload
  createdAt: number
}

export type UIResponse =
  | { cancelled: true }
  | { cancelled: false; value: boolean | string }

export interface ToastNotice {
  id: string
  level: 'info' | 'success' | 'warning' | 'error'
  title?: string
  message: string
  createdAt: number
}

export interface QueuedMessage {
  id: string
  mode: 'steer' | 'follow_up'
  content: string
  attachments?: Attachment[]
  createdAt: number
}

export type BackgroundTaskStatus = 'running' | 'completed' | 'failed' | 'aborted'

export interface BackgroundTaskItem {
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
  isError?: boolean
  errorMessage?: string
}

export interface SessionDetail extends SessionSummary {
  messages: ChatMessage[]
  usage: SessionUsage
  pendingUIRequest?: UIRequest | null
  queuedMessages?: QueuedMessage[]
  backgroundTasks?: BackgroundTaskItem[]
  statusText?: string
}

export type MessageSendMode = 'steer' | 'follow_up'

export interface AppSettings {
  theme: AppTheme
  fontSize: 'sm' | 'md' | 'lg'
  sendShortcut: 'enter' | 'mod+enter'
  defaultMessageSendMode: MessageSendMode
  defaultModel?: { provider: string; id: string }
  defaultThinkingLevel: ThinkingLevel
  autoCollapseThinking: boolean
  autoExpandRunningTool: boolean
  notificationSoundEnabled: boolean
  enabledPlugins: Record<string, boolean>
  deletedPlugins?: string[]
}

export interface RuntimeInfo {
  mode: 'electron' | 'mock'
  appVersion: string
  platform: 'win32' | 'darwin' | 'linux' | 'web'
  piSdkVersion?: string
  piConfigDir?: string
  workerState: 'ready' | 'crashed' | 'restarting'
}
