import type { PiImStatusSnapshot } from '@shared/pi-im-types'
import type { AppEvent } from '@shared/protocol'
import type { Attachment } from '@/types/models'
import * as mockSimulator from '@/mock/simulator'
import { useAppStore, type PendingDeltaItem } from '@/stores/app-store'
import { useRightPanelStore } from '@/stores/right-panel-store'
import { useChecklistStore } from '@/plugins/_demo-checklist/checklist-store'
import { emitPluginEvent } from '@/plugins/event-bus'
import { usePiImStore } from '@/plugins/pi-im/pi-im-store'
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
  const mainDeltas: PendingDeltaItem[] = []
  const sideDeltas: PendingDeltaItem[] = []

  for (const item of batch) {
    if (rightPanel.hasSideSessionId(item.sessionId)) {
      sideDeltas.push(item)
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

  const unsubscribe = api.subscribe((event: AppEvent) => {
    if (disposed) return
    if (event.type !== 'worker.lifecycle' && event.seq <= lastSeq) {
      return
    }
    if (event.type !== 'worker.lifecycle') {
      lastSeq = event.seq
    }

    if (event.type === 'assistant.delta') {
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
      event.type === 'session.error'
    ) {
      flushDeltasNow()
    }

    if (event.type === 'plugin.event') {
      emitPluginEvent(event.pluginId, event.event, event.payload, event.sessionId)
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
      }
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
      void usePiImStore.getState().fetchStatus()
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
  }
}

export async function sendPrompt(
  sessionId: string,
  text: string,
  attachments?: Attachment[]
): Promise<void> {
  const api = getDesktopAPI()
  if (!api) {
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

export async function steerSession(sessionId: string, text: string): Promise<void> {
  const api = getDesktopAPI()
  if (!api) {
    mockSimulator.steerSession(sessionId, text)
    return
  }
  try {
    await api.session.steer(sessionId, text)
  } catch (err) {
    useAppStore
      .getState()
      .pushToast(
        `插话发送失败：${err instanceof Error ? err.message : String(err)}`,
        'error'
      )
  }
}

export async function followUpSession(sessionId: string, text: string): Promise<void> {
  const api = getDesktopAPI()
  if (!api) {
    mockSimulator.followUpSession(sessionId, text)
    return
  }
  try {
    await api.session.followUp(sessionId, text)
  } catch (err) {
    useAppStore
      .getState()
      .pushToast(
        `追问入队失败：${err instanceof Error ? err.message : String(err)}`,
        'error'
      )
  }
}

export async function abortSession(sessionId: string): Promise<void> {
  const api = getDesktopAPI()
  if (!api) {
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
