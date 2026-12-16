import { useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Globe,
  Loader2
} from 'lucide-react'
import type { PiWebSearchToolDetails } from '@shared/pi-web-search-types'
import type { ToolCardProps } from '@/types/plugin'
import { getDesktopAPI } from '@/services/desktop-client'
import { formatDuration } from '@/utils/format'

export function WebSearchToolCard({ block }: ToolCardProps) {
  const [expanded, setExpanded] = useState(false)
  const details = (block.result ?? block.meta) as PiWebSearchToolDetails | undefined
  const duration =
    block.endedAt && block.startedAt ? block.endedAt - block.startedAt : undefined

  const query =
    details?.query ??
    (typeof block.args.query === 'string' ? block.args.query : '')
  const results = details?.results ?? []
  const attempts = details?.attempts ?? []
  const usedFallback = attempts.length > 1 && Boolean(details?.usedProviderName)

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
          <Globe className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
          <span className="shrink-0 rounded border border-[var(--accent-border)] bg-[var(--accent-soft)] px-1.5 py-0.2 text-[10px] font-semibold text-[var(--accent)]">
            Web-Search
          </span>
          <span className="truncate text-[11.5px] font-medium text-[var(--text-primary)]">
            {block.status === 'running'
              ? block.partialOutput || `正在搜索「${query}」…`
              : `搜索「${query}」${results.length > 0 ? ` · ${results.length} 条结果` : ''}`}
          </span>
          {details?.usedProviderName && (
            <span className="hidden shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.2 font-mono text-[10px] text-[var(--text-secondary)] sm:inline">
              {details.usedProviderName}
              {usedFallback ? ' (降级)' : ''}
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
        <div className="space-y-2 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2.5 text-xs">
          {details?.answer && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 px-2.5 py-2 text-[11.5px] leading-relaxed text-[var(--text-primary)]">
              <span className="mr-1.5 font-semibold text-[var(--accent)]">摘要：</span>
              {details.answer}
            </div>
          )}

          {results.length > 0 && (
            <div className="space-y-1.5">
              {results.map((item, idx) => (
                <div
                  key={`${item.url}-${idx}`}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/65 px-2.5 py-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => openUrl(item.url)}
                      className="inline-flex min-w-0 items-center gap-1 text-left text-[11.5px] font-medium text-[var(--accent)] hover:underline"
                    >
                      <span className="truncate">{item.title}</span>
                      {item.url && <ExternalLink className="h-3 w-3 shrink-0" />}
                    </button>
                    {item.publishedDate && (
                      <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
                        {item.publishedDate}
                      </span>
                    )}
                  </div>
                  {item.url && (
                    <div className="mt-0.5 truncate font-mono text-[10px] text-[var(--text-muted)]">
                      {item.url}
                    </div>
                  )}
                  {item.snippet && (
                    <p className="mt-1 line-clamp-3 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                      {item.snippet}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}

          {attempts.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[10.5px] text-[var(--text-muted)]">
              <span>调用链路：</span>
              {attempts.map((a, idx) => (
                <span
                  key={`${a.providerId}-${idx}`}
                  className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.2 font-mono ${
                    a.ok
                      ? 'border-[var(--status-success)]/30 bg-[var(--status-success)]/8 text-[var(--status-success)]'
                      : 'border-[var(--status-danger)]/30 bg-[var(--status-danger-soft)] text-[var(--status-danger)]'
                  }`}
                  title={a.error ?? `${a.resultCount ?? 0} 条结果`}
                >
                  {a.providerName} {a.ok ? `${a.latencyMs}ms` : '失败'}
                </span>
              ))}
            </div>
          )}

          {block.status === 'error' && block.resultText && results.length === 0 && (
            <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-2.5 py-2 font-mono text-[11px] text-[var(--status-danger)]">
              {block.resultText}
            </pre>
          )}
        </div>
      )}
    </div>
  )
}
