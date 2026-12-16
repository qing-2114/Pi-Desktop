import * as lark from '@larksuiteoapi/node-sdk'
import QRCode from 'qrcode'
import type { ChatMessage, ThinkingLevel } from '../../../shared/models'
import {
  dmChatId,
  groupChatId,
  type BotTimelineMessage,
  type PiBotSnapshot
} from '../../../shared/pi-bot-types'
import type {
  PiImConfigPatch,
  PiImConnectionState,
  PiImDomain,
  PiImManualBindPayload,
  PiImPresenceMode,
  PiImPublicConfig,
  PiImQrState,
  PiImStatusSnapshot
} from '../../../shared/pi-im-types'
import type {
  AppToolDefinition,
  WorkerPlugin,
  WorkerPluginContext
} from '../../../shared/plugin-types'
import type { AppEvent } from '../../../shared/protocol'

interface StoredPiImConfig {
  appId?: string
  appSecret?: string
  domain: PiImDomain
  boundOpenId?: string
  boundChatId?: string
  pairingCode?: string
  defaultWorkspaceId: string
  defaultModel?: { provider: string; id: string }
  defaultThinkingLevel: ThinkingLevel
  presence: PiImPresenceMode
  activeSessionId?: string
  botName?: string
}

interface NotificationDigest {
  timestamp: number
  workspaceId: string
  workspaceName: string
  cwd: string
  sessionId: string
  sessionTitle: string
  status: 'done' | 'error'
  summary: string
}

interface NoticeMessageMeta {
  sessionId: string
  workspaceName: string
  sessionTitle: string
}

interface PendingFeishuTurn {
  chatId: string
  replyToMessageId?: string
  startedAt: number
}

const DEFAULT_STORED_CONFIG: StoredPiImConfig = {
  domain: 'feishu',
  defaultWorkspaceId: '',
  defaultThinkingLevel: 'medium',
  presence: 'working'
}

const MAX_NOTICE_META_ENTRIES = 300
const MAX_PENDING_NOTIFICATIONS_PER_SESSION = 30
const MAX_PROCESSED_MSG_IDS = 300
const FEISHU_TEXT_CHUNK_LIMIT = 3600

function generatePairingCode(): string {
  return String(Math.floor(100000 + Math.random() * 900000))
}

