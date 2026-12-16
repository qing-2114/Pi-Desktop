import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Loader2,
  Save,
  Sparkles,
  Wifi
} from 'lucide-react'
import {
  DEFAULT_PI_IMAGE_GEN_CONFIG,
  IMAGE_GEN_FORMAT_DEFAULTS,
  type ImageGenApiFormat,
  type ImageGenQuality,
  type PiImageGenConfig,
  type PiImageGenFetchModelsResult,
  type PiImageGenTestResult
} from '@shared/pi-image-gen-types'
import type { RendererPluginContext } from '@/types/plugin'
import { CustomSelect, type SelectOption } from '@/components/common/CustomSelect'

const API_FORMAT_OPTIONS: Array<SelectOption<ImageGenApiFormat>> = [
  {
    value: 'openai-images',
    label: IMAGE_GEN_FORMAT_DEFAULTS['openai-images'].label
  },
  {
    value: 'openai-chat',
    label: IMAGE_GEN_FORMAT_DEFAULTS['openai-chat'].label
  },
  {
    value: 'google-gemini',
    label: IMAGE_GEN_FORMAT_DEFAULTS['google-gemini'].label
  }
]

const QUALITY_OPTIONS: Array<SelectOption<ImageGenQuality>> = [
  { value: 'auto', label: '自动 (auto)' },
  { value: 'standard', label: '标准 (standard)' },
  { value: 'hd', label: '高清 (hd)' },
  { value: 'low', label: '低 (low)' },
  { value: 'medium', label: '中 (medium)' },
  { value: 'high', label: '高 (high)' }
]

const TIMEOUT_OPTIONS: Array<SelectOption<string>> = [
  { value: '60', label: '60 秒' },
  { value: '120', label: '120 秒（推荐）' },
  { value: '180', label: '180 秒' },
  { value: '240', label: '240 秒' }
]

