import { memo, useEffect, useState } from 'react'
import { Brain, ChevronDown, ChevronRight } from 'lucide-react'
import type { ThinkingBlock as ThinkingBlockModel } from '@/types/models'
import { useAppStore } from '@/stores/app-store'
import { formatDuration } from '@/utils/format'

export const ThinkingBlock = memo(function ThinkingBlock({
  block
}: {
  block: ThinkingBlockModel
}) {
  const autoCollapse = useAppStore((s) => s.settings.autoCollapseThinking)
  const [expanded, setExpanded] = useState<boolean>(block.isStreaming)

  useEffect(() => {
    if (block.isStreaming) {
      setExpanded(true)
    } else if (autoCollapse) {
      setExpanded(false)
    }
  }, [block.isStreaming, autoCollapse])

  const previewLine = block.content.split('\n').find((l) => l.trim())?.trim() ?? ''

  return (
    <div className="my-2 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-[var(--bg-surface-hover)]"
      >
        <div className="flex min-w-0 items-center gap-2">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          )}
          <Brain
            className={`h-3.5 w-3.5 shrink-0 ${
              block.isStreaming
                ? 'text-[var(--accent)] animate-pulse'
                : 'text-[var(--text-secondary)]'
            }`}
          />
          <span className="font-medium text-[var(--text-primary)]">
            {block.isStreaming ? '正在思考...' : 'Thinking'}
          </span>
          {!block.isStreaming && block.durationMs && (
            <span className="font-mono text-[11px] text-[var(--text-muted)]">
              ({formatDuration(block.durationMs)})
            </span>
          )}
          {!expanded && previewLine && (
            <span className="truncate text-[11px] text-[var(--text-muted)]">
              — {previewLine}
            </span>
          )}
        </div>
        {block.isStreaming && (
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)] animate-pulse-dot" />
        )}
      </button>

      {expanded && (
        <div className="border-t border-[var(--border-subtle)] px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap text-[var(--text-secondary)]">
          {block.content || '...'}
        </div>
      )}
    </div>
  )
})
