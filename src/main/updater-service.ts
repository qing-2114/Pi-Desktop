import { app, BrowserWindow } from 'electron'
import updaterPkg from 'electron-updater'
import type { AppUpdateState } from '../shared/protocol'

const { autoUpdater } = updaterPkg

function formatNowTime(): string {
  return new Date().toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  })
}

function normalizeReleaseNotes(notes: unknown): string | undefined {
  if (!notes) return undefined
  if (typeof notes === 'string') {
    const clean = notes.replace(/<[^>]+>/g, '').trim()
    return clean || undefined
  }
  if (Array.isArray(notes)) {
    const parts = notes
      .map((item) => {
        if (typeof item === 'string') return item.trim()
        if (item && typeof item === 'object' && 'note' in item) {
          const rec = item as { version?: string; note?: string | null }
          const text = String(rec.note ?? '').replace(/<[^>]+>/g, '').trim()
          return rec.version ? `v${rec.version}: ${text}` : text
        }
        return ''
      })
      .filter(Boolean)
    return parts.length > 0 ? parts.join('\n\n') : undefined
  }
  return undefined
}

const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000

export class UpdaterService {
  private state: AppUpdateState
  private initialized = false
  private silentCheckInProgress = false
  private startupTimer: ReturnType<typeof setTimeout> | null = null
  private periodicTimer: ReturnType<typeof setInterval> | null = null
  private onBeforeInstall?: () => Promise<void>

  constructor() {
    this.state = {
      status: app.isPackaged ? 'idle' : 'unsupported',
      currentVersion: app.getVersion() || '0.1.7',
      message: app.isPackaged
        ? undefined
        : '开发运行模式不支持自动更新，请使用打包安装后的客户端检查更新。'
    }
  }

  init(opts: { onBeforeInstall?: () => Promise<void> }): void {
    this.onBeforeInstall = opts.onBeforeInstall
    if (this.initialized) return
    this.initialized = true

    if (!app.isPackaged) {
      return
    }

    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = true

    autoUpdater.on('checking-for-update', () => {
      if (this.silentCheckInProgress) {
        return
      }
      this.setState({
        status: 'checking',
        currentVersion: app.getVersion() || this.state.currentVersion,
        message: '正在连接 GitHub Releases 检查更新…'
      })
    })

    autoUpdater.on('update-available', (info) => {
      this.silentCheckInProgress = false
      this.setState({
        status: 'available',
        currentVersion: app.getVersion() || this.state.currentVersion,
        latestVersion: info.version,
        releaseDate: info.releaseDate,
        releaseNotes: normalizeReleaseNotes(info.releaseNotes),
        checkedAt: formatNowTime(),
        message: `发现新版本 v${info.version}`
      })
    })

    autoUpdater.on('update-not-available', (info) => {
      this.silentCheckInProgress = false
      this.setState({
        status: 'not-available',
        currentVersion: app.getVersion() || this.state.currentVersion,
        latestVersion: info?.version || app.getVersion(),
        checkedAt: formatNowTime(),
        message: `当前已是最新版本（v${app.getVersion()}）`
      })
    })

    autoUpdater.on('download-progress', (progress) => {
      this.setState({
        ...this.state,
        status: 'downloading',
        progress: {
          percent: Math.max(0, Math.min(100, Number(progress.percent) || 0)),
          transferred: progress.transferred || 0,
          total: progress.total || 0,
          bytesPerSecond: progress.bytesPerSecond || 0
        },
        message: `正在下载更新… ${Math.round(progress.percent || 0)}%`
      })
    })

    autoUpdater.on('update-downloaded', (info) => {
      this.setState({
        status: 'downloaded',
        currentVersion: app.getVersion() || this.state.currentVersion,
        latestVersion: info.version,
        releaseDate: info.releaseDate,
        releaseNotes: normalizeReleaseNotes(info.releaseNotes),
        progress: {
          percent: 100,
          transferred: this.state.progress?.total ?? 0,
          total: this.state.progress?.total ?? 0,
          bytesPerSecond: 0
        },
        checkedAt: formatNowTime(),
        message: `v${info.version} 已下载完成，重启应用即可完成更新`
      })
    })

    autoUpdater.on('error', (err) => {
      const raw = err instanceof Error ? err.message : String(err)
      if (this.silentCheckInProgress) {
        this.silentCheckInProgress = false
        console.warn('[pi-updater] Silent background update check failed:', raw)
        return
      }
      this.setState({
        ...this.state,
        status: 'error',
        checkedAt: formatNowTime(),
        message: `检查或下载更新失败：${raw}`
      })
    })
  }

  scheduleStartupCheck(delayMs = 2500): void {
    if (!app.isPackaged) return
    if (this.startupTimer) {
      clearTimeout(this.startupTimer)
      this.startupTimer = null
    }
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null
      void this.checkForUpdates({ silent: true })
    }, delayMs)
    this.startupTimer.unref?.()

    if (!this.periodicTimer) {
      this.periodicTimer = setInterval(() => {
        if (
          this.state.status === 'available' ||
          this.state.status === 'downloading' ||
          this.state.status === 'downloaded'
        ) {
          return
        }
        void this.checkForUpdates({ silent: true })
      }, AUTO_CHECK_INTERVAL_MS)
      this.periodicTimer.unref?.()
    }
  }

  dispose(): void {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer)
      this.startupTimer = null
    }
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer)
      this.periodicTimer = null
    }
  }

  getState(): AppUpdateState {
    return this.state
  }

  async checkForUpdates(opts?: { silent?: boolean }): Promise<AppUpdateState> {
    const silent = Boolean(opts?.silent)

    if (!app.isPackaged) {
      if (!silent) {
        this.setState({
          status: 'unsupported',
          currentVersion: app.getVersion() || '0.1.7',
          checkedAt: formatNowTime(),
          message: '开发运行模式不支持自动更新，请使用打包安装后的客户端检查更新。'
        })
      }
      return this.state
    }

    if (
      this.state.status === 'checking' ||
      this.state.status === 'downloading' ||
      this.silentCheckInProgress
    ) {
      return this.state
    }

    this.silentCheckInProgress = silent
    try {
      await autoUpdater.checkForUpdates()
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err)
      if (silent) {
        console.warn('[pi-updater] Silent background update check failed:', raw)
      } else {
        this.setState({
          status: 'error',
          currentVersion: app.getVersion() || this.state.currentVersion,
          checkedAt: formatNowTime(),
          message: `检查更新失败：${raw}`
        })
      }
    } finally {
      this.silentCheckInProgress = false
    }
    return this.state
  }

  async downloadUpdate(): Promise<void> {
    if (!app.isPackaged) {
      throw new Error('开发运行模式不支持下载更新')
    }
    if (this.state.status === 'downloading' || this.state.status === 'downloaded') {
      return
    }
    this.setState({
      ...this.state,
      status: 'downloading',
      progress: { percent: 0, transferred: 0, total: 0, bytesPerSecond: 0 },
      message: '正在准备下载更新…'
    })
    await autoUpdater.downloadUpdate()
  }

  async quitAndInstall(): Promise<void> {
    if (!app.isPackaged) return
    if (this.onBeforeInstall) {
      await this.onBeforeInstall()
    }
    setImmediate(() => {
      autoUpdater.quitAndInstall(false, true)
    })
  }

  private setState(next: AppUpdateState): void {
    this.state = next
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('pi-desktop:update:state', next)
      }
    }
  }
}

export const updaterService = new UpdaterService()
