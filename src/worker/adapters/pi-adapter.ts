import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  createAgentSession,
  DefaultResourceLoader,
  getPackageDir,
  initTheme,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  VERSION as PI_SDK_VERSION,
  type AgentSession,
  type AgentSessionEvent,
  type ExtensionUIContext,
  type ExtensionUIDialogOptions,
  type SessionEntry,
  type SessionTreeNode,
  type ToolDefinition
} from '@earendil-works/pi-coding-agent'
import type {
  AssistantBlock,
  AssistantMessage,
  Attachment,
  ChatMessage,
  QueuedMessage,
  SessionUsage,
  SystemNoticeMessage,
  ThinkingLevel,
  ToolCallBlock,
  UIRequestPayload,
  UIResponse,
  UserMessage
} from '../../shared/models'
import type { AppToolDefinition } from '../../shared/plugin-types'
import type {
  ChangelogResult,
  ExportSessionResult,
  ForkCandidateMessage,
  PiDynamicSlashCommand,
  SessionEventPayload,
  SessionStatsSnapshot,
  SessionTreeNodeItem,
  SessionTreeSnapshot
} from '../../shared/protocol'

export const PI_VERSION: string = PI_SDK_VERSION

export function readPiChangelog(maxEntries = 8): ChangelogResult {
  try {
    const pkgDir = getPackageDir()
    const changelogPath = join(pkgDir, 'CHANGELOG.md')
    if (!existsSync(changelogPath)) {
      return {
        version: PI_VERSION,
        markdown: `当前 Pi SDK 版本：**v${PI_VERSION}**（未找到 CHANGELOG.md 文件）。`
      }
    }
    const raw = readFileSync(changelogPath, 'utf-8')
    const sections: string[] = []
    let current: string[] = []
    for (const line of raw.split(/\r?\n/)) {
      if (line.startsWith('## ')) {
        if (current.length > 0) {
          sections.push(current.join('\n').trim())
          if (sections.length >= maxEntries) break
        }
        current = [line]
      } else if (current.length > 0) {
        current.push(line)
      }
    }
    if (current.length > 0 && sections.length < maxEntries) {
      sections.push(current.join('\n').trim())
    }
    const markdown =
      sections.length > 0
        ? sections.join('\n\n---\n\n')
        : raw.slice(0, 4000).trim() || '暂无更新日志。'
    return {
      version: PI_VERSION,
      markdown
    }
  } catch (err) {
    return {
      version: PI_VERSION,
      markdown: `读取更新日志失败：${err instanceof Error ? err.message : String(err)}`
    }
  }
}

export interface PiModelRuntimeConfig {
  modelsPath: string
  authPath: string
  modelsStorePath: string
}

export class PiModelRuntimeAdapter {
  private constructor(private readonly runtime: ModelRuntime) {}

  static async create(config: PiModelRuntimeConfig): Promise<PiModelRuntimeAdapter> {
    const runtime = await ModelRuntime.create({
      modelsPath: config.modelsPath,
      authPath: config.authPath,
      modelsStorePath: config.modelsStorePath,
      allowModelNetwork: false,
      refreshOnCreate: true
    })
    return new PiModelRuntimeAdapter(runtime)
  }

  get raw(): ModelRuntime {
    return this.runtime
  }

  async reload(): Promise<void> {
    await this.runtime.refresh({ allowNetwork: false })
  }

  async setRuntimeApiKey(providerId: string, apiKey: string): Promise<void> {
    await this.runtime.setRuntimeApiKey(providerId, apiKey)
  }

  async removeRuntimeApiKey(providerId: string): Promise<void> {
    await this.runtime.removeRuntimeApiKey(providerId)
  }

  findModel(providerId: string, modelId: string) {
    return this.runtime.getModel(providerId, modelId)
  }

  getModelContextWindow(providerId: string, modelId: string): number | undefined {
    return this.runtime.getModel(providerId, modelId)?.contextWindow
  }

  async settle(): Promise<void> {
    await this.runtime.settleCredentialWrites()
  }

  async completeText(params: {
    providerId: string
    modelId: string
    thinkingLevel?: ThinkingLevel
    systemPrompt?: string
    prompt: string
    maxTokens?: number
    timeoutMs?: number
  }): Promise<string> {
    const model = this.runtime.getModel(params.providerId, params.modelId)
    if (!model) {
      throw new Error(`Model not found: ${params.providerId}/${params.modelId}`)
    }
    const controller = new AbortController()
    const timeoutMs = params.timeoutMs ?? 25_000
    const timer = setTimeout(() => controller.abort(), timeoutMs)

    try {
      const reasoning =
        params.thinkingLevel && params.thinkingLevel !== 'off'
          ? params.thinkingLevel
          : undefined
      const result = await this.runtime.completeSimple(
        model,
        {
          systemPrompt: params.systemPrompt,
          messages: [
            {
              role: 'user',
              content: params.prompt,
              timestamp: Date.now()
            }
          ]
        },
        {
          reasoning,
          maxTokens: reasoning ? undefined : params.maxTokens,
          signal: controller.signal
        }
      )

      if (result.stopReason === 'error') {
        throw new Error(result.errorMessage || 'Model completion returned an error')
      }

      const textParts: string[] = []
      for (const block of result.content) {
        if (block.type === 'text' && block.text) {
          textParts.push(block.text)
        }
      }
      return textParts.join('').trim()
    } finally {
      clearTimeout(timer)
    }
  }
}

export interface PiSessionCallbacks {
  onEvent: (event: SessionEventPayload) => void
  onUIRequest: (
    payload: UIRequestPayload,
    source?: string,
    opts?: { signal?: AbortSignal; timeout?: number }
  ) => Promise<UIResponse>
  onNotify: (message: string, level: 'info' | 'warning' | 'error') => void
  onStatus: (text: string | null) => void
  resolveModelDisplay?: (providerId: string, modelId: string) => {
    provider: string
    id: string
    name: string
  }
}

export interface CreatePiSessionParams {
  sessionId: string
  cwd: string
  agentDir: string
  sessionDir: string
  existingSessionFile?: string
  ephemeral?: boolean
  modelRuntime: PiModelRuntimeAdapter
  model?: { providerId: string; modelId: string }
  thinkingLevel?: ThinkingLevel
  tools?: string[]
  excludeTools?: string[]
  customTools?: AppToolDefinition[]
  skillPaths?: string[]
  systemPrompt?: string
  systemPromptAdditions?: string[]
  noContextFiles?: boolean
  getGlobalAgentsFile?: () => { path: string; content: string }
  callbacks: PiSessionCallbacks
}

export interface DirectToolExecutionResult {
  text: string
  images?: Array<{ data: string; mimeType: string }>
  details?: unknown
  isError: boolean
}

function extractImagesFromContent(
  content: unknown
): Array<{ data: string; mimeType: string }> {
  if (!Array.isArray(content)) return []
  const images: Array<{ data: string; mimeType: string }> = []
  for (const item of content) {
    if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>
      if (rec.type === 'image' && typeof rec.data === 'string' && rec.data) {
        images.push({
          data: rec.data,
          mimeType: typeof rec.mimeType === 'string' ? rec.mimeType : 'image/png'
        })
      }
    }
  }
  return images
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) {
    if (content && typeof content === 'object' && 'text' in content) {
      return String((content as { text?: unknown }).text ?? '')
    }
    return ''
  }
  const parts: string[] = []
  for (const item of content) {
    if (typeof item === 'string') {
      parts.push(item)
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>
      if (rec.type === 'text' && typeof rec.text === 'string') {
        parts.push(rec.text)
      } else if (rec.type === 'image') {
        parts.push('[image]')
      }
    }
  }
  return parts.join('\n')
}

function extractToolResultText(result: unknown): {
  text: string
  meta?: Record<string, unknown>
} {
  if (typeof result === 'string') {
    return { text: result }
  }
  if (!result || typeof result !== 'object') {
    return { text: result === undefined || result === null ? '' : String(result) }
  }
  const rec = result as Record<string, unknown>
  const text = 'content' in rec ? extractTextFromContent(rec.content) : JSON.stringify(result, null, 2)
  const meta: Record<string, unknown> = {}
  if (rec.details && typeof rec.details === 'object') {
    Object.assign(meta, rec.details as Record<string, unknown>)
  }
  return {
    text,
    meta: Object.keys(meta).length > 0 ? meta : undefined
  }
}

