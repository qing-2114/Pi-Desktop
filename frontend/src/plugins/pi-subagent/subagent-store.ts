import { create } from 'zustand'
import type {
  SubagentConfigPatch,
  SubagentPluginConfig,
  SubagentPluginSnapshot,
  SubagentRoleConfig,
  SubagentRunRecord,
  SubagentRunsRemovedEvent,
  SubagentRunUpsertEvent
} from '@shared/pi-subagent-types'
import type { AppEvent } from '@shared/protocol'
import type {
  AssistantBlock,
  AssistantMessage,
  ChatMessage,
  ModelInfo,
  SessionDetail,
  SystemNoticeMessage,
  ThinkingLevel
} from '@/types/models'
import type { PendingDeltaItem } from '@/stores/app-store'
import { stripLiveCompactionNotices, useAppStore } from '@/stores/app-store'
import { MOCK_SUBAGENT_FIXTURE } from '@/mock/seed'
import { getDesktopAPI, isElectronRuntime } from '@/services/desktop-client'

const DEFAULT_CONFIG: SubagentPluginConfig = {
  maxConcurrency: 4,
  maxParallelTasks: 8,
  agentScope: 'both',
  inheritParentModel: true,
  customAgents: []
}

const FALLBACK_BUILTIN_ROLES: SubagentRoleConfig[] = [
  {
    name: 'scout',
    description:
      '快速代码库侦察专家（只读）：高效定位目标文件、核心符号、类型契约与调用链，输出高密度结构化上下文供主 Agent 或下游 Agent 直接上手。',
    tools: ['read', 'grep', 'find', 'ls', 'bash'],
    source: 'builtin',
    systemPrompt: ''
  },
  {
    name: 'planner',
    description:
      '架构与方案规划专家（只读）：基于真实代码现状与约束制定可落地、分步骤、低风险的实施方案、文件变更清单与验收标准。',
    tools: ['read', 'grep', 'find', 'ls'],
    source: 'builtin',
    systemPrompt: ''
  },
  {
    name: 'worker',
    description:
      '通用全能执行专家：具备完整读写与命令执行能力，在独立上下文中自主完成编码实现、重构、缺陷修复、测试与构建验证。',
    source: 'builtin',
    systemPrompt: ''
  },
  {
    name: 'reviewer',
    description:
      '代码审查与安全审计专家（只读）：聚焦正确性、并发竞态、边界条件、类型契约、性能与安全隐患，给出带精确行号与修复建议的分级审查报告。',
    tools: ['read', 'grep', 'find', 'ls', 'bash'],
    source: 'builtin',
    systemPrompt: ''
  },
  {
    name: 'researcher',
    description:
      '深度调研与根因分析专家（只读）：擅长复杂问题根因定位、底层源码/依赖剖析、跨模块机制梳理与技术方案权衡对比。',
    tools: ['read', 'grep', 'find', 'ls', 'bash'],
    source: 'builtin',
    systemPrompt: ''
  }
]

interface SubagentState {
  loaded: boolean
  config: SubagentPluginConfig
  agents: SubagentRoleConfig[]
  runsById: Record<string, SubagentRunRecord>
  sessionsById: Record<string, SessionDetail>
  /** Maps parentSessionId -> currently viewed subagentSessionId (or null for main session) */
  viewingSubagentByParent: Record<string, string | null>

  fetchSnapshot: (cwd?: string) => Promise<void>
  syncRunUpsert: (payload: SubagentRunUpsertEvent) => void
  syncRunsRemoved: (payload: SubagentRunsRemovedEvent) => void
  syncConfigUpdated: (payload: {
    config: SubagentPluginConfig
    agents: SubagentRoleConfig[]
  }) => void

  hasSubagentSessionId: (sessionId: string) => boolean
  openSubagent: (parentSessionId: string, subagentId: string) => Promise<void>
  closeSubagent: (parentSessionId: string) => void

  setSubagentModel: (subagentId: string, model: ModelInfo) => void
  setSubagentThinking: (subagentId: string, level: ThinkingLevel) => void
  clearPendingUIRequest: (requestId: string) => void

  updateConfig: (patch: SubagentConfigPatch, cwd?: string) => Promise<void>
  upsertCustomAgent: (
    agent: Partial<SubagentRoleConfig>,
    cwd?: string
  ) => Promise<boolean>
  deleteCustomAgent: (name: string, cwd?: string) => Promise<void>
  abortRun: (subagentId: string) => Promise<void>
  dismissRun: (subagentId: string) => Promise<void>
  clearCompletedRuns: (parentSessionId: string) => Promise<void>

  applySubagentDeltaBatch: (deltas: PendingDeltaItem[]) => void
  applySubagentBackendEvent: (event: AppEvent) => void
}

