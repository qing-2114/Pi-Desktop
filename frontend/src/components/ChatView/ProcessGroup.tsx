import { memo, useState } from 'react'
import {
  Brain,
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileDiff,
  FilePenLine,
  Loader2,
  Terminal,
  Wrench
} from 'lucide-react'
import type { ThinkingBlock as ThinkingBlockModel, ToolCallBlock } from '@/types/models'
import { useAppStore } from '@/stores/app-store'
import { getToolRenderer } from '@/plugins/registry'
import { createPluginContext } from '@/plugins/context'
import { formatDuration } from '@/utils/format'
import { openFileContextMenu } from '@/components/common/FileContextMenu'

export type ProcessStepBlock = ThinkingBlockModel | ToolCallBlock

interface ProcessGroupProps {
  blocks: ProcessStepBlock[]
  sessionId: string
  cwd: string
  isTurnStreaming?: boolean
}

function getToolVerb(toolName: string): string {
  switch (toolName) {
    case 'read':
      return '读取'
    case 'write':
      return '写入'
    case 'edit':
      return '编辑'
    case 'bash':
    case 'powershell':
      return '运行'
    case 'grep':
      return '搜索'
    case 'find':
    case 'ls':
      return '查看'
    default:
      return `调用 ${toolName}`
  }
}

function getToolTarget(block: ToolCallBlock): string {
  const args = block.args ?? {}
  const raw =
    (typeof args.command === 'string' && args.command) ||
    (typeof args.path === 'string' && args.path) ||
    (typeof args.pattern === 'string' && args.pattern) ||
    (typeof args.query === 'string' && args.query) ||
    ''
  return raw.replace(/\s+/g, ' ').trim()
}

function formatRunningToolLabel(block: ToolCallBlock): string {
  const target = getToolTarget(block)
  const verb = getToolVerb(block.toolName)
  if (!target) {
    return block.toolName === 'bash' || block.toolName === 'powershell'
      ? '正在运行命令...'
      : `正在${verb}...`
  }
  const compact = target.length > 72 ? `${target.slice(0, 72)}…` : target
  return `正在${verb} ${compact}`
}

function getToolIcon(toolName: string) {
  switch (toolName) {
    case 'read':
      return FileCode2
    case 'write':
      return FilePenLine
    case 'edit':
      return FileDiff
    case 'bash':
    case 'powershell':
      return Terminal
    default:
      return Wrench
  }
}

function getGroupHeader(
  blocks: ProcessStepBlock[],
  isRunning: boolean,
  isTurnStreaming: boolean
) {
  const thinkingCount = blocks.filter((b) => b.type === 'thinking').length
  const tools = blocks.filter((b): b is ToolCallBlock => b.type === 'tool_call')

  if (isRunning) {
    const activeTool = [...tools].reverse().find((t) => t.status === 'running')
    if (activeTool) {
      return {
        key: `run-tool-${activeTool.blockId}`,
        icon: getToolIcon(activeTool.toolName),
        label: formatRunningToolLabel(activeTool),
        isMono: activeTool.toolName === 'bash' || activeTool.toolName === 'powershell'
      }
    }

    const activeThinking = [...blocks]
      .reverse()
      .find((b) => b.type === 'thinking' && b.isStreaming)
    if (activeThinking?.type === 'thinking') {
      const lastLine =
        activeThinking.content
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .pop() ?? ''
      const snippet =
        lastLine.length > 56 ? `${lastLine.slice(0, 56)}…` : lastLine
      return {
        key: `run-think-${activeThinking.blockId}`,
        icon: Brain,
        label: snippet ? `正在思考 · ${snippet}` : '正在思考...',
        isMono: false
      }
    }
  }

  // While the overall assistant turn is still streaming (e.g. gap between two tool calls),
  // keep showing the latest command/operation rather than prematurely showing completed counts.
  if (isTurnStreaming && tools.length > 0) {
    const latestTool = tools[tools.length - 1]
    return {
      key: `live-last-${latestTool.blockId}`,
      icon: getToolIcon(latestTool.toolName),
      label: formatRunningToolLabel(latestTool),
      isMono: latestTool.toolName === 'bash' || latestTool.toolName === 'powershell'
    }
  }

  if (tools.length === 0 && thinkingCount > 0) {
    const ms = blocks.reduce(
      (acc, b) => acc + (b.type === 'thinking' ? b.durationMs ?? 0 : 0),
      0
    )
    return {
      key: `done-think-${thinkingCount}`,
      icon: Brain,
      label: ms > 0 ? `思考了 ${formatDuration(ms)}` : '完成了思考',
      isMono: false
    }
  }

  const allBash = tools.length > 0 && tools.every((t) => t.toolName === 'bash')
  if (allBash && thinkingCount === 0) {
    return { key: `done-bash-${tools.length}`, icon: Terminal, label: '运行了命令', isMono: false }
  }

  const allRead = tools.length > 0 && tools.every((t) => t.toolName === 'read')
  if (allRead && thinkingCount === 0) {
    return {
      key: `done-read-${tools.length}`,
      icon: FileCode2,
      label: `读取了 ${tools.length} 个文件`,
      isMono: false
    }
  }

  const primaryIcon =
    tools.length > 0 ? getToolIcon(tools[tools.length - 1].toolName) : Brain

  if (thinkingCount > 0 && tools.length > 0) {
    return {
      key: `done-mixed-${tools.length}`,
      icon: primaryIcon,
      label: `已思考并执行了 ${tools.length} 个操作`,
      isMono: false
    }
  }

  return {
    key: `done-tools-${tools.length}`,
    icon: primaryIcon,
    label: `执行了 ${tools.length} 个操作`,
    isMono: false
  }
}

