import { randomUUID } from 'node:crypto'
import type { ThinkingLevel } from '../../../shared/models'
import type { AppToolDefinition, WorkerPluginContext } from '../../../shared/plugin-types'
import {
  dmChatId,
  groupChatId,
  type BotCreateInput,
  type BotGroup,
  type BotGroupCreateInput,
  type BotGroupMode,
  type BotNotificationPayload,
  type BotProfile,
  type BotRoutine,
  type BotRoutineCreateInput,
  type BotUpdateInput,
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
  createBot: (input: BotCreateInput) => BotProfile
  updateBot: (botId: string, patch: BotUpdateInput) => Promise<BotProfile>
  listGroups: () => BotGroup[]
  createGroup: (input: BotGroupCreateInput) => BotGroup
  manageGroupMembers: (
    groupId: string,
    addBotIds?: string[],
    removeBotIds?: string[]
  ) => BotGroup
  createRoutine: (input: BotRoutineCreateInput) => BotRoutine
  toggleRoutine: (routineId: string, enabled: boolean) => BotRoutine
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
    const binding = deps.runtime.getBinding(meta.sessionId)
    return Boolean(binding?.isChief)
  }

  const isGroupSession = (meta: { sessionId: string }): boolean => {
    const binding = deps.runtime.getBinding(meta.sessionId)
    return Boolean(binding?.chatId.startsWith('group_'))
  }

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
      name: 'bot_memory_write',
      label: '写入 Bot 长期记忆',
      description:
        '将值得长期记住的用户偏好、关键事实或长期约定写入当前 Bot 的隔离记忆库（最多 256 条，单条 ≤ 300 字，自动去重）。',
      scope: 'pi-bot',
      parameters: {
        type: 'object',
        properties: {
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
            description: '是否置顶（置顶记忆会最优先注入上下文）'
          }
        },
        required: ['content']
      },
      async execute(args, toolCtx) {
        const binding = deps.runtime.getBinding(toolCtx.sessionId)
        if (!binding) return { content: '无法定位当前 Bot', isError: true }
        const content = String(args.content ?? '').trim()
        if (!content) return { content: '记忆内容不能为空', isError: true }
        const tags = Array.isArray(args.tags)
          ? args.tags.map((t) => String(t).trim()).filter(Boolean)
          : undefined
        const item = deps.memory.upsertMemory(binding.botId, {
          content,
          tags,
          pinned: Boolean(args.pinned),
          source: 'tool'
        })
        deps.getPluginCtx()?.emit('bot_memories_updated', {
          botId: binding.botId,
          memories: deps.memory.listMemories(binding.botId)
        })
        return {
          content: `已保存记忆（id: ${item.id}）：${item.content}`,
          details: item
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
    }
  ]

  // ============================================================================
  // 2. Chief-Only Management Tools (scope: 'pi-bot' && isChief === true)
  // ============================================================================

  const chiefTools: AppToolDefinition[] = [
    {
      name: 'bot_list',
      label: '列出所有 Bot',
      description: '列出当前 Pi-Bot 工作区中所有 Bot 的 ID、名称、职责、默认模型、思考强度与运行态。',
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
          name: b.name,
          isChief: Boolean(b.isChief),
          roleSummary: b.roleSummary,
          defaultModel: b.defaultModel
            ? `${b.defaultModel.provider}/${b.defaultModel.modelId}`
            : '跟随应用默认',
          defaultThinkingLevel: b.defaultThinkingLevel,
          allowCrossModelSubtask: b.allowCrossModelSubtask,
          forwardToFeishu: b.forwardToFeishu,
          state: states[b.id] ?? 'idle'
        }))
        const groups = deps.listGroups().map((g) => ({
          id: g.id,
          name: g.name,
          memberBotIds: g.memberBotIds,
          maxHops: g.maxHops
        }))
        return {
          content: JSON.stringify({ bots, groups }, null, 2),
          details: { botCount: bots.length, groupCount: groups.length }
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
            description: '是否允许新建子会话调用其他模型，默认 true'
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
          defaultThinkingLevel: parseThinking(args.thinkingLevel, 'medium'),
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
      description: '修改已有 Bot 的名称、职责、提示词、默认模型、思考强度或跨模型权限。',
      scope: 'pi-bot',
      matchSession: isChiefSession,
      parameters: {
        type: 'object',
        properties: {
          botId: { type: 'string', description: '目标 Bot ID（可用 bot_list 查询）' },
          name: { type: 'string', description: '新名称' },
          roleSummary: { type: 'string', description: '新职责简介' },
          persona: { type: 'string', description: '新提示词全文' },
          provider: { type: 'string', description: '新默认模型供应商' },
          modelId: { type: 'string', description: '新默认模型 ID' },
          thinkingLevel: { type: 'string', enum: VALID_THINKING },
          allowCrossModelSubtask: { type: 'boolean' },
          forwardToFeishu: { type: 'boolean' }
        },
        required: ['botId']
      },
      async execute(args) {
        const botId = String(args.botId ?? '').trim()
        if (!botId) return { content: '缺少 botId', isError: true }
        const patch: BotUpdateInput = {}
        if (args.name !== undefined) patch.name = String(args.name).trim()
        if (args.roleSummary !== undefined) patch.roleSummary = String(args.roleSummary).trim()
        if (args.persona !== undefined) patch.persona = String(args.persona)
        if (args.provider && args.modelId) {
          patch.defaultModel = {
            provider: String(args.provider).trim(),
            modelId: String(args.modelId).trim()
          }
        }
        if (args.thinkingLevel !== undefined) {
          patch.defaultThinkingLevel = parseThinking(args.thinkingLevel, 'medium')
        }
        if (args.allowCrossModelSubtask !== undefined) {
          patch.allowCrossModelSubtask = Boolean(args.allowCrossModelSubtask)
        }
        if (args.forwardToFeishu !== undefined) {
          patch.forwardToFeishu = Boolean(args.forwardToFeishu)
        }
        const updated = await deps.updateBot(botId, patch)
        return {
          content: `已更新 Bot「${updated.name}」(${updated.id})`,
          details: updated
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
            description: '拉入群聊的 Bot ID 列表',
            items: { type: 'string' }
          },
          maxHops: {
            type: 'integer',
            description: 'Bot 之间接力回复上限（1-5，默认 5）'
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
          .map((token) => {
            const direct = deps.getBot(token)
            if (direct) return direct.id
            const byName = deps
              .listBots()
              .find((b) => b.name.toLowerCase() === token.toLowerCase())
            return byName?.id
          })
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
          maxHops: args.maxHops ? Number(args.maxHops) : 5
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
      name: 'group_manage_members',
      label: '管理群聊成员',
      description: '向已有群聊拉入或移出指定 Bot。',
      scope: 'pi-bot',
      matchSession: isChiefSession,
      parameters: {
        type: 'object',
        properties: {
          groupId: { type: 'string', description: '目标群聊 ID' },
          addBotIds: {
            type: 'array',
            items: { type: 'string' },
            description: '要拉入群的 Bot ID 列表'
          },
          removeBotIds: {
            type: 'array',
            items: { type: 'string' },
            description: '要移出群的 Bot ID 列表'
          }
        },
        required: ['groupId']
      },
      async execute(args) {
        const groupId = String(args.groupId ?? '').trim()
        if (!groupId) return { content: '缺少 groupId', isError: true }
        const addIds = Array.isArray(args.addBotIds)
          ? args.addBotIds.map((x) => String(x).trim())
          : undefined
        const removeIds = Array.isArray(args.removeBotIds)
          ? args.removeBotIds.map((x) => String(x).trim())
          : undefined
        const updated = deps.manageGroupMembers(groupId, addIds, removeIds)
        return {
          content: `已更新群聊「${updated.name}」成员（当前共 ${updated.memberBotIds.length} 人）`,
          details: updated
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
    }
  ]

  return [...universalTools, ...chiefTools]
}
