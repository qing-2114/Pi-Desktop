import type { PiImStatusSnapshot } from '@shared/pi-im-types'
import type {
  PiMemoryConfig,
  PiMemoryQueueStatus,
  PiMemoryStats
} from '@shared/pi-memory-types'
import type {
  SubagentPluginConfig,
  SubagentRoleConfig,
  SubagentRunsRemovedEvent,
  SubagentRunUpsertEvent
} from '@shared/pi-subagent-types'
import type { AppEvent, EditUserMessageRequest } from '@shared/protocol'
import type { Attachment } from '@/types/models'
import * as mockSimulator from '@/mock/simulator'
import { useAppStore, type PendingDeltaItem } from '@/stores/app-store'
import { useRightPanelStore } from '@/stores/right-panel-store'
import { useChecklistStore } from '@/plugins/_demo-checklist/checklist-store'
import { emitPluginEvent } from '@/plugins/event-bus'
import { isPluginEnabled } from '@/plugins/registry'
import { usePiBotStore } from '@/plugins/pi-bot/pi-bot-store'
import { usePiImStore } from '@/plugins/pi-im/pi-im-store'
import { usePiMemoryStore } from '@/plugins/pi-memory/pi-memory-store'
import { useSubagentStore } from '@/plugins/pi-subagent/subagent-store'
import { useScheduledTaskStore } from '@/stores/scheduled-task-store'
import { getDesktopAPI } from './desktop-client'

let deltaQueue: PendingDeltaItem[] = []
let rafHandle: number | null = null

function flushDeltasNow() {
  if (rafHandle !== null) {
    window.cancelAnimationFrame(rafHandle)
    rafHandle = null
  }
  if (deltaQueue.length === 0) return
  const batch = deltaQueue
  deltaQueue = []

  const rightPanel = useRightPanelStore.getState()
  const subagentStore = useSubagentStore.getState()
  const mainDeltas: PendingDeltaItem[] = []
  const sideDeltas: PendingDeltaItem[] = []
  const subagentDeltas: PendingDeltaItem[] = []

  for (const item of batch) {
    if (rightPanel.hasSideSessionId(item.sessionId)) {
      sideDeltas.push(item)
    } else if (subagentStore.hasSubagentSessionId(item.sessionId)) {
      subagentDeltas.push(item)
    } else {
      mainDeltas.push(item)
    }
  }

  if (mainDeltas.length > 0) {
    useAppStore.getState().applyDeltaBatch(mainDeltas)
  }
  if (sideDeltas.length > 0) {
    rightPanel.applySideDeltaBatch(sideDeltas)
  }
  if (subagentDeltas.length > 0) {
    subagentStore.applySubagentDeltaBatch(subagentDeltas)
  }
}

function enqueueDelta(item: PendingDeltaItem) {
  deltaQueue.push(item)
  if (rafHandle === null) {
    rafHandle = window.requestAnimationFrame(() => {
      rafHandle = null
      flushDeltasNow()
    })
  }
}

