export type ImageGenApiFormat = 'openai-images' | 'openai-chat' | 'google-gemini'

export type ImageGenQuality = 'auto' | 'standard' | 'hd' | 'low' | 'medium' | 'high'

export interface PiImageGenConfig {
  apiFormat: ImageGenApiFormat
  baseUrl: string
  apiKey: string
  model: string
  availableModels: string[]
  defaultSize: string
  defaultQuality: ImageGenQuality
  defaultOutputDir: string
  timeoutSeconds: number
}

export type PiImageGenConfigPatch = Partial<PiImageGenConfig>

export interface PiImageGenTestResult {
  ok: boolean
  latencyMs: number
  message: string
  modelCount?: number
}

export interface PiImageGenFetchModelsRequest {
  apiFormat?: ImageGenApiFormat
  baseUrl?: string
  apiKey?: string
}

export interface PiImageGenFetchModelsResult {
  models: string[]
  sourceCount: number
}

export interface PiImageGenResultImage {
  filePath: string
  fileName: string
  mimeType: string
  sizeBytes?: number
  revisedPrompt?: string
}

export interface PiImageGenToolDetails {
  prompt: string
  model: string
  apiFormat: ImageGenApiFormat
  size?: string
  quality?: string
  images: PiImageGenResultImage[]
  textNote?: string
}

export const IMAGE_GEN_FORMAT_DEFAULTS: Record<
  ImageGenApiFormat,
  {
    label: string
    defaultBaseUrl: string
    presetModels: string[]
  }
> = {
  'openai-images': {
    label: 'OpenAI Images (/images/generations)',
    defaultBaseUrl: 'https://api.openai.com/v1',
    presetModels: [
      'gpt-image-1',
      'dall-e-3',
      'dall-e-2',
      'black-forest-labs/FLUX.1-schnell',
      'Kwai-Kolors/Kolors'
    ]
  },
  'openai-chat': {
    label: 'OpenAI Chat 兼容 (/chat/completions)',
    defaultBaseUrl: 'https://api.openai.com/v1',
    presetModels: [
      'gpt-4o-image',
      'gemini-2.5-flash-image-preview',
      'gemini-3-pro-image-preview'
    ]
  },
  'google-gemini': {
    label: 'Google Gemini / Imagen 原生',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    presetModels: [
      'gemini-2.5-flash-image',
      'gemini-2.5-flash-image-preview',
      'gemini-2.0-flash-preview-image-generation',
      'imagen-3.0-generate-002',
      'imagen-4.0-generate-001'
    ]
  }
}

export const DEFAULT_PI_IMAGE_GEN_CONFIG: PiImageGenConfig = {
  apiFormat: 'openai-images',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  model: 'gpt-image-1',
  availableModels: [...IMAGE_GEN_FORMAT_DEFAULTS['openai-images'].presetModels],
  defaultSize: 'auto',
  defaultQuality: 'auto',
  defaultOutputDir: 'generated-images',
  timeoutSeconds: 120
}
