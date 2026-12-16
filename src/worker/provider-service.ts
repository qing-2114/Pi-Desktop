import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type {
  ModelInfo,
  ModelProvider,
  ModelProviderInput,
  ProviderApiFormat,
  ProviderModelConfig,
  ThinkingLevelMap
} from '../shared/models'
import type { ConnectivityResult, FetchModelsRequest } from '../shared/protocol'
import type { PiModelRuntimeAdapter } from './adapters/pi-adapter'
import type { IsolatedAppPaths } from './paths'

interface ModelsJsonModelEntry {
  id: string
  name?: string
  reasoning?: boolean
  thinkingLevelMap?: ThinkingLevelMap
  input?: Array<'text' | 'image'>
  contextWindow?: number
  maxTokens?: number
  cost?: {
    input: number
    output: number
    cacheRead: number
    cacheWrite: number
  }
}

interface ModelsJsonProviderEntry {
  name?: string
  baseUrl?: string
  api?: string
  models?: ModelsJsonModelEntry[]
}

interface ModelsJsonFile {
  providers: Record<string, ModelsJsonProviderEntry>
}

interface AuthJsonEntry {
  type: 'api_key'
  key: string
}

interface ProviderMetaEntry {
  id: string
  note?: string
  defaultModelIds?: string[]
  createdAt: number
  updatedAt: number
}

interface ModelsMetaFile {
  order: string[]
  providers: Record<string, ProviderMetaEntry>
}

const VALID_API_FORMATS = new Set<ProviderApiFormat>([
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
  'google-generative-ai'
])

function writeJsonAtomic(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf-8')
  renameSync(tmpPath, filePath)
}

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!existsSync(filePath)) return fallback
    return JSON.parse(readFileSync(filePath, 'utf-8')) as T
  } catch {
    return fallback
  }
}

function isLocalBaseUrl(baseUrl: string): boolean {
  try {
    const parsed = new URL(baseUrl)
    const host = parsed.hostname.toLowerCase()
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]'
  } catch {
    return false
  }
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '')
}

function inferModelMeta(
  id: string,
  displayName?: string,
  raw?: Record<string, unknown>,
  fallbackOwner?: string
): ProviderModelConfig {
  const lower = id.toLowerCase()
  const reasoning =
    typeof raw?.reasoning === 'boolean'
      ? raw.reasoning
      : /(^|[/-])(o1|o3|o4|r1|reasoner|thinking|claude-3-7|claude-sonnet-4|claude-opus-4|gemini-2\.5|qwq|deepseek-r1|gpt-5|gpt-6)/i.test(
          lower
        )

  const ctxRaw =
    raw?.context_length ??
    raw?.contextWindow ??
    raw?.inputTokenLimit ??
    raw?.max_context_length
  let contextWindow =
    typeof ctxRaw === 'number' && Number.isFinite(ctxRaw) && ctxRaw > 0
      ? ctxRaw
      : 128000
  if (ctxRaw === undefined) {
    if (lower.includes('gemini-2') || lower.includes('gemini-1.5') || lower.includes('gpt-4.1')) {
      contextWindow = 1000000
    } else if (lower.includes('claude')) {
      contextWindow = 200000
    }
  }

  const maxOutRaw =
    raw?.max_output_tokens ??
    raw?.maxTokens ??
    raw?.outputTokenLimit ??
    raw?.max_tokens
  const maxTokens =
    typeof maxOutRaw === 'number' && Number.isFinite(maxOutRaw) && maxOutRaw > 0
      ? maxOutRaw
      : reasoning
        ? 32768
        : 16384

  const supportsImage =
    /(claude|gpt-4|gpt-5|gpt-6|o3|o4|gemini|vision|vl|pixtral|llama-4)/i.test(lower)

  const ownedBy =
    typeof raw?.owned_by === 'string' && raw.owned_by.trim()
      ? raw.owned_by.trim()
      : fallbackOwner

  return {
    id,
    name: displayName?.trim() || id,
    reasoning,
    contextWindow,
    maxTokens,
    inputModalities: supportsImage ? ['text', 'image'] : ['text'],
    ownedBy
  }
}

export class ProviderService {
  private providers: ModelProvider[] = []

  constructor(
    private readonly paths: IsolatedAppPaths,
    private readonly modelRuntime: PiModelRuntimeAdapter
  ) {
    this.loadFromDisk()
  }

  async initializeRuntime(): Promise<void> {
    await this.syncAllToRuntime()
  }

  list(): ModelProvider[] {
    return structuredClone(this.providers)
  }

  getById(providerId: string): ModelProvider | undefined {
    return this.providers.find((p) => p.id === providerId)
  }

