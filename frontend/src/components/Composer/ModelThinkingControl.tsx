import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, Search } from 'lucide-react'
import type { ModelInfo, ThinkingLevel } from '@/types/models'
import { formatTokens } from '@/utils/format'

interface ThinkingStop {
  level: ThinkingLevel
  label: string
  shortLabel: string
}

const ALL_THINKING_STOPS: ThinkingStop[] = [
  { level: 'off', label: 'Off', shortLabel: 'Off' },
  { level: 'minimal', label: 'Minimal', shortLabel: 'Minimal' },
  { level: 'low', label: 'Low', shortLabel: 'Low' },
  { level: 'medium', label: 'Medium', shortLabel: 'Medium' },
  { level: 'high', label: 'High', shortLabel: 'High' },
  { level: 'xhigh', label: 'X-High', shortLabel: 'X-High' },
  { level: 'max', label: 'Max', shortLabel: 'Max' }
]

export function getSupportedThinkingStops(
  activeModel?: Pick<ModelInfo, 'reasoning' | 'thinkingLevelMap'>
): ThinkingStop[] {
  if (!activeModel) return ALL_THINKING_STOPS
  if (!activeModel.reasoning) {
    return [ALL_THINKING_STOPS[0]]
  }
  const map = activeModel.thinkingLevelMap
  if (!map) return ALL_THINKING_STOPS
  const filtered = ALL_THINKING_STOPS.filter((stop) => map[stop.level] !== null)
  return filtered.length > 0 ? filtered : [ALL_THINKING_STOPS[0]]
}

export function clampThinkingToModel(
  level: ThinkingLevel,
  activeModel?: Pick<ModelInfo, 'reasoning' | 'thinkingLevelMap'>
): ThinkingLevel {
  const stops = getSupportedThinkingStops(activeModel)
  if (stops.some((s) => s.level === level)) return level
  const allOrder = ALL_THINKING_STOPS.map((s) => s.level)
  const targetIdx = Math.max(0, allOrder.indexOf(level))
  let best = stops[0].level
  let bestDist = Infinity
  for (const s of stops) {
    const dist = Math.abs(allOrder.indexOf(s.level) - targetIdx)
    if (dist < bestDist) {
      bestDist = dist
      best = s.level
    }
  }
  return best
}

const THUMB_RADIUS = 10 // 20px circular thumb (~0.7x compact scale)

interface ModelThinkingControlProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  model?: Pick<ModelInfo, 'provider' | 'id' | 'name'>
  models: ModelInfo[]
  thinkingLevel: ThinkingLevel
  onSelectModel: (model: ModelInfo) => void
  onSelectThinking: (level: ThinkingLevel) => void
}

