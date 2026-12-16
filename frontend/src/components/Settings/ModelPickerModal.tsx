import { useEffect, useMemo, useState } from 'react'
import { Check, Loader2, RefreshCw, Search } from 'lucide-react'
import { getModelSupportedThinkingLevels } from '@shared/model-presets'
import type { ProviderModelConfig } from '@/types/models'

function formatCompactTokens(tokens?: number): string | null {
  if (!tokens || tokens <= 0) return null
  // Handle common binary-aligned sizes cleanly (e.g. 1048576 -> 1M, 2097152 -> 2M, 131072 -> 128K, 65536 -> 64K)
  if (tokens === 1048576 || tokens === 1047576) return '1M'
  if (tokens === 2097152) return '2M'
  if (tokens === 262144) return '256K'
  if (tokens === 131072) return '128K'
  if (tokens === 65536) return '64K'
  if (tokens === 32768) return '32K'
  if (tokens === 16384) return '16K'
  if (tokens === 8192) return '8K'
  if (tokens === 4096) return '4K'
  if (tokens >= 1000000) {
    const m = tokens / 1000000
    return `${Number.isInteger(m) ? m : Number(m.toFixed(2))}M`
  }
  if (tokens >= 1000) {
    return `${Math.round(tokens / 1000)}K`
  }
  return String(tokens)
}

interface ModelPickerModalProps {
  open: boolean
  loading: boolean
  error: string | null
  availableModels: ProviderModelConfig[]
  initialSelectedIds: string[]
  fallbackOwnerLabel?: string
  onRefresh: () => void
  onClose: () => void
  onApply: (selectedIds: string[], catalog: ProviderModelConfig[]) => void
}

