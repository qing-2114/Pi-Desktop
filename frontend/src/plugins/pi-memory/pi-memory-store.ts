import { create } from 'zustand'
import {
  DEFAULT_PI_MEMORY_CONFIG,
  type CreateObservationInput,
  type ObservationIndexItem,
  type ObservationRecord,
  type ObservationType,
  type PiMemoryConfig,
  type PiMemoryConfigPatch,
  type PiMemoryQueueStatus,
  type PiMemorySearchResult,
  type PiMemorySnapshot,
  type PiMemoryStats,
  type SessionSummaryRecord,
  type TestCompressionModelResult,
  type UpdateObservationInput
} from '@shared/pi-memory-types'
import { getDesktopAPI } from '@/services/desktop-client'
import { useAppStore } from '@/stores/app-store'

export type MemoryPanelTab = 'project' | 'global' | 'summaries'

interface WorkspaceTarget {
  workspaceId?: string
  cwd?: string
}

interface PiMemoryState {
  loaded: boolean
  loading: boolean
  projectKey: string
  config: PiMemoryConfig
  stats: PiMemoryStats
  observations: ObservationRecord[]
  globalObservations: ObservationRecord[]
  summaries: SessionSummaryRecord[]

  activeTab: MemoryPanelTab
  searchQuery: string
  searchItems: ObservationIndexItem[] | null
  searching: boolean
  typeFilter: ObservationType | 'all'

  editorOpen: boolean
  editingObservation: ObservationRecord | null
  editorDefaultScope: 'project' | 'global'

  setActiveTab: (tab: MemoryPanelTab) => void
  setSearchQuery: (query: string) => void
  setTypeFilter: (type: ObservationType | 'all') => void
  openCreateModal: (defaultScope?: 'project' | 'global') => void
  openEditModal: (obs: ObservationRecord) => void
  closeEditorModal: () => void

  fetchSnapshot: (target?: WorkspaceTarget) => Promise<void>
  runSearch: (query: string, target?: WorkspaceTarget) => Promise<void>
  createObservation: (
    input: CreateObservationInput,
    target?: WorkspaceTarget
  ) => Promise<ObservationRecord | null>
  updateObservation: (
    input: UpdateObservationInput,
    target?: WorkspaceTarget
  ) => Promise<ObservationRecord | null>
  togglePin: (id: number, target?: WorkspaceTarget) => Promise<void>
  deleteObservation: (id: number, target?: WorkspaceTarget) => Promise<void>
  deleteSummary: (id: number, target?: WorkspaceTarget) => Promise<void>

  updateConfig: (
    patch: PiMemoryConfigPatch & { clearCompressionModel?: boolean }
  ) => Promise<void>
  testCompressionModel: () => Promise<TestCompressionModelResult>
  exportMarkdown: (
    target?: WorkspaceTarget
  ) => Promise<{ markdown: string; workspaceName: string } | null>
  rebuildFts: () => Promise<number | null>
  clearProjectMemory: (target?: WorkspaceTarget) => Promise<void>
  clearFailedJobs: () => Promise<void>
  retryFailedJobs: () => Promise<void>

  syncQueueStatus: (queue: PiMemoryQueueStatus) => void
  syncConfigUpdated: (config: PiMemoryConfig) => void
  syncMemoryUpdated: (payload: { projectKey?: string; stats?: PiMemoryStats }) => void
}

const DEFAULT_QUEUE: PiMemoryQueueStatus = {
  state: 'idle',
  pendingCount: 0,
  processingCount: 0,
  failedCount: 0
}

const DEFAULT_STATS: PiMemoryStats = {
  projectKey: '',
  projectCount: 0,
  globalCount: 0,
  summaryCount: 0,
  estimatedInjectedTokens: 0,
  injectTokenBudget: DEFAULT_PI_MEMORY_CONFIG.injectTokenBudget,
  queue: DEFAULT_QUEUE
}

function getActiveWorkspaceTarget(override?: WorkspaceTarget): WorkspaceTarget {
  if (override?.workspaceId || override?.cwd) {
    return override
  }
  const app = useAppStore.getState()
  const activeSession = app.sessions[app.activeSessionId]
  const wsId = activeSession?.workspaceId || app.activeWorkspaceId || undefined
  const ws = app.workspaces.find((w) => w.id === wsId)
  return {
    workspaceId: wsId,
    cwd: activeSession?.cwd || ws?.path || undefined
  }
}

