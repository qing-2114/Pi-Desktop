import type {
  AppSettings,
  Attachment,
  BackgroundTaskItem,
  BackgroundTaskStatus,
  ModelInfo,
  ModelProvider,
  ModelProviderInput,
  ProviderApiFormat,
  ProviderModelConfig,
  QueuedMessage,
  RuntimeInfo,
  SessionDetail,
  SessionSource,
  SessionStatus,
  SessionSummary,
  SessionUsage,
  SystemNoticeMessage,
  ThinkingLevel,
  ToolCallStatus,
  UIRequest,
  UIResponse,
  UserMessage,
  Workspace
} from './models'
import type { PluginManifest } from './plugin-types'
import type {
  WorkspaceScheduledTask,
  WorkspaceScheduledTaskInput,
  WorkspaceScheduledTaskPatch,
  WorkspaceScheduledTaskRunResult
} from './scheduled-task-types'

// ============================================================================
// 1. Worker -> Renderer 规范化事件流（AppEvent）
// ============================================================================

export interface EventEnvelope {
  seq: number
  timestamp: number
}

export type SessionEventPayload =
  | { type: 'session.status'; sessionId: string; status: SessionStatus; statusText?: string; error?: string }
  | { type: 'session.title'; sessionId: string; title: string }
  | { type: 'session.snapshot'; sessionId: string; session: SessionDetail }
  | { type: 'session.queue'; sessionId: string; queue: QueuedMessage[] }
  | { type: 'session.backgroundTasks'; sessionId: string; tasks: BackgroundTaskItem[] }
  | { type: 'message.user'; sessionId: string; message: UserMessage }
  | { type: 'message.system'; sessionId: string; message: SystemNoticeMessage }
  | {
      type: 'turn.start'
      sessionId: string
      messageId: string
      model?: Pick<ModelInfo, 'provider' | 'id' | 'name'>
    }
  | {
      type: 'turn.end'
      sessionId: string
      messageId: string
      reason: 'done' | 'aborted' | 'error'
      /** Present when this assistant turn ended only because a steer or follow-up user message split an ongoing agent run */
      continuation?: 'steer' | 'follow_up'
    }
  | {
      type: 'assistant.block.start'
      sessionId: string
      messageId: string
      blockId: string
      blockType: 'thinking' | 'text'
    }
  | {
      type: 'assistant.delta'
      sessionId: string
      messageId: string
      blockId: string
      blockType: 'thinking' | 'text'
      delta: string
    }
  | {
      type: 'assistant.block.end'
      sessionId: string
      messageId: string
      blockId: string
      durationMs?: number
    }
  | {
      type: 'tool.start'
      sessionId: string
      messageId: string
      blockId: string
      toolCallId: string
      toolName: string
      args: Record<string, unknown>
    }
  | {
      type: 'tool.update'
      sessionId: string
      messageId: string
      blockId: string
      toolCallId: string
      partialOutput: string
      mode: 'append' | 'replace'
    }
  | {
      type: 'tool.end'
      sessionId: string
      messageId: string
      blockId: string
      toolCallId: string
      status: Exclude<ToolCallStatus, 'running'>
      result?: unknown
      resultText?: string
      isError?: boolean
      meta?: Record<string, unknown>
    }
  | { type: 'session.usage'; sessionId: string; usage: SessionUsage }
  | {
      type: 'session.compaction'
      sessionId: string
      phase: 'start' | 'end'
      summary?: string
    }
  | { type: 'ui.request'; sessionId: string; request: UIRequest }
  | { type: 'ui.cancel'; sessionId: string; requestId: string; reason: 'aborted' | 'disposed' | 'timeout' | 'resolved' }
  | {
      type: 'ui.notify'
      sessionId?: string
      level: 'info' | 'success' | 'warning' | 'error'
      message: string
      title?: string
    }
  | { type: 'ui.status'; sessionId: string; text: string | null }
  | { type: 'session.error'; sessionId: string; message: string; code?: string }

export interface DesktopNotificationPayload {
  title: string
  body: string
  pluginId?: string
  navigateTo?: {
    mainViewId?: string
    chatId?: string
    botId?: string
    sessionId?: string
    workspaceId?: string
  }
}

