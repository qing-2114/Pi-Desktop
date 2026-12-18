import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  MessageSquarePlus,
  X
} from 'lucide-react'
import type { Attachment } from '@/types/models'
import { closeFileContextMenu } from '@/components/common/FileContextMenu'
import { closeWorkspaceContextMenu } from '@/components/common/WorkspaceContextMenu'
import { getDesktopAPI } from '@/services/desktop-client'
import { useAppStore } from '@/stores/app-store'
import { useRightPanelStore } from '@/stores/right-panel-store'

export interface ImageLightboxItem {
  src: string
  title?: string
  filePath?: string
  baseDir?: string
  mimeType?: string
  sizeBytes?: number
  sessionId?: string
  onAddToChat?: (attachment: Attachment) => void
}

export interface ImageContextMenuRequest {
  x: number
  y: number
  image: ImageLightboxItem
}

interface LightboxState {
  items: ImageLightboxItem[]
  index: number
}

type LightboxListener = (state: LightboxState | null) => void
type ContextMenuListener = (req: ImageContextMenuRequest | null) => void

const lightboxListeners = new Set<LightboxListener>()
const contextMenuListeners = new Set<ContextMenuListener>()

export function openImageLightbox(
  items: ImageLightboxItem | ImageLightboxItem[],
  initialIndex = 0
): void {
  const list = (Array.isArray(items) ? items : [items]).filter((item) =>
    Boolean(item?.src)
  )
  if (list.length === 0) return
  const safeIndex = Math.max(0, Math.min(initialIndex, list.length - 1))
  closeImageContextMenu()
  closeFileContextMenu()
  closeWorkspaceContextMenu()
  for (const listener of lightboxListeners) {
    listener({ items: list, index: safeIndex })
  }
}

export function closeImageLightbox(): void {
  closeImageContextMenu()
  for (const listener of lightboxListeners) {
    listener(null)
  }
}

export function openImageContextMenu(req: ImageContextMenuRequest): void {
  closeFileContextMenu()
  closeWorkspaceContextMenu()
  window.dispatchEvent(new CustomEvent('pi:context-menu-open'))
  for (const listener of contextMenuListeners) {
    listener(req)
  }
}

export function closeImageContextMenu(): void {
  for (const listener of contextMenuListeners) {
    listener(null)
  }
}

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif'
}

const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'image/x-icon': 'ico',
  'image/avif': 'avif'
}

function inferMimeType(image: ImageLightboxItem): string {
  if (image.mimeType) return image.mimeType
  const dataMatch = /^data:([^;,]+)/i.exec(image.src)
  if (dataMatch?.[1]) return dataMatch[1].toLowerCase()
  const ref = image.filePath || image.title || image.src
  const clean = ref.split(/[?#]/)[0]
  const dot = clean.lastIndexOf('.')
  if (dot > 0) {
    const ext = clean.slice(dot + 1).toLowerCase()
    if (MIME_BY_EXT[ext]) return MIME_BY_EXT[ext]
  }
  return 'image/png'
}

function inferImageFileName(image: ImageLightboxItem): string {
  const mime = inferMimeType(image)
  const ext = EXT_BY_MIME[mime] || 'png'
  const raw =
    image.title?.trim() ||
    image.filePath?.split(/[\\/]/).pop()?.trim() ||
    ''
  if (raw) {
    const dot = raw.lastIndexOf('.')
    if (dot > 0 && dot < raw.length - 1) {
      return raw
    }
    return `${raw}.${ext}`
  }
  const ts = new Date()
    .toISOString()
    .replace(/[-:T.Z]/g, '')
    .slice(0, 14)
  return `image-${ts}.${ext}`
}

function estimateDataUrlBytes(dataUrl?: string): number | undefined {
  if (!dataUrl || !dataUrl.startsWith('data:')) return undefined
  const comma = dataUrl.indexOf(',')
  if (comma === -1) return undefined
  const header = dataUrl.slice(0, comma)
  const payload = dataUrl.slice(comma + 1)
  if (/;base64$/i.test(header)) {
    const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0
    return Math.max(0, Math.floor((payload.length * 3) / 4) - padding)
  }
  return new Blob([decodeURIComponent(payload)]).size
}

function renderImageToPng(
  src: string
): Promise<{ dataUrl: string; blob: Blob | null } | null> {
  return new Promise((resolve) => {
    const img = new Image()
    if (/^https?:\/\//i.test(src)) {
      img.crossOrigin = 'anonymous'
    }
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width
        const h = img.naturalHeight || img.height
        if (!w || !h) {
          resolve(null)
          return
        }
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          resolve(null)
          return
        }
        ctx.drawImage(img, 0, 0)
        const dataUrl = canvas.toDataURL('image/png')
        canvas.toBlob((blob) => {
          resolve({ dataUrl, blob })
        }, 'image/png')
      } catch {
        resolve(null)
      }
    }
    img.onerror = () => resolve(null)
    img.src = src
  })
}

