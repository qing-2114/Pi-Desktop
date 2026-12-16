import {
  DEFAULT_PI_MEMORY_CONFIG,
  GLOBAL_PROJECT_KEY,
  OBSERVATION_TYPES,
  type CreateObservationInput,
  type MemoryScope,
  type ObservationType,
  type PiMemoryConfig,
  type PiMemoryConfigPatch,
  type PiMemorySearchRequest,
  type PiMemorySnapshot,
  type PiMemoryStats,
  type UpdateObservationInput
} from '../../../shared/pi-memory-types'
import type { WorkerPlugin, WorkerPluginContext } from '../../../shared/plugin-types'
import { EventCollector } from './collector'
import { CompressionQueue } from './compressor'
import {
  isEphemeralSessionId,
  isPiBotSource,
  normalizeProjectPath,
  resolveProjectKey,
  sanitizeMemoryText,
  sanitizeStringArray,
  type MemoryAccessMeta
} from './guard'
import { ContextInjector } from './injector'
import { createMemoryTools } from './memory-tools'
import { HybridRetriever } from './retriever'
import { SqliteMemoryStore } from './sqlite-store'

const STORAGE_CONFIG_KEY = 'config'

function clampInt(val: unknown, fallback: number, min: number, max: number): number {
  const n = Number(val)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

function normalizeConfig(raw?: Partial<PiMemoryConfig> | null): PiMemoryConfig {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_PI_MEMORY_CONFIG,
      ignoreFileGlobs: [...DEFAULT_PI_MEMORY_CONFIG.ignoreFileGlobs]
    }
  }
  const ignoreFileGlobs = Array.isArray(raw.ignoreFileGlobs)
    ? raw.ignoreFileGlobs.map((g) => String(g).trim()).filter(Boolean)
    : [...DEFAULT_PI_MEMORY_CONFIG.ignoreFileGlobs]

  const compressionModel =
    raw.compressionModel &&
    typeof raw.compressionModel === 'object' &&
    typeof raw.compressionModel.provider === 'string' &&
    typeof raw.compressionModel.id === 'string' &&
    raw.compressionModel.provider.trim() &&
    raw.compressionModel.id.trim()
      ? {
          provider: raw.compressionModel.provider.trim(),
          id: raw.compressionModel.id.trim()
        }
      : undefined

  return {
    autoCapture:
      typeof raw.autoCapture === 'boolean'
        ? raw.autoCapture
        : DEFAULT_PI_MEMORY_CONFIG.autoCapture,
    autoInject:
      typeof raw.autoInject === 'boolean'
        ? raw.autoInject
        : DEFAULT_PI_MEMORY_CONFIG.autoInject,
    injectTokenBudget: clampInt(
      raw.injectTokenBudget,
      DEFAULT_PI_MEMORY_CONFIG.injectTokenBudget,
      400,
      4000
    ),
    includeFeishu:
      typeof raw.includeFeishu === 'boolean'
        ? raw.includeFeishu
        : DEFAULT_PI_MEMORY_CONFIG.includeFeishu,
    compressionModel,
    redactSecrets:
      typeof raw.redactSecrets === 'boolean'
        ? raw.redactSecrets
        : DEFAULT_PI_MEMORY_CONFIG.redactSecrets,
    ignoreFileGlobs,
    maxObservationsPerProject: clampInt(
      raw.maxObservationsPerProject,
      DEFAULT_PI_MEMORY_CONFIG.maxObservationsPerProject,
      100,
      20000
    )
  }
}

function normalizeObsType(val: unknown, fallback: ObservationType = 'convention'): ObservationType {
  const clean = String(val ?? '').trim().toLowerCase()
  return (OBSERVATION_TYPES as readonly string[]).includes(clean)
    ? (clean as ObservationType)
    : fallback
}

