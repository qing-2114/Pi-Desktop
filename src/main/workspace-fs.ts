import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  openSync,
  closeSync,
  readSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { basename, extname, isAbsolute, join, normalize, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type {
  Attachment,
  ImageActionPayload,
  PreviewFileKind,
  WorkspaceFileContent,
  WorkspaceFileEntry
} from '../shared/protocol'

const DEFAULT_IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'out',
  '.next',
  '.nuxt',
  '.vite',
  '__pycache__',
  '.venv',
  'venv',
  'target',
  '.turbo',
  'coverage',
  '.cache',
  '.idea',
  '.vscode'
])

const IMAGE_MIME: Record<string, string> = {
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

const MARKDOWN_EXTS = new Set(['md', 'mdx', 'markdown'])

const MAX_TEXT_BYTES = 1.5 * 1024 * 1024 // 1.5 MB
const MAX_IMAGE_BYTES = 20 * 1024 * 1024 // 20 MB
const MAX_PDF_BYTES = 35 * 1024 * 1024 // 35 MB

export function resolveLocalTargetPath(rawTarget: string, baseDir?: string): string {
  let target = rawTarget.trim()
  if (
    (target.startsWith('"') && target.endsWith('"')) ||
    (target.startsWith("'") && target.endsWith("'"))
  ) {
    target = target.slice(1, -1).trim()
  }

  const buildCandidate = (p: string): string => {
    const clean = p.trim()
    if (!clean) return ''
    if (isAbsolute(clean) || /^[a-zA-Z]:[\\/]/.test(clean)) {
      return normalize(clean)
    }
    if (baseDir && baseDir.trim()) {
      return normalize(resolve(baseDir, clean))
    }
    return normalize(resolve(clean))
  }

  // If the raw path already exists as-is (e.g. directory names containing '#'), return it directly
  if (!/^file:\/\//i.test(target)) {
    const exactCandidate = buildCandidate(target)
    if (exactCandidate && existsSync(exactCandidate)) {
      return exactCandidate
    }
  }

  if (/^file:\/\//i.test(target)) {
    const withoutHashOrQuery = target.split(/[?#]/)[0]
    try {
      target = fileURLToPath(withoutHashOrQuery)
    } catch {
      let fallback = withoutHashOrQuery.replace(/^file:\/+/i, '')
      try {
        fallback = decodeURIComponent(fallback)
      } catch {
        // keep as-is
      }
      if (process.platform === 'win32') {
        if (/^[a-zA-Z]:/.test(fallback)) {
          target = fallback
        } else {
          target = `/${fallback}`
        }
      } else {
        target = `/${fallback}`
      }
    }
  } else {
    // Strip hash anchors such as #L10-L20
    const hashIdx = target.indexOf('#')
    if (hashIdx > 0) {
      target = target.slice(0, hashIdx)
    }
    // Strip trailing :line or :line:col while preserving Windows drive colon (e.g. C:\...)
    const lineMatch = /^(.+?):(\d+)(?::(\d+))?$/.exec(target)
    if (lineMatch && lineMatch[1].length > 1) {
      target = lineMatch[1]
    }
  }

  const primary = buildCandidate(target)
  if (primary && existsSync(primary)) {
    return primary
  }

  // Fallback: URI-decode (e.g. spaces encoded as %20 in Markdown links)
  try {
    const decoded = decodeURIComponent(target)
    if (decoded !== target) {
      const decodedPath = buildCandidate(decoded)
      if (decodedPath && existsSync(decodedPath)) {
        return decodedPath
      }
    }
  } catch {
    // ignore malformed URI sequences
  }

  return primary
}

function toPosixRelative(rootDir: string, fullPath: string): string {
  const rel = relative(rootDir, fullPath)
  return rel.replace(/\\/g, '/')
}

function sortEntries(entries: WorkspaceFileEntry[]): WorkspaceFileEntry[] {
  return entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
    return a.name.localeCompare(b.name, undefined, {
      numeric: true,
      sensitivity: 'base'
    })
  })
}

export function listDirectoryEntries(
  dirPath: string,
  rootDir?: string,
  opts?: { showHidden?: boolean }
): WorkspaceFileEntry[] {
  const resolvedDir = normalize(dirPath)
  if (!resolvedDir || !existsSync(resolvedDir)) return []
  const baseRoot = rootDir ? normalize(rootDir) : resolvedDir
  const showHidden = Boolean(opts?.showHidden)

  let dirents
  try {
    dirents = readdirSync(resolvedDir, { withFileTypes: true })
  } catch {
    return []
  }

  const entries: WorkspaceFileEntry[] = []
  for (const d of dirents) {
    if (!showHidden) {
      if (d.name === '.git' || d.name === '.DS_Store' || d.name === 'Thumbs.db') {
        continue
      }
      if (d.isDirectory() && DEFAULT_IGNORED_DIRS.has(d.name)) {
        continue
      }
    }

    const fullPath = join(resolvedDir, d.name)
    const isDir = d.isDirectory()
    let size: number | undefined
    if (!isDir) {
      try {
        size = statSync(fullPath).size
      } catch {
        size = undefined
      }
    }
    const ext = isDir ? undefined : extname(d.name).replace(/^\./, '').toLowerCase()
    entries.push({
      name: d.name,
      path: fullPath,
      relativePath: toPosixRelative(baseRoot, fullPath),
      isDir,
      size,
      ext: ext || undefined
    })
  }

  return sortEntries(entries)
}

export function listWorkspaceTree(
  rootDir: string,
  opts?: { showHidden?: boolean; maxDepth?: number; maxEntries?: number }
): WorkspaceFileEntry[] {
  const resolvedRoot = normalize(rootDir)
  if (!resolvedRoot || !existsSync(resolvedRoot)) return []

  const maxDepth = opts?.maxDepth ?? 4
  const maxEntries = opts?.maxEntries ?? 1200
  const showHidden = Boolean(opts?.showHidden)
  let count = 0

  const walk = (dir: string, depth: number): WorkspaceFileEntry[] => {
    if (count >= maxEntries) return []
    const items = listDirectoryEntries(dir, resolvedRoot, { showHidden })
    const result: WorkspaceFileEntry[] = []
    for (const item of items) {
      if (count >= maxEntries) break
      count++
      if (item.isDir && depth < maxDepth) {
        item.children = walk(item.path, depth + 1)
      }
      result.push(item)
    }
    return result
  }

  return walk(resolvedRoot, 0)
}

function isBufferLikelyBinary(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 8192)
  let suspicious = 0
  for (let i = 0; i < sampleLen; i++) {
    const byte = buf[i]
    if (byte === 0) return true
    if (byte < 7 || (byte > 14 && byte < 32)) {
      suspicious++
    }
  }
  return sampleLen > 0 && suspicious / sampleLen > 0.3
}

