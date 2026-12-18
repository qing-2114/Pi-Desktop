import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ExternalLink, FolderOpen, PanelRight } from 'lucide-react'
import { closeImageContextMenu } from '@/components/common/ImageLightbox'
import { closeWorkspaceContextMenu } from '@/components/common/WorkspaceContextMenu'
import { getDesktopAPI } from '@/services/desktop-client'
import { useAppStore } from '@/stores/app-store'
import { useRightPanelStore } from '@/stores/right-panel-store'

export interface FileContextMenuRequest {
  x: number
  y: number
  targetPath: string
  baseDir?: string
}

type MenuListener = (req: FileContextMenuRequest | null) => void

const listeners = new Set<MenuListener>()

export function openFileContextMenu(req: FileContextMenuRequest): void {
  closeWorkspaceContextMenu()
  closeImageContextMenu()
  for (const listener of listeners) {
    listener(req)
  }
}

export function closeFileContextMenu(): void {
  for (const listener of listeners) {
    listener(null)
  }
}

export function isExternalWebHref(href: string): boolean {
  return /^(https?|mailto|tel):/i.test(href.trim())
}

export function isLocalFileHref(href?: string): boolean {
  if (!href) return false
  const trimmed = href.trim()
  if (!trimmed || trimmed.startsWith('#')) return false
  if (isExternalWebHref(trimmed)) return false
  if (/^(javascript|vbscript|data):/i.test(trimmed)) return false
  return true
}

const KNOWN_FILE_EXTENSIONS = new Set([
  'html',
  'htm',
  'css',
  'scss',
  'sass',
  'less',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'mts',
  'cts',
  'json',
  'jsonl',
  'jsonc',
  'md',
  'mdx',
  'txt',
  'csv',
  'tsv',
  'xml',
  'svg',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'ico',
  'bmp',
  'avif',
  'pdf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'py',
  'pyw',
  'ipynb',
  'go',
  'rs',
  'java',
  'kt',
  'swift',
  'c',
  'cc',
  'cpp',
  'h',
  'hpp',
  'cs',
  'rb',
  'php',
  'sh',
  'bash',
  'zsh',
  'ps1',
  'bat',
  'cmd',
  'yml',
  'yaml',
  'toml',
  'ini',
  'cfg',
  'conf',
  'sql',
  'db',
  'sqlite',
  'zip',
  'tar',
  'gz',
  'tgz',
  '7z',
  'rar',
  'mp4',
  'webm',
  'mov',
  'mkv',
  'mp3',
  'wav',
  'flac',
  'ogg',
  'exe',
  'msi',
  'dmg',
  'apk',
  'vue',
  'svelte',
  'astro',
  'wasm',
  'lock',
  'prisma',
  'graphql',
  'gql',
  'proto'
])

