import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, Check, Code2, HelpCircle, X } from 'lucide-react'
import type { UIResponse } from '@/types/models'
import { useAppStore } from '@/stores/app-store'
import { useSubagentStore } from '@/plugins/pi-subagent/subagent-store'

export function ExtensionUIModal() {
  const activeSessionId = useAppStore((s) => s.activeSessionId)
  const mainSession = useAppStore((s) => s.sessions[s.activeSessionId])
  const rawRespondExtensionUI = useAppStore((s) => s.respondExtensionUI)
  const viewedSubagentId = useSubagentStore(
    (s) => s.viewingSubagentByParent[activeSessionId] ?? null
  )
  const subagentSession = useSubagentStore((s) =>
    viewedSubagentId ? s.sessionsById[viewedSubagentId] : undefined
  )
  const clearSubagentUI = useSubagentStore((s) => s.clearPendingUIRequest)
  const respondExtensionUI = useCallback(
    (requestId: string, response: UIResponse) => {
      clearSubagentUI(requestId)
      rawRespondExtensionUI(requestId, response)
    },
    [clearSubagentUI, rawRespondExtensionUI]
  )
  const request = subagentSession?.pendingUIRequest ?? mainSession?.pendingUIRequest

  const [selectedVal, setSelectedVal] = useState('')
  const [inputVal, setInputVal] = useState('')
  const [editorVal, setEditorVal] = useState('')

  useEffect(() => {
    if (!request) return
    const { payload } = request
    if (payload.kind === 'select') {
      setSelectedVal(payload.defaultValue ?? payload.options[0]?.value ?? '')
    } else if (payload.kind === 'input') {
      setInputVal(payload.defaultValue ?? '')
    } else if (payload.kind === 'editor') {
      setEditorVal(payload.initialText ?? '')
    }
  }, [request])

  useEffect(() => {
    if (!request) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        respondExtensionUI(request.requestId, { cancelled: true })
      } else if (
        e.key === 'Enter' &&
        (request.payload.kind === 'confirm' ||
          request.payload.kind === 'select' ||
          (request.payload.kind === 'editor' && (e.ctrlKey || e.metaKey)))
      ) {
        e.preventDefault()
        if (request.payload.kind === 'confirm') {
          respondExtensionUI(request.requestId, { cancelled: false, value: true })
        } else if (request.payload.kind === 'select') {
          respondExtensionUI(request.requestId, {
            cancelled: false,
            value: selectedVal
          })
        } else if (request.payload.kind === 'editor') {
          respondExtensionUI(request.requestId, {
            cancelled: false,
            value: editorVal
          })
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [request, respondExtensionUI, selectedVal, editorVal])

  if (!request) return null

  const { payload } = request

  const handleCancel = () => {
    respondExtensionUI(request.requestId, { cancelled: true })
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ext-ui-modal-title"
    >
      <div
        className={`w-full overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] animate-fade-in-up ${
          payload.kind === 'editor' ? 'max-w-2xl' : 'max-w-md'
        }`}
        style={{ boxShadow: 'var(--shadow-lg)' }}
      >
        {/* Modal Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
          <div className="flex items-start gap-3">
            <div
              className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                payload.kind === 'confirm' && payload.destructive
                  ? 'bg-[var(--status-danger-soft)] text-[var(--status-danger)]'
                  : 'bg-[var(--accent-soft)] text-[var(--accent)]'
              }`}
            >
              {payload.kind === 'confirm' && payload.destructive ? (
                <AlertTriangle className="h-4 w-4" />
              ) : payload.kind === 'editor' ? (
                <Code2 className="h-4 w-4" />
              ) : (
                <HelpCircle className="h-4 w-4" />
              )}
            </div>
            <div>
              <h2
                id="ext-ui-modal-title"
                className="text-sm font-semibold text-[var(--text-primary)]"
              >
                {payload.title}
              </h2>
              {request.source && (
                <div className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                  Extension · {request.source}
                </div>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={handleCancel}
            aria-label="关闭弹窗"
            className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="px-5 py-4">
          {payload.message && (
            <p className="mb-3.5 text-xs leading-relaxed text-[var(--text-secondary)]">
              {payload.message}
            </p>
          )}

          {payload.kind === 'select' && (
            <div className="max-h-[55vh] space-y-2 overflow-y-auto pr-0.5">
              {payload.options.map((opt) => {
                const active = selectedVal === opt.value
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setSelectedVal(opt.value)}
                    className={`flex w-full items-start justify-between gap-3 rounded-xl border p-3 text-left transition-colors ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <div>
                      <div className="text-xs font-semibold text-[var(--text-primary)]">
                        {opt.label}
                      </div>
                      {opt.description && (
                        <div className="mt-0.5 text-[11.5px] text-[var(--text-secondary)]">
                          {opt.description}
                        </div>
                      )}
                    </div>
                    <div
                      className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-foreground)]'
                          : 'border-[var(--border-strong)]'
                      }`}
                    >
                      {active && <Check className="h-2.5 w-2.5" />}
                    </div>
                  </button>
                )
              })}
            </div>
          )}

          {payload.kind === 'input' && (
            <form
              id="ext-input-form"
              onSubmit={(e) => {
                e.preventDefault()
                respondExtensionUI(request.requestId, {
                  cancelled: false,
                  value: inputVal
                })
              }}
            >
              <input
                type={payload.password ? 'password' : 'text'}
                value={inputVal}
                onChange={(e) => setInputVal(e.target.value)}
                placeholder={payload.placeholder}
                autoFocus
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
            </form>
          )}

          {payload.kind === 'editor' && (
            <div className="space-y-2">
              {payload.language && (
                <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                  <span className="font-mono uppercase">{payload.language}</span>
                  <span>Ctrl+Enter 快速保存</span>
                </div>
              )}
              <textarea
                rows={10}
                value={editorVal}
                onChange={(e) => setEditorVal(e.target.value)}
                autoFocus
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--code-bg)] p-3.5 font-mono text-xs leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 px-5 py-3">
          <span className="text-[11px] text-[var(--text-muted)]">Esc 取消</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCancel}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface)]"
            >
              {payload.kind === 'confirm' && payload.cancelLabel
                ? payload.cancelLabel
                : '取消'}
            </button>

            {payload.kind === 'confirm' && (
              <button
                type="button"
                onClick={() =>
                  respondExtensionUI(request.requestId, {
                    cancelled: false,
                    value: true
                  })
                }
                className={`rounded-lg px-3.5 py-1.5 text-xs font-medium text-[var(--accent-foreground)] transition-opacity hover:opacity-85 ${
                  payload.destructive
                    ? 'bg-[var(--status-danger)]'
                    : 'bg-[var(--accent)]'
                }`}
              >
                {payload.confirmLabel ?? '确认'}
              </button>
            )}

            {payload.kind === 'select' && (
              <button
                type="button"
                onClick={() =>
                  respondExtensionUI(request.requestId, {
                    cancelled: false,
                    value: selectedVal
                  })
                }
                className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-foreground)] transition-colors hover:bg-[var(--accent-hover)]"
              >
                确认选择
              </button>
            )}

            {payload.kind === 'input' && (
              <button
                type="submit"
                form="ext-input-form"
                className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-foreground)] transition-colors hover:bg-[var(--accent-hover)]"
              >
                提交
              </button>
            )}

            {payload.kind === 'editor' && (
              <button
                type="button"
                onClick={() =>
                  respondExtensionUI(request.requestId, {
                    cancelled: false,
                    value: editorVal
                  })
                }
                className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-foreground)] transition-colors hover:bg-[var(--accent-hover)]"
              >
                保存提交
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
