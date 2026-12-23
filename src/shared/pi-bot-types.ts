import type { Attachment, ThinkingLevel } from './models'

// ============================================================================
// Avatar System (OpenBot geometric SVG + optional local image)
// ============================================================================

export type BotAvatarShape =
  | 'orb'
  | 'squircle'
  | 'cloud'
  | 'triangle'
  | 'droplet'
  | 'capsule'
  | 'cat'
  | 'ghost'
  | 'hexagon'

export type BotAvatarEyes =
  | 'pill'
  | 'slant'
  | 'dots'
  | 'peek'
  | 'wide'
  | 'happy'
  | 'round'
  | 'pixel'
  | 'glasses'
  | 'visor'
  | 'star'

export type BotAvatarAccessory =
  | 'none'
  | 'crown'
  | 'antenna'
  | 'headphones'
  | 'badge'
  | 'halo'
  | 'sparkle'

export interface BotAvatarPalette {
  primary: string
  secondary: string
  bg: string
  accent: string
}

export interface BotAvatarGeometricSpec {
  mode: 'geometric'
  shape: BotAvatarShape
  palette: BotAvatarPalette
  eyes: BotAvatarEyes
  accessory: BotAvatarAccessory
  /** Subtle playful tilt angle in degrees (-18..18) */
  tilt?: number
  seed?: string
}

export interface BotAvatarImageSpec {
  mode: 'image'
  /** Relative filename under plugins/pi-bot/bots/<botId>/ or data URL */
  imageDataUrl?: string
  fileName?: string
  fallback?: Omit<BotAvatarGeometricSpec, 'mode'>
}

export type BotAvatarSpec = BotAvatarGeometricSpec | BotAvatarImageSpec

export type BotRuntimeState =
  | 'idle'
  | 'thinking'
  | 'working'
  | 'waiting'
  | 'error'

// ============================================================================
// Bot & Group Models
// ============================================================================

export interface BotModelRef {
  provider: string
  modelId: string
  label?: string
}

export interface BotProfile {
  id: string
  name: string
  roleSummary: string
  isChief?: boolean
  pinned?: boolean
  avatar: BotAvatarSpec
  defaultModel?: BotModelRef | null
  /** Per-Bot thinking override; null/undefined inherits PiBotConfig.defaultBotThinkingLevel */
  defaultThinkingLevel?: ThinkingLevel | null
  allowCrossModelSubtask: boolean
  allowedSubtaskModels?: BotModelRef[]
  maxSubtasksPerTurn: number
  defaultWorkspaceId?: string
  forwardToFeishu: boolean
  /** Current active persisted pi-bot main session ID (rotates on Fold / /new) */
  activeSessionId?: string
  /** Latest handoff summary injected into next rotated session */
  handoffSummary?: string
  createdAt: number
  updatedAt: number
}

export interface BotCreateInput {
  name: string
  roleSummary: string
  persona: string
  avatar?: BotAvatarSpec
  defaultModel?: BotModelRef | null
  defaultThinkingLevel?: ThinkingLevel | null
  allowCrossModelSubtask?: boolean
  allowedSubtaskModels?: BotModelRef[]
  maxSubtasksPerTurn?: number
  defaultWorkspaceId?: string
  forwardToFeishu?: boolean
}

export interface BotUpdateInput {
  name?: string
  roleSummary?: string
  persona?: string
  avatar?: BotAvatarSpec
  defaultModel?: BotModelRef | null
  defaultThinkingLevel?: ThinkingLevel | null
  allowCrossModelSubtask?: boolean
  allowedSubtaskModels?: BotModelRef[]
  maxSubtasksPerTurn?: number
  defaultWorkspaceId?: string
  forwardToFeishu?: boolean
  pinned?: boolean
}

export type BotGroupMode = 'relay' | 'roundtable' | 'mention_only'

export function resolveGroupMode(
  group: Pick<BotGroup, 'mode' | 'autoRoute'>
): BotGroupMode {
  if (
    group.mode === 'relay' ||
    group.mode === 'roundtable' ||
    group.mode === 'mention_only'
  ) {
    return group.mode
  }
  return group.autoRoute === false ? 'mention_only' : 'relay'
}

