import { Readability } from '@mozilla/readability'
import { parseHTML } from 'linkedom'
import TurndownService from 'turndown'
import type {
  PiWebFetchConfig,
  WebFetchItemDetail,
  WebFetchStrategy
} from '../../../shared/pi-web-search-types'
import { fetchPageViaExaMcp } from './mcp-client'

const CACHE_TTL_MS = 10 * 60 * 1000 // 10 minutes
const MAX_CACHE_ENTRIES = 40
const MAX_PDF_BYTES = 20 * 1024 * 1024 // 20 MB
const MAX_HTML_BYTES = 8 * 1024 * 1024 // 8 MB

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36'

interface CachedFetchEntry {
  finalUrl: string
  title: string
  content: string
  strategy: WebFetchStrategy
  contentType?: string
  cachedAt: number
}

const fetchCache = new Map<string, CachedFetchEntry>()

function getFromCache(url: string): CachedFetchEntry | null {
  const entry = fetchCache.get(url)
  if (!entry) return null
  if (Date.now() - entry.cachedAt > CACHE_TTL_MS) {
    fetchCache.delete(url)
    return null
  }
  return entry
}

function saveToCache(url: string, entry: Omit<CachedFetchEntry, 'cachedAt'>): void {
  if (fetchCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = fetchCache.keys().next().value
    if (oldestKey) fetchCache.delete(oldestKey)
  }
  fetchCache.set(url, { ...entry, cachedAt: Date.now() })
}

function createTurndown(): TurndownService {
  const td = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-'
  })
  td.remove(['script', 'style', 'noscript', 'iframe', 'svg', 'canvas'])
  return td
}

