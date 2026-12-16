import {
  GLOBAL_PROJECT_KEY,
  OBSERVATION_TYPES,
  type ExtractedObservation,
  type ExtractedSessionSummary,
  type MemoryScope,
  type ObservationRecord,
  type ObservationType,
  type PendingJobRecord,
  type PiMemoryConfig,
  type PiMemoryQueueStatus,
  type SessionSummaryJobPayload,
  type TestCompressionModelResult,
  type TurnDigestPayload
} from '../../../shared/pi-memory-types'
import type { WorkerPluginContext } from '../../../shared/plugin-types'
import { sanitizeMemoryText, sanitizeStringArray } from './guard'
import type { SqliteMemoryStore } from './sqlite-store'

const DEBOUNCE_MS = 1500
const MAX_JOB_ATTEMPTS = 3
const COMPLETE_TIMEOUT_MS = 30_000

const OBSERVATION_SYSTEM_PROMPT = `你是 Pi Desktop 的工程记忆提炼器（PI-Memory Compressor）。
你的任务是从一段真实的软件开发对话轮次摘要中，判断是否存在值得跨会话长期保留的工程价值，并输出严格 JSON。

判断原则：
1. 只有包含明确技术决策、Bug 根因与修复、新功能关键入口、架构重构、环境/库踩坑发现、项目规范约定或开发者个人偏好时，才设置 "shouldSave": true。
2. 纯寒暄、简单确认、未得出结论的临时试探、或者仅仅重复已知显而易见的琐事，必须设置 "shouldSave": false。
3. 严禁输出任何敏感凭据、API Key、密码或被标记为 [PRIVATE_OMITTED] 的私密内容。
4. type 只能从以下 7 种选择：
   - decision: 架构/技术选型与权衡结论
   - bugfix: Bug 根因与修复方案
   - feature: 新增功能与关键实现入口
   - refactor: 重构原因与新旧结构映射
   - discovery: 对代码库、第三方库或环境的踩坑发现
   - convention: 项目编码规范、构建命令、目录约定
   - preference: 用户跨项目通用个人偏好（此时 scope 必须为 "global"）
5. 仅输出纯 JSON 对象，不要包含任何解释性前后缀。

JSON Schema：
{
  "shouldSave": boolean,
  "scope": "project" | "global",
  "type": "decision" | "bugfix" | "feature" | "refactor" | "discovery" | "convention" | "preference",
  "title": "≤60字，一眼看懂核心结论",
  "subtitle": "一句话补充上下文",
  "facts": ["2~5条原子化事实，每条≤120字"],
  "narrative": "≤400字：背景、根因、为什么这样决定",
  "concepts": ["3~8个中英文技术关键词/模块名"],
  "filesRead": ["涉及读取的关键文件路径"],
  "filesModified": ["涉及修改的关键文件路径"],
  "importance": 1 | 2 | 3 | 4 | 5
}`

const SUMMARY_SYSTEM_PROMPT = `你是 Pi Desktop 的会话接续摘要生成器（PI-Memory Session Summarizer）。
根据本次开发会话中产生的工程记忆条目（及可选压缩摘要），生成一份简洁、高密度的会话接续摘要，帮助开发者在下次开启新会话时迅速接续工作。
仅输出纯 JSON 对象，不要包含多余说明。

JSON Schema：
{
  "request": "本次会话的核心目标/需求（1~2句）",
  "investigated": "调研与排查过的模块或方案（1~2句）",
  "learned": "关键结论与踩坑收获（1~2句）",
  "completed": "已完成的具体工作（1~2句）",
  "nextSteps": "后续待办或建议下一步（1~2句，如已全部完成可写无明显遗留）"
}`

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim()
  if (!trimmed) return null

  // Strip markdown code fences if present
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed

  try {
    const parsed = JSON.parse(candidate)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // Try extracting outermost {...}
    const first = candidate.indexOf('{')
    const last = candidate.lastIndexOf('}')
    if (first >= 0 && last > first) {
      try {
        const sliced = JSON.parse(candidate.slice(first, last + 1))
        if (sliced && typeof sliced === 'object' && !Array.isArray(sliced)) {
          return sliced as Record<string, unknown>
        }
      } catch {
        return null
      }
    }
  }
  return null
}