function wrapAppTool(
  tool: AppToolDefinition,
  sessionId: string
): ToolDefinition {
  return {
    name: tool.name,
    label: tool.label,
    description: tool.description,
    promptSnippet: tool.description,
    parameters: tool.parameters as unknown as ToolDefinition['parameters'],
    async execute(_toolCallId, params, signal, onUpdate, ctx) {
      const res = await tool.execute((params ?? {}) as Record<string, unknown>, {
        sessionId,
        cwd: ctx.cwd,
        signal,
        onProgress: (output) => {
          onUpdate?.({
            content: [{ type: 'text', text: output }],
            details: undefined
          })
        }
      })
      const contentBlocks: Array<
        | { type: 'text'; text: string }
        | { type: 'image'; data: string; mimeType: string }
      > = [{ type: 'text', text: res.content }]
      if (Array.isArray(res.images) && res.images.length > 0) {
        for (const img of res.images) {
          if (img?.data) {
            contentBlocks.push({
              type: 'image',
              data: img.data,
              mimeType: img.mimeType || 'image/png'
            })
          }
        }
      }
      return {
        content: contentBlocks,
        details: res.details ?? res.meta,
        isError: res.isError
      }
    }
  }
}

function parseAttachments(attachments?: Attachment[]): {
  images: Array<{ type: 'image'; data: string; mimeType: string }>
  fileNotes: string[]
} {
  const images: Array<{ type: 'image'; data: string; mimeType: string }> = []
  const fileNotes: string[] = []
  if (!attachments || attachments.length === 0) {
    return { images, fileNotes }
  }

  for (const att of attachments) {
    if (att.kind === 'image') {
      if (att.dataUrl) {
        const match = /^data:([^;]+);base64,(.+)$/s.exec(att.dataUrl)
        if (match) {
          images.push({
            type: 'image',
            mimeType: match[1] || att.mimeType || 'image/png',
            data: match[2]
          })
          continue
        }
      }
      if (att.path && existsSync(att.path)) {
        try {
          const buf = readFileSync(att.path)
          images.push({
            type: 'image',
            mimeType: att.mimeType || 'image/png',
            data: buf.toString('base64')
          })
          continue
        } catch {
          // fall through to file note
        }
      }
    }
    if (att.path) {
      fileNotes.push(`[附件文件: ${att.name} (${att.path})]`)
    } else if (att.name) {
      fileNotes.push(`[附件: ${att.name}]`)
    }
  }

  return { images, fileNotes }
}

function createExtensionUIContext(callbacks: PiSessionCallbacks): ExtensionUIContext {
  const runDialog = async <T>(
    payload: UIRequestPayload,
    opts: ExtensionUIDialogOptions | undefined,
    fallback: T,
    mapValue: (res: UIResponse) => T
  ): Promise<T> => {
    if (opts?.signal?.aborted) return fallback
    const res = await callbacks.onUIRequest(payload, 'pi-extension', {
      signal: opts?.signal,
      timeout: opts?.timeout
    })
    return mapValue(res)
  }

  return {
    select: (title, options, opts) =>
      runDialog(
        {
          kind: 'select',
          title,
          options: options.map((opt) => ({ value: opt, label: opt })),
          defaultValue: options[0]
        },
        opts,
        undefined,
        (res) => (res.cancelled ? undefined : String(res.value))
      ),
    confirm: (title, message, opts) =>
      runDialog(
        { kind: 'confirm', title, message },
        opts,
        false,
        (res) => (res.cancelled ? false : Boolean(res.value))
      ),
    input: (title, placeholder, opts) =>
      runDialog(
        { kind: 'input', title, placeholder },
        opts,
        undefined,
        (res) => (res.cancelled ? undefined : String(res.value))
      ),
    editor: (title, prefill) =>
      runDialog(
        { kind: 'editor', title, initialText: prefill },
        undefined,
        undefined,
        (res) => (res.cancelled ? undefined : String(res.value))
      ),
    notify: (message, type) => {
      callbacks.onNotify(message, type ?? 'info')
    },
    onTerminalInput: () => () => {},
    setStatus: (_key, text) => {
      callbacks.onStatus(text ?? null)
    },
    setWorkingMessage: (msg) => {
      if (msg) callbacks.onStatus(msg)
    },
    setWorkingVisible: () => {},
    setWorkingIndicator: () => {},
    setHiddenThinkingLabel: () => {},
    setWidget: () => {},
    setFooter: () => {},
    setHeader: () => {},
    setTitle: () => {},
    custom: async () => undefined as never,
    pasteToEditor: () => {},
    setEditorText: () => {},
    getEditorText: () => '',
    addAutocompleteProvider: () => {},
    setEditorComponent: () => {},
    getEditorComponent: () => undefined,
    get theme() {
      return undefined as never
    },
    getAllThemes: () => [],
    getTheme: () => undefined,
    setTheme: () => ({ success: false, error: 'Theme managed by Pi Desktop UI' }),
    getToolsExpanded: () => false,
    setToolsExpanded: () => {}
  }
}

export function reconstructMessagesFromEntries(
  entries: SessionEntry[],
  resolveModelDisplay?: (providerId: string, modelId: string) => {
    provider: string
    id: string
    name: string
  }
): ChatMessage[] {
  const messages: ChatMessage[] = []
  let activeAssistant: AssistantMessage | null = null
  const toolBlocksById = new Map<string, ToolCallBlock>()
  const omittedEntryIds = new Set<string>()
  for (const entry of entries) {
    if (entry.type === 'context_edit') {
      if (entry.replacement === null) {
        omittedEntryIds.add(entry.targetId)
      } else {
        omittedEntryIds.delete(entry.targetId)
      }
    }
  }

  const flushAssistant = () => {
    if (activeAssistant) {
      if (!activeAssistant.completedAt) {
        activeAssistant.completedAt = activeAssistant.createdAt + 1000
      }
      messages.push(activeAssistant)
      activeAssistant = null
    }
  }

  for (const entry of entries) {
    if (entry.type === 'compaction') {
      flushAssistant()
      const notice: SystemNoticeMessage = {
        id: `sys-cmp-${entry.id}`,
        role: 'system',
        kind: 'compaction',
        content: entry.summary
          ? `上下文已压缩：${entry.summary.slice(0, 260)}${entry.summary.length > 260 ? '…' : ''}`
          : '上下文已完成压缩。',
        createdAt: Date.parse(entry.timestamp) || Date.now()
      }
      messages.push(notice)
      continue
    }

    if (entry.type === 'branch_summary') {
      flushAssistant()
      const notice: SystemNoticeMessage = {
        id: `sys-br-${entry.id}`,
        role: 'system',
        kind: 'compaction',
        title: '分支摘要',
        content: entry.summary
          ? `分支摘要：${entry.summary.slice(0, 260)}${entry.summary.length > 260 ? '…' : ''}`
          : '已切换会话分支。',
        createdAt: Date.parse(entry.timestamp) || Date.now()
      }
      messages.push(notice)
      continue
    }

    if (entry.type !== 'message') continue
    const msg = entry.message as unknown as Record<string, unknown>
    const role = msg.role
    if (
      role === 'assistant' &&
      msg.stopReason === 'error' &&
      omittedEntryIds.has(entry.id)
    ) {
      continue
    }
    const ts =
      typeof msg.timestamp === 'number'
        ? msg.timestamp
        : Date.parse(entry.timestamp) || Date.now()

    if (role === 'user') {
      flushAssistant()
      const content = msg.content
      let text = ''
      const attachments: Attachment[] = []
      if (typeof content === 'string') {
        text = content
      } else if (Array.isArray(content)) {
        const textParts: string[] = []
        let imgIdx = 0
        for (const item of content) {
          if (item && typeof item === 'object') {
            const rec = item as Record<string, unknown>
            if (rec.type === 'text' && typeof rec.text === 'string') {
              textParts.push(rec.text)
            } else if (rec.type === 'image' && typeof rec.data === 'string') {
              imgIdx++
              const mimeType =
                typeof rec.mimeType === 'string' ? rec.mimeType : 'image/png'
              attachments.push({
                id: `att-${entry.id}-${imgIdx}`,
                kind: 'image',
                name: `image-${imgIdx}.${mimeType.split('/')[1] || 'png'}`,
                mimeType,
                dataUrl: `data:${mimeType};base64,${rec.data}`
              })
            }
          }
        }
        text = textParts.join('\n')
      }
      const trimmedStart = text.trimStart()
      const isBgCallback = trimmedStart.startsWith('<background_task_callback>')
      const cleanText = isBgCallback
        ? trimmedStart
            .replace(/^<background_task_callback>\s*/u, '')
            .replace(/\s*<\/background_task_callback>\s*$/u, '')
            .trim()
        : text
            .replace(/^<feishu_context_preamble>[\s\S]*?<\/feishu_context_preamble>\s*/u, '')
            .trimStart()
      const userMsg: UserMessage = {
        id: `msg-u-${entry.id}`,
        entryId: entry.id,
        role: 'user',
        content: cleanText || text,
        attachments: attachments.length > 0 ? attachments : undefined,
        createdAt: ts,
        deliveryMode: isBgCallback ? 'background_task' : 'normal'
      }
      messages.push(userMsg)
      continue
    }

    if (role === 'assistant') {
      const providerId = String(msg.provider ?? '')
      const modelId = String(msg.model ?? '')
      const modelDisplay =
        providerId && modelId
          ? (resolveModelDisplay?.(providerId, modelId) ?? {
              provider: providerId,
              id: modelId,
              name: modelId
            })
          : undefined

      if (!activeAssistant) {
        activeAssistant = {
          id: `msg-a-${entry.id}`,
          role: 'assistant',
          blocks: [],
          model: modelDisplay,
          createdAt: ts
        }
      } else if (modelDisplay) {
        activeAssistant.model = modelDisplay
      }

      const content = Array.isArray(msg.content) ? msg.content : []
      let blockSeq = activeAssistant.blocks.length
      for (const item of content) {
        if (!item || typeof item !== 'object') continue
        const rec = item as Record<string, unknown>
        blockSeq++
        if (rec.type === 'thinking' && typeof rec.thinking === 'string') {
          activeAssistant.blocks.push({
            type: 'thinking',
            blockId: `blk-th-${entry.id}-${blockSeq}`,
            content: rec.thinking,
            isStreaming: false
          })
        } else if (rec.type === 'text' && typeof rec.text === 'string') {
          activeAssistant.blocks.push({
            type: 'text',
            blockId: `blk-tx-${entry.id}-${blockSeq}`,
            content: rec.text,
            isStreaming: false
          })
        } else if (rec.type === 'toolCall') {
          const toolCallId = String(rec.id ?? `tc-${entry.id}-${blockSeq}`)
          const toolBlock: ToolCallBlock = {
            type: 'tool_call',
            blockId: `blk-tc-${entry.id}-${blockSeq}`,
            toolCallId,
            toolName: String(rec.name ?? 'tool'),
            args:
              rec.arguments && typeof rec.arguments === 'object'
                ? (rec.arguments as Record<string, unknown>)
                : {},
            status: 'success',
            startedAt: ts
          }
          activeAssistant.blocks.push(toolBlock)
          toolBlocksById.set(toolCallId, toolBlock)
        }
      }

      if (msg.stopReason === 'error' && typeof msg.errorMessage === 'string' && msg.errorMessage) {
        activeAssistant.blocks.push({
          type: 'error',
          blockId: `blk-err-${entry.id}`,
          message: msg.errorMessage
        })
      }

      const durationMs = typeof msg.durationMs === 'number' ? msg.durationMs : 1000
      activeAssistant.completedAt = ts + durationMs
      continue
    }

    if (role === 'toolResult') {
      const toolCallId = String(msg.toolCallId ?? '')
      const target = toolBlocksById.get(toolCallId)
      if (target) {
        const isError = Boolean(msg.isError)
        const text = extractTextFromContent(msg.content)
        target.status = isError ? 'error' : 'success'
        target.isError = isError
        target.resultText = text
        target.result = msg.details
        target.endedAt = ts
        if (msg.details && typeof msg.details === 'object') {
          target.meta = msg.details as Record<string, unknown>
        }
      }
      continue
    }
  }

  flushAssistant()
  return messages
}