function InlineEditDiff({
  oldText,
  newText
}: {
  oldText: string
  newText: string
}) {
  const oldLines = oldText.split('\n')
  const newLines = newText.split('\n')
  return (
    <div className="overflow-x-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--code-bg)] font-mono text-[11.5px] leading-relaxed">
      {oldLines.map((line, i) => (
        <div
          key={`del-${i}`}
          className="flex px-2.5 py-0.5"
          style={{
            backgroundColor: 'var(--diff-del-bg)',
            color: 'var(--diff-del-text)'
          }}
        >
          <span className="mr-2.5 select-none opacity-65">-</span>
          <span className="whitespace-pre">{line}</span>
        </div>
      ))}
      {newLines.map((line, i) => (
        <div
          key={`add-${i}`}
          className="flex px-2.5 py-0.5"
          style={{
            backgroundColor: 'var(--diff-add-bg)',
            color: 'var(--diff-add-text)'
          }}
        >
          <span className="mr-2.5 select-none opacity-65">+</span>
          <span className="whitespace-pre">{line}</span>
        </div>
      ))}
    </div>
  )
}

function ProcessSubItem({
  block,
  sessionId,
  cwd
}: {
  block: ProcessStepBlock
  sessionId: string
  cwd: string
}) {
  const enabledPlugins = useAppStore((s) => s.settings.enabledPlugins)
  const [open, setOpen] = useState(false)

  if (block.type === 'thinking') {
    const preview =
      block.content.split('\n').find((l) => l.trim())?.trim() ?? ''
    const label = block.isStreaming
      ? '正在思考...'
      : block.durationMs
        ? `已在 ${formatDuration(block.durationMs)} 内完成思考${preview ? ` · ${preview}` : ''}`
        : `思考过程${preview ? ` · ${preview}` : ''}`

    return (
      <div>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="group flex max-w-full items-center gap-2 py-0.5 text-left text-[12.5px] text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
        >
          {block.isStreaming ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--text-secondary)]" />
          ) : (
            <Brain className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] group-hover:text-[var(--text-secondary)]" />
          )}
          <span className="truncate">{label}</span>
        </button>

        {open && (
          <div className="mt-1.5 ml-5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/60 px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap text-[var(--text-secondary)]">
            {block.content || '...'}
          </div>
        )}
      </div>
    )
  }

  // ToolCallBlock: allow custom plugin toolRenderer inside expanded sub-item
  const customMatch = getToolRenderer(block.toolName, enabledPlugins)
  if (customMatch) {
    const CustomRenderer = customMatch.renderer
    return (
      <div className="py-0.5">
        <CustomRenderer
          block={block}
          sessionId={sessionId}
          cwd={cwd}
          pluginCtx={createPluginContext(customMatch.pluginId)}
        />
      </div>
    )
  }

  const Icon = getToolIcon(block.toolName)
  const duration =
    block.endedAt && block.startedAt ? block.endedAt - block.startedAt : undefined
  const target =
    (typeof block.args.command === 'string' && block.args.command) ||
    (typeof block.args.path === 'string' && block.args.path) ||
    ''
  const verb = getToolVerb(block.toolName)

  const summaryText =
    block.status === 'running'
      ? `正在${verb}${target ? ` ${target}` : '...'}`
      : duration !== undefined
        ? `已在 ${formatDuration(duration)} 内${verb}${target ? ` ${target}` : ''}`
        : `已${verb}${target ? ` ${target}` : ''}`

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
      ? block.partialOutput || ''
      : block.resultText || block.partialOutput || ''

  const targetPath =
    typeof block.args.path === 'string' && block.args.path.trim()
      ? block.args.path.trim()
      : null

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        onContextMenu={
          targetPath
            ? (e) => {
                e.preventDefault()
                e.stopPropagation()
                openFileContextMenu({
                  x: e.clientX,
                  y: e.clientY,
                  targetPath,
                  baseDir: cwd
                })
              }
            : undefined
        }
        className="group flex max-w-full items-center gap-2 py-0.5 text-left text-[12.5px] text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
      >
        {block.status === 'running' ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--text-secondary)]" />
        ) : (
          <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] group-hover:text-[var(--text-secondary)]" />
        )}
        <span className="truncate font-normal">{summaryText}</span>
        {block.status === 'aborted' && (
          <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
            (已中止)
          </span>
        )}
        {block.status === 'error' && (
          <span className="shrink-0 text-[11px] text-[var(--status-danger)]">
            (失败)
          </span>
        )}
      </button>

      {open && (
        <div className="mt-1.5 ml-5 space-y-2">
          {oldText !== null && newText !== null && (
            <InlineEditDiff oldText={oldText} newText={newText} />
          )}
          {outputContent && (
            <pre className="max-h-56 overflow-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--code-bg)] px-3 py-2 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap break-words text-[var(--text-secondary)]">
              {outputContent}
            </pre>
          )}
        </div>
      )}
    </div>
  )
}

