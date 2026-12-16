import type {
  ProviderModelConfig,
  ThinkingLevel,
  ThinkingLevelMap
} from './models'

export type OfficialModelVendor =
  | 'openai'
  | 'anthropic'
  | 'glm'
  | 'qwen'
  | 'deepseek'
  | 'google'

export interface OfficialModelPreset {
  vendor: OfficialModelVendor
  name?: string
  contextWindow: number
  maxTokens: number
  reasoning: boolean
  supportsImage: boolean
  thinkingLevelMap?: ThinkingLevelMap
}

export interface MatchedOfficialModelPreset extends OfficialModelPreset {
  matchedBy: 'exact' | 'normalized' | 'pattern'
}

// ============================================================================
// Reusable Thinking Level Maps
// ============================================================================
// Semantics (aligned with @earendil-works/pi-ai & ModelThinkingControl):
// - `null`: tier is NOT supported by the model (hidden in slider, shown as 不可用)
// - string: explicit wire value sent to the provider (e.g. 'none', 'low', 'xhigh', 'max')
// - omitted (`undefined`): tier is supported with default behavior (for `off`,
//   disables thinking without sending a reasoning_effort string on chat-completions)

/** Off via 'none' + low / medium / high / xhigh / max (GPT-5.6 Luna/Sol/Terra, GPT-6 Sol/Luna, GPT-6.1 Terra) */
const MAP_NONE_LOW_TO_MAX: ThinkingLevelMap = {
  off: 'none',
  minimal: null,
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  max: 'max'
}

/** Forced reasoning: low / medium / high / xhigh / max (GPT-6 Astra, GPT-6.1/6.2 Sol, GPT-6.3 Astra, Claude Fable 5, Claude Opus/Sonnet 5.5) */
const MAP_LOW_TO_MAX: ThinkingLevelMap = {
  off: null,
  minimal: null,
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  max: 'max'
}

/** Off via 'none' + low / medium / high / xhigh (GPT-5.2, GPT-5.3 Codex, GPT-5.4, GPT-5.5) */
const MAP_NONE_LOW_TO_XHIGH: ThinkingLevelMap = {
  off: 'none',
  minimal: null,
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  max: null
}

/** Forced reasoning: low / medium / high / xhigh (GPT-5.1 Codex Max, GPT-5.2 Codex, Gemini 4 Neon/Hydrogen) */
const MAP_LOW_TO_XHIGH: ThinkingLevelMap = {
  off: null,
  minimal: null,
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  max: null
}

/** Forced reasoning: medium / high / xhigh (GPT-5.2 Pro, GPT-5.4 Pro, GPT-5.5 Pro) */
const MAP_MEDIUM_TO_XHIGH: ThinkingLevelMap = {
  off: null,
  minimal: null,
  low: null,
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  max: null
}

/** Off via 'none' + low / medium / high (GPT-5.1) */
const MAP_NONE_LOW_TO_HIGH: ThinkingLevelMap = {
  off: 'none',
  minimal: null,
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: null,
  max: null
}

/** Forced reasoning: minimal / low / medium / high (GPT-5, GPT-5 Mini/Nano, Gemini 3/3.5/3.6 Flash, Gemini 2.5 Pro) */
const MAP_MINIMAL_TO_HIGH: ThinkingLevelMap = {
  off: null,
  minimal: 'minimal',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: null,
  max: null
}

/** Forced reasoning: low / medium / high (o1, o3, o3-mini, o3-pro, o4-mini, GPT-5.1 Codex, Gemini 3.1 Pro, Gemini 3.7/3.8 Flash, Gemini 4 Argon/Carbon) */
const MAP_LOW_TO_HIGH: ThinkingLevelMap = {
  off: null,
  minimal: null,
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: null,
  max: null
}

/** Forced reasoning: high only (GPT-5 Pro, DeepSeek R1 / Reasoner) */
const MAP_HIGH_ONLY: ThinkingLevelMap = {
  off: null,
  minimal: null,
  low: null,
  medium: null,
  high: 'high',
  xhigh: null,
  max: null
}

/** Forced reasoning: medium only (o1-mini, GLM-Z1) */
const MAP_MEDIUM_ONLY: ThinkingLevelMap = {
  off: null,
  minimal: null,
  low: null,
  medium: 'medium',
  high: null,
  xhigh: null,
  max: null
}

/** Toggleable off + low / medium / high / xhigh / max (Claude Opus 4.7/4.8/5, Sonnet 5, Haiku 5.5) */
const MAP_TOGGLE_LOW_TO_MAX: ThinkingLevelMap = {
  minimal: null,
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  max: 'max'
}

/** Toggleable off + low / medium / high / max (Claude Opus 4.6, Sonnet 4.6) */
const MAP_TOGGLE_LOW_HIGH_MAX: ThinkingLevelMap = {
  minimal: null,
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: null,
  max: 'max'
}

/** Toggleable off + minimal / low / medium / high (Claude 3.7/4/4.5, Gemini 2.5 Flash, Qwen 3/3.5/3.6/3.7) */
const MAP_TOGGLE_MINIMAL_TO_HIGH: ThinkingLevelMap = {
  minimal: 'minimal',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: null,
  max: null
}

/** Toggleable off + medium (binary thinking on/off: GLM-4.5/4.6/4.7/5, DeepSeek V3.1/V3.2) */
const MAP_TOGGLE_BINARY: ThinkingLevelMap = {
  minimal: null,
  low: null,
  medium: 'medium',
  high: null,
  xhigh: null,
  max: null
}

/** Forced reasoning: low / high / max (GLM-5.3, GLM-5.3-Flash, GLM-5.4) */
const MAP_GLM_LOW_HIGH_MAX: ThinkingLevelMap = {
  off: null,
  minimal: null,
  low: 'low',
  medium: null,
  high: 'high',
  xhigh: null,
  max: 'max'
}

/** Off via 'none' + high / max (GLM-5.2) */
const MAP_GLM_NONE_HIGH_MAX: ThinkingLevelMap = {
  off: 'none',
  minimal: null,
  low: null,
  medium: null,
  high: 'high',
  xhigh: null,
  max: 'max'
}

/** Toggleable off + high / max (GLM-5.1, DeepSeek V4 Pro) */
const MAP_TOGGLE_HIGH_MAX: ThinkingLevelMap = {
  minimal: null,
  low: null,
  medium: null,
  high: 'high',
  xhigh: null,
  max: 'max'
}

/** Toggleable off + low / high / max (DeepSeek Flash / V4.1 Flash / V4 Flash) */
const MAP_TOGGLE_LOW_HIGH_MAX_DS: ThinkingLevelMap = {
  minimal: null,
  low: 'low',
  medium: null,
  high: 'high',
  xhigh: null,
  max: 'max'
}

/** Off via 'none' + low / high / xhigh (Qwen4 Max / Qwen4-35B) */
const MAP_QWEN4_EFFORT: ThinkingLevelMap = {
  off: 'none',
  minimal: null,
  low: 'low',
  medium: null,
  high: 'high',
  xhigh: 'xhigh',
  max: null
}

/** Toggleable off + low / medium / xhigh (Qwen3.8 Max / Flash) */
const MAP_QWEN38_EFFORT: ThinkingLevelMap = {
  minimal: null,
  low: 'low',
  medium: 'medium',
  high: null,
  xhigh: 'xhigh',
  max: null
}

/** Gemma 4: MINIMAL / HIGH */
const MAP_GEMMA4: ThinkingLevelMap = {
  off: null,
  minimal: 'MINIMAL',
  low: null,
  medium: null,
  high: 'HIGH',
  xhigh: null,
  max: null
}

// ============================================================================
// Exact Official Model Presets (Normalized lowercase IDs)
// ============================================================================