export function isLikelyLocalFilePath(rawText: string): boolean {
  const trimmed = rawText.trim()
  if (!trimmed || trimmed.length > 320 || trimmed.includes('\n')) return false
  if (isExternalWebHref(trimmed) || /^(ws|wss|ftp|javascript|data):/i.test(trimmed)) {
    return false
  }
  if (/^file:\/\//i.test(trimmed)) return true

  // Reject code expressions / shell commands with invalid filename characters
  if (/[<>"|?*`{}();=]/.test(trimmed)) return false

  // Strip optional #L10-L20 or :line(:col) suffix
  let candidate = trimmed.replace(/#L?\d+(?:-L?\d+)?$/i, '')
  const lineMatch = /^(.+?):(\d+)(?::(\d+))?$/.exec(candidate)
  if (lineMatch && lineMatch[1].length > 1) {
    candidate = lineMatch[1]
  }

  const hasWindowsDrive = /^[a-zA-Z]:[\\/]/.test(candidate)
  const hasPathSep = candidate.includes('/') || candidate.includes('\\')

  // Allow spaces only in explicit absolute paths (e.g. C:\Program Files\...)
  if (/\s/.test(candidate) && !hasWindowsDrive && !candidate.startsWith('/')) {
    return false
  }

  const normalized = candidate.replace(/\\/g, '/')
  const baseName = normalized.split('/').pop() ?? ''
  if (!baseName || baseName === '.' || baseName === '..') return false

  const dotIdx = baseName.lastIndexOf('.')
  if (dotIdx > 0 && dotIdx < baseName.length - 1) {
    const ext = baseName.slice(dotIdx + 1).toLowerCase()
    if (KNOWN_FILE_EXTENSIONS.has(ext)) {
      return true
    }
    if (hasPathSep && /^[a-z][a-z0-9]{0,7}$/.test(ext)) {
      return true
    }
  }

  // Dotfiles or explicit relative/absolute paths with path separator
  if (hasWindowsDrive && baseName.length > 0) {
    return true
  }
  if (hasPathSep && (baseName === 'Dockerfile' || baseName === 'Makefile' || baseName.startsWith('.'))) {
    return true
  }

  return false
}

export async function openLocalFileWithDefaultApp(
  targetPath: string,
  baseDir?: string
): Promise<void> {
  const api = getDesktopAPI()
  const { pushToast } = useAppStore.getState()
  if (!api) {
    pushToast('当前为浏览器预览模式，请在桌面端使用默认应用打开文件', 'info')
    return
  }
  try {
    await api.workspace.openWithDefaultApp(targetPath, baseDir)
  } catch (err) {
    pushToast(
      `打开失败：${err instanceof Error ? err.message : String(err)}`,
      'error'
    )
  }
}

export async function revealLocalFileInExplorer(
  targetPath: string,
  baseDir?: string
): Promise<void> {
  const api = getDesktopAPI()
  const { pushToast } = useAppStore.getState()
  if (!api) {
    pushToast('当前为浏览器预览模式，请在桌面端在资源管理器中显示', 'info')
    return
  }
  try {
    await api.workspace.openInExplorer(targetPath, baseDir)
  } catch (err) {
    pushToast(
      `定位文件失败：${err instanceof Error ? err.message : String(err)}`,
      'error'
    )
  }
}

export async function openExternalLink(url: string): Promise<void> {
  const api = getDesktopAPI()
  if (api) {
    try {
      await api.workspace.openExternal(url)
    } catch {
      // ignore
    }
    return
  }
  window.open(url, '_blank', 'noopener,noreferrer')
}

export function FileContextMenuHost() {
  const [menu, setMenu] = useState<FileContextMenuRequest | null>(null)
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 })
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const listener: MenuListener = (req) => {
      setMenu(req)
      if (req) {
        setPos({ left: req.x, top: req.y })
      }
    }
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }, [])

  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return
    const rect = menuRef.current.getBoundingClientRect()
    const margin = 8
    const maxLeft = Math.max(margin, window.innerWidth - rect.width - margin)
    const maxTop = Math.max(margin, window.innerHeight - rect.height - margin)
    setPos({
      left: Math.min(Math.max(margin, menu.x), maxLeft),
      top: Math.min(Math.max(margin, menu.y), maxTop)
    })
  }, [menu])

  useEffect(() => {
    if (!menu) return

    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && menuRef.current.contains(e.target as Node)) return
      setMenu(null)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenu(null)
      }
    }
    const onDismiss = () => setMenu(null)

    window.addEventListener('mousedown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', onDismiss)
    window.addEventListener('blur', onDismiss)
    window.addEventListener('scroll', onDismiss, true)

    return () => {
      window.removeEventListener('mousedown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', onDismiss)
      window.removeEventListener('blur', onDismiss)
      window.removeEventListener('scroll', onDismiss, true)
    }
  }, [menu])

  if (!menu) return null

  const handlePreviewRight = () => {
    const { targetPath, baseDir } = menu
    setMenu(null)
    void useRightPanelStore.getState().openFilePreview(targetPath, { baseDir })
  }

  const handleOpenDefault = () => {
    const { targetPath, baseDir } = menu
    setMenu(null)
    void openLocalFileWithDefaultApp(targetPath, baseDir)
  }

  const handleRevealExplorer = () => {
    const { targetPath, baseDir } = menu
    setMenu(null)
    void revealLocalFileInExplorer(targetPath, baseDir)
  }

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label="文件操作菜单"
      onContextMenu={(e) => e.preventDefault()}
      style={{
        left: `${pos.left}px`,
        top: `${pos.top}px`,
        boxShadow: 'var(--shadow-lg)'
      }}
      className="fixed z-[100] min-w-[184px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1.5 text-[13px] text-[var(--text-primary)] select-none animate-stream-fade"
    >
      <button
        type="button"
        role="menuitem"
        onClick={handlePreviewRight}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-surface)]"
      >
        <PanelRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
        <span>在右侧边栏预览</span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={handleOpenDefault}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-surface)]"
      >
        <ExternalLink className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
        <span>在默认应用打开</span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={handleRevealExplorer}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-surface)]"
      >
        <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
        <span>在资源管理器显示</span>
      </button>
    </div>,
    document.body
  )
}
