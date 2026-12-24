import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import type { ModelInfo, SessionDetail, ThinkingLevel } from '../../../shared/models'
import type {
  SubagentConfigPatch,
  SubagentPluginConfig,
  SubagentPluginSnapshot,
  SubagentRoleConfig,
  SubagentRunMode,
  SubagentRunRecord,
  SubagentScope,
  SubagentToolDetails,
  SubagentToolResultItem
} from '../../../shared/pi-subagent-types'
import type {
  AppToolDefinition,
  AppToolExecutionContext,
  RunSessionPromptResult,
  WorkerPlugin,
  WorkerPluginContext
} from '../../../shared/plugin-types'
import type { AppEvent } from '../../../shared/protocol'
import {
  buildDemoSubagentFixture,
  DEMO_SUBAGENT_PARENT_SESSION_ID
} from '../../../shared/pi-subagent-demo'
import { discoverSubagentRoles } from './agents'

const STORAGE_CONFIG_KEY = 'config'
const PER_TASK_OUTPUT_CAP_BYTES = 50 * 1024
const MAX_STORED_RUNS = 80

const DEFAULT_CONFIG: SubagentPluginConfig = {
  maxConcurrency: 4,
  maxParallelTasks: 8,
  agentScope: 'both',
  inheritParentModel: true,
  customAgents: []
}