const isLiveRuntime = isElectronRuntime()
const initialMockRuns: Record<string, SubagentRunRecord> = {}
if (!isLiveRuntime) {
  for (const r of MOCK_SUBAGENT_FIXTURE.runs) {
    initialMockRuns[r.id] = r
  }
}

function isSessionStreamingLike(sess: SessionDetail | undefined): boolean {
  return Boolean(
    sess &&
      (sess.status === 'streaming' ||
        sess.status === 'waiting_ui' ||
        sess.status === 'compacting')
  )
}

function hasOpenAssistantMessage(sess: SessionDetail): boolean {
  const last = sess.messages[sess.messages.length - 1]
  return Boolean(last && last.role === 'assistant' && !last.completedAt)
}

function countToolCallBlocks(sess: SessionDetail): number {
  let count = 0
  for (const m of sess.messages) {
    if (m.role !== 'assistant') continue
    for (const b of m.blocks) {
      if (b.type === 'tool_call') count++
    }
  }
  return count
}

function measureSessionProgress(sess: SessionDetail): {
  messages: number
  blocks: number
  chars: number
} {
  let blocks = 0
  let chars = 0
  for (const m of sess.messages) {
    if (m.role === 'assistant') {
      blocks += m.blocks.length
      for (const b of m.blocks) {
        if (b.type === 'text' || b.type === 'thinking') {
          chars += b.content.length
        } else if (b.type === 'tool_call') {
          chars += (b.resultText?.length ?? 0) + (b.partialOutput?.length ?? 0)
        } else if (b.type === 'error') {
          chars += b.message.length
        }
      }
    } else {
      chars += m.content.length
    }
  }
  return { messages: sess.messages.length, blocks, chars }
}

function compareSessionProgress(
  a: { messages: number; blocks: number; chars: number },
  b: { messages: number; blocks: number; chars: number }
): number {
  if (a.messages !== b.messages) return a.messages - b.messages
  if (a.blocks !== b.blocks) return a.blocks - b.blocks
  return a.chars - b.chars
}

function createFallbackSubagentSession(
  sessionId: string,
  run?: SubagentRunRecord
): SessionDetail {
  const now = Date.now()
  return {
    id: sessionId,
    workspaceId: '',
    cwd: run?.cwd ?? '',
    title: run ? `[${run.agentName}] ${run.title}` : 'Subagent',
    status:
      run?.status === 'running' || run?.status === 'pending' ? 'streaming' : 'idle',
    model: run?.model,
    thinkingLevel: 'medium',
    messageCount: 0,
    createdAt: run?.createdAt ?? now,
    updatedAt: now,
    messages: [],
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      contextUsed: 0,
      contextWindow: 200000
    },
    pendingUIRequest: null,
    queuedMessages: [],
    backgroundTasks: [],
    statusText: run?.lastActivity ?? 'Ready'
  }
}

function mergeMetadataOntoExisting(
  existing: SessionDetail,
  incoming: SessionDetail
): SessionDetail {
  const incomingTokens =
    incoming.usage.inputTokens + incoming.usage.outputTokens
  const existingTokens =
    existing.usage.inputTokens + existing.usage.outputTokens
  return {
    ...existing,
    workspaceId: existing.workspaceId || incoming.workspaceId,
    cwd: existing.cwd || incoming.cwd,
    title:
      existing.title && existing.title !== 'Subagent'
        ? existing.title
        : incoming.title || existing.title,
    model: existing.model ?? incoming.model,
    thinkingLevel: existing.thinkingLevel || incoming.thinkingLevel,
    createdAt: existing.createdAt || incoming.createdAt,
    updatedAt: Math.max(existing.updatedAt, incoming.updatedAt),
    usage: incomingTokens > existingTokens ? incoming.usage : existing.usage,
    pendingUIRequest: existing.pendingUIRequest ?? incoming.pendingUIRequest,
    queuedMessages:
      existing.queuedMessages && existing.queuedMessages.length > 0
        ? existing.queuedMessages
        : incoming.queuedMessages,
    backgroundTasks:
      existing.backgroundTasks && existing.backgroundTasks.length > 0
        ? existing.backgroundTasks
        : incoming.backgroundTasks
  }
}

