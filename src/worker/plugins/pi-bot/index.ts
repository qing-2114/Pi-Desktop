import { randomUUID } from 'node:crypto'
import type { Attachment } from '../../../shared/models'
import type { WorkerPlugin, WorkerPluginContext } from '../../../shared/plugin-types'
import type { AppEvent } from '../../../shared/protocol'
import {
  CHIEF_BOT_ID,
  dmChatId,
  groupChatId,
  type BotCreateInput,
  type BotDetailPayload,
  type BotEventTrigger,
  type BotEventTriggerCreateInput,
  type BotGroup,
  type BotGroupCreateInput,
  type BotGroupMode,
  type BotGroupUpdateInput,
  type BotNotificationPayload,
  type BotProfile,
  type BotRoutine,
  type BotRoutineCreateInput,
  type BotUpdateInput,
  type GroupArtifactSummary,
  type PiBotConfig,
  type PiBotQuietHours,
  type PiBotSnapshot
} from '../../../shared/pi-bot-types'
import { createPiBotTools } from './bot-tools'
import { BotEventTriggerEngine } from './event-triggers'
import { GroupOrchestrator } from './group-orchestrator'
import { BotMemoryManager } from './memory-manager'
import { BotScheduler } from './scheduler'
import { DEFAULT_PI_BOT_CONFIG, generateRandomAvatar, PiBotStorage } from './storage'
import { BotThreadRuntime } from './thread-runtime'

function parseHHMM(raw: string): number {
  const [hStr, mStr] = raw.trim().split(':')
  const h = Math.min(23, Math.max(0, Number.parseInt(hStr ?? '0', 10) || 0))
  const m = Math.min(59, Math.max(0, Number.parseInt(mStr ?? '0', 10) || 0))
  return h * 60 + m
}

function isInQuietHours(qh: PiBotQuietHours, now = new Date()): boolean {
  if (!qh.enabled) return false
  const cur = now.getHours() * 60 + now.getMinutes()
  const start = parseHHMM(qh.start)
  const end = parseHHMM(qh.end)
  if (start === end) return false
  if (start < end) {
    return cur >= start && cur < end
  }
  // Crosses midnight, e.g. 23:00 - 08:30
  return cur >= start || cur < end
}

