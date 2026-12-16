import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, watch, type FSWatcher } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { promisify } from 'node:util'
import type { WorkerPluginContext } from '../../../shared/plugin-types'
import type { AppEvent } from '../../../shared/protocol'
import {
  dmChatId,
  type BotEventTrigger,
  type BotGroup,
  type BotNotificationPayload,
  type BotProfile,
  type BotTimelineMessage,
  type BotWebhookServerState,
  type PiBotConfig
} from '../../../shared/pi-bot-types'
import type { BotMemoryManager } from './memory-manager'
import type { PiBotStorage } from './storage'
import type { BotThreadRuntime } from './thread-runtime'

const execFileAsync = promisify(execFile)

const MAX_WEBHOOK_BODY_BYTES = 256 * 1024
const FILE_WATCH_DEBOUNCE_MS = 1500
const GIT_POLL_INTERVAL_MS = 15_000

export interface EventTriggerCallbacks {
  getConfig: () => PiBotConfig
  getTriggers: () => BotEventTrigger[]
  updateTriggerInternal: (
    triggerId: string,
    updater: (t: BotEventTrigger) => BotEventTrigger
  ) => void
  getBot: (botId: string) => BotProfile | undefined
  getGroup: (groupId: string) => BotGroup | undefined
  onNotification: (payload: BotNotificationPayload) => void
  onStateChanged: () => void
}

export interface TriggerFireContext {
  sourceLabel: string
  eventSummary: string
  eventDetail: string
}

interface ValueGateEval {
  worthNotifying: boolean
  score: number
  urgency: 'low' | 'normal' | 'high'
  title: string
  summary: string
  message: string
}

function normalizeWebhookSlug(raw?: string): string {
  if (!raw) return ''
  return raw
    .trim()
    .toLowerCase()
    .replace(/^\/+|\/+$/g, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .slice(0, 64)
}

function readHttpBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > maxBytes) {
        req.destroy()
        reject(new Error('Payload too large'))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')))
    req.on('error', reject)
  })
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  const body = JSON.stringify(data)
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  })
  res.end(body)
}

function shouldIgnoreFileName(fileName: string): boolean {
  const norm = fileName.replace(/\\/g, '/').toLowerCase()
  return (
    norm.includes('/.git/') ||
    norm.startsWith('.git/') ||
    norm === '.git' ||
    norm.includes('/node_modules/') ||
    norm.startsWith('node_modules/') ||
    norm.endsWith('.tmp') ||
    norm.endsWith('.swp') ||
    norm.endsWith('~')
  )
}

function matchesFileFilter(fileName: string, filterRaw?: string): boolean {
  const trimmed = (filterRaw ?? '').trim()
  if (!trimmed) return true
  const lower = fileName.replace(/\\/g, '/').toLowerCase()
  const tokens = trimmed
    .split(/[,;\s]+/)
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean)
  if (tokens.length === 0) return true
  return tokens.some((tok) => {
    if (tok.startsWith('*.')) return lower.endsWith(tok.slice(1))
    if (tok.startsWith('.')) return lower.endsWith(tok)
    return lower.includes(tok)
  })
}

export class BotEventTriggerEngine {
  private getCtx: (() => WorkerPluginContext | null) | null = null
  private runningIds = new Set<string>()
  private server: Server | null = null
  private serverPort = 0
  private serverRunning = false
  private serverError: string | undefined

  private fileWatchers = new Map<
    string,
    {
      path: string
      watcher: FSWatcher
      pendingFiles: Set<string>
      debounceTimer: ReturnType<typeof setTimeout> | null
    }
  >()

  private gitTimer: ReturnType<typeof setInterval> | null = null
  private gitHeadByTrigger = new Map<string, string>()

  constructor(
    private readonly storage: PiBotStorage,
    private readonly memory: BotMemoryManager,
    private readonly runtime: BotThreadRuntime,
    private readonly callbacks: EventTriggerCallbacks
  ) {}

  start(getCtx: () => WorkerPluginContext | null): void {
    this.getCtx = getCtx
    this.sync()
    this.stopGitPoller()
    this.gitTimer = setInterval(() => {
      void this.pollGitCommits()
    }, GIT_POLL_INTERVAL_MS)
  }

