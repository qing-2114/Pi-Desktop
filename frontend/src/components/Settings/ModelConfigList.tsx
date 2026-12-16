import { useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Sparkles,
  Trash2
} from 'lucide-react'
import {
  getModelSupportedThinkingLevels,
  matchOfficialModelPreset
} from '@shared/model-presets'
import type {
  ProviderModelConfig,
  ThinkingLevelMap,
  ThinkingLevelMapKey
} from '@/types/models'

export interface EditableProviderModel extends ProviderModelConfig {
  _key: string
}

const THINKING_TIERS: Array<{
  key: ThinkingLevelMapKey
  label: string
  defaultDisplay: string
}> = [
  { key: 'off', label: '关闭', defaultDisplay: 'off' },
  { key: 'minimal', label: 'Minimal', defaultDisplay: 'minimal' },
  { key: 'low', label: 'Low', defaultDisplay: 'low' },
  { key: 'medium', label: 'Medium', defaultDisplay: 'medium' },
  { key: 'high', label: 'High', defaultDisplay: 'high' },
  { key: 'xhigh', label: 'XHigh', defaultDisplay: 'xhigh' },
  { key: 'max', label: 'Max', defaultDisplay: 'max' }
]

const THINKING_PRESET_VALUES: Array<{
  label: string
  value: string | null | undefined
}> = [
  { label: '不可用', value: null },
  { label: '默认', value: undefined },
  { label: 'none', value: 'none' },
  { label: 'minimal', value: 'minimal' },
  { label: 'low', value: 'low' },
  { label: 'medium', value: 'medium' },
  { label: 'high', value: 'high' },
  { label: 'xhigh', value: 'xhigh' },
  { label: 'max', value: 'max' }
]

interface ToggleSwitchProps {
  checked: boolean
  onChange: (next: boolean) => void
  ariaLabel: string
}

function ToggleSwitch({ checked, onChange, ariaLabel }: ToggleSwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
        checked ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]'
      }`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-[var(--accent-foreground)] shadow-xs transition-transform ${
          checked ? 'translate-x-[18px]' : 'translate-x-[3px]'
        }`}
      />
    </button>
  )
}

function getTierDisplay(
  map: ThinkingLevelMap | undefined,
  key: ThinkingLevelMapKey,
  defaultDisplay: string
): { text: string; muted: boolean } {
  if (!map || !(key in map) || map[key] === undefined) {
    return { text: defaultDisplay, muted: false }
  }
  const val = map[key]
  if (val === null) {
    return { text: '不可用', muted: true }
  }
  return { text: val, muted: false }
}

interface ModelConfigListProps {
  models: EditableProviderModel[]
  expandedKeys: Record<string, boolean>
  onToggleExpand: (key: string) => void
  onChangeModel: (
    key: string,
    updater: (prev: EditableProviderModel) => EditableProviderModel
  ) => void
  onRemoveModel: (key: string) => void
}

