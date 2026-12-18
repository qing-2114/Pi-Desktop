import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  Code2,
  Copy,
  ExternalLink,
  Eye,
  FileCode2,
  FileDiff,
  FileText,
  FolderOpen,
  FolderTree,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  X,
  ZoomIn,
  ZoomOut
} from 'lucide-react'
import type { Highlighter } from 'shiki'
import type { GitChangeStatus, GitDiffResult } from '@shared/protocol'
import { openImageContextMenu } from '@/components/common/ImageLightbox'
import { useAppStore } from '@/stores/app-store'
import { useRightPanelStore, type PreviewTab } from '@/stores/right-panel-store'
import { getDesktopAPI } from '@/services/desktop-client'
import { resolveTheme } from '@/utils/format'
import { MarkdownRenderer } from '@/components/ChatView/MarkdownRenderer'
import {
  openLocalFileWithDefaultApp,
  revealLocalFileInExplorer
} from '@/components/common/FileContextMenu'
import { FileTreePane, getFileIcon } from './FileTreePane'
import { UnifiedDiffView } from './UnifiedDiffView'

let previewHighlighterPromise: Promise<Highlighter> | null = null

async function getPreviewHighlighter(): Promise<Highlighter> {
  if (!previewHighlighterPromise) {
    previewHighlighterPromise = import('shiki').then(({ createHighlighter }) =>
      createHighlighter({
        themes: ['github-light', 'github-dark-dimmed'],
        langs: [
          'typescript',
          'tsx',
          'javascript',
          'jsx',
          'json',
          'bash',
          'shell',
          'powershell',
          'css',
          'scss',
          'html',
          'xml',
          'markdown',
          'python',
          'yaml',
          'toml',
          'sql',
          'go',
          'rust',
          'c',
          'cpp',
          'java'
        ]
      })
    )
  }
  return previewHighlighterPromise
}

const EXT_TO_SHIKI_LANG: Record<string, string> = {
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'jsx',
  json: 'json',
  jsonc: 'json',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  ps1: 'powershell',
  css: 'css',
  scss: 'scss',
  html: 'html',
  htm: 'html',
  xml: 'xml',
  svg: 'xml',
  md: 'markdown',
  mdx: 'markdown',
  py: 'python',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'toml',
  sql: 'sql',
  go: 'go',
  rs: 'rust',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  hpp: 'cpp',
  java: 'java'
}