export function loadPersistedSessionSnapshot(
  sessionFile: string,
  sessionDir: string,
  cwd: string,
  resolveModelDisplay?: (providerId: string, modelId: string) => {
    provider: string
    id: string
    name: string
  }
): {
  messages: ChatMessage[]
  title?: string
  thinkingLevel?: ThinkingLevel
  model?: { provider: string; id: string; name: string }
} | null {
  if (!existsSync(sessionFile)) return null
  try {
    const sm = SessionManager.open(sessionFile, sessionDir, cwd)
    const branch = sm.getBranch()
    const ctx = sm.buildSessionContext()
    const messages = reconstructMessagesFromEntries(branch, resolveModelDisplay)
    const title = sm.getSessionName()
    const thinkingLevel = ctx.thinkingLevel as ThinkingLevel | undefined
    const model = ctx.model
      ? (resolveModelDisplay?.(ctx.model.provider, ctx.model.modelId) ?? {
          provider: ctx.model.provider,
          id: ctx.model.modelId,
          name: ctx.model.modelId
        })
      : undefined
    return { messages, title, thinkingLevel, model }
  } catch {
    return null
  }
}

interface PendingQueueEntry {
  id: string
  mode: 'steer' | 'follow_up'
  deliveryMode?: 'steer' | 'follow_up' | 'background_task'
  content: string
  fullText: string
  attachments?: Attachment[]
  createdAt: number
}

export class PiSessionHandle {
  private unsubscribe?: () => void
  private activeMessageId: string | null = null
  private activeLiveMessage: AssistantMessage | null = null
  private activeBlocksById = new Map<string, AssistantBlock>()
  private activeTurnBranchBaseLen: number | null = null
  private hasAssistantContentInActiveMessage = false
  private blockIdsByIndex = new Map<
    number,
    { blockId: string; type: 'thinking' | 'text'; startedAt: number }
  >()
  private toolBlockIds = new Map<string, string>()
  private hadError = false
  private pendingErrorMessage: string | null = null
  private wasAborted = false
  private pendingSteers: PendingQueueEntry[] = []
  private deliveringSteers: PendingQueueEntry[] = []
  private pendingSteerDeliveries = 0
  private pendingFollowUps: PendingQueueEntry[] = []
  private deliveringFollowUps: PendingQueueEntry[] = []
  private pendingFollowUpDeliveries = 0
  private lastSdkSteeringCount = 0
  private lastSdkFollowUpCount = 0
  private isUpdatingQueue = false

  private constructor(
    private readonly id: string,
    private readonly session: AgentSession,
    private readonly callbacks: PiSessionCallbacks
  ) {
    this.attachListeners()
  }

  static async create(params: CreatePiSessionParams): Promise<PiSessionHandle> {
    const settingsManager = SettingsManager.inMemory({
      defaultThinkingLevel: params.thinkingLevel ?? 'medium',
      steeringMode: 'one-at-a-time',
      followUpMode: 'one-at-a-time',
      compaction: { enabled: true },
      retry: { enabled: true }
    })

    const sessionManager = params.ephemeral
      ? SessionManager.inMemory(params.cwd, { id: params.sessionId })
      : params.existingSessionFile && existsSync(params.existingSessionFile)
        ? SessionManager.open(params.existingSessionFile, params.sessionDir, params.cwd)
        : SessionManager.create(params.cwd, params.sessionDir, { id: params.sessionId })

    const normalizePathKey = (p: string) =>
      p.replace(/\\/g, '/').toLowerCase()

    const validSkillPaths = (params.skillPaths ?? [])
      .map((p) => p.trim())
      .filter((p) => Boolean(p) && existsSync(p))

    const resourceLoader = new DefaultResourceLoader({
      cwd: params.cwd,
      agentDir: params.agentDir,
      settingsManager,
      noThemes: true,
      noSkills: true,
      noContextFiles: params.noContextFiles ?? false,
      additionalSkillPaths:
        validSkillPaths.length > 0 ? validSkillPaths : undefined,
      systemPromptOverride: params.systemPrompt?.trim()
        ? () => params.systemPrompt!.trim()
        : undefined,
      appendSystemPrompt: params.systemPromptAdditions?.length
        ? params.systemPromptAdditions
        : undefined,
      agentsFilesOverride: params.getGlobalAgentsFile
        ? (current) => {
            const globalAgentsFile = params.getGlobalAgentsFile!()
            const globalPath = globalAgentsFile.path
            const globalKey = normalizePathKey(globalPath)
            const filtered = current.agentsFiles.filter(
              (f) => normalizePathKey(f.path) !== globalKey
            )
            const trimmed = globalAgentsFile.content.trim()
            if (!trimmed) {
              return { agentsFiles: filtered }
            }
            return {
              agentsFiles: [
                { path: globalPath, content: globalAgentsFile.content },
                ...filtered
              ]
            }
          }
        : undefined
    })
    await resourceLoader.reload()

    const resolvedModel = params.model
      ? params.modelRuntime.findModel(params.model.providerId, params.model.modelId)
      : undefined

    const customTools = (params.customTools ?? []).map((t) =>
      wrapAppTool(t, params.sessionId)
    )

    const { session } = await createAgentSession({
      cwd: params.cwd,
      agentDir: params.agentDir,
      modelRuntime: params.modelRuntime.raw,
      model: resolvedModel,
      thinkingLevel: params.thinkingLevel ?? 'medium',
      tools: params.tools && params.tools.length > 0 ? params.tools : undefined,
      excludeTools:
        params.excludeTools && params.excludeTools.length > 0
          ? params.excludeTools
          : undefined,
      customTools: customTools.length > 0 ? customTools : undefined,
      resourceLoader,
      sessionManager,
      settingsManager
    })

    const handle = new PiSessionHandle(params.sessionId, session, params.callbacks)

    await session.bindExtensions({
      uiContext: createExtensionUIContext(params.callbacks),
      mode: 'rpc',
      onError: (err) => {
        params.callbacks.onNotify(
          `扩展执行异常 (${err.extensionPath}): ${err.error}`,
          'error'
        )
      }
    })

    return handle
  }