function normalizeExtractedObservation(
  raw: Record<string, unknown>,
  fallbackFilesRead: string[],
  fallbackFilesModified: string[],
  redactSecrets: boolean
): ExtractedObservation | null {
  const shouldSave = Boolean(raw.shouldSave)
  if (!shouldSave) {
    return {
      shouldSave: false,
      scope: 'project',
      type: 'discovery',
      title: '',
      subtitle: '',
      facts: [],
      narrative: '',
      concepts: [],
      filesRead: [],
      filesModified: [],
      importance: 1
    }
  }

  const rawType = String(raw.type ?? 'discovery').trim().toLowerCase()
  const type: ObservationType = (OBSERVATION_TYPES as readonly string[]).includes(rawType)
    ? (rawType as ObservationType)
    : 'discovery'

  const scope: MemoryScope =
    type === 'preference' || raw.scope === 'global' ? 'global' : 'project'

  const title = sanitizeMemoryText(String(raw.title ?? ''), redactSecrets).slice(0, 80)
  if (!title || title === '[PRIVATE_OMITTED]') {
    return null
  }

  const subtitle = sanitizeMemoryText(String(raw.subtitle ?? ''), redactSecrets).slice(0, 180)
  const narrative = sanitizeMemoryText(String(raw.narrative ?? ''), redactSecrets).slice(0, 1200)
  const facts = sanitizeStringArray(
    Array.isArray(raw.facts) ? (raw.facts as string[]) : [],
    redactSecrets
  ).slice(0, 6)
  const concepts = sanitizeStringArray(
    Array.isArray(raw.concepts) ? (raw.concepts as string[]) : [],
    redactSecrets
  ).slice(0, 10)
  const filesRead = sanitizeStringArray(
    Array.isArray(raw.filesRead) && raw.filesRead.length > 0
      ? (raw.filesRead as string[])
      : fallbackFilesRead,
    false
  ).slice(0, 20)
  const filesModified = sanitizeStringArray(
    Array.isArray(raw.filesModified) && raw.filesModified.length > 0
      ? (raw.filesModified as string[])
      : fallbackFilesModified,
    false
  ).slice(0, 20)

  const impNum = Math.round(Number(raw.importance ?? 3))
  const importance = (
    impNum <= 1 ? 1 : impNum === 2 ? 2 : impNum === 3 ? 3 : impNum === 4 ? 4 : 5
  ) as 1 | 2 | 3 | 4 | 5

  return {
    shouldSave: true,
    scope,
    type,
    title,
    subtitle,
    facts,
    narrative,
    concepts,
    filesRead,
    filesModified,
    importance
  }
}

function normalizeExtractedSummary(
  raw: Record<string, unknown>,
  redactSecrets: boolean
): ExtractedSessionSummary {
  const cleanField = (val: unknown, maxLen = 360) =>
    sanitizeMemoryText(String(val ?? ''), redactSecrets).slice(0, maxLen)
  return {
    request: cleanField(raw.request),
    investigated: cleanField(raw.investigated),
    learned: cleanField(raw.learned),
    completed: cleanField(raw.completed),
    nextSteps: cleanField(raw.nextSteps)
  }
}

function tokenizeForSimilarity(text: string): Set<string> {
  const set = new Set<string>()
  const lower = text.toLowerCase().trim()
  // ASCII words
  for (const w of lower.match(/[a-z0-9_]+/g) ?? []) {
    if (w.length >= 2) set.add(w)
  }
  // CJK 2-grams
  for (const seq of lower.match(/[\u4e00-\u9fff]+/g) ?? []) {
    if (seq.length <= 2) {
      set.add(seq)
    } else {
      for (let i = 0; i <= seq.length - 2; i++) {
        set.add(seq.slice(i, i + 2))
      }
    }
  }
  return set
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0
  let intersection = 0
  for (const item of a) {
    if (b.has(item)) intersection++
  }
  const union = a.size + b.size - intersection
  return union > 0 ? intersection / union : 0
}

