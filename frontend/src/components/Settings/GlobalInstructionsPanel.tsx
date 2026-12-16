import { useCallback, useEffect, useState } from 'react'
import { Loader2, RotateCcw, Save, Trash2 } from 'lucide-react'
import { getDesktopAPI } from '@/services/desktop-client'
import { useAppStore } from '@/stores/app-store'

const MOCK_STORAGE_KEY = 'pi-desktop-global-agents-md-v1'

export function GlobalInstructionsPanel() {
  const pushToast = useAppStore((s) => s.pushToast)

  const [filePath, setFilePath] = useState('AGENTS.md')
  const [savedContent, setSavedContent] = useState('')
  const [draft, setDraft] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  const isDirty = draft !== savedContent

  const loadInstructions = useCallback(async () => {
    setLoading(true)
    const api = getDesktopAPI()
    if (api) {
      try {
        const data = await api.instructions.get()
        setFilePath(data.path || 'AGENTS.md')
        setSavedContent(data.content)
        setDraft(data.content)
      } catch (err) {
        pushToast(
          `读取 AGENTS.md 失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
      } finally {
        setLoading(false)
      }
      return
    }

    try {
      const stored = localStorage.getItem(MOCK_STORAGE_KEY) ?? ''
      setFilePath('D:\\WorkSpace\\Pi-App\\AGENTS.md')
      setSavedContent(stored)
      setDraft(stored)
    } finally {
      setLoading(false)
    }
  }, [pushToast])

  useEffect(() => {
    void loadInstructions()
  }, [loadInstructions])

  const handleSave = useCallback(async () => {
    if (saving) return
    setSaving(true)
    const api = getDesktopAPI()
    if (api) {
      try {
        const updated = await api.instructions.save(draft)
        setFilePath(updated.path || filePath)
        setSavedContent(updated.content)
        setDraft(updated.content)
        pushToast('已保存全局个性化指令 (AGENTS.md)', 'success')
      } catch (err) {
        pushToast(
          `保存 AGENTS.md 失败：${err instanceof Error ? err.message : String(err)}`,
          'error'
        )
      } finally {
        setSaving(false)
      }
      return
    }

    try {
      localStorage.setItem(MOCK_STORAGE_KEY, draft)
      setSavedContent(draft)
      pushToast('已保存全局个性化指令 (预览模式)', 'success')
    } finally {
      setSaving(false)
    }
  }, [draft, filePath, pushToast, saving])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (isDirty && !saving) {
          void handleSave()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleSave, isDirty, saving])

  const charCount = draft.length
  const lineCount = draft ? draft.split(/\r?\n/).length : 0

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Header */}
      <div className="shrink-0 border-b border-[var(--border-subtle)] px-5 py-3.5">
        <p className="text-xs text-[var(--text-secondary)]">
          维护全局{' '}
          <code className="rounded bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-primary)]">
            AGENTS.md
          </code>
          ，保存后自动注入所有会话的系统提示词。
        </p>
        <div
          title={filePath}
          className="mt-1 truncate font-mono text-[11px] text-[var(--text-muted)]"
        >
          {filePath}
        </div>
      </div>

      {/* Editor Area */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {loading ? (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>正在读取 AGENTS.md...</span>
          </div>
        ) : (
          <div className="flex h-full flex-col p-4">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="# 全局个性化指令&#10;&#10;在这里输入 Markdown 格式的指令内容（例如回复语言、代码规范、工作偏好等）..."
              spellCheck={false}
              className="h-full w-full resize-none rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 font-mono text-[12.5px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
        )}
      </div>

      {/* Footer Action Bar */}
      <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/45 px-5 py-3">
        <div className="flex items-center gap-2.5 text-[11.5px] text-[var(--text-secondary)]">
          <span className="inline-flex items-center gap-1.5">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isDirty
                  ? 'bg-[var(--status-warning)]'
                  : 'bg-[var(--status-success)]'
              }`}
            />
            <span>{isDirty ? '有未保存的更改' : '已保存'}</span>
          </span>
          <span className="text-[var(--text-muted)]">·</span>
          <span className="tabular-nums text-[var(--text-muted)]">
            {lineCount} 行 · {charCount} 字
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={saving || !draft}
            onClick={() => setDraft('')}
            title="清空内容（点击保存后生效）"
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--status-danger)]/40 hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)] disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>清空</span>
          </button>

          {isDirty && (
            <button
              type="button"
              disabled={saving}
              onClick={() => setDraft(savedContent)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] disabled:opacity-40"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>撤销</span>
            </button>
          )}

          <button
            type="button"
            disabled={saving || !isDirty}
            onClick={() => void handleSave()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-foreground)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-40"
          >
            {saving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            <span>{saving ? '保存中...' : '保存'}</span>
          </button>
        </div>
      </div>
    </div>
  )
}
