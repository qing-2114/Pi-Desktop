import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ClipboardPaste,
  Copy,
  MessageSquarePlus,
  Quote,
  Scissors,
  TextSelect
} from 'lucide-react'
import { useAppStore } from '@/stores/app-store'
import { useRightPanelStore } from '@/stores/right-panel-store'
import { closeFileContextMenu } from '@/components/common/FileContextMenu'
import { closeImageContextMenu } from '@/components/common/ImageLightbox'
import {
  findComposerPasteTarget,
  readSystemClipboard,
  replaceRangeInEditable,
  writeTextToClipboard,
  type ComposerPasteTarget
} from '@/utils/clipboard'

type EditableElement = HTMLTextAreaElement | HTMLInputElement

const TEXT_INPUT_TYPES = new Set([
  '',
  'text',
  'search',
  'url',
  'tel',
  'email',
  'password'
])

function isEditableTextElement(node: EventTarget | null): node is EditableElement {
  if (node instanceof HTMLTextAreaElement) {
    return !node.disabled && !node.readOnly
  }
  if (node instanceof HTMLInputElement) {
    if (node.disabled || node.readOnly) return false
    return TEXT_INPUT_TYPES.has((node.type || 'text').toLowerCase())
  }
  return false
}

function getSelectionAnchorElement(): HTMLElement | null {
  const sel = window.getSelection()
  if (!sel || sel.rangeCount === 0) return null
  const node = sel.anchorNode
  if (!node) return null
  return node instanceof HTMLElement ? node : node.parentElement
}

interface EditableMenuState {
  kind: 'editable'
  x: number
  y: number
  editableEl: EditableElement
  composerTarget: ComposerPasteTarget | null
  start: number
  end: number
  selectedText: string
  hasAnyText: boolean
}

interface SelectionMenuState {
  kind: 'selection'
  x: number
  y: number
  selectedText: string
  canQuote: boolean
  quoteSessionId?: string
  quoteSource?: string
}

type WorkspaceMenuState = EditableMenuState | SelectionMenuState

type CloseListener = () => void
const closeListeners = new Set<CloseListener>()

export function closeWorkspaceContextMenu(): void {
  for (const fn of closeListeners) {
    fn()
  }
}

