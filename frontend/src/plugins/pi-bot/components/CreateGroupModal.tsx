import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, Users, X } from 'lucide-react'
import type { BotGroupMode } from '@shared/pi-bot-types'
import { useAppStore } from '@/stores/app-store'
import { CustomSelect, type SelectOption } from '@/components/common/CustomSelect'
import { usePiBotStore } from '../pi-bot-store'
import { BotAvatar } from './BotAvatar'

const NO_WORKSPACE = '__none__'

export function CreateGroupModal({
  open,
  onClose
}: {
  open: boolean
  onClose: () => void
}) {
  const bots = usePiBotStore((s) => s.snapshot.bots)
  const createGroup = usePiBotStore((s) => s.createGroup)
  const workspaces = useAppStore((s) => s.workspaces)

  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [sop, setSop] = useState('')
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [mode, setMode] = useState<BotGroupMode>('relay')
  const [maxHops, setMaxHops] = useState(5)
  const [forwardToFeishu, setForwardToFeishu] = useState(true)
  const [workspaceId, setWorkspaceId] = useState<string>(NO_WORKSPACE)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setName('')
    setDescription('')
    setSop('')
    setSelectedIds(bots.slice(0, Math.min(3, bots.length)).map((b) => b.id))
    setMode('relay')
    setMaxHops(5)
    setForwardToFeishu(true)
    setWorkspaceId(workspaces[0]?.id ?? NO_WORKSPACE)
  }, [open, bots, workspaces])

  if (!open) return null

  const toggleMember = (botId: string) => {
    setSelectedIds((prev) =>
      prev.includes(botId) ? prev.filter((id) => id !== botId) : [...prev, botId]
    )
  }

  const wsOptions: Array<SelectOption<string>> = [
    { value: NO_WORKSPACE, label: '不指定（跟随各自 Bot）' },
    ...workspaces.map((w) => ({ value: w.id, label: w.name, meta: w.path }))
  ]

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim() || selectedIds.length === 0 || saving) return
    setSaving(true)
    try {
      await createGroup({
        name: name.trim(),
        description: description.trim() || undefined,
        sop: sop.trim() || undefined,
        memberBotIds: selectedIds,
        mode,
        maxHops,
        autoRoute: mode !== 'mention_only',
        forwardToFeishu,
        defaultWorkspaceId: workspaceId === NO_WORKSPACE ? undefined : workspaceId
      })
      onClose()
    } finally {
      setSaving(false)
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !saving) onClose()
      }}
    >
      <div
        className="flex max-h-[86vh] w-full max-w-[520px] flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] animate-fade-in-up"
        style={{ boxShadow: 'var(--shadow-lg)' }}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Users className="h-4.5 w-4.5 text-sky-400" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              拉 Bot 组建群聊
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                群聊名称 *
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：每日研报小组、项目攻坚群"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                群简介 / 协作目标（可选）
              </label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="帮助群路由器判断何时由哪位 Bot 发言"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                群协作规范 / SOP（可选）
              </label>
              <textarea
                rows={3}
                value={sop}
                onChange={(e) => setSop(e.target.value)}
                placeholder="例如：选题助手先出简报写入共享产物 brief 并 @写作助手，写作助手出稿后 @选题助手 审校"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
          </div>

          {/* Bot Selector */}
          <div>
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <span className="font-medium text-[var(--text-secondary)]">
                选择群成员 Bot *
              </span>
              <span className="text-[11px] text-[var(--text-muted)]">
                已选 {selectedIds.length} / {bots.length}
              </span>
            </div>
            <div className="max-h-48 space-y-1.5 overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 p-2">
              {bots.map((bot) => {
                const checked = selectedIds.includes(bot.id)
                return (
                  <button
                    key={bot.id}
                    type="button"
                    onClick={() => toggleMember(bot.id)}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                      checked
                        ? 'bg-[var(--bg-canvas)] ring-1 ring-indigo-400/50'
                        : 'hover:bg-[var(--bg-surface)]'
                    }`}
                  >
                    <BotAvatar spec={bot.avatar} size={30} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-medium text-[var(--text-primary)]">
                          {bot.name}
                        </span>
                        {bot.isChief && (
                          <span className="rounded bg-amber-500/15 px-1 py-0.5 text-[10px] font-medium text-amber-400">
                            主管
                          </span>
                        )}
                      </div>
                      <div className="truncate text-[11px] text-[var(--text-muted)]">
                        {bot.roleSummary}
                      </div>
                    </div>
                    <span
                      className={`flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-md border ${
                        checked
                          ? 'border-indigo-500 bg-indigo-500 text-white'
                          : 'border-[var(--border-strong)]'
                      }`}
                    >
                      {checked && <Check className="h-3 w-3" />}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>

          {/* Group Orchestration Options */}
          <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 p-3">
            <div className="text-xs">
              <div className="mb-1.5 font-medium text-[var(--text-primary)]">
                群聊协作模式
              </div>
              <div className="grid grid-cols-3 gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5">
                {(
                  [
                    { id: 'relay', label: '接力协作' },
                    { id: 'roundtable', label: '全员圆桌' },
                    { id: 'mention_only', label: '仅 @ 触发' }
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setMode(item.id)}
                    className={`rounded-md py-1.5 text-[11px] font-medium transition-colors ${
                      mode === item.id
                        ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xs'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <div className="mt-1 text-[11px] text-[var(--text-muted)]">
                {mode === 'relay'
                  ? '单阶段单负责人：自动选首棒 Bot 先动手，完成后公开 @ 下一位接力'
                  : mode === 'roundtable'
                    ? '所有成员依次发言，无需补充的 Bot 可静默 [PASS] 跳过'
                    : '仅被 @ 或点名的 Bot 发言，最省 Token'}
              </div>
            </div>

            <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-2 text-xs">
              <div>
                <div className="font-medium text-[var(--text-primary)]">
                  Bot 接力轮次熔断上限（maxHops）
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  防止群内 Bot 互相 @ 导致死循环（1~5 轮，默认 5 轮）
                </div>
              </div>
              <input
                type="number"
                min={1}
                max={5}
                value={maxHops}
                onChange={(e) =>
                  setMaxHops(Math.min(5, Math.max(1, Number(e.target.value) || 5)))
                }
                className="w-14 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-center text-xs text-[var(--text-primary)]"
              />
            </div>

            <div className="grid grid-cols-1 gap-2 border-t border-[var(--border-subtle)] pt-2 sm:grid-cols-2">
              <CustomSelect
                value={workspaceId}
                options={wsOptions}
                onChange={setWorkspaceId}
                className="w-full"
              />
              <label className="flex cursor-pointer items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs">
                <span className="text-[var(--text-primary)]">摸鱼转发飞书</span>
                <input
                  type="checkbox"
                  checked={forwardToFeishu}
                  onChange={(e) => setForwardToFeishu(e.target.checked)}
                  className="h-4 w-4 accent-indigo-500"
                />
              </label>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="rounded-lg px-4 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface)]"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving || !name.trim() || selectedIds.length === 0}
              className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-xs font-medium text-[var(--accent-foreground)] transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              {saving ? '创建中…' : '创建群聊'}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  )
}