export interface SetBadgeCountPayload {
  count: number
  /** Pre-rendered 32x32 transparent PNG overlay data URL for Windows taskbar badge (win32) */
  iconDataUrl?: string | null
}

export type GlobalEventPayload =
  | { type: 'session.created'; session: SessionDetail }
  | { type: 'session.deleted'; sessionId: string }
  | { type: 'session.archived'; sessionId: string; archived: boolean; archivedAt?: number }
  | {
      type: 'session.config'
      sessionId: string
      model?: Pick<ModelInfo, 'provider' | 'id' | 'name'>
      thinkingLevel?: ThinkingLevel
    }
  | { type: 'workspace.added'; workspace: Workspace }
  | { type: 'workspace.removed'; workspaceId: string }
  | { type: 'settings.updated'; settings: AppSettings }
  | { type: 'plugin.event'; pluginId: string; event: string; payload: unknown; sessionId?: string }
  | { type: 'desktop.notify'; payload: DesktopNotificationPayload }
  | { type: 'scheduler.updated'; tasks: WorkspaceScheduledTask[] }
  | {
      type: 'worker.lifecycle'
      state: 'ready' | 'crashed' | 'restarting'
      message?: string
    }

export type AppEventPayload = SessionEventPayload | GlobalEventPayload
export type SessionEvent = EventEnvelope & SessionEventPayload
export type GlobalEvent = EventEnvelope & GlobalEventPayload
export type AppEvent = EventEnvelope & AppEventPayload

// ============================================================================
// 2. Renderer -> Main/Worker 请求类型
// ============================================================================

export interface CreateSessionRequest {
  workspaceId: string
  cwd?: string
  title?: string
  source?: SessionSource
  notifyCreated?: boolean
  model?: { provider: string; id: string }
  thinkingLevel?: ThinkingLevel
  ephemeral?: boolean
  parentSessionId?: string
  customSystemPrompt?: string
  tools?: string[]
  excludeTools?: string[]
  /** Skip auto-cleanup of other untouched empty sessions (used by scheduler to avoid races) */
  skipEmptyCleanup?: boolean
}

export interface SendPromptRequest {
  sessionId: string
  text: string
  attachments?: Attachment[]
  /** Optional internal context prepended for the LLM without polluting the visible user bubble */
  contextPreamble?: string
}

export interface EditUserMessageRequest {
  sessionId: string
  messageId: string
  entryId?: string
  userMessageIndex: number
  text: string
  attachments?: Attachment[]
}

export interface FetchModelsRequest {
  apiFormat: ProviderApiFormat
  baseUrl: string
  apiKey: string
}

export interface ConnectivityResult {
  ok: boolean
  latencyMs?: number
  error?: string
}

export interface GlobalInstructionsData {
  path: string
  content: string
  exists: boolean
  updatedAt?: number
}

export interface SessionStatsSnapshot {
  sessionId: string
  sessionFile?: string
  sessionName?: string
  cwd: string
  model?: { provider: string; id: string; name: string }
  thinkingLevel: ThinkingLevel
  userMessages: number
  assistantMessages: number
  toolCalls: number
  toolResults: number
  totalMessages: number
  tokens: {
    input: number
    output: number
    cacheRead: number
    cacheWrite: number
    total: number
  }
  costUsd: number
  contextUsed: number
  contextWindow: number
}

export interface ForkCandidateMessage {
  entryId: string
  text: string
}

export interface ForkSessionResult {
  session: SessionDetail
  selectedText?: string
}

export interface SessionTreeNodeItem {
  id: string
  parentId: string | null
  type: string
  role?: string
  preview: string
  timestamp: string
  label?: string
  isActiveLeaf: boolean
  isOnActiveBranch: boolean
  children: SessionTreeNodeItem[]
}

export interface SessionTreeSnapshot {
  sessionId: string
  leafId: string | null
  roots: SessionTreeNodeItem[]
}

export interface NavigateTreeRequest {
  sessionId: string
  targetId: string
  summarize?: boolean
  customInstructions?: string
}

