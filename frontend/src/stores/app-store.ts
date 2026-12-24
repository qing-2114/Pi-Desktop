import { create } from 'zustand'
import type {
  AppEvent,
  AppUpdateState,
  PiDynamicSlashCommand,
  SessionSummary
} from '@shared/protocol'
import type {
  AppSettings,
  AppTheme,
  AssistantBlock,
  AssistantMessage,
  Attachment,
  BackgroundTaskItem,
  ChatMessage,
  ModelInfo,
  ModelProvider,
  ProviderApiFormat,
  ProviderModelConfig,
  QueuedMessage,
  QuotedTextItem,
  RuntimeInfo,
  SessionDetail,
  SessionStatus,
  SessionUsage,
  SystemNoticeMessage,
  ThinkingLevel,
  ToastNotice,
  ToolCallBlock,
  UIRequest,
  UIRequestPayload,
  UIResponse,
  UserMessage,
  Workspace
} from '@/types/models'
import {
  DEFAULT_SETTINGS,
  flattenProviderModels,
  MOCK_PROVIDERS,
  MOCK_RUNTIME_INFO,
  MOCK_SESSIONS,
  MOCK_WORKSPACES
} from '@/mock/seed'
import { getDesktopAPI, isElectronRuntime } from '@/services/desktop-client'
import { isWindowFocused } from '@/utils/window-focus'
import {
  playNotificationSound,
  setNotificationSoundEnabled
} from '@/utils/notification-sound'

const LIVE_COMPACTION_NOTICE_PREFIX = 'msg-sys-cmp-'

function isLiveCompactionNotice(msg: ChatMessage): boolean {
  return (
    msg.role === 'system' &&
    msg.kind === 'compaction' &&
    msg.id.startsWith(LIVE_COMPACTION_NOTICE_PREFIX)
  )
}

export function stripLiveCompactionNotices(messages: ChatMessage[]): ChatMessage[] {
  if (!messages.some(isLiveCompactionNotice)) return messages
  return messages.filter((m) => !isLiveCompactionNotice(m))
}

const SETTINGS_STORAGE_KEY = 'pi-desktop-mvp-settings-v1'
const PROVIDERS_STORAGE_KEY = 'pi-desktop-mvp-providers-v1'
export const SIDEBAR_WIDTH_STORAGE_KEY = 'pi-desktop-sidebar-width-v1'
export const SIDEBAR_DEFAULT_WIDTH = 268
export const SIDEBAR_MIN_WIDTH = 210
export const SIDEBAR_MAX_WIDTH = 440

function loadSharedSidebarWidth(): number {
  try {
    const raw = localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)
    const parsed = raw ? Number(raw) : NaN
    if (!Number.isNaN(parsed)) {
      return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, parsed))
    }
  } catch {
    // ignore storage errors
  }
  return SIDEBAR_DEFAULT_WIDTH
}

export interface ModelProviderInput {
  name: string
  note?: string
  apiFormat: ProviderApiFormat
  apiKey: string
  baseUrl: string
  models: ProviderModelConfig[]
}

export interface PendingDeltaItem {
  sessionId: string
  messageId: string
  blockId: string
  blockType: 'thinking' | 'text'
  delta: string
}

function generateSessionUuidV4(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  // RFC 4122 UUID v4 fallback using crypto.getRandomValues
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0
    const v = c === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}

export function resolveDefaultModel(
  models: ModelInfo[],
  configured?: { provider: string; id: string }
): ModelInfo | undefined {
  if (configured) {
    const exact = models.find(
      (m) =>
        m.id === configured.id &&
        (m.providerId === configured.provider ||
          m.provider === configured.provider)
    )
    if (exact) return exact
  }
  return models.find((m) => m.isDefault) ?? models[0]
}

function loadProviders(): ModelProvider[] {
  try {
    const raw = localStorage.getItem(PROVIDERS_STORAGE_KEY)
    if (!raw) return MOCK_PROVIDERS
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return MOCK_PROVIDERS
    return parsed as ModelProvider[]
  } catch {
    return MOCK_PROVIDERS
  }
}

function saveProviders(providers: ModelProvider[]) {
  try {
    localStorage.setItem(PROVIDERS_STORAGE_KEY, JSON.stringify(providers))
  } catch {
    // ignore storage errors
  }
}

function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY)
    if (!raw) return DEFAULT_SETTINGS
    const parsed = JSON.parse(raw) as Partial<AppSettings>
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      notificationSoundEnabled: parsed.notificationSoundEnabled !== false,
      defaultMessageSendMode:
        parsed.defaultMessageSendMode === 'follow_up' ? 'follow_up' : 'steer',
      enabledPlugins: {
        ...DEFAULT_SETTINGS.enabledPlugins,
        ...(parsed.enabledPlugins ?? {})
      },
      deletedPlugins: Array.isArray(parsed.deletedPlugins)
        ? parsed.deletedPlugins
        : []
    }
  } catch {
    return DEFAULT_SETTINGS
  }
}

function saveSettings(settings: AppSettings) {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings))
  } catch {
    // ignore storage errors
  }
}

export type SettingsTabId =
  | 'general'
  | 'models'
  | 'plugins'
  | 'instructions'
  | 'archived'
  | 'about'
  | `plugin:${string}`

interface PendingUIResolver {
  resolve: (response: UIResponse) => void
}

const pendingUIResolvers = new Map<string, PendingUIResolver>()

function summaryToPlaceholderDetail(summary: SessionSummary): SessionDetail {
  return {
    ...summary,
    messages: [],
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      contextUsed: 0,
      contextWindow: 200000
    },
    pendingUIRequest: null,
    statusText: 'Ready'
  }
}

export function hasAppUpdateBadge(state: AppUpdateState): boolean {
  return (
    state.status === 'available' ||
    state.status === 'downloading' ||
    state.status === 'downloaded'
  )
}

export function computeWorkbenchUnreadCount(
  unreadSessions: Record<string, boolean>,
  sessions: Record<string, SessionDetail>
): number {
  const unreadIds = new Set<string>()
  for (const [sessionId, unread] of Object.entries(unreadSessions)) {
    if (!unread) continue
    const sess = sessions[sessionId]
    if (sess && !sess.archived) {
      unreadIds.add(sessionId)
    }
  }
  for (const sess of Object.values(sessions)) {
    if (!sess.archived && sess.pendingUIRequest) {
      unreadIds.add(sess.id)
    }
  }
  return unreadIds.size
}

interface AppState {
  runtimeInfo: RuntimeInfo
  updateState: AppUpdateState
  backendHydrated: boolean
  settings: AppSettings
  providers: ModelProvider[]
  models: ModelInfo[]
  workspaces: Workspace[]
  sessions: Record<string, SessionDetail>
  loadedSessionIds: Record<string, boolean>
  unreadSessions: Record<string, boolean>
  activeWorkspaceId: string
  activeSessionId: string

  // Layout & UI State
  activeMainViewId: string | null
  scheduledTasksOpen: boolean
  scheduledTasksTab: 'workspace' | 'bots'
  sidebarOpen: boolean
  sidebarWidth: number
  rightDrawerOpen: boolean
  rightDrawerTab: string
  settingsOpen: boolean
  settingsTab: SettingsTabId
  addWorkspaceOpen: boolean
  sessionTreeModalOpen: boolean
  inlinePickerMode: 'model' | 'thinking' | null
  inlinePickerQuery: string
  piDynamicCommands: Record<string, PiDynamicSlashCommand[]>
  toasts: ToastNotice[]
  composerDraft: string
  composerAutoSubmitNonce: number
  composerQuotesBySession: Record<string, QuotedTextItem[]>
  composerAttachmentsBySession: Record<string, Attachment[]>
  composerFocusNonce: number
  streamingDeliveryMode: 'steer' | 'follow_up'
  followUpQueue: Record<string, string[]>

  // Backend Hydration & Event Reducer
  hydrateFromBackend: (payload: {
    runtimeInfo: RuntimeInfo
    settings: AppSettings
    providers: ModelProvider[]
    models: ModelInfo[]
    workspaces: Workspace[]
    sessionSummaries: SessionSummary[]
    activeSession: SessionDetail | null
  }) => void
  applyDeltaBatch: (deltas: PendingDeltaItem[]) => void
  applyBackendEvent: (event: AppEvent) => void

  // Settings & Theme
  setUpdateState: (
    next: AppUpdateState | ((prev: AppUpdateState) => AppUpdateState)
  ) => void
  updateSettings: (patch: Partial<AppSettings>) => void
  setTheme: (theme: AppTheme) => void
  togglePlugin: (pluginId: string, enabled: boolean) => void
  deletePlugin: (pluginId: string, pluginName?: string) => void

  // Model Provider CRUD (isolated to ./models)
  addProvider: (input: ModelProviderInput) => Promise<ModelProvider | undefined>
  updateProvider: (providerId: string, input: ModelProviderInput) => Promise<void>
  deleteProvider: (providerId: string) => Promise<void>

  // Layout actions
  setActiveMainViewId: (viewId: string | null) => void
  setScheduledTasksOpen: (open: boolean, tab?: 'workspace' | 'bots') => void
  toggleScheduledTasksOpen: (tab?: 'workspace' | 'bots') => void
  setScheduledTasksTab: (tab: 'workspace' | 'bots') => void
  setSidebarOpen: (open: boolean) => void
  setSidebarWidth: (width: number) => void
  toggleSidebar: () => void
  setRightDrawerOpen: (open: boolean) => void
  toggleRightDrawer: () => void
  openRightPanel: (tabId: string) => void
  setSettingsOpen: (open: boolean, tab?: SettingsTabId) => void
  setAddWorkspaceOpen: (open: boolean) => void
  setSessionTreeModalOpen: (open: boolean) => void
  openInlinePicker: (mode: 'model' | 'thinking' | null, initialQuery?: string) => void
  setPiDynamicCommands: (sessionId: string, commands: PiDynamicSlashCommand[]) => void
  upsertAndSelectSession: (detail: SessionDetail, activate?: boolean) => void
  refreshModelsFromBackend: () => Promise<ModelInfo[]>
  setComposerDraft: (text: string) => void
  insertComposerPrompt: (text: string, autoSubmit?: boolean) => void
  addComposerQuote: (
    text: string,
    opts?: { sessionId?: string; source?: string }
  ) => void
  removeComposerQuote: (sessionId: string, quoteId: string) => void
  clearComposerQuotes: (sessionId: string) => void
  addComposerAttachments: (
    items: Attachment[],
    opts?: { sessionId?: string; focus?: boolean }
  ) => void
  removeComposerAttachment: (sessionId: string, attachmentId: string) => void
  clearComposerAttachments: (sessionId: string) => void
  setStreamingDeliveryMode: (mode: 'steer' | 'follow_up') => void

