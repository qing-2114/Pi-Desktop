import { randomUUID } from 'node:crypto'
import type { WorkerPluginHostAPI } from '../../../shared/plugin-types'
import {
  PI_BOT_JOURNAL_INJECT_COUNT,
  PI_BOT_JOURNAL_INJECT_MAX_BYTES,
  PI_BOT_MEMORY_INJECT_MAX_BYTES,
  PI_BOT_MEMORY_MAX_ITEM_CHARS,
  PI_BOT_MEMORY_MAX_ITEMS,
  type BotJournalEntry,
  type BotMemoryItem,
  type BotModelRef,
  type BotNoteSummary,
  type BotProfile,
  type BotTimelineMessage
} from '../../../shared/pi-bot-types'
import type { PiBotStorage } from './storage'

function utf8Bytes(str: string): number {
  return Buffer.byteLength(str, 'utf-8')
}

function truncateChars(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  const chars = Array.from(clean)
  if (chars.length <= maxChars) return clean
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`
}

function normalizeForDedup(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .trim()
}

export class BotMemoryManager {
  constructor(private readonly storage: PiBotStorage) {}

  // ============================================================================
  // Layer 2: Controlled Itemized Memories (≤256 items, ≤300 chars, ≤8KB inject)
  // ============================================================================

  listMemories(botId: string): BotMemoryItem[] {
    return this.storage
      .loadMemories(botId)
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
        return b.updatedAt - a.updatedAt
      })
  }

  upsertMemory(
    botId: string,
    input: {
      id?: string
      content: string
      tags?: string[]
      pinned?: boolean
      confidence?: number
      source?: BotMemoryItem['source']
    }
  ): BotMemoryItem {
    const cleanContent = truncateChars(input.content, PI_BOT_MEMORY_MAX_ITEM_CHARS)
    if (!cleanContent) {
      throw new Error('记忆内容不能为空')
    }

    const now = Date.now()
    const items = this.storage.loadMemories(botId)

    // Update existing by id
    if (input.id) {
      const idx = items.findIndex((m) => m.id === input.id)
      if (idx >= 0) {
        const updated: BotMemoryItem = {
          ...items[idx],
          content: cleanContent,
          tags: input.tags ?? items[idx].tags,
          pinned: input.pinned ?? items[idx].pinned,
          confidence:
            input.confidence !== undefined
              ? Math.min(1, Math.max(0.1, input.confidence))
              : items[idx].confidence,
          updatedAt: now,
          lastAccessedAt: now
        }
        items[idx] = updated
        this.storage.saveMemories(botId, items)
        return updated
      }
    }

    // Deduplicate against existing entries
    const normNew = normalizeForDedup(cleanContent)
    const duplicate = items.find((m) => {
      const normOld = normalizeForDedup(m.content)
      return normOld === normNew || (normNew.length >= 10 && normOld.includes(normNew))
    })
    if (duplicate) {
      duplicate.content = cleanContent
      if (input.tags?.length) duplicate.tags = input.tags
      if (input.pinned !== undefined) duplicate.pinned = input.pinned
      duplicate.confidence = Math.max(duplicate.confidence, input.confidence ?? 0.8)
      duplicate.updatedAt = now
      duplicate.lastAccessedAt = now
      this.storage.saveMemories(botId, items)
      return duplicate
    }

    const created: BotMemoryItem = {
      id: `mem-${randomUUID().slice(0, 8)}`,
      content: cleanContent,
      tags: input.tags?.filter(Boolean).slice(0, 6),
      pinned: Boolean(input.pinned),
      confidence: Math.min(1, Math.max(0.1, input.confidence ?? 0.85)),
      source: input.source ?? 'manual',
      createdAt: now,
      updatedAt: now,
      lastAccessedAt: now
    }

    items.unshift(created)
    const trimmed = this.enforceMaxItems(items)
    this.storage.saveMemories(botId, trimmed)
    return created
  }

  deleteMemory(botId: string, memoryId: string): boolean {
    const items = this.storage.loadMemories(botId)
    const next = items.filter((m) => m.id !== memoryId)
    if (next.length === items.length) return false
    this.storage.saveMemories(botId, next)
    return true
  }

  clearMemories(botId: string): void {
    this.storage.saveMemories(botId, [])
  }

  private enforceMaxItems(items: BotMemoryItem[]): BotMemoryItem[] {
    if (items.length <= PI_BOT_MEMORY_MAX_ITEMS) return items
    const pinned = items.filter((m) => m.pinned)
    const normal = items
      .filter((m) => !m.pinned)
      .sort((a, b) => {
        const scoreA = a.confidence * 0.4 + (a.lastAccessedAt / 1e13) * 0.6
        const scoreB = b.confidence * 0.4 + (b.lastAccessedAt / 1e13) * 0.6
        return scoreB - scoreA
      })
    const remainingSlots = Math.max(0, PI_BOT_MEMORY_MAX_ITEMS - pinned.length)
    return [...pinned.slice(0, PI_BOT_MEMORY_MAX_ITEMS), ...normal.slice(0, remainingSlots)]
  }

  // ============================================================================
  // Layer 3 & 4 Helpers (Notes & Journal)
  // ============================================================================

  listNotes(botId: string): BotNoteSummary[] {
    return this.storage.listNotes(botId)
  }

  readNote(botId: string, slug: string): { slug: string; content: string } | null {
    return this.storage.readNote(botId, slug)
  }

  writeNote(botId: string, slug: string, content: string): BotNoteSummary {
    return this.storage.writeNote(botId, slug, content)
  }

  deleteNote(botId: string, slug: string): boolean {
    return this.storage.deleteNote(botId, slug)
  }

  appendJournal(
    botId: string,
    kind: BotJournalEntry['kind'],
    summary: string
  ): BotJournalEntry {
    const entry: BotJournalEntry = {
      id: `jrn-${randomUUID().slice(0, 8)}`,
      kind,
      summary: truncateChars(summary, 320),
      createdAt: Date.now()
    }
    this.storage.appendJournal(botId, entry)
    return entry
  }

  readJournal(botId: string, limit = 30): BotJournalEntry[] {
    return this.storage.readJournal(botId, limit)
  }

  // ============================================================================
  // Budget-Controlled System Prompt Assembly (≤ 8KB memories, ≤ 2KB journal)
  // ============================================================================

  buildSystemPrompt(
    bot: BotProfile,
    opts?: {
      handoffSummary?: string
      extraContext?: string
      subtaskDepth?: number
      readOnly?: boolean
    }
  ): string {
    const sections: string[] = []

    // 1. Persona (Layer 1 — full injection)
    const persona = this.storage.readPersona(bot.id).trim()
    sections.push(
      [
        `# Bot 身份：${bot.name}`,
        bot.roleSummary ? `> 职责定位：${bot.roleSummary}` : '',
        '',
        persona || `你是「${bot.name}」，请以专业、自然、简洁的风格协助用户。`
      ]
        .filter(Boolean)
        .join('\n')
    )

    // Optional pi-bot internal shared user profile (strictly isolated from coding workbench)
    const userProfile = this.storage.readUserProfile().trim()
    if (userProfile) {
      const cappedProfile =
        utf8Bytes(userProfile) > 2048 ? userProfile.slice(0, 700) : userProfile
      sections.push(`## 用户画像（Pi-Bot 专属）\n${cappedProfile}`)
    }

    // 2. Controlled Memories (Layer 2 — sorted by pinned + recency + confidence, hard-capped ≤ 8192 UTF-8 bytes)
    const memories = this.storage.loadMemories(bot.id).sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      const scoreA = a.confidence * 0.35 + (a.lastAccessedAt / 1e13) * 0.65
      const scoreB = b.confidence * 0.35 + (b.lastAccessedAt / 1e13) * 0.65
      return scoreB - scoreA
    })

    if (memories.length > 0) {
      const lines: string[] = []
      let usedBytes = 0
      for (const item of memories) {
        const prefix = item.pinned ? '- [置顶] ' : '- '
        const tagSuffix = item.tags?.length ? ` (${item.tags.join(', ')})` : ''
        const line = `${prefix}${item.content}${tagSuffix}`
        const lineBytes = utf8Bytes(`${line}\n`)
        if (usedBytes + lineBytes > PI_BOT_MEMORY_INJECT_MAX_BYTES) break
        lines.push(line)
        usedBytes += lineBytes
      }
      if (lines.length > 0) {
        sections.push(
          `## 长期记忆（共 ${memories.length} 条，已注入高优先级 ${lines.length} 条）\n${lines.join('\n')}`
        )
      }
    }

    // 3. Notes Index (Layer 3 — titles only; read on demand via bot_note_read)
    const notes = this.storage.listNotes(bot.id)
    if (notes.length > 0) {
      const noteLines = notes
        .slice(0, 30)
        .map((n) => `- \`${n.slug}\`：${n.title}`)
      sections.push(
        `## 专项笔记索引（如需详细内容，请调用 \`bot_note_read\` 按需读取）\n${noteLines.join('\n')}`
      )
    }

    // 4. Recent Journal (Layer 4 — last 10 entries, ≤ 2048 UTF-8 bytes)
    const journal = this.storage.readJournal(bot.id, PI_BOT_JOURNAL_INJECT_COUNT)
    if (journal.length > 0) {
      const jLines: string[] = []
      let jBytes = 0
      for (let i = journal.length - 1; i >= 0; i--) {
        const entry = journal[i]
        const ts = new Date(entry.createdAt).toLocaleString('zh-CN', {
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit'
        })
        const line = `- [${ts}] (${entry.kind}) ${entry.summary}`
        const bytes = utf8Bytes(`${line}\n`)
        if (jBytes + bytes > PI_BOT_JOURNAL_INJECT_MAX_BYTES) break
        jLines.unshift(line)
        jBytes += bytes
      }
      if (jLines.length > 0) {
        sections.push(`## 近期后台动态日志\n${jLines.join('\n')}`)
      }
    }

    // 5. Handoff summary from previous Fold / Session Rotation
    const handoff = (opts?.handoffSummary ?? bot.handoffSummary ?? '').trim()
    if (handoff) {
      sections.push(`## 上一阶段对话交接摘要\n${handoff}`)
    }

    // 6. Runtime capability guidance (full read/write/bash + temporary tool authoring clearance)
    const tempToolsDir = this.storage.getBotTempToolsDir(bot.id)
    const capLines: string[] = [
      '## 运行规则与工具权限说明',
      '- **完整读写与扩展插件权限**：你在所有运行模式（单聊、群聊、定时例程、主动巡检、事件触发）下均拥有完整的本地文件读写（`read` / `write` / `edit` / `grep` / `find` / `ls`）、终端执行（`bash`）、联网搜索与网页正文抓取（`web_search` / `fetch_content`）、图像生成（`generate_image`）、浏览器自动化控制（`browser_*`，支持 Chrome / Edge / 内置浏览器）以及飞书 IM 推送与跨项目派发（`im_send_message` / `im_send_image` / `im_send_file` / `im_list_projects_and_sessions` / `im_read_session_detail` / `im_dispatch_task`）权限，且所有联网请求自动继承免 TUN 系统代理。请直接使用自身能力独立完成任务，不要发起后台子会话或委派子任务卡片。',
      '- **基础工具使用原则**：优先使用专用文件工具（`read` 读取、`edit` 精准修改已有文件、`write` 创建/覆写文件、`grep`/`find`/`ls` 检索目录），仅在需要运行脚本、命令或外部工具时调用 `bash`；修改文件前先读取确认内容，涉及本地产物时清晰告知文件路径，回复保持自然、准确、简洁。',
      `- **按需自建临时工具（重要）**：当现有内置工具不足以直接完成任务时（例如抓取特定博主/网页/RSS/接口更新、批量处理数据、格式转换、调用脚本化外部服务等），**允许并鼓励你直接编写代码创建临时脚本/工具并运行来完成任务**（支持 Node.js、Python、PowerShell/Bash 等）。`,
      `  - **严格限定为临时工具**：所有临时脚本与中间产物请统一写入你的专属临时目录 \`${tempToolsDir}\`，严禁污染用户的项目源码仓库或将其注册为永久插件；`,
      '  - **用后清理**：一次性临时脚本执行完毕拿到结果后，应主动删除临时文件（或仅在 `bot_note_write` 中记录轻量状态游标如最新帖子 ID/时间戳），保持环境整洁，绝不将临时工具当作持久代码留存在项目目录中。',
      '- **记忆与状态沉淀**：如需沉淀新的长期事实、偏好或待办约定，可调用 `bot_memory_write`；如需整理专题资料或记录持续巡检游标，可调用 `bot_note_read` / `bot_note_write`。',
      '- **主动提醒与跨会话发言**：如需主动向用户推送提醒（红点 + 桌面弹窗 + 摸鱼飞书卡片），可调用 `bot_notify_user`；如需主动向自己的单聊或所属群聊发送一条新消息，可先调用 `bot_list_my_chats` 查看所属群聊，再调用 `bot_post_message` 发送。'
    ]
    if (bot.isChief) {
      capLines.push(
        '- 作为主管 Bot，你拥有完整的团队、群聊、定时与事件触发管理权限：',
        '  - Bot 增删改查：`bot_list_models`、`bot_list`、`bot_get`、`bot_create`、`bot_update`、`bot_delete`（主管自身不可删除）。',
        '  - 群聊增删改查：`group_list`、`group_get`、`group_create`、`group_update`、`group_manage_members`、`group_delete`。',
        '  - 团队通信与进度跟进：`bot_send_message`（给手下 Bot 发私聊消息并触发回复）、`group_send_message`（向群聊发消息并触发协作接力）、`chat_read_history`（查看单聊或群聊近期记录）。',
        '  - 定时与事件驱动触发：`routine_create`、`routine_toggle`、`trigger_list`、`trigger_create`（支持 Webhook / 文件变更 / Git 提交 / 桌面会话完成事件唤醒 Bot）、`trigger_toggle`、`trigger_delete`。'
      )
    } else {
      capLines.push(
        '- 作为团队专业 Bot，当你完成主管异步派发的任务、定时巡检或事件监控中发现重要进展时，可调用 `bot_report_to_chief` 主动向主管 Bot 汇报结论并唤醒主管跟进。'
      )
    }
    sections.push(capLines.join('\n'))

    if (opts?.extraContext?.trim()) {
      sections.push(opts.extraContext.trim())
    }

    return sections.join('\n\n---\n\n')
  }

  // ============================================================================
  // Silent Memory Extraction & Rotation Handoff Summary
  // ============================================================================

  async extractMemoriesFromMessages(
    host: WorkerPluginHostAPI,
    bot: BotProfile,
    recentMessages: BotTimelineMessage[],
    routerModel?: BotModelRef | null
  ): Promise<number> {
    const transcript = this.formatTimelineForSummary(recentMessages, 24)
    if (!transcript.trim()) return 0

    const existingMemories = this.storage
      .loadMemories(bot.id)
      .slice(0, 40)
      .map((m) => `- ${m.content}`)
      .join('\n')

    const modelRef = routerModel ?? bot.defaultModel ?? undefined
    try {
      const raw = await host.completeText({
        providerId: modelRef?.provider,
        modelId: modelRef?.modelId,
        thinkingLevel: 'off',
        systemPrompt:
          '你是记忆提炼器。请从给定对话中提取值得长期记住的事实、用户偏好、关键决策或长期目标。忽略寒暄、一次性临时细节和已存在的记忆。严格返回 JSON 数组，格式：[{"content":"不超过120字的精炼事实","tags":["标签"],"confidence":0.85}]。若无值得提取的新记忆，返回 []。不要输出 Markdown 代码块以外的多余文字。',
        prompt: [
          `Bot 名称：${bot.name}`,
          existingMemories ? `已有记忆（避免重复）：\n${existingMemories}` : '',
          `近期对话：\n${transcript}`
        ]
          .filter(Boolean)
          .join('\n\n'),
        maxTokens: 600,
        timeoutMs: 25_000
      })

      const parsed = this.extractJsonArray(raw)
      let added = 0
      for (const item of parsed.slice(0, 6)) {
        const content = String(item.content ?? '').trim()
        if (content.length < 4) continue
        const tags = Array.isArray(item.tags)
          ? item.tags.map((t) => String(t).trim()).filter(Boolean)
          : undefined
        const confidence =
          typeof item.confidence === 'number' ? item.confidence : 0.8
        this.upsertMemory(bot.id, {
          content,
          tags,
          confidence,
          source: 'extracted'
        })
        added++
      }
      return added
    } catch (err) {
      console.warn(`[pi-bot] Silent memory extraction failed for ${bot.id}:`, err)
      return 0
    }
  }

  async generateHandoffSummary(
    host: WorkerPluginHostAPI,
    bot: BotProfile,
    recentMessages: BotTimelineMessage[],
    routerModel?: BotModelRef | null
  ): Promise<string> {
    const transcript = this.formatTimelineForSummary(recentMessages, 30)
    if (!transcript.trim()) return bot.handoffSummary ?? ''

    const modelRef = routerModel ?? bot.defaultModel ?? undefined
    try {
      const raw = await host.completeText({
        providerId: modelRef?.provider,
        modelId: modelRef?.modelId,
        thinkingLevel: 'off',
        systemPrompt:
          '你是会话轮转交接摘要助手。请将以下近期对话浓缩为一段结构化交接摘要（控制在 600 字以内），包含：1）正在推进的主题/任务；2）已达成的关键结论或产出；3）待跟进事项。使用简洁中文要点，直接输出正文。',
        prompt: [
          bot.handoffSummary ? `此前交接摘要：\n${bot.handoffSummary}` : '',
          `最新对话片段：\n${transcript}`
        ]
          .filter(Boolean)
          .join('\n\n'),
        maxTokens: 900,
        timeoutMs: 25_000
      })
      return raw.trim().slice(0, 2500)
    } catch (err) {
      console.warn(`[pi-bot] Handoff summary generation failed for ${bot.id}:`, err)
      return transcript.slice(-1200)
    }
  }

  private formatTimelineForSummary(
    messages: BotTimelineMessage[],
    maxCount: number
  ): string {
    const slice = messages.slice(-maxCount)
    const lines: string[] = []
    for (const msg of slice) {
      if (msg.kind === 'user') {
        lines.push(`[用户] ${msg.content.slice(0, 800)}`)
      } else if (msg.kind === 'bot') {
        lines.push(`[${msg.botName}] ${msg.content.slice(0, 1000)}`)
      } else if (msg.kind === 'helper_card' && msg.helper.resultSummary) {
        lines.push(
          `[后台任务:${msg.helper.title}] ${msg.helper.resultSummary.slice(0, 500)}`
        )
      }
    }
    return lines.join('\n\n')
  }

  private extractJsonArray(raw: string): Array<Record<string, unknown>> {
    const cleaned = raw.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim()
    const start = cleaned.indexOf('[')
    const end = cleaned.lastIndexOf(']')
    if (start === -1 || end <= start) return []
    try {
      const parsed = JSON.parse(cleaned.slice(start, end + 1))
      return Array.isArray(parsed)
        ? parsed.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        : []
    } catch {
      return []
    }
  }
}
