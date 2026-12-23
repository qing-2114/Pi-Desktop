import { useEffect, useMemo, useRef, useState } from 'react'
import { Crown, Hash, Moon, Plus, Search, Settings, Sun, Users } from 'lucide-react'
import {
  dmChatId,
  groupChatId,
  type BotGroup,
  type BotProfile
} from '@shared/pi-bot-types'
import {
  hasAppUpdateBadge,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  useAppStore
} from '@/stores/app-store'
import { createPluginContext } from '@/plugins/context'
import { getMainViews, getSidebarTopSlots } from '@/plugins/registry'
import { MainViewSwitcher } from '@/components/Layout/MainViewSwitcher'
import { ScheduledTasksSidebarEntry } from '@/components/ScheduledTasks/ScheduledTasksSidebarEntry'
import { formatCompactTime, resolveTheme } from '@/utils/format'
import { usePiBotStore } from '../pi-bot-store'
import { BotAvatar } from './BotAvatar'

function GroupMosaicAvatar({
  group,
  botsMap
}: {
  group: BotGroup
  botsMap: Map<string, BotProfile>
}) {
  const members = group.memberBotIds
    .map((id) => botsMap.get(id))
    .filter((b): b is BotProfile => Boolean(b))
    .slice(0, 4)

  if (members.length === 0) {
    return (
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-surface)] text-[var(--text-muted)]">
        <Users className="h-4 w-4" />
      </div>
    )
  }

  return (
    <div className="grid h-9 w-9 shrink-0 grid-cols-2 gap-0.5 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
      {members.map((m) => (
        <div key={m.id} className="flex items-center justify-center overflow-hidden">
          <BotAvatar spec={m.avatar} size={15} />
        </div>
      ))}
    </div>
  )
}

