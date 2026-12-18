import { useState } from 'react'
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Compass,
  ExternalLink,
  Eye,
  Globe,
  Layers,
  Loader2,
  MousePointerClick,
  Terminal
} from 'lucide-react'
import type {
  BrowserTargetKind,
  BrowserToolDetails
} from '@shared/pi-browser-control-types'
import type { ToolCardProps } from '@/types/plugin'
import { getDesktopAPI } from '@/services/desktop-client'
import {
  openImageContextMenu,
  openImageLightbox
} from '@/components/common/ImageLightbox'
import { formatDuration } from '@/utils/format'

const TOOL_META: Record<
  string,
  { label: string; icon: typeof Globe }
> = {
  browser_status: { label: '浏览器状态', icon: Globe },
  browser_tabs: { label: '标签页', icon: Layers },
  browser_navigate: { label: '页面导航', icon: Compass },
  browser_snapshot: { label: '页面快照', icon: Eye },
  browser_interact: { label: '页面交互', icon: MousePointerClick },
  browser_screenshot: { label: '页面截图', icon: Camera },
  browser_evaluate: { label: '执行 JS', icon: Code2 },
  browser_inspect: { label: '调试检查', icon: Terminal }
}

const BROWSER_BADGE: Record<
  BrowserTargetKind,
  { label: string; className: string }
> = {
  chrome: {
    label: 'Chrome',
    className:
      'border-blue-500/30 bg-blue-500/10 text-blue-500 dark:text-blue-400'
  },
  edge: {
    label: 'Edge',
    className:
      'border-cyan-500/30 bg-cyan-500/10 text-cyan-600 dark:text-cyan-400'
  },
  builtin: {
    label: '内置浏览器',
    className:
      'border-violet-500/30 bg-violet-500/10 text-violet-600 dark:text-violet-400'
  }
}

function summarizeCall(
  toolName: string,
  args: Record<string, unknown>,
  details?: BrowserToolDetails
): string {
  if (details?.message) return details.message
  if (toolName === 'browser_navigate') {
    const url = details?.url || (typeof args.url === 'string' ? args.url : '')
    const action = details?.action || (typeof args.action === 'string' ? args.action : 'goto')
    if (action === 'goto' && url) return url
    return `${action}${url ? ` · ${url}` : ''}`
  }
  if (toolName === 'browser_tabs') {
    const act = String(details?.action || args.action || 'list')
    if (details?.tabCount !== undefined) return `${act} · ${details.tabCount} 个标签页`
    return details?.url ? `${act} · ${details.url}` : act
  }
  if (toolName === 'browser_snapshot') {
    const refs = details?.refCount !== undefined ? ` · ${details.refCount} 个可交互元素` : ''
    return `${details?.title || details?.url || '捕获页面结构'}${refs}`
  }
  if (toolName === 'browser_interact') {
    const act = String(details?.action || args.action || '')
    const target =
      typeof args.ref === 'string'
        ? `[${args.ref}]`
        : typeof args.selector === 'string'
          ? args.selector
          : typeof args.key === 'string'
            ? args.key
            : ''
    return `${act}${target ? ` ${target}` : ''}`
  }
  if (toolName === 'browser_screenshot') {
    return details?.title || details?.url || '截取页面画面'
  }
  if (toolName === 'browser_evaluate') {
    const expr = typeof args.expression === 'string' ? args.expression.trim() : ''
    return expr.length > 60 ? `${expr.slice(0, 60)}…` : expr || '执行脚本'
  }
  if (toolName === 'browser_inspect') {
    const mode = String(details?.action || args.mode || 'text')
    if (mode === 'console' && details?.consoleCount !== undefined) {
      return `控制台日志 · ${details.consoleCount} 条`
    }
    if (mode === 'network' && details?.networkCount !== undefined) {
      return `网络请求 · ${details.networkCount} 条`
    }
    return details?.title || details?.url || `提取 ${mode}`
  }
  return details?.title || details?.url || toolName
}