function mergeSessionSnapshot(
  existing: SessionDetail | undefined,
  incoming: SessionDetail,
  runStatus?: SubagentRunRecord['status']
): SessionDetail {
  if (!existing) return incoming

  const existingActive =
    isSessionStreamingLike(existing) || hasOpenAssistantMessage(existing)
  const incomingActive =
    isSessionStreamingLike(incoming) || hasOpenAssistantMessage(incoming)
  const isRunTerminal =
    runStatus === 'completed' ||
    runStatus === 'failed' ||
    runStatus === 'aborted'
  const progressDiff = compareSessionProgress(
    measureSessionProgress(incoming),
    measureSessionProgress(existing)
  )
  const adoptIncoming = (): SessionDetail => ({
    ...incoming,
    pendingUIRequest: existing.pendingUIRequest ?? incoming.pendingUIRequest
  })

  if (isRunTerminal && !incomingActive) {
    if (progressDiff >= 0 || existingActive) {
      return adoptIncoming()
    }
    return mergeMetadataOntoExisting(existing, incoming)
  }

  if (existingActive) {
    if (incomingActive) {
      if (
        progressDiff > 0 ||
        (!hasOpenAssistantMessage(existing) && hasOpenAssistantMessage(incoming))
      ) {
        return adoptIncoming()
      }
      return mergeMetadataOntoExisting(existing, incoming)
    }
    return mergeMetadataOntoExisting(existing, incoming)
  }

  if (incomingActive || progressDiff >= 0) {
    return adoptIncoming()
  }
  return mergeMetadataOntoExisting(existing, incoming)
}

function findAssistantMessageIndex(
  messages: ChatMessage[],
  messageId: string
): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role === 'assistant' && m.id === messageId) return i
  }
  return -1
}

function ensureAssistantMessage(
  messages: ChatMessage[],
  messageId: string,
  model?: SessionDetail['model'],
  createdAt?: number
): { messages: ChatMessage[]; index: number } {
  const existingIdx = findAssistantMessageIndex(messages, messageId)
  if (existingIdx !== -1) {
    return { messages, index: existingIdx }
  }
  const created: AssistantMessage = {
    id: messageId,
    role: 'assistant',
    model,
    blocks: [],
    createdAt: createdAt ?? Date.now()
  }
  return {
    messages: [...messages, created],
    index: messages.length
  }
}

