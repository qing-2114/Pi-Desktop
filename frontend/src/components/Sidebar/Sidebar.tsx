import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Folder,
  FolderOpen,
  FolderPlus,
  Moon,
  Plus,
  Settings,
  Sun,
  Trash2
} from 'lucide-react'
import type { SessionDetail } from '@/types/models'
import { useAppStore } from '@/stores/app-store'
import { formatCompactTime, resolveTheme } from '@/utils/format'

const SIDEBAR_WIDTH_KEY = 'pi-desktop-sidebar-width-v1'
const DEFAULT_WIDTH = 268
const MIN_WIDTH = 210
const MAX_WIDTH = 440

function loadSidebarWidth(): number {
  try {
    const raw = localStorage.getItem(SIDEBAR_WIDTH_KEY)
    const parsed = raw ? Number(raw) : NaN
    if (!Number.isNaN(parsed)) {
      return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, parsed))
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_WIDTH
}

export function Sidebar() {
  const {
    settings,
    workspaces,
    sessions,
    activeSessionId,
    activeWorkspaceId,
    selectSession,
    createSession,
    deleteSession,
    removeWorkspace,
    setAddWorkspaceOpen,
    setTheme,
    setSettingsOpen
  } = useAppStore()

  const [width, setWidth] = useState<number>(loadSidebarWidth)
  const [isResizing, setIsResizing] = useState(false)
  const startXRef = useRef(0)
  const startWidthRef = useRef(DEFAULT_WIDTH)

  // Expand only the active project by default
  const [expandedWs, setExpandedWs] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {}
    if (activeWorkspaceId) initial[activeWorkspaceId] = true
    return initial
  })

  useEffect(() => {
    if (activeWorkspaceId) {
      setExpandedWs((prev) =>
        prev[activeWorkspaceId] ? prev : { ...prev, [activeWorkspaceId]: true }
      )
    }
  }, [activeWorkspaceId])

  useEffect(() => {
    if (!isResizing) return

    const onMouseMove = (e: MouseEvent) => {
      const next = Math.min(
        MAX_WIDTH,
        Math.max(MIN_WIDTH, startWidthRef.current + (e.clientX - startXRef.current))
      )
      setWidth(next)
    }

    const onMouseUp = () => {
      setIsResizing(false)
      document.body.style.userSelect = ''
      document.body.style.cursor = ''
    }

    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'col-resize'
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)

    return () => {
      document.body.style.userSelect = ''
      document.body.style.cursor = ''
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
    }
  }, [isResizing])

  useEffect(() => {
    if (isResizing) return
    try {
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(width))
    } catch {
      // ignore storage errors
    }
  }, [width, isResizing])

  const { sessionsByWorkspace, standaloneSessions } = useMemo(() => {
    const map: Record<string, SessionDetail[]> = {}
    const standalone: SessionDetail[] = []

    for (const ws of workspaces) {
      map[ws.id] = []
    }
    for (const sess of Object.values(sessions)) {
      if (!sess.workspaceId || !map[sess.workspaceId]) {
        standalone.push(sess)
      } else {
        map[sess.workspaceId].push(sess)
      }
    }
    for (const key of Object.keys(map)) {
      map[key].sort((a, b) => b.updatedAt - a.updatedAt)
    }
    standalone.sort((a, b) => b.updatedAt - a.updatedAt)

    return { sessionsByWorkspace: map, standaloneSessions: standalone }
  }, [workspaces, sessions])

  const resolvedTheme = resolveTheme(settings.theme)

  const toggleTheme = () => {
    setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')
  }

  const handleResizeStart = (e: React.MouseEvent) => {
    e.preventDefault()
    startXRef.current = e.clientX
    startWidthRef.current = width
    setIsResizing(true)
  }

  const renderSessionRow = (sess: SessionDetail, indented: boolean) => {
    const active = sess.id === activeSessionId
    const isBusy =
      sess.status === 'streaming' ||
      sess.status === 'waiting_ui' ||
      sess.status === 'compacting'

    return (
      <div
        key={sess.id}
        className={`group relative flex items-center justify-between gap-2 rounded-lg py-1.5 transition-colors ${
          indented ? 'pl-3 pr-2' : 'px-2.5'
        } ${
          active
            ? 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-2xs'
            : 'border border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-surface)]/70 hover:text-[var(--text-primary)]'
        }`}
      >
        <button
          type="button"
          onClick={() => selectSession(sess.id)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          {isBusy && (
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full animate-pulse-dot ${
                sess.status === 'waiting_ui'
                  ? 'bg-[var(--status-warning)]'
                  : 'bg-[var(--accent)]'
              }`}
            />
          )}
          <span className="truncate text-[13px] leading-snug">{sess.title}</span>
        </button>

        <div className="relative flex shrink-0 items-center">
          <span className="text-[11px] tabular-nums text-[var(--text-muted)] transition-opacity group-hover:opacity-0">
            {formatCompactTime(sess.updatedAt)}
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              deleteSession(sess.id)
            }}
            title="删除会话"
            aria-label="删除会话"
            className="absolute right-0 rounded p-0.5 text-[var(--text-muted)] opacity-0 transition-all hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] group-hover:opacity-100"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    )
  }

  return (
    <aside
      style={{ width: `${width}px` }}
      className="relative flex h-full shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] select-none"
    >
      {/* Top Primary Action */}
      <div className="shrink-0 px-3 pt-3 pb-2">
        <button
          type="button"
          onClick={() => createSession(activeWorkspaceId || null)}
          className="flex w-full items-center gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 px-3 py-2 text-[13px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface)]"
        >
          <Plus className="h-4 w-4 text-[var(--text-secondary)]" />
          <span>新建会话</span>
        </button>
      </div>

      {/* Scrollable Projects + Conversations */}
      <div className="flex-1 overflow-y-auto px-3 pb-3">
        {/* Projects Section */}
        <div className="mt-2">
          <div className="flex items-center justify-between px-1.5 py-1.5">
            <span className="text-xs font-medium text-[var(--text-muted)]">
              项目
            </span>
            <button
              type="button"
              onClick={() => setAddWorkspaceOpen(true)}
              title="添加项目目录"
              aria-label="添加项目目录"
              className="rounded-md p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
            >
              <FolderPlus className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="mt-0.5 space-y-0.5">
            {workspaces.map((ws) => {
              const isExpanded = Boolean(expandedWs[ws.id])
              const wsSessions = sessionsByWorkspace[ws.id] ?? []

              return (
                <div key={ws.id}>
                  <div className="group flex items-center justify-between gap-1 rounded-lg px-2 py-1.5 transition-colors hover:bg-[var(--bg-surface)]/70">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedWs((prev) => ({
                          ...prev,
                          [ws.id]: !prev[ws.id]
                        }))
                      }
                      title={ws.path}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      {isExpanded ? (
                        <FolderOpen className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                      ) : (
                        <Folder className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                      )}
                      <span
                        className={`truncate text-[13px] ${
                          isExpanded
                            ? 'font-medium text-[var(--text-primary)]'
                            : 'text-[var(--text-secondary)] group-hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {ws.name}
                      </span>
                    </button>

                    <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                      <button
                        type="button"
                        onClick={() => {
                          setExpandedWs((prev) => ({ ...prev, [ws.id]: true }))
                          createSession(ws.id)
                        }}
                        title={`在 ${ws.name} 新建会话`}
                        aria-label={`在 ${ws.name} 新建会话`}
                        className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                      {workspaces.length > 1 && (
                        <button
                          type="button"
                          onClick={() => removeWorkspace(ws.id)}
                          title={`移除项目 ${ws.name}`}
                          aria-label={`移除项目 ${ws.name}`}
                          className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="mt-0.5 mb-1.5 space-y-0.5 pl-4">
                      {wsSessions.length === 0 ? (
                        <button
                          type="button"
                          onClick={() => createSession(ws.id)}
                          className="w-full rounded-lg px-3 py-1.5 text-left text-xs text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)]/70 hover:text-[var(--text-secondary)]"
                        >
                          + 新建会话
                        </button>
                      ) : (
                        wsSessions.map((sess) => renderSessionRow(sess, true))
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>

        {/* Conversations Section */}
        <div className="mt-5">
          <div className="flex items-center justify-between px-1.5 py-1.5">
            <span className="text-xs font-medium text-[var(--text-muted)]">
              对话
            </span>
            <button
              type="button"
              onClick={() => createSession(null)}
              title="新建独立对话"
              aria-label="新建独立对话"
              className="rounded-md p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="mt-0.5 space-y-0.5">
            {standaloneSessions.length === 0 ? (
              <div className="px-2.5 py-2 text-xs text-[var(--text-muted)]">
                暂无独立对话
              </div>
            ) : (
              standaloneSessions.map((sess) => renderSessionRow(sess, false))
            )}
          </div>
        </div>
      </div>

      {/* Footer Controls: Settings + Light/Dark Toggle */}
      <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-3 py-2">
        <button
          type="button"
          onClick={() => setSettingsOpen(true, 'general')}
          className="inline-flex items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
        >
          <Settings className="h-4 w-4" />
          <span>设置</span>
        </button>

        <button
          type="button"
          onClick={toggleTheme}
          title={resolvedTheme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
          aria-label={resolvedTheme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
        >
          {resolvedTheme === 'light' ? (
            <Sun className="h-4 w-4" />
          ) : (
            <Moon className="h-4 w-4" />
          )}
        </button>
      </div>

      {/* Horizontal Resize Handle */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="拖拽调整侧边栏宽度"
        title="拖拽调整宽度，双击恢复默认"
        onMouseDown={handleResizeStart}
        onDoubleClick={() => setWidth(DEFAULT_WIDTH)}
        className={`absolute inset-y-0 -right-1 z-20 w-2 cursor-col-resize transition-colors ${
          isResizing
            ? 'bg-[var(--accent)]/35'
            : 'bg-transparent hover:bg-[var(--border-strong)]/60'
        }`}
      />
    </aside>
  )
}