async function copyImageAction(image: ImageLightboxItem): Promise<void> {
  const { pushToast } = useAppStore.getState()
  const api = getDesktopAPI()

  if (api?.clipboard?.writeImage) {
    const isNativeFriendlyDataUrl =
      /^data:image\/(png|jpeg|jpg);base64,/i.test(image.src)

    if (isNativeFriendlyDataUrl) {
      try {
        const ok = await api.clipboard.writeImage({
          dataUrl: image.src,
          filePath: image.filePath,
          baseDir: image.baseDir,
          name: inferImageFileName(image)
        })
        if (ok) {
          pushToast('已复制图像到剪贴板', 'success')
          return
        }
      } catch {
        // fall through to PNG canvas conversion
      }
    }

    const rendered = await renderImageToPng(image.src)
    if (rendered?.dataUrl) {
      try {
        const ok = await api.clipboard.writeImage({
          dataUrl: rendered.dataUrl,
          filePath: image.filePath,
          baseDir: image.baseDir,
          name: inferImageFileName(image)
        })
        if (ok) {
          pushToast('已复制图像到剪贴板', 'success')
          return
        }
      } catch {
        // fall through
      }
    }

    if (image.filePath) {
      try {
        const ok = await api.clipboard.writeImage({
          filePath: image.filePath,
          baseDir: image.baseDir,
          name: inferImageFileName(image)
        })
        if (ok) {
          pushToast('已复制图像到剪贴板', 'success')
          return
        }
      } catch {
        // fall through
      }
    }
  }

  // Browser preview mode fallback
  try {
    const rendered = await renderImageToPng(image.src)
    if (
      rendered?.blob &&
      typeof ClipboardItem !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.write === 'function'
    ) {
      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': rendered.blob })
      ])
      pushToast('已复制图像到剪贴板', 'success')
      return
    }
  } catch {
    // ignore
  }

  pushToast('复制图像失败', 'error')
}

async function downloadImageCopyAction(image: ImageLightboxItem): Promise<void> {
  const { pushToast } = useAppStore.getState()
  const api = getDesktopAPI()
  const suggestedName = inferImageFileName(image)

  if (api?.fs?.saveImageCopy) {
    try {
      let dataUrl = image.src
      if (!dataUrl.startsWith('data:') && !/^https?:\/\//i.test(dataUrl) && !image.filePath) {
        const rendered = await renderImageToPng(image.src)
        if (rendered?.dataUrl) {
          dataUrl = rendered.dataUrl
        }
      }
      const res = await api.fs.saveImageCopy({
        dataUrl,
        filePath: image.filePath,
        baseDir: image.baseDir,
        name: suggestedName
      })
      if (res.saved) {
        const savedName = res.filePath?.split(/[\\/]/).pop() || suggestedName
        pushToast(`已保存副本：${savedName}`, 'success')
      }
      return
    } catch (err) {
      pushToast(
        `保存副本失败：${err instanceof Error ? err.message : String(err)}`,
        'error'
      )
      return
    }
  }

  // Browser fallback
  try {
    const a = document.createElement('a')
    a.href = image.src
    a.download = suggestedName
    a.rel = 'noopener noreferrer'
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    pushToast(`已开始下载：${suggestedName}`, 'success')
  } catch {
    pushToast('下载副本失败', 'error')
  }
}

