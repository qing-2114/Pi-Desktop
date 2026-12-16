import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Brain,
  FileText,
  GitBranch,
  Globe,
  Maximize2,
  MessageSquare,
  Minimize2,
  PanelRightClose,
  Puzzle,
  Terminal
} from 'lucide-react'
import { useAppStore } from '@/stores/app-store'
import {
  RIGHT_PANEL_MIN_WIDTH,
  useRightPanelStore,
  type RightPanelMode
} from '@/stores/right-panel-store'
import { createPluginContext } from '@/plugins/context'
import { getRightPanels } from '@/plugins/registry'
import { FilePreviewWorkspace } from './FilePreviewWorkspace'
import { GitPanel } from './GitPanel'
import { SideSessionPanel } from './SideSessionPanel'
import { BrowserPanel } from './BrowserPanel'
import { TerminalPanel } from './TerminalPanel'

function getMaxRightWidth(): number {
  if (typeof window === 'undefined') return 1100
  return Math.max(
    480,
    Math.min(window.innerWidth - 200, Math.round(window.innerWidth * 0.86))
  )
}

function resolvePluginPanelIcon(icon: string): typeof FileText {
  switch (icon) {
    case 'brain':
      return Brain
    default:
      return Puzzle
  }
}

const BUILTIN_MODES = new Set(['files', 'git', 'side-chat', 'browser', 'terminal'])

