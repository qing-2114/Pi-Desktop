import { useEffect, useRef, useState, type DragEvent } from 'react'
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileText,
  Globe,
  GripVertical,
  Loader2,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Terminal,
  Trash2,
  Wifi,
  Wrench,
  X
} from 'lucide-react'
import {
  DEFAULT_PI_WEB_SEARCH_CONFIG,
  WEB_SEARCH_PROVIDER_PRESETS,
  type McpDiscoveredTool,
  type PiWebFetchConfig,
  type PiWebSearchConfig,
  type WebSearchCustomConfig,
  type WebSearchDetectedSchema,
  type WebSearchMcpConfig,
  type WebSearchProviderConfig,
  type WebSearchProviderInput,
  type WebSearchProviderTemplate,
  type WebSearchProviderType,
  type WebSearchTestResult
} from '@shared/pi-web-search-types'
import { parseCurlCommand } from '@shared/pi-web-search-curl'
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

const FETCH_MAX_CHARS_OPTIONS: Array<SelectOption<string>> = [
  { value: '8000', label: '8,000 字符（省 Token）' },
  { value: '16000', label: '16,000 字符（推荐）' },
  { value: '32000', label: '32,000 字符（长文档）' },
  { value: '48000', label: '48,000 字符（超长）' }
]

const FETCH_TIMEOUT_OPTIONS: Array<SelectOption<string>> = [
  { value: '15', label: '15 秒' },
  { value: '25', label: '25 秒（推荐）' },
  { value: '40', label: '40 秒' }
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
  // Declarative custom HTTP fields
  customHeadersJson: string
  customQueryParamsJson: string
  customBodyTemplate: string
  resultsPath: string
  titlePath: string
  urlPath: string
  snippetPath: string
  datePath: string
  sourcePath: string
  answerPath: string
  errorPath: string
  // Remote MCP fields
  mcpToolName: string
  mcpQueryParam: string
  mcpMaxResultsParam: string
  mcpExtraArgsJson: string
  mcpHeadersJson: string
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
    note: '',
    customHeadersJson: '',
    customQueryParamsJson: '',
    customBodyTemplate: '',
    resultsPath: '',
    titlePath: '',
    urlPath: '',
    snippetPath: '',
    datePath: '',
    sourcePath: '',
    answerPath: '',
    errorPath: '',
    mcpToolName: '',
    mcpQueryParam: 'query',
    mcpMaxResultsParam: '',
    mcpExtraArgsJson: '',
    mcpHeadersJson: ''
  }
}

function draftFromProvider(provider: {
  name: string
  type: WebSearchProviderType
  enabled?: boolean
  baseUrl: string
  apiKey?: string
  customMethod?: 'GET' | 'POST'
  customConfig?: WebSearchCustomConfig
  mcpConfig?: WebSearchMcpConfig
  note?: string
}): ProviderDraft {
  const base = makeDraftForType(provider.type)
  const cc = provider.customConfig
  const mc = provider.mcpConfig
  return {
    ...base,
    name: provider.name,
    type: provider.type,
    enabled: provider.enabled ?? true,
    baseUrl: provider.baseUrl,
    apiKey: provider.apiKey ?? '',
    customMethod: provider.customMethod ?? 'POST',
    note: provider.note ?? '',
    customHeadersJson: cc?.headers ? JSON.stringify(cc.headers, null, 2) : '',
    customQueryParamsJson: cc?.queryParams ? JSON.stringify(cc.queryParams, null, 2) : '',
    customBodyTemplate: cc?.bodyTemplate ?? '',
    resultsPath: cc?.resultsPath ?? '',
    titlePath: cc?.titlePath ?? '',
    urlPath: cc?.urlPath ?? '',
    snippetPath: cc?.snippetPath ?? '',
    datePath: cc?.datePath ?? '',
    sourcePath: cc?.sourcePath ?? '',
    answerPath: cc?.answerPath ?? '',
    errorPath: cc?.errorPath ?? '',
    mcpToolName: mc?.toolName ?? '',
    mcpQueryParam: mc?.queryParam ?? 'query',
    mcpMaxResultsParam: mc?.maxResultsParam ?? '',
    mcpExtraArgsJson: mc?.extraArgs ? JSON.stringify(mc.extraArgs, null, 2) : '',
    mcpHeadersJson: mc?.headers ? JSON.stringify(mc.headers, null, 2) : ''
  }
}

function parseOptionalJsonRecord(
  raw: string,
  fieldLabel: string
): Record<string, string> | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    throw new Error(`${fieldLabel} 不是合法的 JSON 对象`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${fieldLabel} 必须是 JSON 键值对对象`)
  }
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (k.trim() && v !== undefined && v !== null) {
      out[k.trim()] = String(v)
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function parseOptionalJsonObject(
  raw: string,
  fieldLabel: string
): Record<string, unknown> | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    throw new Error(`${fieldLabel} 不是合法的 JSON 对象`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${fieldLabel} 必须是 JSON 对象`)
  }
  return parsed as Record<string, unknown>
}

