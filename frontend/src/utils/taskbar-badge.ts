export const TASKBAR_BADGE_OVERLAY_SIZE = 32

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

function renderOverlayBadgeDataUrl(label: string): string | null {
  if (typeof document === 'undefined') return null
  const size = TASKBAR_BADGE_OVERLAY_SIZE
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  ctx.clearRect(0, 0, size, size)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'

  // Standalone 32x32 transparent badge overlay for Windows taskbar
  // (ITaskbarList3::SetOverlayIcon): deep dark fill + crisp light outline + bold digits.
  const isThreeChars = label.length >= 3
  const isTwoChars = label.length === 2
  const width = isThreeChars ? 30 : 28
  const height = isThreeChars ? 23 : 28
  const x = (size - width) / 2
  const y = (size - height) / 2
  const radius = height / 2

  drawRoundedRect(ctx, x, y, width, height, radius)
  ctx.fillStyle = '#101216'
  ctx.fill()

  drawRoundedRect(ctx, x, y, width, height, radius)
  ctx.lineWidth = 2
  ctx.strokeStyle = 'rgba(248, 250, 252, 0.96)'
  ctx.stroke()

  const fontSize = isThreeChars ? 11.5 : isTwoChars ? 15.5 : 19.5
  const fontFamily =
    '"Segoe UI", "IBM Plex Sans", -apple-system, BlinkMacSystemFont, sans-serif'
  ctx.fillStyle = '#ffffff'
  ctx.font = `700 ${fontSize}px ${fontFamily}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(label, size / 2, size / 2 + 0.5)

  try {
    return canvas.toDataURL('image/png')
  } catch (err) {
    console.warn('[taskbar-badge] Failed to encode badge overlay:', err)
    return null
  }
}

/**
 * Render a 32x32 transparent taskbar overlay badge PNG data URL on the renderer
 * side. Results are cached by badge label (1..99 and 99+) so repeated unread
 * count updates do not re-render the canvas.
 */
export function createTaskbarBadgeDataUrl(count: number): Promise<string | null> {
  const safe = normalizeBadgeCount(count)
  if (safe <= 0) return Promise.resolve(null)
  const label = formatBadgeLabel(safe)

  const cached = badgeDataUrlCache.get(label)
  if (cached) return Promise.resolve(cached)

  const dataUrl = renderOverlayBadgeDataUrl(label)
  if (dataUrl) {
    badgeDataUrlCache.set(label, dataUrl)
  }
  return Promise.resolve(dataUrl)
}
