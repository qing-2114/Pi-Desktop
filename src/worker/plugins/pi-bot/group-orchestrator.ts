import { randomUUID } from 'node:crypto'
import type { Attachment } from '../../../shared/models'
import type { WorkerPluginContext } from '../../../shared/plugin-types'
import {
  groupChatId,
  type BotGroup,
  type BotNotificationPayload,
  type BotProfile,
  type BotTimelineMessage,
  type PiBotConfig
} from '../../../shared/pi-bot-types'
import type { PiBotStorage } from './storage'
import type { BotThreadRuntime } from './thread-runtime'

export interface GroupOrchestratorCallbacks {
  getConfig: () => PiBotConfig
  getGroup: (groupId: string) => BotGroup | undefined
  getBot: (botId: string) => BotProfile | undefined
  onNotification: (payload: BotNotificationPayload) => void
  onStateChanged: () => void
}

export class GroupOrchestrator {
  private activeControllers = new Map<string, AbortController>()

  constructor(
    private readonly storage: PiBotStorage,
    private readonly runtime: BotThreadRuntime,
    private readonly callbacks: GroupOrchestratorCallbacks
  ) {}

  isGroupRunning(groupId: string): boolean {
    return this.activeControllers.has(groupId)
  }

  abortGroup(groupId: string): void {
    const ctrl = this.activeControllers.get(groupId)
    if (ctrl) {
      ctrl.abort()
      this.activeControllers.delete(groupId)
    }
  }

  abortAll(): void {
    for (const ctrl of this.activeControllers.values()) {
      ctrl.abort()
    }
    this.activeControllers.clear()
  }

  /**
   * Parse explicit @BotName or @botId mentions from text, preserving order & deduplicating.
   */
  extractMentionedBots(text: string, members: BotProfile[]): BotProfile[] {
    const found: Array<{ index: number; bot: BotProfile }> = []
    for (const bot of members) {
      const patterns = [bot.name, bot.id].filter(Boolean)
      let bestIndex = -1
      for (const pat of patterns) {
        const needle = `@${pat}`
        const idx = text.toLowerCase().indexOf(needle.toLowerCase())
        if (idx >= 0 && (bestIndex === -1 || idx < bestIndex)) {
          bestIndex = idx
        }
      }
      if (bestIndex >= 0) {
        found.push({ index: bestIndex, bot })
      }
    }
    found.sort((a, b) => a.index - b.index)
    return found.map((f) => f.bot)
  }

  /**
   * Three-layer routing:
   * 1. Explicit @mentions take strict priority (only mentioned bots reply, in order).
   * 2. Otherwise, if group.autoRoute is enabled, run lightweight completeText router to select 0..2 speakers.
   * 3. Bot-to-bot @mention relay is allowed up to group.maxHops (default 2, clamped 1..5).
   */
  async sendGroupMessage(
    ctx: WorkerPluginContext,
    groupId: string,
    text: string,
    explicitMentionIds?: string[],
    attachments?: Attachment[]
  ): Promise<void> {
    const group = this.callbacks.getGroup(groupId)
    if (!group) throw new Error(`未找到群聊：${groupId}`)

    const trimmed = text.trim()
    if (!trimmed && (!attachments || attachments.length === 0)) return

    // Abort previous active relay chain in this group if user sends a new message
    this.abortGroup(groupId)

    const members = group.memberBotIds
      .map((id) => this.callbacks.getBot(id))
      .filter((b): b is BotProfile => Boolean(b))

    const chatId = groupChatId(group.id)
    const now = Date.now()

    const mentionedFromText = this.extractMentionedBots(trimmed, members)
    const mentionedSet = new Set<string>([
      ...(explicitMentionIds ?? []).filter((id) => members.some((m) => m.id === id)),
      ...mentionedFromText.map((b) => b.id)
    ])

    const userMsg: BotTimelineMessage = {
      id: `gu-${now}-${randomUUID().slice(0, 6)}`,
      chatId,
      kind: 'user',
      content: trimmed,
      attachments: attachments?.length ? attachments : undefined,
      mentionedBotIds: mentionedSet.size > 0 ? Array.from(mentionedSet) : undefined,
      createdAt: now
    }
    this.storage.appendChatMessage(chatId, userMsg)
    ctx.emit('chat_message', { chatId, message: userMsg })
    this.callbacks.onStateChanged()

    if (members.length === 0) return

    const controller = new AbortController()
    this.activeControllers.set(groupId, controller)
    ctx.emit('group_running', { groupId, running: true })

    try {
      // Layer 1: Explicit @mentions
      let initialSpeakers: BotProfile[] = []
      if (mentionedSet.size > 0) {
        initialSpeakers = Array.from(mentionedSet)
          .map((id) => members.find((m) => m.id === id))
          .filter((b): b is BotProfile => Boolean(b))
      } else if (group.autoRoute) {
        // Layer 2: Lightweight natural speaker routing
        initialSpeakers = await this.routeNaturalSpeakers(ctx, group, members, chatId)
      }

      if (initialSpeakers.length === 0 || controller.signal.aborted) {
        return
      }

      const maxHops = Math.min(5, Math.max(1, group.maxHops || 2))
      let currentQueue = initialSpeakers.slice(0, 3)
      let hop = 0

      while (currentQueue.length > 0 && hop <= maxHops && !controller.signal.aborted) {
        const nextHopMentions: BotProfile[] = []

        for (const speaker of currentQueue) {
          if (controller.signal.aborted) break

          const replyText = await this.runGroupBotTurn(
            ctx,
            group,
            members,
            speaker,
            chatId,
            hop,
            maxHops,
            controller.signal
          )

          if (!replyText || controller.signal.aborted) continue

          // Layer 3: Bot-to-bot @mention relay (circuit-broken by maxHops)
          if (hop < maxHops) {
            const mentionedByBot = this.extractMentionedBots(replyText, members).filter(
              (b) =>
                b.id !== speaker.id &&
                !nextHopMentions.some((x) => x.id === b.id)
            )
            for (const target of mentionedByBot.slice(0, 2)) {
              nextHopMentions.push(target)
            }
          }
        }

        hop++
        currentQueue = nextHopMentions.slice(0, 2)
      }
    } finally {
      if (this.activeControllers.get(groupId) === controller) {
        this.activeControllers.delete(groupId)
      }
      ctx.emit('group_running', { groupId, running: false })
      this.callbacks.onStateChanged()
    }
  }

