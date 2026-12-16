import { randomUUID } from 'node:crypto'
import type { Attachment, SessionUsage, ThinkingLevel } from '../../../shared/models'
import type { WorkerPluginContext } from '../../../shared/plugin-types'
import type { AppEvent } from '../../../shared/protocol'
import {
  CHIEF_BOT_ID,
  dmChatId,
  type BotHelperThreadData,
  type BotHelperToolCall,
  type BotModelRef,
  type BotNotificationPayload,
  type BotProfile,
  type BotRuntimeState,
  type BotTimelineMessage,
  type PiBotConfig
} from '../../../shared/pi-bot-types'
import type { BotMemoryManager } from './memory-manager'
import type { PiBotStorage } from './storage'

export interface BotSessionBinding {
  sessionId: string
  botId: string
  chatId: string
  isChief: boolean
  subtaskDepth: number
  subtaskCountInTurn: number
  kind: 'dm_main' | 'group_turn' | 'subtask' | 'routine' | 'proactive' | 'delegation' | 'event'
  /** Active timeline bot message ID if streaming directly into a chat */
  activeMessageId?: string
  /** Active helper thread ID if this is a side/helper session */
  helperId?: string
  /** Parent chatId for attaching helper thread cards */
  parentChatId?: string
}

interface ActiveDmStream {
  botId: string
  chatId: string
  sessionId: string
  message: Extract<BotTimelineMessage, { kind: 'bot' }>
  resolveTurn?: () => void
}

export interface ThreadRuntimeCallbacks {
  getConfig: () => PiBotConfig
  getBot: (botId: string) => BotProfile | undefined
  getChiefBot?: () => BotProfile | undefined
  updateBotInternal: (botId: string, updater: (bot: BotProfile) => BotProfile) => void
  onNotification: (payload: BotNotificationPayload) => void
  onStateChanged: () => void
}

interface PendingChiefReport {
  reporterBotId: string
  reporterBotName: string
  title: string
  content: string
  urgency: 'low' | 'normal' | 'high'
  timestamp: number
}

export class BotThreadRuntime {
  private sessionBindings = new Map<string, BotSessionBinding>()
  private runtimeStates = new Map<string, BotRuntimeState>()
  private lastActivityByBot = new Map<string, number>()
  private contextUsageByBot = new Map<string, { contextUsed: number; contextWindow: number }>()
  private activeStreams = new Map<string, ActiveDmStream>() // keyed by sessionId
  private activeHelpers = new Map<
    string,
    {
      helper: BotHelperThreadData
      chatId: string
      controller: AbortController
      attachCardToChat: boolean
      streamTargetMessage?: Extract<BotTimelineMessage, { kind: 'bot' }>
    }
  >()
  private pendingRotations = new Set<string>()
  private syncWaitingBotIds = new Set<string>()
  private pendingChiefReports: PendingChiefReport[] = []
  private chiefWakeTimestamps: number[] = []
  private idleTimer: ReturnType<typeof setInterval> | null = null

  constructor(
    private readonly storage: PiBotStorage,
    private readonly memory: BotMemoryManager,
    private readonly callbacks: ThreadRuntimeCallbacks
  ) {}

  startIdleReaper(getCtx: () => WorkerPluginContext | null): void {
    this.stopIdleReaper()
    this.idleTimer = setInterval(() => {
      const ctx = getCtx()
      if (!ctx) return
      void this.reapIdleSessions(ctx)
    }, 60_000)
  }

  stopIdleReaper(): void {
    if (this.idleTimer) {
      clearInterval(this.idleTimer)
      this.idleTimer = null
    }
  }

  async disposeAll(ctx: WorkerPluginContext | null): Promise<void> {
    this.stopIdleReaper()
    for (const entry of this.activeHelpers.values()) {
      entry.controller.abort()
    }
    this.activeHelpers.clear()
    if (ctx) {
      for (const sessionId of Array.from(this.sessionBindings.keys())) {
        await ctx.host.disposeSession(sessionId).catch(() => {})
      }
    }
    for (const stream of this.activeStreams.values()) {
      stream.resolveTurn?.()
    }
    this.sessionBindings.clear()
    this.activeStreams.clear()
    this.runtimeStates.clear()
    this.syncWaitingBotIds.clear()
    this.pendingChiefReports = []
  }

  isBotBusy(botId: string): boolean {
    for (const s of this.activeStreams.values()) {
      if (s.botId === botId) return true
    }
    return false
  }

  getBinding(sessionId: string): BotSessionBinding | undefined {
    return this.sessionBindings.get(sessionId)
  }

  getRuntimeStates(): Record<string, BotRuntimeState> {
    const out: Record<string, BotRuntimeState> = {}
    for (const [k, v] of this.runtimeStates.entries()) {
      out[k] = v
    }
    return out
  }

  getContextUsages(): Record<string, { contextUsed: number; contextWindow: number }> {
    const out: Record<string, { contextUsed: number; contextWindow: number }> = {}
    for (const [k, v] of this.contextUsageByBot.entries()) {
      out[k] = v
    }
    return out
  }

  setBotState(ctx: WorkerPluginContext | null, botId: string, state: BotRuntimeState): void {
    const prev = this.runtimeStates.get(botId) ?? 'idle'
    if (prev === state) return
    this.runtimeStates.set(botId, state)
    ctx?.emit('bot_state', { botId, state })
  }

  resolveBotCwd(ctx: WorkerPluginContext, bot: BotProfile, overrideCwd?: string): string {
    if (overrideCwd?.trim()) return overrideCwd.trim()
    if (bot.defaultWorkspaceId) {
      const ws = ctx.host.listWorkspaces().find((w) => w.id === bot.defaultWorkspaceId)
      if (ws) return ws.path
    }
    return ctx.host.listWorkspaces()[0]?.path ?? this.storage.getBotTempToolsDir(bot.id)
  }