export function readFileForPreview(
  targetPath: string,
  baseDir?: string
): WorkspaceFileContent {
  const resolved = resolveLocalTargetPath(targetPath, baseDir)
  if (!resolved || !existsSync(resolved)) {
    throw new Error(`找不到文件：${resolved || targetPath}`)
  }

  const stat = statSync(resolved)
  if (stat.isDirectory()) {
    throw new Error(`目标是一个目录，无法作为文件预览：${resolved}`)
  }

  const name = basename(resolved)
  const ext = extname(name).replace(/^\./, '').toLowerCase()
  const relativePath =
    baseDir && baseDir.trim()
      ? toPosixRelative(normalize(baseDir), resolved)
      : name
  const sizeBytes = stat.size

  // 1. Image files
  if (ext in IMAGE_MIME) {
    const mimeType = IMAGE_MIME[ext]
    if (sizeBytes > MAX_IMAGE_BYTES) {
      return {
        path: resolved,
        relativePath,
        name,
        ext,
        kind: 'image',
        mimeType,
        sizeBytes,
        error: `图片体积超过预览上限（${(sizeBytes / 1024 / 1024).toFixed(1)} MB > 20 MB）`
      }
    }
    const raw = readFileSync(resolved)
    const dataUrl = `data:${mimeType};base64,${raw.toString('base64')}`
    return {
      path: resolved,
      relativePath,
      name,
      ext,
      kind: 'image',
      mimeType,
      sizeBytes,
      dataUrl
    }
  }

  // 2. PDF files
  if (ext === 'pdf') {
    const mimeType = 'application/pdf'
    if (sizeBytes > MAX_PDF_BYTES) {
      return {
        path: resolved,
        relativePath,
        name,
        ext,
        kind: 'pdf',
        mimeType,
        sizeBytes,
        error: `PDF 体积超过预览上限（${(sizeBytes / 1024 / 1024).toFixed(1)} MB > 35 MB），请使用默认应用打开`
      }
    }
    const raw = readFileSync(resolved)
    const dataUrl = `data:application/pdf;base64,${raw.toString('base64')}`
    return {
      path: resolved,
      relativePath,
      name,
      ext,
      kind: 'pdf',
      mimeType,
      sizeBytes,
      dataUrl
    }
  }

  // 3. Text / Markdown / Binary detection
  const readBytes = Math.min(sizeBytes, MAX_TEXT_BYTES)
  const truncated = sizeBytes > MAX_TEXT_BYTES
  const buf = Buffer.alloc(readBytes)
  if (readBytes > 0) {
    const fd = openSync(resolved, 'r')
    try {
      readSync(fd, buf, 0, readBytes, 0)
    } finally {
      closeSync(fd)
    }
  }

  if (isBufferLikelyBinary(buf)) {
    return {
      path: resolved,
      relativePath,
      name,
      ext,
      kind: 'binary',
      mimeType: 'application/octet-stream',
      sizeBytes
    }
  }

  const kind: PreviewFileKind = MARKDOWN_EXTS.has(ext) ? 'markdown' : 'code'
  return {
    path: resolved,
    relativePath,
    name,
    ext,
    kind,
    mimeType: kind === 'markdown' ? 'text/markdown' : 'text/plain',
    sizeBytes,
    content: buf.toString('utf-8'),
    truncated
  }
}

