import { useEffect, useState } from 'react'
import { Pin, X } from 'lucide-react'
import type {
  MemoryScope,
  ObservationRecord,
  ObservationType
} from '@shared/pi-memory-types'
import { usePiMemoryStore } from '../pi-memory-store'

export const OBSERVATION_TYPE_META: Record<
  ObservationType,
  { label: string; badgeClass: string }
> = {
  decision: {
    label: '决策',
    badgeClass: 'border-sky-500/30 bg-sky-500/12 text-sky-500'
  },
  bugfix: {
    label: '修复',
    badgeClass: 'border-rose-500/30 bg-rose-500/12 text-rose-500'
  },
  feature: {
    label: '功能',
    badgeClass: 'border-emerald-500/30 bg-emerald-500/12 text-emerald-500'
  },
  refactor: {
    label: '重构',
    badgeClass: 'border-violet-500/30 bg-violet-500/12 text-violet-500'
  },
  discovery: {
    label: '发现',
    badgeClass: 'border-amber-500/30 bg-amber-500/12 text-amber-500'
  },
  convention: {
    label: '规范',
    badgeClass: 'border-indigo-500/30 bg-indigo-500/12 text-indigo-500'
  },
  preference: {
    label: '偏好',
    badgeClass: 'border-teal-500/30 bg-teal-500/12 text-teal-500'
  }
}

const ALL_TYPES: ObservationType[] = [
  'convention',
  'decision',
  'bugfix',
  'feature',
  'refactor',
  'discovery',
  'preference'
]

interface Props {
  open: boolean
  editing: ObservationRecord | null
  defaultScope: MemoryScope
  onClose: () => void
}