export function createPiMemoryWorkerPlugin(): WorkerPlugin {
  let ctxRef: WorkerPluginContext | null = null
  let config: PiMemoryConfig = normalizeConfig(null)
  let store: SqliteMemoryStore | null = null
  let retriever: HybridRetriever | null = null
  let injector: ContextInjector | null = null
  let collector: EventCollector | null = null
  let compressor: CompressionQueue | null = null

  const ensureStore = (ctx: WorkerPluginContext): SqliteMemoryStore => {
    if (!store || !store.isOpen()) {
      store = new SqliteMemoryStore(ctx.pluginDataDir)
      retriever = new HybridRetriever(store)
      injector = new ContextInjector(store)
    }
    return store
  }

  const resolveProjectKeyFromPayload = (
    payload: Record<string, unknown>,
    ctx: WorkerPluginContext
  ): { projectKey: string; projectPath?: string; workspaceName?: string } => {
    const explicitKey =
      typeof payload.projectKey === 'string' ? payload.projectKey.trim() : ''
    const workspaceId =
      typeof payload.workspaceId === 'string' ? payload.workspaceId.trim() : ''
    const cwd = typeof payload.cwd === 'string' ? payload.cwd.trim() : ''

    const workspaces = ctx.host.listWorkspaces()
    const matchedWs =
      (workspaceId ? workspaces.find((w) => w.id === workspaceId) : undefined) ??
      (cwd
        ? workspaces.find(
            (w) => normalizeProjectPath(w.path) === normalizeProjectPath(cwd)
          )
        : undefined)

    const resolvedKey =
      explicitKey || resolveProjectKey(matchedWs?.id ?? workspaceId, cwd || matchedWs?.path)
    const resolvedPath = normalizeProjectPath(cwd || matchedWs?.path) || undefined
    return {
      projectKey: resolvedKey,
      projectPath: resolvedPath,
      workspaceName: matchedWs?.name
    }
  }

  const buildStats = (projectKey: string): PiMemoryStats => {
    const counts = store
      ? store.countByScope(projectKey)
      : { projectCount: 0, globalCount: 0, summaryCount: 0 }
    const estimatedInjectedTokens =
      injector && config.autoInject
        ? injector.estimateInjectedTokens(projectKey, config.injectTokenBudget)
        : 0
    const queue = compressor
      ? compressor.getStatus()
      : {
          state: 'idle' as const,
          pendingCount: 0,
          processingCount: 0,
          failedCount: 0
        }
    return {
      projectKey,
      projectCount: counts.projectCount,
      globalCount: counts.globalCount,
      summaryCount: counts.summaryCount,
      estimatedInjectedTokens,
      injectTokenBudget: config.injectTokenBudget,
      queue
    }
  }

  const buildSnapshot = (projectKey: string): PiMemorySnapshot => {
    const observations = store
      ? store.listObservations({ projectKey, scope: 'project', limit: 300 })
      : []
    const globalObservations = store
      ? store.listObservations({ scope: 'global', limit: 200 })
      : []
    const summaries = store ? store.listSessionSummaries(projectKey, 40) : []
    return {
      projectKey,
      config,
      stats: buildStats(projectKey),
      observations,
      globalObservations,
      summaries
    }
  }

  const emitMemoryUpdated = (projectKey: string, sessionId?: string): void => {
    if (!ctxRef) return
    ctxRef.emit(
      'memory_updated',
      {
        projectKey,
        stats: buildStats(projectKey)
      },
      sessionId
    )
  }

  const resolveSessionMeta = (sessionId: string, cwd: string): MemoryAccessMeta => {
    if (!ctxRef) {
      return { sessionId, isEphemeral: isEphemeralSessionId(sessionId) }
    }
    const persisted = ctxRef.host.listSessions().find((s) => s.id === sessionId)
    if (!persisted) {
      const isSub =
        sessionId.startsWith('subagent-') || sessionId.startsWith('demo-subagent-')
      const ws = ctxRef.host
        .listWorkspaces()
        .find((w) => normalizeProjectPath(w.path) === normalizeProjectPath(cwd))
      return {
        sessionId,
        workspaceId: ws?.id,
        source: 'desktop',
        isSubagent: isSub,
        isEphemeral: true
      }
    }
    return {
      sessionId,
      workspaceId: persisted.workspaceId,
      source: persisted.source ?? 'desktop',
      isSubagent: false,
      isEphemeral: false
    }
  }

  const tools = createMemoryTools({
    getStore: () => store,
    getRetriever: () => retriever,
    getConfig: () => config,
    resolveSessionMeta,
    emitMemoryUpdated
  })

  return {
    manifest: {
      id: 'pi-memory',
      name: '工程记忆 (PI-Memory)',
      version: '0.1.0',
      description:
        '内置零依赖跨会话工程记忆引擎（node:sqlite FTS5 双轨检索 + 异步结构化提炼 + 3 层渐进披露 + 会话启动受控注入），与 pi-bot 严格双向硬隔离。',
      author: 'Pi-App',
      defaultEnabled: true
    },

    tools,

    async onActivate(ctx) {
      ctxRef = ctx
      const storedCfg = await ctx.storage.get<Partial<PiMemoryConfig>>(STORAGE_CONFIG_KEY)
      config = normalizeConfig(storedCfg)

      ensureStore(ctx)

      compressor = new CompressionQueue(
        () => store,
        () => ctxRef,
        () => config,
        (projectKey, sessionId) => emitMemoryUpdated(projectKey, sessionId),
        (queueStatus) => {
          ctxRef?.emit('queue_updated', queueStatus)
        }
      )

      collector = new EventCollector(
        () => store,
        () => config,
        () => compressor?.schedule(),
        (workspaceId) => emitMemoryUpdated(workspaceId)
      )

      compressor.start()
    },

    async onDeactivate() {
      if (collector) {
        collector.enqueuePendingSummariesBeforeShutdown()
        collector.dispose()
        collector = null
      }
      if (compressor) {
        await compressor.stop(3000)
        compressor = null
      }
      if (store) {
        store.close()
        store = null
      }
      retriever = null
      injector = null
      ctxRef = null
    },

    onEvent(event, ctx) {
      // Hard defense #1: reject pi-bot events immediately if ever tagged
      if (
        'session' in event &&
        event.session &&
        isPiBotSource(event.session.source)
      ) {
        return
      }
      collector?.handleEvent(event, ctx)
    },

    systemPromptSection(cwd, meta) {
      // Hard defense #1: zero read for pi-bot
      if (isPiBotSource(meta?.source)) {
        return undefined
      }
      if (!injector) return undefined
      return injector.buildSystemPromptSection(cwd, meta, config)
    },

    actions: {
      async getSnapshot(payload, ctx) {
        ensureStore(ctx)
        const p = (payload ?? {}) as Record<string, unknown>
        const { projectKey } = resolveProjectKeyFromPayload(p, ctx)
        return buildSnapshot(projectKey)
      },

      async search(payload, ctx) {
        ensureStore(ctx)
        const p = (payload ?? {}) as PiMemorySearchRequest
        const { projectKey } = resolveProjectKeyFromPayload(
          p as unknown as Record<string, unknown>,
          ctx
        )
        if (!retriever) return { projectKey, items: [], total: 0 }
        return retriever.search({
          ...p,
          projectKey
        })
      },

      async getObservation(payload, ctx) {
        const s = ensureStore(ctx)
        const p = (payload ?? {}) as { id?: number }
        const id = Math.round(Number(p.id))
        if (!Number.isInteger(id) || id <= 0) return null
        return s.getObservationById(id)
      },

      async createObservation(payload, ctx) {
        const s = ensureStore(ctx)
        const input = (payload ?? {}) as CreateObservationInput
        const { projectKey, projectPath } = resolveProjectKeyFromPayload(
          input as unknown as Record<string, unknown>,
          ctx
        )

        const redact = config.redactSecrets
        const title = sanitizeMemoryText(String(input.title ?? ''), redact).slice(0, 80)
        if (!title || title === '[PRIVATE_OMITTED]') {
          throw new Error('记忆标题不能为空')
        }

        const obsType = normalizeObsType(input.type, 'convention')
        const scope: MemoryScope =
          input.scope === 'global' || (input.scope === undefined && obsType === 'preference')
            ? 'global'
            : 'project'

        const subtitle = sanitizeMemoryText(String(input.subtitle ?? ''), redact).slice(0, 180)
        const narrative = sanitizeMemoryText(String(input.narrative ?? ''), redact).slice(0, 2000)
        const facts = sanitizeStringArray(input.facts, redact)
        const concepts = sanitizeStringArray(input.concepts, redact)
        const filesRead = sanitizeStringArray(input.filesRead, false)
        const filesModified = sanitizeStringArray(input.filesModified, false)
        const importance = clampInt(input.importance, input.pinned ? 5 : 4, 1, 5) as
          | 1
          | 2
          | 3
          | 4
          | 5

        const created = s.insertObservation(
          {
            projectKey: scope === 'global' ? GLOBAL_PROJECT_KEY : projectKey,
            projectPath,
            sessionId: input.sessionId,
            source: input.source ?? 'manual',
            scope,
            type: obsType,
            title,
            subtitle: subtitle || facts[0] || narrative.slice(0, 96),
            facts: facts.length > 0 ? facts : narrative ? [narrative.slice(0, 160)] : [],
            narrative,
            concepts,
            filesRead,
            filesModified,
            importance,
            pinned: Boolean(input.pinned)
          },
          config.maxObservationsPerProject
        )

        emitMemoryUpdated(projectKey)
        return created
      },

      async updateObservation(payload, ctx) {
        const s = ensureStore(ctx)
        const input = (payload ?? {}) as UpdateObservationInput & {
          workspaceId?: string
          cwd?: string
          projectKey?: string
        }
        const id = Math.round(Number(input.id))
        if (!Number.isInteger(id) || id <= 0) {
          throw new Error('无效的记忆 ID')
        }
        const existing = s.getObservationById(id)
        if (!existing) {
          throw new Error(`未找到记忆 #${id}`)
        }

        const { projectKey } = resolveProjectKeyFromPayload(
          input as unknown as Record<string, unknown>,
          ctx
        )
        const redact = config.redactSecrets

        const updated = s.updateObservation(id, {
          projectKey:
            input.scope === 'project'
              ? projectKey
              : input.scope === 'global'
                ? GLOBAL_PROJECT_KEY
                : undefined,
          scope: input.scope,
          type: input.type ? normalizeObsType(input.type, existing.type) : undefined,
          title:
            input.title !== undefined
              ? sanitizeMemoryText(input.title, redact).slice(0, 80)
              : undefined,
          subtitle:
            input.subtitle !== undefined
              ? sanitizeMemoryText(input.subtitle, redact).slice(0, 180)
              : undefined,
          facts:
            input.facts !== undefined
              ? sanitizeStringArray(input.facts, redact)
              : undefined,
          narrative:
            input.narrative !== undefined
              ? sanitizeMemoryText(input.narrative, redact).slice(0, 2000)
              : undefined,
          concepts:
            input.concepts !== undefined
              ? sanitizeStringArray(input.concepts, redact)
              : undefined,
          filesRead:
            input.filesRead !== undefined
              ? sanitizeStringArray(input.filesRead, false)
              : undefined,
          filesModified:
            input.filesModified !== undefined
              ? sanitizeStringArray(input.filesModified, false)
              : undefined,
          importance:
            input.importance !== undefined
              ? (clampInt(input.importance, existing.importance, 1, 5) as 1 | 2 | 3 | 4 | 5)
              : undefined,
          pinned: input.pinned
        })

        emitMemoryUpdated(
          existing.projectKey !== GLOBAL_PROJECT_KEY ? existing.projectKey : projectKey
        )
        return updated
      },

      async togglePin(payload, ctx) {
        const s = ensureStore(ctx)
        const p = (payload ?? {}) as { id?: number; projectKey?: string; workspaceId?: string; cwd?: string }
        const id = Math.round(Number(p.id))
        const existing = s.getObservationById(id)
        if (!existing) throw new Error(`未找到记忆 #${id}`)
        const updated = s.updateObservation(id, { pinned: !existing.pinned })
        const { projectKey } = resolveProjectKeyFromPayload(
          p as unknown as Record<string, unknown>,
          ctx
        )
        emitMemoryUpdated(
          existing.projectKey !== GLOBAL_PROJECT_KEY ? existing.projectKey : projectKey
        )
        return updated
      },

      async deleteObservation(payload, ctx) {
        const s = ensureStore(ctx)
        const p = (payload ?? {}) as { id?: number; projectKey?: string; workspaceId?: string; cwd?: string }
        const id = Math.round(Number(p.id))
        const existing = s.getObservationById(id)
        const ok = s.deleteObservation(id)
        const { projectKey } = resolveProjectKeyFromPayload(
          p as unknown as Record<string, unknown>,
          ctx
        )
        emitMemoryUpdated(
          existing && existing.projectKey !== GLOBAL_PROJECT_KEY
            ? existing.projectKey
            : projectKey
        )
        return { ok }
      },

      async deleteSummary(payload, ctx) {
        const s = ensureStore(ctx)
        const p = (payload ?? {}) as { id?: number; projectKey?: string; workspaceId?: string; cwd?: string }
        const id = Math.round(Number(p.id))
        const ok = s.deleteSessionSummary(id)
        const { projectKey } = resolveProjectKeyFromPayload(
          p as unknown as Record<string, unknown>,
          ctx
        )
        emitMemoryUpdated(projectKey)
        return { ok }
      },

      async getConfig(_payload, _ctx) {
        return config
      },

      async updateConfig(payload, ctx) {
        const patch = (payload ?? {}) as PiMemoryConfigPatch & {
          clearCompressionModel?: boolean
        }
        const merged: Partial<PiMemoryConfig> = {
          ...config,
          ...patch
        }
        if (patch.clearCompressionModel || patch.compressionModel === undefined && 'compressionModel' in patch) {
          merged.compressionModel = undefined
        }
        config = normalizeConfig(merged)
        await ctx.storage.set(STORAGE_CONFIG_KEY, config)
        ctx.emit('config_updated', config)
        return config
      },

      async testCompressionModel(_payload, _ctx) {
        if (!compressor) {
          return { ok: false, latencyMs: 0, error: 'PI-Memory 压缩队列尚未启动' }
        }
        return compressor.testCompressionModel()
      },

      async exportMarkdown(payload, ctx) {
        const s = ensureStore(ctx)
        const p = (payload ?? {}) as Record<string, unknown>
        const { projectKey, workspaceName } = resolveProjectKeyFromPayload(p, ctx)
        const markdown = s.exportProjectMarkdown(projectKey, workspaceName)
        return { projectKey, workspaceName: workspaceName || projectKey, markdown }
      },

      async rebuildFts(_payload, ctx) {
        const s = ensureStore(ctx)
        const indexedCount = s.rebuildFtsIndexes()
        return { ok: true, indexedCount }
      },

      async clearProjectMemory(payload, ctx) {
        const s = ensureStore(ctx)
        const p = (payload ?? {}) as Record<string, unknown>
        const { projectKey } = resolveProjectKeyFromPayload(p, ctx)
        const res = s.clearProjectMemory(projectKey)
        emitMemoryUpdated(projectKey)
        return res
      },

      async clearFailedJobs(_payload, ctx) {
        const s = ensureStore(ctx)
        const cleared = s.clearFailedJobs()
        if (compressor) {
          ctx.emit('queue_updated', compressor.getStatus())
        }
        return { cleared }
      },

      async retryFailedJobs(_payload, ctx) {
        const s = ensureStore(ctx)
        const retried = s.retryFailedJobs()
        if (retried > 0) {
          compressor?.schedule(200)
        }
        if (compressor) {
          ctx.emit('queue_updated', compressor.getStatus())
        }
        return { retried }
      }
    }
  }
}
