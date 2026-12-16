import { useMemo, useState } from 'react'
import { Check, Copy, FileDiff } from 'lucide-react'

interface ParsedDiffLine {
  kind: 'meta' | 'hunk' | 'add' | 'del' | 'context'
  text: string
  oldLine?: number
  newLine?: number
}

function parseUnifiedDiff(diff: string): ParsedDiffLine[] {
  const lines = diff.split(/\r?\n/)
  const out: ParsedDiffLine[] = []
  let oldNum = 0
  let newNum = 0

  for (const line of lines) {
    if (
      line.startsWith('diff --git ') ||
      line.startsWith('index ') ||
      line.startsWith('new file mode') ||
      line.startsWith('deleted file mode') ||
      line.startsWith('old mode') ||
      line.startsWith('new mode') ||
      line.startsWith('rename from') ||
      line.startsWith('rename to') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ') ||
      line.startsWith('Binary files ')
    ) {
      out.push({ kind: 'meta', text: line })
      continue
    }

    const hunkMatch = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (hunkMatch) {
      oldNum = Number.parseInt(hunkMatch[1], 10)
      newNum = Number.parseInt(hunkMatch[2], 10)
      out.push({ kind: 'hunk', text: line })
      continue
    }

    if (line.startsWith('+')) {
      out.push({ kind: 'add', text: line.slice(1), newLine: newNum++ })
    } else if (line.startsWith('-')) {
      out.push({ kind: 'del', text: line.slice(1), oldLine: oldNum++ })
    } else if (line.startsWith(' ')) {
      out.push({
        kind: 'context',
        text: line.slice(1),
        oldLine: oldNum++,
        newLine: newNum++
      })
    } else if (line.startsWith('\\')) {
      out.push({ kind: 'meta', text: line })
    } else {
      out.push({ kind: 'context', text: line })
    }
  }

  return out
}

interface UnifiedDiffViewProps {
  diff: string
  filePath?: string
  additions?: number
  deletions?: number
  loading?: boolean
  emptyMessage?: string
}

export function UnifiedDiffView({
  diff,
  filePath,
  additions = 0,
  deletions = 0,
  loading = false,
  emptyMessage = '当前文件没有未提交的 Git 更改'
}: UnifiedDiffViewProps) {
  const [copied, setCopied] = useState(false)
  const parsed = useMemo(() => (diff ? parseUnifiedDiff(diff) : []), [diff])

  const handleCopy = async () => {
    if (!diff) return
    try {
      await navigator.clipboard.writeText(diff)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch {
      // ignore
    }
  }

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-xs text-[var(--text-muted)]">
        正在加载 Git Diff...
      </div>
    )
  }

  if (!diff.trim()) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center text-[var(--text-muted)]">
        <FileDiff className="h-7 w-7 opacity-40" />
        <p className="text-xs">{emptyMessage}</p>
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--code-bg)]">
      {/* Compact Diff Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--code-header-bg)] px-3 py-1.5 text-[11.5px]">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-mono text-[var(--text-primary)]">
            {filePath || 'Working Tree Diff'}
          </span>
          {(additions > 0 || deletions > 0) && (
            <span className="flex shrink-0 items-center gap-1.5 font-mono text-[11px]">
              <span className="text-emerald-500">+{additions}</span>
              <span className="text-rose-500">-{deletions}</span>
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-emerald-500" />
              <span>已复制</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>复制 Diff</span>
            </>
          )}
        </button>
      </div>

      {/* Diff Lines */}
      <div className="flex-1 overflow-auto font-mono text-[12px] leading-[1.6]">
        <div className="min-w-max py-1">
          {parsed.map((line, i) => {
            if (line.kind === 'meta') {
              return (
                <div
                  key={i}
                  className="px-3 py-0.5 text-[11px] text-[var(--text-muted)] select-all"
                >
                  {line.text}
                </div>
              )
            }
            if (line.kind === 'hunk') {
              return (
                <div
                  key={i}
                  className="mt-1 border-y border-[var(--border-subtle)]/70 bg-sky-500/10 px-3 py-0.5 text-[11px] text-sky-400"
                >
                  {line.text}
                </div>
              )
            }

            const isAdd = line.kind === 'add'
            const isDel = line.kind === 'del'

            return (
              <div
                key={i}
                className={`flex items-stretch ${
                  isAdd
                    ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-300'
                    : isDel
                      ? 'bg-rose-500/12 text-rose-600 dark:text-rose-300'
                      : 'text-[var(--text-primary)]'
                }`}
              >
                <span className="w-10 shrink-0 select-none pr-2 text-right text-[10.5px] text-[var(--text-muted)] opacity-70">
                  {line.oldLine ?? ''}
                </span>
                <span className="w-10 shrink-0 select-none border-r border-[var(--border-subtle)]/60 pr-2 text-right text-[10.5px] text-[var(--text-muted)] opacity-70">
                  {line.newLine ?? ''}
                </span>
                <span className="w-5 shrink-0 select-none text-center opacity-75">
                  {isAdd ? '+' : isDel ? '-' : ' '}
                </span>
                <span className="whitespace-pre pr-4">{line.text}</span>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