function normalizeMarkdown(md: string): string {
  return md
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function looksLikeBotWallOrEmptySpa(text: string, originalHtmlLength: number): boolean {
  const clean = text.trim()
  if (clean.length < 140 && originalHtmlLength > 4000) return true
  if (
    clean.length < 400 &&
    /enable javascript|checking your browser|cloudflare|captcha|access denied|just a moment|please verify you are human|需要启用\s*javascript|人机验证/i.test(
      clean
    )
  ) {
    return true
  }
  return false
}

function extractHtmlToMarkdown(
  html: string,
  pageUrl: string
): { title: string; markdown: string } {
  const { document } = parseHTML(html)
  const docTitle = (document.title ?? '').trim()

  // Resolve relative links when possible so markdown URLs stay clickable
  try {
    const anchors = document.querySelectorAll('a[href]')
    for (const a of anchors) {
      const href = a.getAttribute('href')
      if (href && !href.startsWith('#') && !/^https?:|^mailto:/i.test(href)) {
        try {
          a.setAttribute('href', new URL(href, pageUrl).toString())
        } catch {
          // ignore malformed relative href
        }
      }
    }
  } catch {
    // ignore DOM query failures
  }

  const td = createTurndown()

  // 1. Primary path: Mozilla Readability
  try {
    // Readability mutates DOM in place; clone or parse directly
    const cloneDoc = document.cloneNode(true) as typeof document
    const reader = new Readability(cloneDoc as unknown as Document)
    const article = reader.parse()
    if (article?.content) {
      const md = normalizeMarkdown(td.turndown(article.content))
      if (md.length >= 160) {
        return {
          title: (article.title || docTitle || pageUrl).trim(),
          markdown: md
        }
      }
    }
  } catch {
    // Fall back to boilerplate-stripped body conversion
  }

  // 2. Fallback path: strip obvious chrome and convert body
  try {
    const selectorsToDrop = [
      'script',
      'style',
      'noscript',
      'nav',
      'header',
      'footer',
      'aside',
      'iframe',
      'svg',
      '[role="navigation"]',
      '[role="banner"]',
      '[role="contentinfo"]'
    ]
    for (const sel of selectorsToDrop) {
      for (const el of document.querySelectorAll(sel)) {
        el.remove()
      }
    }
    const mainEl =
      document.querySelector('main, article, [role="main"]') ?? document.body
    const bodyHtml = mainEl?.innerHTML ?? ''
    const md = normalizeMarkdown(td.turndown(bodyHtml))
    return {
      title: docTitle || pageUrl,
      markdown: md
    }
  } catch {
    const plain = (document.body?.textContent ?? '').replace(/\s+/g, ' ').trim()
    return {
      title: docTitle || pageUrl,
      markdown: plain
    }
  }
}

async function tryFetchGithubUrl(
  parsedUrl: URL,
  signal: AbortSignal
): Promise<{
  finalUrl: string
  title: string
  content: string
  contentType: string
} | null> {
  if (!/^(?:www\.)?github\.com$/i.test(parsedUrl.hostname)) {
    return null
  }

  const parts = parsedUrl.pathname.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean)
  if (parts.length < 2) return null
  const [owner, repo, mode, ...rest] = parts

  // Exclude non-repo GitHub pages
  const reserved = new Set([
    'settings',
    'notifications',
    'explore',
    'marketplace',
    'topics',
    'search',
    'login',
    'signup',
    'orgs',
    'sponsors',
    'features'
  ])
  if (reserved.has(owner.toLowerCase())) return null

  // Case 1: Specific file blob -> fetch raw.githubusercontent.com directly
  if (mode === 'blob' && rest.length >= 2) {
    const [ref, ...filePathParts] = rest
    const filePath = filePathParts.join('/')
    const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${filePath}`
    const res = await fetch(rawUrl, {
      headers: { 'User-Agent': 'Pi-Desktop-WebFetch/0.2' },
      signal
    })
    if (res.ok) {
      const text = await res.text()
      return {
        finalUrl: rawUrl,
        title: `${owner}/${repo}/${filePath} (${ref})`,
        content: text.trim(),
        contentType: 'text/plain (github-raw)'
      }
    }
    return null
  }

  // Case 2: Repo root or directory tree -> fetch repo info + directory/README via GitHub API
  if (!mode || mode === 'tree') {
    const apiHeaders: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Pi-Desktop-WebFetch/0.2'
    }

    const repoRes = await fetch(`https://api.github.com/repos/${owner}/${repo}`, {
      headers: apiHeaders,
      signal
    })
    if (!repoRes.ok) return null

    const repoMeta = (await repoRes.json()) as Record<string, unknown>
    const defaultBranch =
      typeof repoMeta.default_branch === 'string' ? repoMeta.default_branch : 'main'
    const lines: string[] = [
      `# ${String(repoMeta.full_name ?? `${owner}/${repo}`)}`,
      ''
    ]
    if (typeof repoMeta.description === 'string' && repoMeta.description.trim()) {
      lines.push(repoMeta.description.trim(), '')
    }
    const metaBadges: string[] = []
    if (typeof repoMeta.stargazers_count === 'number') {
      metaBadges.push(`Stars: ${repoMeta.stargazers_count}`)
    }
    if (typeof repoMeta.language === 'string' && repoMeta.language) {
      metaBadges.push(`Language: ${repoMeta.language}`)
    }
    if (typeof repoMeta.license === 'object' && repoMeta.license && 'spdx_id' in repoMeta.license) {
      metaBadges.push(`License: ${String((repoMeta.license as Record<string, unknown>).spdx_id)}`)
    }
    if (metaBadges.length > 0) {
      lines.push(metaBadges.join(' | '), '')
    }

    // List directory contents (root or subpath)
    const ref = mode === 'tree' && rest.length >= 1 ? rest[0] : defaultBranch
    const subPath = mode === 'tree' && rest.length >= 2 ? rest.slice(1).join('/') : ''
    const contentsUrl = subPath
      ? `https://api.github.com/repos/${owner}/${repo}/contents/${subPath}?ref=${encodeURIComponent(ref)}`
      : `https://api.github.com/repos/${owner}/${repo}/contents?ref=${encodeURIComponent(ref)}`

    const contentsRes = await fetch(contentsUrl, { headers: apiHeaders, signal })
    if (contentsRes.ok) {
      const entries = (await contentsRes.json()) as unknown
      if (Array.isArray(entries) && entries.length > 0) {
        lines.push(`## 目录结构 (${subPath || '/'} @ ${ref})`, '')
        for (const item of entries.slice(0, 60)) {
          if (item && typeof item === 'object') {
            const rec = item as Record<string, unknown>
            const kind = rec.type === 'dir' ? '[dir] ' : '[file]'
            lines.push(`- ${kind} ${String(rec.name ?? '')}`)
          }
        }
        lines.push('')
      }
    }

    // Fetch README for repo root
    if (!subPath) {
      const readmeRes = await fetch(
        `https://api.github.com/repos/${owner}/${repo}/readme?ref=${encodeURIComponent(ref)}`,
        {
          headers: {
            ...apiHeaders,
            Accept: 'application/vnd.github.raw+json'
          },
          signal
        }
      )
      if (readmeRes.ok) {
        const readmeText = await readmeRes.text()
        if (readmeText.trim()) {
          lines.push('## README', '', readmeText.trim())
        }
      }
    }

    return {
      finalUrl: parsedUrl.toString(),
      title: String(repoMeta.full_name ?? `${owner}/${repo}`),
      content: lines.join('\n').trim(),
      contentType: 'application/vnd.github+json'
    }
  }

  return null
}

