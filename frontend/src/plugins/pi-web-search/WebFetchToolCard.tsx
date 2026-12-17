import { useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileText,
  Loader2
} from 'lucide-react'
import type {
  PiWebFetchToolDetails,
  WebFetchStrategy
} from '@shared/pi-web-search-types'
import type { ToolCardProps } from '@/types/plugin'
import { getDesktopAPI } from '@/services/desktop-client'
import { formatDuration } from '@/utils/format'

const STRATEGY_LABELS: Record<WebFetchStrategy, string> = {
  'direct-readability': 'Readability',
  'direct-raw': '原文直出',
  'github-api': 'GitHub API',
  'pdf-unpdf': 'PDF 提取',
  'jina-reader': 'Jina 兜底',
  'exa-mcp': 'Exa MCP',
  cache: '缓存命中'
}

export function WebFetchToolCard({ block }: ToolCardProps) {
  const [expanded, setExpanded] = useState(false)
  const details = (block.result ?? block.meta) as PiWebFetchToolDetails | undefined
  const duration =
    block.endedAt && block.startedAt ? block.endedAt - block.startedAt : undefined

  const fallbackUrls: string[] = []
  if (typeof block.args.url === 'string' && block.args.url.trim()) {
    fallbackUrls.push(block.args.url.trim())
  }
  if (Array.isArray(block.args.urls)) {
    for (const u of block.args.urls) {
      if (typeof u === 'string' && u.trim()) fallbackUrls.push(u.trim())
    }
  }

  const urls = details?.urls ?? fallbackUrls
  const items = details?.items ?? []
  const okCount = items.filter((it) => it.ok).length

  const summaryUrl = urls[0] ?? ''
  let summaryHost = summaryUrl
  try {
    if (summaryUrl) {
      const parsed = new URL(summaryUrl)
      summaryHost = `${parsed.hostname}${parsed.pathname === '/' ? '' : parsed.pathname}`
    }
  } catch {
    // keep raw url
  }

  const openUrl = (url: string) => {
    if (!url) return
    const api = getDesktopAPI()
    if (api) {
      void api.workspace.openExternal(url)
    } else {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }

  return (
    <div className="my-1.5 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] transition-colors">
      <div className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs transition-colors hover:bg-[var(--bg-surface-hover)]">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          )}
          <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
          <span className="shrink-0 rounded border border-[var(--accent-border)] bg-[var(--accent-soft)] px-1.5 py-0.2 text-[10px] font-semibold text-[var(--accent)]">
            Fetch
          </span>
          <span className="truncate text-[11.5px] font-medium text-[var(--text-primary)]">
            {block.status === 'running'
              ? block.partialOutput ||
                (urls.length > 1
                  ? `正在抓取 ${urls.length} 个网页正文…`
                  : `正在抓取 ${summaryHost}…`)
              : urls.length > 1
                ? `抓取 ${urls.length} 个网页（成功 ${okCount}/${items.length || urls.length}）`
                : items[0]?.title || summaryHost || '抓取网页正文'}
          </span>
          {items.length === 1 && items[0]?.strategy && (
            <span className="hidden shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.2 font-mono text-[10px] text-[var(--text-secondary)] sm:inline">
              {STRATEGY_LABELS[items[0].strategy] ?? items[0].strategy}
            </span>
          )}
        </button>

        <div className="flex shrink-0 items-center gap-1.5">
          {duration !== undefined && block.status !== 'running' && (
            <span className="font-mono text-[10px] text-[var(--text-muted)]">
              {formatDuration(duration)}
            </span>
          )}
          {block.status === 'running' && (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
          )}
          {block.status === 'success' && (
            <CheckCircle2 className="h-3.5 w-3.5 text-[var(--status-success)]" />
          )}
          {block.status === 'error' && (
            <AlertCircle className="h-3.5 w-3.5 text-[var(--status-danger)]" />
          )}
        </div>
      </div>

      {expanded && (
        <div className="space-y-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2.5 text-xs">
          {items.length > 0 ? (
            items.map((item, idx) => (
              <div
                key={`${item.url}-${idx}`}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/65 px-2.5 py-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => openUrl(item.finalUrl || item.url)}
                    className="inline-flex min-w-0 items-center gap-1 text-left text-[11.5px] font-medium text-[var(--accent)] hover:underline"
                  >
                    <span className="truncate">{item.title || item.url}</span>
                    <ExternalLink className="h-3 w-3 shrink-0" />
                  </button>
                  <div className="flex shrink-0 items-center gap-1.5 font-mono text-[10px] text-[var(--text-muted)]">
                    {item.strategy && (
                      <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.2 text-[var(--text-secondary)]">
                        {STRATEGY_LABELS[item.strategy] ?? item.strategy}
                      </span>
                    )}
                    <span>{item.latencyMs}ms</span>
                  </div>
                </div>
                <div className="mt-0.5 truncate font-mono text-[10px] text-[var(--text-muted)]">
                  {item.finalUrl || item.url}
                </div>
                {item.ok ? (
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[10.5px] text-[var(--text-secondary)]">
                    {item.charCount !== undefined && (
                      <span>
                        已读取 {item.charCount.toLocaleString()} /{' '}
                        {(item.totalChars ?? item.charCount).toLocaleString()} 字符
                      </span>
                    )}
                    {item.truncated && (
                      <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.2 text-[10px] text-[var(--accent)]">
                        已截断（支持分页续读）
                      </span>
                    )}
                    {item.contentType && (
                      <span className="font-mono text-[10px] text-[var(--text-muted)]">
                        {item.contentType}
                      </span>
                    )}
                  </div>
                ) : (
                  <div className="mt-1 text-[11px] text-[var(--status-danger)]">
                    {item.error || '抓取失败'}
                  </div>
                )}
              </div>
            ))
          ) : (
            <div className="text-[11px] text-[var(--text-muted)]">
              {block.status === 'running' ? '正在抓取页面内容…' : '暂无详情数据'}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