  private async routeNaturalSpeakers(
    ctx: WorkerPluginContext,
    group: BotGroup,
    members: BotProfile[],
    chatId: string
  ): Promise<BotProfile[]> {
    if (members.length === 1) return [members[0]]

    const recent = this.storage.readChatMessages(chatId, 6)
    const transcript = this.formatGroupWindow(recent)
    const roster = members
      .map((m) => `- id: "${m.id}", 名称: "${m.name}", 职责: "${m.roleSummary || '通用助手'}"`)
      .join('\n')

    const cfg = this.callbacks.getConfig()
    try {
      const raw = await ctx.host.completeText({
        providerId: cfg.routerModel?.provider,
        modelId: cfg.routerModel?.modelId,
        thinkingLevel: 'off',
        systemPrompt:
          '你是群聊发言路由器。根据群成员职责与最近消息，决定哪些 Bot 应该回复用户。规则：1）只选最相关的 0 到 2 个 Bot；2）如果只是闲聊或不需要所有人刷屏，选 1 个最合适的；3）如果没人需要发言，返回空数组。严格输出 JSON：{"speakers":["botId1"],"reason":"简短理由"}。',
        prompt: [
          `群名：${group.name}`,
          group.description ? `群简介：${group.description}` : '',
          `群成员列表：\n${roster}`,
          `最近消息：\n${transcript}`
        ]
          .filter(Boolean)
          .join('\n\n'),
        maxTokens: 200,
        timeoutMs: 18_000
      })

      const cleaned = raw.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim()
      const start = cleaned.indexOf('{')
      const end = cleaned.lastIndexOf('}')
      if (start >= 0 && end > start) {
        const parsed = JSON.parse(cleaned.slice(start, end + 1)) as {
          speakers?: unknown
        }
        if (Array.isArray(parsed.speakers)) {
          const picked: BotProfile[] = []
          for (const item of parsed.speakers) {
            const token = String(item).trim().toLowerCase()
            const match = members.find(
              (m) => m.id.toLowerCase() === token || m.name.toLowerCase() === token
            )
            if (match && !picked.some((p) => p.id === match.id)) {
              picked.push(match)
            }
          }
          return picked.slice(0, 2)
        }
      }
    } catch (err) {
      console.warn('[pi-bot] Group router failed, falling back to first member:', err)
    }

    // Safe fallback: pick chief if in group, else first member
    const chief = members.find((m) => m.isChief)
    return [chief ?? members[0]]
  }