function formatBytes(bytes?: number): string {
  if (bytes === undefined) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

function CodeDocumentViewer({
  content,
  ext,
  findQuery,
  truncated
}: {
  content: string
  ext?: string
  findQuery: string
  truncated?: boolean
}) {
  const themePref = useAppStore((s) => s.settings.theme)
  const resolved = resolveTheme(themePref)
  const [highlightedLines, setHighlightedLines] = useState<string[] | null>(null)
  const [copied, setCopied] = useState(false)

  const lines = useMemo(() => content.split(/\r?\n/), [content])
  const lang = EXT_TO_SHIKI_LANG[(ext ?? '').toLowerCase()] ?? 'text'

  useEffect(() => {
    // Skip expensive Shiki tokenizing for very large files (> 4000 lines)
    if (lines.length > 4000) {
      setHighlightedLines(null)
      return
    }
    let cancelled = false
    getPreviewHighlighter()
      .then((hl) => {
        if (cancelled) return
        const loaded = hl.getLoadedLanguages()
        const targetLang = loaded.includes(lang) ? lang : 'text'
        const tokens = hl.codeToTokens(content, {
          lang: targetLang as never,
          theme: resolved === 'dark' ? 'github-dark-dimmed' : 'github-light'
        })
        const rendered = tokens.tokens.map((lineTokens) =>
          lineTokens
            .map((tok) => {
              const escaped = tok.content
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
              return tok.color
                ? `<span style="color:${tok.color}">${escaped}</span>`
                : escaped
            })
            .join('')
        )
        setHighlightedLines(rendered)
      })
      .catch(() => {
        if (!cancelled) setHighlightedLines(null)
      })

    return () => {
      cancelled = true
    }
  }, [content, lang, resolved, lines.length])

  const normalizedFind = findQuery.trim().toLowerCase()

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(content)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch {
      // ignore
    }
  }

  return (
    <div className="relative flex h-full flex-col overflow-hidden bg-[var(--code-bg)]">
      {truncated && (
        <div className="shrink-0 border-b border-[var(--border-subtle)] bg-amber-500/10 px-3 py-1.5 text-[11.5px] text-amber-500">
          文件体积较大，已截取前 1.5 MB 进行预览。
        </div>
      )}

      {/* Floating copy button */}
      <button
        type="button"
        onClick={handleCopy}
        title="复制全部内容"
        aria-label="复制全部内容"
        className="absolute right-3 top-2.5 z-10 inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/90 px-2 py-1 text-[11px] text-[var(--text-secondary)] backdrop-blur-xs transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
      >
        {copied ? (
          <>
            <Check className="h-3 w-3 text-emerald-500" />
            <span>已复制</span>
          </>
        ) : (
          <>
            <Copy className="h-3 w-3" />
            <span>复制</span>
          </>
        )}
      </button>

      <div className="flex-1 overflow-auto py-3 font-mono text-[12.5px] leading-[1.62]">
        <div className="min-w-max">
          {lines.map((rawLine, idx) => {
            const isMatch =
              normalizedFind.length > 0 &&
              rawLine.toLowerCase().includes(normalizedFind)
            return (
              <div
                key={idx}
                className={`flex px-2 ${
                  isMatch ? 'bg-amber-400/20' : 'hover:bg-[var(--bg-surface)]/40'
                }`}
              >
                <span className="w-11 shrink-0 select-none pr-3 text-right text-[11px] text-[var(--text-muted)] opacity-60">
                  {idx + 1}
                </span>
                {highlightedLines && highlightedLines[idx] !== undefined ? (
                  <span
                    className="whitespace-pre pr-8"
                    dangerouslySetInnerHTML={{
                      __html: highlightedLines[idx] || '&nbsp;'
                    }}
                  />
                ) : (
                  <span className="whitespace-pre pr-8 text-[var(--text-primary)]">
                    {rawLine || ' '}
                  </span>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function ImageDocumentViewer({ tab }: { tab: PreviewTab }) {
  const [zoom, setZoom] = useState<'fit' | number>('fit')
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null)

  useEffect(() => {
    setZoom('fit')
    setDims(null)
  }, [tab.id, tab.dataUrl])

  if (!tab.dataUrl) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-xs text-[var(--text-muted)]">
        无法加载图片内容
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* Image Zoom Toolbar */}
      <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-3 py-1.5 text-[11.5px] text-[var(--text-secondary)]">
        <div className="flex items-center gap-2 font-mono text-[11px]">
          {dims && (
            <span>
              {dims.w} × {dims.h}
            </span>
          )}
          {tab.sizeBytes !== undefined && (
            <span className="text-[var(--text-muted)]">
              {formatBytes(tab.sizeBytes)}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() =>
              setZoom((z) => Math.max(25, (z === 'fit' ? 100 : z) - 25))
            }
            title="缩小"
            aria-label="缩小"
            className="rounded p-1 hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setZoom('fit')}
            className="rounded px-1.5 py-0.5 font-mono text-[11px] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
          >
            {zoom === 'fit' ? '适应' : `${zoom}%`}
          </button>
          <button
            type="button"
            onClick={() =>
              setZoom((z) => Math.min(400, (z === 'fit' ? 100 : z) + 25))
            }
            title="放大"
            aria-label="放大"
            className="rounded p-1 hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setZoom(100)}
            title="原始尺寸 100%"
            aria-label="原始尺寸 100%"
            className="rounded px-1.5 py-0.5 font-mono text-[11px] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
          >
            1:1
          </button>
        </div>
      </div>

      {/* Checkerboard Canvas */}
      <div
        className="flex flex-1 items-center justify-center overflow-auto p-6"
        style={{
          backgroundImage:
            'radial-gradient(color-mix(in srgb, var(--text-muted) 18%, transparent) 1px, transparent 1px)',
          backgroundSize: '14px 14px'
        }}
      >
        <img
          src={tab.dataUrl}
          alt={tab.title}
          draggable={false}
          onLoad={(e) => {
            const el = e.currentTarget
            setDims({ w: el.naturalWidth, h: el.naturalHeight })
          }}
          onContextMenu={(e) => {
            if (!tab.dataUrl) return
            e.preventDefault()
            e.stopPropagation()
            openImageContextMenu({
              x: e.clientX,
              y: e.clientY,
              image: {
                src: tab.dataUrl,
                title: tab.title,
                filePath: tab.filePath,
                baseDir: tab.baseDir,
                sizeBytes: tab.sizeBytes
              }
            })
          }}
          style={
            zoom === 'fit'
              ? { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }
              : { width: `${zoom}%`, maxWidth: 'none' }
          }
          className="rounded-lg border border-[var(--border-subtle)] shadow-md"
        />
      </div>
    </div>
  )
}

function PdfDocumentViewer({ tab }: { tab: PreviewTab }) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null)

  useEffect(() => {
    if (!tab.dataUrl) {
      setBlobUrl(null)
      return
    }
    if (!tab.dataUrl.startsWith('data:application/pdf;base64,')) {
      setBlobUrl(tab.dataUrl)
      return
    }

    try {
      const b64 = tab.dataUrl.slice('data:application/pdf;base64,'.length)
      const binStr = atob(b64)
      const len = binStr.length
      const bytes = new Uint8Array(len)
      for (let i = 0; i < len; i++) {
        bytes[i] = binStr.charCodeAt(i)
      }
      const blob = new Blob([bytes], { type: 'application/pdf' })
      const url = URL.createObjectURL(blob)
      setBlobUrl(url)
      return () => {
        URL.revokeObjectURL(url)
      }
    } catch {
      setBlobUrl(null)
      return undefined
    }
  }, [tab.dataUrl])

  if (!blobUrl) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-xs text-[var(--text-muted)]">
        <FileText className="h-8 w-8 opacity-40" />
        <p>无法在内置 PDF 视图中渲染此文件</p>
        {tab.filePath && (
          <button
            type="button"
            onClick={() => void openLocalFileWithDefaultApp(tab.filePath!)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span>使用系统默认应用打开</span>
          </button>
        )}
      </div>
    )
  }

  return (
    <div className="h-full w-full bg-[var(--bg-canvas)]">
      <iframe
        src={blobUrl}
        title={tab.title}
        className="h-full w-full border-0"
      />
    </div>
  )
}

interface FilePreviewWorkspaceProps {
  workspaceName?: string
  cwd?: string
}

export function FilePreviewWorkspace({
  workspaceName,
  cwd
}: FilePreviewWorkspaceProps) {
  const {
    tabs,
    activeTabId,
    fileTreeOpen,
    gitStatus,
    setActiveTab,
    closeTab,
    setTabViewMode,
    toggleFileTree,
    setFileTreeOpen,
    openFilePreview,
    reloadTab
  } = useRightPanelStore()
  const pushToast = useAppStore((s) => s.pushToast)

  const [focusSearchNonce, setFocusSearchNonce] = useState(0)
  const [sourceMenuOpen, setSourceMenuOpen] = useState(false)
  const [openMenuOpen, setOpenMenuOpen] = useState(false)
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [mdCopied, setMdCopied] = useState(false)
  const [fileDiff, setFileDiff] = useState<GitDiffResult | null>(null)
  const [fileDiffLoading, setFileDiffLoading] = useState(false)

  const sourceMenuRef = useRef<HTMLDivElement>(null)
  const openMenuRef = useRef<HTMLDivElement>(null)
  const findInputRef = useRef<HTMLInputElement>(null)

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? null,
    [tabs, activeTabId]
  )

  const gitStatusMap = useMemo(() => {
    const map = new Map<string, GitChangeStatus>()
    if (gitStatus?.changes) {
      for (const ch of gitStatus.changes) {
        if (!map.has(ch.relativePath)) {
          map.set(ch.relativePath, ch.status)
        }
      }
    }
    return map
  }, [gitStatus])

  // Close dropdown popovers on outside click
  useEffect(() => {
    if (!sourceMenuOpen && !openMenuOpen) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (sourceMenuRef.current && !sourceMenuRef.current.contains(target)) {
        setSourceMenuOpen(false)
      }
      if (openMenuRef.current && !openMenuRef.current.contains(target)) {
        setOpenMenuOpen(false)
      }
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [sourceMenuOpen, openMenuOpen])

  // Load inline Git diff when activeTab is in 'diff' mode
  useEffect(() => {
    if (!activeTab || activeTab.viewMode !== 'diff' || !activeTab.filePath) {
      setFileDiff(null)
      return
    }
    const api = getDesktopAPI()
    const targetCwd = cwd || activeTab.baseDir
    if (!api || !targetCwd) {
      setFileDiff({
        path: activeTab.relativePath || activeTab.title,
        diff: '',
        isEmpty: true,
        additions: 0,
        deletions: 0
      })
      return
    }

    let cancelled = false
    setFileDiffLoading(true)
    const relOrAbs = activeTab.relativePath || activeTab.filePath
    api.git
      .diff(targetCwd, relOrAbs, false)
      .then((res) => {
        if (!cancelled) {
          setFileDiff(res)
          setFileDiffLoading(false)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFileDiff(null)
          setFileDiffLoading(false)
        }
      })

    return () => {
      cancelled = true
    }
  }, [activeTab?.id, activeTab?.viewMode, activeTab?.filePath, activeTab?.relativePath, activeTab?.baseDir, cwd])

  const activeFileGitChanged = Boolean(
    activeTab?.relativePath && gitStatusMap.has(activeTab.relativePath)
  )

  const supportsRenderedPreview = Boolean(
    activeTab &&
      (activeTab.kind === 'markdown' ||
        (activeTab.kind === 'code' &&
          ['html', 'htm'].includes((activeTab.ext ?? '').toLowerCase())))
  )

  const findMatchCount = useMemo(() => {
    if (!findOpen || !findQuery.trim() || !activeTab?.content) return 0
    const q = findQuery.trim().toLowerCase()
    const text = activeTab.content.toLowerCase()
    let count = 0
    let idx = 0
    while ((idx = text.indexOf(q, idx)) !== -1) {
      count++
      idx += q.length
    }
    return count
  }, [findOpen, findQuery, activeTab?.content])

  const handleCopyMarkdown = async () => {
    if (!activeTab?.content) return
    try {
      await navigator.clipboard.writeText(activeTab.content)
      setMdCopied(true)
      window.setTimeout(() => setMdCopied(false), 1600)
    } catch {
      // ignore
    }
  }

  const handleOpenInVSCode = async () => {
    if (!activeTab?.filePath) return
    setOpenMenuOpen(false)
    const api = getDesktopAPI()
    if (!api) {
      pushToast('浏览器预览模式不支持调用外部编辑器', 'info')
      return
    }
    try {
      await api.workspace.openInEditor(activeTab.filePath)
    } catch (err) {
      pushToast(
        `打开编辑器失败：${err instanceof Error ? err.message : String(err)}`,
        'error'
      )
    }
  }

  const handleCopyPath = async (relative = false) => {
    setOpenMenuOpen(false)
    const text = relative
      ? activeTab?.relativePath || activeTab?.title || ''
      : activeTab?.filePath || activeTab?.title || ''
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      pushToast('已复制路径到剪贴板', 'success')
    } catch {
      // ignore
    }
  }

  const breadcrumbText = useMemo(() => {
    if (!activeTab) return ''
    const rel = activeTab.relativePath || activeTab.title
    if (workspaceName && activeTab.source === 'file') {
      return `${workspaceName} / ${rel}`
    }
    return rel
  }, [activeTab, workspaceName])

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* Row 1: Open File Tabs Strip (matches screenshot top tab bar) */}
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-2 select-none">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto no-scrollbar">
          {tabs.map((tab) => {
            const Icon = getFileIcon(tab.ext)
            const isActive = tab.id === activeTabId
            return (
              <div
                key={tab.id}
                onMouseDown={(e) => {
                  if (e.button === 1) {
                    e.preventDefault()
                    closeTab(tab.id)
                  }
                }}
                className={`group flex h-7 max-w-[190px] shrink-0 items-center gap-1.5 rounded-lg px-2 text-[12px] transition-colors ${
                  isActive
                    ? 'bg-[var(--bg-surface-hover)] text-[var(--text-primary)] font-medium'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  title={tab.filePath || tab.title}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                  <span className="truncate">{tab.title}</span>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    closeTab(tab.id)
                  }}
                  aria-label={`关闭 ${tab.title}`}
                  className="rounded p-0.5 text-[var(--text-muted)] opacity-70 transition-colors hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)] hover:opacity-100"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            )
          })}

          <button
            type="button"
            onClick={() => {
              setFileTreeOpen(true)
              setFocusSearchNonce((n) => n + 1)
            }}
            title="从工作区打开文件"
            aria-label="从工作区打开文件"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* File tree toggle if no active tab */}
        {!activeTab && (
          <button
            type="button"
            onClick={toggleFileTree}
            title={fileTreeOpen ? '隐藏文件树' : '显示文件树'}
            aria-label={fileTreeOpen ? '隐藏文件树' : '显示文件树'}
            className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border transition-colors ${
              fileTreeOpen
                ? 'border-sky-500/40 bg-sky-500/15 text-sky-400'
                : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]'
            }`}
          >
            <FolderTree className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Row 2: Breadcrumb + Document Action Bar (matches reference screenshot!) */}
      {activeTab && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 select-none">
          {/* Left Breadcrumb Pill */}
          <div
            title={activeTab.filePath || activeTab.title}
            className="min-w-0 max-w-[46%] truncate rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)]"
          >
            {breadcrumbText}
          </div>

          {/* Right Pill Action Controls */}
          <div className="flex items-center gap-1.5">
            {/* Show Changes / Diff toggle */}
            {activeTab.source === 'file' && (
              <button
                type="button"
                onClick={() =>
                  setTabViewMode(
                    activeTab.id,
                    activeTab.viewMode === 'diff'
                      ? activeTab.kind === 'markdown'
                        ? 'preview'
                        : 'source'
                      : 'diff'
                  )
                }
                className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-medium transition-colors ${
                  activeTab.viewMode === 'diff'
                    ? 'border-sky-500/45 bg-sky-500/15 text-sky-400'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                }`}
              >
                <FileDiff className="h-3.5 w-3.5" />
                <span>显示更改</span>
                {activeFileGitChanged && (
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                )}
              </button>
            )}

            {/* View Source / Rendered Preview Switcher (Markdown & HTML) */}
            {supportsRenderedPreview && (
              <div ref={sourceMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setSourceMenuOpen((v) => !v)}
                  className="inline-flex h-7 items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                >
                  <span>
                    {activeTab.viewMode === 'source' ? '查看预览' : '查看源代码'}
                  </span>
                  <ChevronDown className="h-3 w-3 opacity-75" />
                </button>
                {sourceMenuOpen && (
                  <div
                    className="absolute right-0 top-8 z-30 min-w-[136px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1 text-[12px] animate-fade-in-up"
                    style={{ boxShadow: 'var(--shadow-lg)' }}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setTabViewMode(activeTab.id, 'preview')
                        setSourceMenuOpen(false)
                      }}
                      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                        activeTab.viewMode === 'preview'
                          ? 'bg-[var(--accent-soft)] text-[var(--text-primary)] font-medium'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <Eye className="h-3.5 w-3.5" />
                      <span>渲染预览</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTabViewMode(activeTab.id, 'source')
                        setSourceMenuOpen(false)
                      }}
                      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                        activeTab.viewMode === 'source'
                          ? 'bg-[var(--accent-soft)] text-[var(--text-primary)] font-medium'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <Code2 className="h-3.5 w-3.5" />
                      <span>查看源代码</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* In-file Find Button */}
            {(activeTab.kind === 'code' || activeTab.kind === 'markdown') && (
              <button
                type="button"
                onClick={() => {
                  setFindOpen((v) => {
                    const next = !v
                    if (next) {
                      window.setTimeout(() => findInputRef.current?.focus(), 0)
                    } else {
                      setFindQuery('')
                    }
                    return next
                  })
                }}
                title="在文件中查找"
                aria-label="在文件中查找"
                className={`inline-flex h-7 w-7 items-center justify-center rounded-full border transition-colors ${
                  findOpen
                    ? 'border-[var(--border-strong)] bg-[var(--bg-surface-hover)] text-[var(--text-primary)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Search className="h-3.5 w-3.5" />
              </button>
            )}

            {/* Open Dropdown Button */}
            {activeTab.source === 'file' && activeTab.filePath && (
              <div ref={openMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setOpenMenuOpen((v) => !v)}
                  className="inline-flex h-7 items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                >
                  <span>打开</span>
                  <ChevronDown className="h-3 w-3 opacity-75" />
                </button>
                {openMenuOpen && (
                  <div
                    className="absolute right-0 top-8 z-30 min-w-[164px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1 text-[12px] animate-fade-in-up"
                    style={{ boxShadow: 'var(--shadow-lg)' }}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setOpenMenuOpen(false)
                        void openLocalFileWithDefaultApp(activeTab.filePath!, cwd)
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-surface)]"
                    >
                      <ExternalLink className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                      <span>在默认应用打开</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleOpenInVSCode()}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-surface)]"
                    >
                      <FileCode2 className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                      <span>在 VS Code 打开</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setOpenMenuOpen(false)
                        void revealLocalFileInExplorer(activeTab.filePath!, cwd)
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-surface)]"
                    >
                      <FolderOpen className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                      <span>在资源管理器显示</span>
                    </button>
                    <div className="my-1 border-t border-[var(--border-subtle)]" />
                    <button
                      type="button"
                      onClick={() => void handleCopyPath(false)}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      <span>复制绝对路径</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setOpenMenuOpen(false)
                        void reloadTab(activeTab.id)
                      }}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>重新加载文件</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* File Tree Toggle Button (Blue highlighted when active, matching reference screenshot) */}
            <button
              type="button"
              onClick={toggleFileTree}
              title={fileTreeOpen ? '收起文件树' : '展开文件树'}
              aria-label={fileTreeOpen ? '收起文件树' : '展开文件树'}
              className={`inline-flex h-7 w-7 items-center justify-center rounded-full border transition-colors ${
                fileTreeOpen
                  ? 'border-sky-500/45 bg-sky-500/18 text-sky-400'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
              }`}
            >
              <FolderTree className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Optional In-File Search Bar */}
      {findOpen && activeTab && (
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-3 py-1.5 text-xs">
          <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          <input
            ref={findInputRef}
            type="text"
            value={findQuery}
            onChange={(e) => setFindQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setFindOpen(false)
                setFindQuery('')
              }
            }}
            placeholder="在当前文件内容中搜索..."
            className="min-w-0 flex-1 bg-transparent text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />
          {findQuery.trim() && (
            <span className="font-mono text-[11px] text-[var(--text-muted)]">
              {findMatchCount} 处匹配
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              setFindOpen(false)
              setFindQuery('')
            }}
            aria-label="关闭查找"
            className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Split Main Area: Preview Canvas + Collapsible Right File Tree */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Main Document Canvas */}
        <div
          className="min-w-0 flex-1 overflow-hidden"
          data-quote-area={activeTab ? 'file-preview' : undefined}
          data-quote-source={
            activeTab ? activeTab.relativePath || activeTab.title : undefined
          }
        >
          {!activeTab ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center select-none">
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]">
                <FileText className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <p className="text-sm font-medium text-[var(--text-primary)]">
                  文件与内容预览区
                </p>
                <p className="max-w-[260px] text-xs leading-relaxed text-[var(--text-muted)]">
                  从右侧文件树点击项目文件，或在聊天正文中点击代码、图片、PDF、Markdown 链接即可在此预览。
                </p>
              </div>
              {!fileTreeOpen && (
                <button
                  type="button"
                  onClick={() => setFileTreeOpen(true)}
                  className="mt-1 inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]"
                >
                  <FolderTree className="h-3.5 w-3.5" />
                  <span>打开项目文件树</span>
                </button>
              )}
            </div>
          ) : activeTab.loading ? (
            <div className="flex h-full items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>正在加载 {activeTab.title}...</span>
            </div>
          ) : activeTab.error ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
              <p className="max-w-sm text-xs text-rose-400">{activeTab.error}</p>
              <div className="flex items-center gap-2">
                {activeTab.source === 'file' && (
                  <button
                    type="button"
                    onClick={() => void reloadTab(activeTab.id)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>重试</span>
                  </button>
                )}
                {activeTab.filePath && (
                  <button
                    type="button"
                    onClick={() =>
                      void openLocalFileWithDefaultApp(activeTab.filePath!, cwd)
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>系统默认打开</span>
                  </button>
                )}
              </div>
            </div>
          ) : activeTab.viewMode === 'diff' ? (
            <UnifiedDiffView
              diff={fileDiff?.diff ?? ''}
              filePath={activeTab.relativePath || activeTab.title}
              additions={fileDiff?.additions}
              deletions={fileDiff?.deletions}
              loading={fileDiffLoading}
            />
          ) : activeTab.kind === 'image' ? (
            <ImageDocumentViewer tab={activeTab} />
          ) : activeTab.kind === 'pdf' ? (
            <PdfDocumentViewer tab={activeTab} />
          ) : activeTab.kind === 'binary' ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
              <FileText className="h-8 w-8 text-[var(--text-muted)] opacity-50" />
              <div className="space-y-1">
                <p className="text-sm font-medium text-[var(--text-primary)]">
                  {activeTab.title}
                </p>
                <p className="text-xs text-[var(--text-muted)]">
                  二进制文件暂不支持文本预览
                  {activeTab.sizeBytes !== undefined
                    ? ` · ${formatBytes(activeTab.sizeBytes)}`
                    : ''}
                </p>
              </div>
              {activeTab.filePath && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      void openLocalFileWithDefaultApp(activeTab.filePath!, cwd)
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>使用默认应用打开</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void revealLocalFileInExplorer(activeTab.filePath!, cwd)
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    <span>在资源管理器显示</span>
                  </button>
                </div>
              )}
            </div>
          ) : activeTab.kind === 'markdown' && activeTab.viewMode === 'preview' ? (
            <div className="relative h-full overflow-y-auto px-6 py-5">
              {/* Floating Copy Button (top-right like screenshot) */}
              <button
                type="button"
                onClick={handleCopyMarkdown}
                title="复制 Markdown 原文"
                aria-label="复制 Markdown 原文"
                className="sticky float-right top-0 z-10 inline-flex h-7 w-7 items-center justify-center rounded-lg border border-transparent text-[var(--text-muted)] transition-colors hover:border-[var(--border-subtle)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
              >
                {mdCopied ? (
                  <Check className="h-3.5 w-3.5 text-emerald-500" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
              </button>
              <div className="max-w-none pr-2">
                <MarkdownRenderer
                  content={activeTab.content ?? ''}
                  cwd={cwd || activeTab.baseDir}
                />
              </div>
            </div>
          ) : ['html', 'htm'].includes((activeTab.ext ?? '').toLowerCase()) &&
            activeTab.viewMode === 'preview' ? (
            <div className="h-full w-full bg-white">
              <iframe
                srcDoc={activeTab.content ?? ''}
                sandbox="allow-scripts allow-forms"
                title={activeTab.title}
                className="h-full w-full border-0"
              />
            </div>
          ) : (
            <CodeDocumentViewer
              content={activeTab.content ?? ''}
              ext={activeTab.ext || activeTab.language}
              findQuery={findQuery}
              truncated={activeTab.truncated}
            />
          )}
        </div>

        {/* Right Collapsible File Tree Pane */}
        {fileTreeOpen && (
          <FileTreePane
            rootDir={cwd}
            activeFilePath={activeTab?.filePath}
            gitStatusMap={gitStatusMap}
            focusSearchNonce={focusSearchNonce}
            onSelectFile={(entry) => {
              void openFilePreview(entry.path, { baseDir: cwd })
            }}
          />
        )}
      </div>
    </div>
  )
}