  resolveProviderId(providerIdOrName: string): string {
    const byId = this.providers.find((p) => p.id === providerIdOrName)
    if (byId) return byId.id
    const lower = providerIdOrName.toLowerCase()
    const byName = this.providers.find((p) => p.name.toLowerCase() === lower)
    if (byName) return byName.id
    return providerIdOrName
  }

  resolveModelDisplay(
    providerId: string,
    modelId: string
  ): { provider: string; id: string; name: string } {
    const prov =
      this.providers.find((p) => p.id === providerId) ??
      this.providers.find((p) => p.name === providerId)
    if (prov) {
      const m = prov.models.find((item) => item.id === modelId)
      return {
        provider: prov.name,
        id: modelId,
        name: m?.name || modelId
      }
    }
    const runtimeModel = this.modelRuntime.findModel(providerId, modelId)
    return {
      provider: providerId,
      id: modelId,
      name: runtimeModel?.name || modelId
    }
  }

  listModels(): ModelInfo[] {
    const list: ModelInfo[] = []
    for (const p of this.providers) {
      for (const m of p.models) {
        list.push({
          provider: p.name,
          providerId: p.id,
          id: m.id,
          name: m.name || m.id,
          reasoning: m.reasoning,
          contextWindow: m.contextWindow,
          maxTokens: m.maxTokens,
          inputModalities: m.inputModalities,
          thinkingLevelMap: m.thinkingLevelMap,
          isDefault: m.isDefault
        })
      }
    }
    return list
  }

  async refreshModels(): Promise<ModelInfo[]> {
    this.loadFromDisk()
    await this.syncAllToRuntime()
    return this.listModels()
  }

