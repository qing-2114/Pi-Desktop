import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown } from 'lucide-react'

export interface SelectOption<T extends string> {
  value: T
  label: string
  meta?: string
}

interface CustomSelectProps<T extends string> {
  value: T
  options: Array<SelectOption<T>>
  onChange: (value: T) => void
  ariaLabel?: string
  className?: string
  menuMinWidth?: number
  disabled?: boolean
  placeholder?: string
}

export function CustomSelect<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  className = '',
  menuMinWidth,
  disabled = false,
  placeholder = '请选择'
}: CustomSelectProps<T>) {
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(() =>
    Math.max(
      0,
      options.findIndex((o) => o.value === value)
    )
  )
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({})

  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  const selectedOption = options.find((o) => o.value === value) ?? options[0]

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const estimatedHeight = Math.min(260, options.length * 32 + 10)
    const spaceBelow = window.innerHeight - rect.bottom
    const openUpward = spaceBelow < estimatedHeight + 12 && rect.top > spaceBelow
    const width = Math.max(rect.width, menuMinWidth ?? 0)
    const rightAlignedLeft = rect.right - width
    const clampedLeft = Math.max(
      8,
      Math.min(rightAlignedLeft, window.innerWidth - width - 8)
    )

    setMenuStyle({
      position: 'fixed',
      left: clampedLeft,
      minWidth: width,
      ...(openUpward
        ? { bottom: window.innerHeight - rect.top + 6 }
        : { top: rect.bottom + 6 })
    })
  }, [options.length, menuMinWidth])

  useLayoutEffect(() => {
    if (!open) return
    updatePosition()
  }, [open, updatePosition])

  useEffect(() => {
    if (!open) return
    const idx = options.findIndex((o) => o.value === value)
    setActiveIndex(idx >= 0 ? idx : 0)
  }, [open, options, value])

  useEffect(() => {
    if (!open) return

    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (
        triggerRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return
      }
      setOpen(false)
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        setOpen(false)
        triggerRef.current?.focus()
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        setActiveIndex((i) => (i + 1) % options.length)
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        setActiveIndex((i) => (i - 1 + options.length) % options.length)
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        const picked = options[activeIndex]
        if (picked) {
          onChange(picked.value)
          setOpen(false)
          triggerRef.current?.focus()
        }
      }
    }

    const onScrollOrResize = (e: Event) => {
      if (menuRef.current?.contains(e.target as Node)) return
      updatePosition()
    }

    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', onScrollOrResize)
    window.addEventListener('scroll', onScrollOrResize, true)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', onScrollOrResize)
      window.removeEventListener('scroll', onScrollOrResize, true)
    }
  }, [open, options, activeIndex, onChange, updatePosition])

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        disabled={disabled || options.length === 0}
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={() => {
          if (disabled || options.length === 0) return
          setOpen((v) => !v)
        }}
        className={`inline-flex items-center justify-between gap-2.5 rounded-lg border px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
          open
            ? 'border-[var(--border-strong)] bg-[var(--bg-surface-hover)]'
            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]'
        } ${className}`}
      >
        <span className="truncate">{selectedOption?.label ?? placeholder}</span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            aria-label={ariaLabel}
            style={{ ...menuStyle, boxShadow: 'var(--shadow-lg)' }}
            className="z-[60] max-h-64 overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1 animate-fade-in-up"
          >
            {options.map((opt, idx) => {
              const selected = opt.value === value
              const highlighted = idx === activeIndex
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => {
                    onChange(opt.value)
                    setOpen(false)
                    triggerRef.current?.focus()
                  }}
                  className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                    selected
                      ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                      : highlighted
                        ? 'bg-[var(--bg-surface)] text-[var(--text-primary)]'
                        : 'text-[var(--text-primary)] hover:bg-[var(--bg-surface)]'
                  }`}
                >
                  <span className="min-w-0 truncate">{opt.label}</span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {opt.meta && (
                      <span className="text-[11px] font-normal text-[var(--text-muted)]">
                        {opt.meta}
                      </span>
                    )}
                    {selected && <Check className="h-3.5 w-3.5 shrink-0" />}
                  </span>
                </button>
              )
            })}
          </div>,
          document.body
        )}
    </>
  )
}
