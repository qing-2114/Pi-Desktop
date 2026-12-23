import { app, nativeImage, type BrowserWindow, type NativeImage, type Tray } from 'electron'
import type { SetBadgeCountPayload } from '../shared/protocol'

export interface TaskbarBadgeServiceOptions {
  getMainWindow: () => BrowserWindow | null
  getTray: () => Tray | null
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

export function formatTaskbarBadgeDescription(count: number): string {
  const safe = normalizeTaskbarBadgeCount(count)
  if (safe <= 0) return ''
  return `${formatTaskbarBadgeCount(safe)} 条未读通知`
}

export function formatTrayTooltip(count: number): string {
  const safe = normalizeTaskbarBadgeCount(count)
  if (safe <= 0) return 'Pi Desktop'
  return `Pi Desktop（${formatTaskbarBadgeCount(safe)} 条未读通知）`
}

/**
 * Owns the cross-platform unread badge presentation:
 * - win32: numeric badge overlay applied to the taskbar button via
 *   BrowserWindow.setOverlayIcon() (ITaskbarList3::SetOverlayIcon, which works
 *   reliably for pinned and AUMID-grouped Windows 10/11 taskbar buttons where
 *   WM_SETICON / BrowserWindow.setIcon() is ignored by Explorer). The system
 *   tray icon stays clean without a badge; only its tooltip reflects unread count.
 * - darwin: app.dock badge label.
 * - linux: app.setBadgeCount().
 */
export class TaskbarBadgeService {
  private count = 0
  private readonly overlayCache = new Map<string, NativeImage>()

  constructor(private readonly options: TaskbarBadgeServiceOptions) {}

  applyBadge(payload: SetBadgeCountPayload): void {
    const count = normalizeTaskbarBadgeCount(payload?.count)
    this.count = count
    this.cacheOverlayIcon(payload)
    this.applyPlatformBadge()
    this.syncTaskbarBadge()
    this.syncTray()
  }

  syncTaskbarBadge(win?: BrowserWindow | null): void {
    if (process.platform !== 'win32') return
    const target = win ?? this.options.getMainWindow()
    if (
      !target ||
      target.isDestroyed() ||
      typeof target.setOverlayIcon !== 'function'
    ) {
      return
    }

    if (this.count > 0) {
      const label = formatTaskbarBadgeCount(this.count)
      const cached = this.overlayCache.get(label)
      if (cached) {
        target.setOverlayIcon(cached, formatTaskbarBadgeDescription(this.count))
        return
      }
    }

    target.setOverlayIcon(null, '')
  }

  syncTray(): void {
    const tray = this.options.getTray()
    if (!tray || tray.isDestroyed()) return
    tray.setToolTip(formatTrayTooltip(this.count))
  }

  private cacheOverlayIcon(payload: SetBadgeCountPayload): void {
    if (process.platform !== 'win32' || this.count <= 0) return
    const label = formatTaskbarBadgeCount(this.count)
    if (this.overlayCache.has(label)) return
    const dataUrl =
      typeof payload.iconDataUrl === 'string'
        ? payload.iconDataUrl.trim()
        : ''
    if (!dataUrl.startsWith('data:image/')) return
    try {
      const decoded = nativeImage.createFromDataURL(dataUrl)
      if (decoded.isEmpty()) return
      this.overlayCache.set(label, decoded)
    } catch (err) {
      console.warn('[taskbar-badge] Failed to decode badge overlay:', err)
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
