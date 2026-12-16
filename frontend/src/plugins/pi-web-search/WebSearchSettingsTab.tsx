import { useEffect, useRef, useState, type DragEvent } from 'react'
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Eye,
  EyeOff,
  Globe,
  GripVertical,
  Loader2,
  Pencil,
  Plus,
  Search,
  Trash2,
  Wifi,
  X
} from 'lucide-react'
import {
  DEFAULT_PI_WEB_SEARCH_CONFIG,
  WEB_SEARCH_PROVIDER_PRESETS,
  type PiWebSearchConfig,
  type WebSearchProviderConfig,
  type WebSearchProviderInput,
  type WebSearchProviderType,
  type WebSearchTestResult
} from '@shared/pi-web-search-types'
import type { RendererPluginContext } from '@/types/plugin'
import { CustomSelect, type SelectOption } from '@/components/common/CustomSelect'

const PROVIDER_TYPE_OPTIONS: Array<SelectOption<WebSearchProviderType>> = (
  Object.keys(WEB_SEARCH_PROVIDER_PRESETS) as WebSearchProviderType[]
).map((type) => ({
  value: type,
  label: WEB_SEARCH_PROVIDER_PRESETS[type].label
}))

const MAX_RESULTS_OPTIONS: Array<SelectOption<string>> = [
  { value: '3', label: '3 条' },
  { value: '5', label: '5 条（推荐）' },
  { value: '8', label: '8 条' },
  { value: '10', label: '10 条' },
  { value: '15', label: '15 条' }
]

const TIMEOUT_OPTIONS: Array<SelectOption<string>> = [
  { value: '10', label: '10 秒' },
  { value: '20', label: '20 秒（推荐）' },
  { value: '30', label: '30 秒' },
  { value: '45', label: '45 秒' }
]

const CUSTOM_METHOD_OPTIONS: Array<SelectOption<'POST' | 'GET'>> = [
  { value: 'POST', label: 'POST (JSON Body)' },
  { value: 'GET', label: 'GET (Query String)' }
]

interface ProviderDraft {
  name: string
  type: WebSearchProviderType
  enabled: boolean
  baseUrl: string
  apiKey: string
  customMethod: 'GET' | 'POST'
  note: string
}

function makeDraftForType(type: WebSearchProviderType): ProviderDraft {
  const preset = WEB_SEARCH_PROVIDER_PRESETS[type]
  return {
    name: preset.defaultName,
    type,
    enabled: true,
    baseUrl: preset.defaultBaseUrl,
    apiKey: '',
    customMethod: 'POST',
    note: ''
  }
}

