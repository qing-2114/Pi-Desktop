import {
  DEFAULT_PI_WEB_SEARCH_CONFIG,
  WEB_SEARCH_PROVIDER_PRESETS,
  type PiWebSearchConfig,
  type PiWebSearchConfigPatch,
  type PiWebSearchToolDetails,
  type WebSearchAttemptLog,
  type WebSearchProviderConfig,
  type WebSearchProviderInput,
  type WebSearchProviderType,
  type WebSearchResultItem,
  type WebSearchTestResult
} from '../../../shared/pi-web-search-types'
import type {
  AppToolDefinition,
  WorkerPlugin,
  WorkerPluginContext
} from '../../../shared/plugin-types'

const STORAGE_CONFIG_KEY = 'config'

const VALID_PROVIDER_TYPES = new Set<WebSearchProviderType>([
  'deepseek',
  'zhihu',
  'keenable',
  'tinyfish',
  'tavily',
  'bocha',
  'exa',
  'serper',
  'brave',
  'searxng',
  'custom'
])

function clampInt(val: unknown, fallback: number, min: number, max: number): number {
  const n = Number(val)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

function normalizeUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '')
}

function normalizeProvider(
  raw: Partial<WebSearchProviderConfig>,
  index: number
): WebSearchProviderConfig {
  const now = Date.now()
  const type: WebSearchProviderType =
    raw.type && VALID_PROVIDER_TYPES.has(raw.type) ? raw.type : 'tavily'
  const preset = WEB_SEARCH_PROVIDER_PRESETS[type]
  const id =
    typeof raw.id === 'string' && raw.id.trim()
      ? raw.id.trim()
      : `ws-${type}-${now.toString(36)}-${index}`
  const name =
    typeof raw.name === 'string' && raw.name.trim()
      ? raw.name.trim()
      : preset.defaultName
  const baseUrl =
    typeof raw.baseUrl === 'string' && raw.baseUrl.trim()
      ? normalizeUrl(raw.baseUrl)
      : preset.defaultBaseUrl

  return {
    id,
    name,
    type,
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
    baseUrl,
    apiKey: typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '',
    customMethod: raw.customMethod === 'GET' ? 'GET' : 'POST',
    note: typeof raw.note === 'string' && raw.note.trim() ? raw.note.trim() : undefined,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : now
  }
}

function normalizeConfig(raw?: Partial<PiWebSearchConfig> | null): PiWebSearchConfig {
  const providers = Array.isArray(raw?.providers)
    ? (raw.providers as unknown[])
        .filter((p): p is Partial<WebSearchProviderConfig> => Boolean(p && typeof p === 'object'))
        .map((p, idx) => normalizeProvider(p, idx))
    : []

  return {
    providers,
    defaultMaxResults: clampInt(
      raw?.defaultMaxResults,
      DEFAULT_PI_WEB_SEARCH_CONFIG.defaultMaxResults,
      1,
      15
    ),
    timeoutSeconds: clampInt(
      raw?.timeoutSeconds,
      DEFAULT_PI_WEB_SEARCH_CONFIG.timeoutSeconds,
      5,
      60
    ),
    autoFallback:
      typeof raw?.autoFallback === 'boolean'
        ? raw.autoFallback
        : DEFAULT_PI_WEB_SEARCH_CONFIG.autoFallback
  }
}

function createLinkedAbortSignal(
  timeoutMs: number,
  outerSignal?: AbortSignal
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort(new Error(`搜索请求超时 (${Math.round(timeoutMs / 1000)}s)`))
  }, timeoutMs)

  const onOuterAbort = () => {
    controller.abort(outerSignal?.reason ?? new Error('搜索已中止'))
  }
  if (outerSignal) {
    if (outerSignal.aborted) {
      onOuterAbort()
    } else {
      outerSignal.addEventListener('abort', onOuterAbort, { once: true })
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      if (outerSignal) {
        outerSignal.removeEventListener('abort', onOuterAbort)
      }
    }
  }
}

