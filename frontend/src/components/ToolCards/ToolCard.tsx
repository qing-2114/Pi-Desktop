import { memo, useEffect, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  FileCode2,
  FileDiff,
  FilePenLine,
  Loader2,
  PanelRight,
  Square,
  Terminal,
  Wrench,
  XCircle
} from 'lucide-react'
import type { ToolCallBlock } from '@/types/models'
import { useAppStore } from '@/stores/app-store'
import { useRightPanelStore } from '@/stores/right-panel-store'
import { getToolRenderer } from '@/plugins/registry'
import { createPluginContext } from '@/plugins/context'
import { formatDuration } from '@/utils/format'

function getToolMeta(block: ToolCallBlock) {
  const pathStr = typeof block.args.path === 'string' ? block.args.path : ''
  const cmdStr = typeof block.args.command === 'string' ? block.args.command : ''

  switch (block.toolName) {
    case 'read':
      return {
        icon: FileCode2,
        label: 'read',
        summary: pathStr || '读取文件',
        detailBadge:
          typeof block.meta?.lineCount === 'number'
            ? `${block.meta.lineCount} 行`
            : undefined
      }
    case 'write':
      return {
        icon: FilePenLine,
        label: 'write',
        summary: pathStr || '写入文件',
        detailBadge: undefined
      }
    case 'edit':
      return {
        icon: FileDiff,
        label: 'edit',
        summary: pathStr || '编辑文件',
        detailBadge: 'Diff'
      }
    case 'bash':
      return {
        icon: Terminal,
        label: 'bash',
        summary: cmdStr || '执行命令',
        detailBadge: undefined
      }
    case 'run_tool_async': {
      const targetTool = typeof block.args.tool === 'string' ? block.args.tool : ''
      const taskLabel = typeof block.args.label === 'string' ? block.args.label : ''
      const taskId = typeof block.meta?.taskId === 'string' ? block.meta.taskId : undefined
      return {
        icon: Cpu,
        label: 'async',
        summary: taskLabel
          ? `${targetTool ? `${targetTool} · ` : ''}${taskLabel}`
          : targetTool || '启动后台工具',
        detailBadge: taskId || '后台'
      }
    }
    case 'background_task_status': {
      const taskId = typeof block.args.taskId === 'string' ? block.args.taskId : ''
      return {
        icon: Cpu,
        label: 'bg_status',
        summary: taskId ? `查看任务 ${taskId}` : '查看所有后台任务',
        detailBadge: undefined
      }
    }
    case 'background_task_wait': {
      const ids = Array.isArray(block.args.taskIds)
        ? block.args.taskIds.map(String).filter(Boolean)
        : []
      return {
        icon: Clock,
        label: 'bg_wait',
        summary: ids.length > 0 ? `等待 ${ids.join(', ')}` : '等待运行中的后台任务',
        detailBadge: undefined
      }
    }
    case 'background_task_cancel': {
      const taskId = typeof block.args.taskId === 'string' ? block.args.taskId : ''
      return {
        icon: Square,
        label: 'bg_cancel',
        summary: taskId ? `取消任务 ${taskId}` : '取消后台任务',
        detailBadge: undefined
      }
    }
    default:
      return {
        icon: Wrench,
        label: block.toolName,
        summary: pathStr || cmdStr || '工具调用',
        detailBadge: undefined
      }
  }
}

function EditDiffPreview({
  oldText,
  newText
}: {
  oldText: string
  newText: string
}) {
  const oldLines = oldText.split('\n')
  const newLines = newText.split('\n')

  return (
    <div className="overflow-x-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--code-bg)] font-mono text-[12px] leading-relaxed">
      {oldLines.map((line, i) => (
        <div
          key={`del-${i}`}
          className="flex px-3 py-0.5"
          style={{
            backgroundColor: 'var(--diff-del-bg)',
            color: 'var(--diff-del-text)'
          }}
        >
          <span className="mr-3 select-none opacity-70">-</span>
          <span className="whitespace-pre">{line}</span>
        </div>
      ))}
      {newLines.map((line, i) => (
        <div
          key={`add-${i}`}
          className="flex px-3 py-0.5"
          style={{
            backgroundColor: 'var(--diff-add-bg)',
            color: 'var(--diff-add-text)'
          }}
        >
          <span className="mr-3 select-none opacity-70">+</span>
          <span className="whitespace-pre">{line}</span>
        </div>
      ))}
    </div>
  )
}