export function WorkspaceContextMenuHost() {
  const [menu, setMenu] = useState<WorkspaceMenuState | null>(null)
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 })
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const closeFn = () => setMenu(null)
    closeListeners.add(closeFn)
    return () => {
      closeListeners.delete(closeFn)
    }
  }, [])

  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      if (e.defaultPrevented) return

      const target = e.target as HTMLElement | null
      if (!target) return
      if (
        target.closest('[data-workspace-context-menu]') ||
        target.closest('[data-image-context-menu]')
      ) {
        e.preventDefault()
        return
      }

      // 1. Check editable <textarea> / <input> or blank space inside a Composer card
      const composerTarget = findComposerPasteTarget(target)
      let editableEl: EditableElement | null = null

      if (isEditableTextElement(target)) {
        editableEl = target
      } else if (composerTarget) {
        // Allow right-clicking anywhere in the blank space of the Composer card,
        // while avoiding toolbar buttons / links.
        if (!target.closest('button, a, [role="button"], [role="menu"]')) {
          const ta = composerTarget.getTextarea()
          if (ta && !ta.disabled && !ta.readOnly) {
            editableEl = ta
          }
        }
      }

      if (editableEl) {
        e.preventDefault()
        closeFileContextMenu()
        closeImageContextMenu()
        window.dispatchEvent(new CustomEvent('pi:context-menu-open'))

        const value = editableEl.value
        const isFocused = document.activeElement === editableEl
        const rawStart =
          typeof editableEl.selectionStart === 'number'
            ? editableEl.selectionStart
            : value.length
        const rawEnd =
          typeof editableEl.selectionEnd === 'number'
            ? editableEl.selectionEnd
            : value.length
        const start = isFocused || rawStart !== rawEnd ? rawStart : value.length
        const end = isFocused || rawStart !== rawEnd ? rawEnd : value.length
        const selectedText = end > start ? value.slice(start, end) : ''

        setPos({ left: e.clientX, top: e.clientY })
        setMenu({
          kind: 'editable',
          x: e.clientX,
          y: e.clientY,
          editableEl,
          composerTarget,
          start,
          end,
          selectedText,
          hasAnyText: value.length > 0
        })
        return
      }

      // 2. Non-editable area: show Copy (and Quote / Send to Side Chat inside正文) when text is selected
      const selection = window.getSelection()
      const rawSelected = selection?.toString() ?? ''
      if (!rawSelected.trim()) {
        return
      }

      e.preventDefault()
      closeFileContextMenu()
      closeImageContextMenu()
      window.dispatchEvent(new CustomEvent('pi:context-menu-open'))

      const quoteEl =
        target.closest('[data-quote-area]') ??
        getSelectionAnchorElement()?.closest('[data-quote-area]') ??
        null
      const canQuote = Boolean(quoteEl)
      const quoteSessionId =
        quoteEl?.getAttribute('data-quote-session-id') || undefined
      const quoteSource =
        quoteEl?.getAttribute('data-quote-source') || undefined

      setPos({ left: e.clientX, top: e.clientY })
      setMenu({
        kind: 'selection',
        x: e.clientX,
        y: e.clientY,
        selectedText: rawSelected,
        canQuote,
        quoteSessionId,
        quoteSource
      })
    }

    document.addEventListener('contextmenu', onContextMenu)
    return () => {
      document.removeEventListener('contextmenu', onContextMenu)
    }
  }, [])

  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return
    const rect = menuRef.current.getBoundingClientRect()
    const margin = 8
    const maxLeft = Math.max(margin, window.innerWidth - rect.width - margin)
    const maxTop = Math.max(margin, window.innerHeight - rect.height - margin)
    setPos({
      left: Math.min(Math.max(margin, menu.x), maxLeft),
      top: Math.min(Math.max(margin, menu.y), maxTop)
    })
  }, [menu])

  useEffect(() => {
    if (!menu) return

    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && menuRef.current.contains(e.target as Node)) return
      setMenu(null)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenu(null)
      }
    }
    const onDismiss = () => setMenu(null)

    window.addEventListener('mousedown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', onDismiss)
    window.addEventListener('blur', onDismiss)
    window.addEventListener('scroll', onDismiss, true)

    return () => {
      window.removeEventListener('mousedown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', onDismiss)
      window.removeEventListener('blur', onDismiss)
      window.removeEventListener('scroll', onDismiss, true)
    }
  }, [menu])

  if (!menu) return null

  const clearDomSelection = () => {
    try {
      window.getSelection()?.removeAllRanges()
    } catch {
      // ignore
    }
  }

  const handleCopy = async () => {
    const text = menu.selectedText
    setMenu(null)
    if (!text) return
    const ok = await writeTextToClipboard(text)
    if (!ok) {
      useAppStore.getState().pushToast('复制失败，请使用快捷键 Ctrl+C', 'warning')
    }
  }

  const handleCut = async () => {
    if (menu.kind !== 'editable') return
    const { editableEl, start, end, selectedText } = menu
    setMenu(null)
    if (!selectedText) return
    await writeTextToClipboard(selectedText)
    replaceRangeInEditable(editableEl, start, end, '')
  }

  const handlePaste = async () => {
    if (menu.kind !== 'editable') return
    const { editableEl, composerTarget, start, end } = menu
    setMenu(null)

    const payload = await readSystemClipboard()
    if (payload.kind === 'empty') {
      useAppStore.getState().pushToast('剪贴板为空', 'info')
      return
    }

    if (
      (payload.kind === 'files' || payload.kind === 'image') &&
      payload.attachments &&
      payload.attachments.length > 0
    ) {
      if (composerTarget) {
        composerTarget.onAttachments(payload.attachments)
        editableEl.focus()
        const count = payload.attachments.length
        const label = payload.kind === 'image' ? '图片' : '文件'
        useAppStore
          .getState()
          .pushToast(`已粘贴 ${count} 个${label}附件`, 'info')
      } else {
        useAppStore
          .getState()
          .pushToast('当前输入框仅支持粘贴文字', 'info')
      }
      return
    }

    if (payload.text !== undefined && payload.text.length > 0) {
      replaceRangeInEditable(editableEl, start, end, payload.text)
    }
  }

  const handleSelectAll = () => {
    if (menu.kind !== 'editable') return
    const { editableEl } = menu
    setMenu(null)
    editableEl.focus()
    try {
      editableEl.select()
    } catch {
      // ignore
    }
  }

  const handleQuoteToComposer = () => {
    if (menu.kind !== 'selection') return
    const { selectedText, quoteSessionId, quoteSource } = menu
    setMenu(null)
    const clean = selectedText.trim()
    if (!clean) return
    useAppStore.getState().addComposerQuote(clean, {
      sessionId: quoteSessionId,
      source: quoteSource
    })
    clearDomSelection()
  }

  const handleQuoteToSideChat = () => {
    if (menu.kind !== 'selection') return
    const { selectedText, quoteSource } = menu
    setMenu(null)
    const clean = selectedText.trim()
    if (!clean) return
    useRightPanelStore.getState().quoteToSideChat(clean, {
      source: quoteSource
    })
    clearDomSelection()
  }

  const isMac =
    typeof navigator !== 'undefined' && /mac/i.test(navigator.platform)
  const mod = isMac ? '⌘' : 'Ctrl+'

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      data-workspace-context-menu="true"
      aria-label="编辑与操作菜单"
      onMouseDown={(e) => e.preventDefault()}
      onContextMenu={(e) => e.preventDefault()}
      style={{
        left: `${pos.left}px`,
        top: `${pos.top}px`,
        boxShadow: 'var(--shadow-lg)'
      }}
      className="fixed z-[110] min-w-[188px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1.5 text-[13px] text-[var(--text-primary)] select-none animate-stream-fade"
    >
      {menu.kind === 'editable' ? (
        <>
          {menu.selectedText.length > 0 && (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => void handleCopy()}
                className="flex w-full items-center justify-between gap-4 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-surface)]"
              >
                <span className="flex items-center gap-2.5">
                  <Copy className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                  <span>复制</span>
                </span>
                <span className="font-mono text-[11px] text-[var(--text-muted)]">
                  {mod}C
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => void handleCut()}
                className="flex w-full items-center justify-between gap-4 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-surface)]"
              >
                <span className="flex items-center gap-2.5">
                  <Scissors className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                  <span>剪切</span>
                </span>
                <span className="font-mono text-[11px] text-[var(--text-muted)]">
                  {mod}X
                </span>
              </button>
            </>
          )}

          <button
            type="button"
            role="menuitem"
            onClick={() => void handlePaste()}
            className="flex w-full items-center justify-between gap-4 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-surface)]"
          >
            <span className="flex items-center gap-2.5">
              <ClipboardPaste className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
              <span>粘贴</span>
            </span>
            <span className="font-mono text-[11px] text-[var(--text-muted)]">
              {mod}V
            </span>
          </button>

          {menu.selectedText.length === 0 && menu.hasAnyText && (
            <>
              <div className="my-1 h-px bg-[var(--border-subtle)]" />
              <button
                type="button"
                role="menuitem"
                onClick={handleSelectAll}
                className="flex w-full items-center justify-between gap-4 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-surface)]"
              >
                <span className="flex items-center gap-2.5">
                  <TextSelect className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                  <span>全选</span>
                </span>
                <span className="font-mono text-[11px] text-[var(--text-muted)]">
                  {mod}A
                </span>
              </button>
            </>
          )}
        </>
      ) : (
        <>
          <button
            type="button"
            role="menuitem"
            onClick={() => void handleCopy()}
            className="flex w-full items-center justify-between gap-4 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-surface)]"
          >
            <span className="flex items-center gap-2.5">
              <Copy className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
              <span>复制</span>
            </span>
            <span className="font-mono text-[11px] text-[var(--text-muted)]">
              {mod}C
            </span>
          </button>

          {menu.canQuote && (
            <>
              <div className="my-1 h-px bg-[var(--border-subtle)]" />
              <button
                type="button"
                role="menuitem"
                onClick={handleQuoteToComposer}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-surface)]"
              >
                <Quote className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                <span>引用</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={handleQuoteToSideChat}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-surface)]"
              >
                <MessageSquarePlus className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                <span>到侧边聊天会话</span>
              </button>
            </>
          )}
        </>
      )}
    </div>,
    document.body
  )
}