export function ObservationEditorModal({
  open,
  editing,
  defaultScope,
  onClose
}: Props) {
  const createObservation = usePiMemoryStore((s) => s.createObservation)
  const updateObservation = usePiMemoryStore((s) => s.updateObservation)

  const [title, setTitle] = useState('')
  const [subtitle, setSubtitle] = useState('')
  const [type, setType] = useState<ObservationType>('convention')
  const [scope, setScope] = useState<MemoryScope>(defaultScope)
  const [importance, setImportance] = useState<1 | 2 | 3 | 4 | 5>(4)
  const [pinned, setPinned] = useState(true)
  const [factsText, setFactsText] = useState('')
  const [narrative, setNarrative] = useState('')
  const [conceptsText, setConceptsText] = useState('')
  const [filesText, setFilesText] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    if (editing) {
      setTitle(editing.title)
      setSubtitle(editing.subtitle)
      setType(editing.type)
      setScope(editing.scope)
      setImportance(editing.importance)
      setPinned(editing.pinned)
      setFactsText(editing.facts.join('\n'))
      setNarrative(editing.narrative)
      setConceptsText(editing.concepts.join(', '))
      setFilesText(editing.filesModified.join(', '))
    } else {
      setTitle('')
      setSubtitle('')
      setType(defaultScope === 'global' ? 'preference' : 'convention')
      setScope(defaultScope)
      setImportance(4)
      setPinned(true)
      setFactsText('')
      setNarrative('')
      setConceptsText('')
      setFilesText('')
    }
  }, [open, editing, defaultScope])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open) return null

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!title.trim() || saving) return
    setSaving(true)
    try {
      const facts = factsText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)
      const concepts = conceptsText
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean)
      const filesModified = filesText
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean)

      if (editing) {
        const res = await updateObservation({
          id: editing.id,
          title: title.trim(),
          subtitle: subtitle.trim(),
          type,
          scope,
          importance,
          pinned,
          facts,
          narrative: narrative.trim(),
          concepts,
          filesModified
        })
        if (res) onClose()
      } else {
        const res = await createObservation({
          title: title.trim(),
          subtitle: subtitle.trim(),
          type,
          scope,
          importance,
          pinned,
          facts,
          narrative: narrative.trim(),
          concepts,
          filesModified
        })
        if (res) onClose()
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={editing ? '编辑工程记忆' : '新增工程记忆'}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="flex max-h-[86vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] animate-fade-in-up"
        style={{ boxShadow: 'var(--shadow-lg)' }}
      >
        <div className="flex h-11 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-4">
          <h3 className="text-xs font-semibold text-[var(--text-primary)]">
            {editing ? `编辑记忆 #${editing.id}` : '新增工程记忆'}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4 text-xs">
          {/* Scope & Pin */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
              <button
                type="button"
                onClick={() => setScope('project')}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  scope === 'project'
                    ? 'bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                当前工作区
              </button>
              <button
                type="button"
                onClick={() => setScope('global')}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  scope === 'global'
                    ? 'bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                全局偏好
              </button>
            </div>

            <button
              type="button"
              onClick={() => setPinned((p) => !p)}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                pinned
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]'
              }`}
            >
              <Pin className="h-3 w-3" />
              <span>{pinned ? '已置顶（启动注入）' : '未置顶'}</span>
            </button>
          </div>

          {/* Type chips */}
          <div>
            <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
              记忆类型
            </label>
            <div className="flex flex-wrap gap-1.5">
              {ALL_TYPES.map((t) => {
                const selected = type === t
                return (
                  <button
                    key={t}
                    type="button"
                    onClick={() => {
                      setType(t)
                      if (t === 'preference' && !editing) setScope('global')
                    }}
                    className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                      selected
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {OBSERVATION_TYPE_META[t].label}
                  </button>
                )
              })}
            </div>
          </div>

          {/* Title */}
          <div>
            <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
              标题（≤ 60 字）
            </label>
            <input
              type="text"
              required
              maxLength={80}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：统一使用 pnpm 管理依赖，禁止混用 npm/yarn"
              className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          {/* Subtitle + Importance */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                一句话摘要（可选）
              </label>
              <input
                type="text"
                maxLength={180}
                value={subtitle}
                onChange={(e) => setSubtitle(e.target.value)}
                placeholder="补充上下文或适用条件..."
                className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                重要度 ({importance}/5)
              </label>
              <div className="flex h-8 items-center gap-1">
                {([1, 2, 3, 4, 5] as const).map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => setImportance(lvl)}
                    className={`h-7 flex-1 rounded-md border text-[11px] font-mono font-medium transition-colors ${
                      importance === lvl
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {lvl}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Facts */}
          <div>
            <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
              核心事实要点（每行一条）
            </label>
            <textarea
              rows={3}
              value={factsText}
              onChange={(e) => setFactsText(e.target.value)}
              placeholder={'例如：\n仓库根目录使用 pnpm-workspace.yaml\n构建命令为 pnpm build 与 pnpm typecheck'}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-xs leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          {/* Narrative */}
          <div>
            <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
              详细背景与原因（可选）
            </label>
            <textarea
              rows={3}
              value={narrative}
              onChange={(e) => setNarrative(e.target.value)}
              placeholder="记录背景、权衡过程或根因说明..."
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-xs leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          {/* Files & Concepts */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                关联文件（逗号分隔）
              </label>
              <input
                type="text"
                value={filesText}
                onChange={(e) => setFilesText(e.target.value)}
                placeholder="plugin-host.ts, session-hub.ts"
                className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-[11px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                关键词标签（逗号分隔）
              </label>
              <input
                type="text"
                value={conceptsText}
                onChange={(e) => setConceptsText(e.target.value)}
                placeholder="sqlite, fts5, 隔离"
                className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-4 py-2.5">
          <button
            type="button"
            onClick={onClose}
            className="h-7 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={saving || !title.trim()}
            className="h-7 rounded-lg bg-[var(--accent)] px-3 text-xs font-medium text-[var(--accent-foreground)] transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {saving ? '保存中…' : editing ? '保存修改' : '写入记忆'}
          </button>
        </div>
      </form>
    </div>
  )
}
