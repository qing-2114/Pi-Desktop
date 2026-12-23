import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  app,
  BrowserWindow,
  Menu,
  nativeImage,
  nativeTheme,
  shell,
  Tray
} from 'electron'
import type { AppSettings, AppTheme } from '../shared/models'
import { registerBrowserControlMainHandlers } from './builtin-browser-service'
import { registerIpcHandlers } from './ipc-handlers'
import { TaskbarBadgeService } from './taskbar-badge-service'
import { terminalService } from './terminal-service'
import { updaterService } from './updater-service'
import { WorkerHost } from './worker-host'

// Allow background notification chimes to play without a recent user gesture.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

const currentDir = dirname(fileURLToPath(import.meta.url))
const workerHost = new WorkerHost()

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let isQuitting = false
let cleanupDone = false
let cleanupPromise: Promise<void> | null = null
let currentTheme: AppTheme = 'dark'

function getTitleBarColors(theme: AppTheme): {
  bgColor: string
  symbolColor: string
} {
  const isDark =
    theme === 'dark' || (theme === 'system' && nativeTheme.shouldUseDarkColors)
  return isDark
    ? { bgColor: '#0d0d0d', symbolColor: '#f5f5f5' }
    : { bgColor: '#ffffff', symbolColor: '#111111' }
}

function syncWindowTheme(theme: AppTheme): void {
  currentTheme = theme
  nativeTheme.themeSource = theme
  const { bgColor, symbolColor } = getTitleBarColors(theme)
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    win.setBackgroundColor(bgColor)
    if (typeof win.setTitleBarOverlay === 'function') {
      try {
        win.setTitleBarOverlay({
          color: bgColor,
          symbolColor,
          height: 47
        })
      } catch {
        // ignore platforms without titleBarOverlay support
      }
    }
  }
}

nativeTheme.on('updated', () => {
  if (currentTheme === 'system') {
    syncWindowTheme('system')
  }
})

function resolveIconPath(): string | undefined {
  const candidates = app.isPackaged
    ? [
        join(process.resourcesPath, 'icon.ico'),
        join(process.resourcesPath, 'icon.png')
      ]
    : [
        join(process.cwd(), 'build', 'icon.ico'),
        join(process.cwd(), 'build', 'icon.png'),
        join(currentDir, '../../build/icon.ico'),
        join(currentDir, '../../build/icon.png')
      ]
  for (const p of candidates) {
    if (existsSync(p)) {
      return p
    }
  }
  return undefined
}

function resolveWindowIcon() {
  const iconPath = resolveIconPath()
  if (!iconPath) return undefined
  const img = nativeImage.createFromPath(iconPath)
  return img.isEmpty() ? undefined : img
}

function resolveTrayIcon(): string | Electron.NativeImage {
  const iconPath = resolveIconPath()
  if (!iconPath) return nativeImage.createEmpty()
  if (process.platform === 'win32' && iconPath.toLowerCase().endsWith('.ico')) {
    return iconPath
  }
  const img = nativeImage.createFromPath(iconPath)
  if (img.isEmpty()) return nativeImage.createEmpty()
  return process.platform === 'darwin'
    ? img.resize({ width: 18, height: 18 })
    : img
}

const taskbarBadgeService = new TaskbarBadgeService({
  getMainWindow: () => mainWindow,
  getTray: () => tray
})

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = createWindow(currentTheme)
    taskbarBadgeService.syncTaskbarBadge(mainWindow)
    taskbarBadgeService.syncTray()
    updateTrayMenu()
    return
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore()
  }
  if (!mainWindow.isVisible()) {
    mainWindow.show()
  }
  mainWindow.focus()
  taskbarBadgeService.syncTaskbarBadge(mainWindow)
  taskbarBadgeService.syncTray()
  updateTrayMenu()
}

function hideMainWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.hide()
  }
}

function runQuitCleanup(): Promise<void> {
  isQuitting = true
  updaterService.dispose()
  if (cleanupDone) return Promise.resolve()
  if (!cleanupPromise) {
    cleanupPromise = Promise.allSettled([
      terminalService.disposeAll(),
      workerHost.shutdown()
    ]).then(() => {
      cleanupDone = true
      if (tray) {
        tray.destroy()
        tray = null
      }
    })
  }
  return cleanupPromise
}

