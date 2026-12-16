import type { SessionSummary } from '../../../shared/models'
import type {
  PiMemoryConfig,
  SessionSummaryJobPayload,
  TurnDigestPayload,
  TurnToolDigest
} from '../../../shared/pi-memory-types'
import type { WorkerPluginContext } from '../../../shared/plugin-types'
import type { AppEvent } from '../../../shared/protocol'
import {
  canWriteOrCaptureMemory,
  isEphemeralSessionId,
  isMemoryToolName,
  isPiBotSource,
  matchesIgnoreGlob,
  normalizeProjectPath,
  resolveProjectKey,
  sanitizeMemoryText
} from './guard'
import type { SqliteMemoryStore } from './sqlite-store'

const READ_ONLY_TOOLS = new Set(['read', 'ls', 'find', 'grep', 'glob', 'list_dir'])
const WRITE_TOOLS = new Set(['edit', 'write', 'create_file', 'patch', 'apply_patch'])
const BASH_TOOLS = new Set(['bash', 'terminal', 'shell', 'run_command'])

const IDLE_SUMMARY_DELAY_MS = 10 * 60 * 1000
const MAX_USER_PROMPT_CHARS = 1500
const MAX_ASSISTANT_RESPONSE_CHARS = 2000
const MAX_BUFFER_ASSISTANT_CHARS = 5000
const MAX_TOOL_SUMMARY_CHARS = 300
const MAX_BASH_OUTPUT_CHARS = 600
const MIN_CHITCHAT_CHARS = 80

interface PendingToolRecord {
  toolName: string
  args: Record<string, unknown>
}

interface TurnBuffer {
  sessionId: string
  userPrompt: string
  assistantText: string
  pendingTools: Map<string, PendingToolRecord>
  tools: TurnToolDigest[]
  filesRead: Set<string>
  filesModified: Set<string>
  hasMeaningfulOps: boolean
}

interface TrackedSessionInfo {
  sessionId: string
  projectKey: string
  projectPath?: string
  sessionTitle: string
  source: 'desktop' | 'feishu'
  obsCountAtLastSummary: number
  lastTurnAt: number
}

function extractPathArgs(args: Record<string, unknown>): string[] {
  const candidates: string[] = []
  for (const key of ['path', 'file_path', 'filePath', 'target', 'cwd', 'directory']) {
    const val = args[key]
    if (typeof val === 'string' && val.trim()) {
      candidates.push(val.trim())
    }
  }
  if (Array.isArray(args.paths)) {
    for (const p of args.paths) {
      if (typeof p === 'string' && p.trim()) {
        candidates.push(p.trim())
      }
    }
  }
  return candidates
}

function truncateMiddleOrTail(text: string, maxChars: number, preferTail: boolean): string {
  const clean = text.trim()
  if (clean.length <= maxChars) return clean
  if (preferTail) {
    return `…${clean.slice(-(maxChars - 1))}`
  }
  return `${clean.slice(0, maxChars - 1)}…`
}

export class EventCollector {
  private buffers = new Map<string, TurnBuffer>()
  private trackedSessions = new Map<string, TrackedSessionInfo>()
  private idleTimers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(
    private readonly getStore: () => SqliteMemoryStore | null,
    private readonly getConfig: () => PiMemoryConfig,
    private readonly onJobEnqueued: () => void,
    private readonly onWorkspaceArchived?: (workspaceId: string) => void
  ) {}

  private getOrCreateBuffer(sessionId: string): TurnBuffer {
    let buf = this.buffers.get(sessionId)
    if (!buf) {
      buf = {
        sessionId,
        userPrompt: '',
        assistantText: '',
        pendingTools: new Map(),
        tools: [],
        filesRead: new Set(),
        filesModified: new Set(),
        hasMeaningfulOps: false
      }
      this.buffers.set(sessionId, buf)
    }
    return buf
  }

