import type {
  AppSettings,
  Attachment,
  ModelProviderInput,
  ThinkingLevel,
  UIResponse
} from '../shared/models'
import type {
  AppEvent,
  CreateSessionRequest,
  EditUserMessageRequest,
  FetchModelsRequest,
  NavigateTreeRequest,
  SendPromptRequest,
  WorkerInboundMessage,
  WorkerOutboundMessage
} from '../shared/protocol'
import { PI_VERSION, PiModelRuntimeAdapter } from './adapters/pi-adapter'
import { resolveAppPaths } from './paths'
import { WorkerPluginHost } from './plugin-host'
import { ProviderService } from './provider-service'
import type {
  WorkspaceScheduledTaskInput,
  WorkspaceScheduledTaskPatch
} from '../shared/scheduled-task-types'
import { SessionHub } from './session-hub'
import { WorkerStateStore } from './state-store'
import { WorkspaceScheduledTaskStore } from './scheduled-task-store'
import { WorkspaceScheduler } from './workspace-scheduler'

interface ParentPortLike {
  postMessage(message: WorkerOutboundMessage): void
  on(event: 'message', listener: (event: { data: WorkerInboundMessage }) => void): void
  start?: () => void
}

const parentPort = (process as unknown as { parentPort?: ParentPortLike }).parentPort

function postToParent(msg: WorkerOutboundMessage): void {
  if (parentPort) {
    parentPort.postMessage(msg)
  } else if (typeof process.send === 'function') {
    process.send(msg)
  }
}

