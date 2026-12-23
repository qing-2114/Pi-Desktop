import { randomUUID } from 'node:crypto'
import type { Attachment } from '../../../shared/models'
import type { WorkerPluginContext } from '../../../shared/plugin-types'
import {
  groupChatId,
  resolveGroupMode,
  type BotGroup,
  type BotGroupMode,
  type BotNotificationPayload,
  type BotProfile,
  type BotTimelineMessage,
  type PiBotConfig
} from '../../../shared/pi-bot-types'
import type { BotMemoryManager } from './memory-manager'
import type { PiBotStorage } from './storage'
import type { BotThreadRuntime } from './thread-runtime'

const GROUP_EXTRACT_DEBOUNCE_MS = 35_000

export interface GroupOrchestratorCallbacks {
  getConfig: () => PiBotConfig
  getGroup: (groupId: string) => BotGroup | undefined
  getBot: (botId: string) => BotProfile | undefined
  onNotification: (payload: BotNotificationPayload) => void
  onStateChanged: () => void
}

export class GroupOrchestrator {
  private activeControllers = new Map<string, AbortController>()
  private groupExtractTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private pendingGroupParticipants = new Map<string, Set<string>>()

  constructor(
    private readonly storage: PiBotStorage,
    private readonly memory: BotMemoryManager,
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
    for (const timer of this.groupExtractTimers.values()) {
      clearTimeout(timer)
    }
    this.groupExtractTimers.clear()
    this.pendingGroupParticipants.clear()
  }

  private scheduleGroupMemoryExtraction(
    ctx: WorkerPluginContext,
    groupId: string,
    participantBotIds: string[]
  ): void {
    const cfg = this.callbacks.getConfig()
    if (cfg.autoExtractGroupMemory === false) return
    if (participantBotIds.length === 0) return

    let set = this.pendingGroupParticipants.get(groupId)
    if (!set) {
      set = new Set<string>()
      this.pendingGroupParticipants.set(groupId, set)
    }
    for (const id of participantBotIds) {
      if (id) set.add(id)
    }

    const existing = this.groupExtractTimers.get(groupId)
    if (existing) {
      clearTimeout(existing)
    }
    const timer = setTimeout(() => {
      this.groupExtractTimers.delete(groupId)
      void this.runGroupMemoryExtraction(ctx, groupId)
    }, GROUP_EXTRACT_DEBOUNCE_MS)
    this.groupExtractTimers.set(groupId, timer)
  }