  private resolvePersistedSession(
    sessionId: string,
    ctx: WorkerPluginContext
  ): SessionSummary | null {
    if (isEphemeralSessionId(sessionId)) return null
    const sessions = ctx.host.listSessions()
    return sessions.find((s) => s.id === sessionId) ?? null
  }

  private isAllowedSession(
    sessionId: string,
    ctx: WorkerPluginContext
  ): {
    allowed: boolean
    summary?: SessionSummary
    projectKey?: string
    projectPath?: string
  } {
    const config = this.getConfig()
    if (!config.autoCapture) return { allowed: false }

    const summary = this.resolvePersistedSession(sessionId, ctx)
    // Ephemeral side-chat / subagent sessions are NOT in persisted listSessions()
    if (!summary) return { allowed: false }

    // Hard defense #1: zero capture for pi-bot
    if (isPiBotSource(summary.source)) return { allowed: false }

    const ok = canWriteOrCaptureMemory(
      {
        sessionId,
        workspaceId: summary.workspaceId,
        source: summary.source ?? 'desktop',
        isSubagent: false,
        isEphemeral: false
      },
      config.includeFeishu
    )
    if (!ok) return { allowed: false }

    const cwd = summary.cwd || ctx.getSessionCwd(sessionId)
    const projectKey = resolveProjectKey(summary.workspaceId, cwd)
    const projectPath = normalizeProjectPath(cwd) || undefined
    return { allowed: true, summary, projectKey, projectPath }
  }