export function bootstrapDesktopRuntime(): () => void {
  const api = getDesktopAPI()
  if (!api) {
    return () => {}
  }

  let disposed = false
  let lastSeq = 0

  const unsubscribeUpdate = api.app.subscribeUpdate((nextState) => {
    if (disposed || !nextState) return
    useAppStore.getState().setUpdateState(nextState)
  })

  void api.app
    .getUpdateState()
    .then((st) => {
      if (!disposed && st) {
        useAppStore.getState().setUpdateState(st)
      }
    })
    .catch(() => {})

  const unsubscribe = api.subscribe((event: AppEvent) => {
    if (disposed) return
    if (event.type === 'worker.lifecycle') {
      if (event.state === 'ready') {
        lastSeq = 0
        const { enabledPlugins, deletedPlugins } = useAppStore.getState().settings
        if (isPluginEnabled('pi-bot', enabledPlugins, deletedPlugins)) {
          void usePiBotStore.getState().fetchSnapshot()
        }
        void useScheduledTaskStore.getState().fetchTasks()
      }
    } else if (event.seq > 0) {
      if (event.seq <= lastSeq) {
        return
      }
      lastSeq = event.seq
    }

    if (event.type === 'scheduler.updated') {
      useScheduledTaskStore.getState().syncTasks(event.tasks)
      return
    }

    if (event.type === 'assistant.delta') {
      if (event.sessionId.startsWith('pibot-')) {
        return
      }
      enqueueDelta({
        sessionId: event.sessionId,
        messageId: event.messageId,
        blockId: event.blockId,
        blockType: event.blockType,
        delta: event.delta
      })
      return
    }

    // Flush any queued text/thinking deltas before state-transition events
    if (
      event.type === 'assistant.block.end' ||
      event.type === 'tool.start' ||
      event.type === 'turn.end' ||
      event.type === 'message.user' ||
      event.type === 'session.compaction' ||
      event.type === 'session.error' ||
      event.type === 'session.snapshot'
    ) {
      flushDeltasNow()
    }

    if (event.type === 'plugin.event') {
      if (event.pluginId === 'scheduler' && event.event === 'notification.clicked') {
        const nav = (event.payload ?? {}) as {
          sessionId?: string
          workspaceId?: string
        }
        if (nav.sessionId) {
          const targetSessionId = nav.sessionId
          const appStore = useAppStore.getState()
          appStore.setActiveMainViewId(null)
          appStore.setScheduledTasksOpen(false)
          void (async () => {
            if (!useAppStore.getState().sessions[targetSessionId]) {
              try {
                const detail = await api.session.get(targetSessionId)
                useAppStore.getState().upsertAndSelectSession(detail, true)
                return
              } catch {
                return
              }
            }
            useAppStore.getState().selectSession(targetSessionId)
          })()
        }
        return
      }
      emitPluginEvent(event.pluginId, event.event, event.payload, event.sessionId)
      if (
        event.pluginId === 'pi-browser-control' &&
        event.event === 'open_builtin_browser'
      ) {
        const payload = (event.payload ?? {}) as { url?: string; focusOnly?: boolean }
        const rp = useRightPanelStore.getState()
        if (payload.url && !payload.focusOnly) {
          rp.navigateBrowser(payload.url, true)
        } else {
          rp.openMode('browser')
        }
      }
      if (event.pluginId === 'demo-checklist' && event.event === 'items_updated') {
        const payload = event.payload as {
          items?: Array<{ title: string; done?: boolean; tag?: string }>
        }
        if (Array.isArray(payload?.items)) {
          useChecklistStore.getState().syncFromTool(payload.items)
        }
      } else if (event.pluginId === 'pi-im' && event.event === 'status_updated') {
        const snap = event.payload as PiImStatusSnapshot | undefined
        if (snap && snap.config) {
          usePiImStore.getState().syncSnapshot(snap)
        }
      } else if (event.pluginId === 'pi-memory') {
        if (event.event === 'memory_updated') {
          usePiMemoryStore
            .getState()
            .syncMemoryUpdated(
              (event.payload ?? {}) as { projectKey?: string; stats?: PiMemoryStats }
            )
        } else if (event.event === 'queue_updated') {
          usePiMemoryStore
            .getState()
            .syncQueueStatus(event.payload as PiMemoryQueueStatus)
        } else if (event.event === 'config_updated') {
          usePiMemoryStore
            .getState()
            .syncConfigUpdated(event.payload as PiMemoryConfig)
        }
      } else if (event.pluginId === 'pi-subagent') {
        if (event.event === 'run_upsert') {
          useSubagentStore
            .getState()
            .syncRunUpsert(event.payload as SubagentRunUpsertEvent)
        } else if (event.event === 'runs_removed') {
          useSubagentStore
            .getState()
            .syncRunsRemoved(event.payload as SubagentRunsRemovedEvent)
        } else if (event.event === 'config_updated') {
          useSubagentStore.getState().syncConfigUpdated(
            event.payload as {
              config: SubagentPluginConfig
              agents: SubagentRoleConfig[]
            }
          )
        }
      }
      return
    }

    if ('sessionId' in event && event.sessionId?.startsWith('pibot-')) {
      return
    }

    if (
      'sessionId' in event &&
      event.sessionId &&
      useRightPanelStore.getState().hasSideSessionId(event.sessionId)
    ) {
      useRightPanelStore.getState().applySideBackendEvent(event)
      return
    }

    if (
      'sessionId' in event &&
      event.sessionId &&
      useSubagentStore.getState().hasSubagentSessionId(event.sessionId)
    ) {
      useSubagentStore.getState().applySubagentBackendEvent(event)
      return
    }

    useAppStore.getState().applyBackendEvent(event)
  })

  void (async () => {
    try {
      const [runtimeInfo, settings, providers, models, workspaces, sessionSummaries] =
        await Promise.all([
          api.app.getInfo(),
          api.app.getSettings(),
          api.provider.list(),
          api.model.list(),
          api.workspace.list(),
          api.session.list()
        ])

      if (disposed) return

      let activeSession = null
      const firstActiveSummary = sessionSummaries.find((s) => !s.archived)
      if (firstActiveSummary) {
        activeSession = await api.session.get(firstActiveSummary.id)
      } else {
        const defaultWs = workspaces[0]
        const dm = settings.defaultModel
        const defaultModel =
          (dm
            ? models.find(
                (m) =>
                  m.id === dm.id &&
                  (m.providerId === dm.provider || m.provider === dm.provider)
              )
            : undefined) ??
          models.find((m) => m.isDefault) ??
          models[0]
        activeSession = await api.session.create({
          workspaceId: defaultWs?.id ?? '',
          cwd: defaultWs?.path,
          model: defaultModel
            ? {
                provider: defaultModel.providerId ?? defaultModel.provider,
                id: defaultModel.id
              }
            : undefined,
          thinkingLevel: settings.defaultThinkingLevel
        })
      }

      if (disposed) return

      useAppStore.getState().hydrateFromBackend({
        runtimeInfo,
        settings,
        providers,
        models,
        workspaces,
        sessionSummaries,
        activeSession
      })
      if (isPluginEnabled('pi-bot', settings.enabledPlugins, settings.deletedPlugins)) {
        void usePiBotStore.getState().fetchSnapshot()
      }
      void usePiImStore.getState().fetchStatus()
      void useScheduledTaskStore.getState().fetchTasks()
      void usePiMemoryStore.getState().fetchSnapshot({
        workspaceId: activeSession?.workspaceId,
        cwd: activeSession?.cwd
      })
      void useSubagentStore.getState().fetchSnapshot(activeSession?.cwd)
    } catch (err) {
      if (disposed) return
      useAppStore
        .getState()
        .pushToast(
          `初始化 Pi 后端失败：${err instanceof Error ? err.message : String(err)}`,
          'error',
          '后端连接异常'
        )
    }
  })()

  return () => {
    disposed = true
    flushDeltasNow()
    unsubscribe()
    unsubscribeUpdate()
  }
}

