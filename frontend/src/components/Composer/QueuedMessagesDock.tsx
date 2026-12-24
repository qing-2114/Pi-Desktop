import { useState } from 'react'
import {
  Clock,
  CornerDownRight,
  FileCode,
  Image as ImageIcon,
  Pencil,
  X,
  Zap
} from 'lucide-react'
import type { QueuedMessage } from '@/types/models'
import {
  openImageContextMenu,
  openImageLightbox,
  type ImageLightboxItem
} from '@/components/common/ImageLightbox'
import { useRightPanelStore } from '@/stores/right-panel-store'

interface QueuedMessagesDockProps {
  items: QueuedMessage[]
  cwd?: string
  compact?: boolean
  onSteerNow?: (item: QueuedMessage) => Promise<void> | void
  onEdit?: (item: QueuedMessage) => Promise<void> | void
  onRemove?: (item: QueuedMessage) => Promise<void> | void
}

export function QueuedMessagesDock({
  items,
  cwd,
  compact = false,
  onSteerNow,
  onEdit,
  onRemove
}: QueuedMessagesDockProps) {
  const [busyIds, setBusyIds] = useState<Record<string, boolean>>({})

  if (items.length === 0) return null

  const steerCount = items.filter((item) => item.mode === 'steer').length
  const followUpCount = items.length - steerCount
  const hasOnlySteers = steerCount > 0 && followUpCount === 0
  const hasMixed = steerCount > 0 && followUpCount > 0

  const runAction = async (
    id: string,
    fn?: () => Promise<void> | void
  ) => {
    if (!fn || busyIds[id]) return
    setBusyIds((prev) => ({ ...prev, [id]: true }))
    try {
      await fn()
    } finally {
      setBusyIds((prev) => {
        const next = { ...prev }
        delete next[id]
        return next
      })
    }
  }

  return (
    <div
      className={`${
        compact ? 'mx-2 rounded-t-lg' : 'mx-3 rounded-t-xl'
      } overflow-hidden border border-b-0 border-[var(--border-subtle)] bg-[var(--bg-elevated)]/95`}
    >
      <div
        className={`flex items-center justify-between gap-2 border-b border-[var(--border-subtle)]/70 ${
          compact ? 'px-2.5 py-1 text-[10.5px]' : 'px-3 py-1.5 text-[11px]'
        }`}
      >
        <div className="flex items-center gap-1.5 font-medium text-[var(--text-secondary)]">
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              hasOnlySteers ? 'bg-[var(--accent)]' : 'bg-[var(--status-warning)]'
            }`}
          />
          {hasOnlySteers ? (
            <Zap className="h-3 w-3 text-[var(--accent)]" />
          ) : (
            <Clock className="h-3 w-3 text-[var(--status-warning)]" />
          )}
          <span>
            {hasOnlySteers
              ? `即将插话 (${steerCount})`
              : hasMixed
                ? `待发送 (${items.length})`
                : `排队中 (${followUpCount})`}
          </span>
        </div>
        <span className="truncate text-[10.5px] text-[var(--text-muted)]">
          {hasOnlySteers
            ? '当前步骤结束后立即生效'
            : hasMixed
              ? '插话优先 · 追问本轮后生效'
              : '本轮结束后依次生效'}
        </span>
      </div>

      <div
        className={`${
          compact ? 'max-h-28' : 'max-h-36'
        } divide-y divide-[var(--border-subtle)]/60 overflow-y-auto`}
      >
        {items.map((item, index) => {
          const busy = Boolean(busyIds[item.id])
          const isSteer = item.mode === 'steer'
          return (
            <div
              key={item.id}
              className={`group flex items-start gap-2 transition-colors hover:bg-[var(--bg-surface)]/75 ${
                compact ? 'px-2.5 py-1.5' : 'px-3 py-2'
              }`}
            >
              <div
                className={`mt-0.5 flex shrink-0 items-center gap-1 ${
                  isSteer ? 'text-[var(--accent)]' : 'text-[var(--status-warning)]'
                }`}
              >
                {isSteer ? (
                  <Zap className="h-3.5 w-3.5" />
                ) : (
                  <CornerDownRight className="h-3.5 w-3.5" />
                )}
                {items.length > 1 && (
                  <span className="font-mono text-[10px] text-[var(--text-muted)]">
                    {index + 1}
                  </span>
                )}
              </div>

              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex items-start gap-1.5">
                  {(isSteer || hasMixed) && (
                    <span
                      className={`mt-0.5 shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none ${
                        isSteer
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'bg-[var(--status-warning-soft)] text-[var(--status-warning)]'
                      }`}
                    >
                      {isSteer ? '插话' : '追问'}
                    </span>
                  )}
                  <div
                    title={item.content}
                    className={`min-w-0 flex-1 line-clamp-2 whitespace-pre-wrap break-words leading-snug text-[var(--text-primary)] ${
                      compact ? 'text-[11.5px]' : 'text-xs'
                    }`}
                  >
                    {item.content}
                  </div>
                </div>

                {item.attachments && item.attachments.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {item.attachments.map((att) => {
                      const imgItem: ImageLightboxItem | null =
                        att.kind === 'image' && att.dataUrl
                          ? {
                              src: att.dataUrl,
                              title: att.name,
                              filePath: att.path,
                              baseDir: cwd,
                              mimeType: att.mimeType,
                              sizeBytes: att.sizeBytes
                            }
                          : null
                      return (
                        <button
                          key={att.id}
                          type="button"
                          onClick={() => {
                            if (imgItem) {
                              openImageLightbox(imgItem)
                            } else if (att.path) {
                              void useRightPanelStore
                                .getState()
                                .openFilePreview(att.path, { baseDir: cwd })
                            }
                          }}
                          onContextMenu={(e) => {
                            if (!imgItem) return
                            e.preventDefault()
                            e.stopPropagation()
                            openImageContextMenu({
                              x: e.clientX,
                              y: e.clientY,
                              image: imgItem
                            })
                          }}
                          title={imgItem ? '点击查看大图，右键更多操作' : '点击在右侧边栏预览'}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                        >
                          {att.kind === 'image' && att.dataUrl ? (
                            <img
                              src={att.dataUrl}
                              alt={att.name}
                              draggable={false}
                              className="h-4 w-4 rounded object-cover"
                            />
                          ) : att.kind === 'image' ? (
                            <ImageIcon className="h-3 w-3 text-[var(--accent)]" />
                          ) : (
                            <FileCode className="h-3 w-3 text-[var(--accent)]" />
                          )}
                          <span className="max-w-[140px] truncate">{att.name}</span>
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-0.5 opacity-75 transition-opacity group-hover:opacity-100">
                {onSteerNow && !isSteer && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void runAction(item.id, () => onSteerNow(item))}
                    title="立即改为引导插话（Steer）发送"
                    aria-label="立即改为引导插话发送"
                    className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] disabled:opacity-40"
                  >
                    <Zap className="h-3 w-3" />
                  </button>
                )}
                {onEdit && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void runAction(item.id, () => onEdit(item))}
                    title="撤回至输入框编辑"
                    aria-label="撤回至输入框编辑"
                    className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                )}
                {onRemove && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void runAction(item.id, () => onRemove(item))}
                    title={isSteer ? '取消插话' : '取消排队'}
                    aria-label={isSteer ? '取消插话' : '取消排队'}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-hover)] hover:text-[var(--status-danger)] disabled:opacity-40"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