  get sessionFile(): string | undefined {
    return this.session.sessionFile
  }

  get isStreaming(): boolean {
    return this.session.isStreaming
  }

  get lastRunStatus(): { hadError: boolean; wasAborted: boolean } {
    return {
      hadError: this.hadError,
      wasAborted: this.wasAborted
    }
  }

  get currentModel(): { provider: string; id: string; name: string } | undefined {
    const m = this.session.model
    if (!m) return undefined
    return (
      this.callbacks.resolveModelDisplay?.(m.provider, m.id) ?? {
        provider: m.provider,
        id: m.id,
        name: m.name || m.id
      }
    )
  }

  get thinkingLevel(): ThinkingLevel {
    return this.session.thinkingLevel as ThinkingLevel
  }

  getHistoryMessages(): ChatMessage[] {
    return reconstructMessagesFromEntries(
      this.session.sessionManager.getBranch(),
      this.callbacks.resolveModelDisplay
    )
  }

  getLiveMessages(): ChatMessage[] {
    const branch = this.session.sessionManager.getBranch()
    if (!this.activeMessageId || !this.activeLiveMessage) {
      return reconstructMessagesFromEntries(
        branch,
        this.callbacks.resolveModelDisplay
      )
    }
    const baseEntries =
      this.activeTurnBranchBaseLen !== null
        ? branch.slice(0, Math.min(this.activeTurnBranchBaseLen, branch.length))
        : branch
    const messages = reconstructMessagesFromEntries(
      baseEntries,
      this.callbacks.resolveModelDisplay
    )
    const liveAssistant = this.cloneActiveLiveMessage()
    if (liveAssistant) {
      messages.push(liveAssistant)
    }
    return messages
  }

  getUsage(): SessionUsage {
    const stats = this.session.getSessionStats()
    const ctxUsage = this.session.getContextUsage()
    const contextWindow =
      ctxUsage?.contextWindow ?? this.session.model?.contextWindow ?? 200000
    const contextUsed = ctxUsage?.tokens ?? stats.tokens.total ?? 0
    return {
      inputTokens: stats.tokens.input,
      outputTokens: stats.tokens.output,
      cacheReadTokens: stats.tokens.cacheRead,
      cacheWriteTokens: stats.tokens.cacheWrite,
      costUsd: Number(stats.cost.toFixed(6)),
      contextUsed,
      contextWindow
    }
  }

  private toQueuedMessage(entry: PendingQueueEntry): QueuedMessage {
    return {
      id: entry.id,
      mode: entry.mode,
      content: entry.content,
      attachments: entry.attachments?.length ? entry.attachments : undefined,
      createdAt: entry.createdAt
    }
  }

  getQueuedMessages(): QueuedMessage[] {
    return [
      ...this.pendingSteers
        .filter((entry) => entry.deliveryMode !== 'background_task')
        .map((entry) => this.toQueuedMessage(entry)),
      ...this.pendingFollowUps.map((entry) => this.toQueuedMessage(entry))
    ]
  }

  private emitQueueState(): void {
    this.callbacks.onEvent({
      type: 'session.queue',
      sessionId: this.id,
      queue: this.getQueuedMessages()
    })
  }

  async prompt(text: string, attachments?: Attachment[]): Promise<void> {
    const { images, fileNotes } = parseAttachments(attachments)
    const fullText =
      fileNotes.length > 0 ? `${text}\n\n${fileNotes.join('\n')}` : text
    await this.session.prompt(fullText, {
      images: images.length > 0 ? images : undefined,
      source: 'rpc'
    })
  }

  async steer(
    text: string,
    attachments?: Attachment[],
    opts?: {
      deliveryMode?: 'steer' | 'background_task'
      displayContent?: string
    }
  ): Promise<QueuedMessage | null> {
    const { images, fileNotes } = parseAttachments(attachments)
    const fullText =
      fileNotes.length > 0 ? `${text}\n\n${fileNotes.join('\n')}` : text
    const cleanDisplay =
      opts?.displayContent ??
      (text
        .replace(/^<feishu_context_preamble>[\s\S]*?<\/feishu_context_preamble>\s*/u, '')
        .trimStart() ||
        text)
    const deliveryMode = opts?.deliveryMode ?? 'steer'
    const entry: PendingQueueEntry = {
      id: `msg-u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      mode: 'steer',
      deliveryMode,
      content: cleanDisplay,
      fullText,
      attachments: attachments?.length ? attachments : undefined,
      createdAt: Date.now()
    }
    this.pendingSteers.push(entry)
    try {
      const disposition = await this.session.steer(
        fullText,
        images.length > 0 ? images : undefined,
        { source: 'rpc' }
      )
      if (disposition !== 'queued') {
        const idx = this.pendingSteers.findIndex((item) => item.id === entry.id)
        if (idx !== -1) this.pendingSteers.splice(idx, 1)
        this.emitQueueState()
        return null
      }
      this.emitQueueState()
      return deliveryMode === 'background_task' ? null : this.toQueuedMessage(entry)
    } catch (err) {
      const idx = this.pendingSteers.findIndex((item) => item.id === entry.id)
      if (idx !== -1) this.pendingSteers.splice(idx, 1)
      this.emitQueueState()
      throw err
    }
  }

  async followUp(
    text: string,
    attachments?: Attachment[]
  ): Promise<QueuedMessage | null> {
    const { images, fileNotes } = parseAttachments(attachments)
    const fullText =
      fileNotes.length > 0 ? `${text}\n\n${fileNotes.join('\n')}` : text
    const cleanDisplay = text
      .replace(/^<feishu_context_preamble>[\s\S]*?<\/feishu_context_preamble>\s*/u, '')
      .trimStart()
    const entry: PendingQueueEntry = {
      id: `msg-u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      mode: 'follow_up',
      content: cleanDisplay || text,
      fullText,
      attachments: attachments?.length ? attachments : undefined,
      createdAt: Date.now()
    }
    this.pendingFollowUps.push(entry)
    try {
      const disposition = await this.session.followUp(
        fullText,
        images.length > 0 ? images : undefined,
        { source: 'rpc' }
      )
      if (disposition !== 'queued') {
        const idx = this.pendingFollowUps.findIndex((item) => item.id === entry.id)
        if (idx !== -1) this.pendingFollowUps.splice(idx, 1)
        this.emitQueueState()
        return null
      }
      this.emitQueueState()
      return this.toQueuedMessage(entry)
    } catch (err) {
      const idx = this.pendingFollowUps.findIndex((item) => item.id === entry.id)
      if (idx !== -1) this.pendingFollowUps.splice(idx, 1)
      this.emitQueueState()
      throw err
    }
  }

  async removeQueuedMessage(queueId: string): Promise<QueuedMessage | null> {
    const steerIdx = this.pendingSteers.findIndex(
      (item) => item.id === queueId && item.deliveryMode !== 'background_task'
    )
    if (steerIdx !== -1) {
      const [removed] = this.pendingSteers.splice(steerIdx, 1)
      await this.rebuildSdkQueues()
      this.emitQueueState()
      return this.toQueuedMessage(removed)
    }
    const idx = this.pendingFollowUps.findIndex((item) => item.id === queueId)
    if (idx === -1) return null
    const [removed] = this.pendingFollowUps.splice(idx, 1)
    await this.rebuildSdkQueues()
    this.emitQueueState()
    return this.toQueuedMessage(removed)
  }

  private async rebuildSdkQueues(): Promise<void> {
    this.isUpdatingQueue = true
    try {
      this.session.clearQueue()
      this.lastSdkSteeringCount = 0
      this.lastSdkFollowUpCount = 0
      for (const s of this.pendingSteers) {
        const { images } = parseAttachments(s.attachments)
        await this.session.steer(
          s.fullText,
          images.length > 0 ? images : undefined,
          { source: 'rpc' }
        )
      }
      for (const f of this.pendingFollowUps) {
        const { images } = parseAttachments(f.attachments)
        await this.session.followUp(
          f.fullText,
          images.length > 0 ? images : undefined,
          { source: 'rpc' }
        )
      }
      this.lastSdkSteeringCount = this.session.getSteeringMessages().length
      this.lastSdkFollowUpCount = this.session.getFollowUpMessages().length
    } finally {
      this.isUpdatingQueue = false
    }
  }

