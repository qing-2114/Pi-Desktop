import { Code2 } from 'lucide-react'
import type { PluginMainViewDefinition } from '@/types/plugin'
import { useAppStore } from '@/stores/app-store'

function TopRightRedDot({ count }: { count: number }) {
  if (count <= 0) return null
  return (
    <span
      aria-label={`${count} 条未读通知`}
      className="pointer-events-none absolute -top-1 -right-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-semibold leading-none text-white ring-2 ring-[var(--bg-surface)] tabular-nums shadow-xs"
    >
      {count > 99 ? '99+' : count}
    </span>
  )
}

function MainViewTabButton({
  view,
  active,
  onSelect,
  compact
}: {
  view: PluginMainViewDefinition & { pluginId: string }
  active: boolean
  onSelect: () => void
  compact?: boolean
}) {
  const Icon = view.icon
  const badgeCount = view.useBadgeCount ? view.useBadgeCount() : 0

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={active}
      className={`app-no-drag relative flex items-center justify-center gap-1.5 rounded-lg font-medium transition-all ${
        compact ? 'px-2.5 py-1 text-xs' : 'flex-1 py-1.5 text-xs'
      } ${
        active
          ? 'bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-xs'
          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
      }`}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate">{view.label}</span>
      <TopRightRedDot count={badgeCount} />
    </button>
  )
}

export function MainViewSwitcher({
  views,
  compact = false
}: {
  views: Array<PluginMainViewDefinition & { pluginId: string }>
  compact?: boolean
}) {
  const activeMainViewId = useAppStore((s) => s.activeMainViewId)
  const setActiveMainViewId = useAppStore((s) => s.setActiveMainViewId)
  const unreadSessions = useAppStore((s) => s.unreadSessions)
  const sessions = useAppStore((s) => s.sessions)

  if (views.length === 0) return null

  const isWorkbench = activeMainViewId === null

  // Count unread coding workbench sessions + any session awaiting UI confirmation
  const workbenchBadgeIds = new Set<string>()
  for (const [sid, unread] of Object.entries(unreadSessions)) {
    if (!unread) continue
    const sess = sessions[sid]
    if (sess && !sess.archived) {
      workbenchBadgeIds.add(sid)
    }
  }
  for (const sess of Object.values(sessions)) {
    if (!sess.archived && sess.pendingUIRequest) {
      workbenchBadgeIds.add(sess.id)
    }
  }
  const workbenchUnreadCount = workbenchBadgeIds.size

  return (
    <div
      role="tablist"
      aria-label="主视图切换"
      className={`app-no-drag flex items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 p-1 ${
        compact ? 'inline-flex' : 'w-full'
      }`}
    >
      <button
        type="button"
        onClick={() => setActiveMainViewId(null)}
        aria-pressed={isWorkbench}
        className={`app-no-drag relative flex items-center justify-center gap-1.5 rounded-lg font-medium transition-all ${
          compact ? 'px-2.5 py-1 text-xs' : 'flex-1 py-1.5 text-xs'
        } ${
          isWorkbench
            ? 'bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-xs'
            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
        }`}
      >
        <Code2 className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">工作区</span>
        <TopRightRedDot count={workbenchUnreadCount} />
      </button>

      {views.map((view) => {
        const viewKey = `${view.pluginId}:${view.id}`
        return (
          <MainViewTabButton
            key={viewKey}
            view={view}
            active={activeMainViewId === viewKey}
            onSelect={() => setActiveMainViewId(viewKey)}
            compact={compact}
          />
        )
      })}
    </div>
  )
}
