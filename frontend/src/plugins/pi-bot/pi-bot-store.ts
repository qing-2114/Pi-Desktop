import { create } from 'zustand'
import type { Attachment } from '@/types/models'
import {
  CHIEF_BOT_ID,
  dmChatId,
  groupChatId,
  type BotAvatarSpec,
  type BotCreateInput,
  type BotDetailPayload,
  type BotGroup,
  type BotGroupCreateInput,
  type BotGroupUpdateInput,
  type BotHelperThreadData,
  type BotMemoryItem,
  type BotProfile,
  type BotRoutine,
  type BotRoutineCreateInput,
  type BotRuntimeState,
  type BotTimelineMessage,
  type BotUpdateInput,
  type GroupArtifactDetail,
  type PiBotConfig,
  type PiBotSnapshot
} from '@shared/pi-bot-types'
import { getDesktopAPI } from '@/services/desktop-client'
import { subscribePluginEvent } from '@/plugins/event-bus'
import { useAppStore } from '@/stores/app-store'

const DEFAULT_CONFIG: PiBotConfig = {
  routerModel: null,
  foldThresholdRatio: 0.75,
  idleDisposeMinutes: 5,
  defaultProactiveMinScore: 7,
  defaultProactiveCooldownMinutes: 120,
  defaultProactiveDailyCap: 4,
  enableDesktopNotifications: true,
  enableFeishuForwardOnSlacking: true,
  quietHours: {
    enabled: false,
    start: '23:00',
    end: '08:30',
    allowHighUrgencyBypass: true
  }
}

const MOCK_CHIEF_BOT: BotProfile = {
  id: CHIEF_BOT_ID,
  name: '主管 Bot',
  roleSummary: '日常总管 · 创建与编排专业 Bot、拉群协作与任务汇总',
  isChief: true,
  pinned: true,
  avatar: {
    mode: 'geometric',
    shape: 'squircle',
    palette: {
      primary: '#00B39B',
      secondary: '#00B39B',
      bg: 'transparent',
      accent: '#FFFFFF'
    },
    eyes: 'pill',
    accessory: 'none',
    tilt: -8,
    seed: 'chief-bot'
  },
  defaultModel: null,
  defaultThinkingLevel: 'medium',
  allowCrossModelSubtask: true,
  allowedSubtaskModels: [],
  maxSubtasksPerTurn: 3,
  forwardToFeishu: true,
  createdAt: Date.now() - 3600_000,
  updatedAt: Date.now()
}

const EMPTY_SNAPSHOT: PiBotSnapshot = {
  config: DEFAULT_CONFIG,
  bots: [MOCK_CHIEF_BOT],
  groups: [],
  routines: [],
  runtimeStates: {},
  chatPreviews: {},
  unreadCounts: {},
  contextUsageByBot: {},
  sharedUserProfile: ''
}

async function invokePiBot<T>(action: string, payload?: unknown): Promise<T | null> {
  const api = getDesktopAPI()
  if (!api) return null
  return api.plugin.invoke<T>('pi-bot', action, payload)
}

interface PiBotStoreState {
  snapshot: PiBotSnapshot
  loaded: boolean
  activeChatId: string
  messagesByChat: Record<string, BotTimelineMessage[]>
  botDetailsById: Record<string, BotDetailPayload>
  runningGroups: Record<string, boolean>
  drawerOpen: boolean
  drawerTab: 'overview' | 'memory' | 'routines'
  groupDrawerTab: 'settings' | 'artifacts'

  // Sync & Event Reducers
  fetchSnapshot: () => Promise<void>
  syncSnapshot: (snapshot: PiBotSnapshot) => void
  selectChat: (chatId: string) => Promise<void>
  loadChatMessages: (chatId: string) => Promise<void>
  loadBotDetail: (botId: string) => Promise<BotDetailPayload | null>
  setDrawerOpen: (open: boolean) => void
  setDrawerTab: (tab: 'overview' | 'memory' | 'routines') => void
  setGroupDrawerTab: (tab: 'settings' | 'artifacts') => void