export function findSimilarObservationForMerge(
  candidates: ObservationRecord[],
  incoming: ExtractedObservation
): ObservationRecord | null {
  if (candidates.length === 0) return null

  const incomingTitleLower = incoming.title.toLowerCase().trim()
  const incomingTitleTokens = tokenizeForSimilarity(incoming.title)
  const incomingFiles = new Set(
    incoming.filesModified.map((f) => f.replace(/\\/g, '/').toLowerCase())
  )

  let best: { obs: ObservationRecord; score: number } | null = null

  for (const cand of candidates) {
    const candTitleLower = cand.title.toLowerCase().trim()
    let titleSim = jaccardSimilarity(
      incomingTitleTokens,
      tokenizeForSimilarity(cand.title)
    )
    if (
      candTitleLower === incomingTitleLower ||
      (incomingTitleLower.length >= 8 &&
        (candTitleLower.includes(incomingTitleLower) ||
          incomingTitleLower.includes(candTitleLower)))
    ) {
      titleSim = Math.max(titleSim, 0.85)
    }

    let fileSim = 0
    if (incomingFiles.size > 0 && cand.filesModified.length > 0) {
      const candFiles = new Set(
        cand.filesModified.map((f) => f.replace(/\\/g, '/').toLowerCase())
      )
      fileSim = jaccardSimilarity(incomingFiles, candFiles)
    }

    const combined =
      incomingFiles.size > 0 && cand.filesModified.length > 0
        ? titleSim * 0.65 + fileSim * 0.35
        : titleSim

    if (combined >= 0.55 && (!best || combined > best.score)) {
      best = { obs: cand, score: combined }
    }
  }

  return best?.obs ?? null
}

function mergeUniqueStrings(a: string[], b: string[], limit: number): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of [...a, ...b]) {
    const clean = item.trim()
    if (!clean) continue
    const key = clean.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      out.push(clean)
      if (out.length >= limit) break
    }
  }
  return out
}

export class CompressionQueue {
  private running = false
  private stopped = false
  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private activePromise: Promise<void> | null = null
  private lastProcessedAt?: number
  private lastRuntimeError?: string

  constructor(
    private readonly getStore: () => SqliteMemoryStore | null,
    private readonly getContext: () => WorkerPluginContext | null,
    private readonly getConfig: () => PiMemoryConfig,
    private readonly onMemoryUpdated: (projectKey: string, sessionId?: string) => void,
    private readonly onQueueUpdated: (status: PiMemoryQueueStatus) => void
  ) {}

  start(): void {
    this.stopped = false
    const store = this.getStore()
    if (!store) return
    store.resetStuckProcessingJobs()
    const counts = store.getQueueCounts()
    if (counts.pendingCount > 0) {
      this.schedule(500)
    }
    this.emitQueueStatus()
  }

