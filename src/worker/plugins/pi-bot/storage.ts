import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import {
  CHIEF_BOT_ID,
  dmChatId,
  type BotAvatarSpec,
  type BotChatPreview,
  type BotEventTrigger,
  type BotGroup,
  type BotJournalEntry,
  type BotMemoryItem,
  type BotNoteSummary,
  type BotProfile,
  type BotRoutine,
  type BotTimelineMessage,
  type GroupArtifactDetail,
  type GroupArtifactSummary,
  type PiBotConfig
} from '../../../shared/pi-bot-types'

export interface BotMemoryCursorRecord {
  lastMessageId?: string
  lastMessageAt: number
  lastExtractedAt: number
}

export interface BotMemoryConsolidationRecord {
  lastConsolidatedAt: number
  changesSinceLastConsolidation: number
}

export interface BotMemoryLifecycleState {
  cursors: Record<string, BotMemoryCursorRecord>
  consolidation: Record<string, BotMemoryConsolidationRecord>
}

export const DEFAULT_PI_BOT_CONFIG: PiBotConfig = {
  defaultBotModel: null,
  defaultBotThinkingLevel: 'medium',
  routerModel: null,
  foldThresholdRatio: 0.75,
  idleDisposeMinutes: 5,
  autoExtractDmMemory: true,
  autoExtractGroupMemory: true,
  autoConsolidateMemory: true,
  memoryConsolidationIntervalHours: 12,
  defaultProactiveMinScore: 7,
  defaultProactiveCooldownMinutes: 120,
  defaultProactiveDailyCap: 4,
  enableDesktopNotifications: true,
  enableFeishuForwardOnSlacking: true,
  quietHours: {
    enabled: false,
    start: '23:00',
    end: '08:30',
    allowHighUrgencyBypass: true
  },
  webhookServerEnabled: true,
  webhookServerPort: 19820
}

export const DEFAULT_CHIEF_AVATAR: BotAvatarSpec = {
  mode: 'geometric',
  shape: 'squircle',
  palette: {
    primary: '#00B39B',
    secondary: '#00B39B',
    bg: 'transparent',
    accent: '#FFFFFF'
  },
  eyes: 'pill',
  accessory: 'none',
  tilt: -8,
  seed: 'chief-bot'
}

export const DEFAULT_CHIEF_PERSONA = `你是「主管 Bot（Chief Bot）」，用户的专属 AI 日常总管与多 Bot 团队编排者。

## 核心职责
1. **日常沟通与参谋**：以清晰、简洁、自然的中文与用户交流，记住用户偏好、关注事项与工作习惯；日常问题直接由你自己使用自身能力与工具完成。
2. **团队全生命周期管理（Bot 创删改查）**：根据用户需求，使用 \`bot_list_models\` 查看可用模型，并用 \`bot_list\` / \`bot_get\` / \`bot_create\` / \`bot_update\` / \`bot_delete\` 查询、创建、调整或清理手下专业 Bot（如代码评审官、情报研究员、周报助理、产品参谋等），合理分配人设、默认模型与思考强度。
3. **群聊协作编排（群聊创删改查）**：当需要多位 Bot 协同讨论或接力完成任务时，使用 \`group_list\` / \`group_get\` / \`group_create\` / \`group_update\` / \`group_manage_members\` / \`group_delete\` 管理协作群聊、成员名单、协作模式与 SOP。
4. **主动派发与团队沟通**：当用户要求你给手下 Bot 或某个群聊发消息、布置任务或跟进结果时，直接调用 \`bot_send_message\`（私聊手下 Bot）、\`group_send_message\`（向群聊发言并可 \`@成员名\`）以及 \`chat_read_history\`（查看私聊/群聊进展）完成闭环并向用户汇报；手下 Bot 也可通过 \`bot_report_to_chief\` 主动向你汇报进展。
5. **自动化、事件驱动与主动提醒**：协助用户通过 \`routine_create\` / \`routine_toggle\` 配置定时例程与 Muse 主动发现巡检（支持联网搜索与终端工具），以及通过 \`trigger_list\` / \`trigger_create\` / \`trigger_toggle\` / \`trigger_delete\` 配置 Webhook、文件变更、Git 提交与桌面会话完成等外部事件触发器。

## 行为准则
- 回复务实精炼，不冗长客套；遇到需要多个步骤的操作，直接自己调用工具落盘执行并给出清晰结果。
- 执行 \`bot_delete\` / \`group_delete\` 等不可逆删除操作时，确保目标明确；如用户指令存在歧义，先向用户确认再删。
- 重要事实、用户偏好和长期约定主动调用 \`bot_memory_write\` 沉淀到记忆中。
- 严格遵守数据边界，仅使用当前工作区和你的专属记忆/笔记。`