  stop(): void {
    this.getCtx = null
    this.stopGitPoller()
    this.closeAllFileWatchers()
    this.stopWebhookServer()
    this.gitHeadByTrigger.clear()
  }

  getWebhookServerState(): BotWebhookServerState {
    const cfg = this.callbacks.getConfig()
    const port = this.serverRunning ? this.serverPort : cfg.webhookServerPort || 19820
    const activeWebhooks = this.callbacks
      .getTriggers()
      .filter((t) => t.enabled && t.type === 'webhook').length
    return {
      running: this.serverRunning,
      port,
      baseUrl: `http://127.0.0.1:${port}`,
      activeWebhooks,
      error: this.serverError
    }
  }

  /** Reconcile webhook server, file watchers, and git head cache against current triggers & config */
  sync(): void {
    if (!this.getCtx) return
    this.syncWebhookServer()
    this.syncFileWatchers()
    this.syncGitTriggers()
  }

  // ============================================================================
  // 1. Local HTTP Webhook Server (127.0.0.1:<port>/hooks/<slugOrId>)
  // ============================================================================

  private syncWebhookServer(): void {
    const cfg = this.callbacks.getConfig()
    const desiredPort = Math.min(65535, Math.max(1024, Number(cfg.webhookServerPort) || 19820))
    const hasEnabledWebhooks = this.callbacks
      .getTriggers()
      .some((t) => t.enabled && t.type === 'webhook')

    if (!cfg.webhookServerEnabled || !hasEnabledWebhooks) {
      if (this.server) {
        this.stopWebhookServer()
        this.callbacks.onStateChanged()
      }
      return
    }

    if (this.server && this.serverRunning && this.serverPort === desiredPort) {
      return
    }

    this.stopWebhookServer()
    this.startWebhookServer(desiredPort)
  }

  private startWebhookServer(port: number): void {
    const srv = createServer((req, res) => {
      void this.handleHttpRequest(req, res)
    })

    this.server = srv
    this.serverPort = port
    this.serverError = undefined

    srv.on('error', (err: NodeJS.ErrnoException) => {
      this.serverRunning = false
      this.serverError =
        err.code === 'EADDRINUSE'
          ? `端口 ${port} 已被占用，请在设置中更换 Webhook 端口`
          : err.message
      console.error('[pi-bot] Webhook server error:', err)
      this.callbacks.onStateChanged()
    })

    srv.listen(port, '127.0.0.1', () => {
      const addr = srv.address()
      if (addr && typeof addr === 'object') {
        this.serverPort = addr.port
      }
      this.serverRunning = true
      this.serverError = undefined
      this.callbacks.onStateChanged()
    })
  }

  private stopWebhookServer(): void {
    if (this.server) {
      try {
        this.server.close()
      } catch {
        // ignore
      }
      this.server = null
    }
    this.serverRunning = false
    this.serverPort = 0
    this.serverError = undefined
  }