export const ToolCard = memo(function ToolCard({
  block,
  sessionId,
  cwd
}: {
  block: ToolCallBlock
  sessionId: string
  cwd: string
}) {
  const enabledPlugins = useAppStore((s) => s.settings.enabledPlugins)
  const deletedPlugins = useAppStore((s) => s.settings.deletedPlugins)
  const autoExpandRunning = useAppStore((s) => s.settings.autoExpandRunningTool)

  // Check if an enabled RendererPlugin takes over this toolName
  const customMatch = getToolRenderer(block.toolName, enabledPlugins, deletedPlugins)
  if (customMatch) {
    const CustomRenderer = customMatch.renderer
    return (
      <CustomRenderer
        block={block}
        sessionId={sessionId}
        cwd={cwd}
        pluginCtx={createPluginContext(customMatch.pluginId)}
      />
    )
  }

  return (
    <DefaultToolCard
      block={block}
      cwd={cwd}
      autoExpandRunning={autoExpandRunning}
    />
  )
})

function DefaultToolCard({
  block,
  cwd,
  autoExpandRunning
}: {
  block: ToolCallBlock
  cwd: string
  autoExpandRunning: boolean
}) {
  const [expanded, setExpanded] = useState<boolean>(
    block.status === 'running' && autoExpandRunning
  )

  useEffect(() => {
    if (block.status === 'running' && autoExpandRunning) {
      setExpanded(true)
    }
  }, [block.status, autoExpandRunning])

  const meta = getToolMeta(block)
  const Icon = meta.icon
  const duration =
    block.endedAt && block.startedAt ? block.endedAt - block.startedAt : undefined

  const oldText =
    block.toolName === 'edit' && typeof block.args.oldText === 'string'
      ? block.args.oldText
      : null
  const newText =
    block.toolName === 'edit' && typeof block.args.newText === 'string'
      ? block.args.newText
      : null

  const outputContent =
    block.status === 'running'
      ? block.partialOutput || '执行中...'
      : block.resultText || block.partialOutput || ''

  const fileArgPath =
    typeof block.args.path === 'string' &&
    ['read', 'write', 'edit'].includes(block.toolName)
      ? block.args.path
      : null

  return (
    <div className="my-2 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] transition-colors">
      <div className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-[var(--bg-surface-hover)]">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          )}
          <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          <span className="shrink-0 rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--text-primary)] border border-[var(--border-subtle)]">
            {meta.label}
          </span>
          <span className="truncate font-mono text-[11.5px] text-[var(--text-secondary)]">
            {meta.summary}
          </span>
          {meta.detailBadge && (
            <span className="hidden shrink-0 rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] sm:inline">
              {meta.detailBadge}
            </span>
          )}
        </button>

        <div className="flex shrink-0 items-center gap-2">
          {fileArgPath && (
            <button
              type="button"
              onClick={() =>
                void useRightPanelStore.getState().openFilePreview(fileArgPath, {
                  baseDir: cwd,
                  viewMode: block.toolName === 'edit' ? 'diff' : undefined
                })
              }
              title={block.toolName === 'edit' ? '在右侧边栏查看更改' : '在右侧边栏预览文件'}
              aria-label={`预览 ${fileArgPath}`}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
            >
              <PanelRight className="h-3.5 w-3.5" />
            </button>
          )}
          {duration !== undefined && block.status !== 'running' && (
            <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
              {formatDuration(duration)}
            </span>
          )}
          {block.status === 'running' && (
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span className="hidden sm:inline">运行中</span>
            </span>
          )}
          {block.status === 'success' && (
            <CheckCircle2 className="h-3.5 w-3.5 text-[var(--status-success)]" />
          )}
          {block.status === 'error' && (
            <AlertCircle className="h-3.5 w-3.5 text-[var(--status-danger)]" />
          )}
          {block.status === 'aborted' && (
            <XCircle className="h-3.5 w-3.5 text-[var(--status-warning)]" />
          )}
        </div>
      </div>

      {expanded && (
        <div className="space-y-2.5 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-3">
          {oldText !== null && newText !== null ? (
            <EditDiffPreview oldText={oldText} newText={newText} />
          ) : (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--code-bg)] px-3 py-2 font-mono text-[11.5px] text-[var(--text-secondary)] overflow-x-auto">
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Arguments
              </div>
              <pre className="whitespace-pre-wrap break-all">
                {JSON.stringify(block.args, null, 2)}
              </pre>
            </div>
          )}

          {outputContent && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--code-bg)] px-3 py-2 font-mono text-[11.5px] text-[var(--text-primary)] overflow-x-auto">
              <div className="mb-1 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <span>{block.toolName === 'bash' ? 'Terminal Output' : 'Result'}</span>
                {block.status === 'running' && (
                  <span className="text-[var(--accent)]">streaming</span>
                )}
              </div>
              <pre className="max-h-60 overflow-y-auto whitespace-pre-wrap break-words leading-relaxed">
                {outputContent}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
