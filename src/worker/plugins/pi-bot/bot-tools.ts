import { randomUUID } from 'node:crypto'
import type { ThinkingLevel } from '../../../shared/models'
import type { AppToolDefinition, WorkerPluginContext } from '../../../shared/plugin-types'
import {
  CHIEF_BOT_ID,
  dmChatId,
  groupChatId,
  resolveGroupMode,
  type BotCreateInput,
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
  type BotTimelineMessage,
  type BotUpdateInput,
  type EventTriggerType,
  type GroupArtifactDetail,
  type GroupArtifactSummary
} from '../../../shared/pi-bot-types'
import type { BotMemoryManager } from './memory-manager'
import type { BotThreadRuntime } from './thread-runtime'

export interface BotToolsDeps {
  getPluginCtx: () => WorkerPluginContext | null
  runtime: BotThreadRuntime
  memory: BotMemoryManager
  listBots: () => BotProfile[]
  getBot: (botId: string) => BotProfile | undefined
  readBotPersona: (botId: string) => string
  createBot: (input: BotCreateInput) => BotProfile
  updateBot: (botId: string, patch: BotUpdateInput) => Promise<BotProfile>
  deleteBot: (botId: string) => Promise<{ deleted: boolean; bot?: BotProfile }>
  listGroups: () => BotGroup[]
  getGroup: (groupId: string) => BotGroup | undefined
  createGroup: (input: BotGroupCreateInput) => BotGroup
  updateGroup: (groupId: string, patch: BotGroupUpdateInput) => BotGroup
  deleteGroup: (groupId: string) => { deleted: boolean; group?: BotGroup }
  manageGroupMembers: (
    groupId: string,
    addBotIds?: string[],
    removeBotIds?: string[]
  ) => BotGroup
  isGroupRunning: (groupId: string) => boolean
  sendGroupMessage: (
    ctx: WorkerPluginContext,
    groupId: string,
    text: string,
    mentionedBotIds?: string[],
    senderBot?: BotProfile
  ) => Promise<{
    chatId: string
    messageId?: string
    replies: Array<{ botId: string; botName: string; content: string }>
  }>
  readChatMessages: (chatId: string, limit?: number) => BotTimelineMessage[]
  listRoutines: () => BotRoutine[]
  createRoutine: (input: BotRoutineCreateInput) => BotRoutine
  toggleRoutine: (routineId: string, enabled: boolean) => BotRoutine
  listTriggers: () => BotEventTrigger[]
  createTrigger: (input: BotEventTriggerCreateInput) => BotEventTrigger
  toggleTrigger: (triggerId: string, enabled: boolean) => BotEventTrigger
  deleteTrigger: (triggerId: string) => { deleted: boolean; trigger?: BotEventTrigger }
  getWebhookBaseUrl: () => string
  emitNotification: (payload: BotNotificationPayload) => void
  listGroupArtifacts: (groupId: string) => GroupArtifactSummary[]
  readGroupArtifact: (groupId: string, slug: string) => GroupArtifactDetail | null
  writeGroupArtifact: (groupId: string, slug: string, content: string) => GroupArtifactSummary
}

const VALID_THINKING: ThinkingLevel[] = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
]

function parseThinking(raw: unknown, fallback: ThinkingLevel): ThinkingLevel {
  const s = String(raw ?? '').trim() as ThinkingLevel
  return VALID_THINKING.includes(s) ? s : fallback
}

