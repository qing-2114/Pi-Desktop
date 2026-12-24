import { create } from 'zustand'
import type {
  PiImConfigPatch,
  PiImDomain,
  PiImManualBindPayload,
  PiImPresenceMode,
  PiImStatusSnapshot
} from '@shared/pi-im-types'
import type { SessionDetail } from '@/types/models'
import { getDesktopAPI } from '@/services/desktop-client'
import { useAppStore } from '@/stores/app-store'

const MOCK_STORAGE_KEY = 'pi-desktop-pi-im-mock-v1'

const DEFAULT_SNAPSHOT: PiImStatusSnapshot = {
  config: {
    hasAppSecret: false,
    domain: 'feishu',
    defaultWorkspaceId: '',
    defaultThinkingLevel: 'medium',
    presence: 'working',
    summaryPreset: 'standard',
    summaryMaxChars: 300,
    summaryCustomPrompt: '',
    summaryDirectBypass: true
  },
  connectionState: 'disconnected',
  qr: { status: 'idle' }
}

function loadMockSnapshot(): PiImStatusSnapshot {
  try {
    const raw = localStorage.getItem(MOCK_STORAGE_KEY)
    if (!raw) return DEFAULT_SNAPSHOT
    const parsed = JSON.parse(raw) as Partial<PiImStatusSnapshot>
    return {
      ...DEFAULT_SNAPSHOT,
      ...parsed,
      config: {
        ...DEFAULT_SNAPSHOT.config,
        ...(parsed.config ?? {})
      },
      qr: {
        ...DEFAULT_SNAPSHOT.qr,
        ...(parsed.qr ?? {})
      }
    }
  } catch {
    return DEFAULT_SNAPSHOT
  }
}

function saveMockSnapshot(snapshot: PiImStatusSnapshot): void {
  try {
    localStorage.setItem(MOCK_STORAGE_KEY, JSON.stringify(snapshot))
  } catch {
    // ignore storage errors
  }
}

interface PiImStoreState {
  snapshot: PiImStatusSnapshot
  loaded: boolean
  busyAction: string | null

  syncSnapshot: (snapshot: PiImStatusSnapshot) => void
  fetchStatus: () => Promise<void>
  setPresence: (presence: PiImPresenceMode) => Promise<void>
  updateConfig: (patch: PiImConfigPatch) => Promise<void>
  startQrBind: (domain?: PiImDomain) => Promise<void>
  cancelQrBind: () => Promise<void>
  manualBind: (payload: PiImManualBindPayload) => Promise<boolean>
  regeneratePairingCode: () => Promise<void>
  reconnect: () => Promise<void>
  unbind: () => Promise<void>
  createFeishuSession: () => Promise<SessionDetail | undefined>
}