  private async runGroupMemoryExtraction(
    ctx: WorkerPluginContext,
    groupId: string
  ): Promise<void> {
    const cfg = this.callbacks.getConfig()
    if (cfg.autoExtractGroupMemory === false) {
      this.pendingGroupParticipants.delete(groupId)
      return
    }

    // If the group started a new active discussion, defer extraction until it settles
    if (this.isGroupRunning(groupId)) {
      const existing = this.pendingGroupParticipants.get(groupId)
      if (existing && existing.size > 0) {
        this.scheduleGroupMemoryExtraction(ctx, groupId, Array.from(existing))
      }
      return
    }

    const participantSet = this.pendingGroupParticipants.get(groupId)
    this.pendingGroupParticipants.delete(groupId)
    if (!participantSet || participantSet.size === 0) return

    const group = this.callbacks.getGroup(groupId)
    if (!group) return

    const chatId = groupChatId(group.id)
    const recent = this.storage.readChatMessages(chatId, 36)
    if (recent.length === 0) return

    for (const botId of participantSet) {
      const bot = this.callbacks.getBot(botId)
      if (!bot) continue
      const cursorKey = `${chatId}::${bot.id}`
      const { newMessages, priorContext, latestMessage } = this.memory.getUnextractedSlice(
        cursorKey,
        recent,
        2
      )
      if (newMessages.length === 0 || !latestMessage) continue

      try {
        const res = await this.memory.extractAndReconcileMemories(ctx.host, bot, newMessages, {
          routerModel: cfg.routerModel,
          sourceContext: {
            kind: 'group',
            groupName: group.name,
            groupDescription: group.description
          },
          priorContextMessages: priorContext
        })
        this.memory.advanceExtractionCursor(cursorKey, latestMessage)

        if (res.totalOps > 0) {
          ctx.emit('bot_memories_updated', {
            botId: bot.id,
            memories: this.memory.listMemories(bot.id)
          })
        }
      } catch (err) {
        console.warn(
          `[pi-bot] Group memory extraction failed for group=${group.id} bot=${bot.id}:`,
          err
        )
      }
    }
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
    attachments?: Attachment[],
    opts?: {
      senderBot?: BotProfile
    }
  ): Promise<{
    chatId: string
    messageId?: string
    replies: Array<{ botId: string; botName: string; content: string }>
  }> {
    const group = this.callbacks.getGroup(groupId)
    if (!group) throw new Error(`未找到群聊：${groupId}`)

    const chatId = groupChatId(group.id)
    const trimmed = text.trim()
    if (!trimmed && (!attachments || attachments.length === 0)) {
      return { chatId, replies: [] }
    }

    if (opts?.senderBot && this.isGroupRunning(groupId)) {
      throw new Error(`群聊「${group.name}」当前正在进行讨论，请等待本轮结束后再发送消息`)
    }

    // Abort previous active relay chain in this group if user sends a new message
    this.abortGroup(groupId)

    const members = group.memberBotIds
      .map((id) => this.callbacks.getBot(id))
      .filter((b): b is BotProfile => Boolean(b))

    const now = Date.now()

    const eligibleMembers = opts?.senderBot
      ? members.filter((m) => m.id !== opts.senderBot!.id)
      : members

    const mentionedFromText = this.extractMentionedBots(trimmed, eligibleMembers)
    const mentionedSet = new Set<string>([
      ...(explicitMentionIds ?? []).filter((id) =>
        eligibleMembers.some((m) => m.id === id)
      ),
      ...mentionedFromText.map((b) => b.id)
    ])

    const incomingMsg: BotTimelineMessage = opts?.senderBot
      ? {
          id: `gb-chief-${now}-${randomUUID().slice(0, 6)}`,
          chatId,
          kind: 'bot',
          botId: opts.senderBot.id,
          botName: opts.senderBot.name,
          content: trimmed,
          mentionedBotIds: mentionedSet.size > 0 ? Array.from(mentionedSet) : undefined,
          badge: 'delegation',
          createdAt: now,
          completedAt: now
        }
      : {
          id: `gu-${now}-${randomUUID().slice(0, 6)}`,
          chatId,
          kind: 'user',
          content: trimmed,
          attachments: attachments?.length ? attachments : undefined,
          mentionedBotIds: mentionedSet.size > 0 ? Array.from(mentionedSet) : undefined,
          createdAt: now
        }
    this.storage.appendChatMessage(chatId, incomingMsg)
    ctx.emit('chat_message', { chatId, message: incomingMsg })
    this.callbacks.onStateChanged()

    if (eligibleMembers.length === 0) {
      return { chatId, messageId: incomingMsg.id, replies: [] }
    }

    const mode = resolveGroupMode(group)

    const controller = new AbortController()
    this.activeControllers.set(groupId, controller)
    ctx.emit('group_running', { groupId, running: true })

    const replies: Array<{ botId: string; botName: string; content: string }> = []

    try {
      // Layer 1: Explicit @mentions always take strict priority
      let initialSpeakers: BotProfile[] = []
      const hasExplicitMentions = mentionedSet.size > 0
      if (hasExplicitMentions) {
        initialSpeakers = Array.from(mentionedSet)
          .map((id) => eligibleMembers.find((m) => m.id === id))
          .filter((b): b is BotProfile => Boolean(b))
      } else if (mode === 'mention_only') {
        // Mention-only mode: stay silent unless explicitly @mentioned
        return { chatId, messageId: incomingMsg.id, replies }
      } else if (mode === 'roundtable') {
        // Roundtable mode: every eligible member speaks sequentially (may [PASS] if nothing new to add)
        initialSpeakers = [...eligibleMembers]
      } else {
        // Relay mode: pick the best starter Bot to own step 1, then @relay up to maxHops
        initialSpeakers = await this.routeNaturalSpeakers(
          ctx,
          group,
          eligibleMembers,
          chatId
        )
      }

      if (initialSpeakers.length === 0 || controller.signal.aborted) {
        return { chatId, messageId: incomingMsg.id, replies }
      }

      const imageAttachments = attachments?.filter((a) => a.kind === 'image')
      await this.runRelayChain(
        ctx,
        group,
        members,
        chatId,
        initialSpeakers,
        controller,
        {
          mode,
          allowPassOnFirstHop: mode === 'roundtable' && !hasExplicitMentions,
          collectReplies: replies,
          turnAttachments:
            imageAttachments && imageAttachments.length > 0
              ? imageAttachments
              : undefined
        }
      )

      if (!controller.signal.aborted && replies.length > 0) {
        const participants = Array.from(
          new Set([...replies.map((r) => r.botId), ...Array.from(mentionedSet)])
        )
        this.scheduleGroupMemoryExtraction(ctx, group.id, participants)
      }

      return { chatId, messageId: incomingMsg.id, replies }
    } finally {
      if (this.activeControllers.get(groupId) === controller) {
        this.activeControllers.delete(groupId)
      }
      ctx.emit('group_running', { groupId, running: false })
      this.callbacks.onStateChanged()
    }
  }