export function ModelThinkingControl({
  open,
  onOpenChange,
  model,
  models,
  thinkingLevel,
  onSelectModel,
  onSelectThinking
}: ModelThinkingControlProps) {
  const [view, setView] = useState<'slider' | 'models'>('slider')
  const [modelQuery, setModelQuery] = useState('')
  const [isDragging, setIsDragging] = useState(false)

  const containerRef = useRef<HTMLDivElement>(null)
  const trackRef = useRef<HTMLDivElement>(null)

  const activeModelInfo = useMemo(() => {
    if (!model) return undefined
    return (
      models.find((m) => m.id === model.id && m.provider === model.provider) ??
      models.find((m) => m.id === model.id)
    )
  }, [model, models])

  const supportedStops = useMemo(
    () => getSupportedThinkingStops(activeModelInfo),
    [activeModelInfo]
  )

  const effectiveLevel = useMemo(
    () => clampThinkingToModel(thinkingLevel, activeModelInfo),
    [thinkingLevel, activeModelInfo]
  )

  // If provider config changed and current thinkingLevel is no longer available on this model, snap automatically
  useEffect(() => {
    if (activeModelInfo && effectiveLevel !== thinkingLevel) {
      onSelectThinking(effectiveLevel)
    }
  }, [activeModelInfo, effectiveLevel, thinkingLevel, onSelectThinking])

  const currentIndex = Math.max(
    0,
    supportedStops.findIndex((s) => s.level === effectiveLevel)
  )
  const currentStop = supportedStops[currentIndex] ?? supportedStops[0]
  const maxIndex = supportedStops.length - 1
  const ratio = maxIndex > 0 ? currentIndex / maxIndex : 0

  // Reset sub-view & search query when popover closes
  useEffect(() => {
    if (!open) {
      setView('slider')
      setModelQuery('')
      setIsDragging(false)
    }
  }, [open])

  // Close on outside click or Escape
  useEffect(() => {
    if (!open) return

    const onPointerDown = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        onOpenChange(false)
      }
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (view === 'models') {
          setView('slider')
          setModelQuery('')
        } else {
          onOpenChange(false)
        }
      }
    }

    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open, view, onOpenChange])

  const groupedModels = useMemo(() => {
    const q = modelQuery.trim().toLowerCase()
    const filtered = q
      ? models.filter(
          (m) =>
            m.name.toLowerCase().includes(q) ||
            m.provider.toLowerCase().includes(q) ||
            m.id.toLowerCase().includes(q)
        )
      : models

    const map = new Map<string, ModelInfo[]>()
    for (const m of filtered) {
      const list = map.get(m.provider) ?? []
      list.push(m)
      map.set(m.provider, list)
    }
    return Array.from(map.entries())
  }, [models, modelQuery])

  const updateFromClientX = useCallback(
    (clientX: number) => {
      const track = trackRef.current
      if (!track) return
      const rect = track.getBoundingClientRect()
      const usableWidth = Math.max(1, rect.width - THUMB_RADIUS * 2)
      const clamped = Math.min(
        usableWidth,
        Math.max(0, clientX - rect.left - THUMB_RADIUS)
      )
      const nextIdx =
        maxIndex > 0 ? Math.round((clamped / usableWidth) * maxIndex) : 0
      const nextStop = supportedStops[nextIdx]
      if (nextStop && nextStop.level !== effectiveLevel) {
        onSelectThinking(nextStop.level)
      }
    },
    [maxIndex, supportedStops, effectiveLevel, onSelectThinking]
  )

  const handleTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    setIsDragging(true)
    updateFromClientX(e.clientX)
  }

  const handleTrackPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return
    updateFromClientX(e.clientX)
  }

  const handleTrackPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    setIsDragging(false)
  }

  const handleSliderKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (maxIndex <= 0) return
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault()
      const nextIdx = Math.max(0, currentIndex - 1)
      onSelectThinking(supportedStops[nextIdx].level)
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault()
      const nextIdx = Math.min(maxIndex, currentIndex + 1)
      onSelectThinking(supportedStops[nextIdx].level)
    } else if (e.key === 'Home') {
      e.preventDefault()
      onSelectThinking(supportedStops[0].level)
    } else if (e.key === 'End') {
      e.preventDefault()
      onSelectThinking(supportedStops[maxIndex].level)
    }
  }

  const positionExpr = `calc(${THUMB_RADIUS}px + (100% - ${THUMB_RADIUS * 2}px) * ${ratio})`

  return (
    <div ref={containerRef} className="relative">
      {/* Unified Trigger Pill */}
      <button
        type="button"
        onClick={() => onOpenChange(!open)}
        title="切换模型与思考强度"
        aria-expanded={open}
        aria-haspopup="dialog"
        className={`inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors ${
          open
            ? 'border-[var(--border-strong)] bg-[var(--bg-surface-hover)] text-[var(--text-primary)]'
            : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]'
        }`}
      >
        <span className="max-w-[140px] truncate">
          {model?.name ?? '选择模型'}
        </span>
        <span className="shrink-0 text-[var(--text-muted)]">
          {currentStop.shortLabel}
        </span>
      </button>

      {/* Popover */}
      {open && (
        <div
          className={`absolute bottom-[38px] right-0 z-40 overflow-hidden rounded-[14px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] animate-fade-in-up ${
            view === 'slider' ? 'w-[198px]' : 'w-[224px]'
          }`}
          style={{ boxShadow: 'var(--shadow-lg)' }}
        >
          {view === 'slider' ? (
            <div className="px-3 pb-3 pt-2.5 text-center select-none">
              {/* Current Thinking Intensity Label */}
              <div
                className="text-[13.5px] font-semibold leading-tight tracking-tight transition-colors"
                style={{
                  color:
                    currentStop.level === 'off'
                      ? 'var(--text-secondary)'
                      : 'var(--slider-label)'
                }}
              >
                {currentStop.label}
              </div>

              {/* Clickable Model Name -> Drill-down to Model Picker */}
              <button
                type="button"
                onClick={() => setView('models')}
                className="mt-0.5 inline-flex max-w-full items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
              >
                <span className="truncate">{model?.name ?? '选择模型'}</span>
                <ChevronRight className="h-3 w-3 shrink-0 opacity-75" />
              </button>

              {/* Stepped Capsule Slider (or single-mode notice when model has <= 1 stop) */}
              {maxIndex === 0 ? (
                <div className="mt-2 rounded-lg bg-[var(--bg-surface)] px-2 py-1.5 text-[11px] text-[var(--text-muted)]">
                  {activeModelInfo && !activeModelInfo.reasoning
                    ? '当前模型不支持扩展思考'
                    : `仅支持 ${currentStop.label} 档位`}
                </div>
              ) : (
                <div className="mt-2.5">
                  <div
                    ref={trackRef}
                    role="slider"
                    tabIndex={0}
                    aria-label="Thinking Level"
                    aria-valuemin={0}
                    aria-valuemax={maxIndex}
                    aria-valuenow={currentIndex}
                    aria-valuetext={currentStop.label}
                    onPointerDown={handleTrackPointerDown}
                    onPointerMove={handleTrackPointerMove}
                    onPointerUp={handleTrackPointerEnd}
                    onPointerCancel={handleTrackPointerEnd}
                    onKeyDown={handleSliderKeyDown}
                    className={`relative flex h-5 w-full touch-none items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 ${
                      isDragging ? 'cursor-grabbing' : 'cursor-pointer'
                    }`}
                  >
                    {/* Pill Track */}
                    <div
                      className="relative h-[17px] w-full overflow-hidden rounded-full"
                      style={{ backgroundColor: 'var(--slider-track)' }}
                    >
                      {/* Active Fill */}
                      <div
                        className={`absolute inset-y-0 left-0 rounded-l-full ${
                          isDragging ? '' : 'transition-[width] duration-150 ease-out'
                        }`}
                        style={{
                          width:
                            currentStop.level === 'off' && currentIndex === 0
                              ? '0px'
                              : positionExpr,
                          backgroundColor: 'var(--slider-fill)'
                        }}
                      />

                      {/* Detent Dots */}
                      {supportedStops.map((stop, idx) => {
                        const stopRatio = maxIndex > 0 ? idx / maxIndex : 0
                        const dotLeft = `calc(${THUMB_RADIUS}px + (100% - ${THUMB_RADIUS * 2}px) * ${stopRatio})`
                        const isBeforeThumb = idx < currentIndex
                        const isCurrent = idx === currentIndex
                        return (
                          <span
                            key={stop.level}
                            aria-hidden="true"
                            className={`pointer-events-none absolute top-1/2 h-[3px] w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full transition-opacity ${
                              isCurrent ? 'opacity-0' : 'opacity-100'
                            }`}
                            style={{
                              left: dotLeft,
                              backgroundColor: isBeforeThumb
                                ? 'rgba(255, 255, 255, 0.48)'
                                : 'var(--slider-dot-inactive)'
                            }}
                          />
                        )
                      })}
                    </div>

                    {/* Circular Thumb */}
                    <div
                      aria-hidden="true"
                      className={`pointer-events-none absolute top-1/2 h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white ${
                        isDragging
                          ? 'scale-[1.06]'
                          : 'transition-[left,transform] duration-150 ease-out'
                      }`}
                      style={{
                        left: positionExpr,
                        boxShadow:
                          '0 1px 3px rgba(0, 0, 0, 0.34), 0 0 0 1px rgba(0, 0, 0, 0.06)'
                      }}
                    />
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* Model Picker Sub-view */
            <div>
              <div className="flex items-center gap-1 border-b border-[var(--border-subtle)] px-1.5 py-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setView('slider')
                    setModelQuery('')
                  }}
                  aria-label="返回思考强度调节"
                  className="inline-flex h-5 w-5 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <span className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                  选择模型
                </span>
              </div>

              <div className="border-b border-[var(--border-subtle)] p-1.5">
                <div className="relative flex items-center">
                  <Search className="pointer-events-none absolute left-2 h-3 w-3 text-[var(--text-muted)]" />
                  <input
                    type="text"
                    value={modelQuery}
                    onChange={(e) => setModelQuery(e.target.value)}
                    placeholder="搜索模型..."
                    autoFocus
                    className="w-full rounded-md bg-[var(--bg-surface)] py-1 pl-6.5 pr-2 text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                  />
                </div>
              </div>

              <div className="max-h-52 overflow-y-auto p-1">
                {groupedModels.length === 0 ? (
                  <div className="py-4 text-center text-[11.5px] text-[var(--text-secondary)]">
                    未找到匹配的模型
                  </div>
                ) : (
                  groupedModels.map(([provider, list]) => (
                    <div key={provider} className="mb-1 last:mb-0">
                      <div className="px-2 py-0.5 text-[9.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        {provider}
                      </div>
                      {list.map((m) => {
                        const selected =
                          model?.id === m.id && model?.provider === m.provider
                        return (
                          <button
                            key={`${m.provider}:${m.id}`}
                            type="button"
                            onClick={() => {
                              onSelectModel(m)
                              setModelQuery('')
                              setView('slider')
                            }}
                            className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1 text-left text-[11.5px] transition-colors ${
                              selected
                                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                                : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface)]'
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1">
                                <span className="truncate font-medium">
                                  {m.name}
                                </span>
                                {m.isDefault && (
                                  <span className="rounded bg-[var(--bg-surface)] px-1 text-[9.5px] text-[var(--text-secondary)]">
                                    默认
                                  </span>
                                )}
                              </div>
                              <div className="truncate font-mono text-[9.5px] text-[var(--text-muted)]">
                                {m.contextWindow
                                  ? `${formatTokens(m.contextWindow)} ctx`
                                  : m.id}
                              </div>
                            </div>
                            {selected && (
                              <Check className="h-3 w-3 shrink-0" />
                            )}
                          </button>
                        )
                      })}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
