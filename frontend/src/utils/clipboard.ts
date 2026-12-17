import type { ClipboardReadResult } from '@shared/protocol'
import type { Attachment, QuotedTextItem } from '@/types/models'
import { getDesktopAPI } from '@/services/desktop-client'

export const PI_INTERNAL_FILE_MIME = 'application/x-pi-file-path'

const IMAGE_EXT_SET = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'svg',
  'bmp',
  'ico',
  'avif'
])

const IMAGE_MIME_BY_EXT: Record<string, string> = {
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

function getFileExtension(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

export function isImageFileLike(file: File): boolean {
  if (file.type && file.type.startsWith('image/')) return true
  const ext = getFileExtension(file.name)
  return IMAGE_EXT_SET.has(ext)
}

export async function writeTextToClipboard(text: string): Promise<boolean> {
  const api = getDesktopAPI()
  if (api?.clipboard?.writeText) {
    try {
      await api.clipboard.writeText(text)
      return true
    } catch {
      // fall through
    }
  }
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // fall through to legacy execCommand
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    ta.style.pointerEvents = 'none'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch {
    return false
  }
}

function blobToDataUrl(blob: Blob): Promise<string | undefined> {
  return new Promise((resolve) => {
    const reader = new FileReader()
    reader.onload = () => {
      resolve(typeof reader.result === 'string' ? reader.result : undefined)
    }
    reader.onerror = () => resolve(undefined)
    reader.readAsDataURL(blob)
  })
}

export async function filesToAttachments(
  files: FileList | File[] | null | undefined
): Promise<Attachment[]> {
  if (!files || files.length === 0) return []
  const api = getDesktopAPI()
  const list = Array.from(files)

  const results = await Promise.all(
    list.map(async (file): Promise<Attachment> => {
      const id = `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
      const localPath = api?.fs?.getPathForFile?.(file) || undefined
      const isImg = isImageFileLike(file)
      const ext = getFileExtension(file.name)
      const mimeType =
        file.type ||
        (isImg ? IMAGE_MIME_BY_EXT[ext] || 'image/png' : 'application/octet-stream')

      if (isImg) {
        const dataUrl = await blobToDataUrl(file)
        return {
          id,
          kind: 'image',
          name: file.name || `image-${Date.now()}.png`,
          path: localPath,
          mimeType,
          sizeBytes: file.size,
          dataUrl
        }
      }

      return {
        id,
        kind: 'file',
        name: file.name || '未命名文件',
        path: localPath,
        mimeType,
        sizeBytes: file.size
      }
    })
  )

  return results
}

export async function extractDroppedAttachments(
  dataTransfer: DataTransfer | null | undefined
): Promise<Attachment[]> {
  if (!dataTransfer) return []

  // 1. Native OS files dragged from Explorer / Finder
  if (dataTransfer.files && dataTransfer.files.length > 0) {
    return filesToAttachments(dataTransfer.files)
  }

  // 2. Internal file dragged from Right Sidebar FileTreePane
  const internalRaw = dataTransfer.getData(PI_INTERNAL_FILE_MIME)
  if (internalRaw) {
    try {
      const parsed = JSON.parse(internalRaw) as { path?: string; name?: string }
      if (parsed.path) {
        const api = getDesktopAPI()
        if (api?.fs?.readAsAttachment) {
          const att = await api.fs.readAsAttachment(parsed.path)
          if (att) return [att]
        }
        return [
          {
            id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            kind: 'file',
            name: parsed.name || parsed.path.split(/[\\/]/).pop() || parsed.path,
            path: parsed.path,
            mimeType: 'text/plain'
          }
        ]
      }
    } catch {
      // ignore malformed internal drag payload
    }
  }

  return []
}

export function hasDraggableFiles(dataTransfer: DataTransfer | null | undefined): boolean {
  if (!dataTransfer) return false
  const types = Array.from(dataTransfer.types ?? [])
  return types.includes('Files') || types.includes(PI_INTERNAL_FILE_MIME)
}

export async function readSystemClipboard(): Promise<ClipboardReadResult> {
  const api = getDesktopAPI()
  if (api?.clipboard?.read) {
    try {
      return await api.clipboard.read()
    } catch {
      // fall through to browser Clipboard API
    }
  }

  // Browser preview mode fallback
  try {
    if (navigator.clipboard && typeof navigator.clipboard.read === 'function') {
      const items = await navigator.clipboard.read()
      const imageAttachments: Attachment[] = []
      let plainText = ''

      for (const item of items) {
        const imageType = item.types.find((t) => t.startsWith('image/'))
        if (imageType) {
          const blob = await item.getType(imageType)
          const dataUrl = await blobToDataUrl(blob)
          const ext = imageType.split('/')[1] || 'png'
          imageAttachments.push({
            id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            kind: 'image',
            name: `clipboard-${Date.now()}.${ext}`,
            mimeType: imageType,
            sizeBytes: blob.size,
            dataUrl
          })
        } else if (item.types.includes('text/plain')) {
          const blob = await item.getType('text/plain')
          plainText += await blob.text()
        }
      }

      if (imageAttachments.length > 0 && !plainText.trim()) {
        return { kind: 'image', attachments: imageAttachments }
      }
      if (plainText.length > 0) {
        return { kind: 'text', text: plainText }
      }
      if (imageAttachments.length > 0) {
        return { kind: 'image', attachments: imageAttachments }
      }
    }
  } catch {
    // fall through to readText
  }

  try {
    if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
      const text = await navigator.clipboard.readText()
      if (text.length > 0) {
        return { kind: 'text', text }
      }
    }
  } catch {
    // clipboard permission denied or unavailable
  }

  return { kind: 'empty' }
}

export function handleComposerPaste(
  e: {
    clipboardData: DataTransfer | null
    preventDefault: () => void
  },
  callbacks: {
    onAttachments: (attachments: Attachment[]) => void
    onToast?: (message: string) => void
  }
): void {
  const items = e.clipboardData?.items
  const pastedFiles: File[] = []
  if (items) {
    for (const item of Array.from(items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile()
        if (f) pastedFiles.push(f)
      }
    }
  }
  if (
    pastedFiles.length === 0 &&
    e.clipboardData?.files &&
    e.clipboardData.files.length > 0
  ) {
    pastedFiles.push(...Array.from(e.clipboardData.files))
  }

  const plainText = e.clipboardData?.getData('text/plain') ?? ''
  const api = getDesktopAPI()

  if (pastedFiles.length > 0) {
    if (!plainText) {
      e.preventDefault()
    }

    // On Windows Explorer multi-file copy, Chromium's clipboardData may only expose 1 file (FileNameW)
    // while the OS FileDropList (CF_HDROP) holds all selected files. Query the native clipboard when
    // a single OS-backed file is detected so multi-file selections are never truncated.
    const singleLocalPath =
      pastedFiles.length === 1 ? api?.fs?.getPathForFile?.(pastedFiles[0]) : ''
    if (singleLocalPath && api?.clipboard?.read) {
      void readSystemClipboard().then(async (payload) => {
        if (
          (payload.kind === 'files' || payload.kind === 'image') &&
          payload.attachments &&
          payload.attachments.length > 0
        ) {
          callbacks.onAttachments(payload.attachments)
          const label = payload.kind === 'image' ? '图片' : '文件'
          callbacks.onToast?.(`已粘贴 ${payload.attachments.length} 个${label}附件`)
          return
        }
        const next = await filesToAttachments(pastedFiles)
        if (next.length > 0) {
          callbacks.onAttachments(next)
          callbacks.onToast?.(`已粘贴 ${next.length} 个附件`)
        }
      })
      return
    }

    void filesToAttachments(pastedFiles).then((next) => {
      if (next.length > 0) {
        callbacks.onAttachments(next)
        callbacks.onToast?.(`已粘贴 ${next.length} 个附件`)
      }
    })
    return
  }

  // Fallback for OS File Explorer copy (e.g. multiple files on Windows) where Chromium clipboardData is empty
  if (!plainText && api?.clipboard?.read) {
    void readSystemClipboard().then((payload) => {
      if (
        (payload.kind === 'files' || payload.kind === 'image') &&
        payload.attachments &&
        payload.attachments.length > 0
      ) {
        callbacks.onAttachments(payload.attachments)
        const label = payload.kind === 'image' ? '图片' : '文件'
        callbacks.onToast?.(`已粘贴 ${payload.attachments.length} 个${label}附件`)
      }
    })
  }
}

/**
 * Updates an <input> or <textarea> value in a way that triggers React's synthetic onChange,
 * then restores focus and cursor selection cleanly.
 */
export function replaceRangeInEditable(
  el: HTMLTextAreaElement | HTMLInputElement,
  start: number,
  end: number,
  replacement: string
): void {
  const prev = el.value
  const safeStart = Math.max(0, Math.min(start, prev.length))
  const safeEnd = Math.max(safeStart, Math.min(end, prev.length))
  const nextValue = prev.slice(0, safeStart) + replacement + prev.slice(safeEnd)
  const nextCaret = safeStart + replacement.length

  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value')
  if (descriptor?.set) {
    descriptor.set.call(el, nextValue)
  } else {
    el.value = nextValue
  }

  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.focus()
  try {
    el.setSelectionRange(nextCaret, nextCaret)
  } catch {
    // ignore for input types that don't support selectionRange
  }
}

export interface ComposerPasteTarget {
  getTextarea: () => HTMLTextAreaElement | null
  onAttachments: (attachments: Attachment[]) => void
}

const composerPasteTargets = new WeakMap<HTMLElement, ComposerPasteTarget>()

export function registerComposerPasteTarget(
  containerEl: HTMLElement | null,
  target: ComposerPasteTarget
): () => void {
  if (!containerEl) return () => {}
  composerPasteTargets.set(containerEl, target)
  return () => {
    composerPasteTargets.delete(containerEl)
  }
}

export function findComposerPasteTarget(
  startNode: EventTarget | null
): ComposerPasteTarget | null {
  let cur = startNode instanceof HTMLElement ? startNode : null
  while (cur) {
    const found = composerPasteTargets.get(cur)
    if (found) return found
    cur = cur.parentElement
  }
  return null
}

export function formatQuotedPrompt(
  quotes: QuotedTextItem[],
  userText: string
): string {
  const cleanUser = userText.trim()
  if (!quotes || quotes.length === 0) return cleanUser

  const formattedQuotes = quotes
    .map((q) => {
      const normalized = q.text.replace(/\r\n/g, '\n').trim()
      if (!normalized) return ''
      const body = normalized
        .split('\n')
        .map((line) => (line.length > 0 ? `> ${line}` : '>'))
        .join('\n')
      return q.source ? `> [${q.source}]\n${body}` : body
    })
    .filter(Boolean)

  if (formattedQuotes.length === 0) return cleanUser
  const quoteBlock = formattedQuotes.join('\n\n')
  return cleanUser ? `${quoteBlock}\n\n${cleanUser}` : quoteBlock
}