export const usePiImStore = create<PiImStoreState>((set, get) => ({
  snapshot: getDesktopAPI() ? DEFAULT_SNAPSHOT : loadMockSnapshot(),
  loaded: !getDesktopAPI(),
  busyAction: null,

  syncSnapshot: (snapshot) => {
    set({ snapshot, loaded: true })
  },

  fetchStatus: async () => {
    const api = getDesktopAPI()
    if (!api) {
      set({ snapshot: loadMockSnapshot(), loaded: true })
      return
    }
    try {
      const snap = await api.plugin.invoke<PiImStatusSnapshot>('pi-im', 'getStatus')
      if (snap) {
        set({ snapshot: snap, loaded: true })
      }
    } catch {
      set({ loaded: true })
    }
  },

  setPresence: async (presence) => {
    const prev = get().snapshot
    const optimistic: PiImStatusSnapshot = {
      ...prev,
      config: {
        ...prev.config,
        presence
      }
    }
    set({ snapshot: optimistic })

    const api = getDesktopAPI()
    if (!api) {
      saveMockSnapshot(optimistic)
      useAppStore
        .getState()
        .pushToast(
          presence === 'slacking'
            ? '已切换到「摸鱼」模式：会话完成后将推送飞书摘要'
            : '已切换到「工作」模式',
          'info'
        )
      return
    }

    try {
      const snap = await api.plugin.invoke<PiImStatusSnapshot>(
        'pi-im',
        'setPresence',
        { presence }
      )
      if (snap) set({ snapshot: snap })

      const isBound = Boolean(snap?.config.appId && snap?.config.hasAppSecret)
      if (presence === 'slacking' && !isBound) {
        useAppStore
          .getState()
          .pushToast(
            '已切换到「摸鱼」模式，请先在「设置 → 插件管理 → pi-im」扫码绑定飞书以接收通知。',
            'warning',
            '尚未绑定飞书'
          )
      }
    } catch (err) {
      set({ snapshot: prev })
      useAppStore
        .getState()
        .pushToast(
          `切换状态失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
  },

  updateConfig: async (patch) => {
    const api = getDesktopAPI()
    if (!api) {
      const curr = get().snapshot
      const next: PiImStatusSnapshot = {
        ...curr,
        config: {
          ...curr.config,
          ...(patch.defaultWorkspaceId !== undefined
            ? { defaultWorkspaceId: patch.defaultWorkspaceId }
            : {}),
          ...(patch.defaultModel !== undefined
            ? { defaultModel: patch.defaultModel ?? undefined }
            : {}),
          ...(patch.defaultThinkingLevel !== undefined
            ? { defaultThinkingLevel: patch.defaultThinkingLevel }
            : {}),
          ...(patch.presence !== undefined ? { presence: patch.presence } : {}),
          ...(patch.domain !== undefined ? { domain: patch.domain } : {}),
          ...(patch.summaryPreset !== undefined
            ? { summaryPreset: patch.summaryPreset }
            : {}),
          ...(patch.summaryMaxChars !== undefined
            ? { summaryMaxChars: patch.summaryMaxChars }
            : {}),
          ...(patch.summaryCustomPrompt !== undefined
            ? { summaryCustomPrompt: patch.summaryCustomPrompt ?? '' }
            : {}),
          ...(patch.summaryDirectBypass !== undefined
            ? { summaryDirectBypass: patch.summaryDirectBypass }
            : {})
        }
      }
      saveMockSnapshot(next)
      set({ snapshot: next })
      return
    }

    set({ busyAction: 'updateConfig' })
    try {
      const snap = await api.plugin.invoke<PiImStatusSnapshot>(
        'pi-im',
        'updateConfig',
        patch
      )
      if (snap) set({ snapshot: snap })
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `保存飞书配置失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    } finally {
      set({ busyAction: null })
    }
  },

  startQrBind: async (domain) => {
    const api = getDesktopAPI()
    if (!api) {
      useAppStore
        .getState()
        .pushToast('扫码绑定飞书需在 Electron 桌面端运行。', 'warning')
      return
    }
    set({ busyAction: 'startQrBind' })
    try {
      const snap = await api.plugin.invoke<PiImStatusSnapshot>(
        'pi-im',
        'startQrBind',
        { domain: domain ?? get().snapshot.config.domain }
      )
      if (snap) set({ snapshot: snap })
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `发起扫码绑定失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    } finally {
      set({ busyAction: null })
    }
  },

  cancelQrBind: async () => {
    const api = getDesktopAPI()
    if (!api) return
    try {
      const snap = await api.plugin.invoke<PiImStatusSnapshot>('pi-im', 'cancelQrBind')
      if (snap) set({ snapshot: snap })
    } catch {
      // ignore
    }
  },

  manualBind: async (payload) => {
    const api = getDesktopAPI()
    if (!api) {
      useAppStore
        .getState()
        .pushToast('手动绑定飞书需在 Electron 桌面端运行。', 'warning')
      return false
    }
    set({ busyAction: 'manualBind' })
    try {
      const snap = await api.plugin.invoke<PiImStatusSnapshot>(
        'pi-im',
        'manualBind',
        payload
      )
      if (snap) set({ snapshot: snap })
      useAppStore.getState().pushToast('已保存飞书凭证并启动长连接', 'success')
      return true
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `绑定失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
      return false
    } finally {
      set({ busyAction: null })
    }
  },

  regeneratePairingCode: async () => {
    const api = getDesktopAPI()
    if (!api) return
    set({ busyAction: 'pairingCode' })
    try {
      const snap = await api.plugin.invoke<PiImStatusSnapshot>(
        'pi-im',
        'regeneratePairingCode'
      )
      if (snap) set({ snapshot: snap })
      useAppStore.getState().pushToast('已重新生成 6 位配对码', 'info')
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `生成配对码失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    } finally {
      set({ busyAction: null })
    }
  },

  reconnect: async () => {
    const api = getDesktopAPI()
    if (!api) return
    set({ busyAction: 'reconnect' })
    try {
      const snap = await api.plugin.invoke<PiImStatusSnapshot>('pi-im', 'reconnect')
      if (snap) set({ snapshot: snap })
      useAppStore.getState().pushToast('已触发飞书长连接重连', 'info')
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `重连失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    } finally {
      set({ busyAction: null })
    }
  },

  unbind: async () => {
    const api = getDesktopAPI()
    if (!api) {
      saveMockSnapshot(DEFAULT_SNAPSHOT)
      set({ snapshot: DEFAULT_SNAPSHOT })
      return
    }
    set({ busyAction: 'unbind' })
    try {
      const snap = await api.plugin.invoke<PiImStatusSnapshot>('pi-im', 'unbind')
      if (snap) set({ snapshot: snap })
      useAppStore.getState().pushToast('已解绑飞书机器人', 'info')
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `解绑失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    } finally {
      set({ busyAction: null })
    }
  },

  createFeishuSession: async () => {
    const api = getDesktopAPI()
    const appState = useAppStore.getState()
    if (api) {
      try {
        const detail = await api.plugin.invoke<SessionDetail>(
          'pi-im',
          'createFeishuSession'
        )
        if (detail) {
          appState.upsertAndSelectSession(detail, true)
        }
        return detail
      } catch (err) {
        appState.pushToast(
          `新建飞书会话失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
        return undefined
      }
    }

    // Browser mock preview fallback
    const snap = get().snapshot
    const ws = appState.workspaces.find((w) => w.id === snap.config.defaultWorkspaceId)
    const now = Date.now()
    const detail: SessionDetail = {
      id: `feishu-mock-${now}`,
      workspaceId: ws?.id ?? '',
      cwd: ws?.path ?? '~',
      title: '新会话',
      source: 'feishu',
      status: 'idle',
      thinkingLevel: snap.config.defaultThinkingLevel,
      messageCount: 0,
      createdAt: now,
      updatedAt: now,
      messages: [],
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        contextUsed: 0,
        contextWindow: 200000
      },
      pendingUIRequest: null,
      statusText: 'Ready'
    }
    appState.upsertAndSelectSession(detail, true)
    return detail
  }
}))
