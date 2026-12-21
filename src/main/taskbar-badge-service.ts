import { app, nativeImage, type BrowserWindow, type NativeImage, type Tray } from 'electron'
import type { SetBadgeCountPayload } from '../shared/protocol'

export interface TaskbarBadgeServiceOptions {
  getMainWindow: () => BrowserWindow | null
  getTray: () => Tray | null
  resolveWindowIcon: () => NativeImage | undefined
  resolveTrayIcon: () => string | NativeImage
}

interface CachedBadgeIcons {
  windowIcon: NativeImage
  trayIcon: NativeImage
}

export function normalizeTaskbarBadgeCount(count: number): number {
  if (!Number.isFinite(count)) return 0
  return Math.max(0, Math.floor(count))
}

export function formatTaskbarBadgeCount(count: number): string {
  const safe = normalizeTaskbarBadgeCount(count)
  if (safe <= 0) return ''
  return safe > 99 ? '99+' : String(safe)
}

export function formatTrayTooltip(count: number): string {
  const safe = normalizeTaskbarBadgeCount(count)
  if (safe <= 0) return 'Pi Desktop'
  return `Pi Desktop（${formatTaskbarBadgeCount(safe)} 条未读通知）`
}

/**
 * Owns the cross-platform unread badge presentation:
 * - win32: composited top-right badge icon applied via BrowserWindow.setIcon()
 *   (Windows ITaskbarList3 overlay icons are restricted to 16x16 bottom-right),
 *   plus synced tray icon and tooltip.
 * - darwin: app.dock badge label.
 * - linux: app.setBadgeCount().
 */
export class TaskbarBadgeService {
  private count = 0
  private readonly iconCache = new Map<string, CachedBadgeIcons>()

  constructor(private readonly options: TaskbarBadgeServiceOptions) {}

  applyBadge(payload: SetBadgeCountPayload): void {
    const count = normalizeTaskbarBadgeCount(payload?.count)
    this.count = count
    this.cacheBadgeIcon(payload)
    this.applyPlatformBadge()
    this.syncWindowIcon()
    this.syncTray()
  }

  syncWindowIcon(win?: BrowserWindow | null): void {
    if (process.platform !== 'win32') return
    const target = win ?? this.options.getMainWindow()
    if (!target || target.isDestroyed() || typeof target.setIcon !== 'function') {
      return
    }

    if (this.count > 0) {
      const cached = this.iconCache.get(formatTaskbarBadgeCount(this.count))
      if (cached) {
        target.setIcon(cached.windowIcon)
        return
      }
    }

    // No badge (or badge icon unavailable): restore the original app icon.
    const baseIcon = this.options.resolveWindowIcon()
    if (baseIcon) {
      target.setIcon(baseIcon)
    }
  }

  syncTray(): void {
    const tray = this.options.getTray()
    if (!tray || tray.isDestroyed()) return
    tray.setToolTip(formatTrayTooltip(this.count))

    if (process.platform !== 'win32') return

    if (this.count > 0) {
      const cached = this.iconCache.get(formatTaskbarBadgeCount(this.count))
      if (cached) {
        tray.setImage(cached.trayIcon)
        return
      }
    }
    tray.setImage(this.options.resolveTrayIcon())
  }

  private cacheBadgeIcon(payload: SetBadgeCountPayload): void {
    if (process.platform !== 'win32' || this.count <= 0) return
    const label = formatTaskbarBadgeCount(this.count)
    if (this.iconCache.has(label)) return
    const dataUrl =
      typeof payload.iconDataUrl === 'string'
        ? payload.iconDataUrl.trim()
        : ''
    if (!dataUrl.startsWith('data:image/')) return
    try {
      const decoded = nativeImage.createFromDataURL(dataUrl)
      if (decoded.isEmpty()) return
      this.iconCache.set(label, {
        windowIcon: decoded,
        trayIcon: decoded.resize({ width: 32, height: 32, quality: 'best' })
      })
    } catch (err) {
      console.warn('[taskbar-badge] Failed to decode badge icon:', err)
    }
  }

  private applyPlatformBadge(): void {
    if (process.platform === 'darwin') {
      const dock = app.dock
      if (dock) {
        try {
          dock.setBadge(
            this.count > 0 ? formatTaskbarBadgeCount(this.count) : ''
          )
        } catch (err) {
          console.warn('[taskbar-badge] Failed to update dock badge:', err)
        }
      }
      return
    }
    if (process.platform === 'linux') {
      try {
        app.setBadgeCount(this.count)
      } catch (err) {
        console.warn('[taskbar-badge] Failed to update Linux badge count:', err)
      }
    }
  }
}