  private async runGroupBotTurn(
    ctx: WorkerPluginContext,
    group: BotGroup,
    members: BotProfile[],
    speaker: BotProfile,
    chatId: string,
    hop: number,
    maxHops: number,
    signal: AbortSignal
  ): Promise<string> {
    const recent = this.storage.readChatMessages(chatId, 18)
    const windowText = this.formatGroupWindow(recent)
    const rosterLines = members
      .map(
        (m) =>
          `- @${m.name} (id: ${m.id})${m.id === speaker.id ? ' [你]' : ''}：${m.roleSummary || '群成员'}`
      )
      .join('\n')

    const extraContext = [
      `## 当前群聊上下文：${group.name}`,
      group.description ? `群简介：${group.description}` : '',
      `群成员名单：\n${rosterLines}`,
      '群聊发言规则：',
      '1. 你正在多人 Bot 群聊中发言，请直接针对最新消息给出你的专业回复，不要重复其他 Bot 已经说过的废话。',
      '2. 你的私聊记忆已为你注入，但请勿泄露无关的私聊隐私；私聊与群聊上下文保持隔离。',
      hop < maxHops
        ? `3. 如果你认为明确需要另一位群成员接力补充，可以在回复末尾用 @成员名 点名（当前接力轮次 ${hop}/${maxHops}）；若无需接力则不要 @ 其他人。`
        : '3. 当前已达本轮群聊最大接力次数，请给出收尾总结，不要再 @ 其他 Bot。'
    ]
      .filter(Boolean)
      .join('\n')

    // Emit placeholder streaming indicator in group chat
    const msgId = `gb-${Date.now()}-${randomUUID().slice(0, 6)}`
    const botMsg: Extract<BotTimelineMessage, { kind: 'bot' }> = {
      id: msgId,
      chatId,
      kind: 'bot',
      botId: speaker.id,
      botName: speaker.name,
      content: '',
      modelLabel: this.runtime.resolveModelLabel(ctx, speaker.defaultModel),
      thinkingLevel: speaker.defaultThinkingLevel,
      toolCalls: [],
      isStreaming: true,
      createdAt: Date.now()
    }
    ctx.emit('chat_message', { chatId, message: botMsg })

    const groupWsCwd = group.defaultWorkspaceId
      ? ctx.host.listWorkspaces().find((w) => w.id === group.defaultWorkspaceId)?.path
      : undefined

    const res = await this.runtime.runSideSession(ctx, {
      bot: speaker,
      kind: 'delegation',
      title: `群聊发言 · ${group.name}`,
      taskPrompt: `以下是群聊「${group.name}」近期消息记录（按时间顺序）：\n\n${windowText}\n\n现在轮到你（${speaker.name}）在群里发言，请直接输出你要发到群里的内容：`,
      parentChatId: chatId,
      attachCardToChat: false,
      model: speaker.defaultModel,
      thinkingLevel: speaker.defaultThinkingLevel,
      cwd: groupWsCwd,
      extraSystemContext: extraContext,
      subtaskDepth: 0,
      externalSignal: signal
    })

    botMsg.isStreaming = false
    botMsg.completedAt = Date.now()
    botMsg.modelLabel = res.helper.modelLabel ?? botMsg.modelLabel
    botMsg.toolCalls = res.helper.toolCalls
    if (res.status === 'aborted') {
      botMsg.content = res.finalText || '（已中止发言）'
    } else if (res.status === 'failed') {
      botMsg.error = res.errorMessage
      botMsg.content = res.finalText || `发言失败：${res.errorMessage || '未知错误'}`
    } else {
      botMsg.content = res.finalText || '（无回复内容）'
    }

    this.storage.appendChatMessage(chatId, botMsg)
    ctx.emit('chat_message_update', { chatId, message: botMsg })

    // Emit group notification if configured and not aborted
    if (group.forwardToFeishu && res.status === 'completed' && hop === 0) {
      this.callbacks.onNotification({
        notificationId: `grp-${msgId}`,
        botId: speaker.id,
        botName: speaker.name,
        chatId,
        chatType: 'group',
        chatTitle: group.name,
        kind: 'group_update',
        urgency: 'low',
        title: `${speaker.name} 在「${group.name}」发言`,
        summary: botMsg.content.slice(0, 400),
        forwardToFeishu: group.forwardToFeishu,
        timestamp: Date.now()
      })
    }

    return botMsg.content
  }

  private formatGroupWindow(messages: BotTimelineMessage[]): string {
    const lines: string[] = []
    for (const msg of messages) {
      const ts = new Date(msg.createdAt).toLocaleTimeString('zh-CN', {
        hour: '2-digit',
        minute: '2-digit'
      })
      if (msg.kind === 'user') {
        lines.push(`[${ts}][用户] ${msg.content}`)
      } else if (msg.kind === 'bot') {
        lines.push(`[${ts}][${msg.botName}] ${msg.content}`)
      } else if (msg.kind === 'helper_card' && msg.helper.resultSummary) {
        lines.push(
          `[${ts}][${msg.helper.botName} · ${msg.helper.title}] ${msg.helper.resultSummary.slice(0, 500)}`
        )
      }
    }
    return lines.join('\n\n')
  }
}