async function extractPdfBuffer(
  buffer: ArrayBuffer,
  url: string
): Promise<{ title: string; content: string }> {
  const { extractText, getMeta } = await import('unpdf')
  const bytes = new Uint8Array(buffer)
  let title = url
  try {
    const meta = await getMeta(bytes)
    if (typeof meta?.info?.Title === 'string' && meta.info.Title.trim()) {
      title = meta.info.Title.trim()
    }
  } catch {
    // Metadata extraction is optional
  }

  const extracted = await extractText(bytes, { mergePages: false })
  const pages = Array.isArray(extracted.text) ? extracted.text : [String(extracted.text ?? '')]
  const formatted = pages
    .map((pageText, idx) => {
      const cleaned = pageText.replace(/\s+\n/g, '\n').trim()
      return cleaned ? `## Page ${idx + 1}\n\n${cleaned}` : ''
    })
    .filter(Boolean)
    .join('\n\n')

  return {
    title,
    content: formatted || '（该 PDF 未检测到可提取的文本层，可能是纯扫描图片）'
  }
}

async function tryJinaReaderFallback(
  targetUrl: string,
  jinaApiKey: string | undefined,
  signal: AbortSignal
): Promise<{ title?: string; content: string } | null> {
  const jinaUrl = `https://r.jina.ai/${targetUrl}`
  const headers: Record<string, string> = {
    Accept: 'text/markdown',
    'User-Agent': 'Pi-Desktop-WebFetch/0.2'
  }
  if (jinaApiKey?.trim()) {
    headers.Authorization = `Bearer ${jinaApiKey.trim()}`
  }
  const res = await fetch(jinaUrl, { method: 'GET', headers, signal })
  if (!res.ok) return null
  const text = (await res.text()).trim()
  if (text.length < 80) return null
  const titleMatch = text.match(/^Title:\s*(.+)$/m)
  return {
    title: titleMatch?.[1]?.trim(),
    content: text
  }
}

export interface FetchSingleOptions {
  url: string
  maxChars: number
  offset: number
  forceRefresh?: boolean
  fetchConfig: PiWebFetchConfig
  exaApiKey?: string
  signal: AbortSignal
}

export interface FetchSingleResult {
  detail: WebFetchItemDetail
  formattedText: string
}

function sliceWithPagination(
  fullContent: string,
  offset: number,
  maxChars: number
): { slice: string; totalChars: number; truncated: boolean } {
  const totalChars = fullContent.length
  const safeOffset = Math.max(0, Math.min(offset, totalChars))
  const slice = fullContent.slice(safeOffset, safeOffset + maxChars)
  const truncated = safeOffset + slice.length < totalChars
  return { slice, totalChars, truncated }
}

