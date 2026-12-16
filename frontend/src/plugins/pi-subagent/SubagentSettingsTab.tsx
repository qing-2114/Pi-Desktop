import { useEffect, useState } from 'react'
import { Bot, Pencil, Plus, Trash2, Wrench } from 'lucide-react'
import type { SubagentRoleConfig, SubagentScope } from '@shared/pi-subagent-types'
import type { RendererPluginContext } from '@/types/plugin'
import { CustomSelect, type SelectOption } from '@/components/common/CustomSelect'
import { useSubagentStore } from './subagent-store'
import { getRoleBadgeClass } from './SubagentTopRightWidget'

const SCOPE_OPTIONS: Array<SelectOption<SubagentScope>> = [
  { value: 'both', label: '内置 + 用户 + 项目 (.pi/agents)' },
  { value: 'user', label: '仅内置 + 用户目录' },
  { value: 'project', label: '仅内置 + 项目目录' }
]

const CONCURRENCY_OPTIONS: Array<SelectOption<string>> = [
  { value: '1', label: '1 个并发' },
  { value: '2', label: '2 个并发' },
  { value: '4', label: '4 个并发（推荐）' },
  { value: '6', label: '6 个并发' },
  { value: '8', label: '8 个并发' }
]

const ALL_BUILTIN_TOOLS = ['read', 'grep', 'find', 'ls', 'bash', 'edit', 'write']

