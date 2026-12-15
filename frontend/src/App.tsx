import { useEffect } from 'react'
import { useAppStore } from '@/stores/app-store'
import { resolveTheme } from '@/utils/format'
import { Sidebar } from '@/components/Sidebar/Sidebar'
import { AddWorkspaceModal } from '@/components/Sidebar/AddWorkspaceModal'
import { TopBar } from '@/components/Layout/TopBar'
import { ChatView } from '@/components/ChatView/ChatView'
import { Composer } from '@/components/Composer/Composer'
import { ExtensionUIModal } from '@/components/ExtensionUI/ExtensionUIModal'
import { ToastStack } from '@/components/ExtensionUI/ToastStack'
import { SettingsModal } from '@/components/Settings/SettingsModal'

export function App() {
  const theme = useAppStore((s) => s.settings.theme)
  const fontSize = useAppStore((s) => s.settings.fontSize)
  const sidebarOpen = useAppStore((s) => s.sidebarOpen)
  const setSidebarOpen = useAppStore((s) => s.setSidebarOpen)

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

      {/* Center Column: TopBar + ChatView + Composer */}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <TopBar />
        <ChatView />
        <Composer />
      </main>

      {/* Overlays: Extension UI Modal, Settings, Add Workspace, Toast Stack */}
      <ExtensionUIModal />
      <SettingsModal />
      <AddWorkspaceModal />
      <ToastStack />
    </div>
  )
}
