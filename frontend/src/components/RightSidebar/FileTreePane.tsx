import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  File,
  FileCode2,
  FileJson,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  RefreshCw,
  Search,
  X
} from 'lucide-react'
import type { GitChangeStatus, WorkspaceFileEntry } from '@shared/protocol'
import { getDesktopAPI } from '@/services/desktop-client'
import { PI_INTERNAL_FILE_MIME } from '@/utils/clipboard'

const MOCK_TREE: WorkspaceFileEntry[] = [
  {
    name: 'src',
    path: '/workspace/src',
    relativePath: 'src',
    isDir: true,
    children: [
      {
        name: 'App.tsx',
        path: '/workspace/src/App.tsx',
        relativePath: 'src/App.tsx',
        isDir: false,
        ext: 'tsx'
      },
      {
        name: 'main.tsx',
        path: '/workspace/src/main.tsx',
        relativePath: 'src/main.tsx',
        isDir: false,
        ext: 'tsx'
      }
    ]
  },
  {
    name: 'AGENTS.md',
    path: '/workspace/AGENTS.md',
    relativePath: 'AGENTS.md',
    isDir: false,
    ext: 'md'
  },
  {
    name: 'README.md',
    path: '/workspace/README.md',
    relativePath: 'README.md',
    isDir: false,
    ext: 'md'
  },
  {
    name: 'package.json',
    path: '/workspace/package.json',
    relativePath: 'package.json',
    isDir: false,
    ext: 'json'
  }
]

const BADGE_EXTS = new Set(['pdf', 'png', 'jpg', 'jpeg', 'svg', 'webp', 'gif', 'docx', 'xlsx', 'pptx'])

export function getFileIcon(ext?: string) {
  const e = (ext ?? '').toLowerCase()
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif'].includes(e)) {
    return ImageIcon
  }
  if (['json', 'jsonc', 'yaml', 'yml', 'toml'].includes(e)) {
    return FileJson
  }
  if (['csv', 'tsv', 'xls', 'xlsx'].includes(e)) {
    return FileSpreadsheet
  }
  if (['md', 'mdx', 'markdown', 'txt', 'pdf', 'doc', 'docx'].includes(e)) {
    return FileText
  }
  if (
    [
      'ts',
      'tsx',
      'js',
      'jsx',
      'py',
      'go',
      'rs',
      'java',
      'c',
      'cpp',
      'h',
      'css',
      'scss',
      'html',
      'sh',
      'ps1',
      'sql',
      'vue',
      'svelte'
    ].includes(e)
  ) {
    return FileCode2
  }
  return File
}

function getGitStatusColor(status?: GitChangeStatus): string {
  switch (status) {
    case 'M':
      return 'text-amber-500'
    case 'A':
    case '?':
      return 'text-emerald-500'
    case 'D':
      return 'text-rose-500'
    case 'R':
      return 'text-sky-400'
    default:
      return ''
  }
}

function flattenFiles(nodes: WorkspaceFileEntry[]): WorkspaceFileEntry[] {
  const out: WorkspaceFileEntry[] = []
  const visit = (list: WorkspaceFileEntry[]) => {
    for (const item of list) {
      if (item.isDir) {
        if (item.children) visit(item.children)
      } else {
        out.push(item)
      }
    }
  }
  visit(nodes)
  return out
}

function updateNodeChildren(
  nodes: WorkspaceFileEntry[],
  targetPath: string,
  children: WorkspaceFileEntry[]
): WorkspaceFileEntry[] {
  return nodes.map((node) => {
    if (node.path === targetPath) {
      return { ...node, children }
    }
    if (node.children) {
      return {
        ...node,
        children: updateNodeChildren(node.children, targetPath, children)
      }
    }
    return node
  })
}

interface FileTreePaneProps {
  rootDir?: string
  activeFilePath?: string
  gitStatusMap: Map<string, GitChangeStatus>
  focusSearchNonce?: number
  onSelectFile: (entry: WorkspaceFileEntry) => void
}