  async add(input: ModelProviderInput): Promise<ModelProvider> {
    const now = Date.now()
    const slug = input.name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24)
    const id = `prov-${slug || 'custom'}-${now.toString(36)}-${Math.random().toString(36).slice(2, 5)}`
    const provider: ModelProvider = {
      id,
      name: input.name.trim(),
      note: input.note?.trim() || undefined,
      apiFormat: input.apiFormat,
      apiKey: input.apiKey.trim(),
      baseUrl: normalizeBaseUrl(input.baseUrl),
      models: input.models.map((m) => ({
        ...m,
        id: m.id.trim(),
        name: m.name.trim() || m.id.trim()
      })),
      createdAt: now,
      updatedAt: now
    }
    this.providers = [provider, ...this.providers]
    this.persistToDisk()
    await this.syncAllToRuntime()
    return structuredClone(provider)
  }

  async update(providerId: string, input: ModelProviderInput): Promise<ModelProvider> {
    const idx = this.providers.findIndex((p) => p.id === providerId)
    if (idx === -1) {
      throw new Error(`未找到模型供应商：${providerId}`)
    }
    const existing = this.providers[idx]
    const updated: ModelProvider = {
      ...existing,
      name: input.name.trim(),
      note: input.note?.trim() || undefined,
      apiFormat: input.apiFormat,
      apiKey: input.apiKey.trim(),
      baseUrl: normalizeBaseUrl(input.baseUrl),
      models: input.models.map((m) => ({
        ...m,
        id: m.id.trim(),
        name: m.name.trim() || m.id.trim()
      })),
      updatedAt: Date.now()
    }
    this.providers[idx] = updated
    this.persistToDisk()
    await this.syncAllToRuntime()
    return structuredClone(updated)
  }

  async delete(providerId: string): Promise<void> {
    const existed = this.providers.some((p) => p.id === providerId)
    if (!existed) return
    this.providers = this.providers.filter((p) => p.id !== providerId)
    this.persistToDisk()
    await this.modelRuntime.removeRuntimeApiKey(providerId).catch(() => {})
    await this.syncAllToRuntime()
  }

  async checkConnectivity(providerId: string): Promise<ConnectivityResult> {
    const provider = this.providers.find((p) => p.id === providerId)
    if (!provider) {
      return { ok: false, error: '未找到该供应商配置' }
    }

    const baseUrl = normalizeBaseUrl(provider.baseUrl)
    try {
      const parsed = new URL(baseUrl)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { ok: false, error: 'Base URL 必须以 http:// 或 https:// 开头' }
      }
    } catch {
      return { ok: false, error: 'Base URL 格式无效' }
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 12000)
    const startedAt = Date.now()

    try {
      const { url, headers } = this.buildProbeRequest({
        apiFormat: provider.apiFormat,
        baseUrl,
        apiKey: provider.apiKey
      })

      const res = await fetch(url, {
        method: 'GET',
        headers,
        signal: controller.signal
      })
      const latencyMs = Math.max(1, Date.now() - startedAt)

      if (res.ok) {
        return { ok: true, latencyMs }
      }

      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          latencyMs,
          error: `鉴权失败 (HTTP ${res.status})，请检查 API Key`
        }
      }

      // Some compatible endpoints don't implement GET /models (404/405), try a lightweight HEAD/GET to baseUrl
      if (res.status === 404 || res.status === 405) {
        const bodyText = await res.text().catch(() => '')
        return {
          ok: false,
          latencyMs,
          error: `端点返回 HTTP ${res.status}${bodyText ? `：${bodyText.slice(0, 120)}` : ''}`
        }
      }

      const detail = await res.text().catch(() => '')
      return {
        ok: false,
        latencyMs,
        error: `HTTP ${res.status}${detail ? `：${detail.slice(0, 140)}` : ''}`
      }
    } catch (err) {
      const message =
        err instanceof Error
          ? err.name === 'AbortError'
            ? '请求超时 (12s)'
            : err.message
          : String(err)
      return { ok: false, error: message }
    } finally {
      clearTimeout(timer)
    }
  }

  async fetchModels(draft: FetchModelsRequest): Promise<ProviderModelConfig[]> {
    const baseUrl = normalizeBaseUrl(draft.baseUrl)
    try {
      const parsed = new URL(baseUrl)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Base URL 必须以 http:// 或 https:// 开头')
      }
    } catch (e) {
      throw new Error(e instanceof Error ? e.message : 'Base URL 格式无效')
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15000)

    try {
      const { url, headers } = this.buildProbeRequest({
        apiFormat: draft.apiFormat,
        baseUrl,
        apiKey: draft.apiKey.trim()
      })

      const res = await fetch(url, {
        method: 'GET',
        headers,
        signal: controller.signal
      })

      if (!res.ok) {
        const body = await res.text().catch(() => '')
        throw new Error(
          `获取模型列表失败 (HTTP ${res.status})${body ? `：${body.slice(0, 160)}` : ''}`
        )
      }

      const json = (await res.json()) as Record<string, unknown>
      const out: ProviderModelConfig[] = []
      const seen = new Set<string>()

      if (draft.apiFormat === 'google-generative-ai') {
        const list = Array.isArray(json.models) ? json.models : []
        for (const entry of list) {
          if (!entry || typeof entry !== 'object') continue
          const rec = entry as Record<string, unknown>
          const rawName = String(rec.name ?? '')
          const id = rawName.replace(/^models\//, '')
          if (!id || seen.has(id)) continue
          const methods = Array.isArray(rec.supportedGenerationMethods)
            ? (rec.supportedGenerationMethods as string[])
            : []
          if (
            methods.length > 0 &&
            !methods.includes('generateContent') &&
            !methods.includes('streamGenerateContent')
          ) {
            continue
          }
          seen.add(id)
          out.push(
            inferModelMeta(
              id,
              typeof rec.displayName === 'string' ? rec.displayName : id,
              rec,
              'google'
            )
          )
        }
      } else {
        // OpenAI (/models -> { data: [...] }) & Anthropic (/v1/models -> { data: [...] })
        const list = Array.isArray(json.data)
          ? json.data
          : Array.isArray(json.models)
            ? json.models
            : []
        for (const entry of list) {
          if (!entry || typeof entry !== 'object') continue
          const rec = entry as Record<string, unknown>
          const id = String(rec.id ?? rec.name ?? '').trim()
          if (!id || seen.has(id)) continue
          seen.add(id)
          const displayName =
            typeof rec.display_name === 'string'
              ? rec.display_name
              : typeof rec.name === 'string'
                ? rec.name
                : id
          const fallbackOwner =
            draft.apiFormat === 'anthropic-messages' ? 'anthropic' : 'openai'
          out.push(inferModelMeta(id, displayName, rec, fallbackOwner))
        }
      }

      return out.sort((a, b) => a.id.localeCompare(b.id))
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error('获取模型列表超时 (15s)')
      }
      throw err
    } finally {
      clearTimeout(timer)
    }
  }

  private buildProbeRequest(draft: FetchModelsRequest): {
    url: string
    headers: Record<string, string>
  } {
    const base = normalizeBaseUrl(draft.baseUrl)
    const key = draft.apiKey.trim()

    if (draft.apiFormat === 'anthropic-messages') {
      const url = /\/v\d+$/.test(base) ? `${base}/models` : `${base}/v1/models`
      const headers: Record<string, string> = {
        Accept: 'application/json',
        'anthropic-version': '2023-06-01'
      }
      if (key) {
        headers['x-api-key'] = key
      }
      return { url, headers }
    }

    if (draft.apiFormat === 'google-generative-ai') {
      const root = /\/v\d+(beta\d*)?$/.test(base) ? base : `${base}/v1beta`
      const url = key
        ? `${root}/models?key=${encodeURIComponent(key)}`
        : `${root}/models`
      return {
        url,
        headers: { Accept: 'application/json' }
      }
    }

    // openai-completions / openai-responses
    const url = /\/models$/.test(base) ? base : `${base}/models`
    const headers: Record<string, string> = {
      Accept: 'application/json'
    }
    if (key) {
      headers.Authorization = `Bearer ${key}`
    }
    return { url, headers }
  }

  private loadFromDisk(): void {
    const modelsFile = readJsonSafe<ModelsJsonFile>(this.paths.modelsJsonPath, {
      providers: {}
    })
    const authFile = readJsonSafe<Record<string, AuthJsonEntry>>(
      this.paths.authJsonPath,
      {}
    )
    const metaFile = readJsonSafe<ModelsMetaFile>(this.paths.modelsMetaPath, {
      order: [],
      providers: {}
    })

    const rawProviders = modelsFile?.providers ?? {}
    const orderedIds = [
      ...metaFile.order.filter((id) => id in rawProviders),
      ...Object.keys(rawProviders).filter((id) => !metaFile.order.includes(id))
    ]

    const loaded: ModelProvider[] = []
    const now = Date.now()

    for (const id of orderedIds) {
      const entry = rawProviders[id]
      if (!entry || typeof entry !== 'object') continue
      const meta = metaFile.providers[id]
      const apiFormat: ProviderApiFormat = VALID_API_FORMATS.has(
        entry.api as ProviderApiFormat
      )
        ? (entry.api as ProviderApiFormat)
        : 'openai-completions'
      const defaultSet = new Set(meta?.defaultModelIds ?? [])
      const authEntry = authFile[id]
      const apiKey =
        authEntry && authEntry.type === 'api_key' && typeof authEntry.key === 'string'
          ? authEntry.key
          : ''

      loaded.push({
        id,
        name: entry.name?.trim() || id,
        note: meta?.note,
        apiFormat,
        apiKey,
        baseUrl: entry.baseUrl ?? '',
        models: (entry.models ?? []).map((m) => ({
          id: m.id,
          name: m.name || m.id,
          reasoning: Boolean(m.reasoning),
          contextWindow: m.contextWindow ?? 128000,
          maxTokens: m.maxTokens ?? 16384,
          inputModalities: m.input ?? ['text'],
          thinkingLevelMap: m.thinkingLevelMap,
          isDefault: defaultSet.has(m.id) ? true : undefined
        })),
        createdAt: meta?.createdAt ?? now,
        updatedAt: meta?.updatedAt ?? now
      })
    }

    this.providers = loaded
  }

  private persistToDisk(): void {
    const modelsFile: ModelsJsonFile = { providers: {} }
    const authFile: Record<string, AuthJsonEntry> = {}
    const metaFile: ModelsMetaFile = { order: [], providers: {} }

    for (const p of this.providers) {
      metaFile.order.push(p.id)
      modelsFile.providers[p.id] = {
        name: p.name,
        baseUrl: p.baseUrl,
        api: p.apiFormat,
        models: p.models.map((m) => {
          const entry: ModelsJsonModelEntry = {
            id: m.id,
            name: m.name || m.id,
            reasoning: m.reasoning,
            input: m.inputModalities ?? ['text'],
            contextWindow: m.contextWindow ?? 128000,
            maxTokens:
              m.maxTokens && m.maxTokens > 0
                ? m.maxTokens
                : Math.min(32768, Math.max(4096, Math.round((m.contextWindow ?? 128000) / 8))),
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
          }
          if (m.thinkingLevelMap && Object.keys(m.thinkingLevelMap).length > 0) {
            entry.thinkingLevelMap = m.thinkingLevelMap
          }
          return entry
        })
      }
      if (p.apiKey) {
        authFile[p.id] = { type: 'api_key', key: p.apiKey }
      }
      metaFile.providers[p.id] = {
        id: p.id,
        note: p.note,
        defaultModelIds: p.models.filter((m) => m.isDefault).map((m) => m.id),
        createdAt: p.createdAt,
        updatedAt: p.updatedAt
      }
    }

    writeJsonAtomic(this.paths.modelsJsonPath, modelsFile)
    writeJsonAtomic(this.paths.authJsonPath, authFile)
    writeJsonAtomic(this.paths.modelsMetaPath, metaFile)
  }

  private async syncAllToRuntime(): Promise<void> {
    await this.modelRuntime.reload()
    for (const p of this.providers) {
      const effectiveKey = p.apiKey || (isLocalBaseUrl(p.baseUrl) ? 'local-no-key' : '')
      if (effectiveKey) {
        await this.modelRuntime.setRuntimeApiKey(p.id, effectiveKey).catch(() => {})
      } else {
        await this.modelRuntime.removeRuntimeApiKey(p.id).catch(() => {})
      }
    }
  }
}