export interface NavigateTreeResult {
  session: SessionDetail
  editorText?: string
  cancelled?: boolean
  aborted?: boolean
}

export interface ExportSessionResult {
  filePath: string
  format: 'html' | 'jsonl'
}

export interface PiDynamicSlashCommand {
  name: string
  description: string
  argumentHint?: string
  source: 'extension' | 'prompt' | 'skill'
}

export interface ReloadResourcesResult {
  commands: PiDynamicSlashCommand[]
  modelsCount: number
  message: string
}

export interface ChangelogResult {
  version: string
  markdown: string
}

// ============================================================================
// 2.5 Right Sidebar: Workspace FS, Git, Terminal 类型
// ============================================================================

export interface WorkspaceFileEntry {
  name: string
  path: string
  relativePath: string
  isDir: boolean
  size?: number
  ext?: string
  children?: WorkspaceFileEntry[]
}

export type PreviewFileKind = 'markdown' | 'code' | 'image' | 'pdf' | 'binary'

export interface WorkspaceFileContent {
  path: string
  relativePath: string
  name: string
  ext: string
  kind: PreviewFileKind
  mimeType: string
  sizeBytes: number
  content?: string
  dataUrl?: string
  truncated?: boolean
  error?: string
}

export type GitChangeStatus = 'M' | 'A' | 'D' | 'R' | '?' | 'U'

export interface GitFileChange {
  path: string
  relativePath: string
  status: GitChangeStatus
  staged: boolean
  additions?: number
  deletions?: number
}

export interface GitStatusInfo {
  isRepo: boolean
  rootDir?: string
  branch: string
  ahead: number
  behind: number
  detached: boolean
  changes: GitFileChange[]
  error?: string
}

export interface GitDiffResult {
  path?: string
  diff: string
  isEmpty: boolean
  additions: number
  deletions: number
}

export interface TerminalSessionInfo {
  id: string
  title: string
  cwd: string
  shell: string
  alive: boolean
}

export type TerminalEvent =
  | { type: 'terminal.data'; terminalId: string; data: string }
  | { type: 'terminal.exit'; terminalId: string; code: number | null }

export type AppUpdateStatus =
  | 'idle'
  | 'unsupported'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'error'

export interface AppUpdateProgress {
  percent: number
  transferred: number
  total: number
  bytesPerSecond: number
}

export interface AppUpdateState {
  status: AppUpdateStatus
  currentVersion: string
  latestVersion?: string
  releaseDate?: string
  releaseNotes?: string
  progress?: AppUpdateProgress
  checkedAt?: string
  message?: string
}

export interface ClipboardReadResult {
  kind: 'files' | 'image' | 'text' | 'empty'
  text?: string
  attachments?: Attachment[]
}

export interface ImageActionPayload {
  dataUrl?: string
  filePath?: string
  baseDir?: string
  name?: string
}

export interface SaveImageCopyResult {
  saved: boolean
  filePath?: string
}

export interface RevealImageResult {
  filePath: string
}

// ============================================================================
// 3. Preload 暴露给 Renderer 的总契约（window.piDesktop）
// ============================================================================

export interface PiDesktopAPI {
  app: {
    getInfo(): Promise<RuntimeInfo>
    getSettings(): Promise<AppSettings>
    updateSettings(patch: Partial<AppSettings>): Promise<AppSettings>
    restartWorker(): Promise<void>
    getChangelog(): Promise<ChangelogResult>
    notifyDesktop(payload: DesktopNotificationPayload): Promise<void>
    setBadgeCount(payload: SetBadgeCountPayload): Promise<void>
    quit(): Promise<void>
    getUpdateState(): Promise<AppUpdateState>
    checkForUpdates(): Promise<AppUpdateState>
    downloadUpdate(): Promise<void>
    quitAndInstallUpdate(): Promise<void>
    subscribeUpdate(listener: (state: AppUpdateState) => void): () => void
  }

