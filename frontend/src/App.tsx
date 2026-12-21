import { useEffect, useMemo } from 'react'
import { useAppStore } from '@/stores/app-store'
import { bootstrapDesktopRuntime } from '@/services/session-runtime'
import { resolveTheme } from '@/utils/format'
import { Sidebar } from '@/components/Sidebar/Sidebar'
import { ScheduledTasksView } from '@/components/ScheduledTasks/ScheduledTasksView'
import { useScheduledTaskStore } from '@/stores/scheduled-task-store'
import { isElectronRuntime } from '@/services/desktop-client'
import { AddWorkspaceModal } from '@/components/Sidebar/AddWorkspaceModal'
import { TopBar } from '@/components/Layout/TopBar'
import { ChatView } from '@/components/ChatView/ChatView'
import { Composer } from '@/components/Composer/Composer'
import { RightSidebar } from '@/components/RightSidebar/RightSidebar'
import { ExtensionUIModal } from '@/components/ExtensionUI/ExtensionUIModal'
import { SessionTreeModal } from '@/components/SessionTree/SessionTreeModal'
import { ToastStack } from '@/components/ExtensionUI/ToastStack'
import { SettingsModal } from '@/components/Settings/SettingsModal'
import { FileContextMenuHost } from '@/components/common/FileContextMenu'
import { ImageLightboxHost } from '@/components/common/ImageLightbox'
import { WorkspaceContextMenuHost } from '@/components/common/WorkspaceContextMenu'
import { hasDraggableFiles } from '@/utils/clipboard'
import { useRightPanelStore } from '@/stores/right-panel-store'
import { useTaskbarBadgeSync } from '@/hooks/useTaskbarBadgeSync'
import { getMainViews, isPluginEnabled } from '@/plugins/registry'
import { createPluginContext } from '@/plugins/context'
import { useSubagentStore } from '@/plugins/pi-subagent/subagent-store'
import {
  SubagentPageHeader,
  SubagentSwitcherPill
} from '@/plugins/pi-subagent/SubagentTopRightWidget'

