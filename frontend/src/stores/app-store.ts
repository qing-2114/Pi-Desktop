import { create } from 'zustand'
import type {
  AppSettings,
  AppTheme,
  AssistantBlock,
  AssistantMessage,
  Attachment,
  ChatMessage,
  ModelInfo,
  ModelProvider,
  ProviderApiFormat,
  ProviderModelConfig,
  RuntimeInfo,
  SessionDetail,
  SessionStatus,
  SessionUsage,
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

const SETTINGS_STORAGE_KEY = 'pi-desktop-mvp-settings-v1'
const PROVIDERS_STORAGE_KEY = 'pi-desktop-mvp-providers-v1'

export interface ModelProviderInput {
  name: string
  note?: string
  apiFormat: ProviderApiFormat
  apiKey: string
  baseUrl: string
  models: ProviderModelConfig[]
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

export type SettingsTabId = 'general' | 'models' | 'plugins' | 'about'

interface PendingUIResolver {
  resolve: (response: UIResponse) => void
}

const pendingUIResolvers = new Map<string, PendingUIResolver>()

interface AppState {
  runtimeInfo: RuntimeInfo
  settings: AppSettings
  providers: ModelProvider[]
  models: ModelInfo[]
  workspaces: Workspace[]
  sessions: Record<string, SessionDetail>
  activeWorkspaceId: string
  activeSessionId: string

  // Layout & UI State
  sidebarOpen: boolean
  rightDrawerOpen: boolean
  rightDrawerTab: string
  settingsOpen: boolean
  settingsTab: SettingsTabId
  addWorkspaceOpen: boolean
  toasts: ToastNotice[]
  composerDraft: string
  composerAutoSubmitNonce: number
  streamingDeliveryMode: 'steer' | 'follow_up'
  followUpQueue: Record<string, string[]>

  // Settings & Theme
  updateSettings: (patch: Partial<AppSettings>) => void
  setTheme: (theme: AppTheme) => void
  togglePlugin: (pluginId: string, enabled: boolean) => void
  deletePlugin: (pluginId: string, pluginName?: string) => void

  // Model Provider CRUD (isolated to ./models)
  addProvider: (input: ModelProviderInput) => ModelProvider
  updateProvider: (providerId: string, input: ModelProviderInput) => void
  deleteProvider: (providerId: string) => void

  // Layout actions
  setSidebarOpen: (open: boolean) => void
  toggleSidebar: () => void
  setRightDrawerOpen: (open: boolean) => void
  toggleRightDrawer: () => void
  openRightPanel: (tabId: string) => void
  setSettingsOpen: (open: boolean, tab?: SettingsTabId) => void
  setAddWorkspaceOpen: (open: boolean) => void
  setComposerDraft: (text: string) => void
  insertComposerPrompt: (text: string, autoSubmit?: boolean) => void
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
  addWorkspace: (name: string, path: string) => Workspace
  removeWorkspace: (workspaceId: string) => void
  createSession: (workspaceId?: string | null) => SessionDetail
  deleteSession: (sessionId: string) => void
  renameSession: (sessionId: string, title: string) => void
  clearSessionMessages: (sessionId: string) => void
  setSessionModel: (sessionId: string, model: ModelInfo) => void
  setSessionThinking: (sessionId: string, level: ThinkingLevel) => void

  // Internal streaming mutation helpers (used by mock simulator)
  setSessionStatus: (sessionId: string, status: SessionStatus, statusText?: string) => void
  appendMessage: (sessionId: string, message: ChatMessage) => void
  startAssistantTurn: (sessionId: string, messageId: string) => void
  completeAssistantTurn: (sessionId: string, messageId: string) => void
  appendAssistantBlock: (
    sessionId: string,
    messageId: string,
    block: AssistantBlock
  ) => void
  updateAssistantBlock: (
    sessionId: string,
    messageId: string,
    blockId: string,
    updater: (block: AssistantBlock) => AssistantBlock
  ) => void
  updateSessionUsage: (sessionId: string, patch: Partial<SessionUsage>) => void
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

const initialSessionsMap: Record<string, SessionDetail> = {}
for (const s of MOCK_SESSIONS) {
  initialSessionsMap[s.id] = s
}

const initialProviders = loadProviders()

export const useAppStore = create<AppState>((set, get) => ({
  runtimeInfo: MOCK_RUNTIME_INFO,
  settings: loadSettings(),
  providers: initialProviders,
  models: flattenProviderModels(initialProviders),
  workspaces: MOCK_WORKSPACES,
  sessions: initialSessionsMap,
  activeWorkspaceId: MOCK_WORKSPACES[0].id,
  activeSessionId: MOCK_SESSIONS[0].id,

  sidebarOpen: true,
  rightDrawerOpen: true,
  rightDrawerTab: 'context',
  settingsOpen: false,
  settingsTab: 'general',
  addWorkspaceOpen: false,
  toasts: [],
  composerDraft: '',
  composerAutoSubmitNonce: 0,
  streamingDeliveryMode: 'steer',
  followUpQueue: {},

  updateSettings: (patch) =>
    set((state) => {
      const next: AppSettings = {
        ...state.settings,
        ...patch,
        enabledPlugins: {
          ...state.settings.enabledPlugins,
          ...(patch.enabledPlugins ?? {})
        }
      }
      saveSettings(next)
      return { settings: next }
    }),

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
    state.pushToast(`已删除插件「${pluginName ?? pluginId}」`, 'info')
  },

  addProvider: (input) => {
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

  updateProvider: (providerId, input) => {
    const state = get()
    const existing = state.providers.find((p) => p.id === providerId)
    if (!existing) return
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
      const fallbackModel =
        nextModels.find((m) => m.isDefault) ?? nextModels[0]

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

  deleteProvider: (providerId) => {
    const state = get()
    const target = state.providers.find((p) => p.id === providerId)
    if (!target) return

    set((s) => {
      const nextProviders = s.providers.filter((p) => p.id !== providerId)
      saveProviders(nextProviders)
      const nextModels = flattenProviderModels(nextProviders)
      const fallbackModel =
        nextModels.find((m) => m.isDefault) ?? nextModels[0]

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

  setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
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
    const session = get().sessions[sessionId]
    if (!session) return
    set({
      activeSessionId: sessionId,
      activeWorkspaceId: session.workspaceId
    })
  },

  addWorkspace: (name, path) => {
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
    const newSession = get().createSession(ws.id)
    get().pushToast(`已添加工作区「${ws.name}」并创建初始会话`, 'success')
    set({ activeSessionId: newSession.id })
    return ws
  },

  removeWorkspace: (workspaceId) => {
    const state = get()
    if (state.workspaces.length <= 1) {
      state.pushToast('至少需要保留一个工作区', 'warning')
      return
    }
    const nextWorkspaces = state.workspaces.filter((w) => w.id !== workspaceId)
    const nextSessions = { ...state.sessions }
    for (const [id, sess] of Object.entries(nextSessions)) {
      if (sess.workspaceId === workspaceId) {
        delete nextSessions[id]
      }
    }
    let nextActiveWs = state.activeWorkspaceId
    let nextActiveSess = state.activeSessionId
    if (nextActiveWs === workspaceId || !nextSessions[nextActiveSess]) {
      nextActiveWs = nextWorkspaces[0].id
      const fallback = Object.values(nextSessions).find(
        (s) => s.workspaceId === nextActiveWs
      )
      if (fallback) {
        nextActiveSess = fallback.id
      }
    }
    set({
      workspaces: nextWorkspaces,
      sessions: nextSessions,
      activeWorkspaceId: nextActiveWs,
      activeSessionId: nextActiveSess
    })
    if (!get().sessions[get().activeSessionId]) {
      get().createSession(nextActiveWs)
    }
    get().pushToast('工作区已移除', 'info')
  },

  createSession: (workspaceId) => {
    const state = get()
    const isStandalone = workspaceId === null || workspaceId === ''
    const targetWsId = isStandalone
      ? ''
      : (workspaceId ?? state.activeWorkspaceId)
    const ws = targetWsId
      ? state.workspaces.find((w) => w.id === targetWsId)
      : undefined
    const resolvedWsId = ws ? ws.id : ''

    // If already in an empty new session under the same target scope, reuse it
    const activeSess = state.sessions[state.activeSessionId]
    if (
      activeSess &&
      activeSess.workspaceId === resolvedWsId &&
      activeSess.messages.length === 0
    ) {
      return activeSess
    }

    // Also reuse an existing untouched empty "新会话" in the same scope to avoid duplicates
    const existingEmpty = Object.values(state.sessions).find(
      (s) =>
        s.workspaceId === resolvedWsId &&
        s.messages.length === 0 &&
        s.title === '新会话'
    )
    if (existingEmpty) {
      set({
        activeWorkspaceId: resolvedWsId,
        activeSessionId: existingEmpty.id
      })
      return existingEmpty
    }

    const defaultModel =
      state.models.find((m) => m.isDefault) ?? state.models[0]
    const nowTs = Date.now()
    const newSess: SessionDetail = {
      id: `sess-${nowTs}-${Math.random().toString(36).slice(2, 6)}`,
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
    set((s) => ({
      sessions: {
        ...s.sessions,
        [newSess.id]: newSess
      },
      activeWorkspaceId: resolvedWsId,
      activeSessionId: newSess.id
    }))
    return newSess
  },

  deleteSession: (sessionId) => {
    const state = get()
    const target = state.sessions[sessionId]
    if (!target) return
    const nextSessions = { ...state.sessions }
    delete nextSessions[sessionId]

    const remainingInWs = Object.values(nextSessions)
      .filter((s) => s.workspaceId === target.workspaceId)
      .sort((a, b) => b.updatedAt - a.updatedAt)

    const remainingAll = Object.values(nextSessions).sort(
      (a, b) => b.updatedAt - a.updatedAt
    )

    if (state.activeSessionId === sessionId) {
      const next = remainingInWs[0] ?? remainingAll[0]
      if (next) {
        set({
          sessions: nextSessions,
          activeSessionId: next.id,
          activeWorkspaceId: next.workspaceId
        })
      } else {
        set({ sessions: nextSessions })
        get().createSession(target.workspaceId)
      }
    } else {
      set({ sessions: nextSessions })
    }
  },

  renameSession: (sessionId, title) =>
    set((s) => {
      const sess = s.sessions[sessionId]
      if (!sess) return s
      return {
        sessions: {
          ...s.sessions,
          [sessionId]: { ...sess, title: title.trim() || sess.title }
        }
      }
    }),

  clearSessionMessages: (sessionId) =>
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
    }),

  setSessionModel: (sessionId, model) =>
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
    }),

  setSessionThinking: (sessionId, thinkingLevel) =>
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
    }),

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

  appendMessage: (sessionId, message) =>
    set((s) => {
      const sess = s.sessions[sessionId]
      if (!sess) return s
      const nextMessages = [...sess.messages, message]
      let nextTitle = sess.title
      if (
        (sess.title === '新会话' || sess.messages.length === 0) &&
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

  startAssistantTurn: (sessionId, messageId) =>
    set((s) => {
      const sess = s.sessions[sessionId]
      if (!sess) return s
      const msg: AssistantMessage = {
        id: messageId,
        role: 'assistant',
        blocks: [],
        model: sess.model,
        createdAt: Date.now()
      }
      const nextMessages = [...sess.messages, msg]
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
        }
      }
    }),

  completeAssistantTurn: (sessionId, messageId) =>
    set((s) => {
      const sess = s.sessions[sessionId]
      if (!sess) return s
      const nextMessages = sess.messages.map((m) => {
        if (m.id !== messageId || m.role !== 'assistant') return m
        return {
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
      })
      return {
        sessions: {
          ...s.sessions,
          [sessionId]: {
            ...sess,
            messages: nextMessages,
            updatedAt: Date.now()
          }
        }
      }
    }),

  appendAssistantBlock: (sessionId, messageId, block) =>
    set((s) => {
      const sess = s.sessions[sessionId]
      if (!sess) return s
      const nextMessages = sess.messages.map((m) =>
        m.id === messageId && m.role === 'assistant'
          ? { ...m, blocks: [...m.blocks, block] }
          : m
      )
      return {
        sessions: {
          ...s.sessions,
          [sessionId]: {
            ...sess,
            messages: nextMessages
          }
        }
      }
    }),

  updateAssistantBlock: (sessionId, messageId, blockId, updater) =>
    set((s) => {
      const sess = s.sessions[sessionId]
      if (!sess) return s
      const nextMessages = sess.messages.map((m) => {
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
            messages: nextMessages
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
