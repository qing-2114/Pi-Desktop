import { useEffect } from 'react'
import {
  Brain,
  Cpu,
  GitBranch,
  Globe,
  MessageSquare,
  PanelLeft,
  PanelRight,
  Puzzle,
  Terminal
} from 'lucide-react'
import { useAppStore } from '@/stores/app-store'
import { useRightPanelStore } from '@/stores/right-panel-store'
import { getRightPanels } from '@/plugins/registry'
import { isElectronRuntime } from '@/services/desktop-client'

export function TopBar() {
  const {
    workspaces,
    sessions,
    activeSessionId,
    activeWorkspaceId,
    sidebarOpen,
    settings,
    toggleSidebar
  } = useAppStore()
  const pluginRightPanels = getRightPanels(
    settings.enabledPlugins,
    settings.deletedPlugins
  )
  const {
    open: rightOpen,
    activeMode,
    gitStatus,
    toggleOpen: toggleRightOpen,
    openMode,
    refreshGitStatus
  } = useRightPanelStore()

  const session = sessions[activeSessionId]
  const workspace = workspaces.find(
    (w) => w.id === (session?.workspaceId || activeWorkspaceId)
  )
  const cwd = session?.cwd || workspace?.path
  const isElectron = isElectronRuntime()

  // Keep Git branch badge fresh in TopBar even when RightSidebar is closed
  useEffect(() => {
    if (cwd) {
      void refreshGitStatus(cwd)
    }
  }, [cwd, refreshGitStatus])

  const gitChangeCount = gitStatus?.isRepo ? gitStatus.changes.length : 0
  const runningBgCount = (session?.backgroundTasks ?? []).filter(
    (t) => t.status === 'running'
  ).length

  return (
    <header
      className={`app-drag-region flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 select-none ${
        isElectron ? 'pr-[144px]' : ''
      }`}
    >
      {/* Left: Sidebar toggle + Breadcrumb */}
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          onClick={toggleSidebar}
          title={sidebarOpen ? '收起侧边栏' : '展开侧边栏'}
          aria-label={sidebarOpen ? '收起侧边栏' : '展开侧边栏'}
          className="app-no-drag inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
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
          {runningBgCount > 0 && (
            <span
              title={`${runningBgCount} 个后台异步工具正在运行`}
              className="ml-1 inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)]"
            >
              <Cpu className="h-3 w-3 animate-pulse" />
              <span>后台 {runningBgCount}</span>
            </span>
          )}
        </div>
      </div>

      {/* Right: Git Branch Chip + Quick Harness Actions + Right Sidebar Toggle */}
      <div className="app-no-drag flex shrink-0 items-center gap-1">
        {gitStatus?.isRepo && (
          <button
            type="button"
            onClick={() => openMode('git')}
            title={`当前分支 ${gitStatus.branch}${gitChangeCount > 0 ? ` · ${gitChangeCount} 项未提交更改` : ''}（点击查看 Git Diff）`}
            className={`hidden h-7 items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-medium transition-colors sm:inline-flex ${
              rightOpen && activeMode === 'git'
                ? 'border-[var(--border-strong)] bg-[var(--bg-surface-hover)] text-[var(--text-primary)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
            }`}
          >
            <GitBranch className="h-3.5 w-3.5 shrink-0 text-sky-400" />
            <span className="max-w-[110px] truncate font-mono">
              {gitStatus.branch}
            </span>
            {gitChangeCount > 0 && (
              <span className="rounded-full bg-amber-500/18 px-1.5 font-mono text-[10px] font-semibold text-amber-500">
                {gitChangeCount}
              </span>
            )}
          </button>
        )}

        <button
          type="button"
          onClick={() =>
            rightOpen && activeMode === 'side-chat'
              ? toggleRightOpen()
              : openMode('side-chat')
          }
          title="侧边会话"
          aria-label="侧边会话"
          className={`inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
            rightOpen && activeMode === 'side-chat'
              ? 'bg-[var(--bg-surface-hover)] text-[var(--text-primary)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]'
          }`}
        >
          <MessageSquare className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={() =>
            rightOpen && activeMode === 'browser'
              ? toggleRightOpen()
              : openMode('browser')
          }
          title="内置浏览器"
          aria-label="内置浏览器"
          className={`inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
            rightOpen && activeMode === 'browser'
              ? 'bg-[var(--bg-surface-hover)] text-[var(--text-primary)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]'
          }`}
        >
          <Globe className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={() =>
            rightOpen && activeMode === 'terminal'
              ? toggleRightOpen()
              : openMode('terminal')
          }
          title="集成终端"
          aria-label="集成终端"
          className={`inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
            rightOpen && activeMode === 'terminal'
              ? 'bg-[var(--bg-surface-hover)] text-[var(--text-primary)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]'
          }`}
        >
          <Terminal className="h-4 w-4" />
        </button>

        {pluginRightPanels.map((panel) => {
          const Icon = panel.icon === 'brain' ? Brain : Puzzle
          const active = rightOpen && activeMode === panel.id
          return (
            <button
              key={panel.id}
              type="button"
              onClick={() => (active ? toggleRightOpen() : openMode(panel.id))}
              title={panel.title}
              aria-label={panel.title}
              className={`inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
                active
                  ? 'bg-[var(--bg-surface-hover)] text-[var(--accent)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Icon className="h-4 w-4" />
            </button>
          )
        })}

        <button
          type="button"
          onClick={toggleRightOpen}
          title={rightOpen ? '收起右侧工作台 (Ctrl+Shift+B)' : '展开右侧工作台 (Ctrl+Shift+B)'}
          aria-label={rightOpen ? '收起右侧工作台' : '展开右侧工作台'}
          className={`inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
            rightOpen
              ? 'bg-[var(--bg-surface-hover)] text-[var(--text-primary)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]'
          }`}
        >
          <PanelRight className="h-4 w-4" />
        </button>
      </div>
    </header>
  )
}
