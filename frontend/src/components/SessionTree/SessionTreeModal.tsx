import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Bot,
  GitBranch,
  Layers,
  Loader2,
  Search,
  Sparkles,
  Tag,
  User,
  X
} from 'lucide-react'
import type { SessionTreeNodeItem, SessionTreeSnapshot } from '@shared/protocol'
import { useAppStore } from '@/stores/app-store'
import { getDesktopAPI } from '@/services/desktop-client'

interface FlatTreeRow {
  node: SessionTreeNodeItem
  depth: number
  isBranchPoint: boolean
}

function flattenTree(
  roots: SessionTreeNodeItem[],
  depth = 0,
  out: FlatTreeRow[] = []
): FlatTreeRow[] {
  for (const node of roots) {
    out.push({
      node,
      depth,
      isBranchPoint: node.children.length > 1
    })
    if (node.children.length > 0) {
      flattenTree(node.children, depth + 1, out)
    }
  }
  return out
}

function formatShortTime(ts: string): string {
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ''
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

export function SessionTreeModal() {
  const open = useAppStore((s) => s.sessionTreeModalOpen)
  const setOpen = useAppStore((s) => s.setSessionTreeModalOpen)
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  const session = useAppStore((s) => s.sessions[s.activeSessionId])
  const upsertAndSelectSession = useAppStore((s) => s.upsertAndSelectSession)
  const setComposerDraft = useAppStore((s) => s.setComposerDraft)
  const pushToast = useAppStore((s) => s.pushToast)

  const [snapshot, setSnapshot] = useState<SessionTreeSnapshot | null>(null)
  const [loading, setLoading] = useState(false)
  const [navigating, setNavigating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [summarize, setSummarize] = useState(false)
  const [customInstructions, setCustomInstructions] = useState('')
  const [editingLabelId, setEditingLabelId] = useState<string | null>(null)
  const [labelDraft, setLabelDraft] = useState('')

  const loadTree = useCallback(async () => {
    if (!activeSessionId) return
    const api = getDesktopAPI()
    if (!api) {
      // Browser preview fallback: render a flat view of current messages
      const fakeRoots: SessionTreeNodeItem[] = []
      let parent: SessionTreeNodeItem | null = null
      const msgs = session?.messages ?? []
      msgs.forEach((m, idx) => {
        const preview =
          m.role === 'user'
            ? m.content.slice(0, 140)
            : m.role === 'system'
              ? m.content.slice(0, 140)
              : m.blocks
                  .filter((b) => b.type === 'text')
                  .map((b) => b.content)
                  .join(' ')
                  .slice(0, 140) || '(助手回复)'
        const item: SessionTreeNodeItem = {
          id: m.id,
          parentId: parent?.id ?? null,
          type: 'message',
          role: m.role,
          preview,
          timestamp: new Date(m.createdAt).toISOString(),
          isActiveLeaf: idx === msgs.length - 1,
          isOnActiveBranch: true,
          children: []
        }
        if (parent) {
          parent.children.push(item)
        } else {
          fakeRoots.push(item)
        }
        parent = item
      })
      setSnapshot({
        sessionId: activeSessionId,
        leafId: msgs[msgs.length - 1]?.id ?? null,
        roots: fakeRoots
      })
      setSelectedId(msgs[msgs.length - 1]?.id ?? null)
      return
    }

    setLoading(true)
    setError(null)
    try {
      const data = await api.session.getTree(activeSessionId)
      setSnapshot(data)
      setSelectedId((prev) => prev ?? data.leafId ?? data.roots[0]?.id ?? null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [activeSessionId, session?.messages])

  useEffect(() => {
    if (!open) {
      setQuery('')
      setSummarize(false)
      setCustomInstructions('')
      setEditingLabelId(null)
      setSelectedId(null)
      return
    }
    void loadTree()
  }, [open, loadTree])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, setOpen])

  const allRows = useMemo(() => {
    if (!snapshot) return []
    return flattenTree(snapshot.roots)
  }, [snapshot])

  const filteredRows = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return allRows
    return allRows.filter(
      (r) =>
        r.node.preview.toLowerCase().includes(q) ||
        (r.node.label && r.node.label.toLowerCase().includes(q)) ||
        (r.node.role && r.node.role.toLowerCase().includes(q))
    )
  }, [allRows, query])

  const selectedRow = useMemo(
    () => allRows.find((r) => r.node.id === selectedId) ?? null,
    [allRows, selectedId]
  )

  if (!open) return null

  const handleNavigate = async () => {
    if (!selectedId || !activeSessionId) return
    const api = getDesktopAPI()
    if (!api) {
      pushToast('会话树分支切换需在桌面客户端（Electron）中使用', 'info')
      return
    }
    setNavigating(true)
    try {
      const res = await api.session.navigateTree({
        sessionId: activeSessionId,
        targetId: selectedId,
        summarize,
        customInstructions: summarize ? customInstructions.trim() || undefined : undefined
      })
      if (res.cancelled || res.aborted) {
        pushToast('已取消分支切换', 'info')
        return
      }
      upsertAndSelectSession(res.session, false)
      if (res.editorText) {
        setComposerDraft(res.editorText)
      }
      pushToast(
        res.editorText
          ? '已定位到所选分支，原用户输入已放回输入框供修改重发'
          : '已切换到所选会话分支节点',
        'success'
      )
      setOpen(false)
    } catch (err) {
      pushToast(
        `切换分支失败：${err instanceof Error ? err.message : String(err)}`,
        'error'
      )
    } finally {
      setNavigating(false)
    }
  }

  const handleSaveLabel = async (entryId: string) => {
    const api = getDesktopAPI()
    if (!api || !activeSessionId) {
      setEditingLabelId(null)
      return
    }
    try {
      await api.session.setEntryLabel(activeSessionId, entryId, labelDraft)
      setEditingLabelId(null)
      await loadTree()
      pushToast(labelDraft.trim() ? '已更新节点标签' : '已清除节点标签', 'success')
    } catch (err) {
      pushToast(
        `更新标签失败：${err instanceof Error ? err.message : String(err)}`,
        'error'
      )
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="会话分支树"
      onClick={(e) => {
        if (e.target === e.currentTarget && !navigating) setOpen(false)
      }}
    >
      <div
        className="flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] animate-fade-in-up"
        style={{ boxShadow: 'var(--shadow-lg)' }}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
              <GitBranch className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                会话分支树 · /tree
              </h2>
              <p className="text-[11px] text-[var(--text-muted)]">
                选择任意历史节点切换分支；选择用户消息会回到其前驱并将消息填入输入框以便改写重发
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => !navigating && setOpen(false)}
            aria-label="关闭"
            className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Search bar */}
        <div className="border-b border-[var(--border-subtle)] px-5 py-2.5">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索节点内容或书签标签..."
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-1.5 pl-8 pr-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
        </div>

        {/* Tree list */}
        <div className="min-h-[200px] flex-1 overflow-y-auto px-4 py-3">
          {loading ? (
            <div className="flex h-40 items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>正在加载会话分支树...</span>
            </div>
          ) : error ? (
            <div className="rounded-xl border border-[var(--status-danger-soft)] bg-[var(--status-danger-soft)]/50 p-4 text-xs text-[var(--status-danger)]">
              加载失败：{error}
            </div>
          ) : filteredRows.length === 0 ? (
            <div className="flex h-40 flex-col items-center justify-center gap-1 text-xs text-[var(--text-muted)]">
              <span>{allRows.length === 0 ? '当前会话暂无历史节点' : '没有匹配的节点'}</span>
            </div>
          ) : (
            <div className="space-y-1">
              {filteredRows.map(({ node, depth, isBranchPoint }) => {
                const isSelected = node.id === selectedId
                const indentPx = Math.min(depth, 8) * 18
                const isEditingThis = editingLabelId === node.id

                return (
                  <div
                    key={node.id}
                    style={{ marginLeft: `${indentPx}px` }}
                    onClick={() => setSelectedId(node.id)}
                    className={`group flex cursor-pointer items-start justify-between gap-2 rounded-xl border px-3 py-2 transition-colors ${
                      isSelected
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : node.isOnActiveBranch
                          ? 'border-[var(--border-subtle)] bg-[var(--bg-surface)]/65 hover:border-[var(--border-strong)]'
                          : 'border-transparent bg-transparent hover:border-[var(--border-subtle)] hover:bg-[var(--bg-surface)]/40'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {node.role === 'user' ? (
                          <span className="inline-flex items-center gap-1 rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-primary)]">
                            <User className="h-2.5 w-2.5 text-[var(--accent)]" />
                            用户
                          </span>
                        ) : node.role === 'assistant' ? (
                          <span className="inline-flex items-center gap-1 rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-secondary)]">
                            <Bot className="h-2.5 w-2.5 text-[var(--accent)]" />
                            助手
                          </span>
                        ) : node.role === 'compaction' || node.role === 'branch_summary' ? (
                          <span className="inline-flex items-center gap-1 rounded bg-[var(--status-warning-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--status-warning)]">
                            <Layers className="h-2.5 w-2.5" />
                            {node.role === 'compaction' ? '压缩' : '分支摘要'}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
                            <Sparkles className="h-2.5 w-2.5" />
                            {node.role ?? node.type}
                          </span>
                        )}

                        {node.isActiveLeaf && (
                          <span className="rounded-full bg-[var(--accent)] px-1.5 py-0.5 text-[9.5px] font-semibold text-[var(--accent-foreground)]">
                            当前位置
                          </span>
                        )}
                        {!node.isActiveLeaf && node.isOnActiveBranch && (
                          <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]/60" title="当前主路径" />
                        )}
                        {isBranchPoint && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[9.5px] text-[var(--text-muted)]">
                            <GitBranch className="h-2.5 w-2.5" />
                            {node.children.length} 分支
                          </span>
                        )}
                        {node.label && !isEditingThis && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--accent)]">
                            <Tag className="h-2.5 w-2.5" />
                            {node.label}
                          </span>
                        )}
                        <span className="ml-auto font-mono text-[10px] text-[var(--text-muted)]">
                          {formatShortTime(node.timestamp)}
                        </span>
                      </div>

                      <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-[var(--text-primary)]">
                        {node.preview}
                      </p>

                      {isEditingThis && (
                        <form
                          className="mt-2 flex items-center gap-1.5"
                          onClick={(e) => e.stopPropagation()}
                          onSubmit={(e) => {
                            e.preventDefault()
                            void handleSaveLabel(node.id)
                          }}
                        >
                          <input
                            type="text"
                            value={labelDraft}
                            onChange={(e) => setLabelDraft(e.target.value)}
                            placeholder="输入标签名（留空清除）"
                            autoFocus
                            className="flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                          />
                          <button
                            type="submit"
                            className="rounded-md bg-[var(--accent)] px-2 py-1 text-[11px] font-medium text-[var(--accent-foreground)]"
                          >
                            保存
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingLabelId(null)}
                            className="rounded-md border border-[var(--border-subtle)] px-2 py-1 text-[11px] text-[var(--text-secondary)]"
                          >
                            取消
                          </button>
                        </form>
                      )}
                    </div>

                    {!isEditingThis && getDesktopAPI() && (
                      <button
                        type="button"
                        title="设置/编辑书签标签"
                        onClick={(e) => {
                          e.stopPropagation()
                          setEditingLabelId(node.id)
                          setLabelDraft(node.label ?? '')
                        }}
                        className="shrink-0 rounded-md p-1 text-[var(--text-muted)] opacity-0 transition-opacity hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)] group-hover:opacity-100"
                      >
                        <Tag className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Summary Option + Footer */}
        <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 px-5 py-3">
          <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text-secondary)]">
            <input
              type="checkbox"
              checked={summarize}
              onChange={(e) => setSummarize(e.target.checked)}
              className="h-3.5 w-3.5 rounded accent-[var(--accent)]"
            />
            <span>切换分支时为当前放弃的路径生成上下文摘要（Summarize）</span>
          </label>
          {summarize && (
            <input
              type="text"
              value={customInstructions}
              onChange={(e) => setCustomInstructions(e.target.value)}
              placeholder="可选：自定义分支摘要提示词（如：重点保留已修改的文件清单和关键结论）"
              className="mt-2 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
          )}

          <div className="mt-3 flex items-center justify-between gap-2">
            <span className="truncate text-[11px] text-[var(--text-muted)]">
              {selectedRow
                ? `已选中节点 ${selectedRow.node.id.slice(0, 8)} · ${selectedRow.node.role ?? selectedRow.node.type}`
                : '请选择要跳转的节点'}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={navigating}
                onClick={() => setOpen(false)}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface)] disabled:opacity-50"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!selectedId || navigating || loading}
                onClick={() => void handleNavigate()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-foreground)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-40"
              >
                {navigating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{navigating ? '切换中...' : '切换到此节点'}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
