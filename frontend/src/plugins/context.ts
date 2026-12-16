import type { RendererPluginContext } from '@/types/plugin'
import { useAppStore } from '@/stores/app-store'
import { useRightPanelStore } from '@/stores/right-panel-store'
import { getDesktopAPI } from '@/services/desktop-client'
import { subscribePluginEvent } from './event-bus'

export function createPluginContext(pluginId: string): RendererPluginContext {
  const state = useAppStore.getState()
  const activeWs = state.workspaces.find((w) => w.id === state.activeWorkspaceId)
  return {
    pluginId,
    activeSessionId: state.activeSessionId,
    activeWorkspacePath: activeWs?.path ?? null,
    invoke: async <TResult = unknown>(action: string, payload?: unknown) => {
      const api = getDesktopAPI()
      if (!api) {
        throw new Error('插件后端调用仅在 Electron 运行模式下可用')
      }
      return api.plugin.invoke<TResult>(pluginId, action, payload)
    },
    onEvent: (event, handler) => subscribePluginEvent(pluginId, event, handler),
    notify: (message, level = 'info', title) => {
      useAppStore.getState().pushToast(message, level, title)
    },
    openPanel: (panelId) => {
      useRightPanelStore.getState().openMode(panelId)
      useAppStore.getState().openRightPanel(panelId)
    },
    insertPrompt: (text, autoSubmit = false) => {
      useAppStore.getState().insertComposerPrompt(text, autoSubmit)
    },
    setActiveMainView: (viewId) => {
      useAppStore.getState().setActiveMainViewId(viewId)
    }
  }
}