function simulateMockSubagentMessage(
  sessionId: string,
  text: string,
  deliveryMode: 'normal' | 'steer' | 'follow_up',
  attachments?: Attachment[]
): void {
  const store = useSubagentStore.getState()
  const run = store.runsById[sessionId]
  const now = Date.now()

  store.applySubagentBackendEvent({
    seq: now,
    timestamp: now,
    type: 'message.user',
    sessionId,
    message: {
      id: `msg-sub-u-${now}`,
      role: 'user',
      content: text,
      attachments: attachments?.length ? attachments : undefined,
      createdAt: now,
      deliveryMode
    }
  })

  if (run) {
    store.syncRunUpsert({
      run: {
        ...run,
        status: 'running',
        endedAt: undefined,
        lastActivity: '正在响应你的输入…'
      }
    })
  }

  const msgId = `msg-sub-a-${now + 1}`
  const blkId = `blk-sub-tx-${now + 1}`
  store.applySubagentBackendEvent({
    seq: now + 1,
    timestamp: now + 1,
    type: 'session.status',
    sessionId,
    status: 'streaming',
    statusText: '正在响应…'
  })
  store.applySubagentBackendEvent({
    seq: now + 2,
    timestamp: now + 2,
    type: 'turn.start',
    sessionId,
    messageId: msgId
  })
  store.applySubagentBackendEvent({
    seq: now + 3,
    timestamp: now + 3,
    type: 'assistant.block.start',
    sessionId,
    messageId: msgId,
    blockId: blkId,
    blockType: 'text'
  })

  const reply = `收到你的${deliveryMode === 'steer' ? '实时插话' : deliveryMode === 'follow_up' ? '排队追问' : '指令'}：「${text}」。\n\n作为 **${run?.agentName ?? 'subagent'}** 子代理，我已将这条反馈纳入当前隔离上下文并更新执行结果。`
  window.setTimeout(() => {
    const s = useSubagentStore.getState()
    s.applySubagentDeltaBatch([
      { sessionId, messageId: msgId, blockId: blkId, blockType: 'text', delta: reply }
    ])
    const endTs = Date.now()
    s.applySubagentBackendEvent({
      seq: endTs,
      timestamp: endTs,
      type: 'assistant.block.end',
      sessionId,
      messageId: msgId,
      blockId: blkId
    })
    s.applySubagentBackendEvent({
      seq: endTs + 1,
      timestamp: endTs + 1,
      type: 'turn.end',
      sessionId,
      messageId: msgId,
      reason: 'done'
    })
    s.applySubagentBackendEvent({
      seq: endTs + 2,
      timestamp: endTs + 2,
      type: 'session.status',
      sessionId,
      status: 'idle',
      statusText: '已完成'
    })
    const latestRun = s.runsById[sessionId]
    if (latestRun) {
      s.syncRunUpsert({
        run: {
          ...latestRun,
          status: 'completed',
          endedAt: endTs + 2,
          turns: latestRun.turns + 1,
          lastActivity: '已完成'
        }
      })
    }
  }, 450)
}