const EXACT_PRESETS: Record<string, OfficialModelPreset> = {
  // --------------------------------------------------------------------------
  // OpenAI (https://platform.openai.com/docs/models)
  // --------------------------------------------------------------------------
  'gpt-6.3-astra': {
    vendor: 'openai',
    name: 'GPT-6.3 Astra',
    contextWindow: 1050000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_MAX
  },
  'gpt-6.2-astra': {
    vendor: 'openai',
    name: 'GPT-6.2 Astra',
    contextWindow: 1050000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_MAX
  },
  'gpt-6.2-astra-healthcare': {
    vendor: 'openai',
    name: 'GPT-6.2 Astra Healthcare',
    contextWindow: 1050000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_MAX
  },
  'gpt-6.2-sol': {
    vendor: 'openai',
    name: 'GPT-6.2 Sol',
    contextWindow: 1050000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_MAX
  },
  'gpt-6.2-sol-healthcare': {
    vendor: 'openai',
    name: 'GPT-6.2 Sol Healthcare',
    contextWindow: 1050000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_MAX
  },
  'gpt-6.1-sol': {
    vendor: 'openai',
    name: 'GPT-6.1 Sol',
    contextWindow: 1050000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_MAX
  },
  'gpt-6.1-sol-healthcare': {
    vendor: 'openai',
    name: 'GPT-6.1 Sol Healthcare',
    contextWindow: 1050000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_MAX
  },
  'gpt-6.1-terra': {
    vendor: 'openai',
    name: 'GPT-6.1 Terra',
    contextWindow: 1050000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_NONE_LOW_TO_MAX
  },
  'gpt-6-astra': {
    vendor: 'openai',
    name: 'GPT-6 Astra',
    contextWindow: 1050000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_MAX
  },
  'gpt-6-astra-healthcare': {
    vendor: 'openai',
    name: 'GPT-6 Astra Healthcare',
    contextWindow: 1050000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_MAX
  },
  'gpt-6-cyber': {
    vendor: 'openai',
    name: 'GPT-6 Cyber',
    contextWindow: 1050000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_MAX
  },
  'gpt-6-sol': {
    vendor: 'openai',
    name: 'GPT-6 Sol',
    contextWindow: 1050000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_NONE_LOW_TO_MAX
  },
  'gpt-6-luna': {
    vendor: 'openai',
    name: 'GPT-6 Luna',
    contextWindow: 1050000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_NONE_LOW_TO_MAX
  },
  'gpt-5.6-sol': {
    vendor: 'openai',
    name: 'GPT-5.6 Sol',
    contextWindow: 1050000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_NONE_LOW_TO_MAX
  },
  'gpt-5.6-terra': {
    vendor: 'openai',
    name: 'GPT-5.6 Terra',
    contextWindow: 1050000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_NONE_LOW_TO_MAX
  },
  'gpt-5.6-luna': {
    vendor: 'openai',
    name: 'GPT-5.6 Luna',
    contextWindow: 1050000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_NONE_LOW_TO_MAX
  },
  'gpt-5.6-cyber': {
    vendor: 'openai',
    name: 'GPT-5.6 Cyber',
    contextWindow: 400000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_MAX
  },
  'gpt-5.5': {
    vendor: 'openai',
    name: 'GPT-5.5',
    contextWindow: 1050000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_NONE_LOW_TO_XHIGH
  },
  'gpt-5.5-pro': {
    vendor: 'openai',
    name: 'GPT-5.5 Pro',
    contextWindow: 1050000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_MEDIUM_TO_XHIGH
  },
  'gpt-5.4': {
    vendor: 'openai',
    name: 'GPT-5.4',
    contextWindow: 1050000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_NONE_LOW_TO_XHIGH
  },
  'gpt-5.4-pro': {
    vendor: 'openai',
    name: 'GPT-5.4 Pro',
    contextWindow: 1050000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_MEDIUM_TO_XHIGH
  },
  'gpt-5.4-mini': {
    vendor: 'openai',
    name: 'GPT-5.4 mini',
    contextWindow: 400000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_NONE_LOW_TO_XHIGH
  },
  'gpt-5.4-nano': {
    vendor: 'openai',
    name: 'GPT-5.4 nano',
    contextWindow: 400000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_NONE_LOW_TO_XHIGH
  },
  'gpt-5.3-codex': {
    vendor: 'openai',
    name: 'GPT-5.3 Codex',
    contextWindow: 400000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_NONE_LOW_TO_XHIGH
  },
  'gpt-5.3-chat': {
    vendor: 'openai',
    name: 'GPT-5.3 Chat',
    contextWindow: 128000,
    maxTokens: 16384,
    reasoning: false,
    supportsImage: true
  },
  'gpt-5.2': {
    vendor: 'openai',
    name: 'GPT-5.2',
    contextWindow: 400000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_NONE_LOW_TO_XHIGH
  },
  'gpt-5.2-pro': {
    vendor: 'openai',
    name: 'GPT-5.2 Pro',
    contextWindow: 400000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_MEDIUM_TO_XHIGH
  },
  'gpt-5.2-codex': {
    vendor: 'openai',
    name: 'GPT-5.2 Codex',
    contextWindow: 400000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_XHIGH
  },
  'gpt-5.2-chat': {
    vendor: 'openai',
    name: 'GPT-5.2 Chat',
    contextWindow: 128000,
    maxTokens: 16384,
    reasoning: false,
    supportsImage: true
  },
  'gpt-5.1': {
    vendor: 'openai',
    name: 'GPT-5.1',
    contextWindow: 400000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_NONE_LOW_TO_HIGH
  },
  'gpt-5.1-codex': {
    vendor: 'openai',
    name: 'GPT-5.1 Codex',
    contextWindow: 400000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_HIGH
  },
  'gpt-5.1-codex-max': {
    vendor: 'openai',
    name: 'GPT-5.1 Codex Max',
    contextWindow: 400000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_XHIGH
  },
  'gpt-5.1-codex-mini': {
    vendor: 'openai',
    name: 'GPT-5.1 Codex Mini',
    contextWindow: 400000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_HIGH
  },
  'gpt-5': {
    vendor: 'openai',
    name: 'GPT-5',
    contextWindow: 400000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_MINIMAL_TO_HIGH
  },
  'gpt-5-mini': {
    vendor: 'openai',
    name: 'GPT-5 Mini',
    contextWindow: 400000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_MINIMAL_TO_HIGH
  },
  'gpt-5-nano': {
    vendor: 'openai',
    name: 'GPT-5 Nano',
    contextWindow: 400000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_MINIMAL_TO_HIGH
  },
  'gpt-5-pro': {
    vendor: 'openai',
    name: 'GPT-5 Pro',
    contextWindow: 400000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_HIGH_ONLY
  },
  'gpt-5-chat': {
    vendor: 'openai',
    name: 'GPT-5 Chat',
    contextWindow: 128000,
    maxTokens: 16384,
    reasoning: false,
    supportsImage: true
  },
  'gpt-daybreak-blue': {
    vendor: 'openai',
    name: 'Daybreak Blue',
    contextWindow: 1050000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_NONE_LOW_TO_MAX
  },
  'gpt-daybreak-red': {
    vendor: 'openai',
    name: 'Daybreak Red',
    contextWindow: 400000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_NONE_LOW_TO_MAX
  },
  'o4-mini': {
    vendor: 'openai',
    name: 'o4-mini',
    contextWindow: 200000,
    maxTokens: 100000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_HIGH
  },
  'o4-mini-deep-research': {
    vendor: 'openai',
    name: 'o4-mini Deep Research',
    contextWindow: 200000,
    maxTokens: 100000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_HIGH
  },
  o3: {
    vendor: 'openai',
    name: 'o3',
    contextWindow: 200000,
    maxTokens: 100000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_HIGH
  },
  'o3-pro': {
    vendor: 'openai',
    name: 'o3-pro',
    contextWindow: 200000,
    maxTokens: 100000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_HIGH
  },
  'o3-mini': {
    vendor: 'openai',
    name: 'o3-mini',
    contextWindow: 200000,
    maxTokens: 100000,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_LOW_TO_HIGH
  },
  'o3-deep-research': {
    vendor: 'openai',
    name: 'o3 Deep Research',
    contextWindow: 200000,
    maxTokens: 100000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_HIGH
  },
  o1: {
    vendor: 'openai',
    name: 'o1',
    contextWindow: 200000,
    maxTokens: 100000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_HIGH
  },
  'o1-pro': {
    vendor: 'openai',
    name: 'o1-pro',
    contextWindow: 200000,
    maxTokens: 100000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_HIGH
  },
  'o1-mini': {
    vendor: 'openai',
    name: 'o1-mini',
    contextWindow: 128000,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_MEDIUM_ONLY
  },
  'codex-mini': {
    vendor: 'openai',
    name: 'Codex Mini',
    contextWindow: 200000,
    maxTokens: 100000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_HIGH
  },
  'gpt-4.1': {
    vendor: 'openai',
    name: 'GPT-4.1',
    contextWindow: 1047576,
    maxTokens: 32768,
    reasoning: false,
    supportsImage: true
  },
  'gpt-4.1-mini': {
    vendor: 'openai',
    name: 'GPT-4.1 mini',
    contextWindow: 1047576,
    maxTokens: 32768,
    reasoning: false,
    supportsImage: true
  },
  'gpt-4.1-nano': {
    vendor: 'openai',
    name: 'GPT-4.1 nano',
    contextWindow: 1047576,
    maxTokens: 32768,
    reasoning: false,
    supportsImage: true
  },
  'gpt-4o': {
    vendor: 'openai',
    name: 'GPT-4o',
    contextWindow: 128000,
    maxTokens: 16384,
    reasoning: false,
    supportsImage: true
  },
  'gpt-4o-mini': {
    vendor: 'openai',
    name: 'GPT-4o mini',
    contextWindow: 128000,
    maxTokens: 16384,
    reasoning: false,
    supportsImage: true
  },
  'chatgpt-4o': {
    vendor: 'openai',
    name: 'ChatGPT-4o',
    contextWindow: 128000,
    maxTokens: 16384,
    reasoning: false,
    supportsImage: true
  },
  'gpt-4-turbo': {
    vendor: 'openai',
    name: 'GPT-4 Turbo',
    contextWindow: 128000,
    maxTokens: 4096,
    reasoning: false,
    supportsImage: true
  },
  'gpt-3.5-turbo': {
    vendor: 'openai',
    name: 'GPT-3.5 Turbo',
    contextWindow: 16385,
    maxTokens: 4096,
    reasoning: false,
    supportsImage: false
  },

  // --------------------------------------------------------------------------
  // Anthropic (https://docs.anthropic.com/en/docs/about-claude/models/overview)
  // --------------------------------------------------------------------------
  'claude-fable-5-2': {
    vendor: 'anthropic',
    name: 'Claude Fable 5.2',
    contextWindow: 1000000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_MAX
  },
  'claude-fable-5-1': {
    vendor: 'anthropic',
    name: 'Claude Fable 5.1',
    contextWindow: 1000000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_MAX
  },
  'claude-fable-5': {
    vendor: 'anthropic',
    name: 'Claude Fable 5',
    contextWindow: 1000000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_MAX
  },
  'claude-opus-5-5': {
    vendor: 'anthropic',
    name: 'Claude Opus 5.5',
    contextWindow: 1000000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_MAX
  },
  'claude-sonnet-5-5': {
    vendor: 'anthropic',
    name: 'Claude Sonnet 5.5',
    contextWindow: 1000000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_MAX
  },
  'claude-haiku-5-5': {
    vendor: 'anthropic',
    name: 'Claude Haiku 5.5',
    contextWindow: 1000000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_LOW_TO_MAX
  },
  'claude-opus-5': {
    vendor: 'anthropic',
    name: 'Claude Opus 5',
    contextWindow: 1000000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_LOW_TO_MAX
  },
  'claude-sonnet-5': {
    vendor: 'anthropic',
    name: 'Claude Sonnet 5',
    contextWindow: 1000000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_LOW_TO_MAX
  },
  'claude-opus-4-8': {
    vendor: 'anthropic',
    name: 'Claude Opus 4.8',
    contextWindow: 1000000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_LOW_TO_MAX
  },
  'claude-opus-4-7': {
    vendor: 'anthropic',
    name: 'Claude Opus 4.7',
    contextWindow: 1000000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_LOW_TO_MAX
  },
  'claude-opus-4-6': {
    vendor: 'anthropic',
    name: 'Claude Opus 4.6',
    contextWindow: 1000000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_LOW_HIGH_MAX
  },
  'claude-sonnet-4-6': {
    vendor: 'anthropic',
    name: 'Claude Sonnet 4.6',
    contextWindow: 1000000,
    maxTokens: 128000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_LOW_HIGH_MAX
  },
  'claude-opus-4-5': {
    vendor: 'anthropic',
    name: 'Claude Opus 4.5',
    contextWindow: 200000,
    maxTokens: 64000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'claude-sonnet-4-5': {
    vendor: 'anthropic',
    name: 'Claude Sonnet 4.5',
    contextWindow: 200000,
    maxTokens: 64000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'claude-haiku-4-5': {
    vendor: 'anthropic',
    name: 'Claude Haiku 4.5',
    contextWindow: 200000,
    maxTokens: 64000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'claude-opus-4-1': {
    vendor: 'anthropic',
    name: 'Claude Opus 4.1',
    contextWindow: 200000,
    maxTokens: 32000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'claude-opus-4': {
    vendor: 'anthropic',
    name: 'Claude Opus 4',
    contextWindow: 200000,
    maxTokens: 32000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'claude-sonnet-4': {
    vendor: 'anthropic',
    name: 'Claude Sonnet 4',
    contextWindow: 200000,
    maxTokens: 64000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'claude-3-7-sonnet': {
    vendor: 'anthropic',
    name: 'Claude 3.7 Sonnet',
    contextWindow: 200000,
    maxTokens: 64000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'claude-3-5-sonnet': {
    vendor: 'anthropic',
    name: 'Claude 3.5 Sonnet',
    contextWindow: 200000,
    maxTokens: 8192,
    reasoning: false,
    supportsImage: true
  },
  'claude-3-5-haiku': {
    vendor: 'anthropic',
    name: 'Claude 3.5 Haiku',
    contextWindow: 200000,
    maxTokens: 8192,
    reasoning: false,
    supportsImage: true
  },
  'claude-3-opus': {
    vendor: 'anthropic',
    name: 'Claude 3 Opus',
    contextWindow: 200000,
    maxTokens: 4096,
    reasoning: false,
    supportsImage: true
  },
  'claude-3-sonnet': {
    vendor: 'anthropic',
    name: 'Claude 3 Sonnet',
    contextWindow: 200000,
    maxTokens: 4096,
    reasoning: false,
    supportsImage: true
  },
  'claude-3-haiku': {
    vendor: 'anthropic',
    name: 'Claude 3 Haiku',
    contextWindow: 200000,
    maxTokens: 4096,
    reasoning: false,
    supportsImage: true
  },

  // --------------------------------------------------------------------------
  // GLM / Zhipu AI / Z.ai (https://docs.bigmodel.cn / https://docs.z.ai)
  // --------------------------------------------------------------------------
  'glm-5.4': {
    vendor: 'glm',
    name: 'GLM-5.4',
    contextWindow: 1048576,
    maxTokens: 131072,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_GLM_LOW_HIGH_MAX
  },
  'glm-5.3': {
    vendor: 'glm',
    name: 'GLM-5.3',
    contextWindow: 1000000,
    maxTokens: 131072,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_GLM_LOW_HIGH_MAX
  },
  'glm-5.3-highspeed': {
    vendor: 'glm',
    name: 'GLM-5.3 Highspeed',
    contextWindow: 1000000,
    maxTokens: 131072,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_GLM_LOW_HIGH_MAX
  },
  'glm-5.3-prime': {
    vendor: 'glm',
    name: 'GLM-5.3 Prime',
    contextWindow: 1000000,
    maxTokens: 131072,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_GLM_LOW_HIGH_MAX
  },
  'glm-5.3-flash': {
    vendor: 'glm',
    name: 'GLM-5.3-Flash',
    contextWindow: 1000000,
    maxTokens: 131072,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_GLM_LOW_HIGH_MAX
  },
  'glm-5.3-flashx': {
    vendor: 'glm',
    name: 'GLM-5.3-FlashX',
    contextWindow: 1000000,
    maxTokens: 131072,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_GLM_LOW_HIGH_MAX
  },
  'glm-5.3-flashx-legal': {
    vendor: 'glm',
    name: 'GLM-5.3-FlashX Legal',
    contextWindow: 1000000,
    maxTokens: 131072,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_GLM_LOW_HIGH_MAX
  },
  'glm-5.2': {
    vendor: 'glm',
    name: 'GLM-5.2',
    contextWindow: 1000000,
    maxTokens: 131072,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_GLM_NONE_HIGH_MAX
  },
  'glm-5.2-highspeed': {
    vendor: 'glm',
    name: 'GLM-5.2 Highspeed',
    contextWindow: 1000000,
    maxTokens: 131072,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_GLM_NONE_HIGH_MAX
  },
  'glm-5.1': {
    vendor: 'glm',
    name: 'GLM-5.1',
    contextWindow: 202752,
    maxTokens: 131072,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_HIGH_MAX
  },
  'glm-5': {
    vendor: 'glm',
    name: 'GLM-5',
    contextWindow: 202752,
    maxTokens: 131072,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_BINARY
  },
  'glm-5-turbo': {
    vendor: 'glm',
    name: 'GLM-5-Turbo',
    contextWindow: 202752,
    maxTokens: 131072,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_BINARY
  },
  'glm-5v-turbo': {
    vendor: 'glm',
    name: 'GLM-5V-Turbo',
    contextWindow: 202752,
    maxTokens: 131072,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_BINARY
  },
  'glm-4.7': {
    vendor: 'glm',
    name: 'GLM-4.7',
    contextWindow: 202752,
    maxTokens: 131072,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_BINARY
  },
  'glm-4.7-flash': {
    vendor: 'glm',
    name: 'GLM-4.7-Flash',
    contextWindow: 200000,
    maxTokens: 131072,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_BINARY
  },
  'glm-4.7-flashx': {
    vendor: 'glm',
    name: 'GLM-4.7-FlashX',
    contextWindow: 200000,
    maxTokens: 131072,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_BINARY
  },
  'glm-4.6': {
    vendor: 'glm',
    name: 'GLM-4.6',
    contextWindow: 202752,
    maxTokens: 131072,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_BINARY
  },
  'glm-4.6v': {
    vendor: 'glm',
    name: 'GLM-4.6V',
    contextWindow: 131072,
    maxTokens: 32768,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_BINARY
  },
  'glm-4.6v-flash': {
    vendor: 'glm',
    name: 'GLM-4.6V-Flash',
    contextWindow: 131072,
    maxTokens: 32768,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_BINARY
  },
  'glm-4.5': {
    vendor: 'glm',
    name: 'GLM-4.5',
    contextWindow: 131072,
    maxTokens: 98304,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_BINARY
  },
  'glm-4.5-x': {
    vendor: 'glm',
    name: 'GLM-4.5-X',
    contextWindow: 131072,
    maxTokens: 98304,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_BINARY
  },
  'glm-4.5-air': {
    vendor: 'glm',
    name: 'GLM-4.5-Air',
    contextWindow: 131072,
    maxTokens: 98304,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_BINARY
  },
  'glm-4.5-airx': {
    vendor: 'glm',
    name: 'GLM-4.5-AirX',
    contextWindow: 131072,
    maxTokens: 98304,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_BINARY
  },
  'glm-4.5-flash': {
    vendor: 'glm',
    name: 'GLM-4.5-Flash',
    contextWindow: 131072,
    maxTokens: 98304,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_BINARY
  },
  'glm-4.5v': {
    vendor: 'glm',
    name: 'GLM-4.5V',
    contextWindow: 65536,
    maxTokens: 16384,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_BINARY
  },
  'glm-4.1v-thinking-flash': {
    vendor: 'glm',
    name: 'GLM-4.1V-Thinking-Flash',
    contextWindow: 65536,
    maxTokens: 16384,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_MEDIUM_ONLY
  },
  'glm-4.1v-thinking-flashx': {
    vendor: 'glm',
    name: 'GLM-4.1V-Thinking-FlashX',
    contextWindow: 65536,
    maxTokens: 16384,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_MEDIUM_ONLY
  },
  'glm-z1-air': {
    vendor: 'glm',
    name: 'GLM-Z1-Air',
    contextWindow: 131072,
    maxTokens: 32768,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_MEDIUM_ONLY
  },
  'glm-z1-airx': {
    vendor: 'glm',
    name: 'GLM-Z1-AirX',
    contextWindow: 32768,
    maxTokens: 32768,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_MEDIUM_ONLY
  },
  'glm-z1-flash': {
    vendor: 'glm',
    name: 'GLM-Z1-Flash',
    contextWindow: 131072,
    maxTokens: 32768,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_MEDIUM_ONLY
  },
  'glm-z1-rumination': {
    vendor: 'glm',
    name: 'GLM-Z1-Rumination',
    contextWindow: 131072,
    maxTokens: 32768,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_MEDIUM_ONLY
  },
  'glm-4-long': {
    vendor: 'glm',
    name: 'GLM-4-Long',
    contextWindow: 1000000,
    maxTokens: 4096,
    reasoning: false,
    supportsImage: false
  },
  'glm-4-plus': {
    vendor: 'glm',
    name: 'GLM-4-Plus',
    contextWindow: 131072,
    maxTokens: 4096,
    reasoning: false,
    supportsImage: false
  },
  'glm-4-air': {
    vendor: 'glm',
    name: 'GLM-4-Air',
    contextWindow: 131072,
    maxTokens: 4096,
    reasoning: false,
    supportsImage: false
  },
  'glm-4-airx': {
    vendor: 'glm',
    name: 'GLM-4-AirX',
    contextWindow: 8192,
    maxTokens: 4096,
    reasoning: false,
    supportsImage: false
  },
  'glm-4-flash': {
    vendor: 'glm',
    name: 'GLM-4-Flash',
    contextWindow: 131072,
    maxTokens: 4096,
    reasoning: false,
    supportsImage: false
  },
  'glm-4-flashx': {
    vendor: 'glm',
    name: 'GLM-4-FlashX',
    contextWindow: 131072,
    maxTokens: 4096,
    reasoning: false,
    supportsImage: false
  },
  'glm-4v': {
    vendor: 'glm',
    name: 'GLM-4V',
    contextWindow: 8192,
    maxTokens: 1024,
    reasoning: false,
    supportsImage: true
  },
  'glm-4v-plus': {
    vendor: 'glm',
    name: 'GLM-4V-Plus',
    contextWindow: 16384,
    maxTokens: 4096,
    reasoning: false,
    supportsImage: true
  },
  'glm-4v-flash': {
    vendor: 'glm',
    name: 'GLM-4V-Flash',
    contextWindow: 16384,
    maxTokens: 4096,
    reasoning: false,
    supportsImage: true
  },

  // --------------------------------------------------------------------------
  // Qwen / Alibaba Cloud DashScope (https://help.aliyun.com/zh/model-studio/)
  // --------------------------------------------------------------------------
  'qwen4-max': {
    vendor: 'qwen',
    name: 'Qwen4 Max',
    contextWindow: 1000000,
    maxTokens: 262144,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_QWEN4_EFFORT
  },
  'qwen4-35b-a3b': {
    vendor: 'qwen',
    name: 'Qwen4 35B A3B',
    contextWindow: 1048576,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_QWEN4_EFFORT
  },
  'qwen3.8-max': {
    vendor: 'qwen',
    name: 'Qwen3.8 Max',
    contextWindow: 1000000,
    maxTokens: 131072,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_QWEN38_EFFORT
  },
  'qwen3.8-max-prime': {
    vendor: 'qwen',
    name: 'Qwen3.8 Max Prime',
    contextWindow: 1000000,
    maxTokens: 131072,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: {
      off: null,
      minimal: 'minimal',
      low: 'low',
      medium: 'medium',
      high: 'high',
      xhigh: 'xhigh',
      max: null
    }
  },
  'qwen3.8-flash': {
    vendor: 'qwen',
    name: 'Qwen3.8 Flash',
    contextWindow: 1000000,
    maxTokens: 131072,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_QWEN38_EFFORT
  },
  'qwen3.8-omni-flash': {
    vendor: 'qwen',
    name: 'Qwen3.8 Omni Flash',
    contextWindow: 1000000,
    maxTokens: 131072,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_QWEN38_EFFORT
  },
  'qwen3.8-27b': {
    vendor: 'qwen',
    name: 'Qwen3.8 27B',
    contextWindow: 262144,
    maxTokens: 131072,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: {
      off: 'none',
      minimal: null,
      low: 'low',
      medium: 'medium',
      high: null,
      xhigh: 'xhigh',
      max: null
    }
  },
  'qwen3.7-max': {
    vendor: 'qwen',
    name: 'Qwen3.7 Max',
    contextWindow: 1000000,
    maxTokens: 131072,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'qwen3.7-plus': {
    vendor: 'qwen',
    name: 'Qwen3.7 Plus',
    contextWindow: 1000000,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'qwen3.7-flash': {
    vendor: 'qwen',
    name: 'Qwen3.7 Flash',
    contextWindow: 1000000,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'qwen3.6-plus': {
    vendor: 'qwen',
    name: 'Qwen3.6 Plus',
    contextWindow: 1000000,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'qwen3.6-flash': {
    vendor: 'qwen',
    name: 'Qwen3.6 Flash',
    contextWindow: 1000000,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'qwen3.6-35b-a3b': {
    vendor: 'qwen',
    name: 'Qwen3.6 35B A3B',
    contextWindow: 262144,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'qwen3.6-27b': {
    vendor: 'qwen',
    name: 'Qwen3.6 27B',
    contextWindow: 262144,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'qwen3.5-plus': {
    vendor: 'qwen',
    name: 'Qwen3.5 Plus',
    contextWindow: 1000000,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'qwen3.5-flash': {
    vendor: 'qwen',
    name: 'Qwen3.5 Flash',
    contextWindow: 1000000,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'qwen3.5-397b-a17b': {
    vendor: 'qwen',
    name: 'Qwen3.5 397B A17B',
    contextWindow: 262144,
    maxTokens: 81920,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'qwen3.5-122b-a10b': {
    vendor: 'qwen',
    name: 'Qwen3.5 122B A10B',
    contextWindow: 262144,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'qwen3.5-35b-a3b': {
    vendor: 'qwen',
    name: 'Qwen3.5 35B A3B',
    contextWindow: 262144,
    maxTokens: 81920,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'qwen3.5-27b': {
    vendor: 'qwen',
    name: 'Qwen3.5 27B',
    contextWindow: 262144,
    maxTokens: 81920,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'qwen3.5-9b': {
    vendor: 'qwen',
    name: 'Qwen3.5 9B',
    contextWindow: 262144,
    maxTokens: 40960,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'qwen3-max': {
    vendor: 'qwen',
    name: 'Qwen3 Max',
    contextWindow: 262144,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'qwen3-coder-plus': {
    vendor: 'qwen',
    name: 'Qwen3 Coder Plus',
    contextWindow: 1000000,
    maxTokens: 65536,
    reasoning: false,
    supportsImage: false
  },
  'qwen3-coder-flash': {
    vendor: 'qwen',
    name: 'Qwen3 Coder Flash',
    contextWindow: 1000000,
    maxTokens: 65536,
    reasoning: false,
    supportsImage: false
  },
  'qwen3-coder': {
    vendor: 'qwen',
    name: 'Qwen3 Coder',
    contextWindow: 262144,
    maxTokens: 65536,
    reasoning: false,
    supportsImage: false
  },
  'qwen3-coder-next': {
    vendor: 'qwen',
    name: 'Qwen3 Coder Next',
    contextWindow: 262144,
    maxTokens: 65536,
    reasoning: false,
    supportsImage: false
  },
  'qwen3-235b-a22b': {
    vendor: 'qwen',
    name: 'Qwen3 235B A22B',
    contextWindow: 131072,
    maxTokens: 16384,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'qwen3-32b': {
    vendor: 'qwen',
    name: 'Qwen3 32B',
    contextWindow: 131072,
    maxTokens: 16384,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'qwen3-30b-a3b': {
    vendor: 'qwen',
    name: 'Qwen3 30B A3B',
    contextWindow: 131072,
    maxTokens: 16384,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'qwen3-14b': {
    vendor: 'qwen',
    name: 'Qwen3 14B',
    contextWindow: 131072,
    maxTokens: 16384,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'qwen-plus': {
    vendor: 'qwen',
    name: 'Qwen Plus',
    contextWindow: 1000000,
    maxTokens: 32768,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'qwen-flash': {
    vendor: 'qwen',
    name: 'Qwen Flash',
    contextWindow: 1000000,
    maxTokens: 32768,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'qwen-turbo': {
    vendor: 'qwen',
    name: 'Qwen Turbo',
    contextWindow: 1000000,
    maxTokens: 16384,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'qwen-max': {
    vendor: 'qwen',
    name: 'Qwen Max',
    contextWindow: 32768,
    maxTokens: 8192,
    reasoning: false,
    supportsImage: false
  },
  'qwen-long': {
    vendor: 'qwen',
    name: 'Qwen Long',
    contextWindow: 10000000,
    maxTokens: 32768,
    reasoning: false,
    supportsImage: false
  },
  'qwen-vl-max': {
    vendor: 'qwen',
    name: 'Qwen VL Max',
    contextWindow: 131072,
    maxTokens: 8192,
    reasoning: false,
    supportsImage: true
  },
  'qwen-vl-plus': {
    vendor: 'qwen',
    name: 'Qwen VL Plus',
    contextWindow: 131072,
    maxTokens: 8192,
    reasoning: false,
    supportsImage: true
  },
  'qwq-plus': {
    vendor: 'qwen',
    name: 'QwQ Plus',
    contextWindow: 131072,
    maxTokens: 16384,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_MINIMAL_TO_HIGH
  },
  'qwq-32b': {
    vendor: 'qwen',
    name: 'QwQ 32B',
    contextWindow: 131072,
    maxTokens: 16384,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_MINIMAL_TO_HIGH
  },
  'qvq-max': {
    vendor: 'qwen',
    name: 'QVQ Max',
    contextWindow: 131072,
    maxTokens: 8192,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_MINIMAL_TO_HIGH
  },
  'qvq-plus': {
    vendor: 'qwen',
    name: 'QVQ Plus',
    contextWindow: 131072,
    maxTokens: 8192,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_MINIMAL_TO_HIGH
  },

  // --------------------------------------------------------------------------
  // DeepSeek (https://api-docs.deepseek.com)
  // --------------------------------------------------------------------------
  'deepseek-flash': {
    vendor: 'deepseek',
    name: 'DeepSeek V4.1 Flash',
    contextWindow: 1000000,
    maxTokens: 384000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_LOW_HIGH_MAX_DS
  },
  'deepseek-v4.1-flash': {
    vendor: 'deepseek',
    name: 'DeepSeek V4.1 Flash',
    contextWindow: 1000000,
    maxTokens: 384000,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_LOW_HIGH_MAX_DS
  },
  'deepseek-v4-pro': {
    vendor: 'deepseek',
    name: 'DeepSeek V4 Pro',
    contextWindow: 1000000,
    maxTokens: 384000,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_HIGH_MAX
  },
  'deepseek-v4-pro-0813': {
    vendor: 'deepseek',
    name: 'DeepSeek V4 Pro 0813',
    contextWindow: 1000000,
    maxTokens: 384000,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_LOW_HIGH_MAX_DS
  },
  'deepseek-v4-flash': {
    vendor: 'deepseek',
    name: 'DeepSeek V4 Flash',
    contextWindow: 1000000,
    maxTokens: 384000,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_LOW_HIGH_MAX_DS
  },
  'deepseek-v4-flash-vision-exp': {
    vendor: 'deepseek',
    name: 'DeepSeek V4 Flash Vision',
    contextWindow: 1048576,
    maxTokens: 262144,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_LOW_HIGH_MAX_DS
  },
  'deepseek-v3.2': {
    vendor: 'deepseek',
    name: 'DeepSeek V3.2',
    contextWindow: 131072,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_BINARY
  },
  'deepseek-v3.2-exp': {
    vendor: 'deepseek',
    name: 'DeepSeek V3.2 Exp',
    contextWindow: 131072,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_BINARY
  },
  'deepseek-v3.1': {
    vendor: 'deepseek',
    name: 'DeepSeek V3.1',
    contextWindow: 131072,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_BINARY
  },
  'deepseek-v3.1-terminus': {
    vendor: 'deepseek',
    name: 'DeepSeek V3.1 Terminus',
    contextWindow: 131072,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_BINARY
  },
  'deepseek-chat-v3.1': {
    vendor: 'deepseek',
    name: 'DeepSeek Chat V3.1',
    contextWindow: 131072,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_TOGGLE_BINARY
  },
  'deepseek-reasoner': {
    vendor: 'deepseek',
    name: 'DeepSeek Reasoner',
    contextWindow: 131072,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_HIGH_ONLY
  },
  'deepseek-r1': {
    vendor: 'deepseek',
    name: 'DeepSeek R1',
    contextWindow: 131072,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: false,
    thinkingLevelMap: MAP_HIGH_ONLY
  },
  'deepseek-chat': {
    vendor: 'deepseek',
    name: 'DeepSeek Chat',
    contextWindow: 131072,
    maxTokens: 8192,
    reasoning: false,
    supportsImage: false
  },
  'deepseek-v3': {
    vendor: 'deepseek',
    name: 'DeepSeek V3',
    contextWindow: 131072,
    maxTokens: 8192,
    reasoning: false,
    supportsImage: false
  },

  // --------------------------------------------------------------------------
  // Google Gemini & Gemma (https://ai.google.dev/gemini-api/docs/models)
  // --------------------------------------------------------------------------
  'gemini-4-neon': {
    vendor: 'google',
    name: 'Gemini 4 Neon',
    contextWindow: 1048576,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_XHIGH
  },
  'gemini-4-hydrogen': {
    vendor: 'google',
    name: 'Gemini 4 Hydrogen',
    contextWindow: 1048576,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_XHIGH
  },
  'gemini-4-argon': {
    vendor: 'google',
    name: 'Gemini 4 Argon',
    contextWindow: 1048576,
    maxTokens: 32768,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_HIGH
  },
  'gemini-4-carbon': {
    vendor: 'google',
    name: 'Gemini 4 Carbon',
    contextWindow: 1048576,
    maxTokens: 32768,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_HIGH
  },
  'gemini-3.8-flash': {
    vendor: 'google',
    name: 'Gemini 3.8 Flash',
    contextWindow: 1048576,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_HIGH
  },
  'gemini-3.7-flash': {
    vendor: 'google',
    name: 'Gemini 3.7 Flash',
    contextWindow: 1048576,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_HIGH
  },
  'gemini-3.6-flash': {
    vendor: 'google',
    name: 'Gemini 3.6 Flash',
    contextWindow: 1048576,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_MINIMAL_TO_HIGH
  },
  'gemini-3.5-flash': {
    vendor: 'google',
    name: 'Gemini 3.5 Flash',
    contextWindow: 1048576,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_MINIMAL_TO_HIGH
  },
  'gemini-3.5-flash-lite': {
    vendor: 'google',
    name: 'Gemini 3.5 Flash Lite',
    contextWindow: 1048576,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_MINIMAL_TO_HIGH
  },
  'gemini-3.1-pro': {
    vendor: 'google',
    name: 'Gemini 3.1 Pro',
    contextWindow: 1048576,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_HIGH
  },
  'gemini-3.1-pro-preview': {
    vendor: 'google',
    name: 'Gemini 3.1 Pro Preview',
    contextWindow: 1048576,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_HIGH
  },
  'gemini-3.1-pro-preview-customtools': {
    vendor: 'google',
    name: 'Gemini 3.1 Pro Preview Custom Tools',
    contextWindow: 1048576,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_HIGH
  },
  'gemini-3.1-flash-lite': {
    vendor: 'google',
    name: 'Gemini 3.1 Flash Lite',
    contextWindow: 1048576,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_MINIMAL_TO_HIGH
  },
  'gemini-3.1-flash-lite-preview': {
    vendor: 'google',
    name: 'Gemini 3.1 Flash Lite Preview',
    contextWindow: 1048576,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_MINIMAL_TO_HIGH
  },
  'gemini-3-pro': {
    vendor: 'google',
    name: 'Gemini 3 Pro',
    contextWindow: 1048576,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_HIGH
  },
  'gemini-3-pro-preview': {
    vendor: 'google',
    name: 'Gemini 3 Pro Preview',
    contextWindow: 1048576,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_HIGH
  },
  'gemini-3-pro-image': {
    vendor: 'google',
    name: 'Gemini 3 Pro Image',
    contextWindow: 65536,
    maxTokens: 32768,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_HIGH
  },
  'gemini-3-flash': {
    vendor: 'google',
    name: 'Gemini 3 Flash',
    contextWindow: 1048576,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_MINIMAL_TO_HIGH
  },
  'gemini-3-flash-preview': {
    vendor: 'google',
    name: 'Gemini 3 Flash Preview',
    contextWindow: 1048576,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_MINIMAL_TO_HIGH
  },
  'gemini-pro': {
    vendor: 'google',
    name: 'Gemini Pro Latest',
    contextWindow: 1048576,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_LOW_TO_HIGH
  },
  'gemini-flash': {
    vendor: 'google',
    name: 'Gemini Flash Latest',
    contextWindow: 1048576,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_MINIMAL_TO_HIGH
  },
  'gemini-flash-lite': {
    vendor: 'google',
    name: 'Gemini Flash-Lite Latest',
    contextWindow: 1048576,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_MINIMAL_TO_HIGH
  },
  'gemini-2.5-pro': {
    vendor: 'google',
    name: 'Gemini 2.5 Pro',
    contextWindow: 1048576,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_MINIMAL_TO_HIGH
  },
  'gemini-2.5-flash': {
    vendor: 'google',
    name: 'Gemini 2.5 Flash',
    contextWindow: 1048576,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'gemini-2.5-flash-lite': {
    vendor: 'google',
    name: 'Gemini 2.5 Flash-Lite',
    contextWindow: 1048576,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
  },
  'gemini-2.0-flash': {
    vendor: 'google',
    name: 'Gemini 2.0 Flash',
    contextWindow: 1048576,
    maxTokens: 8192,
    reasoning: false,
    supportsImage: true
  },
  'gemini-2.0-flash-lite': {
    vendor: 'google',
    name: 'Gemini 2.0 Flash-Lite',
    contextWindow: 1048576,
    maxTokens: 8192,
    reasoning: false,
    supportsImage: true
  },
  'gemini-1.5-pro': {
    vendor: 'google',
    name: 'Gemini 1.5 Pro',
    contextWindow: 2097152,
    maxTokens: 8192,
    reasoning: false,
    supportsImage: true
  },
  'gemini-1.5-flash': {
    vendor: 'google',
    name: 'Gemini 1.5 Flash',
    contextWindow: 1048576,
    maxTokens: 8192,
    reasoning: false,
    supportsImage: true
  },
  'gemini-robotics-er-2-preview': {
    vendor: 'google',
    name: 'Gemini Robotics-ER 2 Preview',
    contextWindow: 131072,
    maxTokens: 65536,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_MINIMAL_TO_HIGH
  },
  'gemma-4-31b-it': {
    vendor: 'google',
    name: 'Gemma 4 31B IT',
    contextWindow: 262144,
    maxTokens: 32768,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_GEMMA4
  },
  'gemma-4-26b-a4b-it': {
    vendor: 'google',
    name: 'Gemma 4 26B A4B IT',
    contextWindow: 262144,
    maxTokens: 32768,
    reasoning: true,
    supportsImage: true,
    thinkingLevelMap: MAP_GEMMA4
  },
  'gemma-3-27b-it': {
    vendor: 'google',
    name: 'Gemma 3 27B IT',
    contextWindow: 131072,
    maxTokens: 8192,
    reasoning: false,
    supportsImage: true
  },
  'gemma-3-12b-it': {
    vendor: 'google',
    name: 'Gemma 3 12B IT',
    contextWindow: 131072,
    maxTokens: 8192,
    reasoning: false,
    supportsImage: true
  },
  'gemma-3-4b-it': {
    vendor: 'google',
    name: 'Gemma 3 4B IT',
    contextWindow: 131072,
    maxTokens: 8192,
    reasoning: false,
    supportsImage: true
  },
  'gemma-3-1b-it': {
    vendor: 'google',
    name: 'Gemma 3 1B IT',
    contextWindow: 32768,
    maxTokens: 8192,
    reasoning: false,
    supportsImage: false
  }
}

// ============================================================================
// Pattern Rules for Family / Snapshot / Regional Variant Matching
// ============================================================================

interface PatternPresetRule {
  pattern: RegExp
  preset: OfficialModelPreset
}

const PATTERN_PRESETS: PatternPresetRule[] = [
  // --- OpenAI families ---
  {
    pattern: /^gpt-6(?:\.\d+)?-(?:astra|cyber)/,
    preset: {
      vendor: 'openai',
      contextWindow: 1050000,
      maxTokens: 128000,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_LOW_TO_MAX
    }
  },
  {
    pattern: /^gpt-6\.[1-9]\d*-sol/,
    preset: {
      vendor: 'openai',
      contextWindow: 1050000,
      maxTokens: 128000,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_LOW_TO_MAX
    }
  },
  {
    pattern: /^gpt-6(?:\.\d+)?/,
    preset: {
      vendor: 'openai',
      contextWindow: 1050000,
      maxTokens: 128000,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_NONE_LOW_TO_MAX
    }
  },
  {
    pattern: /^gpt-5\.6-cyber/,
    preset: {
      vendor: 'openai',
      contextWindow: 400000,
      maxTokens: 128000,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_LOW_TO_MAX
    }
  },
  {
    pattern: /^gpt-5\.6/,
    preset: {
      vendor: 'openai',
      contextWindow: 1050000,
      maxTokens: 128000,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_NONE_LOW_TO_MAX
    }
  },
  {
    pattern: /^gpt-5\.[45]-pro/,
    preset: {
      vendor: 'openai',
      contextWindow: 1050000,
      maxTokens: 128000,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_MEDIUM_TO_XHIGH
    }
  },
  {
    pattern: /^gpt-5\.[45]-(?:mini|nano)/,
    preset: {
      vendor: 'openai',
      contextWindow: 400000,
      maxTokens: 128000,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_NONE_LOW_TO_XHIGH
    }
  },
  {
    pattern: /^gpt-5\.[45]/,
    preset: {
      vendor: 'openai',
      contextWindow: 1050000,
      maxTokens: 128000,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_NONE_LOW_TO_XHIGH
    }
  },
  {
    pattern: /^gpt-5(?:\.\d+)?-chat/,
    preset: {
      vendor: 'openai',
      contextWindow: 128000,
      maxTokens: 16384,
      reasoning: false,
      supportsImage: true
    }
  },
  {
    pattern: /^gpt-5\.2-pro/,
    preset: {
      vendor: 'openai',
      contextWindow: 400000,
      maxTokens: 128000,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_MEDIUM_TO_XHIGH
    }
  },
  {
    pattern: /^gpt-5\.2-codex/,
    preset: {
      vendor: 'openai',
      contextWindow: 400000,
      maxTokens: 128000,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_LOW_TO_XHIGH
    }
  },
  {
    pattern: /^gpt-5\.[23]/,
    preset: {
      vendor: 'openai',
      contextWindow: 400000,
      maxTokens: 128000,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_NONE_LOW_TO_XHIGH
    }
  },
  {
    pattern: /^gpt-5\.1-codex-max/,
    preset: {
      vendor: 'openai',
      contextWindow: 400000,
      maxTokens: 128000,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_LOW_TO_XHIGH
    }
  },
  {
    pattern: /^gpt-5\.1-codex/,
    preset: {
      vendor: 'openai',
      contextWindow: 400000,
      maxTokens: 128000,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_LOW_TO_HIGH
    }
  },
  {
    pattern: /^gpt-5\.1/,
    preset: {
      vendor: 'openai',
      contextWindow: 400000,
      maxTokens: 128000,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_NONE_LOW_TO_HIGH
    }
  },
  {
    pattern: /^gpt-5-pro/,
    preset: {
      vendor: 'openai',
      contextWindow: 400000,
      maxTokens: 128000,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_HIGH_ONLY
    }
  },
  {
    pattern: /^gpt-5/,
    preset: {
      vendor: 'openai',
      contextWindow: 400000,
      maxTokens: 128000,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_MINIMAL_TO_HIGH
    }
  },
  {
    pattern: /^gpt-4\.1/,
    preset: {
      vendor: 'openai',
      contextWindow: 1047576,
      maxTokens: 32768,
      reasoning: false,
      supportsImage: true
    }
  },
  {
    pattern: /^(?:gpt-4o|chatgpt-4o)/,
    preset: {
      vendor: 'openai',
      contextWindow: 128000,
      maxTokens: 16384,
      reasoning: false,
      supportsImage: true
    }
  },
  {
    pattern: /^o3-mini/,
    preset: {
      vendor: 'openai',
      contextWindow: 200000,
      maxTokens: 100000,
      reasoning: true,
      supportsImage: false,
      thinkingLevelMap: MAP_LOW_TO_HIGH
    }
  },
  {
    pattern: /^(?:o3|o4-mini|o1(?!-mini))/,
    preset: {
      vendor: 'openai',
      contextWindow: 200000,
      maxTokens: 100000,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_LOW_TO_HIGH
    }
  },
  {
    pattern: /^codex-/,
    preset: {
      vendor: 'openai',
      contextWindow: 200000,
      maxTokens: 100000,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_LOW_TO_HIGH
    }
  },

  // --- Anthropic families ---
  {
    pattern: /^claude-fable-5/,
    preset: {
      vendor: 'anthropic',
      contextWindow: 1000000,
      maxTokens: 128000,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_LOW_TO_MAX
    }
  },
  {
    pattern: /^claude-(?:opus|sonnet)-5-5/,
    preset: {
      vendor: 'anthropic',
      contextWindow: 1000000,
      maxTokens: 128000,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_LOW_TO_MAX
    }
  },
  {
    pattern: /^claude-(?:haiku-5|opus-5|sonnet-5|opus-4-[789])/,
    preset: {
      vendor: 'anthropic',
      contextWindow: 1000000,
      maxTokens: 128000,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_TOGGLE_LOW_TO_MAX
    }
  },
  {
    pattern: /^claude-(?:opus|sonnet)-4-6/,
    preset: {
      vendor: 'anthropic',
      contextWindow: 1000000,
      maxTokens: 128000,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_TOGGLE_LOW_HIGH_MAX
    }
  },
  {
    pattern: /^claude-(?:opus|sonnet|haiku)-4-5/,
    preset: {
      vendor: 'anthropic',
      contextWindow: 200000,
      maxTokens: 64000,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
    }
  },
  {
    pattern: /^claude-opus-4/,
    preset: {
      vendor: 'anthropic',
      contextWindow: 200000,
      maxTokens: 32000,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
    }
  },
  {
    pattern: /^claude-(?:sonnet-4|3-7-sonnet)/,
    preset: {
      vendor: 'anthropic',
      contextWindow: 200000,
      maxTokens: 64000,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
    }
  },
  {
    pattern: /^claude-3-5-/,
    preset: {
      vendor: 'anthropic',
      contextWindow: 200000,
      maxTokens: 8192,
      reasoning: false,
      supportsImage: true
    }
  },
  {
    pattern: /^claude-/,
    preset: {
      vendor: 'anthropic',
      contextWindow: 200000,
      maxTokens: 64000,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
    }
  },

  // --- GLM families ---
  {
    pattern: /^glm-5\.[4-9]/,
    preset: {
      vendor: 'glm',
      contextWindow: 1048576,
      maxTokens: 131072,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_GLM_LOW_HIGH_MAX
    }
  },
  {
    pattern: /^glm-5\.3-flash/,
    preset: {
      vendor: 'glm',
      contextWindow: 1000000,
      maxTokens: 131072,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_GLM_LOW_HIGH_MAX
    }
  },
  {
    pattern: /^glm-5\.3/,
    preset: {
      vendor: 'glm',
      contextWindow: 1000000,
      maxTokens: 131072,
      reasoning: true,
      supportsImage: false,
      thinkingLevelMap: MAP_GLM_LOW_HIGH_MAX
    }
  },
  {
    pattern: /^glm-5\.2/,
    preset: {
      vendor: 'glm',
      contextWindow: 1000000,
      maxTokens: 131072,
      reasoning: true,
      supportsImage: false,
      thinkingLevelMap: MAP_GLM_NONE_HIGH_MAX
    }
  },
  {
    pattern: /^glm-5\.1/,
    preset: {
      vendor: 'glm',
      contextWindow: 202752,
      maxTokens: 131072,
      reasoning: true,
      supportsImage: false,
      thinkingLevelMap: MAP_TOGGLE_HIGH_MAX
    }
  },
  {
    pattern: /^glm-5v/,
    preset: {
      vendor: 'glm',
      contextWindow: 202752,
      maxTokens: 131072,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_TOGGLE_BINARY
    }
  },
  {
    pattern: /^glm-(?:5|4\.7|4\.6(?!v))/,
    preset: {
      vendor: 'glm',
      contextWindow: 202752,
      maxTokens: 131072,
      reasoning: true,
      supportsImage: false,
      thinkingLevelMap: MAP_TOGGLE_BINARY
    }
  },
  {
    pattern: /^glm-4\.6v/,
    preset: {
      vendor: 'glm',
      contextWindow: 131072,
      maxTokens: 32768,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_TOGGLE_BINARY
    }
  },
  {
    pattern: /^glm-4\.5v/,
    preset: {
      vendor: 'glm',
      contextWindow: 65536,
      maxTokens: 16384,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_TOGGLE_BINARY
    }
  },
  {
    pattern: /^glm-4\.5/,
    preset: {
      vendor: 'glm',
      contextWindow: 131072,
      maxTokens: 98304,
      reasoning: true,
      supportsImage: false,
      thinkingLevelMap: MAP_TOGGLE_BINARY
    }
  },
  {
    pattern: /^glm-z1/,
    preset: {
      vendor: 'glm',
      contextWindow: 131072,
      maxTokens: 32768,
      reasoning: true,
      supportsImage: false,
      thinkingLevelMap: MAP_MEDIUM_ONLY
    }
  },
  {
    pattern: /^glm-4\.1v/,
    preset: {
      vendor: 'glm',
      contextWindow: 65536,
      maxTokens: 16384,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_MEDIUM_ONLY
    }
  },
  {
    pattern: /^glm-4v/,
    preset: {
      vendor: 'glm',
      contextWindow: 16384,
      maxTokens: 4096,
      reasoning: false,
      supportsImage: true
    }
  },
  {
    pattern: /^glm-4/,
    preset: {
      vendor: 'glm',
      contextWindow: 131072,
      maxTokens: 4096,
      reasoning: false,
      supportsImage: false
    }
  },

  // --- Qwen families ---
  {
    pattern: /^qwen4-max/,
    preset: {
      vendor: 'qwen',
      contextWindow: 1000000,
      maxTokens: 262144,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_QWEN4_EFFORT
    }
  },
  {
    pattern: /^qwen4/,
    preset: {
      vendor: 'qwen',
      contextWindow: 1048576,
      maxTokens: 65536,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_QWEN4_EFFORT
    }
  },
  {
    pattern: /^qwen3\.8/,
    preset: {
      vendor: 'qwen',
      contextWindow: 1000000,
      maxTokens: 131072,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_QWEN38_EFFORT
    }
  },
  {
    pattern: /^qwen3\.7-max/,
    preset: {
      vendor: 'qwen',
      contextWindow: 1000000,
      maxTokens: 131072,
      reasoning: true,
      supportsImage: false,
      thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
    }
  },
  {
    pattern: /^qwen3\.[567]-(?:plus|flash)/,
    preset: {
      vendor: 'qwen',
      contextWindow: 1000000,
      maxTokens: 65536,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
    }
  },
  {
    pattern: /^qwen3\.[567]/,
    preset: {
      vendor: 'qwen',
      contextWindow: 262144,
      maxTokens: 65536,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
    }
  },
  {
    pattern: /^qwen3-coder-(?:plus|flash)/,
    preset: {
      vendor: 'qwen',
      contextWindow: 1000000,
      maxTokens: 65536,
      reasoning: false,
      supportsImage: false
    }
  },
  {
    pattern: /^qwen3-coder/,
    preset: {
      vendor: 'qwen',
      contextWindow: 262144,
      maxTokens: 65536,
      reasoning: false,
      supportsImage: false
    }
  },
  {
    pattern: /^qwen3-vl.*thinking/,
    preset: {
      vendor: 'qwen',
      contextWindow: 262144,
      maxTokens: 32768,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
    }
  },
  {
    pattern: /^qwen3-vl/,
    preset: {
      vendor: 'qwen',
      contextWindow: 262144,
      maxTokens: 32768,
      reasoning: false,
      supportsImage: true
    }
  },
  {
    pattern: /^qwen3-omni/,
    preset: {
      vendor: 'qwen',
      contextWindow: 65536,
      maxTokens: 16384,
      reasoning: false,
      supportsImage: true
    }
  },
  {
    pattern: /^qwen3-.*-thinking/,
    preset: {
      vendor: 'qwen',
      contextWindow: 262144,
      maxTokens: 32768,
      reasoning: true,
      supportsImage: false,
      thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
    }
  },
  {
    pattern: /^qwen3-.*-instruct/,
    preset: {
      vendor: 'qwen',
      contextWindow: 262144,
      maxTokens: 32768,
      reasoning: false,
      supportsImage: false
    }
  },
  {
    pattern: /^qwen3-/,
    preset: {
      vendor: 'qwen',
      contextWindow: 131072,
      maxTokens: 32768,
      reasoning: true,
      supportsImage: false,
      thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
    }
  },
  {
    pattern: /^qwen(?:-?2\.5)?-vl/,
    preset: {
      vendor: 'qwen',
      contextWindow: 131072,
      maxTokens: 8192,
      reasoning: false,
      supportsImage: true
    }
  },
  {
    pattern: /^qwen(?:-?2\.5)?-omni/,
    preset: {
      vendor: 'qwen',
      contextWindow: 32768,
      maxTokens: 8192,
      reasoning: false,
      supportsImage: true
    }
  },
  {
    pattern: /^qwen-?2\.5/,
    preset: {
      vendor: 'qwen',
      contextWindow: 131072,
      maxTokens: 8192,
      reasoning: false,
      supportsImage: false
    }
  },
  {
    pattern: /^qwq/,
    preset: {
      vendor: 'qwen',
      contextWindow: 131072,
      maxTokens: 16384,
      reasoning: true,
      supportsImage: false,
      thinkingLevelMap: MAP_MINIMAL_TO_HIGH
    }
  },
  {
    pattern: /^qvq/,
    preset: {
      vendor: 'qwen',
      contextWindow: 131072,
      maxTokens: 8192,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_MINIMAL_TO_HIGH
    }
  },

  // --- DeepSeek families ---
  {
    pattern: /^deepseek-(?:v4\.1-flash|flash)/,
    preset: {
      vendor: 'deepseek',
      contextWindow: 1000000,
      maxTokens: 384000,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_TOGGLE_LOW_HIGH_MAX_DS
    }
  },
  {
    pattern: /^deepseek-v4-pro/,
    preset: {
      vendor: 'deepseek',
      contextWindow: 1000000,
      maxTokens: 384000,
      reasoning: true,
      supportsImage: false,
      thinkingLevelMap: MAP_TOGGLE_HIGH_MAX
    }
  },
  {
    pattern: /^deepseek-v4/,
    preset: {
      vendor: 'deepseek',
      contextWindow: 1000000,
      maxTokens: 384000,
      reasoning: true,
      supportsImage: false,
      thinkingLevelMap: MAP_TOGGLE_LOW_HIGH_MAX_DS
    }
  },
  {
    pattern: /^deepseek-(?:v3\.[12]|chat-v3\.1)/,
    preset: {
      vendor: 'deepseek',
      contextWindow: 131072,
      maxTokens: 65536,
      reasoning: true,
      supportsImage: false,
      thinkingLevelMap: MAP_TOGGLE_BINARY
    }
  },
  {
    pattern: /^deepseek-(?:r1|reasoner)/,
    preset: {
      vendor: 'deepseek',
      contextWindow: 131072,
      maxTokens: 65536,
      reasoning: true,
      supportsImage: false,
      thinkingLevelMap: MAP_HIGH_ONLY
    }
  },
  {
    pattern: /^deepseek-(?:chat|v3|coder)/,
    preset: {
      vendor: 'deepseek',
      contextWindow: 131072,
      maxTokens: 8192,
      reasoning: false,
      supportsImage: false
    }
  },

  // --- Google Gemini & Gemma families ---
  {
    pattern: /^gemini-4-(?:neon|hydrogen)/,
    preset: {
      vendor: 'google',
      contextWindow: 1048576,
      maxTokens: 65536,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_LOW_TO_XHIGH
    }
  },
  {
    pattern: /^gemini-4-(?:argon|carbon)/,
    preset: {
      vendor: 'google',
      contextWindow: 1048576,
      maxTokens: 32768,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_LOW_TO_HIGH
    }
  },
  {
    pattern: /^gemini-4/,
    preset: {
      vendor: 'google',
      contextWindow: 1048576,
      maxTokens: 65536,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_LOW_TO_XHIGH
    }
  },
  {
    pattern: /^gemini-3\.[78]-flash/,
    preset: {
      vendor: 'google',
      contextWindow: 1048576,
      maxTokens: 65536,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_LOW_TO_HIGH
    }
  },
  {
    pattern: /^gemini-3(?:\.\d+)?-flash/,
    preset: {
      vendor: 'google',
      contextWindow: 1048576,
      maxTokens: 65536,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_MINIMAL_TO_HIGH
    }
  },
  {
    pattern: /^gemini-3(?:\.\d+)?-pro/,
    preset: {
      vendor: 'google',
      contextWindow: 1048576,
      maxTokens: 65536,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_LOW_TO_HIGH
    }
  },
  {
    pattern: /^gemini-2\.5-pro/,
    preset: {
      vendor: 'google',
      contextWindow: 1048576,
      maxTokens: 65536,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_MINIMAL_TO_HIGH
    }
  },
  {
    pattern: /^gemini-2\.5-flash/,
    preset: {
      vendor: 'google',
      contextWindow: 1048576,
      maxTokens: 65536,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_TOGGLE_MINIMAL_TO_HIGH
    }
  },
  {
    pattern: /^gemini-2\.0/,
    preset: {
      vendor: 'google',
      contextWindow: 1048576,
      maxTokens: 8192,
      reasoning: false,
      supportsImage: true
    }
  },
  {
    pattern: /^gemini-1\.5-pro/,
    preset: {
      vendor: 'google',
      contextWindow: 2097152,
      maxTokens: 8192,
      reasoning: false,
      supportsImage: true
    }
  },
  {
    pattern: /^gemini-1\.5/,
    preset: {
      vendor: 'google',
      contextWindow: 1048576,
      maxTokens: 8192,
      reasoning: false,
      supportsImage: true
    }
  },
  {
    pattern: /^deep-research(?:-max)?-preview/,
    preset: {
      vendor: 'google',
      contextWindow: 1048576,
      maxTokens: 65536,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_LOW_TO_HIGH
    }
  },
  {
    pattern: /^gemma-?4/,
    preset: {
      vendor: 'google',
      contextWindow: 262144,
      maxTokens: 32768,
      reasoning: true,
      supportsImage: true,
      thinkingLevelMap: MAP_GEMMA4
    }
  },
  {
    pattern: /^gemma-?3/,
    preset: {
      vendor: 'google',
      contextWindow: 131072,
      maxTokens: 8192,
      reasoning: false,
      supportsImage: true
    }
  }
]

// ============================================================================
// Normalization & Matching
// ============================================================================

function stripVendorAndQualifier(rawId: string): string {
  let id = rawId.trim().toLowerCase()
  // Strip router/vendor prefixes like "openai/", "anthropic/", "models/", "google/", "z-ai/", "qwen/", "deepseek/"
  if (id.includes('/')) {
    id = id.slice(id.lastIndexOf('/') + 1)
  }
  // Strip OpenRouter/aggregator colon qualifiers like ":free", ":batch", ":tee", ":beta"
  if (id.includes(':')) {
    id = id.slice(0, id.indexOf(':'))
  }
  return id
}

function normalizeClaudeDots(id: string): string {
  if (!id.startsWith('claude-')) return id
  // Convert version dots in Claude IDs (e.g. claude-opus-4.6 -> claude-opus-4-6, claude-3.7-sonnet -> claude-3-7-sonnet)
  return id.replace(/(\d)\.(\d)/g, '$1-$2')
}

function stripVersionSuffixes(id: string): string {
  let s = id
  // Strip ISO dates (-2025-04-14), compact dates (-20250514), MM-DD (-02-15), MMDD (-0731 / -1017), -latest, -preview, -001/-002
  s = s.replace(/-(?:20\d{2}-\d{2}-\d{2}|20\d{6}|\d{2}-\d{2}|\d{4})$/, '')
  s = s.replace(/-(?:latest|preview-\d{2}-\d{2}|preview)$/, '')
  s = s.replace(/-(?:exp|00\d)$/, '')
  // Claude "-0" aliases (e.g. claude-sonnet-4-0 -> claude-sonnet-4)
  if (s.startsWith('claude-')) {
    s = s.replace(/-0$/, '')
  }
  return s
}

function clonePreset(
  preset: OfficialModelPreset,
  matchedBy: MatchedOfficialModelPreset['matchedBy']
): MatchedOfficialModelPreset {
  return {
    ...preset,
    thinkingLevelMap: preset.thinkingLevelMap
      ? { ...preset.thinkingLevelMap }
      : undefined,
    matchedBy
  }
}

/**
 * Matches a model ID (with or without vendor prefix, date snapshot, or `:qualifier`)
 * against the official model specifications of OpenAI, Anthropic, GLM, Qwen, DeepSeek, and Google.
 */
export function matchOfficialModelPreset(
  modelId: string
): MatchedOfficialModelPreset | null {
  const base = stripVendorAndQualifier(modelId)
  if (!base) return null

  const normalized = normalizeClaudeDots(base)

  // 1. Exact match (with Claude dot normalization)
  const exact = EXACT_PRESETS[normalized]
  if (exact) {
    return clonePreset(exact, 'exact')
  }

  // 2. Match after stripping date / snapshot / -latest suffixes
  const stripped = stripVersionSuffixes(normalized)
  if (stripped && stripped !== normalized) {
    const byStripped = EXACT_PRESETS[stripped]
    if (byStripped) {
      return clonePreset(byStripped, 'normalized')
    }
    // Try stripping once more (e.g. "qwen3.5-plus-2026-04-20-latest")
    const strippedTwice = stripVersionSuffixes(stripped)
    if (strippedTwice && strippedTwice !== stripped) {
      const byTwice = EXACT_PRESETS[strippedTwice]
      if (byTwice) {
        return clonePreset(byTwice, 'normalized')
      }
    }
  }

  // 3. Family regex pattern matching (ordered from most specific to most general)
  for (const rule of PATTERN_PRESETS) {
    if (rule.pattern.test(normalized)) {
      return clonePreset(rule.preset, 'pattern')
    }
  }

  return null
}

function extractNumeric(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.round(value)
  }
  return undefined
}

function extractRawInputModalities(
  raw?: Record<string, unknown>
): Array<'text' | 'image'> | undefined {
  if (!raw) return undefined
  const candidates = [
    raw.input,
    raw.inputModalities,
    raw.input_modalities,
    (raw.architecture as Record<string, unknown> | undefined)?.input_modalities
  ]
  for (const cand of candidates) {
    if (Array.isArray(cand) && cand.length > 0) {
      const hasImage = cand.some(
        (m) => typeof m === 'string' && m.toLowerCase().includes('image')
      )
      return hasImage ? ['text', 'image'] : ['text']
    }
  }
  return undefined
}

const GENERIC_OWNERS = new Set([
  'system',
  'organization-owner',
  'user',
  'default',
  'custom',
  'unknown'
])

/**
 * Infers complete ProviderModelConfig from a fetched model entry by combining
 * any explicit API metadata with matched official model specifications.
 */
export function inferModelConfigFromRaw(
  id: string,
  displayName?: string,
  raw?: Record<string, unknown>,
  fallbackOwner?: string
): ProviderModelConfig {
  const preset = matchOfficialModelPreset(id)
  const lower = id.toLowerCase()

  const topProvider =
    raw?.top_provider && typeof raw.top_provider === 'object'
      ? (raw.top_provider as Record<string, unknown>)
      : undefined

  const ctxRaw =
    extractNumeric(raw?.context_length) ??
    extractNumeric(raw?.contextWindow) ??
    extractNumeric(raw?.inputTokenLimit) ??
    extractNumeric(raw?.max_context_length) ??
    extractNumeric(topProvider?.context_length)

  const maxOutRaw =
    extractNumeric(raw?.max_output_tokens) ??
    extractNumeric(raw?.maxTokens) ??
    extractNumeric(raw?.outputTokenLimit) ??
    extractNumeric(raw?.max_tokens) ??
    extractNumeric(topProvider?.max_completion_tokens)

  const rawModalities = extractRawInputModalities(raw)

  const rawOwner =
    typeof raw?.owned_by === 'string' && raw.owned_by.trim()
      ? raw.owned_by.trim()
      : undefined

  if (preset) {
    const reasoning =
      typeof raw?.reasoning === 'boolean' ? raw.reasoning : preset.reasoning
    const contextWindow = ctxRaw ?? preset.contextWindow
    const maxTokens = maxOutRaw ?? preset.maxTokens
    const inputModalities: Array<'text' | 'image'> =
      rawModalities ?? (preset.supportsImage ? ['text', 'image'] : ['text'])
    const thinkingLevelMap =
      reasoning && preset.thinkingLevelMap
        ? { ...preset.thinkingLevelMap }
        : undefined

    const cleanDisplay = displayName?.trim()
    const resolvedName =
      cleanDisplay && cleanDisplay !== id
        ? cleanDisplay
        : preset.matchedBy === 'exact' && preset.name
          ? preset.name
          : id

    const resolvedOwner =
      rawOwner && !GENERIC_OWNERS.has(rawOwner.toLowerCase())
        ? rawOwner
        : preset.vendor

    return {
      id,
      name: resolvedName,
      reasoning,
      contextWindow,
      maxTokens,
      inputModalities,
      thinkingLevelMap,
      ownedBy: resolvedOwner
    }
  }

  // Fallback heuristics for unrecognized third-party / custom models
  const reasoning =
    typeof raw?.reasoning === 'boolean'
      ? raw.reasoning
      : /(^|[/-])(o1|o3|o4|r1|reasoner|thinking|qwq|qvq|glm-z1)/i.test(lower)

  const contextWindow = ctxRaw ?? 128000
  const maxTokens = maxOutRaw ?? (reasoning ? 32768 : 16384)
  const supportsImage =
    rawModalities !== undefined
      ? rawModalities.includes('image')
      : /(vision|vl|pixtral|llama-4|omni|multimodal)/i.test(lower)

  const ownedBy =
    rawOwner && !GENERIC_OWNERS.has(rawOwner.toLowerCase())
      ? rawOwner
      : fallbackOwner

  return {
    id,
    name: displayName?.trim() || id,
    reasoning,
    contextWindow,
    maxTokens,
    inputModalities: supportsImage ? ['text', 'image'] : ['text'],
    ownedBy
  }
}

const ALL_THINKING_ORDER: ThinkingLevel[] = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
]

/**
 * Returns the list of supported thinking levels for a model config.
 */
export function getModelSupportedThinkingLevels(
  model: Pick<ProviderModelConfig, 'reasoning' | 'thinkingLevelMap'>
): ThinkingLevel[] {
  if (!model.reasoning) return ['off']
  const map = model.thinkingLevelMap
  if (!map) return ALL_THINKING_ORDER
  const supported = ALL_THINKING_ORDER.filter((lvl) => map[lvl] !== null)
  return supported.length > 0 ? supported : ['off']
}