  appendChatMessage: (chatId: string, message: BotTimelineMessage) => void
  updateChatMessage: (chatId: string, message: BotTimelineMessage) => void
  removeChatMessage: (chatId: string, messageId: string) => void
  applyStreamDelta: (payload: {
    chatId: string
    messageId: string
    blockType: 'thinking' | 'text'
    delta: string
  }) => void
  upsertHelper: (chatId: string, helper: BotHelperThreadData) => void
  syncBotState: (botId: string, state: BotRuntimeState) => void
  syncBotContextUsage: (botId: string, contextUsed: number, contextWindow: number) => void
  syncMemories: (botId: string, memories: BotMemoryItem[]) => void
  setGroupRunning: (groupId: string, running: boolean) => void
  clearChatLocal: (chatId: string) => void
  handleNotificationClicked: (nav: {
    mainViewId?: string
    chatId?: string
    botId?: string
  }) => void

  // User Actions
  sendDm: (botId: string, text: string, attachments?: Attachment[]) => Promise<void>
  abortDm: (botId: string) => Promise<void>
  rotateBotContext: (botId: string) => Promise<void>
  abortHelper: (helperId: string) => Promise<void>
  clearChat: (chatId: string) => Promise<void>

  createBot: (input: BotCreateInput) => Promise<BotProfile | null>
  updateBot: (botId: string, patch: BotUpdateInput) => Promise<BotProfile | null>
  deleteBot: (botId: string) => Promise<void>
  uploadBotAvatar: (botId: string, dataUrl: string) => Promise<BotProfile | null>

  upsertMemory: (
    botId: string,
    input: { id?: string; content: string; tags?: string[]; pinned?: boolean }
  ) => Promise<void>
  deleteMemory: (botId: string, memoryId: string) => Promise<void>
  clearMemories: (botId: string) => Promise<void>

  readNote: (botId: string, slug: string) => Promise<{ slug: string; content: string } | null>
  writeNote: (botId: string, slug: string, content: string) => Promise<void>
  deleteNote: (botId: string, slug: string) => Promise<void>

  createGroup: (input: BotGroupCreateInput) => Promise<BotGroup | null>
  updateGroup: (groupId: string, patch: BotGroupUpdateInput) => Promise<BotGroup | null>
  deleteGroup: (groupId: string) => Promise<void>
  sendGroupMessage: (
    groupId: string,
    text: string,
    mentionedBotIds?: string[],
    attachments?: Attachment[]
  ) => Promise<void>
  abortGroup: (groupId: string) => Promise<void>
  nudgeGroupBot: (groupId: string, botId: string) => Promise<void>
  readGroupArtifact: (groupId: string, slug: string) => Promise<GroupArtifactDetail | null>
  writeGroupArtifact: (groupId: string, slug: string, content: string) => Promise<void>
  deleteGroupArtifact: (groupId: string, slug: string) => Promise<void>

  createRoutine: (input: BotRoutineCreateInput) => Promise<BotRoutine | null>
  updateRoutine: (
    routineId: string,
    patch: Partial<BotRoutineCreateInput>
  ) => Promise<BotRoutine | null>
  deleteRoutine: (routineId: string) => Promise<void>
  toggleRoutine: (routineId: string, enabled: boolean) => Promise<void>
  runRoutineNow: (routineId: string) => Promise<void>

  updateConfig: (patch: Partial<PiBotConfig>) => Promise<void>
  updateSharedUserProfile: (content: string) => Promise<void>
}