  // Toasts
  pushToast: (
    message: string,
    level?: ToastNotice['level'],
    title?: string
  ) => void
  dismissToast: (id: string) => void

  // Workspace & Session CRUD
  selectSession: (sessionId: string) => void
  clearSessionUnread: (sessionId: string) => void
  ensureSessionLoaded: (sessionId: string) => void
  addWorkspace: (name: string, path: string) => Promise<Workspace | undefined>
  removeWorkspace: (workspaceId: string) => Promise<void>
  reorderWorkspaces: (workspaceIds: string[]) => Promise<void>
  createSession: (workspaceId?: string | null) => Promise<SessionDetail | undefined>
  deleteSession: (sessionId: string) => Promise<void>
  deleteSessions: (sessionIds: string[]) => Promise<void>
  archiveSession: (sessionId: string) => Promise<void>
  archiveWorkspaceSessions: (
    workspaceId: string,
    sessionIds?: string[]
  ) => Promise<number>
  unarchiveSession: (sessionId: string) => Promise<void>
  renameSession: (sessionId: string, title: string, syncBackend?: boolean) => void
  clearSessionMessages: (sessionId: string) => void
  setSessionModel: (sessionId: string, model: ModelInfo) => void
  setSessionThinking: (sessionId: string, level: ThinkingLevel) => void

  // Internal streaming mutation helpers (used by mock simulator)
  setSessionStatus: (sessionId: string, status: SessionStatus, statusText?: string) => void
  truncateSessionMessages: (sessionId: string, beforeMessageId: string) => void
  appendMessage: (sessionId: string, message: ChatMessage) => void
  startAssistantTurn: (
    sessionId: string,
    messageId: string,
    model?: Pick<ModelInfo, 'provider' | 'id' | 'name'>
  ) => void
  completeAssistantTurn: (
    sessionId: string,
    messageId: string,
    reason?: 'done' | 'aborted' | 'error',
    continuation?: 'steer' | 'follow_up'
  ) => void
  appendAssistantBlock: (
    sessionId: string,
    messageId: string,
    block: AssistantBlock
  ) => void
  updateAssistantBlock: (
    sessionId: string,
    messageId: string,
    blockId: string,
    updater: (block: AssistantBlock) => AssistantBlock,
    dismissCompactionNotice?: boolean
  ) => void
  updateSessionUsage: (sessionId: string, patch: Partial<SessionUsage>) => void
  setSessionQueuedMessages: (sessionId: string, queue: QueuedMessage[]) => void
  setSessionBackgroundTasks: (sessionId: string, tasks: BackgroundTaskItem[]) => void
  enqueueFollowUp: (sessionId: string, text: string) => void
  shiftFollowUp: (sessionId: string) => string | undefined

  // Extension UI Requests
  requestExtensionUI: (
    sessionId: string,
    payload: UIRequestPayload,
    source?: string
  ) => Promise<UIResponse>
  respondExtensionUI: (requestId: string, response: UIResponse) => void
  cancelExtensionUI: (sessionId: string, reason?: string) => void
}

const isLive = isElectronRuntime()

const initialSessionsMap: Record<string, SessionDetail> = {}
if (!isLive) {
  for (const s of MOCK_SESSIONS) {
    initialSessionsMap[s.id] = s
  }
}

const initialProviders = isLive ? [] : loadProviders()

const initialRuntimeInfo: RuntimeInfo = isLive
  ? {
      mode: 'electron',
      appVersion: '0.1.0',
      platform: 'win32',
      piSdkVersion: '1.10.0',
      piConfigDir: './models · ./plugins · ./sessions · ./skills',
      workerState: 'restarting'
    }
  : MOCK_RUNTIME_INFO

const initialSettings = loadSettings()
setNotificationSoundEnabled(initialSettings.notificationSoundEnabled !== false)