  resolveModelLabel(
    ctx: WorkerPluginContext,
    modelRef?: BotModelRef | null
  ): string | undefined {
    const models = ctx.host.listModels()
    if (modelRef) {
      const found = models.find(
        (m) =>
          m.id === modelRef.modelId &&
          (m.providerId === modelRef.provider || m.provider === modelRef.provider)
      )
      return found ? `${found.name || found.id}` : modelRef.label || modelRef.modelId
    }
    const configuredDefault = ctx.host.getSettings().defaultModel
    const matched = configuredDefault
      ? models.find(
          (m) =>
            m.id === configuredDefault.id &&
            (m.providerId === configuredDefault.provider ||
              m.provider === configuredDefault.provider)
        )
      : undefined
    const fallback = matched ?? models.find((m) => m.isDefault) ?? models[0]
    return fallback ? fallback.name || fallback.id : undefined
  }

  // ============================================================================
  // DM Main Thread: Send Message, Live Stream, Fold / Session Rotation
  // ============================================================================

  async ensureBotMainSession(
    ctx: WorkerPluginContext,
    bot: BotProfile
  ): Promise<string> {
    this.lastActivityByBot.set(bot.id, Date.now())

    if (bot.activeSessionId) {
      try {
        await ctx.host.getSession(bot.activeSessionId)
        if (!this.sessionBindings.has(bot.activeSessionId)) {
          this.sessionBindings.set(bot.activeSessionId, {
            sessionId: bot.activeSessionId,
            botId: bot.id,
            chatId: dmChatId(bot.id),
            isChief: Boolean(bot.isChief),
            subtaskDepth: 0,
            subtaskCountInTurn: 0,
            kind: 'dm_main'
          })
        }
        return bot.activeSessionId
      } catch {
        // Session no longer exists -> recreate cleanly
      }
    }

    const customSystemPrompt = this.memory.buildSystemPrompt(bot, {
      handoffSummary: bot.handoffSummary,
      subtaskDepth: 0
    })

    const detail = await ctx.host.createSession({
      workspaceId: bot.defaultWorkspaceId ?? '',
      cwd: this.resolveBotCwd(ctx, bot),
      title: `[Bot] ${bot.name}`,
      source: 'pi-bot',
      model: bot.defaultModel
        ? { provider: bot.defaultModel.provider, id: bot.defaultModel.modelId }
        : undefined,
      thinkingLevel: bot.defaultThinkingLevel,
      customSystemPrompt
    })

    this.callbacks.updateBotInternal(bot.id, (b) => ({
      ...b,
      activeSessionId: detail.id,
      updatedAt: Date.now()
    }))

    this.sessionBindings.set(detail.id, {
      sessionId: detail.id,
      botId: bot.id,
      chatId: dmChatId(bot.id),
      isChief: Boolean(bot.isChief),
      subtaskDepth: 0,
      subtaskCountInTurn: 0,
      kind: 'dm_main'
    })

    return detail.id
  }