export interface GroupArtifactSummary {
  slug: string
  title: string
  updatedAt: number
  sizeBytes: number
}

export interface GroupArtifactDetail extends GroupArtifactSummary {
  content: string
}

export interface BotGroup {
  id: string
  name: string
  description?: string
  /** Group-level SOP / collaboration rules injected into every group bot turn */
  sop?: string
  memberBotIds: string[]
  /** Speaking & orchestration mode: relay (接力协作) | roundtable (全员圆桌) | mention_only (仅 @ 触发) */
  mode?: BotGroupMode
  /** Max bot-to-bot @mention relay hops per user message (1..5, default 5) */
  maxHops: number
  autoRoute: boolean
  forwardToFeishu: boolean
  defaultWorkspaceId?: string
  createdAt: number
  updatedAt: number
}

export interface BotGroupCreateInput {
  name: string
  description?: string
  sop?: string
  memberBotIds: string[]
  mode?: BotGroupMode
  maxHops?: number
  autoRoute?: boolean
  forwardToFeishu?: boolean
  defaultWorkspaceId?: string
}

export interface BotGroupUpdateInput {
  name?: string
  description?: string
  sop?: string
  memberBotIds?: string[]
  mode?: BotGroupMode
  maxHops?: number
  autoRoute?: boolean
  forwardToFeishu?: boolean
  defaultWorkspaceId?: string
}

// ============================================================================
// Four-Layer Controlled Memory (plugins/pi-bot/bots/<botId>/)
// ============================================================================

export interface BotMemoryItem {
  id: string
  content: string
  tags?: string[]
  pinned: boolean
  confidence: number
  source: 'manual' | 'extracted' | 'tool' | 'consolidated'
  createdAt: number
  updatedAt: number
  lastAccessedAt: number
}

export interface BotMemoryExtractResult {
  added: number
  updated: number
  deleted: number
  totalOps: number
}

export interface BotMemoryConsolidationResult {
  botId: string
  beforeCount: number
  afterCount: number
  mergedCount: number
  updatedCount: number
  deletedCount: number
  skippedReason?: string
  summary: string
  timestamp: number
}

export interface BotNoteSummary {
  slug: string
  title: string
  updatedAt: number
  sizeBytes: number
}

export interface BotJournalEntry {
  id: string
  kind:
    | 'rotation'
    | 'routine'
    | 'proactive'
    | 'subtask'
    | 'delegation'
    | 'note'
    | 'report'
    | 'event'
    | 'memory'
  summary: string
  createdAt: number
}

// ============================================================================
// Routines & Muse Proactive Discovery
// ============================================================================

export type RoutineKind = 'routine' | 'proactive'

export type RoutineScheduleType = 'interval' | 'cron'

export interface BotRoutine {
  id: string
  botId: string
  /** Optional target chatId ('dm_<botId>' or 'group_<groupId>'); defaults to 'dm_<botId>' */
  targetChatId?: string
  name: string
  kind: RoutineKind
  enabled: boolean
  scheduleType: RoutineScheduleType
  /** Interval in minutes when scheduleType === 'interval' (min 5) */
  intervalMinutes?: number
  /** 5-field cron expression when scheduleType === 'cron' (e.g. '0 9 * * *') */
  cronExpr?: string
  prompt: string
  /** Optional override model/thinking for this routine */
  model?: BotModelRef | null
  thinkingLevel?: ThinkingLevel
  /** Muse proactive gate settings */
  minScore?: number
  cooldownMinutes?: number
  dailyCap?: number
  forwardToFeishu: boolean
  lastRunAt?: number
  lastStatus?: 'ok' | 'skipped' | 'error'
  lastSummary?: string
  lastNotifiedAt?: number
  dailyNotifyDate?: string
  dailyNotifyCount?: number
  createdAt: number
  updatedAt: number
}

export interface BotRoutineCreateInput {
  botId: string
  targetChatId?: string
  name: string
  kind: RoutineKind
  enabled?: boolean
  scheduleType: RoutineScheduleType
  intervalMinutes?: number
  cronExpr?: string
  prompt: string
  model?: BotModelRef | null
  thinkingLevel?: ThinkingLevel | null
  minScore?: number
  cooldownMinutes?: number
  dailyCap?: number
  forwardToFeishu?: boolean
}