export function ModelPickerModal({
  open,
  loading,
  error,
  availableModels,
  initialSelectedIds,
  fallbackOwnerLabel,
  onRefresh,
  onClose,
  onApply
}: ModelPickerModalProps) {
  const [search, setSearch] = useState('')
  const [onlySelected, setOnlySelected] = useState(false)
  const [selectedSet, setSelectedSet] = useState<Set<string>>(new Set())

  useEffect(() => {
    if (open) {
      setSelectedSet(new Set(initialSelectedIds))
      setSearch('')
      setOnlySelected(false)
    }
  }, [open, initialSelectedIds])

  // Escape closes picker modal before outer settings modal
  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [open, onClose])

  const filteredModels = useMemo(() => {
    const q = search.trim().toLowerCase()
    return availableModels.filter((m) => {
      if (onlySelected && !selectedSet.has(m.id)) return false
      if (!q) return true
      return (
        m.id.toLowerCase().includes(q) ||
        m.name.toLowerCase().includes(q) ||
        (m.ownedBy?.toLowerCase().includes(q) ?? false)
      )
    })
  }, [availableModels, search, onlySelected, selectedSet])

  const selectedInCatalogCount = useMemo(() => {
    let count = 0
    for (const m of availableModels) {
      if (selectedSet.has(m.id)) count++
    }
    return count
  }, [availableModels, selectedSet])

  if (!open) return null

  const toggleItem = (id: string) => {
    setSelectedSet((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleSelectAll = () => {
    setSelectedSet((prev) => {
      const next = new Set(prev)
      for (const m of filteredModels) {
        next.add(m.id)
      }
      return next
    })
  }

  const handleClearAll = () => {
    setSelectedSet((prev) => {
      const next = new Set(prev)
      for (const m of filteredModels) {
        next.delete(m.id)
      }
      return next
    })
  }

  const handleApply = () => {
    onApply(Array.from(selectedSet), availableModels)
  }

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="选择模型"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="flex w-full max-w-[600px] flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-5 animate-fade-in-up"
        style={{ boxShadow: 'var(--shadow-lg)' }}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
              选择模型
            </h3>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">
              勾选的模型会加入列表，取消勾选会从列表中移除。
            </p>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            title="重新获取模型列表"
            aria-label="重新获取模型列表"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {/* Search + Bulk Actions */}
        <div className="mt-4 flex items-center gap-3">
          <div className="relative flex flex-1 items-center">
            <Search className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-[var(--text-muted)]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索模型..."
              autoFocus
              className="h-9 w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] pl-9 pr-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={handleSelectAll}
            disabled={loading || filteredModels.length === 0}
            className="shrink-0 text-xs font-medium text-[var(--text-primary)] transition-opacity hover:opacity-80 disabled:opacity-40"
          >
            全选
          </button>
          <button
            type="button"
            onClick={handleClearAll}
            disabled={loading || filteredModels.length === 0}
            className="shrink-0 text-xs font-medium text-[var(--text-primary)] transition-opacity hover:opacity-80 disabled:opacity-40"
          >
            全不选
          </button>
        </div>

        {/* Selection Counter + Filter */}
        <div className="mt-3 flex items-center justify-between text-xs text-[var(--text-secondary)]">
          <span>
            已选 {selectedInCatalogCount} / 共 {availableModels.length}
          </span>
          <label className="inline-flex cursor-pointer items-center gap-2 select-none">
            <button
              type="button"
              role="checkbox"
              aria-checked={onlySelected}
              onClick={() => setOnlySelected((v) => !v)}
              className={`flex h-4 w-4 items-center justify-center rounded border transition-colors ${
                onlySelected
                  ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-foreground)]'
                  : 'border-[var(--border-strong)] bg-transparent'
              }`}
            >
              {onlySelected && <Check className="h-3 w-3" strokeWidth={2.5} />}
            </button>
            <span>只看已选</span>
          </label>
        </div>

        {/* Models List Box */}
        <div className="mt-3 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70">
          {loading ? (
            <div className="flex h-64 flex-col items-center justify-center gap-2 text-xs text-[var(--text-secondary)]">
              <Loader2 className="h-5 w-5 animate-spin text-[var(--accent)]" />
              <span>正在拉取模型列表...</span>
            </div>
          ) : error ? (
            <div className="flex h-64 flex-col items-center justify-center gap-2 px-6 text-center text-xs">
              <div className="font-medium text-[var(--status-danger)]">
                拉取失败
              </div>
              <p className="text-[var(--text-secondary)]">{error}</p>
              <button
                type="button"
                onClick={onRefresh}
                className="mt-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]"
              >
                重试
              </button>
            </div>
          ) : filteredModels.length === 0 ? (
            <div className="flex h-64 items-center justify-center text-xs text-[var(--text-muted)]">
              {availableModels.length === 0
                ? '接口未返回任何可用模型'
                : '没有匹配的模型'}
            </div>
          ) : (
            <div className="max-h-[340px] divide-y divide-[var(--border-subtle)] overflow-y-auto">
              {filteredModels.map((m) => {
                const checked = selectedSet.has(m.id)
                const tags: string[] = []
                const ctx = formatCompactTokens(m.contextWindow)
                const maxOut = formatCompactTokens(m.maxTokens)
                if (ctx && maxOut) {
                  tags.push(`${ctx} / ${maxOut}`)
                } else if (ctx) {
                  tags.push(ctx)
                }
                const supportedThinking = getModelSupportedThinkingLevels(m)
                if (m.reasoning) tags.push('推理')
                if (m.inputModalities?.includes('image')) tags.push('图片')
                const owner = m.ownedBy || fallbackOwnerLabel || ''
                const tooltipParts = [
                  `上下文: ${(m.contextWindow ?? 128000).toLocaleString()}`,
                  `最大输出: ${(m.maxTokens ?? 16384).toLocaleString()}`,
                  m.reasoning
                    ? `思考强度: ${supportedThinking.join(' / ')}`
                    : '思考强度: 不支持',
                  `图片输入: ${m.inputModalities?.includes('image') ? '支持' : '不支持'}`
                ]

                return (
                  <button
                    key={m.id}
                    type="button"
                    title={tooltipParts.join(' · ')}
                    onClick={() => toggleItem(m.id)}
                    className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-[var(--bg-surface)]/75"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <span
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${
                          checked
                            ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-foreground)]'
                            : 'border-[var(--border-strong)] bg-transparent'
                        }`}
                      >
                        {checked && <Check className="h-3 w-3" strokeWidth={2.5} />}
                      </span>
                      <span className="truncate font-mono text-xs font-medium text-[var(--text-primary)]">
                        {m.id}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-3 text-[11.5px] text-[var(--text-muted)]">
                      {tags.length > 0 && <span>{tags.join(' · ')}</span>}
                      {owner && (
                        <span className="min-w-[52px] text-right font-mono text-[11px] text-[var(--text-secondary)]">
                          {owner}
                        </span>
                      )}
                    </div>
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="mt-4 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-8.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={handleApply}
            className="h-8.5 rounded-lg bg-[var(--accent)] px-4 text-xs font-medium text-[var(--accent-foreground)] transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            应用
          </button>
        </div>
      </div>
    </div>
  )
}