function cleanSnippet(text: unknown, maxLen = 420): string {
  if (typeof text !== 'string') return ''
  const compact = text.replace(/\s+/g, ' ').trim()
  if (compact.length <= maxLen) return compact
  return `${compact.slice(0, maxLen - 1)}…`
}

function parseGenericResultList(
  rawList: unknown[],
  maxResults: number
): WebSearchResultItem[] {
  const items: WebSearchResultItem[] = []
  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object') continue
    const rec = entry as Record<string, unknown>
    const url = String(rec.url ?? rec.Url ?? rec.link ?? rec.href ?? '').trim()
    const title = String(rec.title ?? rec.Title ?? rec.name ?? rec.Name ?? url).trim()
    const snippetSource =
      rec.summary ??
      rec.Summary ??
      rec.snippet ??
      rec.Snippet ??
      rec.ContentText ??
      rec.content ??
      rec.Content ??
      rec.description ??
      rec.Description ??
      rec.text ??
      (Array.isArray(rec.highlights) ? rec.highlights.join(' ') : '')
    const snippet = cleanSnippet(snippetSource)
    if (!title && !url) continue
    items.push({
      title: title || url,
      url,
      snippet,
      publishedDate:
        typeof rec.publishedDate === 'string'
          ? rec.publishedDate
          : typeof rec.published_date === 'string'
            ? rec.published_date
            : typeof rec.published_at === 'string'
              ? rec.published_at
              : typeof rec.datePublished === 'string'
                ? rec.datePublished
                : typeof rec.edit_time === 'string'
                  ? rec.edit_time
                  : typeof rec.EditTime === 'string'
                    ? rec.EditTime
                    : typeof rec.date === 'string'
                      ? rec.date
                      : typeof rec.age === 'string'
                        ? rec.age
                        : undefined,
      score:
        typeof rec.score === 'number'
          ? rec.score
          : typeof rec.rerank_score === 'number'
            ? rec.rerank_score
            : typeof rec.ranking_score === 'number'
              ? rec.ranking_score
              : typeof rec.RankingScore === 'number'
                ? rec.RankingScore
                : undefined,
      source:
        typeof rec.site_name === 'string'
          ? rec.site_name
          : typeof rec.siteName === 'string'
            ? rec.siteName
            : typeof rec.AuthorName === 'string' && rec.AuthorName.trim()
              ? rec.AuthorName.trim()
              : typeof rec.author_name === 'string' && rec.author_name.trim()
                ? rec.author_name.trim()
                : typeof rec.engine === 'string'
                  ? rec.engine
                  : typeof rec.source === 'string'
                    ? rec.source
                    : undefined
    })
    if (items.length >= maxResults) break
  }
  return items
}

interface ProviderSearchResponse {
  results: WebSearchResultItem[]
  answer?: string
}