// ============================================================================
// Event-Driven Triggers (Webhook / File Watch / Git Commit / Session Events)
// ============================================================================

export type EventTriggerType = 'webhook' | 'file_change' | 'git_commit' | 'session_done'

export interface BotEventTrigger {
  id: string
  botId: string
  /** Optional target chatId ('dm_<botId>' or 'group_<groupId>'); defaults to 'dm_<botId>' */
  targetChatId?: string
  name: string
  type: EventTriggerType
  enabled: boolean
  /** Analysis & reporting instruction executed when this event fires */
  prompt: string
  /** Webhook path slug under /hooks/<slug> (defaults to id) */
  webhookSlug?: string
  /** Optional bearer/header/query secret for webhook authentication */
  webhookSecret?: string
  /** File or directory path to watch when type === 'file_change' */
  watchPath?: string
  /** Optional comma-separated filename/suffix filters for file_change (e.g. '.md,.ts') */
  fileFilter?: string
  /** Repo path (or workspace path) when type === 'git_commit' */
  repoPath?: string
  /** Optional workspaceId filter when type === 'session_done' or 'git_commit' */
  workspaceId?: string
  /** Which session turn.end statuses fire when type === 'session_done' (default ['done', 'error']) */
  sessionStatuses?: Array<'done' | 'error'>
  /** When true, runs Muse value-score gate so low-value events stay silent */
  useValueGate?: boolean
  minScore?: number
  /** Cooldown in seconds between triggers (default 30, min 5) */
  cooldownSeconds: number
  /** Optional override model/thinking for this trigger */
  model?: BotModelRef | null
  thinkingLevel?: ThinkingLevel
  forwardToFeishu: boolean
  /** For subordinate bots: also proactively report findings to Chief Bot */
  reportToChief?: boolean
  lastTriggeredAt?: number
  lastStatus?: 'ok' | 'skipped' | 'error'
  lastSummary?: string
  triggerCount?: number
  createdAt: number
  updatedAt: number
}

export interface BotEventTriggerCreateInput {
  botId: string
  targetChatId?: string
  name: string
  type: EventTriggerType
  enabled?: boolean
  prompt: string
  webhookSlug?: string
  webhookSecret?: string
  watchPath?: string
  fileFilter?: string
  repoPath?: string
  workspaceId?: string
  sessionStatuses?: Array<'done' | 'error'>
  useValueGate?: boolean
  minScore?: number
  cooldownSeconds?: number
  model?: BotModelRef | null
  thinkingLevel?: ThinkingLevel
  forwardToFeishu?: boolean
  reportToChief?: boolean
}

export interface BotWebhookServerState {
  running: boolean
  port: number
  baseUrl: string
  activeWebhooks: number
  error?: string
}

// ============================================================================
// Chat Timeline Messages (UI-continuous JSONL, decoupled from Pi SDK sessions)
// ============================================================================

export interface BotHelperToolCall {
  toolName: string
  args: Record<string, unknown>
  status: string
  resultText?: string
  startedAt: number
  endedAt?: number
}

export interface BotHelperThreadData {
  id: string
  kind: 'subtask' | 'routine' | 'proactive' | 'delegation' | 'event'
  title: string
  botId: string
  botName: string
  modelLabel?: string
  thinkingLevel?: ThinkingLevel
  status: 'running' | 'completed' | 'failed' | 'aborted'
  startedAt: number
  endedAt?: number
  durationMs?: number
  inputTokens?: number
  outputTokens?: number
  promptPreview?: string
  resultSummary?: string
  errorMessage?: string
  toolCalls: BotHelperToolCall[]
  sessionId?: string
}