export async function sendPrompt(
  sessionId: string,
  text: string,
  attachments?: Attachment[]
): Promise<void> {
  const api = getDesktopAPI()
  if (!api) {
    if (useSubagentStore.getState().hasSubagentSessionId(sessionId)) {
      simulateMockSubagentMessage(sessionId, text, 'normal', attachments)
      return
    }
    await mockSimulator.sendPrompt(sessionId, text, attachments)
    return
  }

  try {
    await api.session.prompt({ sessionId, text, attachments })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    useAppStore.getState().pushToast(message, 'error', '发送失败')
  }
}

export async function editUserMessage(
  req: EditUserMessageRequest
): Promise<boolean> {
  const api = getDesktopAPI()
  if (!api) {
    await mockSimulator.editUserMessage(
      req.sessionId,
      req.messageId,
      req.text,
      req.attachments
    )
    return true
  }

  try {
    await api.session.editMessage(req)
    return true
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    useAppStore.getState().pushToast(message, 'error', '编辑重发失败')
    return false
  }
}

export async function steerSession(
  sessionId: string,
  text: string,
  attachments?: Attachment[]
): Promise<void> {
  const api = getDesktopAPI()
  if (!api) {
    if (useSubagentStore.getState().hasSubagentSessionId(sessionId)) {
      simulateMockSubagentMessage(sessionId, text, 'steer', attachments)
      return
    }
    mockSimulator.steerSession(sessionId, text, attachments)
    return
  }
  try {
    await api.session.steer(sessionId, text, attachments)
  } catch (err) {
    useAppStore
      .getState()
      .pushToast(
        `插话发送失败：${err instanceof Error ? err.message : String(err)}`,
        'error'
      )
  }
}