export const ProcessGroup = memo(function ProcessGroup({
  blocks,
  sessionId,
  cwd,
  isTurnStreaming = false
}: ProcessGroupProps) {
  const [expanded, setExpanded] = useState(false)

  const isRunning = blocks.some(
    (b) =>
      (b.type === 'thinking' && b.isStreaming) ||
      (b.type === 'tool_call' && b.status === 'running')
  )
  const isActive = isRunning || isTurnStreaming

  const header = getGroupHeader(blocks, isRunning, isTurnStreaming)
  const HeaderIcon = header.icon

  return (
    <div className="my-1.5">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="group inline-flex max-w-full items-center gap-2 py-1 text-left text-[13px] text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
      >
        {isActive ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--text-secondary)]" />
        ) : (
          <HeaderIcon className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] group-hover:text-[var(--text-secondary)]" />
        )}
        <span
          className={`min-w-0 truncate ${isActive ? 'animate-fade-pulse' : ''}`}
        >
          <span
            key={header.key}
            className={`inline-block max-w-full truncate align-bottom animate-stream-fade ${
              header.isMono ? 'font-mono text-[12.5px]' : ''
            }`}
          >
            {header.label}
          </span>
        </span>
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] opacity-0 transition-opacity group-hover:opacity-100" />
        )}
      </button>

      {expanded && (
        <div className="mt-1 ml-[6.5px] space-y-1.5 border-l border-[var(--border-subtle)] pl-4 pb-1 animate-stream-fade">
          {blocks.map((block) => (
            <ProcessSubItem
              key={block.blockId}
              block={block}
              sessionId={sessionId}
              cwd={cwd}
            />
          ))}
        </div>
      )}
    </div>
  )
})
