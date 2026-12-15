import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  Check,
  ChevronLeft,
  Download,
  Eye,
  EyeOff,
  HelpCircle,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Wifi,
  X
} from 'lucide-react'
import type {
  ModelProvider,
  ProviderApiFormat,
  ProviderModelConfig
} from '@/types/models'
import { useAppStore, type ModelProviderInput } from '@/stores/app-store'
import { formatTokens } from '@/utils/format'
import { CustomSelect, type SelectOption } from '@/components/common/CustomSelect'

const API_FORMAT_OPTIONS: Array<SelectOption<ProviderApiFormat>> = [
  { value: 'openai-completions', label: 'OpenAI Chat Completions' },
  { value: 'openai-responses', label: 'OpenAI Responses' },
  { value: 'anthropic-messages', label: 'Anthropic Messages' },
  { value: 'google-generative-ai', label: 'Google Generative AI' }
]

const API_FORMAT_LABELS: Record<ProviderApiFormat, string> = {
  'openai-completions': 'OpenAI Chat Completions',
  'openai-responses': 'OpenAI Responses',
  'anthropic-messages': 'Anthropic Messages',
  'google-generative-ai': 'Google Generative AI'
}

const SAMPLE_MODELS_BY_FORMAT: Record<ProviderApiFormat, ProviderModelConfig[]> = {
  'openai-completions': [
    {
      id: 'deepseek-chat',
      name: 'DeepSeek Chat',
      reasoning: false,
      contextWindow: 128000,
      inputModalities: ['text']
    },
    {
      id: 'deepseek-reasoner',
      name: 'DeepSeek Reasoner',
      reasoning: true,
      contextWindow: 128000,
      inputModalities: ['text']
    }
  ],
  'openai-responses': [
    {
      id: 'gpt-4.1',
      name: 'GPT-4.1',
      reasoning: false,
      contextWindow: 1000000,
      inputModalities: ['text', 'image']
    },
    {
      id: 'o3',
      name: 'o3',
      reasoning: true,
      contextWindow: 200000,
      inputModalities: ['text', 'image']
    }
  ],
  'anthropic-messages': [
    {
      id: 'claude-sonnet-4-20250514',
      name: 'Claude Sonnet 4',
      reasoning: true,
      contextWindow: 200000,
      inputModalities: ['text', 'image']
    },
    {
      id: 'claude-opus-4-20250514',
      name: 'Claude Opus 4',
      reasoning: true,
      contextWindow: 200000,
      inputModalities: ['text', 'image']
    }
  ],
  'google-generative-ai': [
    {
      id: 'gemini-2.5-pro',
      name: 'Gemini 2.5 Pro',
      reasoning: true,
      contextWindow: 1000000,
      inputModalities: ['text', 'image']
    },
    {
      id: 'gemini-2.5-flash',
      name: 'Gemini 2.5 Flash',
      reasoning: true,
      contextWindow: 1000000,
      inputModalities: ['text', 'image']
    }
  ]
}

interface ProviderFormState {
  name: string
  note: string
  apiFormat: ProviderApiFormat
  apiKey: string
  baseUrl: string
  models: ProviderModelConfig[]
}

type ConnectivityCheckState =
  | { status: 'checking' }
  | { status: 'ok'; latencyMs: number }
  | { status: 'error'; reason: string }

const EMPTY_FORM: ProviderFormState = {
  name: '',
  note: '',
  apiFormat: 'openai-completions',
  apiKey: '',
  baseUrl: '',
  models: []
}

function getProviderInitial(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) return 'P'
  return trimmed.slice(0, 1).toUpperCase()
}

interface ModelProvidersPanelProps {
  onEditingChange?: (editing: boolean) => void
}

