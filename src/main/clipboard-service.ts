import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { clipboard, ClipboardItem, nativeImage } from 'electron'
import type {
  Attachment,
  ClipboardReadResult,
  ImageActionPayload
} from '../shared/protocol'
import { readFileAsAttachment, resolveLocalTargetPath } from './workspace-fs'

function parseFileUriList(raw: string): string[] {
  const paths: string[] = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    if (/^file:\/\//i.test(trimmed)) {
      try {
        const p = fileURLToPath(trimmed)
        if (p) paths.push(p)
      } catch {
        // ignore invalid file URI
      }
    }
  }
  return paths
}

function parseWin32DropFilesBuffer(buf: Buffer): string[] {
  if (buf.length < 22) return []
  const offset = buf.readUInt32LE(0)
  const isWide = buf.readUInt32LE(16) !== 0
  if (offset < 20 || offset >= buf.length) return []

  const payload = buf.subarray(offset)
  if (isWide) {
    const decoded = payload.toString('utf16le')
    const doubleNull = decoded.indexOf('\0\0')
    const slice = doubleNull >= 0 ? decoded.slice(0, doubleNull) : decoded
    return slice
      .split('\0')
      .map((s) => s.trim())
      .filter(Boolean)
  }

  const decoded = payload.toString('latin1')
  const doubleNull = decoded.indexOf('\0\0')
  const slice = doubleNull >= 0 ? decoded.slice(0, doubleNull) : decoded
  return slice
    .split('\0')
    .map((s) => s.trim())
    .filter(Boolean)
}

function readWindowsFileDropListViaPowerShell(): Promise<string[]> {
  return new Promise((resolve) => {
    const psScript =
      '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ' +
      '$items = Get-Clipboard -Format FileDropList; ' +
      'if ($items) { $items | ForEach-Object { $_.FullName } }'

    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      { timeout: 1800, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout) => {
        if (err || !stdout) {
          resolve([])
          return
        }
        const lines = stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
        resolve(lines)
      }
    )
  })
}

function dedupeExistingPaths(candidates: string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of candidates) {
    const clean = raw.trim()
    if (!clean || seen.has(clean)) continue
    if (existsSync(clean)) {
      seen.add(clean)
      result.push(clean)
    }
  }
  return result
}

async function readBlobFromItem(
  item: Electron.ClipboardItem,
  mimeType: string
): Promise<Buffer | null> {
  try {
    const data = await item.getType(mimeType)
    if (data && typeof (data as Blob).arrayBuffer === 'function') {
      const ab = await (data as Blob).arrayBuffer()
      return Buffer.from(ab)
    }
  } catch {
    // ignore missing or unreadable type
  }
  return null
}