  schedule(delayMs = DEBOUNCE_MS): void {
    if (this.stopped) return
    if (this.running) return
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      void this.drain()
    }, delayMs)
    if (typeof this.debounceTimer.unref === 'function') {
      this.debounceTimer.unref()
    }
    this.emitQueueStatus()
  }

  getStatus(): PiMemoryQueueStatus {
    const store = this.getStore()
    const counts = store
      ? store.getQueueCounts()
      : { pendingCount: 0, processingCount: 0, failedCount: 0, lastError: undefined }
    return {
      state: this.running ? 'processing' : 'idle',
      pendingCount: counts.pendingCount,
      processingCount: counts.processingCount,
      failedCount: counts.failedCount,
      lastProcessedAt: this.lastProcessedAt,
      lastError: this.lastRuntimeError ?? counts.lastError
    }
  }

  private emitQueueStatus(): void {
    this.onQueueUpdated(this.getStatus())
  }

  private resolveCompressionModel(): { providerId?: string; modelId?: string } {
    const cfg = this.getConfig()
    if (cfg.compressionModel?.provider && cfg.compressionModel?.id) {
      return {
        providerId: cfg.compressionModel.provider,
        modelId: cfg.compressionModel.id
      }
    }
    return {}
  }

  private async drain(): Promise<void> {
    if (this.running || this.stopped) return
    this.running = true
    this.emitQueueStatus()

    const work = (async () => {
      try {
        while (!this.stopped) {
          const store = this.getStore()
          const ctx = this.getContext()
          if (!store || !ctx) break

          const job = store.claimNextPendingJob()
          if (!job) break

          if (job.jobType === 'turn_digest') {
            const extras = store.claimAdditionalPendingTurnJobsForSession(job.sessionId, 4)
            const batch = [job, ...extras]
            await this.processTurnDigestBatch(batch, store, ctx)
          } else if (job.jobType === 'session_summary') {
            await this.processSessionSummaryJob(job, store, ctx)
          } else {
            store.completeJobs([job.id])
          }

          this.lastProcessedAt = Date.now()
          this.emitQueueStatus()
        }
      } finally {
        this.running = false
        this.activePromise = null
        this.emitQueueStatus()
      }
    })()

    this.activePromise = work
    await work
  }

  private async processTurnDigestBatch(
    jobs: PendingJobRecord[],
    store: SqliteMemoryStore,
    ctx: WorkerPluginContext
  ): Promise<void> {
    const jobIds = jobs.map((j) => j.id)
    try {
      const payloads: TurnDigestPayload[] = []
      for (const j of jobs) {
        try {
          payloads.push(JSON.parse(j.payloadJson) as TurnDigestPayload)
        } catch {
          // skip corrupt job payload
        }
      }
      if (payloads.length === 0) {
        store.completeJobs(jobIds)
        return
      }

      const last = payloads[payloads.length - 1]
      const allFilesRead = mergeUniqueStrings(
        payloads.flatMap((p) => p.filesRead),
        [],
        25
      )
      const allFilesModified = mergeUniqueStrings(
        payloads.flatMap((p) => p.filesModified),
        [],
        25
      )

      const sections = payloads.map((p, idx) => {
        const lines: string[] = [`### 轮次 ${idx + 1}`]
        if (p.userPrompt) lines.push(`**用户**：\n${p.userPrompt}`)
        if (p.tools.length > 0) {
          lines.push(
            '**关键操作**：',
            ...p.tools.map((t) => `- [${t.toolName} · ${t.status}] ${t.summary}`)
          )
        }
        if (p.assistantResponse) lines.push(`**助手结论**：\n${p.assistantResponse}`)
        return lines.join('\n')
      })

      const prompt = [
        `会话标题：${last.sessionTitle}`,
        last.projectPath ? `工作区路径：${last.projectPath}` : '',
        allFilesModified.length > 0 ? `修改文件：${allFilesModified.join(', ')}` : '',
        allFilesRead.length > 0 ? `读取文件：${allFilesRead.slice(0, 15).join(', ')}` : '',
        '',
        ...sections,
        '',
        '请按要求输出严格 JSON：'
      ]
        .filter(Boolean)
        .join('\n')

      const modelSpec = this.resolveCompressionModel()
      const rawText = await ctx.host.completeText({
        providerId: modelSpec.providerId,
        modelId: modelSpec.modelId,
        thinkingLevel: 'off',
        systemPrompt: OBSERVATION_SYSTEM_PROMPT,
        prompt,
        maxTokens: 1200,
        timeoutMs: COMPLETE_TIMEOUT_MS
      })

      const parsed = extractJsonObject(rawText)
      if (!parsed) {
        throw new Error('压缩模型未返回合法 JSON')
      }

      const config = this.getConfig()
      const extracted = normalizeExtractedObservation(
        parsed,
        allFilesRead,
        allFilesModified,
        config.redactSecrets
      )

      if (extracted && extracted.shouldSave) {
        const targetProjectKey =
          extracted.scope === 'global' ? GLOBAL_PROJECT_KEY : last.projectKey
        const recentSameType = store.findRecentByProjectAndType(
          targetProjectKey,
          extracted.type,
          30,
          20
        )
        const match = findSimilarObservationForMerge(recentSameType, extracted)

        if (match) {
          const mergedFacts = mergeUniqueStrings(match.facts, extracted.facts, 8)
          const mergedConcepts = mergeUniqueStrings(match.concepts, extracted.concepts, 12)
          const mergedFilesRead = mergeUniqueStrings(match.filesRead, extracted.filesRead, 25)
          const mergedFilesModified = mergeUniqueStrings(
            match.filesModified,
            extracted.filesModified,
            25
          )
          const mergedNarrative =
            extracted.narrative && extracted.narrative !== match.narrative
              ? match.narrative
                ? `${match.narrative}\n\n[补充更新] ${extracted.narrative}`.slice(0, 1600)
                : extracted.narrative
              : match.narrative

          store.updateObservation(match.id, {
            subtitle: extracted.subtitle || match.subtitle,
            facts: mergedFacts,
            narrative: mergedNarrative,
            concepts: mergedConcepts,
            filesRead: mergedFilesRead,
            filesModified: mergedFilesModified,
            importance: Math.max(match.importance, extracted.importance) as 1 | 2 | 3 | 4 | 5,
            incrementHitCount: true
          })
        } else {
          store.insertObservation(
            {
              projectKey: targetProjectKey,
              projectPath: last.projectPath,
              sessionId: last.sessionId,
              source: last.source,
              scope: extracted.scope,
              type: extracted.type,
              title: extracted.title,
              subtitle: extracted.subtitle,
              facts: extracted.facts,
              narrative: extracted.narrative,
              concepts: extracted.concepts,
              filesRead: extracted.filesRead,
              filesModified: extracted.filesModified,
              importance: extracted.importance,
              pinned: false
            },
            config.maxObservationsPerProject
          )
        }

        this.onMemoryUpdated(last.projectKey, last.sessionId)
      }

      this.lastRuntimeError = undefined
      store.completeJobs(jobIds)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.lastRuntimeError = msg
      const hasRetryable = store.failJobs(jobIds, msg, MAX_JOB_ATTEMPTS)
      if (hasRetryable && !this.stopped) {
        const maxAttemptsSeen = Math.max(...jobs.map((j) => j.attempts + 1), 1)
        const backoff = Math.min(12_000, 1500 * Math.pow(2, maxAttemptsSeen))
        setTimeout(() => {
          if (!this.stopped) this.schedule(200)
        }, backoff).unref?.()
      }
    }
  }

  private async processSessionSummaryJob(
    job: PendingJobRecord,
    store: SqliteMemoryStore,
    ctx: WorkerPluginContext
  ): Promise<void> {
    try {
      const payload = JSON.parse(job.payloadJson) as SessionSummaryJobPayload
      const sessionObs = store.listObservationsBySession(payload.sessionId)
      if (sessionObs.length === 0 && !payload.compactionSummary) {
        store.completeJobs([job.id])
        return
      }

      const obsLines = sessionObs.map((o) => {
        const facts = o.facts.length > 0 ? ` | 事实：${o.facts.slice(0, 3).join('；')}` : ''
        return `- [#${o.id}][${o.type}] ${o.title}${facts}`
      })

      const prompt = [
        `会话标题：${payload.sessionTitle}`,
        payload.compactionSummary
          ? `宿主压缩摘要：\n${payload.compactionSummary}\n`
          : '',
        obsLines.length > 0
          ? `本会话提炼的工程记忆（共 ${sessionObs.length} 条）：\n${obsLines.join('\n')}`
          : '',
        '',
        '请输出严格 JSON 会话接续摘要：'
      ]
        .filter(Boolean)
        .join('\n')

      const modelSpec = this.resolveCompressionModel()
      const rawText = await ctx.host.completeText({
        providerId: modelSpec.providerId,
        modelId: modelSpec.modelId,
        thinkingLevel: 'off',
        systemPrompt: SUMMARY_SYSTEM_PROMPT,
        prompt,
        maxTokens: 900,
        timeoutMs: COMPLETE_TIMEOUT_MS
      })

      const parsed = extractJsonObject(rawText)
      if (!parsed) {
        throw new Error('会话摘要生成未返回合法 JSON')
      }

      const summary = normalizeExtractedSummary(parsed, this.getConfig().redactSecrets)
      store.upsertSessionSummary({
        projectKey: payload.projectKey,
        sessionId: payload.sessionId,
        sessionTitle: payload.sessionTitle,
        request: summary.request,
        investigated: summary.investigated,
        learned: summary.learned,
        completed: summary.completed,
        nextSteps: summary.nextSteps,
        observationCount: sessionObs.length
      })

      this.lastRuntimeError = undefined
      store.completeJobs([job.id])
      this.onMemoryUpdated(payload.projectKey, payload.sessionId)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.lastRuntimeError = msg
      store.failJobs([job.id], msg, MAX_JOB_ATTEMPTS)
    }
  }

  async testCompressionModel(): Promise<TestCompressionModelResult> {
    const ctx = this.getContext()
    if (!ctx) {
      return { ok: false, latencyMs: 0, error: 'PI-Memory 插件尚未激活' }
    }
    const modelSpec = this.resolveCompressionModel()
    const started = Date.now()
    try {
      const text = await ctx.host.completeText({
        providerId: modelSpec.providerId,
        modelId: modelSpec.modelId,
        thinkingLevel: 'off',
        systemPrompt: 'Return ONLY valid JSON: {"ok":true,"echo":"pi-memory-ready"}',
        prompt: 'ping',
        maxTokens: 64,
        timeoutMs: 15_000
      })
      const latencyMs = Date.now() - started
      const parsed = extractJsonObject(text)
      const label =
        modelSpec.providerId && modelSpec.modelId
          ? `${modelSpec.providerId}/${modelSpec.modelId}`
          : '跟随应用默认模型'
      return {
        ok: true,
        latencyMs,
        modelLabel: label,
        preview: parsed ? JSON.stringify(parsed) : text.trim().slice(0, 120)
      }
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }

  async stop(flushTimeoutMs = 3000): Promise<void> {
    this.stopped = true
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    if (this.activePromise) {
      await Promise.race([
        this.activePromise.catch(() => {}),
        new Promise<void>((resolve) => setTimeout(resolve, flushTimeoutMs))
      ])
    }
  }
}
