import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { app, BrowserWindow, Notification, utilityProcess, type UtilityProcess } from 'electron'

const PACKAGED_DATA_DIR_NAME = '.pi_desktop'
import type {
  AppEvent,
  AppSettings,
  DesktopNotificationPayload,
  WorkerInboundMessage,
  WorkerOutboundMessage
} from '../shared/protocol'

interface PendingRpc {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export class WorkerHost {
  private child: UtilityProcess | null = null
  private state: 'ready' | 'crashed' | 'restarting' = 'restarting'
  private piSdkVersion = '1.10.0'
  private configDir = ''
  private rpcSeq = 0
  private lifecycleSeq = 900000
  private pending = new Map<string, PendingRpc>()
  private mainRpcHandlers = new Map<string, (params: unknown) => Promise<unknown> | unknown>()
  private readyPromise: Promise<void> | null = null
  private shuttingDown = false
  /** Latest AppSettings snapshot synced from renderer/main IPC. */
  appSettings: Partial<AppSettings> = {}

  registerMainRpcHandler(
    method: string,
    handler: (params: unknown) => Promise<unknown> | unknown
  ): void {
    this.mainRpcHandlers.set(method, handler)
  }

  get workerState(): 'ready' | 'crashed' | 'restarting' {
    return this.state
  }

  get sdkVersion(): string {
    return this.piSdkVersion
  }

  get dataDir(): string {
    return this.configDir || this.resolveDataDir()
  }

  applyAppSettings(settings: Partial<AppSettings> | null | undefined): void {
    if (!settings) return
    this.appSettings = {
      ...this.appSettings,
      ...settings
    }
  }

  private resolveDataDir(): string {
    const override = process.env.PI_APP_DATA_DIR?.trim()
    if (override) {
      return resolve(override)
    }
    return app.isPackaged
      ? join(homedir(), PACKAGED_DATA_DIR_NAME)
      : process.cwd()
  }

  private resolveLegacyDataDir(): string {
    return app.isPackaged ? app.getPath('userData') : ''
  }

  private resolveWorkerEntry(): string {
    const currentDir = dirname(fileURLToPath(import.meta.url))
    return join(currentDir, 'worker.mjs')
  }

  async start(): Promise<void> {
    if (this.child && this.state === 'ready') return
    if (this.readyPromise) return this.readyPromise

    this.state = 'restarting'
    const workerEntry = this.resolveWorkerEntry()
    const dataDir = this.resolveDataDir()
    const legacyDataDir = this.resolveLegacyDataDir()
    this.configDir = dataDir

    this.readyPromise = new Promise<void>((resolveReady, rejectReady) => {
      let settled = false
      const startupTimer = setTimeout(() => {
        if (!settled) {
          settled = true
          this.state = 'crashed'
          rejectReady(new Error('Pi Agent Worker 启动超时 (20s)'))
        }
      }, 20000)

      const child = utilityProcess.fork(workerEntry, [], {
        serviceName: 'pi-agent-worker',
        stdio: 'pipe',
        env: {
          ...process.env,
          PI_APP_DATA_DIR: dataDir,
          ...(legacyDataDir ? { PI_APP_LEGACY_DATA_DIR: legacyDataDir } : {}),
          PI_APP_DEFAULT_WORKSPACE: process.cwd(),
          PI_APP_RESOURCES_PATH: app.isPackaged ? process.resourcesPath : process.cwd(),
          PI_APP_IS_PACKAGED: app.isPackaged ? '1' : '0'
        }
      })

      this.child = child

      child.stdout?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf-8').trim()
        if (text) console.log(`[pi-worker] ${text}`)
      })

      child.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf-8').trim()
        if (text) console.error(`[pi-worker] ${text}`)
      })

      child.on('message', (msg: WorkerOutboundMessage) => {
        if (!msg || typeof msg !== 'object') return

        if (msg.kind === 'ready') {
          this.piSdkVersion = msg.piSdkVersion
          this.configDir = msg.configDir
          this.state = 'ready'
          if (!settled) {
            settled = true
            clearTimeout(startupTimer)
            resolveReady()
          }
          this.broadcastEvent({
            type: 'worker.lifecycle',
            state: 'ready',
            seq: ++this.lifecycleSeq,
            timestamp: Date.now()
          })
          return
        }

        if (msg.kind === 'event') {
          if (msg.event.type === 'desktop.notify') {
            this.showDesktopNotification(msg.event.payload)
            return
          }
          this.broadcastEvent(msg.event)
          return
        }

        if (msg.kind === 'main.rpc.request') {
          const handler = this.mainRpcHandlers.get(msg.method)
          if (!handler) {
            child.postMessage({
              kind: 'main.rpc.response',
              id: msg.id,
              ok: false,
              error: { message: `Unknown main RPC method: ${msg.method}` }
            })
            return
          }
          void Promise.resolve()
            .then(() => handler(msg.params))
            .then((result) => {
              if (this.child === child) {
                child.postMessage({
                  kind: 'main.rpc.response',
                  id: msg.id,
                  ok: true,
                  result
                })
              }
            })
            .catch((err) => {
              const errorObj = err instanceof Error ? err : new Error(String(err))
              if (this.child === child) {
                child.postMessage({
                  kind: 'main.rpc.response',
                  id: msg.id,
                  ok: false,
                  error: {
                    message: errorObj.message,
                    stack: errorObj.stack
                  }
                })
              }
            })
          return
        }

        if (msg.kind === 'rpc.response') {
          const entry = this.pending.get(msg.id)
          if (!entry) return
          clearTimeout(entry.timer)
          this.pending.delete(msg.id)
          if (msg.ok) {
            entry.resolve(msg.result)
          } else {
            entry.reject(new Error(msg.error?.message || 'Worker RPC failed'))
          }
        }
      })