async function extractFilePathsFromItems(
  items: Electron.ClipboardItem[]
): Promise<string[]> {
  const found: string[] = []

  for (const item of items) {
    for (const type of item.types) {
      if (type === 'text/uri-list') {
        const buf = await readBlobFromItem(item, type)
        if (buf && buf.length > 0) {
          found.push(...parseFileUriList(buf.toString('utf-8')))
        }
      } else if (/CF_HDROP/i.test(type)) {
        const buf = await readBlobFromItem(item, type)
        if (buf && buf.length >= 22) {
          found.push(...parseWin32DropFilesBuffer(buf))
        }
      } else if (/FileNameW/i.test(type)) {
        const buf = await readBlobFromItem(item, type)
        if (buf && buf.length > 0) {
          const single = buf.toString('utf16le').replace(/\0[\s\S]*$/, '').trim()
          if (single) found.push(single)
        }
      } else if (/NSFilenamesPboardType/i.test(type)) {
        const buf = await readBlobFromItem(item, type)
        if (buf && buf.length > 0) {
          const xml = buf.toString('utf-8')
          const regex = /<string>([\s\S]*?)<\/string>/g
          let m: RegExpExecArray | null
          while ((m = regex.exec(xml)) !== null) {
            const decoded = m[1]
              .replace(/&amp;/g, '&')
              .replace(/&lt;/g, '<')
              .replace(/&gt;/g, '>')
              .replace(/&quot;/g, '"')
              .replace(/&#39;/g, "'")
              .trim()
            if (decoded) found.push(decoded)
          }
        }
      } else if (/public\.file-url/i.test(type)) {
        const buf = await readBlobFromItem(item, type)
        if (buf && buf.length > 0) {
          found.push(...parseFileUriList(buf.toString('utf-8')))
        }
      }
    }
  }

  return dedupeExistingPaths(found)
}

async function extractImagesFromItems(
  items: Electron.ClipboardItem[]
): Promise<Attachment[]> {
  const attachments: Attachment[] = []
  const ts = new Date()
    .toISOString()
    .replace(/[-:T.Z]/g, '')
    .slice(0, 14)

  for (const item of items) {
    const imgType = item.types.find((t) => t.startsWith('image/'))
    if (!imgType) continue
    const buf = await readBlobFromItem(item, imgType)
    if (!buf || buf.byteLength === 0) continue

    const rawExt = imgType.split('/')[1]?.split('+')[0]?.toLowerCase() || 'png'
    const ext = rawExt === 'jpeg' ? 'jpg' : rawExt
    attachments.push({
      id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      kind: 'image',
      name: `clipboard-${ts}.${ext}`,
      mimeType: imgType,
      dataUrl: `data:${imgType};base64,${buf.toString('base64')}`,
      sizeBytes: buf.byteLength
    })
  }

  return attachments
}

async function hasWindowsFileDropFormat(): Promise<boolean> {
  if (process.platform !== 'win32') return false
  const candidates = [
    'electron application/osclipboard;format="FileNameW"',
    'electron application/osclipboard;format="CF_HDROP"',
    'text/uri-list'
  ]
  for (const fmt of candidates) {
    try {
      if (await clipboard.has(fmt)) {
        return true
      }
    } catch {
      // ignore unsupported format check
    }
  }
  return false
}

export async function readClipboardPayload(): Promise<ClipboardReadResult> {
  let items: Electron.ClipboardItem[] = []
  try {
    items = await clipboard.read()
  } catch {
    items = []
  }

  // 1. Check files from clipboard items first (Linux/macOS/Windows)
  let filePaths = await extractFilePathsFromItems(items)

  // On Windows, Explorer copies put FileNameW / CF_HDROP on the clipboard;
  // query FileDropList when file format is present so multi-file selection is fully captured.
  if (process.platform === 'win32') {
    const hasWinFiles = filePaths.length > 0 || (await hasWindowsFileDropFormat())
    if (hasWinFiles) {
      const psPaths = dedupeExistingPaths(await readWindowsFileDropListViaPowerShell())
      if (psPaths.length > 0) {
        filePaths = psPaths
      }
    }
  }

  if (filePaths.length > 0) {
    const attachments: Attachment[] = []
    for (const filePath of filePaths) {
      const att = readFileAsAttachment(filePath)
      if (att) attachments.push(att)
    }
    if (attachments.length > 0) {
      return { kind: 'files', attachments }
    }
  }

  // 2. Read plain text and bitmap images
  let text = ''
  try {
    text = await clipboard.readText()
  } catch {
    text = ''
  }

  const imageAttachments = await extractImagesFromItems(items)

  // 3. Screenshot / "Copy image" when no plain text is present
  if (imageAttachments.length > 0 && !text.trim()) {
    return { kind: 'image', attachments: imageAttachments }
  }

  // 4. Plain text
  if (text.length > 0) {
    return { kind: 'text', text }
  }

  // 5. Fallback image if text was whitespace-only
  if (imageAttachments.length > 0) {
    return { kind: 'image', attachments: imageAttachments }
  }

  // 6. Last-resort Windows Explorer file check when clipboard.read() didn't expose raw file formats
  if (process.platform === 'win32') {
    const fallbackPaths = dedupeExistingPaths(
      await readWindowsFileDropListViaPowerShell()
    )
    if (fallbackPaths.length > 0) {
      const attachments: Attachment[] = []
      for (const filePath of fallbackPaths) {
        const att = readFileAsAttachment(filePath)
        if (att) attachments.push(att)
      }
      if (attachments.length > 0) {
        return { kind: 'files', attachments }
      }
    }
  }

  return { kind: 'empty' }
}

export async function writeClipboardText(text: string): Promise<void> {
  await clipboard.writeText(text)
}

async function writePngBufferToClipboard(pngBuf: Buffer): Promise<boolean> {
  if (!pngBuf || pngBuf.byteLength === 0) return false
  const blob = new Blob([new Uint8Array(pngBuf)], { type: 'image/png' })
  await clipboard.write([new ClipboardItem({ 'image/png': blob })])
  return true
}

export async function writeClipboardImage(
  payload: ImageActionPayload
): Promise<boolean> {
  if (payload.dataUrl) {
    try {
      const fromDataUrl = nativeImage.createFromDataURL(payload.dataUrl)
      if (!fromDataUrl.isEmpty()) {
        return await writePngBufferToClipboard(fromDataUrl.toPNG())
      }
    } catch {
      // fall through to buffer decode
    }

    const match = /^data:([^;]+);base64,(.+)$/i.exec(payload.dataUrl.trim())
    if (match?.[2]) {
      try {
        const buf = Buffer.from(match[2], 'base64')
        const fromBuf = nativeImage.createFromBuffer(buf)
        if (!fromBuf.isEmpty()) {
          return await writePngBufferToClipboard(fromBuf.toPNG())
        }
        if (match[1].toLowerCase() === 'image/png' && buf.byteLength > 0) {
          return await writePngBufferToClipboard(buf)
        }
      } catch {
        // fall through to file path
      }
    }
  }

  if (payload.filePath) {
    const resolved = resolveLocalTargetPath(payload.filePath, payload.baseDir)
    if (resolved && existsSync(resolved)) {
      try {
        const fromPath = nativeImage.createFromPath(resolved)
        if (!fromPath.isEmpty()) {
          return await writePngBufferToClipboard(fromPath.toPNG())
        }
      } catch {
        // ignore
      }
    }
  }

  return false
}