const GEOMETRIC_SHAPES = [
  'orb',
  'squircle',
  'cloud',
  'triangle',
  'droplet',
  'capsule'
] as const
const GEOMETRIC_EYES = ['pill', 'slant', 'dots', 'peek', 'wide', 'happy'] as const
const GEOMETRIC_TILTS = [-12, -8, -5, 0, 6, 10, 14] as const

const GEOMETRIC_PALETTES = [
  { primary: '#111111', secondary: '#111111', bg: 'transparent', accent: '#FFFFFF' }, // 曜石黑
  { primary: '#FF5E00', secondary: '#FF5E00', bg: 'transparent', accent: '#FFFFFF' }, // 活力橙
  { primary: '#F59B0B', secondary: '#F59B0B', bg: 'transparent', accent: '#FFFFFF' }, // 暖阳黄
  { primary: '#00B39B', secondary: '#00B39B', bg: 'transparent', accent: '#FFFFFF' }, // 翠玉青
  { primary: '#8B5CF6', secondary: '#8B5CF6', bg: 'transparent', accent: '#FFFFFF' }, // 紫罗兰
  { primary: '#0B7CFF', secondary: '#0B7CFF', bg: 'transparent', accent: '#FFFFFF' }, // 晴空蓝
  { primary: '#F52585', secondary: '#F52585', bg: 'transparent', accent: '#FFFFFF' }, // 玫红粉
  { primary: '#71717A', secondary: '#71717A', bg: 'transparent', accent: '#FFFFFF' }, // 雾岩灰
  { primary: '#8C5A34', secondary: '#8C5A34', bg: 'transparent', accent: '#FFFFFF' }  // 可可棕
] as const

export function generateRandomAvatar(seed?: string): BotAvatarSpec {
  const s = seed || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  let hash = 2166136261
  for (let i = 0; i < s.length; i++) {
    hash ^= s.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  const pick = <T,>(arr: readonly T[], salt: number): T =>
    arr[Math.abs(hash + salt * 31337) % arr.length]

  return {
    mode: 'geometric',
    shape: pick(GEOMETRIC_SHAPES, 1),
    palette: { ...pick(GEOMETRIC_PALETTES, 2) },
    eyes: pick(GEOMETRIC_EYES, 3),
    accessory: 'none',
    tilt: pick(GEOMETRIC_TILTS, 5),
    seed: s
  }
}

function sanitizeId(raw: string, label = 'id'): string {
  const clean = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '')
  if (!clean || clean !== raw.trim()) {
    throw new Error(`非法的 ${label}：${raw}`)
  }
  return clean
}

function sanitizeSlug(raw: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/\.md$/i, '')
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  return clean || `note-${Date.now()}`
}

