import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertTriangle,
  Archive,
  Copy,
  Folder,
  FolderOpen,
  FolderPlus,
  Moon,
  MoreHorizontal,
  Pencil,
  Plus,
  Settings,
  Sun,
  Trash2,
  X
} from 'lucide-react'
import type { SessionDetail, Workspace } from '@/types/models'
import {
  hasAppUpdateBadge,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  useAppStore
} from '@/stores/app-store'
import { createPluginContext } from '@/plugins/context'
import { getMainViews, getSidebarTopSlots, isPluginEnabled } from '@/plugins/registry'
import { MainViewSwitcher } from '@/components/Layout/MainViewSwitcher'
import { ScheduledTasksSidebarEntry } from '@/components/ScheduledTasks/ScheduledTasksSidebarEntry'
import { closeFileContextMenu } from '@/components/common/FileContextMenu'
import { closeWorkspaceContextMenu } from '@/components/common/WorkspaceContextMenu'
import { getDesktopAPI } from '@/services/desktop-client'
import { FeishuIcon } from '@/plugins/pi-im/FeishuIcon'
import { usePiImStore } from '@/plugins/pi-im/pi-im-store'
import { formatCompactTime, resolveTheme } from '@/utils/format'

const DEFAULT_WIDTH = SIDEBAR_DEFAULT_WIDTH
const MIN_WIDTH = SIDEBAR_MIN_WIDTH
const MAX_WIDTH = SIDEBAR_MAX_WIDTH

