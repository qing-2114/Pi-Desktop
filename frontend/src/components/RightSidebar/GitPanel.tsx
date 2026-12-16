import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  FileCode2,
  GitBranch,
  Layers,
  RefreshCw
} from 'lucide-react'
import type { GitChangeStatus, GitDiffResult, GitFileChange } from '@shared/protocol'
import { useAppStore } from '@/stores/app-store'
import { useRightPanelStore } from '@/stores/right-panel-store'
import { getDesktopAPI } from '@/services/desktop-client'
import { UnifiedDiffView } from './UnifiedDiffView'

function statusBadgeMeta(status: GitChangeStatus): { label: string; cls: string } {
  switch (status) {
    case 'M':
      return { label: 'M', cls: 'bg-amber-500/15 text-amber-500' }
    case 'A':
      return { label: 'A', cls: 'bg-emerald-500/15 text-emerald-500' }
    case 'D':
      return { label: 'D', cls: 'bg-rose-500/15 text-rose-500' }
    case 'R':
      return { label: 'R', cls: 'bg-sky-500/15 text-sky-400' }
    case 'U':
      return { label: 'U', cls: 'bg-rose-500/20 text-rose-400' }
    case '?':
    default:
      return { label: '?', cls: 'bg-emerald-500/15 text-emerald-400' }
  }
}

interface GitPanelProps {
  cwd?: string
}