  async abort(): Promise<void> {
    this.wasAborted = true
    this.pendingErrorMessage = null
    this.clearQueue()
    await this.session.abort()
  }

  clearQueue(): void {
    this.isUpdatingQueue = true
    try {
      this.session.clearQueue()
      this.pendingSteers = []
      this.deliveringSteers = []
      this.pendingSteerDeliveries = 0
      this.pendingFollowUps = []
      this.deliveringFollowUps = []
      this.pendingFollowUpDeliveries = 0
      this.lastSdkSteeringCount = 0
      this.lastSdkFollowUpCount = 0
    } finally {
      this.isUpdatingQueue = false
    }
    this.emitQueueState()
  }

  findUserMessageEntry(opts: {
    entryId?: string
    messageId?: string
    userMessageIndex?: number
  }): { entry: SessionEntry; index: number; text: string } | null {
    const branch = this.session.sessionManager.getBranch()
    const userEntries: Array<{ entry: SessionEntry; index: number }> = []
    for (const entry of branch) {
      if (
        entry.type === 'message' &&
        (entry.message as unknown as Record<string, unknown>).role === 'user'
      ) {
        userEntries.push({ entry, index: userEntries.length })
      }
    }
    if (userEntries.length === 0) return null

    const extractText = (entry: SessionEntry): string => {
      if (entry.type !== 'message') return ''
      const msg = entry.message as unknown as Record<string, unknown>
      return extractTextFromContent(msg.content)
        .replace(/^<feishu_context_preamble>[\s\S]*?<\/feishu_context_preamble>\s*/u, '')
        .trimStart()
    }

    if (opts.entryId) {
      const byEntry = userEntries.find((u) => u.entry.id === opts.entryId)
      if (byEntry) return { ...byEntry, text: extractText(byEntry.entry) }
    }
    if (opts.messageId && opts.messageId.startsWith('msg-u-')) {
      const candidateId = opts.messageId.slice('msg-u-'.length)
      const byMsgId = userEntries.find((u) => u.entry.id === candidateId)
      if (byMsgId) return { ...byMsgId, text: extractText(byMsgId.entry) }
    }
    if (
      typeof opts.userMessageIndex === 'number' &&
      opts.userMessageIndex >= 0 &&
      opts.userMessageIndex < userEntries.length
    ) {
      const byIdx = userEntries[opts.userMessageIndex]
      return { ...byIdx, text: extractText(byIdx.entry) }
    }
    return null
  }

  async setModel(modelRuntime: PiModelRuntimeAdapter, providerId: string, modelId: string): Promise<void> {
    const model = modelRuntime.findModel(providerId, modelId)
    if (!model) {
      throw new Error(`未找到模型 ${providerId}/${modelId}，请先在设置中配置该供应商与模型。`)
    }
    await this.session.setModel(model, { persist: false })
  }

  setThinkingLevel(level: ThinkingLevel): void {
    this.session.setThinkingLevel(level, { persist: false })
  }

  async compact(customInstructions?: string): Promise<void> {
    await this.session.compact(customInstructions?.trim() || undefined)
  }

  rename(title: string): void {
    this.session.setSessionName(title)
  }

  getStats(cwd: string): SessionStatsSnapshot {
    const stats = this.session.getSessionStats()
    const ctxUsage = this.session.getContextUsage()
    const contextWindow =
      ctxUsage?.contextWindow ?? this.session.model?.contextWindow ?? 200000
    const contextUsed = ctxUsage?.tokens ?? stats.tokens.total ?? 0
    return {
      sessionId: this.id,
      sessionFile: stats.sessionFile,
      sessionName: this.session.sessionManager.getSessionName(),
      cwd,
      model: this.currentModel,
      thinkingLevel: this.thinkingLevel,
      userMessages: stats.userMessages,
      assistantMessages: stats.assistantMessages,
      toolCalls: stats.toolCalls,
      toolResults: stats.toolResults,
      totalMessages: stats.totalMessages,
      tokens: {
        input: stats.tokens.input,
        output: stats.tokens.output,
        cacheRead: stats.tokens.cacheRead,
        cacheWrite: stats.tokens.cacheWrite,
        total: stats.tokens.total
      },
      costUsd: Number(stats.cost.toFixed(6)),
      contextUsed,
      contextWindow
    }
  }

  getUserMessagesForForking(): ForkCandidateMessage[] {
    return this.session.getUserMessagesForForking()
  }

  getLeafId(): string | null {
    return this.session.sessionManager.getLeafId()
  }

  getEntry(entryId: string): SessionEntry | undefined {
    return this.session.sessionManager.getEntry(entryId)
  }

  getTreeSnapshot(): SessionTreeSnapshot {
    const sm = this.session.sessionManager
    const realLeafId = sm.getLeafId()
    const branchEntries = sm.getBranch()
    const activeBranchIds = new Set(branchEntries.map((e) => e.id))

    const isDisplayableEntry = (entry: SessionEntry): boolean => {
      if (entry.type === 'compaction' || entry.type === 'branch_summary') return true
      if (entry.type === 'custom_message') return Boolean(entry.display)
      if (entry.type === 'message') {
        const msg = entry.message as unknown as Record<string, unknown>
        return msg.role === 'user' || msg.role === 'assistant'
      }
      return false
    }

    // Find the deepest displayable entry along the active branch to mark as active leaf
    let effectiveLeafId: string | null = realLeafId
    if (realLeafId) {
      const realEntry = sm.getEntry(realLeafId)
      if (!realEntry || !isDisplayableEntry(realEntry)) {
        for (let i = branchEntries.length - 1; i >= 0; i--) {
          if (isDisplayableEntry(branchEntries[i])) {
            effectiveLeafId = branchEntries[i].id
            break
          }
        }
      }
    }

    const summarizeEntry = (entry: SessionEntry): { role?: string; preview: string } => {
      if (entry.type === 'compaction') {
        return {
          role: 'compaction',
          preview: entry.summary
            ? `上下文压缩：${entry.summary.replace(/\s+/g, ' ').slice(0, 120)}`
            : '上下文压缩节点'
        }
      }
      if (entry.type === 'branch_summary') {
        return {
          role: 'branch_summary',
          preview: entry.summary
            ? `分支摘要：${entry.summary.replace(/\s+/g, ' ').slice(0, 120)}`
            : '分支摘要节点'
        }
      }
      if (entry.type === 'custom_message') {
        const text = extractTextFromContent(entry.content).replace(/\s+/g, ' ').trim()
        return {
          role: 'custom',
          preview: text.slice(0, 120) || `[${entry.customType}]`
        }
      }
      if (entry.type === 'message') {
        const msg = entry.message as unknown as Record<string, unknown>
        const role = String(msg.role ?? '')
        if (role === 'user') {
          const text = extractTextFromContent(msg.content)
            .replace(/^<feishu_context_preamble>[\s\S]*?<\/feishu_context_preamble>\s*/u, '')
            .replace(/\s+/g, ' ')
            .trim()
          return { role: 'user', preview: text.slice(0, 140) || '(空消息)' }
        }
        if (role === 'assistant') {
          const content = Array.isArray(msg.content) ? msg.content : []
          const texts: string[] = []
          const tools: string[] = []
          for (const item of content) {
            if (!item || typeof item !== 'object') continue
            const rec = item as Record<string, unknown>
            if (rec.type === 'text' && typeof rec.text === 'string' && rec.text.trim()) {
              texts.push(rec.text.trim())
            } else if (rec.type === 'toolCall' && typeof rec.name === 'string') {
              tools.push(rec.name)
            }
          }
          const combined = texts.join(' ').replace(/\s+/g, ' ').trim()
          if (combined) {
            return { role: 'assistant', preview: combined.slice(0, 140) }
          }
          if (tools.length > 0) {
            return { role: 'assistant', preview: `调用工具：${tools.join(', ')}` }
          }
          return { role: 'assistant', preview: '(助手回复)' }
        }
      }
      return { preview: entry.type }
    }

    const convertNodes = (nodes: SessionTreeNode[]): SessionTreeNodeItem[] => {
      const result: SessionTreeNodeItem[] = []
      for (const node of nodes) {
        const childItems = convertNodes(node.children)
        if (!isDisplayableEntry(node.entry)) {
          result.push(...childItems)
          continue
        }
        const { role, preview } = summarizeEntry(node.entry)
        result.push({
          id: node.entry.id,
          parentId: node.entry.parentId,
          type: node.entry.type,
          role,
          preview,
          timestamp: node.entry.timestamp,
          label: node.label,
          isActiveLeaf: node.entry.id === effectiveLeafId,
          isOnActiveBranch: activeBranchIds.has(node.entry.id),
          children: childItems
        })
      }
      return result
    }

    return {
      sessionId: this.id,
      leafId: effectiveLeafId,
      roots: convertNodes(sm.getTree())
    }
  }