export function ImageGenSettingsTab({ ctx }: { ctx: RendererPluginContext }) {
  const ctxRef = useRef(ctx)
  ctxRef.current = ctx

  const [config, setConfig] = useState<PiImageGenConfig>(DEFAULT_PI_IMAGE_GEN_CONFIG)
  const [savedSnapshot, setSavedSnapshot] = useState<string>('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [fetchingModels, setFetchingModels] = useState(false)
  const [testing, setTesting] = useState(false)
  const [showApiKey, setShowApiKey] = useState(false)
  const [testResult, setTestResult] = useState<PiImageGenTestResult | null>(null)

  useEffect(() => {
    let active = true
    const load = async () => {
      const invoke = ctxRef.current.invoke
      if (!invoke) {
        setLoading(false)
        return
      }
      try {
        const loaded = await invoke<PiImageGenConfig>('getConfig')
        if (!active || !loaded) return
        setConfig(loaded)
        setSavedSnapshot(JSON.stringify(loaded))
      } catch (err) {
        if (active) {
          ctxRef.current.notify(
            err instanceof Error ? err.message : '加载图像生成配置失败',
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

  const isDirty = useMemo(() => {
    if (!savedSnapshot) return false
    return JSON.stringify(config) !== savedSnapshot
  }, [config, savedSnapshot])

  const modelOptions = useMemo<Array<SelectOption<string>>>(() => {
    const baseList =
      config.availableModels.length > 0
        ? config.availableModels
        : IMAGE_GEN_FORMAT_DEFAULTS[config.apiFormat].presetModels
    const merged = Array.from(
      new Set([
        ...baseList,
        ...(config.model.trim() ? [config.model.trim()] : [])
      ])
    ).filter(Boolean)
    return merged.map((id) => ({
      value: id,
      label: id
    }))
  }, [config.apiFormat, config.availableModels, config.model])

  const handleFormatChange = (nextFormat: ImageGenApiFormat) => {
    const prevDefaults = IMAGE_GEN_FORMAT_DEFAULTS[config.apiFormat]
    const nextDefaults = IMAGE_GEN_FORMAT_DEFAULTS[nextFormat]
    const shouldReplaceUrl =
      !config.baseUrl.trim() || config.baseUrl.trim() === prevDefaults.defaultBaseUrl
    const shouldReplaceModel =
      !config.model.trim() || prevDefaults.presetModels.includes(config.model.trim())

    setTestResult(null)
    setConfig((prev) => ({
      ...prev,
      apiFormat: nextFormat,
      baseUrl: shouldReplaceUrl ? nextDefaults.defaultBaseUrl : prev.baseUrl,
      model: shouldReplaceModel ? nextDefaults.presetModels[0] : prev.model,
      availableModels: Array.from(
        new Set([...nextDefaults.presetModels, ...prev.availableModels])
      )
    }))
  }

  const handleFetchModels = async () => {
    if (!ctx.invoke || fetchingModels) return
    if (!config.baseUrl.trim()) {
      ctx.notify('请先填写 API Base URL', 'warning')
      return
    }
    setFetchingModels(true)
    setTestResult(null)
    try {
      const res = await ctx.invoke<PiImageGenFetchModelsResult>('fetchModels', {
        apiFormat: config.apiFormat,
        baseUrl: config.baseUrl.trim(),
        apiKey: config.apiKey.trim()
      })
      const nextModels = res.models ?? []
      setConfig((prev) => {
        const keepCurrent =
          prev.model.trim() && nextModels.includes(prev.model.trim())
        return {
          ...prev,
          availableModels: nextModels,
          model: keepCurrent ? prev.model : nextModels[0] || prev.model
        }
      })
      ctx.notify(
        res.sourceCount > 0
          ? `成功拉取 ${res.sourceCount} 个模型，可在下拉框中选择`
          : '接口连通成功，但未返回模型列表，可手动输入模型 ID',
        res.sourceCount > 0 ? 'success' : 'info'
      )
    } catch (err) {
      ctx.notify(
        err instanceof Error ? err.message : '拉取模型列表失败',
        'error'
      )
    } finally {
      setFetchingModels(false)
    }
  }

  const handleTestConnection = async () => {
    if (!ctx.invoke || testing) return
    if (!config.baseUrl.trim()) {
      ctx.notify('请先填写 API Base URL', 'warning')
      return
    }
    setTesting(true)
    setTestResult(null)
    try {
      const res = await ctx.invoke<PiImageGenTestResult>('testConnection', {
        apiFormat: config.apiFormat,
        baseUrl: config.baseUrl.trim(),
        apiKey: config.apiKey.trim()
      })
      setTestResult(res)
    } catch (err) {
      setTestResult({
        ok: false,
        latencyMs: 0,
        message: err instanceof Error ? err.message : '连接测试失败'
      })
    } finally {
      setTesting(false)
    }
  }

  const handleSave = async () => {
    if (!ctx.invoke || saving) return
    if (!config.baseUrl.trim()) {
      ctx.notify('请填写 API Base URL', 'warning')
      return
    }
    if (!config.model.trim()) {
      ctx.notify('请选择或填写图像生成模型 ID', 'warning')
      return
    }
    setSaving(true)
    try {
      const saved = await ctx.invoke<PiImageGenConfig>('saveConfig', config)
      setConfig(saved)
      setSavedSnapshot(JSON.stringify(saved))
      ctx.notify('图像生成配置已保存，Pi 可立即调用 generate_image 工具', 'success')
    } catch (err) {
      ctx.notify(
        err instanceof Error ? err.message : '保存图像生成配置失败',
        'error'
      )
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <div className="flex h-40 items-center justify-center text-xs text-[var(--text-secondary)]">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        正在加载图像生成配置…
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {/* Header Banner */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/55 p-3.5 text-xs">
        <div className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
          <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span>已向 Pi 暴露工具：</span>
          <code className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--accent)]">
            generate_image
          </code>
        </div>
        <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
          配置好 API URL、API Key 与图像模型后，Pi 在对话中即可按需生成图片并保存到本地工作区。停用本插件后，此设置页与工具会自动隐藏。
        </p>
      </div>

      {/* API & Model Card */}
      <div className="space-y-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ImageIcon className="h-4 w-4 text-[var(--accent)]" />
            <span className="text-xs font-semibold text-[var(--text-primary)]">
              接口与模型配置
            </span>
          </div>
          <button
            type="button"
            disabled={testing}
            onClick={() => void handleTestConnection()}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] disabled:opacity-50"
          >
            {testing ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Wifi className="h-3 w-3" />
            )}
            <span>测试连接</span>
          </button>
        </div>

        {/* Protocol Format */}
        <div className="space-y-1.5">
          <label className="block text-[11.5px] font-medium text-[var(--text-primary)]">
            API 协议格式
          </label>
          <CustomSelect
            ariaLabel="图像生成 API 协议格式"
            value={config.apiFormat}
            options={API_FORMAT_OPTIONS}
            onChange={handleFormatChange}
            className="w-full"
          />
        </div>

        {/* Base URL */}
        <div className="space-y-1.5">
          <label className="block text-[11.5px] font-medium text-[var(--text-primary)]">
            API Base URL
          </label>
          <input
            type="text"
            value={config.baseUrl}
            onChange={(e) => {
              setTestResult(null)
              setConfig((prev) => ({ ...prev, baseUrl: e.target.value }))
            }}
            placeholder={IMAGE_GEN_FORMAT_DEFAULTS[config.apiFormat].defaultBaseUrl}
            className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 px-3 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
          />
        </div>

        {/* API Key */}
        <div className="space-y-1.5">
          <label className="block text-[11.5px] font-medium text-[var(--text-primary)]">
            API Key
          </label>
          <div className="relative">
            <input
              type={showApiKey ? 'text' : 'password'}
              value={config.apiKey}
              onChange={(e) => {
                setTestResult(null)
                setConfig((prev) => ({ ...prev, apiKey: e.target.value }))
              }}
              placeholder="sk-... / API Key（本地服务可留空）"
              className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 pl-3 pr-9 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setShowApiKey((v) => !v)}
              aria-label={showApiKey ? '隐藏 API Key' : '显示 API Key'}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              {showApiKey ? (
                <EyeOff className="h-3.5 w-3.5" />
              ) : (
                <Eye className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>

        {/* Model Selector + Fetch + Custom Input */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label className="text-[11.5px] font-medium text-[var(--text-primary)]">
              图像生成模型
            </label>
            <button
              type="button"
              disabled={fetchingModels}
              onClick={() => void handleFetchModels()}
              className="inline-flex h-6 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] disabled:opacity-50"
            >
              {fetchingModels ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Download className="h-3 w-3" />
              )}
              <span>拉取模型列表</span>
            </button>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <CustomSelect
              ariaLabel="从列表选择图像生成模型"
              value={config.model}
              options={modelOptions}
              onChange={(model) => setConfig((prev) => ({ ...prev, model }))}
              placeholder="选择模型"
              className="w-full"
              menuMinWidth={240}
            />
            <input
              type="text"
              value={config.model}
              onChange={(e) =>
                setConfig((prev) => ({ ...prev, model: e.target.value }))
              }
              placeholder="或直接输入自定义模型 ID"
              className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 px-2.5 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
        </div>

        {/* Test Connection Feedback */}
        {testResult && (
          <div
            className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-[11.5px] ${
              testResult.ok
                ? 'border-[var(--status-success)]/35 bg-[var(--status-success)]/10 text-[var(--status-success)]'
                : 'border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)] text-[var(--status-danger)]'
            }`}
          >
            {testResult.ok ? (
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            ) : (
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            )}
            <div className="min-w-0 flex-1 break-words">
              {testResult.message}
              {testResult.latencyMs > 0 && (
                <span className="ml-2 font-mono opacity-80">
                  ({testResult.latencyMs}ms)
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Generation Defaults Card */}
      <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
        <div className="text-xs font-semibold text-[var(--text-primary)]">
          默认生成参数
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <label className="block text-[11px] text-[var(--text-secondary)]">
              默认画质
            </label>
            <CustomSelect
              ariaLabel="默认图像画质"
              value={config.defaultQuality}
              options={QUALITY_OPTIONS}
              onChange={(defaultQuality) =>
                setConfig((prev) => ({ ...prev, defaultQuality }))
              }
              className="w-full"
            />
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] text-[var(--text-secondary)]">
              请求超时时间
            </label>
            <CustomSelect
              ariaLabel="请求超时时间"
              value={String(config.timeoutSeconds)}
              options={TIMEOUT_OPTIONS}
              onChange={(val) =>
                setConfig((prev) => ({ ...prev, timeoutSeconds: Number(val) }))
              }
              className="w-full"
            />
          </div>

          <div className="space-y-1 sm:col-span-2">
            <label className="block text-[11px] text-[var(--text-secondary)]">
              默认保存目录（相对工作区或绝对路径）
            </label>
            <input
              type="text"
              value={config.defaultOutputDir}
              onChange={(e) =>
                setConfig((prev) => ({ ...prev, defaultOutputDir: e.target.value }))
              }
              placeholder="generated-images"
              className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/50 px-2.5 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
        </div>
      </div>

      {/* Footer Save Bar */}
      <div className="flex items-center justify-between gap-3 pt-1">
        <span className="text-[11px] text-[var(--text-muted)]">
          {isDirty ? '● 有未保存的更改' : '✓ 当前配置已保存'}
        </span>
        <button
          type="button"
          disabled={saving}
          onClick={() => void handleSave()}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 text-xs font-medium text-[var(--accent-foreground)] transition-opacity hover:opacity-90 disabled:opacity-60"
        >
          {saving ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Save className="h-3.5 w-3.5" />
          )}
          <span>保存配置</span>
        </button>
      </div>
    </div>
  )
}