function quitApp(): void {
  isQuitting = true
  app.quit()
}

function updateTrayMenu(): void {
  if (!tray) return
  const isVisible = Boolean(
    mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()
  )
  const contextMenu = Menu.buildFromTemplate([
    {
      label: '显示主窗口',
      click: () => showMainWindow()
    },
    {
      label: '隐藏到托盘',
      enabled: isVisible,
      click: () => hideMainWindow()
    },
    { type: 'separator' },
    {
      label: '退出 Pi Desktop',
      click: () => quitApp()
    }
  ])
  tray.setContextMenu(contextMenu)
}

function createTray(): Tray {
  if (tray) return tray
  tray = new Tray(resolveTrayIcon())
  tray.setToolTip('Pi Desktop')
  taskbarBadgeService.syncTray()
  updateTrayMenu()

  tray.on('click', () => {
    showMainWindow()
  })

  tray.on('double-click', () => {
    showMainWindow()
  })

  return tray
}

function createWindow(initialTheme: AppTheme): BrowserWindow {
  currentTheme = initialTheme
  nativeTheme.themeSource = initialTheme
  const { bgColor, symbolColor } = getTitleBarColors(initialTheme)
  const icon = resolveWindowIcon()
  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 880,
    minHeight: 600,
    show: false,
    title: 'Pi Desktop',
    icon,
    backgroundColor: bgColor,
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: bgColor,
      symbolColor,
      height: 47
    },
    webPreferences: {
      preload: join(currentDir, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
      // Keep unread badge updates and notification sounds responsive when hidden in tray.
      backgroundThrottling: false
    }
  })

  win.on('ready-to-show', () => {
    win.show()
  })

  win.on('show', () => {
    updateTrayMenu()
    taskbarBadgeService.syncTaskbarBadge(win)
    taskbarBadgeService.syncTray()
  })

  win.on('restore', () => {
    taskbarBadgeService.syncTaskbarBadge(win)
  })

  win.on('hide', () => {
    updateTrayMenu()
  })

  win.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault()
      win.hide()
    }
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  win.webContents.on('will-navigate', (event, url) => {
    const currentUrl = win.webContents.getURL()
    if (url !== currentUrl) {
      event.preventDefault()
      if (url.startsWith('http://') || url.startsWith('https://')) {
        void shell.openExternal(url)
      }
    }
  })

  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) {
    void win.loadURL(devUrl)
  } else {
    void win.loadFile(join(currentDir, '../renderer/index.html'))
  }

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null
    }
    updateTrayMenu()
  })

  taskbarBadgeService.syncTaskbarBadge(win)
  return win
}

if (process.platform === 'win32') {
  app.setAppUserModelId('com.piapp.desktop')
}

const gotSingleInstanceLock = app.requestSingleInstanceLock()

if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    showMainWindow()
  })

  app.whenReady().then(async () => {
    registerIpcHandlers(workerHost, {
      onThemeChange: (theme) => syncWindowTheme(theme),
      onSettingsChange: (settings) => workerHost.applyAppSettings(settings),
      onBadgeCountChange: (payload) => taskbarBadgeService.applyBadge(payload)
    })
    registerBrowserControlMainHandlers(workerHost)

    updaterService.init({
      onBeforeInstall: async () => {
        await runQuitCleanup()
      }
    })

    createTray()

    let initialTheme: AppTheme = 'dark'
    try {
      await workerHost.start()
      const saved = await workerHost.call<AppSettings>('app.getSettings')
      if (saved?.theme) {
        initialTheme = saved.theme
      }
      workerHost.applyAppSettings(saved)
    } catch (err) {
      console.error('[pi-main] Failed to start worker on boot:', err)
    }

    mainWindow = createWindow(initialTheme)
    updateTrayMenu()
    updaterService.scheduleStartupCheck()

    app.on('activate', () => {
      showMainWindow()
    })
  })

  app.on('before-quit', (event) => {
    isQuitting = true
    if (cleanupDone) return
    event.preventDefault()
    void runQuitCleanup().then(() => {
      app.quit()
    })
  })

  app.on('window-all-closed', () => {
    // Keep running in system tray until explicitly quit.
    if (isQuitting) {
      app.quit()
    }
  })
}