function clampInt(val: unknown, fallback: number, min: number, max: number): number {
  const n = typeof val === 'number' ? val : Number(val)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

function normalizeScope(val: unknown, fallback: SubagentScope): SubagentScope {
  if (val === 'user' || val === 'project' || val === 'both') return val
  return fallback
}

function truncateUtf8(text: string, maxBytes: number): string {
  const clean = text.trim()
  const byteLen = Buffer.byteLength(clean, 'utf8')
  if (byteLen <= maxBytes) return clean
  let slice = clean.slice(0, maxBytes)
  while (Buffer.byteLength(slice, 'utf8') > maxBytes) {
    slice = slice.slice(0, -1)
  }
  const omitted = byteLen - Buffer.byteLength(slice, 'utf8')
  return `${slice}\n\n[Output truncated: ${omitted} bytes omitted. Inspect the subagent session directly for full details.]`
}

function summarizeTaskTitle(agentName: string, task: string, explicitTitle?: string): string {
  if (explicitTitle?.trim()) return explicitTitle.trim().slice(0, 48)
  const firstLine = task.replace(/\s+/g, ' ').trim()
  if (!firstLine) return agentName
  const preview = firstLine.length > 32 ? `${firstLine.slice(0, 32)}…` : firstLine
  return preview
}

function resolveRoleModel(
  spec: string | undefined,
  models: ModelInfo[]
): { provider: string; id: string } | undefined {
  if (!spec?.trim()) return undefined
  const clean = spec.trim()
  const lower = clean.toLowerCase()

  // Exact "provider/modelId" format
  const slashIdx = clean.indexOf('/')
  if (slashIdx > 0) {
    const prov = clean.slice(0, slashIdx).toLowerCase()
    const mod = clean.slice(slashIdx + 1).toLowerCase()
    const exact = models.find(
      (m) =>
        m.id.toLowerCase() === mod &&
        (m.provider.toLowerCase() === prov ||
          (m.providerId ?? '').toLowerCase() === prov)
    )
    if (exact) {
      return { provider: exact.providerId ?? exact.provider, id: exact.id }
    }
  }

  // Exact id or name match
  const byId = models.find(
    (m) => m.id.toLowerCase() === lower || m.name.toLowerCase() === lower
  )
  if (byId) {
    return { provider: byId.providerId ?? byId.provider, id: byId.id }
  }

  // Substring match (e.g. "haiku", "sonnet")
  const partial = models.find(
    (m) =>
      m.id.toLowerCase().includes(lower) || m.name.toLowerCase().includes(lower)
  )
  if (partial) {
    return { provider: partial.providerId ?? partial.provider, id: partial.id }
  }

  return undefined
}

async function mapWithConcurrencyLimit<TIn, TOut>(
  items: TIn[],
  concurrency: number,
  fn: (item: TIn, index: number) => Promise<TOut>
): Promise<TOut[]> {
  if (items.length === 0) return []
  const limit = Math.max(1, Math.min(concurrency, items.length))
  const results: TOut[] = new Array(items.length)
  let nextIndex = 0
  const workers = new Array(limit).fill(null).map(async () => {
    while (true) {
      const idx = nextIndex++
      if (idx >= items.length) return
      results[idx] = await fn(items[idx], idx)
    }
  })
  await Promise.all(workers)
  return results
}

function formatToolActivity(toolName: string, args: Record<string, unknown>): string {
  const pathVal =
    typeof args.path === 'string'
      ? args.path
      : typeof args.file_path === 'string'
        ? args.file_path
        : ''
  const cmdVal = typeof args.command === 'string' ? args.command : ''
  const patVal = typeof args.pattern === 'string' ? args.pattern : ''
  if (toolName === 'bash' && cmdVal) {
    const short = cmdVal.replace(/\s+/g, ' ').trim()
    return `$ ${short.length > 48 ? `${short.slice(0, 48)}…` : short}`
  }
  if (pathVal) {
    const short = pathVal.length > 48 ? `…${pathVal.slice(-45)}` : pathVal
    return `${toolName} ${short}`
  }
  if (patVal) {
    return `${toolName} /${patVal.slice(0, 36)}/`
  }
  return `调用 ${toolName}`
}

const VALID_THINKING_LEVELS = new Set<ThinkingLevel>([
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
])

function normalizeThinkingLevel(val: unknown): ThinkingLevel | undefined {
  if (typeof val !== 'string') return undefined
  const clean = val.trim().toLowerCase() as ThinkingLevel
  return VALID_THINKING_LEVELS.has(clean) ? clean : undefined
}

function normalizeToolsArg(val: unknown): string[] | undefined {
  const raw = Array.isArray(val)
    ? val
    : typeof val === 'string'
      ? val.split(',')
      : []
  const list = raw
    .filter((t): t is string => typeof t === 'string')
    .map((t) => t.trim())
    .filter(Boolean)
  return list.length > 0 ? list : undefined
}

interface ParsedTaskInput {
  agent: string
  task: string
  title?: string
  cwd?: string
  systemPrompt?: string
  tools?: string[]
  model?: string
  thinkingLevel?: ThinkingLevel
}

export function createPiSubagentWorkerPlugin(): WorkerPlugin {
  let ctxRef: WorkerPluginContext | null = null
  let config: SubagentPluginConfig = { ...DEFAULT_CONFIG, customAgents: [] }
  const runsById = new Map<string, SubagentRunRecord>()
  const demoSessionsById = new Map<string, SessionDetail>()
  const activeTaskSessionIds = new Set<string>()
  const compactingSessionIds = new Set<string>()

  const seedDemoRunsIfNeeded = async (ctx: WorkerPluginContext): Promise<void> => {
    const demoParent = ctx.host
      .listSessions()
      .find((s) => s.id === DEMO_SUBAGENT_PARENT_SESSION_ID && !s.archived)
    if (!demoParent) return

    const alreadySeeded = Array.from(runsById.values()).some(
      (r) => r.parentSessionId === DEMO_SUBAGENT_PARENT_SESSION_ID
    )
    if (alreadySeeded) return

    const fixture = buildDemoSubagentFixture({
      parentSessionId: demoParent.id,
      workspaceId: demoParent.workspaceId,
      cwd: demoParent.cwd,
      model: demoParent.model
    })
    const roles = getDiscoveredAgents(demoParent.cwd)

    for (const run of fixture.runs) {
      runsById.set(run.id, run)
      const demoSess = fixture.sessions[run.id]
      if (demoSess) {
        demoSessionsById.set(run.id, demoSess)
      }
      const role = roles.find((r) => r.name === run.agentName)
      try {
        await ctx.host.createSubagentSession({
          id: run.id,
          parentSessionId: demoParent.id,
          roleName: run.agentName,
          title: demoSess?.title ?? `[${run.agentName}] ${run.title}`,
          cwd: run.cwd,
          tools: role?.tools,
          excludeTools: ['subagent'],
          systemPrompt: role?.systemPrompt
        })
      } catch {
        // ignore if already exists
      }
    }
  }

  const loadConfig = async (ctx: WorkerPluginContext): Promise<void> => {
    const stored = await ctx.storage.get<Partial<SubagentPluginConfig>>(STORAGE_CONFIG_KEY)
    if (!stored || typeof stored !== 'object') {
      config = { ...DEFAULT_CONFIG, customAgents: [] }
      return
    }
    config = {
      maxConcurrency: clampInt(stored.maxConcurrency, DEFAULT_CONFIG.maxConcurrency, 1, 8),
      maxParallelTasks: clampInt(
        stored.maxParallelTasks,
        DEFAULT_CONFIG.maxParallelTasks,
        1,
        12
      ),
      agentScope: normalizeScope(stored.agentScope, DEFAULT_CONFIG.agentScope),
      inheritParentModel:
        typeof stored.inheritParentModel === 'boolean'
          ? stored.inheritParentModel
          : DEFAULT_CONFIG.inheritParentModel,
      customAgents: Array.isArray(stored.customAgents)
        ? stored.customAgents.filter(
            (a): a is SubagentRoleConfig =>
              Boolean(a && typeof a.name === 'string' && a.name.trim())
          )
        : []
    }
  }

  const saveConfig = async (ctx: WorkerPluginContext): Promise<void> => {
    await ctx.storage.set(STORAGE_CONFIG_KEY, config)
  }

  const getDiscoveredAgents = (cwd?: string, scopeOverride?: SubagentScope): SubagentRoleConfig[] => {
    const appAgentDir = ctxRef?.host.getAgentDir() ?? ''
    return discoverSubagentRoles({
      cwd,
      appAgentDir,
      scope: scopeOverride ?? config.agentScope,
      customAgents: config.customAgents
    })
  }

  const pruneOldRuns = (): void => {
    if (runsById.size <= MAX_STORED_RUNS) return
    const finished = Array.from(runsById.values())
      .filter((r) => r.status !== 'running' && r.status !== 'pending')
      .sort((a, b) => a.createdAt - b.createdAt)
    const toRemove = runsById.size - MAX_STORED_RUNS
    const removedIds: string[] = []
    for (let i = 0; i < Math.min(toRemove, finished.length); i++) {
      const id = finished[i].id
      runsById.delete(id)
      removedIds.push(id)
      void ctxRef?.host.deleteSession(id).catch(() => {})
    }
    if (removedIds.length > 0) {
      ctxRef?.emit('runs_removed', { runIds: removedIds })
    }
  }

  const emitRunUpsert = (run: SubagentRunRecord, session?: SessionDetail): void => {
    ctxRef?.emit('run_upsert', { run: { ...run }, session }, run.parentSessionId)
  }

  const emitConfigUpdated = (cwd?: string): void => {
    ctxRef?.emit('config_updated', {
      config: { ...config, customAgents: [...config.customAgents] },
      agents: getDiscoveredAgents(cwd)
    })
  }

  const buildSnapshot = async (cwd?: string): Promise<SubagentPluginSnapshot> => {
    const runs = Array.from(runsById.values()).sort((a, b) => b.createdAt - a.createdAt)
    const sessions: Record<string, SessionDetail> = {}
    if (ctxRef) {
      for (const run of runs) {
        const demoSeed = demoSessionsById.get(run.id)
        try {
          const live = await ctxRef.host.getSession(run.id)
          if (demoSeed && live.messages.length === 0) {
            sessions[run.id] = {
              ...demoSeed,
              model: live.model ?? demoSeed.model,
              thinkingLevel: live.thinkingLevel ?? demoSeed.thinkingLevel
            }
          } else if (activeTaskSessionIds.has(run.id) && live.status === 'idle') {
            sessions[run.id] = {
              ...live,
              status: compactingSessionIds.has(run.id) ? 'compacting' : 'streaming'
            }
          } else {
            sessions[run.id] = live
          }
        } catch {
          if (demoSeed) sessions[run.id] = demoSeed
        }
      }
    }
    return {
      config: { ...config, customAgents: [...config.customAgents] },
      agents: getDiscoveredAgents(cwd),
      runs,
      sessions
    }
  }

  const executeSingleTask = async (params: {
    parentSessionId: string
    parentCwd: string
    batchId: string
    mode: SubagentRunMode
    stepIndex?: number
    totalSteps?: number
    input: ParsedTaskInput
    scope: SubagentScope
    signal?: AbortSignal
    onProgressTick?: () => void
  }): Promise<{ item: SubagentToolResultItem; fullOutput: string }> => {
    const ctx = ctxRef
    if (!ctx) {
      throw new Error('pi-subagent plugin is not activated')
    }

    const effectiveCwd = params.input.cwd?.trim()
      ? resolve(params.parentCwd, params.input.cwd.trim())
      : params.parentCwd
    const agents = getDiscoveredAgents(effectiveCwd, params.scope)
    const requestedName =
      params.input.agent.trim().replace(/\s+/g, '-') || 'specialist'
    const matchedPreset = agents.find(
      (a) => a.name.toLowerCase() === requestedName.toLowerCase()
    )

    const overrideTools = normalizeToolsArg(params.input.tools)
    const overridePrompt = params.input.systemPrompt?.trim()
    const overrideModel = params.input.model?.trim()
    const overrideThinking = normalizeThinkingLevel(params.input.thinkingLevel)

    // Support both preset roles and dynamically created on-the-fly subagents
    const role: SubagentRoleConfig = matchedPreset
      ? {
          ...matchedPreset,
          tools: overrideTools ?? matchedPreset.tools,
          model: overrideModel ?? matchedPreset.model,
          thinkingLevel: overrideThinking ?? matchedPreset.thinkingLevel,
          systemPrompt: overridePrompt
            ? [matchedPreset.systemPrompt, overridePrompt].filter(Boolean).join('\n\n')
            : matchedPreset.systemPrompt
        }
      : {
          name: requestedName,
          description: `Dynamically created specialist subagent (${requestedName})`,
          tools: overrideTools,
          model: overrideModel,
          thinkingLevel: overrideThinking,
          source: 'dynamic',
          systemPrompt:
            overridePrompt ||
            `You are a dynamically assigned "${requestedName}" specialist subagent operating in an isolated context window.\nAdopt the domain expertise implied by your role ("${requestedName}"), solve the delegated task thoroughly, and return a clear, actionable, structured report to the parent agent.`
        }

    const title = summarizeTaskTitle(role.name, params.input.task, params.input.title)
    const models = ctx.host.listModels()
    const resolvedModel = role.model
      ? resolveRoleModel(role.model, models)
      : config.inheritParentModel
        ? undefined
        : undefined

    const sessionDetail = await ctx.host.createSubagentSession({
      parentSessionId: params.parentSessionId,
      roleName: role.name,
      title: `[${role.name}] ${title}`,
      cwd: effectiveCwd,
      tools: role.tools,
      excludeTools: ['subagent'],
      systemPrompt: role.systemPrompt,
      model: resolvedModel,
      thinkingLevel: role.thinkingLevel
    })

    const now = Date.now()
    const record: SubagentRunRecord = {
      id: sessionDetail.id,
      parentSessionId: params.parentSessionId,
      batchId: params.batchId,
      mode: params.mode,
      stepIndex: params.stepIndex,
      totalSteps: params.totalSteps,
      agentName: role.name,
      agentSource: role.source,
      task: params.input.task,
      title,
      cwd: effectiveCwd,
      status: params.signal?.aborted ? 'aborted' : 'running',
      createdAt: now,
      startedAt: now,
      turns: 0,
      toolCallCount: 0,
      lastActivity: '启动中…',
      model: sessionDetail.model
    }
    runsById.set(record.id, record)
    pruneOldRuns()
    emitRunUpsert(record, sessionDetail)
    params.onProgressTick?.()

    if (params.signal?.aborted) {
      record.status = 'aborted'
      record.endedAt = Date.now()
      record.errorMessage = 'Subagent was aborted before starting'
      record.lastActivity = '已中止'
      emitRunUpsert(record)
      return {
        item: {
          sessionId: record.id,
          agent: role.name,
          agentSource: role.source,
          title: record.title,
          task: record.task,
          status: 'aborted',
          step: params.stepIndex,
          turns: 0,
          toolCallCount: 0,
          startedAt: record.startedAt,
          endedAt: record.endedAt,
          errorMessage: record.errorMessage,
          model: record.model?.name ?? record.model?.id
        },
        fullOutput: record.errorMessage
      }
    }

    activeTaskSessionIds.add(sessionDetail.id)
    let result: RunSessionPromptResult
    try {
      result = await ctx.host.runSessionPromptAndWait(
        sessionDetail.id,
        params.input.task,
        params.signal
      )
    } finally {
      activeTaskSessionIds.delete(sessionDetail.id)
      compactingSessionIds.delete(sessionDetail.id)
    }

    const latestRun = runsById.get(sessionDetail.id) ?? record
    latestRun.status = result.status
    latestRun.endedAt = Date.now()
    latestRun.turns = Math.max(latestRun.turns, result.turns)
    latestRun.toolCallCount = Math.max(latestRun.toolCallCount, result.toolCallCount)
    latestRun.model = result.model ?? latestRun.model
    latestRun.errorMessage = result.errorMessage
    latestRun.outputPreview = result.finalText
      ? result.finalText.replace(/\s+/g, ' ').trim().slice(0, 200)
      : result.errorMessage?.slice(0, 200)
    latestRun.lastActivity =
      result.status === 'completed'
        ? '已完成'
        : result.status === 'aborted'
          ? '已中止'
          : result.errorMessage || '执行失败'

    let latestSession: SessionDetail | undefined
    try {
      latestSession = await ctx.host.getSession(sessionDetail.id)
    } catch {
      // ignore
    }
    emitRunUpsert(latestRun, latestSession)
    params.onProgressTick?.()

    const fullOutput =
      result.status === 'completed'
        ? result.finalText || '(no output)'
        : [
            result.errorMessage ? `Error: ${result.errorMessage}` : '',
            result.finalText ? `Partial output:\n${result.finalText}` : ''
          ]
            .filter(Boolean)
            .join('\n\n') || '(no output)'

    return {
      item: {
        sessionId: latestRun.id,
        agent: role.name,
        agentSource: role.source,
        title: latestRun.title,
        task: latestRun.task,
        status: latestRun.status,
        step: params.stepIndex,
        turns: latestRun.turns,
        toolCallCount: latestRun.toolCallCount,
        startedAt: latestRun.startedAt,
        endedAt: latestRun.endedAt,
        outputPreview: latestRun.outputPreview,
        errorMessage: latestRun.errorMessage,
        model: latestRun.model?.name ?? latestRun.model?.id
      },
      fullOutput
    }
  }

  const subagentTool: AppToolDefinition = {
    name: 'subagent',
    label: 'Subagent 多代理调度',
    scope: 'main_only_non_bot',
    description:
      'Delegate focused tasks to specialized subagents with isolated context windows. You can use preset roles (e.g. scout, planner, worker, reviewer, researcher) OR dynamically create ANY task-specific subagent on the fly by choosing a descriptive agent name and optionally supplying systemPrompt / tools / model / thinkingLevel. Supports three mutually exclusive modes: single ({ agent, task, ... }), parallel ({ tasks: [...] }), or sequential chain ({ chain: [...] } with optional {previous} placeholder).',
    parameters: {
      type: 'object',
      properties: {
        agent: {
          type: 'string',
          description:
            'Role name for single mode: use a preset role (scout, planner, worker, reviewer, researcher) OR invent any task-specific role name (e.g. ui-architect, api-debugger, test-writer, security-auditor)'
        },
        task: {
          type: 'string',
          description: 'Detailed task instruction for single mode'
        },
        title: {
          type: 'string',
          description: 'Optional concise display label for this subagent in the UI (single mode)'
        },
        systemPrompt: {
          type: 'string',
          description:
            'Optional tailored system prompt / persona instructions for a dynamically created subagent (or extra instructions appended to a preset role)'
        },
        tools: {
          type: 'array',
          description:
            'Optional built-in tool allowlist (e.g. ["read","grep","find","ls"] for read-only analysis). Omit to inherit preset tools or full default coding tools.',
          items: { type: 'string' }
        },
        model: {
          type: 'string',
          description: 'Optional model override (id or provider/id); inherits parent session model if omitted'
        },
        thinkingLevel: {
          type: 'string',
          enum: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
          description: 'Optional thinking level override'
        },
        cwd: {
          type: 'string',
          description: 'Optional working directory relative to current workspace (single mode)'
        },
        tasks: {
          type: 'array',
          description: 'Array of independent tasks to run in parallel across multiple subagents',
          items: {
            type: 'object',
            properties: {
              agent: {
                type: 'string',
                description: 'Preset role name OR any dynamically named task-specific role'
              },
              task: { type: 'string', description: 'Detailed task instruction' },
              title: { type: 'string', description: 'Optional short display title' },
              systemPrompt: {
                type: 'string',
                description: 'Optional custom persona / instructions for this subagent'
              },
              tools: {
                type: 'array',
                description: 'Optional tool allowlist (omit for full default tools or preset tools)',
                items: { type: 'string' }
              },
              model: { type: 'string', description: 'Optional model override' },
              thinkingLevel: {
                type: 'string',
                enum: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
                description: 'Optional thinking level override'
              },
              cwd: { type: 'string', description: 'Optional working directory' }
            },
            required: ['agent', 'task']
          }
        },
        chain: {
          type: 'array',
          description:
            'Array of sequential steps where each step can reference the previous step output via {previous}',
          items: {
            type: 'object',
            properties: {
              agent: {
                type: 'string',
                description: 'Preset role name OR any dynamically named task-specific role'
              },
              task: {
                type: 'string',
                description: 'Task instruction; use {previous} to inject prior step output'
              },
              title: { type: 'string', description: 'Optional short display title' },
              systemPrompt: {
                type: 'string',
                description: 'Optional custom persona / instructions for this subagent'
              },
              tools: {
                type: 'array',
                description: 'Optional tool allowlist',
                items: { type: 'string' }
              },
              model: { type: 'string', description: 'Optional model override' },
              thinkingLevel: {
                type: 'string',
                enum: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
                description: 'Optional thinking level override'
              },
              cwd: { type: 'string', description: 'Optional working directory' }
            },
            required: ['agent', 'task']
          }
        },
        agentScope: {
          type: 'string',
          enum: ['user', 'project', 'both'],
          description: 'Optional discovery scope override for .md agent definitions'
        }
      }
    },
    async execute(args: Record<string, unknown>, toolCtx: AppToolExecutionContext) {
      const scope = normalizeScope(args.agentScope, config.agentScope)
      const rawTasks = Array.isArray(args.tasks) ? (args.tasks as ParsedTaskInput[]) : []
      const rawChain = Array.isArray(args.chain) ? (args.chain as ParsedTaskInput[]) : []
      const singleAgent = typeof args.agent === 'string' ? args.agent.trim() : ''
      const singleTask = typeof args.task === 'string' ? args.task.trim() : ''
      const singleTitle = typeof args.title === 'string' ? args.title.trim() : undefined
      const singleCwd = typeof args.cwd === 'string' ? args.cwd.trim() : undefined
      const singleSystemPrompt =
        typeof args.systemPrompt === 'string' ? args.systemPrompt.trim() : undefined
      const singleTools = normalizeToolsArg(args.tools)
      const singleModel = typeof args.model === 'string' ? args.model.trim() : undefined
      const singleThinkingLevel = normalizeThinkingLevel(args.thinkingLevel)

      const hasSingle = Boolean(singleAgent && singleTask)
      const hasParallel = rawTasks.length > 0
      const hasChain = rawChain.length > 0
      const modeCount = Number(hasSingle) + Number(hasParallel) + Number(hasChain)

      const batchId = `batch-${randomUUID().slice(0, 8)}`

      if (modeCount !== 1) {
        const available = getDiscoveredAgents(toolCtx.cwd, scope)
          .map((a) => `${a.name} (${a.source})`)
          .join(', ')
        const msg = `Invalid parameters: provide exactly one mode — either { agent, task }, { tasks: [...] }, or { chain: [...] }.\nAvailable roles: ${available || 'none'}`
        const details: SubagentToolDetails = {
          mode: 'single',
          batchId,
          results: [],
          isError: true
        }
        return { content: msg, details, isError: true }
      }

      // 1. Chain mode
      if (hasChain) {
        const items: SubagentToolResultItem[] = []
        let previousOutput = ''

        for (let i = 0; i < rawChain.length; i++) {
          const step = rawChain[i]
          const resolvedTask = String(step.task ?? '').replace(/\{previous\}/g, previousOutput)
          toolCtx.onProgress(
            `Chain ${i + 1}/${rawChain.length}: running ${step.agent}…`,
            'replace'
          )

          const { item, fullOutput } = await executeSingleTask({
            parentSessionId: toolCtx.sessionId,
            parentCwd: toolCtx.cwd,
            batchId,
            mode: 'chain',
            stepIndex: i + 1,
            totalSteps: rawChain.length,
            input: {
              agent: String(step.agent ?? ''),
              task: resolvedTask,
              title: step.title,
              cwd: step.cwd,
              systemPrompt: step.systemPrompt,
              tools: step.tools,
              model: step.model,
              thinkingLevel: step.thinkingLevel
            },
            scope,
            signal: toolCtx.signal
          })
          items.push(item)

          if (item.status !== 'completed') {
            const details: SubagentToolDetails = {
              mode: 'chain',
              batchId,
              results: items,
              isError: true
            }
            return {
              content: truncateUtf8(
                `Chain stopped at step ${i + 1}/${rawChain.length} (${item.agent}):\n${fullOutput}`,
                PER_TASK_OUTPUT_CAP_BYTES
              ),
              details,
              isError: true
            }
          }

          previousOutput = fullOutput
        }

        const details: SubagentToolDetails = {
          mode: 'chain',
          batchId,
          results: items,
          isError: false
        }
        return {
          content: truncateUtf8(previousOutput || '(no output)', PER_TASK_OUTPUT_CAP_BYTES),
          details,
          isError: false
        }
      }

      // 2. Parallel mode
      if (hasParallel) {
        if (rawTasks.length > config.maxParallelTasks) {
          const msg = `Too many parallel tasks (${rawTasks.length}). Max allowed is ${config.maxParallelTasks}.`
          return {
            content: msg,
            details: {
              mode: 'parallel',
              batchId,
              results: [],
              isError: true
            } satisfies SubagentToolDetails,
            isError: true
          }
        }

        const statusLines: string[] = rawTasks.map(
          (t, idx) => `#${idx + 1} [${t.agent}] queued`
        )
        const reportProgress = () => {
          toolCtx.onProgress(statusLines.join('\n'), 'replace')
        }
        reportProgress()

        const outcomes = await mapWithConcurrencyLimit(
          rawTasks,
          config.maxConcurrency,
          async (t, idx) => {
            statusLines[idx] = `#${idx + 1} [${t.agent}] running…`
            reportProgress()
            const res = await executeSingleTask({
              parentSessionId: toolCtx.sessionId,
              parentCwd: toolCtx.cwd,
              batchId,
              mode: 'parallel',
              stepIndex: idx + 1,
              totalSteps: rawTasks.length,
              input: {
                agent: String(t.agent ?? ''),
                task: String(t.task ?? ''),
                title: t.title,
                cwd: t.cwd,
                systemPrompt: t.systemPrompt,
                tools: t.tools,
                model: t.model,
                thinkingLevel: t.thinkingLevel
              },
              scope,
              signal: toolCtx.signal
            })
            statusLines[idx] = `#${idx + 1} [${res.item.agent}] ${res.item.status}`
            reportProgress()
            return res
          }
        )

        const items = outcomes.map((o) => o.item)
        const hasError = items.some((r) => r.status !== 'completed')
        const completedCount = items.filter((r) => r.status === 'completed').length

        const combined = outcomes
          .map((o, idx) => {
            const header = `### [${idx + 1}] ${o.item.agent} — ${o.item.title} (${o.item.status})`
            const body = truncateUtf8(o.fullOutput, PER_TASK_OUTPUT_CAP_BYTES)
            return `${header}\n${body}`
          })
          .join('\n\n---\n\n')

        const details: SubagentToolDetails = {
          mode: 'parallel',
          batchId,
          results: items,
          isError: hasError
        }
        return {
          content: `Parallel subagents finished: ${completedCount}/${items.length} succeeded.\n\n${combined}`,
          details,
          isError: hasError
        }
      }

      // 3. Single mode
      toolCtx.onProgress(`Running subagent [${singleAgent}]…`, 'replace')
      const { item, fullOutput } = await executeSingleTask({
        parentSessionId: toolCtx.sessionId,
        parentCwd: toolCtx.cwd,
        batchId,
        mode: 'single',
        input: {
          agent: singleAgent,
          task: singleTask,
          title: singleTitle,
          cwd: singleCwd,
          systemPrompt: singleSystemPrompt,
          tools: singleTools,
          model: singleModel,
          thinkingLevel: singleThinkingLevel
        },
        scope,
        signal: toolCtx.signal
      })

      const isError = item.status !== 'completed'
      const details: SubagentToolDetails = {
        mode: 'single',
        batchId,
        results: [item],
        isError
      }
      return {
        content: truncateUtf8(fullOutput || '(no output)', PER_TASK_OUTPUT_CAP_BYTES),
        details,
        isError
      }
    }
  }

  return {
    manifest: {
      id: 'pi-subagent',
      name: '多 Agent 协作 (pi-subagent)',
      version: '0.1.0',
      description:
        '智能分派多个隔离上下文的 Subagent（支持单任务、并行扇出与链式协作），会话右上角实时展示运行中 Agent 数量，支持一键切入子 Agent 会话并直接对话插话。',
      author: 'Pi-App',
      defaultEnabled: true
    },

    tools: [subagentTool],

    systemPromptSection(cwd, meta) {
      if (meta?.isSubagent || meta?.source === 'pi-bot' || meta?.isEphemeral) {
        return undefined
      }
      const agents = getDiscoveredAgents(cwd)
      const catalog = agents
        .map((a) => {
          const toolInfo = a.tools?.length ? `tools: ${a.tools.join(', ')}` : 'tools: all'
          return `- **${a.name}** (${toolInfo}): ${a.description}`
        })
        .join('\n')

      return [
        '## Multi-Agent Delegation (`pi-subagent`)',
        'You have access to the `subagent` tool to intelligently delegate work to specialized subagents with isolated context windows. Every spawned subagent runs in a live interactive session that the user can monitor in the top-right corner and click into to inspect or steer directly.',
        '',
        '### Dynamic Role Creation (Flexible, Not Limited to Presets)',
        '- You are **NOT restricted** to the preset roles below. For any task that benefits from domain-specific specialization (e.g., `frontend-architect`, `db-migrator`, `perf-profiler`, `test-engineer`, `security-auditor`, `doc-writer`), **freely invent a descriptive `agent` name** and pass a tailored `systemPrompt` and appropriate `tools` (e.g., `["read","grep","find","ls"]` for read-only analysis, or omit `tools` for full read/write/bash capabilities).',
        '- You can also reuse or customize any of the preset roles below (even overriding their `tools`, `systemPrompt`, `model`, or `thinkingLevel` per call).',
        '',
        '### Preset Subagent Roles (Reusable Templates)',
        catalog,
        '',
        '### When to Delegate Intelligently',
        '- **Parallel fan-out (`tasks: [...]`)**: When a task decomposes into multiple independent modules, files, research topics, or audit angles, spawn tailored subagents in parallel.',
        '- **Multi-stage workflows (`chain: [...]`)**: For complex features or refactors, chain specialized roles with `{previous}` (e.g., `scout` → `planner` → `worker` → `reviewer`, or custom domain specialists).',
        '- **Context isolation**: Offload noisy recon, deep audits, or self-contained implementation subtasks to keep your main context clean.',
        '- **Keep simple tasks direct**: For quick 1-2 file questions or trivial edits, answer directly without spawning subagents.',
        '- Always write self-contained, clear task instructions and a concise `title` for each subagent so the user can easily identify them in the top-right switcher.'
      ].join('\n')
    },

    async onActivate(ctx) {
      ctxRef = ctx
      await loadConfig(ctx)
      await seedDemoRunsIfNeeded(ctx)
    },

    async onDeactivate() {
      for (const run of runsById.values()) {
        if (run.status === 'running' || run.status === 'pending') {
          await ctxRef?.host.abort(run.id).catch(() => {})
        }
      }
      ctxRef = null
    },

    onEvent(event: AppEvent) {
      if (!('sessionId' in event) || !event.sessionId) return
      const run = runsById.get(event.sessionId)
      if (!run) return

      let changed = false

      if (event.type === 'session.compaction') {
        if (event.phase === 'start') {
          compactingSessionIds.add(event.sessionId)
          if (run.status === 'running') {
            run.lastActivity = '正在压缩历史上下文...'
            changed = true
          }
        } else {
          compactingSessionIds.delete(event.sessionId)
        }
      } else if (event.type === 'session.status') {
        if (
          event.status === 'streaming' ||
          event.status === 'waiting_ui' ||
          event.status === 'compacting'
        ) {
          if (run.status !== 'running') {
            run.status = 'running'
            run.endedAt = undefined
            changed = true
          }
          if (event.statusText && event.statusText !== run.lastActivity) {
            run.lastActivity = event.statusText
            changed = true
          }
        } else if (event.status === 'idle') {
          if (
            run.status === 'running' &&
            !activeTaskSessionIds.has(event.sessionId) &&
            !compactingSessionIds.has(event.sessionId)
          ) {
            run.status = event.error ? 'failed' : 'completed'
            run.endedAt = Date.now()
            if (event.error) run.errorMessage = event.error
            run.lastActivity = event.error ? event.error : '已完成'
            changed = true
          }
        } else if (event.status === 'error') {
          run.status = 'failed'
          run.endedAt = Date.now()
          run.errorMessage = event.error ?? run.errorMessage
          run.lastActivity = event.error ?? '执行出错'
          changed = true
        }
      } else if (event.type === 'tool.start') {
        run.toolCallCount += 1
        run.lastActivity = formatToolActivity(event.toolName, event.args)
        changed = true
      } else if (event.type === 'turn.start') {
        if (run.status !== 'running') {
          run.status = 'running'
          run.endedAt = undefined
        }
        if (event.model) run.model = event.model
        changed = true
      } else if (event.type === 'turn.end') {
        run.turns += 1
        if (event.reason === 'aborted') {
          run.status = 'aborted'
          run.endedAt = Date.now()
          run.lastActivity = '已中止'
        } else if (event.reason === 'error') {
          run.status = 'failed'
          run.endedAt = Date.now()
          run.lastActivity = run.errorMessage || '执行失败'
        }
        changed = true
      } else if (event.type === 'session.error') {
        run.errorMessage = event.message
        run.lastActivity = event.message
        changed = true
      }

      if (changed) {
        emitRunUpsert(run)
      }
    },

    actions: {
      async getSnapshot(payload) {
        const input = (payload ?? {}) as { cwd?: string }
        return buildSnapshot(input.cwd)
      },

      async getRunSession(payload, ctx) {
        const input = (payload ?? {}) as { sessionId?: string }
        const sid = String(input.sessionId ?? '').trim()
        if (!sid) throw new Error('缺少 sessionId')
        const demoSeed = demoSessionsById.get(sid)
        try {
          const live = await ctx.host.getSession(sid)
          if (demoSeed && live.messages.length === 0) {
            return {
              ...demoSeed,
              model: live.model ?? demoSeed.model,
              thinkingLevel: live.thinkingLevel ?? demoSeed.thinkingLevel
            }
          }
          if (activeTaskSessionIds.has(sid) && live.status === 'idle') {
            return {
              ...live,
              status: compactingSessionIds.has(sid) ? 'compacting' : 'streaming'
            }
          }
          return live
        } catch (err) {
          if (demoSeed) return demoSeed
          throw err
        }
      },

      async updateConfig(payload, ctx) {
        const patch = (payload ?? {}) as SubagentConfigPatch & { cwd?: string }
        if (patch.maxConcurrency !== undefined) {
          config.maxConcurrency = clampInt(patch.maxConcurrency, config.maxConcurrency, 1, 8)
        }
        if (patch.maxParallelTasks !== undefined) {
          config.maxParallelTasks = clampInt(
            patch.maxParallelTasks,
            config.maxParallelTasks,
            1,
            12
          )
        }
        if (patch.agentScope !== undefined) {
          config.agentScope = normalizeScope(patch.agentScope, config.agentScope)
        }
        if (typeof patch.inheritParentModel === 'boolean') {
          config.inheritParentModel = patch.inheritParentModel
        }
        await saveConfig(ctx)
        emitConfigUpdated(patch.cwd)
        return buildSnapshot(patch.cwd)
      },

      async upsertCustomAgent(payload, ctx) {
        const input = (payload ?? {}) as {
          agent?: Partial<SubagentRoleConfig>
          cwd?: string
        }
        const raw = input.agent
        const name = String(raw?.name ?? '')
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9_-]/g, '-')
        const description = String(raw?.description ?? '').trim()
        const systemPrompt = String(raw?.systemPrompt ?? '').trim()
        if (!name) throw new Error('Agent 名称不能为空')
        if (!description) throw new Error('Agent 描述不能为空')

        const tools = Array.isArray(raw?.tools)
          ? raw.tools.map((t) => String(t).trim()).filter(Boolean)
          : undefined

        const nextRole: SubagentRoleConfig = {
          name,
          description,
          tools: tools && tools.length > 0 ? tools : undefined,
          model: raw?.model?.trim() || undefined,
          thinkingLevel: raw?.thinkingLevel as ThinkingLevel | undefined,
          systemPrompt:
            systemPrompt || `You are a specialized "${name}" subagent. ${description}`,
          source: 'custom'
        }

        const idx = config.customAgents.findIndex((a) => a.name === name)
        if (idx >= 0) {
          config.customAgents[idx] = nextRole
        } else {
          config.customAgents.push(nextRole)
        }
        await saveConfig(ctx)
        emitConfigUpdated(input.cwd)
        return buildSnapshot(input.cwd)
      },

      async deleteCustomAgent(payload, ctx) {
        const input = (payload ?? {}) as { name?: string; cwd?: string }
        const name = String(input.name ?? '').trim()
        config.customAgents = config.customAgents.filter((a) => a.name !== name)
        await saveConfig(ctx)
        emitConfigUpdated(input.cwd)
        return buildSnapshot(input.cwd)
      },

      async abortRun(payload, ctx) {
        const input = (payload ?? {}) as { sessionId?: string }
        const sid = String(input.sessionId ?? '').trim()
        if (!sid) return { ok: false }
        await ctx.host.abort(sid)
        const run = runsById.get(sid)
        if (run) {
          run.status = 'aborted'
          run.endedAt = Date.now()
          run.lastActivity = '已中止'
          emitRunUpsert(run)
        }
        return { ok: true }
      },

      async dismissRun(payload, ctx) {
        const input = (payload ?? {}) as { sessionId?: string }
        const sid = String(input.sessionId ?? '').trim()
        const run = runsById.get(sid)
        if (!run) return { ok: false }
        if (run.status === 'running' || run.status === 'pending') {
          await ctx.host.abort(sid).catch(() => {})
        }
        runsById.delete(sid)
        await ctx.host.deleteSession(sid).catch(() => {})
        ctx.emit('runs_removed', { runIds: [sid], parentSessionId: run.parentSessionId })
        return { ok: true }
      },

      async clearCompletedRuns(payload, ctx) {
        const input = (payload ?? {}) as { parentSessionId?: string }
        const parentId = input.parentSessionId
        const removedIds: string[] = []
        for (const [id, run] of Array.from(runsById.entries())) {
          if (parentId && run.parentSessionId !== parentId) continue
          if (run.status === 'running' || run.status === 'pending') continue
          runsById.delete(id)
          removedIds.push(id)
          await ctx.host.deleteSession(id).catch(() => {})
        }
        if (removedIds.length > 0) {
          ctx.emit('runs_removed', { runIds: removedIds, parentSessionId: parentId })
        }
        return { ok: true, removedCount: removedIds.length }
      }
    }
  }
}