const FILE_MIME_BY_EXT: Record<string, string> = {
  ...IMAGE_MIME,
  pdf: 'application/pdf',
  json: 'application/json',
  md: 'text/markdown',
  mdx: 'text/markdown',
  txt: 'text/plain',
  csv: 'text/csv',
  html: 'text/html',
  htm: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  mjs: 'text/javascript',
  cjs: 'text/javascript',
  ts: 'text/typescript',
  tsx: 'text/typescript',
  xml: 'application/xml',
  zip: 'application/zip',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
}

export function readFileAsAttachment(
  targetPath: string,
  baseDir?: string
): Attachment | null {
  const resolved = resolveLocalTargetPath(targetPath, baseDir)
  if (!resolved || !existsSync(resolved)) {
    return null
  }
  let stat
  try {
    stat = statSync(resolved)
  } catch {
    return null
  }

  const name = basename(resolved) || resolved
  const id = `att-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`

  if (stat.isDirectory()) {
    return {
      id,
      kind: 'file',
      name,
      path: resolved,
      mimeType: 'inode/directory',
      sizeBytes: 0
    }
  }

  const ext = extname(resolved).replace(/^\./, '').toLowerCase()
  const imageMime = IMAGE_MIME[ext]
  if (imageMime) {
    let dataUrl: string | undefined
    if (stat.size <= MAX_IMAGE_BYTES) {
      try {
        const raw = readFileSync(resolved)
        dataUrl = `data:${imageMime};base64,${raw.toString('base64')}`
      } catch {
        // leave dataUrl undefined; path is still preserved
      }
    }
    return {
      id,
      kind: 'image',
      name,
      path: resolved,
      mimeType: imageMime,
      sizeBytes: stat.size,
      dataUrl
    }
  }

  return {
    id,
    kind: 'file',
    name,
    path: resolved,
    mimeType: FILE_MIME_BY_EXT[ext] ?? 'application/octet-stream',
    sizeBytes: stat.size
  }
}