export function createPiBotTools(deps: BotToolsDeps): AppToolDefinition[] {
  const isChiefSession = (meta: { sessionId: string }): boolean => {
    const binding = deps.runtime.getBinding?.(meta.sessionId)
    return Boolean(binding?.isChief)
  }

  const isNonChiefSession = (meta: { sessionId: string }): boolean => {
    const binding = deps.runtime.getBinding?.(meta.sessionId)
    return Boolean(binding && !binding.isChief)
  }

  const isGroupSession = (meta: { sessionId: string }): boolean => {
    const binding = deps.runtime.getBinding?.(meta.sessionId)
    return Boolean(binding?.chatId.startsWith('group_'))
  }

  const resolveBot = (raw: unknown): BotProfile | undefined => {
    const token = String(raw ?? '').trim()
    if (!token) return undefined
    const direct = deps.getBot(token)
    if (direct) return direct
    const lower = token.toLowerCase()
    return deps.listBots().find((b) => b.name.toLowerCase() === lower)
  }

  const resolveGroup = (raw: unknown): BotGroup | undefined => {
    const token = String(raw ?? '').trim()
    if (!token) return undefined
    const stripped = token.startsWith('group_') ? token.slice(6) : token
    const direct = deps.getGroup(stripped)
    if (direct) return direct
    const lower = stripped.toLowerCase()
    return deps.listGroups().find((g) => g.name.toLowerCase() === lower)
  }

  const formatHistoryItems = (messages: BotTimelineMessage[]) =>
    messages
      .filter((m) => m.kind === 'user' || m.kind === 'bot' || m.kind === 'system')
      .map((m) => {
        if (m.kind === 'user') {
          return {
            id: m.id,
            sender: '用户',
            kind: 'user',
            content: m.content,
            createdAt: new Date(m.createdAt).toISOString()
          }
        }
        if (m.kind === 'bot') {
          return {
            id: m.id,
            sender: m.botName,
            botId: m.botId,
            kind: 'bot',
            badge: m.badge,
            content: m.content,
            isStreaming: Boolean(m.isStreaming),
            error: m.error,
            createdAt: new Date(m.createdAt).toISOString()
          }
        }
        return {
          id: m.id,
          sender: '系统',
          kind: 'system',
          content: m.content,
          createdAt: new Date(m.createdAt).toISOString()
        }
      })

  // ============================================================================
  // 1. Universal Bot Tools (scope: 'pi-bot')
  // ============================================================================

  const universalTools: AppToolDefinition[] = [
    {
      name: 'bot_list_models',
      label: '查询可用模型列表',
      description:
        '查询 Pi-App 已配置的可用模型（含供应商、模型 ID、是否支持深度思考、上下文窗口与多模态能力），便于创建或更新 Bot 时为其分配默认模型。',
      scope: 'pi-bot',
      matchSession: isChiefSession,
      parameters: {
        type: 'object',
        properties: {}
      },
      async execute(_args, toolCtx) {
        const ctx = deps.getPluginCtx()
        const binding = deps.runtime.getBinding(toolCtx.sessionId)
        const bot = binding ? deps.getBot(binding.botId) : undefined
        if (!ctx || !bot) {
          return { content: '无法定位当前 Bot 上下文', isError: true }
        }

        const allModels = ctx.host.listModels()
        const rows = allModels.map((m) => ({
          provider: m.providerId ?? m.provider,
          providerName: m.provider,
          modelId: m.id,
          name: m.name,
          reasoning: m.reasoning,
          contextWindow: m.contextWindow ?? 128000,
          inputModalities: m.inputModalities ?? ['text'],
          isDefault: Boolean(m.isDefault)
        }))

        return {
          content: JSON.stringify(
            {
              models: rows
            },
            null,
            2
          ),
          details: { count: rows.length }
        }
      }
    },

    {
      name: 'bot_memory_list',
      label: '查询 Bot 长期记忆',
      description:
        '列出或按关键词检索当前 Bot 的长期记忆库（返回每条记忆的 id、content、tags、pinned、updatedAt），便于在更新或删除旧记忆前确认对应 id。',
      scope: 'pi-bot',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '可选检索关键词（匹配内容、标签或记忆 ID）；留空则按优先级返回最近记忆'
          },
          limit: {
            type: 'number',
            description: '返回条数上限（1..100，默认 30）'
          }
        }
      },
      async execute(args, toolCtx) {
        const binding = deps.runtime.getBinding(toolCtx.sessionId)
        if (!binding) return { content: '无法定位当前 Bot', isError: true }
        const query = typeof args.query === 'string' ? args.query.trim() : undefined
        const rawLimit = Number(args.limit)
        const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, rawLimit)) : 30
        const allCount = deps.memory.listMemories(binding.botId).length
        const matches = deps.memory.searchMemories(binding.botId, query, limit)
        return {
          content: JSON.stringify(
            {
              totalCount: allCount,
              matchedCount: matches.length,
              query: query || undefined,
              memories: matches.map((m) => ({
                id: m.id,
                content: m.content,
                tags: m.tags ?? [],
                pinned: m.pinned,
                confidence: m.confidence,
                source: m.source,
                updatedAt: new Date(m.updatedAt).toISOString()
              }))
            },
            null,
            2
          ),
          details: { totalCount: allCount, matchedCount: matches.length }
        }
      }
    },

    {
      name: 'bot_memory_write',
      label: '写入或更新 Bot 长期记忆',
      description:
        '将值得长期记住的用户偏好、关键事实或长期约定写入当前 Bot 的隔离记忆库（最多 256 条，单条 ≤ 300 字）。传入已有记忆的 id 可直接原地更新/修正旧记忆，避免新旧事实冲突。',
      scope: 'pi-bot',
      parameters: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description:
              '可选：要更新的已有记忆 ID（如 mem-12ab34cd，可从系统提示词或 bot_memory_list 获取）。传入后会原地更新该条目而非新增重复项'
          },
          content: {
            type: 'string',
            description: '精炼的记忆内容（≤ 300 字）'
          },
          tags: {
            type: 'array',
            description: '可选标签列表',
            items: { type: 'string' }
          },
          pinned: {
            type: 'boolean',
            description: '是否置顶（置顶记忆会最优先注入上下文且受保护不被自动清理）'
          }
        },
        required: ['content']
      },
      async execute(args, toolCtx) {
        const binding = deps.runtime.getBinding(toolCtx.sessionId)
        if (!binding) return { content: '无法定位当前 Bot', isError: true }
        const id = typeof args.id === 'string' && args.id.trim() ? args.id.trim() : undefined
        const content = String(args.content ?? '').trim()
        if (!content) return { content: '记忆内容不能为空', isError: true }
        const tags = Array.isArray(args.tags)
          ? args.tags.map((t) => String(t).trim()).filter(Boolean)
          : undefined
        const pinned = typeof args.pinned === 'boolean' ? args.pinned : undefined
        const existedBefore = id
          ? deps.memory.listMemories(binding.botId).some((m) => m.id === id)
          : false
        const item = deps.memory.upsertMemory(binding.botId, {
          id,
          content,
          tags,
          pinned,
          source: 'tool'
        })
        deps.getPluginCtx()?.emit('bot_memories_updated', {
          botId: binding.botId,
          memories: deps.memory.listMemories(binding.botId)
        })
        const actionLabel = existedBefore ? '已更新记忆' : '已保存记忆'
        return {
          content: `${actionLabel}（id: ${item.id}）：${item.content}`,
          details: item
        }
      }
    },

    {
      name: 'bot_memory_delete',
      label: '删除 Bot 旧记忆',
      description:
        '按 id 删除当前 Bot 记忆库中已过时、错误、冲突或用户要求忘记的旧记忆（支持单条 id 或批量 ids）。',
      scope: 'pi-bot',
      parameters: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description: '要删除的单条记忆 ID（如 mem-12ab34cd）'
          },
          ids: {
            type: 'array',
            description: '可选：批量删除的多条记忆 ID 列表',
            items: { type: 'string' }
          },
          reason: {
            type: 'string',
            description: '可选：删除原因（如“用户已更改偏好”“信息已过时”）'
          }
        }
      },
      async execute(args, toolCtx) {
        const binding = deps.runtime.getBinding(toolCtx.sessionId)
        if (!binding) return { content: '无法定位当前 Bot', isError: true }
        const targetIds = new Set<string>()
        if (typeof args.id === 'string' && args.id.trim()) {
          targetIds.add(args.id.trim())
        }
        if (Array.isArray(args.ids)) {
          for (const raw of args.ids) {
            const s = String(raw ?? '').trim()
            if (s) targetIds.add(s)
          }
        }
        if (targetIds.size === 0) {
          return { content: '请提供要删除的记忆 id 或 ids', isError: true }
        }

        const deleted: string[] = []
        const notFound: string[] = []
        for (const mid of targetIds) {
          if (deps.memory.deleteMemory(binding.botId, mid, { allowPinned: true })) {
            deleted.push(mid)
          } else {
            notFound.push(mid)
          }
        }

        if (deleted.length > 0) {
          const reason = typeof args.reason === 'string' && args.reason.trim()
            ? `（原因：${args.reason.trim()}）`
            : ''
          deps.memory.appendJournal(
            binding.botId,
            'memory',
            `自主清理 ${deleted.length} 条旧记忆：${deleted.join(', ')}${reason}`
          )
          deps.getPluginCtx()?.emit('bot_memories_updated', {
            botId: binding.botId,
            memories: deps.memory.listMemories(binding.botId)
          })
        }

        return {
          content:
            deleted.length > 0
              ? `已删除 ${deleted.length} 条记忆（${deleted.join(', ')}）${notFound.length ? `；未找到：${notFound.join(', ')}` : ''}`
              : `未找到指定的记忆 ID：${notFound.join(', ')}`,
          isError: deleted.length === 0,
          details: { deleted, notFound }
        }
      }
    },

    {
      name: 'bot_note_read',
      label: '读取 Bot 专项笔记',
      description:
        '按 slug 读取当前 Bot 目录（plugins/pi-bot/bots/<botId>/notes/）下的专项 Markdown 笔记。',
      scope: 'pi-bot',
      parameters: {
        type: 'object',
        properties: {
          slug: {
            type: 'string',
            description: '笔记 slug 名称（可从系统提示词中的笔记索引获取）'
          }
        },
        required: ['slug']
      },
      async execute(args, toolCtx) {
        const binding = deps.runtime.getBinding(toolCtx.sessionId)
        if (!binding) return { content: '无法定位当前 Bot', isError: true }
        const slug = String(args.slug ?? '').trim()
        if (!slug) return { content: '缺少 slug 参数', isError: true }
        const note = deps.memory.readNote(binding.botId, slug)
        if (!note) {
          return { content: `未找到名为 "${slug}" 的笔记`, isError: true }
        }
        return {
          content: note.content,
          details: { slug: note.slug }
        }
      }
    },

    {
      name: 'bot_note_write',
      label: '写入 Bot 专项笔记',
      description:
        '在当前 Bot 的 notes/ 目录中创建或更新一篇 Markdown 专项笔记，用于沉淀较长的项目背景、调研摘要或持续维护的清单。',
      scope: 'pi-bot',
      parameters: {
        type: 'object',
        properties: {
          slug: {
            type: 'string',
            description: '笔记文件名标识（如 project-roadmap、weekly-plan）'
          },
          content: {
            type: 'string',
            description: 'Markdown 正文内容（建议首行写 # 标题）'
          }
        },
        required: ['slug', 'content']
      },
      async execute(args, toolCtx) {
        const binding = deps.runtime.getBinding(toolCtx.sessionId)
        if (!binding) return { content: '无法定位当前 Bot', isError: true }
        const slug = String(args.slug ?? '').trim()
        const content = String(args.content ?? '')
        if (!slug || !content.trim()) {
          return { content: 'slug 和 content 均不能为空', isError: true }
        }
        const summary = deps.memory.writeNote(binding.botId, slug, content)
        deps.memory.appendJournal(binding.botId, 'note', `更新笔记「${summary.title}」(${summary.slug})`)
        return {
          content: `已保存笔记「${summary.title}」(slug: ${summary.slug})`,
          details: summary
        }
      }
    },

    {
      name: 'group_artifact_list',
      label: '列出群共享产物',
      description:
        '列出当前群聊共享产物区中的所有文档/草稿（如选题简报 brief、初稿 draft、调研报告等），供群内多位 Bot 接力读写。',
      scope: 'pi-bot',
      matchSession: isGroupSession,
      parameters: {
        type: 'object',
        properties: {}
      },
      async execute(_args, toolCtx) {
        const binding = deps.runtime.getBinding(toolCtx.sessionId)
        if (!binding || !binding.chatId.startsWith('group_')) {
          return { content: '仅群聊会话可使用群共享产物区', isError: true }
        }
        const groupId = binding.chatId.slice(6)
        const list = deps.listGroupArtifacts(groupId)
        return {
          content: JSON.stringify({ groupId, artifacts: list }, null, 2),
          details: { count: list.length }
        }
      }
    },

    {
      name: 'group_artifact_read',
      label: '读取群共享产物',
      description:
        '读取当前群聊共享产物区中指定文档（slug）的完整 Markdown 正文，便于在上一位 Bot 的简报或初稿基础上继续写作、修改或审校。',
      scope: 'pi-bot',
      matchSession: isGroupSession,
      parameters: {
        type: 'object',
        properties: {
          slug: {
            type: 'string',
            description: '产物文件名标识（不含 .md，例如 brief、draft、final）'
          }
        },
        required: ['slug']
      },
      async execute(args, toolCtx) {
        const binding = deps.runtime.getBinding(toolCtx.sessionId)
        if (!binding || !binding.chatId.startsWith('group_')) {
          return { content: '仅群聊会话可使用群共享产物区', isError: true }
        }
        const slug = String(args.slug ?? '').trim()
        if (!slug) return { content: '请提供 slug', isError: true }
        const groupId = binding.chatId.slice(6)
        const doc = deps.readGroupArtifact(groupId, slug)
        if (!doc) {
          return {
            content: `未找到群共享产物：${slug}（可先调用 group_artifact_list 查看已有文档）`,
            isError: true
          }
        }
        return {
          content: `# ${doc.title} (slug: ${doc.slug})\n\n${doc.content}`,
          details: { slug: doc.slug, title: doc.title, sizeBytes: doc.sizeBytes }
        }
      }
    },

    {
      name: 'group_artifact_write',
      label: '写入群共享产物',
      description:
        '向当前群聊共享产物区写入或更新一份共享 Markdown 文档（如 brief 选题简报、draft 初稿、review 审校意见、final 终稿），所有群成员和用户都能直接在群右侧「共享产物」面板查看与接力编辑。',
      scope: 'pi-bot',
      matchSession: isGroupSession,
      parameters: {
        type: 'object',
        properties: {
          slug: {
            type: 'string',
            description: '产物文件名标识（如 brief、draft、final，尽量简短清晰）'
          },
          content: {
            type: 'string',
            description: '完整 Markdown 内容（建议首行用 # 标题）'
          }
        },
        required: ['slug', 'content']
      },
      async execute(args, toolCtx) {
        const binding = deps.runtime.getBinding(toolCtx.sessionId)
        if (!binding || !binding.chatId.startsWith('group_')) {
          return { content: '仅群聊会话可使用群共享产物区', isError: true }
        }
        const slug = String(args.slug ?? '').trim()
        const content = String(args.content ?? '')
        if (!slug || !content.trim()) {
          return { content: 'slug 和 content 均不能为空', isError: true }
        }
        const groupId = binding.chatId.slice(6)
        const summary = deps.writeGroupArtifact(groupId, slug, content)
        return {
          content: `已保存群共享产物「${summary.title}」(slug: ${summary.slug}，${summary.sizeBytes} 字节)。你现在可以在群聊中简明说明并 @下一位成员 读取该产物继续。`,
          details: summary
        }
      }
    },

    {
      name: 'bot_notify_user',
      label: '主动提醒用户',
      description:
        '向用户发送一条重要通知提醒（会触发 Bots 未读红点、Electron 桌面通知；在摸鱼模式下且允许转发时自动发卡片到飞书）。请仅在有高价值进展或需用户关注时调用。',
      scope: 'pi-bot',
      parameters: {
        type: 'object',
        properties: {
          title: {
            type: 'string',
            description: '简短通知标题'
          },
          summary: {
            type: 'string',
            description: '通知正文摘要（≤ 600 字）'
          },
          urgency: {
            type: 'string',
            enum: ['low', 'normal', 'high'],
            description: '紧急程度：low / normal / high，默认 normal'
          }
        },
        required: ['title', 'summary']
      },
      async execute(args, toolCtx) {
        const binding = deps.runtime.getBinding(toolCtx.sessionId)
        const bot = binding ? deps.getBot(binding.botId) : undefined
        if (!binding || !bot) return { content: '无法定位当前 Bot', isError: true }

        const title = String(args.title ?? '').trim()
        const summary = String(args.summary ?? '').trim().slice(0, 600)
        const urgencyRaw = String(args.urgency ?? 'normal')
        const urgency: 'low' | 'normal' | 'high' =
          urgencyRaw === 'low' || urgencyRaw === 'high' ? urgencyRaw : 'normal'

        const isGroup = binding.chatId.startsWith('group_')
        deps.emitNotification({
          notificationId: `bn-${randomUUID().slice(0, 8)}`,
          botId: bot.id,
          botName: bot.name,
          chatId: binding.chatId,
          chatType: isGroup ? 'group' : 'dm',
          chatTitle: bot.name,
          kind: 'proactive',
          urgency,
          title,
          summary,
          forwardToFeishu: bot.forwardToFeishu,
          timestamp: Date.now()
        })

        return {
          content: `已向用户推送提醒：「${title}」`
        }
      }
    },

    {
      name: 'bot_list_my_chats',
      label: '查看我的可用会话与群聊',
      description:
        '列出当前 Bot 自己的单聊、主管 Bot 信息以及自己所属的所有协作群聊（含 groupId、chatId、群名与成员），便于跨会话主动发言或向主管汇报。',
      scope: 'pi-bot',
      parameters: {
        type: 'object',
        properties: {}
      },
      async execute(_args, toolCtx) {
        const binding = deps.runtime.getBinding(toolCtx.sessionId)
        const selfBot = binding ? deps.getBot(binding.botId) : undefined
        if (!binding || !selfBot) {
          return { content: '无法定位当前 Bot 上下文', isError: true }
        }
        const chief =
          deps.listBots().find((b) => b.isChief || b.id === CHIEF_BOT_ID) ?? null
        const myGroups = deps
          .listGroups()
          .filter((g) => selfBot.isChief || g.memberBotIds.includes(selfBot.id))
          .map((g) => ({
            groupId: g.id,
            chatId: groupChatId(g.id),
            name: g.name,
            description: g.description,
            mode: resolveGroupMode(g),
            members: g.memberBotIds.map((id) => ({
              id,
              name: deps.getBot(id)?.name ?? id
            }))
          }))

        return {
          content: JSON.stringify(
            {
              self: {
                botId: selfBot.id,
                name: selfBot.name,
                isChief: Boolean(selfBot.isChief),
                selfDmChatId: dmChatId(selfBot.id),
                currentChatId: binding.chatId
              },
              chief: chief
                ? {
                    botId: chief.id,
                    name: chief.name,
                    chatId: dmChatId(chief.id)
                  }
                : null,
              groups: myGroups
            },
            null,
            2
          ),
          details: { groupCount: myGroups.length }
        }
      }
    },

    {
      name: 'bot_post_message',
      label: '跨会话主动发言',
      description:
        '向当前 Bot 自己的单聊（self_dm）或自己所属的某个群聊（group）主动发送一条新消息并写入对话时间线，同时可选触发通知提醒或唤醒群成员回复（支持在群消息中 @其他成员）。',
      scope: 'pi-bot',
      parameters: {
        type: 'object',
        properties: {
          target: {
            type: 'string',
            enum: ['self_dm', 'group'],
            description: '目标会话类型：self_dm=自己的单聊，group=自己所属的群聊'
          },
          groupId: {
            type: 'string',
            description: '当 target 为 group 时必填：目标群聊 ID 或群名称（可用 bot_list_my_chats 查询）'
          },
          message: {
            type: 'string',
            description: '要主动发送的 Markdown 消息正文'
          },
          triggerReplies: {
            type: 'boolean',
            description:
              '仅 target=group 时有效：是否触发群内其他成员接力回复（支持正文 @成员名）。默认 false 仅发布主动消息，避免引发多余群聊循环'
          },
          urgency: {
            type: 'string',
            enum: ['low', 'normal', 'high'],
            description: '通知紧急度：low / normal / high，默认 normal'
          },
          notifyUser: {
            type: 'boolean',
            description: '是否同时触发红点、桌面通知与摸鱼飞书卡片，默认 true'
          }
        },
        required: ['target', 'message']
      },
      async execute(args, toolCtx) {
        const ctx = deps.getPluginCtx()
        const binding = deps.runtime.getBinding(toolCtx.sessionId)
        const callerBot = binding ? deps.getBot(binding.botId) : undefined
        if (!ctx || !binding || !callerBot) {
          return { content: '无法定位当前 Bot 上下文', isError: true }
        }

        const target = String(args.target ?? '').trim()
        const message = String(args.message ?? '').trim()
        if (!message) {
          return { content: '消息内容不能为空', isError: true }
        }
        const urgencyRaw = String(args.urgency ?? 'normal')
        const urgency: 'low' | 'normal' | 'high' =
          urgencyRaw === 'low' || urgencyRaw === 'high' ? urgencyRaw : 'normal'
        const notifyUser = args.notifyUser !== false

        if (target === 'self_dm') {
          const selfChat = dmChatId(callerBot.id)
          const msg = deps.runtime.postDirectMessage(ctx, callerBot, {
            chatId: selfChat,
            chatType: 'dm',
            chatTitle: callerBot.name,
            content: message,
            badge: 'proactive',
            urgency,
            notifyUser,
            forwardToFeishu: callerBot.forwardToFeishu
          })
          return {
            content: JSON.stringify(
              {
                ok: true,
                target: 'self_dm',
                chatId: selfChat,
                messageId: msg.id
              },
              null,
              2
            ),
            details: { chatId: selfChat, messageId: msg.id }
          }
        }

        if (target === 'group') {
          const group = resolveGroup(args.groupId)
          if (!group) {
            return {
              content: `未找到目标群聊：${String(args.groupId ?? '')}（请先调用 bot_list_my_chats 确认）`,
              isError: true
            }
          }
          if (!callerBot.isChief && !group.memberBotIds.includes(callerBot.id)) {
            return {
              content: `你不是群聊「${group.name}」的成员，无权向该群发言`,
              isError: true
            }
          }

          const gChatId = groupChatId(group.id)
          const triggerReplies = Boolean(args.triggerReplies)

          if (triggerReplies) {
            if (binding.chatId === gChatId) {
              return {
                content:
                  '你当前正处于该群聊的讨论回合中，直接输出回复正文（可 @其他成员）即可，无需递归调用 bot_post_message(triggerReplies=true)。',
                isError: true
              }
            }
            if (binding.subtaskDepth >= 2) {
              return {
                content: '当前处于深层嵌套任务中，为防止循环风暴禁止触发群聊接力；请将 triggerReplies 设为 false 仅投递消息。',
                isError: true
              }
            }
            if (deps.isGroupRunning(group.id)) {
              return {
                content: `群聊「${group.name}」当前正在讨论中，无法立即触发接力；可改设 triggerReplies: false 直接投递消息。`,
                isError: true
              }
            }

            void deps
              .sendGroupMessage(ctx, group.id, message, undefined, callerBot)
              .catch((err) => {
                console.error('[pi-bot] bot_post_message group relay error:', err)
              })

            return {
              content: JSON.stringify(
                {
                  ok: true,
                  target: 'group',
                  groupId: group.id,
                  groupName: group.name,
                  chatId: gChatId,
                  triggeredReplies: true
                },
                null,
                2
              ),
              details: { groupId: group.id, chatId: gChatId, triggeredReplies: true }
            }
          }

          const msg = deps.runtime.postDirectMessage(ctx, callerBot, {
            chatId: gChatId,
            chatType: 'group',
            chatTitle: group.name,
            content: message,
            badge: 'proactive',
            urgency,
            notifyUser,
            forwardToFeishu: group.forwardToFeishu && callerBot.forwardToFeishu
          })

          return {
            content: JSON.stringify(
              {
                ok: true,
                target: 'group',
                groupId: group.id,
                groupName: group.name,
                chatId: gChatId,
                messageId: msg.id,
                triggeredReplies: false
              },
              null,
              2
            ),
            details: { groupId: group.id, chatId: gChatId, messageId: msg.id }
          }
        }

        return {
          content: `不支持的 target 参数：${target}（应为 self_dm 或 group）`,
          isError: true
        }
      }
    },

    {
      name: 'bot_report_to_chief',
      label: '主动向主管 Bot 汇报',
      description:
        '（手下 Bot 专属）主动向主管 Bot（Chief Bot）汇报任务完成结果、定时/巡检高价值发现或异常风险。汇报会真实写入主管私聊时间线，并默认唤醒主管 Bot 进行汇总研判与后续编排。',
      scope: 'pi-bot',
      matchSession: isNonChiefSession,
      parameters: {
        type: 'object',
        properties: {
          title: {
            type: 'string',
            description: '简短明确的汇报标题（如「博主 A 发布了新文章」「异步调研已完成」）'
          },
          content: {
            type: 'string',
            description: '完整的汇报正文（Markdown，包含关键结论、证据/链接与建议动作）'
          },
          urgency: {
            type: 'string',
            enum: ['low', 'normal', 'high'],
            description: '紧急程度：low / normal / high，默认 normal'
          },
          wakeChief: {
            type: 'boolean',
            description: '是否唤醒主管 Bot 立即阅读并汇总回复，默认 true；仅留档不唤醒可设为 false'
          }
        },
        required: ['title', 'content']
      },
      async execute(args, toolCtx) {
        const ctx = deps.getPluginCtx()
        const binding = deps.runtime.getBinding(toolCtx.sessionId)
        const callerBot = binding ? deps.getBot(binding.botId) : undefined
        if (!ctx || !binding || !callerBot) {
          return { content: '无法定位当前 Bot 上下文', isError: true }
        }
        if (callerBot.isChief || callerBot.id === CHIEF_BOT_ID) {
          return { content: '主管 Bot 无需向自己汇报', isError: true }
        }

        const title = String(args.title ?? '').trim()
        const content = String(args.content ?? '').trim()
        if (!title || !content) {
          return { content: '汇报标题与正文均不能为空', isError: true }
        }
        const urgencyRaw = String(args.urgency ?? 'normal')
        const urgency: 'low' | 'normal' | 'high' =
          urgencyRaw === 'low' || urgencyRaw === 'high' ? urgencyRaw : 'normal'
        const wakeChief = args.wakeChief !== false

        try {
          const res = await deps.runtime.deliverReportToChief(ctx, callerBot, {
            title,
            content,
            urgency,
            wakeChief
          })
          const statusNote: Record<typeof res.wakeStatus, string> = {
            woken: '汇报已送达主管私聊，并已唤醒主管 Bot 立即处理。',
            queued: '汇报已送达主管私聊；主管当前忙碌，已排队待本轮结束后自动唤醒处理。',
            skipped_sync_wait:
              '汇报已记录到主管私聊（主管当前正在同步等待你的本轮回复，无需重复唤醒）。',
            skipped_rate_limit:
              '汇报已记录到主管私聊（短时间内唤醒频次达上限，已跳过自动唤醒以防循环）。',
            disabled: '汇报已留档到主管私聊（未唤醒主管）。'
          }
          return {
            content: JSON.stringify(
              {
                ok: true,
                ...res,
                note: statusNote[res.wakeStatus]
              },
              null,
              2
            ),
            details: res
          }
        } catch (err) {
          return {
            content: err instanceof Error ? err.message : String(err),
            isError: true
          }
        }
      }
    }
  ]

  // ============================================================================
  // 2. Chief-Only Management Tools (scope: 'pi-bot' && isChief === true)
  // ============================================================================

  const chiefTools: AppToolDefinition[] = [
    {
      name: 'bot_list',
      label: '列出所有 Bot',
      description: '列出当前 Pi-Bot 工作区中所有 Bot 及群聊概览（ID、名称、职责、默认模型、思考强度、运行态等）。',
      scope: 'pi-bot',
      matchSession: isChiefSession,
      parameters: {
        type: 'object',
        properties: {}
      },
      async execute() {
        const states = deps.runtime.getRuntimeStates()
        const bots = deps.listBots().map((b) => ({
          id: b.id,
          chatId: dmChatId(b.id),
          name: b.name,
          isChief: Boolean(b.isChief),
          pinned: Boolean(b.pinned),
          roleSummary: b.roleSummary,
          defaultModel: b.defaultModel
            ? `${b.defaultModel.provider}/${b.defaultModel.modelId}`
            : '跟随团队默认',
          defaultThinkingLevel: b.defaultThinkingLevel ?? '跟随团队默认',
          defaultWorkspaceId: b.defaultWorkspaceId,
          allowCrossModelSubtask: b.allowCrossModelSubtask,
          forwardToFeishu: b.forwardToFeishu,
          state: states[b.id] ?? 'idle'
        }))
        const groups = deps.listGroups().map((g) => ({
          id: g.id,
          chatId: groupChatId(g.id),
          name: g.name,
          description: g.description,
          mode: resolveGroupMode(g),
          memberBotIds: g.memberBotIds,
          maxHops: g.maxHops,
          running: deps.isGroupRunning(g.id)
        }))
        return {
          content: JSON.stringify({ bots, groups }, null, 2),
          details: { botCount: bots.length, groupCount: groups.length }
        }
      }
    },

    {
      name: 'bot_get',
      label: '查看 Bot 完整详情',
      description:
        '查看指定 Bot 的完整配置与状态，包括人设提示词（persona.md）、默认模型、思考强度、关联工作区、长期记忆、专项笔记索引、关联定时例程及最近私聊消息。',
      scope: 'pi-bot',
      matchSession: isChiefSession,
      parameters: {
        type: 'object',
        properties: {
          botId: { type: 'string', description: '目标 Bot ID 或名称' },
          includeRecentMessages: {
            type: 'boolean',
            description: '是否附带最近 10 条私聊记录，默认 true'
          }
        },
        required: ['botId']
      },
      async execute(args) {
        const bot = resolveBot(args.botId)
        if (!bot) {
          return { content: `未找到 Bot：${String(args.botId ?? '')}`, isError: true }
        }
        const states = deps.runtime.getRuntimeStates()
        const includeRecent = args.includeRecentMessages !== false
        const chatId = dmChatId(bot.id)
        const payload = {
          id: bot.id,
          chatId,
          name: bot.name,
          isChief: Boolean(bot.isChief),
          pinned: Boolean(bot.pinned),
          roleSummary: bot.roleSummary,
          persona: deps.readBotPersona(bot.id),
          defaultModel: bot.defaultModel ?? null,
          defaultThinkingLevel: bot.defaultThinkingLevel,
          defaultWorkspaceId: bot.defaultWorkspaceId,
          forwardToFeishu: bot.forwardToFeishu,
          state: states[bot.id] ?? 'idle',
          memories: deps.memory.listMemories(bot.id).slice(0, 30),
          notes: deps.memory.listNotes(bot.id),
          routines: deps.listRoutines().filter((r) => r.botId === bot.id),
          recentMessages: includeRecent
            ? formatHistoryItems(deps.readChatMessages(chatId, 10))
            : undefined
        }
        return {
          content: JSON.stringify(payload, null, 2),
          details: { botId: bot.id }
        }
      }
    },

    {
      name: 'bot_create',
      label: '创建自定义 Bot',
      description:
        '根据用户需求创建一个全新的专业 Bot（自动生成几何动态头像与隔离记忆目录，可选指定默认模型、思考强度与关联工作区）。',
      scope: 'pi-bot',
      matchSession: isChiefSession,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Bot 名称（如「代码评审官」「情报研究员」）' },
          roleSummary: { type: 'string', description: '一句话职责简介' },
          persona: { type: 'string', description: '完整的专属提示词（写入 persona.md）' },
          provider: { type: 'string', description: '可选：默认模型供应商 ID 或名称' },
          modelId: { type: 'string', description: '可选：默认模型 ID' },
          thinkingLevel: {
            type: 'string',
            enum: VALID_THINKING,
            description: '可选：默认思考强度，默认 medium'
          },
          allowCrossModelSubtask: {
            type: 'boolean',
            description: '是否允许新建子会话调用其他模型，默认 false'
          },
          defaultWorkspaceId: {
            type: 'string',
            description: '可选：默认关联工作区 workspaceId'
          },
          forwardToFeishu: {
            type: 'boolean',
            description: '摸鱼模式是否允许转发飞书，默认 true'
          }
        },
        required: ['name', 'roleSummary', 'persona']
      },
      async execute(args) {
        const name = String(args.name ?? '').trim()
        const roleSummary = String(args.roleSummary ?? '').trim()
        const persona = String(args.persona ?? '').trim()
        if (!name || !persona) {
          return { content: 'Bot 名称和人设提示词不能为空', isError: true }
        }
        const provider = args.provider ? String(args.provider).trim() : ''
        const modelId = args.modelId ? String(args.modelId).trim() : ''
        const created = deps.createBot({
          name,
          roleSummary: roleSummary || `${name} 专属助手`,
          persona,
          defaultModel: provider && modelId ? { provider, modelId } : null,
          defaultThinkingLevel:
            args.thinkingLevel !== undefined
              ? parseThinking(args.thinkingLevel, 'medium')
              : null,
          allowCrossModelSubtask: false,
          defaultWorkspaceId: args.defaultWorkspaceId
            ? String(args.defaultWorkspaceId).trim()
            : undefined,
          forwardToFeishu:
            args.forwardToFeishu === undefined ? true : Boolean(args.forwardToFeishu)
        })
        return {
          content: JSON.stringify(
            {
              ok: true,
              id: created.id,
              name: created.name,
              roleSummary: created.roleSummary,
              chatId: dmChatId(created.id)
            },
            null,
            2
          ),
          details: created
        }
      }
    },

    {
      name: 'bot_update',
      label: '更新 Bot 配置',
      description:
        '修改已有 Bot 的名称、职责、提示词、默认模型、思考强度、默认工作区、置顶状态或飞书转发设置。',
      scope: 'pi-bot',
      matchSession: isChiefSession,
      parameters: {
        type: 'object',
        properties: {
          botId: { type: 'string', description: '目标 Bot ID 或名称（可用 bot_list 查询）' },
          name: { type: 'string', description: '新名称' },
          roleSummary: { type: 'string', description: '新职责简介' },
          persona: { type: 'string', description: '新提示词全文' },
          provider: { type: 'string', description: '新默认模型供应商' },
          modelId: { type: 'string', description: '新默认模型 ID' },
          resetDefaultModel: {
            type: 'boolean',
            description: '设为 true 时清除自定义默认模型，恢复跟随团队默认'
          },
          thinkingLevel: { type: 'string', enum: VALID_THINKING },
          resetThinkingLevel: {
            type: 'boolean',
            description: '设为 true 时清除自定义思考强度，恢复跟随团队默认'
          },
          defaultWorkspaceId: {
            type: 'string',
            description: '默认关联工作区 workspaceId（传空字符串可清除）'
          },
          pinned: { type: 'boolean', description: '是否置顶到列表顶部' },
          allowCrossModelSubtask: { type: 'boolean' },
          forwardToFeishu: { type: 'boolean' }
        },
        required: ['botId']
      },
      async execute(args) {
        const target = resolveBot(args.botId)
        if (!target) {
          return { content: `未找到 Bot：${String(args.botId ?? '')}`, isError: true }
        }
        const patch: BotUpdateInput = {}
        if (args.name !== undefined) patch.name = String(args.name).trim()
        if (args.roleSummary !== undefined) patch.roleSummary = String(args.roleSummary).trim()
        if (args.persona !== undefined) patch.persona = String(args.persona)
        if (args.resetDefaultModel === true) {
          patch.defaultModel = null
        } else if (args.provider && args.modelId) {
          patch.defaultModel = {
            provider: String(args.provider).trim(),
            modelId: String(args.modelId).trim()
          }
        }
        if (args.resetThinkingLevel === true) {
          patch.defaultThinkingLevel = null
        } else if (args.thinkingLevel !== undefined) {
          patch.defaultThinkingLevel = parseThinking(args.thinkingLevel, 'medium')
        }
        if (args.defaultWorkspaceId !== undefined) {
          patch.defaultWorkspaceId = String(args.defaultWorkspaceId).trim()
        }
        if (args.pinned !== undefined) {
          patch.pinned = Boolean(args.pinned)
        }
        if (args.allowCrossModelSubtask !== undefined) {
          patch.allowCrossModelSubtask = Boolean(args.allowCrossModelSubtask)
        }
        if (args.forwardToFeishu !== undefined) {
          patch.forwardToFeishu = Boolean(args.forwardToFeishu)
        }
        const updated = await deps.updateBot(target.id, patch)
        return {
          content: `已更新 Bot「${updated.name}」(${updated.id})`,
          details: updated
        }
      }
    },

    {
      name: 'bot_delete',
      label: '删除指定 Bot',
      description:
        '永久删除一个手下 Bot（会中止其进行中的对话、自动从所有群聊移出并清理其例程、记忆与聊天记录）。主管 Bot 自身不可删除。',
      scope: 'pi-bot',
      matchSession: isChiefSession,
      parameters: {
        type: 'object',
        properties: {
          botId: { type: 'string', description: '要删除的 Bot ID 或名称' }
        },
        required: ['botId']
      },
      async execute(args) {
        const target = resolveBot(args.botId)
        if (!target) {
          return { content: `未找到 Bot：${String(args.botId ?? '')}`, isError: true }
        }
        if (target.id === CHIEF_BOT_ID || target.isChief) {
          return {
            content: '主管 Bot 自身不可删除，但可以修改其名称、人设或默认模型。',
            isError: true
          }
        }
        try {
          const res = await deps.deleteBot(target.id)
          if (!res.deleted) {
            return { content: `未找到 Bot：${target.id}`, isError: true }
          }
          return {
            content: JSON.stringify(
              {
                ok: true,
                deletedBotId: target.id,
                deletedBotName: target.name
              },
              null,
              2
            ),
            details: { botId: target.id, name: target.name }
          }
        } catch (err) {
          return {
            content: err instanceof Error ? err.message : String(err),
            isError: true
          }
        }
      }
    },

    {
      name: 'group_list',
      label: '列出所有 Bot 群聊',
      description:
        '列出所有 Bot 协作群聊的完整信息，包括群 ID、chatId、名称、简介、SOP、协作模式、接力上限、成员名单、共享产物数量与当前是否运行中。',
      scope: 'pi-bot',
      matchSession: isChiefSession,
      parameters: {
        type: 'object',
        properties: {}
      },
      async execute() {
        const groups = deps.listGroups().map((g) => ({
          id: g.id,
          chatId: groupChatId(g.id),
          name: g.name,
          description: g.description,
          sop: g.sop,
          mode: resolveGroupMode(g),
          maxHops: g.maxHops,
          forwardToFeishu: g.forwardToFeishu,
          defaultWorkspaceId: g.defaultWorkspaceId,
          members: g.memberBotIds.map((id) => ({
            id,
            name: deps.getBot(id)?.name ?? id
          })),
          artifactCount: deps.listGroupArtifacts(g.id).length,
          running: deps.isGroupRunning(g.id)
        }))
        return {
          content: JSON.stringify({ groups }, null, 2),
          details: { count: groups.length }
        }
      }
    },

    {
      name: 'group_get',
      label: '查看群聊完整详情',
      description:
        '查看指定 Bot 群聊的完整配置、SOP、成员列表、共享产物列表以及近期聊天记录。',
      scope: 'pi-bot',
      matchSession: isChiefSession,
      parameters: {
        type: 'object',
        properties: {
          groupId: { type: 'string', description: '目标群聊 ID 或群名称' },
          recentLimit: {
            type: 'integer',
            description: '附带的最近消息条数（0-50，默认 15）'
          }
        },
        required: ['groupId']
      },
      async execute(args) {
        const group = resolveGroup(args.groupId)
        if (!group) {
          return { content: `未找到群聊：${String(args.groupId ?? '')}`, isError: true }
        }
        const rawLimit = args.recentLimit === undefined ? 15 : Number(args.recentLimit)
        const limit = Number.isFinite(rawLimit) ? Math.min(50, Math.max(0, Math.floor(rawLimit))) : 15
        const chatId = groupChatId(group.id)
        const payload = {
          id: group.id,
          chatId,
          name: group.name,
          description: group.description,
          sop: group.sop,
          mode: resolveGroupMode(group),
          maxHops: group.maxHops,
          forwardToFeishu: group.forwardToFeishu,
          defaultWorkspaceId: group.defaultWorkspaceId,
          running: deps.isGroupRunning(group.id),
          members: group.memberBotIds.map((id) => {
            const b = deps.getBot(id)
            return {
              id,
              name: b?.name ?? id,
              roleSummary: b?.roleSummary
            }
          }),
          artifacts: deps.listGroupArtifacts(group.id),
          recentMessages:
            limit > 0 ? formatHistoryItems(deps.readChatMessages(chatId, limit)) : []
        }
        return {
          content: JSON.stringify(payload, null, 2),
          details: { groupId: group.id }
        }
      }
    },

    {
      name: 'group_create',
      label: '拉 Bot 组建群聊',
      description: '从已有 Bot 中选择成员创建一个新的协作群聊。',
      scope: 'pi-bot',
      matchSession: isChiefSession,
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '群聊名称（如「每日研报小组」）' },
          description: { type: 'string', description: '可选：群简介与协作目标' },
          sop: {
            type: 'string',
            description: '可选：群协作规范 SOP（如各角色分工与交接顺序）'
          },
          mode: {
            type: 'string',
            enum: ['relay', 'roundtable', 'mention_only'],
            description: '群聊模式：relay（接力协作，默认）、roundtable（全员圆桌）、mention_only（仅 @ 触发）'
          },
          memberBotIds: {
            type: 'array',
            description: '拉入群聊的 Bot ID 或名称列表',
            items: { type: 'string' }
          },
          maxHops: {
            type: 'integer',
            description: 'Bot 之间接力回复上限（1-5，默认 5）'
          },
          defaultWorkspaceId: {
            type: 'string',
            description: '可选：群聊默认关联工作区 workspaceId'
          },
          forwardToFeishu: {
            type: 'boolean',
            description: '摸鱼模式是否允许转发飞书，默认 true'
          }
        },
        required: ['name', 'memberBotIds']
      },
      async execute(args) {
        const name = String(args.name ?? '').trim()
        const rawIds = Array.isArray(args.memberBotIds)
          ? args.memberBotIds.map((x) => String(x).trim()).filter(Boolean)
          : []
        if (!name || rawIds.length === 0) {
          return { content: '请提供群聊名称和至少一位成员 Bot ID', isError: true }
        }
        const resolvedIds = rawIds
          .map((token) => resolveBot(token)?.id)
          .filter((id): id is string => Boolean(id))

        if (resolvedIds.length === 0) {
          return { content: '未匹配到有效的成员 Bot', isError: true }
        }

        const rawMode = String(args.mode ?? '').trim()
        const mode: BotGroupMode =
          rawMode === 'roundtable' || rawMode === 'mention_only' ? rawMode : 'relay'

        const created = deps.createGroup({
          name,
          description: args.description ? String(args.description).trim() : undefined,
          sop: args.sop ? String(args.sop).trim() : undefined,
          mode,
          memberBotIds: Array.from(new Set(resolvedIds)),
          maxHops: args.maxHops ? Number(args.maxHops) : 5,
          defaultWorkspaceId: args.defaultWorkspaceId
            ? String(args.defaultWorkspaceId).trim()
            : undefined,
          forwardToFeishu:
            args.forwardToFeishu === undefined ? true : Boolean(args.forwardToFeishu)
        })

        return {
          content: JSON.stringify(
            {
              ok: true,
              groupId: created.id,
              chatId: groupChatId(created.id),
              name: created.name,
              memberBotIds: created.memberBotIds
            },
            null,
            2
          ),
          details: created
        }
      }
    },

    {
      name: 'group_update',
      label: '更新群聊配置',
      description:
        '修改已有群聊的名称、简介、协作规范 SOP、发言模式（relay/roundtable/mention_only）、接力上限、完整成员列表、默认工作区或飞书转发设置。',
      scope: 'pi-bot',
      matchSession: isChiefSession,
      parameters: {
        type: 'object',
        properties: {
          groupId: { type: 'string', description: '目标群聊 ID 或名称' },
          name: { type: 'string', description: '新群聊名称' },
          description: { type: 'string', description: '新群简介（传空字符串可清除）' },
          sop: { type: 'string', description: '新群协作规范 SOP（传空字符串可清除）' },
          mode: {
            type: 'string',
            enum: ['relay', 'roundtable', 'mention_only'],
            description: '群聊协作模式'
          },
          maxHops: {
            type: 'integer',
            description: 'Bot 间最大接力次数（1-5）'
          },
          memberBotIds: {
            type: 'array',
            items: { type: 'string' },
            description: '可选：整体替换群成员的 Bot ID 或名称列表'
          },
          defaultWorkspaceId: {
            type: 'string',
            description: '默认关联工作区 workspaceId（传空字符串可清除）'
          },
          forwardToFeishu: {
            type: 'boolean',
            description: '摸鱼模式是否允许转发飞书'
          }
        },
        required: ['groupId']
      },
      async execute(args) {
        const group = resolveGroup(args.groupId)
        if (!group) {
          return { content: `未找到群聊：${String(args.groupId ?? '')}`, isError: true }
        }
        const patch: BotGroupUpdateInput = {}
        if (args.name !== undefined) patch.name = String(args.name).trim()
        if (args.description !== undefined) patch.description = String(args.description)
        if (args.sop !== undefined) patch.sop = String(args.sop)
        if (args.mode !== undefined) {
          const rawMode = String(args.mode).trim()
          if (
            rawMode === 'relay' ||
            rawMode === 'roundtable' ||
            rawMode === 'mention_only'
          ) {
            patch.mode = rawMode
          }
        }
        if (args.maxHops !== undefined) {
          const n = Number(args.maxHops)
          if (Number.isFinite(n)) patch.maxHops = n
        }
        if (Array.isArray(args.memberBotIds)) {
          const resolvedIds = args.memberBotIds
            .map((token) => resolveBot(token)?.id)
            .filter((id): id is string => Boolean(id))
          if (resolvedIds.length === 0) {
            return { content: 'memberBotIds 未匹配到任何有效的 Bot', isError: true }
          }
          patch.memberBotIds = Array.from(new Set(resolvedIds))
        }
        if (args.defaultWorkspaceId !== undefined) {
          patch.defaultWorkspaceId = String(args.defaultWorkspaceId).trim()
        }
        if (args.forwardToFeishu !== undefined) {
          patch.forwardToFeishu = Boolean(args.forwardToFeishu)
        }
        const updated = deps.updateGroup(group.id, patch)
        return {
          content: JSON.stringify(
            {
              ok: true,
              groupId: updated.id,
              name: updated.name,
              mode: resolveGroupMode(updated),
              maxHops: updated.maxHops,
              memberBotIds: updated.memberBotIds
            },
            null,
            2
          ),
          details: updated
        }
      }
    },

    {
      name: 'group_manage_members',
      label: '管理群聊成员',
      description: '向已有群聊拉入或移出指定 Bot（支持传 Bot ID 或名称）。',
      scope: 'pi-bot',
      matchSession: isChiefSession,
      parameters: {
        type: 'object',
        properties: {
          groupId: { type: 'string', description: '目标群聊 ID 或名称' },
          addBotIds: {
            type: 'array',
            items: { type: 'string' },
            description: '要拉入群的 Bot ID 或名称列表'
          },
          removeBotIds: {
            type: 'array',
            items: { type: 'string' },
            description: '要移出群的 Bot ID 或名称列表'
          }
        },
        required: ['groupId']
      },
      async execute(args) {
        const group = resolveGroup(args.groupId)
        if (!group) {
          return { content: `未找到群聊：${String(args.groupId ?? '')}`, isError: true }
        }
        const addIds = Array.isArray(args.addBotIds)
          ? args.addBotIds
              .map((x) => resolveBot(x)?.id ?? String(x).trim())
              .filter(Boolean)
          : undefined
        const removeIds = Array.isArray(args.removeBotIds)
          ? args.removeBotIds
              .map((x) => resolveBot(x)?.id ?? String(x).trim())
              .filter(Boolean)
          : undefined
        const updated = deps.manageGroupMembers(group.id, addIds, removeIds)
        return {
          content: `已更新群聊「${updated.name}」成员（当前共 ${updated.memberBotIds.length} 人）`,
          details: updated
        }
      }
    },

    {
      name: 'group_delete',
      label: '删除指定群聊',
      description:
        '永久解散并删除一个 Bot 群聊（会中止群内进行中的讨论，并清理该群的聊天记录与共享产物）。',
      scope: 'pi-bot',
      matchSession: isChiefSession,
      parameters: {
        type: 'object',
        properties: {
          groupId: { type: 'string', description: '要删除的群聊 ID 或名称' }
        },
        required: ['groupId']
      },
      async execute(args, toolCtx) {
        const group = resolveGroup(args.groupId)
        if (!group) {
          return { content: `未找到群聊：${String(args.groupId ?? '')}`, isError: true }
        }
        const binding = deps.runtime.getBinding(toolCtx.sessionId)
        if (binding?.chatId === groupChatId(group.id)) {
          return {
            content: '当前正在该群聊会话中发言，无法在群内直接删除本群，请在主管 Bot 私聊中执行删除。',
            isError: true
          }
        }
        const res = deps.deleteGroup(group.id)
        if (!res.deleted) {
          return { content: `未找到群聊：${group.id}`, isError: true }
        }
        return {
          content: JSON.stringify(
            {
              ok: true,
              deletedGroupId: group.id,
              deletedGroupName: group.name
            },
            null,
            2
          ),
          details: { groupId: group.id, name: group.name }
        }
      }
    },

    {
      name: 'bot_send_message',
      label: '给手下 Bot 发私聊消息',
      description:
        '以主管 Bot 身份向指定手下 Bot 发送私聊消息并触发对方执行与回复（消息与回复都会真实保存在该 Bot 的私聊对话中）。默认等待对方回复完成后返回其回复正文；若只需下发任务不必阻塞等待，可将 waitForReply 设为 false。',
      scope: 'pi-bot',
      matchSession: isChiefSession,
      parameters: {
        type: 'object',
        properties: {
          botId: { type: 'string', description: '目标手下 Bot 的 ID 或名称' },
          message: { type: 'string', description: '要发送给该 Bot 的消息/任务指令' },
          waitForReply: {
            type: 'boolean',
            description: '是否等待对方本轮回复完成后再返回结果，默认 true；设为 false 则异步发送立即返回'
          },
          timeoutSeconds: {
            type: 'integer',
            description: '等待回复的超时秒数（10-300，默认 120）；超时后对方仍会在后台继续完成'
          }
        },
        required: ['botId', 'message']
      },
      async execute(args, toolCtx) {
        const ctx = deps.getPluginCtx()
        const binding = deps.runtime.getBinding(toolCtx.sessionId)
        const callerBot = binding ? deps.getBot(binding.botId) : undefined
        if (!ctx || !binding || !callerBot) {
          return { content: '无法定位当前主管 Bot 上下文', isError: true }
        }

        const targetBot = resolveBot(args.botId)
        if (!targetBot) {
          return { content: `未找到手下 Bot：${String(args.botId ?? '')}`, isError: true }
        }
        if (targetBot.id === callerBot.id || targetBot.isChief) {
          return { content: '不能给自己（主管 Bot）发送私聊消息', isError: true }
        }
        const message = String(args.message ?? '').trim()
        if (!message) {
          return { content: '消息内容不能为空', isError: true }
        }

        const waitForReply = args.waitForReply !== false
        const rawTimeout = Number(args.timeoutSeconds ?? 120)
        const timeoutMs =
          (Number.isFinite(rawTimeout) ? Math.min(300, Math.max(10, rawTimeout)) : 120) *
          1000

        try {
          const res = await deps.runtime.sendDmMessage(ctx, targetBot.id, message, undefined, {
            senderBot: callerBot,
            waitForCompletion: waitForReply,
            timeoutMs,
            signal: toolCtx.signal
          })
          return {
            content: JSON.stringify(
              {
                ok: !res.error,
                botId: targetBot.id,
                botName: targetBot.name,
                chatId: res.chatId,
                waiting: waitForReply,
                completed: Boolean(res.completed),
                timedOut: Boolean(res.timedOut),
                reply: res.replyText ?? '',
                error: res.error,
                note: !waitForReply
                  ? '消息已异步发送，稍后可调用 chat_read_history 查看回复。'
                  : res.timedOut
                    ? '等待超时，对方仍在后台继续处理，稍后可调用 chat_read_history 查看完整回复。'
                    : undefined
              },
              null,
              2
            ),
            details: { botId: targetBot.id, chatId: res.chatId, completed: res.completed }
          }
        } catch (err) {
          return {
            content: err instanceof Error ? err.message : String(err),
            isError: true
          }
        }
      }
    },

    {
      name: 'group_send_message',
      label: '向 Bot 群聊发消息',
      description:
        '以主管 Bot 身份向指定 Bot 群聊发送消息并触发群成员回复/接力协作（支持 @成员名 或通过 mentionedBotIds 指定先发言的成员；消息与各成员回复都会真实保存在群聊对话中）。',
      scope: 'pi-bot',
      matchSession: isChiefSession,
      parameters: {
        type: 'object',
        properties: {
          groupId: { type: 'string', description: '目标群聊 ID 或群名称' },
          message: {
            type: 'string',
            description: '要发到群里的消息内容（可在正文里写 @成员名 定向点名）'
          },
          mentionedBotIds: {
            type: 'array',
            items: { type: 'string' },
            description: '可选：显式 @ 的群成员 Bot ID 或名称列表'
          },
          waitForReply: {
            type: 'boolean',
            description: '是否等待本轮群聊发言与接力完成后返回各成员回复汇总，默认 true；设为 false 则异步发群后立即返回'
          },
          timeoutSeconds: {
            type: 'integer',
            description: '等待群聊本轮完成的超时秒数（15-300，默认 180）；超时后群聊仍会在后台继续完成'
          }
        },
        required: ['groupId', 'message']
      },
      async execute(args, toolCtx) {
        const ctx = deps.getPluginCtx()
        const binding = deps.runtime.getBinding(toolCtx.sessionId)
        const callerBot = binding ? deps.getBot(binding.botId) : undefined
        if (!ctx || !binding || !callerBot) {
          return { content: '无法定位当前主管 Bot 上下文', isError: true }
        }

        const group = resolveGroup(args.groupId)
        if (!group) {
          return { content: `未找到群聊：${String(args.groupId ?? '')}`, isError: true }
        }
        if (binding.chatId === groupChatId(group.id)) {
          return {
            content:
              '你当前正处于该群聊会话中，直接输出群聊回复内容（可 @其他成员）即可，无需调用 group_send_message。',
            isError: true
          }
        }
        const message = String(args.message ?? '').trim()
        if (!message) {
          return { content: '消息内容不能为空', isError: true }
        }
        if (deps.isGroupRunning(group.id)) {
          return {
            content: `群聊「${group.name}」当前正在进行讨论，请等待本轮结束后再发送消息。`,
            isError: true
          }
        }

        const mentionedIds = Array.isArray(args.mentionedBotIds)
          ? args.mentionedBotIds
              .map((token) => resolveBot(token)?.id)
              .filter((id): id is string => Boolean(id))
          : undefined

        const waitForReply = args.waitForReply !== false

        if (!waitForReply) {
          void deps
            .sendGroupMessage(ctx, group.id, message, mentionedIds, callerBot)
            .catch((err) => {
              console.error('[pi-bot] chief group_send_message async error:', err)
            })
          return {
            content: JSON.stringify(
              {
                ok: true,
                groupId: group.id,
                groupName: group.name,
                chatId: groupChatId(group.id),
                waiting: false,
                note: '消息已发送到群聊并在后台触发成员回复，稍后可调用 chat_read_history 查看讨论进展。'
              },
              null,
              2
            ),
            details: { groupId: group.id, chatId: groupChatId(group.id) }
          }
        }

        const rawTimeout = Number(args.timeoutSeconds ?? 180)
        const timeoutMs =
          (Number.isFinite(rawTimeout) ? Math.min(300, Math.max(15, rawTimeout)) : 180) *
          1000

        try {
          const runPromise = deps.sendGroupMessage(
            ctx,
            group.id,
            message,
            mentionedIds,
            callerBot
          )
          // Swallow unhandled rejection if timeout/abort wins the race
          runPromise.catch((err) => {
            console.error('[pi-bot] chief group_send_message background error:', err)
          })

          type RaceOutcome =
            | {
                kind: 'done'
                value: {
                  chatId: string
                  messageId?: string
                  replies: Array<{ botId: string; botName: string; content: string }>
                }
              }
            | { kind: 'timeout' }
            | { kind: 'aborted' }

          const outcome = await new Promise<RaceOutcome>((resolve, reject) => {
            const timer = setTimeout(() => {
              cleanup()
              resolve({ kind: 'timeout' })
            }, timeoutMs)
            const onAbort = () => {
              cleanup()
              resolve({ kind: 'aborted' })
            }
            const cleanup = () => {
              clearTimeout(timer)
              toolCtx.signal?.removeEventListener('abort', onAbort)
            }
            if (toolCtx.signal) {
              if (toolCtx.signal.aborted) {
                onAbort()
                return
              }
              toolCtx.signal.addEventListener('abort', onAbort, { once: true })
            }
            runPromise.then(
              (value) => {
                cleanup()
                resolve({ kind: 'done', value })
              },
              (err) => {
                cleanup()
                reject(err)
              }
            )
          })

          if (outcome.kind === 'done') {
            return {
              content: JSON.stringify(
                {
                  ok: true,
                  groupId: group.id,
                  groupName: group.name,
                  chatId: outcome.value.chatId,
                  completed: true,
                  replyCount: outcome.value.replies.length,
                  replies: outcome.value.replies
                },
                null,
                2
              ),
              details: {
                groupId: group.id,
                chatId: outcome.value.chatId,
                replyCount: outcome.value.replies.length
              }
            }
          }

          return {
            content: JSON.stringify(
              {
                ok: true,
                groupId: group.id,
                groupName: group.name,
                chatId: groupChatId(group.id),
                completed: false,
                timedOut: outcome.kind === 'timeout',
                note:
                  outcome.kind === 'timeout'
                    ? '群聊消息已发出，群成员仍在后台接力回复中，稍后可调用 chat_read_history 查看完整讨论结果。'
                    : '已停止等待，群聊消息已发出。'
              },
              null,
              2
            ),
            details: { groupId: group.id, chatId: groupChatId(group.id), completed: false }
          }
        } catch (err) {
          return {
            content: err instanceof Error ? err.message : String(err),
            isError: true
          }
        }
      }
    },

    {
      name: 'chat_read_history',
      label: '查看 Bot 或群聊近期消息',
      description:
        '读取指定手下 Bot 私聊或指定群聊的近期聊天记录，用于跟进异步消息或检查团队讨论进展。',
      scope: 'pi-bot',
      matchSession: isChiefSession,
      parameters: {
        type: 'object',
        properties: {
          botId: { type: 'string', description: '目标 Bot ID 或名称（与 groupId / chatId 三选一）' },
          groupId: { type: 'string', description: '目标群聊 ID 或名称（与 botId / chatId 三选一）' },
          chatId: {
            type: 'string',
            description: '可选：直接传 chatId（如 dm_<botId> 或 group_<groupId>）'
          },
          limit: {
            type: 'integer',
            description: '读取最近消息条数（1-50，默认 20）'
          }
        }
      },
      async execute(args) {
        let chatId = ''
        let title = ''
        if (args.chatId) {
          chatId = String(args.chatId).trim()
          title = chatId
        } else if (args.botId) {
          const bot = resolveBot(args.botId)
          if (!bot) return { content: `未找到 Bot：${String(args.botId)}`, isError: true }
          chatId = dmChatId(bot.id)
          title = `私聊 · ${bot.name}`
        } else if (args.groupId) {
          const group = resolveGroup(args.groupId)
          if (!group) return { content: `未找到群聊：${String(args.groupId)}`, isError: true }
          chatId = groupChatId(group.id)
          title = `群聊 · ${group.name}`
        } else {
          return { content: '请提供 botId、groupId 或 chatId 之一', isError: true }
        }

        const rawLimit = Number(args.limit ?? 20)
        const limit = Number.isFinite(rawLimit)
          ? Math.min(50, Math.max(1, Math.floor(rawLimit)))
          : 20
        const messages = formatHistoryItems(deps.readChatMessages(chatId, limit))
        return {
          content: JSON.stringify(
            {
              chatId,
              title,
              count: messages.length,
              messages
            },
            null,
            2
          ),
          details: { chatId, count: messages.length }
        }
      }
    },

    {
      name: 'routine_create',
      label: '创建定时例程或主动发现规则',
      description:
        '为指定 Bot 创建一条定时自动任务（routine，如每天 09:00 汇总 Git）或 Muse 主动发现巡检规则（proactive，低打扰周期巡检，仅高价值发现才通知）。',
      scope: 'pi-bot',
      matchSession: isChiefSession,
      parameters: {
        type: 'object',
        properties: {
          botId: { type: 'string', description: '负责执行的 Bot ID（如 chief 或专业 Bot ID）' },
          name: { type: 'string', description: '规则名称' },
          kind: {
            type: 'string',
            enum: ['routine', 'proactive'],
            description: 'routine=定时必达任务；proactive=Muse 低打扰主动发现巡检'
          },
          scheduleType: {
            type: 'string',
            enum: ['cron', 'interval'],
            description: 'cron=5段Cron表达式；interval=每隔N分钟'
          },
          cronExpr: {
            type: 'string',
            description: '5段 Cron 表达式，如 "0 9 * * *"（每天 09:00）'
          },
          intervalMinutes: {
            type: 'integer',
            description: '间隔分钟数（最小 5）'
          },
          prompt: {
            type: 'string',
            description: '到点执行的任务/巡检指令'
          },
          targetChatId: {
            type: 'string',
            description: '可选：结果投递的目标会话 ID（默认投递到该 Bot 单聊）'
          },
          forwardToFeishu: {
            type: 'boolean',
            description: '摸鱼模式时是否转发飞书，默认 true'
          }
        },
        required: ['botId', 'name', 'kind', 'scheduleType', 'prompt']
      },
      async execute(args) {
        const botId = String(args.botId ?? '').trim()
        const bot = deps.getBot(botId)
        if (!bot) return { content: `未找到 Bot：${botId}`, isError: true }

        const kind = args.kind === 'proactive' ? 'proactive' : 'routine'
        const scheduleType = args.scheduleType === 'cron' ? 'cron' : 'interval'
        const created = deps.createRoutine({
          botId: bot.id,
          targetChatId: args.targetChatId ? String(args.targetChatId).trim() : undefined,
          name: String(args.name ?? '').trim() || '未命名例程',
          kind,
          scheduleType,
          cronExpr: args.cronExpr ? String(args.cronExpr).trim() : undefined,
          intervalMinutes: args.intervalMinutes ? Number(args.intervalMinutes) : 120,
          prompt: String(args.prompt ?? '').trim(),
          forwardToFeishu:
            args.forwardToFeishu === undefined ? true : Boolean(args.forwardToFeishu)
        })
        return {
          content: JSON.stringify(
            {
              ok: true,
              routineId: created.id,
              name: created.name,
              kind: created.kind,
              schedule:
                created.scheduleType === 'cron'
                  ? created.cronExpr
                  : `每 ${created.intervalMinutes} 分钟`
            },
            null,
            2
          ),
          details: created
        }
      }
    },

    {
      name: 'routine_toggle',
      label: '启停定时例程/巡检规则',
      description: '开启或暂停指定的定时任务或主动发现规则。',
      scope: 'pi-bot',
      matchSession: isChiefSession,
      parameters: {
        type: 'object',
        properties: {
          routineId: { type: 'string', description: '例程 ID' },
          enabled: { type: 'boolean', description: 'true=启用，false=暂停' }
        },
        required: ['routineId', 'enabled']
      },
      async execute(args) {
        const routineId = String(args.routineId ?? '').trim()
        const updated = deps.toggleRoutine(routineId, Boolean(args.enabled))
        return {
          content: `已${updated.enabled ? '启用' : '暂停'}规则「${updated.name}」`,
          details: updated
        }
      }
    },

    {
      name: 'trigger_list',
      label: '列出所有外部事件触发器',
      description:
        '列出所有已配置的外部事件驱动触发器（Webhook、文件变更、Git 提交、桌面主会话完成），包含 Webhook 访问地址、目标 Bot、启停状态与最近触发记录。',
      scope: 'pi-bot',
      matchSession: isChiefSession,
      parameters: {
        type: 'object',
        properties: {}
      },
      async execute() {
        const baseUrl = deps.getWebhookBaseUrl()
        const items = deps.listTriggers().map((t) => ({
          id: t.id,
          name: t.name,
          botId: t.botId,
          botName: deps.getBot(t.botId)?.name ?? t.botId,
          type: t.type,
          enabled: t.enabled,
          targetChatId: t.targetChatId || dmChatId(t.botId),
          webhookUrl:
            t.type === 'webhook'
              ? `${baseUrl}/hooks/${t.webhookSlug || t.id}`
              : undefined,
          hasSecret: Boolean(t.webhookSecret),
          watchPath: t.watchPath,
          fileFilter: t.fileFilter,
          repoPath: t.repoPath,
          workspaceId: t.workspaceId,
          sessionStatuses: t.sessionStatuses,
          useValueGate: Boolean(t.useValueGate),
          minScore: t.minScore,
          cooldownSeconds: t.cooldownSeconds,
          reportToChief: Boolean(t.reportToChief),
          triggerCount: t.triggerCount ?? 0,
          lastStatus: t.lastStatus,
          lastSummary: t.lastSummary
        }))
        return {
          content: JSON.stringify({ webhookBaseUrl: baseUrl, triggers: items }, null, 2),
          details: { count: items.length }
        }
      }
    },

    {
      name: 'trigger_create',
      label: '创建外部事件触发器',
      description:
        '为指定 Bot 创建外部事件驱动唤醒规则，支持四类事件：webhook（本地 HTTP 回调）、file_change（文件/目录变更）、git_commit（Git 仓库新提交）、session_done（桌面/飞书主会话完成或出错）。触发后自动唤醒目标 Bot 分析并主动上报。',
      scope: 'pi-bot',
      matchSession: isChiefSession,
      parameters: {
        type: 'object',
        properties: {
          botId: { type: 'string', description: '负责响应的 Bot ID 或名称' },
          name: { type: 'string', description: '触发器名称' },
          type: {
            type: 'string',
            enum: ['webhook', 'file_change', 'git_commit', 'session_done'],
            description: '事件类型：webhook / file_change / git_commit / session_done'
          },
          prompt: {
            type: 'string',
            description: '事件触发时交给 Bot 执行的分析与上报指令'
          },
          targetChatId: {
            type: 'string',
            description: '可选：结果投递的目标会话 ID（默认投递到该 Bot 单聊）'
          },
          webhookSlug: {
            type: 'string',
            description: 'type=webhook 时可选：自定义路径标识（/hooks/<slug>）'
          },
          webhookSecret: {
            type: 'string',
            description: 'type=webhook 时可选：鉴权密钥（Bearer / X-Webhook-Secret / ?secret=）'
          },
          watchPath: {
            type: 'string',
            description: 'type=file_change 时必填：要监听的本地文件或目录绝对路径'
          },
          fileFilter: {
            type: 'string',
            description: 'type=file_change 时可选：逗号分隔的文件后缀或关键词过滤（如 .md,.ts）'
          },
          repoPath: {
            type: 'string',
            description: 'type=git_commit 时可选：Git 仓库目录路径（留空默认取 Bot/应用工作区）'
          },
          workspaceId: {
            type: 'string',
            description: 'type=session_done 或 git_commit 时可选：限定监听的 workspaceId'
          },
          sessionStatuses: {
            type: 'array',
            items: { type: 'string', enum: ['done', 'error'] },
            description: 'type=session_done 时可选：触发状态列表，默认 ["done","error"]'
          },
          useValueGate: {
            type: 'boolean',
            description: '是否启用 Muse 价值评分门控（低价值事件静默跳过），默认 false'
          },
          minScore: {
            type: 'integer',
            description: 'useValueGate=true 时的最低评分阈值（1-10，默认 7）'
          },
          cooldownSeconds: {
            type: 'integer',
            description: '触发冷却秒数（最小 5，默认 30），防止事件风暴'
          },
          forwardToFeishu: {
            type: 'boolean',
            description: '摸鱼模式是否转发飞书，默认 true'
          },
          reportToChief: {
            type: 'boolean',
            description: '手下 Bot 触发上报后，是否同时自动向主管 Bot 汇报，默认 false'
          }
        },
        required: ['botId', 'name', 'type', 'prompt']
      },
      async execute(args) {
        const bot = resolveBot(args.botId)
        if (!bot) {
          return { content: `未找到 Bot：${String(args.botId ?? '')}`, isError: true }
        }
        const rawType = String(args.type ?? '').trim() as EventTriggerType
        if (
          rawType !== 'webhook' &&
          rawType !== 'file_change' &&
          rawType !== 'git_commit' &&
          rawType !== 'session_done'
        ) {
          return { content: `无效的事件类型：${rawType}`, isError: true }
        }
        const prompt = String(args.prompt ?? '').trim()
        if (!prompt) {
          return { content: '触发指令 prompt 不能为空', isError: true }
        }
        if (rawType === 'file_change' && !String(args.watchPath ?? '').trim()) {
          return { content: 'file_change 类型触发器必须提供 watchPath 监听路径', isError: true }
        }

        const statusesRaw = Array.isArray(args.sessionStatuses)
          ? args.sessionStatuses.filter((s): s is 'done' | 'error' => s === 'done' || s === 'error')
          : undefined

        const created = deps.createTrigger({
          botId: bot.id,
          targetChatId: args.targetChatId ? String(args.targetChatId).trim() : undefined,
          name: String(args.name ?? '').trim() || '未命名事件触发器',
          type: rawType,
          prompt,
          webhookSlug: args.webhookSlug ? String(args.webhookSlug).trim() : undefined,
          webhookSecret: args.webhookSecret ? String(args.webhookSecret).trim() : undefined,
          watchPath: args.watchPath ? String(args.watchPath).trim() : undefined,
          fileFilter: args.fileFilter ? String(args.fileFilter).trim() : undefined,
          repoPath: args.repoPath ? String(args.repoPath).trim() : undefined,
          workspaceId: args.workspaceId ? String(args.workspaceId).trim() : undefined,
          sessionStatuses: statusesRaw?.length ? statusesRaw : undefined,
          useValueGate: Boolean(args.useValueGate),
          minScore: args.minScore !== undefined ? Number(args.minScore) : undefined,
          cooldownSeconds:
            args.cooldownSeconds !== undefined ? Number(args.cooldownSeconds) : 30,
          forwardToFeishu:
            args.forwardToFeishu === undefined ? true : Boolean(args.forwardToFeishu),
          reportToChief: Boolean(args.reportToChief)
        })

        const baseUrl = deps.getWebhookBaseUrl()
        return {
          content: JSON.stringify(
            {
              ok: true,
              triggerId: created.id,
              name: created.name,
              type: created.type,
              botId: created.botId,
              botName: bot.name,
              webhookUrl:
                created.type === 'webhook'
                  ? `${baseUrl}/hooks/${created.webhookSlug || created.id}`
                  : undefined
            },
            null,
            2
          ),
          details: created
        }
      }
    },

    {
      name: 'trigger_toggle',
      label: '启停外部事件触发器',
      description: '开启或暂停指定的外部事件触发器。',
      scope: 'pi-bot',
      matchSession: isChiefSession,
      parameters: {
        type: 'object',
        properties: {
          triggerId: { type: 'string', description: '触发器 ID' },
          enabled: { type: 'boolean', description: 'true=启用，false=暂停' }
        },
        required: ['triggerId', 'enabled']
      },
      async execute(args) {
        const triggerId = String(args.triggerId ?? '').trim()
        const updated = deps.toggleTrigger(triggerId, Boolean(args.enabled))
        return {
          content: `已${updated.enabled ? '启用' : '暂停'}事件触发器「${updated.name}」`,
          details: updated
        }
      }
    },

    {
      name: 'trigger_delete',
      label: '删除外部事件触发器',
      description: '永久删除指定的外部事件触发器并释放其文件/Webhook/Git 监听。',
      scope: 'pi-bot',
      matchSession: isChiefSession,
      parameters: {
        type: 'object',
        properties: {
          triggerId: { type: 'string', description: '要删除的触发器 ID' }
        },
        required: ['triggerId']
      },
      async execute(args) {
        const triggerId = String(args.triggerId ?? '').trim()
        const res = deps.deleteTrigger(triggerId)
        if (!res.deleted) {
          return { content: `未找到事件触发器：${triggerId}`, isError: true }
        }
        return {
          content: `已删除事件触发器「${res.trigger?.name ?? triggerId}」`,
          details: { triggerId }
        }
      }
    }
  ]

  return [...universalTools, ...chiefTools]
}