  /**
   * Click-to-nudge: directly ask a specific group member Bot to take the floor next
   * without requiring the user to type a prompt. Subsequent @mentions still relay up to maxHops.
   */
  async nudgeBot(
    ctx: WorkerPluginContext,
    groupId: string,
    botId: string
  ): Promise<void> {
    const group = this.callbacks.getGroup(groupId)
    if (!group) throw new Error(`未找到群聊：${groupId}`)
    const members = group.memberBotIds
      .map((id) => this.callbacks.getBot(id))
      .filter((b): b is BotProfile => Boolean(b))
    const target = members.find((m) => m.id === botId)
    if (!target) throw new Error(`该 Bot 不在群聊「${group.name}」中`)

    this.abortGroup(groupId)
    const chatId = groupChatId(group.id)
    const controller = new AbortController()
    this.activeControllers.set(groupId, controller)
    ctx.emit('group_running', { groupId, running: true })

    const nudgeReplies: Array<{ botId: string; botName: string; content: string }> = []
    try {
      await this.runRelayChain(ctx, group, members, chatId, [target], controller, {
        mode: resolveGroupMode(group),
        allowPassOnFirstHop: false,
        nudgedFirstSpeaker: true,
        collectReplies: nudgeReplies
      })
      if (!controller.signal.aborted && nudgeReplies.length > 0) {
        const participants = Array.from(new Set(nudgeReplies.map((r) => r.botId)))
        this.scheduleGroupMemoryExtraction(ctx, group.id, participants)
      }
    } finally {
      if (this.activeControllers.get(groupId) === controller) {
        this.activeControllers.delete(groupId)
      }
      ctx.emit('group_running', { groupId, running: false })
      this.callbacks.onStateChanged()
    }
  }

  private async runRelayChain(
    ctx: WorkerPluginContext,
    group: BotGroup,
    members: BotProfile[],
    chatId: string,
    initialSpeakers: BotProfile[],
    controller: AbortController,
    opts: {
      mode: BotGroupMode
      allowPassOnFirstHop: boolean
      nudgedFirstSpeaker?: boolean
      collectReplies?: Array<{ botId: string; botName: string; content: string }>
      turnAttachments?: Attachment[]
    }
  ): Promise<void> {
    const maxHops = Math.min(5, Math.max(1, group.maxHops || 5))
    let currentQueue =
      opts.mode === 'roundtable' ? initialSpeakers.slice(0, 6) : initialSpeakers.slice(0, 3)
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
          controller.signal,
          {
            mode: opts.mode,
            allowPass: hop === 0 && opts.allowPassOnFirstHop,
            nudged: hop === 0 && Boolean(opts.nudgedFirstSpeaker),
            attachments: opts.turnAttachments
          }
        )

        if (!replyText || controller.signal.aborted) continue

        opts.collectReplies?.push({
          botId: speaker.id,
          botName: speaker.name,
          content: replyText
        })

