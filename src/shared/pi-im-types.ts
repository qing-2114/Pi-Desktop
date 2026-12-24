import type { ThinkingLevel } from './models'

export type PiImPresenceMode = 'working' | 'slacking'

export type PiImConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'error'

export type PiImDomain = 'feishu' | 'lark'

export type PiImSummaryPreset = 'concise' | 'standard' | 'detailed' | 'custom'

export interface PiImQrState {
  status: 'idle' | 'pending' | 'polling' | 'slow_down' | 'success' | 'error' | 'expired'
  url?: string
  qrDataUrl?: string
  expireAt?: number
  message?: string
}

export interface PiImPublicConfig {
  appId?: string
  hasAppSecret: boolean
  domain: PiImDomain
  boundOpenId?: string
  boundChatId?: string
  pairingCode?: string
  defaultWorkspaceId: string
  defaultModel?: { provider: string; id: string }
  defaultThinkingLevel: ThinkingLevel
  presence: PiImPresenceMode
  summaryPreset: PiImSummaryPreset
  summaryMaxChars: number
  summaryCustomPrompt?: string
  summaryDirectBypass: boolean
}

export interface PiImStatusSnapshot {
  config: PiImPublicConfig
  connectionState: PiImConnectionState
  connectionError?: string
  activeSessionId?: string
  botName?: string
  qr: PiImQrState
}

export interface PiImConfigPatch {
  defaultWorkspaceId?: string
  defaultModel?: { provider: string; id: string } | null
  defaultThinkingLevel?: ThinkingLevel
  presence?: PiImPresenceMode
  domain?: PiImDomain
  summaryPreset?: PiImSummaryPreset
  summaryMaxChars?: number
  summaryCustomPrompt?: string | null
  summaryDirectBypass?: boolean
}

export interface PiImManualBindPayload {
  appId: string
  appSecret: string
  domain?: PiImDomain
  boundOpenId?: string
}