export const useAppStore = create<AppState>((set, get) => ({
  runtimeInfo: initialRuntimeInfo,
  updateState: {
    status: 'idle',
    currentVersion: initialRuntimeInfo.appVersion
  },
  backendHydrated: !isLive,
  settings: initialSettings,
  providers: initialProviders,
  models: isLive ? [] : flattenProviderModels(initialProviders),
  workspaces: isLive ? [] : MOCK_WORKSPACES,
  sessions: initialSessionsMap,
  loadedSessionIds: isLive
    ? {}
    : Object.fromEntries(MOCK_SESSIONS.map((s) => [s.id, true])),
  unreadSessions: {},
  activeWorkspaceId: isLive ? '' : MOCK_WORKSPACES[0].id,
  activeSessionId: isLive ? '' : MOCK_SESSIONS[0].id,

  activeMainViewId: null,
  scheduledTasksOpen: false,
  scheduledTasksTab: 'workspace',
  sidebarOpen: true,
  sidebarWidth: loadSharedSidebarWidth(),
  rightDrawerOpen: true,
  rightDrawerTab: 'context',
  settingsOpen: false,
  settingsTab: 'general',
  addWorkspaceOpen: false,
  sessionTreeModalOpen: false,
  inlinePickerMode: null,
  inlinePickerQuery: '',
  piDynamicCommands: {},
  toasts: [],
  composerDraft: '',
  composerAutoSubmitNonce: 0,
  composerQuotesBySession: {},
  composerAttachmentsBySession: {},
  composerFocusNonce: 0,
  streamingDeliveryMode: initialSettings.defaultMessageSendMode,
  followUpQueue: {},

  hydrateFromBackend: ({
    runtimeInfo,
    settings,
    providers,
    models,
    workspaces,
    sessionSummaries,
    activeSession
  }) => {
    const sessionsMap: Record<string, SessionDetail> = {}
    const loadedMap: Record<string, boolean> = {}

    for (const summary of sessionSummaries) {
      sessionsMap[summary.id] = summaryToPlaceholderDetail(summary)
    }
    if (activeSession) {
      sessionsMap[activeSession.id] = activeSession
      loadedMap[activeSession.id] = true
    }

    const normalizedSettings: AppSettings = {
      ...DEFAULT_SETTINGS,
      ...settings,
      notificationSoundEnabled: settings.notificationSoundEnabled !== false,
      defaultMessageSendMode:
        settings.defaultMessageSendMode === 'follow_up' ? 'follow_up' : 'steer',
      enabledPlugins: {
        ...DEFAULT_SETTINGS.enabledPlugins,
        ...(settings.enabledPlugins ?? {})
      },
      deletedPlugins: Array.isArray(settings.deletedPlugins)
        ? settings.deletedPlugins
        : []
    }

    saveSettings(normalizedSettings)
    setNotificationSoundEnabled(normalizedSettings.notificationSoundEnabled !== false)
    set((s) => ({
      runtimeInfo,
      updateState: {
        ...s.updateState,
        currentVersion: s.updateState.currentVersion || runtimeInfo.appVersion
      },
      backendHydrated: true,
      settings: normalizedSettings,
      streamingDeliveryMode: normalizedSettings.defaultMessageSendMode,
      providers,
      models,
      workspaces,
      sessions: sessionsMap,
      loadedSessionIds: loadedMap,
      activeWorkspaceId: activeSession?.workspaceId ?? workspaces[0]?.id ?? '',
      activeSessionId: activeSession?.id ?? ''
    }))
  },

  setUpdateState: (next) =>
    set((s) => ({
      updateState: typeof next === 'function' ? next(s.updateState) : next
    })),

  applyDeltaBatch: (deltas) => {
    if (deltas.length === 0) return
    set((s) => {
      let sessionsChanged = false
      const nextSessions = { ...s.sessions }

      // Group deltas by sessionId -> messageId -> blockId
      const grouped = new Map<
        string,
        Map<string, Map<string, { blockType: 'thinking' | 'text'; text: string }>>
      >()

      const sessionsWithNonEmptyDelta = new Set<string>()
      for (const d of deltas) {
        if (d.delta.length > 0) {
          sessionsWithNonEmptyDelta.add(d.sessionId)
        }
        let msgMap = grouped.get(d.sessionId)
        if (!msgMap) {
          msgMap = new Map()
          grouped.set(d.sessionId, msgMap)
        }
        let blkMap = msgMap.get(d.messageId)
        if (!blkMap) {
          blkMap = new Map()
          msgMap.set(d.messageId, blkMap)
        }
        const prev = blkMap.get(d.blockId)
        if (prev) {
          prev.text += d.delta
        } else {
          blkMap.set(d.blockId, { blockType: d.blockType, text: d.delta })
        }
      }

      for (const [sessionId, msgMap] of grouped.entries()) {
        const sess = nextSessions[sessionId]
        if (!sess) continue
        sessionsChanged = true
        const baseMessages = sessionsWithNonEmptyDelta.has(sessionId)
          ? stripLiveCompactionNotices(sess.messages)
          : sess.messages
        const nextMessages = baseMessages.map((m) => {
          if (m.role !== 'assistant') return m
          const blkMap = msgMap.get(m.id)
          if (!blkMap) return m

          const existingIds = new Set(m.blocks.map((b) => b.blockId))
          const nextBlocks = m.blocks.map((b) => {
            const item = blkMap.get(b.blockId)
            if (!item) return b
            if (b.type === 'thinking' || b.type === 'text') {
              return { ...b, content: b.content + item.text }
            }
            return b
          })

          for (const [blockId, item] of blkMap.entries()) {
            if (!existingIds.has(blockId)) {
              nextBlocks.push({
                type: item.blockType,
                blockId,
                content: item.text,
                isStreaming: true
              })
            }
          }

          return { ...m, blocks: nextBlocks }
        })

        nextSessions[sessionId] = {
          ...sess,
          messages: nextMessages,
          ...(baseMessages !== sess.messages
            ? { messageCount: nextMessages.length }
            : {})
        }
      }

      return sessionsChanged ? { sessions: nextSessions } : s
    })
  },

  applyBackendEvent: (event) => {
    const state = get()

    switch (event.type) {
      case 'session.created': {
        set((s) => ({
          sessions: {
            ...s.sessions,
            [event.session.id]: event.session
          },
          loadedSessionIds: {
            ...s.loadedSessionIds,
            [event.session.id]: true
          }
        }))
        break
      }

      case 'session.deleted': {
        set((s) => {
          if (!s.sessions[event.sessionId]) return s
          const nextSessions = { ...s.sessions }
          delete nextSessions[event.sessionId]
          const nextLoaded = { ...s.loadedSessionIds }
          delete nextLoaded[event.sessionId]
          const nextUnread = { ...s.unreadSessions }
          delete nextUnread[event.sessionId]
          const nextActiveId =
            s.activeSessionId === event.sessionId
              ? (Object.values(nextSessions).find((x) => !x.archived)?.id ?? '')
              : s.activeSessionId
          return {
            sessions: nextSessions,
            loadedSessionIds: nextLoaded,
            unreadSessions: nextUnread,
            activeSessionId: nextActiveId
          }
        })
        break
      }

      case 'session.archived': {
        set((s) => {
          const sess = s.sessions[event.sessionId]
          if (!sess) return s
          const nextSessions = {
            ...s.sessions,
            [event.sessionId]: {
              ...sess,
              archived: event.archived,
              archivedAt: event.archivedAt
            }
          }
          const nextActiveId =
            event.archived && s.activeSessionId === event.sessionId
              ? (Object.values(nextSessions).find((x) => !x.archived)?.id ?? '')
              : s.activeSessionId
          return {
            sessions: nextSessions,
            activeSessionId: nextActiveId
          }
        })
        break
      }

      case 'session.config': {
        set((s) => {
          const sess = s.sessions[event.sessionId]
          if (!sess) return s
          return {
            sessions: {
              ...s.sessions,
              [event.sessionId]: {
                ...sess,
                ...(event.model ? { model: event.model } : {}),
                ...(event.thinkingLevel ? { thinkingLevel: event.thinkingLevel } : {})
              }
            }
          }
        })
        break
      }

      case 'workspace.added': {
        set((s) => {
          if (s.workspaces.some((w) => w.id === event.workspace.id)) return s
          return {
            workspaces: [...s.workspaces, event.workspace]
          }
        })
        break
      }

      case 'workspace.removed': {
        set((s) => {
          const nextWorkspaces = s.workspaces.filter((w) => w.id !== event.workspaceId)
          const nextSessions: Record<string, SessionDetail> = {}
          const nextLoaded = { ...s.loadedSessionIds }
          const nextUnread = { ...s.unreadSessions }
          for (const [sid, sess] of Object.entries(s.sessions)) {
            if (sess.workspaceId === event.workspaceId) {
              delete nextLoaded[sid]
              delete nextUnread[sid]
            } else {
              nextSessions[sid] = sess
            }
          }
          const nextActiveId =
            s.activeSessionId && !nextSessions[s.activeSessionId]
              ? (Object.values(nextSessions).find((x) => !x.archived)?.id ?? '')
              : s.activeSessionId
          return {
            workspaces: nextWorkspaces,
            sessions: nextSessions,
            loadedSessionIds: nextLoaded,
            unreadSessions: nextUnread,
            activeSessionId: nextActiveId
          }
        })
        break
      }

      case 'settings.updated': {
        set(() => {
          const nextNotificationSoundEnabled =
            event.settings.notificationSoundEnabled !== false
          const nextDefaultMessageSendMode =
            event.settings.defaultMessageSendMode === 'follow_up'
              ? 'follow_up'
              : 'steer'
          const next: AppSettings = {
            ...event.settings,
            notificationSoundEnabled: nextNotificationSoundEnabled,
            defaultMessageSendMode: nextDefaultMessageSendMode
          }
          saveSettings(next)
          setNotificationSoundEnabled(nextNotificationSoundEnabled)
          return {
            settings: next,
            streamingDeliveryMode: next.defaultMessageSendMode
          }
        })
        break
      }

      case 'worker.lifecycle': {
        set((s) => ({
          runtimeInfo: {
            ...s.runtimeInfo,
            workerState: event.state
          }
        }))
        if (event.state === 'crashed' && event.message) {
          state.pushToast(event.message, 'error', 'Agent Worker 异常')
        }
        break
      }

      case 'session.status': {
        state.setSessionStatus(event.sessionId, event.status, event.statusText)
        break
      }

      case 'session.title': {
        state.renameSession(event.sessionId, event.title, false)
        break
      }

      case 'session.snapshot': {
        set((s) => {
          const nextFollowUp = { ...s.followUpQueue }
          delete nextFollowUp[event.sessionId]
          return {
            sessions: {
              ...s.sessions,
              [event.sessionId]: event.session
            },
            loadedSessionIds: {
              ...s.loadedSessionIds,
              [event.sessionId]: true
            },
            followUpQueue: nextFollowUp
          }
        })
        break
      }

      case 'session.queue': {
        state.setSessionQueuedMessages(event.sessionId, event.queue)
        break
      }

      case 'session.backgroundTasks': {
        state.setSessionBackgroundTasks(event.sessionId, event.tasks)
        break
      }

      case 'message.user': {
        state.appendMessage(event.sessionId, event.message)
        break
      }

      case 'message.system': {
        state.appendMessage(event.sessionId, event.message)
        break
      }

      case 'turn.start': {
        state.startAssistantTurn(event.sessionId, event.messageId, event.model)
        break
      }

      case 'turn.end': {
        state.completeAssistantTurn(
          event.sessionId,
          event.messageId,
          event.reason,
          event.continuation
        )
        break
      }

      case 'assistant.block.start': {
        state.appendAssistantBlock(event.sessionId, event.messageId, {
          type: event.blockType,
          blockId: event.blockId,
          content: '',
          isStreaming: true
        })
        break
      }

      case 'assistant.block.end': {
        state.updateAssistantBlock(
          event.sessionId,
          event.messageId,
          event.blockId,
          (b) => {
            if (b.type === 'thinking') {
              return {
                ...b,
                isStreaming: false,
                durationMs: event.durationMs ?? b.durationMs
              }
            }
            if (b.type === 'text') {
              return { ...b, isStreaming: false }
            }
            return b
          }
        )
        break
      }

      case 'tool.start': {
        state.appendAssistantBlock(event.sessionId, event.messageId, {
          type: 'tool_call',
          blockId: event.blockId,
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          args: event.args,
          status: 'running',
          partialOutput: '',
          startedAt: event.timestamp
        })
        break
      }

      case 'tool.update': {
        state.updateAssistantBlock(
          event.sessionId,
          event.messageId,
          event.blockId,
          (b) => {
            if (b.type !== 'tool_call') return b
            const nextOutput =
              event.mode === 'append'
                ? `${b.partialOutput ?? ''}${event.partialOutput}`
                : event.partialOutput
            return { ...b, partialOutput: nextOutput }
          },
          Boolean(event.partialOutput)
        )
        break
      }

      case 'tool.end': {
        state.updateAssistantBlock(
          event.sessionId,
          event.messageId,
          event.blockId,
          (b) => {
            if (b.type !== 'tool_call') return b
            return {
              ...b,
              status: event.status,
              result: event.result,
              resultText: event.resultText,
              isError: event.isError,
              meta: event.meta,
              endedAt: event.timestamp
            }
          }
        )
        break
      }

      case 'session.usage': {
        state.updateSessionUsage(event.sessionId, event.usage)
        break
      }

      case 'session.compaction': {
        if (event.phase === 'end') {
          const notice: SystemNoticeMessage = {
            id: `${LIVE_COMPACTION_NOTICE_PREFIX}${event.timestamp}`,
            role: 'system',
            kind: 'compaction',
            content: event.summary
              ? `上下文压缩完成：${event.summary.slice(0, 220)}${event.summary.length > 220 ? '…' : ''}`
              : '会话上下文压缩完成。',
            createdAt: event.timestamp
          }
          state.appendMessage(event.sessionId, notice)
          state.pushToast('会话上下文压缩完成', 'success')
        }
        break
      }

      case 'ui.request': {
        const current = get()
        const targetSession = current.sessions[event.sessionId]
        if (!targetSession) break
        const isViewingSessionFocused =
          current.activeMainViewId === null &&
          !current.scheduledTasksOpen &&
          current.activeSessionId === event.sessionId &&
          isWindowFocused()
        const markUnread = !targetSession.archived && !isViewingSessionFocused
        set((s) => {
          const sess = s.sessions[event.sessionId]
          if (!sess) return s
          return {
            sessions: {
              ...s.sessions,
              [event.sessionId]: {
                ...sess,
                status: 'waiting_ui',
                statusText: `等待确认 · ${event.request.payload.title}`,
                pendingUIRequest: event.request
              }
            },
            ...(markUnread
              ? {
                  unreadSessions: {
                    ...s.unreadSessions,
                    [event.sessionId]: true
                  }
                }
              : {})
          }
        })
        if (markUnread) {
          playNotificationSound()
        }
        break
      }

      case 'ui.cancel': {
        set((s) => {
          const sess = s.sessions[event.sessionId]
          if (!sess || sess.pendingUIRequest?.requestId !== event.requestId) return s
          return {
            sessions: {
              ...s.sessions,
              [event.sessionId]: {
                ...sess,
                pendingUIRequest: null
              }
            }
          }
        })
        break
      }

      case 'ui.notify': {
        state.pushToast(event.message, event.level, event.title)
        break
      }

      case 'ui.status': {
        set((s) => {
          const sess = s.sessions[event.sessionId]
          if (!sess) return s
          return {
            sessions: {
              ...s.sessions,
              [event.sessionId]: {
                ...sess,
                statusText: event.text ?? 'Ready'
              }
            }
          }
        })
        break
      }

      case 'session.error': {
        const sess = state.sessions[event.sessionId]
        if (!sess) break
        const lastMsg = sess.messages[sess.messages.length - 1]
        if (lastMsg && lastMsg.role === 'assistant' && !lastMsg.completedAt) {
          state.appendAssistantBlock(event.sessionId, lastMsg.id, {
            type: 'error',
            blockId: `blk-err-${event.timestamp}`,
            message: event.message,
            code: event.code
          })
        } else {
          const notice: SystemNoticeMessage = {
            id: `msg-sys-err-${event.timestamp}`,
            role: 'system',
            kind: 'warning',
            content: event.message,
            createdAt: event.timestamp
          }
          state.appendMessage(event.sessionId, notice)
        }
        break
      }

      default:
        break
    }
  },

  updateSettings: (patch) => {
    set((state) => {
      const nextDefaultMessageSendMode =
        patch.defaultMessageSendMode !== undefined
          ? patch.defaultMessageSendMode === 'follow_up'
            ? 'follow_up'
            : 'steer'
          : state.settings.defaultMessageSendMode
      const nextNotificationSoundEnabled =
        patch.notificationSoundEnabled !== undefined
          ? patch.notificationSoundEnabled !== false
          : state.settings.notificationSoundEnabled !== false
      const next: AppSettings = {
        ...state.settings,
        ...patch,
        notificationSoundEnabled: nextNotificationSoundEnabled,
        defaultMessageSendMode: nextDefaultMessageSendMode,
        enabledPlugins: {
          ...state.settings.enabledPlugins,
          ...(patch.enabledPlugins ?? {})
        }
      }
      saveSettings(next)
      setNotificationSoundEnabled(nextNotificationSoundEnabled)
      return {
        settings: next,
        streamingDeliveryMode: next.defaultMessageSendMode
      }
    })
    const api = getDesktopAPI()
    if (api) {
      void api.app.updateSettings(patch).catch((err) => {
        get().pushToast(
          `保存设置失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
      })
    }
  },

  setTheme: (theme) => {
    get().updateSettings({ theme })
  },

  togglePlugin: (pluginId, enabled) => {
    const state = get()
    state.updateSettings({
      enabledPlugins: {
        ...state.settings.enabledPlugins,
        [pluginId]: enabled
      }
    })
    if (!enabled && state.rightDrawerTab === pluginId) {
      set({ rightDrawerTab: 'context' })
    }
    if (!enabled && state.settingsTab === `plugin:${pluginId}`) {
      set({ settingsTab: 'plugins' })
    }
    if (!enabled && state.activeMainViewId?.startsWith(`${pluginId}:`)) {
      set({ activeMainViewId: null })
    }
    if (!enabled && pluginId === 'pi-bot' && state.scheduledTasksTab === 'bots') {
      set({ scheduledTasksTab: 'workspace' })
    }
    const api = getDesktopAPI()
    if (api) {
      void api.plugin.setEnabled(pluginId, enabled).catch(() => {})
    }
    state.pushToast(
      `${enabled ? '已启用' : '已停用'}插件「${pluginId}」`,
      enabled ? 'success' : 'info'
    )
  },

  deletePlugin: (pluginId, pluginName) => {
    const state = get()
    const deleted = new Set(state.settings.deletedPlugins ?? [])
    deleted.add(pluginId)
    state.updateSettings({
      enabledPlugins: {
        ...state.settings.enabledPlugins,
        [pluginId]: false
      },
      deletedPlugins: Array.from(deleted)
    })
    if (state.rightDrawerTab === pluginId) {
      set({ rightDrawerTab: 'context' })
    }
    if (state.settingsTab === `plugin:${pluginId}`) {
      set({ settingsTab: 'plugins' })
    }
    if (state.activeMainViewId?.startsWith(`${pluginId}:`)) {
      set({ activeMainViewId: null })
    }
    if (pluginId === 'pi-bot' && state.scheduledTasksTab === 'bots') {
      set({ scheduledTasksTab: 'workspace' })
    }
    const api = getDesktopAPI()
    if (api) {
      void api.plugin.delete(pluginId).catch(() => {})
    }
    state.pushToast(`已删除插件「${pluginName ?? pluginId}」`, 'info')
  },

  addProvider: async (input) => {
    const api = getDesktopAPI()
    if (api) {
      try {
        const provider = await api.provider.add(input)
        const [providers, models] = await Promise.all([
          api.provider.list(),
          api.model.list()
        ])
        set({ providers, models })
        get().pushToast(`已添加模型供应商「${provider.name}」并同步至 models/`, 'success')
        return provider
      } catch (err) {
        get().pushToast(
          `添加供应商失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
        return undefined
      }
    }

    const nowTs = Date.now()
    const cleanName = input.name.trim()
    const provider: ModelProvider = {
      id: `prov-${nowTs}-${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      note: input.note?.trim() || undefined,
      apiFormat: input.apiFormat,
      apiKey: input.apiKey.trim(),
      baseUrl: input.baseUrl.trim(),
      models: input.models.map((m) => ({
        ...m,
        id: m.id.trim(),
        name: m.name.trim() || m.id.trim()
      })),
      createdAt: nowTs,
      updatedAt: nowTs
    }
    set((s) => {
      const nextProviders = [provider, ...s.providers]
      saveProviders(nextProviders)
      const nextModels = flattenProviderModels(nextProviders)
      return {
        providers: nextProviders,
        models: nextModels
      }
    })
    get().pushToast(`已添加模型供应商「${provider.name}」`, 'success')
    return provider
  },

  updateProvider: async (providerId, input) => {
    const state = get()
    const existing = state.providers.find((p) => p.id === providerId)
    if (!existing) return

    const api = getDesktopAPI()
    if (api) {
      try {
        const updated = await api.provider.update(providerId, input)
        const [providers, models] = await Promise.all([
          api.provider.list(),
          api.model.list()
        ])
        set((s) => {
          const fallbackModel = resolveDefaultModel(models, s.settings.defaultModel)
          const nextSessions: Record<string, SessionDetail> = {}
          for (const [sid, sess] of Object.entries(s.sessions)) {
            if (sess.model && sess.model.provider === existing.name) {
              const matched = updated.models.find((m) => m.id === sess.model?.id)
              nextSessions[sid] = {
                ...sess,
                model: matched
                  ? {
                      provider: updated.name,
                      id: matched.id,
                      name: matched.name || matched.id
                    }
                  : fallbackModel
                    ? {
                        provider: fallbackModel.provider,
                        id: fallbackModel.id,
                        name: fallbackModel.name
                      }
                    : undefined
              }
            } else {
              nextSessions[sid] = sess
            }
          }
          return { providers, models, sessions: nextSessions }
        })
        get().pushToast(`已更新模型供应商「${updated.name}」`, 'success')
        return
      } catch (err) {
        get().pushToast(
          `更新供应商失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
        return
      }
    }

    const cleanName = input.name.trim()
    const updated: ModelProvider = {
      ...existing,
      name: cleanName,
      note: input.note?.trim() || undefined,
      apiFormat: input.apiFormat,
      apiKey: input.apiKey.trim(),
      baseUrl: input.baseUrl.trim(),
      models: input.models.map((m) => ({
        ...m,
        id: m.id.trim(),
        name: m.name.trim() || m.id.trim()
      })),
      updatedAt: Date.now()
    }
    set((s) => {
      const nextProviders = s.providers.map((p) =>
        p.id === providerId ? updated : p
      )
      saveProviders(nextProviders)
      const nextModels = flattenProviderModels(nextProviders)
      const fallbackModel = resolveDefaultModel(
        nextModels,
        s.settings.defaultModel
      )

      const nextSessions: Record<string, SessionDetail> = {}
      for (const [sid, sess] of Object.entries(s.sessions)) {
        if (sess.model && sess.model.provider === existing.name) {
          const matched = updated.models.find((m) => m.id === sess.model?.id)
          if (matched) {
            nextSessions[sid] = {
              ...sess,
              model: {
                provider: updated.name,
                id: matched.id,
                name: matched.name || matched.id
              }
            }
          } else {
            nextSessions[sid] = {
              ...sess,
              model: fallbackModel
                ? {
                    provider: fallbackModel.provider,
                    id: fallbackModel.id,
                    name: fallbackModel.name
                  }
                : undefined
            }
          }
        } else {
          nextSessions[sid] = sess
        }
      }

      return {
        providers: nextProviders,
        models: nextModels,
        sessions: nextSessions
      }
    })
    get().pushToast(`已更新模型供应商「${updated.name}」`, 'success')
  },

  deleteProvider: async (providerId) => {
    const state = get()
    const target = state.providers.find((p) => p.id === providerId)
    if (!target) return

    const api = getDesktopAPI()
    if (api) {
      try {
        await api.provider.delete(providerId)
        const [providers, models] = await Promise.all([
          api.provider.list(),
          api.model.list()
        ])
        set((s) => {
          const fallbackModel = resolveDefaultModel(models, s.settings.defaultModel)
          const nextSessions: Record<string, SessionDetail> = {}
          for (const [sid, sess] of Object.entries(s.sessions)) {
            if (sess.model && sess.model.provider === target.name) {
              nextSessions[sid] = {
                ...sess,
                model: fallbackModel
                  ? {
                      provider: fallbackModel.provider,
                      id: fallbackModel.id,
                      name: fallbackModel.name
                    }
                  : undefined
              }
            } else {
              nextSessions[sid] = sess
            }
          }
          return { providers, models, sessions: nextSessions }
        })
        get().pushToast(`已删除模型供应商「${target.name}」`, 'info')
        return
      } catch (err) {
        get().pushToast(
          `删除供应商失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
        return
      }
    }

    set((s) => {
      const nextProviders = s.providers.filter((p) => p.id !== providerId)
      saveProviders(nextProviders)
      const nextModels = flattenProviderModels(nextProviders)
      const fallbackModel = resolveDefaultModel(
        nextModels,
        s.settings.defaultModel
      )

      const nextSessions: Record<string, SessionDetail> = {}
      for (const [sid, sess] of Object.entries(s.sessions)) {
        if (sess.model && sess.model.provider === target.name) {
          nextSessions[sid] = {
            ...sess,
            model: fallbackModel
              ? {
                  provider: fallbackModel.provider,
                  id: fallbackModel.id,
                  name: fallbackModel.name
                }
              : undefined
          }
        } else {
          nextSessions[sid] = sess
        }
      }

      return {
        providers: nextProviders,
        models: nextModels,
        sessions: nextSessions
      }
    })
    get().pushToast(`已删除模型供应商「${target.name}」`, 'info')
  },

  setActiveMainViewId: (activeMainViewId) =>
    set((s) => {
      if (
        activeMainViewId === null &&
        isWindowFocused() &&
        s.activeSessionId &&
        s.unreadSessions[s.activeSessionId]
      ) {
        const nextUnread = { ...s.unreadSessions }
        delete nextUnread[s.activeSessionId]
        return {
          activeMainViewId,
          scheduledTasksOpen: false,
          unreadSessions: nextUnread
        }
      }
      return { activeMainViewId, scheduledTasksOpen: false }
    }),
  setScheduledTasksOpen: (open, tab) =>
    set((s) => {
      const piBotEnabled =
        !s.settings.deletedPlugins?.includes('pi-bot') &&
        (s.settings.enabledPlugins['pi-bot'] ?? true)
      const nextTab = tab ?? s.scheduledTasksTab
      return {
        scheduledTasksOpen: open,
        scheduledTasksTab: piBotEnabled ? nextTab : 'workspace'
      }
    }),
  toggleScheduledTasksOpen: (tab) =>
    set((s) => {
      const piBotEnabled =
        !s.settings.deletedPlugins?.includes('pi-bot') &&
        (s.settings.enabledPlugins['pi-bot'] ?? true)
      const resolvedTab = piBotEnabled ? (tab ?? s.scheduledTasksTab) : 'workspace'
      if (s.scheduledTasksOpen && (!tab || s.scheduledTasksTab === resolvedTab)) {
        return { scheduledTasksOpen: false }
      }
      return {
        scheduledTasksOpen: true,
        scheduledTasksTab: resolvedTab
      }
    }),
  setScheduledTasksTab: (scheduledTasksTab) =>
    set((s) => {
      const piBotEnabled =
        !s.settings.deletedPlugins?.includes('pi-bot') &&
        (s.settings.enabledPlugins['pi-bot'] ?? true)
      return {
        scheduledTasksTab: piBotEnabled ? scheduledTasksTab : 'workspace'
      }
    }),
  setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
  setSidebarWidth: (rawWidth) => {
    const clamped = Math.min(
      SIDEBAR_MAX_WIDTH,
      Math.max(SIDEBAR_MIN_WIDTH, Math.round(rawWidth))
    )
    set({ sidebarWidth: clamped })
    try {
      localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(clamped))
    } catch {
      // ignore storage errors
    }
  },
  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  setRightDrawerOpen: (rightDrawerOpen) => set({ rightDrawerOpen }),
  toggleRightDrawer: () => set((s) => ({ rightDrawerOpen: !s.rightDrawerOpen })),
  openRightPanel: (tabId) => set({ rightDrawerOpen: true, rightDrawerTab: tabId }),
  setSettingsOpen: (settingsOpen, tab) =>
    set((s) => ({
      settingsOpen,
      settingsTab: tab ?? s.settingsTab
    })),
  setAddWorkspaceOpen: (addWorkspaceOpen) => set({ addWorkspaceOpen }),
  setComposerDraft: (composerDraft) => set({ composerDraft }),
  insertComposerPrompt: (text, autoSubmit = false) =>
    set((s) => ({
      composerDraft: text,
      composerAutoSubmitNonce: autoSubmit
        ? s.composerAutoSubmitNonce + 1
        : s.composerAutoSubmitNonce
    })),
  addComposerQuote: (text, opts) => {
    const clean = text.trim()
    if (!clean) return
    set((s) => {
      const targetSessionId = opts?.sessionId || s.activeSessionId || '__default__'
      const existing = s.composerQuotesBySession[targetSessionId] ?? []
      if (existing.some((q) => q.text === clean)) {
        return { composerFocusNonce: s.composerFocusNonce + 1 }
      }
      const nextItem: QuotedTextItem = {
        id: `quote-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        text: clean,
        source: opts?.source
      }
      return {
        composerQuotesBySession: {
          ...s.composerQuotesBySession,
          [targetSessionId]: [...existing, nextItem]
        },
        composerFocusNonce: s.composerFocusNonce + 1
      }
    })
  },
  removeComposerQuote: (sessionId, quoteId) =>
    set((s) => {
      const existing = s.composerQuotesBySession[sessionId]
      if (!existing) return s
      const next = existing.filter((q) => q.id !== quoteId)
      const nextMap = { ...s.composerQuotesBySession }
      if (next.length === 0) {
        delete nextMap[sessionId]
      } else {
        nextMap[sessionId] = next
      }
      return { composerQuotesBySession: nextMap }
    }),
  clearComposerQuotes: (sessionId) =>
    set((s) => {
      if (!s.composerQuotesBySession[sessionId]) return s
      const nextMap = { ...s.composerQuotesBySession }
      delete nextMap[sessionId]
      return { composerQuotesBySession: nextMap }
    }),
  addComposerAttachments: (items, opts) => {
    if (!items.length) return
    set((s) => {
      const targetSessionId = opts?.sessionId || s.activeSessionId || '__default__'
      const existing = s.composerAttachmentsBySession[targetSessionId] ?? []
      return {
        composerAttachmentsBySession: {
          ...s.composerAttachmentsBySession,
          [targetSessionId]: [...existing, ...items]
        },
        composerFocusNonce:
          opts?.focus === false ? s.composerFocusNonce : s.composerFocusNonce + 1
      }
    })
  },
  removeComposerAttachment: (sessionId, attachmentId) =>
    set((s) => {
      const existing = s.composerAttachmentsBySession[sessionId]
      if (!existing) return s
      const next = existing.filter((a) => a.id !== attachmentId)
      const nextMap = { ...s.composerAttachmentsBySession }
      if (next.length === 0) {
        delete nextMap[sessionId]
      } else {
        nextMap[sessionId] = next
      }
      return { composerAttachmentsBySession: nextMap }
    }),
  clearComposerAttachments: (sessionId) =>
    set((s) => {
      if (!s.composerAttachmentsBySession[sessionId]) return s
      const nextMap = { ...s.composerAttachmentsBySession }
      delete nextMap[sessionId]
      return { composerAttachmentsBySession: nextMap }
    }),
  setStreamingDeliveryMode: (streamingDeliveryMode) =>
    set({ streamingDeliveryMode }),

  pushToast: (message, level = 'info', title) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    set((s) => ({
      toasts: [...s.toasts.slice(-3), { id, level, title, message, createdAt: Date.now() }]
    }))
    window.setTimeout(() => {
      get().dismissToast(id)
    }, 4500)
  },

  dismissToast: (id) =>
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  selectSession: (sessionId) => {
    const state = get()
    const session = state.sessions[sessionId]
    if (!session) return
    set((s) => {
      if (!s.unreadSessions[sessionId]) {
        return {
          activeSessionId: sessionId,
          activeWorkspaceId: session.workspaceId,
          scheduledTasksOpen: false
        }
      }
      const nextUnread = { ...s.unreadSessions }
      delete nextUnread[sessionId]
      return {
        activeSessionId: sessionId,
        activeWorkspaceId: session.workspaceId,
        unreadSessions: nextUnread,
        scheduledTasksOpen: false
      }
    })
    state.ensureSessionLoaded(sessionId)
  },

  clearSessionUnread: (sessionId) =>
    set((s) => {
      if (!s.unreadSessions[sessionId]) return s
      const nextUnread = { ...s.unreadSessions }
      delete nextUnread[sessionId]
      return { unreadSessions: nextUnread }
    }),

  ensureSessionLoaded: (sessionId) => {
    const state = get()
    const api = getDesktopAPI()
    if (api && !state.loadedSessionIds[sessionId]) {
      void api.session
        .get(sessionId)
        .then((detail) => {
          set((s) => ({
            sessions: {
              ...s.sessions,
              [sessionId]: detail
            },
            loadedSessionIds: {
              ...s.loadedSessionIds,
              [sessionId]: true
            }
          }))
        })
        .catch((err) => {
          get().pushToast(
            `加载会话历史失败：${err instanceof Error ? err.message : String(err)}`,
            'error'
          )
        })
    }
  },

  addWorkspace: async (name, path) => {
    const api = getDesktopAPI()
    if (api) {
      try {
        const ws = await api.workspace.add(path, name)
        set((s) => ({
          workspaces: [ws, ...s.workspaces.filter((item) => item.id !== ws.id)],
          activeWorkspaceId: ws.id
        }))
        await get().createSession(ws.id)
        get().pushToast(`已添加工作区「${ws.name}」并创建初始会话`, 'success')
        return ws
      } catch (err) {
        get().pushToast(
          `添加工作区失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
        return undefined
      }
    }

    const cleanName = name.trim() || path.split(/[\\/]/).filter(Boolean).pop() || 'New Workspace'
    const ws: Workspace = {
      id: `ws-${Date.now()}`,
      name: cleanName,
      path: path.trim(),
      createdAt: Date.now(),
      lastOpenedAt: Date.now()
    }
    set((s) => ({
      workspaces: [ws, ...s.workspaces],
      activeWorkspaceId: ws.id
    }))
    const newSession = await get().createSession(ws.id)
    get().pushToast(`已添加工作区「${ws.name}」并创建初始会话`, 'success')
    if (newSession) {
      set({ activeSessionId: newSession.id })
    }
    return ws
  },

  removeWorkspace: async (workspaceId) => {
    const state = get()
    if (state.workspaces.length <= 1) {
      state.pushToast('至少需要保留一个工作区', 'warning')
      return
    }
    const api = getDesktopAPI()
    if (api) {
      await api.workspace.remove(workspaceId).catch(() => {})
    }

    const nextWorkspaces = state.workspaces.filter((w) => w.id !== workspaceId)
    const nextSessions = { ...state.sessions }
    const nextUnread = { ...state.unreadSessions }
    for (const [id, sess] of Object.entries(nextSessions)) {
      if (sess.workspaceId === workspaceId) {
        delete nextSessions[id]
        delete nextUnread[id]
      }
    }
    let nextActiveWs = state.activeWorkspaceId
    let nextActiveSess = state.activeSessionId
    if (
      nextActiveWs === workspaceId ||
      !nextSessions[nextActiveSess] ||
      nextSessions[nextActiveSess]?.archived
    ) {
      nextActiveWs = nextWorkspaces[0].id
      const fallbackInWs = Object.values(nextSessions)
        .filter((s) => !s.archived && s.workspaceId === nextActiveWs)
        .sort((a, b) => b.updatedAt - a.updatedAt)[0]
      const fallbackAny = Object.values(nextSessions)
        .filter((s) => !s.archived && s.source !== 'pi-bot')
        .sort((a, b) => b.updatedAt - a.updatedAt)[0]
      const fallback = fallbackInWs ?? fallbackAny
      if (fallback) {
        nextActiveSess = fallback.id
        if (fallback.workspaceId) {
          nextActiveWs = fallback.workspaceId
        }
      }
    }
    set({
      workspaces: nextWorkspaces,
      sessions: nextSessions,
      unreadSessions: nextUnread,
      activeWorkspaceId: nextActiveWs,
      activeSessionId: nextActiveSess
    })
    const activeAfter = get().sessions[get().activeSessionId]
    if (!activeAfter || activeAfter.archived) {
      await get().createSession(nextActiveWs)
    }
    get().pushToast('工作区已移除', 'info')
  },

  reorderWorkspaces: async (workspaceIds) => {
    const state = get()
    if (!workspaceIds.length) return
    const byId = new Map(state.workspaces.map((w) => [w.id, w]))
    const ordered: Workspace[] = []
    const seen = new Set<string>()
    for (const id of workspaceIds) {
      const ws = byId.get(id)
      if (ws && !seen.has(id)) {
        ordered.push(ws)
        seen.add(id)
      }
    }
    for (const ws of state.workspaces) {
      if (!seen.has(ws.id)) ordered.push(ws)
    }
    set({ workspaces: ordered })

    const api = getDesktopAPI()
    if (api) {
      await api.workspace
        .reorder(ordered.map((w) => w.id))
        .catch(() => {})
    }
  },

  createSession: async (workspaceId) => {
    const state = get()
    const isStandalone = workspaceId === null || workspaceId === ''
    const targetWsId = isStandalone
      ? ''
      : (workspaceId ?? state.activeWorkspaceId)
    const ws = targetWsId
      ? state.workspaces.find((w) => w.id === targetWsId)
      : undefined
    const resolvedWsId = ws ? ws.id : ''

    const isUntouchedEmpty = (s: SessionDetail | undefined): boolean =>
      Boolean(
        s &&
          (s.source ?? 'desktop') === 'desktop' &&
          !s.archived &&
          s.status === 'idle' &&
          s.messageCount === 0 &&
          s.messages.length === 0
      )

    const pruneOtherEmptySessions = (keepId: string) => {
      const current = get()
      const staleIds = Object.values(current.sessions)
        .filter((s) => s.id !== keepId && isUntouchedEmpty(s))
        .map((s) => s.id)
      if (staleIds.length === 0) return

      const api = getDesktopAPI()
      if (api) {
        for (const sid of staleIds) {
          void api.session.delete(sid).catch(() => {})
        }
      }
      set((s) => {
        const nextSessions = { ...s.sessions }
        const nextLoaded = { ...s.loadedSessionIds }
        for (const sid of staleIds) {
          delete nextSessions[sid]
          delete nextLoaded[sid]
        }
        return {
          sessions: nextSessions,
          loadedSessionIds: nextLoaded
        }
      })
    }

    // If already in an empty new session under the same target scope, reuse it and prune other stale empty ones
    const activeSess = state.sessions[state.activeSessionId]
    if (
      activeSess &&
      activeSess.workspaceId === resolvedWsId &&
      isUntouchedEmpty(activeSess)
    ) {
      pruneOtherEmptySessions(activeSess.id)
      return activeSess
    }

    // Reuse an existing untouched empty "新会话" in the same scope and prune other stale empty ones
    const existingEmpty = Object.values(state.sessions).find(
      (s) => s.workspaceId === resolvedWsId && isUntouchedEmpty(s)
    )
    if (existingEmpty) {
      pruneOtherEmptySessions(existingEmpty.id)
      state.selectSession(existingEmpty.id)
      return existingEmpty
    }

    const defaultModel = resolveDefaultModel(
      state.models,
      state.settings.defaultModel
    )

    const api = getDesktopAPI()
    if (api) {
      try {
        const created = await api.session.create({
          workspaceId: resolvedWsId,
          cwd: ws ? ws.path : undefined,
          model: defaultModel
            ? {
                provider: defaultModel.providerId ?? defaultModel.provider,
                id: defaultModel.id
              }
            : undefined,
          thinkingLevel: state.settings.defaultThinkingLevel
        })
        set((s) => {
          const nextSessions: Record<string, SessionDetail> = {}
          const nextLoaded: Record<string, boolean> = {}
          for (const [sid, sess] of Object.entries(s.sessions)) {
            if (!isUntouchedEmpty(sess)) {
              nextSessions[sid] = sess
              if (s.loadedSessionIds[sid]) nextLoaded[sid] = true
            }
          }
          nextSessions[created.id] = created
          nextLoaded[created.id] = true
          return {
            sessions: nextSessions,
            loadedSessionIds: nextLoaded,
            activeWorkspaceId: resolvedWsId,
            activeSessionId: created.id,
            scheduledTasksOpen: false
          }
        })
        return created
      } catch (err) {
        get().pushToast(
          `创建会话失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
        return undefined
      }
    }

    const nowTs = Date.now()
    let mockSessionId = generateSessionUuidV4()
    while (get().sessions[mockSessionId]) {
      mockSessionId = generateSessionUuidV4()
    }
    const newSess: SessionDetail = {
      id: mockSessionId,
      workspaceId: resolvedWsId,
      cwd: ws ? ws.path : '~',
      title: '新会话',
      status: 'idle',
      model: defaultModel
        ? {
            provider: defaultModel.provider,
            id: defaultModel.id,
            name: defaultModel.name
          }
        : undefined,
      thinkingLevel: state.settings.defaultThinkingLevel,
      messageCount: 0,
      createdAt: nowTs,
      updatedAt: nowTs,
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        contextUsed: 0,
        contextWindow: defaultModel?.contextWindow ?? 200000
      },
      messages: []
    }
    set((s) => {
      const nextSessions: Record<string, SessionDetail> = {}
      const nextLoaded: Record<string, boolean> = {}
      for (const [sid, sess] of Object.entries(s.sessions)) {
        if (!isUntouchedEmpty(sess)) {
          nextSessions[sid] = sess
          if (s.loadedSessionIds[sid]) nextLoaded[sid] = true
        }
      }
      nextSessions[newSess.id] = newSess
      nextLoaded[newSess.id] = true
      return {
        sessions: nextSessions,
        loadedSessionIds: nextLoaded,
        activeWorkspaceId: resolvedWsId,
        activeSessionId: newSess.id,
        scheduledTasksOpen: false
      }
    })
    return newSess
  },

  deleteSession: async (sessionId) => {
    const state = get()
    const target = state.sessions[sessionId]
    if (!target) return

    const api = getDesktopAPI()
    if (api) {
      await api.session.delete(sessionId).catch(() => {})
    }

    const nextSessions = { ...state.sessions }
    delete nextSessions[sessionId]
    const nextLoaded = { ...state.loadedSessionIds }
    delete nextLoaded[sessionId]

    const remainingInWs = Object.values(nextSessions)
      .filter((s) => !s.archived && s.workspaceId === target.workspaceId)
      .sort((a, b) => b.updatedAt - a.updatedAt)

    const remainingAll = Object.values(nextSessions)
      .filter((s) => !s.archived)
      .sort((a, b) => b.updatedAt - a.updatedAt)

    if (state.activeSessionId === sessionId) {
      const next = remainingInWs[0] ?? remainingAll[0]
      if (next) {
        set({
          sessions: nextSessions,
          loadedSessionIds: nextLoaded
        })
        get().selectSession(next.id)
      } else {
        set({ sessions: nextSessions, loadedSessionIds: nextLoaded })
        await get().createSession(target.workspaceId || null)
      }
    } else {
      set({ sessions: nextSessions, loadedSessionIds: nextLoaded })
    }
  },

  deleteSessions: async (sessionIds) => {
    const uniqueIds = Array.from(new Set(sessionIds)).filter(Boolean)
    if (uniqueIds.length === 0) return

    const api = getDesktopAPI()
    if (api) {
      await Promise.all(
        uniqueIds.map((id) => api.session.delete(id).catch(() => {}))
      )
    }

    const state = get()
    const idSet = new Set(uniqueIds)
    const nextSessions: Record<string, SessionDetail> = {}
    const nextLoaded: Record<string, boolean> = {}
    for (const [sid, sess] of Object.entries(state.sessions)) {
      if (!idSet.has(sid)) {
        nextSessions[sid] = sess
        if (state.loadedSessionIds[sid]) nextLoaded[sid] = true
      }
    }

    if (idSet.has(state.activeSessionId)) {
      const remaining = Object.values(nextSessions)
        .filter((s) => !s.archived)
        .sort((a, b) => b.updatedAt - a.updatedAt)
      set({ sessions: nextSessions, loadedSessionIds: nextLoaded })
      if (remaining[0]) {
        get().selectSession(remaining[0].id)
      } else {
        await get().createSession(state.activeWorkspaceId || null)
      }
    } else {
      set({ sessions: nextSessions, loadedSessionIds: nextLoaded })
    }
  },

  archiveSession: async (sessionId) => {
    const state = get()
    const target = state.sessions[sessionId]
    if (!target || target.archived) return

    const api = getDesktopAPI()
    if (api) {
      await api.session.setArchived(sessionId, true).catch(() => {})
    }

    const archivedAt = Date.now()
    const nextSessions: Record<string, SessionDetail> = {
      ...state.sessions,
      [sessionId]: {
        ...target,
        archived: true,
        archivedAt,
        status: 'idle'
      }
    }
    const nextUnread = { ...state.unreadSessions }
    delete nextUnread[sessionId]

    const remainingInWs = Object.values(nextSessions)
      .filter((s) => !s.archived && s.workspaceId === target.workspaceId)
      .sort((a, b) => b.updatedAt - a.updatedAt)
    const remainingAll = Object.values(nextSessions)
      .filter((s) => !s.archived)
      .sort((a, b) => b.updatedAt - a.updatedAt)

    if (state.activeSessionId === sessionId) {
      const next = remainingInWs[0] ?? remainingAll[0]
      set({ sessions: nextSessions, unreadSessions: nextUnread })
      if (next) {
        get().selectSession(next.id)
      } else {
        await get().createSession(target.workspaceId || null)
      }
    } else {
      set({ sessions: nextSessions, unreadSessions: nextUnread })
    }
    get().pushToast(`已归档会话「${target.title}」`, 'info')
  },

  archiveWorkspaceSessions: async (workspaceId, sessionIds) => {
    const state = get()
    const explicitSet = sessionIds ? new Set(sessionIds) : null
    const targets = Object.values(state.sessions).filter((s) => {
      if (s.archived) return false
      if (explicitSet) return explicitSet.has(s.id)
      return (
        s.workspaceId === workspaceId &&
        s.source !== 'feishu' &&
        s.source !== 'pi-bot'
      )
    })

    if (targets.length === 0) {
      state.pushToast('该项目下暂无可归档的聊天', 'info')
      return 0
    }

    const targetIds = new Set(targets.map((s) => s.id))
    const api = getDesktopAPI()
    if (api) {
      await Promise.all(
        targets.map((s) => api.session.setArchived(s.id, true).catch(() => {}))
      )
    }

    const latest = get()
    const archivedAt = Date.now()
    const nextSessions: Record<string, SessionDetail> = { ...latest.sessions }
    const nextUnread: Record<string, boolean> = { ...latest.unreadSessions }
    for (const sid of targetIds) {
      const curr = nextSessions[sid]
      if (!curr) continue
      nextSessions[sid] = {
        ...curr,
        archived: true,
        archivedAt,
        status: 'idle'
      }
      delete nextUnread[sid]
    }

    const remainingAll = Object.values(nextSessions)
      .filter((s) => !s.archived && s.source !== 'pi-bot')
      .sort((a, b) => b.updatedAt - a.updatedAt)

    const wsName =
      latest.workspaces.find((w) => w.id === workspaceId)?.name ?? '该项目'

    if (targetIds.has(latest.activeSessionId)) {
      const next = remainingAll[0]
      set({ sessions: nextSessions, unreadSessions: nextUnread })
      if (next) {
        get().selectSession(next.id)
      } else {
        await get().createSession(null)
      }
    } else {
      set({ sessions: nextSessions, unreadSessions: nextUnread })
    }

    get().pushToast(`已归档「${wsName}」下的 ${targets.length} 个聊天`, 'info')
    return targets.length
  },

  unarchiveSession: async (sessionId) => {
    const state = get()
    const target = state.sessions[sessionId]
    if (!target || !target.archived) return

    const api = getDesktopAPI()
    if (api) {
      await api.session.setArchived(sessionId, false).catch(() => {})
    }

    set((s) => {
      const curr = s.sessions[sessionId]
      if (!curr) return s
      return {
        sessions: {
          ...s.sessions,
          [sessionId]: {
            ...curr,
            archived: false,
            archivedAt: undefined
          }
        }
      }
    })
    get().pushToast(`已取消归档「${target.title}」`, 'success')
  },

  renameSession: (sessionId, title, syncBackend = true) => {
    const clean = title.trim()
    if (!clean) return
    set((s) => {
      const sess = s.sessions[sessionId]
      if (!sess) return s
      return {
        sessions: {
          ...s.sessions,
          [sessionId]: { ...sess, title: clean }
        }
      }
    })
    if (syncBackend) {
      const api = getDesktopAPI()
      if (api) {
        void api.session.rename(sessionId, clean).catch(() => {})
      }
    }
  },

  clearSessionMessages: (sessionId) => {
    const api = getDesktopAPI()
    if (api) {
      void api.session
        .clear(sessionId)
        .then((cleared) => {
          set((s) => ({
            sessions: {
              ...s.sessions,
              [sessionId]: cleared
            },
            loadedSessionIds: {
              ...s.loadedSessionIds,
              [sessionId]: true
            }
          }))
        })
        .catch(() => {})
      return
    }

    set((s) => {
      const sess = s.sessions[sessionId]
      if (!sess) return s
      return {
        sessions: {
          ...s.sessions,
          [sessionId]: {
            ...sess,
            messages: [],
            messageCount: 0,
            title: '新会话',
            status: 'idle',
            pendingUIRequest: null,
            queuedMessages: [],
            usage: {
              ...sess.usage,
              inputTokens: 0,
              outputTokens: 0,
              cacheReadTokens: 0,
              costUsd: 0,
              contextUsed: 0
            },
            updatedAt: Date.now()
          }
        }
      }
    })
  },

  setSessionModel: (sessionId, model) => {
    set((s) => {
      const sess = s.sessions[sessionId]
      if (!sess) return s
      return {
        sessions: {
          ...s.sessions,
          [sessionId]: {
            ...sess,
            model: {
              provider: model.provider,
              id: model.id,
              name: model.name
            },
            usage: {
              ...sess.usage,
              contextWindow: model.contextWindow ?? sess.usage.contextWindow
            }
          }
        }
      }
    })

    const api = getDesktopAPI()
    if (api) {
      void api.session
        .setModel(sessionId, model.providerId ?? model.provider, model.id)
        .catch((err) => {
          get().pushToast(
            `切换模型失败：${err instanceof Error ? err.message : String(err)}`,
            'error'
          )
        })
    }
  },

  setSessionThinking: (sessionId, thinkingLevel) => {
    set((s) => {
      const sess = s.sessions[sessionId]
      if (!sess) return s
      return {
        sessions: {
          ...s.sessions,
          [sessionId]: {
            ...sess,
            thinkingLevel
          }
        }
      }
    })
    const api = getDesktopAPI()
    if (api) {
      void api.session.setThinking(sessionId, thinkingLevel).catch(() => {})
    }
  },

  setSessionStatus: (sessionId, status, statusText) =>
    set((s) => {
      const sess = s.sessions[sessionId]
      if (!sess) return s
      return {
        sessions: {
          ...s.sessions,
          [sessionId]: {
            ...sess,
            status,
            statusText: statusText !== undefined ? statusText : sess.statusText,
            updatedAt: Date.now()
          }
        }
      }
    }),

  truncateSessionMessages: (sessionId, beforeMessageId) =>
    set((s) => {
      const sess = s.sessions[sessionId]
      if (!sess) return s
      const idx = sess.messages.findIndex((m) => m.id === beforeMessageId)
      if (idx === -1) return s
      const nextMessages = sess.messages.slice(0, idx)
      const nextFollowUp = { ...s.followUpQueue }
      delete nextFollowUp[sessionId]
      return {
        sessions: {
          ...s.sessions,
          [sessionId]: {
            ...sess,
            messages: nextMessages,
            messageCount: nextMessages.length,
            status: 'idle',
            statusText: 'Ready',
            pendingUIRequest: null,
            queuedMessages: [],
            updatedAt: Date.now()
          }
        },
        followUpQueue: nextFollowUp
      }
    }),

  appendMessage: (sessionId, message) =>
    set((s) => {
      const sess = s.sessions[sessionId]
      if (!sess) return s
      const nextMessages = [...sess.messages, message]
      let nextTitle = sess.title
      if (
        (sess.title === '新会话' || sess.messages.length === 0) &&
        !sess.title.startsWith('[定时]') &&
        message.role === 'user'
      ) {
        const clean = message.content.replace(/\s+/g, ' ').trim()
        nextTitle = clean.length > 22 ? `${clean.slice(0, 22)}…` : clean || '新会话'
      }
      return {
        sessions: {
          ...s.sessions,
          [sessionId]: {
            ...sess,
            title: nextTitle,
            messages: nextMessages,
            messageCount: nextMessages.length,
            updatedAt: Date.now()
          }
        }
      }
    }),

  startAssistantTurn: (sessionId, messageId, model) =>
    set((s) => {
      const sess = s.sessions[sessionId]
      if (!sess) return s
      if (sess.messages.some((m) => m.id === messageId)) return s
      const msg: AssistantMessage = {
        id: messageId,
        role: 'assistant',
        blocks: [],
        model: model ?? sess.model,
        createdAt: Date.now()
      }
      const isViewingSessionFocused =
        s.activeMainViewId === null &&
        !s.scheduledTasksOpen &&
        s.activeSessionId === sessionId &&
        isWindowFocused()
      const nextMessages = [...sess.messages, msg]
      let nextUnread = s.unreadSessions
      if (isViewingSessionFocused && s.unreadSessions[sessionId]) {
        nextUnread = { ...s.unreadSessions }
        delete nextUnread[sessionId]
      }
      return {
        sessions: {
          ...s.sessions,
          [sessionId]: {
            ...sess,
            status: 'streaming',
            messages: nextMessages,
            messageCount: nextMessages.length,
            updatedAt: Date.now()
          }
        },
        unreadSessions: nextUnread
      }
    }),

  completeAssistantTurn: (
    sessionId,
    messageId,
    reason = 'done',
    continuation
  ) => {
    const state = get()
    const sess = state.sessions[sessionId]
    if (!sess) return
    const targetMsg = sess.messages.find(
      (m): m is AssistantMessage => m.role === 'assistant' && m.id === messageId
    )
    const isEmptyPlaceholder = Boolean(targetMsg && targetMsg.blocks.length === 0)
    const isViewingSessionFocused =
      state.activeMainViewId === null &&
      !state.scheduledTasksOpen &&
      state.activeSessionId === sessionId &&
      isWindowFocused()
    const shouldMarkUnread =
      reason !== 'aborted' &&
      continuation !== 'steer' &&
      !isEmptyPlaceholder &&
      !sess.archived &&
      !isViewingSessionFocused
    set((s) => {
      const cur = s.sessions[sessionId]
      if (!cur) return s
      const nextMessages = cur.messages.flatMap((m) => {
        if (m.id !== messageId || m.role !== 'assistant') return [m]
        if (m.blocks.length === 0) return []
        return [
          {
            ...m,
            completedAt: Date.now(),
            blocks: m.blocks.map((b) => {
              if (b.type === 'thinking' || b.type === 'text') {
                return { ...b, isStreaming: false }
              }
              if (b.type === 'tool_call' && b.status === 'running') {
                return { ...b, status: 'aborted' as const, endedAt: Date.now() }
              }
              return b
            })
          }
        ]
      })
      return {
        sessions: {
          ...s.sessions,
          [sessionId]: {
            ...cur,
            messages: nextMessages,
            messageCount: nextMessages.length,
            updatedAt: Date.now()
          }
        },
        ...(shouldMarkUnread
          ? {
              unreadSessions: {
                ...s.unreadSessions,
                [sessionId]: true
              }
            }
          : {})
      }
    })
    if (shouldMarkUnread) {
      playNotificationSound()
    }
  },

  appendAssistantBlock: (sessionId, messageId, block) =>
    set((s) => {
      const sess = s.sessions[sessionId]
      if (!sess) return s
      const baseMessages =
        block.type === 'error'
          ? sess.messages
          : stripLiveCompactionNotices(sess.messages)
      const nextMessages = baseMessages.map((m) =>
        m.id === messageId && m.role === 'assistant'
          ? { ...m, blocks: [...m.blocks, block] }
          : m
      )
      return {
        sessions: {
          ...s.sessions,
          [sessionId]: {
            ...sess,
            messages: nextMessages,
            ...(baseMessages !== sess.messages
              ? { messageCount: nextMessages.length }
              : {})
          }
        }
      }
    }),

  updateAssistantBlock: (
    sessionId,
    messageId,
    blockId,
    updater,
    dismissCompactionNotice = false
  ) =>
    set((s) => {
      const sess = s.sessions[sessionId]
      if (!sess) return s
      const baseMessages = dismissCompactionNotice
        ? stripLiveCompactionNotices(sess.messages)
        : sess.messages
      const nextMessages = baseMessages.map((m) => {
        if (m.id !== messageId || m.role !== 'assistant') return m
        return {
          ...m,
          blocks: m.blocks.map((b) => (b.blockId === blockId ? updater(b) : b))
        }
      })
      return {
        sessions: {
          ...s.sessions,
          [sessionId]: {
            ...sess,
            messages: nextMessages,
            ...(baseMessages !== sess.messages
              ? { messageCount: nextMessages.length }
              : {})
          }
        }
      }
    }),

  updateSessionUsage: (sessionId, patch) =>
    set((s) => {
      const sess = s.sessions[sessionId]
      if (!sess) return s
      return {
        sessions: {
          ...s.sessions,
          [sessionId]: {
            ...sess,
            usage: {
              ...sess.usage,
              ...patch
            }
          }
        }
      }
    }),

  setSessionTreeModalOpen: (open) => set({ sessionTreeModalOpen: open }),

  openInlinePicker: (mode, initialQuery = '') =>
    set({
      inlinePickerMode: mode,
      inlinePickerQuery: mode ? initialQuery : ''
    }),

  setPiDynamicCommands: (sessionId, commands) =>
    set((s) => ({
      piDynamicCommands: {
        ...s.piDynamicCommands,
        [sessionId]: commands
      }
    })),

  upsertAndSelectSession: (detail, activate = true) =>
    set((s) => {
      let nextUnread = s.unreadSessions
      if (activate && s.unreadSessions[detail.id]) {
        nextUnread = { ...s.unreadSessions }
        delete nextUnread[detail.id]
      }
      return {
        sessions: {
          ...s.sessions,
          [detail.id]: detail
        },
        loadedSessionIds: {
          ...s.loadedSessionIds,
          [detail.id]: true
        },
        unreadSessions: nextUnread,
        ...(activate
          ? {
              activeSessionId: detail.id,
              activeWorkspaceId: detail.workspaceId || s.activeWorkspaceId
            }
          : {})
      }
    }),

  refreshModelsFromBackend: async () => {
    const api = getDesktopAPI()
    if (!api) return get().models
    const [providers, models] = await Promise.all([
      api.provider.list(),
      api.model.refresh()
    ])
    set({ providers, models })
    return models
  },

  setSessionQueuedMessages: (sessionId, queue) =>
    set((s) => {
      const sess = s.sessions[sessionId]
      if (!sess) return s
      return {
        sessions: {
          ...s.sessions,
          [sessionId]: {
            ...sess,
            queuedMessages: queue
          }
        }
      }
    }),

  setSessionBackgroundTasks: (sessionId, tasks) =>
    set((s) => {
      const sess = s.sessions[sessionId]
      if (!sess) return s
      return {
        sessions: {
          ...s.sessions,
          [sessionId]: {
            ...sess,
            backgroundTasks: tasks
          }
        }
      }
    }),

  enqueueFollowUp: (sessionId, text) =>
    set((s) => ({
      followUpQueue: {
        ...s.followUpQueue,
        [sessionId]: [...(s.followUpQueue[sessionId] ?? []), text]
      }
    })),

  shiftFollowUp: (sessionId) => {
    const queue = get().followUpQueue[sessionId] ?? []
    if (queue.length === 0) return undefined
    const [first, ...rest] = queue
    set((s) => ({
      followUpQueue: {
        ...s.followUpQueue,
        [sessionId]: rest
      }
    }))
    return first
  },

  requestExtensionUI: (sessionId, payload, source = 'pi-extension') => {
    const requestId = `ui-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    const request: UIRequest = {
      requestId,
      sessionId,
      source,
      payload,
      createdAt: Date.now()
    }
    set((s) => {
      const sess = s.sessions[sessionId]
      if (!sess) return s
      return {
        sessions: {
          ...s.sessions,
          [sessionId]: {
            ...sess,
            status: 'waiting_ui',
            statusText: `等待确认 · ${payload.title}`,
            pendingUIRequest: request
          }
        }
      }
    })

    return new Promise<UIResponse>((resolve) => {
      pendingUIResolvers.set(requestId, { resolve })
    })
  },

  respondExtensionUI: (requestId, response) => {
    const resolver = pendingUIResolvers.get(requestId)
    pendingUIResolvers.delete(requestId)

    set((s) => {
      const nextSessions = { ...s.sessions }
      for (const [id, sess] of Object.entries(nextSessions)) {
        if (sess.pendingUIRequest?.requestId === requestId) {
          nextSessions[id] = {
            ...sess,
            pendingUIRequest: null,
            status: sess.status === 'waiting_ui' ? 'idle' : sess.status,
            statusText: 'Ready'
          }
        }
      }
      return { sessions: nextSessions }
    })

    if (resolver) {
      resolver.resolve(response)
      return
    }

    const api = getDesktopAPI()
    if (api) {
      void api.ui.respond(requestId, response).catch(() => {})
    }
  },

  cancelExtensionUI: (sessionId, reason = '已取消挂起的交互请求') => {
    const sess = get().sessions[sessionId]
    const req = sess?.pendingUIRequest
    if (!req) return
    const resolver = pendingUIResolvers.get(req.requestId)
    pendingUIResolvers.delete(req.requestId)

    set((s) => {
      const cur = s.sessions[sessionId]
      if (!cur) return s
      return {
        sessions: {
          ...s.sessions,
          [sessionId]: {
            ...cur,
            pendingUIRequest: null
          }
        }
      }
    })

    if (resolver) {
      resolver.resolve({ cancelled: true })
    }
    get().pushToast(reason, 'warning')
  }
}))

export function makeUserMessage(
  content: string,
  attachments?: Attachment[],
  deliveryMode: UserMessage['deliveryMode'] = 'normal'
): UserMessage {
  return {
    id: `msg-u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    role: 'user',
    content,
    attachments: attachments?.length ? attachments : undefined,
    createdAt: Date.now(),
    deliveryMode
  }
}

export function isToolBlock(block: AssistantBlock): block is ToolCallBlock {
  return block.type === 'tool_call'
}