export function Sidebar() {
  const {
    settings,
    updateState,
    workspaces,
    sessions,
    unreadSessions,
    activeSessionId,
    activeWorkspaceId,
    selectSession,
    createSession,
    deleteSession,
    archiveSession,
    archiveWorkspaceSessions,
    renameSession,
    removeWorkspace,
    reorderWorkspaces,
    setAddWorkspaceOpen,
    setTheme,
    setSettingsOpen,
    pushToast,
    sidebarWidth: width,
    setSidebarWidth: setWidth
  } = useAppStore()

  const [isResizing, setIsResizing] = useState(false)
  const [pendingDeleteWs, setPendingDeleteWs] = useState<Workspace | null>(null)
  const [deletingWs, setDeletingWs] = useState(false)
  const [sessionMenu, setSessionMenu] = useState<{
    sessionId: string
    x: number
    y: number
  } | null>(null)
  const [sessionMenuPos, setSessionMenuPos] = useState<{
    left: number
    top: number
  }>({ left: 0, top: 0 })
  const sessionMenuRef = useRef<HTMLDivElement>(null)
  const [workspaceMenu, setWorkspaceMenu] = useState<{
    workspaceId: string
    x: number
    y: number
  } | null>(null)
  const [workspaceMenuPos, setWorkspaceMenuPos] = useState<{
    left: number
    top: number
  }>({ left: 0, top: 0 })
  const workspaceMenuRef = useRef<HTMLDivElement>(null)
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const renameInputRef = useRef<HTMLInputElement>(null)
  const [dragState, setDragState] = useState<{
    workspaceId: string
    workspaceName: string
    clientX: number
    clientY: number
    dropIndex: number
  } | null>(null)
  const startXRef = useRef(0)
  const startWidthRef = useRef(DEFAULT_WIDTH)
  const wsItemRefs = useRef<Record<string, HTMLDivElement | null>>({})
  const suppressNextClickRef = useRef(false)
  const workspacesRef = useRef(workspaces)
  workspacesRef.current = workspaces

  const computeDropIndex = (clientY: number): number => {
    const list = workspacesRef.current
    for (let i = 0; i < list.length; i++) {
      const el = wsItemRefs.current[list[i].id]
      if (!el) continue
      const rect = el.getBoundingClientRect()
      if (clientY < rect.top + rect.height / 2) {
        return i
      }
    }
    return list.length
  }

  const handleWorkspaceMouseDown = (
    e: React.MouseEvent<HTMLButtonElement>,
    ws: Workspace,
    currentIdx: number
  ) => {
    if (e.button !== 0 || workspacesRef.current.length <= 1) return

    const originX = e.clientX
    const originY = e.clientY
    let lastX = originX
    let lastY = originY
    let dragging = false
    let activeDropIndex = currentIdx

    const activateDrag = () => {
      if (dragging) return
      dragging = true
      suppressNextClickRef.current = true
      activeDropIndex = computeDropIndex(lastY)
      document.body.style.cursor = 'grabbing'
      document.body.style.userSelect = 'none'
      setDragState({
        workspaceId: ws.id,
        workspaceName: ws.name,
        clientX: lastX,
        clientY: lastY,
        dropIndex: activeDropIndex
      })
    }

    const holdTimer = window.setTimeout(activateDrag, 180)

    const cleanup = () => {
      window.clearTimeout(holdTimer)
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
      window.removeEventListener('keydown', onKeyDown)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }

    const onMouseMove = (ev: MouseEvent) => {
      lastX = ev.clientX
      lastY = ev.clientY
      if (!dragging) {
        if (Math.abs(lastY - originY) > 6 || Math.abs(lastX - originX) > 6) {
          window.clearTimeout(holdTimer)
          activateDrag()
        }
        return
      }
      activeDropIndex = computeDropIndex(lastY)
      setDragState({
        workspaceId: ws.id,
        workspaceName: ws.name,
        clientX: lastX,
        clientY: lastY,
        dropIndex: activeDropIndex
      })
    }

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && dragging) {
        cleanup()
        setDragState(null)
        window.setTimeout(() => {
          suppressNextClickRef.current = false
        }, 0)
      }
    }

    const onMouseUp = () => {
      const wasDragging = dragging
      const finalDropIndex = activeDropIndex
      cleanup()
      setDragState(null)

      if (wasDragging) {
        const ids = workspacesRef.current.map((w) => w.id)
        const fromIdx = ids.indexOf(ws.id)
        if (
          fromIdx >= 0 &&
          finalDropIndex !== fromIdx &&
          finalDropIndex !== fromIdx + 1
        ) {
          const next = [...ids]
          const [moved] = next.splice(fromIdx, 1)
          const insertAt =
            finalDropIndex > fromIdx ? finalDropIndex - 1 : finalDropIndex
          next.splice(insertAt, 0, moved)
          void reorderWorkspaces(next)
        }
        window.setTimeout(() => {
          suppressNextClickRef.current = false
        }, 0)
      }
    }

    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
    window.addEventListener('keydown', onKeyDown)
  }

  useEffect(() => {
    if (!pendingDeleteWs) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !deletingWs) {
        setPendingDeleteWs(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [pendingDeleteWs, deletingWs])

  useLayoutEffect(() => {
    if (!sessionMenu || !sessionMenuRef.current) return
    const rect = sessionMenuRef.current.getBoundingClientRect()
    const margin = 8
    const maxLeft = Math.max(margin, window.innerWidth - rect.width - margin)
    const maxTop = Math.max(margin, window.innerHeight - rect.height - margin)
    setSessionMenuPos({
      left: Math.min(Math.max(margin, sessionMenu.x), maxLeft),
      top: Math.min(Math.max(margin, sessionMenu.y), maxTop)
    })
  }, [sessionMenu])

  useEffect(() => {
    if (!sessionMenu) return
    const onPointerDown = (e: MouseEvent) => {
      if (sessionMenuRef.current?.contains(e.target as Node)) return
      setSessionMenu(null)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSessionMenu(null)
    }
    const onDismiss = () => setSessionMenu(null)
    window.addEventListener('mousedown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', onDismiss)
    window.addEventListener('blur', onDismiss)
    window.addEventListener('scroll', onDismiss, true)
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', onDismiss)
      window.removeEventListener('blur', onDismiss)
      window.removeEventListener('scroll', onDismiss, true)
    }
  }, [sessionMenu])

  useLayoutEffect(() => {
    if (!workspaceMenu || !workspaceMenuRef.current) return
    const rect = workspaceMenuRef.current.getBoundingClientRect()
    const margin = 8
    const maxLeft = Math.max(margin, window.innerWidth - rect.width - margin)
    const maxTop = Math.max(margin, window.innerHeight - rect.height - margin)
    setWorkspaceMenuPos({
      left: Math.min(Math.max(margin, workspaceMenu.x), maxLeft),
      top: Math.min(Math.max(margin, workspaceMenu.y), maxTop)
    })
  }, [workspaceMenu])

  useEffect(() => {
    if (!workspaceMenu) return
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (workspaceMenuRef.current?.contains(target)) return
      const trigger = target?.closest('[data-workspace-menu-trigger]')
      if (
        trigger?.getAttribute('data-workspace-menu-trigger') ===
        workspaceMenu.workspaceId
      ) {
        return
      }
      setWorkspaceMenu(null)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setWorkspaceMenu(null)
    }
    const onDismiss = () => setWorkspaceMenu(null)
    window.addEventListener('mousedown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', onDismiss)
    window.addEventListener('blur', onDismiss)
    window.addEventListener('scroll', onDismiss, true)
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', onDismiss)
      window.removeEventListener('blur', onDismiss)
      window.removeEventListener('scroll', onDismiss, true)
    }
  }, [workspaceMenu])

  useEffect(() => {
    const onOtherContextMenuOpen = (e: Event) => {
      const source = (e as CustomEvent<{ source?: string }>).detail?.source
      if (source !== 'sidebar-session') setSessionMenu(null)
      if (source !== 'sidebar-workspace') setWorkspaceMenu(null)
    }
    window.addEventListener('pi:context-menu-open', onOtherContextMenuOpen)
    return () => {
      window.removeEventListener('pi:context-menu-open', onOtherContextMenuOpen)
    }
  }, [])

  useEffect(() => {
    if (!renamingSessionId) return
    const id = window.requestAnimationFrame(() => {
      renameInputRef.current?.focus()
      renameInputRef.current?.select()
    })
    return () => window.cancelAnimationFrame(id)
  }, [renamingSessionId])

  // Expand only the active project by default
  const [expandedWs, setExpandedWs] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {}
    if (activeWorkspaceId) initial[activeWorkspaceId] = true
    return initial
  })
  const [feishuExpanded, setFeishuExpanded] = useState(true)

  const piImEnabled = isPluginEnabled(
    'pi-im',
    settings.enabledPlugins,
    settings.deletedPlugins
  )
  const sidebarTopSlots = useMemo(
    () => getSidebarTopSlots(settings.enabledPlugins, settings.deletedPlugins),
    [settings.enabledPlugins, settings.deletedPlugins]
  )
  const piImSnapshot = usePiImStore((s) => s.snapshot)
  const createFeishuSession = usePiImStore((s) => s.createFeishuSession)

  useEffect(() => {
    const active = sessions[activeSessionId]
    if (active?.source === 'feishu') {
      setFeishuExpanded(true)
    } else if (activeWorkspaceId) {
      setExpandedWs((prev) =>
        prev[activeWorkspaceId] ? prev : { ...prev, [activeWorkspaceId]: true }
      )
    }
  }, [activeWorkspaceId, activeSessionId, sessions])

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
  }, [isResizing, setWidth])

  const { feishuSessions, sessionsByWorkspace, standaloneSessions } = useMemo(() => {
    const map: Record<string, SessionDetail[]> = {}
    const standalone: SessionDetail[] = []
    const feishu: SessionDetail[] = []

    for (const ws of workspaces) {
      map[ws.id] = []
    }
    for (const sess of Object.values(sessions)) {
      if (sess.archived) continue
      if (piImEnabled && sess.source === 'feishu') {
        feishu.push(sess)
      } else if (!sess.workspaceId || !map[sess.workspaceId]) {
        standalone.push(sess)
      } else {
        map[sess.workspaceId].push(sess)
      }
    }
    for (const key of Object.keys(map)) {
      map[key].sort((a, b) => b.updatedAt - a.updatedAt)
    }
    standalone.sort((a, b) => b.updatedAt - a.updatedAt)
    feishu.sort((a, b) => b.updatedAt - a.updatedAt)

    return {
      feishuSessions: feishu,
      sessionsByWorkspace: map,
      standaloneSessions: standalone
    }
  }, [workspaces, sessions, piImEnabled])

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

  const commitRename = (sessionId: string) => {
    const clean = renameDraft.trim()
    setRenamingSessionId(null)
    if (clean) {
      renameSession(sessionId, clean)
    }
  }

  const openWorkspaceMenu = (workspaceId: string, x: number, y: number) => {
    setSessionMenu(null)
    closeFileContextMenu()
    closeWorkspaceContextMenu()
    window.dispatchEvent(
      new CustomEvent('pi:context-menu-open', {
        detail: { source: 'sidebar-workspace' }
      })
    )
    setWorkspaceMenu({ workspaceId, x, y })
    setWorkspaceMenuPos({ left: x, top: y })
  }

  const handleOpenWorkspaceInExplorer = async (ws: Workspace) => {
    const api = getDesktopAPI()
    if (!api) {
      pushToast('当前为浏览器预览模式，请在桌面端打开资源管理器', 'info')
      return
    }
    try {
      await api.workspace.openInExplorer(ws.path)
    } catch (err) {
      pushToast(
        `打开资源管理器失败：${err instanceof Error ? err.message : String(err)}`,
        'error'
      )
    }
  }

  const renderSessionRow = (sess: SessionDetail, indented: boolean) => {
    const active = sess.id === activeSessionId
    const isRenaming = renamingSessionId === sess.id
    const isBusy =
      sess.status === 'streaming' ||
      sess.status === 'waiting_ui' ||
      sess.status === 'compacting'
    const hasUnread = Boolean(unreadSessions[sess.id]) && !active && !isBusy

    return (
      <div
        key={sess.id}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setWorkspaceMenu(null)
          closeFileContextMenu()
          closeWorkspaceContextMenu()
          window.dispatchEvent(
            new CustomEvent('pi:context-menu-open', {
              detail: { source: 'sidebar-session' }
            })
          )
          setSessionMenu({
            sessionId: sess.id,
            x: e.clientX,
            y: e.clientY
          })
          setSessionMenuPos({ left: e.clientX, top: e.clientY })
        }}
        className={`group relative flex items-center justify-between gap-2 rounded-lg py-1.5 transition-colors ${
          indented ? 'pl-3 pr-2' : 'px-2.5'
        } ${
          active
            ? 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-2xs'
            : 'border border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-surface)]/70 hover:text-[var(--text-primary)]'
        }`}
      >
        {isRenaming ? (
          <input
            ref={renameInputRef}
            type="text"
            value={renameDraft}
            onChange={(e) => setRenameDraft(e.target.value)}
            onBlur={() => commitRename(sess.id)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter') {
                e.preventDefault()
                commitRename(sess.id)
              } else if (e.key === 'Escape') {
                e.preventDefault()
                setRenamingSessionId(null)
              }
            }}
            onClick={(e) => e.stopPropagation()}
            aria-label="重命名会话"
            className="min-w-0 flex-1 rounded border border-[var(--accent)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[13px] font-normal text-[var(--text-primary)] focus:outline-none"
          />
        ) : (
          <>
            <button
              type="button"
              onClick={() => selectSession(sess.id)}
              className="flex min-w-0 flex-1 items-center gap-2 text-left"
            >
              {isBusy ? (
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full animate-pulse-dot ${
                    sess.status === 'waiting_ui'
                      ? 'bg-[var(--status-warning)]'
                      : 'bg-[var(--accent)]'
                  }`}
                />
              ) : hasUnread ? (
                <span
                  title="指令已完成"
                  aria-label="指令已完成"
                  className="h-2 w-2 shrink-0 rounded-full bg-[var(--unread-dot)]"
                />
              ) : null}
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
                  void archiveSession(sess.id)
                }}
                title="归档会话"
                aria-label="归档会话"
                className="absolute right-0 rounded p-0.5 text-[var(--text-muted)] opacity-0 transition-all hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)] group-hover:opacity-100"
              >
                <Archive className="h-3.5 w-3.5" />
              </button>
            </div>
          </>
        )}
      </div>
    )
  }

  return (
    <aside
      style={{ width: `${width}px` }}
      className="relative flex h-full shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] select-none"
    >
      {/* Primary Main View Switcher (only shown when a plugin registers mainViews, e.g. pi-bot) */}
      {(() => {
        const mainViews = getMainViews(
          settings.enabledPlugins,
          settings.deletedPlugins
        )
        if (mainViews.length === 0) return null
        return (
          <div className="shrink-0 px-3 pt-3 pb-1">
            <MainViewSwitcher views={mainViews} />
          </div>
        )
      })()}

      {/* Top Primary Action */}
      <div className="shrink-0 px-3 pt-2 pb-2">
        <button
          type="button"
          onClick={() => createSession(activeWorkspaceId || null)}
          className="flex w-full items-center gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 px-3 py-2 text-[13px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface)]"
        >
          <Plus className="h-4 w-4 text-[var(--text-secondary)]" />
          <span>新建会话</span>
        </button>
      </div>

      {/* Unified Scheduled Tasks Center entry (works even when pi-im is disabled) */}
      <ScheduledTasksSidebarEntry tab="workspace" />

      {/* Plugin Sidebar Top Slots (e.g. pi-im 工作 | 摸鱼 toggle) */}
      {sidebarTopSlots.map(({ pluginId, component: SlotComp }) => (
        <div key={pluginId} className="shrink-0">
          <SlotComp ctx={createPluginContext(pluginId)} />
        </div>
      ))}

      {/* Scrollable Feishu + Projects + Conversations */}
      <div className="flex-1 overflow-y-auto px-3 pb-3">
        {/* Independent Feishu Workspace Section */}
        {piImEnabled && (() => {
          const feishuConnected = piImSnapshot.connectionState === 'connected'
          const feishuBound = Boolean(
            piImSnapshot.config.appId && piImSnapshot.config.hasAppSecret
          )
          const feishuHasUnread =
            !feishuExpanded &&
            feishuSessions.some(
              (s) => Boolean(unreadSessions[s.id]) && s.id !== activeSessionId
            )

          return (
            <div className="mt-1 mb-3">
              <div className="group flex items-center justify-between gap-1 rounded-lg px-2 py-1.5 transition-colors hover:bg-[var(--bg-surface)]/70">
                <button
                  type="button"
                  onClick={() => setFeishuExpanded((v) => !v)}
                  title={
                    feishuBound
                      ? feishuConnected
                        ? '飞书工作区 · 长连接已就绪'
                        : `飞书工作区 · 状态：${piImSnapshot.connectionState}`
                      : '飞书工作区 · 点击右侧设置图标前往扫码绑定'
                  }
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                >
                  <FeishuIcon className="h-4 w-4 shrink-0" />
                  <span
                    className={`truncate text-[13px] ${
                      feishuExpanded
                        ? 'font-medium text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] group-hover:text-[var(--text-primary)]'
                    }`}
                  >
                    飞书
                  </span>
                  {feishuConnected && (
                    <span
                      title="飞书长连接在线"
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#00D6B9]"
                    />
                  )}
                  {feishuHasUnread && (
                    <span
                      title="飞书工作区有已完成的会话"
                      aria-label="飞书工作区有已完成的会话"
                      className="h-2 w-2 shrink-0 rounded-full bg-[var(--unread-dot)]"
                    />
                  )}
                </button>

                <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      setFeishuExpanded(true)
                      void createFeishuSession()
                    }}
                    title="新建飞书会话"
                    aria-label="新建飞书会话"
                    className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      setSettingsOpen(true, 'plugins')
                    }}
                    title="飞书绑定与插件设置"
                    aria-label="飞书绑定与插件设置"
                    className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
                  >
                    <Settings className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {feishuExpanded && (
                <div className="mt-0.5 space-y-0.5 pl-4">
                  {feishuSessions.length === 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        if (!feishuBound) {
                          setSettingsOpen(true, 'plugins')
                        } else {
                          void createFeishuSession()
                        }
                      }}
                      className="w-full rounded-lg px-3 py-1.5 text-left text-xs text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)]/70 hover:text-[var(--text-secondary)]"
                    >
                      {feishuBound ? '+ 新建飞书会话' : '点击扫码绑定飞书…'}
                    </button>
                  ) : (
                    feishuSessions.map((sess) => renderSessionRow(sess, true))
                  )}
                </div>
              )}
            </div>
          )
        })()}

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
            {workspaces.map((ws, idx) => {
              const isExpanded = Boolean(expandedWs[ws.id])
              const wsSessions = sessionsByWorkspace[ws.id] ?? []
              const wsHasUnread =
                !isExpanded &&
                wsSessions.some(
                  (s) =>
                    Boolean(unreadSessions[s.id]) && s.id !== activeSessionId
                )
              const draggedIdx = dragState
                ? workspaces.findIndex((w) => w.id === dragState.workspaceId)
                : -1
              const isDraggingThis = dragState?.workspaceId === ws.id
              const showDropLineBefore =
                dragState !== null &&
                dragState.dropIndex === idx &&
                dragState.dropIndex !== draggedIdx &&
                dragState.dropIndex !== draggedIdx + 1
              const showDropLineAfterLast =
                dragState !== null &&
                idx === workspaces.length - 1 &&
                dragState.dropIndex === workspaces.length &&
                dragState.dropIndex !== draggedIdx + 1

              const isMenuOpen = workspaceMenu?.workspaceId === ws.id

              return (
                <div
                  key={ws.id}
                  ref={(el) => {
                    wsItemRefs.current[ws.id] = el
                  }}
                  className={`relative transition-opacity ${
                    isDraggingThis ? 'opacity-40' : ''
                  }`}
                >
                  {showDropLineBefore && (
                    <div className="pointer-events-none relative my-0.5 flex items-center">
                      <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
                      <span className="h-0.5 flex-1 rounded-full bg-[var(--accent)]" />
                    </div>
                  )}
                  <div
                    onContextMenu={(e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      openWorkspaceMenu(ws.id, e.clientX, e.clientY)
                    }}
                    className={`group flex items-center justify-between gap-1 rounded-lg px-2 py-1.5 transition-colors ${
                      isMenuOpen
                        ? 'bg-[var(--bg-surface)]'
                        : 'hover:bg-[var(--bg-surface)]/70'
                    }`}
                  >
                    <button
                      type="button"
                      onMouseDown={(e) => handleWorkspaceMouseDown(e, ws, idx)}
                      onClick={() => {
                        if (suppressNextClickRef.current) return
                        setExpandedWs((prev) => ({
                          ...prev,
                          [ws.id]: !prev[ws.id]
                        }))
                      }}
                      title={
                        workspaces.length > 1
                          ? `${ws.path}\n右键打开操作菜单 · 长按左键可拖动调整顺序`
                          : `${ws.path}\n右键打开操作菜单`
                      }
                      className={`flex min-w-0 flex-1 items-center gap-2 text-left ${
                        dragState
                          ? 'cursor-grabbing'
                          : workspaces.length > 1
                            ? 'cursor-pointer active:cursor-grabbing'
                            : 'cursor-pointer'
                      }`}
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
                      {wsHasUnread && (
                        <span
                          title="此项目下有已完成的会话"
                          aria-label="此项目下有已完成的会话"
                          className="h-2 w-2 shrink-0 rounded-full bg-[var(--unread-dot)]"
                        />
                      )}
                    </button>

                    <div
                      className={`flex shrink-0 items-center gap-0.5 transition-opacity ${
                        isMenuOpen
                          ? 'opacity-100'
                          : 'opacity-0 group-hover:opacity-100'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          setExpandedWs((prev) => ({ ...prev, [ws.id]: true }))
                          createSession(ws.id)
                        }}
                        title={`在 ${ws.name} 新建会话`}
                        aria-label={`在 ${ws.name} 新建会话`}
                        className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        data-workspace-menu-trigger={ws.id}
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation()
                          if (workspaceMenu?.workspaceId === ws.id) {
                            setWorkspaceMenu(null)
                            return
                          }
                          const rect = e.currentTarget.getBoundingClientRect()
                          openWorkspaceMenu(ws.id, rect.left, rect.bottom + 6)
                        }}
                        title={`项目 ${ws.name} 更多操作`}
                        aria-label={`项目 ${ws.name} 更多操作`}
                        aria-haspopup="menu"
                        aria-expanded={isMenuOpen}
                        className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
                      >
                        <MoreHorizontal className="h-3.5 w-3.5" />
                      </button>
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

                  {showDropLineAfterLast && (
                    <div className="pointer-events-none relative my-0.5 flex items-center">
                      <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
                      <span className="h-0.5 flex-1 rounded-full bg-[var(--accent)]" />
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

      {/* Footer Controls: Settings (full remaining hit area) + Light/Dark Toggle */}
      {(() => {
        const hasUpdate = hasAppUpdateBadge(updateState)
        const settingsTooltip = hasUpdate
          ? updateState.latestVersion
            ? `发现新版本 v${updateState.latestVersion}，点击前往「设置 → 关于版本」更新`
            : '发现新版本，点击前往「设置 → 关于版本」更新'
          : '打开设置'
        return (
          <div
            onClick={() => setSettingsOpen(true, 'general')}
            className="flex cursor-pointer items-center gap-1 border-t border-[var(--border-subtle)] p-1.5"
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                setSettingsOpen(true, 'general')
              }}
              title={settingsTooltip}
              className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
            >
              <span className="relative inline-flex shrink-0">
                <Settings className="h-4 w-4 shrink-0" />
                {hasUpdate && (
                  <span
                    aria-label="发现新版本"
                    className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-red-500 ring-2 ring-[var(--bg-sidebar)]"
                  />
                )}
              </span>
              <span className="truncate">设置</span>
            </button>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                toggleTheme()
              }}
              title={resolvedTheme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
              aria-label={resolvedTheme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
            >
              {resolvedTheme === 'light' ? (
                <Sun className="h-4 w-4" />
              ) : (
                <Moon className="h-4 w-4" />
              )}
            </button>
          </div>
        )
      })()}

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

      {/* Session Right-Click Context Menu */}
      {sessionMenu &&
        sessions[sessionMenu.sessionId] &&
        createPortal(
          <div
            ref={sessionMenuRef}
            role="menu"
            aria-label="会话操作菜单"
            onContextMenu={(e) => e.preventDefault()}
            style={{
              left: `${sessionMenuPos.left}px`,
              top: `${sessionMenuPos.top}px`,
              boxShadow: 'var(--shadow-lg)'
            }}
            className="fixed z-[100] min-w-[168px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1.5 text-[13px] text-[var(--text-primary)] select-none animate-stream-fade"
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const target = sessions[sessionMenu.sessionId]
                setSessionMenu(null)
                if (!target) return
                setRenameDraft(target.title)
                setRenamingSessionId(target.id)
              }}
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-surface)]"
            >
              <Pencil className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
              <span>重命名会话</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={async () => {
                const sid = sessionMenu.sessionId
                setSessionMenu(null)
                try {
                  await navigator.clipboard.writeText(sid)
                  pushToast(`已复制会话 ID：${sid}`, 'success')
                } catch {
                  pushToast('复制会话 ID 失败', 'error')
                }
              }}
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-surface)]"
            >
              <Copy className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
              <span>复制会话ID</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const sid = sessionMenu.sessionId
                setSessionMenu(null)
                void deleteSession(sid)
              }}
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[var(--status-danger)] transition-colors hover:bg-[var(--status-danger-soft)]"
            >
              <Trash2 className="h-3.5 w-3.5 shrink-0" />
              <span>删除会话</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const sid = sessionMenu.sessionId
                setSessionMenu(null)
                void archiveSession(sid)
              }}
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-surface)]"
            >
              <Archive className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
              <span>归档会话</span>
            </button>
          </div>,
          document.body
        )}

      {/* Workspace Project Right-Click Context Menu */}
      {workspaceMenu &&
        (() => {
          const targetWs = workspaces.find((w) => w.id === workspaceMenu.workspaceId)
          if (!targetWs) return null
          const activeWsSessions = sessionsByWorkspace[targetWs.id] ?? []
          const canArchive = activeWsSessions.length > 0
          const canRemove = workspaces.length > 1

          return createPortal(
            <div
              ref={workspaceMenuRef}
              role="menu"
              aria-label="项目操作菜单"
              onContextMenu={(e) => e.preventDefault()}
              style={{
                left: `${workspaceMenuPos.left}px`,
                top: `${workspaceMenuPos.top}px`,
                boxShadow: 'var(--shadow-lg)'
              }}
              className="fixed z-[100] min-w-[192px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1.5 text-[13px] text-[var(--text-primary)] select-none animate-stream-fade"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setWorkspaceMenu(null)
                  void handleOpenWorkspaceInExplorer(targetWs)
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-surface)]"
              >
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                <span>在资源管理器打开</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!canArchive}
                title={canArchive ? `归档 ${targetWs.name} 下的全部聊天` : '该项目下暂无可归档的聊天'}
                onClick={() => {
                  const wsId = targetWs.id
                  const ids = activeWsSessions.map((s) => s.id)
                  setWorkspaceMenu(null)
                  void archiveWorkspaceSessions(wsId, ids)
                }}
                className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-surface)] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent"
              >
                <span className="flex items-center gap-2.5">
                  <Archive className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                  <span>归档所有聊天</span>
                </span>
                {canArchive && (
                  <span className="text-[11px] tabular-nums text-[var(--text-muted)]">
                    {activeWsSessions.length}
                  </span>
                )}
              </button>
              <div className="my-1 h-px bg-[var(--border-subtle)]" />
              <button
                type="button"
                role="menuitem"
                disabled={!canRemove}
                title={canRemove ? `移除项目 ${targetWs.name}` : '至少需要保留一个项目'}
                onClick={() => {
                  setWorkspaceMenu(null)
                  setPendingDeleteWs(targetWs)
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[var(--status-danger)] transition-colors hover:bg-[var(--status-danger-soft)] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent"
              >
                <Trash2 className="h-3.5 w-3.5 shrink-0" />
                <span>移除项目</span>
              </button>
            </div>,
            document.body
          )
        })()}

      {/* Floating Drag Ghost Pill */}
      {dragState &&
        createPortal(
          <div
            style={{
              left: `${dragState.clientX + 12}px`,
              top: `${dragState.clientY - 16}px`,
              boxShadow: 'var(--shadow-lg)'
            }}
            className="pointer-events-none fixed z-[110] inline-flex max-w-[220px] items-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)]/95 px-3 py-1.5 text-[13px] font-medium text-[var(--text-primary)] backdrop-blur-xs"
          >
            <Folder className="h-4 w-4 shrink-0 text-[var(--accent)]" />
            <span className="truncate">{dragState.workspaceName}</span>
          </div>,
          document.body
        )}

      {/* Delete Project Confirmation Dialog */}
      {pendingDeleteWs &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-project-title"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget && !deletingWs) {
                setPendingDeleteWs(null)
              }
            }}
          >
            <div
              className="w-full max-w-[440px] overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-6 animate-fade-in-up"
              style={{ boxShadow: 'var(--shadow-lg)' }}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--status-danger-soft)] text-[var(--status-danger)]">
                    <AlertTriangle className="h-5 w-5" />
                  </div>
                  <div>
                    <h2
                      id="delete-project-title"
                      className="text-base font-semibold tracking-tight text-[var(--text-primary)]"
                    >
                      确认移除项目
                    </h2>
                    <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                      该操作无法撤销，请确认后再继续
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={deletingWs}
                  onClick={() => setPendingDeleteWs(null)}
                  aria-label="关闭弹窗"
                  className="rounded-lg p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] disabled:opacity-40"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="mt-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/65 px-3.5 py-3">
                <div className="flex items-center gap-2 text-sm font-medium text-[var(--text-primary)]">
                  <Folder className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                  <span className="truncate">{pendingDeleteWs.name}</span>
                </div>
                <div className="mt-1 truncate font-mono text-[11px] text-[var(--text-muted)]">
                  {pendingDeleteWs.path}
                </div>
              </div>

              <p className="mt-3.5 text-[13px] leading-relaxed text-[var(--text-secondary)]">
                将从侧边栏移除该项目
                {(() => {
                  const totalCount = Object.values(sessions).filter(
                    (s) => s.workspaceId === pendingDeleteWs.id
                  ).length
                  return totalCount > 0
                    ? `及其关联的 ${totalCount} 个会话记录`
                    : ''
                })()}
                。本地磁盘上的项目目录和代码文件不会被删除。
              </p>

              <div className="mt-6 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  disabled={deletingWs}
                  onClick={() => setPendingDeleteWs(null)}
                  className="rounded-full px-4 py-2 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] disabled:opacity-40"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={deletingWs}
                  onClick={async () => {
                    const targetId = pendingDeleteWs.id
                    setDeletingWs(true)
                    try {
                      await removeWorkspace(targetId)
                      setPendingDeleteWs(null)
                    } finally {
                      setDeletingWs(false)
                    }
                  }}
                  className="rounded-full bg-[var(--status-danger)] px-5 py-2 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  {deletingWs ? '正在移除...' : '确认移除'}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </aside>
  )
}