  async navigateTree(
    targetId: string,
    options?: { summarize?: boolean; customInstructions?: string }
  ): Promise<{ editorText?: string; cancelled: boolean; aborted?: boolean }> {
    const res = await this.session.navigateTree(targetId, {
      summarize: options?.summarize,
      customInstructions: options?.customInstructions?.trim() || undefined
    })
    return {
      editorText: res.editorText,
      cancelled: res.cancelled,
      aborted: res.aborted
    }
  }

  setEntryLabel(entryId: string, label?: string): void {
    this.session.sessionManager.appendLabelChange(
      entryId,
      label?.trim() ? label.trim() : undefined
    )
  }

  async exportSession(
    outputPath?: string,
    themeName: 'light' | 'dark' = 'dark'
  ): Promise<ExportSessionResult> {
    if (outputPath && outputPath.toLowerCase().endsWith('.jsonl')) {
      const filePath = this.session.exportToJsonl(outputPath)
      return { filePath, format: 'jsonl' }
    }
    try {
      initTheme(themeName, false)
    } catch {
      // ignore if theme init falls back to default
    }
    const filePath = await this.session.exportToHtml(outputPath, { themeName })
    return { filePath, format: 'html' }
  }

  getDynamicCommands(): PiDynamicSlashCommand[] {
    const commands: PiDynamicSlashCommand[] = []
    const seen = new Set<string>()

    for (const cmd of this.session.extensionRunner.getRegisteredCommands()) {
      const key = cmd.invocationName.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      commands.push({
        name: cmd.invocationName,
        description: cmd.description || 'Pi Extension 命令',
        source: 'extension'
      })
    }

    for (const tpl of this.session.promptTemplates) {
      const key = tpl.name.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      commands.push({
        name: tpl.name,
        description: tpl.description || 'Pi Prompt 模板',
        argumentHint: (tpl as { argumentHint?: string }).argumentHint,
        source: 'prompt'
      })
    }

    for (const skill of this.session.resourceLoader.getSkills().skills) {
      const name = `skill:${skill.name}`
      const key = name.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      commands.push({
        name,
        description: skill.description || `调用 Skill：${skill.name}`,
        source: 'skill'
      })
    }

    return commands
  }

  async reload(): Promise<void> {
    await this.session.reload()
  }

  getCallableToolNames(): string[] {
    return this.session.agent.state.tools.map((tool) => tool.name)
  }

  validateToolForDirectExecution(
    toolName: string,
    rawArgs: Record<string, unknown>
  ): { ok: true; preparedArgs: Record<string, unknown> } | { ok: false; error: string } {
    const tool = this.session.agent.state.tools.find((t) => t.name === toolName)
    if (!tool) {
      return {
        ok: false,
        error: `未找到名为 "${toolName}" 的可用工具。当前可用工具：${this.getCallableToolNames().join(', ') || '(无)'}`
      }
    }
    let prepared: unknown = rawArgs
    if (typeof tool.prepareArguments === 'function') {
      try {
        prepared = tool.prepareArguments(rawArgs)
      } catch (err) {
        return {
          ok: false,
          error: `工具 "${toolName}" 参数预处理失败：${err instanceof Error ? err.message : String(err)}`
        }
      }
    }
    if (!prepared || typeof prepared !== 'object' || Array.isArray(prepared)) {
      return {
        ok: false,
        error: `工具 "${toolName}" 的 args 必须是 JSON 对象。`
      }
    }
    const preparedObj = prepared as Record<string, unknown>
    const schema = tool.parameters as
      | { required?: string[]; properties?: Record<string, unknown> }
      | undefined
    if (Array.isArray(schema?.required)) {
      const missing = schema.required.filter(
        (key) => preparedObj[key] === undefined || preparedObj[key] === null
      )
      if (missing.length > 0) {
        return {
          ok: false,
          error: `工具 "${toolName}" 缺少必填参数：${missing.join(', ')}`
        }
      }
    }
    return { ok: true, preparedArgs: preparedObj }
  }

  async executeToolDirect(
    toolName: string,
    rawArgs: Record<string, unknown>,
    opts: {
      toolCallId: string
      signal?: AbortSignal
      onProgress?: (text: string) => void
    }
  ): Promise<DirectToolExecutionResult> {
    const validation = this.validateToolForDirectExecution(toolName, rawArgs)
    if (!validation.ok) {
      return {
        text: validation.error,
        isError: true
      }
    }
    const tool = this.session.agent.state.tools.find((t) => t.name === toolName)
    if (!tool) {
      return {
        text: `未找到名为 "${toolName}" 的可用工具。`,
        isError: true
      }
    }

    try {
      const result = await tool.execute(
        opts.toolCallId,
        validation.preparedArgs,
        opts.signal,
        (partialResult) => {
          if (!opts.onProgress) return
          const { text } = extractToolResultText(partialResult)
          opts.onProgress(text)
        }
      )
      const { text } = extractToolResultText(result)
      const images = extractImagesFromContent(result?.content)
      return {
        text,
        images: images.length > 0 ? images : undefined,
        details: result?.details,
        isError: result?.isError === true
      }
    } catch (err) {
      return {
        text: err instanceof Error ? err.message : String(err),
        isError: true
      }
    }
  }

  async continueIfQueued(): Promise<void> {
    if (!this.session.isStreaming && this.session.agent.hasQueuedMessages()) {
      await this.session.agent.continue()
    }
  }

  dispose(): void {
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.session.dispose()
  }

  private resetActiveMessageState(): void {
    this.activeMessageId = null
    this.activeLiveMessage = null
    this.activeBlocksById.clear()
    this.activeTurnBranchBaseLen = null
    this.hasAssistantContentInActiveMessage = false
  }

  private markActiveTurnBranchBase(): void {
    if (this.activeTurnBranchBaseLen === null) {
      this.activeTurnBranchBaseLen = this.session.sessionManager.getBranch().length
    }
  }

  private finishStreamingBlocksInActiveMessage(): void {
    if (!this.activeLiveMessage) return
    for (const b of this.activeLiveMessage.blocks) {
      if ((b.type === 'thinking' || b.type === 'text') && b.isStreaming) {
        b.isStreaming = false
      }
    }
  }

  private pushActiveBlock(block: AssistantBlock): void {
    if (!this.activeLiveMessage) return
    this.activeLiveMessage.blocks.push(block)
    this.activeBlocksById.set(block.blockId, block)
  }

  private cloneActiveLiveMessage(): AssistantMessage | null {
    if (!this.activeLiveMessage) return null
    return {
      ...this.activeLiveMessage,
      model: this.activeLiveMessage.model
        ? { ...this.activeLiveMessage.model }
        : undefined,
      blocks: this.activeLiveMessage.blocks.map((b) =>
        b.type === 'tool_call'
          ? {
              ...b,
              args: { ...b.args },
              meta: b.meta ? { ...b.meta } : undefined
            }
          : { ...b }
      )
    }
  }