export function BotChatList({
  onCreateBot,
  onCreateGroup
}: {
  onCreateBot: () => void
  onCreateGroup: () => void
}) {
  const settings = useAppStore((s) => s.settings)
  const updateState = useAppStore((s) => s.updateState)
  const sidebarWidth = useAppStore((s) => s.sidebarWidth)
  const setSidebarWidth = useAppStore((s) => s.setSidebarWidth)
  const setTheme = useAppStore((s) => s.setTheme)
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen)

  const snapshot = usePiBotStore((s) => s.snapshot)
  const activeChatId = usePiBotStore((s) => s.activeChatId)
  const selectChat = usePiBotStore((s) => s.selectChat)
  const runningGroups = usePiBotStore((s) => s.runningGroups)
  const [query, setQuery] = useState('')
  const [isResizing, setIsResizing] = useState(false)
  const startXRef = useRef(0)
  const startWidthRef = useRef(sidebarWidth)

  const resolvedTheme = resolveTheme(settings.theme)
  const toggleTheme = () => {
    setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')
  }

  const mainViews = useMemo(
    () => getMainViews(settings.enabledPlugins, settings.deletedPlugins),
    [settings.enabledPlugins, settings.deletedPlugins]
  )
  const sidebarTopSlots = useMemo(
    () => getSidebarTopSlots(settings.enabledPlugins, settings.deletedPlugins),
    [settings.enabledPlugins, settings.deletedPlugins]
  )

  useEffect(() => {
    if (!isResizing) return
    const onMouseMove = (e: MouseEvent) => {
      const next = Math.min(
        SIDEBAR_MAX_WIDTH,
        Math.max(
          SIDEBAR_MIN_WIDTH,
          startWidthRef.current + (e.clientX - startXRef.current)
        )
      )
      setSidebarWidth(next)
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
  }, [isResizing, setSidebarWidth])

  const botsMap = useMemo(
    () => new Map(snapshot.bots.map((b) => [b.id, b])),
    [snapshot.bots]
  )

  const q = query.trim().toLowerCase()

  const chiefBot = useMemo(
    () => snapshot.bots.find((b) => b.isChief) ?? snapshot.bots[0],
    [snapshot.bots]
  )

  const otherBots = useMemo(
    () =>
      snapshot.bots.filter((b) => {
        if (chiefBot && b.id === chiefBot.id) return false
        if (!q) return true
        return (
          b.name.toLowerCase().includes(q) ||
          b.roleSummary.toLowerCase().includes(q)
        )
      }),
    [snapshot.bots, chiefBot, q]
  )

  const filteredGroups = useMemo(
    () =>
      snapshot.groups.filter((g) => {
        if (!q) return true
        return (
          g.name.toLowerCase().includes(q) ||
          (g.description ?? '').toLowerCase().includes(q)
        )
      }),
    [snapshot.groups, q]
  )

  const renderBotRow = (bot: BotProfile, highlightChief = false) => {
    const chatId = dmChatId(bot.id)
    const active = activeChatId === chatId
    const state = snapshot.runtimeStates[bot.id] ?? 'idle'
    const preview = snapshot.chatPreviews[chatId]
    const unread = snapshot.unreadCounts[chatId] ?? 0
    const isBusy = state === 'thinking' || state === 'working'

    return (
      <button
        key={bot.id}
        type="button"
        onClick={() => void selectChat(chatId)}
        className={`group flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors ${
          active
            ? 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-2xs'
            : 'border border-transparent hover:bg-[var(--bg-surface)]/70'
        }`}
      >
        <BotAvatar
          spec={bot.avatar}
          state={state}
          size={34}
          unread={unread > 0 && !active}
          showStatusDot
        />

        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex min-w-0 items-center gap-1">
              {highlightChief && (
                <Crown className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              )}
              <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                {bot.name}
              </span>
            </div>
            {preview?.lastMessageAt ? (
              <span className="shrink-0 text-[10px] tabular-nums text-[var(--text-muted)]">
                {formatCompactTime(preview.lastMessageAt)}
              </span>
            ) : null}
          </div>

          <div className="mt-0.5 flex items-center justify-between gap-1.5">
            <span className="truncate text-[11.5px] font-normal text-[var(--text-muted)]">
              {isBusy
                ? state === 'thinking'
                  ? '思考中…'
                  : '执行任务中…'
                : preview?.lastMessageText || bot.roleSummary || '点击开始对话'}
            </span>
            {unread > 0 && !active && (
              <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-semibold text-white tabular-nums">
                {unread > 99 ? '99+' : unread}
              </span>
            )}
          </div>
        </div>
      </button>
    )
  }

  return (
    <aside
      style={{ width: `${sidebarWidth}px` }}
      className="relative flex h-full shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] select-none"
    >
      {/* Primary Main View Switcher — identical position & geometry to Workbench Sidebar */}
      {mainViews.length > 0 && (
        <div className="shrink-0 px-3 pt-3 pb-1">
          <MainViewSwitcher views={mainViews} />
        </div>
      )}

      {/* Top Primary Action — matches "+ 新建会话" button */}
      <div className="shrink-0 px-3 pt-2 pb-2">
        <button
          type="button"
          onClick={onCreateBot}
          className="flex w-full items-center gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 px-3 py-2 text-[13px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface)]"
        >
          <Plus className="h-4 w-4 text-[var(--text-secondary)]" />
          <span>创建 Bot</span>
        </button>
      </div>

      {/* Unified Scheduled Tasks Center entry (works even when pi-im is disabled) */}
      <ScheduledTasksSidebarEntry tab="bots" />

      {/* Plugin Sidebar Top Slots (e.g. pi-im 工作 | 摸鱼 toggle) — aligned identically with Workbench */}
      {sidebarTopSlots.map(({ pluginId, component: SlotComp }) => (
        <div key={pluginId} className="shrink-0">
          <SlotComp ctx={createPluginContext(pluginId)} />
        </div>
      ))}

      {/* Search Bar */}
      <div className="shrink-0 px-3 pb-2">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索 Bot 或群聊…"
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-1.5 pr-2.5 pl-8 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
          />
        </div>
      </div>

      {/* Scrollable Lists */}
      <div className="flex-1 space-y-4 overflow-y-auto px-3 pb-3">
        {/* Chief Bot (Pinned) */}
        {chiefBot &&
          (!q ||
            chiefBot.name.toLowerCase().includes(q) ||
            chiefBot.roleSummary.toLowerCase().includes(q)) && (
            <div className="space-y-1">
              <div className="px-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                日常总管
              </div>
              {renderBotRow(chiefBot, true)}
            </div>
          )}

        {/* Custom Bots */}
        <div className="space-y-1">
          <div className="flex items-center justify-between px-1.5">
            <span className="text-[11px] font-medium text-[var(--text-muted)]">
              我的 Bots ({otherBots.length})
            </span>
            <button
              type="button"
              onClick={onCreateBot}
              title="新建自定义 Bot"
              className="rounded-md p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
          {otherBots.length === 0 ? (
            <button
              type="button"
              onClick={onCreateBot}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-[var(--border-subtle)] px-3 py-3 text-xs text-[var(--text-muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>创建你的第一位专业 Bot</span>
            </button>
          ) : (
            <div className="space-y-0.5">{otherBots.map((b) => renderBotRow(b))}</div>
          )}
        </div>

        {/* Group Chats */}
        <div className="space-y-1">
          <div className="flex items-center justify-between px-1.5">
            <span className="text-[11px] font-medium text-[var(--text-muted)]">
              群聊 ({filteredGroups.length})
            </span>
            <button
              type="button"
              onClick={onCreateGroup}
              title="拉 Bot 建群"
              className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
            >
              <Plus className="h-3 w-3" />
              建群
            </button>
          </div>

          {filteredGroups.length === 0 ? (
            <button
              type="button"
              onClick={onCreateGroup}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-[var(--border-subtle)] px-3 py-2.5 text-xs text-[var(--text-muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            >
              <Users className="h-3.5 w-3.5" />
              <span>拉已有 Bot 组建协作群</span>
            </button>
          ) : (
            <div className="space-y-0.5">
              {filteredGroups.map((group) => {
                const chatId = groupChatId(group.id)
                const active = activeChatId === chatId
                const preview = snapshot.chatPreviews[chatId]
                const unread = snapshot.unreadCounts[chatId] ?? 0
                const isRunning = Boolean(runningGroups[group.id])

                return (
                  <button
                    key={group.id}
                    type="button"
                    onClick={() => void selectChat(chatId)}
                    className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors ${
                      active
                        ? 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] font-medium text-[var(--text-primary)] shadow-2xs'
                        : 'border border-transparent hover:bg-[var(--bg-surface)]/70'
                    }`}
                  >
                    <GroupMosaicAvatar group={group} botsMap={botsMap} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex min-w-0 items-center gap-1">
                          <Hash className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                          <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                            {group.name}
                          </span>
                        </div>
                        <span className="shrink-0 text-[10px] text-[var(--text-muted)]">
                          {group.memberBotIds.length}人
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-between gap-1.5">
                        <span className="truncate text-[11.5px] font-normal text-[var(--text-muted)]">
                          {isRunning
                            ? '群成员讨论中…'
                            : preview?.lastMessageText ||
                              group.description ||
                              '点击开始群聊协作'}
                        </span>
                        {unread > 0 && !active && (
                          <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-semibold text-white tabular-nums">
                            {unread > 99 ? '99+' : unread}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {/* Footer Controls — matches Workbench Sidebar footer */}
      {(() => {
        const hasUpdate = hasAppUpdateBadge(updateState)
        const settingsTooltip = hasUpdate
          ? updateState.latestVersion
            ? `发现新版本 v${updateState.latestVersion}，点击前往「设置 → 关于版本」更新`
            : '发现新版本，点击前往「设置 → 关于版本」更新'
          : '打开设置'
        return (
          <div
            onClick={() => setSettingsOpen(true, 'plugin:pi-bot')}
            className="flex cursor-pointer items-center gap-1 border-t border-[var(--border-subtle)] p-1.5"
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                setSettingsOpen(true, 'plugin:pi-bot')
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

      {/* Horizontal Resize Handle — synced with Workbench Sidebar */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="调整侧边栏宽度"
        onMouseDown={(e) => {
          e.preventDefault()
          startXRef.current = e.clientX
          startWidthRef.current = sidebarWidth
          setIsResizing(true)
        }}
        className={`absolute top-0 right-0 bottom-0 z-10 w-1.5 cursor-col-resize transition-colors ${
          isResizing ? 'bg-[var(--accent)]/50' : 'hover:bg-[var(--border-strong)]/60'
        }`}
      />
    </aside>
  )
}
