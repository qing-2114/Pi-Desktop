import { existsSync, readFileSync } from 'node:fs'
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  VERSION as PI_SDK_VERSION,
  type AgentSession,
  type AgentSessionEvent,
  type ExtensionUIContext,
  type ExtensionUIDialogOptions,
  type SessionEntry,
  type ToolDefinition
} from '@earendil-works/pi-coding-agent'
import type {
  AssistantMessage,
  Attachment,
  ChatMessage,
  SessionUsage,
  SystemNoticeMessage,
  ThinkingLevel,
  ToolCallBlock,
  UIRequestPayload,
  UIResponse,
  UserMessage
} from '../../shared/models'
import type { AppToolDefinition } from '../../shared/plugin-types'
import type { SessionEventPayload } from '../../shared/protocol'

export const PI_VERSION: string = PI_SDK_VERSION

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
  customTools?: AppToolDefinition[]
  systemPromptAdditions?: string[]
  globalAgentsFile?: { path: string; content: string }
  callbacks: PiSessionCallbacks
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
      return {
        content: [{ type: 'text', text: res.content }],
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

    if (entry.type !== 'message') continue
    const msg = entry.message as unknown as Record<string, unknown>
    const role = msg.role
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
      const userMsg: UserMessage = {
        id: `msg-u-${entry.id}`,
        role: 'user',
        content: text,
        attachments: attachments.length > 0 ? attachments : undefined,
        createdAt: ts,
        deliveryMode: 'normal'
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

export class PiSessionHandle {
  private unsubscribe?: () => void
  private activeMessageId: string | null = null
  private blockIdsByIndex = new Map<
    number,
    { blockId: string; type: 'thinking' | 'text'; startedAt: number }
  >()
  private toolBlockIds = new Map<string, string>()
  private hadError = false
  private wasAborted = false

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

    const resourceLoader = new DefaultResourceLoader({
      cwd: params.cwd,
      agentDir: params.agentDir,
      settingsManager,
      noThemes: true,
      appendSystemPrompt: params.systemPromptAdditions?.length
        ? params.systemPromptAdditions
        : undefined,
      agentsFilesOverride: params.globalAgentsFile
        ? (current) => {
            const globalPath = params.globalAgentsFile!.path
            const globalKey = normalizePathKey(globalPath)
            const filtered = current.agentsFiles.filter(
              (f) => normalizePathKey(f.path) !== globalKey
            )
            const trimmed = params.globalAgentsFile!.content.trim()
            if (!trimmed) {
              return { agentsFiles: filtered }
            }
            return {
              agentsFiles: [
                { path: globalPath, content: params.globalAgentsFile!.content },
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

  async prompt(text: string, attachments?: Attachment[]): Promise<void> {
    const { images, fileNotes } = parseAttachments(attachments)
    const fullText =
      fileNotes.length > 0 ? `${text}\n\n${fileNotes.join('\n')}` : text
    await this.session.prompt(fullText, {
      images: images.length > 0 ? images : undefined,
      source: 'rpc'
    })
  }

  async steer(text: string): Promise<void> {
    await this.session.steer(text, undefined, { source: 'rpc' })
  }

  async followUp(text: string): Promise<void> {
    await this.session.followUp(text, undefined, { source: 'rpc' })
  }

  async abort(): Promise<void> {
    this.wasAborted = true
    await this.session.abort()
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

  async compact(): Promise<void> {
    await this.session.compact()
  }

  rename(title: string): void {
    this.session.setSessionName(title)
  }

  dispose(): void {
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.session.dispose()
  }

  private ensureActiveMessage(): string {
    if (!this.activeMessageId) {
      this.activeMessageId = `msg-a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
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
          this.wasAborted = false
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

        case 'message_start': {
          const msg = event.message as unknown as Record<string, unknown>
          if (msg.role === 'assistant') {
            this.blockIdsByIndex.clear()
            this.ensureActiveMessage()
          }
          break
        }

        case 'message_update': {
          const ev = event.assistantMessageEvent
          const messageId = this.ensureActiveMessage()

          if (ev.type === 'thinking_start') {
            const blockId = `blk-thinking-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
            this.blockIdsByIndex.set(ev.contentIndex, {
              blockId,
              type: 'thinking',
              startedAt: Date.now()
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
              this.callbacks.onEvent({
                type: 'assistant.block.start',
                sessionId: this.id,
                messageId,
                blockId,
                blockType: 'thinking'
              })
            }
            if (ev.delta) {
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
              this.callbacks.onEvent({
                type: 'assistant.block.end',
                sessionId: this.id,
                messageId,
                blockId: entry.blockId,
                durationMs: Math.max(100, Date.now() - entry.startedAt)
              })
            }
          } else if (ev.type === 'text_start') {
            const blockId = `blk-text-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
            this.blockIdsByIndex.set(ev.contentIndex, {
              blockId,
              type: 'text',
              startedAt: Date.now()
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
              this.callbacks.onEvent({
                type: 'assistant.block.start',
                sessionId: this.id,
                messageId,
                blockId,
                blockType: 'text'
              })
            }
            if (ev.delta) {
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
            } else {
              this.hadError = true
              const errMsg = ev.error?.errorMessage || '模型响应出错'
              this.callbacks.onEvent({
                type: 'session.error',
                sessionId: this.id,
                message: errMsg
              })
            }
          }
          break
        }

        case 'tool_execution_start': {
          const messageId = this.ensureActiveMessage()
          const blockId = `blk-tool-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
          this.toolBlockIds.set(event.toolCallId, blockId)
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
            args:
              event.args && typeof event.args === 'object'
                ? (event.args as Record<string, unknown>)
                : {}
          })
          break
        }

        case 'tool_execution_update': {
          const messageId = this.ensureActiveMessage()
          const blockId = this.toolBlockIds.get(event.toolCallId)
          if (blockId) {
            const { text } = extractToolResultText(event.partialResult)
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
            } else if (
              msg.stopReason === 'error' &&
              typeof msg.errorMessage === 'string' &&
              msg.errorMessage &&
              !this.hadError
            ) {
              this.hadError = true
              this.callbacks.onEvent({
                type: 'session.error',
                sessionId: this.id,
                message: msg.errorMessage
              })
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
          // If Pi SDK scheduled an auto-retry, keep the turn alive until retry settles
          if (event.willRetry) {
            break
          }
          if (this.activeMessageId) {
            this.callbacks.onEvent({
              type: 'turn.end',
              sessionId: this.id,
              messageId: this.activeMessageId,
              reason: this.wasAborted ? 'aborted' : this.hadError ? 'error' : 'done'
            })
            this.activeMessageId = null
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
            this.activeMessageId = null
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
          this.callbacks.onEvent({
            type: 'session.status',
            sessionId: this.id,
            status: 'idle',
            statusText: event.aborted ? '已取消压缩' : 'Context compacted'
          })
          break
        }

        case 'auto_retry_start': {
          this.hadError = false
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
          if (!event.success) {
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
              this.activeMessageId = null
            }
            this.callbacks.onEvent({
              type: 'session.status',
              sessionId: this.id,
              status: 'idle',
              statusText: 'Ready'
            })
          }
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
