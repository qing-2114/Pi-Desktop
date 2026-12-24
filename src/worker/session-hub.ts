import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, parse, resolve } from 'node:path'
import { SessionManager } from '@earendil-works/pi-coding-agent'
import type {
  AppSettings,
  Attachment,
  ChatMessage,
  SessionDetail,
  SessionStatus,
  SessionSummary,
  SessionUsage,
  SystemNoticeMessage,
  ThinkingLevel,
  UIRequest,
  UIRequestPayload,
  UIResponse,
  UserMessage,
  Workspace
} from '../shared/models'
import type {
  AppEvent,
  AppEventPayload,
  ChangelogResult,
  CreateSessionRequest,
  DesktopNotificationPayload,
  EditUserMessageRequest,
  ExportSessionResult,
  ForkCandidateMessage,
  ForkSessionResult,
  GlobalInstructionsData,
  NavigateTreeRequest,
  NavigateTreeResult,
  PiDynamicSlashCommand,
  ReloadResourcesResult,
  SendPromptRequest,
  SessionStatsSnapshot,
  SessionTreeSnapshot
} from '../shared/protocol'
import {
  loadPersistedSessionSnapshot,
  PiModelRuntimeAdapter,
  PiSessionHandle,
  readPiChangelog
} from './adapters/pi-adapter'
import {
  BackgroundTaskManager,
  buildBackgroundCallbackPayload,
  type BackgroundTaskSnapshot
} from './background-task-manager'
import { resolveSessionSkillPaths, type IsolatedAppPaths } from './paths'
import type {
  CreateSubagentSessionRequest,
  RunSessionPromptResult
} from '../shared/plugin-types'
import type { WorkerPluginHost } from './plugin-host'
import type { ProviderService } from './provider-service'
import type { PersistedSessionMeta, WorkerStateStore } from './state-store'
import { isScheduledTaskSession } from './scheduled-session-registry'

interface ActiveSessionRuntime {
  handle: PiSessionHandle
  status: SessionStatus
  statusText?: string
  pendingUIRequest: UIRequest | null
  lastUsage: SessionUsage
}

interface PendingUIRecord {
  sessionId: string
  request: UIRequest
  resolve: (response: UIResponse) => void
  cleanup: () => void
}

interface EphemeralSessionMeta extends PersistedSessionMeta {
  ephemeral: true
  ephemeralKind: 'side' | 'subagent' | 'bot'
  parentSessionId?: string
  syncedParentMsgCount: number
  subagentRole?: string
  subagentTools?: string[]
  subagentExcludeTools?: string[]
  subagentSystemPrompt?: string
  customSystemPrompt?: string
}

export class SessionHub {
  private seq = 0
  private activeSessions = new Map<string, ActiveSessionRuntime>()
  private ephemeralMetas = new Map<string, EphemeralSessionMeta>()
  private pendingUI = new Map<string, PendingUIRecord>()
  private customSystemPrompts = new Map<string, string>()
  private sessionToolFilters = new Map<string, { tools?: string[]; excludeTools?: string[] }>()
  private backgroundTasks: BackgroundTaskManager
  private pendingBgCallbacks = new Map<string, BackgroundTaskSnapshot[]>()
  private bgCallbackTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private bgDeliveryChains = new Map<string, Promise<void>>()

  constructor(
    private readonly paths: IsolatedAppPaths,
    private readonly stateStore: WorkerStateStore,
    private readonly modelRuntime: PiModelRuntimeAdapter,
    private readonly providerService: ProviderService,
    private readonly pluginHost: WorkerPluginHost,
    private readonly emitEvent: (event: AppEvent) => void
  ) {
    this.backgroundTasks = new BackgroundTaskManager({
      validateTool: (sessionId, toolName, args) => {
        const runtime = this.activeSessions.get(sessionId)
        if (!runtime) {
          return { ok: false, error: `会话 "${sessionId}" 尚未初始化运行时。` }
        }
        return runtime.handle.validateToolForDirectExecution(toolName, args)
      },
      getCallableToolNames: (sessionId) =>
        this.activeSessions.get(sessionId)?.handle.getCallableToolNames() ?? [],
      executeToolDirect: async (sessionId, toolName, args, opts) => {
        const runtime = this.activeSessions.get(sessionId)
        if (!runtime) {
          return {
            text: `会话 "${sessionId}" 运行时已关闭，无法执行工具 "${toolName}"。`,
            isError: true
          }
        }
        return runtime.handle.executeToolDirect(toolName, args, opts)
      },
      onTasksChanged: (sessionId, tasks) => {
        this.emit({
          type: 'session.backgroundTasks',
          sessionId,
          tasks
        })
      },
      onTaskSettled: (sessionId, task) => {
        this.enqueueBackgroundTaskCallback(sessionId, task)
      }
    })
  }

  emit(payload: AppEventPayload): void {
    const fullEvent: AppEvent = {
      ...payload,
      seq: ++this.seq,
      timestamp: Date.now()
    }
    this.emitEvent(fullEvent)
    this.pluginHost.dispatchEvent(fullEvent)
  }

  // ============================================================================
  // Settings & Workspaces
  // ============================================================================

  getSettings(): AppSettings {
    return this.stateStore.getSettings()
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    const updated = this.stateStore.updateSettings(patch)
    this.emit({
      type: 'settings.updated',
      settings: updated
    })
    return updated
  }

  listWorkspaces(): Workspace[] {
    return this.stateStore.listWorkspaces()
  }

  addWorkspace(path: string, name?: string): Workspace {
    const workspace = this.stateStore.addWorkspace(path, name)
    this.emit({
      type: 'workspace.added',
      workspace
    })
    return workspace
  }

  async removeWorkspace(workspaceId: string): Promise<void> {
    const wsMetas = this.stateStore.listSessionMetas(workspaceId)
    const removedIds = this.stateStore.removeWorkspace(workspaceId)
    const metaById = new Map(wsMetas.map((m) => [m.id, m]))

    for (const sid of removedIds) {
      const activeFile = this.activeSessions.get(sid)?.handle.sessionFile
      await this.disposeSessionRuntime(sid)
      this.cleanupSessionFilesOnDisk(sid, workspaceId, [
        metaById.get(sid)?.sessionFile,
        activeFile
      ])
    }

    // Remove the workspace's isolated sessions subdirectory completely
    const wsSessionDir = join(this.paths.sessionsDir, workspaceId || '_standalone')
    if (existsSync(wsSessionDir)) {
      try {
        rmSync(wsSessionDir, { recursive: true, force: true })
      } catch {
        // ignore directory cleanup errors
      }
    }

    this.emit({
      type: 'workspace.removed',
      workspaceId
    })
  }

  reorderWorkspaces(workspaceIds: string[]): Workspace[] {
    return this.stateStore.reorderWorkspaces(workspaceIds)
  }

  getSessionCwd(sessionId: string): string | undefined {
    return this.getSessionMetaAny(sessionId)?.cwd
  }

  /** Whether a persisted (non-ephemeral) session still exists, is not archived, and (optionally) belongs to workspaceId */
  hasSession(sessionId: string, workspaceId?: string): boolean {
    if (this.ephemeralMetas.has(sessionId)) return false
    const meta = this.stateStore.getSessionMeta(sessionId)
    if (!meta || meta.archived) return false
    if (workspaceId && meta.workspaceId !== workspaceId) return false
    return true
  }

  /** Whether the session runtime is currently busy (streaming / waiting / compacting) */
  isSessionBusy(sessionId: string): boolean {
    const active = this.activeSessions.get(sessionId)
    return Boolean(active && active.status !== 'idle')
  }

  getAgentDir(): string {
    return this.paths.agentDir
  }

  async disposeIdleSessions(): Promise<void> {
    const idleIds: string[] = []
    for (const [sid, runtime] of this.activeSessions.entries()) {
      if (
        runtime.status === 'idle' &&
        !this.ephemeralMetas.has(sid) &&
        !this.backgroundTasks.hasRunningTasks(sid)
      ) {
        idleIds.push(sid)
      }
    }
    for (const sid of idleIds) {
      await this.disposeSessionRuntime(sid)
    }
  }

  // ============================================================================
  // Global Instructions (AGENTS.md)
  // ============================================================================

  getGlobalInstructions(): GlobalInstructionsData {
    const filePath = this.paths.agentsMdPath
    if (!existsSync(filePath)) {
      return {
        path: filePath,
        content: '',
        exists: false
      }
    }
    try {
      const content = readFileSync(filePath, 'utf-8')
      const stat = statSync(filePath)
      return {
        path: filePath,
        content,
        exists: true,
        updatedAt: stat.mtimeMs
      }
    } catch {
      return {
        path: filePath,
        content: '',
        exists: false
      }
    }
  }

  async saveGlobalInstructions(content: string): Promise<GlobalInstructionsData> {
    const filePath = this.paths.agentsMdPath
    mkdirSync(dirname(filePath), { recursive: true })
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmpPath, content, 'utf-8')
    renameSync(tmpPath, filePath)

    // Dispose idle active runtimes so their next turn reloads the updated AGENTS.md immediately
    const idleSessionIds: string[] = []
    for (const [sid, runtime] of this.activeSessions.entries()) {
      if (runtime.status === 'idle' && !this.backgroundTasks.hasRunningTasks(sid)) {
        idleSessionIds.push(sid)
      }
    }
    for (const sid of idleSessionIds) {
      await this.disposeSessionRuntime(sid)
    }

