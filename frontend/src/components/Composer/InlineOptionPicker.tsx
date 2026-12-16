import { useEffect, useRef } from 'react'
import { Check } from 'lucide-react'

export interface InlinePickerOption {
  id: string
  primary: string
  secondary?: string
  rightLabel?: string
  isCurrent?: boolean
}

interface InlineOptionPickerProps {
  title: string
  shortcutHint?: string
  options: InlinePickerOption[]
  activeIndex: number
  onActiveIndexChange: (index: number) => void
  onSelect: (option: InlinePickerOption, index: number) => void
  emptyText?: string
}

export function InlineOptionPicker({
  title,
  shortcutHint,
  options,
  activeIndex,
  onActiveIndexChange,
  onSelect,
  emptyText = '没有可选项'
}: InlineOptionPickerProps) {
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const container = listRef.current
    if (!container) return
    const activeEl = container.children[activeIndex] as HTMLElement | undefined
    activeEl?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, options.length])

  return (
    <div
      className="absolute bottom-full left-0 right-0 z-30 mb-2 overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] animate-fade-in-up"
      style={{ boxShadow: 'var(--shadow-lg)' }}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5">
        <span className="text-xs font-medium text-[var(--text-secondary)]">
          {title}
        </span>
        {shortcutHint && (
          <kbd className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-[11px] font-medium text-[var(--text-secondary)]">
            {shortcutHint}
          </kbd>
        )}
      </div>

      {/* Options */}
      <div ref={listRef} className="max-h-64 space-y-0.5 overflow-y-auto p-1.5">
        {options.length === 0 ? (
          <div className="px-3 py-4 text-center text-xs text-[var(--text-muted)]">
            {emptyText}
          </div>
        ) : (
          options.map((opt, idx) => {
            const active = idx === activeIndex
            return (
              <button
                key={opt.id}
                type="button"
                onMouseEnter={() => onActiveIndexChange(idx)}
                onClick={() => onSelect(opt, idx)}
                className={`flex w-full items-center justify-between gap-3 rounded-xl px-2.5 py-2 text-left transition-colors ${
                  active
                    ? 'bg-[var(--bg-surface-hover)] text-[var(--text-primary)]'
                    : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface)]'
                }`}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-medium tabular-nums transition-colors ${
                      active
                        ? 'bg-[var(--text-muted)]/30 text-[var(--text-primary)]'
                        : 'bg-[var(--bg-surface)] text-[var(--text-muted)]'
                    }`}
                  >
                    {idx + 1}
                  </span>
                  <span className="truncate text-[13.5px] font-medium text-[var(--text-primary)]">
                    {opt.primary}
                  </span>
                  {opt.secondary && (
                    <span className="shrink-0 text-[13px] text-[var(--text-muted)]">
                      {opt.secondary}
                    </span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-2 text-[12.5px]">
                  {opt.rightLabel && (
                    <span
                      className={
                        active
                          ? 'text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)]'
                      }
                    >
                      {opt.rightLabel}
                    </span>
                  )}
                  {opt.isCurrent && (
                    <Check
                      className="h-3.5 w-3.5 text-[var(--accent)]"
                      aria-label="当前选中"
                    />
                  )}
                </div>
              </button>
            )
          })
        )}
      </div>
    </div>
  )
}