async function openImageInNewTabAction(image: ImageLightboxItem): Promise<void> {
  const { activeMainViewId, pushToast } = useAppStore.getState()
  const suggestedName = inferImageFileName(image)
  closeImageLightbox()

  if (!activeMainViewId) {
    useRightPanelStore.getState().openImagePreview({
      title: suggestedName,
      src: image.src,
      filePath: image.filePath
    })
    return
  }

  const api = getDesktopAPI()
  if (api?.fs?.openImageExternal) {
    try {
      await api.fs.openImageExternal({
        dataUrl: image.src,
        filePath: image.filePath,
        baseDir: image.baseDir,
        name: suggestedName
      })
      return
    } catch (err) {
      pushToast(
        `打开图像失败：${err instanceof Error ? err.message : String(err)}`,
        'error'
      )
      return
    }
  }

  if (image.src.startsWith('data:')) {
    try {
      const res = await fetch(image.src)
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      window.open(url, '_blank', 'noopener,noreferrer')
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
      return
    } catch {
      // fall through
    }
  }
  window.open(image.src, '_blank', 'noopener,noreferrer')
}

async function addImageToChatAction(image: ImageLightboxItem): Promise<void> {
  const { addComposerAttachments, pushToast } = useAppStore.getState()
  const api = getDesktopAPI()
  const suggestedName = inferImageFileName(image)

  let dataUrl: string | undefined = image.src.startsWith('data:')
    ? image.src
    : undefined
  let mimeType = inferMimeType(image)
  let sizeBytes = image.sizeBytes

  if (!dataUrl && image.filePath && api?.fs?.readAsAttachment) {
    try {
      const loaded = await api.fs.readAsAttachment(image.filePath, image.baseDir)
      if (loaded?.dataUrl) {
        dataUrl = loaded.dataUrl
        mimeType = loaded.mimeType || mimeType
        sizeBytes = loaded.sizeBytes ?? sizeBytes
      }
    } catch {
      // fall through to canvas conversion
    }
  }

  if (!dataUrl) {
    const rendered = await renderImageToPng(image.src)
    if (rendered?.dataUrl) {
      dataUrl = rendered.dataUrl
      mimeType = 'image/png'
      sizeBytes = rendered.blob?.size ?? estimateDataUrlBytes(rendered.dataUrl)
    }
  }

  if (!dataUrl) {
    pushToast('无法读取该图像数据，添加到聊天失败', 'error')
    return
  }

  const attachment: Attachment = {
    id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    kind: 'image',
    name: suggestedName,
    path: image.filePath,
    mimeType,
    dataUrl,
    sizeBytes: sizeBytes ?? estimateDataUrlBytes(dataUrl)
  }

  closeImageLightbox()
  if (image.onAddToChat) {
    image.onAddToChat(attachment)
  } else {
    addComposerAttachments([attachment], {
      sessionId: image.sessionId,
      focus: true
    })
  }
  pushToast('已添加到聊天', 'success')
}

async function revealImageInExplorerAction(image: ImageLightboxItem): Promise<void> {
  const { pushToast } = useAppStore.getState()
  const api = getDesktopAPI()
  const suggestedName = inferImageFileName(image)

  if (!api?.fs?.revealImageInExplorer) {
    pushToast('当前为浏览器预览模式，请在桌面端使用“在资源管理器中打开”', 'info')
    return
  }

  try {
    let dataUrl = image.src
    if (!dataUrl.startsWith('data:') && !/^https?:\/\//i.test(dataUrl) && !image.filePath) {
      const rendered = await renderImageToPng(image.src)
      if (rendered?.dataUrl) {
        dataUrl = rendered.dataUrl
      }
    }
    await api.fs.revealImageInExplorer({
      dataUrl,
      filePath: image.filePath,
      baseDir: image.baseDir,
      name: suggestedName
    })
  } catch (err) {
    pushToast(
      `在资源管理器中打开失败：${err instanceof Error ? err.message : String(err)}`,
      'error'
    )
  }
}

