import { randomUUID } from 'node:crypto'
import type { WorkerPluginHostAPI } from '../../../shared/plugin-types'
import {
  PI_BOT_JOURNAL_INJECT_COUNT,
  PI_BOT_JOURNAL_INJECT_MAX_BYTES,
  PI_BOT_MEMORY_INJECT_MAX_BYTES,
  PI_BOT_MEMORY_MAX_ITEM_CHARS,
  PI_BOT_MEMORY_MAX_ITEMS,
  type BotJournalEntry,
  type BotMemoryConsolidationResult,
  type BotMemoryExtractResult,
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

function extractSearchTokens(text: string): Set<string> {
  const tokens = new Set<string>()
  const lower = text.toLowerCase()

  // ASCII / alphanumeric words (length >= 2)
  const latin = lower.match(/[a-z0-9_+#.-]{2,}/g) ?? []
  for (const w of latin) {
    tokens.add(w)
  }

  // CJK bigrams for lightweight lexical relevance without external dependencies
  const cjkChunks = lower.match(/[\u4e00-\u9fa5]{2,}/g) ?? []
  for (const chunk of cjkChunks) {
    const chars = Array.from(chunk)
    for (let i = 0; i < chars.length - 1; i++) {
      tokens.add(`${chars[i]}${chars[i + 1]}`)
    }
  }
  return tokens
}

function formatShortDate(ts: number): string {
  try {
    const d = new Date(ts)
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    return `${y}-${m}-${day}`
  } catch {
    return ''
  }
}

export type MemoryExtractionSourceContext =
  | { kind: 'dm' }
  | { kind: 'group'; groupName: string; groupDescription?: string }

export class BotMemoryManager {
  /** Per-bot async mutex chain so extraction & consolidation never race on memories.json */
  private botLocks = new Map<string, Promise<unknown>>()
  private consolidatingBots = new Set<string>()

  constructor(private readonly storage: PiBotStorage) {}

  private runSerialized<T>(botId: string, task: () => Promise<T>): Promise<T> {
    const prev = this.botLocks.get(botId) ?? Promise.resolve()
    const next = prev.catch(() => undefined).then(task)
    const tracked = next.finally(() => {
      if (this.botLocks.get(botId) === tracked) {
        this.botLocks.delete(botId)
      }
    })
    this.botLocks.set(botId, tracked)
    return next
  }

  isConsolidating(botId: string): boolean {
    return this.consolidatingBots.has(botId)
  }

  private recordMemoryMutation(botId: string, delta = 1): void {
    const state = this.storage.loadMemoryLifecycleState()
    const prev = state.consolidation[botId] ?? {
      lastConsolidatedAt: 0,
      changesSinceLastConsolidation: 0
    }
    state.consolidation[botId] = {
      ...prev,
      changesSinceLastConsolidation: Math.max(0, prev.changesSinceLastConsolidation + delta)
    }
    this.storage.saveMemoryLifecycleState(state)
  }

  private markConsolidated(botId: string, timestamp = Date.now()): void {
    const state = this.storage.loadMemoryLifecycleState()
    state.consolidation[botId] = {
      lastConsolidatedAt: timestamp,
      changesSinceLastConsolidation: 0
    }
    this.storage.saveMemoryLifecycleState(state)
  }

  // ============================================================================
  // Cursor Helpers for Incremental DM & Group Extraction
  // ============================================================================

  getUnextractedSlice(
    cursorKey: string,
    messages: BotTimelineMessage[],
    priorContextCount = 2
  ): {
    newMessages: BotTimelineMessage[]
    priorContext: BotTimelineMessage[]
    latestMessage?: BotTimelineMessage
  } {
    const meaningful = messages.filter(
      (m) =>
        (m.kind === 'user' && m.content.trim().length > 0) ||
        (m.kind === 'bot' && !m.isStreaming && !m.error && m.content.trim().length > 0) ||
        (m.kind === 'helper_card' && Boolean(m.helper.resultSummary?.trim()))
    )
    if (meaningful.length === 0) {
      return { newMessages: [], priorContext: [] }
    }

    const state = this.storage.loadMemoryLifecycleState()
    const cursor = state.cursors[cursorKey]

    let startIdx = 0
    if (cursor?.lastMessageId) {
      const idx = meaningful.findIndex((m) => m.id === cursor.lastMessageId)
      if (idx >= 0) {
        startIdx = idx + 1
      } else if (cursor.lastMessageAt > 0) {
        startIdx = meaningful.findIndex((m) => m.createdAt > cursor.lastMessageAt)
        if (startIdx === -1) startIdx = meaningful.length
      }
    } else if (cursor?.lastMessageAt) {
      startIdx = meaningful.findIndex((m) => m.createdAt > cursor.lastMessageAt)
      if (startIdx === -1) startIdx = meaningful.length
    }

    const newMessages = meaningful.slice(startIdx)
    const priorContext =
      startIdx > 0 ? meaningful.slice(Math.max(0, startIdx - priorContextCount), startIdx) : []
    const latestMessage = newMessages[newMessages.length - 1]

    return { newMessages, priorContext, latestMessage }
  }

  advanceExtractionCursor(cursorKey: string, latestMessage: BotTimelineMessage): void {
    const state = this.storage.loadMemoryLifecycleState()
    state.cursors[cursorKey] = {
      lastMessageId: latestMessage.id,
      lastMessageAt: latestMessage.createdAt,
      lastExtractedAt: Date.now()
    }
    this.storage.saveMemoryLifecycleState(state)
  }

  shouldAutoConsolidate(botId: string, intervalHours: number): boolean {
    if (this.consolidatingBots.has(botId)) return false
    const memories = this.storage.loadMemories(botId)
    if (memories.length < 4) return false

    const state = this.storage.loadMemoryLifecycleState()
    const rec = state.consolidation[botId]
    const now = Date.now()
    const intervalMs = Math.max(1, intervalHours || 12) * 3_600_000
    const minCooldownMs = 15 * 60_000

    if (!rec || rec.lastConsolidatedAt === 0) {
      // Never consolidated before: trigger once there are enough entries
      return memories.length >= 6
    }

    const elapsed = now - rec.lastConsolidatedAt
    if (elapsed < minCooldownMs) return false

    // Fast-path when several new/updated memories have piled up
    if (rec.changesSinceLastConsolidation >= 6) return true

    // Periodic sleep-time reflection when interval elapsed and at least some mutations occurred
    if (elapsed >= intervalMs && rec.changesSinceLastConsolidation >= 2 && memories.length >= 6) {
      return true
    }

    return false
  }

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

  searchMemories(botId: string, query?: string, limit = 30): BotMemoryItem[] {
    const all = this.listMemories(botId)
    const cleanQuery = (query ?? '').trim().toLowerCase()
    const maxCount = Math.min(100, Math.max(1, limit))
    if (!cleanQuery) {
      return all.slice(0, maxCount)
    }

    const qTokens = extractSearchTokens(cleanQuery)
    const scored = all
      .map((item) => {
        const hay = `${item.id} ${item.content} ${(item.tags ?? []).join(' ')}`.toLowerCase()
        let score = 0
        if (item.id.toLowerCase() === cleanQuery) score += 100
        if (hay.includes(cleanQuery)) score += 20
        for (const tok of qTokens) {
          if (hay.includes(tok)) score += 3
        }
        return { item, score }
      })
      .filter((entry) => entry.score > 0)
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score
        if (a.item.pinned !== b.item.pinned) return a.item.pinned ? -1 : 1
        return b.item.updatedAt - a.item.updatedAt
      })

    return scored.slice(0, maxCount).map((s) => s.item)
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
    },
    opts?: { trackMutation?: boolean }
  ): BotMemoryItem {
    const cleanContent = truncateChars(input.content, PI_BOT_MEMORY_MAX_ITEM_CHARS)
    if (!cleanContent) {
      throw new Error('记忆内容不能为空')
    }

    const now = Date.now()
    const items = this.storage.loadMemories(botId)
    const shouldTrack = opts?.trackMutation !== false

    // Update existing by id
    if (input.id) {
      const idx = items.findIndex((m) => m.id === input.id)
      if (idx >= 0) {
        const updated: BotMemoryItem = {
          ...items[idx],
          content: cleanContent,
          tags: input.tags !== undefined ? input.tags.filter(Boolean).slice(0, 6) : items[idx].tags,
          pinned: input.pinned ?? items[idx].pinned,
          confidence:
            input.confidence !== undefined
              ? Math.min(1, Math.max(0.1, input.confidence))
              : items[idx].confidence,
          source: input.source ?? items[idx].source,
          updatedAt: now,
          lastAccessedAt: now
        }
        items[idx] = updated
        this.storage.saveMemories(botId, items)
        if (shouldTrack) this.recordMemoryMutation(botId, 1)
        return updated
      }
    }

    // Deduplicate against existing entries (exact or substring match)
    const normNew = normalizeForDedup(cleanContent)
    const duplicate = items.find((m) => {
      const normOld = normalizeForDedup(m.content)
      return normOld === normNew || (normNew.length >= 10 && normOld.includes(normNew))
    })
    if (duplicate) {
      duplicate.content = cleanContent
      if (input.tags?.length) duplicate.tags = input.tags.filter(Boolean).slice(0, 6)
      if (input.pinned !== undefined) duplicate.pinned = input.pinned
      duplicate.confidence = Math.max(duplicate.confidence, input.confidence ?? 0.8)
      duplicate.updatedAt = now
      duplicate.lastAccessedAt = now
      this.storage.saveMemories(botId, items)
      if (shouldTrack) this.recordMemoryMutation(botId, 1)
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
    if (shouldTrack) this.recordMemoryMutation(botId, 1)
    return created
  }

  deleteMemory(
    botId: string,
    memoryId: string,
    opts?: { allowPinned?: boolean; trackMutation?: boolean }
  ): boolean {
    const items = this.storage.loadMemories(botId)
    const target = items.find((m) => m.id === memoryId)
    if (!target) return false
    if (target.pinned && opts?.allowPinned === false) return false
    const next = items.filter((m) => m.id !== memoryId)
    this.storage.saveMemories(botId, next)
    if (opts?.trackMutation !== false) this.recordMemoryMutation(botId, 1)
    return true
  }

  clearMemories(botId: string): void {
    this.storage.saveMemories(botId, [])
    this.markConsolidated(botId)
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

    // 2. Controlled Memories (Layer 2 — includes [id] so Bot can self-edit/delete accurately)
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
        const pinTag = item.pinned ? '[置顶]' : ''
        const tagSuffix = item.tags?.length ? ` (${item.tags.join(', ')})` : ''
        const line = `- [${item.id}]${pinTag} ${item.content}${tagSuffix}`
        const lineBytes = utf8Bytes(`${line}\n`)
        if (usedBytes + lineBytes > PI_BOT_MEMORY_INJECT_MAX_BYTES) break
        lines.push(line)
        usedBytes += lineBytes
      }
      if (lines.length > 0) {
        sections.push(
          `## 长期记忆（共 ${memories.length} 条，已注入高优先级 ${lines.length} 条；方括号内为记忆 ID，可用于更新或删除）\n${lines.join('\n')}`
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
      '- **自我维护记忆与专项笔记**：',
      '  - 调用 `bot_memory_list` 可检索你的全部长期记忆及对应 ID；',
      '  - 调用 `bot_memory_write` 可写入新记忆，或传入已有记忆的 `id` 直接修正/更新旧记忆（当用户偏好、结论或约定发生变化时，请优先用 `id` 原地更新，避免新旧冲突）；',
      '  - 调用 `bot_memory_delete` 可按 `id` 删除过时、错误或用户要求忘记的旧记忆；',
      '  - 如需整理较长的专题资料或持续巡检游标，请调用 `bot_note_read` / `bot_note_write`。',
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
  // Mem0-Style Silent Memory Extraction & Reconciliation (ADD / UPDATE / DELETE)
  // ============================================================================

  private selectCandidateMemories(
    botId: string,
    transcript: string,
    maxCount = 60
  ): BotMemoryItem[] {
    const all = this.storage.loadMemories(botId)
    if (all.length <= maxCount) {
      return all.sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
        return b.updatedAt - a.updatedAt
      })
    }

    const qTokens = extractSearchTokens(transcript)
    const selected = new Map<string, BotMemoryItem>()

    // 1. Pinned memories first (up to 20)
    const pinned = all
      .filter((m) => m.pinned)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 20)
    for (const m of pinned) selected.set(m.id, m)

    // 2. Lexically relevant memories for conflict/update detection (up to 25)
    if (qTokens.size > 0) {
      const relevant = all
        .filter((m) => !selected.has(m.id))
        .map((m) => {
          const hay = `${m.content} ${(m.tags ?? []).join(' ')}`.toLowerCase()
          let hits = 0
          for (const tok of qTokens) {
            if (hay.includes(tok)) hits++
          }
          return { m, hits }
        })
        .filter((x) => x.hits > 0)
        .sort((a, b) => b.hits - a.hits || b.m.updatedAt - a.m.updatedAt)
        .slice(0, 25)
      for (const r of relevant) selected.set(r.m.id, r.m)
    }

    // 3. Fill remaining slots with most recently updated memories
    const byRecent = all
      .filter((m) => !selected.has(m.id))
      .sort((a, b) => b.updatedAt - a.updatedAt)
    for (const m of byRecent) {
      if (selected.size >= maxCount) break
      selected.set(m.id, m)
    }

    return Array.from(selected.values())
  }

  async extractAndReconcileMemories(
    host: WorkerPluginHostAPI,
    bot: BotProfile,
    recentMessages: BotTimelineMessage[],
    opts?: {
      routerModel?: BotModelRef | null
      sourceContext?: MemoryExtractionSourceContext
      priorContextMessages?: BotTimelineMessage[]
    }
  ): Promise<BotMemoryExtractResult> {
    const empty: BotMemoryExtractResult = { added: 0, updated: 0, deleted: 0, totalOps: 0 }
    const transcript = this.formatTimelineForSummary(recentMessages, 24)
    const substanceLen = transcript.replace(/\[[^\]]+\]/g, '').replace(/\s+/g, '').length
    if (substanceLen < 24) return empty

    return this.runSerialized(bot.id, async () => {
      const candidates = this.selectCandidateMemories(bot.id, transcript, 60)
      const existingBlock = candidates
        .map((m) => {
          const pinNote = m.pinned ? '[置顶/禁止自动删除]' : ''
          const tags = m.tags?.length ? ` (${m.tags.join(', ')})` : ''
          return `- [${m.id}]${pinNote} (${formatShortDate(m.updatedAt)}) ${m.content}${tags}`
        })
        .join('\n')

      const priorBlock = opts?.priorContextMessages?.length
        ? this.formatTimelineForSummary(opts.priorContextMessages, 4)
        : ''

      const src = opts?.sourceContext ?? { kind: 'dm' }
      const isGroup = src.kind === 'group'

      const systemPrompt = isGroup
        ? [
            '你是多智能体协作场景下的「个人长期记忆提炼与对账器」（Mem0 风格）。',
            '你需要从一段群聊对话增量中，仅针对目标 Bot 提炼值得该 Bot 长期记住的个人记忆，并与该 Bot 已有记忆对账（新增 / 更新 / 删除过时冲突项）。',
            '',
            '严格过滤原则（非常重要）：',
            '1. **角色相关性过滤**：只提取与该 Bot 自身职责、被分配的任务、用户对该 Bot 的偏好/要求、或该 Bot 参与达成的长期决策相关的事实；完全忽略其他 Bot 之间无关的讨论、寒暄、中间过程和一次性临时任务细节。',
            '2. **冲突与变更优先 UPDATE**：如果新对话中的事实更新、修正或推翻了某条已有记忆（例如工具偏好、方案变更、目标调整），必须用 `"op":"update"` 指定原 `id` 替换为最新完整表述，而不是新增一条互相矛盾的记忆。',
            '3. **失效信息可 DELETE**：若某条已有记忆被用户明确否定或不再成立，可用 `"op":"delete"` 删除；但凡标记 `[置顶/禁止自动删除]` 的条目绝对不可删除。',
            '4. **无增量则留空**：若没有值得长期沉淀或更新的新信息，必须返回 `{"ops":[]}`。',
            '5. 每次最多输出 5 条操作，每条 `content` 精炼客观且不超过 140 字。',
            '',
            '严格只输出纯 JSON 对象，不要包含解释性文字，格式：',
            '{"ops":[{"op":"add","content":"精炼事实","tags":["标签"],"confidence":0.85},{"op":"update","id":"mem-xxxx","content":"更新后的完整事实","tags":["标签"],"confidence":0.9},{"op":"delete","id":"mem-yyyy","reason":"简短原因"}]}'
          ].join('\n')
        : [
            '你是「长期记忆提炼与对账器」（Mem0 风格）。',
            '请从最新对话增量中提取值得长期记住的事实、用户偏好、关键决策、长期约定或持续目标，并与已有记忆逐条对账（新增 / 更新 / 删除过时冲突项）。',
            '',
            '核心规则：',
            '1. **只提炼长期价值**：忽略寒暄、简单确认、一次性临时操作和已完全存在的记忆。',
            '2. **冲突与变更必须 UPDATE**：如果新信息修正、补充或推翻了某条已有记忆（例如“喜欢用 npm”→“现在改用 pnpm”），必须用 `"op":"update"` 指定该已有记忆的 `id`，合并为最新准确的单一表述，杜绝新旧矛盾并存。',
            '3. **明确失效可 DELETE**：如果用户明确表示某条旧记忆已失效或要求忘记，且该条目未标记 `[置顶/禁止自动删除]`，使用 `"op":"delete"` 删除。',
            '4. **无增量则返回空数组**：若没有值得新增/更新/删除的内容，严格返回 `{"ops":[]}`。',
            '5. 每次最多输出 6 条操作，每条 `content` 不超过 140 字。',
            '',
            '严格只输出纯 JSON 对象，不要包含额外文字，格式：',
            '{"ops":[{"op":"add","content":"精炼事实","tags":["标签"],"confidence":0.85},{"op":"update","id":"mem-xxxx","content":"更新后的完整事实","tags":["标签"],"confidence":0.9},{"op":"delete","id":"mem-yyyy","reason":"简短原因"}]}'
          ].join('\n')

      const promptParts = [
        `目标 Bot：${bot.name}`,
        bot.roleSummary ? `Bot 职责定位：${bot.roleSummary}` : '',
        isGroup
          ? `来源群聊：「${src.groupName}」${src.groupDescription ? `（${src.groupDescription}）` : ''}`
          : '',
        existingBlock ? `该 Bot 已有记忆（方括号内为 id）：\n${existingBlock}` : '该 Bot 暂无已有记忆。',
        priorBlock ? `前文衔接背景（仅供参考，勿重复提取）：\n${priorBlock}` : '',
        `待提炼的新增对话内容：\n${transcript}`
      ].filter(Boolean)

      const modelRef = opts?.routerModel ?? bot.defaultModel ?? undefined
      try {
        const raw = await host.completeText({
          providerId: modelRef?.provider,
          modelId: modelRef?.modelId,
          thinkingLevel: 'off',
          systemPrompt,
          prompt: promptParts.join('\n\n'),
          maxTokens: 800,
          timeoutMs: 28_000
        })

        const ops = this.parseMemoryOps(raw)
        if (ops.length === 0) return empty

        const defaultGroupTag = isGroup ? truncateChars(src.groupName, 16) : undefined
        let added = 0
        let updated = 0
        let deleted = 0

        for (const op of ops.slice(0, 6)) {
          const kind = String(op.op ?? 'add').trim().toLowerCase()
          if (kind === 'delete' || kind === 'remove') {
            const id = String(op.id ?? '').trim()
            if (!id) continue
            const ok = this.deleteMemory(bot.id, id, { allowPinned: false })
            if (ok) deleted++
            continue
          }

          if (kind === 'update') {
            const id = String(op.id ?? '').trim()
            const content = String(op.content ?? '').trim()
            if (!id || content.length < 4) continue
            const existing = this.storage.loadMemories(bot.id).find((m) => m.id === id)
            if (!existing) continue
            const tags = Array.isArray(op.tags)
              ? op.tags.map((t) => String(t).trim()).filter(Boolean)
              : existing.tags
            const confidence =
              typeof op.confidence === 'number' ? op.confidence : Math.max(existing.confidence, 0.85)
            this.upsertMemory(bot.id, {
              id,
              content,
              tags,
              pinned: existing.pinned,
              confidence,
              source: existing.source === 'manual' ? 'manual' : 'extracted'
            })
            updated++
            continue
          }

          if (kind === 'add') {
            const content = String(op.content ?? '').trim()
            if (content.length < 4) continue
            const rawTags = Array.isArray(op.tags)
              ? op.tags.map((t) => String(t).trim()).filter(Boolean)
              : []
            if (defaultGroupTag && !rawTags.includes(defaultGroupTag) && rawTags.length < 4) {
              rawTags.push(defaultGroupTag)
            }
            const confidence = typeof op.confidence === 'number' ? op.confidence : 0.8
            this.upsertMemory(bot.id, {
              content,
              tags: rawTags.length > 0 ? rawTags : undefined,
              confidence,
              source: 'extracted'
            })
            added++
          }
        }

        const totalOps = added + updated + deleted
        return { added, updated, deleted, totalOps }
      } catch (err) {
        console.warn(`[pi-bot] Memory extraction & reconciliation failed for ${bot.id}:`, err)
        return empty
      }
    })
  }

  /** Backward-compatible wrapper returning total added + updated count */
  async extractMemoriesFromMessages(
    host: WorkerPluginHostAPI,
    bot: BotProfile,
    recentMessages: BotTimelineMessage[],
    routerModel?: BotModelRef | null
  ): Promise<number> {
    const res = await this.extractAndReconcileMemories(host, bot, recentMessages, {
      routerModel,
      sourceContext: { kind: 'dm' }
    })
    return res.added + res.updated
  }

  // ============================================================================
  // Sleep-Time / On-Demand Memory Consolidation (Merge, Resolve Conflicts, Prune)
  // ============================================================================

  async consolidateMemories(
    host: WorkerPluginHostAPI,
    bot: BotProfile,
    opts?: {
      routerModel?: BotModelRef | null
      reason?: 'auto' | 'manual' | 'rotation'
    }
  ): Promise<BotMemoryConsolidationResult> {
    const now = Date.now()
    const reason = opts?.reason ?? 'auto'

    return this.runSerialized(bot.id, async () => {
      const items = this.storage.loadMemories(bot.id)
      const beforeCount = items.length

      if (beforeCount < 2) {
        if (reason !== 'manual') {
          this.markConsolidated(bot.id, now)
        }
        return {
          botId: bot.id,
          beforeCount,
          afterCount: beforeCount,
          mergedCount: 0,
          updatedCount: 0,
          deletedCount: 0,
          skippedReason: '记忆条目少于 2 条，无需整理',
          summary: '记忆条目较少，无需整理。',
          timestamp: now
        }
      }

      this.consolidatingBots.add(bot.id)
      try {
        // Review up to 140 memories ordered by pinned + recency
        const reviewPool = [...items]
          .sort((a, b) => {
            if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
            return b.updatedAt - a.updatedAt
          })
          .slice(0, 140)

        const memoryListText = reviewPool
          .map((m) => {
            const pinNote = m.pinned ? '[置顶/禁止删除]' : ''
            const tags = m.tags?.length ? ` [tags: ${m.tags.join(', ')}]` : ''
            return `- [${m.id}]${pinNote} (更新:${formatShortDate(m.updatedAt)}, 来源:${m.source}, 置信度:${m.confidence.toFixed(2)}) ${m.content}${tags}`
          })
          .join('\n')

        const systemPrompt = [
          '你是 AI Bot 的「长期记忆定期整理与反思专家」（Sleep-Time Memory Consolidator）。',
          '请审视该 Bot 当前的长期记忆库，识别并清理以下 3 类问题，让记忆更精炼、无重复、无冲突：',
          '1. **语义合并（merge）**：将意思高度重复、或描述同一主题的碎片化记忆合并为一条清晰完整的高密度记忆（保留 `keepId`，将多余条目放入 `dropIds`）。',
          '2. **解决矛盾与过期替换（merge / update / delete）**：若两条记忆互相冲突（如旧偏好与新偏好、旧计划与新结论），以更新时间较新的事实为准，保留或更新较新的表述并删除已失效的旧记忆。',
          '3. **清理低价值噪音（delete）**：移除明显属于一次性临时寒暄、已无长期意义的琐碎条目。',
          '',
          '绝对安全守则：',
          '- 标记 `[置顶/禁止删除]` 的记忆绝对不能出现在 `dropIds` 或 `delete` 中！你可以把普通重复记忆合并进置顶记忆（让置顶记忆作为 `keepId`），或保持置顶记忆原样。',
          '- 宁缺毋滥、宁保勿误删：不要删除仍有独立长期价值的记忆，不要编造原记忆中不存在的事实。',
          '- 如果记忆库已经很干净、没有明显重复/冲突/噪音，请返回 `{"ops":[],"summary":"记忆库已整洁，无需调整"}`。',
          '- 每条整理后的 `content` 不超过 220 字，单次最多输出 30 条操作。',
          '',
          '严格只输出纯 JSON 对象，不要包含额外说明：',
          '{',
          '  "ops": [',
          '    {"op":"merge","keepId":"mem-aaaa","dropIds":["mem-bbbb"],"content":"合并后的精炼内容","tags":["标签"],"confidence":0.9},',
          '    {"op":"update","id":"mem-cccc","content":"精炼修正后的内容","tags":["标签"],"confidence":0.88},',
          '    {"op":"delete","id":"mem-dddd","reason":"已过时/与 mem-aaaa 冲突"}',
          '  ],',
          '  "summary": "简短中文总结本次整理做了什么"',
          '}'
        ].join('\n')

        const modelRef = opts?.routerModel ?? bot.defaultModel ?? undefined
        const raw = await host.completeText({
          providerId: modelRef?.provider,
          modelId: modelRef?.modelId,
          thinkingLevel: 'off',
          systemPrompt,
          prompt: [
            `Bot 名称：${bot.name}`,
            bot.roleSummary ? `职责定位：${bot.roleSummary}` : '',
            `当前日期：${formatShortDate(now)}`,
            `记忆库共 ${beforeCount} 条（展示 ${reviewPool.length} 条）：\n${memoryListText}`
          ]
            .filter(Boolean)
            .join('\n\n'),
          maxTokens: 1500,
          timeoutMs: 40_000
        })

        const parsed = this.extractJsonObject(raw)
        const rawOps = Array.isArray(parsed?.ops)
          ? parsed!.ops.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
          : []
        const llmSummary = typeof parsed?.summary === 'string' ? parsed.summary.trim() : ''

        // Apply operations safely on a map of current memories
        const currentItems = this.storage.loadMemories(bot.id)
        const byId = new Map(currentItems.map((m) => [m.id, { ...m }]))
        const deletedIds = new Set<string>()
        let mergedCount = 0
        let updatedCount = 0
        let deletedCount = 0

        for (const op of rawOps.slice(0, 30)) {
          const kind = String(op.op ?? '').trim().toLowerCase()

          if (kind === 'merge') {
            const keepId = String(op.keepId ?? '').trim()
            const dropIds = Array.isArray(op.dropIds)
              ? op.dropIds.map((d) => String(d).trim()).filter(Boolean)
              : []
            const content = truncateChars(String(op.content ?? ''), PI_BOT_MEMORY_MAX_ITEM_CHARS)
            const keep = byId.get(keepId)
            if (!keep || deletedIds.has(keepId) || content.length < 4) continue

            const validDrops = dropIds.filter((did) => {
              if (did === keepId || deletedIds.has(did)) return false
              const target = byId.get(did)
              return Boolean(target && !target.pinned)
            })
            if (validDrops.length === 0) continue

            const tags = Array.isArray(op.tags)
              ? op.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 6)
              : keep.tags
            const confidence =
              typeof op.confidence === 'number'
                ? Math.min(1, Math.max(0.1, op.confidence))
                : Math.max(keep.confidence, 0.88)

            byId.set(keepId, {
              ...keep,
              content,
              tags,
              confidence,
              source: keep.source === 'manual' ? 'manual' : 'consolidated',
              updatedAt: now,
              lastAccessedAt: now
            })
            for (const did of validDrops) {
              byId.delete(did)
              deletedIds.add(did)
              mergedCount++
            }
            continue
          }

          if (kind === 'update') {
            const id = String(op.id ?? '').trim()
            const content = truncateChars(String(op.content ?? ''), PI_BOT_MEMORY_MAX_ITEM_CHARS)
            const target = byId.get(id)
            if (!target || deletedIds.has(id) || content.length < 4) continue
            const tags = Array.isArray(op.tags)
              ? op.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 6)
              : target.tags
            const confidence =
              typeof op.confidence === 'number'
                ? Math.min(1, Math.max(0.1, op.confidence))
                : target.confidence
            if (target.content === content && JSON.stringify(target.tags) === JSON.stringify(tags)) {
              continue
            }
            byId.set(id, {
              ...target,
              content,
              tags,
              confidence,
              source: target.source === 'manual' ? 'manual' : 'consolidated',
              updatedAt: now,
              lastAccessedAt: now
            })
            updatedCount++
            continue
          }

          if (kind === 'delete' || kind === 'remove') {
            const id = String(op.id ?? '').trim()
            const target = byId.get(id)
            if (!target || deletedIds.has(id) || target.pinned) continue
            byId.delete(id)
            deletedIds.add(id)
            deletedCount++
          }
        }

        const nextItems = Array.from(byId.values())
        const afterCount = nextItems.length
        const hasChanges = mergedCount > 0 || updatedCount > 0 || deletedCount > 0

        if (hasChanges) {
          this.storage.saveMemories(bot.id, this.enforceMaxItems(nextItems))
        }
        this.markConsolidated(bot.id, now)

        const summaryText = hasChanges
          ? llmSummary ||
            `合并 ${mergedCount} 条、更新 ${updatedCount} 条、清理 ${deletedCount} 条（${beforeCount} → ${afterCount} 条）`
          : llmSummary || '记忆库已整洁，无需调整。'

        if (hasChanges) {
          const prefix = reason === 'manual' ? '手动整理记忆' : '自动整理记忆'
          this.appendJournal(
            bot.id,
            'memory',
            `${prefix}：合并 ${mergedCount} 条、更新 ${updatedCount} 条、清理 ${deletedCount} 条（${beforeCount} → ${afterCount} 条）`
          )
        }

        return {
          botId: bot.id,
          beforeCount,
          afterCount,
          mergedCount,
          updatedCount,
          deletedCount,
          summary: summaryText,
          timestamp: now
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        console.warn(`[pi-bot] Memory consolidation failed for ${bot.id}:`, err)
        return {
          botId: bot.id,
          beforeCount,
          afterCount: beforeCount,
          mergedCount: 0,
          updatedCount: 0,
          deletedCount: 0,
          skippedReason: `整理失败：${msg}`,
          summary: `整理失败：${msg}`,
          timestamp: now
        }
      } finally {
        this.consolidatingBots.delete(bot.id)
      }
    })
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

  private extractJsonObject(raw: string): Record<string, unknown> | null {
    const cleaned = raw.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim()
    const start = cleaned.indexOf('{')
    const end = cleaned.lastIndexOf('}')
    if (start === -1 || end <= start) return null
    try {
      const parsed = JSON.parse(cleaned.slice(start, end + 1))
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null
    } catch {
      return null
    }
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

  private parseMemoryOps(raw: string): Array<Record<string, unknown>> {
    const obj = this.extractJsonObject(raw)
    if (obj && Array.isArray(obj.ops)) {
      return obj.ops.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
    }
    // Fallback if model returned a bare JSON array
    return this.extractJsonArray(raw).map((item) =>
      'op' in item ? item : { op: 'add', ...item }
    )
  }
}