  private ensureActiveMessage(): string {
    if (!this.activeMessageId) {
      this.activeMessageId = `msg-a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
      this.hasAssistantContentInActiveMessage = false
      this.activeTurnBranchBaseLen = null
      this.activeBlocksById.clear()
      this.activeLiveMessage = {
        id: this.activeMessageId,
        role: 'assistant',
        model: this.currentModel,
        blocks: [],
        createdAt: Date.now()
      }
      this.callbacks.onEvent({
        type: 'turn.start',
        sessionId: this.id,
        messageId: this.activeMessageId,
        model: this.currentModel
      })
    }
    return this.activeMessageId
  }

  private attachListeners(): void {
    this.unsubscribe = this.session.subscribe((event: AgentSessionEvent) => {
      switch (event.type) {
        case 'agent_start': {
          this.hadError = false
          this.pendingErrorMessage = null
          this.wasAborted = false
          this.hasAssistantContentInActiveMessage = false
          this.pendingSteerDeliveries = 0
          this.pendingFollowUpDeliveries = 0
          this.blockIdsByIndex.clear()
          this.toolBlockIds.clear()
          this.callbacks.onEvent({
            type: 'session.status',
            sessionId: this.id,
            status: 'streaming',
            statusText: 'Thinking & planning...'
          })
          this.ensureActiveMessage()
          break
        }

        case 'queue_update': {
          if (this.isUpdatingQueue) {
            break
          }
          const nextSteerCount = event.steering.length
          const nextFollowUpCount = event.followUp.length

          const steerDequeued = this.lastSdkSteeringCount - nextSteerCount
          if (steerDequeued > 0) {
            this.pendingSteerDeliveries += steerDequeued
            const moved = this.pendingSteers.splice(
              0,
              Math.min(steerDequeued, this.pendingSteers.length)
            )
            this.deliveringSteers.push(...moved)
          }

          const followUpDequeued = this.lastSdkFollowUpCount - nextFollowUpCount
          if (followUpDequeued > 0) {
            this.pendingFollowUpDeliveries += followUpDequeued
            const moved = this.pendingFollowUps.splice(
              0,
              Math.min(followUpDequeued, this.pendingFollowUps.length)
            )
            this.deliveringFollowUps.push(...moved)
          }

          this.lastSdkSteeringCount = nextSteerCount
          this.lastSdkFollowUpCount = nextFollowUpCount
          break
        }

        case 'message_start': {
          const msg = event.message as unknown as Record<string, unknown>
          if (msg.role === 'user') {
            const isSteer =
              this.deliveringSteers.length > 0 ||
              this.pendingSteerDeliveries > 0
            const isFollowUp =
              !isSteer &&
              (this.deliveringFollowUps.length > 0 ||
                this.pendingFollowUpDeliveries > 0)
            if (isSteer && this.pendingSteerDeliveries > 0) {
              this.pendingSteerDeliveries--
            } else if (isFollowUp && this.pendingFollowUpDeliveries > 0) {
              this.pendingFollowUpDeliveries--
            }
            if (
              this.activeMessageId &&
              (this.hasAssistantContentInActiveMessage || isSteer || isFollowUp)
            ) {
              this.callbacks.onEvent({
                type: 'turn.end',
                sessionId: this.id,
                messageId: this.activeMessageId,
                reason: 'done',
                continuation: isFollowUp ? 'follow_up' : 'steer'
              })
              this.resetActiveMessageState()
              this.blockIdsByIndex.clear()
              this.toolBlockIds.clear()
            }
            if (isSteer) {
              const delivered = this.deliveringSteers.shift()
              this.emitQueueState()
              if (delivered) {
                this.callbacks.onEvent({
                  type: 'message.user',
                  sessionId: this.id,
                  message: {
                    id: delivered.id,
                    role: 'user',
                    content: delivered.content,
                    attachments: delivered.attachments?.length
                      ? delivered.attachments
                      : undefined,
                    createdAt: delivered.createdAt,
                    deliveryMode: delivered.deliveryMode ?? 'steer'
                  }
                })
              }
            } else if (isFollowUp) {
              const delivered = this.deliveringFollowUps.shift()
              this.emitQueueState()
              if (delivered) {
                this.callbacks.onEvent({
                  type: 'message.user',
                  sessionId: this.id,
                  message: {
                    id: delivered.id,
                    role: 'user',
                    content: delivered.content,
                    attachments: delivered.attachments?.length
                      ? delivered.attachments
                      : undefined,
                    createdAt: delivered.createdAt,
                    deliveryMode: 'follow_up'
                  }
                })
              }
            }
          } else if (msg.role === 'assistant') {
            this.blockIdsByIndex.clear()
            this.ensureActiveMessage()
            this.markActiveTurnBranchBase()
            this.finishStreamingBlocksInActiveMessage()
            if (this.activeLiveMessage && this.currentModel) {
              this.activeLiveMessage.model = this.currentModel
            }
            this.hasAssistantContentInActiveMessage = true
          }
          break
        }

        case 'message_update': {
          const ev = event.assistantMessageEvent
          const messageId = this.ensureActiveMessage()
          this.markActiveTurnBranchBase()

          if (ev.type === 'thinking_start') {
            const blockId = `blk-thinking-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
            this.blockIdsByIndex.set(ev.contentIndex, {
              blockId,
              type: 'thinking',
              startedAt: Date.now()
            })
            this.pushActiveBlock({
              type: 'thinking',
              blockId,
              content: '',
              isStreaming: true
            })
            this.callbacks.onEvent({
              type: 'assistant.block.start',
              sessionId: this.id,
              messageId,
              blockId,
              blockType: 'thinking'
            })
          } else if (ev.type === 'thinking_delta') {
            let entry = this.blockIdsByIndex.get(ev.contentIndex)
            if (!entry || entry.type !== 'thinking') {
              const blockId = `blk-thinking-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
              entry = { blockId, type: 'thinking', startedAt: Date.now() }
              this.blockIdsByIndex.set(ev.contentIndex, entry)
              this.pushActiveBlock({
                type: 'thinking',
                blockId,
                content: '',
                isStreaming: true
              })
              this.callbacks.onEvent({
                type: 'assistant.block.start',
                sessionId: this.id,
                messageId,
                blockId,
                blockType: 'thinking'
              })
            }
            if (ev.delta) {
              const blk = this.activeBlocksById.get(entry.blockId)
              if (blk && blk.type === 'thinking') {
                blk.content += ev.delta
              }
              this.callbacks.onEvent({
                type: 'assistant.delta',
                sessionId: this.id,
                messageId,
                blockId: entry.blockId,
                blockType: 'thinking',
                delta: ev.delta
              })
            }
          } else if (ev.type === 'thinking_end') {
            const entry = this.blockIdsByIndex.get(ev.contentIndex)
            if (entry) {
              const durationMs = Math.max(100, Date.now() - entry.startedAt)
              const blk = this.activeBlocksById.get(entry.blockId)
              if (blk && blk.type === 'thinking') {
                blk.isStreaming = false
                blk.durationMs = durationMs
              }
              this.callbacks.onEvent({
                type: 'assistant.block.end',
                sessionId: this.id,
                messageId,
                blockId: entry.blockId,
                durationMs
              })
            }
          } else if (ev.type === 'text_start') {
            const blockId = `blk-text-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
            this.blockIdsByIndex.set(ev.contentIndex, {
              blockId,
              type: 'text',
              startedAt: Date.now()
            })
            this.pushActiveBlock({
              type: 'text',
              blockId,
              content: '',
              isStreaming: true
            })
            this.callbacks.onEvent({
              type: 'assistant.block.start',
              sessionId: this.id,
              messageId,
              blockId,
              blockType: 'text'
            })
          } else if (ev.type === 'text_delta') {
            let entry = this.blockIdsByIndex.get(ev.contentIndex)
            if (!entry || entry.type !== 'text') {
              const blockId = `blk-text-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
              entry = { blockId, type: 'text', startedAt: Date.now() }
              this.blockIdsByIndex.set(ev.contentIndex, entry)
              this.pushActiveBlock({
                type: 'text',
                blockId,
                content: '',
                isStreaming: true
              })
              this.callbacks.onEvent({
                type: 'assistant.block.start',
                sessionId: this.id,
                messageId,
                blockId,
                blockType: 'text'
              })
            }
            if (ev.delta) {
              const blk = this.activeBlocksById.get(entry.blockId)
              if (blk && blk.type === 'text') {
                blk.content += ev.delta
              }
              this.callbacks.onEvent({
                type: 'assistant.delta',
                sessionId: this.id,
                messageId,
                blockId: entry.blockId,
                blockType: 'text',
                delta: ev.delta
              })
            }
          } else if (ev.type === 'text_end') {
            const entry = this.blockIdsByIndex.get(ev.contentIndex)
            if (entry) {
              const blk = this.activeBlocksById.get(entry.blockId)
              if (blk && blk.type === 'text') {
                blk.isStreaming = false
              }
              this.callbacks.onEvent({
                type: 'assistant.block.end',
                sessionId: this.id,
                messageId,
                blockId: entry.blockId
              })
            }
          } else if (ev.type === 'error') {
            if (ev.reason === 'aborted') {
              this.wasAborted = true
              this.pendingErrorMessage = null
            } else {
              // Buffer error until agent_end confirms no auto-retry will run,
              // so a transient failure recovered by auto-retry doesn't leave a stale error card.
              this.pendingErrorMessage =
                ev.error?.errorMessage || this.pendingErrorMessage || '模型响应出错'
            }
          }
          break
        }

        case 'tool_execution_start': {
          const messageId = this.ensureActiveMessage()
          this.markActiveTurnBranchBase()
          this.hasAssistantContentInActiveMessage = true
          const blockId = `blk-tool-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
          const args =
            event.args && typeof event.args === 'object'
              ? (event.args as Record<string, unknown>)
              : {}
          this.toolBlockIds.set(event.toolCallId, blockId)
          this.pushActiveBlock({
            type: 'tool_call',
            blockId,
            toolCallId: event.toolCallId,
            toolName: event.toolName,
            args: { ...args },
            status: 'running',
            partialOutput: '',
            startedAt: Date.now()
          })
          this.callbacks.onEvent({
            type: 'session.status',
            sessionId: this.id,
            status: 'streaming',
            statusText: `Running ${event.toolName}...`
          })
          this.callbacks.onEvent({
            type: 'tool.start',
            sessionId: this.id,
            messageId,
            blockId,
            toolCallId: event.toolCallId,
            toolName: event.toolName,
            args
          })
          break
        }

        case 'tool_execution_update': {
          const messageId = this.ensureActiveMessage()
          const blockId = this.toolBlockIds.get(event.toolCallId)
          if (blockId) {
            const { text } = extractToolResultText(event.partialResult)
            const blk = this.activeBlocksById.get(blockId)
            if (blk && blk.type === 'tool_call') {
              blk.partialOutput = text
            }
            this.callbacks.onEvent({
              type: 'tool.update',
              sessionId: this.id,
              messageId,
              blockId,
              toolCallId: event.toolCallId,
              partialOutput: text,
              mode: 'replace'
            })
          }
          break
        }

        case 'tool_execution_end': {
          const messageId = this.ensureActiveMessage()
          const blockId = this.toolBlockIds.get(event.toolCallId)
          if (blockId) {
            const { text, meta } = extractToolResultText(event.result)
            const status = this.wasAborted
              ? 'aborted'
              : event.isError
                ? 'error'
                : 'success'
            const blk = this.activeBlocksById.get(blockId)
            if (blk && blk.type === 'tool_call') {
              blk.status = status
              blk.result = event.result
              blk.resultText = text
              blk.isError = event.isError
              blk.meta = meta
              blk.endedAt = Date.now()
            }
            this.callbacks.onEvent({
              type: 'tool.end',
              sessionId: this.id,
              messageId,
              blockId,
              toolCallId: event.toolCallId,
              status,
              result: event.result,
              resultText: text,
              isError: event.isError,
              meta
            })
          }
          break
        }

        case 'message_end': {
          const msg = event.message as unknown as Record<string, unknown>
          if (msg.role === 'assistant') {
            if (msg.stopReason === 'aborted') {
              this.wasAborted = true
              this.pendingErrorMessage = null
            } else if (
              msg.stopReason === 'error' &&
              typeof msg.errorMessage === 'string' &&
              msg.errorMessage
            ) {
              this.pendingErrorMessage = msg.errorMessage
            } else if (msg.stopReason !== 'error') {
              this.pendingErrorMessage = null
            }
            this.callbacks.onEvent({
              type: 'session.usage',
              sessionId: this.id,
              usage: this.getUsage()
            })
          }
          break
        }

        case 'agent_end': {
          this.blockIdsByIndex.clear()
          this.toolBlockIds.clear()
          this.callbacks.onEvent({
            type: 'session.usage',
            sessionId: this.id,
            usage: this.getUsage()
          })
          // If Pi SDK scheduled an auto-retry, keep the turn alive and suppress the transient error card
          if (event.willRetry) {
            this.finishStreamingBlocksInActiveMessage()
            break
          }
          if (this.pendingErrorMessage && !this.wasAborted && !this.hadError) {
            this.hadError = true
            this.callbacks.onEvent({
              type: 'session.error',
              sessionId: this.id,
              message: this.pendingErrorMessage
            })
          }
          this.pendingErrorMessage = null
          if (this.activeMessageId) {
            this.callbacks.onEvent({
              type: 'turn.end',
              sessionId: this.id,
              messageId: this.activeMessageId,
              reason: this.wasAborted ? 'aborted' : this.hadError ? 'error' : 'done'
            })
            this.resetActiveMessageState()
          }
          this.callbacks.onEvent({
            type: 'session.status',
            sessionId: this.id,
            status: 'idle',
            statusText: this.wasAborted ? '已中止本次生成' : 'Ready'
          })
          break
        }

        case 'agent_settled': {
          if (
            this.pendingErrorMessage &&
            !this.hadError &&
            !this.wasAborted &&
            !event.aborted
          ) {
            this.hadError = true
            this.callbacks.onEvent({
              type: 'session.error',
              sessionId: this.id,
              message: this.pendingErrorMessage
            })
          }
          this.pendingErrorMessage = null
          if (this.activeMessageId) {
            this.callbacks.onEvent({
              type: 'turn.end',
              sessionId: this.id,
              messageId: this.activeMessageId,
              reason:
                event.aborted || this.wasAborted
                  ? 'aborted'
                  : this.hadError
                    ? 'error'
                    : 'done'
            })
            this.resetActiveMessageState()
          }
          this.blockIdsByIndex.clear()
          this.toolBlockIds.clear()
          this.callbacks.onEvent({
            type: 'session.usage',
            sessionId: this.id,
            usage: this.getUsage()
          })
          this.callbacks.onEvent({
            type: 'session.status',
            sessionId: this.id,
            status: 'idle',
            statusText: event.aborted || this.wasAborted ? '已中止本次生成' : 'Ready'
          })
          if (
            this.pendingFollowUps.length > 0 ||
            this.pendingSteers.length > 0 ||
            this.deliveringSteers.length > 0 ||
            this.deliveringFollowUps.length > 0 ||
            this.session.pendingMessageCount > 0
          ) {
            this.clearQueue()
          }
          break
        }

        case 'compaction_start': {
          this.callbacks.onEvent({
            type: 'session.status',
            sessionId: this.id,
            status: 'compacting',
            statusText: '正在压缩历史上下文...'
          })
          this.callbacks.onEvent({
            type: 'session.compaction',
            sessionId: this.id,
            phase: 'start'
          })
          break
        }

        case 'compaction_end': {
          this.callbacks.onEvent({
            type: 'session.compaction',
            sessionId: this.id,
            phase: 'end',
            summary: event.result?.summary
          })
          this.callbacks.onEvent({
            type: 'session.usage',
            sessionId: this.id,
            usage: this.getUsage()
          })
          const stillRunning =
            Boolean(event.willRetry) ||
            this.session.isStreaming ||
            Boolean(this.activeMessageId)
          this.callbacks.onEvent({
            type: 'session.status',
            sessionId: this.id,
            status: stillRunning ? 'streaming' : 'idle',
            statusText: stillRunning
              ? event.aborted
                ? '已取消压缩，继续执行中...'
                : '上下文已压缩，继续执行中...'
              : event.aborted
                ? '已取消压缩'
                : 'Context compacted'
          })
          break
        }

        case 'auto_retry_start': {
          this.hadError = false
          this.pendingErrorMessage = null
          const retrySec = Math.max(1, Math.round((event.delayMs ?? 1000) / 1000))
          this.callbacks.onEvent({
            type: 'session.status',
            sessionId: this.id,
            status: 'streaming',
            statusText: `重试中 (${event.attempt}/${event.maxAttempts} · ${retrySec}s)...`
          })
          this.callbacks.onNotify(
            `请求暂时失败，${retrySec}s 后进行第 ${event.attempt}/${event.maxAttempts} 次重试：${event.errorMessage}`,
            'warning'
          )
          break
        }

        case 'auto_retry_end': {
          if (event.success) {
            this.hadError = false
            this.pendingErrorMessage = null
            break
          }
          this.pendingErrorMessage = null
          if (this.wasAborted) {
            if (this.activeMessageId) {
              this.callbacks.onEvent({
                type: 'turn.end',
                sessionId: this.id,
                messageId: this.activeMessageId,
                reason: 'aborted'
              })
              this.resetActiveMessageState()
            }
            this.callbacks.onEvent({
              type: 'session.status',
              sessionId: this.id,
              status: 'idle',
              statusText: '已中止本次生成'
            })
            break
          }
          const finalErr = event.finalError || '模型请求重试失败'
          if (!this.hadError) {
            this.hadError = true
            this.callbacks.onEvent({
              type: 'session.error',
              sessionId: this.id,
              message: finalErr
            })
          }
          this.callbacks.onNotify(`自动重试失败：${finalErr}`, 'error')
          if (this.activeMessageId) {
            this.callbacks.onEvent({
              type: 'turn.end',
              sessionId: this.id,
              messageId: this.activeMessageId,
              reason: 'error'
            })
            this.resetActiveMessageState()
          }
          this.callbacks.onEvent({
            type: 'session.status',
            sessionId: this.id,
            status: 'idle',
            statusText: 'Ready'
          })
          break
        }

        case 'session_info_changed': {
          if (event.name) {
            this.callbacks.onEvent({
              type: 'session.title',
              sessionId: this.id,
              title: event.name
            })
          }
          break
        }

        default:
          break
      }
    })
  }
}