    return this.getGlobalInstructions()
  }

  // ============================================================================
  // Session CRUD
  // ============================================================================

  listSessions(workspaceId?: string): SessionSummary[] {
    const metas = this.stateStore
      .listSessionMetas(workspaceId)
      .filter((m) => m.source !== 'pi-bot')
    if (workspaceId === undefined) {
      const emptyMetas = metas
        .filter(
          (m) =>
            (m.source ?? 'desktop') === 'desktop' &&
            !isScheduledTaskSession(m.id) &&
            this.isUntouchedEmptyMeta(m)
        )
        .sort((a, b) => b.updatedAt - a.updatedAt)
      if (emptyMetas.length > 1) {
        const staleIds = new Set(emptyMetas.slice(1).map((m) => m.id))
        for (const sid of staleIds) {
          void this.deleteSession(sid)
        }
        return metas
          .filter((m) => !staleIds.has(m.id))
          .map((meta) => this.metaToSummary(meta))
      }
    }
    return metas.map((meta) => this.metaToSummary(meta))
  }

  private isUntouchedEmptyMeta(meta: PersistedSessionMeta): boolean {
    if (meta.archived) return false
    const active = this.activeSessions.get(meta.id)
    if (active && active.status !== 'idle') return false
    return this.metaToSummary(meta).messageCount === 0
  }

  async createSession(req: CreateSessionRequest): Promise<SessionDetail> {
    if (req.ephemeral) {
      return this.createEphemeralSession(req)
    }

    // Only keep the latest untouched empty session per source (desktop vs feishu); skip cleanup for pi-bot
    const targetSource = req.source ?? 'desktop'
    if (targetSource !== 'pi-bot' && !req.skipEmptyCleanup) {
      const staleEmptyMetas = this.stateStore
        .listSessionMetas()
        .filter(
          (m) =>
            (m.source ?? 'desktop') === targetSource &&
            !isScheduledTaskSession(m.id) &&
            this.isUntouchedEmptyMeta(m)
        )
      for (const stale of staleEmptyMetas) {
        await this.deleteSession(stale.id)
      }
    }

    const ws = req.workspaceId
      ? this.stateStore.getWorkspace(req.workspaceId)
      : undefined
    const resolvedWsId = ws ? ws.id : ''
    const resolvedCwd = this.resolveCwd(req.cwd ?? ws?.path)

    const availableModels = this.providerService.listModels()
    let selectedModel: PersistedSessionMeta['model'] | undefined

    if (req.model) {
      const providerId = this.providerService.resolveProviderId(req.model.provider)
      const display = this.providerService.resolveModelDisplay(providerId, req.model.id)
      selectedModel = {
        provider: display.provider,
        providerId,
        id: display.id,
        name: display.name
      }
    } else {
      const configuredDefault = this.stateStore.getSettings().defaultModel
      const matchedDefault = configuredDefault
        ? availableModels.find(
            (m) =>
              m.id === configuredDefault.id &&
              (m.providerId === configuredDefault.provider ||
                m.provider === configuredDefault.provider)
          )
        : undefined
      const defaultModel =
        matchedDefault ??
        availableModels.find((m) => m.isDefault) ??
        availableModels[0]
      if (defaultModel) {
        selectedModel = {
          provider: defaultModel.provider,
          providerId: defaultModel.providerId,
          id: defaultModel.id,
          name: defaultModel.name
        }
      }
    }

    const now = Date.now()
    const idPrefix = req.source === 'pi-bot' ? 'pibot-' : ''
    let id = `${idPrefix}${randomUUID()}`
    while (this.stateStore.getSessionMeta(id)) {
      id = `${idPrefix}${randomUUID()}`
    }
    const thinkingLevel =
      req.thinkingLevel ?? this.stateStore.getSettings().defaultThinkingLevel

    const meta: PersistedSessionMeta = {
      id,
      workspaceId: req.source === 'pi-bot' ? '_pi-bot' : resolvedWsId,
      cwd: resolvedCwd,
      title: req.title?.trim() || (req.source === 'pi-bot' ? 'Bot 会话' : '新会话'),
      source: req.source,
      model: selectedModel,
      thinkingLevel,
      createdAt: now,
      updatedAt: now
    }
    if (req.customSystemPrompt?.trim()) {
      this.customSystemPrompts.set(id, req.customSystemPrompt.trim())
    }
    if (req.tools || req.excludeTools) {
      this.sessionToolFilters.set(id, {
        tools: req.tools,
        excludeTools: req.excludeTools
      })
    }
    this.stateStore.upsertSessionMeta(meta)

    const detail = this.buildSessionDetail(meta)
    if (req.source === 'feishu' || req.notifyCreated) {
      this.emit({
        type: 'session.created',
        session: detail
      })
    }
    return detail
  }

  setSessionSystemPrompt(sessionId: string, systemPrompt: string): void {
    const trimmed = systemPrompt.trim()
    if (trimmed) {
      this.customSystemPrompts.set(sessionId, trimmed)
    } else {
      this.customSystemPrompts.delete(sessionId)
    }
  }

  async getSession(sessionId: string): Promise<SessionDetail> {
    const meta = this.getSessionMetaAny(sessionId)
    if (!meta) {
      throw new Error(`未找到会话：${sessionId}`)
    }
    return this.buildSessionDetail(meta)
  }

  async createSubagentSession(req: CreateSubagentSessionRequest): Promise<SessionDetail> {
    const parentMeta = this.getSessionMetaAny(req.parentSessionId)
    const resolvedCwd = this.resolveCwd(req.cwd ?? parentMeta?.cwd)

    const availableModels = this.providerService.listModels()
    let selectedModel: PersistedSessionMeta['model'] | undefined

    if (req.model) {
      const providerId = this.providerService.resolveProviderId(req.model.provider)
      const display = this.providerService.resolveModelDisplay(providerId, req.model.id)
      selectedModel = {
        provider: display.provider,
        providerId,
        id: display.id,
        name: display.name
      }
    } else if (parentMeta?.model) {
      selectedModel = { ...parentMeta.model }
    } else {
      const configuredDefault = this.stateStore.getSettings().defaultModel
      const matchedDefault = configuredDefault
        ? availableModels.find(
            (m) =>
              m.id === configuredDefault.id &&
              (m.providerId === configuredDefault.provider ||
                m.provider === configuredDefault.provider)
          )
        : undefined
      const defaultModel =
        matchedDefault ??
        availableModels.find((m) => m.isDefault) ??
        availableModels[0]
      if (defaultModel) {
        selectedModel = {
          provider: defaultModel.provider,
          providerId: defaultModel.providerId,
          id: defaultModel.id,
          name: defaultModel.name
        }
      }
    }

    const now = Date.now()
    const id = req.id?.trim() || `subagent-${randomUUID()}`
    const thinkingLevel =
      req.thinkingLevel ??
      parentMeta?.thinkingLevel ??
      this.stateStore.getSettings().defaultThinkingLevel

    const meta: EphemeralSessionMeta = {
      id,
      workspaceId: parentMeta?.workspaceId ?? '',
      cwd: resolvedCwd,
      title: req.title.trim() || `[${req.roleName}] Subagent`,
      model: selectedModel,
      thinkingLevel,
      createdAt: now,
      updatedAt: now,
      ephemeral: true,
      ephemeralKind: 'subagent',
      parentSessionId: req.parentSessionId,
      syncedParentMsgCount: 0,
      subagentRole: req.roleName,
      subagentTools: req.tools,
      subagentExcludeTools: req.excludeTools,
      subagentSystemPrompt: req.systemPrompt
    }
    this.ephemeralMetas.set(id, meta)
    return this.buildSessionDetail(meta)
  }

  async runSessionPromptAndWait(
    sessionId: string,
    text: string,
    signal?: AbortSignal,
    attachments?: Attachment[]
  ): Promise<RunSessionPromptResult> {
    const meta = this.getSessionMetaAny(sessionId)
    if (!meta) {
      return {
        status: 'failed',
        finalText: '',
        errorMessage: `未找到子代理会话：${sessionId}`,
        turns: 0,
        toolCallCount: 0
      }
    }

    if (signal?.aborted) {
      return {
        status: 'aborted',
        finalText: '',
        errorMessage: 'Subagent was aborted before starting',
        turns: 0,
        toolCallCount: 0
      }
    }

    const ephemeral = this.ephemeralMetas.get(sessionId)
    const resolvedModel = this.resolveTargetModel(meta, Boolean(ephemeral))
    if (!resolvedModel) {
      const errMsg = '尚未配置可用模型，请先在「设置 → 模型供应商」中添加供应商和模型。'
      this.emit({
        type: 'session.error',
        sessionId,
        message: errMsg,
        code: 'NO_MODEL'
      })
      return {
        status: 'failed',
        finalText: '',
        errorMessage: errMsg,
        turns: 0,
        toolCallCount: 0
      }
    }

    const runtime = await this.ensureSessionRuntime(sessionId)

    const current = runtime.handle.currentModel
    if (
      !current ||
      current.id !== resolvedModel.modelId ||
      this.providerService.resolveProviderId(current.provider) !== resolvedModel.providerId
    ) {
      await runtime.handle.setModel(
        this.modelRuntime,
        resolvedModel.providerId,
        resolvedModel.modelId
      )
    }

    const userMsg: UserMessage = {
      id: `msg-u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      role: 'user',
      content: text,
      attachments: attachments?.length ? attachments : undefined,
      createdAt: Date.now(),
      deliveryMode: 'normal'
    }
    this.emit({
      type: 'message.user',
      sessionId,
      message: userMsg
    })

    let abortedBySignal = false
    const onAbort = () => {
      abortedBySignal = true
      void this.abort(sessionId).catch(() => {})
    }
    if (signal) {
      if (signal.aborted) {
        onAbort()
      } else {
        signal.addEventListener('abort', onAbort, { once: true })
      }
    }

    let caughtError: string | undefined
    try {
      await runtime.handle.prompt(text, attachments)
    } catch (err) {
      caughtError = err instanceof Error ? err.message : String(err)
      this.emit({
        type: 'session.error',
        sessionId,
        message: caughtError
      })
      runtime.status = 'idle'
      runtime.statusText = 'Ready'
      this.emit({
        type: 'session.status',
        sessionId,
        status: 'idle',
        statusText: 'Ready',
        error: caughtError
      })
    } finally {
      signal?.removeEventListener('abort', onAbort)
      if (!runtime.handle.isStreaming && runtime.status === 'streaming') {
        runtime.status = 'idle'
        runtime.statusText = 'Ready'
        this.emit({
          type: 'session.status',
          sessionId,
          status: 'idle',
          statusText: 'Ready'
        })
      }
    }

    const messages = runtime.handle.getHistoryMessages()
    const stats = runtime.handle.getStats(meta.cwd)
    const usage = runtime.handle.getUsage()
    let finalText = ''
    let blockError: string | undefined
    const toolCalls: NonNullable<RunSessionPromptResult['toolCalls']> = []
    for (const m of messages) {
      if (m.role !== 'assistant') continue
      for (const blk of m.blocks) {
        if (blk.type === 'tool_call') {
          toolCalls.push({
            toolName: blk.toolName,
            args: blk.args,
            status: blk.status,
            resultText: blk.resultText ?? blk.partialOutput,
            startedAt: blk.startedAt,
            endedAt: blk.endedAt
          })
        }
      }
    }
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]
      if (m.role !== 'assistant') continue
      const texts: string[] = []
      for (const blk of m.blocks) {
        if (blk.type === 'text' && blk.content.trim()) {
          texts.push(blk.content.trim())
        } else if (blk.type === 'error' && !blockError) {
          blockError = blk.message
        }
      }
      if (texts.length > 0) {
        finalText = texts.join('\n\n')
        break
      }
    }

    const lastRun = runtime.handle.lastRunStatus
    const isAborted = abortedBySignal || lastRun.wasAborted
    const errorMessage = caughtError ?? (lastRun.hadError ? blockError : undefined)
    const status: RunSessionPromptResult['status'] = isAborted
      ? 'aborted'
      : errorMessage
        ? 'failed'
        : 'completed'

    return {
      status,
      finalText,
      errorMessage:
        status === 'aborted' ? (errorMessage ?? 'Subagent was aborted') : errorMessage,
      turns: stats.assistantMessages,
      toolCallCount: stats.toolCalls,
      model: runtime.handle.currentModel,
      usage,
      toolCalls
    }
  }

  async disposeSession(sessionId: string): Promise<void> {
    await this.disposeSessionRuntime(sessionId)
  }

  async getSessionUsage(sessionId: string): Promise<SessionUsage | null> {
    const active = this.activeSessions.get(sessionId)
    if (!active) return null
    return active.handle.getUsage()
  }

  notifyDesktop(payload: DesktopNotificationPayload): void {
    this.emit({
      type: 'desktop.notify',
      payload
    })
  }

  async deleteSession(sessionId: string): Promise<void> {
    this.customSystemPrompts.delete(sessionId)
    this.sessionToolFilters.delete(sessionId)
    if (this.ephemeralMetas.has(sessionId)) {
      await this.disposeSessionRuntime(sessionId)
      this.ephemeralMetas.delete(sessionId)
      return
    }
    // Also dispose any ephemeral child sessions (side / subagent) belonging to this parent
    for (const [childId, childMeta] of Array.from(this.ephemeralMetas.entries())) {
      if (childMeta.parentSessionId === sessionId) {
        await this.disposeSessionRuntime(childId)
        this.ephemeralMetas.delete(childId)
      }
    }
    const activeFile = this.activeSessions.get(sessionId)?.handle.sessionFile
    await this.disposeSessionRuntime(sessionId)
    const meta = this.stateStore.deleteSessionMeta(sessionId)
    this.cleanupSessionFilesOnDisk(sessionId, meta?.workspaceId, [
      meta?.sessionFile,
      activeFile
    ])
    this.emit({
      type: 'session.deleted',
      sessionId
    })
  }

  private cleanupSessionFilesOnDisk(
    sessionId: string,
    workspaceId: string | undefined,
    knownPaths: Array<string | undefined>
  ): void {
    const dirsToCheck = new Set<string>()

    // 1. Delete any explicitly recorded session file paths
    for (const filePath of knownPaths) {
      if (!filePath) continue
      dirsToCheck.add(dirname(filePath))
      if (existsSync(filePath)) {
        try {
          unlinkSync(filePath)
        } catch {
          // ignore file deletion errors
        }
      }
    }

    // 2. Scan workspace session dir (or all session subdirs) for matching *_${sessionId}.jsonl files
    const targetDirs: string[] = []
    if (workspaceId !== undefined) {
      const wsDir = join(this.paths.sessionsDir, workspaceId || '_standalone')
      if (existsSync(wsDir)) targetDirs.push(wsDir)
    } else if (existsSync(this.paths.sessionsDir)) {
      try {
        for (const entry of readdirSync(this.paths.sessionsDir, { withFileTypes: true })) {
          if (entry.isDirectory()) {
            targetDirs.push(join(this.paths.sessionsDir, entry.name))
          }
        }
      } catch {
        // ignore scan errors
      }
    }

    const suffix = `_${sessionId}.jsonl`
    const exact = `${sessionId}.jsonl`
    for (const dir of targetDirs) {
      dirsToCheck.add(dir)
      try {
        for (const name of readdirSync(dir)) {
          if (name === exact || name.endsWith(suffix)) {
            try {
              unlinkSync(join(dir, name))
            } catch {
              // ignore unlink error
            }
          }
        }
      } catch {
        // ignore readdir error
      }
    }

    // 3. Remove empty workspace session subdirectories so deleted sessions leave zero footprint
    const rootNormalized = this.paths.sessionsDir.replace(/\\/g, '/').toLowerCase()
    for (const dir of dirsToCheck) {
      const dirNormalized = dir.replace(/\\/g, '/').toLowerCase()
      if (dirNormalized === rootNormalized || !dirNormalized.startsWith(`${rootNormalized}/`)) {
        continue
      }
      try {
        if (existsSync(dir) && readdirSync(dir).length === 0) {
          rmdirSync(dir)
        }
      } catch {
        // ignore rmdir error
      }
    }
  }

  async renameSession(sessionId: string, title: string): Promise<void> {
    const meta = this.stateStore.getSessionMeta(sessionId)
    if (!meta) return
    const clean = title.trim() || meta.title
    meta.title = clean
    meta.updatedAt = Date.now()
    this.stateStore.upsertSessionMeta(meta)

    const active = this.activeSessions.get(sessionId)
    active?.handle.rename(clean)
    this.emit({
      type: 'session.title',
      sessionId,
      title: clean
    })
  }

  async setSessionArchived(sessionId: string, archived: boolean): Promise<void> {
    const meta = this.stateStore.getSessionMeta(sessionId)
    if (!meta) return
    if (archived) {
      await this.disposeSessionRuntime(sessionId)
    }
    meta.archived = archived
    meta.archivedAt = archived ? Date.now() : undefined
    this.stateStore.upsertSessionMeta(meta)
    this.emit({
      type: 'session.archived',
      sessionId,
      archived,
      archivedAt: meta.archivedAt
    })
  }

  async clearSession(sessionId: string): Promise<SessionDetail> {
    const ephemeral = this.ephemeralMetas.get(sessionId)
    if (ephemeral) {
      await this.disposeSessionRuntime(sessionId)
      ephemeral.syncedParentMsgCount = 0
      ephemeral.updatedAt = Date.now()
      return this.buildSessionDetail(ephemeral)
    }

    const meta = this.stateStore.getSessionMeta(sessionId)
    if (!meta) {
      throw new Error(`未找到会话：${sessionId}`)
    }
    await this.disposeSessionRuntime(sessionId)
    if (meta.sessionFile && existsSync(meta.sessionFile)) {
      try {
        unlinkSync(meta.sessionFile)
      } catch {
        // ignore
      }
    }
    meta.sessionFile = undefined
    meta.title = '新会话'
    meta.updatedAt = Date.now()
    this.stateStore.upsertSessionMeta(meta)
    return this.buildSessionDetail(meta)
  }

  // ============================================================================
  // Prompt / Steer / Follow-up / Abort / Model / Thinking / Compact
  // ============================================================================

  async prompt(req: SendPromptRequest): Promise<void> {
    const meta = this.getSessionMetaAny(req.sessionId)
    if (!meta) {
      throw new Error(`未找到会话：${req.sessionId}`)
    }
    const ephemeral = this.ephemeralMetas.get(req.sessionId)

    // Ensure session has a usable configured model
    const resolvedModel = this.resolveTargetModel(meta, Boolean(ephemeral))
    if (!resolvedModel) {
      const errMsg = '尚未配置可用模型，请先在「设置 → 模型供应商」中添加供应商和模型。'
      this.emit({
        type: 'session.error',
        sessionId: req.sessionId,
        message: errMsg,
        code: 'NO_MODEL'
      })
      this.emit({
        type: 'ui.notify',
        sessionId: req.sessionId,
        level: 'warning',
        title: '未配置模型',
        message: errMsg
      })
      throw new Error(errMsg)
    }

    const runtime = await this.ensureSessionRuntime(req.sessionId)

    // Sync selected model onto live session if needed
    const current = runtime.handle.currentModel
    if (
      !current ||
      current.id !== resolvedModel.modelId ||
      this.providerService.resolveProviderId(current.provider) !==
        resolvedModel.providerId
    ) {
      await runtime.handle.setModel(
        this.modelRuntime,
        resolvedModel.providerId,
        resolvedModel.modelId
      )
    }

    // Emit user message immediately (clean text without hidden context preamble)
    const userMsg: UserMessage = {
      id: `msg-u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      role: 'user',
      content: req.text,
      attachments: req.attachments?.length ? req.attachments : undefined,
      createdAt: Date.now(),
      deliveryMode: 'normal'
    }
    this.emit({
      type: 'message.user',
      sessionId: req.sessionId,
      message: userMsg
    })

    // Auto-title on first prompt (persisted sessions only)
    if (!ephemeral && meta.title === '新会话' && req.text.trim()) {
      const clean = req.text.replace(/\s+/g, ' ').trim()
      const nextTitle = clean.length > 24 ? `${clean.slice(0, 24)}…` : clean
      meta.title = nextTitle
      meta.updatedAt = Date.now()
      this.stateStore.upsertSessionMeta(meta)
      runtime.handle.rename(nextTitle)
      this.emit({
        type: 'session.title',
        sessionId: req.sessionId,
        title: nextTitle
      })
    }

    // If this is an ephemeral side inquiry and the main session received new turns since last sync,
    // prepend incremental updates so the side agent stays 100% aware of the latest main conversation.
    let promptPayload = req.contextPreamble?.trim()
      ? `<feishu_context_preamble>\n${req.contextPreamble.trim()}\n</feishu_context_preamble>\n\n${req.text}`
      : req.text
    if (ephemeral?.ephemeralKind === 'side' && ephemeral.parentSessionId) {
      const parentSnap = this.getParentSessionSnapshot(ephemeral.parentSessionId)
      if (parentSnap && parentSnap.messages.length > ephemeral.syncedParentMsgCount) {
        const deltaTranscript = this.formatMessagesForSideContext(
          parentSnap.messages,
          ephemeral.syncedParentMsgCount
        )
        ephemeral.syncedParentMsgCount = parentSnap.messages.length
        if (deltaTranscript) {
          promptPayload = `<main_session_updates>\n以下是主会话「${parentSnap.title}」最新新增的对话内容：\n${deltaTranscript}\n</main_session_updates>\n\n用户侧边提问：\n${req.text}`
        }
      }
    }

    // Launch prompt execution asynchronously so IPC returns promptly and streaming flows via events
    void runtime.handle
      .prompt(promptPayload, req.attachments)
      .then(() => {
        if (!ephemeral) {
          this.syncSessionFileMeta(req.sessionId, runtime.handle)
        }
      })
      .catch((err) => {
        const message = err instanceof Error ? err.message : String(err)
        this.emit({
          type: 'session.error',
          sessionId: req.sessionId,
          message
        })
        this.emit({
          type: 'ui.notify',
          sessionId: req.sessionId,
          level: 'error',
          title: '请求执行失败',
          message
        })
        runtime.status = 'idle'
        runtime.statusText = 'Ready'
        this.emit({
          type: 'session.status',
          sessionId: req.sessionId,
          status: 'idle',
          statusText: 'Ready',
          error: message
        })
      })
      .finally(() => {
        if (!runtime.handle.isStreaming && runtime.status === 'streaming') {
          runtime.status = 'idle'
          runtime.statusText = 'Ready'
          this.emit({
            type: 'session.status',
            sessionId: req.sessionId,
            status: 'idle',
            statusText: 'Ready'
          })
        }
      })
  }

  async editUserMessage(req: EditUserMessageRequest): Promise<void> {
    const meta = this.getSessionMetaAny(req.sessionId)
    if (!meta) {
      throw new Error(`未找到会话：${req.sessionId}`)
    }
    const cleanText = req.text.trim()
    const hasAttachments = Boolean(req.attachments && req.attachments.length > 0)
    if (!cleanText && !hasAttachments) {
      throw new Error('消息内容不能为空。')
    }

    const ephemeral = this.ephemeralMetas.get(req.sessionId)
    const resolvedModel = this.resolveTargetModel(meta, Boolean(ephemeral))
    if (!resolvedModel) {
      const errMsg = '尚未配置可用模型，请先在「设置 → 模型供应商」中添加供应商和模型。'
      this.emit({
        type: 'ui.notify',
        sessionId: req.sessionId,
        level: 'warning',
        title: '未配置模型',
        message: errMsg
      })
      throw new Error(errMsg)
    }

    const runtime = await this.ensureSessionRuntime(req.sessionId)

    // Cancel any pending UI dialog and stop any active generation/compaction before rewinding
    this.cancelPendingUIForSession(req.sessionId, 'aborted')
    if (runtime.handle.isStreaming || runtime.status !== 'idle') {
      await runtime.handle.abort()
      runtime.status = 'idle'
      runtime.statusText = 'Ready'
    }
    runtime.handle.clearQueue()

    // Locate the edited user message on the active branch and rewind strictly before it
    const target = runtime.handle.findUserMessageEntry({
      entryId: req.entryId,
      messageId: req.messageId,
      userMessageIndex: req.userMessageIndex
    })

    if (target) {
      const navResult = await runtime.handle.navigateTree(target.entry.id, {
        summarize: false
      })
      if (navResult.cancelled || navResult.aborted) {
        throw new Error('回溯会话节点被取消。')
      }

      // If editing the very first user message and the session title was auto-generated, update it
      if (!ephemeral && target.index === 0 && cleanText) {
        const oldClean = target.text.replace(/\s+/g, ' ').trim()
        const oldAuto24 = oldClean.length > 24 ? `${oldClean.slice(0, 24)}…` : oldClean
        const oldAuto22 = oldClean.length > 22 ? `${oldClean.slice(0, 22)}…` : oldClean
        if (
          meta.title === '新会话' ||
          meta.title === oldAuto24 ||
          meta.title === oldAuto22
        ) {
          const singleLine = cleanText.replace(/\s+/g, ' ').trim()
          const nextTitle =
            singleLine.length > 24 ? `${singleLine.slice(0, 24)}…` : singleLine
          meta.title = nextTitle
          runtime.handle.rename(nextTitle)
        }
      }
    }

    runtime.lastUsage = runtime.handle.getUsage()
    if (!ephemeral) {
      this.syncSessionFileMeta(req.sessionId, runtime.handle)
    }

    const truncatedDetail = this.buildSessionDetail(meta)

    // Keep any ephemeral side sessions attached to this parent aligned with the truncated branch
    for (const childMeta of this.ephemeralMetas.values()) {
      if (childMeta.parentSessionId === req.sessionId) {
        childMeta.syncedParentMsgCount = Math.min(
          childMeta.syncedParentMsgCount,
          truncatedDetail.messages.length
        )
      }
    }

    // Emit an atomic snapshot BEFORE prompt() so renderer discards all invalidated messages first
    this.emit({
      type: 'session.snapshot',
      sessionId: req.sessionId,
      session: truncatedDetail
    })

    // Re-send the edited prompt from the rewound branch point
    await this.prompt({
      sessionId: req.sessionId,
      text: cleanText || '请查看我发送的附件',
      attachments: req.attachments
    })
  }

  private splitFeishuPreamble(raw: string): {
    cleanText: string
    preamble?: string
  } {
    const match =
      /^<feishu_context_preamble>\s*([\s\S]*?)\s*<\/feishu_context_preamble>\s*/u.exec(
        raw
      )
    if (!match) return { cleanText: raw }
    return {
      cleanText: raw.slice(match[0].length),
      preamble: match[1].trim() || undefined
    }
  }

  async steer(
    sessionId: string,
    text: string,
    attachments?: Attachment[]
  ): Promise<void> {
    const runtime = await this.ensureSessionRuntime(sessionId)
    const { cleanText, preamble } = this.splitFeishuPreamble(text)
    if (!runtime.handle.isStreaming) {
      await this.prompt({
        sessionId,
        text: cleanText || text,
        attachments,
        contextPreamble: preamble
      })
      return
    }
    const queued = await runtime.handle.steer(text, attachments)
    if (queued) {
      // Guard against the turn settling right before steer() reached the agent queue
      if (!runtime.handle.isStreaming) {
        void runtime.handle.continueIfQueued().catch((err) => {
          console.error('[session-hub] continueIfQueued failed:', err)
        })
      }
      this.emit({
        type: 'ui.notify',
        sessionId,
        level: 'info',
        message: '已加入插话（Steer），当前步骤结束后立即生效'
      })
    }
  }

  async followUp(
    sessionId: string,
    text: string,
    attachments?: Attachment[]
  ): Promise<void> {
    const runtime = await this.ensureSessionRuntime(sessionId)
    if (!runtime.handle.isStreaming) {
      const { cleanText, preamble } = this.splitFeishuPreamble(text)
      await this.prompt({
        sessionId,
        text: cleanText || text,
        attachments,
        contextPreamble: preamble
      })
      return
    }
    const queued = await runtime.handle.followUp(text, attachments)
    if (queued) {
      // Guard against the turn settling right before followUp() reached the agent queue
      if (!runtime.handle.isStreaming) {
        void runtime.handle.continueIfQueued().catch((err) => {
          console.error('[session-hub] continueIfQueued failed:', err)
        })
      }
      this.emit({
        type: 'ui.notify',
        sessionId,
        level: 'info',
        message: '已加入排队，当前轮次结束后自动发送'
      })
    }
  }

  async removeQueuedMessage(sessionId: string, queueId: string): Promise<boolean> {
    const runtime = this.activeSessions.get(sessionId)
    if (!runtime) return false
    const removed = await runtime.handle.removeQueuedMessage(queueId)
    return Boolean(removed)
  }

  async steerQueuedMessage(sessionId: string, queueId: string): Promise<boolean> {
    const runtime = this.activeSessions.get(sessionId)
    if (!runtime) return false
    const existing = runtime.handle
      .getQueuedMessages()
      .find((item) => item.id === queueId)
    if (!existing) return false
    if (existing.mode === 'steer') return true
    const removed = await runtime.handle.removeQueuedMessage(queueId)
    if (!removed) return false
    await this.steer(sessionId, removed.content, removed.attachments)
    return true
  }

  cancelBackgroundTask(sessionId: string, taskId: string): boolean {
    return this.backgroundTasks.cancelTask(sessionId, taskId)
  }

  dismissBackgroundTask(sessionId: string, taskId: string): boolean {
    return this.backgroundTasks.dismissTask(sessionId, taskId)
  }

  clearCompletedBackgroundTasks(sessionId: string): number {
    return this.backgroundTasks.clearCompletedTasks(sessionId)
  }

  private clearPendingBgCallbacks(sessionId: string): void {
    const timer = this.bgCallbackTimers.get(sessionId)
    if (timer) {
      clearTimeout(timer)
      this.bgCallbackTimers.delete(sessionId)
    }
    this.pendingBgCallbacks.delete(sessionId)
  }

  private enqueueBackgroundTaskCallback(
    sessionId: string,
    task: BackgroundTaskSnapshot
  ): void {
    const meta = this.getSessionMetaAny(sessionId)
    if (!meta || meta.archived) return

    const summaryLabel =
      task.label && task.label !== task.toolName
        ? `${task.toolName} · ${task.label}`
        : task.toolName
    this.emit({
      type: 'ui.notify',
      sessionId,
      level: task.status === 'failed' ? 'warning' : 'info',
      title: task.status === 'failed' ? '后台工具执行失败' : '后台工具执行完成',
      message: `${summaryLabel} (${task.id})，正在自动回传会话`
    })

    const queue = this.pendingBgCallbacks.get(sessionId) ?? []
    queue.push(task)
    this.pendingBgCallbacks.set(sessionId, queue)

    if (!this.bgCallbackTimers.has(sessionId)) {
      const timer = setTimeout(() => {
        this.bgCallbackTimers.delete(sessionId)
        const batch = this.pendingBgCallbacks.get(sessionId)
        this.pendingBgCallbacks.delete(sessionId)
        if (!batch || batch.length === 0) return

        const prev = this.bgDeliveryChains.get(sessionId) ?? Promise.resolve()
        const next = prev
          .then(() => this.deliverBackgroundTaskCallbacks(sessionId, batch))
          .catch((err) => {
            console.error(
              `[session-hub] Failed to deliver background task callback for ${sessionId}:`,
              err
            )
          })
        this.bgDeliveryChains.set(sessionId, next)
      }, 200)
      this.bgCallbackTimers.set(sessionId, timer)
    }
  }

  private async deliverBackgroundTaskCallbacks(
    sessionId: string,
    tasks: BackgroundTaskSnapshot[]
  ): Promise<void> {
    const meta = this.getSessionMetaAny(sessionId)
    if (!meta || meta.archived) return
    const ephemeral = this.ephemeralMetas.get(sessionId)

    const resolvedModel = this.resolveTargetModel(meta, Boolean(ephemeral))
    if (!resolvedModel) return

    const runtime = await this.ensureSessionRuntime(sessionId)
    const { payload, displayText, attachments } = buildBackgroundCallbackPayload(tasks)
    const normalizedAttachments = attachments.length > 0 ? attachments : undefined

    if (runtime.handle.isStreaming) {
      await runtime.handle.steer(payload, normalizedAttachments, {
        deliveryMode: 'background_task',
        displayContent: displayText
      })
      // Guard against the turn settling right before steer() reached the agent queue
      if (!runtime.handle.isStreaming) {
        void runtime.handle.continueIfQueued().catch((err) => {
          console.error('[session-hub] continueIfQueued failed:', err)
        })
      }
      return
    }

    const callbackMsg: UserMessage = {
      id: `msg-u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      role: 'user',
      content: displayText,
      attachments: normalizedAttachments,
      createdAt: Date.now(),
      deliveryMode: 'background_task'
    }
    this.emit({
      type: 'message.user',
      sessionId,
      message: callbackMsg
    })

    const current = runtime.handle.currentModel
    if (
      !current ||
      current.id !== resolvedModel.modelId ||
      this.providerService.resolveProviderId(current.provider) !==
        resolvedModel.providerId
    ) {
      await runtime.handle.setModel(
        this.modelRuntime,
        resolvedModel.providerId,
        resolvedModel.modelId
      )
    }

    void runtime.handle
      .prompt(payload, normalizedAttachments)
      .then(() => {
        if (!ephemeral) {
          this.syncSessionFileMeta(sessionId, runtime.handle)
        }
      })
      .catch((err) => {
        const message = err instanceof Error ? err.message : String(err)
        this.emit({
          type: 'session.error',
          sessionId,
          message
        })
        runtime.status = 'idle'
        runtime.statusText = 'Ready'
        this.emit({
          type: 'session.status',
          sessionId,
          status: 'idle',
          statusText: 'Ready',
          error: message
        })
      })
      .finally(() => {
        if (!runtime.handle.isStreaming && runtime.status === 'streaming') {
          runtime.status = 'idle'
          runtime.statusText = 'Ready'
          this.emit({
            type: 'session.status',
            sessionId,
            status: 'idle',
            statusText: 'Ready'
          })
        }
      })
  }

  async abort(sessionId: string): Promise<void> {
    this.cancelPendingUIForSession(sessionId, 'aborted')
    const runtime = this.activeSessions.get(sessionId)
    if (runtime) {
      await runtime.handle.abort()
      runtime.status = 'idle'
      runtime.statusText = '已中止生成'
    }
    this.emit({
      type: 'session.status',
      sessionId,
      status: 'idle',
      statusText: '已中止生成'
    })
  }

  async setModel(sessionId: string, provider: string, modelId: string): Promise<void> {
    const meta = this.getSessionMetaAny(sessionId)
    if (!meta) {
      throw new Error(`未找到会话：${sessionId}`)
    }
    const providerId = this.providerService.resolveProviderId(provider)
    const display = this.providerService.resolveModelDisplay(providerId, modelId)

    meta.model = {
      provider: display.provider,
      providerId,
      id: display.id,
      name: display.name
    }
    meta.updatedAt = Date.now()
    if (!this.ephemeralMetas.has(sessionId)) {
      this.stateStore.upsertSessionMeta(meta)
    }

    const runtime = this.activeSessions.get(sessionId)
    if (runtime) {
      await runtime.handle.setModel(this.modelRuntime, providerId, modelId)
      const usage = runtime.handle.getUsage()
      runtime.lastUsage = usage
      this.emit({
        type: 'session.usage',
        sessionId,
        usage
      })
    }
    this.emit({
      type: 'session.config',
      sessionId,
      model: {
        provider: display.provider,
        id: display.id,
        name: display.name
      }
    })
  }

  async setThinking(sessionId: string, level: ThinkingLevel): Promise<void> {
    const meta = this.getSessionMetaAny(sessionId)
    if (!meta) return
    meta.thinkingLevel = level
    meta.updatedAt = Date.now()
    if (!this.ephemeralMetas.has(sessionId)) {
      this.stateStore.upsertSessionMeta(meta)
    }

    const runtime = this.activeSessions.get(sessionId)
    runtime?.handle.setThinkingLevel(level)
    this.emit({
      type: 'session.config',
      sessionId,
      thinkingLevel: level
    })
  }

  async compact(sessionId: string, customInstructions?: string): Promise<void> {
    const runtime = await this.ensureSessionRuntime(sessionId)
    await runtime.handle.compact(customInstructions)
    this.syncSessionFileMeta(sessionId, runtime.handle)
  }

  getChangelog(): ChangelogResult {
    return readPiChangelog()
  }

  async getSessionStats(sessionId: string): Promise<SessionStatsSnapshot> {
    const meta = this.getSessionMetaAny(sessionId)
    if (!meta) {
      throw new Error(`未找到会话：${sessionId}`)
    }
    const runtime = await this.ensureSessionRuntime(sessionId)
    return runtime.handle.getStats(meta.cwd)
  }

  async getForkMessages(sessionId: string): Promise<ForkCandidateMessage[]> {
    const runtime = await this.ensureSessionRuntime(sessionId)
    return runtime.handle.getUserMessagesForForking()
  }

  async forkSession(sessionId: string, entryId: string): Promise<ForkSessionResult> {
    const meta = this.stateStore.getSessionMeta(sessionId)
    if (!meta) {
      throw new Error(`未找到可分叉的持久化会话：${sessionId}`)
    }
    const runtime = await this.ensureSessionRuntime(sessionId)
    const selectedEntry = runtime.handle.getEntry(entryId)
    if (
      !selectedEntry ||
      selectedEntry.type !== 'message' ||
      (selectedEntry.message as unknown as Record<string, unknown>).role !== 'user'
    ) {
      throw new Error('所选节点不是有效的用户消息，无法分叉。')
    }

    const extractUserText = (content: unknown): string => {
      if (typeof content === 'string') return content
      if (!Array.isArray(content)) return ''
      return content
        .map((item) => {
          if (typeof item === 'string') return item
          if (item && typeof item === 'object') {
            const rec = item as Record<string, unknown>
            if (rec.type === 'text' && typeof rec.text === 'string') return rec.text
          }
          return ''
        })
        .filter(Boolean)
        .join('\n')
    }

    const selectedText = extractUserText(
      (selectedEntry.message as unknown as Record<string, unknown>).content
    )
    const targetLeafId = selectedEntry.parentId
    const sessionDir = this.getSessionDirForWorkspace(meta.workspaceId)
    const cwd = this.resolveCwd(meta.cwd)
    const currentSessionFile = runtime.handle.sessionFile ?? meta.sessionFile
    const now = Date.now()
    const baseTitle = meta.title.replace(/\s*\(Fork\)$/i, '').trim() || '新会话'
    const newTitle = `${baseTitle} (Fork)`

    let newId: string = randomUUID()
    let forkedSessionFile: string | undefined

    if (targetLeafId) {
      if (!currentSessionFile || !existsSync(currentSessionFile)) {
        throw new Error('当前会话尚未写入历史文件，无法从该节点分叉。')
      }
      const sm = SessionManager.open(currentSessionFile, sessionDir, cwd)
      const createdPath = sm.createBranchedSession(targetLeafId)
      if (!createdPath) {
        throw new Error('创建分叉会话文件失败。')
      }
      sm.appendSessionInfo(newTitle)
      forkedSessionFile = createdPath
      const branchedId = sm.getSessionId()
      if (branchedId && !this.stateStore.getSessionMeta(branchedId)) {
        newId = branchedId
      }
    }

    while (this.stateStore.getSessionMeta(newId)) {
      newId = randomUUID()
    }

    const newMeta: PersistedSessionMeta = {
      id: newId,
      workspaceId: meta.workspaceId,
      cwd: meta.cwd,
      title: newTitle,
      sessionFile: forkedSessionFile,
      model: meta.model ? { ...meta.model } : undefined,
      thinkingLevel: meta.thinkingLevel,
      createdAt: now,
      updatedAt: now
    }
    this.stateStore.upsertSessionMeta(newMeta)
    return {
      session: this.buildSessionDetail(newMeta),
      selectedText
    }
  }

  async cloneSession(sessionId: string): Promise<SessionDetail> {
    const meta = this.stateStore.getSessionMeta(sessionId)
    if (!meta) {
      throw new Error(`未找到可克隆的持久化会话：${sessionId}`)
    }
    const runtime = await this.ensureSessionRuntime(sessionId)
    const leafId = runtime.handle.getLeafId()
    const currentSessionFile = runtime.handle.sessionFile ?? meta.sessionFile
    if (!leafId || !currentSessionFile || !existsSync(currentSessionFile)) {
      throw new Error('当前会话还没有可克隆的对话内容，请先发送一条消息。')
    }

    const sessionDir = this.getSessionDirForWorkspace(meta.workspaceId)
    const cwd = this.resolveCwd(meta.cwd)
    const baseTitle = meta.title.replace(/\s*\(Clone\)$/i, '').trim() || '新会话'
    const newTitle = `${baseTitle} (Clone)`

    const sm = SessionManager.open(currentSessionFile, sessionDir, cwd)
    const clonedPath = sm.createBranchedSession(leafId)
    if (!clonedPath) {
      throw new Error('克隆会话文件失败。')
    }
    sm.appendSessionInfo(newTitle)

    let newId = sm.getSessionId() || randomUUID()
    while (this.stateStore.getSessionMeta(newId)) {
      newId = randomUUID()
    }

    const now = Date.now()
    const newMeta: PersistedSessionMeta = {
      id: newId,
      workspaceId: meta.workspaceId,
      cwd: meta.cwd,
      title: newTitle,
      sessionFile: clonedPath,
      model: meta.model ? { ...meta.model } : undefined,
      thinkingLevel: meta.thinkingLevel,
      createdAt: now,
      updatedAt: now
    }
    this.stateStore.upsertSessionMeta(newMeta)
    return this.buildSessionDetail(newMeta)
  }

  async getSessionTree(sessionId: string): Promise<SessionTreeSnapshot> {
    const runtime = await this.ensureSessionRuntime(sessionId)
    return runtime.handle.getTreeSnapshot()
  }

  async navigateTree(req: NavigateTreeRequest): Promise<NavigateTreeResult> {
    const meta = this.getSessionMetaAny(req.sessionId)
    if (!meta) {
      throw new Error(`未找到会话：${req.sessionId}`)
    }
    const runtime = await this.ensureSessionRuntime(req.sessionId)
    if (runtime.handle.isStreaming) {
      await runtime.handle.abort()
    }
    const result = await runtime.handle.navigateTree(req.targetId, {
      summarize: req.summarize,
      customInstructions: req.customInstructions
    })
    if (!this.ephemeralMetas.has(req.sessionId)) {
      this.syncSessionFileMeta(req.sessionId, runtime.handle)
    }
    const usage = runtime.handle.getUsage()
    runtime.lastUsage = usage
    this.emit({
      type: 'session.usage',
      sessionId: req.sessionId,
      usage
    })
    return {
      session: this.buildSessionDetail(meta),
      editorText: result.editorText,
      cancelled: result.cancelled,
      aborted: result.aborted
    }
  }

  async setEntryLabel(sessionId: string, entryId: string, label?: string): Promise<void> {
    const runtime = await this.ensureSessionRuntime(sessionId)
    runtime.handle.setEntryLabel(entryId, label)
  }

  async exportSession(
    sessionId: string,
    outputPath?: string,
    theme?: 'light' | 'dark'
  ): Promise<ExportSessionResult> {
    const meta = this.getSessionMetaAny(sessionId)
    if (!meta) {
      throw new Error(`未找到会话：${sessionId}`)
    }
    const runtime = await this.ensureSessionRuntime(sessionId)
    const cwd = this.resolveCwd(meta.cwd)
    let resolvedOut: string | undefined
    if (outputPath && outputPath.trim()) {
      const clean = outputPath.trim()
      resolvedOut = isAbsolute(clean) ? clean : resolve(cwd, clean)
    } else {
      const safeTitle = (meta.title || 'pi-session')
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
        .slice(0, 40)
      const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      resolvedOut = join(cwd, `${safeTitle}-${ts}.html`)
    }
    return runtime.handle.exportSession(resolvedOut, theme ?? 'dark')
  }

  async importSession(inputPath: string, workspaceId?: string): Promise<SessionDetail> {
    const cleanInput = inputPath.trim()
    if (!cleanInput) {
      throw new Error('请指定要导入的 .jsonl 会话文件路径。')
    }
    const ws = workspaceId ? this.stateStore.getWorkspace(workspaceId) : undefined
    const resolvedWsId = ws ? ws.id : ''
    const resolvedCwd = this.resolveCwd(ws?.path)
    const sourcePath = isAbsolute(cleanInput) ? cleanInput : resolve(resolvedCwd, cleanInput)
    if (!existsSync(sourcePath)) {
      throw new Error(`找不到要导入的会话文件：${sourcePath}`)
    }

    const sessionDir = this.getSessionDirForWorkspace(resolvedWsId)
    let destPath = join(sessionDir, basename(sourcePath))
    const normalizedSrc = sourcePath.replace(/\\/g, '/').toLowerCase()
    const normalizedDest = destPath.replace(/\\/g, '/').toLowerCase()
    if (normalizedSrc !== normalizedDest) {
      const parsed = parse(destPath)
      let idx = 1
      while (existsSync(destPath)) {
        destPath = join(sessionDir, `${parsed.name}-${idx++}${parsed.ext || '.jsonl'}`)
      }
      copyFileSync(sourcePath, destPath)
    }

    let sm: SessionManager
    try {
      sm = SessionManager.open(destPath, sessionDir, resolvedCwd)
    } catch (err) {
      if (normalizedSrc !== normalizedDest && existsSync(destPath)) {
        try {
          unlinkSync(destPath)
        } catch {
          // ignore
        }
      }
      throw new Error(
        `无效的 Pi JSONL 会话文件：${err instanceof Error ? err.message : String(err)}`
      )
    }

    const snap = loadPersistedSessionSnapshot(destPath, sessionDir, resolvedCwd, (p, m) =>
      this.providerService.resolveModelDisplay(p, m)
    )

    let newId = sm.getSessionId() || randomUUID()
    while (this.stateStore.getSessionMeta(newId)) {
      newId = randomUUID()
    }

    const firstUser = snap?.messages.find((m) => m.role === 'user')
    const fallbackTitle =
      firstUser && firstUser.role === 'user' && firstUser.content.trim()
        ? firstUser.content.replace(/\s+/g, ' ').trim().slice(0, 24)
        : parse(sourcePath).name || '导入的会话'

    let modelMeta: PersistedSessionMeta['model'] | undefined
    if (snap?.model) {
      const providerId = this.providerService.resolveProviderId(snap.model.provider)
      modelMeta = {
        provider: snap.model.provider,
        providerId,
        id: snap.model.id,
        name: snap.model.name
      }
    }

    const now = Date.now()
    const newMeta: PersistedSessionMeta = {
      id: newId,
      workspaceId: resolvedWsId,
      cwd: resolvedCwd,
      title: snap?.title || fallbackTitle,
      sessionFile: destPath,
      model: modelMeta,
      thinkingLevel:
        snap?.thinkingLevel ?? this.stateStore.getSettings().defaultThinkingLevel,
      createdAt: now,
      updatedAt: now
    }
    this.stateStore.upsertSessionMeta(newMeta)
    return this.buildSessionDetail(newMeta)
  }

  async getSessionCommands(sessionId: string): Promise<PiDynamicSlashCommand[]> {
    const meta = this.getSessionMetaAny(sessionId)
    if (!meta) return []
    const runtime = await this.ensureSessionRuntime(sessionId)
    return runtime.handle.getDynamicCommands()
  }

  async reloadSession(sessionId: string): Promise<ReloadResourcesResult> {
    const models = await this.providerService.refreshModels()
    const runtime = await this.ensureSessionRuntime(sessionId)
    if (runtime.handle.isStreaming) {
      throw new Error('请等待当前回答完成后再执行 /reload。')
    }
    await runtime.handle.reload()
    const commands = runtime.handle.getDynamicCommands()
    return {
      commands,
      modelsCount: models.length,
      message: `已重载扩展、Skills、Prompt 模板、AGENTS.md 与模型目录（${commands.length} 条动态命令，${models.length} 个模型）`
    }
  }

  // ============================================================================
  // Extension UI Response
  // ============================================================================

  listPendingUIRequests(): UIRequest[] {
    return Array.from(this.pendingUI.values()).map((r) => r.request)
  }

  respondUI(requestId: string, response: UIResponse): boolean {
    const record = this.pendingUI.get(requestId)
    if (!record) return false
    record.cleanup()
    const runtime = this.activeSessions.get(record.sessionId)
    if (runtime) {
      if (runtime.pendingUIRequest?.requestId === requestId) {
        runtime.pendingUIRequest = null
      }
      runtime.status = runtime.handle.isStreaming ? 'streaming' : 'idle'
      runtime.statusText = runtime.handle.isStreaming ? '继续执行中...' : 'Ready'
      this.emit({
        type: 'session.status',
        sessionId: record.sessionId,
        status: runtime.status,
        statusText: runtime.statusText
      })
    }
    this.emit({
      type: 'ui.cancel',
      sessionId: record.sessionId,
      requestId,
      reason: 'resolved'
    })
    record.resolve(response)
    return true
  }

  // ============================================================================
  // Lifecycle / Disposal
  // ============================================================================

  emitSystemNotice(
    sessionId: string,
    notice: Omit<SystemNoticeMessage, 'id' | 'role' | 'createdAt'>
  ): void {
    const msg: SystemNoticeMessage = {
      id: `msg-sys-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      role: 'system',
      createdAt: Date.now(),
      ...notice
    }
    this.emit({
      type: 'message.system',
      sessionId,
      message: msg
    })
  }

  async completeText(params: {
    providerId?: string
    modelId?: string
    thinkingLevel?: ThinkingLevel
    systemPrompt?: string
    prompt: string
    maxTokens?: number
    timeoutMs?: number
  }): Promise<string> {
    let providerId = params.providerId
      ? this.providerService.resolveProviderId(params.providerId)
      : undefined
    let modelId = params.modelId

    if (!providerId || !modelId) {
      const availableModels = this.providerService.listModels()
      const configuredDefault = this.stateStore.getSettings().defaultModel
      const matchedDefault = configuredDefault
        ? availableModels.find(
            (m) =>
              m.id === configuredDefault.id &&
              (m.providerId === configuredDefault.provider ||
                m.provider === configuredDefault.provider)
          )
        : undefined
      const fallback =
        matchedDefault ??
        availableModels.find((m) => m.isDefault) ??
        availableModels[0]
      if (!fallback) {
        throw new Error('未找到可用模型以执行摘要调用')
      }
      providerId = fallback.providerId ?? this.providerService.resolveProviderId(fallback.provider)
      modelId = fallback.id
    }

    return this.modelRuntime.completeText({
      providerId,
      modelId,
      thinkingLevel: params.thinkingLevel,
      systemPrompt: params.systemPrompt,
      prompt: params.prompt,
      maxTokens: params.maxTokens,
      timeoutMs: params.timeoutMs
    })
  }

  async disposeAll(): Promise<void> {
    for (const timer of this.bgCallbackTimers.values()) {
      clearTimeout(timer)
    }
    this.bgCallbackTimers.clear()
    this.pendingBgCallbacks.clear()
    this.backgroundTasks.disposeAll()
    await this.pluginHost.deactivateAll().catch(() => {})
    for (const sessionId of Array.from(this.activeSessions.keys())) {
      await this.disposeSessionRuntime(sessionId)
    }
    await this.modelRuntime.settle().catch(() => {})
  }

  // ============================================================================
  // Internal Helpers
  // ============================================================================

  private resolveCwd(rawPath?: string): string {
    if (!rawPath || rawPath.trim() === '' || rawPath.trim() === '~') {
      return homedir()
    }
    const clean = rawPath.trim()
    return existsSync(clean) ? clean : homedir()
  }

  private getSessionDirForWorkspace(workspaceId: string): string {
    const folder = workspaceId ? workspaceId.replace(/[^a-zA-Z0-9_-]/g, '_') : 'standalone'
    const dir = join(this.paths.sessionsDir, folder)
    mkdirSync(dir, { recursive: true })
    return dir
  }

  private resolveTargetModel(
    meta: PersistedSessionMeta,
    isEphemeral = false
  ): { providerId: string; modelId: string } | undefined {
    if (meta.model) {
      const providerId =
        meta.model.providerId ??
        this.providerService.resolveProviderId(meta.model.provider)
      if (this.modelRuntime.findModel(providerId, meta.model.id)) {
        return { providerId, modelId: meta.model.id }
      }
    }
    const available = this.providerService.listModels()
    const fallback = available.find((m) => m.isDefault) ?? available[0]
    if (fallback?.providerId) {
      meta.model = {
        provider: fallback.provider,
        providerId: fallback.providerId,
        id: fallback.id,
        name: fallback.name
      }
      if (!isEphemeral) {
        this.stateStore.upsertSessionMeta(meta)
      }
      return { providerId: fallback.providerId, modelId: fallback.id }
    }
    return undefined
  }

  private getSessionMetaAny(sessionId: string): PersistedSessionMeta | undefined {
    return this.ephemeralMetas.get(sessionId) ?? this.stateStore.getSessionMeta(sessionId)
  }

  private createEphemeralSession(req: CreateSessionRequest): SessionDetail {
    const parentMeta = req.parentSessionId
      ? this.stateStore.getSessionMeta(req.parentSessionId)
      : undefined
    const resolvedCwd = this.resolveCwd(req.cwd ?? parentMeta?.cwd)

    const availableModels = this.providerService.listModels()
    let selectedModel: PersistedSessionMeta['model'] | undefined

    if (req.model) {
      const providerId = this.providerService.resolveProviderId(req.model.provider)
      const display = this.providerService.resolveModelDisplay(providerId, req.model.id)
      selectedModel = {
        provider: display.provider,
        providerId,
        id: display.id,
        name: display.name
      }
    } else if (parentMeta?.model) {
      selectedModel = { ...parentMeta.model }
    } else {
      const configuredDefault = this.stateStore.getSettings().defaultModel
      const matchedDefault = configuredDefault
        ? availableModels.find(
            (m) =>
              m.id === configuredDefault.id &&
              (m.providerId === configuredDefault.provider ||
                m.provider === configuredDefault.provider)
          )
        : undefined
      const defaultModel =
        matchedDefault ??
        availableModels.find((m) => m.isDefault) ??
        availableModels[0]
      if (defaultModel) {
        selectedModel = {
          provider: defaultModel.provider,
          providerId: defaultModel.providerId,
          id: defaultModel.id,
          name: defaultModel.name
        }
      }
    }

    const now = Date.now()
    const isBotEphemeral = req.source === 'pi-bot'
    const id = isBotEphemeral ? `pibot-side-${randomUUID()}` : `side-${randomUUID()}`
    const thinkingLevel =
      req.thinkingLevel ??
      parentMeta?.thinkingLevel ??
      this.stateStore.getSettings().defaultThinkingLevel

    const meta: EphemeralSessionMeta = {
      id,
      workspaceId: isBotEphemeral ? '_pi-bot' : '',
      cwd: resolvedCwd,
      title: req.title?.trim() || (isBotEphemeral ? 'Bot 子任务' : '侧边询问'),
      source: req.source,
      model: selectedModel,
      thinkingLevel,
      createdAt: now,
      updatedAt: now,
      ephemeral: true,
      ephemeralKind: isBotEphemeral ? 'bot' : 'side',
      parentSessionId: req.parentSessionId,
      syncedParentMsgCount: 0,
      subagentTools: req.tools,
      subagentExcludeTools: req.excludeTools,
      customSystemPrompt: req.customSystemPrompt
    }
    this.ephemeralMetas.set(id, meta)
    return this.buildSessionDetail(meta)
  }

  private getParentSessionSnapshot(
    parentSessionId: string
  ): { title: string; cwd: string; messages: ChatMessage[] } | null {
    const parentMeta = this.stateStore.getSessionMeta(parentSessionId)
    if (!parentMeta) return null
    const detail = this.buildSessionDetail(parentMeta)
    return {
      title: detail.title,
      cwd: detail.cwd,
      messages: detail.messages
    }
  }

  private formatMessagesForSideContext(
    messages: ChatMessage[],
    fromIndex = 0
  ): string {
    const slice = messages.slice(fromIndex)
    if (slice.length === 0) return ''

    const parts: string[] = []
    let totalChars = 0
    const MAX_TOTAL_CHARS = 80_000

    for (let i = 0; i < slice.length; i++) {
      const msg = slice[i]
      const turnNo = fromIndex + i + 1
      let entry = ''

      if (msg.role === 'user') {
        entry = `[#${turnNo} 用户]\n${msg.content}`
        if (msg.attachments?.length) {
          entry += `\n(附件: ${msg.attachments.map((a) => a.name).join(', ')})`
        }
      } else if (msg.role === 'system') {
        entry = `[#${turnNo} 系统] ${msg.content}`
      } else {
        const blockTexts: string[] = []
        for (const blk of msg.blocks) {
          if (blk.type === 'text' && blk.content.trim()) {
            blockTexts.push(blk.content)
          } else if (blk.type === 'tool_call') {
            const argsPreview = JSON.stringify(blk.args).slice(0, 260)
            const resultPreview = (blk.resultText || blk.partialOutput || '').slice(0, 600)
            blockTexts.push(
              `[工具 ${blk.toolName}(${argsPreview}) -> ${blk.status}]${resultPreview ? `\n${resultPreview}` : ''}`
            )
          } else if (blk.type === 'error') {
            blockTexts.push(`[错误] ${blk.message}`)
          }
        }
        entry = `[#${turnNo} 助手]\n${blockTexts.join('\n\n')}`
      }

      if (!entry.trim()) continue
      if (totalChars + entry.length > MAX_TOTAL_CHARS) {
        const remaining = Math.max(0, MAX_TOTAL_CHARS - totalChars)
        if (remaining > 200) {
          parts.push(`${entry.slice(0, remaining)}\n...(上下文过长已截断)`)
        }
        break
      }
      totalChars += entry.length
      parts.push(entry)
    }

    return parts.join('\n\n---\n\n')
  }

  private async ensureSessionRuntime(sessionId: string): Promise<ActiveSessionRuntime> {
    const existing = this.activeSessions.get(sessionId)
    if (existing) return existing

    const meta = this.getSessionMetaAny(sessionId)
    if (!meta) {
      throw new Error(`未找到会话：${sessionId}`)
    }
    const ephemeral = this.ephemeralMetas.get(sessionId)

    const sessionDir = ephemeral
      ? this.paths.sessionsDir
      : this.getSessionDirForWorkspace(meta.workspaceId)
    const cwd = this.resolveCwd(meta.cwd)
    const targetModel = this.resolveTargetModel(meta, Boolean(ephemeral))

    const runtimeRecord: ActiveSessionRuntime = {
      handle: null as unknown as PiSessionHandle,
      status: 'idle',
      statusText: 'Ready',
      pendingUIRequest: null,
      lastUsage: {
        inputTokens: 0,
        outputTokens: 0,
        contextUsed: 0,
        contextWindow: 200000
      }
    }

    const isSubagent = ephemeral?.ephemeralKind === 'subagent'
    const isEphemeral = Boolean(ephemeral)
    const parentMeta = ephemeral?.parentSessionId
      ? this.getSessionMetaAny(ephemeral.parentSessionId)
      : undefined
    const isBotSession =
      meta.source === 'pi-bot' ||
      ephemeral?.ephemeralKind === 'bot' ||
      parentMeta?.source === 'pi-bot'
    const sessionMetaForPlugin = {
      sessionId,
      workspaceId: meta.workspaceId,
      source: meta.source,
      isSubagent,
      isEphemeral
    }
    const systemPromptAdditions = [
      ...this.pluginHost.getSystemPromptSections(cwd, sessionMetaForPlugin),
      ...(!isSubagent ? [this.backgroundTasks.getSystemPromptSection()] : [])
    ]
    let baseSystemPrompt: string | undefined

    if (ephemeral?.ephemeralKind === 'side') {
      const parentSnap = ephemeral.parentSessionId
        ? this.getParentSessionSnapshot(ephemeral.parentSessionId)
        : null
      const transcript = parentSnap
        ? this.formatMessagesForSideContext(parentSnap.messages, 0)
        : ''
      ephemeral.syncedParentMsgCount = parentSnap?.messages.length ?? 0

      systemPromptAdditions.push(
        [
          '## 侧边独立询问模式（Ephemeral Side Inquiry）',
          '你正在右侧边栏的临时侧边询问中回答用户问题。本会话不会保存到项目会话列表，也不会打断主会话。',
          parentSnap
            ? `你完全知晓当前主会话「${parentSnap.title}」（工作目录：${parentSnap.cwd}）的全部历史对话与工具结果。请结合主会话完整上下文直接、精准地回答用户在侧边栏的提问。`
            : '当前主会话尚未产生历史消息，请直接基于工作区回答用户的侧边提问。',
          transcript
            ? `\n<main_session_context title="${parentSnap?.title ?? ''}">\n${transcript}\n</main_session_context>`
            : ''
        ]
          .filter(Boolean)
          .join('\n')
      )
    } else if (ephemeral?.ephemeralKind === 'subagent') {
      const rolePrompt = ephemeral.subagentSystemPrompt?.trim()
      systemPromptAdditions.push(
        [
          `## Subagent Role: ${ephemeral.subagentRole || 'worker'}`,
          'You are running as a dedicated subagent spawned by the main orchestrator session with an isolated context window.',
          'Focus strictly on the assigned task, verify your findings/changes thoroughly, and return a clear, well-structured summary to the parent agent.',
          'The user may also inspect your session live and send you steering or follow-up instructions directly—honor their input immediately.',
          rolePrompt ? `\n${rolePrompt}` : ''
        ]
          .filter(Boolean)
          .join('\n')
      )
    } else if (isBotSession) {
      const botPrompt = (
        ephemeral?.ephemeralKind === 'bot'
          ? ephemeral.customSystemPrompt
          : this.customSystemPrompts.get(sessionId)
      )?.trim()
      baseSystemPrompt =
        botPrompt ||
        '你是一个运行在 Pi-Bot 工作区中的智能助手，请以自然、专业、简洁的方式完成用户交付的任务。'
    } else {
      const customPrompt = this.customSystemPrompts.get(sessionId)
      if (customPrompt) {
        systemPromptAdditions.push(customPrompt)
      }
    }

    const persistentToolFilter = this.sessionToolFilters.get(sessionId)
    const resolvedTools = isSubagent
      ? ephemeral.subagentTools
      : ephemeral?.ephemeralKind === 'bot'
        ? ephemeral.subagentTools
        : persistentToolFilter?.tools
    const resolvedExcludeTools = isSubagent
      ? ephemeral.subagentExcludeTools
      : ephemeral?.ephemeralKind === 'bot'
        ? ephemeral.subagentExcludeTools
        : persistentToolFilter?.excludeTools

    const skillPaths = resolveSessionSkillPaths(this.paths, {
      isBotSession,
      cwd
    })

    const pluginTools = this.pluginHost.getActiveTools(sessionMetaForPlugin)
    const asyncTools = isSubagent ? [] : this.backgroundTasks.createTools()
    const excludedToolSet = new Set(resolvedExcludeTools ?? [])
    const combinedCustomTools = [...pluginTools, ...asyncTools].filter(
      (tool) => !excludedToolSet.has(tool.name)
    )

    const handle = await PiSessionHandle.create({
      sessionId,
      cwd,
      agentDir: this.paths.agentDir,
      sessionDir,
      existingSessionFile: ephemeral ? undefined : meta.sessionFile,
      ephemeral: Boolean(ephemeral),
      modelRuntime: this.modelRuntime,
      model: targetModel,
      thinkingLevel: meta.thinkingLevel,
      tools: resolvedTools,
      excludeTools: resolvedExcludeTools,
      customTools: combinedCustomTools,
      skillPaths,
      systemPrompt: baseSystemPrompt,
      systemPromptAdditions,
      noContextFiles: isBotSession,
      getGlobalAgentsFile: isBotSession
        ? undefined
        : () => {
            const latest = this.getGlobalInstructions()
            return {
              path: latest.path,
              content: latest.content
            }
          },
      callbacks: {
        onEvent: (ev) => {
          if (ev.type === 'session.status') {
            runtimeRecord.status = ev.status
            if (ev.statusText !== undefined) {
              runtimeRecord.statusText = ev.statusText
            }
          } else if (ev.type === 'session.usage') {
            runtimeRecord.lastUsage = ev.usage
          } else if (ev.type === 'turn.end' && !ephemeral) {
            this.syncSessionFileMeta(sessionId, handle)
          }
          this.emit(ev)
        },
        onUIRequest: (payload, source, opts) =>
          this.createUIRequest(sessionId, runtimeRecord, payload, source, opts),
        onNotify: (message, level) => {
          this.emit({
            type: 'ui.notify',
            sessionId,
            level,
            message
          })
        },
        onStatus: (text) => {
          runtimeRecord.statusText = text ?? undefined
          this.emit({
            type: 'ui.status',
            sessionId,
            text
          })
        },
        resolveModelDisplay: (providerId, modelId) =>
          this.providerService.resolveModelDisplay(providerId, modelId)
      }
    })

    runtimeRecord.handle = handle
    runtimeRecord.lastUsage = handle.getUsage()
    this.activeSessions.set(sessionId, runtimeRecord)
    if (!ephemeral) {
      this.syncSessionFileMeta(sessionId, handle)
    }
    return runtimeRecord
  }

  private createUIRequest(
    sessionId: string,
    runtime: ActiveSessionRuntime,
    payload: UIRequestPayload,
    source?: string,
    opts?: { signal?: AbortSignal; timeout?: number }
  ): Promise<UIResponse> {
    if (opts?.signal?.aborted) {
      return Promise.resolve({ cancelled: true })
    }

    const requestId = `ui-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    const request: UIRequest = {
      requestId,
      sessionId,
      source,
      payload,
      createdAt: Date.now()
    }

    return new Promise<UIResponse>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined

      const cleanup = () => {
        if (timer) clearTimeout(timer)
        opts?.signal?.removeEventListener('abort', onAbort)
        this.pendingUI.delete(requestId)
      }

      const onAbort = () => {
        cleanup()
        if (runtime.pendingUIRequest?.requestId === requestId) {
          runtime.pendingUIRequest = null
        }
        this.emit({
          type: 'ui.cancel',
          sessionId,
          requestId,
          reason: 'aborted'
        })
        resolve({ cancelled: true })
      }

      opts?.signal?.addEventListener('abort', onAbort, { once: true })

      if (opts?.timeout && opts.timeout > 0) {
        timer = setTimeout(() => {
          cleanup()
          if (runtime.pendingUIRequest?.requestId === requestId) {
            runtime.pendingUIRequest = null
          }
          this.emit({
            type: 'ui.cancel',
            sessionId,
            requestId,
            reason: 'timeout'
          })
          resolve({ cancelled: true })
        }, opts.timeout)
      }

      this.pendingUI.set(requestId, {
        sessionId,
        request,
        resolve,
        cleanup
      })

      runtime.pendingUIRequest = request
      runtime.status = 'waiting_ui'
      runtime.statusText = `等待确认 · ${payload.title}`

      this.emit({
        type: 'session.status',
        sessionId,
        status: 'waiting_ui',
        statusText: runtime.statusText
      })
      this.emit({
        type: 'ui.request',
        sessionId,
        request
      })
    })
  }

  private cancelPendingUIForSession(
    sessionId: string,
    reason: 'aborted' | 'disposed' | 'timeout'
  ): void {
    for (const [requestId, record] of Array.from(this.pendingUI.entries())) {
      if (record.sessionId !== sessionId) continue
      record.cleanup()
      this.emit({
        type: 'ui.cancel',
        sessionId,
        requestId,
        reason
      })
      record.resolve({ cancelled: true })
    }
    const runtime = this.activeSessions.get(sessionId)
    if (runtime) {
      runtime.pendingUIRequest = null
    }
  }

  private async disposeSessionRuntime(sessionId: string): Promise<void> {
    this.clearPendingBgCallbacks(sessionId)
    this.backgroundTasks.cancelSessionTasks(sessionId, true)
    this.cancelPendingUIForSession(sessionId, 'disposed')
    const runtime = this.activeSessions.get(sessionId)
    if (!runtime) return
    this.activeSessions.delete(sessionId)
    try {
      await runtime.handle.abort()
    } catch {
      // ignore
    }
    runtime.handle.dispose()
  }

  private syncSessionFileMeta(sessionId: string, handle: PiSessionHandle): void {
    const meta = this.stateStore.getSessionMeta(sessionId)
    if (!meta) return
    const file = handle.sessionFile
    if (file && file !== meta.sessionFile) {
      meta.sessionFile = file
    }
    meta.updatedAt = Date.now()
    this.stateStore.upsertSessionMeta(meta)
  }

  private metaToSummary(meta: PersistedSessionMeta): SessionSummary {
    const active = this.activeSessions.get(meta.id)
    let messageCount = 0
    if (active) {
      messageCount = active.handle.getLiveMessages().length
    } else if (meta.sessionFile && existsSync(meta.sessionFile)) {
      const snap = loadPersistedSessionSnapshot(
        meta.sessionFile,
        this.getSessionDirForWorkspace(meta.workspaceId),
        this.resolveCwd(meta.cwd),
        (p, m) => this.providerService.resolveModelDisplay(p, m)
      )
      messageCount = snap?.messages.length ?? 0
    }

    return {
      id: meta.id,
      workspaceId: meta.workspaceId,
      cwd: meta.cwd,
      title: meta.title,
      source: meta.source,
      status: active?.status ?? 'idle',
      model: meta.model
        ? {
            provider: meta.model.provider,
            id: meta.model.id,
            name: meta.model.name
          }
        : undefined,
      thinkingLevel: meta.thinkingLevel,
      messageCount,
      archived: Boolean(meta.archived),
      archivedAt: meta.archivedAt,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt
    }
  }

  private buildSessionDetail(meta: PersistedSessionMeta): SessionDetail {
    const active = this.activeSessions.get(meta.id)
    let messages: ChatMessage[] = []
    let usage: SessionUsage = {
      inputTokens: 0,
      outputTokens: 0,
      contextUsed: 0,
      contextWindow:
        (meta.model?.providerId
          ? this.modelRuntime.getModelContextWindow(meta.model.providerId, meta.model.id)
          : undefined) ?? 200000
    }

    if (active) {
      messages = active.handle.getLiveMessages()
      usage = active.lastUsage
    } else if (meta.sessionFile && existsSync(meta.sessionFile)) {
      const snap = loadPersistedSessionSnapshot(
        meta.sessionFile,
        this.getSessionDirForWorkspace(meta.workspaceId),
        this.resolveCwd(meta.cwd),
        (p, m) => this.providerService.resolveModelDisplay(p, m)
      )
      if (snap) {
        messages = snap.messages
      }
    }

    return {
      id: meta.id,
      workspaceId: meta.workspaceId,
      cwd: meta.cwd,
      title: meta.title,
      source: meta.source,
      status: active?.status ?? 'idle',
      model: meta.model
        ? {
            provider: meta.model.provider,
            id: meta.model.id,
            name: meta.model.name
          }
        : undefined,
      thinkingLevel: meta.thinkingLevel,
      messageCount: messages.length,
      archived: Boolean(meta.archived),
      archivedAt: meta.archivedAt,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      messages,
      usage,
      pendingUIRequest: active?.pendingUIRequest ?? null,
      queuedMessages: active?.handle.getQueuedMessages() ?? [],
      backgroundTasks: this.backgroundTasks.listTasks(meta.id),
      statusText: active?.statusText ?? 'Ready'
    }
  }
}