export const usePiMemoryStore = create<PiMemoryState>((set, get) => ({
  loaded: false,
  loading: false,
  projectKey: '',
  config: DEFAULT_PI_MEMORY_CONFIG,
  stats: DEFAULT_STATS,
  observations: [],
  globalObservations: [],
  summaries: [],

  activeTab: 'project',
  searchQuery: '',
  searchItems: null,
  searching: false,
  typeFilter: 'all',

  editorOpen: false,
  editingObservation: null,
  editorDefaultScope: 'project',

  setActiveTab: (activeTab) => set({ activeTab }),
  setSearchQuery: (searchQuery) =>
    set({
      searchQuery,
      ...(searchQuery.trim() === '' ? { searchItems: null } : {})
    }),
  setTypeFilter: (typeFilter) => set({ typeFilter }),

  openCreateModal: (defaultScope = 'project') =>
    set({
      editorOpen: true,
      editingObservation: null,
      editorDefaultScope: defaultScope
    }),

  openEditModal: (obs) =>
    set({
      editorOpen: true,
      editingObservation: obs,
      editorDefaultScope: obs.scope
    }),

  closeEditorModal: () =>
    set({
      editorOpen: false,
      editingObservation: null
    }),

  fetchSnapshot: async (target) => {
    const api = getDesktopAPI()
    if (!api) {
      set({ loaded: true, loading: false })
      return
    }
    const resolved = getActiveWorkspaceTarget(target)
    set({ loading: true })
    try {
      const snap = await api.plugin.invoke<PiMemorySnapshot>(
        'pi-memory',
        'getSnapshot',
        resolved
      )
      if (snap) {
        set({
          loaded: true,
          loading: false,
          projectKey: snap.projectKey,
          config: snap.config,
          stats: snap.stats,
          observations: snap.observations ?? [],
          globalObservations: snap.globalObservations ?? [],
          summaries: snap.summaries ?? []
        })
      } else {
        set({ loaded: true, loading: false })
      }
    } catch {
      set({ loaded: true, loading: false })
    }
  },

  runSearch: async (query, target) => {
    const trimmed = query.trim()
    if (!trimmed) {
      set({ searchItems: null, searching: false })
      return
    }
    const api = getDesktopAPI()
    if (!api) return
    const resolved = getActiveWorkspaceTarget(target)
    const { activeTab, typeFilter } = get()
    set({ searching: true })
    try {
      const res = await api.plugin.invoke<PiMemorySearchResult>('pi-memory', 'search', {
        ...resolved,
        query: trimmed,
        scope: activeTab === 'global' ? 'global' : 'project',
        type: typeFilter === 'all' ? undefined : typeFilter,
        limit: 40
      })
      if (get().searchQuery.trim() === trimmed) {
        set({ searchItems: res?.items ?? [], searching: false })
      }
    } catch {
      set({ searching: false })
    }
  },

  createObservation: async (input, target) => {
    const api = getDesktopAPI()
    if (!api) {
      useAppStore.getState().pushToast('记忆持久化仅在 Electron 桌面端模式下可用', 'warning')
      return null
    }
    const resolved = getActiveWorkspaceTarget(target)
    try {
      const created = await api.plugin.invoke<ObservationRecord>(
        'pi-memory',
        'createObservation',
        { ...resolved, ...input }
      )
      await get().fetchSnapshot(resolved)
      useAppStore
        .getState()
        .pushToast(`已保存记忆 #${created.id}：${created.title}`, 'success', 'PI-Memory')
      return created
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `保存记忆失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
      return null
    }
  },

  updateObservation: async (input, target) => {
    const api = getDesktopAPI()
    if (!api) return null
    const resolved = getActiveWorkspaceTarget(target)
    try {
      const updated = await api.plugin.invoke<ObservationRecord>(
        'pi-memory',
        'updateObservation',
        { ...resolved, ...input }
      )
      await get().fetchSnapshot(resolved)
      useAppStore.getState().pushToast(`已更新记忆 #${input.id}`, 'success', 'PI-Memory')
      return updated
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `更新记忆失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
      return null
    }
  },

  togglePin: async (id, target) => {
    const api = getDesktopAPI()
    if (!api) return
    const resolved = getActiveWorkspaceTarget(target)
    try {
      await api.plugin.invoke('pi-memory', 'togglePin', { id, ...resolved })
      await get().fetchSnapshot(resolved)
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `切换置顶失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
  },

  deleteObservation: async (id, target) => {
    const api = getDesktopAPI()
    if (!api) return
    const resolved = getActiveWorkspaceTarget(target)
    try {
      await api.plugin.invoke('pi-memory', 'deleteObservation', { id, ...resolved })
      await get().fetchSnapshot(resolved)
      const q = get().searchQuery.trim()
      if (q) void get().runSearch(q, resolved)
      useAppStore.getState().pushToast(`已删除记忆 #${id}`, 'info', 'PI-Memory')
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `删除记忆失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
  },

  deleteSummary: async (id, target) => {
    const api = getDesktopAPI()
    if (!api) return
    const resolved = getActiveWorkspaceTarget(target)
    try {
      await api.plugin.invoke('pi-memory', 'deleteSummary', { id, ...resolved })
      await get().fetchSnapshot(resolved)
      useAppStore.getState().pushToast('已删除会话接续摘要', 'info', 'PI-Memory')
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `删除摘要失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
  },

  updateConfig: async (patch) => {
    const api = getDesktopAPI()
    if (!api) {
      set((s) => ({ config: { ...s.config, ...patch } }))
      return
    }
    try {
      const next = await api.plugin.invoke<PiMemoryConfig>(
        'pi-memory',
        'updateConfig',
        patch
      )
      if (next) {
        set((s) => ({
          config: next,
          stats: { ...s.stats, injectTokenBudget: next.injectTokenBudget }
        }))
      }
      await get().fetchSnapshot()
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `保存 PI-Memory 配置失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
  },

  testCompressionModel: async () => {
    const api = getDesktopAPI()
    if (!api) {
      return { ok: false, latencyMs: 0, error: '仅在 Electron 桌面端模式下可用' }
    }
    try {
      return await api.plugin.invoke<TestCompressionModelResult>(
        'pi-memory',
        'testCompressionModel'
      )
    } catch (err) {
      return {
        ok: false,
        latencyMs: 0,
        error: err instanceof Error ? err.message : String(err)
      }
    }
  },

  exportMarkdown: async (target) => {
    const api = getDesktopAPI()
    if (!api) return null
    const resolved = getActiveWorkspaceTarget(target)
    try {
      return await api.plugin.invoke<{
        projectKey: string
        workspaceName: string
        markdown: string
      }>('pi-memory', 'exportMarkdown', resolved)
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `导出失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
      return null
    }
  },

  rebuildFts: async () => {
    const api = getDesktopAPI()
    if (!api) return null
    try {
      const res = await api.plugin.invoke<{ ok: boolean; indexedCount: number }>(
        'pi-memory',
        'rebuildFts'
      )
      useAppStore
        .getState()
        .pushToast(
          `已重建 FTS5 双轨索引（共 ${res.indexedCount} 条记忆）`,
          'success',
          'PI-Memory'
        )
      return res.indexedCount
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `重建索引失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
      return null
    }
  },

  clearProjectMemory: async (target) => {
    const api = getDesktopAPI()
    if (!api) return
    const resolved = getActiveWorkspaceTarget(target)
    try {
      const res = await api.plugin.invoke<{
        deletedObservations: number
        deletedSummaries: number
      }>('pi-memory', 'clearProjectMemory', resolved)
      await get().fetchSnapshot(resolved)
      useAppStore
        .getState()
        .pushToast(
          `已清空当前工作区记忆（删除 ${res.deletedObservations} 条记忆与 ${res.deletedSummaries} 条摘要）`,
          'info',
          'PI-Memory'
        )
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `清空失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
  },

  clearFailedJobs: async () => {
    const api = getDesktopAPI()
    if (!api) return
    try {
      const res = await api.plugin.invoke<{ cleared: number }>(
        'pi-memory',
        'clearFailedJobs'
      )
      useAppStore
        .getState()
        .pushToast(`已清理 ${res.cleared} 条历史失败任务`, 'info', 'PI-Memory')
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `清理队列失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
  },

  retryFailedJobs: async () => {
    const api = getDesktopAPI()
    if (!api) return
    try {
      const res = await api.plugin.invoke<{ retried: number }>(
        'pi-memory',
        'retryFailedJobs'
      )
      useAppStore
        .getState()
        .pushToast(`已重新入队 ${res.retried} 条失败任务`, 'info', 'PI-Memory')
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `重试失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
  },

  syncQueueStatus: (queue) => {
    set((s) => ({
      stats: {
        ...s.stats,
        queue
      }
    }))
  },

  syncConfigUpdated: (config) => {
    set((s) => ({
      config,
      stats: {
        ...s.stats,
        injectTokenBudget: config.injectTokenBudget
      }
    }))
  },

  syncMemoryUpdated: (payload) => {
    if (payload.stats && (!get().projectKey || payload.projectKey === get().projectKey)) {
      set({ stats: payload.stats })
    }
    void get().fetchSnapshot()
  }
}))