export function FileTreePane({
  rootDir,
  activeFilePath,
  gitStatusMap,
  focusSearchNonce = 0,
  onSelectFile
}: FileTreePaneProps) {
  const [tree, setTree] = useState<WorkspaceFileEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [query, setQuery] = useState('')
  const [showHidden, setShowHidden] = useState(false)
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({})
  const searchInputRef = useRef<HTMLInputElement>(null)

  const loadTree = useCallback(async () => {
    const api = getDesktopAPI()
    if (!rootDir) {
      setTree([])
      return
    }
    if (!api) {
      setTree(MOCK_TREE)
      return
    }
    setLoading(true)
    try {
      const entries = await api.fs.listTree(rootDir, {
        showHidden,
        maxDepth: 4
      })
      setTree(entries)
    } catch {
      setTree([])
    } finally {
      setLoading(false)
    }
  }, [rootDir, showHidden])

  useEffect(() => {
    void loadTree()
  }, [loadTree])

  useEffect(() => {
    if (focusSearchNonce > 0) {
      searchInputRef.current?.focus()
      searchInputRef.current?.select()
    }
  }, [focusSearchNonce])

  const toggleDir = async (entry: WorkspaceFileEntry) => {
    const isExpanded = Boolean(expandedDirs[entry.path])
    const nextExpanded = !isExpanded
    setExpandedDirs((prev) => ({ ...prev, [entry.path]: nextExpanded }))

    // Lazy load children if deeper than initial maxDepth
    if (nextExpanded && entry.children === undefined && rootDir) {
      const api = getDesktopAPI()
      if (api) {
        try {
          const children = await api.fs.listDir(entry.path, rootDir)
          setTree((prev) => updateNodeChildren(prev, entry.path, children))
        } catch {
          // ignore
        }
      }
    }
  }

  const normalizedQuery = query.trim().toLowerCase()
  const filteredFlatFiles = useMemo(() => {
    if (!normalizedQuery) return []
    return flattenFiles(tree).filter(
      (f) =>
        f.name.toLowerCase().includes(normalizedQuery) ||
        f.relativePath.toLowerCase().includes(normalizedQuery)
    )
  }, [tree, normalizedQuery])

  const renderNodes = (nodes: WorkspaceFileEntry[], depth: number) => {
    return nodes.map((entry) => {
      const isExpanded = Boolean(expandedDirs[entry.path])
      const isActive =
        !entry.isDir &&
        Boolean(
          activeFilePath &&
            (activeFilePath === entry.path ||
              activeFilePath.replace(/\\/g, '/').endsWith(`/${entry.relativePath}`))
        )
      const gitStatus = gitStatusMap.get(entry.relativePath)

      if (entry.isDir) {
        return (
          <div key={entry.path}>
            <button
              type="button"
              onClick={() => void toggleDir(entry)}
              style={{ paddingLeft: `${8 + depth * 12}px` }}
              className="group flex w-full items-center gap-1.5 rounded-md py-[5px] pr-2 text-left text-[12.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
            >
              {isExpanded ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              )}
              <span className="truncate font-medium">{entry.name}</span>
            </button>
            {isExpanded && entry.children && entry.children.length > 0 && (
              <div>{renderNodes(entry.children, depth + 1)}</div>
            )}
            {isExpanded && entry.children && entry.children.length === 0 && (
              <div
                style={{ paddingLeft: `${26 + depth * 12}px` }}
                className="py-1 text-[11px] italic text-[var(--text-muted)]"
              >
                空目录
              </div>
            )}
          </div>
        )
      }

      const Icon = getFileIcon(entry.ext)
      const showExtBadge = entry.ext && BADGE_EXTS.has(entry.ext)

      return (
        <button
          key={entry.path}
          type="button"
          draggable
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = 'copy'
            e.dataTransfer.setData(
              PI_INTERNAL_FILE_MIME,
              JSON.stringify({ path: entry.path, name: entry.name })
            )
            e.dataTransfer.setData('text/plain', entry.path)
          }}
          onClick={() => onSelectFile(entry)}
          title={entry.relativePath}
          style={{ paddingLeft: `${10 + depth * 12}px` }}
          className={`group flex w-full items-center gap-1.5 rounded-md py-[5px] pr-2 text-left text-[12.5px] transition-colors ${
            isActive
              ? 'bg-[var(--bg-surface-hover)] font-medium text-[var(--text-primary)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]'
          }`}
        >
          <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          <span className="min-w-0 flex-1 truncate">{entry.name}</span>
          {showExtBadge && (
            <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
              {entry.ext}
            </span>
          )}
          {gitStatus && (
            <span
              className={`shrink-0 font-mono text-[10px] font-semibold ${getGitStatusColor(gitStatus)}`}
              title={`Git: ${gitStatus}`}
            >
              {gitStatus}
            </span>
          )}
        </button>
      )
    })
  }

  return (
    <aside className="flex h-full w-[228px] shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-sidebar)] select-none">
      {/* Top Search & Refresh Bar (matches reference screenshot) */}
      <div className="flex shrink-0 items-center gap-1.5 px-2.5 py-2">
        <div className="relative flex min-w-0 flex-1 items-center">
          <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
          <input
            ref={searchInputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="筛选文件..."
            aria-label="筛选工作区文件"
            className="h-7 w-full rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] pl-7 pr-6 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors focus:border-[var(--border-strong)] focus:bg-[var(--bg-canvas)] focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="清空筛选"
              className="absolute right-2 rounded-full p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => setShowHidden((v) => !v)}
          title={showHidden ? '隐藏忽略目录与隐藏文件' : '显示隐藏文件'}
          aria-label={showHidden ? '隐藏忽略目录与隐藏文件' : '显示隐藏文件'}
          className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors ${
            showHidden
              ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
              : 'text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]'
          }`}
        >
          {showHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
        </button>

        <button
          type="button"
          onClick={() => void loadTree()}
          title="刷新文件树"
          aria-label="刷新文件树"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* File Tree List */}
      <div className="flex-1 overflow-y-auto px-1.5 pb-3">
        {!rootDir ? (
          <div className="px-3 py-6 text-center text-[12px] text-[var(--text-muted)]">
            当前会话未绑定工作区目录
          </div>
        ) : normalizedQuery ? (
          filteredFlatFiles.length === 0 ? (
            <div className="px-3 py-6 text-center text-[12px] text-[var(--text-muted)]">
              未找到匹配的文件
            </div>
          ) : (
            <div className="space-y-0.5">
              {filteredFlatFiles.map((entry) => {
                const Icon = getFileIcon(entry.ext)
                const isActive = Boolean(activeFilePath && activeFilePath === entry.path)
                const gitStatus = gitStatusMap.get(entry.relativePath)
                return (
                  <button
                    key={entry.path}
                    type="button"
                    onClick={() => onSelectFile(entry)}
                    title={entry.relativePath}
                    className={`flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left transition-colors ${
                      isActive
                        ? 'bg-[var(--bg-surface-hover)] text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[12px] font-medium">{entry.name}</div>
                      <div className="truncate text-[10px] text-[var(--text-muted)]">
                        {entry.relativePath}
                      </div>
                    </div>
                    {gitStatus && (
                      <span
                        className={`shrink-0 font-mono text-[10px] font-semibold ${getGitStatusColor(gitStatus)}`}
                      >
                        {gitStatus}
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          )
        ) : tree.length === 0 && !loading ? (
          <div className="px-3 py-6 text-center text-[12px] text-[var(--text-muted)]">
            工作区目录为空
          </div>
        ) : (
          <div className="space-y-0.5">{renderNodes(tree, 0)}</div>
        )}
      </div>
    </aside>
  )
}
