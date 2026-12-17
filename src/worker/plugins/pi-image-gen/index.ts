import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import {
  DEFAULT_PI_IMAGE_GEN_CONFIG,
  IMAGE_GEN_FORMAT_DEFAULTS,
  type ImageGenApiFormat,
  type ImageGenQuality,
  type PiImageGenConfig,
  type PiImageGenConfigPatch,
  type PiImageGenFetchModelsRequest,
  type PiImageGenFetchModelsResult,
  type PiImageGenResultImage,
  type PiImageGenTestResult,
  type PiImageGenToolDetails
} from '../../../shared/pi-image-gen-types'
import type {
  AppToolDefinition,
  WorkerPlugin,
  WorkerPluginContext
} from '../../../shared/plugin-types'

const STORAGE_CONFIG_KEY = 'config'

const VALID_FORMATS = new Set<ImageGenApiFormat>([
  'openai-images',
  'openai-chat',
  'google-gemini'
])

const VALID_QUALITIES = new Set<ImageGenQuality>([
  'auto',
  'standard',
  'hd',
  'low',
  'medium',
  'high'
])

interface RawImageArtifact {
  buffer: Buffer
  mimeType: string
  revisedPrompt?: string
}

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '')
}

function isLocalUrl(urlStr: string): boolean {
  try {
    const u = new URL(urlStr)
    const host = u.hostname.toLowerCase()
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]'
  } catch {
    return false
  }
}

function clampInt(val: unknown, fallback: number, min: number, max: number): number {
  const n = Number(val)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

function normalizeConfig(raw?: Partial<PiImageGenConfig> | null): PiImageGenConfig {
  const apiFormat: ImageGenApiFormat =
    raw?.apiFormat && VALID_FORMATS.has(raw.apiFormat)
      ? raw.apiFormat
      : DEFAULT_PI_IMAGE_GEN_CONFIG.apiFormat

  const defaults = IMAGE_GEN_FORMAT_DEFAULTS[apiFormat]

  const baseUrl =
    typeof raw?.baseUrl === 'string' && raw.baseUrl.trim()
      ? normalizeBaseUrl(raw.baseUrl)
      : defaults.defaultBaseUrl

  const apiKey = typeof raw?.apiKey === 'string' ? raw.apiKey.trim() : ''

  const model =
    typeof raw?.model === 'string' && raw.model.trim()
      ? raw.model.trim()
      : defaults.presetModels[0] ?? 'gpt-image-1'

  const availableModels = Array.isArray(raw?.availableModels)
    ? Array.from(
        new Set(
          raw.availableModels
            .map((m) => String(m ?? '').trim())
            .filter(Boolean)
        )
      )
    : [...defaults.presetModels]

  if (model && !availableModels.includes(model)) {
    availableModels.unshift(model)
  }

  const defaultQuality: ImageGenQuality =
    raw?.defaultQuality && VALID_QUALITIES.has(raw.defaultQuality)
      ? raw.defaultQuality
      : DEFAULT_PI_IMAGE_GEN_CONFIG.defaultQuality

  const defaultSize =
    typeof raw?.defaultSize === 'string' && raw.defaultSize.trim()
      ? raw.defaultSize.trim()
      : DEFAULT_PI_IMAGE_GEN_CONFIG.defaultSize

  const defaultOutputDir =
    typeof raw?.defaultOutputDir === 'string' && raw.defaultOutputDir.trim()
      ? raw.defaultOutputDir.trim()
      : DEFAULT_PI_IMAGE_GEN_CONFIG.defaultOutputDir

  const timeoutSeconds = clampInt(
    raw?.timeoutSeconds,
    DEFAULT_PI_IMAGE_GEN_CONFIG.timeoutSeconds,
    15,
    300
  )

  return {
    apiFormat,
    baseUrl,
    apiKey,
    model,
    availableModels,
    defaultSize,
    defaultQuality,
    defaultOutputDir,
    timeoutSeconds
  }
}

function sniffImageMime(buf: Buffer, fallback = 'image/png'): string {
  if (buf.length >= 8) {
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      return 'image/png'
    }
    // JPEG: FF D8 FF
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
      return 'image/jpeg'
    }
    // WEBP: RIFF....WEBP
    if (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      return 'image/webp'
    }
    // GIF: GIF8
    if (buf.subarray(0, 4).toString('ascii') === 'GIF8') {
      return 'image/gif'
    }
  }
  return fallback
}