export async function fetchSingleWebContent(
  opts: FetchSingleOptions
): Promise<FetchSingleResult> {
  const startedAt = Date.now()
  const rawUrl = opts.url.trim()

  let parsedUrl: URL
  try {
    parsedUrl = new URL(rawUrl)
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error('仅支持 http:// 或 https:// 链接')
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : '无效的 URL'
    return {
      detail: {
        url: rawUrl,
        ok: false,
        latencyMs: Date.now() - startedAt,
        error: message
      },
      formattedText: `抓取失败（${rawUrl}）：${message}`
    }
  }

  const normalizedUrl = parsedUrl.toString()

  // 1. Check in-memory session cache
  if (!opts.forceRefresh) {
    const cached = getFromCache(normalizedUrl)
    if (cached) {
      const { slice, totalChars, truncated } = sliceWithPagination(
        cached.content,
        opts.offset,
        opts.maxChars
      )
      const detail: WebFetchItemDetail = {
        url: normalizedUrl,
        finalUrl: cached.finalUrl,
        title: cached.title,
        ok: true,
        strategy: 'cache',
        contentType: cached.contentType,
        charCount: slice.length,
        totalChars,
        truncated,
        latencyMs: Date.now() - startedAt,
        cached: true
      }
      return {
        detail,
        formattedText: formatSuccessOutput(detail, slice, opts.offset)
      }
    }
  }

  let resolvedEntry: Omit<CachedFetchEntry, 'cachedAt'> | null = null
  let directError: string | undefined

  // 2. GitHub specialized extraction
  try {
    const gh = await tryFetchGithubUrl(parsedUrl, opts.signal)
    if (gh) {
      resolvedEntry = {
        finalUrl: gh.finalUrl,
        title: gh.title,
        content: gh.content,
        strategy: 'github-api',
        contentType: gh.contentType
      }
    }
  } catch {
    // Fall through to standard HTTP fetch
  }

  // 3. Direct HTTP fetch (PDF / Plaintext / Readability HTML)
  if (!resolvedEntry) {
    try {
      const res = await fetch(normalizedUrl, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          'User-Agent': BROWSER_USER_AGENT,
          Accept:
            'text/html,application/xhtml+xml,application/pdf,text/markdown,text/plain,application/json;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
        },
        signal: opts.signal
      })

      const finalUrl = res.url || normalizedUrl
      const contentType = (res.headers.get('content-type') ?? '').toLowerCase()

      if (!res.ok) {
        directError = `HTTP ${res.status}`
      } else if (
        contentType.includes('application/pdf') ||
        /\.pdf(?:$|\?)/i.test(finalUrl)
      ) {
        if (!opts.fetchConfig.enablePdfExtraction) {
          directError = '当前设置已关闭 PDF 文本提取'
        } else {
          const contentLen = Number(res.headers.get('content-length') ?? 0)
          if (contentLen > MAX_PDF_BYTES) {
            directError = `PDF 体积超过限制 (${Math.round(contentLen / 1024 / 1024)}MB > 20MB)`
          } else {
            const buf = await res.arrayBuffer()
            if (buf.byteLength > MAX_PDF_BYTES) {
              directError = 'PDF 体积超过 20MB 上限'
            } else {
              const pdf = await extractPdfBuffer(buf, finalUrl)
              resolvedEntry = {
                finalUrl,
                title: pdf.title,
                content: pdf.content,
                strategy: 'pdf-unpdf',
                contentType: 'application/pdf'
              }
            }
          }
        }
      } else if (
        contentType.includes('application/json') ||
        contentType.includes('text/plain') ||
        contentType.includes('text/markdown') ||
        contentType.includes('application/xml') ||
        contentType.includes('text/xml')
      ) {
        let rawText = await res.text()
        if (contentType.includes('application/json')) {
          try {
            rawText = JSON.stringify(JSON.parse(rawText), null, 2)
          } catch {
            // keep raw
          }
        }
        resolvedEntry = {
          finalUrl,
          title: finalUrl,
          content: rawText.trim(),
          strategy: 'direct-raw',
          contentType: contentType.split(';')[0]
        }
      } else {
        const html = await res.text()
        if (html.length > MAX_HTML_BYTES) {
          directError = '网页 HTML 体积过大'
        } else {
          const extracted = extractHtmlToMarkdown(html, finalUrl)
          if (looksLikeBotWallOrEmptySpa(extracted.markdown, html.length)) {
            directError = '直连页面疑似动态渲染或触发反爬拦截，正文过短'
          } else {
            resolvedEntry = {
              finalUrl,
              title: extracted.title,
              content: extracted.markdown,
              strategy: 'direct-readability',
              contentType: contentType.split(';')[0] || 'text/html'
            }
          }
        }
      }
    } catch (err) {
      directError = err instanceof Error ? err.message : String(err)
    }
  }

  // 4. Jina Reader fallback
  if (!resolvedEntry && opts.fetchConfig.enableJinaFallback && !opts.signal.aborted) {
    try {
      const jina = await tryJinaReaderFallback(
        normalizedUrl,
        opts.fetchConfig.jinaApiKey,
        opts.signal
      )
      if (jina) {
        resolvedEntry = {
          finalUrl: normalizedUrl,
          title: jina.title || normalizedUrl,
          content: normalizeMarkdown(jina.content),
          strategy: 'jina-reader',
          contentType: 'text/markdown (jina)'
        }
      }
    } catch {
      // Fall through to Exa MCP fallback
    }
  }

  // 5. Exa MCP fallback
  if (!resolvedEntry && opts.fetchConfig.enableExaFallback && !opts.signal.aborted) {
    try {
      const exa = await fetchPageViaExaMcp(
        normalizedUrl,
        opts.exaApiKey ?? '',
        opts.signal
      )
      if (exa) {
        resolvedEntry = {
          finalUrl: normalizedUrl,
          title: exa.title || normalizedUrl,
          content: normalizeMarkdown(exa.content),
          strategy: 'exa-mcp',
          contentType: 'text/markdown (exa-mcp)'
        }
      }
    } catch {
      // No more fallbacks
    }
  }

  if (!resolvedEntry) {
    const errMessage = directError
      ? `抓取失败（直连：${directError}，兜底提取也未成功）`
      : '无法提取该网页正文内容'
    return {
      detail: {
        url: normalizedUrl,
        ok: false,
        latencyMs: Date.now() - startedAt,
        error: errMessage
      },
      formattedText: `抓取失败（${normalizedUrl}）：${errMessage}`
    }
  }

  saveToCache(normalizedUrl, resolvedEntry)

  const { slice, totalChars, truncated } = sliceWithPagination(
    resolvedEntry.content,
    opts.offset,
    opts.maxChars
  )

  const detail: WebFetchItemDetail = {
    url: normalizedUrl,
    finalUrl: resolvedEntry.finalUrl,
    title: resolvedEntry.title,
    ok: true,
    strategy: resolvedEntry.strategy,
    contentType: resolvedEntry.contentType,
    charCount: slice.length,
    totalChars,
    truncated,
    latencyMs: Date.now() - startedAt,
    cached: false
  }

  return {
    detail,
    formattedText: formatSuccessOutput(detail, slice, opts.offset)
  }
}

function formatSuccessOutput(
  detail: WebFetchItemDetail,
  slice: string,
  offset: number
): string {
  const headerLines = [
    `### ${detail.title || detail.url}`,
    `- URL: ${detail.finalUrl || detail.url}`,
    `- 提取方式: ${detail.strategy ?? 'direct'}${detail.cached ? ' (缓存命中)' : ''} | 字符数: ${detail.charCount ?? slice.length} / ${detail.totalChars ?? slice.length}`
  ]
  const out = [...headerLines, '', slice]
  if (detail.truncated) {
    const nextOffset = offset + slice.length
    out.push(
      '',
      `[正文已截断：当前展示第 ${offset}~${nextOffset} 字符，总计 ${detail.totalChars} 字符。如需继续阅读后续内容，请调用 fetch_content 并传入 offset: ${nextOffset}。]`
    )
  }
  return out.join('\n')
}