export async function followUpSession(
  sessionId: string,
  text: string,
  attachments?: Attachment[]
): Promise<void> {
  const api = getDesktopAPI()
  if (!api) {
    if (useSubagentStore.getState().hasSubagentSessionId(sessionId)) {
      simulateMockSubagentMessage(sessionId, text, 'follow_up', attachments)
      return
    }
    mockSimulator.followUpSession(sessionId, text, attachments)
    return
  }
  try {
    await api.session.followUp(sessionId, text, attachments)
  } catch (err) {
    useAppStore
      .getState()
      .pushToast(
        `追问入队失败：${err instanceof Error ? err.message : String(err)}`,
        'error'
      )
  }
}

export async function removeQueuedMessage(
  sessionId: string,
  queueId: string
): Promise<boolean> {
  const api = getDesktopAPI()
  if (!api) {
    return mockSimulator.removeQueuedMessage(sessionId, queueId)
  }
  try {
    return await api.session.removeQueuedMessage(sessionId, queueId)
  } catch (err) {
    useAppStore
      .getState()
      .pushToast(
        `移除排队消息失败：${err instanceof Error ? err.message : String(err)}`,
        'error'
      )
    return false
  }
}

export async function steerQueuedMessage(
  sessionId: string,
  queueId: string
): Promise<boolean> {
  const api = getDesktopAPI()
  if (!api) {
    return mockSimulator.steerQueuedMessage(sessionId, queueId)
  }
  try {
    return await api.session.steerQueuedMessage(sessionId, queueId)
  } catch (err) {
    useAppStore
      .getState()
      .pushToast(
        `切换为插话发送失败：${err instanceof Error ? err.message : String(err)}`,
        'error'
      )
    return false
  }
}

export async function cancelBackgroundTask(
  sessionId: string,
  taskId: string
): Promise<boolean> {
  const api = getDesktopAPI()
  if (!api) return false
  try {
    return await api.session.cancelBackgroundTask(sessionId, taskId)
  } catch (err) {
    useAppStore
      .getState()
      .pushToast(
        `取消后台任务失败：${err instanceof Error ? err.message : String(err)}`,
        'error'
      )
    return false
  }
}

export async function dismissBackgroundTask(
  sessionId: string,
  taskId: string
): Promise<boolean> {
  const api = getDesktopAPI()
  if (!api) return false
  try {
    return await api.session.dismissBackgroundTask(sessionId, taskId)
  } catch (err) {
    useAppStore
      .getState()
      .pushToast(
        `移除后台任务记录失败：${err instanceof Error ? err.message : String(err)}`,
        'error'
      )
    return false
  }
}

export async function clearCompletedBackgroundTasks(
  sessionId: string
): Promise<number> {
  const api = getDesktopAPI()
  if (!api) return 0
  try {
    return await api.session.clearCompletedBackgroundTasks(sessionId)
  } catch (err) {
    useAppStore
      .getState()
      .pushToast(
        `清理已完成后台任务失败：${err instanceof Error ? err.message : String(err)}`,
        'error'
      )
    return 0
  }
}

export async function abortSession(sessionId: string): Promise<void> {
  const api = getDesktopAPI()
  if (!api) {
    if (useSubagentStore.getState().hasSubagentSessionId(sessionId)) {
      await useSubagentStore.getState().abortRun(sessionId)
      return
    }
    mockSimulator.abortSession(sessionId)
    return
  }
  try {
    await api.session.abort(sessionId)
    useAppStore.getState().pushToast('已中止当前生成任务', 'warning')
  } catch (err) {
    useAppStore
      .getState()
      .pushToast(
        `中止失败：${err instanceof Error ? err.message : String(err)}`,
        'error'
      )
  }
}

export async function compactSession(
  sessionId: string,
  customInstructions?: string
): Promise<void> {
  const api = getDesktopAPI()
  if (!api) {
    await mockSimulator.compactSession(sessionId)
    return
  }
  try {
    await api.session.compact(sessionId, customInstructions)
  } catch (err) {
    useAppStore
      .getState()
      .pushToast(
        `上下文压缩失败：${err instanceof Error ? err.message : String(err)}`,
        'error'
      )
  }
}