export function ModelConfigList({
  models,
  expandedKeys,
  onToggleExpand,
  onChangeModel,
  onRemoveModel
}: ModelConfigListProps) {
  const [thinkingOpenMap, setThinkingOpenMap] = useState<Record<string, boolean>>({})
  const [editingTier, setEditingTier] = useState<{
    modelKey: string
    tierKey: ThinkingLevelMapKey
  } | null>(null)

  if (models.length === 0) {
    return (
      <div className="mt-3 rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)]/30 py-6 text-center text-xs text-[var(--text-muted)]">
        暂无模型配置，可点击右上角「获取模型列表」或「添加模型」
      </div>
    )
  }

  const updateThinkingMapValue = (
    modelKey: string,
    tierKey: ThinkingLevelMapKey,
    value: string | null | undefined
  ) => {
    onChangeModel(modelKey, (prev) => {
      const nextMap: ThinkingLevelMap = { ...(prev.thinkingLevelMap ?? {}) }
      if (value === undefined) {
        delete nextMap[tierKey]
      } else {
        nextMap[tierKey] = value
      }
      return {
        ...prev,
        thinkingLevelMap: Object.keys(nextMap).length > 0 ? nextMap : undefined
      }
    })
  }

  return (
    <div className="mt-3 space-y-2.5">
      {/* Column Labels */}
      <div className="grid grid-cols-[24px_1fr_1fr_28px] items-center gap-2 text-[11px] font-medium text-[var(--text-secondary)]">
        <span />
        <span>
          模型 ID <span className="text-red-500">*</span>
        </span>
        <span>
          显示名称 <span className="text-red-500">*</span>
        </span>
        <span />
      </div>

      {/* Expandable Model Rows */}
      <div className="space-y-2">
        {models.map((m) => {
          const isExpanded = Boolean(expandedKeys[m._key])
          const isThinkingSectionOpen = Boolean(thinkingOpenMap[m._key])
          const supportsImage = Boolean(m.inputModalities?.includes('image'))
          const matchedPreset = m.id.trim()
            ? matchOfficialModelPreset(m.id)
            : null
          const supportedThinking = getModelSupportedThinkingLevels(m)

          return (
            <div key={m._key} className="space-y-2">
              {/* Primary Row: Chevron + Model ID + Display Name + Delete */}
              <div className="grid grid-cols-[24px_1fr_1fr_28px] items-center gap-2">
                <button
                  type="button"
                  onClick={() => onToggleExpand(m._key)}
                  aria-expanded={isExpanded}
                  aria-label={isExpanded ? '收起模型配置' : '展开模型配置'}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
                >
                  {isExpanded ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                </button>

                <input
                  type="text"
                  value={m.id}
                  onChange={(e) => {
                    const nextId = e.target.value
                    onChangeModel(m._key, (prev) => ({
                      ...prev,
                      id: nextId,
                      name: prev.name === prev.id || !prev.name ? nextId : prev.name
                    }))
                  }}
                  placeholder="例如: gpt-4.1"
                  className="h-8.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 font-mono text-xs text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                />

                <input
                  type="text"
                  value={m.name}
                  onChange={(e) => {
                    const nextName = e.target.value
                    onChangeModel(m._key, (prev) => ({ ...prev, name: nextName }))
                  }}
                  placeholder="显示名称"
                  className="h-8.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                />

                <button
                  type="button"
                  onClick={() => onRemoveModel(m._key)}
                  aria-label={`移除模型 ${m.name || m.id}`}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--status-danger)]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>

              {/* Expanded Detail Panel */}
              {isExpanded && (
                <div className="ml-3 border-l border-[var(--border-subtle)] pl-5 pb-2 pt-1 space-y-3.5 animate-fade-in-up">
                  {/* Capability Switches + Official Preset Match */}
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-5">
                      <div className="flex items-center gap-2.5">
                        <span className="text-xs text-[var(--text-primary)]">
                          支持扩展思考
                        </span>
                        <ToggleSwitch
                          checked={m.reasoning}
                          ariaLabel="支持扩展思考"
                          onChange={(nextReasoning) => {
                            onChangeModel(m._key, (prev) => ({
                              ...prev,
                              reasoning: nextReasoning
                            }))
                          }}
                        />
                      </div>

                      <div className="flex items-center gap-2.5">
                        <span className="text-xs text-[var(--text-primary)]">
                          支持图片输入
                        </span>
                        <ToggleSwitch
                          checked={supportsImage}
                          ariaLabel="支持图片输入"
                          onChange={(nextImage) => {
                            onChangeModel(m._key, (prev) => ({
                              ...prev,
                              inputModalities: nextImage ? ['text', 'image'] : ['text']
                            }))
                          }}
                        />
                      </div>
                    </div>

                    {matchedPreset && (
                      <button
                        type="button"
                        onClick={() => {
                          onChangeModel(m._key, (prev) => ({
                            ...prev,
                            name:
                              !prev.name.trim() || prev.name.trim() === prev.id.trim()
                                ? matchedPreset.name ?? prev.name
                                : prev.name,
                            contextWindow: matchedPreset.contextWindow,
                            maxTokens: matchedPreset.maxTokens,
                            reasoning: matchedPreset.reasoning,
                            inputModalities: matchedPreset.supportsImage
                              ? ['text', 'image']
                              : ['text'],
                            thinkingLevelMap: matchedPreset.thinkingLevelMap
                              ? { ...matchedPreset.thinkingLevelMap }
                              : undefined
                          }))
                        }}
                        title="按官网文档填充上下文窗口、最大输出 Token、思考档位与图片支持"
                        className="inline-flex h-6.5 items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                      >
                        <Sparkles className="h-3 w-3" />
                        <span>匹配官网参数</span>
                      </button>
                    )}
                  </div>

                  {/* Context Window & Max Output Tokens */}
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="mb-1.5 block text-[11.5px] text-[var(--text-secondary)]">
                        上下文长度 <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="number"
                        min={1024}
                        step={1000}
                        value={m.contextWindow ?? 128000}
                        onChange={(e) => {
                          const parsed = Number.parseInt(e.target.value, 10)
                          onChangeModel(m._key, (prev) => ({
                            ...prev,
                            contextWindow:
                              Number.isFinite(parsed) && parsed > 0 ? parsed : 0
                          }))
                        }}
                        className="h-8.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
                      />
                    </div>

                    <div>
                      <label className="mb-1.5 block text-[11.5px] text-[var(--text-secondary)]">
                        最大输出 Token 数 <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="number"
                        min={256}
                        step={1024}
                        value={m.maxTokens ?? 16384}
                        onChange={(e) => {
                          const parsed = Number.parseInt(e.target.value, 10)
                          onChangeModel(m._key, (prev) => ({
                            ...prev,
                            maxTokens:
                              Number.isFinite(parsed) && parsed > 0 ? parsed : 0
                          }))
                        }}
                        className="h-8.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
                      />
                    </div>
                  </div>

                  {/* Collapsible Thinking Level Mapping */}
                  {m.reasoning && (
                    <div className="space-y-2">
                      <button
                        type="button"
                        onClick={() =>
                          setThinkingOpenMap((prev) => ({
                            ...prev,
                            [m._key]: !prev[m._key]
                          }))
                        }
                        className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
                      >
                        <span>思考档位</span>
                        <span className="font-mono text-[10.5px] font-normal text-[var(--text-muted)]">
                          ({supportedThinking.join(' / ')})
                        </span>
                        {isThinkingSectionOpen ? (
                          <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                      </button>

                      {isThinkingSectionOpen && (
                        <div className="divide-y divide-[var(--border-subtle)] overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/55">
                          {THINKING_TIERS.map((tier) => {
                            const display = getTierDisplay(
                              m.thinkingLevelMap,
                              tier.key,
                              tier.defaultDisplay
                            )
                            const isTierEditing =
                              editingTier?.modelKey === m._key &&
                              editingTier?.tierKey === tier.key
                            const currentVal = m.thinkingLevelMap?.[tier.key]

                            return (
                              <div key={tier.key}>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setEditingTier(
                                      isTierEditing
                                        ? null
                                        : { modelKey: m._key, tierKey: tier.key }
                                    )
                                  }
                                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-xs transition-colors hover:bg-[var(--bg-surface)]"
                                >
                                  <span className="text-[var(--text-primary)]">
                                    {tier.label}
                                  </span>
                                  <span className="inline-flex items-center gap-1.5">
                                    <span
                                      className={`font-mono text-[11.5px] ${
                                        display.muted
                                          ? 'text-[var(--text-muted)]'
                                          : 'text-[var(--text-secondary)]'
                                      }`}
                                    >
                                      {display.text}
                                    </span>
                                    <ChevronRight
                                      className={`h-3.5 w-3.5 text-[var(--text-muted)] transition-transform ${
                                        isTierEditing ? 'rotate-90' : ''
                                      }`}
                                    />
                                  </span>
                                </button>

                                {isTierEditing && (
                                  <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 space-y-2">
                                    <div className="flex flex-wrap gap-1.5">
                                      {THINKING_PRESET_VALUES.map((preset) => {
                                        const isSelected =
                                          preset.value === undefined
                                            ? !(
                                                m.thinkingLevelMap &&
                                                tier.key in m.thinkingLevelMap
                                              )
                                            : currentVal === preset.value
                                        return (
                                          <button
                                            key={preset.label}
                                            type="button"
                                            onClick={() => {
                                              updateThinkingMapValue(
                                                m._key,
                                                tier.key,
                                                preset.value
                                              )
                                              setEditingTier(null)
                                            }}
                                            className={`rounded-md border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                                              isSelected
                                                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                                                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                                            }`}
                                          >
                                            {preset.label}
                                          </button>
                                        )
                                      })}
                                    </div>
                                    <div className="flex items-center gap-2">
                                      <input
                                        type="text"
                                        value={
                                          typeof currentVal === 'string'
                                            ? currentVal
                                            : ''
                                        }
                                        onChange={(e) => {
                                          const v = e.target.value.trim()
                                          updateThinkingMapValue(
                                            m._key,
                                            tier.key,
                                            v ? v : undefined
                                          )
                                        }}
                                        placeholder="或输入自定义档位值（如 reasoning_effort 字符串）"
                                        className="h-7 flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 font-mono text-[11px] text-[var(--text-primary)] placeholder:font-sans placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] focus:outline-none"
                                      />
                                      <button
                                        type="button"
                                        onClick={() => setEditingTier(null)}
                                        className="h-7 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]"
                                      >
                                        完成
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
