import type { ModelInfo, SessionDetail, ThinkingLevel } from './models'

export type SubagentScope = 'user' | 'project' | 'both'

export type SubagentRoleSource = 'builtin' | 'user' | 'project' | 'custom' | 'dynamic'

export type SubagentRunMode = 'single' | 'parallel' | 'chain'

export type SubagentRunStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'aborted'

export interface SubagentRoleConfig {
  name: string
  description: string
  /** Optional allowlist of built-in tool names (e.g. ['read', 'grep', 'find', 'ls', 'bash']) */
  tools?: string[]
  /** Optional model identifier (e.g. 'claude-haiku-4-5' or 'provider/model-id'); inherits parent model if omitted */
  model?: string
  /** Optional thinking level override; inherits parent thinking level if omitted */
  thinkingLevel?: ThinkingLevel
  /** Role system prompt body appended to the subagent session */
  systemPrompt: string
  source: SubagentRoleSource
  filePath?: string
}

export interface SubagentPluginConfig {
  /** Max concurrent subagents in parallel mode (1..8, default 4) */
  maxConcurrency: number
  /** Max tasks allowed in a single parallel batch (1..12, default 8) */
  maxParallelTasks: number
  /** Where to discover .md agent definitions: 'user' | 'project' | 'both' */
  agentScope: SubagentScope
  /** When true and role doesn't override model, inherit parent session model */
  inheritParentModel: boolean
  /** User-created or customized roles stored in plugin storage */
  customAgents: SubagentRoleConfig[]
}

export type SubagentConfigPatch = Partial<Omit<SubagentPluginConfig, 'customAgents'>>

export interface SubagentRunRecord {
  /** Equals the live subagent sessionId in SessionHub */
  id: string
  parentSessionId: string
  batchId: string
  mode: SubagentRunMode
  stepIndex?: number
  totalSteps?: number
  agentName: string
  agentSource: SubagentRoleSource
  task: string
  title: string
  cwd: string
  status: SubagentRunStatus
  createdAt: number
  startedAt?: number
  endedAt?: number
  turns: number
  toolCallCount: number
  lastActivity?: string
  outputPreview?: string
  errorMessage?: string
  model?: Pick<ModelInfo, 'provider' | 'id' | 'name'>
}

export interface SubagentRunUpsertEvent {
  run: SubagentRunRecord
  /** Included when created or on major state transitions so renderer hydrates messages immediately */
  session?: SessionDetail
}

export interface SubagentRunsRemovedEvent {
  runIds: string[]
  parentSessionId?: string
}

export interface SubagentPluginSnapshot {
  config: SubagentPluginConfig
  agents: SubagentRoleConfig[]
  runs: SubagentRunRecord[]
  sessions: Record<string, SessionDetail>
}

export interface SubagentToolResultItem {
  sessionId: string
  agent: string
  agentSource: SubagentRoleSource
  title: string
  task: string
  status: SubagentRunStatus
  step?: number
  turns: number
  toolCallCount: number
  startedAt?: number
  endedAt?: number
  outputPreview?: string
  errorMessage?: string
  model?: string
}

export interface SubagentToolDetails {
  mode: SubagentRunMode
  batchId: string
  results: SubagentToolResultItem[]
  isError: boolean
}