export function GitPanel({ cwd }: GitPanelProps) {
  const {
    gitStatus,
    gitLoading,
    gitSelectedFile,
    gitShowStaged,
    refreshGitStatus,
    setGitSelectedFile,
    setGitShowStaged,
    openFilePreview
  } = useRightPanelStore()
  const pushToast = useAppStore((s) => s.pushToast)

  const [diffResult, setDiffResult] = useState<GitDiffResult | null>(null)
  const [diffLoading, setDiffLoading] = useState(false)
  const [branchMenuOpen, setBranchMenuOpen] = useState(false)
  const [branches, setBranches] = useState<string[]>([])
  const [switchingBranch, setSwitchingBranch] = useState(false)
  const branchMenuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void refreshGitStatus(cwd)
  }, [cwd, refreshGitStatus])

  useEffect(() => {
    if (!branchMenuOpen) return
    const onDown = (e: MouseEvent) => {
      if (branchMenuRef.current && !branchMenuRef.current.contains(e.target as Node)) {
        setBranchMenuOpen(false)
      }
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [branchMenuOpen])

  const loadBranches = async () => {
    const api = getDesktopAPI()
    if (!api || !cwd) return
    try {
      const res = await api.git.branches(cwd)
      setBranches(res.branches)
    } catch {
      setBranches([])
    }
  }

  const handleToggleBranchMenu = () => {
    setBranchMenuOpen((v) => {
      const next = !v
      if (next) void loadBranches()
      return next
    })
  }

  const handleCheckout = async (branch: string) => {
    const api = getDesktopAPI()
    if (!api || !cwd) return
    setBranchMenuOpen(false)
    if (branch === gitStatus?.branch) return
    setSwitchingBranch(true)
    try {
      await api.git.checkout(cwd, branch)
      pushToast(`已切换 Git 分支至 ${branch}`, 'success')
      await refreshGitStatus(cwd)
    } catch (err) {
      pushToast(
        `切换分支失败：${err instanceof Error ? err.message : String(err)}`,
        'error'
      )
    } finally {
      setSwitchingBranch(false)
    }
  }

  const loadDiff = useCallback(async () => {
    const api = getDesktopAPI()
    if (!api || !cwd || !gitStatus?.isRepo) {
      setDiffResult(null)
      return
    }
    setDiffLoading(true)
    try {
      const res = await api.git.diff(
        cwd,
        gitSelectedFile ?? undefined,
        gitShowStaged
      )
      setDiffResult(res)
    } catch {
      setDiffResult(null)
    } finally {
      setDiffLoading(false)
    }
  }, [cwd, gitStatus?.isRepo, gitSelectedFile, gitShowStaged])

  useEffect(() => {
    void loadDiff()
  }, [loadDiff, gitStatus])

  const stagedChanges = useMemo(
    () => (gitStatus?.changes ?? []).filter((c) => c.staged),
    [gitStatus]
  )
  const unstagedChanges = useMemo(
    () => (gitStatus?.changes ?? []).filter((c) => !c.staged),
    [gitStatus]
  )

  const handleSelectChange = (change: GitFileChange) => {
    setGitSelectedFile(change.relativePath)
    setGitShowStaged(change.staged)
  }

  if (!cwd) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center text-xs text-[var(--text-muted)]">
        <GitBranch className="h-7 w-7 opacity-40" />
        <p>当前会话未绑定本地工作区</p>
      </div>
    )
  }

  if (gitStatus && !gitStatus.isRepo) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center text-xs text-[var(--text-muted)]">
        <GitBranch className="h-7 w-7 opacity-40" />
        <p className="font-medium text-[var(--text-secondary)]">当前目录不是 Git 仓库</p>
        <p className="max-w-[260px] break-all font-mono text-[11px] opacity-75">{cwd}</p>
        <button
          type="button"
          onClick={() => void refreshGitStatus(cwd)}
          className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>重新检测</span>
        </button>
      </div>
    )
  }

  const totalCount = gitStatus?.changes.length ?? 0

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      {/* Branch & Summary Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-3 py-2 select-none">
        <div className="flex min-w-0 items-center gap-2">
          {/* Branch Switcher Pill */}
          <div ref={branchMenuRef} className="relative">
            <button
              type="button"
              disabled={switchingBranch}
              onClick={handleToggleBranchMenu}
              className="inline-flex h-7 items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]"
            >
              <GitBranch className="h-3.5 w-3.5 shrink-0 text-sky-400" />
              <span className="max-w-[160px] truncate font-mono">
                {gitStatus?.branch || '检测中...'}
              </span>
              {gitStatus && (gitStatus.ahead > 0 || gitStatus.behind > 0) && (
                <span className="inline-flex items-center gap-1 font-mono text-[10.5px] text-[var(--text-muted)]">
                  {gitStatus.ahead > 0 && (
                    <span className="inline-flex items-center">
                      <ArrowUp className="h-2.5 w-2.5" />
                      {gitStatus.ahead}
                    </span>
                  )}
                  {gitStatus.behind > 0 && (
                    <span className="inline-flex items-center">
                      <ArrowDown className="h-2.5 w-2.5" />
                      {gitStatus.behind}
                    </span>
                  )}
                </span>
              )}
              <ChevronDown className="h-3 w-3 opacity-70" />
            </button>

            {branchMenuOpen && (
              <div
                className="absolute left-0 top-8 z-30 max-h-60 min-w-[180px] overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1 text-xs animate-fade-in-up"
                style={{ boxShadow: 'var(--shadow-lg)' }}
              >
                <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  本地分支
                </div>
                {branches.length === 0 ? (
                  <div className="px-2.5 py-2 text-[var(--text-muted)]">暂无分支列表</div>
                ) : (
                  branches.map((b) => {
                    const active = b === gitStatus?.branch
                    return (
                      <button
                        key={b}
                        type="button"
                        onClick={() => void handleCheckout(b)}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left font-mono transition-colors ${
                          active
                            ? 'bg-[var(--accent-soft)] text-[var(--text-primary)] font-semibold'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <span className="truncate">{b}</span>
                        {active && <Check className="h-3.5 w-3.5 shrink-0" />}
                      </button>
                    )
                  })
                )}
              </div>
            )}
          </div>

          <span className="rounded-full bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]">
            {totalCount} 项更改
          </span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setGitSelectedFile(null)
              setGitShowStaged(false)
            }}
            title="查看全部工作区 Diff"
            className={`inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors ${
              gitSelectedFile === null
                ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Layers className="h-3 w-3" />
            <span>全部 Diff</span>
          </button>
          <button
            type="button"
            onClick={() => void refreshGitStatus(cwd)}
            title="刷新 Git 状态"
            aria-label="刷新 Git 状态"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${gitLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Changed Files List */}
      <div className="max-h-[38%] shrink-0 overflow-y-auto border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/50 p-1.5">
        {totalCount === 0 ? (
          <div className="py-5 text-center text-xs text-[var(--text-muted)]">
            工作区干净，没有未提交的更改
          </div>
        ) : (
          <div className="space-y-2">
            {stagedChanges.length > 0 && (
              <div>
                <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  暂存区 · Staged ({stagedChanges.length})
                </div>
                <div className="space-y-0.5">
                  {stagedChanges.map((ch) => (
                    <ChangeRow
                      key={`staged:${ch.relativePath}`}
                      change={ch}
                      selected={gitSelectedFile === ch.relativePath && gitShowStaged}
                      onSelect={() => handleSelectChange(ch)}
                      onOpenFile={() =>
                        void openFilePreview(ch.path, {
                          baseDir: gitStatus?.rootDir || cwd
                        })
                      }
                    />
                  ))}
                </div>
              </div>
            )}

            {unstagedChanges.length > 0 && (
              <div>
                <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  工作区更改 · Changes ({unstagedChanges.length})
                </div>
                <div className="space-y-0.5">
                  {unstagedChanges.map((ch) => (
                    <ChangeRow
                      key={`work:${ch.relativePath}`}
                      change={ch}
                      selected={gitSelectedFile === ch.relativePath && !gitShowStaged}
                      onSelect={() => handleSelectChange(ch)}
                      onOpenFile={() =>
                        void openFilePreview(ch.path, {
                          baseDir: gitStatus?.rootDir || cwd
                        })
                      }
                    />
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Unified Diff Viewer */}
      <div className="min-h-0 flex-1 overflow-hidden">
        <UnifiedDiffView
          diff={diffResult?.diff ?? ''}
          filePath={
            gitSelectedFile
              ? `${gitSelectedFile}${gitShowStaged ? ' (Staged)' : ''}`
              : '全部未暂存更改'
          }
          additions={diffResult?.additions}
          deletions={diffResult?.deletions}
          loading={diffLoading}
          emptyMessage={
            totalCount === 0
              ? '当前分支工作区无更改'
              : '选择上方文件查看详细 Git Diff'
          }
        />
      </div>
    </div>
  )
}

function ChangeRow({
  change,
  selected,
  onSelect,
  onOpenFile
}: {
  change: GitFileChange
  selected: boolean
  onSelect: () => void
  onOpenFile: () => void
}) {
  const badge = statusBadgeMeta(change.status)
  const parts = change.relativePath.split('/')
  const fileName = parts.pop() || change.relativePath
  const dirPart = parts.join('/')

  return (
    <div
      className={`group flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs transition-colors ${
        selected
          ? 'bg-[var(--bg-surface-hover)] text-[var(--text-primary)]'
          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]'
      }`}
    >
      <button
        type="button"
        onClick={onSelect}
        className="flex min-w-0 flex-1 items-center gap-2 text-left"
        title={change.relativePath}
      >
        <span
          className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded font-mono text-[10px] font-bold ${badge.cls}`}
        >
          {badge.label}
        </span>
        <span className="truncate font-medium text-[var(--text-primary)]">
          {fileName}
        </span>
        {dirPart && (
          <span className="truncate text-[11px] text-[var(--text-muted)]">
            {dirPart}
          </span>
        )}
      </button>

      {(change.additions !== undefined || change.deletions !== undefined) && (
        <span className="shrink-0 font-mono text-[10.5px]">
          {change.additions ? (
            <span className="text-emerald-500">+{change.additions}</span>
          ) : null}
          {change.deletions ? (
            <span className="ml-1 text-rose-500">-{change.deletions}</span>
          ) : null}
        </span>
      )}

      {change.status !== 'D' && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onOpenFile()
          }}
          title="在文件视图打开"
          aria-label={`打开 ${change.relativePath}`}
          className="rounded p-1 text-[var(--text-muted)] opacity-0 transition-opacity hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)] group-hover:opacity-100 focus-visible:opacity-100"
        >
          <FileCode2 className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  )
}
