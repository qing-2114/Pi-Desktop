import { useEffect } from 'react'
import { useAppStore } from '@/stores/app-store'
import { bootstrapDesktopRuntime } from '@/services/session-runtime'
import { resolveTheme } from '@/utils/format'
import { Sidebar } from '@/components/Sidebar/Sidebar'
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
import { useRightPanelStore } from '@/stores/right-panel-store'

export function App() {
  const theme = useAppStore((s) => s.settings.theme)
  const fontSize = useAppStore((s) => s.settings.fontSize)
  const sidebarOpen = useAppStore((s) => s.sidebarOpen)
  const setSidebarOpen = useAppStore((s) => s.setSidebarOpen)

  // Bootstrap Electron Pi SDK runtime (no-op in pure browser mock preview)
  useEffect(() => {
    return bootstrapDesktopRuntime()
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

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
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
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Center Column: ChatView + Composer */}
          <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
            <ChatView />
            <Composer />
          </main>

          {/* Resizable Right Workbench Sidebar */}
          <RightSidebar />
        </div>
      </div>

      {/* Overlays: Extension UI Modal, Session Tree, Settings, Add Workspace, Context Menu, Toast Stack */}
      <ExtensionUIModal />
      <SessionTreeModal />
      <SettingsModal />
      <AddWorkspaceModal />
      <FileContextMenuHost />
      <ToastStack />
    </div>
  )
}
