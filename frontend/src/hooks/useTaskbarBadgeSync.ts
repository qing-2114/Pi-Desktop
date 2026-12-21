import { useEffect, useRef } from 'react'
import {
  computeWorkbenchUnreadCount,
  useAppStore
} from '@/stores/app-store'
import {
  usePiBotStore,
  usePiBotTotalUnread
} from '@/plugins/pi-bot/pi-bot-store'
import { isPluginEnabled } from '@/plugins/registry'
import { getDesktopAPI } from '@/services/desktop-client'
import {
  createTaskbarBadgeDataUrl,
  formatBadgeLabel,
  normalizeBadgeCount
} from '@/utils/taskbar-badge'
import {
  isWindowFocused,
  subscribeWindowFocus
} from '@/utils/window-focus'

function applyBrowserPreviewTitle(count: number): void {
  if (typeof document === 'undefined') return
  const baseTitle =
    document.title.replace(/^\(\d+\+?\)\s*/, '') || 'Pi Desktop'
  if (count > 0) {
    document.title = `(${formatBadgeLabel(count)}) ${baseTitle}`
  } else {
    document.title = baseTitle
  }
}

/**
 * Aggregates workspace + Bots unread counts and keeps the OS taskbar badge
 * (or browser preview tab title) in sync. Also clears the currently viewed
 * conversation's unread marker when the window regains focus or switches view.
 */
export function useTaskbarBadgeSync(): void {
  const platform = useAppStore((s) => s.runtimeInfo.platform)
  const enabledPlugins = useAppStore((s) => s.settings.enabledPlugins)
  const deletedPlugins = useAppStore((s) => s.settings.deletedPlugins)
  const workbenchUnreadCount = useAppStore((s) =>
    computeWorkbenchUnreadCount(s.unreadSessions, s.sessions)
  )
  const activeMainViewId = useAppStore((s) => s.activeMainViewId)
  const scheduledTasksOpen = useAppStore((s) => s.scheduledTasksOpen)
  const piBotUnread = usePiBotTotalUnread()
  const piBotEnabled = isPluginEnabled(
    'pi-bot',
    enabledPlugins,
    deletedPlugins
  )
  const totalUnread = normalizeBadgeCount(
    workbenchUnreadCount + (piBotEnabled ? piBotUnread : 0)
  )
  const requestSeqRef = useRef(0)

  // Clear unread for whatever the user is currently looking at once the
  // window is actually focused/visible again.
  useEffect(() => {
    const clearViewingUnread = () => {
      if (!isWindowFocused()) return
      const app = useAppStore.getState()
      if (app.scheduledTasksOpen) return
      if (app.activeMainViewId === null) {
        if (app.activeSessionId) {
          app.clearSessionUnread(app.activeSessionId)
        }
      } else if (app.activeMainViewId === 'pi-bot:bots') {
        const bot = usePiBotStore.getState()
        if (bot.activeChatId) {
          bot.clearChatUnread(bot.activeChatId)
        }
      }
    }

    const unsubscribeFocus = subscribeWindowFocus((focused) => {
      if (focused) clearViewingUnread()
    })
    return unsubscribeFocus
  }, [])

  // Switching to a view (or closing ScheduledTasksView) while focused should mark its active conversation read.
  useEffect(() => {
    if (scheduledTasksOpen || !isWindowFocused()) return
    const app = useAppStore.getState()
    if (activeMainViewId === null) {
      if (app.activeSessionId) {
        app.clearSessionUnread(app.activeSessionId)
      }
    } else if (activeMainViewId === 'pi-bot:bots') {
      const bot = usePiBotStore.getState()
      if (bot.activeChatId) {
        bot.clearChatUnread(bot.activeChatId)
      }
    }
  }, [activeMainViewId, scheduledTasksOpen])

  // Keep taskbar / dock badge (Electron) or tab title (browser preview) synced.
  useEffect(() => {
    const api = getDesktopAPI()
    const seq = ++requestSeqRef.current

    if (!api) {
      applyBrowserPreviewTitle(totalUnread)
      return undefined
    }

    if (totalUnread <= 0) {
      void api.app
        .setBadgeCount({ count: 0, iconDataUrl: null })
        .catch((err) => {
          console.error('[taskbar-badge] Failed to clear badge:', err)
        })
      return undefined
    }

    if (platform !== 'win32') {
      void api.app
        .setBadgeCount({ count: totalUnread, iconDataUrl: null })
        .catch((err) => {
          console.error('[taskbar-badge] Failed to update badge:', err)
        })
      return undefined
    }

    let cancelled = false
    void createTaskbarBadgeDataUrl(totalUnread)
      .then((iconDataUrl) => {
        if (cancelled || seq !== requestSeqRef.current) return
        return api.app.setBadgeCount({ count: totalUnread, iconDataUrl })
      })
      .catch((err) => {
        console.error('[taskbar-badge] Failed to update badge:', err)
      })

    return () => {
      cancelled = true
    }
  }, [platform, totalUnread])
}
