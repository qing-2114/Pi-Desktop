import type { RendererPluginContext } from '@/types/plugin'
import { useAppStore } from '@/stores/app-store'

export function createPluginContext(pluginId: string): RendererPluginContext {
  const state = useAppStore.getState()
  const activeWs = state.workspaces.find((w) => w.id === state.activeWorkspaceId)
  return {
    pluginId,
    activeSessionId: state.activeSessionId,
    activeWorkspacePath: activeWs?.path ?? null,
    notify: (message, level = 'info', title) => {
      useAppStore.getState().pushToast(message, level, title)
    },
    openPanel: (panelId) => {
      useAppStore.getState().openRightPanel(panelId)
    },
    insertPrompt: (text, autoSubmit = false) => {
      useAppStore.getState().insertComposerPrompt(text, autoSubmit)
    }
  }
}