      child.on('exit', (code) => {
        const wasExpected = this.shuttingDown
        if (this.child === child) {
          this.child = null
        }
        this.readyPromise = null
        this.rejectAllPending(
          new Error(`Pi Agent Worker 已退出 (code=${code})`)
        )

        if (!settled) {
          settled = true
          clearTimeout(startupTimer)
          this.state = 'crashed'
          rejectReady(new Error(`Pi Agent Worker 启动失败 (code=${code})`))
          return
        }

        if (!wasExpected) {
          this.state = 'crashed'
          this.broadcastEvent({
            type: 'worker.lifecycle',
            state: 'crashed',
            message: `Agent Worker 意外退出 (code=${code})`,
            seq: ++this.lifecycleSeq,
            timestamp: Date.now()
          })
        }
      })
    })

    return this.readyPromise
  }

  async call<T = unknown>(
    method: string,
    params?: unknown,
    timeoutMs = 30000
  ): Promise<T> {
    if (!this.child || this.state !== 'ready') {
      await this.start()
    }
    const child = this.child
    if (!child) {
      throw new Error('Pi Agent Worker 未就绪')
    }

    const id = `rpc-${++this.rpcSeq}-${Date.now()}`
    const req: WorkerInboundMessage = {
      kind: 'rpc.request',
      id,
      method,
      params
    }

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`Worker RPC "${method}" 超时 (${timeoutMs}ms)`))
      }, timeoutMs)

      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer
      })

      child.postMessage(req)
    })
  }

  async restart(): Promise<void> {
    this.state = 'restarting'
    this.broadcastEvent({
      type: 'worker.lifecycle',
      state: 'restarting',
      seq: ++this.lifecycleSeq,
      timestamp: Date.now()
    })
    await this.shutdown()
    this.shuttingDown = false
    await this.start()
  }

  async shutdown(): Promise<void> {
    const child = this.child
    if (!child) return
    this.shuttingDown = true

    const pid = child.pid

    // Attempt graceful disposeAll with 3s timeout
    try {
      await Promise.race([
        this.call('app.disposeAll', undefined, 3000),
        new Promise((resolve) => setTimeout(resolve, 3000))
      ])
    } catch {
      // proceed to kill
    }

    if (this.child === child) {
      try {
        child.kill()
      } catch {
        // ignore
      }
      // On Windows, force-kill entire process tree to prevent orphaned bash child processes
      if (process.platform === 'win32' && pid) {
        await new Promise<void>((resolve) => {
          execFile('taskkill', ['/PID', String(pid), '/T', '/F'], () => {
            resolve()
          })
        })
      }
      this.child = null
    }
    this.readyPromise = null
    this.rejectAllPending(new Error('Worker shut down'))
  }

  private rejectAllPending(err: Error): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer)
      entry.reject(err)
      this.pending.delete(id)
    }
  }

  showDesktopNotification(payload: DesktopNotificationPayload): void {
    if (!Notification.isSupported()) return
    try {
      // Native notifications are always silent: the renderer's unified Web Audio
      // engine (gated by AppSettings.notificationSoundEnabled) owns audible cues,
      // preventing duplicate system + custom chimes.
      const notif = new Notification({
        title: payload.title || 'Pi Desktop',
        body: payload.body || '',
        silent: true
      })
      notif.on('click', () => {
        const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())
        if (win) {
          if (win.isMinimized()) win.restore()
          win.show()
          win.focus()
        }
        if (payload.navigateTo && payload.pluginId) {
          this.broadcastEvent({
            type: 'plugin.event',
            pluginId: payload.pluginId,
            event: 'notification.clicked',
            payload: payload.navigateTo,
            seq: 0,
            timestamp: Date.now()
          })
        }
      })
      notif.show()
    } catch (err) {
      console.error('[pi-main] Failed to show desktop notification:', err)
    }
  }

  private broadcastEvent(event: AppEvent): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('pi-desktop:event', event)
      }
    }
  }
}