export type BotTimelineMessage =
  | {
      id: string
      chatId: string
      kind: 'user'
      content: string
      attachments?: Attachment[]
      mentionedBotIds?: string[]
      createdAt: number
    }
  | {
      id: string
      chatId: string
      kind: 'bot'
      botId: string
      botName: string
      content: string
      thinking?: string
      modelLabel?: string
      thinkingLevel?: ThinkingLevel
      toolCalls?: BotHelperToolCall[]
      helperThreads?: BotHelperThreadData[]
      mentionedBotIds?: string[]
      badge?: 'proactive' | 'routine' | 'delegation' | 'reply' | 'report' | 'event'
      isStreaming?: boolean
      error?: string
      createdAt: number
      completedAt?: number
    }
  | {
      id: string
      chatId: string
      kind: 'fold_divider'
      label: string
      handoffSummary?: string
      extractedMemoriesCount?: number
      createdAt: number
    }
  | {
      id: string
      chatId: string
      kind: 'helper_card'
      helper: BotHelperThreadData
      createdAt: number
    }
  | {
      id: string
      chatId: string
      kind: 'system'
      content: string
      createdAt: number
    }

// ============================================================================
// Plugin Config & Notification Events
// ============================================================================

export interface PiBotQuietHours {
  enabled: boolean
  /** HH:mm in 24h local time, e.g. '23:00' */
  start: string
  /** HH:mm in 24h local time, e.g. '08:30' */
  end: string
  allowHighUrgencyBypass: boolean
}

export interface PiBotConfig {
  /** Default model for Bots without a per-Bot override (null = follow app default model) */
  defaultBotModel?: BotModelRef | null
  /** Default thinking level for Bots without a per-Bot override */
  defaultBotThinkingLevel: ThinkingLevel
  routerModel?: BotModelRef | null
  foldThresholdRatio: number
  idleDisposeMinutes: number
  autoExtractDmMemory: boolean
  autoExtractGroupMemory: boolean
  autoConsolidateMemory: boolean
  memoryConsolidationIntervalHours: number
  defaultProactiveMinScore: number
  defaultProactiveCooldownMinutes: number
  defaultProactiveDailyCap: number
  enableDesktopNotifications: boolean
  enableFeishuForwardOnSlacking: boolean
  quietHours: PiBotQuietHours
  webhookServerEnabled: boolean
  webhookServerPort: number
}

export interface BotNotificationPayload {
  notificationId: string
  botId: string
  botName: string
  chatId: string
  chatType: 'dm' | 'group'
  chatTitle: string
  kind: 'reply' | 'proactive' | 'routine' | 'delegation' | 'group_update' | 'error' | 'report' | 'event'
  urgency: 'low' | 'normal' | 'high'
  title: string
  summary: string
  forwardToFeishu: boolean
  forceForward?: boolean
  timestamp: number
}

export interface BotChatPreview {
  chatId: string
  lastMessageText: string
  lastMessageAt: number
  lastSenderName?: string
  unreadCount: number
}

export interface PiBotSnapshot {
  config: PiBotConfig
  bots: BotProfile[]
  groups: BotGroup[]
  routines: BotRoutine[]
  triggers: BotEventTrigger[]
  webhookServer: BotWebhookServerState
  runtimeStates: Record<string, BotRuntimeState>
  chatPreviews: Record<string, BotChatPreview>
  unreadCounts: Record<string, number>
  contextUsageByBot: Record<string, { contextUsed: number; contextWindow: number }>
  groupArtifactsByGroup?: Record<string, GroupArtifactSummary[]>
  sharedUserProfile: string
}

export interface BotDetailPayload {
  bot: BotProfile
  persona: string
  memories: BotMemoryItem[]
  notes: BotNoteSummary[]
  journal: BotJournalEntry[]
  routines: BotRoutine[]
  triggers: BotEventTrigger[]
  contextUsage?: { contextUsed: number; contextWindow: number }
}

export const PI_BOT_MEMORY_MAX_ITEMS = 256
export const PI_BOT_MEMORY_MAX_ITEM_CHARS = 300
export const PI_BOT_MEMORY_INJECT_MAX_BYTES = 8192
export const PI_BOT_JOURNAL_INJECT_COUNT = 10
export const PI_BOT_JOURNAL_INJECT_MAX_BYTES = 2048
export const CHIEF_BOT_ID = 'chief'

export function dmChatId(botId: string): string {
  return `dm_${botId}`
}

export function groupChatId(groupId: string): string {
  return `group_${groupId}`
}