function mimeToExt(mimeType: string): string {
  const lower = mimeType.toLowerCase()
  if (lower.includes('jpeg') || lower.includes('jpg')) return '.jpg'
  if (lower.includes('webp')) return '.webp'
  if (lower.includes('gif')) return '.gif'
  return '.png'
}

function decodeDataUrl(dataUrl: string): { buffer: Buffer; mimeType: string } | null {
  const match = /^data:([^;,]+);base64,(.+)$/is.exec(dataUrl.trim())
  if (!match) return null
  const mimeType = match[1].trim().toLowerCase()
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64')
  if (buffer.length === 0) return null
  return { buffer, mimeType: sniffImageMime(buffer, mimeType) }
}

function createLinkedAbortSignal(
  timeoutMs: number,
  outerSignal?: AbortSignal
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort(new Error(`请求超时 (${Math.round(timeoutMs / 1000)}s)`))
  }, timeoutMs)

  const onOuterAbort = () => {
    controller.abort(outerSignal?.reason ?? new Error('任务已中止'))
  }
  if (outerSignal) {
    if (outerSignal.aborted) {
      onOuterAbort()
    } else {
      outerSignal.addEventListener('abort', onOuterAbort, { once: true })
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      if (outerSignal) {
        outerSignal.removeEventListener('abort', onOuterAbort)
      }
    }
  }
}

async function downloadImageUrl(
  imageUrl: string,
  signal: AbortSignal
): Promise<{ buffer: Buffer; mimeType: string }> {
  const dataDecoded = decodeDataUrl(imageUrl)
  if (dataDecoded) return dataDecoded

  const res = await fetch(imageUrl, { signal })
  if (!res.ok) {
    throw new Error(`下载生成图片失败 (HTTP ${res.status})`)
  }
  const arrayBuf = await res.arrayBuffer()
  const buffer = Buffer.from(arrayBuf)
  const headerMime = res.headers.get('content-type')?.split(';')[0]?.trim() || 'image/png'
  return {
    buffer,
    mimeType: sniffImageMime(buffer, headerMime)
  }
}

function buildModelsListRequest(
  apiFormat: ImageGenApiFormat,
  baseUrl: string,
  apiKey: string
): { url: string; headers: Record<string, string> } {
  const base = normalizeBaseUrl(baseUrl)
  const key = apiKey.trim()

  if (apiFormat === 'google-gemini') {
    const root = /\/v\d+(beta\d*)?$/i.test(base) ? base : `${base}/v1beta`
    const url = key
      ? `${root}/models?key=${encodeURIComponent(key)}`
      : `${root}/models`
    return {
      url,
      headers: { Accept: 'application/json' }
    }
  }

  // Strip known generation suffixes if user pasted full endpoint URL
  const cleaned = base
    .replace(/\/images\/generations$/i, '')
    .replace(/\/chat\/completions$/i, '')
  const url = /\/models$/i.test(cleaned) ? cleaned : `${cleaned}/models`
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (key) {
    headers.Authorization = `Bearer ${key}`
  }
  return { url, headers }
}