  async sendDmMessage(
    ctx: WorkerPluginContext,
    botId: string,
    text: string,
    attachments?: Attachment[],
    opts?: {
      senderBot?: BotProfile
      waitForCompletion?: boolean
      timeoutMs?: number
      signal?: AbortSignal
    }
  ): Promise<{
    chatId: string
    userMessage?: BotTimelineMessage
    botMessage?: BotTimelineMessage
    completed?: boolean
    timedOut?: boolean
    replyText?: string
    error?: string
  }> {
    const bot = this.callbacks.getBot(botId)
    if (!bot) throw new Error(`未找到 Bot：${botId}`)

    const chatId = dmChatId(bot.id)
    const trimmed = text.trim()
    if (!trimmed && (!attachments || attachments.length === 0)) {
      return { chatId }
    }

    // Handle /new manual Fold / Session Rotation command (user-initiated only)
    if (!opts?.senderBot && (trimmed === '/new' || trimmed.startsWith('/new '))) {
      const followText = trimmed.slice(4).trim()
      await this.rotateBotContext(ctx, bot.id, 'manual')
      if (followText) {
        return this.sendDmMessage(ctx, bot.id, followText, attachments)
      }
      return { chatId }
    }

    // Guard against concurrent DM streams on the same bot
    for (const s of this.activeStreams.values()) {
      if (s.botId === bot.id) {
        if (opts?.senderBot) {
          throw new Error(`Bot「${bot.name}」当前正在回复其他消息，请稍后再试`)
        }
        break
      }
    }

    const now = Date.now()

    // 1. Append incoming message to continuous UI timeline
    const userMsg: BotTimelineMessage = opts?.senderBot
      ? {
          id: `bd-${now}-${randomUUID().slice(0, 6)}`,
          chatId,
          kind: 'bot',
          botId: opts.senderBot.id,
          botName: opts.senderBot.name,
          content: trimmed,
          badge: 'delegation',
          createdAt: now,
          completedAt: now
        }
      : {
          id: `u-${now}-${randomUUID().slice(0, 6)}`,
          chatId,
          kind: 'user',
          content: trimmed,
          attachments: attachments?.length ? attachments : undefined,
          createdAt: now
        }
    this.storage.appendChatMessage(chatId, userMsg)
    ctx.emit('chat_message', { chatId, message: userMsg })
    this.callbacks.onStateChanged()

    // 2. Ensure live Pi Session & reset per-turn subtask counter
    const sessionId = await this.ensureBotMainSession(ctx, bot)
    const binding = this.sessionBindings.get(sessionId)
    if (binding) {
      binding.subtaskCountInTurn = 0
    }

    // 3. Sync bot's model / thinking if changed
    if (bot.defaultModel) {
      await ctx.host
        .setSessionModel(sessionId, bot.defaultModel.provider, bot.defaultModel.modelId)
        .catch(() => {})
    }
    await ctx.host
      .setSessionThinking(sessionId, bot.defaultThinkingLevel)
      .catch(() => {})

    // 4. Create streaming placeholder bot message in UI
    const botMsgId = `b-${Date.now()}-${randomUUID().slice(0, 6)}`
    const botMsg: Extract<BotTimelineMessage, { kind: 'bot' }> = {
      id: botMsgId,
      chatId,
      kind: 'bot',
      botId: bot.id,
      botName: bot.name,
      content: '',
      thinking: '',
      modelLabel: this.resolveModelLabel(ctx, bot.defaultModel),
      thinkingLevel: bot.defaultThinkingLevel,
      toolCalls: [],
      helperThreads: [],
      isStreaming: true,
      createdAt: Date.now()
    }
    if (binding) {
      binding.activeMessageId = botMsgId
    }

    let resolveTurn: (() => void) | undefined
    const turnDonePromise = opts?.waitForCompletion
      ? new Promise<void>((resolve) => {
          resolveTurn = resolve
        })
      : undefined

    this.activeStreams.set(sessionId, {
      botId: bot.id,
      chatId,
      sessionId,
      message: botMsg,
      resolveTurn
    })

    this.setBotState(ctx, bot.id, 'thinking')
    ctx.emit('chat_message', { chatId, message: botMsg })

    const promptText = opts?.senderBot
      ? opts.waitForCompletion === false
        ? `[来自主管 Bot（${opts.senderBot.name}）的异步派发任务]\n${trimmed}\n\n（提示：主管以异步方式下发了本任务，完成后请调用 \`bot_report_to_chief\` 将结论与关键产出主动汇报给主管。）`
        : `[来自主管 Bot（${opts.senderBot.name}）的私聊消息]\n${trimmed}`
      : trimmed || '请查看附件并回复。'

    if (opts?.senderBot && opts.waitForCompletion) {
      this.syncWaitingBotIds.add(bot.id)
    }

    try {
      await ctx.host.prompt({
        sessionId,
        text: promptText,
        attachments
      })
    } catch (err) {
      if (opts?.senderBot && opts.waitForCompletion) {
        this.syncWaitingBotIds.delete(bot.id)
      }
      const errMsg = err instanceof Error ? err.message : String(err)
      botMsg.isStreaming = false
      botMsg.error = errMsg
      botMsg.completedAt = Date.now()
      const failedStream = this.activeStreams.get(sessionId)
      this.activeStreams.delete(sessionId)
      failedStream?.resolveTurn?.()
      this.storage.appendChatMessage(chatId, botMsg)
      ctx.emit('chat_message_update', { chatId, message: botMsg })
      this.setBotState(ctx, bot.id, 'error')
      setTimeout(() => {
        if (this.runtimeStates.get(bot.id) === 'error') {
          this.setBotState(ctx, bot.id, 'idle')
        }
      }, 4000)
      this.callbacks.onStateChanged()
      return {
        chatId,
        userMessage: userMsg,
        botMessage: botMsg,
        completed: true,
        replyText: botMsg.content,
        error: errMsg
      }
    }

    if (opts?.waitForCompletion && turnDonePromise) {
      const timeoutMs = Math.min(300_000, Math.max(10_000, opts.timeoutMs ?? 120_000))
      let timedOut = false
      let abortedWait = false
      try {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            timedOut = true
            cleanup()
            resolve()
          }, timeoutMs)
          const onAbort = () => {
            abortedWait = true
            cleanup()
            resolve()
          }
          const cleanup = () => {
            clearTimeout(timer)
            opts.signal?.removeEventListener('abort', onAbort)
          }
          if (opts.signal) {
            if (opts.signal.aborted) {
              onAbort()
              return
            }
            opts.signal.addEventListener('abort', onAbort, { once: true })
          }
          void turnDonePromise.then(() => {
            cleanup()
            resolve()
          })
        })
      } finally {
        if (opts.senderBot) {
          this.syncWaitingBotIds.delete(bot.id)
        }
      }

      return {
        chatId,
        userMessage: userMsg,
        botMessage: botMsg,
        completed: !timedOut && !abortedWait,
        timedOut,
        replyText: botMsg.content,
        error: botMsg.error
      }
    }

    return {
      chatId,
      userMessage: userMsg,
      botMessage: botMsg,
      completed: false
    }
  }

  async abortDm(ctx: WorkerPluginContext, botId: string): Promise<void> {
    const bot = this.callbacks.getBot(botId)
    if (!bot) return

    // Abort any running helper threads belonging to this DM
    const chatId = dmChatId(botId)
    for (const [hid, entry] of this.activeHelpers.entries()) {
      if (entry.chatId === chatId) {
        entry.controller.abort()
        this.activeHelpers.delete(hid)
      }
    }

    if (bot.activeSessionId) {
      await ctx.host.abort(bot.activeSessionId).catch(() => {})
      const stream = this.activeStreams.get(bot.activeSessionId)
      if (stream) {
        stream.message.isStreaming = false
        stream.message.completedAt = Date.now()
        if (!stream.message.content.trim()) {
          stream.message.content = '（已中止回复）'
        }
        this.activeStreams.delete(bot.activeSessionId)
        stream.resolveTurn?.()
        this.storage.appendChatMessage(chatId, stream.message)
        ctx.emit('chat_message_update', { chatId, message: stream.message })
      }
    }
    this.setBotState(ctx, botId, 'idle')
    this.callbacks.onStateChanged()
  }

  async abortHelper(helperId: string): Promise<boolean> {
    const entry = this.activeHelpers.get(helperId)
    if (!entry) return false
    entry.controller.abort()
    return true
  }

  /**
   * Subordinate -> Chief proactive reporting channel.
   * Writes a report bubble directly into Chief's DM timeline, logs journals, notifies user,
   * and wakes Chief Bot cleanly (immediately if idle, queued if busy, skipped if Chief is
   * already synchronously awaiting this exact subordinate's reply).
   */
  async deliverReportToChief(
    ctx: WorkerPluginContext,
    reporterBot: BotProfile,
    input: {
      title: string
      content: string
      urgency?: 'low' | 'normal' | 'high'
      wakeChief?: boolean
    }
  ): Promise<{
    chiefId: string
    chiefChatId: string
    messageId: string
    wakeStatus: 'woken' | 'queued' | 'skipped_sync_wait' | 'skipped_rate_limit' | 'disabled'
  }> {
    const chief =
      this.callbacks.getChiefBot?.() ?? this.callbacks.getBot(CHIEF_BOT_ID)
    if (!chief) {
      throw new Error('未找到主管 Bot')
    }
    if (reporterBot.id === chief.id || reporterBot.isChief) {
      throw new Error('主管 Bot 无需向自己汇报')
    }

    const now = Date.now()
    const chiefChatId = dmChatId(chief.id)
    const title = input.title.trim() || `${reporterBot.name} 的主动汇报`
    const body = input.content.trim()
    const urgency: 'low' | 'normal' | 'high' =
      input.urgency === 'low' || input.urgency === 'high' ? input.urgency : 'normal'
    const formattedContent = `**【汇报 · ${title}】**\n\n${body}`

    const reportMsg: BotTimelineMessage = {
      id: `rpt-${now}-${randomUUID().slice(0, 6)}`,
      chatId: chiefChatId,
      kind: 'bot',
      botId: reporterBot.id,
      botName: reporterBot.name,
      content: formattedContent,
      badge: 'report',
      createdAt: now,
      completedAt: now
    }
    this.storage.appendChatMessage(chiefChatId, reportMsg)
    ctx.emit('chat_message', { chatId: chiefChatId, message: reportMsg })

    this.memory.appendJournal(
      reporterBot.id,
      'report',
      `向主管 Bot 主动汇报「${title}」：${body.replace(/\s+/g, ' ').slice(0, 140)}`
    )
    this.memory.appendJournal(
      chief.id,
      'report',
      `收到「${reporterBot.name}」主动汇报「${title}」：${body.replace(/\s+/g, ' ').slice(0, 140)}`
    )

    this.callbacks.onNotification({
      notificationId: `rpt-${randomUUID().slice(0, 8)}`,
      botId: reporterBot.id,
      botName: reporterBot.name,
      chatId: chiefChatId,
      chatType: 'dm',
      chatTitle: chief.name,
      kind: 'report',
      urgency,
      title: `${reporterBot.name} 汇报 · ${title}`,
      summary: body.replace(/\s+/g, ' ').slice(0, 550),
      forwardToFeishu: reporterBot.forwardToFeishu && chief.forwardToFeishu,
      timestamp: now
    })
    this.callbacks.onStateChanged()

    const shouldWake = input.wakeChief !== false
    if (!shouldWake) {
      return {
        chiefId: chief.id,
        chiefChatId,
        messageId: reportMsg.id,
        wakeStatus: 'disabled'
      }
    }

    // If Chief is already synchronously awaiting this exact subordinate's reply, skip duplicate wake
    if (this.syncWaitingBotIds.has(reporterBot.id)) {
      return {
        chiefId: chief.id,
        chiefChatId,
        messageId: reportMsg.id,
        wakeStatus: 'skipped_sync_wait'
      }
    }

    // Rate-limit autonomous Chief wakes (max 6 per rolling 60s) to prevent runaway ping-pong loops
    const cutoff = now - 60_000
    this.chiefWakeTimestamps = this.chiefWakeTimestamps.filter((ts) => ts >= cutoff)
    if (this.chiefWakeTimestamps.length >= 6) {
      return {
        chiefId: chief.id,
        chiefChatId,
        messageId: reportMsg.id,
        wakeStatus: 'skipped_rate_limit'
      }
    }

    const reportItem: PendingChiefReport = {
      reporterBotId: reporterBot.id,
      reporterBotName: reporterBot.name,
      title,
      content: body,
      urgency,
      timestamp: now
    }

    if (this.isBotBusy(chief.id)) {
      this.pendingChiefReports.push(reportItem)
      if (this.pendingChiefReports.length > 20) {
        this.pendingChiefReports = this.pendingChiefReports.slice(-20)
      }
      return {
        chiefId: chief.id,
        chiefChatId,
        messageId: reportMsg.id,
        wakeStatus: 'queued'
      }
    }

    this.chiefWakeTimestamps.push(now)
    void this.wakeChiefWithReports(ctx, chief, [reportItem]).catch((err) => {
      console.error('[pi-bot] wakeChiefWithReports error:', err)
    })

    return {
      chiefId: chief.id,
      chiefChatId,
      messageId: reportMsg.id,
      wakeStatus: 'woken'
    }
  }

  private async wakeChiefWithReports(
    ctx: WorkerPluginContext,
    chief: BotProfile,
    reports: PendingChiefReport[]
  ): Promise<void> {
    if (reports.length === 0) return
    if (this.isBotBusy(chief.id)) {
      this.pendingChiefReports.push(...reports)
      return
    }

    const chiefChatId = dmChatId(chief.id)
    const sessionId = await this.ensureBotMainSession(ctx, chief)
    const binding = this.sessionBindings.get(sessionId)
    if (binding) {
      binding.subtaskCountInTurn = 0
    }

    if (chief.defaultModel) {
      await ctx.host
        .setSessionModel(sessionId, chief.defaultModel.provider, chief.defaultModel.modelId)
        .catch(() => {})
    }
    await ctx.host
      .setSessionThinking(sessionId, chief.defaultThinkingLevel)
      .catch(() => {})

    const botMsgId = `b-${Date.now()}-${randomUUID().slice(0, 6)}`
    const botMsg: Extract<BotTimelineMessage, { kind: 'bot' }> = {
      id: botMsgId,
      chatId: chiefChatId,
      kind: 'bot',
      botId: chief.id,
      botName: chief.name,
      content: '',
      thinking: '',
      modelLabel: this.resolveModelLabel(ctx, chief.defaultModel),
      thinkingLevel: chief.defaultThinkingLevel,
      toolCalls: [],
      helperThreads: [],
      badge: 'report',
      isStreaming: true,
      createdAt: Date.now()
    }
    if (binding) {
      binding.activeMessageId = botMsgId
    }

    this.activeStreams.set(sessionId, {
      botId: chief.id,
      chatId: chiefChatId,
      sessionId,
      message: botMsg
    })

    this.setBotState(ctx, chief.id, 'thinking')
    ctx.emit('chat_message', { chatId: chiefChatId, message: botMsg })

    const reportBlocks = reports
      .map((r, idx) => {
        const prefix = reports.length > 1 ? `### 汇报 ${idx + 1}` : '### 汇报详情'
        return `${prefix}\n- 汇报人：${r.reporterBotName} (${r.reporterBotId})\n- 标题：${r.title}\n- 紧急度：${r.urgency}\n- 正文：\n${r.content}`
      })
      .join('\n\n')

    const wakePrompt = [
      `你刚刚收到了来自手下 Bot 的主动汇报（已展示在上方对话流中）：`,
      '',
      reportBlocks,
      '',
      '请以主管 Bot 身份向用户做简洁的汇总研判与下一步建议；如果该汇报包含需要用户立即关注的高价值进展或风险，也可按需调用 `bot_notify_user` 提醒用户。除非确有新的跟进任务，否则不要把同一事项重复派发回原汇报 Bot。'
    ].join('\n')

    try {
      await ctx.host.prompt({
        sessionId,
        text: wakePrompt
      })
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err)
      botMsg.isStreaming = false
      botMsg.error = errMsg
      botMsg.completedAt = Date.now()
      this.activeStreams.delete(sessionId)
      this.storage.appendChatMessage(chiefChatId, botMsg)
      ctx.emit('chat_message_update', { chatId: chiefChatId, message: botMsg })
      this.setBotState(ctx, chief.id, 'error')
      setTimeout(() => {
        if (this.runtimeStates.get(chief.id) === 'error') {
          this.setBotState(ctx, chief.id, 'idle')
        }
      }, 4000)
      this.callbacks.onStateChanged()
    }
  }

  /**
   * Direct proactive message posting into a DM or group chat timeline (without invoking an LLM turn).
   */
  postDirectMessage(
    ctx: WorkerPluginContext,
    senderBot: BotProfile,
    params: {
      chatId: string
      chatType: 'dm' | 'group'
      chatTitle: string
      content: string
      badge?: 'proactive' | 'routine' | 'report' | 'event'
      urgency?: 'low' | 'normal' | 'high'
      notifyUser?: boolean
      forwardToFeishu?: boolean
      notificationTitle?: string
    }
  ): BotTimelineMessage {
    const now = Date.now()
    const content = params.content.trim()
    const msg: BotTimelineMessage = {
      id: `post-${now}-${randomUUID().slice(0, 6)}`,
      chatId: params.chatId,
      kind: 'bot',
      botId: senderBot.id,
      botName: senderBot.name,
      content,
      badge: params.badge ?? 'proactive',
      createdAt: now,
      completedAt: now
    }
    this.storage.appendChatMessage(params.chatId, msg)
    ctx.emit('chat_message', { chatId: params.chatId, message: msg })

    this.memory.appendJournal(
      senderBot.id,
      params.badge === 'event' ? 'event' : 'proactive',
      `向「${params.chatTitle}」主动发言：${content.replace(/\s+/g, ' ').slice(0, 140)}`
    )

    if (params.notifyUser !== false) {
      this.callbacks.onNotification({
        notificationId: `post-${randomUUID().slice(0, 8)}`,
        botId: senderBot.id,
        botName: senderBot.name,
        chatId: params.chatId,
        chatType: params.chatType,
        chatTitle: params.chatTitle,
        kind:
          params.badge === 'event'
            ? 'event'
            : params.chatType === 'group'
              ? 'group_update'
              : 'proactive',
        urgency: params.urgency ?? 'normal',
        title:
          params.notificationTitle ||
          (params.chatType === 'group'
            ? `${senderBot.name} 在「${params.chatTitle}」发来消息`
            : `${senderBot.name} 主动发来消息`),
        summary: content.replace(/\s+/g, ' ').slice(0, 550),
        forwardToFeishu: params.forwardToFeishu ?? senderBot.forwardToFeishu,
        timestamp: now
      })
    } else {
      this.callbacks.onStateChanged()
    }

    return msg
  }

  /**
   * Fold / Session Rotation:
   * 1. Silent memory extraction from recent messages
   * 2. Concise handoff summary generation
   * 3. Dispose & delete old underlying Pi Session; next turn or immediate warm session reloads persona + memories + handoff
   * 4. Insert subtle fold divider into continuous UI chat timeline (history preserved!)
   */
  async rotateBotContext(
    ctx: WorkerPluginContext,
    botId: string,
    reason: 'manual' | 'auto_threshold'
  ): Promise<{ extractedMemoriesCount: number; handoffSummary: string }> {
    if (this.pendingRotations.has(botId)) {
      return { extractedMemoriesCount: 0, handoffSummary: '' }
    }
    const bot = this.callbacks.getBot(botId)
    if (!bot) throw new Error(`未找到 Bot：${botId}`)

    this.pendingRotations.add(botId)
    const chatId = dmChatId(botId)
    const cfg = this.callbacks.getConfig()

    try {
      const recent = this.storage.readChatMessages(chatId, 40)
      const [extractedCount, handoffSummary] = await Promise.all([
        this.memory.extractMemoriesFromMessages(ctx.host, bot, recent, cfg.routerModel),
        this.memory.generateHandoffSummary(ctx.host, bot, recent, cfg.routerModel)
      ])

      const oldSessionId = bot.activeSessionId
      if (oldSessionId) {
        const oldStream = this.activeStreams.get(oldSessionId)
        this.sessionBindings.delete(oldSessionId)
        this.activeStreams.delete(oldSessionId)
        oldStream?.resolveTurn?.()
        await ctx.host.deleteSession(oldSessionId).catch(() => {})
      }

      this.callbacks.updateBotInternal(botId, (b) => ({
        ...b,
        activeSessionId: undefined,
        handoffSummary,
        updatedAt: Date.now()
      }))
      this.contextUsageByBot.delete(botId)

      this.memory.appendJournal(
        botId,
        'rotation',
        `${reason === 'auto_threshold' ? '上下文达阈值自动轮转' : '用户手动开启新上下文'}，提炼 ${extractedCount} 条记忆并生成交接摘要。`
      )

      const divider: BotTimelineMessage = {
        id: `fold-${Date.now()}-${randomUUID().slice(0, 6)}`,
        chatId,
        kind: 'fold_divider',
        label:
          reason === 'auto_threshold'
            ? '上下文已自动折叠轮转（记忆与摘要已保留）'
            : '已开启新上下文（记忆已保留）',
        handoffSummary: handoffSummary || undefined,
        extractedMemoriesCount: extractedCount,
        createdAt: Date.now()
      }
      this.storage.appendChatMessage(chatId, divider)
      ctx.emit('chat_message', { chatId, message: divider })
      this.callbacks.onStateChanged()

      return { extractedMemoriesCount: extractedCount, handoffSummary }
    } finally {
      this.pendingRotations.delete(botId)
    }
  }

  /** Dispose underlying Pi session handle when persona/config changes so next turn picks up changes immediately */
  async invalidateBotSessionHandle(
    ctx: WorkerPluginContext,
    botId: string,
    recreateOnNextTurn = false
  ): Promise<void> {
    const bot = this.callbacks.getBot(botId)
    if (!bot?.activeSessionId) return
    const sid = bot.activeSessionId
    if (this.activeStreams.has(sid)) return

    if (recreateOnNextTurn) {
      this.sessionBindings.delete(sid)
      await ctx.host.deleteSession(sid).catch(() => {})
      this.callbacks.updateBotInternal(botId, (b) => ({
        ...b,
        activeSessionId: undefined
      }))
    } else {
      await ctx.host.disposeSession(sid).catch(() => {})
    }
  }

  // ============================================================================
  // Ephemeral Side Session Runner (Cross-Model Subtask / Routine / Muse / Delegation)
  // ============================================================================

  async runSideSession(
    ctx: WorkerPluginContext,
    params: {
      bot: BotProfile
      kind: BotHelperThreadData['kind']
      title: string
      taskPrompt: string
      parentChatId?: string
      attachCardToChat?: boolean
      model?: BotModelRef | null
      thinkingLevel?: ThinkingLevel
      cwd?: string
      readOnly?: boolean
      extraSystemContext?: string
      subtaskDepth?: number
      externalSignal?: AbortSignal
      streamTargetMessage?: Extract<BotTimelineMessage, { kind: 'bot' }>
    }
  ): Promise<{
    helper: BotHelperThreadData
    status: 'completed' | 'failed' | 'aborted'
    finalText: string
    errorMessage?: string
  }> {
    const helperId = `hlp-${Date.now()}-${randomUUID().slice(0, 6)}`
    const startedAt = Date.now()
    const targetModel = params.model ?? params.bot.defaultModel ?? undefined
    const targetThinking = params.thinkingLevel ?? params.bot.defaultThinkingLevel
    const modelLabel = this.resolveModelLabel(ctx, targetModel)
    const chatId = params.parentChatId ?? dmChatId(params.bot.id)

    const helper: BotHelperThreadData = {
      id: helperId,
      kind: params.kind,
      title: params.title,
      botId: params.bot.id,
      botName: params.bot.name,
      modelLabel,
      thinkingLevel: targetThinking,
      status: 'running',
      startedAt,
      promptPreview: params.taskPrompt.slice(0, 260),
      toolCalls: []
    }

    const controller = new AbortController()
    if (params.externalSignal) {
      if (params.externalSignal.aborted) {
        controller.abort()
      } else {
        params.externalSignal.addEventListener('abort', () => controller.abort(), {
          once: true
        })
      }
    }

    this.activeHelpers.set(helperId, {
      helper,
      chatId,
      controller,
      attachCardToChat: Boolean(params.attachCardToChat),
      streamTargetMessage: params.streamTargetMessage
    })

    const emitHelperUpdate = () => {
      if (!params.attachCardToChat) return
      ctx.emit('helper_upsert', { chatId, helper: { ...helper, toolCalls: [...helper.toolCalls] } })
    }

    if (params.attachCardToChat) {
      const cardMsg: BotTimelineMessage = {
        id: `hc-${helperId}`,
        chatId,
        kind: 'helper_card',
        helper: { ...helper },
        createdAt: startedAt
      }
      this.storage.appendChatMessage(chatId, cardMsg)
      ctx.emit('chat_message', { chatId, message: cardMsg })
    }

    const customSystemPrompt = this.memory.buildSystemPrompt(params.bot, {
      subtaskDepth: params.subtaskDepth ?? 1,
      extraContext: params.extraSystemContext
    })

    // Full read/write/edit/bash/web_search clearance for all Bot sessions (incl. routine, proactive, event)
    const sessionDetail = await ctx.host.createSession({
      workspaceId: params.bot.defaultWorkspaceId ?? '',
      cwd: this.resolveBotCwd(ctx, params.bot, params.cwd),
      title: `[Side] ${params.title}`,
      source: 'pi-bot',
      ephemeral: true,
      model: targetModel
        ? { provider: targetModel.provider, id: targetModel.modelId }
        : undefined,
      thinkingLevel: targetThinking,
      customSystemPrompt
    })

    helper.sessionId = sessionDetail.id
    this.sessionBindings.set(sessionDetail.id, {
      sessionId: sessionDetail.id,
      botId: params.bot.id,
      chatId,
      isChief: Boolean(params.bot.isChief),
      subtaskDepth: params.subtaskDepth ?? 1,
      subtaskCountInTurn: 0,
      kind: params.kind,
      helperId,
      parentChatId: chatId
    })

    const prevState = this.runtimeStates.get(params.bot.id) ?? 'idle'
    if (prevState === 'idle') {
      this.setBotState(ctx, params.bot.id, 'working')
    }

    try {
      const result = await ctx.host.runSessionPromptAndWait(
        sessionDetail.id,
        params.taskPrompt,
        controller.signal
      )

      const endedAt = Date.now()
      helper.status = result.status
      helper.endedAt = endedAt
      helper.durationMs = endedAt - startedAt
      helper.inputTokens = result.usage?.inputTokens
      helper.outputTokens = result.usage?.outputTokens
      helper.resultSummary = result.finalText
      helper.errorMessage = result.errorMessage
      if (result.model) {
        helper.modelLabel = result.model.name || result.model.id
      }
      if (result.toolCalls?.length) {
        helper.toolCalls = result.toolCalls.map((tc) => ({
          toolName: tc.toolName,
          args: tc.args,
          status: tc.status,
          resultText: tc.resultText,
          startedAt: tc.startedAt,
          endedAt: tc.endedAt
        }))
      }

      if (params.attachCardToChat) {
        const cardMsg: BotTimelineMessage = {
          id: `hc-${helperId}`,
          chatId,
          kind: 'helper_card',
          helper: { ...helper },
          createdAt: startedAt
        }
        this.storage.updateChatMessage(chatId, cardMsg)
        ctx.emit('chat_message_update', { chatId, message: cardMsg })
        emitHelperUpdate()
      }

      return {
        helper,
        status: result.status,
        finalText: result.finalText,
        errorMessage: result.errorMessage
      }
    } finally {
      this.activeHelpers.delete(helperId)
      this.sessionBindings.delete(sessionDetail.id)
      await ctx.host.deleteSession(sessionDetail.id).catch(() => {})
      if (!this.hasActiveSessionForBot(params.bot.id)) {
        this.setBotState(ctx, params.bot.id, 'idle')
      }
    }
  }

  private hasActiveSessionForBot(botId: string): boolean {
    for (const s of this.activeStreams.values()) {
      if (s.botId === botId) return true
    }
    for (const h of this.activeHelpers.values()) {
      if (h.helper.botId === botId) return true
    }
    return false
  }

  // ============================================================================
  // Worker Event Bus Consumer (streams Pi SDK session events -> Bot UI events)
  // ============================================================================

  handleAppEvent(event: AppEvent, ctx: WorkerPluginContext): void {
    if (!('sessionId' in event) || !event.sessionId) return
    const sessionId = event.sessionId
    if (!sessionId.startsWith('pibot-')) return

    const binding = this.sessionBindings.get(sessionId)
    if (!binding) return

    this.lastActivityByBot.set(binding.botId, Date.now())

    // Update running side session (either streaming directly into a group chat bubble,
    // or updating an attached helper card if explicitly requested)
    if (binding.helperId) {
      const activeHelper = this.activeHelpers.get(binding.helperId)
      if (activeHelper) {
        const targetMsg = activeHelper.streamTargetMessage
        if (targetMsg) {
          if (event.type === 'assistant.delta') {
            if (event.blockType === 'thinking') {
              targetMsg.thinking = `${targetMsg.thinking ?? ''}${event.delta}`
              this.setBotState(ctx, binding.botId, 'thinking')
            } else {
              targetMsg.content = `${targetMsg.content}${event.delta}`
              this.setBotState(ctx, binding.botId, 'working')
            }
            ctx.emit('chat_stream_delta', {
              chatId: activeHelper.chatId,
              messageId: targetMsg.id,
              blockType: event.blockType,
              delta: event.delta
            })
          } else if (event.type === 'tool.start') {
            this.setBotState(ctx, binding.botId, 'working')
            const tc: BotHelperToolCall = {
              toolName: event.toolName,
              args: event.args,
              status: 'running',
              startedAt: event.timestamp
            }
            activeHelper.helper.toolCalls.push(tc)
            targetMsg.toolCalls = [...(targetMsg.toolCalls ?? []), { ...tc }]
            ctx.emit('chat_message_update', {
              chatId: activeHelper.chatId,
              message: { ...targetMsg }
            })
          } else if (event.type === 'tool.end') {
            const hTc = [...activeHelper.helper.toolCalls]
              .reverse()
              .find((t) => t.status === 'running')
            if (hTc) {
              hTc.status = event.status
              hTc.resultText = event.resultText
              hTc.endedAt = event.timestamp
            }
            const mList = [...(targetMsg.toolCalls ?? [])]
            const mTc = [...mList].reverse().find((t) => t.status === 'running')
            if (mTc) {
              mTc.status = event.status
              mTc.resultText = event.resultText
              mTc.endedAt = event.timestamp
              targetMsg.toolCalls = mList
              ctx.emit('chat_message_update', {
                chatId: activeHelper.chatId,
                message: { ...targetMsg }
              })
            }
          } else if (event.type === 'session.error') {
            targetMsg.error = event.message
            ctx.emit('chat_message_update', {
              chatId: activeHelper.chatId,
              message: { ...targetMsg }
            })
          }
          return
        }

        if (event.type === 'tool.start') {
          activeHelper.helper.toolCalls.push({
            toolName: event.toolName,
            args: event.args,
            status: 'running',
            startedAt: event.timestamp
          })
          if (activeHelper.attachCardToChat) {
            ctx.emit('helper_upsert', {
              chatId: activeHelper.chatId,
              helper: {
                ...activeHelper.helper,
                toolCalls: [...activeHelper.helper.toolCalls]
              }
            })
          }
        } else if (event.type === 'tool.end') {
          const tc = [...activeHelper.helper.toolCalls]
            .reverse()
            .find((t) => t.status === 'running')
          if (tc) {
            tc.status = event.status
            tc.resultText = event.resultText
            tc.endedAt = event.timestamp
            if (activeHelper.attachCardToChat) {
              ctx.emit('helper_upsert', {
                chatId: activeHelper.chatId,
                helper: {
                  ...activeHelper.helper,
                  toolCalls: [...activeHelper.helper.toolCalls]
                }
              })
            }
          }
        }
      }
      return
    }

    // Main DM stream updates
    const stream = this.activeStreams.get(sessionId)
    if (!stream) {
      if (event.type === 'session.usage') {
        this.recordUsageAndCheckRotation(ctx, binding.botId, event.usage)
      }
      return
    }

    switch (event.type) {
      case 'assistant.delta': {
        if (event.blockType === 'thinking') {
          stream.message.thinking = `${stream.message.thinking ?? ''}${event.delta}`
          this.setBotState(ctx, stream.botId, 'thinking')
        } else {
          stream.message.content = `${stream.message.content}${event.delta}`
          this.setBotState(ctx, stream.botId, 'working')
        }
        ctx.emit('chat_stream_delta', {
          chatId: stream.chatId,
          messageId: stream.message.id,
          blockType: event.blockType,
          delta: event.delta
        })
        break
      }

      case 'tool.start': {
        this.setBotState(ctx, stream.botId, 'working')
        const tc: BotHelperToolCall = {
          toolName: event.toolName,
          args: event.args,
          status: 'running',
          startedAt: event.timestamp
        }
        stream.message.toolCalls = [...(stream.message.toolCalls ?? []), tc]
        ctx.emit('chat_message_update', {
          chatId: stream.chatId,
          message: { ...stream.message }
        })
        break
      }

      case 'tool.end': {
        const list = [...(stream.message.toolCalls ?? [])]
        const target = [...list].reverse().find((t) => t.status === 'running')
        if (target) {
          target.status = event.status
          target.resultText = event.resultText
          target.endedAt = event.timestamp
          stream.message.toolCalls = list
          ctx.emit('chat_message_update', {
            chatId: stream.chatId,
            message: { ...stream.message }
          })
        }
        break
      }

      case 'session.usage': {
        this.recordUsageAndCheckRotation(ctx, stream.botId, event.usage)
        break
      }

      case 'session.error': {
        stream.message.error = event.message
        ctx.emit('chat_message_update', {
          chatId: stream.chatId,
          message: { ...stream.message }
        })
        break
      }

      case 'turn.end': {
        stream.message.isStreaming = false
        stream.message.completedAt = event.timestamp
        if (!stream.message.content.trim() && stream.message.error) {
          stream.message.content = `执行出错：${stream.message.error}`
        } else if (!stream.message.content.trim() && event.reason === 'aborted') {
          stream.message.content = '（已中止回复）'
        }
        this.activeStreams.delete(sessionId)
        stream.resolveTurn?.()
        this.storage.appendChatMessage(stream.chatId, stream.message)
        ctx.emit('chat_message_update', {
          chatId: stream.chatId,
          message: { ...stream.message }
        })
        this.setBotState(ctx, stream.botId, 'idle')
        this.callbacks.onStateChanged()

        // Emit notification for unread badge + Feishu slacking forwarding
        if (event.reason !== 'aborted') {
          const bot = this.callbacks.getBot(stream.botId)
          if (bot) {
            const isErr = event.reason === 'error' || Boolean(stream.message.error)
            const summaryText = (
              stream.message.content ||
              stream.message.error ||
              '已完成回复'
            )
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 550)
            this.callbacks.onNotification({
              notificationId: `dm-${stream.message.id}`,
              botId: bot.id,
              botName: bot.name,
              chatId: stream.chatId,
              chatType: 'dm',
              chatTitle: bot.name,
              kind: isErr ? 'error' : 'reply',
              urgency: isErr ? 'high' : 'normal',
              title: isErr ? `${bot.name} 回复异常` : `${bot.name} 发来新回复`,
              summary: summaryText,
              forwardToFeishu: bot.forwardToFeishu,
              timestamp: event.timestamp
            })
          }
        }

        // Check automatic Fold / Session Rotation after turn finishes
        const usage = this.contextUsageByBot.get(stream.botId)
        const cfg = this.callbacks.getConfig()
        if (
          event.reason === 'done' &&
          usage &&
          usage.contextWindow > 0 &&
          usage.contextUsed / usage.contextWindow >= cfg.foldThresholdRatio
        ) {
          void this.rotateBotContext(ctx, stream.botId, 'auto_threshold')
        }

        // Drain queued subordinate reports if Chief Bot just became idle
        const finishedBot = this.callbacks.getBot(stream.botId)
        if (finishedBot?.isChief && this.pendingChiefReports.length > 0) {
          const queued = this.pendingChiefReports.splice(0, this.pendingChiefReports.length)
          const nowTs = Date.now()
          this.chiefWakeTimestamps = this.chiefWakeTimestamps.filter(
            (ts) => ts >= nowTs - 60_000
          )
          if (this.chiefWakeTimestamps.length < 6) {
            this.chiefWakeTimestamps.push(nowTs)
            void this.wakeChiefWithReports(ctx, finishedBot, queued).catch((err) => {
              console.error('[pi-bot] drain pendingChiefReports error:', err)
            })
          }
        }
        break
      }
    }
  }

  private recordUsageAndCheckRotation(
    ctx: WorkerPluginContext,
    botId: string,
    usage: SessionUsage
  ): void {
    this.contextUsageByBot.set(botId, {
      contextUsed: usage.contextUsed,
      contextWindow: usage.contextWindow
    })
    ctx.emit('bot_context_usage', {
      botId,
      contextUsed: usage.contextUsed,
      contextWindow: usage.contextWindow
    })
  }

  // ============================================================================
  // Idle Release & On-Demand Wake (default 5 min idle -> disposeSession handle)
  // ============================================================================

  private async reapIdleSessions(ctx: WorkerPluginContext): Promise<void> {
    const cfg = this.callbacks.getConfig()
    const idleMs = Math.max(1, cfg.idleDisposeMinutes || 5) * 60_000
    const now = Date.now()

    for (const [sessionId, binding] of Array.from(this.sessionBindings.entries())) {
      if (binding.kind !== 'dm_main') continue
      if (this.activeStreams.has(sessionId)) continue
      const lastAt = this.lastActivityByBot.get(binding.botId) ?? 0
      if (now - lastAt >= idleMs) {
        await ctx.host.disposeSession(sessionId).catch(() => {})
        this.sessionBindings.delete(sessionId)
        this.storage.cleanupExpiredTempTools(binding.botId)
      }
    }
  }
}