async function executeProviderSearch(
  provider: WebSearchProviderConfig,
  query: string,
  maxResults: number,
  topic: 'general' | 'news',
  signal: AbortSignal
): Promise<ProviderSearchResponse> {
  const preset = WEB_SEARCH_PROVIDER_PRESETS[provider.type]
  const baseUrl = normalizeUrl(provider.baseUrl || preset.defaultBaseUrl)
  const apiKey = provider.apiKey.trim()

  if (!baseUrl) {
    throw new Error('未配置搜索接口 URL')
  }
  if (preset.requiresKey && !apiKey) {
    throw new Error('未配置 API Key')
  }

  switch (provider.type) {
    case 'deepseek': {
      const endpoint = /\/tools\/search$/i.test(baseUrl)
        ? baseUrl
        : /\/v1$/i.test(baseUrl)
          ? `${baseUrl}/tools/search`
          : `${baseUrl}/v1/tools/search`
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          query: query.slice(0, 128),
          count: Math.min(50, Math.max(1, maxResults)),
          need_content: false
        }),
        signal
      })
      const text = await res.text()
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 260)}`)
      }
      const json = JSON.parse(text) as Record<string, unknown>
      const rawResults = Array.isArray(json.results) ? json.results : []
      return {
        results: parseGenericResultList(rawResults, maxResults)
      }
    }

    case 'zhihu': {
      const endpoint = /\/(global_search|zhihu_search)$/i.test(baseUrl)
        ? baseUrl
        : `${baseUrl}/api/v1/content/global_search`
      const urlObj = new URL(endpoint)
      urlObj.searchParams.set('Query', query)
      urlObj.searchParams.set('Count', String(Math.min(20, Math.max(1, maxResults))))
      const res = await fetch(urlObj.toString(), {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          'X-Request-Timestamp': String(Math.floor(Date.now() / 1000))
        },
        signal
      })
      const text = await res.text()
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 260)}`)
      }
      const json = JSON.parse(text) as Record<string, unknown>
      const code = json.Code ?? json.code
      if (typeof code === 'number' && code !== 0) {
        throw new Error(
          `知乎接口错误 (${code}): ${String(json.Message ?? json.message ?? '未知错误')}`
        )
      }
      const dataObj = (json.Data ?? json.data ?? {}) as Record<string, unknown>
      const rawItems = Array.isArray(dataObj.Items)
        ? dataObj.Items
        : Array.isArray(dataObj.items)
          ? dataObj.items
          : []
      return {
        results: parseGenericResultList(rawItems, maxResults)
      }
    }

    case 'keenable': {
      let endpoint = baseUrl
      if (!apiKey && /\/v1\/search$/i.test(endpoint)) {
        endpoint = `${endpoint}/public`
      } else if (!/\/search(\/public)?$/i.test(endpoint)) {
        endpoint = apiKey ? `${endpoint}/v1/search` : `${endpoint}/v1/search/public`
      }
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json'
      }
      if (apiKey) {
        headers['X-API-Key'] = apiKey
      } else {
        headers['X-Keenable-Title'] = 'Pi-Desktop'
      }
      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          query,
          max_results: Math.min(50, Math.max(1, maxResults))
        }),
        signal
      })
      const text = await res.text()
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 260)}`)
      }
      const json = JSON.parse(text) as Record<string, unknown>
      const rawResults = Array.isArray(json.results) ? json.results : []
      return {
        results: parseGenericResultList(rawResults, maxResults)
      }
    }

    case 'tinyfish': {
      const urlObj = new URL(baseUrl)
      urlObj.searchParams.set('query', query)
      const res = await fetch(urlObj.toString(), {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-API-Key': apiKey
        },
        signal
      })
      const text = await res.text()
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 260)}`)
      }
      const json = JSON.parse(text) as Record<string, unknown>
      const rawResults = Array.isArray(json.results) ? json.results : []
      return {
        results: parseGenericResultList(rawResults, maxResults)
      }
    }

    case 'tavily': {
      const endpoint = /\/search$/i.test(baseUrl) ? baseUrl : `${baseUrl}/search`
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json'
      }
      if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`
      }
      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          api_key: apiKey,
          query,
          max_results: maxResults,
          topic,
          include_answer: true
        }),
        signal
      })
      const text = await res.text()
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 260)}`)
      }
      const json = JSON.parse(text) as Record<string, unknown>
      const rawResults = Array.isArray(json.results) ? json.results : []
      return {
        answer: typeof json.answer === 'string' && json.answer.trim() ? json.answer.trim() : undefined,
        results: parseGenericResultList(rawResults, maxResults)
      }
    }

    case 'bocha': {
      const endpoint = /\/web-search$/i.test(baseUrl) ? baseUrl : `${baseUrl}/v1/web-search`
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          query,
          count: maxResults,
          summary: true
        }),
        signal
      })
      const text = await res.text()
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 260)}`)
      }
      const json = JSON.parse(text) as Record<string, unknown>
      const dataObj = (json.data ?? json) as Record<string, unknown>
      const webPages = (dataObj.webPages ?? json.webPages) as Record<string, unknown> | undefined
      const rawList = Array.isArray(webPages?.value)
        ? webPages.value
        : Array.isArray(dataObj.results)
          ? dataObj.results
          : []
      return {
        results: parseGenericResultList(rawList, maxResults)
      }
    }

    case 'exa': {
      const endpoint = /\/search$/i.test(baseUrl) ? baseUrl : `${baseUrl}/search`
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'x-api-key': apiKey
        },
        body: JSON.stringify({
          query,
          numResults: maxResults,
          contents: {
            text: { maxCharacters: 600 },
            highlights: true
          }
        }),
        signal
      })
      const text = await res.text()
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 260)}`)
      }
      const json = JSON.parse(text) as Record<string, unknown>
      const rawResults = Array.isArray(json.results) ? json.results : []
      return {
        results: parseGenericResultList(rawResults, maxResults)
      }
    }

    case 'serper': {
      let endpoint = baseUrl
      if (topic === 'news' && /\/search$/i.test(endpoint)) {
        endpoint = endpoint.replace(/\/search$/i, '/news')
      } else if (!/\/(search|news)$/i.test(endpoint)) {
        endpoint = `${endpoint}/${topic === 'news' ? 'news' : 'search'}`
      }
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-API-KEY': apiKey
        },
        body: JSON.stringify({
          q: query,
          num: maxResults
        }),
        signal
      })
      const text = await res.text()
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 260)}`)
      }
      const json = JSON.parse(text) as Record<string, unknown>
      const answerBox = json.answerBox as Record<string, unknown> | undefined
      const answer =
        typeof answerBox?.answer === 'string'
          ? answerBox.answer
          : typeof answerBox?.snippet === 'string'
            ? answerBox.snippet
            : undefined
      const rawResults = Array.isArray(json.organic)
        ? json.organic
        : Array.isArray(json.news)
          ? json.news
          : []
      return {
        answer,
        results: parseGenericResultList(rawResults, maxResults)
      }
    }

    case 'brave': {
      const urlObj = new URL(baseUrl)
      urlObj.searchParams.set('q', query)
      urlObj.searchParams.set('count', String(maxResults))
      const res = await fetch(urlObj.toString(), {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-Subscription-Token': apiKey
        },
        signal
      })
      const text = await res.text()
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 260)}`)
      }
      const json = JSON.parse(text) as Record<string, unknown>
      const webObj = json.web as Record<string, unknown> | undefined
      const rawResults = Array.isArray(webObj?.results)
        ? webObj.results
        : Array.isArray(json.results)
          ? json.results
          : []
      return {
        results: parseGenericResultList(rawResults, maxResults)
      }
    }

    case 'searxng': {
      const endpoint = /\/search$/i.test(baseUrl) ? baseUrl : `${baseUrl}/search`
      const urlObj = new URL(endpoint)
      urlObj.searchParams.set('q', query)
      urlObj.searchParams.set('format', 'json')
      if (topic === 'news') {
        urlObj.searchParams.set('categories', 'news')
      }
      const headers: Record<string, string> = {
        Accept: 'application/json'
      }
      if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`
      }
      const res = await fetch(urlObj.toString(), {
        method: 'GET',
        headers,
        signal
      })
      const text = await res.text()
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 260)}`)
      }
      const json = JSON.parse(text) as Record<string, unknown>
      const rawResults = Array.isArray(json.results) ? json.results : []
      return {
        results: parseGenericResultList(rawResults, maxResults)
      }
    }

    case 'custom': {
      const headers: Record<string, string> = {
        Accept: 'application/json'
      }
      if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`
        headers['X-API-Key'] = apiKey
      }

      const hasTemplate = baseUrl.includes('{{query}}')
      const method = provider.customMethod === 'GET' || hasTemplate ? 'GET' : 'POST'
      let targetUrl = baseUrl
      let body: string | undefined

      if (method === 'GET') {
        if (hasTemplate) {
          targetUrl = baseUrl.replace(/\{\{query\}\}/g, encodeURIComponent(query))
        } else {
          const urlObj = new URL(baseUrl)
          urlObj.searchParams.set('q', query)
          urlObj.searchParams.set('count', String(maxResults))
          targetUrl = urlObj.toString()
        }
      } else {
        headers['Content-Type'] = 'application/json'
        body = JSON.stringify({
          query,
          q: query,
          max_results: maxResults,
          count: maxResults,
          topic
        })
      }

      const res = await fetch(targetUrl, {
        method,
        headers,
        body,
        signal
      })
      const text = await res.text()
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 260)}`)
      }
      const json = JSON.parse(text) as Record<string, unknown>
      const dataObj = (json.data && typeof json.data === 'object'
        ? json.data
        : undefined) as Record<string, unknown> | undefined
      const webPages = (dataObj?.webPages ?? json.webPages) as Record<string, unknown> | undefined
      const webObj = json.web as Record<string, unknown> | undefined

      const rawList = Array.isArray(json.results)
        ? json.results
        : Array.isArray(json.items)
          ? json.items
          : Array.isArray(json.organic)
            ? json.organic
            : Array.isArray(webPages?.value)
              ? webPages.value
              : Array.isArray(webObj?.results)
                ? webObj.results
                : Array.isArray(dataObj?.results)
                  ? dataObj.results
                  : Array.isArray(json.data)
                    ? json.data
                    : []

      return {
        answer: typeof json.answer === 'string' ? json.answer.trim() : undefined,
        results: parseGenericResultList(rawList, maxResults)
      }
    }
  }
}

