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
  defaultThinkingLevel: ThinkingLevel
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
  defaultThinkingLevel?: ThinkingLevel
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
  defaultThinkingLevel?: ThinkingLevel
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
  source: 'manual' | 'extracted' | 'tool'
  createdAt: number
  updatedAt: number
  lastAccessedAt: number
}

export interface BotNoteSummary {
  slug: string
  title: string
  updatedAt: number
  sizeBytes: number
}

export interface BotJournalEntry {
  id: string
  kind: 'rotation' | 'routine' | 'proactive' | 'subtask' | 'delegation' | 'note'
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
  thinkingLevel?: ThinkingLevel
  minScore?: number
  cooldownMinutes?: number
  dailyCap?: number
  forwardToFeishu?: boolean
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
  kind: 'subtask' | 'routine' | 'proactive' | 'delegation'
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
      badge?: 'proactive' | 'routine' | 'delegation' | 'reply'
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
  routerModel?: BotModelRef | null
  foldThresholdRatio: number
  idleDisposeMinutes: number
  defaultProactiveMinScore: number
  defaultProactiveCooldownMinutes: number
  defaultProactiveDailyCap: number
  enableDesktopNotifications: boolean
  enableFeishuForwardOnSlacking: boolean
  quietHours: PiBotQuietHours
}

export interface BotNotificationPayload {
  notificationId: string
  botId: string
  botName: string
  chatId: string
  chatType: 'dm' | 'group'
  chatTitle: string
  kind: 'reply' | 'proactive' | 'routine' | 'delegation' | 'group_update' | 'error'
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