  workspace: {
    pickDirectory(): Promise<{ path: string; name: string } | null>
    list(): Promise<Workspace[]>
    add(path: string, name?: string): Promise<Workspace>
    remove(workspaceId: string): Promise<void>
    reorder(workspaceIds: string[]): Promise<Workspace[]>
    openInExplorer(targetPath: string, baseDir?: string): Promise<void>
    openWithDefaultApp(targetPath: string, baseDir?: string): Promise<void>
    openInEditor(targetPath: string, line?: number): Promise<void>
    openExternal(url: string): Promise<void>
  }

  session: {
    list(workspaceId?: string): Promise<SessionSummary[]>
    create(req: CreateSessionRequest): Promise<SessionDetail>
    get(sessionId: string): Promise<SessionDetail>
    delete(sessionId: string): Promise<void>
    rename(sessionId: string, title: string): Promise<void>
    setArchived(sessionId: string, archived: boolean): Promise<void>
    clear(sessionId: string): Promise<SessionDetail>
    prompt(req: SendPromptRequest): Promise<void>
    editMessage(req: EditUserMessageRequest): Promise<void>
    steer(sessionId: string, text: string, attachments?: Attachment[]): Promise<void>
    followUp(sessionId: string, text: string, attachments?: Attachment[]): Promise<void>
    removeQueuedMessage(sessionId: string, queueId: string): Promise<boolean>
    steerQueuedMessage(sessionId: string, queueId: string): Promise<boolean>
    cancelBackgroundTask(sessionId: string, taskId: string): Promise<boolean>
    dismissBackgroundTask(sessionId: string, taskId: string): Promise<boolean>
    clearCompletedBackgroundTasks(sessionId: string): Promise<number>
    abort(sessionId: string): Promise<void>
    setModel(sessionId: string, provider: string, modelId: string): Promise<void>
    setThinking(sessionId: string, level: ThinkingLevel): Promise<void>
    compact(sessionId: string, customInstructions?: string): Promise<void>
    getStats(sessionId: string): Promise<SessionStatsSnapshot>
    getForkMessages(sessionId: string): Promise<ForkCandidateMessage[]>
    fork(sessionId: string, entryId: string): Promise<ForkSessionResult>
    clone(sessionId: string): Promise<SessionDetail>
    getTree(sessionId: string): Promise<SessionTreeSnapshot>
    navigateTree(req: NavigateTreeRequest): Promise<NavigateTreeResult>
    setEntryLabel(sessionId: string, entryId: string, label?: string): Promise<void>
    pickExportPath(defaultName?: string): Promise<string | null>
    export(
      sessionId: string,
      outputPath?: string,
      theme?: 'light' | 'dark'
    ): Promise<ExportSessionResult>
    pickImportPath(): Promise<string | null>
    import(inputPath: string, workspaceId?: string): Promise<SessionDetail>
    getCommands(sessionId: string): Promise<PiDynamicSlashCommand[]>
    reload(sessionId: string): Promise<ReloadResourcesResult>
  }

  model: {
    list(): Promise<ModelInfo[]>
    refresh(): Promise<ModelInfo[]>
  }

  provider: {
    list(): Promise<ModelProvider[]>
    add(input: ModelProviderInput): Promise<ModelProvider>
    update(providerId: string, input: ModelProviderInput): Promise<ModelProvider>
    delete(providerId: string): Promise<void>
    checkConnectivity(providerId: string): Promise<ConnectivityResult>
    fetchModels(draft: FetchModelsRequest): Promise<ProviderModelConfig[]>
  }

  ui: {
    respond(requestId: string, response: UIResponse): Promise<void>
  }

  plugin: {
    list(): Promise<Array<PluginManifest & { enabled: boolean }>>
    setEnabled(pluginId: string, enabled: boolean): Promise<void>
    delete(pluginId: string): Promise<void>
    invoke<TResult = unknown>(pluginId: string, action: string, payload?: unknown): Promise<TResult>
  }

  instructions: {
    get(): Promise<GlobalInstructionsData>
    save(content: string): Promise<GlobalInstructionsData>
  }