export function SubagentSettingsTab({ ctx }: { ctx: RendererPluginContext }) {
  const {
    config,
    agents,
    loaded,
    fetchSnapshot,
    updateConfig,
    upsertCustomAgent,
    deleteCustomAgent
  } = useSubagentStore()

  const [editing, setEditing] = useState(false)
  const [nameDraft, setNameDraft] = useState('')
  const [descDraft, setDescDraft] = useState('')
  const [toolsDraft, setToolsDraft] = useState<string[]>([])
  const [modelDraft, setModelDraft] = useState('')
  const [promptDraft, setPromptDraft] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    void fetchSnapshot(ctx.activeWorkspacePath ?? undefined)
  }, [fetchSnapshot, ctx.activeWorkspacePath])

  const startCreate = () => {
    setNameDraft('')
    setDescDraft('')
    setToolsDraft(['read', 'grep', 'find', 'ls'])
    setModelDraft('')
    setPromptDraft('')
    setEditing(true)
  }

  const startEdit = (role: SubagentRoleConfig) => {
    setNameDraft(role.name)
    setDescDraft(role.description)
    setToolsDraft(role.tools ?? [])
    setModelDraft(role.model ?? '')
    setPromptDraft(role.systemPrompt ?? '')
    setEditing(true)
  }

  const toggleTool = (tool: string) => {
    setToolsDraft((prev) =>
      prev.includes(tool) ? prev.filter((t) => t !== tool) : [...prev, tool]
    )
  }

  const handleSaveRole = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!nameDraft.trim() || !descDraft.trim() || saving) return
    setSaving(true)
    try {
      const ok = await upsertCustomAgent(
        {
          name: nameDraft.trim(),
          description: descDraft.trim(),
          tools: toolsDraft.length > 0 ? toolsDraft : undefined,
          model: modelDraft.trim() || undefined,
          systemPrompt: promptDraft.trim()
        },
        ctx.activeWorkspacePath ?? undefined
      )
      if (ok) setEditing(false)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-4">
      {/* Execution Config Card */}
      <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
        <div className="flex items-center gap-2">
          <Bot className="h-4 w-4 text-[var(--accent)]" />
          <span className="text-xs font-semibold text-[var(--text-primary)]">
            Subagent 调度策略
          </span>
        </div>

        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-[var(--text-primary)]">
              最大并行并发数
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              并行模式下同时运行的子 Agent 数量上限
            </div>
          </div>
          <CustomSelect
            ariaLabel="最大并行并发数"
            value={String(config.maxConcurrency)}
            options={CONCURRENCY_OPTIONS}
            onChange={(val) =>
              void updateConfig(
                { maxConcurrency: Number(val) },
                ctx.activeWorkspacePath ?? undefined
              )
            }
            className="min-w-[148px]"
          />
        </div>

        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-[var(--text-primary)]">
              角色发现范围
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              兼容 Pi 官方 .md Agent 定义（~/.pi/agent/agents 与项目 .pi/agents）
            </div>
          </div>
          <CustomSelect
            ariaLabel="角色发现范围"
            value={config.agentScope}
            options={SCOPE_OPTIONS}
            onChange={(scope) =>
              void updateConfig({ agentScope: scope }, ctx.activeWorkspacePath ?? undefined)
            }
            className="min-w-[200px]"
          />
        </div>
      </div>

      {/* Role Catalog */}
      <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-xs font-semibold text-[var(--text-primary)]">
              预设 Subagent 角色模板 ({agents.length})
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              主 Agent 既可直接使用下方预设模板，也可按任务需求随时动态创建任意专职子 Agent（自定义名称、提示词与工具权限）
            </div>
          </div>
          <button
            type="button"
            onClick={startCreate}
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 text-xs font-medium text-[var(--accent-foreground)] transition-opacity hover:opacity-90"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新增角色</span>
          </button>
        </div>

        {editing && (
          <form
            onSubmit={(e) => void handleSaveRole(e)}
            className="space-y-2.5 rounded-xl border border-[var(--accent-border)] bg-[var(--bg-surface)]/65 p-3"
          >
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                  角色标识 (name)
                </label>
                <input
                  type="text"
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  placeholder="例如：tester / auditor"
                  required
                  className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                  指定模型（留空继承主会话）
                </label>
                <input
                  type="text"
                  value={modelDraft}
                  onChange={(e) => setModelDraft(e.target.value)}
                  placeholder="可选，例如 deepseek-chat"
                  className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                角色职责描述（供主 Agent 决策分配依据）
              </label>
              <input
                type="text"
                value={descDraft}
                onChange={(e) => setDescDraft(e.target.value)}
                placeholder="描述此角色擅长的任务类型..."
                required
                className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                允许工具（不选表示继承全部默认工具）
              </label>
              <div className="flex flex-wrap gap-1.5">
                {ALL_BUILTIN_TOOLS.map((tool) => {
                  const selected = toolsDraft.includes(tool)
                  return (
                    <button
                      key={tool}
                      type="button"
                      onClick={() => toggleTool(tool)}
                      className={`rounded-md border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                        selected
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {tool}
                    </button>
                  )
                })}
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                System Prompt
              </label>
              <textarea
                rows={4}
                value={promptDraft}
                onChange={(e) => setPromptDraft(e.target.value)}
                placeholder="定义该子 Agent 的工作策略、限制与输出格式..."
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="h-7 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs text-[var(--text-secondary)]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={saving}
                className="h-7 rounded-lg bg-[var(--accent)] px-3 text-xs font-medium text-[var(--accent-foreground)] disabled:opacity-50"
              >
                {saving ? '保存中…' : '保存角色'}
              </button>
            </div>
          </form>
        )}

        <div className="space-y-2">
          {!loaded && agents.length === 0 ? (
            <div className="py-4 text-center text-xs text-[var(--text-muted)]">
              加载角色列表中…
            </div>
          ) : (
            agents.map((role) => (
              <div
                key={role.name}
                className="flex items-start justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 p-3"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`inline-flex items-center rounded border px-1.5 py-0.2 font-mono text-[11px] font-semibold ${getRoleBadgeClass(role.name)}`}
                    >
                      {role.name}
                    </span>
                    <span className="rounded bg-[var(--bg-canvas)] px-1.5 py-0.2 text-[10px] text-[var(--text-muted)]">
                      {role.source === 'builtin'
                        ? '内置'
                        : role.source === 'custom'
                          ? '自定义'
                          : role.source === 'project'
                            ? '项目 .pi/agents'
                            : '用户目录'}
                    </span>
                    {role.model && (
                      <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                        model: {role.model}
                      </span>
                    )}
                  </div>
                  <p className="text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                    {role.description}
                  </p>
                  <div className="flex items-center gap-1 text-[10.5px] text-[var(--text-muted)]">
                    <Wrench className="h-3 w-3" />
                    <span className="font-mono">
                      {role.tools?.length ? role.tools.join(', ') : '全部默认工具'}
                    </span>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => startEdit(role)}
                    title={role.source === 'custom' ? '编辑角色' : '基于此角色自定义覆盖'}
                    className="rounded-md p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  {role.source === 'custom' && (
                    <button
                      type="button"
                      onClick={() =>
                        void deleteCustomAgent(
                          role.name,
                          ctx.activeWorkspacePath ?? undefined
                        )
                      }
                      title="删除自定义角色"
                      className="rounded-md p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--status-danger-soft)] hover:text-[var(--status-danger)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