export function BrowserControlToolCard({ block }: ToolCardProps) {
  const details = (block.result ?? block.meta) as BrowserToolDetails | undefined
  const hasScreenshot = Boolean(details?.screenshotDataUrl)
  const [expanded, setExpanded] = useState(hasScreenshot)

  const duration =
    block.endedAt && block.startedAt ? block.endedAt - block.startedAt : undefined
  const meta = TOOL_META[block.toolName] ?? { label: block.toolName, icon: Globe }
  const Icon = meta.icon

  const browserKind =
    details?.browser ??
    (block.args.browser === 'chrome' ||
    block.args.browser === 'edge' ||
    block.args.browser === 'builtin'
      ? block.args.browser
      : undefined)
  const browserBadge = browserKind ? BROWSER_BADGE[browserKind] : null

  const summary =
    block.status === 'running'
      ? block.partialOutput || summarizeCall(block.toolName, block.args, details)
      : summarizeCall(block.toolName, block.args, details)

  const openUrl = (url: string) => {
    if (!url || !/^https?:/i.test(url)) return
    const api = getDesktopAPI()
    if (api) {
      void api.workspace.openExternal(url)
    } else {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }

  return (
    <div className="my-1.5 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] transition-colors">
      <div className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs transition-colors hover:bg-[var(--bg-surface-hover)]">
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
          <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
          <span className="shrink-0 rounded border border-[var(--accent-border)] bg-[var(--accent-soft)] px-1.5 py-0.2 text-[10px] font-semibold text-[var(--accent)]">
            {meta.label}
          </span>
          {browserBadge && (
            <span
              className={`shrink-0 rounded border px-1.5 py-0.2 text-[10px] font-medium ${browserBadge.className}`}
            >
              {browserBadge.label}
            </span>
          )}
          <span className="truncate text-[11.5px] font-medium text-[var(--text-primary)]">
            {summary}
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-1.5">
          {duration !== undefined && block.status !== 'running' && (
            <span className="font-mono text-[10px] text-[var(--text-muted)]">
              {formatDuration(duration)}
            </span>
          )}
          {block.status === 'running' && (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
          )}
          {block.status === 'success' && (
            <CheckCircle2 className="h-3.5 w-3.5 text-[var(--status-success)]" />
          )}
          {block.status === 'error' && (
            <AlertCircle className="h-3.5 w-3.5 text-[var(--status-danger)]" />
          )}
        </div>
      </div>

      {expanded && (
        <div className="space-y-2 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2.5 text-xs">
          {details?.url && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/65 px-2.5 py-1.5">
              <div className="min-w-0 flex-1">
                {details.title && (
                  <div className="truncate text-[11.5px] font-medium text-[var(--text-primary)]">
                    {details.title}
                  </div>
                )}
                <div className="truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                  {details.url}
                </div>
              </div>
              {/^https?:/i.test(details.url) && (
                <button
                  type="button"
                  onClick={() => openUrl(details.url!)}
                  title="在系统浏览器中打开"
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}

          {details?.screenshotDataUrl && (
            <div className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
              <button
                type="button"
                onClick={() =>
                  openImageLightbox({
                    title: details.title
                      ? `${details.title}.jpg`
                      : 'browser-screenshot.jpg',
                    src: details.screenshotDataUrl!,
                    filePath: details.screenshotPath
                  })
                }
                onContextMenu={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  openImageContextMenu({
                    x: e.clientX,
                    y: e.clientY,
                    image: {
                      title: details.title
                        ? `${details.title}.jpg`
                        : 'browser-screenshot.jpg',
                      src: details.screenshotDataUrl!,
                      filePath: details.screenshotPath
                    }
                  })
                }}
                className="group relative block w-full cursor-zoom-in overflow-hidden text-left"
                title="点击查看大图，右键更多操作"
              >
                <img
                  src={details.screenshotDataUrl}
                  alt={details.title || '浏览器截图'}
                  draggable={false}
                  className="max-h-64 w-full object-contain bg-black/5"
                />
              </button>
              {details.screenshotPath && (
                <div className="border-t border-[var(--border-subtle)] px-2.5 py-1 font-mono text-[10px] text-[var(--text-muted)]">
                  已保存：{details.screenshotPath}
                </div>
              )}
            </div>
          )}

          {block.resultText && !details?.screenshotDataUrl && (
            <pre
              className={`max-h-56 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border px-2.5 py-2 font-mono text-[11px] leading-relaxed ${
                block.status === 'error'
                  ? 'border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] text-[var(--status-danger)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 text-[var(--text-secondary)]'
              }`}
            >
              {block.resultText}
            </pre>
          )}
        </div>
      )}
    </div>
  )
}
