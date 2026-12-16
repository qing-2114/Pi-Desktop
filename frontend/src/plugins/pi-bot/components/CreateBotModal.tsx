import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { Bot, Cpu, Layers, X } from 'lucide-react'
import type { ThinkingLevel } from '@/types/models'
import type {
  BotAvatarSpec,
  BotModelRef,
  BotProfile
} from '@shared/pi-bot-types'
import { useAppStore } from '@/stores/app-store'
import { CustomSelect, type SelectOption } from '@/components/common/CustomSelect'
import { createRandomClientAvatar, usePiBotStore } from '../pi-bot-store'
import { AvatarEditor } from './AvatarEditor'

const FOLLOW_APP_DEFAULT = '__app_default__'
const NO_WORKSPACE = '__none__'

const THINKING_OPTIONS: Array<SelectOption<ThinkingLevel>> = [
  { value: 'off', label: 'Off（关闭思考）' },
  { value: 'minimal', label: 'Minimal' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium（推荐）' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'X-High' },
  { value: 'max', label: 'Max' }
]

export function CreateBotModal({
  open,
  editingBot,
  initialPersona,
  onClose
}: {
  open: boolean
  editingBot?: BotProfile | null
  initialPersona?: string
  onClose: () => void
}) {
  const models = useAppStore((s) => s.models)
  const workspaces = useAppStore((s) => s.workspaces)
  const createBot = usePiBotStore((s) => s.createBot)
  const updateBot = usePiBotStore((s) => s.updateBot)
  const uploadBotAvatar = usePiBotStore((s) => s.uploadBotAvatar)

  const [name, setName] = useState('')
  const [roleSummary, setRoleSummary] = useState('')
  const [persona, setPersona] = useState('')
  const [avatar, setAvatar] = useState<BotAvatarSpec>(() => createRandomClientAvatar())
  const [modelValue, setModelValue] = useState<string>(FOLLOW_APP_DEFAULT)
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel>('medium')
  const [allowCrossModelSubtask, setAllowCrossModelSubtask] = useState(true)
  const [maxSubtasksPerTurn, setMaxSubtasksPerTurn] = useState(3)
  const [allowedSubtaskKeys, setAllowedSubtaskKeys] = useState<string[]>([])
  const [workspaceId, setWorkspaceId] = useState<string>(NO_WORKSPACE)
  const [forwardToFeishu, setForwardToFeishu] = useState(true)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    if (editingBot) {
      setName(editingBot.name)
      setRoleSummary(editingBot.roleSummary)
      setPersona(initialPersona ?? '')
      setAvatar(editingBot.avatar)
      setModelValue(
        editingBot.defaultModel
          ? `${editingBot.defaultModel.provider}::${editingBot.defaultModel.modelId}`
          : FOLLOW_APP_DEFAULT
      )
      setThinkingLevel(editingBot.defaultThinkingLevel)
      setAllowCrossModelSubtask(editingBot.allowCrossModelSubtask)
      setMaxSubtasksPerTurn(editingBot.maxSubtasksPerTurn || 3)
      setAllowedSubtaskKeys(
        (editingBot.allowedSubtaskModels ?? []).map(
          (m) => `${m.provider}::${m.modelId}`
        )
      )
      setWorkspaceId(editingBot.defaultWorkspaceId || NO_WORKSPACE)
      setForwardToFeishu(editingBot.forwardToFeishu)
    } else {
      setName('')
      setRoleSummary('')
      setPersona('')
      setAvatar(createRandomClientAvatar())
      setModelValue(FOLLOW_APP_DEFAULT)
      setThinkingLevel('medium')
      setAllowCrossModelSubtask(true)
      setMaxSubtasksPerTurn(3)
      setAllowedSubtaskKeys([])
      setWorkspaceId(workspaces[0]?.id ?? NO_WORKSPACE)
      setForwardToFeishu(true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editingBot?.id])

  const modelOptions = useMemo<Array<SelectOption<string>>>(() => {
    return [
      { value: FOLLOW_APP_DEFAULT, label: '跟随应用默认模型' },
      ...models.map((m) => ({
        value: `${m.providerId ?? m.provider}::${m.id}`,
        label: m.name || m.id,
        meta: m.provider
      }))
    ]
  }, [models])

  const workspaceOptions = useMemo<Array<SelectOption<string>>>(() => {
    return [
      { value: NO_WORKSPACE, label: '不绑定（默认取首个工作区）' },
      ...workspaces.map((w) => ({
        value: w.id,
        label: w.name,
        meta: w.path
      }))
    ]
  }, [workspaces])

  if (!open) return null

  const toggleAllowedModel = (key: string) => {
    setAllowedSubtaskKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    )
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim() || saving) return
    setSaving(true)

    try {
      let defaultModel: BotModelRef | null = null
      if (modelValue !== FOLLOW_APP_DEFAULT) {
        const picked = models.find(
          (m) => `${m.providerId ?? m.provider}::${m.id}` === modelValue
        )
        if (picked) {
          defaultModel = {
            provider: picked.providerId ?? picked.provider,
            modelId: picked.id,
            label: picked.name || picked.id
          }
        }
      }

      const allowedSubtaskModels: BotModelRef[] = []
      for (const key of allowedSubtaskKeys) {
        const picked = models.find(
          (m) => `${m.providerId ?? m.provider}::${m.id}` === key
        )
        if (!picked) continue
        allowedSubtaskModels.push({
          provider: picked.providerId ?? picked.provider,
          modelId: picked.id,
          label: picked.name || picked.id
        })
      }

      const resolvedWorkspaceId =
        workspaceId === NO_WORKSPACE ? '' : workspaceId

      if (editingBot) {
        const updated = await updateBot(editingBot.id, {
          name: name.trim(),
          roleSummary: roleSummary.trim(),
          persona: persona.trim() || undefined,
          avatar: avatar.mode === 'geometric' ? avatar : undefined,
          defaultModel,
          defaultThinkingLevel: thinkingLevel,
          allowCrossModelSubtask,
          allowedSubtaskModels,
          maxSubtasksPerTurn,
          defaultWorkspaceId: resolvedWorkspaceId,
          forwardToFeishu
        })
        if (!updated) return
        if (avatar.mode === 'image' && avatar.imageDataUrl) {
          await uploadBotAvatar(editingBot.id, avatar.imageDataUrl)
        }
      } else {
        const created = await createBot({
          name: name.trim(),
          roleSummary: roleSummary.trim() || `${name.trim()} 专属智能体`,
          persona:
            persona.trim() ||
            `你是「${name.trim()}」，${roleSummary.trim() || '一名专业可靠的 AI 助手'}。请用清晰简洁的中文提供帮助。`,
          avatar: avatar.mode === 'geometric' ? avatar : createRandomClientAvatar(),
          defaultModel,
          defaultThinkingLevel: thinkingLevel,
          allowCrossModelSubtask,
          allowedSubtaskModels,
          maxSubtasksPerTurn,
          defaultWorkspaceId: resolvedWorkspaceId || undefined,
          forwardToFeishu
        })
        if (!created) return
        if (avatar.mode === 'image' && avatar.imageDataUrl) {
          await uploadBotAvatar(created.id, avatar.imageDataUrl)
        }
      }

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
        className="flex max-h-[88vh] w-full max-w-[620px] flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] animate-fade-in-up"
        style={{ boxShadow: 'var(--shadow-lg)' }}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Bot className="h-4.5 w-4.5 text-indigo-400" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              {editingBot ? `编辑 Bot · ${editingBot.name}` : '创建自定义 Bot'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <AvatarEditor value={avatar} onChange={setAvatar} />

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                Bot 名称 *
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：代码评审官、情报研究员"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                一句话职责定位
              </label>
              <input
                type="text"
                value={roleSummary}
                onChange={(e) => setRoleSummary(e.target.value)}
                placeholder="用于列表展示与群聊自动路由参考"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
              专属人设提示词（写入隔离目录 persona.md）
            </label>
            <textarea
              rows={4}
              value={persona}
              onChange={(e) => setPersona(e.target.value)}
              placeholder="定义该 Bot 的角色性格、专业领域、输出格式与行为边界…"
              className="w-full resize-y rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          {/* Model & Thinking */}
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 p-3.5 space-y-3">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
              <Cpu className="h-3.5 w-3.5 text-sky-400" />
              <span>默认模型与思考强度</span>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                  默认模型（日常单聊 / 群聊 / 例程）
                </label>
                <CustomSelect
                  value={modelValue}
                  options={modelOptions}
                  onChange={setModelValue}
                  className="w-full"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                  默认思考强度（Thinking Level）
                </label>
                <CustomSelect
                  value={thinkingLevel}
                  options={THINKING_OPTIONS}
                  onChange={setThinkingLevel}
                  className="w-full"
                />
              </div>
            </div>
          </div>

          {/* Cross-Model Subtask Permissions */}
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                <Layers className="h-3.5 w-3.5 text-violet-400" />
                <span>允许新建子会话调用其他模型</span>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={allowCrossModelSubtask}
                  onChange={(e) => setAllowCrossModelSubtask(e.target.checked)}
                  className="h-4 w-4 accent-indigo-500"
                />
                <span className="text-[var(--text-secondary)]">
                  {allowCrossModelSubtask ? '已开启' : '已关闭'}
                </span>
              </label>
            </div>

            {allowCrossModelSubtask && (
              <div className="space-y-2.5 pt-1">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[11px] text-[var(--text-muted)]">
                    单轮最多拉起子会话数量（防烧 Token，且禁止递归嵌套）
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={8}
                    value={maxSubtasksPerTurn}
                    onChange={(e) =>
                      setMaxSubtasksPerTurn(
                        Math.min(8, Math.max(1, Number(e.target.value) || 3))
                      )
                    }
                    className="w-16 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-center text-xs text-[var(--text-primary)]"
                  />
                </div>

                {models.length > 0 && (
                  <div>
                    <div className="mb-1.5 text-[11px] text-[var(--text-muted)]">
                      可选模型白名单（不勾选表示允许调用 Pi-App 中全部已配置模型）
                    </div>
                    <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
                      {models.map((m) => {
                        const key = `${m.providerId ?? m.provider}::${m.id}`
                        const checked = allowedSubtaskKeys.includes(key)
                        return (
                          <button
                            key={key}
                            type="button"
                            onClick={() => toggleAllowedModel(key)}
                            className={`rounded-full border px-2.5 py-0.5 text-[11px] transition-colors ${
                              checked
                                ? 'border-indigo-400 bg-indigo-500/15 font-medium text-indigo-300'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]'
                            }`}
                          >
                            {m.name || m.id}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Workspace & Feishu Forwarding */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                关联工作区（可选）
              </label>
              <CustomSelect
                value={workspaceId}
                options={workspaceOptions}
                onChange={setWorkspaceId}
                className="w-full"
              />
            </div>

            <div className="flex items-end">
              <label className="flex w-full cursor-pointer items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs">
                <span className="text-[var(--text-primary)]">摸鱼模式自动转发飞书</span>
                <input
                  type="checkbox"
                  checked={forwardToFeishu}
                  onChange={(e) => setForwardToFeishu(e.target.checked)}
                  className="h-4 w-4 accent-indigo-500"
                />
              </label>
            </div>
          </div>

          {/* Footer */}
          <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="rounded-lg px-4 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving || !name.trim()}
              className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-xs font-medium text-[var(--accent-foreground)] transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              {saving ? '保存中…' : editingBot ? '保存更改' : '创建 Bot'}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  )
}
