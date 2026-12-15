import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Info,
  X
} from 'lucide-react'
import { useAppStore } from '@/stores/app-store'

export function ToastStack() {
  const toasts = useAppStore((s) => s.toasts)
  const dismissToast = useAppStore((s) => s.dismissToast)

  if (toasts.length === 0) return null

  return (
    <div
      className="pointer-events-none fixed right-4 top-14 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2"
      aria-live="polite"
    >
      {toasts.map((t) => {
        const Icon =
          t.level === 'success'
            ? CheckCircle2
            : t.level === 'warning'
              ? AlertTriangle
              : t.level === 'error'
                ? AlertCircle
                : Info

        const accentClass =
          t.level === 'success'
            ? 'text-[var(--status-success)]'
            : t.level === 'warning'
              ? 'text-[var(--status-warning)]'
              : t.level === 'error'
                ? 'text-[var(--status-danger)]'
                : 'text-[var(--accent)]'

        return (
          <div
            key={t.id}
            className="pointer-events-auto flex items-start gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-3 text-xs animate-fade-in-up"
            style={{ boxShadow: 'var(--shadow-md)' }}
          >
            <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${accentClass}`} />
            <div className="min-w-0 flex-1">
              {t.title && (
                <div className="font-semibold text-[var(--text-primary)]">
                  {t.title}
                </div>
              )}
              <div className="leading-relaxed text-[var(--text-secondary)]">
                {t.message}
              </div>
            </div>
            <button
              type="button"
              onClick={() => dismissToast(t.id)}
              aria-label="关闭通知"
              className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )
      })}
    </div>
  )
}