export function createPiBotWorkerPlugin(): WorkerPlugin {
  let pluginCtx: WorkerPluginContext | null = null
  let isActive = false
  let storage: PiBotStorage | null = null
  let memory: BotMemoryManager | null = null
  let runtime: BotThreadRuntime | null = null
  let groupOrchestrator: GroupOrchestrator | null = null
  let scheduler: BotScheduler | null = null
  let eventTriggers: BotEventTriggerEngine | null = null

  let config: PiBotConfig = { ...DEFAULT_PI_BOT_CONFIG }
  let bots: BotProfile[] = []
  let groups: BotGroup[] = []
  let routines: BotRoutine[] = []
  let triggers: BotEventTrigger[] = []
  let unreadCounts: Record<string, number> = {}

  const ensureInitialized = (ctx: WorkerPluginContext): void => {
    pluginCtx = ctx
    if (storage && memory && runtime && groupOrchestrator && scheduler && eventTriggers) return

    storage = new PiBotStorage(ctx.pluginDataDir)
    memory = new BotMemoryManager(storage)
    config = storage.loadConfig()
    storage.ensureChiefBot()
    bots = storage.loadBots()
    groups = storage.loadGroups()
    routines = storage.loadRoutines()
    triggers = storage.loadTriggers()
    unreadCounts = storage.loadUnreadCounts()

    runtime = new BotThreadRuntime(storage, memory, {
      getConfig: () => config,
      listBots: () => bots,
      getBot: (id) => bots.find((b) => b.id === id),
      getChiefBot: () => bots.find((b) => b.isChief || b.id === CHIEF_BOT_ID),
      updateBotInternal: (botId, updater) => {
        const idx = bots.findIndex((b) => b.id === botId)
        if (idx >= 0) {
          bots[idx] = updater(bots[idx])
          storage?.saveBots(bots)
        }
      },
      onNotification: (payload) => dispatchNotification(payload),
      onStateChanged: () => emitSnapshot()
    })

    groupOrchestrator = new GroupOrchestrator(storage, memory, runtime, {
      getConfig: () => config,
      getGroup: (id) => groups.find((g) => g.id === id),
      getBot: (id) => bots.find((b) => b.id === id),
      onNotification: (payload) => dispatchNotification(payload),
      onStateChanged: () => emitSnapshot()
    })

    scheduler = new BotScheduler(storage, memory, runtime, {
      getConfig: () => config,
      getRoutines: () => routines,
      updateRoutineInternal: (routineId, updater) => {
        const idx = routines.findIndex((r) => r.id === routineId)
        if (idx >= 0) {
          routines[idx] = updater(routines[idx])
          storage?.saveRoutines(routines)
        }
      },
      getBot: (id) => bots.find((b) => b.id === id),
      getGroup: (id) => groups.find((g) => g.id === id),
      onNotification: (payload) => dispatchNotification(payload),
      onStateChanged: () => emitSnapshot()
    })

    eventTriggers = new BotEventTriggerEngine(storage, memory, runtime, {
      getConfig: () => config,
      getTriggers: () => triggers,
      updateTriggerInternal: (triggerId, updater) => {
        const idx = triggers.findIndex((t) => t.id === triggerId)
        if (idx >= 0) {
          triggers[idx] = updater(triggers[idx])
          storage?.saveTriggers(triggers)
        }
      },
      getBot: (id) => bots.find((b) => b.id === id),
      getGroup: (id) => groups.find((g) => g.id === id),
      onNotification: (payload) => dispatchNotification(payload),
      onStateChanged: () => emitSnapshot()
    })
  }

  const buildSnapshot = (): PiBotSnapshot => {
    const chatIds = [
      ...bots.map((b) => dmChatId(b.id)),
      ...groups.map((g) => groupChatId(g.id))
    ]
    const groupArtifactsByGroup: Record<string, GroupArtifactSummary[]> = {}
    if (storage) {
      for (const g of groups) {
        groupArtifactsByGroup[g.id] = storage.listGroupArtifacts(g.id)
      }
    }
    return {
      config: structuredClone(config),
      bots: [...bots].sort((a, b) => {
        if (Boolean(a.isChief) !== Boolean(b.isChief)) return a.isChief ? -1 : 1
        if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1
        return a.createdAt - b.createdAt
      }),
      groups: [...groups].sort((a, b) => b.updatedAt - a.updatedAt),
      routines: [...routines].sort((a, b) => b.createdAt - a.createdAt),
      triggers: [...triggers].sort((a, b) => b.createdAt - a.createdAt),
      webhookServer: eventTriggers?.getWebhookServerState() ?? {
        running: false,
        port: config.webhookServerPort || 19820,
        baseUrl: `http://127.0.0.1:${config.webhookServerPort || 19820}`,
        activeWebhooks: triggers.filter((t) => t.enabled && t.type === 'webhook').length
      },
      runtimeStates: runtime?.getRuntimeStates() ?? {},
      chatPreviews: storage?.buildChatPreviews(chatIds, unreadCounts) ?? {},
      unreadCounts: { ...unreadCounts },
      contextUsageByBot: runtime?.getContextUsages() ?? {},
      groupArtifactsByGroup,
      sharedUserProfile: storage?.readUserProfile() ?? ''
    }
  }

  const emitSnapshot = (): void => {
    pluginCtx?.emit('snapshot_updated', buildSnapshot())
  }

  const incrementUnread = (chatId: string): void => {
    unreadCounts[chatId] = (unreadCounts[chatId] ?? 0) + 1
    storage?.saveUnreadCounts(unreadCounts)
  }

  const dispatchNotification = (payload: BotNotificationPayload): void => {
    incrementUnread(payload.chatId)
    emitSnapshot()

    const isDirectReply =
      payload.kind === 'reply' || payload.kind === 'group_update'
    const quiet = !isDirectReply && isInQuietHours(config.quietHours)
    const canAlert =
      !quiet || (payload.urgency === 'high' && config.quietHours.allowHighUrgencyBypass)

    if (!canAlert) return

    // 1. Emit standard plugin.event `bot.notification` (consumed by pi-im for Feishu slacking card + frontend toast)
    const effectivePayload: BotNotificationPayload = {
      ...payload,
      forwardToFeishu:
        payload.forwardToFeishu && config.enableFeishuForwardOnSlacking,
      forceForward:
        !isDirectReply &&
        payload.urgency === 'high' &&
        config.quietHours.allowHighUrgencyBypass
    }
    pluginCtx?.emit('bot.notification', effectivePayload)

    // 2. Native Electron desktop notification (click jumps directly to this Bot/Group chat)
    if (config.enableDesktopNotifications && pluginCtx && !isDirectReply) {
      pluginCtx.host.notifyDesktop({
        title: effectivePayload.title || `${effectivePayload.botName} 发来提醒`,
        body: effectivePayload.summary.slice(0, 180),
        pluginId: 'pi-bot',
        navigateTo: {
          mainViewId: 'pi-bot:bots',
          chatId: effectivePayload.chatId,
          botId: effectivePayload.botId
        }
      })
    }
  }

  const createBotInternal = (input: BotCreateInput): BotProfile => {
    if (!storage) throw new Error('pi-bot 尚未初始化')
    const now = Date.now()
    const id = `bot-${randomUUID().slice(0, 8)}`
    const name = input.name.trim()
    if (!name) throw new Error('Bot 名称不能为空')

    const bot: BotProfile = {
      id,
      name,
      roleSummary: input.roleSummary?.trim() || `${name} 专属助手`,
      isChief: false,
      pinned: false,
      avatar: input.avatar ?? generateRandomAvatar(`${name}-${now}`),
      defaultModel: input.defaultModel ?? null,
      defaultThinkingLevel:
        input.defaultThinkingLevel !== undefined ? input.defaultThinkingLevel : null,
      allowCrossModelSubtask: false,
      allowedSubtaskModels: input.allowedSubtaskModels ?? [],
      maxSubtasksPerTurn: Math.min(8, Math.max(1, input.maxSubtasksPerTurn ?? 3)),
      defaultWorkspaceId: input.defaultWorkspaceId || undefined,
      forwardToFeishu: input.forwardToFeishu ?? true,
      createdAt: now,
      updatedAt: now
    }

    storage.getBotDir(bot.id)
    storage.writePersona(bot.id, input.persona?.trim() || `你是「${bot.name}」，${bot.roleSummary}。`)
    storage.saveMemories(bot.id, [])
    bots = [...bots, bot]
    storage.saveBots(bots)
    emitSnapshot()
    return bot
  }

  const updateBotInternal = async (
    botId: string,
    patch: BotUpdateInput
  ): Promise<BotProfile> => {
    if (!storage) throw new Error('pi-bot 尚未初始化')
    const idx = bots.findIndex((b) => b.id === botId)
    if (idx === -1) throw new Error(`未找到 Bot：${botId}`)

    const cur = bots[idx]
    let needInvalidate = false
    if (patch.persona !== undefined) {
      storage.writePersona(botId, patch.persona)
      needInvalidate = true
    }

    const updated: BotProfile = {
      ...cur,
      name: patch.name !== undefined ? patch.name.trim() || cur.name : cur.name,
      roleSummary:
        patch.roleSummary !== undefined ? patch.roleSummary.trim() : cur.roleSummary,
      avatar: patch.avatar !== undefined ? patch.avatar : cur.avatar,
      defaultModel:
        patch.defaultModel !== undefined ? patch.defaultModel : cur.defaultModel,
      defaultThinkingLevel:
        patch.defaultThinkingLevel !== undefined
          ? patch.defaultThinkingLevel
          : cur.defaultThinkingLevel,
      allowCrossModelSubtask:
        patch.allowCrossModelSubtask !== undefined
          ? patch.allowCrossModelSubtask
          : cur.allowCrossModelSubtask,
      allowedSubtaskModels:
        patch.allowedSubtaskModels !== undefined
          ? patch.allowedSubtaskModels
          : cur.allowedSubtaskModels,
      maxSubtasksPerTurn:
        patch.maxSubtasksPerTurn !== undefined
          ? Math.min(8, Math.max(1, patch.maxSubtasksPerTurn))
          : cur.maxSubtasksPerTurn,
      defaultWorkspaceId:
        patch.defaultWorkspaceId !== undefined
          ? patch.defaultWorkspaceId || undefined
          : cur.defaultWorkspaceId,
      forwardToFeishu:
        patch.forwardToFeishu !== undefined
          ? patch.forwardToFeishu
          : cur.forwardToFeishu,
      pinned:
        cur.isChief ? true : patch.pinned !== undefined ? patch.pinned : cur.pinned,
      updatedAt: Date.now()
    }

    if (
      patch.allowCrossModelSubtask !== undefined ||
      patch.defaultWorkspaceId !== undefined
    ) {
      needInvalidate = true
    }

    bots[idx] = updated
    storage.saveBots(bots)

    if (needInvalidate && pluginCtx && runtime) {
      await runtime.invalidateBotSessionHandle(pluginCtx, botId, false)
    }

    emitSnapshot()
    return updated
  }

  const deleteBotInternal = async (
    botId: string
  ): Promise<{ deleted: boolean; bot?: BotProfile }> => {
    if (!storage || !runtime) throw new Error('pi-bot 尚未初始化')
    const target = bots.find((b) => b.id === botId)
    if (!target) return { deleted: false }
    if (target.id === CHIEF_BOT_ID || target.isChief) {
      throw new Error('主管 Bot 不可删除，但你可以修改它的名称、头像、人设或模型')
    }
    if (pluginCtx) {
      await runtime.abortDm(pluginCtx, botId)
      if (target.activeSessionId) {
        await pluginCtx.host.deleteSession(target.activeSessionId).catch(() => {})
      }
    }
    bots = bots.filter((b) => b.id !== botId)
    storage.saveBots(bots)
    // Remove bot from any groups and routines
    groups = groups.map((g) => ({
      ...g,
      memberBotIds: g.memberBotIds.filter((id) => id !== botId)
    }))
    storage.saveGroups(groups)
    routines = routines.filter((r) => r.botId !== botId)
    storage.saveRoutines(routines)
    triggers = triggers.filter((t) => t.botId !== botId)
    storage.saveTriggers(triggers)
    eventTriggers?.sync()
    delete unreadCounts[dmChatId(botId)]
    storage.saveUnreadCounts(unreadCounts)
    storage.deleteBotData(botId)
    emitSnapshot()
    return { deleted: true, bot: target }
  }

  const createGroupInternal = (input: BotGroupCreateInput): BotGroup => {
    if (!storage) throw new Error('pi-bot 尚未初始化')
    const name = input.name.trim()
    if (!name) throw new Error('群聊名称不能为空')
    const validMembers = Array.from(
      new Set(
        (input.memberBotIds ?? []).filter((id) => bots.some((b) => b.id === id))
      )
    )
    if (validMembers.length === 0) {
      throw new Error('请至少选择一位 Bot 加入群聊')
    }
    const now = Date.now()
    const mode: BotGroupMode =
      input.mode ?? (input.autoRoute === false ? 'mention_only' : 'relay')
    const group: BotGroup = {
      id: `grp-${randomUUID().slice(0, 8)}`,
      name,
      description: input.description?.trim() || undefined,
      sop: input.sop?.trim() || undefined,
      memberBotIds: validMembers,
      mode,
      maxHops: Math.min(5, Math.max(1, input.maxHops ?? 5)),
      autoRoute: mode !== 'mention_only',
      forwardToFeishu: input.forwardToFeishu ?? true,
      defaultWorkspaceId: input.defaultWorkspaceId || undefined,
      createdAt: now,
      updatedAt: now
    }
    groups = [group, ...groups]
    storage.saveGroups(groups)

    const chatId = groupChatId(group.id)
    const memberNames = validMembers
      .map((id) => bots.find((b) => b.id === id)?.name)
      .filter(Boolean)
      .join('、')
    storage.appendChatMessage(chatId, {
      id: `sys-grp-${now}`,
      chatId,
      kind: 'system',
      content: `群聊「${group.name}」已创建，成员：${memberNames}。可用 @Bot 定向提问，或直接发言由路由器自动安排最合适的 Bot 回复。`,
      createdAt: now
    })

    emitSnapshot()
    return group
  }

  const updateGroupInternal = (
    groupId: string,
    patch: BotGroupUpdateInput
  ): BotGroup => {
    if (!storage) throw new Error('pi-bot 尚未初始化')
    const idx = groups.findIndex((g) => g.id === groupId)
    if (idx === -1) throw new Error(`未找到群聊：${groupId}`)
    const cur = groups[idx]
    const nextMembers = patch.memberBotIds
      ? Array.from(
          new Set(patch.memberBotIds.filter((id) => bots.some((b) => b.id === id)))
        )
      : cur.memberBotIds
    const nextMode: BotGroupMode =
      patch.mode !== undefined
        ? patch.mode
        : patch.autoRoute !== undefined
          ? patch.autoRoute
            ? 'relay'
            : 'mention_only'
          : (cur.mode ?? (cur.autoRoute === false ? 'mention_only' : 'relay'))
    groups[idx] = {
      ...cur,
      name: patch.name !== undefined ? patch.name.trim() || cur.name : cur.name,
      description:
        patch.description !== undefined
          ? patch.description.trim() || undefined
          : cur.description,
      sop: patch.sop !== undefined ? patch.sop.trim() || undefined : cur.sop,
      memberBotIds: nextMembers,
      mode: nextMode,
      maxHops:
        patch.maxHops !== undefined
          ? Math.min(5, Math.max(1, patch.maxHops))
          : cur.maxHops,
      autoRoute: nextMode !== 'mention_only',
      forwardToFeishu:
        patch.forwardToFeishu !== undefined
          ? patch.forwardToFeishu
          : cur.forwardToFeishu,
      defaultWorkspaceId:
        patch.defaultWorkspaceId !== undefined
          ? patch.defaultWorkspaceId || undefined
          : cur.defaultWorkspaceId,
      updatedAt: Date.now()
    }
    storage.saveGroups(groups)
    emitSnapshot()
    return groups[idx]
  }

  const deleteGroupInternal = (
    groupId: string
  ): { deleted: boolean; group?: BotGroup } => {
    if (!storage || !groupOrchestrator) throw new Error('pi-bot 尚未初始化')
    const target = groups.find((g) => g.id === groupId)
    if (!target) return { deleted: false }
    groupOrchestrator.abortGroup(groupId)
    groups = groups.filter((g) => g.id !== groupId)
    storage.saveGroups(groups)
    delete unreadCounts[groupChatId(groupId)]
    storage.saveUnreadCounts(unreadCounts)
    storage.deleteGroupData(groupId)
    emitSnapshot()
    return { deleted: true, group: target }
  }

  const manageGroupMembersInternal = (
    groupId: string,
    addBotIds?: string[],
    removeBotIds?: string[]
  ): BotGroup => {
    if (!storage) throw new Error('pi-bot 尚未初始化')
    const idx = groups.findIndex((g) => g.id === groupId)
    if (idx === -1) throw new Error(`未找到群聊：${groupId}`)
    const set = new Set(groups[idx].memberBotIds)
    for (const id of addBotIds ?? []) {
      if (bots.some((b) => b.id === id)) set.add(id)
    }
    for (const id of removeBotIds ?? []) {
      set.delete(id)
    }
    groups[idx] = {
      ...groups[idx],
      memberBotIds: Array.from(set),
      updatedAt: Date.now()
    }
    storage.saveGroups(groups)
    emitSnapshot()
    return groups[idx]
  }

  const createRoutineInternal = (input: BotRoutineCreateInput): BotRoutine => {
    if (!storage) throw new Error('pi-bot 尚未初始化')
    if (!bots.some((b) => b.id === input.botId)) {
      throw new Error(`未找到目标 Bot：${input.botId}`)
    }
    const now = Date.now()
    const routine: BotRoutine = {
      id: `rtn-${randomUUID().slice(0, 8)}`,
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
          ? (input.cronExpr?.trim() || '0 9 * * *')
          : undefined,
      prompt: input.prompt.trim(),
      model: input.model ?? null,
      thinkingLevel: input.thinkingLevel ?? undefined,
      minScore:
        input.kind === 'proactive'
          ? Math.min(10, Math.max(1, input.minScore ?? config.defaultProactiveMinScore))
          : undefined,
      cooldownMinutes:
        input.kind === 'proactive'
          ? Math.max(5, input.cooldownMinutes ?? config.defaultProactiveCooldownMinutes)
          : undefined,
      dailyCap:
        input.kind === 'proactive'
          ? Math.max(1, input.dailyCap ?? config.defaultProactiveDailyCap)
          : undefined,
      forwardToFeishu: input.forwardToFeishu ?? true,
      createdAt: now,
      updatedAt: now
    }
    routines = [routine, ...routines]
    storage.saveRoutines(routines)
    emitSnapshot()
    return routine
  }

  const toggleRoutineInternal = (routineId: string, enabled: boolean): BotRoutine => {
    if (!storage) throw new Error('pi-bot 尚未初始化')
    const idx = routines.findIndex((r) => r.id === routineId)
    if (idx === -1) throw new Error(`未找到规则：${routineId}`)
    routines[idx] = {
      ...routines[idx],
      enabled,
      updatedAt: Date.now()
    }
    storage.saveRoutines(routines)
    emitSnapshot()
    return routines[idx]
  }

  const createTriggerInternal = (input: BotEventTriggerCreateInput): BotEventTrigger => {
    if (!storage) throw new Error('pi-bot 尚未初始化')
    if (!bots.some((b) => b.id === input.botId)) {
      throw new Error(`未找到目标 Bot：${input.botId}`)
    }
    const now = Date.now()
    const id = `trg-${randomUUID().slice(0, 8)}`
    const cleanSlug = input.webhookSlug
      ? input.webhookSlug
          .trim()
          .toLowerCase()
          .replace(/^\/+|\/+$/g, '')
          .replace(/[^a-z0-9_-]+/g, '-')
          .slice(0, 64)
      : undefined

    const trigger: BotEventTrigger = {
      id,
      botId: input.botId,
      targetChatId: input.targetChatId || dmChatId(input.botId),
      name: input.name.trim() || '未命名事件触发器',
      type: input.type,
      enabled: input.enabled ?? true,
      prompt: input.prompt.trim(),
      webhookSlug: input.type === 'webhook' ? cleanSlug || id : undefined,
      webhookSecret:
        input.type === 'webhook' ? input.webhookSecret?.trim() || undefined : undefined,
      watchPath:
        input.type === 'file_change' ? input.watchPath?.trim() || undefined : undefined,
      fileFilter:
        input.type === 'file_change' ? input.fileFilter?.trim() || undefined : undefined,
      repoPath:
        input.type === 'git_commit' ? input.repoPath?.trim() || undefined : undefined,
      workspaceId: input.workspaceId?.trim() || undefined,
      sessionStatuses:
        input.type === 'session_done'
          ? input.sessionStatuses?.length
            ? input.sessionStatuses
            : ['done', 'error']
          : undefined,
      useValueGate: Boolean(input.useValueGate),
      minScore: input.useValueGate
        ? Math.min(10, Math.max(1, input.minScore ?? config.defaultProactiveMinScore))
        : undefined,
      cooldownSeconds: Math.max(5, Number(input.cooldownSeconds ?? 30) || 30),
      model: input.model ?? null,
      thinkingLevel: input.thinkingLevel,
      forwardToFeishu: input.forwardToFeishu ?? true,
      reportToChief: Boolean(input.reportToChief),
      triggerCount: 0,
      createdAt: now,
      updatedAt: now
    }
    triggers = [trigger, ...triggers]
    storage.saveTriggers(triggers)
    eventTriggers?.sync()
    emitSnapshot()
    return trigger
  }

  const toggleTriggerInternal = (triggerId: string, enabled: boolean): BotEventTrigger => {
    if (!storage) throw new Error('pi-bot 尚未初始化')
    const idx = triggers.findIndex((t) => t.id === triggerId)
    if (idx === -1) throw new Error(`未找到事件触发器：${triggerId}`)
    triggers[idx] = {
      ...triggers[idx],
      enabled,
      updatedAt: Date.now()
    }
    storage.saveTriggers(triggers)
    eventTriggers?.sync()
    emitSnapshot()
    return triggers[idx]
  }

  const deleteTriggerInternal = (
    triggerId: string
  ): { deleted: boolean; trigger?: BotEventTrigger } => {
    if (!storage) throw new Error('pi-bot 尚未初始化')
    const target = triggers.find((t) => t.id === triggerId)
    if (!target) return { deleted: false }
    triggers = triggers.filter((t) => t.id !== triggerId)
    storage.saveTriggers(triggers)
    eventTriggers?.sync()
    emitSnapshot()
    return { deleted: true, trigger: target }
  }

  // Lazy-proxy tools so tools array is registered immediately at WorkerPluginHost boot
  // while delegating safely to initialized runtime/memory instances.
  const tools = createPiBotTools({
    getPluginCtx: () => pluginCtx,
    runtime: new Proxy({} as BotThreadRuntime, {
      get(_target, prop) {
        if (!runtime) return undefined
        const val = (runtime as unknown as Record<PropertyKey, unknown>)[prop]
        return typeof val === 'function' ? val.bind(runtime) : val
      }
    }),
    memory: new Proxy({} as BotMemoryManager, {
      get(_target, prop) {
        if (!memory) return undefined
        const val = (memory as unknown as Record<PropertyKey, unknown>)[prop]
        return typeof val === 'function' ? val.bind(memory) : val
      }
    }),
    listBots: () => bots,
    getBot: (id) => bots.find((b) => b.id === id),
    readBotPersona: (botId) => storage?.readPersona(botId) ?? '',
    createBot: (input) => createBotInternal(input),
    updateBot: (botId, patch) => updateBotInternal(botId, patch),
    deleteBot: (botId) => deleteBotInternal(botId),
    listGroups: () => groups,
    getGroup: (id) => groups.find((g) => g.id === id),
    createGroup: (input) => createGroupInternal(input),
    updateGroup: (groupId, patch) => updateGroupInternal(groupId, patch),
    deleteGroup: (groupId) => deleteGroupInternal(groupId),
    manageGroupMembers: (groupId, addIds, removeIds) =>
      manageGroupMembersInternal(groupId, addIds, removeIds),
    isGroupRunning: (groupId) => groupOrchestrator?.isGroupRunning(groupId) ?? false,
    sendGroupMessage: (ctx, groupId, text, mentionedBotIds, senderBot) => {
      if (!groupOrchestrator) throw new Error('pi-bot 尚未初始化')
      return groupOrchestrator.sendGroupMessage(
        ctx,
        groupId,
        text,
        mentionedBotIds,
        undefined,
        { senderBot }
      )
    },
    readChatMessages: (chatId, limit) => storage?.readChatMessages(chatId, limit) ?? [],
    listRoutines: () => routines,
    createRoutine: (input) => createRoutineInternal(input),
    toggleRoutine: (routineId, enabled) => toggleRoutineInternal(routineId, enabled),
    listTriggers: () => triggers,
    createTrigger: (input) => createTriggerInternal(input),
    toggleTrigger: (triggerId, enabled) => toggleTriggerInternal(triggerId, enabled),
    deleteTrigger: (triggerId) => deleteTriggerInternal(triggerId),
    getWebhookBaseUrl: () =>
      eventTriggers?.getWebhookServerState().baseUrl ??
      `http://127.0.0.1:${config.webhookServerPort || 19820}`,
    emitNotification: (payload) => dispatchNotification(payload),
    listGroupArtifacts: (groupId) => storage?.listGroupArtifacts(groupId) ?? [],
    readGroupArtifact: (groupId, slug) => storage?.readGroupArtifact(groupId, slug) ?? null,
    writeGroupArtifact: (groupId, slug, content) => {
      if (!storage) throw new Error('pi-bot 尚未初始化')
      const summary = storage.writeGroupArtifact(groupId, slug, content)
      emitSnapshot()
      return summary
    }
  })

  return {
    manifest: {
      id: 'pi-bot',
      name: 'Pi-Bot 智能体团队 (pi-bot)',
      version: '0.1.0',
      description:
        '飞书风 Bots 工作区：内置日常主管 Bot，支持自定义多 Bot、几何动态头像、隔离四层记忆、跨模型子会话攻坚、群聊协作、定时例程、Muse 主动发现与摸鱼飞书卡片联动。',
      author: 'Pi-App',
      defaultEnabled: true
    },

    tools,

    // Hard isolation guard #1: NEVER inject anything into desktop or feishu sessions!
    systemPromptSection(_cwd, meta) {
      if (meta?.source !== 'pi-bot') return undefined
      return undefined
    },

    async onActivate(ctx) {
      isActive = true
      ensureInitialized(ctx)
      runtime?.startIdleReaper(() => (isActive ? pluginCtx : null))
      scheduler?.start(() => (isActive ? pluginCtx : null))
      eventTriggers?.start(() => (isActive ? pluginCtx : null))
      emitSnapshot()
    },

    async onDeactivate() {
      isActive = false
      scheduler?.stop()
      eventTriggers?.stop()
      groupOrchestrator?.abortAll()
      await runtime?.disposeAll(pluginCtx)
    },

    onEvent(event: AppEvent, ctx: WorkerPluginContext) {
      if (!isActive) return
      pluginCtx = ctx
      runtime?.handleAppEvent(event, ctx)
      eventTriggers?.handleAppEvent(event, ctx)
    },

    actions: {
      async getSnapshot(_payload, ctx) {
        ensureInitialized(ctx)
        return buildSnapshot()
      },

      async getChatMessages(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { chatId?: string; limit?: number }
        if (!p.chatId) return []
        const persisted = storage!.readChatMessages(p.chatId, p.limit ?? 200)
        const active = runtime?.getActiveStreamingMessages(p.chatId) ?? []
        if (active.length === 0) return persisted
        const seen = new Set(persisted.map((m) => m.id))
        return [...persisted, ...active.filter((m) => !seen.has(m.id))]
      },

      async markChatRead(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { chatId?: string }
        if (p.chatId && unreadCounts[p.chatId]) {
          delete unreadCounts[p.chatId]
          storage!.saveUnreadCounts(unreadCounts)
          emitSnapshot()
        }
        return { ok: true }
      },

      async clearChat(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { chatId?: string }
        if (!p.chatId) return { ok: false }
        storage!.clearChatMessages(p.chatId)
        ctx.emit('chat_cleared', { chatId: p.chatId })
        emitSnapshot()
        return { ok: true }
      },

      async getBotDetail(payload, ctx): Promise<BotDetailPayload> {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { botId?: string }
        const bot = bots.find((b) => b.id === p.botId)
        if (!bot) throw new Error(`未找到 Bot：${p.botId}`)
        return {
          bot,
          persona: storage!.readPersona(bot.id),
          memories: memory!.listMemories(bot.id),
          notes: memory!.listNotes(bot.id),
          journal: memory!.readJournal(bot.id, 30),
          routines: routines.filter((r) => r.botId === bot.id),
          triggers: triggers.filter((t) => t.botId === bot.id),
          contextUsage: runtime!.getContextUsages()[bot.id]
        }
      },

      async createBot(payload, ctx) {
        ensureInitialized(ctx)
        return createBotInternal((payload ?? {}) as BotCreateInput)
      },

      async updateBot(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { botId: string; patch: BotUpdateInput }
        return updateBotInternal(p.botId, p.patch ?? {})
      },

      async deleteBot(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { botId?: string }
        await deleteBotInternal(String(p.botId ?? ''))
        return { ok: true }
      },

      async uploadBotAvatar(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { botId: string; dataUrl: string }
        const saved = storage!.saveBotAvatarImage(p.botId, p.dataUrl)
        const cur = bots.find((b) => b.id === p.botId)
        const fallback =
          cur?.avatar.mode === 'geometric'
            ? {
                shape: cur.avatar.shape,
                palette: cur.avatar.palette,
                eyes: cur.avatar.eyes,
                accessory: cur.avatar.accessory,
                seed: cur.avatar.seed
              }
            : cur?.avatar.fallback
        return updateBotInternal(p.botId, {
          avatar: {
            mode: 'image',
            fileName: saved.fileName,
            imageDataUrl: saved.dataUrl,
            fallback
          }
        })
      },

      async sendDm(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as {
          botId: string
          text: string
          attachments?: Attachment[]
        }
        const res = await runtime!.sendDmMessage(
          ctx,
          p.botId,
          p.text ?? '',
          p.attachments
        )
        return { ok: true, ...res }
      },

      async abortDm(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { botId: string }
        await runtime!.abortDm(ctx, p.botId)
        return { ok: true }
      },

      async rotateBotContext(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { botId: string }
        return runtime!.rotateBotContext(ctx, p.botId, 'manual')
      },

      async abortHelper(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { helperId: string }
        const ok = await runtime!.abortHelper(p.helperId)
        return { ok }
      },

      // Memories & Notes
      async upsertMemory(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as {
          botId: string
          id?: string
          content: string
          tags?: string[]
          pinned?: boolean
        }
        const item = memory!.upsertMemory(p.botId, {
          id: p.id,
          content: p.content,
          tags: p.tags,
          pinned: p.pinned,
          source: 'manual'
        })
        await runtime!.invalidateBotSessionHandle(ctx, p.botId, false)
        const all = memory!.listMemories(p.botId)
        ctx.emit('bot_memories_updated', { botId: p.botId, memories: all })
        return { item, memories: all }
      },

      async deleteMemory(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { botId: string; memoryId: string }
        memory!.deleteMemory(p.botId, p.memoryId)
        await runtime!.invalidateBotSessionHandle(ctx, p.botId, false)
        const all = memory!.listMemories(p.botId)
        ctx.emit('bot_memories_updated', { botId: p.botId, memories: all })
        return { memories: all }
      },

      async clearMemories(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { botId: string }
        memory!.clearMemories(p.botId)
        await runtime!.invalidateBotSessionHandle(ctx, p.botId, false)
        ctx.emit('bot_memories_updated', { botId: p.botId, memories: [] })
        return { memories: [] }
      },

      async consolidateMemories(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { botId?: string }
        const botId = String(p.botId ?? '').trim()
        if (!botId) throw new Error('缺少 botId')
        return runtime!.consolidateBotMemories(ctx, botId, 'manual')
      },

      async readNote(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { botId: string; slug: string }
        return memory!.readNote(p.botId, p.slug)
      },

      async writeNote(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { botId: string; slug: string; content: string }
        const summary = memory!.writeNote(p.botId, p.slug, p.content)
        return { summary, notes: memory!.listNotes(p.botId) }
      },

      async deleteNote(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { botId: string; slug: string }
        memory!.deleteNote(p.botId, p.slug)
        return { notes: memory!.listNotes(p.botId) }
      },

      // Groups
      async createGroup(payload, ctx) {
        ensureInitialized(ctx)
        return createGroupInternal((payload ?? {}) as BotGroupCreateInput)
      },

      async updateGroup(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { groupId: string; patch: BotGroupUpdateInput }
        return updateGroupInternal(p.groupId, p.patch ?? {})
      },

      async deleteGroup(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { groupId: string }
        deleteGroupInternal(p.groupId)
        return { ok: true }
      },

      async sendGroupMessage(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as {
          groupId: string
          text: string
          mentionedBotIds?: string[]
          attachments?: Attachment[]
        }
        // Run async so IPC returns promptly and streaming events flow cleanly
        void groupOrchestrator!
          .sendGroupMessage(
            ctx,
            p.groupId,
            p.text ?? '',
            p.mentionedBotIds,
            p.attachments
          )
          .catch((err) => {
            console.error('[pi-bot] sendGroupMessage error:', err)
          })
        return { ok: true }
      },

      async abortGroup(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { groupId: string }
        groupOrchestrator!.abortGroup(p.groupId)
        return { ok: true }
      },

      async nudgeGroupBot(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { groupId: string; botId: string }
        if (!p.groupId || !p.botId) throw new Error('缺少 groupId 或 botId')
        void groupOrchestrator!
          .nudgeBot(ctx, p.groupId, p.botId)
          .catch((err) => {
            console.error('[pi-bot] nudgeGroupBot error:', err)
          })
        return { ok: true }
      },

      // Group Shared Artifacts
      async listGroupArtifacts(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { groupId: string }
        return storage!.listGroupArtifacts(p.groupId)
      },

      async readGroupArtifact(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { groupId: string; slug: string }
        return storage!.readGroupArtifact(p.groupId, p.slug)
      },

      async writeGroupArtifact(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { groupId: string; slug: string; content: string }
        const summary = storage!.writeGroupArtifact(p.groupId, p.slug, p.content)
        emitSnapshot()
        return { summary, artifacts: storage!.listGroupArtifacts(p.groupId) }
      },

      async deleteGroupArtifact(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { groupId: string; slug: string }
        storage!.deleteGroupArtifact(p.groupId, p.slug)
        emitSnapshot()
        return { artifacts: storage!.listGroupArtifacts(p.groupId) }
      },

      // Routines & Muse Discovery
      async createRoutine(payload, ctx) {
        ensureInitialized(ctx)
        return createRoutineInternal((payload ?? {}) as BotRoutineCreateInput)
      },

      async updateRoutine(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as {
          routineId: string
          patch: Partial<BotRoutineCreateInput>
        }
        const idx = routines.findIndex((r) => r.id === p.routineId)
        if (idx === -1) throw new Error(`未找到规则：${p.routineId}`)
        const cur = routines[idx]
        routines[idx] = {
          ...cur,
          name: p.patch?.name !== undefined ? p.patch.name.trim() || cur.name : cur.name,
          kind: p.patch?.kind ?? cur.kind,
          enabled: p.patch?.enabled ?? cur.enabled,
          scheduleType: p.patch?.scheduleType ?? cur.scheduleType,
          intervalMinutes:
            p.patch?.intervalMinutes !== undefined
              ? Math.max(5, Number(p.patch.intervalMinutes) || 120)
              : cur.intervalMinutes,
          cronExpr:
            p.patch?.cronExpr !== undefined ? p.patch.cronExpr.trim() : cur.cronExpr,
          prompt: p.patch?.prompt !== undefined ? p.patch.prompt.trim() : cur.prompt,
          targetChatId: p.patch?.targetChatId ?? cur.targetChatId,
          model: p.patch?.model !== undefined ? p.patch.model : cur.model,
          thinkingLevel:
            p.patch?.thinkingLevel !== undefined
              ? p.patch.thinkingLevel ?? undefined
              : cur.thinkingLevel,
          minScore:
            p.patch?.minScore !== undefined
              ? Math.min(10, Math.max(1, p.patch.minScore))
              : cur.minScore,
          cooldownMinutes:
            p.patch?.cooldownMinutes !== undefined
              ? Math.max(5, p.patch.cooldownMinutes)
              : cur.cooldownMinutes,
          dailyCap:
            p.patch?.dailyCap !== undefined
              ? Math.max(1, p.patch.dailyCap)
              : cur.dailyCap,
          forwardToFeishu:
            p.patch?.forwardToFeishu !== undefined
              ? p.patch.forwardToFeishu
              : cur.forwardToFeishu,
          updatedAt: Date.now()
        }
        storage!.saveRoutines(routines)
        emitSnapshot()
        return routines[idx]
      },

      async deleteRoutine(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { routineId: string }
        routines = routines.filter((r) => r.id !== p.routineId)
        storage!.saveRoutines(routines)
        emitSnapshot()
        return { ok: true }
      },

      async toggleRoutine(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { routineId: string; enabled: boolean }
        return toggleRoutineInternal(p.routineId, Boolean(p.enabled))
      },

      async runRoutineNow(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { routineId: string }
        return scheduler!.runRoutineNow(ctx, p.routineId)
      },

      // Event-Driven Triggers (Webhook / File Watch / Git Commit / Session Done)
      async createTrigger(payload, ctx) {
        ensureInitialized(ctx)
        return createTriggerInternal((payload ?? {}) as BotEventTriggerCreateInput)
      },

      async updateTrigger(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as {
          triggerId: string
          patch: Partial<BotEventTriggerCreateInput>
        }
        const idx = triggers.findIndex((t) => t.id === p.triggerId)
        if (idx === -1) throw new Error(`未找到事件触发器：${p.triggerId}`)
        const cur = triggers[idx]
        triggers[idx] = {
          ...cur,
          name: p.patch?.name !== undefined ? p.patch.name.trim() || cur.name : cur.name,
          type: p.patch?.type ?? cur.type,
          enabled: p.patch?.enabled ?? cur.enabled,
          prompt: p.patch?.prompt !== undefined ? p.patch.prompt.trim() : cur.prompt,
          targetChatId: p.patch?.targetChatId ?? cur.targetChatId,
          webhookSlug:
            p.patch?.webhookSlug !== undefined
              ? p.patch.webhookSlug.trim() || cur.id
              : cur.webhookSlug,
          webhookSecret:
            p.patch?.webhookSecret !== undefined
              ? p.patch.webhookSecret.trim() || undefined
              : cur.webhookSecret,
          watchPath:
            p.patch?.watchPath !== undefined
              ? p.patch.watchPath.trim() || undefined
              : cur.watchPath,
          fileFilter:
            p.patch?.fileFilter !== undefined
              ? p.patch.fileFilter.trim() || undefined
              : cur.fileFilter,
          repoPath:
            p.patch?.repoPath !== undefined
              ? p.patch.repoPath.trim() || undefined
              : cur.repoPath,
          workspaceId:
            p.patch?.workspaceId !== undefined
              ? p.patch.workspaceId.trim() || undefined
              : cur.workspaceId,
          sessionStatuses:
            p.patch?.sessionStatuses !== undefined
              ? p.patch.sessionStatuses
              : cur.sessionStatuses,
          useValueGate:
            p.patch?.useValueGate !== undefined ? p.patch.useValueGate : cur.useValueGate,
          minScore:
            p.patch?.minScore !== undefined
              ? Math.min(10, Math.max(1, p.patch.minScore))
              : cur.minScore,
          cooldownSeconds:
            p.patch?.cooldownSeconds !== undefined
              ? Math.max(5, Number(p.patch.cooldownSeconds) || 30)
              : cur.cooldownSeconds,
          model: p.patch?.model !== undefined ? p.patch.model : cur.model,
          thinkingLevel: p.patch?.thinkingLevel ?? cur.thinkingLevel,
          forwardToFeishu:
            p.patch?.forwardToFeishu !== undefined
              ? p.patch.forwardToFeishu
              : cur.forwardToFeishu,
          reportToChief:
            p.patch?.reportToChief !== undefined
              ? p.patch.reportToChief
              : cur.reportToChief,
          updatedAt: Date.now()
        }
        storage!.saveTriggers(triggers)
        eventTriggers?.sync()
        emitSnapshot()
        return triggers[idx]
      },

      async deleteTrigger(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { triggerId: string }
        deleteTriggerInternal(p.triggerId)
        return { ok: true }
      },

      async toggleTrigger(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { triggerId: string; enabled: boolean }
        return toggleTriggerInternal(p.triggerId, Boolean(p.enabled))
      },

      async testTriggerNow(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { triggerId: string; samplePayload?: string }
        return eventTriggers!.testTriggerNow(ctx, p.triggerId, p.samplePayload)
      },

      // Global Plugin Config & Shared User Profile
      async updateConfig(payload, ctx) {
        ensureInitialized(ctx)
        const patch = (payload ?? {}) as Partial<PiBotConfig>
        config = {
          ...config,
          ...patch,
          quietHours: {
            ...config.quietHours,
            ...(patch.quietHours ?? {})
          }
        }
        storage!.saveConfig(config)
        eventTriggers?.sync()
        emitSnapshot()
        return config
      },

      async applyDefaultsToAllBots(_payload, ctx) {
        ensureInitialized(ctx)
        const now = Date.now()
        bots = bots.map((b) => ({
          ...b,
          defaultModel: null,
          defaultThinkingLevel: null,
          updatedAt: now
        }))
        storage!.saveBots(bots)
        emitSnapshot()
        return { updatedCount: bots.length }
      },

      async updateSharedUserProfile(payload, ctx) {
        ensureInitialized(ctx)
        const p = (payload ?? {}) as { content?: string }
        const content = String(p.content ?? '')
        storage!.writeUserProfile(content)
        emitSnapshot()
        return { content }
      }
    }
  }
}
