import { randomUUID } from 'node:crypto'
import type { ThinkingLevel } from '../../../shared/models'
import type { AppToolDefinition, WorkerPluginContext } from '../../../shared/plugin-types'
import {
  dmChatId,
  groupChatId,
  type BotCreateInput,
  type BotGroup,
  type BotGroupCreateInput,
  type BotNotificationPayload,
  type BotProfile,
  type BotRoutine,
  type BotRoutineCreateInput,
  type BotUpdateInput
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

  const canRunCrossModelSubtask = (meta: { sessionId: string }): boolean => {
    const binding = deps.runtime.getBinding(meta.sessionId)
    if (!binding) return false
    if (binding.subtaskDepth >= 1) return false // Hard limit: maxSubtaskDepth = 1
    const bot = deps.getBot(binding.botId)
    return Boolean(bot?.allowCrossModelSubtask)
  }

  // ============================================================================
  // 1. Universal Bot Tools (scope: 'pi-bot')
  // ============================================================================

  const universalTools: AppToolDefinition[] = [
    {
      name: 'bot_list_models',
      label: '查询可用模型列表',
      description:
        '查询 Pi-App 已配置且允许当前 Bot 调用的可用模型（含供应商、模型 ID、是否支持深度思考、上下文窗口与多模态能力）。在准备调用 bot_run_subtask 前可先调用本工具选型。',
      scope: 'pi-bot',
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
        const whitelist = bot.allowedSubtaskModels ?? []
        const allowed =
          whitelist.length > 0
            ? allModels.filter((m) =>
                whitelist.some(
                  (w) =>
                    w.modelId === m.id &&
                    (w.provider === m.providerId || w.provider === m.provider)
                )
              )
            : allModels

        const rows = allowed.map((m) => ({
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
              allowCrossModelSubtask: bot.allowCrossModelSubtask,
              maxSubtasksPerTurn: bot.maxSubtasksPerTurn,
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
      name: 'bot_run_subtask',
      label: '跨模型子会话攻坚',
      description:
        '新建一个独立的临时 Side Session，调用指定的其他模型与思考强度完成专项子任务（如深度推理、复杂代码重构、多模态分析等）。执行完成后自动回收子会话并在主时间线生成可折叠子线程卡片。禁止递归嵌套。',
      scope: 'pi-bot',
      matchSession: canRunCrossModelSubtask,
      parameters: {
        type: 'object',
        properties: {
          title: {
            type: 'string',
            description: '简短子任务标题（展示在前端折叠卡片头）'
          },
          provider: {
            type: 'string',
            description: '目标模型供应商 ID 或名称（从 bot_list_models 获取）'
          },
          modelId: {
            type: 'string',
            description: '目标模型 ID（从 bot_list_models 获取）'
          },
          thinkingLevel: {
            type: 'string',
            enum: VALID_THINKING,
            description: '可选：子任务思考强度，默认跟随当前 Bot 设置'
          },
          taskPrompt: {
            type: 'string',
            description: '清晰完整的子任务指令与必要上下文'
          },
          cwd: {
            type: 'string',
            description: '可选：子任务执行工作目录'
          },
          readOnly: {
            type: 'boolean',
            description: '可选：是否限制为只读分析模式（禁用写文件与 bash）'
          }
        },
        required: ['provider', 'modelId', 'taskPrompt']
      },
      async execute(args, toolCtx) {
        const ctx = deps.getPluginCtx()
        const binding = deps.runtime.getBinding(toolCtx.sessionId)
        const bot = binding ? deps.getBot(binding.botId) : undefined
        if (!ctx || !binding || !bot) {
          return { content: '无法定位当前 Bot 上下文', isError: true }
        }
        if (!bot.allowCrossModelSubtask) {
          return { content: '该 Bot 未开启「允许跨模型新建子会话」权限。', isError: true }
        }
        if (binding.subtaskDepth >= 1) {
          return { content: '已达到最大子会话嵌套深度（maxSubtaskDepth = 1），禁止递归调用。', isError: true }
        }
        const limit = Math.max(1, bot.maxSubtasksPerTurn || 3)
        if (binding.subtaskCountInTurn >= limit) {
          return {
            content: `本轮已达到最大子会话调用次数上限（${limit} 次），请基于已有结果直接汇总回复。`,
            isError: true
          }
        }

        const provider = String(args.provider ?? '').trim()
        const modelId = String(args.modelId ?? '').trim()
        const taskPrompt = String(args.taskPrompt ?? '').trim()
        if (!provider || !modelId || !taskPrompt) {
          return { content: '缺少必填参数：provider、modelId 或 taskPrompt', isError: true }
        }

        // Enforce whitelist if configured
        const whitelist = bot.allowedSubtaskModels ?? []
        if (whitelist.length > 0) {
          const ok = whitelist.some(
            (w) =>
              w.modelId === modelId &&
              w.provider.toLowerCase() === provider.toLowerCase()
          )
          if (!ok) {
            return {
              content: `模型 ${provider}/${modelId} 不在该 Bot 允许调用的白名单中。`,
              isError: true
            }
          }
        }

        binding.subtaskCountInTurn++
        const title = String(args.title ?? '').trim() || `跨模型子任务 (${modelId})`
        const thinkingLevel = parseThinking(args.thinkingLevel, bot.defaultThinkingLevel)

        const res = await deps.runtime.runSideSession(ctx, {
          bot,
          kind: 'subtask',
          title,
          taskPrompt,
          parentChatId: binding.chatId,
          attachCardToChat: true,
          model: { provider, modelId },
          thinkingLevel,
          cwd: args.cwd ? String(args.cwd) : undefined,
          readOnly: Boolean(args.readOnly),
          subtaskDepth: binding.subtaskDepth + 1,
          externalSignal: toolCtx.signal
        })

        deps.memory.appendJournal(
          bot.id,
          'subtask',
          `调用 ${res.helper.modelLabel ?? modelId} 完成「${title}」（${res.status}，耗时 ${Math.round((res.helper.durationMs ?? 0) / 1000)}s）`
        )

        if (res.status !== 'completed') {
          return {
            content: `子任务未完成（${res.status}）：${res.errorMessage || res.finalText || '无详情'}`,
            isError: true,
            details: { helperId: res.helper.id, status: res.status }
          }
        }

        return {
          content: JSON.stringify(
            {
              ok: true,
              helperId: res.helper.id,
              model: res.helper.modelLabel ?? modelId,
              thinkingLevel,
              durationMs: res.helper.durationMs,
              inputTokens: res.helper.inputTokens,
              outputTokens: res.helper.outputTokens,
              result: res.finalText
            },
            null,
            2
          ),
          details: { helperId: res.helper.id }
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
          allowCrossModelSubtask:
            args.allowCrossModelSubtask === undefined
              ? true
              : Boolean(args.allowCrossModelSubtask),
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
      name: 'bot_delegate',
      label: '委派任务给指定 Bot',
      description:
        '将专项任务委派给指定的专业 Bot，在其独立的 Side Session 中按该 Bot 的人设、记忆与默认模型执行，完成后在当前对话生成折叠结果卡片并返回精炼结论。',
      scope: 'pi-bot',
      matchSession: isChiefSession,
      parameters: {
        type: 'object',
        properties: {
          botId: { type: 'string', description: '目标 Bot ID 或名称' },
          title: { type: 'string', description: '委派任务简短标题' },
          taskPrompt: { type: 'string', description: '交给目标 Bot 执行的清晰任务指令' },
          cwd: { type: 'string', description: '可选：指定工作目录' },
          readOnly: { type: 'boolean', description: '可选：是否限制为只读模式' }
        },
        required: ['botId', 'taskPrompt']
      },
      async execute(args, toolCtx) {
        const ctx = deps.getPluginCtx()
        const binding = deps.runtime.getBinding(toolCtx.sessionId)
        if (!ctx || !binding) return { content: '无法定位当前上下文', isError: true }

        const query = String(args.botId ?? '').trim()
        const target =
          deps.getBot(query) ??
          deps.listBots().find((b) => b.name.toLowerCase() === query.toLowerCase())
        if (!target) {
          return { content: `未找到目标 Bot：${query}`, isError: true }
        }
        const taskPrompt = String(args.taskPrompt ?? '').trim()
        if (!taskPrompt) return { content: '缺少 taskPrompt', isError: true }

        const title = String(args.title ?? '').trim() || `委派给 ${target.name}`

        const res = await deps.runtime.runSideSession(ctx, {
          bot: target,
          kind: 'delegation',
          title,
          taskPrompt,
          parentChatId: binding.chatId,
          attachCardToChat: true,
          model: target.defaultModel,
          thinkingLevel: target.defaultThinkingLevel,
          cwd: args.cwd ? String(args.cwd) : undefined,
          readOnly: Boolean(args.readOnly),
          subtaskDepth: 1,
          externalSignal: toolCtx.signal
        })

        deps.memory.appendJournal(
          target.id,
          'delegation',
          `完成主管委派任务「${title}」（${res.status}）`
        )

        if (res.status !== 'completed') {
          return {
            content: `委派给「${target.name}」的任务未完成（${res.status}）：${res.errorMessage || res.finalText}`,
            isError: true
          }
        }

        return {
          content: JSON.stringify(
            {
              ok: true,
              botId: target.id,
              botName: target.name,
              model: res.helper.modelLabel,
              durationMs: res.helper.durationMs,
              result: res.finalText
            },
            null,
            2
          ),
          details: { helperId: res.helper.id, botId: target.id }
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
          memberBotIds: {
            type: 'array',
            description: '拉入群聊的 Bot ID 列表',
            items: { type: 'string' }
          },
          maxHops: {
            type: 'integer',
            description: 'Bot 之间接力回复上限（1-5，默认 2）'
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

        const created = deps.createGroup({
          name,
          description: args.description ? String(args.description).trim() : undefined,
          memberBotIds: Array.from(new Set(resolvedIds)),
          maxHops: args.maxHops ? Number(args.maxHops) : 2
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
