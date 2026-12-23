import { create } from 'zustand'
import type { Attachment } from '@/types/models'
import {
  CHIEF_BOT_ID,
  dmChatId,
  groupChatId,
  type BotAvatarSpec,
  type BotCreateInput,
  type BotDetailPayload,
  type BotEventTrigger,
  type BotEventTriggerCreateInput,
  type BotGroup,
  type BotGroupCreateInput,
  type BotGroupUpdateInput,
  type BotHelperThreadData,
  type BotMemoryConsolidationResult,
  type BotMemoryItem,
  type BotNotificationPayload,
  type BotProfile,
  type BotRoutine,
  type BotRoutineCreateInput,
  type BotRuntimeState,
  type BotTimelineMessage,
  type BotUpdateInput,
  type GroupArtifactDetail,
  type PiBotConfig,
  type PiBotQuietHours,
  type PiBotSnapshot
} from '@shared/pi-bot-types'
import { getDesktopAPI } from '@/services/desktop-client'
import { subscribePluginEvent } from '@/plugins/event-bus'
import { useAppStore } from '@/stores/app-store'
import { isWindowFocused } from '@/utils/window-focus'
import { playNotificationSound } from '@/utils/notification-sound'

const DEFAULT_CONFIG: PiBotConfig = {
  defaultBotModel: null,
  defaultBotThinkingLevel: 'medium',
  routerModel: null,
  foldThresholdRatio: 0.75,
  idleDisposeMinutes: 5,
  autoExtractDmMemory: true,
  autoExtractGroupMemory: true,
  autoConsolidateMemory: true,
  memoryConsolidationIntervalHours: 12,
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
  },
  webhookServerEnabled: true,
  webhookServerPort: 19820
}

function parseQuietHourMinutes(raw: string): number {
  const [hStr, mStr] = raw.trim().split(':')
  const h = Math.min(23, Math.max(0, Number.parseInt(hStr ?? '0', 10) || 0))
  const m = Math.min(59, Math.max(0, Number.parseInt(mStr ?? '0', 10) || 0))
  return h * 60 + m
}

function isWithinQuietHours(
  quietHours: PiBotQuietHours | undefined,
  now = new Date()
): boolean {
  if (!quietHours?.enabled) return false
  const current = now.getHours() * 60 + now.getMinutes()
  const start = parseQuietHourMinutes(quietHours.start)
  const end = parseQuietHourMinutes(quietHours.end)
  if (start === end) return false
  if (start < end) {
    return current >= start && current < end
  }
  // Crosses midnight, e.g. 23:00 - 08:30
  return current >= start || current < end
}