async function bootstrap(): Promise<void> {
  const paths = resolveAppPaths()
  const defaultWorkspacePath = process.env.PI_APP_DEFAULT_WORKSPACE || process.cwd()

  const stateStore = new WorkerStateStore(
    paths.appStatePath,
    paths.settingsPath,
    defaultWorkspacePath
  )

  const modelRuntime = await PiModelRuntimeAdapter.create({
    modelsPath: paths.modelsJsonPath,
    authPath: paths.authJsonPath,
    modelsStorePath: paths.modelsStorePath
  })

  const providerService = new ProviderService(paths, modelRuntime)
  await providerService.initializeRuntime()

  let hub!: SessionHub
  let workspaceScheduler!: WorkspaceScheduler

  let mainRpcSeq = 0
  const pendingMainRpc = new Map<
    string,
    {
      resolve: (value: unknown) => void
      reject: (err: Error) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()

  const callMain = <T = unknown>(
    method: string,
    params?: unknown,
    timeoutMs = 20000
  ): Promise<T> => {
    const id = `main-rpc-${++mainRpcSeq}-${Date.now()}`
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingMainRpc.delete(id)
        reject(new Error(`Main RPC "${method}" 超时 (${timeoutMs}ms)`))
      }, timeoutMs)
      pendingMainRpc.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer
      })
      postToParent({
        kind: 'main.rpc.request',
        id,
        method,
        params
      })
    })
  }

  const pluginHost: WorkerPluginHost = new WorkerPluginHost(
    paths.pluginsDir,
    stateStore,
    (globalEvent) => {
      hub.emit(globalEvent)
    },
    (sessionId) => hub.getSessionCwd(sessionId),
    () => ({
      getAgentDir: () => hub.getAgentDir(),
      listWorkspaces: () => hub.listWorkspaces(),
      addWorkspace: (path, name) => hub.addWorkspace(path, name),
      removeWorkspace: async (workspaceId) => {
        await hub.removeWorkspace(workspaceId)
        workspaceScheduler.handleWorkspaceRemoved(workspaceId)
      },
      listModels: () => providerService.listModels(),
      getSettings: () => hub.getSettings(),
      updateSettings: (patch) => hub.updateSettings(patch),
      getGlobalInstructions: () => hub.getGlobalInstructions(),
      saveGlobalInstructions: (content) => hub.saveGlobalInstructions(content),
      listPlugins: () => pluginHost.list(),
      setPluginEnabled: async (pluginId, enabled) => {
        await pluginHost.setEnabled(pluginId, enabled)
        await hub.disposeIdleSessions()
        hub.emit({
          type: 'settings.updated',
          settings: hub.getSettings()
        })
      },
      listScheduledTasks: () => workspaceScheduler.listTasks(),
      createScheduledTask: (input) => workspaceScheduler.createTask(input),
      updateScheduledTask: (taskId, patch) => workspaceScheduler.updateTask(taskId, patch),
      deleteScheduledTask: (taskId) => workspaceScheduler.deleteTask(taskId),
      setScheduledTaskEnabled: (taskId, enabled) =>
        workspaceScheduler.setTaskEnabled(taskId, enabled),
      runScheduledTaskNow: (taskId) => workspaceScheduler.runTaskNow(taskId),
      listPendingUIRequests: () => hub.listPendingUIRequests(),
      respondUI: (requestId, response) => hub.respondUI(requestId, response),
      listSessions: (workspaceId) => hub.listSessions(workspaceId),
      getSession: (sessionId) => hub.getSession(sessionId),
      getSessionUsage: (sessionId) => hub.getSessionUsage(sessionId),
      createSession: (req) => hub.createSession(req),
      createSubagentSession: (req) => hub.createSubagentSession(req),
      disposeSession: (sessionId) => hub.disposeSession(sessionId),
      deleteSession: (sessionId) => hub.deleteSession(sessionId),
      renameSession: (sessionId, title) => hub.renameSession(sessionId, title),
      setSessionArchived: (sessionId, archived) =>
        hub.setSessionArchived(sessionId, archived),
      compactSession: (sessionId, customInstructions) =>
        hub.compact(sessionId, customInstructions),
      setSessionModel: (sessionId, provider, modelId) =>
        hub.setModel(sessionId, provider, modelId),
      setSessionThinking: (sessionId, level) => hub.setThinking(sessionId, level),
      setSessionSystemPrompt: (sessionId, systemPrompt) =>
        hub.setSessionSystemPrompt(sessionId, systemPrompt),
      prompt: (req) => hub.prompt(req),
      runSessionPromptAndWait: (sessionId, text, signal, attachments) =>
        hub.runSessionPromptAndWait(sessionId, text, signal, attachments),
      followUp: (sessionId, text, attachments) => hub.followUp(sessionId, text, attachments),
      steer: (sessionId, text, attachments) => hub.steer(sessionId, text, attachments),
      abort: (sessionId) => hub.abort(sessionId),
      emitSystemNotice: (sessionId, notice) => hub.emitSystemNotice(sessionId, notice),
      notifyDesktop: (payload) => hub.notifyDesktop(payload),
      invokePlugin: <T = unknown>(
        pluginId: string,
        action: string,
        payload?: unknown
      ): Promise<T> => pluginHost.invoke(pluginId, action, payload) as Promise<T>,
      callMain: <T = unknown>(
        method: string,
        params?: unknown,
        timeoutMs?: number
      ): Promise<T> => callMain<T>(method, params, timeoutMs),
      completeText: (params) => hub.completeText(params)
    })
  )

  hub = new SessionHub(
    paths,
    stateStore,
    modelRuntime,
    providerService,
    pluginHost,
    (event: AppEvent) => {
      postToParent({ kind: 'event', event })
    }
  )

  await pluginHost.activateEnabledPlugins()

  const workspaceTaskStore = new WorkspaceScheduledTaskStore(paths.scheduledTasksPath)
  workspaceScheduler = new WorkspaceScheduler(hub, workspaceTaskStore)
  workspaceScheduler.start()

  const handleMethod = async (method: string, params: unknown): Promise<unknown> => {
    const p = (params ?? {}) as Record<string, unknown>

    switch (method) {
      // App / lifecycle
      case 'app.getSettings':
        return hub.getSettings()
      case 'app.updateSettings':
        return hub.updateSettings(p.patch as Partial<AppSettings>)
      case 'app.getChangelog':
        return hub.getChangelog()
      case 'app.disposeAll':
        workspaceScheduler.stop()
        await hub.disposeAll()
        return { ok: true }

      // Workspace
      case 'workspace.list':
        return hub.listWorkspaces()
      case 'workspace.add':
        return hub.addWorkspace(String(p.path ?? ''), p.name as string | undefined)
      case 'workspace.remove':
        await hub.removeWorkspace(String(p.workspaceId ?? ''))
        workspaceScheduler.handleWorkspaceRemoved(String(p.workspaceId ?? ''))
        return { ok: true }
      case 'workspace.reorder':
        return hub.reorderWorkspaces(
          Array.isArray(p.workspaceIds) ? (p.workspaceIds as string[]) : []
        )

      // Session
      case 'session.list':
        return hub.listSessions(p.workspaceId as string | undefined)
      case 'session.create':
        return hub.createSession(p as unknown as CreateSessionRequest)
      case 'session.get':
        return hub.getSession(String(p.sessionId ?? ''))
      case 'session.delete':
        await hub.deleteSession(String(p.sessionId ?? ''))
        return { ok: true }
      case 'session.rename':
        await hub.renameSession(String(p.sessionId ?? ''), String(p.title ?? ''))
        return { ok: true }
      case 'session.setArchived':
        await hub.setSessionArchived(String(p.sessionId ?? ''), Boolean(p.archived))
        return { ok: true }
      case 'session.clear':
        return hub.clearSession(String(p.sessionId ?? ''))
      case 'session.prompt':
        await hub.prompt(p as unknown as SendPromptRequest)
        return { ok: true }
      case 'session.editMessage':
        await hub.editUserMessage(p as unknown as EditUserMessageRequest)
        return { ok: true }
      case 'session.steer':
        await hub.steer(
          String(p.sessionId ?? ''),
          String(p.text ?? ''),
          Array.isArray(p.attachments) ? (p.attachments as Attachment[]) : undefined
        )
        return { ok: true }
      case 'session.followUp':
        await hub.followUp(
          String(p.sessionId ?? ''),
          String(p.text ?? ''),
          Array.isArray(p.attachments) ? (p.attachments as Attachment[]) : undefined
        )
        return { ok: true }
      case 'session.removeQueuedMessage':
        return hub.removeQueuedMessage(
          String(p.sessionId ?? ''),
          String(p.queueId ?? '')
        )
      case 'session.steerQueuedMessage':
        return hub.steerQueuedMessage(
          String(p.sessionId ?? ''),
          String(p.queueId ?? '')
        )
      case 'session.cancelBackgroundTask':
        return hub.cancelBackgroundTask(
          String(p.sessionId ?? ''),
          String(p.taskId ?? '')
        )
      case 'session.dismissBackgroundTask':
        return hub.dismissBackgroundTask(
          String(p.sessionId ?? ''),
          String(p.taskId ?? '')
        )
      case 'session.clearCompletedBackgroundTasks':
        return hub.clearCompletedBackgroundTasks(String(p.sessionId ?? ''))
      case 'session.abort':
        await hub.abort(String(p.sessionId ?? ''))
        return { ok: true }
      case 'session.setModel':
        await hub.setModel(
          String(p.sessionId ?? ''),
          String(p.provider ?? ''),
          String(p.modelId ?? '')
        )
        return { ok: true }
      case 'session.setThinking':
        await hub.setThinking(
          String(p.sessionId ?? ''),
          p.level as ThinkingLevel
        )
        return { ok: true }
      case 'session.compact':
        await hub.compact(
          String(p.sessionId ?? ''),
          p.customInstructions as string | undefined
        )
        return { ok: true }
      case 'session.getStats':
        return hub.getSessionStats(String(p.sessionId ?? ''))
      case 'session.getForkMessages':
        return hub.getForkMessages(String(p.sessionId ?? ''))
      case 'session.fork':
        return hub.forkSession(String(p.sessionId ?? ''), String(p.entryId ?? ''))
      case 'session.clone':
        return hub.cloneSession(String(p.sessionId ?? ''))
      case 'session.getTree':
        return hub.getSessionTree(String(p.sessionId ?? ''))
      case 'session.navigateTree':
        return hub.navigateTree(p as unknown as NavigateTreeRequest)
      case 'session.setEntryLabel':
        await hub.setEntryLabel(
          String(p.sessionId ?? ''),
          String(p.entryId ?? ''),
          p.label as string | undefined
        )
        return { ok: true }
      case 'session.export':
        return hub.exportSession(
          String(p.sessionId ?? ''),
          p.outputPath as string | undefined,
          p.theme as 'light' | 'dark' | undefined
        )
      case 'session.import':
        return hub.importSession(
          String(p.inputPath ?? ''),
          p.workspaceId as string | undefined
        )
      case 'session.getCommands':
        return hub.getSessionCommands(String(p.sessionId ?? ''))
      case 'session.reload':
        return hub.reloadSession(String(p.sessionId ?? ''))

      // Models & Providers
      case 'model.list':
        return providerService.listModels()
      case 'model.refresh':
        return providerService.refreshModels()
      case 'provider.list':
        return providerService.list()
      case 'provider.add':
        return providerService.add(p.input as ModelProviderInput)
      case 'provider.update':
        return providerService.update(
          String(p.providerId ?? ''),
          p.input as ModelProviderInput
        )
      case 'provider.delete':
        await providerService.delete(String(p.providerId ?? ''))
        return { ok: true }
      case 'provider.checkConnectivity':
        return providerService.checkConnectivity(String(p.providerId ?? ''))
      case 'provider.fetchModels':
        return providerService.fetchModels(p.draft as FetchModelsRequest)

      // Extension UI
      case 'ui.respond':
        hub.respondUI(String(p.requestId ?? ''), p.response as UIResponse)
        return { ok: true }

      // Plugins
      case 'plugin.list':
        return pluginHost.list()
      case 'plugin.setEnabled':
        await pluginHost.setEnabled(String(p.pluginId ?? ''), Boolean(p.enabled))
        await hub.disposeIdleSessions()
        return { ok: true }
      case 'plugin.delete':
        await pluginHost.delete(String(p.pluginId ?? ''))
        await hub.disposeIdleSessions()
        return { ok: true }
      case 'plugin.invoke':
        return pluginHost.invoke(
          String(p.pluginId ?? ''),
          String(p.action ?? ''),
          p.payload
        )

      // Workspace scheduled tasks (unified scheduler)
      case 'scheduler.list':
        return workspaceScheduler.listTasks()
      case 'scheduler.create':
        return workspaceScheduler.createTask(
          (p.input ?? p) as WorkspaceScheduledTaskInput
        )
      case 'scheduler.update':
        return workspaceScheduler.updateTask(
          String(p.taskId ?? ''),
          (p.patch ?? {}) as WorkspaceScheduledTaskPatch
        )
      case 'scheduler.delete':
        workspaceScheduler.deleteTask(String(p.taskId ?? ''))
        return { ok: true }
      case 'scheduler.toggle':
        return workspaceScheduler.setTaskEnabled(
          String(p.taskId ?? ''),
          Boolean(p.enabled)
        )
      case 'scheduler.runNow':
        return workspaceScheduler.runTaskNow(String(p.taskId ?? ''))

      // Global Instructions (AGENTS.md)
      case 'instructions.get':
        return hub.getGlobalInstructions()
      case 'instructions.save':
        return hub.saveGlobalInstructions(String(p.content ?? ''))

      default:
        throw new Error(`Unknown worker RPC method: ${method}`)
    }
  }

  const onInbound = (msg: WorkerInboundMessage) => {
    if (!msg) return
    if (msg.kind === 'main.rpc.response') {
      const entry = pendingMainRpc.get(msg.id)
      if (!entry) return
      clearTimeout(entry.timer)
      pendingMainRpc.delete(msg.id)
      if (msg.ok) {
        entry.resolve(msg.result)
      } else {
        entry.reject(new Error(msg.error?.message || 'Main RPC failed'))
      }
      return
    }
    if (msg.kind !== 'rpc.request') return
    void handleMethod(msg.method, msg.params)
      .then((result) => {
        postToParent({
          kind: 'rpc.response',
          id: msg.id,
          ok: true,
          result
        })
      })
      .catch((err) => {
        const errorObj = err instanceof Error ? err : new Error(String(err))
        postToParent({
          kind: 'rpc.response',
          id: msg.id,
          ok: false,
          error: {
            message: errorObj.message,
            stack: errorObj.stack
          }
        })
      })
  }

  if (parentPort) {
    parentPort.on('message', (event) => {
      onInbound(event.data)
    })
    parentPort.start?.()
  } else {
    process.on('message', (msg: WorkerInboundMessage) => {
      onInbound(msg)
    })
  }

  process.on('SIGTERM', () => {
    workspaceScheduler.stop()
    void hub.disposeAll().finally(() => process.exit(0))
  })
  process.on('SIGINT', () => {
    workspaceScheduler.stop()
    void hub.disposeAll().finally(() => process.exit(0))
  })

  postToParent({
    kind: 'ready',
    piSdkVersion: PI_VERSION,
    configDir: paths.dataRoot
  })
}

void bootstrap().catch((err) => {
  console.error('[pi-worker] Fatal startup error:', err)
  process.exit(1)
})