  handleEvent(event: AppEvent, ctx: WorkerPluginContext): void {
    const store = this.getStore()
    if (!store) return

    // Handle workspace removal event
    if (event.type === 'workspace.removed') {
      const archivedCount = store.archiveProjectMemory(event.workspaceId)
      if (archivedCount > 0) {
        this.onWorkspaceArchived?.(event.workspaceId)
      }
      return
    }

    if (!('sessionId' in event) || !event.sessionId) return
    const sessionId = event.sessionId

    // Fast pre-check for ephemeral IDs
    if (isEphemeralSessionId(sessionId)) return

    switch (event.type) {
      case 'session.title': {
        const tracked = this.trackedSessions.get(sessionId)
        if (tracked) {
          tracked.sessionTitle = event.title
        }
        return
      }

      case 'message.user': {
        const check = this.isAllowedSession(sessionId, ctx)
        if (!check.allowed) {
          this.buffers.delete(sessionId)
          return
        }
        const buf = this.getOrCreateBuffer(sessionId)
        const incoming = (event.message.content ?? '').trim()
        if (incoming) {
          buf.userPrompt = buf.userPrompt
            ? `${buf.userPrompt}\n${incoming}`.slice(0, MAX_USER_PROMPT_CHARS * 2)
            : incoming.slice(0, MAX_USER_PROMPT_CHARS * 2)
        }
        return
      }

      case 'assistant.delta': {
        if (event.blockType !== 'text') return
        const buf = this.buffers.get(sessionId)
        if (!buf) return
        if (buf.assistantText.length < MAX_BUFFER_ASSISTANT_CHARS) {
          buf.assistantText += event.delta.slice(
            0,
            MAX_BUFFER_ASSISTANT_CHARS - buf.assistantText.length
          )
        }
        return
      }

      case 'tool.start': {
        if (isMemoryToolName(event.toolName)) return
        const buf = this.buffers.get(sessionId)
        if (!buf) return
        buf.pendingTools.set(event.toolCallId, {
          toolName: event.toolName,
          args: event.args ?? {}
        })
        return
      }

      case 'tool.end': {
        const buf = this.buffers.get(sessionId)
        if (!buf) return
        const pending = buf.pendingTools.get(event.toolCallId)
        buf.pendingTools.delete(event.toolCallId)
        if (!pending) return

        const toolName = pending.toolName
        if (isMemoryToolName(toolName)) return

        const config = this.getConfig()
        const lowerName = toolName.toLowerCase()
        const paths = extractPathArgs(pending.args).filter(
          (p) => !matchesIgnoreGlob(p, config.ignoreFileGlobs)
        )

        if (READ_ONLY_TOOLS.has(lowerName)) {
          // Never store file contents; only track file paths read
          for (const p of paths) {
            buf.filesRead.add(p)
          }
          return
        }

        if (WRITE_TOOLS.has(lowerName)) {
          for (const p of paths) {
            buf.filesModified.add(p)
          }
          buf.hasMeaningfulOps = true
          const target = paths[0] ?? ''
          const rawSummary = event.isError
            ? `${toolName} ${target} failed: ${event.resultText ?? ''}`
            : `${toolName} ${target} (${event.status})`
          buf.tools.push({
            toolName,
            status: event.status,
            summary: truncateMiddleOrTail(rawSummary, MAX_TOOL_SUMMARY_CHARS, Boolean(event.isError))
          })
          return
        }

        if (BASH_TOOLS.has(lowerName)) {
          buf.hasMeaningfulOps = true
          const cmd =
            typeof pending.args.command === 'string'
              ? pending.args.command.replace(/\s+/g, ' ').trim().slice(0, 180)
              : ''
          const rawOut = (event.resultText ?? '').trim()
          const outSlice = rawOut
            ? truncateMiddleOrTail(rawOut, MAX_BASH_OUTPUT_CHARS, Boolean(event.isError))
            : ''
          buf.tools.push({
            toolName,
            status: event.status,
            summary: `$ ${cmd} -> ${event.status}${outSlice ? `\n${outSlice}` : ''}`
          })
          return
        }

        // Other custom tools
        buf.hasMeaningfulOps = true
        const resPreview = truncateMiddleOrTail(
          event.resultText ?? '',
          MAX_TOOL_SUMMARY_CHARS,
          Boolean(event.isError)
        )
        buf.tools.push({
          toolName,
          status: event.status,
          summary: resPreview || `${toolName} (${event.status})`
        })
        return
      }

      case 'turn.end': {
        const buf = this.buffers.get(sessionId)
        this.buffers.delete(sessionId)
        if (event.reason !== 'done' || !buf) return

        const check = this.isAllowedSession(sessionId, ctx)
        if (!check.allowed || !check.summary || !check.projectKey) return

        const rawUser = buf.userPrompt.trim()
        const rawAssistant = buf.assistantText.trim()
        if (!buf.hasMeaningfulOps && rawUser.length + rawAssistant.length < MIN_CHITCHAT_CHARS) {
          return
        }

        const config = this.getConfig()
        const redact = config.redactSecrets
        const userPrompt = sanitizeMemoryText(rawUser, redact).slice(0, MAX_USER_PROMPT_CHARS)
        const assistantResponse = sanitizeMemoryText(rawAssistant, redact).slice(
          0,
          MAX_ASSISTANT_RESPONSE_CHARS
        )
        const tools: TurnToolDigest[] = buf.tools.slice(0, 16).map((t) => ({
          toolName: t.toolName,
          status: t.status,
          summary: sanitizeMemoryText(t.summary, redact).slice(0, MAX_BASH_OUTPUT_CHARS + 200)
        }))

        const userMeaningful = userPrompt && userPrompt !== '[PRIVATE_OMITTED]'
        const assistantMeaningful = assistantResponse && assistantResponse !== '[PRIVATE_OMITTED]'
        if (!userMeaningful && !assistantMeaningful && tools.length === 0) {
          return
        }

        const source: 'desktop' | 'feishu' =
          check.summary.source === 'feishu' ? 'feishu' : 'desktop'

        const payload: TurnDigestPayload = {
          sessionId,
          sessionTitle: check.summary.title || '新会话',
          projectKey: check.projectKey,
          projectPath: check.projectPath,
          source,
          userPrompt: userMeaningful ? userPrompt : '',
          assistantResponse: assistantMeaningful ? assistantResponse : '',
          tools,
          filesRead: Array.from(buf.filesRead).slice(0, 30),
          filesModified: Array.from(buf.filesModified).slice(0, 30),
          timestamp: Date.now()
        }

        store.enqueueJob({
          jobType: 'turn_digest',
          projectKey: check.projectKey,
          projectPath: check.projectPath,
          sessionId,
          source,
          payload
        })
        this.onJobEnqueued()

        // Track session for idle summary generation
        const existingTracked = this.trackedSessions.get(sessionId)
        this.trackedSessions.set(sessionId, {
          sessionId,
          projectKey: check.projectKey,
          projectPath: check.projectPath,
          sessionTitle: check.summary.title || existingTracked?.sessionTitle || '新会话',
          source,
          obsCountAtLastSummary: existingTracked?.obsCountAtLastSummary ?? 0,
          lastTurnAt: Date.now()
        })
        this.scheduleIdleSummaryTimer(sessionId)
        return
      }

      case 'session.compaction': {
        if (event.phase !== 'end') return
        const check = this.isAllowedSession(sessionId, ctx)
        if (!check.allowed || !check.summary || !check.projectKey) return

        const obsCount = store.countObservationsBySession(sessionId)
        const compactionSummary = event.summary
          ? sanitizeMemoryText(event.summary, this.getConfig().redactSecrets).slice(0, 2000)
          : undefined
        if (obsCount < 2 && !(obsCount >= 1 && compactionSummary)) return

        this.enqueueSessionSummaryJob(
          {
            sessionId,
            sessionTitle: check.summary.title || '会话',
            projectKey: check.projectKey,
            projectPath: check.projectPath,
            compactionSummary
          },
          check.summary.source === 'feishu' ? 'feishu' : 'desktop'
        )
        return
      }
    }
  }