export function ModelProvidersPanel({ onEditingChange }: ModelProvidersPanelProps) {
  const {
    providers,
    addProvider,
    updateProvider,
    deleteProvider,
    pushToast
  } = useAppStore()

  // View state: list | add | edit
  const [view, setView] = useState<'list' | 'form'>('list')
  const [editingId, setEditingId] = useState<string | null>(null)

  // List view states
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [openMenuId, setOpenMenuId] = useState<string | null>(null)
  const [showIsolationTip, setShowIsolationTip] = useState(false)
  const [checkStates, setCheckStates] = useState<
    Record<string, ConnectivityCheckState>
  >({})

  // Form states
  const [form, setForm] = useState<ProviderFormState>(EMPTY_FORM)
  const [showApiKey, setShowApiKey] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [fetchingModels, setFetchingModels] = useState(false)

  // Inline "add model" sub-form
  const [addingModel, setAddingModel] = useState(false)
  const [newModelId, setNewModelId] = useState('')
  const [newModelName, setNewModelName] = useState('')
  const [newModelCtx, setNewModelCtx] = useState('128000')
  const [newModelReasoning, setNewModelReasoning] = useState(false)
  const [newModelImage, setNewModelImage] = useState(true)

  const menuContainerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    onEditingChange?.(view === 'form')
  }, [view, onEditingChange])

  // Close row dropdown menu when clicking outside
  useEffect(() => {
    if (!openMenuId) return
    const onPointerDown = (e: MouseEvent) => {
      if (
        menuContainerRef.current &&
        !menuContainerRef.current.contains(e.target as Node)
      ) {
        setOpenMenuId(null)
      }
    }
    window.addEventListener('mousedown', onPointerDown)
    return () => window.removeEventListener('mousedown', onPointerDown)
  }, [openMenuId])

  // Allow Escape to return from form view to list view before closing modal
  useEffect(() => {
    if (view !== 'form') return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation()
        if (addingModel) {
          setAddingModel(false)
        } else {
          setView('list')
          setEditingId(null)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [view, addingModel])

  const filteredProviders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return providers
    return providers.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.baseUrl.toLowerCase().includes(q) ||
        (p.note?.toLowerCase().includes(q) ?? false) ||
        p.models.some(
          (m) =>
            m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)
        )
    )
  }, [providers, searchQuery])

  const openAddForm = () => {
    setEditingId(null)
    setForm(EMPTY_FORM)
    setShowApiKey(false)
    setFormError(null)
    setAddingModel(false)
    setOpenMenuId(null)
    setConfirmDeleteId(null)
    setView('form')
  }

  const openEditForm = (provider: ModelProvider) => {
    setEditingId(provider.id)
    setForm({
      name: provider.name,
      note: provider.note ?? '',
      apiFormat: provider.apiFormat,
      apiKey: provider.apiKey,
      baseUrl: provider.baseUrl,
      models: provider.models.map((m) => ({ ...m }))
    })
    setShowApiKey(false)
    setFormError(null)
    setAddingModel(false)
    setOpenMenuId(null)
    setConfirmDeleteId(null)
    setView('form')
  }

  const backToList = () => {
    setView('list')
    setEditingId(null)
    setAddingModel(false)
    setFormError(null)
  }

  const handleSaveProvider = () => {
    const name = form.name.trim()
    const baseUrl = form.baseUrl.trim()
    if (!name) {
      setFormError('请填写供应商名称')
      return
    }
    if (!baseUrl) {
      setFormError('请填写 Base URL')
      return
    }
    const payload: ModelProviderInput = {
      name,
      note: form.note.trim() || undefined,
      apiFormat: form.apiFormat,
      apiKey: form.apiKey,
      baseUrl,
      models: form.models
    }
    if (editingId) {
      updateProvider(editingId, payload)
    } else {
      addProvider(payload)
    }
    backToList()
  }

  const handleFetchModelsMock = () => {
    if (fetchingModels) return
    setFetchingModels(true)
    window.setTimeout(() => {
      const samples = SAMPLE_MODELS_BY_FORMAT[form.apiFormat] ?? []
      let addedCount = 0
      setForm((prev) => {
        const existingIds = new Set(prev.models.map((m) => m.id))
        const toAdd = samples.filter((s) => !existingIds.has(s.id))
        addedCount = toAdd.length
        return {
          ...prev,
          models: [...prev.models, ...toAdd]
        }
      })
      setFetchingModels(false)
      if (addedCount > 0) {
        pushToast(`已获取 ${addedCount} 个示例模型（预览模式）`, 'success')
      } else {
        pushToast('当前接口格式的示例模型已全部在列表中', 'info')
      }
    }, 320)
  }

  const handleConfirmAddModel = () => {
    const id = newModelId.trim()
    if (!id) return
    if (form.models.some((m) => m.id === id)) {
      pushToast(`模型「${id}」已存在`, 'warning')
      return
    }
    const parsedCtx = Number.parseInt(newModelCtx.trim(), 10)
    const entry: ProviderModelConfig = {
      id,
      name: newModelName.trim() || id,
      reasoning: newModelReasoning,
      contextWindow: Number.isFinite(parsedCtx) && parsedCtx > 0 ? parsedCtx : 128000,
      inputModalities: newModelImage ? ['text', 'image'] : ['text']
    }
    setForm((prev) => ({
      ...prev,
      models: [...prev.models, entry]
    }))
    setNewModelId('')
    setNewModelName('')
    setNewModelCtx('128000')
    setNewModelReasoning(false)
    setNewModelImage(true)
    setAddingModel(false)
  }

  const handleRemoveModel = (modelId: string) => {
    setForm((prev) => ({
      ...prev,
      models: prev.models.filter((m) => m.id !== modelId)
    }))
  }

  const handleCheckConnectivity = (provider: ModelProvider) => {
    if (checkStates[provider.id]?.status === 'checking') return
    setOpenMenuId(null)
    setCheckStates((prev) => ({
      ...prev,
      [provider.id]: { status: 'checking' }
    }))

    window.setTimeout(() => {
      let validUrl = false
      try {
        const parsed = new URL(provider.baseUrl.trim())
        validUrl = parsed.protocol === 'http:' || parsed.protocol === 'https:'
      } catch {
        validUrl = false
      }

      if (!validUrl) {
        const reason = 'Base URL 格式无效'
        setCheckStates((prev) => ({
          ...prev,
          [provider.id]: { status: 'error', reason }
        }))
        pushToast(`「${provider.name}」连通性检测失败：${reason}`, 'error')
        return
      }

      const latencyMs = 82 + Math.floor(Math.random() * 115)
      setCheckStates((prev) => ({
        ...prev,
        [provider.id]: { status: 'ok', latencyMs }
      }))
      pushToast(
        `「${provider.name}」连通性正常（${latencyMs}ms · 预览模拟${provider.apiKey ? '' : '，尚未填写 API Key'}）`,
        'success'
      )
    }, 450)
  }

  // ============================================================================
  // View B: Add / Edit Provider Form
  // ============================================================================
  if (view === 'form') {
    const isEdit = Boolean(editingId)
    return (
      <div className="flex h-full min-h-0 flex-col">
        {/* Sub-view Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={backToList}
              aria-label="返回供应商列表"
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <div className="flex items-baseline gap-2">
              <span className="text-sm font-semibold text-[var(--text-primary)]">
                {isEdit ? '编辑供应商' : '添加供应商'}
              </span>
              <span className="text-xs text-[var(--text-muted)]">Pi</span>
            </div>
          </div>

          <span className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
            ./models
          </span>
        </div>

        {/* Scrollable Form Fields */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {formError && (
            <div className="flex items-center justify-between rounded-lg border border-[var(--border-strong)] bg-[var(--status-danger-soft)] px-3 py-2 text-xs text-[var(--text-primary)]">
              <span>{formError}</span>
              <button
                type="button"
                onClick={() => setFormError(null)}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Row 1: 名称 * & 备注 */}
          <div className="grid grid-cols-2 gap-3.5">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-[var(--text-primary)]">
                名称 <span className="text-red-500">*</span>
              </label>
              <div className="flex items-center gap-2">
                <div
                  aria-hidden="true"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs font-semibold text-[var(--text-primary)]"
                >
                  {getProviderInitial(form.name)}
                </div>
                <input
                  type="text"
                  value={form.name}
                  onChange={(e) => {
                    setForm((prev) => ({ ...prev, name: e.target.value }))
                    if (formError) setFormError(null)
                  }}
                  placeholder="例如: Claude 官方"
                  autoFocus
                  className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-[var(--text-primary)]">
                备注
              </label>
              <input
                type="text"
                value={form.note}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, note: e.target.value }))
                }
                placeholder="例如: 公司专用账号"
                className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
              />
            </div>
          </div>

          {/* Row 2: 接口格式 (Display-only selector with 4 options) */}
          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-primary)]">
              接口格式
            </label>
            <CustomSelect
              ariaLabel="接口格式"
              value={form.apiFormat}
              options={API_FORMAT_OPTIONS}
              onChange={(apiFormat) =>
                setForm((prev) => ({ ...prev, apiFormat }))
              }
              className="h-9 w-full px-3 text-xs font-normal"
            />
          </div>

          {/* Row 3: API Key */}
          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-primary)]">
              API Key
            </label>
            <div className="relative flex items-center">
              <input
                type={showApiKey ? 'text' : 'password'}
                value={form.apiKey}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, apiKey: e.target.value }))
                }
                placeholder="只需要填这里，下方配置会自动填充"
                autoComplete="off"
                className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] pl-3 pr-9 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowApiKey((v) => !v)}
                aria-label={showApiKey ? '隐藏 API Key' : '显示 API Key'}
                className="absolute right-2 rounded-md p-1 text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
              >
                {showApiKey ? (
                  <EyeOff className="h-3.5 w-3.5" />
                ) : (
                  <Eye className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          </div>

          {/* Row 4: Base URL * */}
          <div>
            <label className="mb-1.5 block text-xs font-medium text-[var(--text-primary)]">
              Base URL <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              value={form.baseUrl}
              onChange={(e) => {
                setForm((prev) => ({ ...prev, baseUrl: e.target.value }))
                if (formError) setFormError(null)
              }}
              placeholder="https://api.example.com/v1"
              className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 font-mono text-xs text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
            />
          </div>

          {/* Row 5: 模型配置 */}
          <div className="border-t border-[var(--border-subtle)] pt-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className="h-3.5 w-0.5 rounded-full bg-[var(--text-muted)]"
                />
                <span className="text-xs font-semibold text-[var(--text-primary)]">
                  模型配置
                </span>
                {form.models.length > 0 && (
                  <span className="font-mono text-[11px] text-[var(--text-muted)]">
                    · {form.models.length}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleFetchModelsMock}
                  disabled={fetchingModels}
                  className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-60"
                >
                  {fetchingModels ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Download className="h-3 w-3" />
                  )}
                  <span>获取模型列表</span>
                </button>
                <button
                  type="button"
                  onClick={() => setAddingModel((v) => !v)}
                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]"
                >
                  <Plus className="h-3 w-3" />
                  <span>添加模型</span>
                </button>
              </div>
            </div>

            {/* Inline Add Model Form */}
            {addingModel && (
              <div className="mt-3 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-3 space-y-2.5 animate-fade-in-up">
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
                      模型 ID <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="text"
                      value={newModelId}
                      onChange={(e) => setNewModelId(e.target.value)}
                      placeholder="例如: deepseek-chat"
                      autoFocus
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          handleConfirmAddModel()
                        }
                      }}
                      className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-xs text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-[var(--text-secondary)]">
                      显示名称（可选）
                    </label>
                    <input
                      type="text"
                      value={newModelName}
                      onChange={(e) => setNewModelName(e.target.value)}
                      placeholder="默认与模型 ID 一致"
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          handleConfirmAddModel()
                        }
                      }}
                      className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <div className="flex flex-wrap items-center gap-3 text-[11.5px] text-[var(--text-secondary)]">
                    <label className="inline-flex items-center gap-1.5">
                      <span>上下文</span>
                      <input
                        type="number"
                        min={1024}
                        step={1000}
                        value={newModelCtx}
                        onChange={(e) => setNewModelCtx(e.target.value)}
                        className="h-7 w-24 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono text-[11px] text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
                      />
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 select-none">
                      <input
                        type="checkbox"
                        checked={newModelReasoning}
                        onChange={(e) => setNewModelReasoning(e.target.checked)}
                        className="accent-[var(--accent)]"
                      />
                      <span>推理能力</span>
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 select-none">
                      <input
                        type="checkbox"
                        checked={newModelImage}
                        onChange={(e) => setNewModelImage(e.target.checked)}
                        className="accent-[var(--accent)]"
                      />
                      <span>图像输入</span>
                    </label>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setAddingModel(false)}
                      className="h-7 rounded-lg px-2.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={!newModelId.trim()}
                      onClick={handleConfirmAddModel}
                      className="h-7 rounded-lg bg-[var(--accent)] px-3 text-xs font-medium text-[var(--accent-foreground)] transition-opacity hover:opacity-90 disabled:opacity-40"
                    >
                      确认添加
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Configured Models List */}
            {form.models.length === 0 ? (
              <div className="mt-3 py-3 text-xs text-[var(--text-muted)]">
                暂无模型配置
              </div>
            ) : (
              <div className="mt-3 divide-y divide-[var(--border-subtle)] overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                {form.models.map((m) => (
                  <div
                    key={m.id}
                    className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-medium text-[var(--text-primary)]">
                          {m.name || m.id}
                        </span>
                        {m.reasoning && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent)]">
                            <Sparkles className="h-2.5 w-2.5" />
                            推理
                          </span>
                        )}
                        {m.inputModalities?.includes('image') && (
                          <span className="rounded bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                            图像
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex items-center gap-2 font-mono text-[10.5px] text-[var(--text-muted)]">
                        <span className="truncate">{m.id}</span>
                        {m.contextWindow && (
                          <span>· {formatTokens(m.contextWindow)}</span>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleRemoveModel(m.id)}
                      aria-label={`移除模型 ${m.name || m.id}`}
                      className="rounded-md p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Sticky Footer Actions */}
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-5 py-3">
          <button
            type="button"
            onClick={backToList}
            className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleSaveProvider}
            className="h-8 rounded-lg bg-[var(--accent)] px-4 text-xs font-medium text-[var(--accent-foreground)] transition-opacity hover:opacity-90"
          >
            {isEdit ? '保存更改' : '保存供应商'}
          </button>
        </div>
      </div>
    )
  }

  // ============================================================================
  // View A: Providers List
  // ============================================================================
  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Top Action Bar */}
      <div className="flex shrink-0 items-center justify-between gap-3 px-5 pt-4 pb-3">
        <div className="relative flex items-center gap-1.5">
          <span className="text-xs font-medium text-[var(--text-secondary)]">
            已添加 · {providers.length}
          </span>
          <button
            type="button"
            onClick={() => setShowIsolationTip((v) => !v)}
            onBlur={() => setShowIsolationTip(false)}
            aria-label="配置隔离说明"
            title="独立存放于本项目 models/ 目录，与本机官方 Pi CLI 配置完全隔离"
            className="inline-flex h-4 w-4 items-center justify-center rounded-full text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
          >
            <HelpCircle className="h-3.5 w-3.5" />
          </button>
          {showIsolationTip && (
            <div
              className="absolute left-0 top-6 z-20 w-64 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-2.5 text-[11px] leading-relaxed text-[var(--text-secondary)] animate-fade-in-up"
              style={{ boxShadow: 'var(--shadow-md)' }}
            >
              模型供应商配置完全隔离保存在本项目 <code className="font-mono text-[var(--text-primary)]">models/</code> 目录中，与官网安装的 Pi CLI（<code className="font-mono">~/.pi</code>）互不冲突。
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          {searchOpen ? (
            <div className="relative flex items-center">
              <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索供应商或模型..."
                autoFocus
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation()
                    setSearchQuery('')
                    setSearchOpen(false)
                  }
                }}
                className="h-8 w-44 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] pl-8 pr-7 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('')
                  setSearchOpen(false)
                }}
                aria-label="关闭搜索"
                className="absolute right-2 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              aria-label="搜索供应商"
              title="搜索供应商"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-transparent text-[var(--text-secondary)] transition-colors hover:border-[var(--border-subtle)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
            >
              <Search className="h-3.5 w-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={openAddForm}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 text-xs font-medium text-[var(--accent-foreground)] transition-opacity hover:opacity-90"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>添加供应商</span>
          </button>
        </div>
      </div>

      {/* Provider Cards List */}
      <div className="flex-1 overflow-y-auto px-5 pb-5">
        {filteredProviders.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 px-6 py-12 text-center">
            <div className="text-xs font-medium text-[var(--text-primary)]">
              {providers.length === 0 ? '暂无模型供应商' : '未找到匹配的供应商'}
            </div>
            <p className="mt-1 text-[11.5px] text-[var(--text-secondary)]">
              {providers.length === 0
                ? '点击右上角「添加供应商」，配置你的 API Base URL 与模型列表。'
                : '尝试更换关键词或清空搜索条件。'}
            </p>
            {providers.length === 0 && (
              <button
                type="button"
                onClick={openAddForm}
                className="mt-3.5 inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 text-xs font-medium text-[var(--accent-foreground)] transition-opacity hover:opacity-90"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>添加供应商</span>
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-2.5">
            {filteredProviders.map((provider) => {
              const isConfirming = confirmDeleteId === provider.id
              const isMenuOpen = openMenuId === provider.id

              return (
                <div
                  key={provider.id}
                  className="group relative flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/60 px-4 py-3 transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface)]"
                >
                  {/* Left: Icon + Name + Base URL */}
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-sm font-semibold text-[var(--text-primary)]">
                      {getProviderInitial(provider.name)}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                          {provider.name}
                        </span>
                        <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                          {API_FORMAT_LABELS[provider.apiFormat]}
                        </span>
                        <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                          {provider.models.length} 模型
                        </span>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11.5px] text-[var(--text-secondary)]">
                        {provider.baseUrl}
                      </div>
                    </div>
                  </div>

                  {/* Right: Actions (Connectivity Check / More Menu) */}
                  {isConfirming ? (
                    <div className="flex shrink-0 items-center gap-1.5 animate-fade-in-up">
                      <span className="text-[11px] text-[var(--text-secondary)]">
                        确认删除？
                      </span>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="h-7 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          deleteProvider(provider.id)
                          setConfirmDeleteId(null)
                        }}
                        className="h-7 rounded-md bg-[var(--accent)] px-2.5 text-[11px] font-medium text-[var(--accent-foreground)] hover:opacity-90"
                      >
                        删除
                      </button>
                    </div>
                  ) : (
                    (() => {
                      const checkState = checkStates[provider.id]
                      const isChecking = checkState?.status === 'checking'
                      const isOk = checkState?.status === 'ok'
                      const isErr = checkState?.status === 'error'
                      const checkTitle = isChecking
                        ? '正在检测连通性...'
                        : isOk
                          ? `连通性正常（${checkState.latencyMs}ms），点击重新检测`
                          : isErr
                            ? `检测失败：${checkState.reason}，点击重试`
                            : '检测连通性'

                      return (
                        <div
                          ref={isMenuOpen ? menuContainerRef : undefined}
                          className="relative flex shrink-0 items-center gap-1"
                        >
                          {isOk && (
                            <span className="mr-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                              {checkState.latencyMs}ms
                            </span>
                          )}
                          {isErr && (
                            <span className="mr-0.5 text-[10.5px] text-[var(--text-secondary)]">
                              不可达
                            </span>
                          )}

                          <button
                            type="button"
                            disabled={isChecking}
                            onClick={() => handleCheckConnectivity(provider)}
                            aria-label={`检测连通性 ${provider.name}`}
                            title={checkTitle}
                            className={`inline-flex h-7 w-7 items-center justify-center rounded-lg transition-colors hover:bg-[var(--bg-canvas)] disabled:opacity-60 ${
                              isOk || isErr
                                ? 'text-[var(--text-primary)]'
                                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            {isChecking ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : isOk ? (
                              <Check className="h-3.5 w-3.5" />
                            ) : isErr ? (
                              <AlertCircle className="h-3.5 w-3.5" />
                            ) : (
                              <Wifi className="h-3.5 w-3.5" />
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              setOpenMenuId(isMenuOpen ? null : provider.id)
                            }
                            aria-label={`更多操作 ${provider.name}`}
                            title="更多操作"
                            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
                          >
                            <MoreHorizontal className="h-3.5 w-3.5" />
                          </button>

                          {isMenuOpen && (
                            <div
                              className="absolute right-0 top-8 z-30 w-36 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1 animate-fade-in-up"
                              style={{ boxShadow: 'var(--shadow-lg)' }}
                            >
                              <button
                                type="button"
                                onClick={() => openEditForm(provider)}
                                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-surface)]"
                              >
                                <Pencil className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                                <span>编辑供应商</span>
                              </button>
                              <div className="my-1 border-t border-[var(--border-subtle)]" />
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenMenuId(null)
                                  setConfirmDeleteId(provider.id)
                                }}
                                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-surface)]"
                              >
                                <Trash2 className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                                <span>删除供应商</span>
                              </button>
                            </div>
                          )}
                        </div>
                      )
                    })()
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
