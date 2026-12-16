import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, nativeImage, nativeTheme, shell } from 'electron'
import type { AppSettings, AppTheme } from '../shared/models'
import { registerIpcHandlers } from './ipc-handlers'
import { terminalService } from './terminal-service'
import { WorkerHost } from './worker-host'

const currentDir = dirname(fileURLToPath(import.meta.url))
const workerHost = new WorkerHost()

let mainWindow: BrowserWindow | null = null
let isQuitting = false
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

function resolveWindowIcon() {
  const candidates = app.isPackaged
    ? [
        join(process.resourcesPath, 'icon.ico'),
        join(process.resourcesPath, 'icon.png')
      ]
    : [
        join(process.cwd(), 'build', 'icon.ico'),
        join(process.cwd(), 'build', 'icon.png')
      ]
  for (const p of candidates) {
    if (existsSync(p)) {
      const img = nativeImage.createFromPath(p)
      if (!img.isEmpty()) return img
    }
  }
  return undefined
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
      webviewTag: true
    }
  })

  win.on('ready-to-show', () => {
    win.show()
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
  })

  return win
}

if (process.platform === 'win32') {
  app.setAppUserModelId('com.piapp.desktop')
}

app.whenReady().then(async () => {
  registerIpcHandlers(workerHost, {
    onThemeChange: (theme) => syncWindowTheme(theme)
  })

  let initialTheme: AppTheme = 'dark'
  try {
    await workerHost.start()
    const saved = await workerHost.call<AppSettings>('app.getSettings')
    if (saved?.theme) {
      initialTheme = saved.theme
    }
  } catch (err) {
    console.error('[pi-main] Failed to start worker on boot:', err)
  }

  mainWindow = createWindow(initialTheme)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createWindow(currentTheme)
    }
  })
})

app.on('before-quit', (event) => {
  if (isQuitting) return
  event.preventDefault()
  isQuitting = true
  void Promise.allSettled([
    terminalService.disposeAll(),
    workerHost.shutdown()
  ]).finally(() => {
    app.quit()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