const EXT_BY_IMAGE_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'image/x-icon': 'ico',
  'image/vnd.microsoft.icon': 'ico',
  'image/avif': 'avif'
}

function sanitizeImageFileName(raw: string | undefined, fallbackExt: string): string {
  const safeExt = fallbackExt.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'png'
  const base = (raw ?? '')
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()

  if (!base) {
    const ts = new Date()
      .toISOString()
      .replace(/[-:T.Z]/g, '')
      .slice(0, 14)
    return `image-${ts}.${safeExt}`
  }

  const currentExt = extname(base).replace(/^\./, '').toLowerCase()
  if (currentExt && IMAGE_MIME[currentExt]) {
    return base
  }
  return `${base}.${safeExt}`
}

export async function resolveImagePayloadBytes(payload: ImageActionPayload): Promise<{
  buffer: Buffer
  ext: string
  suggestedName: string
  existingPath?: string
}> {
  if (payload.filePath) {
    const resolved = resolveLocalTargetPath(payload.filePath, payload.baseDir)
    if (resolved && existsSync(resolved)) {
      const stat = statSync(resolved)
      if (!stat.isDirectory()) {
        const buffer = readFileSync(resolved)
        const fileExt = extname(resolved).replace(/^\./, '').toLowerCase() || 'png'
        const suggestedName = sanitizeImageFileName(
          payload.name || basename(resolved),
          fileExt
        )
        return { buffer, ext: fileExt, suggestedName, existingPath: resolved }
      }
    }
  }

  const rawDataUrl = (payload.dataUrl ?? '').trim()
  if (rawDataUrl.startsWith('data:')) {
    const match = /^data:([^;,]+)(?:;charset=[^;,]+)?(;base64)?,([\s\S]*)$/i.exec(rawDataUrl)
    if (!match) {
      throw new Error('无效的图片 Data URL')
    }
    const mime = match[1].toLowerCase()
    const isBase64 = Boolean(match[2])
    const body = match[3] ?? ''
    const buffer = isBase64
      ? Buffer.from(body, 'base64')
      : Buffer.from(decodeURIComponent(body), 'utf-8')
    const ext = EXT_BY_IMAGE_MIME[mime] || mime.split('/')[1]?.split('+')[0] || 'png'
    const suggestedName = sanitizeImageFileName(payload.name, ext)
    return { buffer, ext, suggestedName }
  }

  if (/^https?:\/\//i.test(rawDataUrl)) {
    const res = await fetch(rawDataUrl)
    if (!res.ok) {
      throw new Error(`下载图片失败 (HTTP ${res.status})`)
    }
    const contentType = (res.headers.get('content-type') ?? '')
      .split(';')[0]
      .trim()
      .toLowerCase()
    const arrayBuf = await res.arrayBuffer()
    const buffer = Buffer.from(arrayBuf)
    const ext = EXT_BY_IMAGE_MIME[contentType] || 'png'
    const suggestedName = sanitizeImageFileName(payload.name, ext)
    return { buffer, ext, suggestedName }
  }

  throw new Error('没有可用的图片数据或本地文件路径')
}

export async function materializeImageToTempFile(
  payload: ImageActionPayload,
  tempRootDir: string
): Promise<string> {
  if (payload.filePath) {
    const resolved = resolveLocalTargetPath(payload.filePath, payload.baseDir)
    if (resolved && existsSync(resolved) && !statSync(resolved).isDirectory()) {
      return resolved
    }
  }

  const { buffer, ext, suggestedName } = await resolveImagePayloadBytes(payload)
  const dir = join(tempRootDir, 'pi-desktop-images')
  mkdirSync(dir, { recursive: true })

  const hash = createHash('sha256').update(buffer).digest('hex').slice(0, 10)
  const rawStem = basename(suggestedName, extname(suggestedName))
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5._-]+/g, '_')
    .slice(0, 48)
  const stem = rawStem || 'image'
  const safeExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'png'
  const outPath = join(dir, `${stem}-${hash}.${safeExt}`)

  if (!existsSync(outPath)) {
    writeFileSync(outPath, buffer)
  }

  return outPath
}
