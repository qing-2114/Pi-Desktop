import { useState } from 'react'
import {
  AlertCircle,
  BookmarkPlus,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  Loader2,
  PanelRight,
  Pin,
  Search
} from 'lucide-react'
import type { PiMemoryToolDetails } from '@shared/pi-memory-types'
import type { ToolCardProps } from '@/types/plugin'
import { formatDuration } from '@/utils/format'
import { OBSERVATION_TYPE_META } from './ObservationEditorModal'

export function MemoryToolCard({ block, pluginCtx }: ToolCardProps) {
  const [expanded, setExpanded] = useState(false)
  const details = (block.result ?? block.meta) as PiMemoryToolDetails | undefined
  const duration =
    block.endedAt && block.startedAt ? block.endedAt - block.startedAt : undefined

  const getVisualMeta = () => {
    switch (block.toolName) {
      case 'memory_search': {
        const q =
          details?.query ??
          (typeof block.args.query === 'string' ? block.args.query : '')
        const count = details?.count
        return {
          icon: Search,
          summary:
            block.status === 'running'
              ? `正在检索记忆${q ? `「${q}」` : ''}…`
              : count !== undefined
                ? `检索到 ${count} 条工程记忆${q ? `（${q}）` : ''}`
                : `检索工程记忆${q ? `（${q}）` : ''}`
        }
      }
      case 'memory_timeline': {
        const anchor = details?.anchorId ?? Number(block.args.anchorId || 0)
        return {
          icon: Clock,
          summary:
            block.status === 'running'
              ? `加载记忆 #${anchor} 时间线…`
              : `查看记忆 #${anchor} 前后脉络（${details?.count ?? 0} 条）`
        }
      }
      case 'memory_get_observations': {
        const ids = Array.isArray(block.args.ids) ? block.args.ids : []
        const count = details?.count ?? ids.length
        return {
          icon: FileText,
          summary:
            block.status === 'running'
              ? `读取 ${ids.length} 条记忆全文…`
              : `已展开 ${count} 条工程记忆详情`
        }
      }
      case 'memory_save': {
        const title =
          details?.savedTitle ??
          (typeof block.args.title === 'string' ? block.args.title : '')
        const idLabel = details?.savedId ? `#${details.savedId} ` : ''
        const pinLabel = details?.savedPinned ? '置顶' : ''
        return {
          icon: BookmarkPlus,
          summary:
            block.status === 'running'
              ? `正在保存记忆${title ? `「${title}」` : ''}…`
              : `已保存${pinLabel}记忆 ${idLabel}${title}`
        }
      }
      default:
        return {
          icon: Brain,
          summary: block.toolName
        }
    }
  }

  const meta = getVisualMeta()
  const Icon = meta.icon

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
          <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
          <span className="shrink-0 rounded border border-[var(--accent-border)] bg-[var(--accent-soft)] px-1.5 py-0.2 text-[10px] font-semibold text-[var(--accent)]">
            PI-Memory
          </span>
          <span className="truncate text-[11.5px] font-medium text-[var(--text-primary)]">
            {meta.summary}
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-1.5">
          {pluginCtx && (
            <button
              type="button"
              onClick={() => pluginCtx.openPanel('pi-memory')}
              title="打开右侧工程记忆面板"
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-canvas)] hover:text-[var(--accent)]"
            >
              <PanelRight className="h-3.5 w-3.5" />
            </button>
          )}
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
        <div className="space-y-2 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/65 p-2.5 text-xs">
          {details?.items && details.items.length > 0 && (
            <div className="space-y-1">
              {details.items.map((item) => {
                const tm =
                  OBSERVATION_TYPE_META[item.type] ?? OBSERVATION_TYPE_META.discovery
                return (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 px-2.5 py-1.5 text-[11px]"
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      {item.pinned && (
                        <Pin className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                      )}
                      <span className="font-mono text-[10px] text-[var(--text-muted)]">
                        #{item.id}
                      </span>
                      <span
                        className={`shrink-0 rounded border px-1 py-0 text-[10px] ${tm.badgeClass}`}
                      >
                        {tm.label}
                      </span>
                      <span className="truncate font-medium text-[var(--text-primary)]">
                        {item.title}
                      </span>
                    </div>
                    <span className="shrink-0 text-[10px] text-[var(--text-muted)]">
                      {item.scope === 'global' ? '全局' : '工作区'}
                    </span>
                  </div>
                )
              })}
            </div>
          )}

          {block.resultText && (
            <pre className="max-h-56 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-[var(--border-subtle)] bg-[var(--code-bg)] px-2.5 py-2 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
              {block.resultText}
            </pre>
          )}
        </div>
      )}
    </div>
  )
}