function buildInputFromDraft(draft: ProviderDraft): WebSearchProviderInput {
  const preset = WEB_SEARCH_PROVIDER_PRESETS[draft.type]
  let customConfig: WebSearchCustomConfig | undefined
  let mcpConfig: WebSearchMcpConfig | undefined

  if (draft.type === 'custom') {
    const candidate: WebSearchCustomConfig = {
      headers: parseOptionalJsonRecord(draft.customHeadersJson, '自定义 Headers'),
      queryParams: parseOptionalJsonRecord(draft.customQueryParamsJson, 'Query 参数'),
      bodyTemplate: draft.customBodyTemplate.trim() || undefined,
      resultsPath: draft.resultsPath.trim() || undefined,
      titlePath: draft.titlePath.trim() || undefined,
      urlPath: draft.urlPath.trim() || undefined,
      snippetPath: draft.snippetPath.trim() || undefined,
      datePath: draft.datePath.trim() || undefined,
      sourcePath: draft.sourcePath.trim() || undefined,
      answerPath: draft.answerPath.trim() || undefined,
      errorPath: draft.errorPath.trim() || undefined
    }
    if (Object.values(candidate).some((v) => v !== undefined)) {
      customConfig = candidate
    }
  }

  if (draft.type === 'mcp') {
    mcpConfig = {
      toolName: draft.mcpToolName.trim(),
      queryParam: draft.mcpQueryParam.trim() || 'query',
      maxResultsParam: draft.mcpMaxResultsParam.trim() || undefined,
      extraArgs: parseOptionalJsonObject(draft.mcpExtraArgsJson, 'MCP 额外参数'),
      headers: parseOptionalJsonRecord(draft.mcpHeadersJson, 'MCP 自定义 Headers')
    }
  }

  return {
    name: draft.name.trim() || preset.defaultName,
    type: draft.type,
    enabled: draft.enabled,
    baseUrl: draft.baseUrl.trim(),
    apiKey: draft.apiKey.trim(),
    customMethod: draft.customMethod,
    customConfig,
    mcpConfig,
    note: draft.note.trim() || undefined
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
  const [draft, setDraft] = useState<ProviderDraft>(() => makeDraftForType('doubao'))
  const [showApiKey, setShowApiKey] = useState(false)
  const [draftTesting, setDraftTesting] = useState(false)
  const [draftTestResult, setDraftTestResult] = useState<WebSearchTestResult | null>(null)
  const [showRawPreview, setShowRawPreview] = useState(false)

  // Custom cURL importer & advanced toggle
  const [curlPanelOpen, setCurlPanelOpen] = useState(false)
  const [curlInput, setCurlInput] = useState('')
  const [customAdvancedOpen, setCustomAdvancedOpen] = useState(true)

  // Template importer state
  const [importPanelOpen, setImportPanelOpen] = useState(false)
  const [importJsonText, setImportJsonText] = useState('')

  // MCP tool discovery state
  const [discoveringMcp, setDiscoveringMcp] = useState(false)
  const [discoveredTools, setDiscoveredTools] = useState<McpDiscoveredTool[]>([])

  // Jina API key visibility
  const [showJinaKey, setShowJinaKey] = useState(false)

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

  const openAddForm = (presetType: WebSearchProviderType = 'doubao') => {
    setEditingId(null)
    setDraft(makeDraftForType(presetType))
    setShowApiKey(false)
    setDraftTestResult(null)
    setShowRawPreview(false)
    setCurlPanelOpen(false)
    setCurlInput('')
    setCustomAdvancedOpen(true)
    setDiscoveredTools([])
    setImportPanelOpen(false)
    setConfirmDeleteId(null)
    setFormOpen(true)
  }

  const openEditForm = (provider: WebSearchProviderConfig) => {
    setEditingId(provider.id)
    setDraft(draftFromProvider(provider))
    setShowApiKey(false)
    setDraftTestResult(null)
    setShowRawPreview(false)
    setCurlPanelOpen(false)
    setCurlInput('')
    setCustomAdvancedOpen(true)
    setDiscoveredTools([])
    setImportPanelOpen(false)
    setConfirmDeleteId(null)
    setFormOpen(true)
  }

  const closeForm = () => {
    setFormOpen(false)
    setEditingId(null)
    setDraftTestResult(null)
    setCurlPanelOpen(false)
    setDiscoveredTools([])
  }

  const handleDraftTypeChange = (nextType: WebSearchProviderType) => {
    const prevPreset = WEB_SEARCH_PROVIDER_PRESETS[draft.type]
    const nextPreset = WEB_SEARCH_PROVIDER_PRESETS[nextType]
    setDraftTestResult(null)
    setDiscoveredTools([])
    setCurlPanelOpen(false)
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

  const handleParseCurl = () => {
    if (!curlInput.trim()) {
      ctx.notify('请先粘贴完整的 cURL 命令', 'warning')
      return
    }
    try {
      const parsed = parseCurlCommand(curlInput)
      setDraft((prev) => ({
        ...prev,
        type: 'custom',
        baseUrl: parsed.baseUrl,
        customMethod: parsed.customMethod,
        apiKey: parsed.apiKey || prev.apiKey,
        customHeadersJson: parsed.customConfig.headers
          ? JSON.stringify(parsed.customConfig.headers, null, 2)
          : '',
        customQueryParamsJson: parsed.customConfig.queryParams
          ? JSON.stringify(parsed.customConfig.queryParams, null, 2)
          : '',
        customBodyTemplate: parsed.customConfig.bodyTemplate ?? ''
      }))
      setCustomAdvancedOpen(true)
      setCurlPanelOpen(false)
      setDraftTestResult(null)
      if (parsed.warnings.length > 0) {
        ctx.notify(`已解析 cURL：${parsed.warnings[0]}`, 'warning')
      } else {
        ctx.notify('cURL 解析成功，已自动填充请求参数与占位符！请点击「测试搜索」验证。', 'success')
      }
    } catch (err) {
      ctx.notify(err instanceof Error ? err.message : 'cURL 解析失败', 'error')
    }
  }

  const handleApplyDetectedSchema = (schema: WebSearchDetectedSchema) => {
    setDraft((prev) => ({
      ...prev,
      resultsPath: schema.resultsPath,
      titlePath: schema.titlePath ?? prev.titlePath,
      urlPath: schema.urlPath ?? prev.urlPath,
      snippetPath: schema.snippetPath ?? prev.snippetPath,
      datePath: schema.datePath ?? prev.datePath,
      sourcePath: schema.sourcePath ?? prev.sourcePath
    }))
    setCustomAdvancedOpen(true)
    ctx.notify('已应用探测到的响应字段路径，建议重新点击「测试搜索」确认结果', 'success')
  }

  const handleDiscoverMcpTools = async () => {
    if (!ctx.invoke || discoveringMcp) return
    if (!draft.baseUrl.trim()) {
      ctx.notify('请先填写远程 MCP Server URL', 'warning')
      return
    }
    let headers: Record<string, string> | undefined
    try {
      headers = parseOptionalJsonRecord(draft.mcpHeadersJson, 'MCP 自定义 Headers')
    } catch (err) {
      ctx.notify(err instanceof Error ? err.message : 'Headers JSON 格式有误', 'warning')
      return
    }

    setDiscoveringMcp(true)
    try {
      const tools = await ctx.invoke<McpDiscoveredTool[]>('discoverMcpTools', {
        baseUrl: draft.baseUrl.trim(),
        apiKey: draft.apiKey.trim(),
        headers
      })
      setDiscoveredTools(tools)
      if (tools.length === 0) {
        ctx.notify('已连通 MCP 服务，但未发现可用工具', 'warning')
      } else {
        ctx.notify(`探测成功，发现 ${tools.length} 个远程 MCP 工具`, 'success')
      }
    } catch (err) {
      ctx.notify(err instanceof Error ? err.message : '探测 MCP 工具失败', 'error')
    } finally {
      setDiscoveringMcp(false)
    }
  }

  const handlePickDiscoveredTool = (tool: McpDiscoveredTool) => {
    const props = tool.inputProperties ?? []
    const guessedQuery =
      props.find((p) => /^(query|q|keyword|search_?query|search|prompt)$/i.test(p)) ??
      props[0] ??
      'query'
    const guessedCount =
      props.find((p) =>
        /^(num_?results?|max_?results?|count|limit|top_?k|num)$/i.test(p)
      ) ?? ''
    setDraft((prev) => ({
      ...prev,
      mcpToolName: tool.name,
      mcpQueryParam: guessedQuery,
      mcpMaxResultsParam: guessedCount
    }))
    setDraftTestResult(null)
  }

  const handleCopyTemplate = async (provider: WebSearchProviderConfig) => {
    const template: WebSearchProviderTemplate = {
      schemaVersion: 1,
      name: provider.name,
      type: provider.type,
      baseUrl: provider.baseUrl,
      customMethod: provider.customMethod,
      customConfig: provider.customConfig,
      mcpConfig: provider.mcpConfig,
      note: provider.note
    }
    try {
      await navigator.clipboard.writeText(JSON.stringify(template, null, 2))
      ctx.notify('已复制搜索源模板 JSON（已自动脱敏，不含 API Key）', 'success')
    } catch {
      ctx.notify('复制失败，请检查剪贴板权限', 'error')
    }
  }

  const handleImportTemplate = () => {
    if (!importJsonText.trim()) {
      ctx.notify('请先粘贴模板 JSON', 'warning')
      return
    }
    try {
      const parsed = JSON.parse(importJsonText.trim()) as Partial<WebSearchProviderTemplate>
      if (!parsed || typeof parsed !== 'object' || !parsed.type) {
        throw new Error('模板缺少有效的 type 字段')
      }
      if (!(parsed.type in WEB_SEARCH_PROVIDER_PRESETS)) {
        throw new Error(`不支持的搜索源类型：${String(parsed.type)}`)
      }
      const nextDraft = draftFromProvider({
        name: parsed.name || WEB_SEARCH_PROVIDER_PRESETS[parsed.type].defaultName,
        type: parsed.type,
        baseUrl: parsed.baseUrl || WEB_SEARCH_PROVIDER_PRESETS[parsed.type].defaultBaseUrl,
        customMethod: parsed.customMethod,
        customConfig: parsed.customConfig,
        mcpConfig: parsed.mcpConfig,
        note: parsed.note
      })
      setEditingId(null)
      setDraft(nextDraft)
      setImportPanelOpen(false)
      setImportJsonText('')
      setFormOpen(true)
      setCustomAdvancedOpen(true)
      setDraftTestResult(null)
      ctx.notify('模板已导入到表单，补充 API Key（如需）后保存即可', 'success')
    } catch (err) {
      ctx.notify(err instanceof Error ? err.message : '导入模板失败', 'error')
    }
  }

  const handleQuickAddExaMcp = async () => {
    if (!ctx.invoke || saving) return
    setSaving(true)
    try {
      const preset = WEB_SEARCH_PROVIDER_PRESETS.exa_mcp
      const next = await ctx.invoke<PiWebSearchConfig>('addProvider', {
        name: preset.defaultName,
        type: 'exa_mcp',
        enabled: true,
        baseUrl: preset.defaultBaseUrl,
        apiKey: '',
        note: '开箱即用免 Key 兜底源'
      })
      setConfig(next)
      ctx.notify('已添加零配置 Exa MCP 搜索源', 'success')
    } catch (err) {
      ctx.notify(err instanceof Error ? err.message : '添加失败', 'error')
    } finally {
      setSaving(false)
    }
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
    if (draft.type === 'mcp' && !draft.mcpToolName.trim()) {
      ctx.notify('请填写或探测选择远程 MCP 搜索工具名', 'warning')
      return
    }

    let input: WebSearchProviderInput
    try {
      input = buildInputFromDraft(draft)
    } catch (err) {
      ctx.notify(err instanceof Error ? err.message : '配置格式有误', 'warning')
      return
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
    let input: WebSearchProviderInput
    try {
      input = buildInputFromDraft(draft)
    } catch (err) {
      ctx.notify(err instanceof Error ? err.message : '配置格式有误', 'warning')
      return
    }

    setDraftTesting(true)
    setDraftTestResult(null)
    setShowRawPreview(false)
    try {
      const res = await ctx.invoke<WebSearchTestResult>('testProvider', {
        draft: input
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
    patch: Partial<
      Pick<PiWebSearchConfig, 'defaultMaxResults' | 'timeoutSeconds' | 'autoFallback'>
    >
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

  const handleUpdateFetchConfig = async (patch: Partial<PiWebFetchConfig>) => {
    setConfig((prev) => ({
      ...prev,
      fetchConfig: { ...prev.fetchConfig, ...patch }
    }))
    if (!ctx.invoke) return
    try {
      const saved = await ctx.invoke<PiWebSearchConfig>('updateConfig', {
        fetchConfig: patch
      })
      setConfig(saved)
    } catch (err) {
      ctx.notify(
        err instanceof Error ? err.message : '更新正文抓取配置失败',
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
  const hasExaMcp = config.providers.some((p) => p.type === 'exa_mcp')

  return (
    <div className="space-y-4">
      {/* Header Banner */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 p-3.5 text-xs">
        <div className="flex flex-wrap items-center gap-2 font-semibold text-[var(--text-primary)]">
          <Globe className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span>已向 Pi 暴露工具：</span>
          <code className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--accent)]">
            web_search
          </code>
          {config.fetchConfig.enabled && (
            <code className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--accent)]">
              fetch_content
            </code>
          )}
        </div>
        <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
          支持<strong>零配置 Exa MCP</strong>、内置搜索 API、<strong>声明式自定义 HTTP（含 cURL 一键导入与路径自动探测）</strong>和<strong>远程 MCP 搜索服务</strong>；拖动调整优先级并自动故障降级，配合{' '}
          <code className="font-mono text-[11px]">fetch_content</code> 阅读完整网页、GitHub 与 PDF 正文。
        </p>
      </div>

      {/* Template Import Panel */}
      {importPanelOpen && (
        <div className="space-y-2.5 rounded-xl border border-[var(--accent-border)] bg-[var(--bg-canvas)] p-3.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[var(--text-primary)]">
              导入搜索源模板 JSON
            </span>
            <button
              type="button"
              onClick={() => setImportPanelOpen(false)}
              className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <textarea
            rows={5}
            value={importJsonText}
            onChange={(e) => setImportJsonText(e.target.value)}
            placeholder='粘贴导出的模板 JSON，例如 { "schemaVersion": 1, "type": "custom", "baseUrl": "...", ... }'
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 p-2 font-mono text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setImportPanelOpen(false)}
              className="h-7 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11px] text-[var(--text-secondary)]"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleImportTemplate}
              className="h-7 rounded-lg bg-[var(--accent)] px-3 text-[11px] font-medium text-[var(--accent-foreground)] hover:opacity-90"
            >
              解析并填入表单
            </button>
          </div>
        </div>
      )}

      {/* Add / Edit Provider Form */}
      {formOpen && (
        <form
          onSubmit={(e) => void handleSaveProvider(e)}
          className="space-y-3 rounded-xl border border-[var(--accent-border)] bg-[var(--bg-canvas)] p-4 animate-fade-in-up"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--text-primary)]">
              {editingId ? '编辑搜索源' : '新增搜索源'}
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

          {/* cURL quick importer for custom HTTP */}
          {draft.type === 'custom' && (
            <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/45 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-primary)]">
                  <Terminal className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>从 cURL 一键导入配置</span>
                </div>
                <button
                  type="button"
                  onClick={() => setCurlPanelOpen((v) => !v)}
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[11px] text-[var(--accent)] hover:border-[var(--accent)]"
                >
                  {curlPanelOpen ? '收起' : '粘贴 cURL'}
                </button>
              </div>
              {curlPanelOpen && (
                <div className="space-y-2 pt-1">
                  <textarea
                    rows={4}
                    value={curlInput}
                    onChange={(e) => setCurlInput(e.target.value)}
                    placeholder={`curl -X POST https://api.example.com/search \\\n  -H "Authorization: Bearer sk-xxx" \\\n  -d '{"Query": "OpenAI", "Count": 5}'`}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 font-mono text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                  />
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10.5px] text-[var(--text-muted)]">
                      自动识别 URL、Headers、API Key（脱敏为 {'{{apiKey}}'}）和 JSON 请求体占位符
                    </span>
                    <button
                      type="button"
                      onClick={handleParseCurl}
                      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 text-[11px] font-medium text-[var(--accent-foreground)] hover:opacity-90"
                    >
                      <Sparkles className="h-3 w-3" />
                      <span>解析并填充</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-[var(--text-secondary)]">
              {draft.type === 'mcp' || draft.type === 'exa_mcp' ? 'MCP Endpoint URL' : 'API URL'}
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

          {/* Declarative Custom HTTP Mapping */}
          {draft.type === 'custom' && (
            <div className="space-y-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/35 p-3">
              <button
                type="button"
                onClick={() => setCustomAdvancedOpen((v) => !v)}
                className="flex w-full items-center justify-between text-left text-[11.5px] font-semibold text-[var(--text-primary)]"
              >
                <span className="flex items-center gap-1.5">
                  {customAdvancedOpen ? (
                    <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  )}
                  请求模板与响应字段映射（留空走默认嗅探）
                </span>
                <span className="font-mono text-[10px] font-normal text-[var(--text-muted)]">
                  支持 {'{{query}} {{maxResults}} {{apiKey}}'}
                </span>
              </button>

              {customAdvancedOpen && (
                <div className="space-y-2.5 pt-1">
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label className="block text-[10.5px] font-medium text-[var(--text-secondary)]">
                        自定义 Headers（JSON，可选）
                      </label>
                      <textarea
                        rows={3}
                        value={draft.customHeadersJson}
                        onChange={(e) =>
                          setDraft((prev) => ({ ...prev, customHeadersJson: e.target.value }))
                        }
                        placeholder={`{\n  "Authorization": "Bearer {{apiKey}}"\n}`}
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 font-mono text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>

                    {draft.customMethod === 'POST' ? (
                      <div className="space-y-1">
                        <label className="block text-[10.5px] font-medium text-[var(--text-secondary)]">
                          POST Body JSON 模板（可选）
                        </label>
                        <textarea
                          rows={3}
                          value={draft.customBodyTemplate}
                          onChange={(e) =>
                            setDraft((prev) => ({ ...prev, customBodyTemplate: e.target.value }))
                          }
                          placeholder={`{\n  "Query": "{{query}}",\n  "Count": "{{maxResults}}"\n}`}
                          className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 font-mono text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                        />
                      </div>
                    ) : (
                      <div className="space-y-1">
                        <label className="block text-[10.5px] font-medium text-[var(--text-secondary)]">
                          GET Query 参数（JSON，可选）
                        </label>
                        <textarea
                          rows={3}
                          value={draft.customQueryParamsJson}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              customQueryParamsJson: e.target.value
                            }))
                          }
                          placeholder={`{\n  "q": "{{query}}",\n  "count": "{{maxResults}}"\n}`}
                          className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 font-mono text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                        />
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div className="space-y-1">
                      <label className="block text-[10.5px] text-[var(--text-secondary)]">
                        结果数组路径
                      </label>
                      <input
                        type="text"
                        value={draft.resultsPath}
                        onChange={(e) =>
                          setDraft((prev) => ({ ...prev, resultsPath: e.target.value }))
                        }
                        placeholder="如 Result.WebResults"
                        className="h-7 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono text-[11px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="block text-[10.5px] text-[var(--text-secondary)]">
                        标题字段
                      </label>
                      <input
                        type="text"
                        value={draft.titlePath}
                        onChange={(e) =>
                          setDraft((prev) => ({ ...prev, titlePath: e.target.value }))
                        }
                        placeholder="如 Title"
                        className="h-7 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono text-[11px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="block text-[10.5px] text-[var(--text-secondary)]">
                        链接字段
                      </label>
                      <input
                        type="text"
                        value={draft.urlPath}
                        onChange={(e) =>
                          setDraft((prev) => ({ ...prev, urlPath: e.target.value }))
                        }
                        placeholder="如 Url"
                        className="h-7 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono text-[11px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="block text-[10.5px] text-[var(--text-secondary)]">
                        摘要字段
                      </label>
                      <input
                        type="text"
                        value={draft.snippetPath}
                        onChange={(e) =>
                          setDraft((prev) => ({ ...prev, snippetPath: e.target.value }))
                        }
                        placeholder="如 Summary|Snippet"
                        className="h-7 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono text-[11px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="block text-[10.5px] text-[var(--text-secondary)]">
                        日期字段
                      </label>
                      <input
                        type="text"
                        value={draft.datePath}
                        onChange={(e) =>
                          setDraft((prev) => ({ ...prev, datePath: e.target.value }))
                        }
                        placeholder="如 PublishTime"
                        className="h-7 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono text-[11px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="block text-[10.5px] text-[var(--text-secondary)]">
                        来源字段
                      </label>
                      <input
                        type="text"
                        value={draft.sourcePath}
                        onChange={(e) =>
                          setDraft((prev) => ({ ...prev, sourcePath: e.target.value }))
                        }
                        placeholder="如 SiteName"
                        className="h-7 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono text-[11px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="block text-[10.5px] text-[var(--text-secondary)]">
                        摘要回答路径
                      </label>
                      <input
                        type="text"
                        value={draft.answerPath}
                        onChange={(e) =>
                          setDraft((prev) => ({ ...prev, answerPath: e.target.value }))
                        }
                        placeholder="如 answer"
                        className="h-7 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono text-[11px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="block text-[10.5px] text-[var(--text-secondary)]">
                        业务错误路径
                      </label>
                      <input
                        type="text"
                        value={draft.errorPath}
                        onChange={(e) =>
                          setDraft((prev) => ({ ...prev, errorPath: e.target.value }))
                        }
                        placeholder="如 ResponseMetadata.Error"
                        className="h-7 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono text-[11px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Remote MCP Tool Config */}
          {draft.type === 'mcp' && (
            <div className="space-y-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/35 p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
                  <Wrench className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>远程 MCP 工具配置</span>
                </div>
                <button
                  type="button"
                  disabled={discoveringMcp}
                  onClick={() => void handleDiscoverMcpTools()}
                  className="inline-flex h-6 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--accent)] hover:border-[var(--accent)] disabled:opacity-50"
                >
                  {discoveringMcp ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Sparkles className="h-3 w-3" />
                  )}
                  <span>探测工具列表</span>
                </button>
              </div>

              {discoveredTools.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[10.5px] text-[var(--text-muted)]">
                    点击选择要绑定的搜索工具（将自动填充参数名）：
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {discoveredTools.map((tool) => (
                      <button
                        key={tool.name}
                        type="button"
                        onClick={() => handlePickDiscoveredTool(tool)}
                        title={tool.description || tool.name}
                        className={`rounded-md border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                          draft.mcpToolName === tool.name
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--accent)]'
                        }`}
                      >
                        {tool.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <div className="space-y-1">
                  <label className="block text-[10.5px] text-[var(--text-secondary)]">
                    工具名（必填）
                  </label>
                  <input
                    type="text"
                    value={draft.mcpToolName}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, mcpToolName: e.target.value }))
                    }
                    placeholder="如 web_search_exa"
                    className="h-7 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono text-[11px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[10.5px] text-[var(--text-secondary)]">
                    关键词参数名
                  </label>
                  <input
                    type="text"
                    value={draft.mcpQueryParam}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, mcpQueryParam: e.target.value }))
                    }
                    placeholder="query"
                    className="h-7 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono text-[11px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[10.5px] text-[var(--text-secondary)]">
                    数量参数名（可选）
                  </label>
                  <input
                    type="text"
                    value={draft.mcpMaxResultsParam}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, mcpMaxResultsParam: e.target.value }))
                    }
                    placeholder="如 numResults / count"
                    className="h-7 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono text-[11px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <label className="block text-[10.5px] text-[var(--text-secondary)]">
                    额外静态参数（JSON，可选）
                  </label>
                  <textarea
                    rows={2}
                    value={draft.mcpExtraArgsJson}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, mcpExtraArgsJson: e.target.value }))
                    }
                    placeholder='{"type": "auto"}'
                    className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[11px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[10.5px] text-[var(--text-secondary)]">
                    自定义 Headers（JSON，可选）
                  </label>
                  <textarea
                    rows={2}
                    value={draft.mcpHeadersJson}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, mcpHeadersJson: e.target.value }))
                    }
                    placeholder='{"X-API-Key": "{{apiKey}}"}'
                    className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[11px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Test Result + Auto-Detected Schema Suggestion */}
          {draftTestResult && (
            <div className="space-y-2">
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
                  {draftTestResult.sampleTitle && (
                    <div className="mt-0.5 truncate opacity-85">
                      示例：{draftTestResult.sampleTitle}
                    </div>
                  )}
                </div>
              </div>

              {draft.type === 'custom' && draftTestResult.detectedSchema && (
                <div className="rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)]/50 p-2.5 text-[11px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[var(--text-primary)]">
                      自动探测到结果路径：
                      <code className="ml-1 font-mono text-[var(--accent)]">
                        {draftTestResult.detectedSchema.resultsPath || '(根数组)'}
                      </code>
                      <span className="ml-1 font-normal text-[var(--text-secondary)]">
                        ({draftTestResult.detectedSchema.itemCount} 条)
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        handleApplyDetectedSchema(draftTestResult.detectedSchema!)
                      }
                      className="rounded-md bg-[var(--accent)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent-foreground)] hover:opacity-90"
                    >
                      一键应用路径
                    </button>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
                    {draftTestResult.detectedSchema.titlePath && (
                      <span>title: {draftTestResult.detectedSchema.titlePath}</span>
                    )}
                    {draftTestResult.detectedSchema.urlPath && (
                      <span>url: {draftTestResult.detectedSchema.urlPath}</span>
                    )}
                    {draftTestResult.detectedSchema.snippetPath && (
                      <span>snippet: {draftTestResult.detectedSchema.snippetPath}</span>
                    )}
                    {draftTestResult.detectedSchema.datePath && (
                      <span>date: {draftTestResult.detectedSchema.datePath}</span>
                    )}
                    {draftTestResult.detectedSchema.sourcePath && (
                      <span>source: {draftTestResult.detectedSchema.sourcePath}</span>
                    )}
                  </div>
                </div>
              )}

              {draft.type === 'custom' && draftTestResult.rawPreview && (
                <div>
                  <button
                    type="button"
                    onClick={() => setShowRawPreview((v) => !v)}
                    className="text-[10.5px] text-[var(--text-muted)] hover:text-[var(--accent)]"
                  >
                    {showRawPreview ? '收起原始 JSON 响应预览' : '查看原始 JSON 响应预览'}
                  </button>
                  {showRawPreview && (
                    <pre className="mt-1 max-h-40 overflow-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 font-mono text-[10px] text-[var(--text-secondary)]">
                      {draftTestResult.rawPreview}
                    </pre>
                  )}
                </div>
              )}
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
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Search className="h-4 w-4 text-[var(--accent)]" />
            <span className="text-xs font-semibold text-[var(--text-primary)]">
              搜索源优先级队列
            </span>
            <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
              {config.providers.length}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {!hasExaMcp && (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleQuickAddExaMcp()}
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2 text-[11px] font-medium text-[var(--accent)] transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                <Sparkles className="h-3 w-3" />
                <span>一键加零配置 Exa MCP</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setImportPanelOpen((v) => !v)
                setFormOpen(false)
              }}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <Download className="h-3 w-3" />
              <span>导入模板</span>
            </button>
            <button
              type="button"
              onClick={() => openAddForm('doubao')}
              className="inline-flex h-7 items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 text-[11px] font-medium text-[var(--accent-foreground)] transition-opacity hover:opacity-90"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>添加搜索源</span>
            </button>
          </div>
        </div>

        {config.providers.length === 0 ? (
          <div className="space-y-3 rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)]/40 px-4 py-6 text-center">
            <div className="text-xs font-medium text-[var(--text-primary)]">
              尚未添加任何联网搜索源
            </div>
            <p className="text-[11px] text-[var(--text-secondary)]">
              可直接启用免 Key 的 Exa MCP，或点击下方模板添加一个或多个搜索源并拖拽排序。
            </p>
            <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1">
              {(Object.keys(WEB_SEARCH_PROVIDER_PRESETS) as WebSearchProviderType[]).map(
                (type) => (
                  <button
                    key={type}
                    type="button"
                    onClick={() => openAddForm(type)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
                  >
                    <Plus className="h-3 w-3" />
                    <span>{WEB_SEARCH_PROVIDER_PRESETS[type].defaultName}</span>
                  </button>
                )
              )}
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
                          ? 'border border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)]'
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
                        {provider.type === 'mcp' && provider.mcpConfig?.toolName && (
                          <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.2 font-mono text-[10px] text-[var(--text-muted)]">
                            {provider.mcpConfig.toolName}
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
                        onClick={() => void handleCopyTemplate(provider)}
                        title="复制脱敏模板 JSON"
                        aria-label={`复制 ${provider.name} 模板`}
                        className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)]"
                      >
                        <Copy className="h-3.5 w-3.5" />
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
          搜索调用策略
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
              单次搜索超时时间
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              单个搜索源超时后自动中断并降级到下一顺位
            </div>
          </div>
          <CustomSelect
            ariaLabel="单次搜索超时时间"
            value={String(config.timeoutSeconds)}
            options={TIMEOUT_OPTIONS}
            onChange={(val) =>
              void handleUpdateGlobal({ timeoutSeconds: Number(val) })
            }
            className="min-w-[120px]"
          />
        </div>
      </div>

      {/* Webpage Content Fetch Settings */}
      <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
        <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
          <FileText className="h-4 w-4 text-[var(--accent)]" />
          <span>网页正文抓取 (fetch_content)</span>
        </div>

        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-[var(--text-primary)]">
              启用网页正文抓取工具
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              允许 Pi 直接读取网页文章、GitHub 仓库/代码文件和 PDF 文档全文（Readability 提纯 + 多级兜底）
            </div>
          </div>
          <label className="relative inline-flex shrink-0 cursor-pointer items-center">
            <input
              type="checkbox"
              checked={config.fetchConfig.enabled}
              onChange={(e) =>
                void handleUpdateFetchConfig({ enabled: e.target.checked })
              }
              aria-label="启用网页正文抓取工具"
              className="peer sr-only"
            />
            <div className="h-5 w-9 rounded-full bg-[var(--border-strong)] transition-colors peer-checked:bg-[var(--accent)] after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-[var(--bg-canvas)] after:transition-transform peer-checked:after:translate-x-4" />
          </label>
        </div>

        {config.fetchConfig.enabled && (
          <>
            <div className="flex items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3">
              <div className="min-w-0">
                <div className="text-xs font-medium text-[var(--text-primary)]">
                  单页默认最大字符数
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  超长正文将自动截断并提示模型通过 offset 分页续读，避免撑爆上下文
                </div>
              </div>
              <CustomSelect
                ariaLabel="单页默认最大字符数"
                value={String(config.fetchConfig.defaultMaxChars)}
                options={FETCH_MAX_CHARS_OPTIONS}
                onChange={(val) =>
                  void handleUpdateFetchConfig({ defaultMaxChars: Number(val) })
                }
                className="min-w-[160px]"
              />
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3">
              <div className="min-w-0">
                <div className="text-xs font-medium text-[var(--text-primary)]">
                  抓取超时时间
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  单次正文抓取（含降级重试）的整体超时上限
                </div>
              </div>
              <CustomSelect
                ariaLabel="抓取超时时间"
                value={String(config.fetchConfig.timeoutSeconds)}
                options={FETCH_TIMEOUT_OPTIONS}
                onChange={(val) =>
                  void handleUpdateFetchConfig({ timeoutSeconds: Number(val) })
                }
                className="min-w-[120px]"
              />
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3">
              <div className="min-w-0">
                <div className="text-xs font-medium text-[var(--text-primary)]">
                  支持 PDF 链接文本提取
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  遇到 PDF 链接时自动解析分页文本（上限 20MB）
                </div>
              </div>
              <label className="relative inline-flex shrink-0 cursor-pointer items-center">
                <input
                  type="checkbox"
                  checked={config.fetchConfig.enablePdfExtraction}
                  onChange={(e) =>
                    void handleUpdateFetchConfig({
                      enablePdfExtraction: e.target.checked
                    })
                  }
                  aria-label="支持 PDF 链接文本提取"
                  className="peer sr-only"
                />
                <div className="h-5 w-9 rounded-full bg-[var(--border-strong)] transition-colors peer-checked:bg-[var(--accent)] after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-[var(--bg-canvas)] after:transition-transform peer-checked:after:translate-x-4" />
              </label>
            </div>

            <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-[var(--text-primary)]">
                    Jina Reader 反爬 / 动态页兜底
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)]">
                    直连触发 403/反爬或遇到纯客户端渲染（SPA）页面时自动降级到 r.jina.ai 提取 Markdown
                  </div>
                </div>
                <label className="relative inline-flex shrink-0 cursor-pointer items-center">
                  <input
                    type="checkbox"
                    checked={config.fetchConfig.enableJinaFallback}
                    onChange={(e) =>
                      void handleUpdateFetchConfig({
                        enableJinaFallback: e.target.checked
                      })
                    }
                    aria-label="Jina Reader 兜底"
                    className="peer sr-only"
                  />
                  <div className="h-5 w-9 rounded-full bg-[var(--border-strong)] transition-colors peer-checked:bg-[var(--accent)] after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-[var(--bg-canvas)] after:transition-transform peer-checked:after:translate-x-4" />
                </label>
              </div>

              {config.fetchConfig.enableJinaFallback && (
                <div className="flex items-center gap-2 pt-0.5">
                  <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                    Jina API Key（可选提额）：
                  </span>
                  <div className="relative max-w-xs flex-1">
                    <input
                      type={showJinaKey ? 'text' : 'password'}
                      value={config.fetchConfig.jinaApiKey ?? ''}
                      onChange={(e) =>
                        setConfig((prev) => ({
                          ...prev,
                          fetchConfig: {
                            ...prev.fetchConfig,
                            jinaApiKey: e.target.value
                          }
                        }))
                      }
                      onBlur={(e) =>
                        void handleUpdateFetchConfig({
                          jinaApiKey: e.target.value.trim()
                        })
                      }
                      placeholder="留空即可免费使用"
                      className="h-7 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 pl-2 pr-7 font-mono text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowJinaKey((v) => !v)}
                      aria-label={showJinaKey ? '隐藏 Jina Key' : '显示 Jina Key'}
                      className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                      {showJinaKey ? (
                        <EyeOff className="h-3 w-3" />
                      ) : (
                        <Eye className="h-3 w-3" />
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3">
              <div className="min-w-0">
                <div className="text-xs font-medium text-[var(--text-primary)]">
                  Exa MCP 网页抓取兜底
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  直连与 Jina 均失败时尝试通过 Exa MCP 抓取页面正文（免 Key 可用）
                </div>
              </div>
              <label className="relative inline-flex shrink-0 cursor-pointer items-center">
                <input
                  type="checkbox"
                  checked={config.fetchConfig.enableExaFallback}
                  onChange={(e) =>
                    void handleUpdateFetchConfig({
                      enableExaFallback: e.target.checked
                    })
                  }
                  aria-label="Exa MCP 网页抓取兜底"
                  className="peer sr-only"
                />
                <div className="h-5 w-9 rounded-full bg-[var(--border-strong)] transition-colors peer-checked:bg-[var(--accent)] after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-[var(--bg-canvas)] after:transition-transform peer-checked:after:translate-x-4" />
              </label>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