export function RightSidebar() {
  const { workspaces, sessions, activeSessionId, activeWorkspaceId, settings } = useAppStore()
  const {
    open,
    width,
    isMaximized,
    activeMode,
    tabs,
    gitStatus,
    sideSessionsByParent,
    setOpen,
    setWidth,
    toggleMaximized,
    setActiveMode,
    refreshGitStatus
  } = useRightPanelStore()

  const activeSession = sessions[activeSessionId]
  const workspace = useMemo(
    () =>
      workspaces.find((w) => w.id === (activeSession?.workspaceId || activeWorkspaceId)),
    [workspaces, activeSession?.workspaceId, activeWorkspaceId]
  )
  const cwd = activeSession?.cwd || workspace?.path
  const sideSession = activeSessionId ? sideSessionsByParent[activeSessionId] : undefined

  const pluginRightPanels = useMemo(
    () => getRightPanels(settings.enabledPlugins, settings.deletedPlugins),
    [settings.enabledPlugins, settings.deletedPlugins]
  )

  // If the active mode is a plugin panel that was disabled/deleted, fall back to 'files'
  useEffect(() => {
    if (BUILTIN_MODES.has(activeMode)) return
    const stillExists = pluginRightPanels.some((p) => p.id === activeMode)
    if (!stillExists) {
      setActiveMode('files')
    }
  }, [activeMode, pluginRightPanels, setActiveMode])

  // Keep Browser & Terminal mounted once visited so shell/webpage state persists across tab switches
  const [browserMounted, setBrowserMounted] = useState(activeMode === 'browser')
  const [terminalMounted, setTerminalMounted] = useState(activeMode === 'terminal')
  const [isResizing, setIsResizing] = useState(false)
  const [liveWidth, setLiveWidth] = useState(width)
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1320
  )

  const startXRef = useRef(0)
  const startWidthRef = useRef(width)

  useEffect(() => {
    setLiveWidth(width)
  }, [width])

  useEffect(() => {
    if (activeMode === 'browser') setBrowserMounted(true)
    if (activeMode === 'terminal') setTerminalMounted(true)
  }, [activeMode])

  // Track window resize so wide right sidebar clamps gracefully
  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // Refresh Git status when workspace changes or when active session completes a turn
  const sessionStatus = activeSession?.status
  useEffect(() => {
    if (cwd) {
      void refreshGitStatus(cwd)
    }
  }, [cwd, sessionStatus, refreshGitStatus])

  // Horizontal drag resize handlers
  useEffect(() => {
    if (!isResizing) return
    const prevCursor = document.body.style.cursor
    const prevSelect = document.body.style.userSelect
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'

    const onMove = (e: MouseEvent) => {
      const delta = startXRef.current - e.clientX
      const maxW = getMaxRightWidth()
      const next = Math.min(maxW, Math.max(RIGHT_PANEL_MIN_WIDTH, startWidthRef.current + delta))
      setLiveWidth(next)
    }

    const onUp = (e: MouseEvent) => {
      const delta = startXRef.current - e.clientX
      const maxW = getMaxRightWidth()
      const finalWidth = Math.min(
        maxW,
        Math.max(RIGHT_PANEL_MIN_WIDTH, startWidthRef.current + delta)
      )
      setWidth(finalWidth)
      setIsResizing(false)
    }

    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      document.body.style.cursor = prevCursor
      document.body.style.userSelect = prevSelect
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [isResizing, setWidth])

  if (!open) return null

  const maxAllowed = Math.max(
    480,
    Math.min(viewportWidth - 200, Math.round(viewportWidth * 0.86))
  )
  const effectiveWidth = isMaximized
    ? Math.max(RIGHT_PANEL_MIN_WIDTH, Math.round(viewportWidth * 0.8))
    : Math.min(maxAllowed, Math.max(RIGHT_PANEL_MIN_WIDTH, liveWidth))

  const gitChangeCount = gitStatus?.isRepo ? gitStatus.changes.length : 0

  const modeItems: Array<{
    id: RightPanelMode
    label: string
    icon: typeof FileText
    badge?: string | number
    dot?: boolean
  }> = [
    {
      id: 'files',
      label: '文件',
      icon: FileText,
      badge: tabs.length > 0 ? tabs.length : undefined
    },
    {
      id: 'git',
      label: 'Git',
      icon: GitBranch,
      badge: gitChangeCount > 0 ? gitChangeCount : undefined
    },
    {
      id: 'side-chat',
      label: '侧边会话',
      icon: MessageSquare,
      dot: sideSession?.status === 'streaming'
    },
    {
      id: 'browser',
      label: '浏览器',
      icon: Globe
    },
    {
      id: 'terminal',
      label: '终端',
      icon: Terminal
    },
    ...pluginRightPanels.map((panel) => ({
      id: panel.id as RightPanelMode,
      label: panel.title,
      icon: resolvePluginPanelIcon(panel.icon)
    }))
  ]

  const activePluginPanel = pluginRightPanels.find((p) => p.id === activeMode)

  return (
    <>
      {/* Full-viewport pointer shield during resize so webview/iframe never traps drag */}
      {isResizing && (
        <div className="fixed inset-0 z-[90] cursor-col-resize select-none" />
      )}

      <section
        aria-label="右侧工作台边栏"
        style={{ width: `${effectiveWidth}px` }}
        className="relative flex h-full shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
      >
        {/* Left Horizontal Resize Handle */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="拖拽调整右侧边栏宽度"
          onMouseDown={(e) => {
            e.preventDefault()
            startXRef.current = e.clientX
            startWidthRef.current = effectiveWidth
            setIsResizing(true)
          }}
          onDoubleClick={() => toggleMaximized()}
          title="左右拖拽调整宽度（双击快速切换宽屏）"
          className="group absolute -left-[3px] top-0 bottom-0 z-30 w-[7px] cursor-col-resize"
        >
          <div
            className={`mx-auto h-full w-[2px] transition-colors ${
              isResizing
                ? 'bg-sky-500'
                : 'bg-transparent group-hover:bg-[var(--border-strong)]'
            }`}
          />
        </div>

        {/* Harness Mode Switcher Bar */}
        <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2 select-none">
          <div
            role="tablist"
            aria-label="右侧边栏功能切换"
            className="flex min-w-0 items-center gap-0.5 overflow-x-auto"
          >
            {modeItems.map((item) => {
              const Icon = item.icon
              const active = activeMode === item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveMode(item.id)}
                  className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium transition-colors ${
                    active
                      ? 'bg-[var(--bg-surface-hover)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span>{item.label}</span>
                  {item.badge !== undefined && (
                    <span className="rounded-full bg-[var(--bg-canvas)] px-1.5 py-0.2 font-mono text-[10px] text-[var(--text-secondary)]">
                      {item.badge}
                    </span>
                  )}
                  {item.dot && (
                    <span className="h-1.5 w-1.5 rounded-full bg-sky-400 animate-pulse-dot" />
                  )}
                </button>
              )
            })}
          </div>

          {/* Right Panel Window Controls (Expand/Maximize + Close, matching screenshot) */}
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={toggleMaximized}
              title={isMaximized ? '还原宽度' : '宽屏展开'}
              aria-label={isMaximized ? '还原宽度' : '宽屏展开'}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
            >
              {isMaximized ? (
                <Minimize2 className="h-3.5 w-3.5" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              title="收起右侧边栏 (Ctrl+Shift+B)"
              aria-label="收起右侧边栏"
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
            >
              <PanelRightClose className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Mode Content Area */}
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          {activeMode === 'files' && (
            <FilePreviewWorkspace
              workspaceName={workspace?.name}
              cwd={cwd}
            />
          )}

          {activeMode === 'git' && <GitPanel cwd={cwd} />}

          {activeMode === 'side-chat' && <SideSessionPanel />}

          {browserMounted && (
            <div
              className={
                activeMode === 'browser'
                  ? 'flex min-h-0 flex-1 flex-col overflow-hidden'
                  : 'hidden'
              }
            >
              <BrowserPanel />
            </div>
          )}

          {terminalMounted && (
            <div
              className={
                activeMode === 'terminal'
                  ? 'flex min-h-0 flex-1 flex-col overflow-hidden'
                  : 'hidden'
              }
            >
              <TerminalPanel cwd={cwd} />
            </div>
          )}

          {activePluginPanel && (() => {
            const PanelComponent = activePluginPanel.component
            return <PanelComponent ctx={createPluginContext(activePluginPanel.pluginId)} />
          })()}
        </div>
      </section>
    </>
  )
}
