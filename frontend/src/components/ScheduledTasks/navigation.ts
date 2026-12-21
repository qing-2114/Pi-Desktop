import { getDesktopAPI } from '@/services/desktop-client'
import { useAppStore } from '@/stores/app-store'

/**
 * Jump from a scheduled task / notification into its workspace conversation.
 */
export async function openWorkspaceSessionFromSchedule(sessionId: string): Promise<void> {
  const app = useAppStore.getState()
  app.setScheduledTasksOpen(false)
  app.setActiveMainViewId(null)

  if (useAppStore.getState().sessions[sessionId]) {
    useAppStore.getState().selectSession(sessionId)
    return
  }

  const api = getDesktopAPI()
  if (api) {
    try {
      const detail = await api.session.get(sessionId)
      useAppStore.getState().upsertAndSelectSession(detail, true)
      return
    } catch {
      // fall through to toast
    }
  }
  useAppStore
    .getState()
    .pushToast('未找到对应会话，可能已被归档或删除', 'warning')
}