  scheduler: {
    list(): Promise<WorkspaceScheduledTask[]>
    create(input: WorkspaceScheduledTaskInput): Promise<WorkspaceScheduledTask>
    update(
      taskId: string,
      patch: WorkspaceScheduledTaskPatch
    ): Promise<WorkspaceScheduledTask>
    delete(taskId: string): Promise<void>
    toggle(taskId: string, enabled: boolean): Promise<WorkspaceScheduledTask>
    runNow(taskId: string): Promise<WorkspaceScheduledTaskRunResult>
  }

  fs: {
    listTree(
      rootDir: string,
      opts?: { showHidden?: boolean; maxDepth?: number }
    ): Promise<WorkspaceFileEntry[]>
    listDir(dirPath: string, rootDir?: string): Promise<WorkspaceFileEntry[]>
    readPreview(targetPath: string, baseDir?: string): Promise<WorkspaceFileContent>
    readAsAttachment(targetPath: string, baseDir?: string): Promise<Attachment | null>
    saveImageCopy(payload: ImageActionPayload): Promise<SaveImageCopyResult>
    revealImageInExplorer(payload: ImageActionPayload): Promise<RevealImageResult>
    openImageExternal(payload: ImageActionPayload): Promise<RevealImageResult>
    getPathForFile(file: File): string
  }

  clipboard: {
    read(): Promise<ClipboardReadResult>
    writeText(text: string): Promise<void>
    writeImage(payload: ImageActionPayload): Promise<boolean>
  }

  git: {
    status(cwd: string): Promise<GitStatusInfo>
    diff(cwd: string, filePath?: string, staged?: boolean): Promise<GitDiffResult>
    branches(cwd: string): Promise<{ current: string; branches: string[] }>
    checkout(cwd: string, branch: string): Promise<void>
  }

  terminal: {
    create(opts: { cwd?: string; title?: string }): Promise<TerminalSessionInfo>
    write(terminalId: string, data: string): Promise<void>
    interrupt(terminalId: string): Promise<void>
    kill(terminalId: string): Promise<void>
    list(): Promise<TerminalSessionInfo[]>
    subscribe(listener: (event: TerminalEvent) => void): () => void
  }

  subscribe(listener: (event: AppEvent) => void): () => void
}

// ============================================================================
// 4. Main <-> Worker RPC 内部消息格式
// ============================================================================

export interface WorkerRpcRequest {
  kind: 'rpc.request'
  id: string
  method: string
  params?: unknown
}

export interface WorkerRpcResponse {
  kind: 'rpc.response'
  id: string
  ok: boolean
  result?: unknown
  error?: { message: string; code?: string; stack?: string }
}

export interface WorkerEventMessage {
  kind: 'event'
  event: AppEvent
}

export interface WorkerReadyMessage {
  kind: 'ready'
  piSdkVersion: string
  configDir: string
}

export interface WorkerMainRpcRequest {
  kind: 'main.rpc.request'
  id: string
  method: string
  params?: unknown
}

export interface WorkerMainRpcResponse {
  kind: 'main.rpc.response'
  id: string
  ok: boolean
  result?: unknown
  error?: { message: string; code?: string; stack?: string }
}

export type WorkerOutboundMessage =
  | WorkerRpcResponse
  | WorkerEventMessage
  | WorkerReadyMessage
  | WorkerMainRpcRequest

export type WorkerInboundMessage = WorkerRpcRequest | WorkerMainRpcResponse

export type {
  AppSettings,
  Attachment,
  BackgroundTaskItem,
  BackgroundTaskStatus,
  ModelInfo,
  ModelProvider,
  ModelProviderInput,
  ProviderApiFormat,
  ProviderModelConfig,
  QueuedMessage,
  RuntimeInfo,
  SessionDetail,
  SessionSource,
  SessionStatus,
  SessionSummary,
  SessionUsage,
  SystemNoticeMessage,
  ThinkingLevel,
  ToolCallStatus,
  UIRequest,
  UIResponse,
  UserMessage,
  Workspace
}

export type {
  WorkspaceScheduledTask,
  WorkspaceScheduledTaskInput,
  WorkspaceScheduledTaskPatch,
  WorkspaceScheduledTaskRunResult
} from './scheduled-task-types'
