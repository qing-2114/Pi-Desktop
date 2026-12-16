import { useEffect, useMemo, useState } from 'react'
import {
  Archive,
  ArchiveRestore,
  Check,
  CheckSquare,
  Folder,
  MessageSquare,
  Square,
  Trash2
} from 'lucide-react'
import { useAppStore } from '@/stores/app-store'
import { formatCompactTime } from '@/utils/format'

export function ArchivedSessionsPanel() {
  const {
    sessions,
    workspaces,
    unarchiveSession,
    deleteSession,
    deleteSessions,
    pushToast
  } = useAppStore()

  const [batchMode, setBatchMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [deletingBatch, setDeletingBatch] = useState(false)

  const workspaceNameMap = useMemo(() => {
    const map: Record<string, string> = {}
    for (const ws of workspaces) {
      map[ws.id] = ws.name
    }
    return map
  }, [workspaces])

  const archivedSessions = useMemo(() => {
    return Object.values(sessions)
      .filter((s) => Boolean(s.archived))
      .sort(
        (a, b) =>
          (b.archivedAt ?? b.updatedAt) - (a.archivedAt ?? a.updatedAt)
      )
  }, [sessions])

  // Keep selectedIds in sync with existing archived sessions
  useEffect(() => {
    const validSet = new Set(archivedSessions.map((s) => s.id))
    setSelectedIds((prev) => prev.filter((id) => validSet.has(id)))
    if (archivedSessions.length === 0 && batchMode) {
      setBatchMode(false)
    }
  }, [archivedSessions, batchMode])

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds])
  const allSelected =
    archivedSessions.length > 0 &&
    selectedIds.length === archivedSessions.length

  const toggleSelect = (sessionId: string) => {
    setSelectedIds((prev) =>
      prev.includes(sessionId)
        ? prev.filter((id) => id !== sessionId)
        : [...prev, sessionId]
    )
  }

  const handleToggleSelectAll = () => {
    if (allSelected) {
      setSelectedIds([])
    } else {
      setSelectedIds(archivedSessions.map((s) => s.id))
    }
  }

  const handleExitBatchMode = () => {
    setBatchMode(false)
    setSelectedIds([])
  }

  const handleBatchDelete = async () => {
    if (selectedIds.length === 0 || deletingBatch) return
    const count = selectedIds.length
    setDeletingBatch(true)
    try {
      await deleteSessions(selectedIds)
      setSelectedIds([])
      setBatchMode(false)
      pushToast(`已删除 ${count} 个已归档会话`, 'info')
    } finally {
      setDeletingBatch(false)
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Header Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-5 py-3.5">
        <div className="text-xs text-[var(--text-secondary)]">
          {batchMode ? (
            <span>
              已选{' '}
              <span className="font-semibold text-[var(--text-primary)]">
                {selectedIds.length}
              </span>{' '}
              / 共 {archivedSessions.length} 个已归档会话
            </span>
          ) : (
            <span>共 {archivedSessions.length} 个已归档会话</span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {!batchMode ? (
            archivedSessions.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setSelectedIds([])
                  setBatchMode(true)
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]"
              >
                <Trash2 className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                <span>批量删除</span>
              </button>
            )
          ) : (
            <>
              <button
                type="button"
                onClick={handleToggleSelectAll}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface)]"
              >
                {allSelected ? (
                  <CheckSquare className="h-3.5 w-3.5 text-[var(--accent)]" />
                ) : (
                  <Square className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                )}
                <span>{allSelected ? '取消全选' : '一键全选'}</span>
              </button>

              <button
                type="button"
                disabled={deletingBatch}
                onClick={handleExitBatchMode}
                className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] disabled:opacity-40"
              >
                取消
              </button>

              <button
                type="button"
                disabled={selectedIds.length === 0 || deletingBatch}
                onClick={() => void handleBatchDelete()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--status-danger)] px-3 py-1.5 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>
                  {deletingBatch
                    ? '删除中...'
                    : `删除所选 (${selectedIds.length})`}
                </span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Session List */}
      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        {archivedSessions.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--bg-surface)] text-[var(--text-muted)]">
              <Archive className="h-5 w-5" />
            </div>
            <div>
              <div className="text-xs font-medium text-[var(--text-primary)]">
                暂无已归档会话
              </div>
              <p className="mt-1 text-[11.5px] text-[var(--text-secondary)]">
                在左侧边栏点击归档图标或右键归档的会话会显示在这里
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            {archivedSessions.map((sess) => {
              const checked = selectedSet.has(sess.id)
              const wsLabel =
                sess.workspaceId && workspaceNameMap[sess.workspaceId]
                  ? workspaceNameMap[sess.workspaceId]
                  : '独立对话'

              return (
                <div
                  key={sess.id}
                  onClick={batchMode ? () => toggleSelect(sess.id) : undefined}
                  className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 transition-colors ${
                    batchMode ? 'cursor-pointer' : ''
                  } ${
                    batchMode && checked
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 hover:border-[var(--border-strong)]'
                  }`}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    {batchMode && (
                      <span
                        aria-hidden="true"
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${
                          checked
                            ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-foreground)]'
                            : 'border-[var(--border-strong)] bg-[var(--bg-canvas)]'
                        }`}
                      >
                        {checked && <Check className="h-3 w-3" />}
                      </span>
                    )}

                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                        {sess.title}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-[var(--text-muted)]">
                        <span className="inline-flex items-center gap-1">
                          {sess.workspaceId ? (
                            <Folder className="h-3 w-3" />
                          ) : (
                            <MessageSquare className="h-3 w-3" />
                          )}
                          <span>{wsLabel}</span>
                        </span>
                        <span>·</span>
                        <span>{sess.messageCount} 条消息</span>
                        <span>·</span>
                        <span className="tabular-nums">
                          归档于 {formatCompactTime(sess.archivedAt ?? sess.updatedAt)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {!batchMode && (
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void unarchiveSession(sess.id)}
                        title="取消归档"
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                      >
                        <ArchiveRestore className="h-3.5 w-3.5" />
                        <span>取消归档</span>
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await deleteSession(sess.id)
                          pushToast(`已删除会话「${sess.title}」`, 'info')
                        }}
                        title="永久删除会话"
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--status-danger)]/40 hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>删除</span>
                      </button>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