        // Layer 3: Bot-to-bot @mention relay (circuit-broken by maxHops, up to 5 rounds)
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
          '你是群聊发言路由器。根据群成员职责与最近消息，决定第一轮应该由哪位 Bot 先发言。规则：1）如果用户的任务需要多位成员按步骤接力协作（如先选题/调研、再写作/校对），只选第 1 个最应该先动手的 Bot（仅 1 个），后续由它在群聊中直接 @下一位成员 公开交接；2）只有当用户明确向大家分别提问（如“你们各自能做什么”）时，才同时选最多 2 个 Bot；3）闲聊或单人即可回答时选 1 个；无需发言返回空数组。严格输出 JSON：{"speakers":["botId1"],"reason":"简短理由"}。',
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
    signal: AbortSignal,
    opts: {
      mode: BotGroupMode
      allowPass: boolean
      nudged?: boolean
      attachments?: Attachment[]
    }
  ): Promise<string> {
    const recent = this.storage.readChatMessages(chatId, 18)
    const windowText = this.formatGroupWindow(recent)
    const rosterLines = members
      .map(
        (m) =>
          `- @${m.name} (id: ${m.id})${m.id === speaker.id ? ' [你]' : ''}：${m.roleSummary || '群成员'}`
      )
      .join('\n')

    const otherMembers = members.filter((m) => m.id !== speaker.id)
    const otherMentionsText = otherMembers.map((m) => `@${m.name}`).join(' / ')
    const artifacts = this.storage.listGroupArtifacts(group.id)
    const artifactLines =
      artifacts.length > 0
        ? artifacts
            .slice(0, 20)
            .map((a) => `- \`${a.slug}\`：${a.title}（${Math.max(1, Math.round(a.sizeBytes / 1024))}KB）`)
            .join('\n')
        : '（当前暂无共享产物，可调用 `group_artifact_write` 创建）'

    const modeLabel =
      opts.mode === 'roundtable'
        ? '全员圆桌'
        : opts.mode === 'mention_only'
          ? '仅 @ 触发'
          : '接力协作'

    const extraContext = [
      `## 当前群聊上下文：${group.name}（模式：${modeLabel}）`,
      group.description ? `群简介：${group.description}` : '',
      group.sop?.trim()
        ? `## 群协作规范 / SOP（所有成员必须严格遵守）\n${group.sop.trim()}`
        : '',
      `## 群成员名单\n${rosterLines}`,
      `## 群共享产物区（Shared Artifacts）\n${artifactLines}\n- 如需沉淀较长的选题简报、调研材料、初稿或修订稿，请优先用 \`group_artifact_write\` 写入共享产物区（如 \`brief\`、\`draft\`、\`final\`），并在群聊回复中给出简明结论与 @ 交接，提醒队友用 \`group_artifact_read\` 读取，避免在聊天气泡里反复粘贴冗长中间稿。`,
      '## 群聊发言与协作规则',
      '1. 你正在多人 Bot 群聊中发言，请聚焦你自己的专业职责，直接使用你自己的能力与工具独立完成你这一环的工作，不要越俎代庖把其他群成员的活也全包了，也不要重复其他 Bot 已经说过的内容。',
      '2. 你的私聊记忆已为你注入，但请勿泄露无关的私聊隐私；私聊与群聊上下文保持隔离。',
      hop < maxHops && otherMembers.length > 0
        ? `3. 公开 @ 协作接力（当前接力轮次 ${hop}/${maxHops}）：如果你完成自己负责的部分后，需要群里另一位成员接手、成稿、补充或审校，**必须在你的群聊回复正文里明确写出对方的准确 @名字（${otherMentionsText}）** 并附上要交接的要点/产物名或问题，让用户在群对话框里直接看到你们的 @ 交流，系统会自动触发被 @ 的成员下一轮发言。若当前任务已完整交付、不需要其他成员继续，则不要 @ 其他人。`
        : `3. 当前已达本轮群聊最大接力次数（${maxHops}/${maxHops}），请基于群内已有讨论与共享产物直接交付最终成果或收尾总结，不要再 @ 其他 Bot。`,
      opts.allowPass
        ? '4. 自主沉默：当前为全员圆桌模式，如果你认为前面成员已经把问题说透、你没有新的补充视角或专业增量，请**只输出 `[PASS]`** 静默跳过，不要为了凑回复说客套话。'
        : ''
    ]
      .filter(Boolean)
      .join('\n\n')

    // Emit placeholder streaming indicator in group chat
    const effectiveModel = this.runtime.resolveEffectiveModel(speaker)
    const effectiveThinking = this.runtime.resolveEffectiveThinkingLevel(speaker)
    const msgId = `gb-${Date.now()}-${randomUUID().slice(0, 6)}`
    const botMsg: Extract<BotTimelineMessage, { kind: 'bot' }> = {
      id: msgId,
      chatId,
      kind: 'bot',
      botId: speaker.id,
      botName: speaker.name,
      content: '',
      modelLabel: this.runtime.resolveModelLabel(ctx, effectiveModel),
      thinkingLevel: effectiveThinking,
      isStreaming: true,
      createdAt: Date.now()
    }
    ctx.emit('chat_message', { chatId, message: { ...botMsg } })

    const groupWsCwd = group.defaultWorkspaceId
      ? ctx.host.listWorkspaces().find((w) => w.id === group.defaultWorkspaceId)?.path
      : undefined

    const taskPrompt = opts.nudged
      ? `以下是群聊「${group.name}」近期消息记录（按时间顺序）：\n\n${windowText || '（暂无历史消息）'}\n\n用户刚刚点名请你（${speaker.name}）基于当前群聊进展发言接话，请直接输出你要发到群里的内容：`
      : `以下是群聊「${group.name}」近期消息记录（按时间顺序）：\n\n${windowText}\n\n现在轮到你（${speaker.name}）在群里发言，请直接输出你要发到群里的内容：`

    const fillMentionedBotIds = (msg: Extract<BotTimelineMessage, { kind: 'bot' }>) => {
      const mentioned = this.extractMentionedBots(msg.content, members).filter(
        (b) => b.id !== speaker.id
      )
      msg.mentionedBotIds =
        mentioned.length > 0 ? mentioned.map((b) => b.id) : undefined
    }

    const res = await this.runtime.runSideSession(ctx, {
      bot: speaker,
      kind: 'delegation',
      title: `群聊发言 · ${group.name}`,
      taskPrompt,
      attachments: opts.attachments,
      parentChatId: chatId,
      attachCardToChat: false,
      model: effectiveModel,
      thinkingLevel: effectiveThinking,
      cwd: groupWsCwd,
      extraSystemContext: extraContext,
      subtaskDepth: 1,
      externalSignal: signal,
      streamTargetMessage: botMsg,
      onFinalizeStreamSegment: fillMentionedBotIds
    })

    const finalMsg = res.streamResult?.currentMessage ?? botMsg
    const completedMessages = res.streamResult?.completedMessages ?? []
    const curTrimmed = finalMsg.content.trim()
    const rawFinal =
      completedMessages.length > 0
        ? curTrimmed
        : (curTrimmed || res.finalText || '').trim()

    // Voluntary silence ([PASS] / [SILENT]) — remove placeholder cleanly without polluting chat history
    if (
      completedMessages.length === 0 &&
      res.status === 'completed' &&
      opts.allowPass &&
      /^\[(pass|silent)\]$/i.test(rawFinal)
    ) {
      ctx.emit('chat_message_remove', { chatId, messageId: finalMsg.id })
      return ''
    }

    const producedMessages: Array<Extract<BotTimelineMessage, { kind: 'bot' }>> = [
      ...completedMessages
    ]

    if (
      completedMessages.length > 0 &&
      !rawFinal &&
      (res.status === 'completed' || res.status === 'aborted')
    ) {
      ctx.emit('chat_message_remove', { chatId, messageId: finalMsg.id })
    } else {
      finalMsg.isStreaming = false
      finalMsg.completedAt = Date.now()
      finalMsg.modelLabel = res.helper.modelLabel ?? finalMsg.modelLabel
      if (res.status === 'aborted') {
        finalMsg.content = rawFinal || '（已中止发言）'
      } else if (res.status === 'failed') {
        finalMsg.error = res.errorMessage
        finalMsg.content = rawFinal || `发言失败：${res.errorMessage || '未知错误'}`
      } else {
        finalMsg.content = rawFinal || '（无回复内容）'
      }

      fillMentionedBotIds(finalMsg)
      this.storage.appendChatMessage(chatId, finalMsg)
      ctx.emit('chat_message_update', { chatId, message: finalMsg })
      producedMessages.push(finalMsg)
    }

    const lastMsg = producedMessages[producedMessages.length - 1] ?? finalMsg
    const combinedContent = producedMessages
      .map((m) => m.content.trim())
      .filter(Boolean)
      .join('\n\n')

    // Emit group notification when completed
    if (res.status === 'completed' && lastMsg) {
      this.callbacks.onNotification({
        notificationId: `grp-${lastMsg.id}`,
        botId: speaker.id,
        botName: speaker.name,
        chatId,
        chatType: 'group',
        chatTitle: group.name,
        kind: 'group_update',
        urgency: 'low',
        title: `${speaker.name} 在「${group.name}」发言`,
        summary: lastMsg.content.slice(0, 400),
        forwardToFeishu: group.forwardToFeishu,
        timestamp: Date.now()
      })
    }

    return combinedContent
  }

  private formatGroupWindow(messages: BotTimelineMessage[]): string {
    const lines: string[] = []
    for (const msg of messages) {
      const ts = new Date(msg.createdAt).toLocaleTimeString('zh-CN', {
        hour: '2-digit',
        minute: '2-digit'
      })
      if (msg.kind === 'user') {
        const attNotes = (msg.attachments ?? []).map((att) =>
          att.path ? `[附件文件: ${att.name} (${att.path})]` : `[附件: ${att.name}]`
        )
        const body = [msg.content.trim(), ...attNotes].filter(Boolean).join('\n')
        lines.push(`[${ts}][用户] ${body}`)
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