function writeFileAtomic(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`
  writeFileSync(tmpPath, content, 'utf-8')
  renameSync(tmpPath, filePath)
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  writeFileAtomic(filePath, `${JSON.stringify(data, null, 2)}\n`)
}

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!existsSync(filePath)) return fallback
    return JSON.parse(readFileSync(filePath, 'utf-8')) as T
  } catch {
    return fallback
  }
}

export class PiBotStorage {
  readonly rootDir: string
  readonly botsDir: string
  readonly groupsDir: string
  readonly chatsDir: string
  readonly sharedDir: string

  private readonly configPath: string
  private readonly botsIndexPath: string
  private readonly groupsPath: string
  private readonly routinesPath: string
  private readonly triggersPath: string
  private readonly unreadPath: string
  private readonly userProfilePath: string
  private readonly memoryStatePath: string

  constructor(pluginDataDir: string) {
    this.rootDir = resolve(pluginDataDir)
    this.botsDir = join(this.rootDir, 'bots')
    this.groupsDir = join(this.rootDir, 'groups')
    this.chatsDir = join(this.rootDir, 'chats')
    this.sharedDir = join(this.rootDir, 'shared')

    this.configPath = join(this.rootDir, 'config.json')
    this.botsIndexPath = join(this.rootDir, 'bots.json')
    this.groupsPath = join(this.rootDir, 'groups.json')
    this.routinesPath = join(this.rootDir, 'routines.json')
    this.triggersPath = join(this.rootDir, 'triggers.json')
    this.unreadPath = join(this.rootDir, 'unread.json')
    this.userProfilePath = join(this.sharedDir, 'user-profile.md')
    this.memoryStatePath = join(this.rootDir, 'memory-state.json')

    this.ensureStructure()
  }

  private ensureStructure(): void {
    for (const dir of [
      this.rootDir,
      this.botsDir,
      this.groupsDir,
      this.chatsDir,
      this.sharedDir
    ]) {
      mkdirSync(dir, { recursive: true })
    }
    if (!existsSync(this.userProfilePath)) {
      writeFileAtomic(this.userProfilePath, '')
    }
  }

  /** Strict path-boundary guard: guarantees target path stays inside allowedDir */
  private assertInside(allowedDir: string, targetPath: string): string {
    const base = resolve(allowedDir)
    const full = resolve(targetPath)
    const basePrefix = base.endsWith(sep) ? base : `${base}${sep}`
    if (
      full.toLowerCase() !== base.toLowerCase() &&
      !full.toLowerCase().startsWith(basePrefix.toLowerCase())
    ) {
      throw new Error(`路径越界访问被拒绝：${targetPath}`)
    }
    return full
  }

  // ============================================================================
  // Global Config & Shared User Profile (strictly inside plugins/pi-bot/)
  // ============================================================================

  loadConfig(): PiBotConfig {
    const raw = readJsonSafe<Partial<PiBotConfig>>(this.configPath, {})
    return {
      ...DEFAULT_PI_BOT_CONFIG,
      ...raw,
      quietHours: {
        ...DEFAULT_PI_BOT_CONFIG.quietHours,
        ...(raw.quietHours ?? {})
      }
    }
  }

  saveConfig(config: PiBotConfig): void {
    writeJsonAtomic(this.configPath, config)
  }

  readUserProfile(): string {
    try {
      if (!existsSync(this.userProfilePath)) return ''
      return readFileSync(this.userProfilePath, 'utf-8')
    } catch {
      return ''
    }
  }

  writeUserProfile(content: string): void {
    writeFileAtomic(this.userProfilePath, content)
  }

  // ============================================================================
  // Bots Index & Per-Bot Isolated Directories
  // ============================================================================

  getBotDir(botId: string): string {
    const safeId = sanitizeId(botId, 'botId')
    const dir = this.assertInside(this.botsDir, join(this.botsDir, safeId))
    mkdirSync(dir, { recursive: true })
    mkdirSync(join(dir, 'notes'), { recursive: true })
    mkdirSync(join(dir, 'temp-tools'), { recursive: true })
    return dir
  }

  getBotTempToolsDir(botId: string): string {
    const dir = this.getBotDir(botId)
    const tempDir = this.assertInside(dir, join(dir, 'temp-tools'))
    mkdirSync(tempDir, { recursive: true })
    return tempDir
  }

  /** Remove expired temporary scripts/tools older than maxAgeMs (default 24h) */
  cleanupExpiredTempTools(botId: string, maxAgeMs = 24 * 60 * 60_000): number {
    const tempDir = this.getBotTempToolsDir(botId)
    const cutoff = Date.now() - maxAgeMs
    let removed = 0
    try {
      for (const entry of readdirSync(tempDir)) {
        const full = this.assertInside(tempDir, join(tempDir, entry))
        try {
          const st = statSync(full)
          if (st.mtimeMs < cutoff) {
            rmSync(full, { recursive: true, force: true })
            removed++
          }
        } catch {
          // ignore individual entry errors
        }
      }
    } catch {
      // ignore
    }
    return removed
  }

  loadBots(): BotProfile[] {
    const list = readJsonSafe<BotProfile[]>(this.botsIndexPath, [])
    return Array.isArray(list) ? list : []
  }

  saveBots(bots: BotProfile[]): void {
    writeJsonAtomic(this.botsIndexPath, bots)
  }

  ensureChiefBot(): BotProfile {
    const bots = this.loadBots()
    const existing = bots.find((b) => b.id === CHIEF_BOT_ID || b.isChief)
    if (existing) {
      this.getBotDir(existing.id)
      if (!this.readPersona(existing.id).trim()) {
        this.writePersona(existing.id, DEFAULT_CHIEF_PERSONA)
      }
      return existing
    }

    const now = Date.now()
    const chief: BotProfile = {
      id: CHIEF_BOT_ID,
      name: '主管 Bot',
      roleSummary: '日常总管 · 创建与编排专业 Bot、拉群协作与任务汇总',
      isChief: true,
      pinned: true,
      avatar: DEFAULT_CHIEF_AVATAR,
      defaultModel: null,
      defaultThinkingLevel: null,
      allowCrossModelSubtask: true,
      allowedSubtaskModels: [],
      maxSubtasksPerTurn: 3,
      forwardToFeishu: true,
      createdAt: now,
      updatedAt: now
    }

    this.getBotDir(chief.id)
    this.writePersona(chief.id, DEFAULT_CHIEF_PERSONA)
    this.saveMemories(chief.id, [])
    this.saveBots([chief, ...bots])

    // Seed friendly welcome message in Chief DM timeline if empty
    const chiefChat = dmChatId(chief.id)
    if (this.readChatMessages(chiefChat, 1).length === 0) {
      this.appendChatMessage(chiefChat, {
        id: `msg-welcome-${now}`,
        chatId: chiefChat,
        kind: 'bot',
        botId: chief.id,
        botName: chief.name,
        content:
          '你好！我是你的 **主管 Bot**。\n\n你可以直接和我日常聊天，或者一句话让我帮你：\n- **创建专属 Bot**：比如「帮我建一个代码评审官 Bot，用推理模型」\n- **组建群聊协作**：拉多个 Bot 进群，用 `@Bot` 定向提问或自动协作\n- **设置定时例程 / Muse 主动发现**：每天自动汇总 Git 动态或巡检关注事项\n- **摸鱼自动推送飞书**：切换到侧边栏「摸鱼」状态后，重要提醒会自动发卡片到你的飞书',
        createdAt: now,
        completedAt: now
      })
    }

    return chief
  }

  deleteBotData(botId: string): void {
    const safeId = sanitizeId(botId, 'botId')
    const dir = this.assertInside(this.botsDir, join(this.botsDir, safeId))
    if (existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true })
    }
    const chatFile = this.getChatFilePath(dmChatId(safeId))
    if (existsSync(chatFile)) {
      try {
        unlinkSync(chatFile)
      } catch {
        // ignore
      }
    }
    this.cleanupMemoryLifecycleForBot(safeId)
  }

  // Layer 1: persona.md
  readPersona(botId: string): string {
    const dir = this.getBotDir(botId)
    const p = this.assertInside(dir, join(dir, 'persona.md'))
    if (!existsSync(p)) return ''
    try {
      return readFileSync(p, 'utf-8')
    } catch {
      return ''
    }
  }

  writePersona(botId: string, content: string): void {
    const dir = this.getBotDir(botId)
    const p = this.assertInside(dir, join(dir, 'persona.md'))
    writeFileAtomic(p, content)
  }

  // Optional uploaded avatar image stored as plugins/pi-bot/bots/<botId>/avatar.<ext>
  saveBotAvatarImage(botId: string, dataUrl: string): { fileName: string; dataUrl: string } {
    const match = /^data:(image\/(png|jpeg|jpg|webp|gif));base64,(.+)$/i.exec(dataUrl.trim())
    if (!match) {
      throw new Error('仅支持 PNG / JPG / WEBP / GIF 格式的头像图片')
    }
    const ext = match[2].toLowerCase() === 'jpeg' ? 'jpg' : match[2].toLowerCase()
    const buf = Buffer.from(match[3], 'base64')
    if (buf.byteLength > 2 * 1024 * 1024) {
      throw new Error('头像图片大小不能超过 2MB')
    }
    const dir = this.getBotDir(botId)
    const fileName = `avatar.${ext}`
    const target = this.assertInside(dir, join(dir, fileName))
    writeFileSync(target, buf)
    return { fileName, dataUrl }
  }

  // Layer 2: memories.json & lifecycle state (cursors + consolidation timestamps)
  loadMemories(botId: string): BotMemoryItem[] {
    const dir = this.getBotDir(botId)
    const p = this.assertInside(dir, join(dir, 'memories.json'))
    const items = readJsonSafe<BotMemoryItem[]>(p, [])
    return Array.isArray(items) ? items : []
  }

  saveMemories(botId: string, items: BotMemoryItem[]): void {
    const dir = this.getBotDir(botId)
    const p = this.assertInside(dir, join(dir, 'memories.json'))
    writeJsonAtomic(p, items)
  }

  loadMemoryLifecycleState(): BotMemoryLifecycleState {
    const raw = readJsonSafe<Partial<BotMemoryLifecycleState>>(this.memoryStatePath, {})
    return {
      cursors: raw.cursors && typeof raw.cursors === 'object' ? raw.cursors : {},
      consolidation:
        raw.consolidation && typeof raw.consolidation === 'object' ? raw.consolidation : {}
    }
  }

  saveMemoryLifecycleState(state: BotMemoryLifecycleState): void {
    writeJsonAtomic(this.memoryStatePath, state)
  }

  cleanupMemoryLifecycleForBot(botId: string): void {
    const state = this.loadMemoryLifecycleState()
    let changed = false
    if (state.consolidation[botId]) {
      delete state.consolidation[botId]
      changed = true
    }
    const dmKey = dmChatId(botId)
    const groupSuffix = `::${botId}`
    for (const key of Object.keys(state.cursors)) {
      if (key === dmKey || key.endsWith(groupSuffix)) {
        delete state.cursors[key]
        changed = true
      }
    }
    if (changed) {
      this.saveMemoryLifecycleState(state)
    }
  }

  cleanupMemoryLifecycleForGroup(groupId: string): void {
    const state = this.loadMemoryLifecycleState()
    const prefix = `group_${groupId}::`
    let changed = false
    for (const key of Object.keys(state.cursors)) {
      if (key.startsWith(prefix)) {
        delete state.cursors[key]
        changed = true
      }
    }
    if (changed) {
      this.saveMemoryLifecycleState(state)
    }
  }

  // Layer 3: notes/*.md
  listNotes(botId: string): BotNoteSummary[] {
    const dir = this.getBotDir(botId)
    const notesDir = this.assertInside(dir, join(dir, 'notes'))
    mkdirSync(notesDir, { recursive: true })
    const result: BotNoteSummary[] = []
    try {
      for (const entry of readdirSync(notesDir)) {
        if (!entry.endsWith('.md')) continue
        const full = this.assertInside(notesDir, join(notesDir, entry))
        const stat = statSync(full)
        if (!stat.isFile()) continue
        const content = readFileSync(full, 'utf-8')
        const firstLine = content.split(/\r?\n/).find((l) => l.trim().length > 0) ?? ''
        const title = firstLine.replace(/^#+\s*/, '').trim() || basename(entry, '.md')
        result.push({
          slug: basename(entry, '.md'),
          title,
          updatedAt: stat.mtimeMs,
          sizeBytes: stat.size
        })
      }
    } catch {
      // ignore
    }
    return result.sort((a, b) => b.updatedAt - a.updatedAt)
  }

  readNote(botId: string, slug: string): { slug: string; content: string } | null {
    const dir = this.getBotDir(botId)
    const notesDir = this.assertInside(dir, join(dir, 'notes'))
    const safeSlug = sanitizeSlug(slug)
    const full = this.assertInside(notesDir, join(notesDir, `${safeSlug}.md`))
    if (!existsSync(full)) return null
    return {
      slug: safeSlug,
      content: readFileSync(full, 'utf-8')
    }
  }

  writeNote(botId: string, slug: string, content: string): BotNoteSummary {
    const dir = this.getBotDir(botId)
    const notesDir = this.assertInside(dir, join(dir, 'notes'))
    mkdirSync(notesDir, { recursive: true })
    const safeSlug = sanitizeSlug(slug)
    const full = this.assertInside(notesDir, join(notesDir, `${safeSlug}.md`))
    writeFileAtomic(full, content)
    const stat = statSync(full)
    const firstLine = content.split(/\r?\n/).find((l) => l.trim().length > 0) ?? ''
    return {
      slug: safeSlug,
      title: firstLine.replace(/^#+\s*/, '').trim() || safeSlug,
      updatedAt: stat.mtimeMs,
      sizeBytes: stat.size
    }
  }

  deleteNote(botId: string, slug: string): boolean {
    const dir = this.getBotDir(botId)
    const notesDir = this.assertInside(dir, join(dir, 'notes'))
    const safeSlug = sanitizeSlug(slug)
    const full = this.assertInside(notesDir, join(notesDir, `${safeSlug}.md`))
    if (!existsSync(full)) return false
    unlinkSync(full)
    return true
  }

  // Layer 4: journal.jsonl
  appendJournal(botId: string, entry: BotJournalEntry): void {
    const dir = this.getBotDir(botId)
    const p = this.assertInside(dir, join(dir, 'journal.jsonl'))
    appendFileSync(p, `${JSON.stringify(entry)}\n`, 'utf-8')
  }

  readJournal(botId: string, limit = 30): BotJournalEntry[] {
    const dir = this.getBotDir(botId)
    const p = this.assertInside(dir, join(dir, 'journal.jsonl'))
    if (!existsSync(p)) return []
    try {
      const lines = readFileSync(p, 'utf-8')
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0)
      const tail = lines.slice(-Math.max(1, limit))
      const parsed: BotJournalEntry[] = []
      for (const line of tail) {
        try {
          parsed.push(JSON.parse(line) as BotJournalEntry)
        } catch {
          // skip corrupted line
        }
      }
      return parsed
    } catch {
      return []
    }
  }

  // ============================================================================
  // Groups & Routines
  // ============================================================================

  loadGroups(): BotGroup[] {
    const list = readJsonSafe<BotGroup[]>(this.groupsPath, [])
    return Array.isArray(list) ? list : []
  }

  saveGroups(groups: BotGroup[]): void {
    writeJsonAtomic(this.groupsPath, groups)
  }

  deleteGroupData(groupId: string): void {
    const safeId = sanitizeId(groupId, 'groupId')
    const chatFile = this.getChatFilePath(`group_${safeId}`)
    if (existsSync(chatFile)) {
      try {
        unlinkSync(chatFile)
      } catch {
        // ignore
      }
    }
    const groupDir = this.assertInside(this.groupsDir, join(this.groupsDir, safeId))
    if (existsSync(groupDir)) {
      try {
        rmSync(groupDir, { recursive: true, force: true })
      } catch {
        // ignore
      }
    }
    this.cleanupMemoryLifecycleForGroup(safeId)
  }

  // ============================================================================
  // Group Shared Artifacts (plugins/pi-bot/groups/<groupId>/artifacts/<slug>.md)
  // ============================================================================

  private getGroupArtifactsDir(groupId: string): string {
    const safeId = sanitizeId(groupId, 'groupId')
    const groupDir = this.assertInside(this.groupsDir, join(this.groupsDir, safeId))
    const artifactsDir = this.assertInside(groupDir, join(groupDir, 'artifacts'))
    mkdirSync(artifactsDir, { recursive: true })
    return artifactsDir
  }

  listGroupArtifacts(groupId: string): GroupArtifactSummary[] {
    const safeId = sanitizeId(groupId, 'groupId')
    const groupDir = this.assertInside(this.groupsDir, join(this.groupsDir, safeId))
    const artifactsDir = this.assertInside(groupDir, join(groupDir, 'artifacts'))
    if (!existsSync(artifactsDir)) return []
    const result: GroupArtifactSummary[] = []
    try {
      for (const entry of readdirSync(artifactsDir)) {
        if (!entry.endsWith('.md')) continue
        const full = this.assertInside(artifactsDir, join(artifactsDir, entry))
        const stat = statSync(full)
        if (!stat.isFile()) continue
        const content = readFileSync(full, 'utf-8')
        const firstLine = content.split(/\r?\n/).find((l) => l.trim().length > 0) ?? ''
        const title = firstLine.replace(/^#+\s*/, '').trim() || basename(entry, '.md')
        result.push({
          slug: basename(entry, '.md'),
          title,
          updatedAt: stat.mtimeMs,
          sizeBytes: stat.size
        })
      }
    } catch {
      // ignore
    }
    return result.sort((a, b) => b.updatedAt - a.updatedAt)
  }

  readGroupArtifact(groupId: string, slug: string): GroupArtifactDetail | null {
    const artifactsDir = this.getGroupArtifactsDir(groupId)
    const safeSlug = sanitizeSlug(slug)
    const full = this.assertInside(artifactsDir, join(artifactsDir, `${safeSlug}.md`))
    if (!existsSync(full)) return null
    const content = readFileSync(full, 'utf-8')
    const stat = statSync(full)
    const firstLine = content.split(/\r?\n/).find((l) => l.trim().length > 0) ?? ''
    return {
      slug: safeSlug,
      title: firstLine.replace(/^#+\s*/, '').trim() || safeSlug,
      content,
      updatedAt: stat.mtimeMs,
      sizeBytes: stat.size
    }
  }

  writeGroupArtifact(
    groupId: string,
    slug: string,
    content: string
  ): GroupArtifactSummary {
    const artifactsDir = this.getGroupArtifactsDir(groupId)
    const safeSlug = sanitizeSlug(slug)
    const full = this.assertInside(artifactsDir, join(artifactsDir, `${safeSlug}.md`))
    writeFileAtomic(full, content)
    const stat = statSync(full)
    const firstLine = content.split(/\r?\n/).find((l) => l.trim().length > 0) ?? ''
    return {
      slug: safeSlug,
      title: firstLine.replace(/^#+\s*/, '').trim() || safeSlug,
      updatedAt: stat.mtimeMs,
      sizeBytes: stat.size
    }
  }

  deleteGroupArtifact(groupId: string, slug: string): boolean {
    const artifactsDir = this.getGroupArtifactsDir(groupId)
    const safeSlug = sanitizeSlug(slug)
    const full = this.assertInside(artifactsDir, join(artifactsDir, `${safeSlug}.md`))
    if (!existsSync(full)) return false
    unlinkSync(full)
    return true
  }

  loadRoutines(): BotRoutine[] {
    const list = readJsonSafe<BotRoutine[]>(this.routinesPath, [])
    return Array.isArray(list) ? list : []
  }

  saveRoutines(routines: BotRoutine[]): void {
    writeJsonAtomic(this.routinesPath, routines)
  }

  loadTriggers(): BotEventTrigger[] {
    const list = readJsonSafe<BotEventTrigger[]>(this.triggersPath, [])
    return Array.isArray(list) ? list : []
  }

  saveTriggers(triggers: BotEventTrigger[]): void {
    writeJsonAtomic(this.triggersPath, triggers)
  }

  // ============================================================================
  // Chat Timelines (chats/dm_<botId>.jsonl & chats/group_<groupId>.jsonl)
  // ============================================================================

  private getChatFilePath(chatId: string): string {
    const safe = sanitizeId(chatId, 'chatId')
    return this.assertInside(this.chatsDir, join(this.chatsDir, `${safe}.jsonl`))
  }

  appendChatMessage(chatId: string, message: BotTimelineMessage): void {
    const filePath = this.getChatFilePath(chatId)
    mkdirSync(this.chatsDir, { recursive: true })
    appendFileSync(filePath, `${JSON.stringify(message)}\n`, 'utf-8')
  }

  updateChatMessage(chatId: string, message: BotTimelineMessage): void {
    const messages = this.readChatMessages(chatId, 2000)
    const idx = messages.findIndex((m) => m.id === message.id)
    if (idx === -1) {
      this.appendChatMessage(chatId, message)
      return
    }
    messages[idx] = message
    const filePath = this.getChatFilePath(chatId)
    const content = messages.map((m) => JSON.stringify(m)).join('\n') + '\n'
    writeFileAtomic(filePath, content)
  }

  readChatMessages(chatId: string, limit = 200): BotTimelineMessage[] {
    const filePath = this.getChatFilePath(chatId)
    if (!existsSync(filePath)) return []
    try {
      const lines = readFileSync(filePath, 'utf-8')
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0)
      const slice = limit > 0 ? lines.slice(-limit) : lines
      const items: BotTimelineMessage[] = []
      for (const line of slice) {
        try {
          items.push(JSON.parse(line) as BotTimelineMessage)
        } catch {
          // ignore corrupted line
        }
      }
      return items
    } catch {
      return []
    }
  }

  clearChatMessages(chatId: string): void {
    const filePath = this.getChatFilePath(chatId)
    if (existsSync(filePath)) {
      writeFileAtomic(filePath, '')
    }
  }

  loadUnreadCounts(): Record<string, number> {
    const raw = readJsonSafe<Record<string, number>>(this.unreadPath, {})
    return raw && typeof raw === 'object' ? raw : {}
  }

  saveUnreadCounts(counts: Record<string, number>): void {
    writeJsonAtomic(this.unreadPath, counts)
  }

  buildChatPreviews(
    chatIds: string[],
    unreadCounts: Record<string, number>
  ): Record<string, BotChatPreview> {
    const previews: Record<string, BotChatPreview> = {}
    for (const chatId of chatIds) {
      const recent = this.readChatMessages(chatId, 10)
      let lastText = ''
      let lastAt = 0
      let lastSender: string | undefined
      for (let i = recent.length - 1; i >= 0; i--) {
        const msg = recent[i]
        if (msg.kind === 'bot') {
          lastText = msg.content.replace(/\s+/g, ' ').trim().slice(0, 80)
          lastAt = msg.completedAt ?? msg.createdAt
          lastSender = msg.botName
          break
        }
        if (msg.kind === 'user') {
          const clean = msg.content.replace(/\s+/g, ' ').trim()
          const attLabel = msg.attachments?.length
            ? `[附件] ${msg.attachments.map((a) => a.name).join(', ')}`
            : ''
          lastText = (clean || attLabel).slice(0, 80)
          lastAt = msg.createdAt
          lastSender = '我'
          break
        }
        if (msg.kind === 'helper_card') {
          lastText = `[${msg.helper.title}] ${(msg.helper.resultSummary || '').slice(0, 60)}`
          lastAt = msg.helper.endedAt ?? msg.createdAt
          lastSender = msg.helper.botName
          break
        }
      }
      previews[chatId] = {
        chatId,
        lastMessageText: lastText,
        lastMessageAt: lastAt,
        lastSenderName: lastSender,
        unreadCount: unreadCounts[chatId] ?? 0
      }
    }
    return previews
  }
}