  private scheduleIdleSummaryTimer(sessionId: string): void {
    const prev = this.idleTimers.get(sessionId)
    if (prev) clearTimeout(prev)

    const timer = setTimeout(() => {
      this.idleTimers.delete(sessionId)
      this.triggerSummaryIfEligible(sessionId)
    }, IDLE_SUMMARY_DELAY_MS)
    if (typeof timer.unref === 'function') {
      timer.unref()
    }
    this.idleTimers.set(sessionId, timer)
  }

  private triggerSummaryIfEligible(sessionId: string): boolean {
    const store = this.getStore()
    if (!store) return false
    const tracked = this.trackedSessions.get(sessionId)
    if (!tracked) return false

    const obsCount = store.countObservationsBySession(sessionId)
    if (obsCount < 2 || obsCount <= tracked.obsCountAtLastSummary) {
      return false
    }

    tracked.obsCountAtLastSummary = obsCount
    this.enqueueSessionSummaryJob(
      {
        sessionId: tracked.sessionId,
        sessionTitle: tracked.sessionTitle,
        projectKey: tracked.projectKey,
        projectPath: tracked.projectPath
      },
      tracked.source
    )
    return true
  }

  private enqueueSessionSummaryJob(
    payload: SessionSummaryJobPayload,
    source: 'desktop' | 'feishu'
  ): void {
    const store = this.getStore()
    if (!store) return
    store.enqueueJob({
      jobType: 'session_summary',
      projectKey: payload.projectKey,
      projectPath: payload.projectPath,
      sessionId: payload.sessionId,
      source,
      payload
    })
    this.onJobEnqueued()
  }

  enqueuePendingSummariesBeforeShutdown(): number {
    let count = 0
    for (const sessionId of Array.from(this.trackedSessions.keys())) {
      if (this.triggerSummaryIfEligible(sessionId)) {
        count++
      }
    }
    return count
  }

  dispose(): void {
    for (const timer of this.idleTimers.values()) {
      clearTimeout(timer)
    }
    this.idleTimers.clear()
    this.buffers.clear()
    this.trackedSessions.clear()
  }
}