export function WebSearchSettingsTab({ ctx }: { ctx: RendererPluginContext }) {
  const ctxRef = useRef(ctx)
  ctxRef.current = ctx

  const [config, setConfig] = useState<PiWebSearchConfig>(DEFAULT_PI_WEB_SEARCH_CONFIG)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  // Add / Edit form state
  const [formOpen, setFormOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState<ProviderDraft>(() => makeDraftForType('deepseek'))
  const [showApiKey, setShowApiKey] = useState(false)
  const [draftTesting, setDraftTesting] = useState(false)
  const [draftTestResult, setDraftTestResult] = useState<WebSearchTestResult | null>(null)

  // List actions state
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [testingMap, setTestingMap] = useState<Record<string, boolean>>({})
  const [testResultMap, setTestResultMap] = useState<Record<string, WebSearchTestResult>>({})

  // Drag & Drop state
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dropIndex, setDropIndex] = useState<number | null>(null)

  useEffect(() => {
    let active = true
    const load = async () => {
      const invoke = ctxRef.current.invoke
      if (!invoke) {
        setLoading(false)
        return
      }
      try {
        const loaded = await invoke<PiWebSearchConfig>('getConfig')
        if (active && loaded) {
          setConfig(loaded)
        }
      } catch (err) {
        if (active) {
          ctxRef.current.notify(
            err instanceof Error ? err.message : '加载联网搜索配置失败',
            'error'
          )
        }
      } finally {
        if (active) setLoading(false)
      }
    }
    void load()
    return () => {
      active = false
    }
  }, [])

  const openAddForm = (presetType: WebSearchProviderType = 'deepseek') => {
    setEditingId(null)
    setDraft(makeDraftForType(presetType))
    setShowApiKey(false)
    setDraftTestResult(null)
    setConfirmDeleteId(null)
    setFormOpen(true)
  }

  const openEditForm = (provider: WebSearchProviderConfig) => {
    setEditingId(provider.id)
    setDraft({
      name: provider.name,
      type: provider.type,
      enabled: provider.enabled,
      baseUrl: provider.baseUrl,
      apiKey: provider.apiKey,
      customMethod: provider.customMethod ?? 'POST',
      note: provider.note ?? ''
    })
    setShowApiKey(false)
    setDraftTestResult(null)
    setConfirmDeleteId(null)
    setFormOpen(true)
  }

  const closeForm = () => {
    setFormOpen(false)
    setEditingId(null)
    setDraftTestResult(null)
  }

  const handleDraftTypeChange = (nextType: WebSearchProviderType) => {
    const prevPreset = WEB_SEARCH_PROVIDER_PRESETS[draft.type]
    const nextPreset = WEB_SEARCH_PROVIDER_PRESETS[nextType]
    setDraftTestResult(null)
    setDraft((prev) => ({
      ...prev,
      type: nextType,
      name:
        !prev.name.trim() || prev.name.trim() === prevPreset.defaultName
          ? nextPreset.defaultName
          : prev.name,
      baseUrl:
        !prev.baseUrl.trim() || prev.baseUrl.trim() === prevPreset.defaultBaseUrl
          ? nextPreset.defaultBaseUrl
          : prev.baseUrl
    }))
  }

  const handleSaveProvider = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!ctx.invoke || saving) return
    const preset = WEB_SEARCH_PROVIDER_PRESETS[draft.type]
    if (!draft.baseUrl.trim()) {
      ctx.notify('请填写搜索接口 URL', 'warning')
      return
    }
    if (preset.requiresKey && !draft.apiKey.trim()) {
      ctx.notify(`请填写 ${preset.label} 的 API Key`, 'warning')
      return
    }

    const input: WebSearchProviderInput = {
      name: draft.name.trim() || preset.defaultName,
      type: draft.type,
      enabled: draft.enabled,
      baseUrl: draft.baseUrl.trim(),
      apiKey: draft.apiKey.trim(),
      customMethod: draft.customMethod,
      note: draft.note.trim() || undefined
    }

    setSaving(true)
    try {
      const next = editingId
        ? await ctx.invoke<PiWebSearchConfig>('updateProvider', {
            providerId: editingId,
            input
          })
        : await ctx.invoke<PiWebSearchConfig>('addProvider', input)
      setConfig(next)
      closeForm()
      ctx.notify(editingId ? '搜索源已更新' : '已添加搜索源', 'success')
    } catch (err) {
      ctx.notify(
        err instanceof Error ? err.message : '保存搜索源失败',
        'error'
      )
    } finally {
      setSaving(false)
    }
  }

  const handleTestDraft = async () => {
    if (!ctx.invoke || draftTesting) return
    setDraftTesting(true)
    setDraftTestResult(null)
    try {
      const res = await ctx.invoke<WebSearchTestResult>('testProvider', {
        draft: {
          name: draft.name.trim(),
          type: draft.type,
          baseUrl: draft.baseUrl.trim(),
          apiKey: draft.apiKey.trim(),
          customMethod: draft.customMethod
        }
      })
      setDraftTestResult(res)
    } catch (err) {
      setDraftTestResult({
        ok: false,
        latencyMs: 0,
        resultCount: 0,
        message: err instanceof Error ? err.message : '测试失败'
      })
    } finally {
      setDraftTesting(false)
    }
  }

  const handleTestExisting = async (providerId: string) => {
    if (!ctx.invoke || testingMap[providerId]) return
    setTestingMap((prev) => ({ ...prev, [providerId]: true }))
    try {
      const res = await ctx.invoke<WebSearchTestResult>('testProvider', {
        providerId
      })
      setTestResultMap((prev) => ({ ...prev, [providerId]: res }))
    } catch (err) {
      setTestResultMap((prev) => ({
        ...prev,
        [providerId]: {
          ok: false,
          latencyMs: 0,
          resultCount: 0,
          message: err instanceof Error ? err.message : '测试失败'
        }
      }))
    } finally {
      setTestingMap((prev) => ({ ...prev, [providerId]: false }))
    }
  }

  const handleToggleProvider = async (providerId: string, enabled: boolean) => {
    if (!ctx.invoke) return
    setConfig((prev) => ({
      ...prev,
      providers: prev.providers.map((p) =>
        p.id === providerId ? { ...p, enabled } : p
      )
    }))
    try {
      const next = await ctx.invoke<PiWebSearchConfig>('toggleProvider', {
        providerId,
        enabled
      })
      setConfig(next)
    } catch (err) {
      ctx.notify(
        err instanceof Error ? err.message : '切换搜索源状态失败',
        'error'
      )
    }
  }

  const handleDeleteProvider = async (providerId: string) => {
    if (!ctx.invoke) return
    try {
      const next = await ctx.invoke<PiWebSearchConfig>('deleteProvider', {
        providerId
      })
      setConfig(next)
      setConfirmDeleteId(null)
      ctx.notify('已删除搜索源', 'info')
    } catch (err) {
      ctx.notify(
        err instanceof Error ? err.message : '删除搜索源失败',
        'error'
      )
    }
  }

  const commitReorder = async (nextProviders: WebSearchProviderConfig[]) => {
    setConfig((prev) => ({ ...prev, providers: nextProviders }))
    if (!ctx.invoke) return
    try {
      const saved = await ctx.invoke<PiWebSearchConfig>('reorderProviders', {
        providerIds: nextProviders.map((p) => p.id)
      })
      setConfig(saved)
    } catch (err) {
      ctx.notify(
        err instanceof Error ? err.message : '保存排序失败',
        'error'
      )
    }
  }

  const moveProvider = (index: number, delta: -1 | 1) => {
    const target = index + delta
    if (target < 0 || target >= config.providers.length) return
    const next = [...config.providers]
    const [moved] = next.splice(index, 1)
    next.splice(target, 0, moved)
    void commitReorder(next)
  }

  const handleDragStart = (e: DragEvent<HTMLDivElement>, providerId: string) => {
    setDraggingId(providerId)
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', providerId)
  }

  const handleDragOverItem = (e: DragEvent<HTMLDivElement>, index: number) => {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    const rect = e.currentTarget.getBoundingClientRect()
    const isAfterMid = e.clientY > rect.top + rect.height / 2
    const nextDropIndex = isAfterMid ? index + 1 : index
    if (nextDropIndex !== dropIndex) {
      setDropIndex(nextDropIndex)
    }
  }

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    const sourceId = draggingId || e.dataTransfer.getData('text/plain')
    const targetDropIndex = dropIndex
    setDraggingId(null)
    setDropIndex(null)

    if (!sourceId || targetDropIndex === null) return
    const fromIndex = config.providers.findIndex((p) => p.id === sourceId)
    if (fromIndex === -1) return

    let insertAt = targetDropIndex
    if (fromIndex < insertAt) {
      insertAt -= 1
    }
    if (insertAt === fromIndex) return

    const next = [...config.providers]
    const [moved] = next.splice(fromIndex, 1)
    next.splice(insertAt, 0, moved)
    void commitReorder(next)
  }

  const handleDragEnd = () => {
    setDraggingId(null)
    setDropIndex(null)
  }

  const handleUpdateGlobal = async (
    patch: Partial<Pick<PiWebSearchConfig, 'defaultMaxResults' | 'timeoutSeconds' | 'autoFallback'>>
  ) => {
    setConfig((prev) => ({ ...prev, ...patch }))
    if (!ctx.invoke) return
    try {
      const saved = await ctx.invoke<PiWebSearchConfig>('updateConfig', patch)
      setConfig(saved)
    } catch (err) {
      ctx.notify(
        err instanceof Error ? err.message : '更新搜索策略失败',
        'error'
      )
    }
  }

  if (loading) {
    return (
      <div className="flex h-40 items-center justify-center text-xs text-[var(--text-secondary)]">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        正在加载联网搜索配置…
      </div>
    )
  }

  const draggedIdx = draggingId
    ? config.providers.findIndex((p) => p.id === draggingId)
    : -1

  return (
    <div className="space-y-4">
      {/* Header Banner */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 p-3.5 text-xs">
        <div className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
          <Globe className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span>已向 Pi 暴露工具：</span>
          <code className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--accent)]">
            web_search
          </code>
        </div>
        <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
          可添加多个搜索 API 并通过<strong>拖动排序</strong>设定优先级（越靠上优先级越高）；调用失败或额度耗尽时自动降级到下一顺位。停用本插件后，此设置页与工具会自动隐藏。
        </p>
      </div>

      {/* Add / Edit Provider Form */}
      {formOpen && (
        <form
          onSubmit={(e) => void handleSaveProvider(e)}
          className="space-y-3 rounded-xl border border-[var(--accent-border)] bg-[var(--bg-canvas)] p-4 animate-fade-in-up"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--text-primary)]">
              {editingId ? '编辑搜索 API' : '新增搜索 API'}
            </span>
            <button
              type="button"
              onClick={closeForm}
              aria-label="关闭表单"
              className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-[var(--text-secondary)]">
                搜索源类型
              </label>
              <CustomSelect
                ariaLabel="搜索源类型"
                value={draft.type}
                options={PROVIDER_TYPE_OPTIONS}
                onChange={handleDraftTypeChange}
                className="w-full"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-[var(--text-secondary)]">
                显示名称
              </label>
              <input
                type="text"
                value={draft.name}
                onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
                placeholder={WEB_SEARCH_PROVIDER_PRESETS[draft.type].defaultName}
                className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 px-2.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
          </div>

          <p className="text-[11px] text-[var(--text-muted)]">
            {WEB_SEARCH_PROVIDER_PRESETS[draft.type].description}
          </p>

          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-[var(--text-secondary)]">
              API URL
            </label>
            <input
              type="text"
              value={draft.baseUrl}
              onChange={(e) => {
                setDraftTestResult(null)
                setDraft((prev) => ({ ...prev, baseUrl: e.target.value }))
              }}
              placeholder={WEB_SEARCH_PROVIDER_PRESETS[draft.type].urlPlaceholder}
              required
              className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 px-2.5 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-[var(--text-secondary)]">
                API Key{WEB_SEARCH_PROVIDER_PRESETS[draft.type].requiresKey ? '' : '（可选）'}
              </label>
              <div className="relative">
                <input
                  type={showApiKey ? 'text' : 'password'}
                  value={draft.apiKey}
                  onChange={(e) => {
                    setDraftTestResult(null)
                    setDraft((prev) => ({ ...prev, apiKey: e.target.value }))
                  }}
                  placeholder={WEB_SEARCH_PROVIDER_PRESETS[draft.type].keyPlaceholder}
                  required={WEB_SEARCH_PROVIDER_PRESETS[draft.type].requiresKey}
                  className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 pl-2.5 pr-8 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowApiKey((v) => !v)}
                  aria-label={showApiKey ? '隐藏 API Key' : '显示 API Key'}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  {showApiKey ? (
                    <EyeOff className="h-3.5 w-3.5" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            </div>

            {draft.type === 'custom' ? (
              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-[var(--text-secondary)]">
                  请求方式
                </label>
                <CustomSelect
                  ariaLabel="自定义搜索请求方式"
                  value={draft.customMethod}
                  options={CUSTOM_METHOD_OPTIONS}
                  onChange={(customMethod) =>
                    setDraft((prev) => ({ ...prev, customMethod }))
                  }
                  className="w-full"
                />
              </div>
            ) : (
              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-[var(--text-secondary)]">
                  备注（可选）
                </label>
                <input
                  type="text"
                  value={draft.note}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, note: e.target.value }))
                  }
                  placeholder="例如：主账号 / 免费额度备用"
                  className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
            )}
          </div>

          {draftTestResult && (
            <div
              className={`flex items-start gap-2 rounded-lg border px-2.5 py-2 text-[11px] ${
                draftTestResult.ok
                  ? 'border-[var(--status-success)]/35 bg-[var(--status-success)]/10 text-[var(--status-success)]'
                  : 'border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] text-[var(--status-danger)]'
              }`}
            >
              {draftTestResult.ok ? (
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              ) : (
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              )}
              <div className="min-w-0 flex-1 break-words">
                {draftTestResult.message}
                {draftTestResult.latencyMs > 0 && (
                  <span className="ml-1.5 font-mono opacity-80">
                    ({draftTestResult.latencyMs}ms)
                  </span>
                )}
              </div>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            <button
              type="button"
              disabled={draftTesting}
              onClick={() => void handleTestDraft()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
            >
              {draftTesting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Wifi className="h-3.5 w-3.5" />
              )}
              <span>测试搜索</span>
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={closeForm}
                className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 text-xs font-medium text-[var(--accent-foreground)] hover:opacity-90 disabled:opacity-60"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{editingId ? '保存修改' : '添加到列表'}</span>
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Draggable Priority List */}
      <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Search className="h-4 w-4 text-[var(--accent)]" />
            <span className="text-xs font-semibold text-[var(--text-primary)]">
              搜索 API 优先级队列
            </span>
            <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
              {config.providers.length}
            </span>
          </div>

          <button
            type="button"
            onClick={() => openAddForm('deepseek')}
            className="inline-flex h-7 items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 text-[11px] font-medium text-[var(--accent-foreground)] transition-opacity hover:opacity-90"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>添加搜索 API</span>
          </button>
        </div>

        {config.providers.length === 0 ? (
          <div className="space-y-3 rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 px-4 py-6 text-center">
            <div className="text-xs font-medium text-[var(--text-primary)]">
              尚未添加任何联网搜索 API
            </div>
            <p className="text-[11px] text-[var(--text-secondary)]">
              点击下方快捷模板添加一个或多个搜索源，添加后可直接拖动调整调用优先级。
            </p>
            <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1">
              {(
                [
                  'deepseek',
                  'zhihu',
                  'keenable',
                  'tinyfish',
                  'tavily',
                  'bocha',
                  'exa',
                  'serper',
                  'brave',
                  'searxng',
                  'custom'
                ] as WebSearchProviderType[]
              ).map((type) => (
                <button
                  key={type}
                  type="button"
                  onClick={() => openAddForm(type)}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
                >
                  <Plus className="h-3 w-3" />
                  <span>{WEB_SEARCH_PROVIDER_PRESETS[type].defaultName}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div
            className="space-y-1.5"
            onDragOver={(e) => e.preventDefault()}
            onDrop={handleDrop}
          >
            <div className="text-[11px] text-[var(--text-muted)]">
              按住左侧手柄上下拖动即可调整优先级（#1 最高优先）
            </div>
            {config.providers.map((provider, idx) => {
              const isDraggingThis = draggingId === provider.id
              const showLineBefore =
                dropIndex === idx &&
                draggedIdx !== -1 &&
                dropIndex !== draggedIdx &&
                dropIndex !== draggedIdx + 1
              const showLineAfter =
                idx === config.providers.length - 1 &&
                dropIndex === config.providers.length &&
                draggedIdx !== -1 &&
                dropIndex !== draggedIdx + 1

              const testRes = testResultMap[provider.id]
              const isTesting = Boolean(testingMap[provider.id])
              const isConfirmDelete = confirmDeleteId === provider.id
              const preset = WEB_SEARCH_PROVIDER_PRESETS[provider.type]

              return (
                <div key={provider.id} className="relative">
                  {showLineBefore && (
                    <div className="pointer-events-none absolute -top-1 left-0 right-0 z-10 h-0.5 rounded-full bg-[var(--accent)]" />
                  )}

                  <div
                    draggable
                    onDragStart={(e) => handleDragStart(e, provider.id)}
                    onDragOver={(e) => handleDragOverItem(e, idx)}
                    onDragEnd={handleDragEnd}
                    className={`group flex items-center gap-2.5 rounded-xl border p-2.5 transition-all ${
                      isDraggingThis
                        ? 'border-[var(--accent)] opacity-45'
                        : provider.enabled
                          ? 'border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 hover:border-[var(--border-strong)]'
                          : 'border-[var(--border-subtle)]/60 bg-[var(--bg-surface)]/25 opacity-65'
                    }`}
                  >
                    {/* Drag Handle */}
                    <div
                      className="flex shrink-0 cursor-grab items-center text-[var(--text-muted)] hover:text-[var(--text-primary)] active:cursor-grabbing"
                      title="拖动调整优先级"
                    >
                      <GripVertical className="h-4 w-4" />
                    </div>

                    {/* Priority Badge */}
                    <span
                      className={`inline-flex h-5 min-w-[26px] shrink-0 items-center justify-center rounded-md px-1.5 font-mono text-[10.5px] font-semibold ${
                        idx === 0 && provider.enabled
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)]'
                          : 'bg-[var(--bg-canvas)] text-[var(--text-muted)] border border-[var(--border-subtle)]'
                      }`}
                      title={`优先级第 ${idx + 1} 位`}
                    >
                      #{idx + 1}
                    </span>

                    {/* Provider Info */}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                          {provider.name}
                        </span>
                        <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.2 font-mono text-[10px] text-[var(--text-secondary)]">
                          {preset.label}
                        </span>
                        {idx === 0 && provider.enabled && (
                          <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.2 text-[10px] font-medium text-[var(--accent)]">
                            主优先
                          </span>
                        )}
                        {provider.note && (
                          <span className="truncate text-[10.5px] text-[var(--text-muted)]">
                            · {provider.note}
                          </span>
                        )}
                      </div>

                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[10.5px] text-[var(--text-muted)]">
                        <span className="max-w-[240px] truncate font-mono">
                          {provider.baseUrl}
                        </span>
                        <span>
                          {provider.apiKey
                            ? `Key: ••••${provider.apiKey.slice(-4)}`
                            : preset.requiresKey
                              ? '未填 Key'
                              : '无需 Key'}
                        </span>
                        {testRes && (
                          <span
                            className={`inline-flex items-center gap-1 ${
                              testRes.ok
                                ? 'text-[var(--status-success)]'
                                : 'text-[var(--status-danger)]'
                            }`}
                            title={testRes.message}
                          >
                            {testRes.ok ? (
                              <>
                                <CheckCircle2 className="h-3 w-3" />
                                {testRes.resultCount} 条 · {testRes.latencyMs}ms
                              </>
                            ) : (
                              <>
                                <AlertCircle className="h-3 w-3" />
                                {testRes.message.slice(0, 42)}
                              </>
                            )}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Controls */}
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => moveProvider(idx, -1)}
                        title="上移优先级"
                        aria-label={`上移 ${provider.name}`}
                        className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)] disabled:opacity-30"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === config.providers.length - 1}
                        onClick={() => moveProvider(idx, 1)}
                        title="下移优先级"
                        aria-label={`下移 ${provider.name}`}
                        className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)] disabled:opacity-30"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={isTesting}
                        onClick={() => void handleTestExisting(provider.id)}
                        title="测试此搜索源"
                        aria-label={`测试 ${provider.name}`}
                        className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)] disabled:opacity-50"
                      >
                        {isTesting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Wifi className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditForm(provider)}
                        title="编辑"
                        aria-label={`编辑 ${provider.name}`}
                        className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>

                      {isConfirmDelete ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="h-6 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-secondary)]"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteProvider(provider.id)}
                            className="h-6 rounded bg-[var(--status-danger)] px-1.5 text-[10px] font-medium text-white"
                          >
                            删除
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(provider.id)}
                          title="删除"
                          aria-label={`删除 ${provider.name}`}
                          className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--status-danger)]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}

                      <label className="relative ml-1 inline-flex cursor-pointer items-center">
                        <input
                          type="checkbox"
                          checked={provider.enabled}
                          onChange={(e) =>
                            void handleToggleProvider(provider.id, e.target.checked)
                          }
                          aria-label={`启用或停用 ${provider.name}`}
                          className="peer sr-only"
                        />
                        <div className="h-4 w-7 rounded-full bg-[var(--border-strong)] transition-colors peer-checked:bg-[var(--accent)] after:absolute after:left-0.5 after:top-0.5 after:h-3 after:w-3 after:rounded-full after:bg-[var(--bg-canvas)] after:transition-transform peer-checked:after:translate-x-3" />
                      </label>
                    </div>
                  </div>

                  {showLineAfter && (
                    <div className="pointer-events-none absolute -bottom-1 left-0 right-0 z-10 h-0.5 rounded-full bg-[var(--accent)]" />
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Strategy Settings */}
      <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
        <div className="text-xs font-semibold text-[var(--text-primary)]">
          调用策略
        </div>

        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-[var(--text-primary)]">
              失败自动降级切换
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              高优先级搜索源报错、超时或额度耗尽时，自动按顺序尝试下一个已启用的搜索源
            </div>
          </div>
          <label className="relative inline-flex shrink-0 cursor-pointer items-center">
            <input
              type="checkbox"
              checked={config.autoFallback}
              onChange={(e) =>
                void handleUpdateGlobal({ autoFallback: e.target.checked })
              }
              aria-label="失败自动降级切换"
              className="peer sr-only"
            />
            <div className="h-5 w-9 rounded-full bg-[var(--border-strong)] transition-colors peer-checked:bg-[var(--accent)] after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-[var(--bg-canvas)] after:transition-transform peer-checked:after:translate-x-4" />
          </label>
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-[var(--text-primary)]">
              默认返回结果数
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              Pi 未显式指定 maxResults 时的默认返回条数
            </div>
          </div>
          <CustomSelect
            ariaLabel="默认返回结果数"
            value={String(config.defaultMaxResults)}
            options={MAX_RESULTS_OPTIONS}
            onChange={(val) =>
              void handleUpdateGlobal({ defaultMaxResults: Number(val) })
            }
            className="min-w-[120px]"
          />
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-[var(--text-primary)]">
              单次搜索超时
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              超时后将立即中止当前搜索源并尝试下一顺位
            </div>
          </div>
          <CustomSelect
            ariaLabel="单次搜索超时"
            value={String(config.timeoutSeconds)}
            options={TIMEOUT_OPTIONS}
            onChange={(val) =>
              void handleUpdateGlobal({ timeoutSeconds: Number(val) })
            }
            className="min-w-[120px]"
          />
        </div>
      </div>
    </div>
  )
}