export function App() {
  const theme = useAppStore((s) => s.settings.theme)
  const fontSize = useAppStore((s) => s.settings.fontSize)
  const enabledPlugins = useAppStore((s) => s.settings.enabledPlugins)
  const deletedPlugins = useAppStore((s) => s.settings.deletedPlugins)
  const activeMainViewId = useAppStore((s) => s.activeMainViewId)
  const setActiveMainViewId = useAppStore((s) => s.setActiveMainViewId)
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  const scheduledTasksOpen = useAppStore((s) => s.scheduledTasksOpen)
  const sidebarOpen = useAppStore((s) => s.sidebarOpen)
  const setSidebarOpen = useAppStore((s) => s.setSidebarOpen)

  const mainViews = useMemo(
    () => getMainViews(enabledPlugins, deletedPlugins),
    [enabledPlugins, deletedPlugins]
  )
  const activeMainView = useMemo(() => {
    if (!activeMainViewId) return null
    return (
      mainViews.find((v) => `${v.pluginId}:${v.id}` === activeMainViewId) ?? null
    )
  }, [activeMainViewId, mainViews])

  useEffect(() => {
    if (activeMainViewId && !activeMainView) {
      setActiveMainViewId(null)
    }
  }, [activeMainViewId, activeMainView, setActiveMainViewId])

  const piSubagentEnabled = isPluginEnabled(
    'pi-subagent',
    enabledPlugins,
    deletedPlugins
  )
  const subagentRunsById = useSubagentStore((s) => s.runsById)
  const subagentSessionsById = useSubagentStore((s) => s.sessionsById)
  const viewedSubagentId = useSubagentStore((s) =>
    activeSessionId ? (s.viewingSubagentByParent[activeSessionId] ?? null) : null
  )
  const setSubagentModel = useSubagentStore((s) => s.setSubagentModel)
  const setSubagentThinking = useSubagentStore((s) => s.setSubagentThinking)

  const parentSubagentRuns = useMemo(() => {
    if (!piSubagentEnabled || !activeSessionId) return []
    return Object.values(subagentRunsById)
      .filter((r) => r.parentSessionId === activeSessionId)
      .sort((a, b) => {
        const aRunning = a.status === 'running' || a.status === 'pending' ? 0 : 1
        const bRunning = b.status === 'running' || b.status === 'pending' ? 0 : 1
        if (aRunning !== bRunning) return aRunning - bRunning
        return b.createdAt - a.createdAt
      })
  }, [piSubagentEnabled, activeSessionId, subagentRunsById])

  const runningSubagentCount = useMemo(
    () =>
      parentSubagentRuns.filter(
        (r) => r.status === 'running' || r.status === 'pending'
      ).length,
    [parentSubagentRuns]
  )

  const viewedSubagentRun =
    piSubagentEnabled && viewedSubagentId
      ? (subagentRunsById[viewedSubagentId] ?? null)
      : null
  const viewedSubagentSession =
    viewedSubagentRun ? (subagentSessionsById[viewedSubagentRun.id] ?? null) : null

  // Keep OS taskbar badge / browser tab title in sync with unread notifications
  useTaskbarBadgeSync()

  // Bootstrap Electron Pi SDK runtime (no-op in pure browser mock preview)
  useEffect(() => {
    return bootstrapDesktopRuntime()
  }, [])

  // Browser mock preview: load local scheduled tasks (Electron path hydrates from worker)
  useEffect(() => {
    if (!isElectronRuntime()) {
      void useScheduledTaskStore.getState().fetchTasks()
    }
  }, [])

  // Apply resolved theme & font size to document root
  useEffect(() => {
    const apply = () => {
      document.documentElement.setAttribute('data-theme', resolveTheme(theme))
    }
    apply()
    if (theme === 'system') {
      const mq = window.matchMedia('(prefers-color-scheme: dark)')
      mq.addEventListener('change', apply)
      return () => mq.removeEventListener('change', apply)
    }
    return undefined
  }, [theme])

  useEffect(() => {
    document.documentElement.setAttribute('data-font-size', fontSize)
  }, [fontSize])

  // Auto collapse sidebar on narrow initial viewport
  useEffect(() => {
    if (window.innerWidth < 768) {
      setSidebarOpen(false)
    }
  }, [setSidebarOpen])

  // Global shortcut: Ctrl/Cmd + Shift + B toggles Right Sidebar
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'b') {
        e.preventDefault()
        useRightPanelStore.getState().toggleOpen()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // Prevent Electron/Chromium from navigating away when dropping OS files outside a drop zone
  useEffect(() => {
    const onDragOver = (e: DragEvent) => {
      if (hasDraggableFiles(e.dataTransfer)) {
        e.preventDefault()
      }
    }
    const onDrop = (e: DragEvent) => {
      if (hasDraggableFiles(e.dataTransfer)) {
        e.preventDefault()
      }
    }
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [])

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {activeMainView ? (
        <div className="flex min-w-0 flex-1 overflow-hidden">
          <activeMainView.component
            ctx={createPluginContext(activeMainView.pluginId)}
          />
        </div>
      ) : (
        <>
          {/* Left Sidebar (inline on desktop, overlay drawer on mobile) */}
          {sidebarOpen && (
            <>
              <div
                className="fixed inset-0 z-30 bg-black/40 md:hidden"
                onClick={() => setSidebarOpen(false)}
              />
              <div className="fixed inset-y-0 left-0 z-40 md:static md:z-auto">
                <Sidebar />
              </div>
            </>
          )}

          {/* Right of Left Sidebar: TopBar spanning above [Center Chat | RightSidebar] */}
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            <TopBar />
            {scheduledTasksOpen ? (
              <ScheduledTasksView />
            ) : (
              <div className="flex min-h-0 flex-1 overflow-hidden">
                {/* Center Column: ChatView + Composer (or active Subagent Session Page) */}
                <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
                  {viewedSubagentRun && viewedSubagentSession ? (
                    <>
                      <SubagentPageHeader
                        parentSessionId={activeSessionId}
                        run={viewedSubagentRun}
                        allRuns={parentSubagentRuns}
                        runningCount={runningSubagentCount}
                      />
                      <ChatView sessionOverride={viewedSubagentSession} />
                      <Composer
                        sessionOverride={viewedSubagentSession}
                        placeholderOverride={`向 Subagent「${viewedSubagentRun.agentName}」发送消息，继续追问或插话...`}
                        onSelectModelOverride={(m) =>
                          setSubagentModel(viewedSubagentSession.id, m)
                        }
                        onSelectThinkingOverride={(lvl) =>
                          setSubagentThinking(viewedSubagentSession.id, lvl)
                        }
                      />
                    </>
                  ) : (
                    <>
                      {piSubagentEnabled && parentSubagentRuns.length > 0 && (
                        <SubagentSwitcherPill
                          parentSessionId={activeSessionId}
                          runs={parentSubagentRuns}
                          runningCount={runningSubagentCount}
                          activeSubagentId={null}
                          floating
                        />
                      )}
                      <ChatView />
                      <Composer />
                    </>
                  )}
                </main>

                {/* Resizable Right Workbench Sidebar */}
                <RightSidebar />
              </div>
            )}
          </div>
        </>
      )}

      {/* Overlays: Extension UI Modal, Session Tree, Settings, Add Workspace, Context Menu, Toast Stack */}
      <ExtensionUIModal />
      <SessionTreeModal />
      <SettingsModal />
      <AddWorkspaceModal />
      <FileContextMenuHost />
      <WorkspaceContextMenuHost />
      <ImageLightboxHost />
      <ToastStack />
    </div>
  )
}