export const useSubagentStore = create<SubagentState>((set, get) => ({
  loaded: !isLiveRuntime,
  config: DEFAULT_CONFIG,
  agents: FALLBACK_BUILTIN_ROLES,
  runsById: initialMockRuns,
  sessionsById: isLiveRuntime ? {} : { ...MOCK_SUBAGENT_FIXTURE.sessions },
  viewingSubagentByParent: {},

  fetchSnapshot: async (cwd) => {
    const api = getDesktopAPI()
    if (!api) {
      set({ loaded: true })
      return
    }
    try {
      const snap = await api.plugin.invoke<SubagentPluginSnapshot>(
        'pi-subagent',
        'getSnapshot',
        { cwd }
      )
      if (!snap) return
      const nextRuns: Record<string, SubagentRunRecord> = {}
      for (const run of snap.runs ?? []) {
        nextRuns[run.id] = run
      }
      set((s) => {
        const nextSessions: Record<string, SessionDetail> = { ...s.sessionsById }
        for (const [id, incoming] of Object.entries(snap.sessions ?? {})) {
          nextSessions[id] = mergeSessionSnapshot(
            nextSessions[id],
            incoming,
            nextRuns[id]?.status
          )
        }
        return {
          loaded: true,
          config: snap.config ?? s.config,
          agents: snap.agents ?? s.agents,
          runsById: nextRuns,
          sessionsById: nextSessions
        }
      })
    } catch {
      set({ loaded: true })
    }
  },

  syncRunUpsert: (payload) => {
    if (!payload?.run) return
    const { run, session } = payload
    set((s) => {
      const nextSessions = { ...s.sessionsById }
      if (session) {
        nextSessions[run.id] = mergeSessionSnapshot(
          nextSessions[run.id],
          session,
          run.status
        )
      }
      return {
        runsById: {
          ...s.runsById,
          [run.id]: run
        },
        sessionsById: nextSessions
      }
    })
  },

  syncRunsRemoved: (payload) => {
    if (!payload?.runIds?.length) return
    const removedSet = new Set(payload.runIds)
    set((s) => {
      const nextRuns = { ...s.runsById }
      const nextSessions = { ...s.sessionsById }
      const nextViewing = { ...s.viewingSubagentByParent }

      for (const id of removedSet) {
        delete nextRuns[id]
        delete nextSessions[id]
      }
      for (const [parentId, viewedId] of Object.entries(nextViewing)) {
        if (viewedId && removedSet.has(viewedId)) {
          nextViewing[parentId] = null
        }
      }
      return {
        runsById: nextRuns,
        sessionsById: nextSessions,
        viewingSubagentByParent: nextViewing
      }
    })
  },

  syncConfigUpdated: (payload) => {
    if (!payload) return
    set((s) => ({
      config: payload.config ?? s.config,
      agents: payload.agents ?? s.agents
    }))
  },

  hasSubagentSessionId: (sessionId) => {
    if (!sessionId) return false
    const s = get()
    return (
      Boolean(s.sessionsById[sessionId]) ||
      Boolean(s.runsById[sessionId]) ||
      sessionId.startsWith('subagent-')
    )
  },

  openSubagent: async (parentSessionId, subagentId) => {
    set((s) => ({
      viewingSubagentByParent: {
        ...s.viewingSubagentByParent,
        [parentSessionId]: subagentId
      }
    }))

    // Hydrate or safely re-sync when missing or potentially stale
    const state = get()
    const existing = state.sessionsById[subagentId]
    const run = state.runsById[subagentId]
    const needsSync =
      !existing ||
      existing.messages.length === 0 ||
      Boolean(
        run &&
          ((run.status === 'running' &&
            (!isSessionStreamingLike(existing) ||
              !hasOpenAssistantMessage(existing))) ||
            (run.status !== 'running' &&
              run.status !== 'pending' &&
              isSessionStreamingLike(existing)) ||
            run.toolCallCount > countToolCallBlocks(existing))
      )
    const api = getDesktopAPI()
    if (needsSync && api) {
      try {
        const detail = await api.plugin.invoke<SessionDetail>(
          'pi-subagent',
          'getRunSession',
          { sessionId: subagentId }
        )
        if (detail) {
          set((s) => ({
            sessionsById: {
              ...s.sessionsById,
              [subagentId]: mergeSessionSnapshot(
                s.sessionsById[subagentId],
                detail,
                s.runsById[subagentId]?.status
              )
            }
          }))
        }
      } catch {
        // ignore fetch errors
      }
    }
  },

  closeSubagent: (parentSessionId) => {
    set((s) => ({
      viewingSubagentByParent: {
        ...s.viewingSubagentByParent,
        [parentSessionId]: null
      }
    }))
  },

  setSubagentModel: (subagentId, model) => {
    set((s) => {
      const existing = s.sessionsById[subagentId]
      if (!existing) return s
      const nextModel = { provider: model.provider, id: model.id, name: model.name }
      const nextRuns = s.runsById[subagentId]
        ? {
            ...s.runsById,
            [subagentId]: {
              ...s.runsById[subagentId],
              model: nextModel
            }
          }
        : s.runsById
      return {
        runsById: nextRuns,
        sessionsById: {
          ...s.sessionsById,
          [subagentId]: {
            ...existing,
            model: nextModel
          }
        }
      }
    })
    const api = getDesktopAPI()
    if (api) {
      void api.session
        .setModel(subagentId, model.providerId ?? model.provider, model.id)
        .catch(() => {})
    }
  },

  setSubagentThinking: (subagentId, level) => {
    set((s) => {
      const existing = s.sessionsById[subagentId]
      if (!existing) return s
      return {
        sessionsById: {
          ...s.sessionsById,
          [subagentId]: {
            ...existing,
            thinkingLevel: level
          }
        }
      }
    })
    const api = getDesktopAPI()
    if (api) {
      void api.session.setThinking(subagentId, level).catch(() => {})
    }
  },

  clearPendingUIRequest: (requestId) => {
    set((s) => {
      let changed = false
      const nextSessions = { ...s.sessionsById }
      for (const [id, sess] of Object.entries(nextSessions)) {
        if (sess.pendingUIRequest?.requestId === requestId) {
          changed = true
          nextSessions[id] = {
            ...sess,
            pendingUIRequest: null,
            status: sess.status === 'waiting_ui' ? 'streaming' : sess.status
          }
        }
      }
      return changed ? { sessionsById: nextSessions } : s
    })
  },

  updateConfig: async (patch, cwd) => {
    const api = getDesktopAPI()
    if (!api) {
      set((s) => ({ config: { ...s.config, ...patch } }))
      return
    }
    try {
      const snap = await api.plugin.invoke<SubagentPluginSnapshot>(
        'pi-subagent',
        'updateConfig',
        { ...patch, cwd }
      )
      if (snap) {
        set((s) => ({
          config: snap.config ?? s.config,
          agents: snap.agents ?? s.agents
        }))
      }
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `保存 Subagent 配置失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
  },

  upsertCustomAgent: async (agent, cwd) => {
    const api = getDesktopAPI()
    if (!api) {
      useAppStore.getState().pushToast('自定义角色需在桌面端运行环境下保存', 'warning')
      return false
    }
    try {
      const snap = await api.plugin.invoke<SubagentPluginSnapshot>(
        'pi-subagent',
        'upsertCustomAgent',
        { agent, cwd }
      )
      if (snap) {
        set((s) => ({
          config: snap.config ?? s.config,
          agents: snap.agents ?? s.agents
        }))
      }
      useAppStore.getState().pushToast(`已保存 Agent 角色「${agent.name}」`, 'success')
      return true
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `保存角色失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
      return false
    }
  },

  deleteCustomAgent: async (name, cwd) => {
    const api = getDesktopAPI()
    if (!api) return
    try {
      const snap = await api.plugin.invoke<SubagentPluginSnapshot>(
        'pi-subagent',
        'deleteCustomAgent',
        { name, cwd }
      )
      if (snap) {
        set((s) => ({
          config: snap.config ?? s.config,
          agents: snap.agents ?? s.agents
        }))
      }
      useAppStore.getState().pushToast(`已删除自定义角色「${name}」`, 'info')
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `删除角色失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
  },

  abortRun: async (subagentId) => {
    const api = getDesktopAPI()
    if (!api) {
      set((s) => {
        const run = s.runsById[subagentId]
        const sess = s.sessionsById[subagentId]
        return {
          runsById: run
            ? {
                ...s.runsById,
                [subagentId]: {
                  ...run,
                  status: 'aborted',
                  endedAt: Date.now(),
                  lastActivity: '已中止'
                }
              }
            : s.runsById,
          sessionsById: sess
            ? {
                ...s.sessionsById,
                [subagentId]: {
                  ...sess,
                  status: 'idle',
                  statusText: '已中止'
                }
              }
            : s.sessionsById
        }
      })
      useAppStore.getState().pushToast('已中止该 Subagent 执行', 'warning')
      return
    }
    try {
      await api.plugin.invoke('pi-subagent', 'abortRun', { sessionId: subagentId })
      useAppStore.getState().pushToast('已中止该 Subagent 执行', 'warning')
    } catch (err) {
      useAppStore
        .getState()
        .pushToast(
          `中止失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
    }
  },

  dismissRun: async (subagentId) => {
    const api = getDesktopAPI()
    if (api) {
      await api.plugin
        .invoke('pi-subagent', 'dismissRun', { sessionId: subagentId })
        .catch(() => {})
    }
    get().syncRunsRemoved({ runIds: [subagentId] })
  },

  clearCompletedRuns: async (parentSessionId) => {
    const api = getDesktopAPI()
    if (api) {
      await api.plugin
        .invoke('pi-subagent', 'clearCompletedRuns', { parentSessionId })
        .catch(() => {})
    } else {
      const completedIds = Object.values(get().runsById)
        .filter(
          (r) =>
            r.parentSessionId === parentSessionId &&
            r.status !== 'running' &&
            r.status !== 'pending'
        )
        .map((r) => r.id)
      get().syncRunsRemoved({ runIds: completedIds, parentSessionId })
    }
  },

  applySubagentDeltaBatch: (deltas) => {
    if (deltas.length === 0) return
    set((s) => {
      const nextSessions = { ...s.sessionsById }
      let changed = false

      const grouped = new Map<
        string,
        Map<string, Map<string, { blockType: 'thinking' | 'text'; text: string }>>
      >()
      const sessionsWithNonEmptyDelta = new Set<string>()
      for (const d of deltas) {
        if (d.delta.length > 0) {
          sessionsWithNonEmptyDelta.add(d.sessionId)
        }
        let msgMap = grouped.get(d.sessionId)
        if (!msgMap) {
          msgMap = new Map()
          grouped.set(d.sessionId, msgMap)
        }
        let blkMap = msgMap.get(d.messageId)
        if (!blkMap) {
          blkMap = new Map()
          msgMap.set(d.messageId, blkMap)
        }
        const prev = blkMap.get(d.blockId)
        if (prev) prev.text += d.delta
        else blkMap.set(d.blockId, { blockType: d.blockType, text: d.delta })
      }

      for (const [sessionId, msgMap] of grouped.entries()) {
        const sess =
          nextSessions[sessionId] ??
          createFallbackSubagentSession(sessionId, s.runsById[sessionId])
        changed = true
        const baseMessages = sessionsWithNonEmptyDelta.has(sessionId)
          ? stripLiveCompactionNotices(sess.messages)
          : sess.messages
        let nextMessages = [...baseMessages]

        for (const [messageId, blkMap] of msgMap.entries()) {
          const ensured = ensureAssistantMessage(
            nextMessages,
            messageId,
            sess.model
          )
          nextMessages = ensured.messages
          const target = nextMessages[ensured.index] as AssistantMessage
          const existingIds = new Set(target.blocks.map((b) => b.blockId))
          const nextBlocks = target.blocks.map((b) => {
            const item = blkMap.get(b.blockId)
            if (!item) return b
            if (b.type === 'thinking' || b.type === 'text') {
              return { ...b, content: b.content + item.text, isStreaming: true }
            }
            return b
          })

          for (const [blockId, item] of blkMap.entries()) {
            if (!existingIds.has(blockId)) {
              nextBlocks.push({
                type: item.blockType,
                blockId,
                content: item.text,
                isStreaming: true
              })
            }
          }

          nextMessages[ensured.index] = {
            ...target,
            completedAt: undefined,
            blocks: nextBlocks
          }
        }

        nextSessions[sessionId] = {
          ...sess,
          status: sess.status === 'idle' ? 'streaming' : sess.status,
          messages: nextMessages,
          messageCount: nextMessages.length,
          updatedAt: Date.now()
        }
      }

      return changed ? { sessionsById: nextSessions } : s
    })
  },

  applySubagentBackendEvent: (event) => {
    if (!('sessionId' in event) || !event.sessionId) return
    const targetSessionId = event.sessionId

    const updateSession = (
      updater: (sess: SessionDetail) => SessionDetail,
      createIfMissing = true
    ) => {
      set((s) => {
        const existing =
          s.sessionsById[targetSessionId] ??
          (createIfMissing
            ? createFallbackSubagentSession(
                targetSessionId,
                s.runsById[targetSessionId]
              )
            : undefined)
        if (!existing) return s
        return {
          sessionsById: {
            ...s.sessionsById,
            [targetSessionId]: updater(existing)
          }
        }
      })
    }

    const updateAssistantBlock = (
      messageId: string,
      blockId: string,
      fn: (b: AssistantBlock) => AssistantBlock,
      dismissCompactionNotice = false
    ) => {
      updateSession((sess) => {
        const baseMessages = dismissCompactionNotice
          ? stripLiveCompactionNotices(sess.messages)
          : sess.messages
        let matched = false
        let nextMessages = baseMessages.map((m) => {
          if (m.role !== 'assistant' || m.id !== messageId) return m
          const hasBlock = m.blocks.some((b) => b.blockId === blockId)
          if (!hasBlock) return m
          matched = true
          return {
            ...m,
            blocks: m.blocks.map((b) => (b.blockId === blockId ? fn(b) : b))
          }
        })
        if (!matched) {
          nextMessages = baseMessages.map((m) => {
            if (m.role !== 'assistant') return m
            if (!m.blocks.some((b) => b.blockId === blockId)) return m
            return {
              ...m,
              blocks: m.blocks.map((b) => (b.blockId === blockId ? fn(b) : b))
            }
          })
        }
        return {
          ...sess,
          messages: nextMessages,
          ...(baseMessages !== sess.messages
            ? { messageCount: nextMessages.length }
            : {})
        }
      })
    }

    switch (event.type) {
      case 'session.status':
        updateSession((sess) => ({
          ...sess,
          status: event.status,
          statusText: event.statusText ?? sess.statusText
        }))
        break

      case 'session.title':
        updateSession((sess) => ({
          ...sess,
          title: event.title
        }))
        break

      case 'session.snapshot':
        set((s) => ({
          sessionsById: {
            ...s.sessionsById,
            [targetSessionId]: event.session
          }
        }))
        break

      case 'session.queue':
        updateSession((sess) => ({
          ...sess,
          queuedMessages: event.queue
        }))
        break

      case 'message.user':
        updateSession((sess) => ({
          ...sess,
          messages: [...sess.messages, event.message],
          messageCount: sess.messages.length + 1,
          updatedAt: Date.now()
        }))
        break

      case 'message.system':
        updateSession((sess) => ({
          ...sess,
          messages: [...sess.messages, event.message],
          messageCount: sess.messages.length + 1,
          updatedAt: Date.now()
        }))
        break

      case 'turn.start':
        updateSession((sess) => {
          const existingIdx = findAssistantMessageIndex(
            sess.messages,
            event.messageId
          )
          if (existingIdx !== -1) {
            const nextMessages = [...sess.messages]
            const existingMsg = nextMessages[existingIdx] as AssistantMessage
            nextMessages[existingIdx] = {
              ...existingMsg,
              model: event.model ?? existingMsg.model ?? sess.model,
              completedAt: undefined
            }
            return {
              ...sess,
              status: sess.status === 'idle' ? 'streaming' : sess.status,
              messages: nextMessages,
              messageCount: nextMessages.length,
              updatedAt: Date.now()
            }
          }
          const msg: AssistantMessage = {
            id: event.messageId,
            role: 'assistant',
            model: event.model ?? sess.model,
            blocks: [],
            createdAt: Date.now()
          }
          return {
            ...sess,
            status: sess.status === 'idle' ? 'streaming' : sess.status,
            messages: [...sess.messages, msg],
            messageCount: sess.messages.length + 1,
            updatedAt: Date.now()
          }
        })
        break

      case 'turn.end':
        updateSession((sess) => {
          const nextMessages = sess.messages.flatMap((m) => {
            if (m.role !== 'assistant' || m.id !== event.messageId) return [m]
            if (m.blocks.length === 0) return []
            return [
              {
                ...m,
                completedAt: Date.now(),
                blocks: m.blocks.map((b) => {
                  if (b.type === 'thinking' || b.type === 'text') {
                    return { ...b, isStreaming: false }
                  }
                  if (b.type === 'tool_call' && b.status === 'running') {
                    return { ...b, status: 'aborted' as const, endedAt: Date.now() }
                  }
                  return b
                })
              }
            ]
          })
          return {
            ...sess,
            updatedAt: Date.now(),
            messages: nextMessages,
            messageCount: nextMessages.length
          }
        })
        break

      case 'assistant.block.start':
        updateSession((sess) => {
          const baseMessages = stripLiveCompactionNotices(sess.messages)
          const ensured = ensureAssistantMessage(
            [...baseMessages],
            event.messageId,
            sess.model,
            event.timestamp
          )
          const nextMessages = ensured.messages
          const target = nextMessages[ensured.index] as AssistantMessage
          const hasExisting = target.blocks.some(
            (b) => b.blockId === event.blockId
          )
          if (!hasExisting) {
            nextMessages[ensured.index] = {
              ...target,
              completedAt: undefined,
              blocks: [
                ...target.blocks,
                {
                  type: event.blockType,
                  blockId: event.blockId,
                  content: '',
                  isStreaming: true
                }
              ]
            }
          }
          return {
            ...sess,
            status: sess.status === 'idle' ? 'streaming' : sess.status,
            messages: nextMessages,
            messageCount: nextMessages.length,
            updatedAt: Date.now()
          }
        })
        break

      case 'assistant.block.end':
        updateAssistantBlock(event.messageId, event.blockId, (b) => {
          if (b.type === 'thinking') {
            return {
              ...b,
              isStreaming: false,
              durationMs: event.durationMs ?? b.durationMs
            }
          }
          if (b.type === 'text') {
            return { ...b, isStreaming: false }
          }
          return b
        })
        break

      case 'tool.start':
        updateSession((sess) => {
          const baseMessages = stripLiveCompactionNotices(sess.messages)
          const ensured = ensureAssistantMessage(
            [...baseMessages],
            event.messageId,
            sess.model,
            event.timestamp
          )
          const nextMessages = ensured.messages
          const target = nextMessages[ensured.index] as AssistantMessage
          const existingBlockIdx = target.blocks.findIndex(
            (b) =>
              b.blockId === event.blockId ||
              (b.type === 'tool_call' && b.toolCallId === event.toolCallId)
          )
          const nextBlocks =
            existingBlockIdx !== -1
              ? target.blocks.map((b, i) =>
                  i === existingBlockIdx && b.type === 'tool_call'
                    ? {
                        ...b,
                        blockId: event.blockId,
                        toolName: event.toolName,
                        args: event.args,
                        status: 'running' as const
                      }
                    : b
                )
              : [
                  ...target.blocks,
                  {
                    type: 'tool_call' as const,
                    blockId: event.blockId,
                    toolCallId: event.toolCallId,
                    toolName: event.toolName,
                    args: event.args,
                    status: 'running' as const,
                    partialOutput: '',
                    startedAt: event.timestamp
                  }
                ]
          nextMessages[ensured.index] = {
            ...target,
            completedAt: undefined,
            blocks: nextBlocks
          }
          return {
            ...sess,
            status: sess.status === 'idle' ? 'streaming' : sess.status,
            messages: nextMessages,
            messageCount: nextMessages.length,
            updatedAt: Date.now()
          }
        })
        break

      case 'tool.update':
        updateSession((sess) => {
          const baseMessages = event.partialOutput
            ? stripLiveCompactionNotices(sess.messages)
            : sess.messages
          const matchesTool = (b: AssistantBlock) =>
            b.type === 'tool_call' &&
            (b.blockId === event.blockId || b.toolCallId === event.toolCallId)
          const applyUpdate = (b: AssistantBlock): AssistantBlock => {
            if (b.type !== 'tool_call') return b
            return {
              ...b,
              partialOutput:
                event.mode === 'append'
                  ? `${b.partialOutput ?? ''}${event.partialOutput}`
                  : event.partialOutput
            }
          }

          let updated = false
          let nextMessages = baseMessages.map((m) => {
            if (m.role !== 'assistant' || m.id !== event.messageId) return m
            if (!m.blocks.some(matchesTool)) return m
            updated = true
            return {
              ...m,
              blocks: m.blocks.map((b) => (matchesTool(b) ? applyUpdate(b) : b))
            }
          })

          if (!updated) {
            nextMessages = baseMessages.map((m) => {
              if (m.role !== 'assistant' || !m.blocks.some(matchesTool)) return m
              updated = true
              return {
                ...m,
                blocks: m.blocks.map((b) => (matchesTool(b) ? applyUpdate(b) : b))
              }
            })
          }

          if (!updated) {
            const ensured = ensureAssistantMessage(
              [...baseMessages],
              event.messageId,
              sess.model,
              event.timestamp
            )
            nextMessages = ensured.messages
            const target = nextMessages[ensured.index] as AssistantMessage
            nextMessages[ensured.index] = {
              ...target,
              completedAt: undefined,
              blocks: [
                ...target.blocks,
                {
                  type: 'tool_call',
                  blockId: event.blockId,
                  toolCallId: event.toolCallId,
                  toolName: 'tool',
                  args: {},
                  status: 'running',
                  partialOutput: event.partialOutput,
                  startedAt: event.timestamp
                }
              ]
            }
          }

          return {
            ...sess,
            status: sess.status === 'idle' ? 'streaming' : sess.status,
            messages: nextMessages,
            messageCount: nextMessages.length,
            updatedAt: Date.now()
          }
        })
        break

      case 'tool.end':
        updateSession((sess) => {
          const matchesTool = (b: AssistantBlock) =>
            b.type === 'tool_call' &&
            (b.blockId === event.blockId || b.toolCallId === event.toolCallId)
          const applyEnd = (b: AssistantBlock): AssistantBlock => {
            if (b.type !== 'tool_call') return b
            return {
              ...b,
              status: event.status,
              result: event.result,
              resultText: event.resultText,
              isError: event.isError,
              meta: event.meta,
              endedAt: event.timestamp
            }
          }

          let updated = false
          let nextMessages = sess.messages.map((m) => {
            if (m.role !== 'assistant' || m.id !== event.messageId) return m
            if (!m.blocks.some(matchesTool)) return m
            updated = true
            return {
              ...m,
              blocks: m.blocks.map((b) => (matchesTool(b) ? applyEnd(b) : b))
            }
          })

          if (!updated) {
            nextMessages = sess.messages.map((m) => {
              if (m.role !== 'assistant' || !m.blocks.some(matchesTool)) return m
              updated = true
              return {
                ...m,
                blocks: m.blocks.map((b) => (matchesTool(b) ? applyEnd(b) : b))
              }
            })
          }

          if (!updated) {
            const ensured = ensureAssistantMessage(
              [...sess.messages],
              event.messageId,
              sess.model,
              event.timestamp
            )
            nextMessages = ensured.messages
            const target = nextMessages[ensured.index] as AssistantMessage
            nextMessages[ensured.index] = {
              ...target,
              blocks: [
                ...target.blocks,
                {
                  type: 'tool_call',
                  blockId: event.blockId,
                  toolCallId: event.toolCallId,
                  toolName: 'tool',
                  args: {},
                  status: event.status,
                  result: event.result,
                  resultText: event.resultText,
                  isError: event.isError,
                  meta: event.meta,
                  startedAt: event.timestamp,
                  endedAt: event.timestamp
                }
              ]
            }
          }

          return {
            ...sess,
            messages: nextMessages,
            messageCount: nextMessages.length,
            updatedAt: Date.now()
          }
        })
        break

      case 'session.usage':
        updateSession((sess) => ({
          ...sess,
          usage: { ...sess.usage, ...event.usage }
        }))
        break

      case 'session.compaction':
        if (event.phase === 'end') {
          const notice: SystemNoticeMessage = {
            id: `msg-sys-cmp-${event.timestamp}`,
            role: 'system',
            kind: 'compaction',
            content: event.summary
              ? `上下文压缩完成：${event.summary.slice(0, 220)}${event.summary.length > 220 ? '…' : ''}`
              : '会话上下文压缩完成。',
            createdAt: event.timestamp
          }
          updateSession((sess) => ({
            ...sess,
            messages: [...sess.messages, notice],
            messageCount: sess.messages.length + 1
          }))
        }
        break

      case 'ui.request':
        updateSession((sess) => ({
          ...sess,
          status: 'waiting_ui',
          statusText: `等待确认 · ${event.request.payload.title}`,
          pendingUIRequest: event.request
        }))
        break

      case 'ui.cancel':
        updateSession(
          (sess) =>
            sess.pendingUIRequest?.requestId === event.requestId
              ? { ...sess, pendingUIRequest: null }
              : sess,
          false
        )
        break

      case 'ui.status':
        updateSession((sess) => ({
          ...sess,
          statusText: event.text ?? 'Ready'
        }))
        break

      case 'ui.notify':
        useAppStore.getState().pushToast(event.message, event.level, event.title)
        break

      case 'session.error':
        updateSession((sess) => {
          const last = sess.messages[sess.messages.length - 1]
          if (last && last.role === 'assistant' && !last.completedAt) {
            return {
              ...sess,
              messages: sess.messages.map((m) =>
                m.id === last.id && m.role === 'assistant'
                  ? {
                      ...m,
                      blocks: [
                        ...m.blocks,
                        {
                          type: 'error',
                          blockId: `blk-err-${event.timestamp}`,
                          message: event.message,
                          code: event.code
                        }
                      ]
                    }
                  : m
              )
            }
          }
          const notice: SystemNoticeMessage = {
            id: `msg-sys-err-${event.timestamp}`,
            role: 'system',
            kind: 'warning',
            content: event.message,
            createdAt: event.timestamp
          }
          return { ...sess, messages: [...sess.messages, notice] }
        })
        break

      default:
        break
    }
  }
}))
