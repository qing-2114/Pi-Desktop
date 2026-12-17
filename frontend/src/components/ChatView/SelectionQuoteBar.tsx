import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Copy, MessageSquarePlus, Quote } from 'lucide-react'
import { useAppStore } from '@/stores/app-store'
import { useRightPanelStore } from '@/stores/right-panel-store'
import { writeTextToClipboard } from '@/utils/clipboard'

interface SelectionBarState {
  rawText: string
  trimmedText: string
  anchorX: number
  topY: number
  bottomY: number
}

interface SelectionQuoteBarProps {
  containerRef: React.RefObject<HTMLElement | null>
  sessionId?: string
  sourceLabel?: string
}

function isNodeInsideEditable(node: Node | null): boolean {
  const el = node instanceof HTMLElement ? node : node?.parentElement
  if (!el) return false
  return Boolean(el.closest('textarea, input, [contenteditable="true"]'))
}

export function SelectionQuoteBar({
  containerRef,
  sessionId,
  sourceLabel
}: SelectionQuoteBarProps) {
  const [bar, setBar] = useState<SelectionBarState | null>(null)
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 })
  const barRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let rafId: number | null = null

    const inspectSelection = () => {
      const container = containerRef.current
      if (!container) {
        setBar(null)
        return
      }

      const sel = window.getSelection()
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        setBar(null)
        return
      }

      const rawText = sel.toString()
      const trimmedText = rawText.trim()
      if (!trimmedText) {
        setBar(null)
        return
      }

      if (
        isNodeInsideEditable(sel.anchorNode) ||
        isNodeInsideEditable(sel.focusNode)
      ) {
        setBar(null)
        return
      }

      const range = sel.getRangeAt(0)
      const common = range.commonAncestorContainer
      if (
        !container.contains(common) &&
        !(sel.anchorNode && container.contains(sel.anchorNode))
      ) {
        setBar(null)
        return
      }

      let rect = range.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) {
        const rects = range.getClientRects()
        if (rects.length > 0) {
          rect = rects[0]
        }
      }
      if (rect.width === 0 && rect.height === 0) {
        setBar(null)
        return
      }

      const containerRect = container.getBoundingClientRect()
      if (rect.bottom < containerRect.top || rect.top > containerRect.bottom) {
        setBar(null)
        return
      }

      const anchorX = rect.left + rect.width / 2
      setBar({
        rawText,
        trimmedText,
        anchorX,
        topY: rect.top,
        bottomY: rect.bottom
      })
    }

    const scheduleInspect = () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      rafId = window.requestAnimationFrame(() => {
        rafId = null
        inspectSelection()
      })
    }

    const onMouseUp = (e: MouseEvent) => {
      if (e.button !== 0) return
      if (barRef.current && barRef.current.contains(e.target as Node)) return
      scheduleInspect()
    }

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setBar(null)
        return
      }
      if (
        e.shiftKey ||
        e.key === 'ArrowLeft' ||
        e.key === 'ArrowRight' ||
        e.key === 'ArrowUp' ||
        e.key === 'ArrowDown'
      ) {
        scheduleInspect()
      }
    }

    const onSelectionChange = () => {
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed || !sel.toString().trim()) {
        setBar(null)
      }
    }

    const onMouseDown = (e: MouseEvent) => {
      if (barRef.current && barRef.current.contains(e.target as Node)) return
      setBar(null)
    }

    const onDismiss = () => setBar(null)

    document.addEventListener('mouseup', onMouseUp)
    document.addEventListener('keyup', onKeyUp)
    document.addEventListener('selectionchange', onSelectionChange)
    document.addEventListener('mousedown', onMouseDown)
    window.addEventListener('scroll', onDismiss, true)
    window.addEventListener('resize', onDismiss)
    window.addEventListener('blur', onDismiss)
    window.addEventListener('pi:context-menu-open', onDismiss)

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      document.removeEventListener('mouseup', onMouseUp)
      document.removeEventListener('keyup', onKeyUp)
      document.removeEventListener('selectionchange', onSelectionChange)
      document.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('scroll', onDismiss, true)
      window.removeEventListener('resize', onDismiss)
      window.removeEventListener('blur', onDismiss)
      window.removeEventListener('pi:context-menu-open', onDismiss)
    }
  }, [containerRef])

  useLayoutEffect(() => {
    if (!bar || !barRef.current) return
    const rect = barRef.current.getBoundingClientRect()
    const margin = 10
    const left = Math.min(
      Math.max(margin, bar.anchorX - rect.width / 2),
      Math.max(margin, window.innerWidth - rect.width - margin)
    )
    const aboveTop = bar.topY - rect.height - 8
    const belowTop = bar.bottomY + 8
    const top =
      aboveTop >= 52
        ? aboveTop
        : Math.min(belowTop, Math.max(margin, window.innerHeight - rect.height - margin))

    setPos({ left, top })
  }, [bar])

  if (!bar) return null

  const clearSelection = () => {
    setBar(null)
    try {
      window.getSelection()?.removeAllRanges()
    } catch {
      // ignore
    }
  }

  const handleQuote = () => {
    useAppStore.getState().addComposerQuote(bar.trimmedText, {
      sessionId,
      source: sourceLabel
    })
    clearSelection()
  }

  const handleSideChat = () => {
    useRightPanelStore.getState().quoteToSideChat(bar.trimmedText, {
      source: sourceLabel
    })
    clearSelection()
  }

  const handleCopy = async () => {
    const raw = bar.rawText
    clearSelection()
    const ok = await writeTextToClipboard(raw)
    if (ok) {
      useAppStore.getState().pushToast('已复制选中内容', 'info')
    }
  }

  return createPortal(
    <div
      ref={barRef}
      role="toolbar"
      aria-label="选中文字快捷操作"
      onMouseDown={(e) => e.preventDefault()}
      style={{
        left: `${pos.left}px`,
        top: `${pos.top}px`,
        boxShadow: 'var(--shadow-lg)'
      }}
      className="fixed z-[105] inline-flex items-center gap-0.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1 text-xs font-medium text-[var(--text-primary)] select-none animate-stream-fade"
    >
      <button
        type="button"
        onClick={handleQuote}
        title="引用到当前输入框"
        className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface)]"
      >
        <Quote className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
        <span>引用</span>
      </button>

      <div className="h-3.5 w-px bg-[var(--border-subtle)]" />

      <button
        type="button"
        onClick={handleSideChat}
        title="引用并发送到右侧边栏聊天会话"
        className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface)]"
      >
        <MessageSquarePlus className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
        <span>到侧边会话</span>
      </button>

      <div className="h-3.5 w-px bg-[var(--border-subtle)]" />

      <button
        type="button"
        onClick={() => void handleCopy()}
        title="复制选中内容"
        aria-label="复制选中内容"
        className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
      >
        <Copy className="h-3.5 w-3.5" />
        <span>复制</span>
      </button>
    </div>,
    document.body
  )
}