  private async handleHttpRequest(
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> {
    const url = new URL(req.url || '/', `http://127.0.0.1:${this.serverPort || 19820}`)
    const pathname = url.pathname.replace(/\/+$/, '') || '/'

    if (pathname === '/health') {
      sendJson(res, 200, {
        ok: true,
        ...this.getWebhookServerState()
      })
      return
    }

    const match = /^\/hooks\/([^/]+)$/i.exec(pathname)
    if (!match) {
      sendJson(res, 404, { ok: false, error: 'Not found. Expected /hooks/<slug-or-id>' })
      return
    }

    const token = decodeURIComponent(match[1]).toLowerCase()
    const trigger = this.callbacks.getTriggers().find(
      (t) =>
        t.enabled &&
        t.type === 'webhook' &&
        (t.id.toLowerCase() === token ||
          normalizeWebhookSlug(t.webhookSlug) === token)
    )
    if (!trigger) {
      sendJson(res, 404, { ok: false, error: `No enabled webhook trigger for "${token}"` })
      return
    }

    // Optional secret verification
    if (trigger.webhookSecret?.trim()) {
      const expected = trigger.webhookSecret.trim()
      const authHeader = String(req.headers.authorization ?? '').trim()
      const bearer = authHeader.toLowerCase().startsWith('bearer ')
        ? authHeader.slice(7).trim()
        : ''
      const customHeader = String(req.headers['x-webhook-secret'] ?? '').trim()
      const querySecret = String(url.searchParams.get('secret') ?? '').trim()
      if (bearer !== expected && customHeader !== expected && querySecret !== expected) {
        sendJson(res, 401, { ok: false, error: 'Invalid webhook secret' })
        return
      }
    }

    // Cooldown pre-check
    const now = Date.now()
    const cooldownMs = Math.max(5, trigger.cooldownSeconds || 30) * 1000
    if (trigger.lastTriggeredAt && now - trigger.lastTriggeredAt < cooldownMs) {
      sendJson(res, 429, {
        ok: false,
        error: 'Trigger is in cooldown window',
        retryAfterSeconds: Math.ceil((cooldownMs - (now - trigger.lastTriggeredAt)) / 1000)
      })
      return
    }

    let rawBody = ''
    try {
      rawBody = await readHttpBody(req, MAX_WEBHOOK_BODY_BYTES)
    } catch (err) {
      sendJson(res, 413, {
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to read body'
      })
      return
    }

    const ctx = this.getCtx?.()
    if (!ctx) {
      sendJson(res, 503, { ok: false, error: 'Pi-Bot worker not active' })
      return
    }

    const queryObj: Record<string, string> = {}
    url.searchParams.forEach((v, k) => {
      if (k.toLowerCase() !== 'secret') queryObj[k] = v
    })

    let parsedPayload: unknown = rawBody
    if (rawBody.trim()) {
      try {
        parsedPayload = JSON.parse(rawBody)
      } catch {
        parsedPayload = rawBody
      }
    }

    const detail = [
      `HTTP 方法：${req.method ?? 'POST'}`,
      `路径：${pathname}`,
      Object.keys(queryObj).length > 0 ? `查询参数：${JSON.stringify(queryObj)}` : '',
      `请求载荷：\n${
        typeof parsedPayload === 'string'
          ? parsedPayload.slice(0, 6000) || '（空请求体）'
          : JSON.stringify(parsedPayload, null, 2).slice(0, 6000)
      }`
    ]
      .filter(Boolean)
      .join('\n')

    // Reply immediately (202 Accepted) and execute Bot analysis asynchronously
    sendJson(res, 202, {
      ok: true,
      queued: true,
      triggerId: trigger.id,
      triggerName: trigger.name
    })

    void this.executeTrigger(
      ctx,
      trigger.id,
      {
        sourceLabel: `Webhook (${pathname})`,
        eventSummary: `收到外部 Webhook 回调 ${pathname}`,
        eventDetail: detail
      },
      false
    )
  }

  // ============================================================================
  // 2. File Change Watchers (fs.watch + debounce + filter)
  // ============================================================================

  private syncFileWatchers(): void {
    const enabledFileTriggers = this.callbacks
      .getTriggers()
      .filter((t) => t.enabled && t.type === 'file_change' && t.watchPath?.trim())
    const activeIds = new Set(enabledFileTriggers.map((t) => t.id))

    // Close removed / disabled / path-changed watchers
    for (const [id, entry] of Array.from(this.fileWatchers.entries())) {
      const target = enabledFileTriggers.find((t) => t.id === id)
      if (!activeIds.has(id) || !target || target.watchPath?.trim() !== entry.path) {
        if (entry.debounceTimer) clearTimeout(entry.debounceTimer)
        try {
          entry.watcher.close()
        } catch {
          // ignore
        }
        this.fileWatchers.delete(id)
      }
    }

    // Open new watchers
    for (const trigger of enabledFileTriggers) {
      if (this.fileWatchers.has(trigger.id)) continue
      const watchPath = trigger.watchPath!.trim()
      if (!existsSync(watchPath)) {
        this.callbacks.updateTriggerInternal(trigger.id, (t) => ({
          ...t,
          lastStatus: 'error',
          lastSummary: `监听路径不存在：${watchPath}`
        }))
        continue
      }

      try {
        const pendingFiles = new Set<string>()
        const watcher = watch(
          watchPath,
          { recursive: process.platform === 'win32' || process.platform === 'darwin' },
          (_eventType, filename) => {
            const name = filename ? String(filename) : watchPath
            if (shouldIgnoreFileName(name)) return
            const latest = this.callbacks
              .getTriggers()
              .find((x) => x.id === trigger.id)
            if (!latest || !latest.enabled) return
            if (!matchesFileFilter(name, latest.fileFilter)) return

            pendingFiles.add(name)
            const rec = this.fileWatchers.get(trigger.id)
            if (!rec) return
            if (rec.debounceTimer) clearTimeout(rec.debounceTimer)
            rec.debounceTimer = setTimeout(() => {
              rec.debounceTimer = null
              const changed = Array.from(rec.pendingFiles)
              rec.pendingFiles.clear()
              if (changed.length === 0) return
              const ctx = this.getCtx?.()
              if (!ctx) return
              void this.executeTrigger(
                ctx,
                trigger.id,
                {
                  sourceLabel: '文件变更监听',
                  eventSummary: `${watchPath} 检测到 ${changed.length} 个文件变动`,
                  eventDetail: [
                    `监听路径：${watchPath}`,
                    `变更文件（共 ${changed.length} 项）：`,
                    ...changed.slice(0, 30).map((f) => `- ${f}`)
                  ].join('\n')
                },
                false
              )
            }, FILE_WATCH_DEBOUNCE_MS)
          }
        )

        watcher.on('error', (err) => {
          console.warn(`[pi-bot] File watcher error for ${trigger.id}:`, err)
        })

        this.fileWatchers.set(trigger.id, {
          path: watchPath,
          watcher,
          pendingFiles,
          debounceTimer: null
        })
      } catch (err) {
        this.callbacks.updateTriggerInternal(trigger.id, (t) => ({
          ...t,
          lastStatus: 'error',
          lastSummary: `无法监听路径：${err instanceof Error ? err.message : String(err)}`
        }))
      }
    }
  }

  private closeAllFileWatchers(): void {
    for (const entry of this.fileWatchers.values()) {
      if (entry.debounceTimer) clearTimeout(entry.debounceTimer)
      try {
        entry.watcher.close()
      } catch {
        // ignore
      }
    }
    this.fileWatchers.clear()
  }

  // ============================================================================
  // 3. Git Commit Watcher (lightweight HEAD polling, seeds on boot)
  // ============================================================================

  private stopGitPoller(): void {
    if (this.gitTimer) {
      clearInterval(this.gitTimer)
      this.gitTimer = null
    }
  }

  private resolveGitRepoPath(
    ctx: WorkerPluginContext,
    trigger: BotEventTrigger
  ): string | undefined {
    if (trigger.repoPath?.trim()) return trigger.repoPath.trim()
    const workspaces = ctx.host.listWorkspaces()
    if (trigger.workspaceId) {
      const ws = workspaces.find((w) => w.id === trigger.workspaceId)
      if (ws) return ws.path
    }
    const bot = this.callbacks.getBot(trigger.botId)
    if (bot?.defaultWorkspaceId) {
      const ws = workspaces.find((w) => w.id === bot.defaultWorkspaceId)
      if (ws) return ws.path
    }
    return workspaces[0]?.path
  }

  private syncGitTriggers(): void {
    const enabledGitIds = new Set(
      this.callbacks
        .getTriggers()
        .filter((t) => t.enabled && t.type === 'git_commit')
        .map((t) => t.id)
    )
    for (const id of Array.from(this.gitHeadByTrigger.keys())) {
      if (!enabledGitIds.has(id)) {
        this.gitHeadByTrigger.delete(id)
      }
    }
    if (enabledGitIds.size > 0) {
      void this.pollGitCommits()
    }
  }

  private async pollGitCommits(): Promise<void> {
    const ctx = this.getCtx?.()
    if (!ctx) return

    const gitTriggers = this.callbacks
      .getTriggers()
      .filter((t) => t.enabled && t.type === 'git_commit')

    for (const trigger of gitTriggers) {
      const repoDir = this.resolveGitRepoPath(ctx, trigger)
      if (!repoDir || !existsSync(repoDir)) continue
      try {
        const { stdout } = await execFileAsync(
          'git',
          ['rev-parse', 'HEAD'],
          { cwd: repoDir, timeout: 5000 }
        )
        const head = stdout.trim()
        if (!head) continue

        const prevHead = this.gitHeadByTrigger.get(trigger.id)
        if (!prevHead) {
          // Seed initial HEAD without false-firing on boot
          this.gitHeadByTrigger.set(trigger.id, head)
          continue
        }

        if (prevHead !== head) {
          this.gitHeadByTrigger.set(trigger.id, head)
          let commitInfo = `新提交：${head}`
          try {
            const { stdout: logOut } = await execFileAsync(
              'git',
              ['show', '--stat', '--pretty=format:提交：%H%n作者：%an <%ae>%n时间：%ai%n标题：%s%n', '-n', '1', head],
              { cwd: repoDir, timeout: 5000 }
            )
            commitInfo = logOut.trim().slice(0, 4000)
          } catch {
            // fallback to hash only
          }
          void this.executeTrigger(
            ctx,
            trigger.id,
            {
              sourceLabel: 'Git 新提交',
              eventSummary: `仓库 ${repoDir} 检测到新提交 ${head.slice(0, 8)}`,
              eventDetail: `仓库目录：${repoDir}\n上一提交：${prevHead.slice(0, 8)}\n\n${commitInfo}`
            },
            false
          )
        }
      } catch {
        // Not a git repo or git unavailable; ignore silently on poll
      }
    }
  }

  // ============================================================================
  // 4. Desktop / Feishu Session Completion Event Listener
  // ============================================================================

  handleAppEvent(event: AppEvent, ctx: WorkerPluginContext): void {
    if (event.type !== 'turn.end') return
    if (event.sessionId.startsWith('pibot-')) return // Never self-trigger on Pi-Bot turns
    if (event.reason !== 'done' && event.reason !== 'error') return

    const matching = this.callbacks
      .getTriggers()
      .filter((t) => t.enabled && t.type === 'session_done')
    if (matching.length === 0) return

    const sessionSummary = ctx.host
      .listSessions()
      .find((s) => s.id === event.sessionId)
    if (!sessionSummary) return

    const statusKey: 'done' | 'error' = event.reason === 'error' ? 'error' : 'done'

    for (const trigger of matching) {
      if (
        trigger.workspaceId &&
        sessionSummary.workspaceId !== trigger.workspaceId
      ) {
        continue
      }
      const allowedStatuses =
        trigger.sessionStatuses && trigger.sessionStatuses.length > 0
          ? trigger.sessionStatuses
          : ['done', 'error']
      if (!allowedStatuses.includes(statusKey)) continue

      void this.fireSessionDoneTrigger(ctx, trigger.id, event.sessionId, statusKey)
    }
  }

  private async fireSessionDoneTrigger(
    ctx: WorkerPluginContext,
    triggerId: string,
    sessionId: string,
    status: 'done' | 'error'
  ): Promise<void> {
    let sessionTitle = sessionId
    let workspaceName = '独立对话'
    let cwd = ''
    let lastAssistantSnippet = ''

    try {
      const detail = await ctx.host.getSession(sessionId)
      sessionTitle = detail.title || sessionId
      cwd = detail.cwd || ''
      const ws = ctx.host
        .listWorkspaces()
        .find((w) => w.id === detail.workspaceId)
      if (ws) workspaceName = ws.name

      for (let i = detail.messages.length - 1; i >= 0; i--) {
        const m = detail.messages[i]
        if (m.role === 'assistant') {
          const textParts = m.blocks
            .map((b) =>
              b.type === 'text'
                ? b.content
                : b.type === 'error'
                  ? `错误：${b.message}`
                  : ''
            )
            .filter(Boolean)
          lastAssistantSnippet = textParts.join('\n').trim().slice(0, 3000)
          break
        }
      }
    } catch {
      // ignore fetch error
    }

    await this.executeTrigger(
      ctx,
      triggerId,
      {
        sourceLabel: `桌面主会话${status === 'error' ? '异常' : '完成'}`,
        eventSummary: `项目「${workspaceName}」会话「${sessionTitle}」已${status === 'error' ? '异常结束' : '完成'}`,
        eventDetail: [
          `项目：${workspaceName}`,
          cwd ? `工作目录：${cwd}` : '',
          `会话 ID：${sessionId}`,
          `会话标题：${sessionTitle}`,
          `结束状态：${status}`,
          lastAssistantSnippet ? `\n最后一条回复摘要：\n${lastAssistantSnippet}` : ''
        ]
          .filter(Boolean)
          .join('\n')
      },
      false
    )
  }

  // ============================================================================
  // Trigger Execution Pipeline (shared across all 4 event sources + manual test)
  // ============================================================================

  async testTriggerNow(
    ctx: WorkerPluginContext,
    triggerId: string,
    samplePayload?: string
  ): Promise<{ status: 'ok' | 'skipped' | 'error'; summary: string }> {
    const trigger = this.callbacks.getTriggers().find((t) => t.id === triggerId)
    if (!trigger) {
      return { status: 'error', summary: `未找到触发器：${triggerId}` }
    }
    return this.executeTrigger(
      ctx,
      triggerId,
      {
        sourceLabel: `手动测试 (${trigger.type})`,
        eventSummary: `手动触发测试事件「${trigger.name}」`,
        eventDetail:
          samplePayload?.trim() ||
          `这是一次由用户主动发起的「${trigger.type}」事件测试触发，用于验证触发器链路与上报效果。`
      },
      true
    )
  }

  async executeTrigger(
    ctx: WorkerPluginContext,
    triggerId: string,
    fireCtx: TriggerFireContext,
    manualTest: boolean
  ): Promise<{ status: 'ok' | 'skipped' | 'error'; summary: string }> {
    if (this.runningIds.has(triggerId)) {
      return { status: 'skipped', summary: '该事件触发器正在执行中' }
    }

    const trigger = this.callbacks.getTriggers().find((t) => t.id === triggerId)
    if (!trigger) {
      return { status: 'error', summary: `未找到触发器：${triggerId}` }
    }
    const bot = this.callbacks.getBot(trigger.botId)
    if (!bot) {
      return { status: 'error', summary: `未找到关联 Bot：${trigger.botId}` }
    }

    const cfg = this.callbacks.getConfig()
    const now = Date.now()
    const cooldownMs = Math.max(5, trigger.cooldownSeconds || 30) * 1000

    if (!manualTest && trigger.lastTriggeredAt && now - trigger.lastTriggeredAt < cooldownMs) {
      return { status: 'skipped', summary: '处于事件冷却期内，静默跳过' }
    }

    this.runningIds.add(triggerId)
    const chatId = trigger.targetChatId || dmChatId(bot.id)
    const isGroup = chatId.startsWith('group_')
    const group = isGroup
      ? this.callbacks.getGroup(chatId.slice('group_'.length))
      : undefined
    const chatTitle = isGroup ? (group?.name ?? chatId) : bot.name

    try {
      const useGate = Boolean(trigger.useValueGate)
      const minScore = trigger.minScore ?? cfg.defaultProactiveMinScore

      const taskPrompt = useGate
        ? [
            `你因外部事件【${fireCtx.sourceLabel}】被自动唤醒，请分析下方事件详情并根据触发指令判断是否需要主动上报。`,
            `触发器名称：${trigger.name}`,
            `触发指令：${trigger.prompt}`,
            '',
            '--- 事件详情 ---',
            fireCtx.eventDetail,
            '',
            '完成分析后，请严格按照以下 JSON 格式输出你的自评结论（不要包裹额外说明）：',
            '{',
            '  "worthNotifying": true 或 false,',
            '  "score": 1到10的整数（真正值得主动上报给用户才给 >= 7 分；无关噪音给 <= 4 分）,',
            '  "urgency": "low" | "normal" | "high",',
            '  "title": "简短标题（≤20字）",',
            '  "summary": "简明摘要（≤200字，用于系统通知与飞书卡片）",',
            '  "message": "发给用户的完整分析与上报内容（Markdown）"',
            '}'
          ].join('\n')
        : [
            `你因外部事件【${fireCtx.sourceLabel}】被自动唤醒，请按以下指令完成分析并直接输出清晰简洁的上报内容（Markdown）。`,
            `触发器名称：${trigger.name}`,
            `触发指令：${trigger.prompt}`,
            '',
            '--- 事件详情 ---',
            fireCtx.eventDetail
          ].join('\n')

      const res = await this.runtime.runSideSession(ctx, {
        bot,
        kind: 'event',
        title: `事件触发 · ${trigger.name}`,
        taskPrompt,
        parentChatId: chatId,
        attachCardToChat: !useGate,
        model: trigger.model ?? bot.defaultModel,
        thinkingLevel: trigger.thinkingLevel ?? bot.defaultThinkingLevel,
        subtaskDepth: 1
      })

      const finishedAt = Date.now()
      if (res.status !== 'completed') {
        const errText = res.errorMessage || '事件触发执行异常'
        this.callbacks.updateTriggerInternal(trigger.id, (t) => ({
          ...t,
          lastTriggeredAt: finishedAt,
          lastStatus: 'error',
          lastSummary: errText.slice(0, 200),
          triggerCount: (t.triggerCount ?? 0) + 1
        }))
        this.memory.appendJournal(
          bot.id,
          'event',
          `事件触发器「${trigger.name}」执行失败：${errText}`
        )
        this.callbacks.onNotification({
          notificationId: `evt-err-${randomUUID().slice(0, 8)}`,
          botId: bot.id,
          botName: bot.name,
          chatId,
          chatType: isGroup ? 'group' : 'dm',
          chatTitle,
          kind: 'error',
          urgency: 'high',
          title: `事件触发异常 · ${trigger.name}`,
          summary: errText.slice(0, 500),
          forwardToFeishu: trigger.forwardToFeishu && bot.forwardToFeishu,
          timestamp: finishedAt
        })
        this.callbacks.onStateChanged()
        return { status: 'error', summary: errText }
      }

      if (useGate) {
        const evalRes = this.parseValueGate(res.finalText)
        if (!evalRes || !evalRes.worthNotifying || evalRes.score < minScore) {
          const skipReason = evalRes
            ? `价值评分 ${evalRes.score}/${minScore}，静默跳过`
            : '事件未达上报阈值，静默跳过'
          this.callbacks.updateTriggerInternal(trigger.id, (t) => ({
            ...t,
            lastTriggeredAt: finishedAt,
            lastStatus: 'skipped',
            lastSummary: skipReason,
            triggerCount: (t.triggerCount ?? 0) + 1
          }))
          this.callbacks.onStateChanged()
          return { status: 'skipped', summary: skipReason }
        }

        const helperCard: BotTimelineMessage = {
          id: `hc-${res.helper.id}`,
          chatId,
          kind: 'helper_card',
          helper: {
            ...res.helper,
            resultSummary: `事件评分 ${evalRes.score}/10 · ${evalRes.summary}`
          },
          createdAt: finishedAt - 1
        }
        this.storage.appendChatMessage(chatId, helperCard)
        ctx.emit('chat_message', { chatId, message: helperCard })

        const content = evalRes.message || evalRes.summary
        const botMsg: BotTimelineMessage = {
          id: `evt-${finishedAt}-${randomUUID().slice(0, 6)}`,
          chatId,
          kind: 'bot',
          botId: bot.id,
          botName: bot.name,
          content,
          modelLabel: res.helper.modelLabel,
          thinkingLevel: res.helper.thinkingLevel,
          badge: 'event',
          createdAt: finishedAt,
          completedAt: finishedAt
        }
        this.storage.appendChatMessage(chatId, botMsg)
        ctx.emit('chat_message', { chatId, message: botMsg })

        this.callbacks.updateTriggerInternal(trigger.id, (t) => ({
          ...t,
          lastTriggeredAt: finishedAt,
          lastStatus: 'ok',
          lastSummary: `[${evalRes.score}/10] ${evalRes.title || fireCtx.eventSummary}`.slice(0, 140),
          triggerCount: (t.triggerCount ?? 0) + 1
        }))
        this.memory.appendJournal(
          bot.id,
          'event',
          `事件「${trigger.name}」上报：${evalRes.title || evalRes.summary}`
        )
        this.callbacks.onNotification({
          notificationId: `evt-${randomUUID().slice(0, 8)}`,
          botId: bot.id,
          botName: bot.name,
          chatId,
          chatType: isGroup ? 'group' : 'dm',
          chatTitle,
          kind: 'event',
          urgency: evalRes.urgency,
          title: evalRes.title || `事件触发 · ${trigger.name}`,
          summary: evalRes.summary || content.slice(0, 500),
          forwardToFeishu: trigger.forwardToFeishu && bot.forwardToFeishu,
          timestamp: finishedAt
        })

        if (trigger.reportToChief && !bot.isChief) {
          await this.runtime
            .deliverReportToChief(ctx, bot, {
              title: evalRes.title || `事件上报 · ${trigger.name}`,
              content,
              urgency: evalRes.urgency,
              wakeChief: true
            })
            .catch(() => {})
        }

        this.callbacks.onStateChanged()
        return { status: 'ok', summary: evalRes.title || evalRes.summary }
      }

      // Direct delivery (no value gate)
      const content = res.finalText || '（事件触发执行完成，无文本输出）'
      const botMsg: BotTimelineMessage = {
        id: `evt-${finishedAt}-${randomUUID().slice(0, 6)}`,
        chatId,
        kind: 'bot',
        botId: bot.id,
        botName: bot.name,
        content,
        modelLabel: res.helper.modelLabel,
        thinkingLevel: res.helper.thinkingLevel,
        badge: 'event',
        createdAt: finishedAt,
        completedAt: finishedAt
      }
      this.storage.appendChatMessage(chatId, botMsg)
      ctx.emit('chat_message', { chatId, message: botMsg })

      this.callbacks.updateTriggerInternal(trigger.id, (t) => ({
        ...t,
        lastTriggeredAt: finishedAt,
        lastStatus: 'ok',
        lastSummary: content.replace(/\s+/g, ' ').slice(0, 140),
        triggerCount: (t.triggerCount ?? 0) + 1
      }))
      this.memory.appendJournal(
        bot.id,
        'event',
        `事件「${trigger.name}」已响应：${content.replace(/\s+/g, ' ').slice(0, 140)}`
      )
      this.callbacks.onNotification({
        notificationId: `evt-${randomUUID().slice(0, 8)}`,
        botId: bot.id,
        botName: bot.name,
        chatId,
        chatType: isGroup ? 'group' : 'dm',
        chatTitle,
        kind: 'event',
        urgency: 'normal',
        title: `事件触发 · ${trigger.name}`,
        summary: content.slice(0, 550),
        forwardToFeishu: trigger.forwardToFeishu && bot.forwardToFeishu,
        timestamp: finishedAt
      })

      if (trigger.reportToChief && !bot.isChief) {
        await this.runtime
          .deliverReportToChief(ctx, bot, {
            title: `事件上报 · ${trigger.name}`,
            content,
            urgency: 'normal',
            wakeChief: true
          })
          .catch(() => {})
      }

      this.callbacks.onStateChanged()
      return { status: 'ok', summary: content.slice(0, 160) }
    } finally {
      this.runningIds.delete(triggerId)
    }
  }

  private parseValueGate(raw: string): ValueGateEval | null {
    const cleaned = raw.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim()
    const start = cleaned.indexOf('{')
    const end = cleaned.lastIndexOf('}')
    if (start === -1 || end <= start) return null
    try {
      const obj = JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>
      const score = Number(obj.score ?? 0)
      const urgencyRaw = String(obj.urgency ?? 'normal')
      const urgency: 'low' | 'normal' | 'high' =
        urgencyRaw === 'low' || urgencyRaw === 'high' ? urgencyRaw : 'normal'
      return {
        worthNotifying: Boolean(obj.worthNotifying),
        score: Number.isFinite(score) ? score : 0,
        urgency,
        title: String(obj.title ?? '').trim(),
        summary: String(obj.summary ?? '').trim(),
        message: String(obj.message ?? '').trim()
      }
    } catch {
      return null
    }
  }
}