export const usePiBotStore = create<PiBotStoreState>((set, get) => ({
  snapshot: EMPTY_SNAPSHOT,
  loaded: false,
  activeChatId: dmChatId(CHIEF_BOT_ID),
  messagesByChat: {},
  botDetailsById: {},
  runningGroups: {},
  drawerOpen: false,
  drawerTab: 'overview',
  groupDrawerTab: 'settings',

  fetchSnapshot: async () => {
    try {
      const snap = await invokePiBot<PiBotSnapshot>('getSnapshot')
      if (snap) {
        set({ snapshot: snap, loaded: true })
        const active = get().activeChatId
        if (active) {
          void get().loadChatMessages(active)
          if (active.startsWith('dm_')) {
            void get().loadBotDetail(active.slice(3))
          }
        }
      } else {
        set({ loaded: true })
      }
    } catch (err) {
      console.error('[pi-bot-store] fetchSnapshot failed:', err)
      set({ loaded: true })
    }
  },

  syncSnapshot: (snapshot) => {
    const activeMainViewId = useAppStore.getState().activeMainViewId
    const activeChatId = get().activeChatId
    if (
      activeMainViewId === 'pi-bot:bots' &&
      activeChatId &&
      (snapshot.unreadCounts[activeChatId] ?? 0) > 0
    ) {
      const cleanedUnread = { ...snapshot.unreadCounts }
      delete cleanedUnread[activeChatId]
      const cleanedPreviews = { ...snapshot.chatPreviews }
      if (cleanedPreviews[activeChatId]) {
        cleanedPreviews[activeChatId] = {
          ...cleanedPreviews[activeChatId],
          unreadCount: 0
        }
      }
      set({
        snapshot: {
          ...snapshot,
          unreadCounts: cleanedUnread,
          chatPreviews: cleanedPreviews
        },
        loaded: true
      })
      void invokePiBot('markChatRead', { chatId: activeChatId }).catch(() => {})
      return
    }
    set({ snapshot, loaded: true })
  },

  selectChat: async (chatId) => {
    set({ activeChatId: chatId })
    void get().loadChatMessages(chatId)
    if (chatId.startsWith('dm_')) {
      void get().loadBotDetail(chatId.slice(3))
    }
    if ((get().snapshot.unreadCounts[chatId] ?? 0) > 0) {
      set((s) => {
        const nextUnread = { ...s.snapshot.unreadCounts }
        delete nextUnread[chatId]
        return {
          snapshot: { ...s.snapshot, unreadCounts: nextUnread }
        }
      })
      void invokePiBot('markChatRead', { chatId }).catch(() => {})
    }
  },

  loadChatMessages: async (chatId) => {
    try {
      const msgs = await invokePiBot<BotTimelineMessage[]>('getChatMessages', {
        chatId,
        limit: 200
      })
      if (Array.isArray(msgs)) {
        set((s) => ({
          messagesByChat: {
            ...s.messagesByChat,
            [chatId]: msgs
          }
        }))
      }
    } catch {
      // ignore
    }
  },

  loadBotDetail: async (botId) => {
    try {
      const detail = await invokePiBot<BotDetailPayload>('getBotDetail', { botId })
      if (detail) {
        set((s) => ({
          botDetailsById: {
            ...s.botDetailsById,
            [botId]: detail
          }
        }))
        return detail
      }
    } catch {
      // ignore
    }
    return null
  },

  setDrawerOpen: (drawerOpen) => set({ drawerOpen }),
  setDrawerTab: (drawerTab) => set({ drawerTab }),
  setGroupDrawerTab: (groupDrawerTab) => set({ groupDrawerTab }),

  appendChatMessage: (chatId, message) => {
    set((s) => {
      const prev = s.messagesByChat[chatId] ?? []
      if (prev.some((m) => m.id === message.id)) {
        return {
          messagesByChat: {
            ...s.messagesByChat,
            [chatId]: prev.map((m) => (m.id === message.id ? message : m))
          }
        }
      }
      return {
        messagesByChat: {
          ...s.messagesByChat,
          [chatId]: [...prev, message]
        }
      }
    })
  },

  updateChatMessage: (chatId, message) => {
    set((s) => {
      const prev = s.messagesByChat[chatId] ?? []
      const exists = prev.some((m) => m.id === message.id)
      return {
        messagesByChat: {
          ...s.messagesByChat,
          [chatId]: exists
            ? prev.map((m) => (m.id === message.id ? message : m))
            : [...prev, message]
        }
      }
    })
  },

  removeChatMessage: (chatId, messageId) => {
    set((s) => {
      const prev = s.messagesByChat[chatId]
      if (!prev) return s
      return {
        messagesByChat: {
          ...s.messagesByChat,
          [chatId]: prev.filter((m) => m.id !== messageId)
        }
      }
    })
  },

  applyStreamDelta: ({ chatId, messageId, blockType, delta }) => {
    set((s) => {
      const prev = s.messagesByChat[chatId]
      if (!prev) return s
      const idx = prev.findIndex((m) => m.id === messageId && m.kind === 'bot')
      if (idx === -1) return s
      const target = prev[idx]
      if (target.kind !== 'bot') return s
      const updated: BotTimelineMessage =
        blockType === 'thinking'
          ? { ...target, thinking: `${target.thinking ?? ''}${delta}` }
          : { ...target, content: `${target.content}${delta}` }
      const nextList = [...prev]
      nextList[idx] = updated
      return {
        messagesByChat: {
          ...s.messagesByChat,
          [chatId]: nextList
        }
      }
    })
  },

  upsertHelper: (chatId, helper) => {
    const cardId = `hc-${helper.id}`
    set((s) => {
      const prev = s.messagesByChat[chatId] ?? []
      const idx = prev.findIndex((m) => m.id === cardId)
      const cardMsg: BotTimelineMessage = {
        id: cardId,
        chatId,
        kind: 'helper_card',
        helper,
        createdAt: helper.startedAt
      }
      const next =
        idx >= 0 ? prev.map((m, i) => (i === idx ? cardMsg : m)) : [...prev, cardMsg]
      return {
        messagesByChat: {
          ...s.messagesByChat,
          [chatId]: next
        }
      }
    })
  },

  syncBotState: (botId, state) => {
    set((s) => ({
      snapshot: {
        ...s.snapshot,
        runtimeStates: {
          ...s.snapshot.runtimeStates,
          [botId]: state
        }
      }
    }))
  },

  syncBotContextUsage: (botId, contextUsed, contextWindow) => {
    set((s) => ({
      snapshot: {
        ...s.snapshot,
        contextUsageByBot: {
          ...s.snapshot.contextUsageByBot,
          [botId]: { contextUsed, contextWindow }
        }
      }
    }))
  },

  syncMemories: (botId, memories) => {
    set((s) => {
      const existing = s.botDetailsById[botId]
      if (!existing) return s
      return {
        botDetailsById: {
          ...s.botDetailsById,
          [botId]: {
            ...existing,
            memories
          }
        }
      }
    })
  },

  setGroupRunning: (groupId, running) => {
    set((s) => ({
      runningGroups: {
        ...s.runningGroups,
        [groupId]: running
      }
    }))
  },

  clearChatLocal: (chatId) => {
    set((s) => ({
      messagesByChat: {
        ...s.messagesByChat,
        [chatId]: []
      }
    }))
  },

  handleNotificationClicked: (nav) => {
    if (nav.mainViewId) {
      useAppStore.getState().setActiveMainViewId(nav.mainViewId)
    } else {
      useAppStore.getState().setActiveMainViewId('pi-bot:bots')
    }
    if (nav.chatId) {
      void get().selectChat(nav.chatId)
    } else if (nav.botId) {
      void get().selectChat(dmChatId(nav.botId))
    }
  },

  sendDm: async (botId, text, attachments) => {
    try {
      const res = await invokePiBot<{
        ok: boolean
        chatId?: string
        userMessage?: BotTimelineMessage
        botMessage?: BotTimelineMessage
      }>('sendDm', { botId, text, attachments })
      if (res === null) {
        // Browser mock preview fallback
        const chatId = dmChatId(botId)
        const now = Date.now()
        const bot = get().snapshot.bots.find((b) => b.id === botId)
        get().appendChatMessage(chatId, {
          id: `mock-u-${now}`,
          chatId,
          kind: 'user',
          content: text,
          createdAt: now
        })
        get().appendChatMessage(chatId, {
          id: `mock-b-${now + 1}`,
          chatId,
          kind: 'bot',
          botId,
          botName: bot?.name ?? 'Bot',
          content: `（Mock 预览模式）收到你的消息：「${text}」。请在 Electron 桌面端连接模型后体验完整的隔离会话与工具调用。`,
          createdAt: now + 1,
          completedAt: now + 1
        })
      } else if (res.chatId) {
        // Belt-and-suspenders: ensure messages exist in local store even if an event was missed
        const existing = get().messagesByChat[res.chatId] ?? []
        if (res.userMessage && !existing.some((m) => m.id === res.userMessage!.id)) {
          get().appendChatMessage(res.chatId, res.userMessage)
        }
        if (res.botMessage && !existing.some((m) => m.id === res.botMessage!.id)) {
          get().appendChatMessage(res.chatId, res.botMessage)
        }
      }
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `发送失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
  },

  abortDm: async (botId) => {
    await invokePiBot('abortDm', { botId }).catch(() => {})
  },

  rotateBotContext: async (botId) => {
    try {
      const res = await invokePiBot<{
        extractedMemoriesCount: number
        handoffSummary: string
      }>('rotateBotContext', { botId })
      if (res) {
        useAppStore
          .getState()
          .pushToast(
            `已开启新上下文（提炼 ${res.extractedMemoriesCount} 条记忆，聊天记录已保留）`,
            'success'
          )
        void get().loadBotDetail(botId)
      }
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `轮转上下文失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
  },

  abortHelper: async (helperId) => {
    await invokePiBot('abortHelper', { helperId }).catch(() => {})
  },

  clearChat: async (chatId) => {
    get().clearChatLocal(chatId)
    await invokePiBot('clearChat', { chatId }).catch(() => {})
  },

  createBot: async (input) => {
    try {
      const created = await invokePiBot<BotProfile>('createBot', input)
      if (created) {
        set((s) => ({
          snapshot: {
            ...s.snapshot,
            bots: s.snapshot.bots.some((b) => b.id === created.id)
              ? s.snapshot.bots.map((b) => (b.id === created.id ? created : b))
              : [...s.snapshot.bots, created]
          }
        }))
        void get().selectChat(dmChatId(created.id))
        useAppStore.getState().pushToast(`已创建 Bot「${created.name}」`, 'success')
        return created
      }
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `创建 Bot 失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
    return null
  },

  updateBot: async (botId, patch) => {
    try {
      const updated = await invokePiBot<BotProfile>('updateBot', { botId, patch })
      if (updated) {
        set((s) => ({
          snapshot: {
            ...s.snapshot,
            bots: s.snapshot.bots.map((b) => (b.id === updated.id ? updated : b))
          }
        }))
        void get().loadBotDetail(botId)
        useAppStore.getState().pushToast(`已保存 Bot「${updated.name}」配置`, 'success')
        return updated
      }
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `更新 Bot 失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
    return null
  },

  deleteBot: async (botId) => {
    try {
      await invokePiBot('deleteBot', { botId })
      set((s) => ({
        snapshot: {
          ...s.snapshot,
          bots: s.snapshot.bots.filter((b) => b.id !== botId),
          groups: s.snapshot.groups.map((g) => ({
            ...g,
            memberBotIds: g.memberBotIds.filter((id) => id !== botId)
          })),
          routines: s.snapshot.routines.filter((r) => r.botId !== botId)
        }
      }))
      if (get().activeChatId === dmChatId(botId)) {
        void get().selectChat(dmChatId(CHIEF_BOT_ID))
      }
      useAppStore.getState().pushToast('已删除该 Bot 及其隔离记忆目录', 'info')
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `删除 Bot 失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
  },

  uploadBotAvatar: async (botId, dataUrl) => {
    try {
      const updated = await invokePiBot<BotProfile>('uploadBotAvatar', {
        botId,
        dataUrl
      })
      if (updated) {
        set((s) => ({
          snapshot: {
            ...s.snapshot,
            bots: s.snapshot.bots.map((b) => (b.id === updated.id ? updated : b))
          }
        }))
        void get().loadBotDetail(botId)
        return updated
      }
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `上传头像失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
    return null
  },

  upsertMemory: async (botId, input) => {
    try {
      await invokePiBot('upsertMemory', { botId, ...input })
      void get().loadBotDetail(botId)
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `保存记忆失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
  },

  deleteMemory: async (botId, memoryId) => {
    await invokePiBot('deleteMemory', { botId, memoryId }).catch(() => {})
    void get().loadBotDetail(botId)
  },

  clearMemories: async (botId) => {
    await invokePiBot('clearMemories', { botId }).catch(() => {})
    void get().loadBotDetail(botId)
    useAppStore.getState().pushToast('已清空该 Bot 的精选记忆', 'info')
  },

  readNote: async (botId, slug) => {
    return invokePiBot<{ slug: string; content: string }>('readNote', { botId, slug })
  },

  writeNote: async (botId, slug, content) => {
    await invokePiBot('writeNote', { botId, slug, content })
    void get().loadBotDetail(botId)
  },

  deleteNote: async (botId, slug) => {
    await invokePiBot('deleteNote', { botId, slug })
    void get().loadBotDetail(botId)
  },

  createGroup: async (input) => {
    try {
      const created = await invokePiBot<BotGroup>('createGroup', input)
      if (created) {
        set((s) => ({
          snapshot: {
            ...s.snapshot,
            groups: s.snapshot.groups.some((g) => g.id === created.id)
              ? s.snapshot.groups.map((g) => (g.id === created.id ? created : g))
              : [created, ...s.snapshot.groups]
          }
        }))
        void get().selectChat(groupChatId(created.id))
        useAppStore.getState().pushToast(`已创建群聊「${created.name}」`, 'success')
        return created
      }
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `创建群聊失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
    return null
  },

  updateGroup: async (groupId, patch) => {
    try {
      const updated = await invokePiBot<BotGroup>('updateGroup', { groupId, patch })
      if (updated) {
        set((s) => ({
          snapshot: {
            ...s.snapshot,
            groups: s.snapshot.groups.map((g) => (g.id === updated.id ? updated : g))
          }
        }))
        useAppStore.getState().pushToast(`已更新群聊「${updated.name}」`, 'success')
        return updated
      }
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `更新群聊失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
    return null
  },

  deleteGroup: async (groupId) => {
    await invokePiBot('deleteGroup', { groupId }).catch(() => {})
    set((s) => ({
      snapshot: {
        ...s.snapshot,
        groups: s.snapshot.groups.filter((g) => g.id !== groupId)
      }
    }))
    if (get().activeChatId === groupChatId(groupId)) {
      void get().selectChat(dmChatId(CHIEF_BOT_ID))
    }
    useAppStore.getState().pushToast('已解散该群聊', 'info')
  },

  sendGroupMessage: async (groupId, text, mentionedBotIds, attachments) => {
    try {
      await invokePiBot('sendGroupMessage', {
        groupId,
        text,
        mentionedBotIds,
        attachments
      })
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `群消息发送失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
  },

  abortGroup: async (groupId) => {
    await invokePiBot('abortGroup', { groupId }).catch(() => {})
  },

  nudgeGroupBot: async (groupId, botId) => {
    try {
      await invokePiBot('nudgeGroupBot', { groupId, botId })
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `点名接话失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
  },

  readGroupArtifact: async (groupId, slug) => {
    return invokePiBot<GroupArtifactDetail>('readGroupArtifact', { groupId, slug })
  },

  writeGroupArtifact: async (groupId, slug, content) => {
    try {
      await invokePiBot('writeGroupArtifact', { groupId, slug, content })
      useAppStore.getState().pushToast('已保存群共享产物', 'success')
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `保存群共享产物失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
  },

  deleteGroupArtifact: async (groupId, slug) => {
    await invokePiBot('deleteGroupArtifact', { groupId, slug }).catch(() => {})
    useAppStore.getState().pushToast('已删除群共享产物', 'info')
  },

  createRoutine: async (input) => {
    try {
      const created = await invokePiBot<BotRoutine>('createRoutine', input)
      if (created) {
        set((s) => ({
          snapshot: {
            ...s.snapshot,
            routines: s.snapshot.routines.some((r) => r.id === created.id)
              ? s.snapshot.routines.map((r) => (r.id === created.id ? created : r))
              : [created, ...s.snapshot.routines]
          }
        }))
        void get().loadBotDetail(input.botId)
        useAppStore.getState().pushToast(`已添加规则「${created.name}」`, 'success')
        return created
      }
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `创建规则失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
    return null
  },

  updateRoutine: async (routineId, patch) => {
    try {
      const updated = await invokePiBot<BotRoutine>('updateRoutine', {
        routineId,
        patch
      })
      if (updated) {
        set((s) => ({
          snapshot: {
            ...s.snapshot,
            routines: s.snapshot.routines.map((r) =>
              r.id === updated.id ? updated : r
            )
          }
        }))
        void get().loadBotDetail(updated.botId)
        return updated
      }
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `更新规则失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
    return null
  },

  deleteRoutine: async (routineId) => {
    const routine = get().snapshot.routines.find((r) => r.id === routineId)
    await invokePiBot('deleteRoutine', { routineId }).catch(() => {})
    set((s) => ({
      snapshot: {
        ...s.snapshot,
        routines: s.snapshot.routines.filter((r) => r.id !== routineId)
      }
    }))
    if (routine) void get().loadBotDetail(routine.botId)
    useAppStore.getState().pushToast('已删除规则', 'info')
  },

  toggleRoutine: async (routineId, enabled) => {
    const updated = await invokePiBot<BotRoutine>('toggleRoutine', {
      routineId,
      enabled
    }).catch(() => null)
    if (updated) {
      set((s) => ({
        snapshot: {
          ...s.snapshot,
          routines: s.snapshot.routines.map((r) =>
            r.id === updated.id ? updated : r
          )
        }
      }))
      void get().loadBotDetail(updated.botId)
    }
  },

  runRoutineNow: async (routineId) => {
    useAppStore.getState().pushToast('已在后台独立子会话中触发执行…', 'info')
    try {
      const res = await invokePiBot<{ status: string; summary: string }>(
        'runRoutineNow',
        { routineId }
      )
      if (res) {
        useAppStore
          .getState()
          .pushToast(
            res.status === 'skipped'
              ? `巡检完成（静默不打扰）：${res.summary}`
              : res.status === 'error'
                ? `执行异常：${res.summary}`
                : `执行完成：${res.summary}`,
            res.status === 'error' ? 'error' : 'success'
          )
      }
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `触发执行失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
  },

  updateConfig: async (patch) => {
    try {
      const updated = await invokePiBot<PiBotConfig>('updateConfig', patch)
      if (updated) {
        set((s) => ({ snapshot: { ...s.snapshot, config: updated } }))
        useAppStore.getState().pushToast('已保存 Pi-Bot 插件设置', 'success')
      }
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `保存配置失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
  },

  updateSharedUserProfile: async (content) => {
    try {
      await invokePiBot('updateSharedUserProfile', { content })
      set((s) => ({ snapshot: { ...s.snapshot, sharedUserProfile: content } }))
      useAppStore.getState().pushToast('已保存 Pi-Bot 专属用户画像', 'success')
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `保存用户画像失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
  }
}))

export function usePiBotTotalUnread(): number {
  return usePiBotStore((s) =>
    Object.values(s.snapshot.unreadCounts).reduce((acc, n) => acc + (n || 0), 0)
  )
}

// ============================================================================
// Direct Event Bus Subscription (HMR-safe: always bound to current store instance)
// ============================================================================

const piBotEventUnsubs: Array<() => void> = [
  subscribePluginEvent('pi-bot', 'snapshot_updated', (payload) => {
    if (payload) {
      usePiBotStore.getState().syncSnapshot(payload as PiBotSnapshot)
    }
  }),
  subscribePluginEvent('pi-bot', 'chat_message', (payload) => {
    const p = payload as { chatId?: string; message?: BotTimelineMessage } | undefined
    if (p?.chatId && p?.message) {
      usePiBotStore.getState().appendChatMessage(p.chatId, p.message)
    }
  }),
  subscribePluginEvent('pi-bot', 'chat_message_update', (payload) => {
    const p = payload as { chatId?: string; message?: BotTimelineMessage } | undefined
    if (p?.chatId && p?.message) {
      usePiBotStore.getState().updateChatMessage(p.chatId, p.message)
    }
  }),
  subscribePluginEvent('pi-bot', 'chat_message_remove', (payload) => {
    const p = payload as { chatId?: string; messageId?: string } | undefined
    if (p?.chatId && p?.messageId) {
      usePiBotStore.getState().removeChatMessage(p.chatId, p.messageId)
    }
  }),
  subscribePluginEvent('pi-bot', 'chat_stream_delta', (payload) => {
    const p = payload as
      | {
          chatId?: string
          messageId?: string
          blockType?: 'thinking' | 'text'
          delta?: string
        }
      | undefined
    if (p?.chatId && p?.messageId && p?.blockType && typeof p.delta === 'string') {
      usePiBotStore.getState().applyStreamDelta({
        chatId: p.chatId,
        messageId: p.messageId,
        blockType: p.blockType,
        delta: p.delta
      })
    }
  }),
  subscribePluginEvent('pi-bot', 'helper_upsert', (payload) => {
    const p = payload as { chatId?: string; helper?: BotHelperThreadData } | undefined
    if (p?.chatId && p?.helper) {
      usePiBotStore.getState().upsertHelper(p.chatId, p.helper)
    }
  }),
  subscribePluginEvent('pi-bot', 'bot_state', (payload) => {
    const p = payload as { botId?: string; state?: BotRuntimeState } | undefined
    if (p?.botId && p?.state) {
      usePiBotStore.getState().syncBotState(p.botId, p.state)
    }
  }),
  subscribePluginEvent('pi-bot', 'bot_context_usage', (payload) => {
    const p = payload as
      | { botId?: string; contextUsed?: number; contextWindow?: number }
      | undefined
    if (p?.botId && typeof p.contextUsed === 'number' && typeof p.contextWindow === 'number') {
      usePiBotStore.getState().syncBotContextUsage(p.botId, p.contextUsed, p.contextWindow)
    }
  }),
  subscribePluginEvent('pi-bot', 'bot_memories_updated', (payload) => {
    const p = payload as { botId?: string; memories?: BotMemoryItem[] } | undefined
    if (p?.botId && Array.isArray(p.memories)) {
      usePiBotStore.getState().syncMemories(p.botId, p.memories)
    }
  }),
  subscribePluginEvent('pi-bot', 'group_running', (payload) => {
    const p = payload as { groupId?: string; running?: boolean } | undefined
    if (p?.groupId) {
      usePiBotStore.getState().setGroupRunning(p.groupId, Boolean(p.running))
    }
  }),
  subscribePluginEvent('pi-bot', 'chat_cleared', (payload) => {
    const p = payload as { chatId?: string } | undefined
    if (p?.chatId) {
      usePiBotStore.getState().clearChatLocal(p.chatId)
    }
  }),
  subscribePluginEvent('pi-bot', 'notification.clicked', (payload) => {
    usePiBotStore.getState().handleNotificationClicked(
      (payload ?? {}) as {
        mainViewId?: string
        chatId?: string
        botId?: string
      }
    )
  }),
  subscribePluginEvent('pi-bot', 'bot.notification', (payload) => {
    const p = payload as
      | {
          chatId?: string
          botName?: string
          kind?: string
          title?: string
          summary?: string
        }
      | undefined
    const appState = useAppStore.getState()
    const botState = usePiBotStore.getState()
    const isViewingSameBotChat =
      appState.activeMainViewId === 'pi-bot:bots' &&
      botState.activeChatId === p?.chatId
    if (
      p &&
      (p.title || p.summary) &&
      !(isViewingSameBotChat && p.kind === 'reply')
    ) {
      appState.pushToast(
        p.summary || p.title || '',
        p.kind === 'error' ? 'error' : 'info',
        p.title || `${p.botName ?? 'Bot'} 发来提醒`
      )
    }
  })
]

const viteHot = (
  import.meta as ImportMeta & { hot?: { dispose: (cb: () => void) => void } }
).hot
if (viteHot) {
  viteHot.dispose(() => {
    for (const unsub of piBotEventUnsubs) {
      unsub()
    }
  })
}

export function createRandomClientAvatar(seed?: string): BotAvatarSpec {
  const shapes = [
    'orb',
    'squircle',
    'cloud',
    'triangle',
    'droplet',
    'capsule'
  ] as const
  const eyes = ['pill', 'slant', 'dots', 'peek', 'wide', 'happy'] as const
  const tilts = [-12, -8, -5, 0, 6, 10, 14] as const
  const palettes = [
    { primary: '#111111', secondary: '#111111', bg: 'transparent', accent: '#FFFFFF' },
    { primary: '#FF5E00', secondary: '#FF5E00', bg: 'transparent', accent: '#FFFFFF' },
    { primary: '#F59B0B', secondary: '#F59B0B', bg: 'transparent', accent: '#FFFFFF' },
    { primary: '#00B39B', secondary: '#00B39B', bg: 'transparent', accent: '#FFFFFF' },
    { primary: '#8B5CF6', secondary: '#8B5CF6', bg: 'transparent', accent: '#FFFFFF' },
    { primary: '#0B7CFF', secondary: '#0B7CFF', bg: 'transparent', accent: '#FFFFFF' },
    { primary: '#F52585', secondary: '#F52585', bg: 'transparent', accent: '#FFFFFF' },
    { primary: '#71717A', secondary: '#71717A', bg: 'transparent', accent: '#FFFFFF' },
    { primary: '#8C5A34', secondary: '#8C5A34', bg: 'transparent', accent: '#FFFFFF' }
  ]
  const pick = <T,>(arr: readonly T[]): T =>
    arr[Math.floor(Math.random() * arr.length)]
  return {
    mode: 'geometric',
    shape: pick(shapes),
    palette: { ...pick(palettes) },
    eyes: pick(eyes),
    accessory: 'none',
    tilt: pick(tilts),
    seed: seed ?? `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  }
}