export function createPiWebSearchWorkerPlugin(): WorkerPlugin {
  let ctxRef: WorkerPluginContext | null = null
  let config: PiWebSearchConfig = normalizeConfig(null)

  const loadConfig = async (ctx: WorkerPluginContext): Promise<PiWebSearchConfig> => {
    const stored = await ctx.storage.get<Partial<PiWebSearchConfig>>(STORAGE_CONFIG_KEY)
    config = normalizeConfig(stored)
    return config
  }

  const persistConfig = async (
    ctx: WorkerPluginContext,
    next: PiWebSearchConfig
  ): Promise<PiWebSearchConfig> => {
    config = normalizeConfig(next)
    await ctx.storage.set(STORAGE_CONFIG_KEY, config)
    ctx.emit('config_updated', { config })
    return config
  }

  const tools: AppToolDefinition[] = [
    {
      name: 'web_search',
      label: '联网搜索',
      scope: 'all',
      description:
        '按用户配置的搜索 API 优先级依次执行联网搜索（失败时自动降级到下一优先级），返回网页标题、链接与摘要内容。',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '要搜索的关键词、问题或最新资讯查询词。'
          },
          maxResults: {
            type: 'integer',
            description: '最多返回的搜索结果条数（1~15，留空使用插件默认值）。'
          },
          topic: {
            type: 'string',
            enum: ['general', 'news'],
            description: '搜索主题类型：general（综合网页）或 news（新闻资讯），默认 general。'
          },
          provider: {
            type: 'string',
            description:
              '可选指定某个搜索 API 的名称或 ID；留空时严格按用户设定的优先级顺序尝试并自动降级。'
          }
        },
        required: ['query']
      },
      async execute(args, toolCtx) {
        if (ctxRef) {
          await loadConfig(ctxRef)
        }
        const query = String(args.query ?? '').trim()
        if (!query) {
          return {
            content: '错误：query 搜索关键词不能为空。',
            isError: true
          }
        }

        const maxResults = clampInt(args.maxResults, config.defaultMaxResults, 1, 15)
        const topic: 'general' | 'news' = args.topic === 'news' ? 'news' : 'general'
        const requestedProvider =
          typeof args.provider === 'string' ? args.provider.trim().toLowerCase() : ''

        let candidates = config.providers.filter((p) => p.enabled)
        if (requestedProvider) {
          const matched = candidates.find(
            (p) =>
              p.id.toLowerCase() === requestedProvider ||
              p.name.toLowerCase() === requestedProvider ||
              p.type.toLowerCase() === requestedProvider
          )
          if (matched) {
            candidates = config.autoFallback
              ? [matched, ...candidates.filter((p) => p.id !== matched.id)]
              : [matched]
          }
        }

        if (candidates.length === 0) {
          return {
            content:
              '错误：尚未配置或启用任何联网搜索 API。请前往「设置 → 联网搜索」添加至少一个搜索 API 并启用。',
            isError: true
          }
        }

        const attempts: WebSearchAttemptLog[] = []
        const providersToTry = config.autoFallback ? candidates : candidates.slice(0, 1)

        for (let idx = 0; idx < providersToTry.length; idx++) {
          const prov = providersToTry[idx]
          toolCtx.onProgress(
            `正在使用第 ${idx + 1} 优先级搜索源「${prov.name}」检索「${query}」…`
          )

          const startedAt = Date.now()
          const { signal, cleanup } = createLinkedAbortSignal(
            config.timeoutSeconds * 1000,
            toolCtx.signal
          )

          try {
            const response = await executeProviderSearch(
              prov,
              query,
              maxResults,
              topic,
              signal
            )
            const latencyMs = Date.now() - startedAt
            attempts.push({
              providerId: prov.id,
              providerName: prov.name,
              providerType: prov.type,
              ok: true,
              latencyMs,
              resultCount: response.results.length
            })

            const lines: string[] = [
              `搜索词：「${query}」 | 命中搜索源：${prov.name} (${prov.type}) | 共 ${response.results.length} 条结果`
            ]
            if (attempts.length > 1) {
              const failedNames = attempts
                .slice(0, -1)
                .map((a) => `${a.providerName}(${a.error ?? '失败'})`)
                .join('、')
              lines.push(`（已自动降级：前序失败 ${failedNames}）`)
            }
            if (response.answer) {
              lines.push('', `摘要回答：${response.answer}`)
            }
            if (response.results.length === 0) {
              lines.push('', '未找到相关网页结果。')
            } else {
              lines.push('')
              response.results.forEach((item, i) => {
                const dateTag = item.publishedDate ? ` [${item.publishedDate}]` : ''
                const srcTag = item.source ? ` (${item.source})` : ''
                lines.push(`${i + 1}. **${item.title}**${srcTag}${dateTag}`)
                if (item.url) lines.push(`   URL: ${item.url}`)
                if (item.snippet) lines.push(`   ${item.snippet}`)
              })
            }

            const details: PiWebSearchToolDetails = {
              query,
              usedProviderId: prov.id,
              usedProviderName: prov.name,
              usedProviderType: prov.type,
              answer: response.answer,
              results: response.results,
              attempts
            }

            return {
              content: lines.join('\n'),
              details
            }
          } catch (err) {
            const latencyMs = Date.now() - startedAt
            const message = err instanceof Error ? err.message : String(err)
            attempts.push({
              providerId: prov.id,
              providerName: prov.name,
              providerType: prov.type,
              ok: false,
              latencyMs,
              error: message
            })

            if (toolCtx.signal?.aborted) {
              break
            }
          } finally {
            cleanup()
          }
        }

        const failureSummary = attempts
          .map((a, i) => `${i + 1}. ${a.providerName} (${a.providerType}): ${a.error ?? '未知错误'}`)
          .join('\n')

        const details: PiWebSearchToolDetails = {
          query,
          results: [],
          attempts
        }

        return {
          content: `联网搜索失败（查询：「${query}」），已尝试 ${attempts.length} 个搜索源均未成功：\n${failureSummary}`,
          isError: true,
          details
        }
      }
    }
  ]

  return {
    manifest: {
      id: 'pi-web-search',
      name: '联网搜索 (pi-web-search)',
      version: '0.1.0',
      description:
        '支持配置多个搜索 API 并通过拖拽排定优先级与故障自动切换，启用后在设置中显示配置页并向 Pi 暴露 web_search 工具。',
      author: 'Pi-App',
      defaultEnabled: true
    },

    tools,

    systemPromptSection() {
      const activeProviders = config.providers.filter((p) => p.enabled)
      if (activeProviders.length > 0) {
        const chain = activeProviders
          .map((p, idx) => `${idx + 1}. ${p.name}(${p.type})`)
          .join(' → ')
        return [
          '## 联网搜索能力 (pi-web-search)',
          `- 你拥有 \`web_search\` 工具，当前已按优先级启用 ${activeProviders.length} 个搜索源：${chain}。`,
          '- 当需要查询最新文档、新闻、版本发布、报错解决方案或实时互联网信息时，请主动调用 `web_search` 并在回答中注明来源链接。'
        ].join('\n')
      }
      return [
        '## 联网搜索能力 (pi-web-search)',
        '- `web_search` 工具已启用，但尚未配置可用的搜索 API；如需联网检索请提示用户前往「设置 → 联网搜索」添加搜索源。'
      ].join('\n')
    },

    async onActivate(ctx) {
      ctxRef = ctx
      await loadConfig(ctx)
    },

    async onDeactivate() {
      ctxRef = null
    },

    actions: {
      async getConfig(_payload, ctx) {
        ctxRef = ctx
        return loadConfig(ctx)
      },

      async updateConfig(payload, ctx) {
        ctxRef = ctx
        const current = await loadConfig(ctx)
        const patch = (payload ?? {}) as PiWebSearchConfigPatch
        return persistConfig(ctx, {
          ...current,
          defaultMaxResults:
            patch.defaultMaxResults !== undefined
              ? clampInt(patch.defaultMaxResults, current.defaultMaxResults, 1, 15)
              : current.defaultMaxResults,
          timeoutSeconds:
            patch.timeoutSeconds !== undefined
              ? clampInt(patch.timeoutSeconds, current.timeoutSeconds, 5, 60)
              : current.timeoutSeconds,
          autoFallback:
            typeof patch.autoFallback === 'boolean'
              ? patch.autoFallback
              : current.autoFallback
        })
      },

      async addProvider(payload, ctx) {
        ctxRef = ctx
        const current = await loadConfig(ctx)
        const input = (payload ?? {}) as Partial<WebSearchProviderInput>
        const now = Date.now()
        const type: WebSearchProviderType =
          input.type && VALID_PROVIDER_TYPES.has(input.type) ? input.type : 'tavily'
        const preset = WEB_SEARCH_PROVIDER_PRESETS[type]
        const created: WebSearchProviderConfig = {
          id: `ws-${type}-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          name: (input.name ?? '').trim() || preset.defaultName,
          type,
          enabled: typeof input.enabled === 'boolean' ? input.enabled : true,
          baseUrl: normalizeUrl(input.baseUrl || preset.defaultBaseUrl),
          apiKey: (input.apiKey ?? '').trim(),
          customMethod: input.customMethod === 'GET' ? 'GET' : 'POST',
          note: input.note?.trim() || undefined,
          createdAt: now,
          updatedAt: now
        }
        return persistConfig(ctx, {
          ...current,
          providers: [...current.providers, created]
        })
      },

      async updateProvider(payload, ctx) {
        ctxRef = ctx
        const current = await loadConfig(ctx)
        const req = (payload ?? {}) as {
          providerId?: string
          input?: Partial<WebSearchProviderInput>
        }
        const providerId = String(req.providerId ?? '').trim()
        const input = req.input ?? {}
        const idx = current.providers.findIndex((p) => p.id === providerId)
        if (idx === -1) {
          throw new Error(`未找到搜索源：${providerId}`)
        }
        const existing = current.providers[idx]
        const nextType: WebSearchProviderType =
          input.type && VALID_PROVIDER_TYPES.has(input.type) ? input.type : existing.type
        const preset = WEB_SEARCH_PROVIDER_PRESETS[nextType]
        const updated: WebSearchProviderConfig = {
          ...existing,
          name:
            typeof input.name === 'string' && input.name.trim()
              ? input.name.trim()
              : existing.name || preset.defaultName,
          type: nextType,
          enabled:
            typeof input.enabled === 'boolean' ? input.enabled : existing.enabled,
          baseUrl:
            typeof input.baseUrl === 'string'
              ? normalizeUrl(input.baseUrl || preset.defaultBaseUrl)
              : existing.baseUrl,
          apiKey:
            typeof input.apiKey === 'string' ? input.apiKey.trim() : existing.apiKey,
          customMethod:
            input.customMethod === 'GET' || input.customMethod === 'POST'
              ? input.customMethod
              : existing.customMethod,
          note:
            input.note !== undefined
              ? input.note.trim() || undefined
              : existing.note,
          updatedAt: Date.now()
        }
        const providers = [...current.providers]
        providers[idx] = updated
        return persistConfig(ctx, { ...current, providers })
      },

      async deleteProvider(payload, ctx) {
        ctxRef = ctx
        const current = await loadConfig(ctx)
        const providerId = String(
          ((payload ?? {}) as { providerId?: string }).providerId ?? ''
        ).trim()
        return persistConfig(ctx, {
          ...current,
          providers: current.providers.filter((p) => p.id !== providerId)
        })
      },

      async toggleProvider(payload, ctx) {
        ctxRef = ctx
        const current = await loadConfig(ctx)
        const req = (payload ?? {}) as { providerId?: string; enabled?: boolean }
        const providerId = String(req.providerId ?? '').trim()
        const providers = current.providers.map((p) =>
          p.id === providerId
            ? { ...p, enabled: Boolean(req.enabled), updatedAt: Date.now() }
            : p
        )
        return persistConfig(ctx, { ...current, providers })
      },

      async reorderProviders(payload, ctx) {
        ctxRef = ctx
        const current = await loadConfig(ctx)
        const req = (payload ?? {}) as { providerIds?: string[] }
        const order = Array.isArray(req.providerIds) ? req.providerIds : []
        const byId = new Map(current.providers.map((p) => [p.id, p]))
        const reordered: WebSearchProviderConfig[] = []
        const seen = new Set<string>()
        for (const id of order) {
          const item = byId.get(id)
          if (item && !seen.has(id)) {
            reordered.push(item)
            seen.add(id)
          }
        }
        for (const item of current.providers) {
          if (!seen.has(item.id)) {
            reordered.push(item)
          }
        }
        return persistConfig(ctx, { ...current, providers: reordered })
      },

      async testProvider(payload, ctx): Promise<WebSearchTestResult> {
        ctxRef = ctx
        const current = await loadConfig(ctx)
        const req = (payload ?? {}) as {
          providerId?: string
          draft?: Partial<WebSearchProviderInput>
          query?: string
        }
        let target: WebSearchProviderConfig | undefined
        if (req.providerId) {
          target = current.providers.find((p) => p.id === req.providerId)
        } else if (req.draft) {
          target = normalizeProvider(req.draft, 0)
        }
        if (!target) {
          throw new Error('未找到待测试的搜索源配置')
        }

        const query = (req.query ?? '').trim() || 'OpenAI'
        const startedAt = Date.now()
        const { signal, cleanup } = createLinkedAbortSignal(
          Math.min(current.timeoutSeconds, 20) * 1000
        )

        try {
          const res = await executeProviderSearch(target, query, 3, 'general', signal)
          const latencyMs = Date.now() - startedAt
          return {
            ok: true,
            latencyMs,
            resultCount: res.results.length,
            sampleTitle: res.results[0]?.title,
            message:
              res.results.length > 0
                ? `连接正常，返回 ${res.results.length} 条结果`
                : '接口可连通，但该测试词未返回结果'
          }
        } catch (err) {
          return {
            ok: false,
            latencyMs: Date.now() - startedAt,
            resultCount: 0,
            message: err instanceof Error ? err.message : String(err)
          }
        } finally {
          cleanup()
        }
      }
    }
  }
}
