import { useEffect, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  Image as ImageIcon,
  Loader2,
  PanelRight
} from 'lucide-react'
import type { PiImageGenToolDetails } from '@shared/pi-image-gen-types'
import type { ToolCardProps } from '@/types/plugin'
import { getDesktopAPI } from '@/services/desktop-client'
import {
  openImageContextMenu,
  openImageLightbox
} from '@/components/common/ImageLightbox'
import { useRightPanelStore } from '@/stores/right-panel-store'
import { formatDuration } from '@/utils/format'

export function ImageGenToolCard({ block, cwd }: ToolCardProps) {
  const details = (block.result ?? block.meta) as PiImageGenToolDetails | undefined
  const images = details?.images ?? []
  const [expanded, setExpanded] = useState(images.length > 0)
  const [previews, setPreviews] = useState<Record<string, string>>({})

  const duration =
    block.endedAt && block.startedAt ? block.endedAt - block.startedAt : undefined

  const promptText =
    details?.prompt ??
    (typeof block.args.prompt === 'string' ? block.args.prompt : '')

  useEffect(() => {
    if (images.length > 0) {
      setExpanded(true)
    }
  }, [images.length])

  useEffect(() => {
    if (images.length === 0) return
    const api = getDesktopAPI()
    if (!api) return
    let cancelled = false

    for (const img of images) {
      if (!img.filePath || previews[img.filePath]) continue
      void api.fs
        .readPreview(img.filePath, cwd)
        .then((res) => {
          if (!cancelled && res.kind === 'image' && res.dataUrl) {
            setPreviews((prev) => ({ ...prev, [img.filePath]: res.dataUrl! }))
          }
        })
        .catch(() => {
          // ignore preview errors
        })
    }

    return () => {
      cancelled = true
    }
  }, [images, cwd, previews])

  const openPreview = (filePath: string) => {
    void useRightPanelStore.getState().openFilePreview(filePath, { baseDir: cwd })
  }

  const openInExplorer = (filePath: string) => {
    const api = getDesktopAPI()
    if (api) {
      void api.workspace.openInExplorer(filePath, cwd)
    }
  }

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
          <ImageIcon className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
          <span className="shrink-0 rounded border border-[var(--accent-border)] bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--accent)]">
            PI-Image
          </span>
          <span className="truncate text-[11.5px] font-medium text-[var(--text-primary)]">
            {block.status === 'running'
              ? block.partialOutput || `正在生成图像：${promptText || '…'}`
              : images.length > 0
                ? `已生成 ${images.length} 张图像${promptText ? ` · ${promptText}` : ''}`
                : `图像生成${promptText ? ` · ${promptText}` : ''}`}
          </span>
          {details?.model && (
            <span className="hidden shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)] sm:inline">
              {details.model}
            </span>
          )}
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
        <div className="space-y-2.5 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-3 text-xs">
          {images.length > 0 && (
            <div
              className={`grid gap-2.5 ${
                images.length === 1 ? 'grid-cols-1 max-w-sm' : 'grid-cols-2'
              }`}
            >
              {images.map((img) => {
                const src = previews[img.filePath]
                return (
                  <div
                    key={img.filePath}
                    className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                  >
                    {src ? (
                      <button
                        type="button"
                        onClick={() =>
                          openImageLightbox({
                            src,
                            title: img.fileName,
                            filePath: img.filePath,
                            baseDir: cwd
                          })
                        }
                        onContextMenu={(e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          openImageContextMenu({
                            x: e.clientX,
                            y: e.clientY,
                            image: {
                              src,
                              title: img.fileName,
                              filePath: img.filePath,
                              baseDir: cwd
                            }
                          })
                        }}
                        className="block w-full cursor-zoom-in overflow-hidden bg-black/10 text-left"
                        title="点击查看大图，右键更多操作"
                      >
                        <img
                          src={src}
                          alt={img.fileName}
                          draggable={false}
                          className="max-h-64 w-full object-contain transition-transform hover:scale-[1.01]"
                        />
                      </button>
                    ) : (
                      <div className="flex h-28 items-center justify-center text-[11px] text-[var(--text-muted)]">
                        已保存：{img.fileName}
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-2.5 py-1.5">
                      <span
                        className="truncate font-mono text-[10.5px] text-[var(--text-secondary)]"
                        title={img.filePath}
                      >
                        {img.fileName}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openPreview(img.filePath)}
                          title="在右侧预览"
                          className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
                        >
                          <PanelRight className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openInExplorer(img.filePath)}
                          title="在资源管理器中显示"
                          className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
                        >
                          <FolderOpen className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {block.status === 'error' && block.resultText && (
            <div className="rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] px-3 py-2 text-[11.5px] text-[var(--status-danger)]">
              {block.resultText}
            </div>
          )}

          {details?.textNote && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/60 px-2.5 py-2 text-[11.5px] text-[var(--text-secondary)]">
              {details.textNote}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
