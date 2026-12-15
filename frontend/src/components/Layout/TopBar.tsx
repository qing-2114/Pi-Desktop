import { PanelLeft } from 'lucide-react'
import { useAppStore } from '@/stores/app-store'

export function TopBar() {
  const {
    workspaces,
    sessions,
    activeSessionId,
    sidebarOpen,
    toggleSidebar
  } = useAppStore()

  const session = sessions[activeSessionId]
  const workspace = workspaces.find((w) => w.id === session?.workspaceId)

  return (
    <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 select-none">
      {/* Left: Sidebar toggle + Breadcrumb */}
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          onClick={toggleSidebar}
          title={sidebarOpen ? '收起侧边栏' : '展开侧边栏'}
          aria-label={sidebarOpen ? '收起侧边栏' : '展开侧边栏'}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
        >
          <PanelLeft className="h-4 w-4" />
        </button>

        <div className="flex min-w-0 items-center gap-1.5 text-sm">
          {workspace && (
            <>
              <span className="hidden shrink-0 rounded-md bg-[var(--bg-surface)] px-2 py-0.5 text-xs font-medium text-[var(--text-secondary)] sm:inline-block">
                {workspace.name}
              </span>
              <span className="hidden text-[var(--text-muted)] sm:inline-block">/</span>
            </>
          )}
          <h1 className="truncate font-medium text-[var(--text-primary)]">
            {session?.title ?? '新会话'}
          </h1>
          {session && session.status !== 'idle' && (
            <span className="ml-1 inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)]">
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)] animate-pulse-dot" />
              {session.status === 'streaming'
                ? '生成中'
                : session.status === 'waiting_ui'
                  ? '待确认'
                  : session.status === 'compacting'
                    ? '压缩中'
                    : '异常'}
            </span>
          )}
        </div>
      </div>
    </header>
  )
}