export function ImageLightboxHost() {
  const [lightbox, setLightbox] = useState<LightboxState | null>(null)
  const [menu, setMenu] = useState<ImageContextMenuRequest | null>(null)
  const [menuPos, setMenuPos] = useState<{ left: number; top: number }>({
    left: 0,
    top: 0
  })
  const menuRef = useRef<HTMLDivElement>(null)
  const menuOpenRef = useRef(false)
  menuOpenRef.current = Boolean(menu)

  useEffect(() => {
    const onLightbox: LightboxListener = (state) => {
      setLightbox(state)
    }
    const onMenu: ContextMenuListener = (req) => {
      setMenu(req)
      if (req) {
        setMenuPos({ left: req.x, top: req.y })
      }
    }
    lightboxListeners.add(onLightbox)
    contextMenuListeners.add(onMenu)
    return () => {
      lightboxListeners.delete(onLightbox)
      contextMenuListeners.delete(onMenu)
    }
  }, [])

  // Clamp context menu within viewport bounds
  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return
    const rect = menuRef.current.getBoundingClientRect()
    const margin = 8
    const maxLeft = Math.max(margin, window.innerWidth - rect.width - margin)
    const maxTop = Math.max(margin, window.innerHeight - rect.height - margin)
    setMenuPos({
      left: Math.min(Math.max(margin, menu.x), maxLeft),
      top: Math.min(Math.max(margin, menu.y), maxTop)
    })
  }, [menu])

  // Dismiss context menu on outside click / Escape / resize / blur / scroll
  useEffect(() => {
    if (!menu) return

    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && menuRef.current.contains(e.target as Node)) return
      setMenu(null)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setMenu(null)
      }
    }
    const onDismiss = () => setMenu(null)

    window.addEventListener('mousedown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', onDismiss)
    window.addEventListener('blur', onDismiss)
    window.addEventListener('scroll', onDismiss, true)

    return () => {
      window.removeEventListener('mousedown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', onDismiss)
      window.removeEventListener('blur', onDismiss)
      window.removeEventListener('scroll', onDismiss, true)
    }
  }, [menu])

  // Keyboard navigation & Escape close for Lightbox
  useEffect(() => {
    if (!lightbox) return

    const onKeyDown = (e: KeyboardEvent) => {
      if (menuOpenRef.current) return
      if (e.key === 'Escape') {
        e.preventDefault()
        setLightbox(null)
        return
      }
      if (lightbox.items.length > 1) {
        if (e.key === 'ArrowLeft') {
          e.preventDefault()
          setLightbox((prev) =>
            prev
              ? {
                  ...prev,
                  index: (prev.index - 1 + prev.items.length) % prev.items.length
                }
              : null
          )
        } else if (e.key === 'ArrowRight') {
          e.preventDefault()
          setLightbox((prev) =>
            prev
              ? {
                  ...prev,
                  index: (prev.index + 1) % prev.items.length
                }
              : null
          )
        }
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [lightbox])

  const currentImage = lightbox ? lightbox.items[lightbox.index] : null
  const hasMultiple = Boolean(lightbox && lightbox.items.length > 1)

  return (
    <>
      {lightbox && currentImage &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={currentImage.title || '图像预览'}
            onClick={() => {
              if (menuOpenRef.current) {
                setMenu(null)
                return
              }
              setLightbox(null)
            }}
            onContextMenu={(e) => {
              // Suppress default browser menu on backdrop
              e.preventDefault()
            }}
            className="fixed inset-0 z-[120] flex items-center justify-center bg-black/82 p-6 sm:p-10 animate-lightbox-fade"
          >
            {/* Subtle floating close button */}
            <button
              type="button"
              aria-label="关闭预览"
              title="关闭 (Esc)"
              onClick={(e) => {
                e.stopPropagation()
                setMenu(null)
                setLightbox(null)
              }}
              className="fixed top-4 right-4 z-[125] inline-flex h-9 w-9 items-center justify-center rounded-full bg-black/35 text-white/60 transition-colors hover:bg-black/65 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>

            {/* Gallery Previous Button */}
            {hasMultiple && (
              <button
                type="button"
                aria-label="上一张"
                onClick={(e) => {
                  e.stopPropagation()
                  setMenu(null)
                  setLightbox((prev) =>
                    prev
                      ? {
                          ...prev,
                          index:
                            (prev.index - 1 + prev.items.length) % prev.items.length
                        }
                      : null
                  )
                }}
                className="fixed left-4 top-1/2 z-[125] inline-flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/45 text-white/75 transition-colors hover:bg-black/75 hover:text-white"
              >
                <ChevronLeft className="h-5 w-5" />
              </button>
            )}

            {/* Centered Full Image */}
            <img
              src={currentImage.src}
              alt={currentImage.title || '图像预览'}
              draggable={false}
              onClick={(e) => {
                e.stopPropagation()
                if (menuOpenRef.current) {
                  setMenu(null)
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault()
                e.stopPropagation()
                openImageContextMenu({
                  x: e.clientX,
                  y: e.clientY,
                  image: currentImage
                })
              }}
              className="max-h-[86vh] max-w-[90vw] select-none rounded-xl object-contain shadow-[0_24px_80px_rgba(0,0,0,0.65)]"
            />

            {/* Gallery Next Button */}
            {hasMultiple && (
              <button
                type="button"
                aria-label="下一张"
                onClick={(e) => {
                  e.stopPropagation()
                  setMenu(null)
                  setLightbox((prev) =>
                    prev
                      ? {
                          ...prev,
                          index: (prev.index + 1) % prev.items.length
                        }
                      : null
                  )
                }}
                className="fixed right-4 top-1/2 z-[125] inline-flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/45 text-white/75 transition-colors hover:bg-black/75 hover:text-white"
              >
                <ChevronRight className="h-5 w-5" />
              </button>
            )}

            {/* Gallery Counter Pill */}
            {hasMultiple && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="fixed bottom-5 left-1/2 z-[125] -translate-x-1/2 rounded-full bg-black/55 px-3 py-1 font-mono text-xs text-white/80 backdrop-blur-xs"
              >
                {lightbox.index + 1} / {lightbox.items.length}
              </div>
            )}
          </div>,
          document.body
        )}

      {menu &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            data-image-context-menu="true"
            aria-label="图像操作菜单"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => {
              e.preventDefault()
              e.stopPropagation()
            }}
            style={{
              left: `${menuPos.left}px`,
              top: `${menuPos.top}px`,
              boxShadow: 'var(--shadow-lg)'
            }}
            className="fixed z-[140] min-w-[184px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1.5 text-[13px] text-[var(--text-primary)] select-none animate-stream-fade"
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const target = menu.image
                setMenu(null)
                void copyImageAction(target)
              }}
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-surface)]"
            >
              <Copy className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
              <span>复制图像</span>
            </button>

            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const target = menu.image
                setMenu(null)
                void downloadImageCopyAction(target)
              }}
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-surface)]"
            >
              <Download className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
              <span>下载副本</span>
            </button>

            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const target = menu.image
                setMenu(null)
                void openImageInNewTabAction(target)
              }}
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-surface)]"
            >
              <ExternalLink className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
              <span>在新标签页中打开图像</span>
            </button>

            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const target = menu.image
                setMenu(null)
                void addImageToChatAction(target)
              }}
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-surface)]"
            >
              <MessageSquarePlus className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
              <span>添加到聊天</span>
            </button>

            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const target = menu.image
                setMenu(null)
                void revealImageInExplorerAction(target)
              }}
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-surface)]"
            >
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
              <span>在资源管理器中打开</span>
            </button>
          </div>,
          document.body
        )}
    </>
  )
}