/** Mirror the pi-bot worker alert gate (quiet hours + high urgency bypass). */
function shouldPlayBotNotificationSound(
  payload: Pick<BotNotificationPayload, 'kind' | 'urgency'>,
  quietHours: PiBotQuietHours | undefined
): boolean {
  if (!quietHours) return true
  const isDirectReply =
    payload.kind === 'reply' || payload.kind === 'group_update'
  const quiet = !isDirectReply && isWithinQuietHours(quietHours)
  if (!quiet) return true
  return payload.urgency === 'high' && quietHours.allowHighUrgencyBypass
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

const MOCK_BOT_IRIS: BotProfile = {
  id: 'bot-iris',
  name: '调研员 Iris',
  roleSummary: '技术情报与资料调研 · 定时追踪前沿动态与竞品评测',
  avatar: {
    mode: 'geometric',
    shape: 'orb',
    palette: {
      primary: '#4F7CFF',
      secondary: '#7CA0FF',
      bg: 'transparent',
      accent: '#FFFFFF'
    },
    eyes: 'glasses',
    accessory: 'antenna',
    tilt: 4,
    seed: 'iris-research'
  },
  defaultModel: { provider: 'DeepSeek', modelId: 'deepseek-chat', label: 'DeepSeek Chat' },
  defaultThinkingLevel: 'medium',
  allowCrossModelSubtask: false,
  allowedSubtaskModels: [],
  maxSubtasksPerTurn: 2,
  forwardToFeishu: true,
  createdAt: Date.now() - 3400_000,
  updatedAt: Date.now() - 120_000
}

const MOCK_BOT_NOVA: BotProfile = {
  id: 'bot-nova',
  name: '架构师 Nova',
  roleSummary: '系统架构与接口方案设计 · 评审边界条件与性能瓶颈',
  avatar: {
    mode: 'geometric',
    shape: 'hexagon',
    palette: {
      primary: '#8B5CF6',
      secondary: '#A78BFA',
      bg: 'transparent',
      accent: '#FFFFFF'
    },
    eyes: 'visor',
    accessory: 'sparkle',
    tilt: -4,
    seed: 'nova-arch'
  },
  defaultModel: {
    provider: 'Anthropic',
    modelId: 'claude-sonnet-4-20250514',
    label: 'Claude Sonnet 4'
  },
  defaultThinkingLevel: 'high',
  allowCrossModelSubtask: true,
  allowedSubtaskModels: [],
  maxSubtasksPerTurn: 3,
  forwardToFeishu: true,
  createdAt: Date.now() - 3200_000,
  updatedAt: Date.now() - 90_000
}

const MOCK_BOT_LEO: BotProfile = {
  id: 'bot-leo',
  name: '审校 Leo',
  roleSummary: '文档润色与发布检查 · 负责 Release Note 与交付物校验',
  avatar: {
    mode: 'geometric',
    shape: 'cat',
    palette: {
      primary: '#F59E0B',
      secondary: '#FBBF24',
      bg: 'transparent',
      accent: '#FFFFFF'
    },
    eyes: 'happy',
    accessory: 'headphones',
    tilt: 6,
    seed: 'leo-editor'
  },
  defaultModel: { provider: 'OpenAI', modelId: 'gpt-4.1', label: 'GPT-4.1' },
  defaultThinkingLevel: 'low',
  allowCrossModelSubtask: false,
  allowedSubtaskModels: [],
  maxSubtasksPerTurn: 1,
  forwardToFeishu: false,
  createdAt: Date.now() - 3000_000,
  updatedAt: Date.now() - 60_000
}

const MOCK_GROUP_ID = 'grp-demo-release'
const MOCK_GROUP_CHAT_ID = groupChatId(MOCK_GROUP_ID)

const MOCK_PREVIEW_SNAPSHOT: PiBotSnapshot = {
  config: DEFAULT_CONFIG,
  bots: [MOCK_CHIEF_BOT, MOCK_BOT_IRIS, MOCK_BOT_NOVA, MOCK_BOT_LEO],
  groups: [
    {
      id: MOCK_GROUP_ID,
      name: '新版本发布协作群',
      description: '接力协作完成版本调研、架构复核与发布说明定稿',
      sop: '调研员收集变更亮点 -> 架构师复核兼容性 -> 审校整理最终发布稿并写入共享产物区。',
      memberBotIds: [CHIEF_BOT_ID, 'bot-iris', 'bot-nova', 'bot-leo'],
      mode: 'relay',
      maxHops: 4,
      autoRoute: true,
      forwardToFeishu: true,
      createdAt: Date.now() - 2800_000,
      updatedAt: Date.now() - 45_000
    }
  ],
  routines: [
    {
      id: 'rt-demo-digest',
      botId: 'bot-iris',
      targetChatId: dmChatId('bot-iris'),
      name: '每日 AI 工程动态简报',
      kind: 'routine',
      enabled: true,
      scheduleType: 'cron',
      cronExpr: '0 9 * * *',
      prompt: '汇总过去 24 小时值得关注的 AI Agent 工程实践与开源更新',
      forwardToFeishu: true,
      lastRunAt: Date.now() - 1800_000,
      lastStatus: 'ok',
      lastSummary: '已整理 5 条 AI Agent 与本地工具链更新要点',
      createdAt: Date.now() - 7200_000,
      updatedAt: Date.now() - 1800_000
    }
  ],
  triggers: [],
  webhookServer: {
    running: false,
    port: 19820,
    baseUrl: 'http://127.0.0.1:19820',
    activeWebhooks: 0
  },
  runtimeStates: {
    [CHIEF_BOT_ID]: 'idle',
    'bot-iris': 'idle',
    'bot-nova': 'idle',
    'bot-leo': 'idle'
  },
  chatPreviews: {
    [MOCK_GROUP_CHAT_ID]: {
      chatId: MOCK_GROUP_CHAT_ID,
      lastMessageText: '已将最终发布说明写入共享产物 final.md，等待确认发布。',
      lastMessageAt: Date.now() - 45_000,
      lastSenderName: '审校 Leo',
      unreadCount: 0
    },
    [dmChatId(CHIEF_BOT_ID)]: {
      chatId: dmChatId(CHIEF_BOT_ID),
      lastMessageText: '已为你拉起调研、架构与审校 3 位成员并创建协作群，需要调整分工随时告诉我。',
      lastMessageAt: Date.now() - 240_000,
      lastSenderName: '主管 Bot',
      unreadCount: 0
    },
    [dmChatId('bot-iris')]: {
      chatId: dmChatId('bot-iris'),
      lastMessageText: '【定时简报】今日共收集 5 条值得关注的 AI Coding Agent 工程动态…',
      lastMessageAt: Date.now() - 1800_000,
      lastSenderName: '调研员 Iris',
      unreadCount: 1
    }
  },
  unreadCounts: {
    [dmChatId('bot-iris')]: 1
  },
  contextUsageByBot: {
    [CHIEF_BOT_ID]: { contextUsed: 8420, contextWindow: 200000 },
    'bot-iris': { contextUsed: 12600, contextWindow: 128000 },
    'bot-nova': { contextUsed: 18400, contextWindow: 200000 },
    'bot-leo': { contextUsed: 6150, contextWindow: 1000000 }
  },
  sharedUserProfile: ''
}

const MOCK_PREVIEW_MESSAGES: Record<string, BotTimelineMessage[]> = {
  [MOCK_GROUP_CHAT_ID]: [
    {
      id: 'm-grp-1',
      chatId: MOCK_GROUP_CHAT_ID,
      kind: 'user',
      content:
        '请大家按接力模式准备 v0.1.1 版本发布清单：先梳理核心特性，再复核自动更新与托盘退出边界，最后产出可发布的 Release Notes。',
      createdAt: Date.now() - 220_000
    },
    {
      id: 'm-grp-2',
      chatId: MOCK_GROUP_CHAT_ID,
      kind: 'bot',
      botId: 'bot-iris',
      botName: '调研员 Iris',
      modelLabel: 'DeepSeek Chat',
      thinkingLevel: 'medium',
      mentionedBotIds: ['bot-nova'],
      content:
        '已梳理本版本 4 项核心增量并写入群共享产物 `brief.md`：\n1. **系统托盘常驻**：关闭窗口隐藏至托盘，仅托盘右键退出彻底释放进程；\n2. **双端插件扩展**：新增 `pi-image-gen` 图像生成与 `pi-web-search` 多源优先级联网搜索；\n3. **自动更新通道**：接入 GitHub Releases 增量检查与重启覆盖安装。\n\n@架构师 Nova 请重点复核托盘拦截关闭与 `quitAndInstall` 的生命周期兼容性。',
      createdAt: Date.now() - 180_000,
      completedAt: Date.now() - 170_000
    },
    {
      id: 'm-grp-3',
      chatId: MOCK_GROUP_CHAT_ID,
      kind: 'bot',
      botId: 'bot-nova',
      botName: '架构师 Nova',
      modelLabel: 'Claude Sonnet 4',
      thinkingLevel: 'high',
      mentionedBotIds: ['bot-leo'],
      content:
        '架构边界复核通过 ✅：\n- 安装更新前会先执行 `runQuitCleanup()` 释放终端、Worker 与托盘句柄并置位 `cleanupDone`，确保 `before-quit` 不会拦截 NSIS 重启安装；\n- 数据存储严格隔离在 `~/.pi_desktop`（`%USERPROFILE%\\.pi_desktop`），覆盖升级不丢配置。\n\n@审校 Leo 请据此润色最终发布稿并写入 `final.md`。',
      createdAt: Date.now() - 120_000,
      completedAt: Date.now() - 105_000
    },
    {
      id: 'm-grp-4',
      chatId: MOCK_GROUP_CHAT_ID,
      kind: 'bot',
      botId: 'bot-leo',
      botName: '审校 Leo',
      modelLabel: 'GPT-4.1',
      thinkingLevel: 'low',
      content:
        '已完成 Release Notes 校对并同步写入群共享产物 `final.md`（支持直接在右上角「产物」面板查阅）。若开启了「摸鱼模式」，后续定时巡检与发布结果也会自动摘要推送至飞书。',
      createdAt: Date.now() - 55_000,
      completedAt: Date.now() - 45_000
    }
  ],
  [dmChatId(CHIEF_BOT_ID)]: [
    {
      id: 'm-dm-1',
      chatId: dmChatId(CHIEF_BOT_ID),
      kind: 'user',
      content: '帮我组建一个小型发布协作团队，负责调研、架构复核和文档审校。',
      createdAt: Date.now() - 280_000
    },
    {
      id: 'm-dm-2',
      chatId: dmChatId(CHIEF_BOT_ID),
      kind: 'bot',
      botId: CHIEF_BOT_ID,
      botName: '主管 Bot',
      modelLabel: 'Claude Sonnet 4',
      thinkingLevel: 'medium',
      content:
        '已为你拉起 **调研员 Iris**、**架构师 Nova** 与 **审校 Leo** 三位成员，并创建了接力模式的「新版本发布协作群」，同时给 Iris 配好了每日 09:00 的定时动态简报。需要调整分工随时告诉我。',
      createdAt: Date.now() - 250_000,
      completedAt: Date.now() - 240_000
    }
  ]
}

const EMPTY_SNAPSHOT: PiBotSnapshot = {
  config: DEFAULT_CONFIG,
  bots: [MOCK_CHIEF_BOT],
  groups: [],
  routines: [],
  triggers: [],
  webhookServer: {
    running: false,
    port: 19820,
    baseUrl: 'http://127.0.0.1:19820',
    activeWebhooks: 0
  },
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
  clearChatUnread: (chatId: string) => void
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
  consolidateMemories: (botId: string) => Promise<BotMemoryConsolidationResult | null>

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

  createTrigger: (input: BotEventTriggerCreateInput) => Promise<BotEventTrigger | null>
  updateTrigger: (
    triggerId: string,
    patch: Partial<BotEventTriggerCreateInput>
  ) => Promise<BotEventTrigger | null>
  deleteTrigger: (triggerId: string) => Promise<void>
  toggleTrigger: (triggerId: string, enabled: boolean) => Promise<void>
  testTriggerNow: (triggerId: string, samplePayload?: string) => Promise<void>

  updateConfig: (patch: Partial<PiBotConfig>) => Promise<void>
  applyDefaultsToAllBots: () => Promise<void>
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
      // Browser preview (no Electron bridge): seed once, then keep the locally mutated
      // snapshot so routine edits / "立即执行" results are not wiped by a re-fetch.
      if (!getDesktopAPI() && get().loaded) return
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
        set({
          snapshot: MOCK_PREVIEW_SNAPSHOT,
          activeChatId: MOCK_GROUP_CHAT_ID,
          messagesByChat: MOCK_PREVIEW_MESSAGES,
          loaded: true
        })
      }
    } catch (err) {
      console.error('[pi-bot-store] fetchSnapshot failed:', err)
      set({ loaded: true })
    }
  },

  syncSnapshot: (snapshot) => {
    const appState = useAppStore.getState()
    const activeMainViewId = appState.activeMainViewId
    let activeChatId = get().activeChatId
    const chatExists = activeChatId.startsWith('dm_')
      ? snapshot.bots.some((b) => dmChatId(b.id) === activeChatId)
      : activeChatId.startsWith('group_')
        ? snapshot.groups.some((g) => groupChatId(g.id) === activeChatId)
        : false
    if (!chatExists) {
      activeChatId = dmChatId(CHIEF_BOT_ID)
    }
    if (
      isWindowFocused() &&
      !appState.scheduledTasksOpen &&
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
        activeChatId,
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
    set({ activeChatId, snapshot, loaded: true })
  },

  clearChatUnread: (chatId) => {
    const current = get().snapshot
    if ((current.unreadCounts[chatId] ?? 0) <= 0) return
    set((s) => {
      if ((s.snapshot.unreadCounts[chatId] ?? 0) <= 0) return s
      const nextUnread = { ...s.snapshot.unreadCounts }
      delete nextUnread[chatId]
      const nextPreviews = { ...s.snapshot.chatPreviews }
      if (nextPreviews[chatId]) {
        nextPreviews[chatId] = {
          ...nextPreviews[chatId],
          unreadCount: 0
        }
      }
      return {
        snapshot: {
          ...s.snapshot,
          unreadCounts: nextUnread,
          chatPreviews: nextPreviews
        }
      }
    })
    void invokePiBot('markChatRead', { chatId }).catch(() => {})
  },

  selectChat: async (chatId) => {
    set({ activeChatId: chatId })
    useAppStore.getState().setScheduledTasksOpen(false)
    void get().loadChatMessages(chatId)
    if (chatId.startsWith('dm_')) {
      void get().loadBotDetail(chatId.slice(3))
    }
    get().clearChatUnread(chatId)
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
    if (blockType !== 'text') return
    set((s) => {
      const prev = s.messagesByChat[chatId]
      if (!prev) return s
      const idx = prev.findIndex((m) => m.id === messageId && m.kind === 'bot')
      if (idx === -1) return s
      const target = prev[idx]
      if (target.kind !== 'bot') return s
      const updated: BotTimelineMessage = {
        ...target,
        content: `${target.content}${delta}`
      }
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
    useAppStore.getState().setScheduledTasksOpen(false)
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
          attachments: attachments?.length ? attachments : undefined,
          createdAt: now
        })
        const attDesc = attachments?.length
          ? `（含 ${attachments.length} 个附件：${attachments.map((a) => a.name).join('、')}）`
          : ''
        get().appendChatMessage(chatId, {
          id: `mock-b-${now + 1}`,
          chatId,
          kind: 'bot',
          botId,
          botName: bot?.name ?? 'Bot',
          content: `（Mock 预览模式）收到你的消息${text ? `：「${text}」` : ''}${attDesc}。请在 Electron 桌面端连接模型后体验完整的隔离会话与工具调用。`,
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
          routines: s.snapshot.routines.filter((r) => r.botId !== botId),
          triggers: (s.snapshot.triggers ?? []).filter((t) => t.botId !== botId)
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

  consolidateMemories: async (botId) => {
    try {
      const res = await invokePiBot<BotMemoryConsolidationResult>('consolidateMemories', {
        botId
      })
      void get().loadBotDetail(botId)
      if (res) {
        if (res.skippedReason) {
          useAppStore.getState().pushToast(res.skippedReason, 'info')
        } else {
          const changed = res.mergedCount + res.updatedCount + res.deletedCount
          useAppStore
            .getState()
            .pushToast(
              changed > 0
                ? `记忆整理完成：合并 ${res.mergedCount} / 更新 ${res.updatedCount} / 清理 ${res.deletedCount}（共 ${res.beforeCount} → ${res.afterCount} 条）`
                : res.summary || '记忆库已整洁，无需调整',
              changed > 0 ? 'success' : 'info'
            )
        }
      }
      return res
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `记忆整理失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
      return null
    }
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
      const res = await invokePiBot('sendGroupMessage', {
        groupId,
        text,
        mentionedBotIds,
        attachments
      })
      if (res === null) {
        const chatId = groupChatId(groupId)
        const now = Date.now()
        get().appendChatMessage(chatId, {
          id: `mock-gu-${now}`,
          chatId,
          kind: 'user',
          content: text,
          attachments: attachments?.length ? attachments : undefined,
          mentionedBotIds,
          createdAt: now
        })
      }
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
    if (!getDesktopAPI()) {
      const now = Date.now()
      const created: BotRoutine = {
        id: `rtn-mock-${now}-${Math.random().toString(36).slice(2, 6)}`,
        botId: input.botId,
        targetChatId: input.targetChatId || dmChatId(input.botId),
        name: input.name.trim() || '未命名规则',
        kind: input.kind === 'proactive' ? 'proactive' : 'routine',
        enabled: input.enabled ?? true,
        scheduleType: input.scheduleType === 'cron' ? 'cron' : 'interval',
        intervalMinutes:
          input.scheduleType === 'interval'
            ? Math.max(5, Number(input.intervalMinutes ?? 120) || 120)
            : undefined,
        cronExpr:
          input.scheduleType === 'cron'
            ? input.cronExpr?.trim() || '0 9 * * *'
            : undefined,
        prompt: input.prompt.trim(),
        model: input.model ?? null,
        thinkingLevel: input.thinkingLevel ?? undefined,
        minScore: input.kind === 'proactive' ? input.minScore ?? 7 : undefined,
        cooldownMinutes:
          input.kind === 'proactive'
            ? Math.max(5, Number(input.cooldownMinutes ?? 120) || 120)
            : undefined,
        dailyCap:
          input.kind === 'proactive'
            ? Math.max(1, Number(input.dailyCap ?? 4) || 4)
            : undefined,
        forwardToFeishu: input.forwardToFeishu ?? true,
        createdAt: now,
        updatedAt: now
      }
      set((s) => ({
        snapshot: {
          ...s.snapshot,
          routines: [created, ...s.snapshot.routines]
        }
      }))
      useAppStore.getState().pushToast(`已添加规则「${created.name}」`, 'success')
      return created
    }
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
    if (!getDesktopAPI()) {
      const cur = get().snapshot.routines.find((r) => r.id === routineId)
      if (!cur) return null
      const scheduleType = patch.scheduleType ?? cur.scheduleType
      const updated: BotRoutine = {
        ...cur,
        name: patch.name !== undefined ? patch.name.trim() || cur.name : cur.name,
        kind: patch.kind ?? cur.kind,
        enabled: patch.enabled ?? cur.enabled,
        scheduleType,
        intervalMinutes:
          scheduleType === 'interval'
            ? Math.max(5, Number(patch.intervalMinutes ?? cur.intervalMinutes ?? 120) || 120)
            : undefined,
        cronExpr:
          scheduleType === 'cron'
            ? (patch.cronExpr?.trim() || cur.cronExpr || '0 9 * * *')
            : undefined,
        prompt: patch.prompt !== undefined ? patch.prompt.trim() : cur.prompt,
        targetChatId: patch.targetChatId ?? cur.targetChatId,
        model: patch.model !== undefined ? patch.model : cur.model,
        thinkingLevel:
          patch.thinkingLevel !== undefined
            ? patch.thinkingLevel ?? undefined
            : cur.thinkingLevel,
        minScore: patch.minScore !== undefined ? patch.minScore : cur.minScore,
        cooldownMinutes:
          patch.cooldownMinutes !== undefined
            ? Math.max(5, Number(patch.cooldownMinutes) || 120)
            : cur.cooldownMinutes,
        dailyCap:
          patch.dailyCap !== undefined
            ? Math.max(1, Number(patch.dailyCap) || 4)
            : cur.dailyCap,
        forwardToFeishu: patch.forwardToFeishu ?? cur.forwardToFeishu,
        updatedAt: Date.now()
      }
      set((s) => ({
        snapshot: {
          ...s.snapshot,
          routines: s.snapshot.routines.map((r) => (r.id === routineId ? updated : r))
        }
      }))
      return updated
    }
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
    if (getDesktopAPI()) {
      await invokePiBot('deleteRoutine', { routineId }).catch(() => {})
    }
    set((s) => ({
      snapshot: {
        ...s.snapshot,
        routines: s.snapshot.routines.filter((r) => r.id !== routineId)
      }
    }))
    if (routine && getDesktopAPI()) void get().loadBotDetail(routine.botId)
    useAppStore.getState().pushToast('已删除规则', 'info')
  },

  toggleRoutine: async (routineId, enabled) => {
    if (!getDesktopAPI()) {
      set((s) => ({
        snapshot: {
          ...s.snapshot,
          routines: s.snapshot.routines.map((r) =>
            r.id === routineId ? { ...r, enabled, updatedAt: Date.now() } : r
          )
        }
      }))
      return
    }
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
    if (!getDesktopAPI()) {
      const cur = get().snapshot.routines.find((r) => r.id === routineId)
      if (!cur) return
      const finishedAt = Date.now()
      const summary = `（预览）已完成「${cur.name}」执行`
      const chatId = cur.targetChatId || dmChatId(cur.botId)
      set((s) => ({
        snapshot: {
          ...s.snapshot,
          routines: s.snapshot.routines.map((r) =>
            r.id === routineId
              ? {
                  ...r,
                  lastRunAt: finishedAt,
                  lastStatus: 'ok',
                  lastSummary: summary,
                  updatedAt: finishedAt
                }
              : r
          ),
          unreadCounts: {
            ...s.snapshot.unreadCounts,
            [chatId]: (s.snapshot.unreadCounts[chatId] ?? 0) + 1
          }
        }
      }))
      useAppStore.getState().pushToast(`执行完成：${summary}`, 'success')
      return
    }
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

  createTrigger: async (input) => {
    try {
      const created = await invokePiBot<BotEventTrigger>('createTrigger', input)
      if (created) {
        set((s) => ({
          snapshot: {
            ...s.snapshot,
            triggers: (s.snapshot.triggers ?? []).some((t) => t.id === created.id)
              ? (s.snapshot.triggers ?? []).map((t) => (t.id === created.id ? created : t))
              : [created, ...(s.snapshot.triggers ?? [])]
          }
        }))
        void get().loadBotDetail(input.botId)
        void get().fetchSnapshot()
        useAppStore.getState().pushToast(`已添加事件触发器「${created.name}」`, 'success')
        return created
      }
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `创建事件触发器失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
    return null
  },

  updateTrigger: async (triggerId, patch) => {
    try {
      const updated = await invokePiBot<BotEventTrigger>('updateTrigger', {
        triggerId,
        patch
      })
      if (updated) {
        set((s) => ({
          snapshot: {
            ...s.snapshot,
            triggers: (s.snapshot.triggers ?? []).map((t) =>
              t.id === updated.id ? updated : t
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
          `更新事件触发器失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
    return null
  },

  deleteTrigger: async (triggerId) => {
    const trigger = (get().snapshot.triggers ?? []).find((t) => t.id === triggerId)
    await invokePiBot('deleteTrigger', { triggerId }).catch(() => {})
    set((s) => ({
      snapshot: {
        ...s.snapshot,
        triggers: (s.snapshot.triggers ?? []).filter((t) => t.id !== triggerId)
      }
    }))
    if (trigger) void get().loadBotDetail(trigger.botId)
    void get().fetchSnapshot()
    useAppStore.getState().pushToast('已删除事件触发器', 'info')
  },

  toggleTrigger: async (triggerId, enabled) => {
    const updated = await invokePiBot<BotEventTrigger>('toggleTrigger', {
      triggerId,
      enabled
    }).catch(() => null)
    if (updated) {
      set((s) => ({
        snapshot: {
          ...s.snapshot,
          triggers: (s.snapshot.triggers ?? []).map((t) =>
            t.id === updated.id ? updated : t
          )
        }
      }))
      void get().loadBotDetail(updated.botId)
      void get().fetchSnapshot()
    }
  },

  testTriggerNow: async (triggerId, samplePayload) => {
    useAppStore.getState().pushToast('已在后台触发测试事件…', 'info')
    try {
      const res = await invokePiBot<{ status: string; summary: string }>(
        'testTriggerNow',
        { triggerId, samplePayload }
      )
      if (res) {
        useAppStore
          .getState()
          .pushToast(
            res.status === 'skipped'
              ? `事件测试完成（静默跳过）：${res.summary}`
              : res.status === 'error'
                ? `事件测试异常：${res.summary}`
                : `事件测试完成：${res.summary}`,
            res.status === 'error' ? 'error' : 'success'
          )
      }
      void get().fetchSnapshot()
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `事件测试失败：${err instanceof Error ? err.message : String(err)}`,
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

  applyDefaultsToAllBots: async () => {
    try {
      const res = await invokePiBot<{ updatedCount: number }>(
        'applyDefaultsToAllBots'
      )
      set((s) => ({
        snapshot: {
          ...s.snapshot,
          bots: s.snapshot.bots.map((b) => ({
            ...b,
            defaultModel: null,
            defaultThinkingLevel: null
          }))
        }
      }))
      useAppStore
        .getState()
        .pushToast(
          `已将默认模型与思考强度同步到全部 ${res?.updatedCount ?? get().snapshot.bots.length} 个 Bot`,
          'success'
        )
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `同步失败：${err instanceof Error ? err.message : String(err)}`,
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
    if (p?.chatId && p?.messageId && p?.blockType === 'text' && typeof p.delta === 'string') {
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
    const p = payload as Partial<BotNotificationPayload> | undefined
    if (!p) return
    const appState = useAppStore.getState()
    const botState = usePiBotStore.getState()
    const isViewingSameBotChat =
      isWindowFocused() &&
      !appState.scheduledTasksOpen &&
      appState.activeMainViewId === 'pi-bot:bots' &&
      botState.activeChatId === p.chatId
    if (
      (p.title || p.summary) &&
      !(isViewingSameBotChat && p.kind === 'reply')
    ) {
      appState.pushToast(
        p.summary || p.title || '',
        p.kind === 'error' ? 'error' : 'info',
        p.title || `${p.botName ?? 'Bot'} 发来提醒`
      )
    }
    if (
      !isViewingSameBotChat &&
      shouldPlayBotNotificationSound(
        {
          kind: p.kind ?? 'proactive',
          urgency: p.urgency ?? 'normal'
        },
        botState.snapshot.config.quietHours
      )
    ) {
      playNotificationSound()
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
