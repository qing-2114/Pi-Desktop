import { useEffect, useMemo, useState } from 'react'
import {
  Brain,
  ChevronDown,
  ChevronRight,
  FileCode2,
  Loader2,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Trash2,
  X
} from 'lucide-react'
import type { ObservationRecord, ObservationType } from '@shared/pi-memory-types'
import type { PluginPanelProps } from '@/types/plugin'
import { useAppStore } from '@/stores/app-store'
import { usePiMemoryStore } from '../pi-memory-store'
import {
  OBSERVATION_TYPE_META,
  ObservationEditorModal
} from './ObservationEditorModal'

const FILTER_TYPES: Array<{ id: ObservationType | 'all'; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'decision', label: '决策' },
  { id: 'bugfix', label: '修复' },
  { id: 'feature', label: '功能' },
  { id: 'convention', label: '规范' },
  { id: 'discovery', label: '发现' },
  { id: 'refactor', label: '重构' },
  { id: 'preference', label: '偏好' }
]

function formatShortDate(ts: number): string {
  const d = new Date(ts)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${mm}-${dd}`
}

function formatTokenCount(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return String(n)
}

export function PiMemoryPanel(_props: PluginPanelProps) {
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  const activeWorkspaceId = useAppStore((s) => s.activeWorkspaceId)
  const sessions = useAppStore((s) => s.sessions)
  const workspaces = useAppStore((s) => s.workspaces)
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen)

  const activeSession = sessions[activeSessionId]
  const resolvedWorkspaceId = activeSession?.workspaceId || activeWorkspaceId
  const resolvedWorkspace = useMemo(
    () => workspaces.find((w) => w.id === resolvedWorkspaceId),
    [workspaces, resolvedWorkspaceId]
  )
  const resolvedCwd = activeSession?.cwd || resolvedWorkspace?.path

  const {
    loaded,
    loading,
    stats,
    observations,
    globalObservations,
    summaries,
    activeTab,
    searchQuery,
    searchItems,
    searching,
    typeFilter,
    editorOpen,
    editingObservation,
    editorDefaultScope,
    setActiveTab,
    setSearchQuery,
    setTypeFilter,
    openCreateModal,
    openEditModal,
    closeEditorModal,
    fetchSnapshot,
    runSearch,
    togglePin,
    deleteObservation,
    deleteSummary
  } = usePiMemoryStore()

  const [expandedIds, setExpandedIds] = useState<Record<number, boolean>>({})
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null)
  const [confirmDeleteSummaryId, setConfirmDeleteSummaryId] = useState<number | null>(null)

  // Refresh snapshot when workspace or active session changes
  useEffect(() => {
    void fetchSnapshot({ workspaceId: resolvedWorkspaceId, cwd: resolvedCwd })
  }, [fetchSnapshot, resolvedWorkspaceId, resolvedCwd])

  // Debounced live search via backend FTS5
  useEffect(() => {
    const q = searchQuery.trim()
    if (!q || activeTab === 'summaries') return
    const timer = window.setTimeout(() => {
      void runSearch(q, { workspaceId: resolvedWorkspaceId, cwd: resolvedCwd })
    }, 220)
    return () => window.clearTimeout(timer)
  }, [searchQuery, activeTab, typeFilter, resolvedWorkspaceId, resolvedCwd, runSearch])

  const allLoadedById = useMemo(() => {
    const map = new Map<number, ObservationRecord>()
    for (const o of observations) map.set(o.id, o)
    for (const o of globalObservations) map.set(o.id, o)
    return map
  }, [observations, globalObservations])

  const displayedObservations = useMemo<ObservationRecord[]>(() => {
    const sourceList = activeTab === 'global' ? globalObservations : observations
    const trimmed = searchQuery.trim()
    if (trimmed && searchItems !== null) {
      const matched: ObservationRecord[] = []
      for (const item of searchItems) {
        const full = allLoadedById.get(item.id)
        if (full) {
          matched.push(full)
        } else {
          matched.push({
            id: item.id,
            projectKey: item.projectKey,
            source: 'desktop',
            scope: item.scope,
            type: item.type,
            title: item.title,
            subtitle: item.subtitle,
            facts: [],
            narrative: '',
            concepts: [],
            filesRead: [],
            filesModified: item.filesModified,
            importance: item.importance,
            pinned: item.pinned,
            archived: false,
            hitCount: item.hitCount,
            tokenEstimate: item.tokenEstimate,
            createdAt: item.createdAt,
            updatedAt: item.updatedAt
          })
        }
      }
      return matched
    }

    let list = sourceList
    if (typeFilter !== 'all') {
      list = list.filter((o) => o.type === typeFilter)
    }
    if (trimmed) {
      const lower = trimmed.toLowerCase()
      list = list.filter(
        (o) =>
          o.title.toLowerCase().includes(lower) ||
          o.subtitle.toLowerCase().includes(lower) ||
          o.narrative.toLowerCase().includes(lower) ||
          o.facts.some((f) => f.toLowerCase().includes(lower)) ||
          o.filesModified.some((f) => f.toLowerCase().includes(lower))
      )
    }
    return list
  }, [activeTab, observations, globalObservations, searchQuery, searchItems, allLoadedById, typeFilter])

  const displayedSummaries = useMemo(() => {
    const trimmed = searchQuery.trim().toLowerCase()
    if (!trimmed) return summaries
    return summaries.filter(
      (s) =>
        s.sessionTitle.toLowerCase().includes(trimmed) ||
        s.request.toLowerCase().includes(trimmed) ||
        s.completed.toLowerCase().includes(trimmed) ||
        s.learned.toLowerCase().includes(trimmed) ||
        s.nextSteps.toLowerCase().includes(trimmed)
    )
  }, [summaries, searchQuery])

  const toggleExpand = (id: number) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  const queueTotal = stats.queue.pendingCount + stats.queue.processingCount

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-canvas)] text-xs">
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Brain className="h-4 w-4 shrink-0 text-[var(--accent)]" />
          <span className="truncate font-semibold text-[var(--text-primary)]">
            工程记忆
          </span>
          {resolvedWorkspace && (
            <span className="hidden truncate rounded bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-muted)] sm:inline">
              {resolvedWorkspace.name}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => openCreateModal(activeTab === 'global' ? 'global' : 'project')}
            title="新增一条记忆"
            className="inline-flex h-6 items-center gap-1 rounded-md bg-[var(--accent)] px-2 text-[11px] font-medium text-[var(--accent-foreground)] transition-opacity hover:opacity-90"
          >
            <Plus className="h-3 w-3" />
            <span>新增</span>
          </button>
          <button
            type="button"
            onClick={() =>
              void fetchSnapshot({ workspaceId: resolvedWorkspaceId, cwd: resolvedCwd })
            }
            title="刷新记忆列表"
            aria-label="刷新记忆列表"
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => setSettingsOpen(true, 'plugin:pi-memory')}
            title="PI-Memory 设置"
            aria-label="PI-Memory 设置"
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
          >
            <Settings2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Scope Tabs + Search + Type Chips */}
      <div className="shrink-0 space-y-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/50 px-3 py-2">
        <div className="grid grid-cols-3 gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
          <button
            type="button"
            onClick={() => setActiveTab('project')}
            className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
              activeTab === 'project'
                ? 'bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-xs'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            工作区 ({stats.projectCount})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('global')}
            className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
              activeTab === 'global'
                ? 'bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-xs'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            全局 ({stats.globalCount})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('summaries')}
            className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
              activeTab === 'summaries'
                ? 'bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-xs'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            摘要 ({stats.summaryCount})
          </button>
        </div>

        {/* Search Input */}
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              activeTab === 'summaries'
                ? '筛选会话摘要...'
                : '搜索标题、事实、文件名（支持中英文）...'
            }
            className="h-7 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] pl-8 pr-7 text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
          />
          {searching ? (
            <Loader2 className="absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-[var(--accent)]" />
          ) : (
            searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="清除搜索"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )
          )}
        </div>

        {/* Type Filter Chips */}
        {activeTab !== 'summaries' && (
          <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
            {FILTER_TYPES.map((ft) => {
              const selected = typeFilter === ft.id
              return (
                <button
                  key={ft.id}
                  type="button"
                  onClick={() => setTypeFilter(ft.id)}
                  className={`shrink-0 rounded-md border px-2 py-0.5 text-[10.5px] font-medium transition-colors ${
                    selected
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {ft.label}
                </button>
              )
            })}
          </div>
        )}
      </div>

      {/* Main Content List */}
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
        {!loaded && loading ? (
          <div className="flex flex-col items-center justify-center py-12 text-[var(--text-muted)]">
            <Loader2 className="mb-2 h-5 w-5 animate-spin text-[var(--accent)]" />
            <span>正在加载工程记忆…</span>
          </div>
        ) : activeTab === 'summaries' ? (
          displayedSummaries.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 px-4 py-8 text-center">
              <div className="font-medium text-[var(--text-primary)]">暂无会话接续摘要</div>
              <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                当会话产出 ≥ 2 条工程记忆后，在空闲 10 分钟或上下文压缩时将自动生成跨会话接续摘要。
              </p>
            </div>
          ) : (
            displayedSummaries.map((s) => (
              <div
                key={s.id}
                className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/65 p-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-[var(--text-primary)]">
                      {s.sessionTitle || s.sessionId}
                    </div>
                    <div className="text-[10.5px] text-[var(--text-muted)]">
                      {formatShortDate(s.updatedAt)} · 关联 {s.observationCount} 条记忆
                    </div>
                  </div>
                  {confirmDeleteSummaryId === s.id ? (
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteSummaryId(null)}
                        className="rounded border border-[var(--border-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteSummaryId(null)
                          void deleteSummary(s.id, {
                            workspaceId: resolvedWorkspaceId,
                            cwd: resolvedCwd
                          })
                        }}
                        className="rounded bg-[var(--status-danger)] px-1.5 py-0.5 text-[10px] text-white"
                      >
                        删除
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteSummaryId(s.id)}
                      title="删除此摘要"
                      className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <div className="space-y-1 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                  {s.request && (
                    <div>
                      <span className="font-medium text-[var(--text-primary)]">目标：</span>
                      {s.request}
                    </div>
                  )}
                  {s.completed && (
                    <div>
                      <span className="font-medium text-[var(--text-primary)]">已完成：</span>
                      {s.completed}
                    </div>
                  )}
                  {s.learned && (
                    <div>
                      <span className="font-medium text-[var(--text-primary)]">收获：</span>
                      {s.learned}
                    </div>
                  )}
                  {s.nextSteps && (
                    <div className="rounded-md bg-[var(--bg-canvas)] px-2 py-1 text-[var(--text-primary)]">
                      <span className="font-medium text-[var(--accent)]">下一步：</span>
                      {s.nextSteps}
                    </div>
                  )}
                </div>
              </div>
            ))
          )
        ) : displayedObservations.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 px-4 py-8 text-center">
            <div className="font-medium text-[var(--text-primary)]">
              {searchQuery.trim()
                ? '没有匹配的记忆条目'
                : activeTab === 'global'
                  ? '暂无全局偏好记忆'
                  : '当前工作区暂无工程记忆'}
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-secondary)]">
              对话中自动提炼的关键决策与修复会沉淀于此，也可点击上方「+ 新增」或使用{' '}
              <code className="rounded bg-[var(--bg-canvas)] px-1 py-0.5 font-mono">
                /remember
              </code>{' '}
              手动记录。
            </p>
          </div>
        ) : (
          displayedObservations.map((obs) => {
            const typeMeta = OBSERVATION_TYPE_META[obs.type] ?? OBSERVATION_TYPE_META.discovery
            const isExpanded = Boolean(expandedIds[obs.id])
            const hasDetails = obs.facts.length > 0 || Boolean(obs.narrative)
            const firstFile = obs.filesModified[0] || obs.filesRead[0]
            const fileDisplay = firstFile
              ? firstFile.replace(/\\/g, '/').split('/').pop()
              : null

            return (
              <div
                key={obs.id}
                className={`rounded-xl border p-2.5 transition-colors ${
                  obs.pinned
                    ? 'border-[var(--accent-border)] bg-[var(--accent-soft)]/35'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]/65 hover:border-[var(--border-strong)]'
                }`}
              >
                {/* Top row: pin + type + title + #id */}
                <div className="flex items-start justify-between gap-1.5">
                  <div className="flex min-w-0 flex-1 items-start gap-1.5">
                    {obs.pinned && (
                      <Pin className="mt-0.5 h-3 w-3 shrink-0 text-[var(--accent)]" />
                    )}
                    <span
                      className={`mt-0.5 shrink-0 rounded border px-1.5 py-0 text-[10px] font-medium leading-4 ${typeMeta.badgeClass}`}
                    >
                      {typeMeta.label}
                    </span>
                    <span className="font-medium leading-snug text-[var(--text-primary)] break-words">
                      {obs.title}
                    </span>
                  </div>
                  <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
                    #{obs.id}
                  </span>
                </div>

                {/* Subtitle */}
                {obs.subtitle && (
                  <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                    {obs.subtitle}
                  </p>
                )}

                {/* Expandable facts & narrative */}
                {hasDetails && (
                  <div className="mt-1.5">
                    <button
                      type="button"
                      onClick={() => toggleExpand(obs.id)}
                      className="inline-flex items-center gap-1 text-[10.5px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                      {isExpanded ? (
                        <ChevronDown className="h-3 w-3" />
                      ) : (
                        <ChevronRight className="h-3 w-3" />
                      )}
                      <span>
                        {isExpanded
                          ? '收起详情'
                          : `展开 ${obs.facts.length} 条事实与背景`}
                      </span>
                    </button>

                    {isExpanded && (
                      <div className="mt-1.5 space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 p-2 text-[11px] leading-relaxed">
                        {obs.facts.length > 0 && (
                          <ul className="list-disc space-y-0.5 pl-4 text-[var(--text-primary)]">
                            {obs.facts.map((fact, idx) => (
                              <li key={idx}>{fact}</li>
                            ))}
                          </ul>
                        )}
                        {obs.narrative && (
                          <p className="whitespace-pre-wrap text-[var(--text-secondary)]">
                            {obs.narrative}
                          </p>
                        )}
                        {obs.filesModified.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1 pt-0.5">
                            <FileCode2 className="h-3 w-3 text-[var(--text-muted)]" />
                            {obs.filesModified.map((f) => (
                              <span
                                key={f}
                                className="rounded bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]"
                              >
                                {f}
                              </span>
                            ))}
                          </div>
                        )}
                        {obs.concepts.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {obs.concepts.map((c) => (
                              <span
                                key={c}
                                className="rounded-full border border-[var(--border-subtle)] px-1.5 py-0 text-[10px] text-[var(--text-muted)]"
                              >
                                #{c}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Bottom metadata + action buttons */}
                <div className="mt-2 flex items-center justify-between gap-2 text-[10.5px] text-[var(--text-muted)]">
                  <div className="flex min-w-0 items-center gap-1.5 truncate">
                    {fileDisplay && (
                      <>
                        <span className="truncate font-mono">{fileDisplay}</span>
                        <span>·</span>
                      </>
                    )}
                    <span>{formatShortDate(obs.updatedAt)}</span>
                    <span>·</span>
                    <span title="重要度">★{obs.importance}</span>
                  </div>

                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      onClick={() =>
                        void togglePin(obs.id, {
                          workspaceId: resolvedWorkspaceId,
                          cwd: resolvedCwd
                        })
                      }
                      title={obs.pinned ? '取消置顶' : '置顶（启动优先注入）'}
                      className={`rounded p-1 transition-colors ${
                        obs.pinned
                          ? 'text-[var(--accent)] hover:bg-[var(--bg-canvas)]'
                          : 'text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <Pin className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditModal(obs)}
                      title="编辑记忆"
                      className="rounded p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    {confirmDeleteId === obs.id ? (
                      <div className="flex items-center gap-1 pl-1">
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="rounded border border-[var(--border-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmDeleteId(null)
                            void deleteObservation(obs.id, {
                              workspaceId: resolvedWorkspaceId,
                              cwd: resolvedCwd
                            })
                          }}
                          className="rounded bg-[var(--status-danger)] px-1.5 py-0.5 text-[10px] text-white"
                        >
                          删
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(obs.id)}
                        title="删除记忆"
                        className="rounded p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)]"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )
          })
        )}
      </div>

      {/* Footer Status Bar */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-3 py-1.5 text-[10.5px] text-[var(--text-muted)]">
        <div className="flex items-center gap-1.5 truncate">
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
              stats.queue.state === 'processing'
                ? 'bg-[var(--accent)] animate-pulse-dot'
                : stats.queue.failedCount > 0
                  ? 'bg-amber-500'
                  : 'bg-emerald-500'
            }`}
          />
          <span>
            状态：{stats.queue.state === 'processing' ? '提炼中' : '空闲'}
          </span>
          <span>·</span>
          <span>队列 {queueTotal}</span>
          {stats.queue.failedCount > 0 && (
            <span className="text-amber-500">({stats.queue.failedCount} 失败)</span>
          )}
        </div>
        <span className="shrink-0 font-mono" title="下次新会话预计自动注入的 Token 预算">
          已注入 {formatTokenCount(stats.estimatedInjectedTokens)}/
          {formatTokenCount(stats.injectTokenBudget)}
        </span>
      </div>

      <ObservationEditorModal
        open={editorOpen}
        editing={editingObservation}
        defaultScope={editorDefaultScope}
        onClose={closeEditorModal}
      />
    </div>
  )
}
