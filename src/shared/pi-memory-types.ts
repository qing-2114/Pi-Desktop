export type ObservationType =
  | 'decision'
  | 'bugfix'
  | 'feature'
  | 'refactor'
  | 'discovery'
  | 'convention'
  | 'preference'

export type MemoryScope = 'project' | 'global'

export type MemorySource = 'desktop' | 'feishu' | 'manual'

export const GLOBAL_PROJECT_KEY = '__global__'

export const OBSERVATION_TYPES: readonly ObservationType[] = [
  'decision',
  'bugfix',
  'feature',
  'refactor',
  'discovery',
  'convention',
  'preference'
] as const

export interface ObservationRecord {
  id: number
  projectKey: string
  projectPath?: string
  sessionId?: string
  source: MemorySource
  scope: MemoryScope
  type: ObservationType
  title: string
  subtitle: string
  facts: string[]
  narrative: string
  concepts: string[]
  filesRead: string[]
  filesModified: string[]
  importance: 1 | 2 | 3 | 4 | 5
  pinned: boolean
  archived: boolean
  hitCount: number
  tokenEstimate: number
  createdAt: number
  updatedAt: number
}

export interface ObservationIndexItem {
  id: number
  projectKey: string
  scope: MemoryScope
  type: ObservationType
  title: string
  subtitle: string
  filesModified: string[]
  importance: 1 | 2 | 3 | 4 | 5
  pinned: boolean
  hitCount: number
  tokenEstimate: number
  createdAt: number
  updatedAt: number
  score?: number
}

export interface SessionSummaryRecord {
  id: number
  projectKey: string
  sessionId: string
  sessionTitle: string
  request: string
  investigated: string
  learned: string
  completed: string
  nextSteps: string
  observationCount: number
  createdAt: number
  updatedAt: number
}

export interface ExtractedObservation {
  shouldSave: boolean
  scope: MemoryScope
  type: ObservationType
  title: string
  subtitle: string
  facts: string[]
  narrative: string
  concepts: string[]
  filesRead: string[]
  filesModified: string[]
  importance: 1 | 2 | 3 | 4 | 5
}

export interface ExtractedSessionSummary {
  request: string
  investigated: string
  learned: string
  completed: string
  nextSteps: string
}

export interface TurnToolDigest {
  toolName: string
  status: string
  summary: string
}

export interface TurnDigestPayload {
  sessionId: string
  sessionTitle: string
  projectKey: string
  projectPath?: string
  source: 'desktop' | 'feishu'
  userPrompt: string
  assistantResponse: string
  tools: TurnToolDigest[]
  filesRead: string[]
  filesModified: string[]
  timestamp: number
}

export interface SessionSummaryJobPayload {
  sessionId: string
  sessionTitle: string
  projectKey: string
  projectPath?: string
  compactionSummary?: string
}

export type PendingJobType = 'turn_digest' | 'session_summary'
export type PendingJobStatus = 'pending' | 'processing' | 'done' | 'failed'

export interface PendingJobRecord {
  id: number
  jobType: PendingJobType
  projectKey: string
  projectPath?: string
  sessionId: string
  source: string
  payloadJson: string
  status: PendingJobStatus
  attempts: number
  lastError?: string
  createdAt: number
  updatedAt: number
}

export interface PiMemoryConfig {
  autoCapture: boolean
  autoInject: boolean
  injectTokenBudget: number
  includeFeishu: boolean
  compressionModel?: { provider: string; id: string }
  redactSecrets: boolean
  ignoreFileGlobs: string[]
  maxObservationsPerProject: number
}

export type PiMemoryConfigPatch = Partial<PiMemoryConfig>

export const DEFAULT_PI_MEMORY_CONFIG: PiMemoryConfig = {
  autoCapture: true,
  autoInject: true,
  injectTokenBudget: 2000,
  includeFeishu: true,
  redactSecrets: true,
  ignoreFileGlobs: [
    '*.lock',
    'package-lock.json',
    'pnpm-lock.yaml',
    'yarn.lock',
    'dist/**',
    'out/**',
    'node_modules/**'
  ],
  maxObservationsPerProject: 2000
}

export interface PiMemoryQueueStatus {
  state: 'idle' | 'processing'
  pendingCount: number
  processingCount: number
  failedCount: number
  lastProcessedAt?: number
  lastError?: string
}

export interface PiMemoryStats {
  projectKey: string
  projectCount: number
  globalCount: number
  summaryCount: number
  estimatedInjectedTokens: number
  injectTokenBudget: number
  queue: PiMemoryQueueStatus
}

export interface PiMemorySearchRequest {
  query?: string
  projectKey?: string
  workspaceId?: string
  cwd?: string
  type?: ObservationType
  scope?: 'project' | 'global' | 'all'
  file?: string
  dateFrom?: number
  limit?: number
}

export interface PiMemorySearchResult {
  projectKey: string
  items: ObservationIndexItem[]
  total: number
}

export interface PiMemoryTimelineResult {
  anchor: ObservationRecord
  before: ObservationIndexItem[]
  after: ObservationIndexItem[]
  sessionSummary?: SessionSummaryRecord
}

export interface PiMemorySnapshot {
  projectKey: string
  config: PiMemoryConfig
  stats: PiMemoryStats
  observations: ObservationRecord[]
  globalObservations: ObservationRecord[]
  summaries: SessionSummaryRecord[]
}

export interface CreateObservationInput {
  workspaceId?: string
  cwd?: string
  projectKey?: string
  scope?: MemoryScope
  type?: ObservationType
  title: string
  subtitle?: string
  facts?: string[]
  narrative?: string
  concepts?: string[]
  filesRead?: string[]
  filesModified?: string[]
  importance?: 1 | 2 | 3 | 4 | 5
  pinned?: boolean
  source?: MemorySource
  sessionId?: string
}

export interface UpdateObservationInput {
  id: number
  scope?: MemoryScope
  type?: ObservationType
  title?: string
  subtitle?: string
  facts?: string[]
  narrative?: string
  concepts?: string[]
  filesRead?: string[]
  filesModified?: string[]
  importance?: 1 | 2 | 3 | 4 | 5
  pinned?: boolean
}

export interface TestCompressionModelResult {
  ok: boolean
  latencyMs: number
  modelLabel?: string
  preview?: string
  error?: string
}

export interface PiMemoryToolDetails {
  tool: 'memory_search' | 'memory_timeline' | 'memory_get_observations' | 'memory_save'
  count?: number
  query?: string
  anchorId?: number
  savedId?: number
  savedTitle?: string
  savedScope?: MemoryScope
  savedPinned?: boolean
  items?: Array<{
    id: number
    type: ObservationType
    scope: MemoryScope
    title: string
    pinned?: boolean
    createdAt?: number
  }>
}