async function fetchRemoteModels(
  apiFormat: ImageGenApiFormat,
  baseUrl: string,
  apiKey: string
): Promise<PiImageGenFetchModelsResult> {
  if (!baseUrl.trim()) {
    throw new Error('请先填写 API Base URL')
  }
  const { url, headers } = buildModelsListRequest(apiFormat, baseUrl, apiKey)
  const { signal, cleanup } = createLinkedAbortSignal(15_000)

  try {
    const res = await fetch(url, { method: 'GET', headers, signal })
    const text = await res.text()
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${text.slice(0, 240) || res.statusText}`)
    }
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      throw new Error('接口返回的不是有效的 JSON 格式')
    }

    const rawItems: unknown[] = Array.isArray(json)
      ? json
      : Array.isArray((json as Record<string, unknown>)?.data)
        ? ((json as Record<string, unknown>).data as unknown[])
        : Array.isArray((json as Record<string, unknown>)?.models)
          ? ((json as Record<string, unknown>).models as unknown[])
          : []

    const ids: string[] = []
    const seen = new Set<string>()
    for (const item of rawItems) {
      let id = ''
      if (typeof item === 'string') {
        id = item.trim()
      } else if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>
        if (typeof rec.id === 'string') {
          id = rec.id.trim()
        } else if (typeof rec.name === 'string') {
          id = rec.name.replace(/^models\//, '').trim()
        }
      }
      if (!id || seen.has(id)) continue
      seen.add(id)
      ids.push(id)
    }

    // Put likely image models near the top for convenience
    const imageKeyword = /image|imagen|dall|flux|kolors|sdxl|stable-diffusion|midjourney|cogview|jimeng|wanx|seedream|ideogram|recraft|nano-banana/i
    ids.sort((a, b) => {
      const aImg = imageKeyword.test(a) ? 0 : 1
      const bImg = imageKeyword.test(b) ? 0 : 1
      if (aImg !== bImg) return aImg - bImg
      return a.localeCompare(b)
    })

    return {
      models: ids,
      sourceCount: ids.length
    }
  } finally {
    cleanup()
  }
}

function sizeToAspectRatio(size?: string): string | undefined {
  if (!size || size === 'auto') return undefined
  const m = /^(\d+)\s*[xX×]\s*(\d+)$/.exec(size.trim())
  if (!m) return undefined
  const w = Number(m[1])
  const h = Number(m[2])
  if (!w || !h) return undefined
  const ratio = w / h
  if (Math.abs(ratio - 1) < 0.08) return '1:1'
  if (Math.abs(ratio - 16 / 9) < 0.15) return '16:9'
  if (Math.abs(ratio - 9 / 16) < 0.15) return '9:16'
  if (Math.abs(ratio - 4 / 3) < 0.12) return '4:3'
  if (Math.abs(ratio - 3 / 4) < 0.12) return '3:4'
  if (Math.abs(ratio - 3 / 2) < 0.12) return '3:2'
  if (Math.abs(ratio - 2 / 3) < 0.12) return '2:3'
  return undefined
}

async function generateViaOpenAIImages(params: {
  baseUrl: string
  apiKey: string
  model: string
  prompt: string
  n: number
  size?: string
  quality?: string
  signal: AbortSignal
}): Promise<{ images: RawImageArtifact[]; textNote?: string }> {
  const base = normalizeBaseUrl(params.baseUrl)
  const endpoint = /\/images\/generations$/i.test(base)
    ? base
    : `${base}/images/generations`

  const body: Record<string, unknown> = {
    model: params.model,
    prompt: params.prompt,
    n: params.n
  }
  if (params.size && params.size !== 'auto') {
    body.size = params.size
  }
  if (params.quality && params.quality !== 'auto') {
    body.quality = params.quality
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json'
  }
  if (params.apiKey.trim()) {
    headers.Authorization = `Bearer ${params.apiKey.trim()}`
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: params.signal
  })
  const rawText = await res.text()
  if (!res.ok) {
    throw new Error(`图像生成接口返回 HTTP ${res.status}: ${rawText.slice(0, 400)}`)
  }

  let json: Record<string, unknown>
  try {
    json = JSON.parse(rawText) as Record<string, unknown>
  } catch {
    throw new Error(`图像生成接口返回的不是合法 JSON: ${rawText.slice(0, 200)}`)
  }

  const dataArr = Array.isArray(json.data)
    ? json.data
    : Array.isArray(json.images)
      ? json.images
      : []

  const images: RawImageArtifact[] = []
  for (const entry of dataArr) {
    if (!entry || typeof entry !== 'object') continue
    const rec = entry as Record<string, unknown>
    const revisedPrompt =
      typeof rec.revised_prompt === 'string' && rec.revised_prompt.trim()
        ? rec.revised_prompt.trim()
        : undefined

    if (typeof rec.b64_json === 'string' && rec.b64_json.trim()) {
      const cleanedB64 = rec.b64_json.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '')
      const buffer = Buffer.from(cleanedB64, 'base64')
      if (buffer.length > 0) {
        images.push({
          buffer,
          mimeType: sniffImageMime(buffer, 'image/png'),
          revisedPrompt
        })
      }
      continue
    }

    if (typeof rec.url === 'string' && rec.url.trim()) {
      const downloaded = await downloadImageUrl(rec.url.trim(), params.signal)
      images.push({
        buffer: downloaded.buffer,
        mimeType: downloaded.mimeType,
        revisedPrompt
      })
    }
  }

  if (images.length === 0) {
    throw new Error('接口调用成功，但响应中未包含任何图像数据（b64_json 或 url）。')
  }

  return { images }
}

async function generateViaOpenAIChat(params: {
  baseUrl: string
  apiKey: string
  model: string
  prompt: string
  size?: string
  signal: AbortSignal
}): Promise<{ images: RawImageArtifact[]; textNote?: string }> {
  const base = normalizeBaseUrl(params.baseUrl)
  const endpoint = /\/chat\/completions$/i.test(base)
    ? base
    : `${base}/chat/completions`

  const sizeHint =
    params.size && params.size !== 'auto' ? `\nTarget size: ${params.size}` : ''
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json'
  }
  if (params.apiKey.trim()) {
    headers.Authorization = `Bearer ${params.apiKey.trim()}`
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: params.model,
      stream: false,
      messages: [
        {
          role: 'user',
          content: `${params.prompt}${sizeHint}`
        }
      ]
    }),
    signal: params.signal
  })
  const rawText = await res.text()
  if (!res.ok) {
    throw new Error(`Chat 图像生成接口返回 HTTP ${res.status}: ${rawText.slice(0, 400)}`)
  }

  let json: Record<string, unknown>
  try {
    json = JSON.parse(rawText) as Record<string, unknown>
  } catch {
    throw new Error(`Chat 接口返回的不是合法 JSON: ${rawText.slice(0, 200)}`)
  }

  const choices = Array.isArray(json.choices) ? json.choices : []
  const firstChoice = choices[0] as Record<string, unknown> | undefined
  const message = (firstChoice?.message ?? {}) as Record<string, unknown>

  const images: RawImageArtifact[] = []
  const textNotes: string[] = []
  const seenUrls = new Set<string>()

  const pushImageUrl = async (urlStr: string) => {
    const clean = urlStr.trim()
    if (!clean || seenUrls.has(clean)) return
    seenUrls.add(clean)
    const downloaded = await downloadImageUrl(clean, params.signal)
    images.push({
      buffer: downloaded.buffer,
      mimeType: downloaded.mimeType
    })
  }

  // 1. Check message.images (OpenRouter / Gemini OpenAI-compat convention)
  if (Array.isArray(message.images)) {
    for (const img of message.images) {
      if (!img) continue
      if (typeof img === 'string') {
        await pushImageUrl(img)
      } else if (typeof img === 'object') {
        const rec = img as Record<string, unknown>
        const nestedUrl =
          typeof rec.url === 'string'
            ? rec.url
            : typeof (rec.image_url as Record<string, unknown> | undefined)?.url === 'string'
              ? String((rec.image_url as Record<string, unknown>).url)
              : undefined
        if (nestedUrl) {
          await pushImageUrl(nestedUrl)
        } else if (typeof rec.b64_json === 'string') {
          const buffer = Buffer.from(rec.b64_json, 'base64')
          if (buffer.length > 0) {
            images.push({ buffer, mimeType: sniffImageMime(buffer, 'image/png') })
          }
        }
      }
    }
  }

  // 2. Check message.content (array or string)
  const content = message.content
  if (Array.isArray(content)) {
    for (const part of content) {
      if (!part || typeof part !== 'object') continue
      const rec = part as Record<string, unknown>
      if (rec.type === 'text' && typeof rec.text === 'string' && rec.text.trim()) {
        textNotes.push(rec.text.trim())
      } else if (rec.type === 'image_url') {
        const imgUrl =
          typeof rec.image_url === 'string'
            ? rec.image_url
            : typeof (rec.image_url as Record<string, unknown> | undefined)?.url === 'string'
              ? String((rec.image_url as Record<string, unknown>).url)
              : undefined
        if (imgUrl) await pushImageUrl(imgUrl)
      }
    }
  } else if (typeof content === 'string' && content.trim()) {
    // Extract markdown images ![alt](url)
    const mdImgRegex = /!\[[^\]]*\]\(([^)\s]+)\)/g
    let match: RegExpExecArray | null
    while ((match = mdImgRegex.exec(content)) !== null) {
      await pushImageUrl(match[1])
    }
    // Extract inline data URLs if not already captured
    const dataUrlRegex = /data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+/g
    while ((match = dataUrlRegex.exec(content)) !== null) {
      await pushImageUrl(match[0])
    }
    const stripped = content
      .replace(mdImgRegex, '')
      .replace(dataUrlRegex, '')
      .trim()
    if (stripped) textNotes.push(stripped.slice(0, 600))
  }

  if (images.length === 0) {
    throw new Error(
      `模型未返回可识别的图片内容。${textNotes.length > 0 ? `模型回复：${textNotes.join(' ')}` : ''}`
    )
  }

  return {
    images,
    textNote: textNotes.length > 0 ? textNotes.join('\n') : undefined
  }
}

async function generateViaGoogleGemini(params: {
  baseUrl: string
  apiKey: string
  model: string
  prompt: string
  n: number
  size?: string
  signal: AbortSignal
}): Promise<{ images: RawImageArtifact[]; textNote?: string }> {
  const base = normalizeBaseUrl(params.baseUrl)
  const root = /\/v\d+(beta\d*)?$/i.test(base) ? base : `${base}/v1beta`
  const modelClean = params.model.replace(/^models\//, '')
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json'
  }
  if (params.apiKey.trim()) {
    headers['x-goog-api-key'] = params.apiKey.trim()
  }

  // Imagen models use :predict
  if (/^imagen-/i.test(modelClean)) {
    const endpoint = `${root}/models/${encodeURIComponent(modelClean)}:predict`
    const aspectRatio = sizeToAspectRatio(params.size)
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        instances: [{ prompt: params.prompt }],
        parameters: {
          sampleCount: params.n,
          ...(aspectRatio ? { aspectRatio } : {})
        }
      }),
      signal: params.signal
    })
    const rawText = await res.text()
    if (!res.ok) {
      throw new Error(`Imagen 接口返回 HTTP ${res.status}: ${rawText.slice(0, 400)}`)
    }
    const json = JSON.parse(rawText) as Record<string, unknown>
    const preds = Array.isArray(json.predictions) ? json.predictions : []
    const images: RawImageArtifact[] = []
    for (const pred of preds) {
      if (!pred || typeof pred !== 'object') continue
      const rec = pred as Record<string, unknown>
      if (typeof rec.bytesBase64Encoded === 'string' && rec.bytesBase64Encoded) {
        const buffer = Buffer.from(rec.bytesBase64Encoded, 'base64')
        const mimeType =
          typeof rec.mimeType === 'string'
            ? rec.mimeType
            : sniffImageMime(buffer, 'image/png')
        images.push({ buffer, mimeType })
      }
    }
    if (images.length === 0) {
      throw new Error('Imagen 接口未返回任何图像数据。')
    }
    return { images }
  }

  // Gemini native image generation uses :generateContent
  const endpoint = `${root}/models/${encodeURIComponent(modelClean)}:generateContent`
  const aspectRatio = sizeToAspectRatio(params.size)
  const generationConfig: Record<string, unknown> = {
    responseModalities: ['TEXT', 'IMAGE']
  }
  if (aspectRatio) {
    generationConfig.imageConfig = { aspectRatio }
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [{ text: params.prompt }]
        }
      ],
      generationConfig
    }),
    signal: params.signal
  })
  const rawText = await res.text()
  if (!res.ok) {
    throw new Error(`Gemini 图像接口返回 HTTP ${res.status}: ${rawText.slice(0, 400)}`)
  }
  const json = JSON.parse(rawText) as Record<string, unknown>
  const candidates = Array.isArray(json.candidates) ? json.candidates : []
  const images: RawImageArtifact[] = []
  const textNotes: string[] = []

  for (const cand of candidates) {
    const content = (cand as Record<string, unknown>)?.content as
      | { parts?: unknown[] }
      | undefined
    for (const part of content?.parts ?? []) {
      if (!part || typeof part !== 'object') continue
      const rec = part as Record<string, unknown>
      if (typeof rec.text === 'string' && rec.text.trim()) {
        textNotes.push(rec.text.trim())
      }
      const inlineData = (rec.inlineData ?? rec.inline_data) as
        | { data?: string; mimeType?: string; mime_type?: string }
        | undefined
      if (inlineData?.data) {
        const buffer = Buffer.from(inlineData.data, 'base64')
        if (buffer.length > 0) {
          const mimeType = sniffImageMime(
            buffer,
            inlineData.mimeType || inlineData.mime_type || 'image/png'
          )
          images.push({ buffer, mimeType })
        }
      }
    }
  }

  if (images.length === 0) {
    throw new Error(
      `Gemini 未返回图像数据。${textNotes.length > 0 ? `返回文本：${textNotes.join(' ')}` : ''}`
    )
  }

  return {
    images,
    textNote: textNotes.length > 0 ? textNotes.join('\n') : undefined
  }
}

function resolveSavePath(params: {
  outputPathArg?: string
  defaultOutputDir: string
  cwd: string
  fallbackDir: string
  index: number
  total: number
  mimeType: string
}): string {
  const ext = mimeToExt(params.mimeType)
  const baseCwd = params.cwd?.trim() || params.fallbackDir

  if (params.outputPathArg && params.outputPathArg.trim()) {
    const rawTarget = params.outputPathArg.trim()
    const absTarget = isAbsolute(rawTarget) ? rawTarget : resolve(baseCwd, rawTarget)
    const existingExt = extname(absTarget)
    const finalExt = existingExt || ext
    const stem = existingExt
      ? absTarget.slice(0, absTarget.length - existingExt.length)
      : absTarget
    return params.total > 1 ? `${stem}-${params.index + 1}${finalExt}` : `${stem}${finalExt}`
  }

  const outDir = isAbsolute(params.defaultOutputDir)
    ? params.defaultOutputDir
    : resolve(baseCwd, params.defaultOutputDir || 'generated-images')
  const stamp = new Date()
    .toISOString()
    .replace(/[-:T.Z]/g, '')
    .slice(0, 14)
  const rand = Math.random().toString(36).slice(2, 6)
  const suffix = params.total > 1 ? `-${params.index + 1}` : ''
  return join(outDir, `img-${stamp}-${rand}${suffix}${ext}`)
}

export function createPiImageGenWorkerPlugin(): WorkerPlugin {
  let ctxRef: WorkerPluginContext | null = null
  let config: PiImageGenConfig = normalizeConfig(null)

  const loadConfig = async (ctx: WorkerPluginContext): Promise<PiImageGenConfig> => {
    const stored = await ctx.storage.get<Partial<PiImageGenConfig>>(STORAGE_CONFIG_KEY)
    config = normalizeConfig(stored)
    return config
  }

  const saveConfig = async (
    ctx: WorkerPluginContext,
    patch: PiImageGenConfigPatch
  ): Promise<PiImageGenConfig> => {
    const merged: Partial<PiImageGenConfig> = {
      ...config,
      ...patch
    }
    config = normalizeConfig(merged)
    await ctx.storage.set(STORAGE_CONFIG_KEY, config)
    ctx.emit('config_updated', { config })
    return config
  }

  const tools: AppToolDefinition[] = [
    {
      name: 'generate_image',
      label: '图像生成',
      scope: 'all',
      description:
        '使用用户配置的图像生成模型根据提示词生成图片并保存到本地磁盘。返回保存的本地绝对路径与模型生成说明。',
      parameters: {
        type: 'object',
        properties: {
          prompt: {
            type: 'string',
            description:
              '详细的图像生成提示词，清晰描述主体、风格、构图、光线、色调与细节。'
          },
          outputPath: {
            type: 'string',
            description:
              '可选输出文件路径（可为相对当前工作区的路径或绝对路径，例如 assets/banner.png）；留空将自动保存到默认输出目录。'
          },
          size: {
            type: 'string',
            description:
              '可选尺寸（如 1024x1024、1536x1024、1024x1536、1792x1024、auto）；留空使用插件默认配置。'
          },
          quality: {
            type: 'string',
            enum: ['auto', 'standard', 'hd', 'low', 'medium', 'high'],
            description: '可选画质等级；留空使用插件默认配置。'
          },
          n: {
            type: 'integer',
            description: '生成图片数量（1~4，默认 1）。'
          },
          model: {
            type: 'string',
            description: '可选临时覆盖的模型 ID；留空使用插件设置中选中的默认模型。'
          }
        },
        required: ['prompt']
      },
      async execute(args, toolCtx) {
        if (ctxRef) {
          await loadConfig(ctxRef)
        }
        const prompt = String(args.prompt ?? '').trim()
        if (!prompt) {
          return {
            content: '错误：prompt 不能为空，请提供清晰的图像生成描述。',
            isError: true
          }
        }

        const model =
          typeof args.model === 'string' && args.model.trim()
            ? args.model.trim()
            : config.model.trim()
        const baseUrl = config.baseUrl.trim()
        const apiKey = config.apiKey.trim()

        if (!baseUrl) {
          return {
            content:
              '错误：尚未配置图像生成 API Base URL。请前往「设置 → 图像生成」完成配置。',
            isError: true
          }
        }
        if (!model) {
          return {
            content:
              '错误：尚未选择图像生成模型。请前往「设置 → 图像生成」选择或输入模型 ID。',
            isError: true
          }
        }
        if (!apiKey && !isLocalUrl(baseUrl)) {
          return {
            content:
              '错误：尚未配置图像生成 API Key。请前往「设置 → 图像生成」填写 API Key。',
            isError: true
          }
        }

        const n = clampInt(args.n, 1, 1, 4)
        const size =
          typeof args.size === 'string' && args.size.trim()
            ? args.size.trim()
            : 'auto'
        const quality =
          typeof args.quality === 'string' && args.quality.trim()
            ? args.quality.trim()
            : config.defaultQuality

        toolCtx.onProgress(`正在调用 ${model} 生成图像…`)

        const { signal, cleanup } = createLinkedAbortSignal(
          config.timeoutSeconds * 1000,
          toolCtx.signal
        )

        try {
          let generated: { images: RawImageArtifact[]; textNote?: string }
          if (config.apiFormat === 'google-gemini') {
            generated = await generateViaGoogleGemini({
              baseUrl,
              apiKey,
              model,
              prompt,
              n,
              size,
              signal
            })
          } else if (config.apiFormat === 'openai-chat') {
            generated = await generateViaOpenAIChat({
              baseUrl,
              apiKey,
              model,
              prompt,
              size,
              signal
            })
          } else {
            generated = await generateViaOpenAIImages({
              baseUrl,
              apiKey,
              model,
              prompt,
              n,
              size,
              quality,
              signal
            })
          }

          const outputPathArg =
            typeof args.outputPath === 'string' ? args.outputPath : undefined
          const fallbackDir = ctxRef
            ? join(ctxRef.pluginDataDir, 'outputs')
            : process.cwd()

          const savedImages: PiImageGenResultImage[] = []
          for (let i = 0; i < generated.images.length; i++) {
            const art = generated.images[i]
            const filePath = resolveSavePath({
              outputPathArg,
              defaultOutputDir: config.defaultOutputDir,
              cwd: toolCtx.cwd,
              fallbackDir,
              index: i,
              total: generated.images.length,
              mimeType: art.mimeType
            })
            mkdirSync(dirname(filePath), { recursive: true })
            writeFileSync(filePath, art.buffer)
            savedImages.push({
              filePath,
              fileName: basename(filePath),
              mimeType: art.mimeType,
              sizeBytes: art.buffer.length,
              revisedPrompt: art.revisedPrompt
            })
          }

          const lines: string[] = [
            `已使用模型 \`${model}\` 成功生成 ${savedImages.length} 张图像：`
          ]
          for (const img of savedImages) {
            const kb = img.sizeBytes ? `${(img.sizeBytes / 1024).toFixed(1)} KB` : ''
            lines.push(`- 文件路径：${img.filePath}${kb ? ` (${kb})` : ''}`)
            if (img.revisedPrompt) {
              lines.push(`  - 改写后的提示词：${img.revisedPrompt}`)
            }
          }
          if (generated.textNote) {
            lines.push(`\n模型附注：${generated.textNote}`)
          }

          const details: PiImageGenToolDetails = {
            prompt,
            model,
            apiFormat: config.apiFormat,
            size,
            quality,
            images: savedImages,
            textNote: generated.textNote
          }

          return {
            content: lines.join('\n'),
            details
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          return {
            content: `图像生成失败（模型 ${model}）：${message}`,
            isError: true,
            details: {
              prompt,
              model,
              apiFormat: config.apiFormat,
              size,
              quality,
              images: []
            } satisfies PiImageGenToolDetails
          }
        } finally {
          cleanup()
        }
      }
    }
  ]

  return {
    manifest: {
      id: 'pi-image-gen',
      name: '图像生成 (pi-image-gen)',
      version: '0.1.0',
      description:
        '配置图像生成模型（API URL / Key / 模型选择），启用后在设置中显示配置页并向 Pi 暴露 generate_image 图像生成工具。',
      author: 'Pi-App',
      defaultEnabled: true
    },

    tools,

    systemPromptSection() {
      const configured = Boolean(
        config.baseUrl.trim() &&
          config.model.trim() &&
          (config.apiKey.trim() || isLocalUrl(config.baseUrl))
      )
      if (configured) {
        return [
          '## 图像生成能力 (pi-image-gen)',
          `- 你拥有 \`generate_image\` 工具，当前默认模型为 \`${config.model}\`（协议：${config.apiFormat}）。`,
          '- 当用户需要创作配图、UI 概念图、图标、插画或海报时，可直接调用 `generate_image` 生成图片并保存到本地工作区，随后向用户说明文件路径。'
        ].join('\n')
      }
      return [
        '## 图像生成能力 (pi-image-gen)',
        '- `generate_image` 工具已启用，但尚未完成 API Key 或模型配置；如需生图请提示用户前往「设置 → 图像生成」填写配置。'
      ].join('\n')
    },

    async onActivate(ctx) {
      ctxRef = ctx
      await loadConfig(ctx)
    },

    async onDeactivate() {
      ctxRef = null
    },

    actions: {
      async getConfig(_payload, ctx) {
        ctxRef = ctx
        return loadConfig(ctx)
      },

      async saveConfig(payload, ctx) {
        ctxRef = ctx
        return saveConfig(ctx, (payload ?? {}) as PiImageGenConfigPatch)
      },

      async fetchModels(payload, ctx): Promise<PiImageGenFetchModelsResult> {
        ctxRef = ctx
        const req = (payload ?? {}) as PiImageGenFetchModelsRequest
        const current = await loadConfig(ctx)
        const apiFormat =
          req.apiFormat && VALID_FORMATS.has(req.apiFormat)
            ? req.apiFormat
            : current.apiFormat
        const baseUrl =
          typeof req.baseUrl === 'string' && req.baseUrl.trim()
            ? req.baseUrl.trim()
            : current.baseUrl
        const apiKey =
          typeof req.apiKey === 'string' ? req.apiKey.trim() : current.apiKey

        const result = await fetchRemoteModels(apiFormat, baseUrl, apiKey)
        const models =
          result.sourceCount > 0
            ? result.models
            : [...IMAGE_GEN_FORMAT_DEFAULTS[apiFormat].presetModels]
        return {
          models,
          sourceCount: result.sourceCount
        }
      },

      async testConnection(payload, ctx): Promise<PiImageGenTestResult> {
        ctxRef = ctx
        const req = (payload ?? {}) as PiImageGenFetchModelsRequest
        const current = await loadConfig(ctx)
        const apiFormat =
          req.apiFormat && VALID_FORMATS.has(req.apiFormat)
            ? req.apiFormat
            : current.apiFormat
        const baseUrl =
          typeof req.baseUrl === 'string' && req.baseUrl.trim()
            ? req.baseUrl.trim()
            : current.baseUrl
        const apiKey =
          typeof req.apiKey === 'string' ? req.apiKey.trim() : current.apiKey

        const startedAt = Date.now()
        try {
          const result = await fetchRemoteModels(apiFormat, baseUrl, apiKey)
          return {
            ok: true,
            latencyMs: Date.now() - startedAt,
            modelCount: result.sourceCount,
            message:
              result.sourceCount > 0
                ? `连接成功，获取到 ${result.sourceCount} 个可用模型`
                : '连接成功，但接口未返回模型列表（仍可手动输入模型 ID）'
          }
        } catch (err) {
          return {
            ok: false,
            latencyMs: Date.now() - startedAt,
            message: err instanceof Error ? err.message : String(err)
          }
        }
      }
    }
  }
}