function truncateChars(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  const chars = Array.from(clean)
  if (chars.length <= maxChars) return clean
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`
}

function splitLongText(text: string, limit = FEISHU_TEXT_CHUNK_LIMIT): string[] {
  const trimmed = text.trim()
  if (!trimmed) return ['（本次执行未返回文本内容）']
  if (trimmed.length <= limit) return [trimmed]

  const chunks: string[] = []
  let rest = trimmed
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n\n', limit)
    if (cut < limit * 0.5) cut = rest.lastIndexOf('\n', limit)
    if (cut < limit * 0.5) cut = limit
    chunks.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest) chunks.push(rest)
  return chunks
}

function parseInboundFeishuText(messageType: string, rawContent: string): string | null {
  try {
    const parsed = JSON.parse(rawContent) as Record<string, unknown>
    if (messageType === 'text') {
      const text = String(parsed.text ?? '')
      return text.replace(/<at\b[^>]*>.*?<\/at>/gi, '').trim()
    }
    if (messageType === 'post') {
      const lines: string[] = []
      const title = typeof parsed.title === 'string' ? parsed.title.trim() : ''
      if (title) lines.push(title)
      const content = Array.isArray(parsed.content) ? parsed.content : []
      for (const para of content) {
        if (!Array.isArray(para)) continue
        const parts: string[] = []
        for (const node of para) {
          if (node && typeof node === 'object') {
            const rec = node as Record<string, unknown>
            if (rec.tag === 'text' && typeof rec.text === 'string') {
              parts.push(rec.text)
            } else if (rec.tag === 'a' && typeof rec.text === 'string') {
              parts.push(rec.text)
            }
          }
        }
        const line = parts.join('').trim()
        if (line) lines.push(line)
      }
      return lines.join('\n').trim()
    }
    return null
  } catch {
    return null
  }
}

function extractTurnExchange(messages: ChatMessage[], lastError?: string): {
  userPrompt: string
  assistantText: string
  toolSummary: string
} {
  let userPrompt = ''
  let assistantText = ''
  const toolNotes: string[] = []

  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (!assistantText && msg.role === 'assistant') {
      const textParts: string[] = []
      for (const blk of msg.blocks) {
        if (blk.type === 'text' && blk.content.trim()) {
          textParts.push(blk.content.trim())
        } else if (blk.type === 'error' && blk.message.trim()) {
          textParts.push(`错误：${blk.message.trim()}`)
        } else if (blk.type === 'tool_call') {
          toolNotes.push(
            `${blk.toolName}(${blk.status === 'success' ? '成功' : blk.status})`
          )
        }
      }
      assistantText = textParts.join('\n\n').trim()
    }
    if (msg.role === 'user') {
      userPrompt = msg.content.trim()
      if (assistantText || i === 0) break
    }
  }

  if (!assistantText && lastError) {
    assistantText = `执行失败：${lastError}`
  }

  return {
    userPrompt,
    assistantText,
    toolSummary: toolNotes.slice(-6).join('、')
  }
}

function formatSessionTranscriptForTool(messages: ChatMessage[], maxTurns: number): string {
  const recent = messages.slice(-Math.max(2, maxTurns * 2))
  if (recent.length === 0) return '（该会话暂无消息记录）'

  const lines: string[] = []
  let totalChars = 0
  const MAX_CHARS = 18_000

  for (const msg of recent) {
    let entry = ''
    if (msg.role === 'user') {
      entry = `[用户]\n${msg.content.trim()}`
    } else if (msg.role === 'system') {
      entry = `[系统通知] ${msg.title ? `${msg.title}：` : ''}${msg.content.trim()}`
    } else {
      const parts: string[] = []
      for (const blk of msg.blocks) {
        if (blk.type === 'text' && blk.content.trim()) {
          parts.push(blk.content.trim())
        } else if (blk.type === 'tool_call') {
          const argsPreview = JSON.stringify(blk.args).slice(0, 220)
          const resPreview = (blk.resultText || blk.partialOutput || '').slice(0, 500)
          parts.push(
            `[工具 ${blk.toolName}(${argsPreview}) -> ${blk.status}]${resPreview ? `\n${resPreview}` : ''}`
          )
        } else if (blk.type === 'error') {
          parts.push(`[错误] ${blk.message}`)
        }
      }
      entry = `[助手]\n${parts.join('\n\n')}`
    }
    if (!entry.trim()) continue
    if (totalChars + entry.length > MAX_CHARS) {
      const remain = MAX_CHARS - totalChars
      if (remain > 200) {
        lines.push(`${entry.slice(0, remain)}\n...(输出过长已截断)`)
      }
      break
    }
    totalChars += entry.length
    lines.push(entry)
  }

  return lines.join('\n\n---\n\n')
}

function buildFallbackSummary(
  title: string,
  assistantText: string,
  toolSummary: string,
  reason: 'done' | 'aborted' | 'error'
): string {
  const cleanTitle = truncateChars(title || '任务', 14)
  if (reason === 'error') {
    const errText = assistantText || '执行异常'
    return truncateChars(`${cleanTitle}失败：${errText}`, 50)
  }
  const body = assistantText || (toolSummary ? `已执行 ${toolSummary}` : '已完成')
  return truncateChars(`${cleanTitle}：${body}`, 50)
}

function formatNotificationPreamble(
  notices: NotificationDigest[],
  quotedMeta?: NoticeMessageMeta
): string | undefined {
  const sections: string[] = []

  if (notices.length > 0) {
    const rows = notices.map((n, idx) => {
      const timeStr = new Date(n.timestamp).toLocaleTimeString('zh-CN', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      })
      const statusLabel = n.status === 'error' ? '异常' : '完成'
      return `${idx + 1}. [${timeStr}] 项目「${n.workspaceName}」(workspaceId: ${n.workspaceId || 'standalone'}, cwd: ${n.cwd}) · 会话「${n.sessionTitle}」(sessionId: ${n.sessionId}) · 状态: ${statusLabel}\n   摘要：${n.summary}`
    })
    sections.push(
      `以下是自上次对话以来，本地各项目或 Pi-Bot 新增的动态通知（已同步推送至飞书；普通项目会话可调用 im_read_session_detail / im_dispatch_task；Pi-Bot 单聊或群聊（sessionId 为 dm_* 或 group_*）可调用 im_list_bots / im_read_bot_chat 读取完整记录，并用 im_send_bot_message 直接向目标 Bot 或群聊发消息）：\n${rows.join('\n')}`
    )
  }

  if (quotedMeta) {
    sections.push(
      `用户在飞书中引用了历史通知：项目「${quotedMeta.workspaceName}」· 会话「${quotedMeta.sessionTitle}」(sessionId: ${quotedMeta.sessionId})。请优先围绕该任务/项目回答或调度。`
    )
  }

  if (sections.length === 0) return undefined
  return sections.join('\n\n')
}

export function createPiImWorkerPlugin(): WorkerPlugin {
  let pluginCtx: WorkerPluginContext | null = null
  let config: StoredPiImConfig = { ...DEFAULT_STORED_CONFIG }
  let noticeMetaMap: Record<string, NoticeMessageMeta> = {}
  let pendingNotifications: Record<string, NotificationDigest[]> = {}
  let larkClient: lark.Client | null = null
  let wsClient: lark.WSClient | null = null
  let connectionState: PiImConnectionState = 'disconnected'
  let connectionError: string | undefined
  let qrState: PiImQrState = { status: 'idle' }
  let qrAbortController: AbortController | null = null
  let isActive = false

  const processedMessageIds = new Set<string>()
  const pendingFeishuTurns = new Map<string, PendingFeishuTurn>()
  const dispatchedTaskSessions = new Set<string>()
  const lastSessionErrors = new Map<string, string>()
  const seenBotNotificationIds = new Set<string>()
  const lastBotForwardAtByChat = new Map<string, number>()
  const dispatchedBotChats = new Map<string, number>()
  const DISPATCHED_BOT_CHAT_TTL_MS = 15 * 60_000

  const markBotChatDispatchedFromFeishu = (chatId: string): void => {
    dispatchedBotChats.set(chatId, Date.now())
  }

  const isRecentlyDispatchedBotChat = (chatId?: string): boolean => {
    if (!chatId) return false
    const ts = dispatchedBotChats.get(chatId)
    if (!ts) return false
    if (Date.now() - ts > DISPATCHED_BOT_CHAT_TTL_MS) {
      dispatchedBotChats.delete(chatId)
      return false
    }
    return true
  }

  const formatBotChatTranscript = (
    messages: BotTimelineMessage[],
    maxCount: number
  ): string => {
    const recent = messages.slice(-Math.max(1, maxCount))
    if (recent.length === 0) return '（该 Bot 会话暂无消息记录）'
    const lines: string[] = []
    let totalChars = 0
    const MAX_CHARS = 24_000

    for (const msg of recent) {
      const ts = new Date(msg.createdAt).toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
      })
      let entry = ''
      if (msg.kind === 'user') {
        entry = `[${ts}][用户]\n${msg.content.trim()}`
      } else if (msg.kind === 'bot') {
        entry = `[${ts}][${msg.botName}]\n${msg.content.trim()}`
      } else if (msg.kind === 'system') {
        entry = `[${ts}][系统] ${msg.content.trim()}`
      } else if (msg.kind === 'helper_card' && msg.helper.resultSummary) {
        entry = `[${ts}][${msg.helper.botName} · ${msg.helper.title}]\n${msg.helper.resultSummary.trim()}`
      }
      if (!entry.trim()) continue
      if (totalChars + entry.length > MAX_CHARS) {
        const remain = MAX_CHARS - totalChars
        if (remain > 200) {
          lines.push(`${entry.slice(0, remain)}\n...(消息过长已截断)`)
        }
        break
      }
      totalChars += entry.length
      lines.push(entry)
    }
    return lines.join('\n\n---\n\n')
  }

  const getPiBotSnapshotSafe = async (): Promise<PiBotSnapshot | null> => {
    if (!pluginCtx) return null
    try {
      return await pluginCtx.host.invokePlugin<PiBotSnapshot>('pi-bot', 'getSnapshot')
    } catch {
      return null
    }
  }

  const findBotByQuery = (
    snap: PiBotSnapshot,
    query?: string
  ): PiBotSnapshot['bots'][number] | undefined => {
    const q = String(query ?? '').trim().toLowerCase()
    if (!q) return undefined
    const clean = q.replace(/^@/, '')
    return (
      snap.bots.find((b) => b.id.toLowerCase() === clean) ??
      snap.bots.find((b) => b.name.toLowerCase() === clean) ??
      snap.bots.find(
        (b) =>
          b.name.toLowerCase().includes(clean) ||
          clean.includes(b.name.toLowerCase()) ||
          b.roleSummary.toLowerCase().includes(clean)
      )
    )
  }

  const findGroupByQuery = (
    snap: PiBotSnapshot,
    query?: string
  ): PiBotSnapshot['groups'][number] | undefined => {
    const q = String(query ?? '').trim().toLowerCase()
    if (!q) return undefined
    return (
      snap.groups.find((g) => g.id.toLowerCase() === q) ??
      snap.groups.find((g) => g.name.toLowerCase() === q) ??
      snap.groups.find(
        (g) =>
          g.name.toLowerCase().includes(q) || q.includes(g.name.toLowerCase())
      )
    )
  }

  const toPublicConfig = (): PiImPublicConfig => ({
    appId: config.appId,
    hasAppSecret: Boolean(config.appSecret),
    domain: config.domain,
    boundOpenId: config.boundOpenId,
    boundChatId: config.boundChatId,
    pairingCode: config.pairingCode,
    defaultWorkspaceId: config.defaultWorkspaceId,
    defaultModel: config.defaultModel ? { ...config.defaultModel } : undefined,
    defaultThinkingLevel: config.defaultThinkingLevel,
    presence: config.presence
  })

  const getSnapshot = (): PiImStatusSnapshot => ({
    config: toPublicConfig(),
    connectionState,
    connectionError,
    activeSessionId: config.activeSessionId,
    botName: config.botName,
    qr: { ...qrState }
  })

  const emitStatus = (): void => {
    pluginCtx?.emit('status_updated', getSnapshot())
  }

  const persistConfig = async (): Promise<void> => {
    if (!pluginCtx) return
    await pluginCtx.storage.set('config', config)
  }

  const persistNoticeMetaMap = async (): Promise<void> => {
    if (!pluginCtx) return
    const entries = Object.entries(noticeMetaMap)
    if (entries.length > MAX_NOTICE_META_ENTRIES) {
      noticeMetaMap = Object.fromEntries(entries.slice(-MAX_NOTICE_META_ENTRIES))
    }
    await pluginCtx.storage.set('noticeMetaMap', noticeMetaMap)
  }

  const persistPendingNotifications = async (): Promise<void> => {
    if (!pluginCtx) return
    await pluginCtx.storage.set('pendingNotifications', pendingNotifications)
  }

  const recordNoticeMeta = async (
    feishuMessageId: string | undefined,
    meta: NoticeMessageMeta
  ): Promise<void> => {
    if (!feishuMessageId) return
    noticeMetaMap[feishuMessageId] = meta
    await persistNoticeMetaMap()
  }

  const loadPersisted = async (ctx: WorkerPluginContext): Promise<void> => {
    const saved = await ctx.storage.get<Partial<StoredPiImConfig>>('config')
    const appSettings = ctx.host.getSettings()
    const workspaces = ctx.host.listWorkspaces()
    config = {
      ...DEFAULT_STORED_CONFIG,
      defaultWorkspaceId: workspaces[0]?.id ?? '',
      defaultThinkingLevel: appSettings.defaultThinkingLevel ?? 'medium',
      ...(saved ?? {})
    }
    if (
      config.defaultWorkspaceId &&
      !workspaces.some((w) => w.id === config.defaultWorkspaceId)
    ) {
      config.defaultWorkspaceId = workspaces[0]?.id ?? ''
    }

    const savedNoticeMeta = await ctx.storage.get<Record<string, NoticeMessageMeta>>(
      'noticeMetaMap'
    )
    noticeMetaMap =
      savedNoticeMeta && typeof savedNoticeMeta === 'object' ? { ...savedNoticeMeta } : {}

    const savedPending = await ctx.storage.get<Record<string, NotificationDigest[]>>(
      'pendingNotifications'
    )
    pendingNotifications =
      savedPending && typeof savedPending === 'object' ? { ...savedPending } : {}
  }

  const resolveDomainEnum = (domain: PiImDomain): lark.Domain =>
    domain === 'lark' ? lark.Domain.Lark : lark.Domain.Feishu

  const sendFeishuText = async (
    target: { chatId?: string; openId?: string; replyToMessageId?: string },
    text: string
  ): Promise<string | undefined> => {
    if (!larkClient) return undefined
    try {
      if (target.replyToMessageId) {
        const res = await larkClient.im.v1.message.reply({
          path: { message_id: target.replyToMessageId },
          data: {
            msg_type: 'text',
            content: JSON.stringify({ text })
          }
        })
        return res?.data?.message_id
      }

      const receiveId = target.chatId || target.openId
      if (!receiveId) return undefined
      const receiveIdType = target.chatId ? 'chat_id' : 'open_id'

      const res = await larkClient.im.v1.message.create({
        params: { receive_id_type: receiveIdType },
        data: {
          receive_id: receiveId,
          msg_type: 'text',
          content: JSON.stringify({ text })
        }
      })
      return res?.data?.message_id
    } catch (err) {
      console.error('[pi-im] Failed to send Feishu text:', err)
      return undefined
    }
  }

  const sendFeishuCard = async (
    target: { chatId?: string; openId?: string },
    card: object,
    fallbackText: string
  ): Promise<string | undefined> => {
    if (!larkClient) return undefined
    const receiveId = target.chatId || target.openId
    if (!receiveId) return undefined
    const receiveIdType = target.chatId ? 'chat_id' : 'open_id'

    try {
      const res = await larkClient.im.v1.message.create({
        params: { receive_id_type: receiveIdType },
        data: {
          receive_id: receiveId,
          msg_type: 'interactive',
          content: JSON.stringify(card)
        }
      })
      if (res?.data?.message_id) {
        return res.data.message_id
      }
    } catch (err) {
      console.warn('[pi-im] Card send failed, falling back to plain text:', err)
    }
    return sendFeishuText(target, fallbackText)
  }

  const addFeishuReaction = async (
    messageId: string,
    emojiType = 'OK'
  ): Promise<void> => {
    if (!larkClient || !messageId) return
    try {
      await larkClient.im.v1.messageReaction.create({
        path: { message_id: messageId },
        data: {
          reaction_type: { emoji_type: emojiType }
        }
      })
    } catch {
      // Optional feedback; ignore if bot lacks reaction scope
    }
  }

  const disconnectFeishu = (): void => {
    if (wsClient) {
      try {
        wsClient.close({ force: true })
      } catch {
        // ignore close errors
      }
      wsClient = null
    }
    larkClient = null
    connectionState = 'disconnected'
    connectionError = undefined
    emitStatus()
  }

  const createConfiguredFeishuSession = async (ctx: WorkerPluginContext) => {
    const workspaces = ctx.host.listWorkspaces()
    const ws = config.defaultWorkspaceId
      ? workspaces.find((w) => w.id === config.defaultWorkspaceId)
      : undefined
    const detail = await ctx.host.createSession({
      workspaceId: ws?.id ?? '',
      cwd: ws?.path,
      source: 'feishu',
      model: config.defaultModel ? { ...config.defaultModel } : undefined,
      thinkingLevel: config.defaultThinkingLevel
    })
    config.activeSessionId = detail.id
    await persistConfig()
    emitStatus()
    return detail
  }

  /**
   * Always resolves to a single active `source === 'feishu'` command-center session.
   * Only `/new` (or clicking `+` in the desktop Feishu section) creates a new one.
   */
  const ensureActiveFeishuSession = async (ctx: WorkerPluginContext) => {
    const all = ctx.host.listSessions()
    if (config.activeSessionId) {
      const existing = all.find(
        (s) => s.id === config.activeSessionId && s.source === 'feishu' && !s.archived
      )
      if (existing) {
        return ctx.host.getSession(existing.id)
      }
    }

    // Fall back to the most recent non-archived Feishu session if present
    const latestFeishu = all.find((s) => s.source === 'feishu' && !s.archived)
    if (latestFeishu) {
      config.activeSessionId = latestFeishu.id
      await persistConfig()
      emitStatus()
      return ctx.host.getSession(latestFeishu.id)
    }

    return createConfiguredFeishuSession(ctx)
  }

  const enqueueNotificationForFeishuSession = async (
    ctx: WorkerPluginContext,
    digest: NotificationDigest
  ): Promise<string> => {
    const feishuSession = await ensureActiveFeishuSession(ctx)
    const list = pendingNotifications[feishuSession.id] ?? []
    list.push(digest)
    pendingNotifications[feishuSession.id] = list.slice(
      -MAX_PENDING_NOTIFICATIONS_PER_SESSION
    )
    await persistPendingNotifications()

    // Also render a clean notice in the desktop Feishu session timeline
    ctx.host.emitSystemNotice(feishuSession.id, {
      kind: digest.status === 'error' ? 'warning' : 'info',
      title: `飞书通知 · ${digest.workspaceName}`,
      content: `${digest.summary}（来源会话：${digest.sessionTitle}）`
    })

    return feishuSession.id
  }

  const executeFeishuPrompt = async (
    ctx: WorkerPluginContext,
    sessionId: string,
    text: string,
    chatId: string,
    messageId: string,
    quotedMeta?: NoticeMessageMeta
  ): Promise<void> => {
    void addFeishuReaction(messageId, 'OK')

    let detail
    try {
      detail = await ctx.host.getSession(sessionId)
    } catch {
      detail = await createConfiguredFeishuSession(ctx)
      sessionId = detail.id
    }

    // Drain any unread task notifications accumulated for this unified Feishu session
    const queuedNotices = pendingNotifications[sessionId] ?? []
    if (queuedNotices.length > 0) {
      delete pendingNotifications[sessionId]
      await persistPendingNotifications()
    }

    const preamble = formatNotificationPreamble(queuedNotices, quotedMeta)

    pendingFeishuTurns.set(sessionId, {
      chatId,
      replyToMessageId: messageId,
      startedAt: Date.now()
    })

    try {
      const isBusy =
        detail.status === 'streaming' ||
        detail.status === 'waiting_ui' ||
        detail.status === 'compacting'
      if (isBusy) {
        const followText = preamble
          ? `<feishu_context_preamble>\n${preamble}\n</feishu_context_preamble>\n\n${text}`
          : text
        await ctx.host.followUp(sessionId, followText)
        await sendFeishuText(
          { chatId, replyToMessageId: messageId },
          '⏳ 当前飞书会话正在执行中，已将你的消息加入排队。'
        )
      } else {
        await ctx.host.prompt({
          sessionId,
          text,
          contextPreamble: preamble
        })
      }
    } catch (err) {
      pendingFeishuTurns.delete(sessionId)
      // Restore notices if prompt failed before reaching the model
      if (queuedNotices.length > 0) {
        pendingNotifications[sessionId] = [
          ...queuedNotices,
          ...(pendingNotifications[sessionId] ?? [])
        ].slice(-MAX_PENDING_NOTIFICATIONS_PER_SESSION)
        await persistPendingNotifications()
      }
      const errMsg = err instanceof Error ? err.message : String(err)
      await sendFeishuText(
        { chatId, replyToMessageId: messageId },
        `❌ 任务启动失败：${errMsg}`
      )
    }
  }

  const handleFeishuCommand = async (
    ctx: WorkerPluginContext,
    text: string,
    chatId: string,
    messageId: string
  ): Promise<boolean> => {
    const trimmed = text.trim()
    if (!trimmed.startsWith('/')) return false

    const spaceIdx = trimmed.indexOf(' ')
    const cmd = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).toLowerCase()
    const arg = spaceIdx === -1 ? '' : trimmed.slice(spaceIdx + 1).trim()

    if (cmd === '/help' || cmd === '/h') {
      await sendFeishuText(
        { chatId, replyToMessageId: messageId },
        [
          '🤖 Pi Desktop 飞书总控助手指令：',
          '/new [任务] - 开启全新飞书总控会话（可选直接执行任务）',
          '/stop - 中止当前飞书会话运行中的任务',
          '/status - 查看工作/摸鱼状态、默认配置与当前飞书会话',
          '/mode work | slack - 切换「工作 / 摸鱼」状态（也可用 /工作、/摸鱼）',
          '',
          '💡 所有交流与摸鱼任务完成通知均汇总在同一飞书会话中，可直接追问任意项目细节或让助手派发任务到指定项目。'
        ].join('\n')
      )
      return true
    }

    if (cmd === '/status') {
      const workspaces = ctx.host.listWorkspaces()
      const wsName =
        workspaces.find((w) => w.id === config.defaultWorkspaceId)?.name ?? '独立对话'
      const activeFeishu = ctx.host
        .listSessions()
        .find((s) => s.id === config.activeSessionId && s.source === 'feishu' && !s.archived)
      await sendFeishuText(
        { chatId, replyToMessageId: messageId },
        [
          `状态：${config.presence === 'slacking' ? '🐟 摸鱼（桌面任务完成将自动推送摘要）' : '💼 工作（桌面模式）'}`,
          `默认工作区：${wsName}`,
          `默认模型：${config.defaultModel ? `${config.defaultModel.provider} / ${config.defaultModel.id}` : '跟随应用默认'}`,
          `思考强度：${config.defaultThinkingLevel}`,
          `当前飞书总控会话：${activeFeishu ? `${activeFeishu.title} (${activeFeishu.status})` : '尚未创建，发消息自动新建'}`,
          `本地项目数：${workspaces.length} 个`
        ].join('\n')
      )
      return true
    }

    if (cmd === '/mode' || cmd === '/工作' || cmd === '/摸鱼') {
      let nextMode: PiImPresenceMode | null = null
      if (cmd === '/工作' || arg === 'work' || arg === 'working' || arg === '工作') {
        nextMode = 'working'
      } else if (
        cmd === '/摸鱼' ||
        arg === 'slack' ||
        arg === 'slacking' ||
        arg === 'away' ||
        arg === '摸鱼'
      ) {
        nextMode = 'slacking'
      }
      if (!nextMode) {
        await sendFeishuText(
          { chatId, replyToMessageId: messageId },
          '用法：/mode work（工作）或 /mode slack（摸鱼）'
        )
        return true
      }
      config.presence = nextMode
      await persistConfig()
      emitStatus()
      await sendFeishuText(
        { chatId, replyToMessageId: messageId },
        nextMode === 'slacking'
          ? '🐟 已切换为「摸鱼」模式：任意项目会话完成后将自动推送 50 字以内摘要到本对话。'
          : '💼 已切换为「工作」模式：暂停桌面会话完成摘要推送（通过飞书派发的任务完成后仍会汇报）。'
      )
      return true
    }

    if (cmd === '/new') {
      const detail = await createConfiguredFeishuSession(ctx)
      const workspaces = ctx.host.listWorkspaces()
      const wsName =
        workspaces.find((w) => w.id === detail.workspaceId)?.name ?? '独立对话'
      if (!arg) {
        await sendFeishuText(
          { chatId, replyToMessageId: messageId },
          `🆕 已开启新的飞书总控会话（默认工作区：${wsName} · 思考强度：${detail.thinkingLevel}），请发送你的指令。`
        )
        return true
      }
      await executeFeishuPrompt(ctx, detail.id, arg, chatId, messageId)
      return true
    }

    if (cmd === '/stop' || cmd === '/abort') {
      const activeFeishu = ctx.host
        .listSessions()
        .find((s) => s.id === config.activeSessionId && s.source === 'feishu' && !s.archived)
      if (!activeFeishu) {
        await sendFeishuText({ chatId, replyToMessageId: messageId }, '当前没有正在运行的飞书会话。')
        return true
      }
      pendingFeishuTurns.delete(activeFeishu.id)
      await ctx.host.abort(activeFeishu.id)
      await sendFeishuText({ chatId, replyToMessageId: messageId }, '🛑 已中止当前飞书会话的执行。')
      return true
    }

    return false
  }

  const handleInboundMessage = async (
    ctx: WorkerPluginContext,
    data: {
      sender?: {
        sender_id?: { open_id?: string; user_id?: string; union_id?: string }
        sender_type?: string
      }
      message?: {
        message_id?: string
        parent_id?: string
        root_id?: string
        chat_id?: string
        chat_type?: string
        message_type?: string
        content?: string
      }
    }
  ): Promise<void> => {
    const msg = data.message
    const senderOpenId = data.sender?.sender_id?.open_id
    if (!msg?.message_id || !msg.chat_id) return
    if (data.sender?.sender_type === 'app') return

    // Deduplicate event redeliveries
    if (processedMessageIds.has(msg.message_id)) return
    processedMessageIds.add(msg.message_id)
    if (processedMessageIds.size > MAX_PROCESSED_MSG_IDS) {
      const first = processedMessageIds.values().next().value
      if (first) processedMessageIds.delete(first)
    }

    const text = parseInboundFeishuText(msg.message_type ?? 'text', msg.content ?? '{}')
    if (text === null) {
      await sendFeishuText(
        { chatId: msg.chat_id, replyToMessageId: msg.message_id },
        '当前暂仅支持文本与富文本消息，请直接发送文字指令。'
      )
      return
    }
    if (!text) return

    // 1. Pairing / identity verification
    if (!config.boundOpenId) {
      if (config.pairingCode) {
        const cleaned = text.replace(/^\/bind\s+/i, '').trim()
        if (cleaned !== config.pairingCode) {
          await sendFeishuText(
            { chatId: msg.chat_id, replyToMessageId: msg.message_id },
            '🔐 尚未完成身份绑定，请发送 Pi Desktop「pi-im 插件设置」中显示的 6 位配对码。'
          )
          return
        }
        config.boundOpenId = senderOpenId
        config.boundChatId = msg.chat_type === 'p2p' ? msg.chat_id : config.boundChatId
        config.pairingCode = undefined
        await persistConfig()
        emitStatus()
        await sendFeishuText(
          { chatId: msg.chat_id, replyToMessageId: msg.message_id },
          '✅ 飞书账号绑定成功！直接发送消息即可在 Pi Desktop 中执行或派发任务，发送 /help 查看可用指令。'
        )
        return
      } else if (senderOpenId) {
        config.boundOpenId = senderOpenId
        config.boundChatId = msg.chat_type === 'p2p' ? msg.chat_id : config.boundChatId
        await persistConfig()
        emitStatus()
      }
    } else if (senderOpenId && senderOpenId !== config.boundOpenId) {
      await sendFeishuText(
        { chatId: msg.chat_id, replyToMessageId: msg.message_id },
        '⛔ 该机器人已绑定其他 Pi Desktop 拥有者，无权操作。'
      )
      return
    }

    if (msg.chat_type === 'p2p' && config.boundChatId !== msg.chat_id) {
      config.boundChatId = msg.chat_id
      await persistConfig()
      emitStatus()
    }

    // 2. Slash commands
    if (await handleFeishuCommand(ctx, text, msg.chat_id, msg.message_id)) {
      return
    }

    // 3. Always stay inside the single unified Feishu Command Center session!
    // If user quoted a specific notification card, pass its metadata as a context hint without leaving the session.
    const quotedMeta =
      (msg.parent_id ? noticeMetaMap[msg.parent_id] : undefined) ??
      (msg.root_id ? noticeMetaMap[msg.root_id] : undefined)

    const feishuSession = await ensureActiveFeishuSession(ctx)
    await executeFeishuPrompt(
      ctx,
      feishuSession.id,
      text,
      msg.chat_id,
      msg.message_id,
      quotedMeta
    )
  }

  const connectFeishu = async (ctx: WorkerPluginContext): Promise<void> => {
    if (!config.appId || !config.appSecret) {
      disconnectFeishu()
      return
    }

    if (wsClient) {
      try {
        wsClient.close({ force: true })
      } catch {
        // ignore
      }
      wsClient = null
    }

    const domainEnum = resolveDomainEnum(config.domain)
    larkClient = new lark.Client({
      appId: config.appId,
      appSecret: config.appSecret,
      domain: domainEnum,
      loggerLevel: lark.LoggerLevel.warn
    })

    connectionState = 'connecting'
    connectionError = undefined
    emitStatus()

    const dispatcher = new lark.EventDispatcher({
      loggerLevel: lark.LoggerLevel.warn
    }).register({
      'im.message.receive_v1': async (data) => {
        try {
          await handleInboundMessage(ctx, data as Parameters<typeof handleInboundMessage>[1])
        } catch (err) {
          console.error('[pi-im] Error handling im.message.receive_v1:', err)
        }
      }
    })

    const nextWs = new lark.WSClient({
      appId: config.appId,
      appSecret: config.appSecret,
      domain: domainEnum,
      autoReconnect: true,
      loggerLevel: lark.LoggerLevel.warn,
      onReady: () => {
        if (wsClient !== nextWs) return
        connectionState = 'connected'
        connectionError = undefined
        emitStatus()
      },
      onReconnecting: () => {
        if (wsClient !== nextWs) return
        connectionState = 'reconnecting'
        emitStatus()
      },
      onReconnected: () => {
        if (wsClient !== nextWs) return
        connectionState = 'connected'
        connectionError = undefined
        emitStatus()
      },
      onError: (err) => {
        if (wsClient !== nextWs) return
        connectionState = 'error'
        connectionError = err instanceof Error ? err.message : String(err)
        emitStatus()
      }
    })

    wsClient = nextWs
    try {
      await nextWs.start({ eventDispatcher: dispatcher })
    } catch (err) {
      if (wsClient === nextWs) {
        connectionState = 'error'
        connectionError = err instanceof Error ? err.message : String(err)
        emitStatus()
      }
    }
  }

  const generateSlackingSummary = async (
    ctx: WorkerPluginContext,
    params: {
      workspaceName: string
      sessionTitle: string
      userPrompt: string
      assistantText: string
      toolSummary: string
      reason: 'done' | 'aborted' | 'error'
    }
  ): Promise<string> => {
    const fallback = buildFallbackSummary(
      params.sessionTitle,
      params.assistantText,
      params.toolSummary,
      params.reason
    )

    try {
      const resultSnippet = truncateChars(
        params.assistantText || params.toolSummary || '任务已结束',
        1200
      )
      const promptSnippet = truncateChars(params.userPrompt || params.sessionTitle, 400)

      const raw = await ctx.host.completeText({
        providerId: config.defaultModel?.provider,
        modelId: config.defaultModel?.id,
        thinkingLevel: config.defaultThinkingLevel,
        systemPrompt:
          '你是任务结果摘要助手。请根据给定的任务与结果，用一句简洁自然的中文总结「什么任务 + 返回了什么结果」。硬性要求：1）必须严格控制在 50 个字以内；2）纯文本单行输出，不要使用 Markdown、换行、引号或前缀说明。',
        prompt: [
          `工作区：${params.workspaceName}`,
          `会话标题：${params.sessionTitle}`,
          `状态：${params.reason === 'error' ? '执行出错' : '执行完成'}`,
          `用户任务：${promptSnippet}`,
          `执行结果：${resultSnippet}`
        ].join('\n'),
        maxTokens: 160,
        timeoutMs: 25_000
      })

      const cleaned = raw
        .replace(/^["'「『【\s]+|["'」』】\s]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim()
      if (!cleaned) return fallback
      return truncateChars(cleaned, 50)
    } catch (err) {
      console.warn('[pi-im] Summary generation failed, using fallback:', err)
      return fallback
    }
  }

  const handleTurnCompleted = async (
    ctx: WorkerPluginContext,
    sessionId: string,
    reason: 'done' | 'aborted' | 'error'
  ): Promise<void> => {
    if (sessionId.startsWith('pibot-')) return

    const pendingTurn = pendingFeishuTurns.get(sessionId)
    if (pendingTurn) {
      pendingFeishuTurns.delete(sessionId)
    }

    const wasDispatchedFromFeishu = dispatchedTaskSessions.delete(sessionId)

    const lastError = lastSessionErrors.get(sessionId)
    lastSessionErrors.delete(sessionId)

    if (reason === 'aborted') return

    // Skip ephemeral side-inquiry sessions (not listed in persisted sessions)
    const persisted = ctx.host.listSessions().find((s) => s.id === sessionId)
    if (!persisted) return

    let detail
    try {
      detail = await ctx.host.getSession(sessionId)
    } catch {
      return
    }

    if (detail.source === 'pi-bot') return

    const { userPrompt, assistantText, toolSummary } = extractTurnExchange(
      detail.messages,
      lastError
    )

    // Case 1: Turn was directly inside the unified Feishu conversation -> send full reply back
    if (pendingTurn) {
      const fullReply =
        assistantText ||
        (toolSummary
          ? `✅ 已完成执行（工具：${toolSummary}）。`
          : '✅ 本轮任务已执行完成。')
      const chunks = splitLongText(fullReply)
      for (let i = 0; i < chunks.length; i++) {
        await sendFeishuText(
          {
            chatId: pendingTurn.chatId,
            replyToMessageId: i === 0 ? pendingTurn.replyToMessageId : undefined
          },
          chunks[i]
        )
      }
      return
    }

    // Do not self-notify when the active Feishu Command Center session itself finishes a desktop-triggered turn
    if (detail.source === 'feishu' && detail.id === config.activeSessionId) {
      return
    }

    // Case 2: Desktop project session (or Feishu-dispatched background task) finished
    // Notify if in 摸鱼 mode OR if this task was explicitly dispatched from Feishu via im_dispatch_task
    const shouldPushNotification =
      config.presence === 'slacking' || wasDispatchedFromFeishu
    if (!shouldPushNotification) return
    if (!larkClient || (!config.boundChatId && !config.boundOpenId)) return

    const workspaces = ctx.host.listWorkspaces()
    const workspaceName =
      workspaces.find((w) => w.id === detail.workspaceId)?.name ?? '独立对话'

    const summary = await generateSlackingSummary(ctx, {
      workspaceName,
      sessionTitle: detail.title,
      userPrompt,
      assistantText,
      toolSummary,
      reason
    })

    const digest: NotificationDigest = {
      timestamp: Date.now(),
      workspaceId: detail.workspaceId,
      workspaceName,
      cwd: detail.cwd,
      sessionId: detail.id,
      sessionTitle: detail.title,
      status: reason === 'error' ? 'error' : 'done',
      summary
    }

    // Inject notification context into the single unified Feishu Command Center session
    await enqueueNotificationForFeishuSession(ctx, digest)

    const statusIcon = reason === 'error' ? '⚠️' : wasDispatchedFromFeishu ? '✅' : '🐟'
    const headerTitle =
      reason === 'error'
        ? `${statusIcon} 任务异常 · ${workspaceName}`
        : `${statusIcon} 任务完成 · ${workspaceName}`

    const card = {
      config: { wide_screen_mode: true },
      header: {
        title: { tag: 'plain_text', content: headerTitle },
        template: reason === 'error' ? 'red' : 'blue'
      },
      elements: [
        {
          tag: 'div',
          text: {
            tag: 'lark_md',
            content: `**${summary}**`
          }
        },
        {
          tag: 'note',
          elements: [
            {
              tag: 'plain_text',
              content: `会话：${detail.title} · 已同步至飞书总控上下文，可直接追问或派发任务（/new 开新会话）`
            }
          ]
        }
      ]
    }

    const fallbackText = `${headerTitle}\n${summary}\n（会话：${detail.title} · 已同步至飞书总控上下文，可直接追问或派发任务）`
    const sentMsgId = await sendFeishuCard(
      { chatId: config.boundChatId, openId: config.boundOpenId },
      card,
      fallbackText
    )

    await recordNoticeMeta(sentMsgId, {
      sessionId: detail.id,
      workspaceName,
      sessionTitle: detail.title
    })
  }

  // ============================================================================
  // Command Center Tools (only attached to source === 'feishu' sessions)
  // ============================================================================

  const feishuTools: AppToolDefinition[] = [
    {
      name: 'im_list_projects_and_sessions',
      label: '查看本地项目与会话状态',
      description:
        '列出 Pi Desktop 中所有已添加的本地项目（workspace）及各项目最近的会话列表与运行状态，便于跟踪进度和定位要查询或派发的目标。',
      scope: 'feishu',
      parameters: {
        type: 'object',
        properties: {
          limitPerWorkspace: {
            type: 'integer',
            description: '每个项目最多返回的近期会话数量，默认 5'
          }
        }
      },
      async execute(args) {
        if (!pluginCtx) {
          return { content: 'pi-im 插件尚未初始化', isError: true }
        }
        const limit = Math.min(20, Math.max(1, Number(args.limitPerWorkspace ?? 5) || 5))
        const workspaces = pluginCtx.host.listWorkspaces()
        const allSessions = pluginCtx.host.listSessions().filter((s) => !s.archived)
        const wsMap = new Map(workspaces.map((w) => [w.id, w]))

        const projects = workspaces.map((ws) => ({
          workspaceId: ws.id,
          name: ws.name,
          path: ws.path,
          sessions: allSessions
            .filter((s) => s.source !== 'feishu' && s.workspaceId === ws.id)
            .slice(0, limit)
            .map((s) => ({
              sessionId: s.id,
              title: s.title,
              status: s.status,
              messageCount: s.messageCount,
              updatedAt: new Date(s.updatedAt).toLocaleString('zh-CN')
            }))
        }))

        const standaloneSessions = allSessions
          .filter((s) => s.source !== 'feishu' && (!s.workspaceId || !wsMap.has(s.workspaceId)))
          .slice(0, limit)
          .map((s) => ({
            sessionId: s.id,
            title: s.title,
            status: s.status,
            messageCount: s.messageCount,
            updatedAt: new Date(s.updatedAt).toLocaleString('zh-CN')
          }))

        return {
          content: JSON.stringify({ projects, standaloneSessions }, null, 2),
          details: { projectCount: projects.length }
        }
      }
    },
    {
      name: 'im_read_session_detail',
      label: '查阅项目会话详情',
      description:
        '按需读取指定历史会话的近期对话记录、工具执行结果和错误信息。当用户追问某个已完成任务的具体细节（修改了什么文件、详细报错等）时调用。',
      scope: 'feishu',
      parameters: {
        type: 'object',
        properties: {
          sessionId: {
            type: 'string',
            description: '要读取的目标会话 ID（可从通知上下文或 im_list_projects_and_sessions 获取）'
          },
          maxTurns: {
            type: 'integer',
            description: '最多读取最近多少轮对话，默认 6（范围 1-20）'
          }
        },
        required: ['sessionId']
      },
      async execute(args) {
        if (!pluginCtx) {
          return { content: 'pi-im 插件尚未初始化', isError: true }
        }
        const sessionId = String(args.sessionId ?? '').trim()
        if (!sessionId) {
          return { content: '缺少 sessionId 参数', isError: true }
        }
        const maxTurns = Math.min(20, Math.max(1, Number(args.maxTurns ?? 6) || 6))
        try {
          // Seamlessly support reading Pi-Bot chatIds (dm_* / group_*) too
          if (sessionId.startsWith('dm_') || sessionId.startsWith('group_')) {
            const msgs = await pluginCtx.host.invokePlugin<BotTimelineMessage[]>(
              'pi-bot',
              'getChatMessages',
              { chatId: sessionId, limit: Math.min(50, maxTurns * 3) }
            )
            const snap = await getPiBotSnapshotSafe()
            const chatTitle = sessionId.startsWith('group_')
              ? (snap?.groups.find((g) => g.id === sessionId.slice(6))?.name ?? sessionId)
              : (snap?.bots.find((b) => b.id === sessionId.slice(3))?.name ?? sessionId)
            return {
              content: [
                `Pi-Bot ${sessionId.startsWith('group_') ? '群聊' : '单聊'}：${chatTitle} (chatId: ${sessionId})`,
                '',
                formatBotChatTranscript(msgs ?? [], maxTurns * 3)
              ].join('\n'),
              details: { chatId: sessionId, count: msgs?.length ?? 0 }
            }
          }

          const detail = await pluginCtx.host.getSession(sessionId)
          const ws = pluginCtx.host
            .listWorkspaces()
            .find((w) => w.id === detail.workspaceId)
          const transcript = formatSessionTranscriptForTool(detail.messages, maxTurns)
          return {
            content: [
              `项目：${ws?.name ?? '独立对话'} (${detail.cwd})`,
              `会话：${detail.title} (sessionId: ${detail.id})`,
              `状态：${detail.status}`,
              '',
              transcript
            ].join('\n'),
            details: { sessionId: detail.id, title: detail.title, status: detail.status }
          }
        } catch (err) {
          return {
            content: `读取会话失败：${err instanceof Error ? err.message : String(err)}`,
            isError: true
          }
        }
      }
    },
    {
      name: 'im_dispatch_task',
      label: '向项目会话派发任务',
      description:
        '将任务派发给指定项目的真实会话在后台执行。传 sessionId 时会在原会话中继续执行（保留原上下文）；不传 sessionId 而传 workspaceId 或 workspaceName 时，会在目标项目下新建一个独立会话执行。派发后立即返回，任务完成后会自动向飞书推送 ≤50 字摘要并同步到本总控会话。',
      scope: 'feishu',
      parameters: {
        type: 'object',
        properties: {
          prompt: {
            type: 'string',
            description: '需要派发执行的明确任务指令'
          },
          sessionId: {
            type: 'string',
            description: '可选：目标已有会话 ID（用于在原任务上下文中继续追问或追加工作）'
          },
          workspaceId: {
            type: 'string',
            description: '可选：目标项目 workspaceId（不传 sessionId 时在此项目新建任务会话）'
          },
          workspaceName: {
            type: 'string',
            description: '可选：目标项目名称（不传 sessionId 和 workspaceId 时按名称匹配项目）'
          }
        },
        required: ['prompt']
      },
      async execute(args, toolCtx) {
        if (!pluginCtx) {
          return { content: 'pi-im 插件尚未初始化', isError: true }
        }
        const prompt = String(args.prompt ?? '').trim()
        if (!prompt) {
          return { content: '缺少 prompt 任务指令', isError: true }
        }

        const workspaces = pluginCtx.host.listWorkspaces()
        const targetSessionId = String(args.sessionId ?? '').trim()

        try {
          if (targetSessionId) {
            if (targetSessionId === toolCtx.sessionId) {
              return {
                content: '不能将任务派发给当前飞书总控会话自身，请直接回答或指定具体的项目会话。',
                isError: true
              }
            }
            // Seamlessly support dispatching to Pi-Bot chatIds (dm_* / group_*)
            if (targetSessionId.startsWith('dm_')) {
              const botId = targetSessionId.slice(3)
              markBotChatDispatchedFromFeishu(targetSessionId)
              await pluginCtx.host.invokePlugin('pi-bot', 'sendDm', {
                botId,
                text: prompt
              })
              return {
                content: JSON.stringify(
                  { ok: true, mode: 'pi_bot_dm', chatId: targetSessionId, botId },
                  null,
                  2
                ),
                details: { chatId: targetSessionId, botId }
              }
            }
            if (targetSessionId.startsWith('group_')) {
              const groupId = targetSessionId.slice(6)
              markBotChatDispatchedFromFeishu(targetSessionId)
              await pluginCtx.host.invokePlugin('pi-bot', 'sendGroupMessage', {
                groupId,
                text: prompt
              })
              return {
                content: JSON.stringify(
                  { ok: true, mode: 'pi_bot_group', chatId: targetSessionId, groupId },
                  null,
                  2
                ),
                details: { chatId: targetSessionId, groupId }
              }
            }
            const existing = await pluginCtx.host.getSession(targetSessionId)
            const wsName =
              workspaces.find((w) => w.id === existing.workspaceId)?.name ?? '独立对话'
            dispatchedTaskSessions.add(existing.id)

            const isBusy =
              existing.status === 'streaming' ||
              existing.status === 'waiting_ui' ||
              existing.status === 'compacting'
            if (isBusy) {
              await pluginCtx.host.followUp(existing.id, prompt)
            } else {
              await pluginCtx.host.prompt({ sessionId: existing.id, text: prompt })
            }

            return {
              content: JSON.stringify(
                {
                  ok: true,
                  mode: 'existing_session',
                  queued: isBusy,
                  workspaceName: wsName,
                  sessionId: existing.id,
                  sessionTitle: existing.title
                },
                null,
                2
              ),
              details: { sessionId: existing.id, workspaceName: wsName }
            }
          }

          // Resolve target workspace for a brand-new project task session
          const wsIdArg = String(args.workspaceId ?? '').trim()
          const wsNameArg = String(args.workspaceName ?? '').trim().toLowerCase()
          let targetWs = wsIdArg
            ? workspaces.find((w) => w.id === wsIdArg)
            : undefined
          if (!targetWs && wsNameArg) {
            targetWs =
              workspaces.find((w) => w.name.toLowerCase() === wsNameArg) ??
              workspaces.find(
                (w) =>
                  w.name.toLowerCase().includes(wsNameArg) ||
                  w.path.toLowerCase().includes(wsNameArg)
              )
          }
          if (!targetWs && config.defaultWorkspaceId) {
            targetWs = workspaces.find((w) => w.id === config.defaultWorkspaceId)
          }

          const created = await pluginCtx.host.createSession({
            workspaceId: targetWs?.id ?? '',
            cwd: targetWs?.path,
            source: 'desktop',
            notifyCreated: true,
            model: config.defaultModel ? { ...config.defaultModel } : undefined,
            thinkingLevel: config.defaultThinkingLevel
          })

          dispatchedTaskSessions.add(created.id)
          await pluginCtx.host.prompt({ sessionId: created.id, text: prompt })

          return {
            content: JSON.stringify(
              {
                ok: true,
                mode: 'new_session',
                workspaceId: created.workspaceId,
                workspaceName: targetWs?.name ?? '独立对话',
                cwd: created.cwd,
                sessionId: created.id,
                sessionTitle: created.title
              },
              null,
              2
            ),
            details: { sessionId: created.id, workspaceName: targetWs?.name ?? '独立对话' }
          }
        } catch (err) {
          return {
            content: `派发任务失败：${err instanceof Error ? err.message : String(err)}`,
            isError: true
          }
        }
      }
    },
    {
      name: 'im_list_bots',
      label: '列出 Pi-Bot 团队与群聊',
      description:
        '列出 Pi-Bot 中所有已创建的 Bot 成员（ID、名称、职责、单聊 chatId、当前状态）与群聊（ID、群名、群聊 chatId、成员列表、最新消息预览）。当用户提到某个 Bot 或群聊时先调用本工具确认准确 ID 与名称。',
      scope: 'feishu',
      parameters: {
        type: 'object',
        properties: {}
      },
      async execute() {
        const snap = await getPiBotSnapshotSafe()
        if (!snap) {
          return { content: '当前无法访问 Pi-Bot 插件（可能未启用）。', isError: true }
        }
        const botsMap = new Map(snap.bots.map((b) => [b.id, b]))
        const bots = snap.bots.map((b) => {
          const cid = dmChatId(b.id)
          return {
            botId: b.id,
            name: b.name,
            isChief: Boolean(b.isChief),
            roleSummary: b.roleSummary,
            chatId: cid,
            state: snap.runtimeStates[b.id] ?? 'idle',
            lastMessagePreview: snap.chatPreviews[cid]?.lastMessageText ?? ''
          }
        })
        const groups = snap.groups.map((g) => {
          const cid = groupChatId(g.id)
          return {
            groupId: g.id,
            name: g.name,
            description: g.description ?? '',
            chatId: cid,
            maxHops: g.maxHops,
            members: g.memberBotIds
              .map((id) => botsMap.get(id))
              .filter(Boolean)
              .map((m) => ({ botId: m!.id, name: m!.name, roleSummary: m!.roleSummary })),
            lastMessagePreview: snap.chatPreviews[cid]?.lastMessageText ?? ''
          }
        })
        return {
          content: JSON.stringify({ bots, groups }, null, 2),
          details: { botCount: bots.length, groupCount: groups.length }
        }
      }
    },
    {
      name: 'im_read_bot_chat',
      label: '读取 Pi-Bot 完整聊天记录',
      description:
        '读取指定 Pi-Bot 单聊或群聊的完整近期聊天记录（包含完整文章、原稿、Bot 之间的 @ 讨论与反馈，不会被截断成简短摘要）。支持传 chatId（dm_* 或 group_*）、groupId/groupName 或 botId/botName。',
      scope: 'feishu',
      parameters: {
        type: 'object',
        properties: {
          chatId: {
            type: 'string',
            description: '可选：目标聊天 ID（如 group_grp-xxx 或 dm_chief）'
          },
          groupId: {
            type: 'string',
            description: '可选：目标群聊 ID'
          },
          groupName: {
            type: 'string',
            description: '可选：目标群聊名称（如「公众号」）'
          },
          botId: {
            type: 'string',
            description: '可选：目标 Bot ID'
          },
          botName: {
            type: 'string',
            description: '可选：目标 Bot 名称（如「总管Bot」「公众号写作助手」）'
          },
          limit: {
            type: 'integer',
            description: '最多读取最近多少条消息，默认 20（范围 1-50）'
          }
        }
      },
      async execute(args) {
        if (!pluginCtx) return { content: 'pi-im 插件尚未初始化', isError: true }
        const snap = await getPiBotSnapshotSafe()
        if (!snap) return { content: '无法访问 Pi-Bot 插件', isError: true }

        let targetChatId = String(args.chatId ?? '').trim()
        let title = targetChatId
        if (!targetChatId) {
          const group =
            findGroupByQuery(snap, args.groupId ? String(args.groupId) : undefined) ??
            findGroupByQuery(snap, args.groupName ? String(args.groupName) : undefined)
          if (group) {
            targetChatId = groupChatId(group.id)
            title = `群聊「${group.name}」`
          } else {
            const bot =
              findBotByQuery(snap, args.botId ? String(args.botId) : undefined) ??
              findBotByQuery(snap, args.botName ? String(args.botName) : undefined)
            if (bot) {
              targetChatId = dmChatId(bot.id)
              title = `单聊「${bot.name}」`
            }
          }
        } else if (targetChatId.startsWith('group_')) {
          const g = snap.groups.find((x) => x.id === targetChatId.slice(6))
          title = g ? `群聊「${g.name}」` : targetChatId
        } else if (targetChatId.startsWith('dm_')) {
          const b = snap.bots.find((x) => x.id === targetChatId.slice(3))
          title = b ? `单聊「${b.name}」` : targetChatId
        }

        if (!targetChatId) {
          return {
            content: '未匹配到目标 Bot 或群聊，请先调用 im_list_bots 确认准确 ID 或名称。',
            isError: true
          }
        }

        const limit = Math.min(50, Math.max(1, Number(args.limit ?? 20) || 20))
        try {
          const msgs = await pluginCtx.host.invokePlugin<BotTimelineMessage[]>(
            'pi-bot',
            'getChatMessages',
            { chatId: targetChatId, limit }
          )
          return {
            content: [
              `${title} (chatId: ${targetChatId}，共读取 ${msgs?.length ?? 0} 条近期消息)`,
              '',
              formatBotChatTranscript(msgs ?? [], limit)
            ].join('\n'),
            details: { chatId: targetChatId, count: msgs?.length ?? 0 }
          }
        } catch (err) {
          return {
            content: `读取 Pi-Bot 聊天记录失败：${err instanceof Error ? err.message : String(err)}`,
            isError: true
          }
        }
      }
    },
    {
      name: 'im_send_bot_message',
      label: '向 Pi-Bot 单聊或群聊发消息',
      description:
        '直接以用户身份向指定的 Pi-Bot 单聊或群聊发送消息并触发对应 Bot 执行（群聊中支持通过 @成员名 或 mentionedBotIds/botName 定向点名某位 Bot）。发送后立即返回，目标 Bot 回复完成后会自动把结果回传到飞书。',
      scope: 'feishu',
      parameters: {
        type: 'object',
        properties: {
          text: {
            type: 'string',
            description: '要发送给 Bot 或群聊的完整指令消息'
          },
          chatId: {
            type: 'string',
            description: '可选：目标 chatId（group_* 发到群聊，dm_* 发到单聊）'
          },
          groupId: {
            type: 'string',
            description: '可选：目标群聊 ID'
          },
          groupName: {
            type: 'string',
            description: '可选：目标群聊名称（如「公众号」）'
          },
          botId: {
            type: 'string',
            description: '可选：目标 Bot ID（若同时指定了群聊，则会在群里 @ 该 Bot；否则发私聊给该 Bot）'
          },
          botName: {
            type: 'string',
            description: '可选：目标 Bot 名称（支持简称匹配，如「写作助手」「总管Bot」；若同时指定群聊则在群里 @ 该 Bot）'
          },
          mentionedBotIds: {
            type: 'array',
            description: '可选：群聊中要显式 @ 的 Bot ID 或名称列表',
            items: { type: 'string' }
          }
        },
        required: ['text']
      },
      async execute(args) {
        if (!pluginCtx) return { content: 'pi-im 插件尚未初始化', isError: true }
        const rawText = String(args.text ?? '').trim()
        if (!rawText) return { content: '缺少要发送的 text 内容', isError: true }

        const snap = await getPiBotSnapshotSafe()
        if (!snap) return { content: '无法访问 Pi-Bot 插件', isError: true }

        const chatIdArg = String(args.chatId ?? '').trim()
        let targetGroup =
          (chatIdArg.startsWith('group_')
            ? snap.groups.find((g) => g.id === chatIdArg.slice(6))
            : undefined) ??
          findGroupByQuery(snap, args.groupId ? String(args.groupId) : undefined) ??
          findGroupByQuery(snap, args.groupName ? String(args.groupName) : undefined)

        const targetBot =
          (chatIdArg.startsWith('dm_')
            ? snap.bots.find((b) => b.id === chatIdArg.slice(3))
            : undefined) ??
          findBotByQuery(snap, args.botId ? String(args.botId) : undefined) ??
          findBotByQuery(snap, args.botName ? String(args.botName) : undefined)

        try {
          if (targetGroup) {
            const chatId = groupChatId(targetGroup.id)
            const mentionIds = new Set<string>()
            if (Array.isArray(args.mentionedBotIds)) {
              for (const token of args.mentionedBotIds) {
                const matched = findBotByQuery(snap, String(token))
                if (matched && targetGroup.memberBotIds.includes(matched.id)) {
                  mentionIds.add(matched.id)
                }
              }
            }
            if (targetBot && targetGroup.memberBotIds.includes(targetBot.id)) {
              mentionIds.add(targetBot.id)
            }

            // Ensure explicit @BotName appears in the group message so users can clearly see who was mentioned
            let finalText = rawText
            const missingMentions: string[] = []
            for (const id of mentionIds) {
              const member = snap.bots.find((b) => b.id === id)
              if (
                member &&
                !finalText.toLowerCase().includes(`@${member.name.toLowerCase()}`)
              ) {
                missingMentions.push(`@${member.name}`)
              }
            }
            if (missingMentions.length > 0) {
              finalText = `${missingMentions.join(' ')} ${finalText}`
            }

            markBotChatDispatchedFromFeishu(chatId)
            await pluginCtx.host.invokePlugin('pi-bot', 'sendGroupMessage', {
              groupId: targetGroup.id,
              text: finalText,
              mentionedBotIds: mentionIds.size > 0 ? Array.from(mentionIds) : undefined
            })

            return {
              content: JSON.stringify(
                {
                  ok: true,
                  mode: 'group',
                  groupId: targetGroup.id,
                  groupName: targetGroup.name,
                  chatId,
                  mentionedBotIds: Array.from(mentionIds),
                  sentText: finalText
                },
                null,
                2
              ),
              details: { chatId, groupId: targetGroup.id }
            }
          }

          if (targetBot) {
            const chatId = dmChatId(targetBot.id)
            markBotChatDispatchedFromFeishu(chatId)
            await pluginCtx.host.invokePlugin('pi-bot', 'sendDm', {
              botId: targetBot.id,
              text: rawText
            })
            return {
              content: JSON.stringify(
                {
                  ok: true,
                  mode: 'dm',
                  botId: targetBot.id,
                  botName: targetBot.name,
                  chatId,
                  sentText: rawText
                },
                null,
                2
              ),
              details: { chatId, botId: targetBot.id }
            }
          }

          return {
            content:
              '未能定位目标 Bot 或群聊，请先调用 im_list_bots 确认准确名称或 ID 后重试。',
            isError: true
          }
        } catch (err) {
          return {
            content: `发送 Pi-Bot 消息失败：${err instanceof Error ? err.message : String(err)}`,
            isError: true
          }
        }
      }
    }
  ]

  return {
    manifest: {
      id: 'pi-im',
      name: '飞书 IM 助手 (pi-im)',
      version: '0.1.0',
      description:
        '扫码绑定飞书机器人：统一飞书总控会话跟踪各项目通知、按需查阅详情与跨项目派发任务，侧边栏支持「工作 | 摸鱼」状态切换。',
      author: 'Pi-App',
      defaultEnabled: true
    },

    tools: feishuTools,

    systemPromptSection(_cwd, meta) {
      if (meta?.source !== 'feishu') return undefined
      const workspaces = pluginCtx?.host.listWorkspaces() ?? []
      const wsLines =
        workspaces.length > 0
          ? workspaces
              .map((w) => `- ${w.name}（workspaceId: ${w.id}，路径：${w.path}）`)
              .join('\n')
          : '- 暂无已添加项目'

      return [
        '## 飞书总控助手模式（Pi-IM Command Center）',
        '你正在用户的统一飞书总控会话中工作。用户与你的所有日常交流、以及各本地项目与 Pi-Bot 团队（单聊/群聊）的动态通知，均汇总在当前会话中，直到用户主动发送 /new 开启新会话。',
        '当前 Pi Desktop 已管理的本地项目：',
        wsLines,
        '工作原则：',
        '1. 追踪与追问（本地代码项目）：如果用户问及某个已完成任务的具体改动、日志或报错，先调用 `im_read_session_detail` 读取对应会话记录后再精准作答；如果不确定 sessionId，可先调用 `im_list_projects_and_sessions`。',
        '2. 跨项目派发任务（本地代码项目）：如果用户要求对某个项目执行编码、测试、排查等操作，优先调用 `im_dispatch_task` 派发给对应项目会话在后台运行，并简洁告知用户已派发到哪个项目/会话。',
        '3. Pi-Bot 智能体团队与群聊读写、直接派发（你拥有完整权限）：当用户提到某个 Bot（如总管Bot、写作助手、选题助手）或 Bot 群聊（如「公众号」群），或者要求“让 XX Bot 根据刚才的反馈重写/继续处理”时：',
        '   - 先调用 `im_list_bots` 确认准确的 Bot ID / 群聊 ID，再调用 `im_read_bot_chat` 读取完整的聊天记录、原稿与反馈（通知里的摘要是被截断的，务必用 `im_read_bot_chat` 读全文，不要说“读不到原稿”或让用户自己去群里发）；',
        '   - 接着调用 `im_send_bot_message` 直接向对应群聊或 Bot 单聊发出指令（如果是在群聊中指派给某位 Bot，传入 `groupId`/`groupName` 并传 `botName` 或在正文里 `@成员名` 即可直接触发该 Bot 公开接手）；派发成功后简短告知用户已发送给哪个群/Bot，等待对方完成后自动把结果回传到飞书。',
        '4. 手机端阅读友好：回复尽量简洁、有条理，避免无意义的冗长铺垫。'
      ].join('\n')
    },

    async onActivate(ctx) {
      pluginCtx = ctx
      isActive = true
      await loadPersisted(ctx)
      emitStatus()
      if (config.appId && config.appSecret) {
        void connectFeishu(ctx)
      }
    },

    async onDeactivate() {
      isActive = false
      if (qrAbortController) {
        qrAbortController.abort()
        qrAbortController = null
      }
      qrState = { status: 'idle' }
      disconnectFeishu()
    },

    async onEvent(event: AppEvent, ctx: WorkerPluginContext) {
      if (!isActive) return
      pluginCtx = ctx

      if (
        event.type === 'plugin.event' &&
        event.pluginId === 'pi-bot' &&
        event.event === 'bot.notification'
      ) {
        const p = (event.payload ?? {}) as {
          notificationId?: string
          botId?: string
          botName?: string
          chatId?: string
          chatType?: 'dm' | 'group'
          chatTitle?: string
          kind?: 'reply' | 'proactive' | 'routine' | 'delegation' | 'group_update' | 'error' | 'report' | 'event'
          urgency?: 'low' | 'normal' | 'high'
          title?: string
          summary?: string
          forwardToFeishu?: boolean
          forceForward?: boolean
          timestamp?: number
        }
        const isDispatchedFromFeishu = isRecentlyDispatchedBotChat(p.chatId)
        if (!p.forwardToFeishu && !isDispatchedFromFeishu) return
        const isSlacking = config.presence === 'slacking'
        const allowHighBypass = Boolean(p.forceForward && p.urgency === 'high')
        if (!isSlacking && !allowHighBypass && !isDispatchedFromFeishu) return
        if (!larkClient || (!config.boundChatId && !config.boundOpenId)) return

        const notifId = p.notificationId || `${p.chatId ?? ''}:${p.timestamp ?? Date.now()}`
        if (seenBotNotificationIds.has(notifId)) return
        seenBotNotificationIds.add(notifId)
        if (seenBotNotificationIds.size > 300) {
          const first = seenBotNotificationIds.values().next().value
          if (first) seenBotNotificationIds.delete(first)
        }

        // Throttle bursts from same chat within 20s for automated alerts (never throttle direct replies, high urgency, or Feishu-dispatched replies)
        const chatKey = p.chatId || p.botId || 'default'
        const now = Date.now()
        const prevAt = lastBotForwardAtByChat.get(chatKey) ?? 0
        if (
          p.urgency !== 'high' &&
          p.kind !== 'reply' &&
          !isDispatchedFromFeishu &&
          now - prevAt < 20_000
        ) {
          return
        }
        lastBotForwardAtByChat.set(chatKey, now)

        const botName = p.botName || 'Bot'
        const chatTitle = p.chatTitle || botName
        const summary = truncateChars(p.summary || p.title || '有新的 Bot 动态', 600)

        let headerTitle = `🤖 Bot 通知 · ${botName}`
        let headerTemplate = 'blue'
        switch (p.kind) {
          case 'reply':
            headerTitle = `💬 Bot 回复 · ${botName}`
            headerTemplate = 'blue'
            break
          case 'proactive':
            headerTitle = `✨ 主动发现 · ${botName}`
            headerTemplate = 'purple'
            break
          case 'routine':
            headerTitle = `⏰ 定时完成 · ${botName}`
            headerTemplate = 'blue'
            break
          case 'delegation':
            headerTitle = `🤝 委派完成 · ${botName}`
            headerTemplate = 'indigo'
            break
          case 'report':
            headerTitle = `📣 主动汇报 · ${botName}`
            headerTemplate = 'orange'
            break
          case 'event':
            headerTitle = `⚡ 事件触发 · ${botName}`
            headerTemplate = 'violet'
            break
          case 'group_update':
            headerTitle = `💬 群聊通知 · ${chatTitle}`
            headerTemplate = 'turquoise'
            break
          case 'error':
            headerTitle = `⚠️ Bot 异常 · ${botName}`
            headerTemplate = 'red'
            break
        }

        const card = {
          config: { wide_screen_mode: true },
          header: {
            title: { tag: 'plain_text', content: headerTitle },
            template: headerTemplate
          },
          elements: [
            ...(p.title && p.title !== summary
              ? [
                  {
                    tag: 'div',
                    text: {
                      tag: 'lark_md',
                      content: `**${p.title}**`
                    }
                  }
                ]
              : []),
            {
              tag: 'div',
              text: {
                tag: 'lark_md',
                content: summary
              }
            },
            {
              tag: 'note',
              elements: [
                {
                  tag: 'plain_text',
                  content: `来源：Pi-Bot「${chatTitle}」· ${p.chatType === 'group' ? '群聊' : '单聊'} · ${isDispatchedFromFeishu ? '飞书指令回报' : '摸鱼模式自动转发'}`
                }
              ]
            }
          ]
        }

        const fallbackText = `${headerTitle}\n${p.title ? `${p.title}\n` : ''}${summary}`
        await sendFeishuCard(
          { chatId: config.boundChatId, openId: config.boundOpenId },
          card,
          fallbackText
        )

        // Append summary-only digest to Feishu command center (never reads plugins/pi-bot/ files)
        await enqueueNotificationForFeishuSession(ctx, {
          timestamp: p.timestamp ?? now,
          workspaceId: '',
          workspaceName: `Pi-Bot · ${chatTitle}`,
          cwd: '',
          sessionId: p.chatId || `bot-${p.botId ?? 'unknown'}`,
          sessionTitle: p.title || headerTitle,
          status: p.kind === 'error' ? 'error' : 'done',
          summary: truncateChars(`[${botName}] ${summary}`, 120)
        })
        return
      }

      if (event.type === 'turn.start') {
        lastSessionErrors.delete(event.sessionId)
        return
      }

      if (event.type === 'session.error') {
        lastSessionErrors.set(event.sessionId, event.message)
        return
      }

      if (event.type === 'ui.request') {
        if (event.sessionId.startsWith('pibot-')) return
        const shouldNotifyFeishu =
          pendingFeishuTurns.has(event.sessionId) ||
          dispatchedTaskSessions.has(event.sessionId) ||
          config.presence === 'slacking'
        if (shouldNotifyFeishu && larkClient && (config.boundChatId || config.boundOpenId)) {
          const pending = pendingFeishuTurns.get(event.sessionId)
          const sess = ctx.host.listSessions().find((s) => s.id === event.sessionId)
          const workspaces = ctx.host.listWorkspaces()
          const wsName =
            workspaces.find((w) => w.id === sess?.workspaceId)?.name ?? '独立对话'
          const sentId = await sendFeishuText(
            {
              chatId: pending?.chatId ?? config.boundChatId,
              openId: config.boundOpenId
            },
            `⚠️ 项目「${wsName}」会话「${sess?.title ?? event.sessionId}」正在等待确认：${event.request.payload.title}\n请回到 Pi Desktop 完成交互确认。`
          )
          await recordNoticeMeta(sentId, {
            sessionId: event.sessionId,
            workspaceName: wsName,
            sessionTitle: sess?.title ?? event.sessionId
          })
        }
        return
      }

      if (event.type === 'turn.end') {
        await handleTurnCompleted(ctx, event.sessionId, event.reason)
      }
    },

    actions: {
      async getStatus(_payload, ctx) {
        pluginCtx = ctx
        if (!isActive) {
          await loadPersisted(ctx)
        }
        return getSnapshot()
      },

      async updateConfig(payload, ctx) {
        pluginCtx = ctx
        const patch = (payload ?? {}) as PiImConfigPatch
        let shouldReconnect = false

        if (patch.defaultWorkspaceId !== undefined) {
          config.defaultWorkspaceId = String(patch.defaultWorkspaceId)
        }
        if (patch.defaultModel !== undefined) {
          config.defaultModel = patch.defaultModel ?? undefined
        }
        if (patch.defaultThinkingLevel !== undefined) {
          config.defaultThinkingLevel = patch.defaultThinkingLevel
        }
        if (patch.presence !== undefined) {
          config.presence = patch.presence
        }
        if (patch.domain !== undefined && patch.domain !== config.domain) {
          config.domain = patch.domain
          shouldReconnect = Boolean(config.appId && config.appSecret)
        }

        await persistConfig()
        emitStatus()
        if (shouldReconnect && isActive) {
          void connectFeishu(ctx)
        }
        return getSnapshot()
      },

      async setPresence(payload, ctx) {
        pluginCtx = ctx
        const input = (payload ?? {}) as { presence?: PiImPresenceMode }
        if (input.presence === 'working' || input.presence === 'slacking') {
          config.presence = input.presence
          await persistConfig()
          emitStatus()
        }
        return getSnapshot()
      },

      async startQrBind(payload, ctx) {
        pluginCtx = ctx
        const input = (payload ?? {}) as { domain?: PiImDomain }
        const domain: PiImDomain = input.domain ?? config.domain ?? 'feishu'

        if (qrAbortController) {
          qrAbortController.abort()
          qrAbortController = null
        }

        const controller = new AbortController()
        qrAbortController = controller
        qrState = {
          status: 'pending',
          message: '正在向飞书开放平台请求扫码授权二维码…'
        }
        emitStatus()

        void lark
          .registerApp({
            domain: domain === 'lark' ? 'https://accounts.larksuite.com' : undefined,
            signal: controller.signal,
            appPreset: {
              name: 'Pi Desktop 助手',
              desc: '连接本地 Pi Desktop 工作台，统一飞书总控会话跟踪项目进度与派发任务'
            },
            addons: {
              preset: true,
              scopes: {
                tenant: [
                  'im:message',
                  'im:message:send_as_bot',
                  'im:message.p2p_msg:readonly',
                  'im:message.group_at_msg:readonly',
                  'im:message.reactions:write_only'
                ]
              },
              events: {
                items: {
                  tenant: ['im.message.receive_v1']
                }
              }
            },
            onQRCodeReady: (info) => {
              void QRCode.toDataURL(info.url, {
                width: 240,
                margin: 2,
                color: { dark: '#111827', light: '#FFFFFF' }
              })
                .then((qrDataUrl) => {
                  if (controller.signal.aborted) return
                  qrState = {
                    status: 'pending',
                    url: info.url,
                    qrDataUrl,
                    expireAt: Date.now() + (info.expireIn || 300) * 1000,
                    message: '请使用手机飞书扫描二维码，确认创建并绑定机器人'
                  }
                  emitStatus()
                })
                .catch(() => {
                  if (controller.signal.aborted) return
                  qrState = {
                    status: 'pending',
                    url: info.url,
                    expireAt: Date.now() + (info.expireIn || 300) * 1000,
                    message: '请打开授权链接或在飞书中确认绑定'
                  }
                  emitStatus()
                })
            },
            onStatusChange: (info) => {
              if (controller.signal.aborted) return
              qrState = {
                ...qrState,
                status: info.status === 'slow_down' ? 'slow_down' : 'polling',
                message:
                  info.status === 'domain_switched'
                    ? '已自动切换飞书/Lark 域名，等待确认…'
                    : '等待手机飞书确认授权…'
              }
              emitStatus()
            }
          })
          .then(async (result) => {
            if (controller.signal.aborted) return
            qrAbortController = null

            config.appId = result.client_id
            config.appSecret = result.client_secret
            config.domain =
              result.user_info?.tenant_brand === 'lark' ? 'lark' : domain
            config.boundChatId = undefined
            if (result.user_info?.open_id) {
              config.boundOpenId = result.user_info.open_id
              config.pairingCode = undefined
            } else {
              config.boundOpenId = undefined
              config.pairingCode = generatePairingCode()
            }

            qrState = {
              status: 'success',
              message: config.boundOpenId
                ? '飞书机器人与应用身份绑定成功！'
                : '飞书机器人已创建，请在飞书私聊机器人发送配对码完成个人绑定。'
            }
            await persistConfig()
            emitStatus()
            await connectFeishu(ctx)

            if (config.boundOpenId) {
              void sendFeishuText(
                { openId: config.boundOpenId },
                '✅ Pi Desktop 飞书总控助手已绑定成功！所有交流与摸鱼任务通知都将汇总在同一会话中，发 /new 可随时开启新会话。'
              )
            }
          })
          .catch((err) => {
            if (controller.signal.aborted) return
            qrAbortController = null
            const code = (err as { code?: string })?.code
            const desc =
              (err as { description?: string })?.description ??
              (err instanceof Error ? err.message : String(err))
            qrState = {
              status: code === 'expired_token' ? 'expired' : 'error',
              message:
                code === 'expired_token'
                  ? '二维码已过期，请重新生成扫码'
                  : `扫码绑定失败：${desc}`
            }
            emitStatus()
          })

        return getSnapshot()
      },

      async cancelQrBind(_payload, ctx) {
        pluginCtx = ctx
        if (qrAbortController) {
          qrAbortController.abort()
          qrAbortController = null
        }
        qrState = { status: 'idle' }
        emitStatus()
        return getSnapshot()
      },

      async manualBind(payload, ctx) {
        pluginCtx = ctx
        const input = (payload ?? {}) as Partial<PiImManualBindPayload>
        const appId = String(input.appId ?? '').trim()
        const appSecret = String(input.appSecret ?? '').trim()
        if (!appId || !appSecret) {
          throw new Error('请填写完整的 App ID 和 App Secret')
        }

        if (qrAbortController) {
          qrAbortController.abort()
          qrAbortController = null
        }
        qrState = { status: 'idle' }

        config.appId = appId
        config.appSecret = appSecret
        config.domain = input.domain ?? config.domain ?? 'feishu'
        const cleanOpenId = input.boundOpenId?.trim() || undefined
        config.boundOpenId = cleanOpenId
        config.boundChatId = undefined
        config.pairingCode = cleanOpenId ? undefined : generatePairingCode()

        await persistConfig()
        emitStatus()
        await connectFeishu(ctx)
        return getSnapshot()
      },

      async regeneratePairingCode(_payload, ctx) {
        pluginCtx = ctx
        config.boundOpenId = undefined
        config.boundChatId = undefined
        config.pairingCode = generatePairingCode()
        await persistConfig()
        emitStatus()
        return getSnapshot()
      },

      async reconnect(_payload, ctx) {
        pluginCtx = ctx
        await connectFeishu(ctx)
        return getSnapshot()
      },

      async unbind(_payload, ctx) {
        pluginCtx = ctx
        if (qrAbortController) {
          qrAbortController.abort()
          qrAbortController = null
        }
        qrState = { status: 'idle' }
        disconnectFeishu()
        config.appId = undefined
        config.appSecret = undefined
        config.boundOpenId = undefined
        config.boundChatId = undefined
        config.pairingCode = undefined
        config.botName = undefined
        config.activeSessionId = undefined
        config.presence = 'working'
        pendingNotifications = {}
        noticeMetaMap = {}
        dispatchedTaskSessions.clear()
        await persistConfig()
        await persistPendingNotifications()
        await persistNoticeMetaMap()
        emitStatus()
        return getSnapshot()
      },

      async createFeishuSession(_payload, ctx) {
        pluginCtx = ctx
        const detail = await createConfiguredFeishuSession(ctx)
        return detail
      }
    }
  }
}
