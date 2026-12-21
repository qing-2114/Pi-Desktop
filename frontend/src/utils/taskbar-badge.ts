import appIconUrl from '../../../build/icon.png'

export const TASKBAR_BADGE_CANVAS_SIZE = 128

export function normalizeBadgeCount(count: number): number {
  if (!Number.isFinite(count)) return 0
  return Math.max(0, Math.floor(count))
}

export function formatBadgeLabel(count: number): string {
  const safe = normalizeBadgeCount(count)
  if (safe <= 0) return ''
  return safe > 99 ? '99+' : String(safe)
}

const badgeDataUrlCache = new Map<string, string>()
const badgePromiseCache = new Map<string, Promise<string | null>>()
let baseIconPromise: Promise<HTMLImageElement | null> | null = null

function loadBaseIcon(): Promise<HTMLImageElement | null> {
  if (baseIconPromise) return baseIconPromise
  baseIconPromise = new Promise((resolve) => {
    if (typeof Image === 'undefined') {
      resolve(null)
      return
    }
    const img = new Image()
    img.decoding = 'async'
    img.onload = () => resolve(img)
    img.onerror = () => {
      console.warn('[taskbar-badge] Failed to load base app icon')
      baseIconPromise = null
      resolve(null)
    }
    img.src = appIconUrl
  })
  return baseIconPromise
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
): void {
  const r = Math.min(radius, width / 2, height / 2)
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + width, y, x + width, y + height, r)
  ctx.arcTo(x + width, y + height, x, y + height, r)
  ctx.arcTo(x, y + height, x, y, r)
  ctx.arcTo(x, y, x + width, y, r)
  ctx.closePath()
}

function composeBadgeDataUrl(
  icon: HTMLImageElement,
  label: string
): string | null {
  if (typeof document === 'undefined') return null
  const size = TASKBAR_BADGE_CANVAS_SIZE
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  ctx.clearRect(0, 0, size, size)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'

  // Keep the app icon crisp as the base layer.
  ctx.drawImage(icon, 0, 0, size, size)

  // Top-right circular/capsule badge in a Codex-desktop-like style:
  // deep dark fill + fine light outline + high-contrast white digits.
  const fontSize = label.length >= 3 ? 31 : label.length === 2 ? 36 : 42
  const fontFamily =
    '"IBM Plex Sans", "Segoe UI", -apple-system, BlinkMacSystemFont, sans-serif'
  ctx.font = `700 ${fontSize}px ${fontFamily}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const textWidth = ctx.measureText(label).width
  const height = 60
  const width = Math.max(height, Math.min(96, Math.ceil(textWidth + 26)))
  const margin = 2
  const x = size - width - margin
  const y = margin
  const radius = height / 2

  ctx.save()
  ctx.shadowColor = 'rgba(0, 0, 0, 0.5)'
  ctx.shadowBlur = 6
  ctx.shadowOffsetY = 1
  drawRoundedRect(ctx, x, y, width, height, radius)
  ctx.fillStyle = '#101216'
  ctx.fill()
  ctx.restore()

  drawRoundedRect(ctx, x, y, width, height, radius)
  ctx.lineWidth = 3.5
  ctx.strokeStyle = 'rgba(248, 250, 252, 0.94)'
  ctx.stroke()

  ctx.fillStyle = '#ffffff'
  ctx.font = `700 ${fontSize}px ${fontFamily}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(label, x + width / 2, y + height / 2 + 1)

  try {
    return canvas.toDataURL('image/png')
  } catch (err) {
    console.warn('[taskbar-badge] Failed to encode badge icon:', err)
    return null
  }
}

/**
 * Render a 128x128 taskbar badge icon on the renderer side and return its PNG
 * data URL. Results are cached by badge label (1..99 and 99+) so repeated
 * unread count updates do not re-render the canvas.
 */
export function createTaskbarBadgeDataUrl(count: number): Promise<string | null> {
  const safe = normalizeBadgeCount(count)
  if (safe <= 0) return Promise.resolve(null)
  const label = formatBadgeLabel(safe)

  const cached = badgeDataUrlCache.get(label)
  if (cached) return Promise.resolve(cached)

  const pending = badgePromiseCache.get(label)
  if (pending) return pending

  const task = loadBaseIcon().then((icon) => {
    badgePromiseCache.delete(label)
    if (!icon) return null
    const dataUrl = composeBadgeDataUrl(icon, label)
    if (dataUrl) {
      badgeDataUrlCache.set(label, dataUrl)
    }
    return dataUrl
  })
  badgePromiseCache.set(label, task)
  return task
}
