import {
  createReadStream,
  existsSync,
  mkdirSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, extname, isAbsolute, join, resolve } from 'node:path'
import * as lark from '@larksuiteoapi/node-sdk'
import QRCode from 'qrcode'
import type {
  AppSettings,
  Attachment,
  ChatMessage,
  ThinkingLevel,
  UIRequest,
  UIResponse
} from '../../../shared/models'
import {
  dmChatId,
  groupChatId,
  type BotTimelineMessage,
  type PiBotSnapshot
} from '../../../shared/pi-bot-types'
import type {
  PiImConfigPatch,
  PiImConnectionState,
  PiImDomain,
  PiImManualBindPayload,
  PiImPresenceMode,
  PiImPublicConfig,
  PiImQrState,
  PiImStatusSnapshot,
  PiImSummaryPreset
} from '../../../shared/pi-im-types'
import type {
  WorkspaceScheduledTaskInput,
  WorkspaceScheduledTaskPatch,
  WorkspaceScheduleType,
  WorkspaceSessionMode
} from '../../../shared/scheduled-task-types'
import type {
  AppToolDefinition,
  WorkerPlugin,
  WorkerPluginContext
} from '../../../shared/plugin-types'
import type { AppEvent } from '../../../shared/protocol'
import { isScheduledTaskSession } from '../../scheduled-session-registry'

interface StoredPiImConfig {
  appId?: string
  appSecret?: string
  domain: PiImDomain
  boundOpenId?: string
  boundChatId?: string
  pairingCode?: string
  defaultWorkspaceId: string
  defaultModel?: { provider: string; id: string }
  defaultThinkingLevel: ThinkingLevel
  presence: PiImPresenceMode
  summaryPreset: PiImSummaryPreset
  summaryMaxChars: number
  summaryCustomPrompt?: string
  summaryDirectBypass: boolean
  activeSessionId?: string
  botName?: string
}

interface NotificationDigest {
  timestamp: number
  workspaceId: string
  workspaceName: string
  cwd: string
  sessionId: string
  sessionTitle: string
  status: 'done' | 'error'
  summary: string
}

interface NoticeMessageMeta {
  sessionId: string
  workspaceName: string
  sessionTitle: string
}

interface PendingFeishuTurn {
  chatId: string
  replyToMessageId?: string
  startedAt: number
}

interface LiveTurnBuffer {
  messageId: string
  blockOrder: string[]
  textBlocks: Map<string, string>
  toolNamesByCallId: Map<string, string>
  toolNotes: string[]
}

const DEFAULT_STORED_CONFIG: StoredPiImConfig = {
  domain: 'feishu',
  defaultWorkspaceId: '',
  defaultThinkingLevel: 'medium',
  presence: 'working',
  summaryPreset: 'standard',
  summaryMaxChars: 300,
  summaryCustomPrompt: '',
  summaryDirectBypass: true
}

const SUMMARY_MIN_CHARS = 50
const SUMMARY_MAX_CHARS = 2000
const COMMAND_CENTER_DIGEST_MAX_CHARS = 180

const MAX_NOTICE_META_ENTRIES = 300
const MAX_PENDING_NOTIFICATIONS_PER_SESSION = 30
const MAX_PROCESSED_MSG_IDS = 300
const FEISHU_TEXT_CHUNK_LIMIT = 3600
const FEISHU_IMAGE_MAX_BYTES = 10 * 1024 * 1024
const FEISHU_FILE_MAX_BYTES = 30 * 1024 * 1024
const FEISHU_DOWNLOAD_MAX_BYTES = 100 * 1024 * 1024
const INLINE_IMAGE_DATA_URL_MAX_BYTES = 10 * 1024 * 1024

type FeishuUploadFileType = 'opus' | 'mp4' | 'pdf' | 'doc' | 'xls' | 'ppt' | 'stream'

interface InboundFeishuResourceRef {
  resourceType: 'image' | 'file'
  fileKey: string
  fileName?: string
  kindHint: 'image' | 'file' | 'audio' | 'media'
}

interface ParsedInboundFeishuMessage {
  text: string
  resources: InboundFeishuResourceRef[]
  supported: boolean
}

const FEISHU_NATIVE_IMAGE_EXTS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.bmp',
  '.ico',
  '.tif',
  '.tiff',
  '.heic'
])

const VISION_INLINE_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif'])

function resolveFeishuFileType(fileName: string): FeishuUploadFileType {
  const ext = extname(fileName).toLowerCase()
  switch (ext) {
    case '.opus':
      return 'opus'
    case '.mp4':
      return 'mp4'
    case '.pdf':
      return 'pdf'
    case '.doc':
    case '.docx':
      return 'doc'
    case '.xls':
    case '.xlsx':
      return 'xls'
    case '.ppt':
    case '.pptx':
      return 'ppt'
    default:
      return 'stream'
  }
}

function guessMimeTypeFromExt(fileName: string): string {
  const ext = extname(fileName).toLowerCase()
  switch (ext) {
    case '.png':
      return 'image/png'
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    case '.webp':
      return 'image/webp'
    case '.gif':
      return 'image/gif'
    case '.bmp':
      return 'image/bmp'
    case '.ico':
      return 'image/x-icon'
    case '.tif':
    case '.tiff':
      return 'image/tiff'
    case '.heic':
      return 'image/heic'
    case '.svg':
      return 'image/svg+xml'
    case '.pdf':
      return 'application/pdf'
    case '.txt':
    case '.log':
      return 'text/plain'
    case '.md':
    case '.markdown':
      return 'text/markdown'
    case '.json':
      return 'application/json'
    case '.csv':
      return 'text/csv'
    case '.html':
    case '.htm':
      return 'text/html'
    case '.zip':
      return 'application/zip'
    case '.doc':
      return 'application/msword'
    case '.docx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    case '.xls':
      return 'application/vnd.ms-excel'
    case '.xlsx':
      return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    case '.ppt':
      return 'application/vnd.ms-powerpoint'
    case '.pptx':
      return 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    case '.mp4':
      return 'video/mp4'
    case '.mp3':
      return 'audio/mpeg'
    case '.wav':
      return 'audio/wav'
    case '.opus':
      return 'audio/opus'
    default:
      return 'application/octet-stream'
  }
}

function detectImageFormatFromBuffer(
  buf: Buffer
): { ext: string; mimeType: string } | null {
  if (buf.length < 4) return null
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { ext: '.png', mimeType: 'image/png' }
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: '.jpg', mimeType: 'image/jpeg' }
  }
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
    return { ext: '.gif', mimeType: 'image/gif' }
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { ext: '.webp', mimeType: 'image/webp' }
  }
  if (buf[0] === 0x42 && buf[1] === 0x4d) {
    return { ext: '.bmp', mimeType: 'image/bmp' }
  }
  if (buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] === 0x00) {
    return { ext: '.ico', mimeType: 'image/x-icon' }
  }
  if (
    (buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a && buf[3] === 0x00) ||
    (buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0x00 && buf[3] === 0x2a)
  ) {
    return { ext: '.tiff', mimeType: 'image/tiff' }
  }
  return null
}

function extFromContentType(contentType?: string): string {
  const mime = String(contentType ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase()
  switch (mime) {
    case 'image/png':
      return '.png'
    case 'image/jpeg':
    case 'image/jpg':
      return '.jpg'
    case 'image/webp':
      return '.webp'
    case 'image/gif':
      return '.gif'
    case 'image/bmp':
      return '.bmp'
    case 'image/tiff':
      return '.tiff'
    case 'application/pdf':
      return '.pdf'
    case 'audio/opus':
    case 'audio/ogg':
      return '.opus'
    case 'video/mp4':
      return '.mp4'
    default:
      return ''
  }
}

function extractFilenameFromDisposition(disposition?: string): string | undefined {
  if (!disposition) return undefined
  const utf8Match = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(disposition)
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/g, ''))
    } catch {
      return utf8Match[1].trim().replace(/^["']|["']$/g, '')
    }
  }
  const plainMatch = /filename\s*=\s*("([^"]+)"|([^;]+))/i.exec(disposition)
  const raw = plainMatch?.[2] || plainMatch?.[3]
  return raw ? raw.trim() : undefined
}

function sanitizeFilename(rawName: string | undefined, fallback: string): string {
  const base = basename(String(rawName ?? '').replace(/\\/g, '/').trim())
  const cleaned = base
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\.+$/g, '')
    .trim()
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback
  return cleaned.slice(0, 180)
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function formatFeishuApiError(err: unknown): string {
  let code: number | string | undefined
  let msg = ''
  if (err && typeof err === 'object') {
    const rec = err as Record<string, unknown>
    const resp = rec.response as Record<string, unknown> | undefined
    const respData = resp?.data as Record<string, unknown> | undefined
    if (respData && typeof respData === 'object') {
      if (respData.code !== undefined) code = respData.code as number | string
      if (typeof respData.msg === 'string') msg = respData.msg
    }
    if (!msg && typeof rec.msg === 'string') msg = rec.msg
    if (code === undefined && rec.code !== undefined) code = rec.code as number | string
    if (!msg && rec instanceof Error) msg = rec.message
    if (!msg && typeof rec.message === 'string') msg = rec.message
  }
  if (!msg) msg = err instanceof Error ? err.message : String(err)

  const combined = `${code ?? ''} ${msg}`.toLowerCase()
  const isScopeIssue =
    String(code) === '99991672' ||
    combined.includes('im:resource') ||
    combined.includes('no permission') ||
    combined.includes('access denied') ||
    combined.includes('lacks scope') ||
    combined.includes('permission')

  const baseText = code !== undefined ? `[${code}] ${msg}` : msg
  if (isScopeIssue) {
    return `${baseText}（飞书应用可能缺少「im:resource」文件与图片资源权限：请在飞书开放平台勾选 im:resource 并发布新版本，或在 Pi Desktop「设置 → 飞书IM助理」中重新扫码绑定）`
  }
  return baseText
}

async function extractFeishuErrorMessage(err: unknown): Promise<string> {
  if (err && typeof err === 'object') {
    const resp = (err as Record<string, unknown>).response as
      | Record<string, unknown>
      | undefined
    const respData = resp?.data
    if (
      respData &&
      typeof respData === 'object' &&
      typeof (respData as NodeJS.ReadableStream).on === 'function' &&
      (respData as { readable?: boolean }).readable !== false
    ) {
      try {
        const chunks: Buffer[] = []
        let len = 0
        await new Promise<void>((resolvePromise) => {
          const stream = respData as NodeJS.ReadableStream
          stream.on('data', (chunk: Buffer | string) => {
            if (len >= 16_384) return
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
            chunks.push(buf)
            len += buf.length
          })
          stream.on('end', () => resolvePromise())
          stream.on('error', () => resolvePromise())
        })
        const raw = Buffer.concat(chunks).toString('utf-8').trim()
        if (raw) {
          try {
            return formatFeishuApiError(JSON.parse(raw))
          } catch {
            return formatFeishuApiError(new Error(raw))
          }
        }
      } catch {
        // fall through to sync formatter
      }
    }
  }
  return formatFeishuApiError(err)
}

function resolveLocalMediaPath(
  rawPath: string,
  cwd?: string,
  fallbackDir?: string
): string {
  let cleaned = rawPath.trim()
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim()
  }
  if (cleaned.startsWith('~/') || cleaned.startsWith('~\\')) {
    cleaned = join(homedir(), cleaned.slice(2))
  }
  if (isAbsolute(cleaned)) return resolve(cleaned)

  if (cwd) {
    const candidate = resolve(cwd, cleaned)
    if (existsSync(candidate)) return candidate
  }
  if (fallbackDir) {
    const candidate = resolve(fallbackDir, cleaned)
    if (existsSync(candidate)) return candidate
  }
  return resolve(cwd || fallbackDir || process.cwd(), cleaned)
}

function generatePairingCode(): string {
  return String(Math.floor(100000 + Math.random() * 900000))
}

function clampSummaryMaxChars(val: unknown, fallback = 300): number {
  const num = Number(val)
  if (!Number.isFinite(num)) return fallback
  return Math.min(SUMMARY_MAX_CHARS, Math.max(SUMMARY_MIN_CHARS, Math.round(num)))
}

function normalizeSummaryPreset(val: unknown): PiImSummaryPreset {
  if (val === 'concise' || val === 'standard' || val === 'detailed' || val === 'custom') {
    return val
  }
  return 'standard'
}

interface ResolvedSummaryProfile {
  preset: PiImSummaryPreset
  label: string
  maxChars: number
  structured: boolean
  maxTokens: number
  customPrompt: string
}

function resolveSummaryProfile(cfg: {
  summaryPreset?: PiImSummaryPreset
  summaryMaxChars?: number
  summaryCustomPrompt?: string
}): ResolvedSummaryProfile {
  const preset = normalizeSummaryPreset(cfg.summaryPreset)
  switch (preset) {
    case 'concise':
      return {
        preset: 'concise',
        label: '简洁',
        maxChars: 100,
        structured: false,
        maxTokens: 260,
        customPrompt: ''
      }
    case 'detailed':
      return {
        preset: 'detailed',
        label: '详细',
        maxChars: 800,
        structured: true,
        maxTokens: 1400,
        customPrompt: ''
      }
    case 'custom': {
      const maxChars = clampSummaryMaxChars(cfg.summaryMaxChars, 300)
      return {
        preset: 'custom',
        label: '自定义',
        maxChars,
        structured: maxChars >= 150,
        maxTokens: Math.min(2400, Math.max(260, Math.ceil(maxChars * 2))),
        customPrompt: String(cfg.summaryCustomPrompt ?? '').trim()
      }
    }
    case 'standard':
    default:
      return {
        preset: 'standard',
        label: '标准',
        maxChars: 300,
        structured: true,
        maxTokens: 600,
        customPrompt: ''
      }
  }
}

function truncateChars(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  const chars = Array.from(clean)
  if (chars.length <= maxChars) return clean
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`
}

function cleanMarkdownText(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function truncateMarkdownPreservingLines(text: string, maxChars: number): string {
  const clean = cleanMarkdownText(text)
  const chars = Array.from(clean)
  if (chars.length <= maxChars) return clean
  let sliced = chars.slice(0, Math.max(1, maxChars - 1)).join('').trimEnd()
  // Avoid leaving an unclosed trailing "**" bold marker in Feishu lark_md
  const boldCount = (sliced.match(/\*\*/g) ?? []).length
  if (boldCount % 2 === 1) {
    const lastIdx = sliced.lastIndexOf('**')
    if (lastIdx !== -1) {
      sliced = `${sliced.slice(0, lastIdx)}${sliced.slice(lastIdx + 2)}`.trimEnd()
    }
  }
  return `${sliced}…`
}

function stripOuterSummaryWrappers(raw: string): string {
  let text = raw.trim()
  const fenceMatch = /^```(?:markdown|md|text)?\s*\n([\s\S]*?)\n```$/i.exec(text)
  if (fenceMatch?.[1]) {
    text = fenceMatch[1].trim()
  }
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'")) ||
    (text.startsWith('「') && text.endsWith('」')) ||
    (text.startsWith('『') && text.endsWith('』'))
  ) {
    text = text.slice(1, -1).trim()
  }
  return text
}

function formatUiRequestFeishuCard(
  request: UIRequest,
  workspaceName: string,
  sessionTitle: string
): { card: Record<string, unknown>; fallbackText: string } {
  const p = request.payload
  const shortId = request.requestId.slice(-6)
  const isDestructive = p.kind === 'confirm' && Boolean(p.destructive)
  const headerTitle = `⚠️ 等待交互确认 · ${workspaceName}`

  const lines: string[] = [`**${p.title}**`]
  if (p.message?.trim()) {
    lines.push(p.message.trim())
  }

  let guideLine = ''
  if (p.kind === 'confirm') {
    const okLabel = p.confirmLabel || '确认'
    const cancelLabel = p.cancelLabel || '取消'
    guideLine = `👉 **引用本消息回复** \`确认\`（${okLabel}）或 \`取消\`（${cancelLabel}）；也可发送 \`/confirm\` / \`/cancel\` 或直接告诉我帮你处理。`
  } else if (p.kind === 'select') {
    const optLines = p.options.map((opt, idx) => {
      const desc = opt.description ? ` — ${opt.description}` : ''
      const defMark = p.defaultValue && opt.value === p.defaultValue ? ' *(默认)*' : ''
      return `${idx + 1}. **${opt.label}**${defMark}${desc}`
    })
    lines.push(optLines.join('\n'))
    guideLine =
      '👉 **引用本消息回复**对应序号（如 `1`）或选项名称，或回复 `取消`；也可发送 `/reply 1` 或直接告诉我选哪项。'
  } else if (p.kind === 'input') {
    if (p.placeholder) lines.push(`提示：${p.placeholder}`)
    if (p.defaultValue) lines.push(`默认值：\`${p.defaultValue}\``)
    guideLine =
      '👉 **引用本消息回复**你要输入的内容，或回复 `取消`；也可发送 `/reply 你的内容`。'
  } else if (p.kind === 'editor') {
    if (p.initialText) {
      lines.push(`当前初始文本预览：\n${truncateMarkdownPreservingLines(p.initialText, 300)}`)
    }
    guideLine =
      '👉 **引用本消息回复**修改后的完整文本，或回复 `取消`；也可发送 `/reply 文本内容`。'
  }

  if (guideLine) {
    lines.push(guideLine)
  }

  const bodyMd = lines.join('\n\n')
  const card = {
    config: { wide_screen_mode: true },
    header: {
      title: { tag: 'plain_text', content: headerTitle },
      template: isDestructive ? 'red' : 'orange'
    },
    elements: [
      {
        tag: 'div',
        text: {
          tag: 'lark_md',
          content: bodyMd
        }
      },
      {
        tag: 'note',
        elements: [
          {
            tag: 'plain_text',
            content: `会话：${sessionTitle} · 请求 ID：${shortId} · 支持在飞书直接远程确认`
          }
        ]
      }
    ]
  }

  const fallbackText = `${headerTitle}\n${bodyMd}\n（会话：${sessionTitle} · 请求 ID：${shortId}）`
  return { card, fallbackText }
}

function parseUiReplyFromText(
  request: UIRequest,
  rawText: string
): { response?: UIResponse; summary?: string; error?: string } {
  const trimmed = rawText.trim()
  const lower = trimmed.toLowerCase()
  const p = request.payload

  const cancelSet = new Set([
    '取消',
    '拒绝',
    '否',
    '不',
    '不同意',
    '算了',
    'cancel',
    'no',
    'n',
    'reject',
    'deny',
    '/cancel'
  ])

  if (p.kind === 'confirm') {
    const confirmSet = new Set([
      '确认',
      '同意',
      '是',
      '好',
      '好的',
      '行',
      '确定',
      '批准',
      '允许',
      '通过',
      'ok',
      'yes',
      'y',
      'confirm',
      'approve',
      '1',
      '/confirm',
      ...(p.confirmLabel ? [p.confirmLabel.trim().toLowerCase()] : [])
    ])
    const confirmCancelSet = new Set([
      ...cancelSet,
      '0',
      ...(p.cancelLabel ? [p.cancelLabel.trim().toLowerCase()] : [])
    ])
    if (confirmSet.has(lower)) {
      return {
        response: { cancelled: false, value: true },
        summary: `已同意「${p.title}」`
      }
    }
    if (confirmCancelSet.has(lower)) {
      return {
        response: { cancelled: true },
        summary: `已取消「${p.title}」`
      }
    }
    return {
      error: `当前请求「${p.title}」需要确认，请回复「确认」或「取消」。`
    }
  }

  if (p.kind === 'select') {
    if (cancelSet.has(lower) || lower === '0') {
      return {
        response: { cancelled: true },
        summary: `已取消选择「${p.title}」`
      }
    }
    const idxNum = Number(trimmed)
    if (Number.isInteger(idxNum) && idxNum >= 1 && idxNum <= p.options.length) {
      const picked = p.options[idxNum - 1]
      return {
        response: { cancelled: false, value: picked.value },
        summary: `已为「${p.title}」选择：${picked.label}`
      }
    }
    const matched =
      p.options.find((o) => o.value.toLowerCase() === lower || o.label.toLowerCase() === lower) ??
      p.options.find(
        (o) =>
          o.label.toLowerCase().includes(lower) || o.value.toLowerCase().includes(lower)
      )
    if (matched) {
      return {
        response: { cancelled: false, value: matched.value },
        summary: `已为「${p.title}」选择：${matched.label}`
      }
    }
    const listText = p.options.map((o, i) => `${i + 1}. ${o.label}`).join(' / ')
    return {
      error: `未匹配到选项，请回复序号 1-${p.options.length} 或选项名称（${listText}），或回复「取消」。`
    }
  }

  // input / editor
  if (lower === '取消' || lower === 'cancel' || lower === '/cancel') {
    return {
      response: { cancelled: true },
      summary: `已取消输入「${p.title}」`
    }
  }
  return {
    response: { cancelled: false, value: trimmed },
    summary: `已提交「${p.title}」的输入内容`
  }
}

function splitLongText(text: string, limit = FEISHU_TEXT_CHUNK_LIMIT): string[] {
  const trimmed = text.trim()
  if (!trimmed) return ['（本次执行未返回文本内容）']
  if (trimmed.length <= limit) return [trimmed]

  const chunks: string[] = []
  let rest = trimmed
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n\n', limit)
    if (cut < limit * 0.5) cut = rest.lastIndexOf('\n', limit)
    if (cut < limit * 0.5) cut = limit
    chunks.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest) chunks.push(rest)
  return chunks
}

function extractPostBody(parsed: Record<string, unknown>): {
  title: string
  content: unknown[]
} {
  if (Array.isArray(parsed.content) || typeof parsed.title === 'string') {
    return {
      title: typeof parsed.title === 'string' ? parsed.title.trim() : '',
      content: Array.isArray(parsed.content) ? parsed.content : []
    }
  }
  for (const val of Object.values(parsed)) {
    if (val && typeof val === 'object') {
      const rec = val as Record<string, unknown>
      if (Array.isArray(rec.content) || typeof rec.title === 'string') {
        return {
          title: typeof rec.title === 'string' ? rec.title.trim() : '',
          content: Array.isArray(rec.content) ? rec.content : []
        }
      }
    }
  }
  return { title: '', content: [] }
}

function parseInboundFeishuMessage(
  messageType: string,
  rawContent: string
): ParsedInboundFeishuMessage {
  try {
    const parsed = JSON.parse(rawContent) as Record<string, unknown>
    if (messageType === 'text') {
      const text = String(parsed.text ?? '')
        .replace(/<at\b[^>]*>.*?<\/at>/gi, '')
        .trim()
      return { text, resources: [], supported: true }
    }

    if (messageType === 'post') {
      const { title, content } = extractPostBody(parsed)
      const lines: string[] = []
      const resources: InboundFeishuResourceRef[] = []
      if (title) lines.push(title)
      for (const para of content) {
        if (!Array.isArray(para)) continue
        const parts: string[] = []
        for (const node of para) {
          if (!node || typeof node !== 'object') continue
          const rec = node as Record<string, unknown>
          if (rec.tag === 'text' && typeof rec.text === 'string') {
            parts.push(rec.text)
          } else if (rec.tag === 'a' && typeof rec.text === 'string') {
            parts.push(rec.text)
          } else if (rec.tag === 'md' && typeof rec.text === 'string') {
            parts.push(rec.text)
          } else if (rec.tag === 'code_block' && typeof rec.text === 'string') {
            const lang = typeof rec.language === 'string' ? rec.language : ''
            parts.push(`\n\`\`\`${lang}\n${rec.text}\n\`\`\`\n`)
          } else if (rec.tag === 'img' && typeof rec.image_key === 'string' && rec.image_key) {
            resources.push({
              resourceType: 'image',
              fileKey: rec.image_key,
              kindHint: 'image'
            })
          } else if (rec.tag === 'media' && typeof rec.file_key === 'string' && rec.file_key) {
            resources.push({
              resourceType: 'file',
              fileKey: rec.file_key,
              fileName: typeof rec.file_name === 'string' ? rec.file_name : undefined,
              kindHint: 'media'
            })
          }
        }
        const line = parts.join('').trim()
        if (line) lines.push(line)
      }
      return { text: lines.join('\n').trim(), resources, supported: true }
    }

    if (messageType === 'image') {
      const imageKey = typeof parsed.image_key === 'string' ? parsed.image_key.trim() : ''
      if (!imageKey) return { text: '', resources: [], supported: true }
      return {
        text: '',
        resources: [
          {
            resourceType: 'image',
            fileKey: imageKey,
            kindHint: 'image'
          }
        ],
        supported: true
      }
    }

    if (messageType === 'file') {
      const fileKey = typeof parsed.file_key === 'string' ? parsed.file_key.trim() : ''
      const fileName = typeof parsed.file_name === 'string' ? parsed.file_name.trim() : undefined
      if (!fileKey) return { text: '', resources: [], supported: true }
      return {
        text: '',
        resources: [
          {
            resourceType: 'file',
            fileKey,
            fileName,
            kindHint: 'file'
          }
        ],
        supported: true
      }
    }

    if (messageType === 'audio') {
      const fileKey = typeof parsed.file_key === 'string' ? parsed.file_key.trim() : ''
      if (!fileKey) return { text: '', resources: [], supported: true }
      return {
        text: '',
        resources: [
          {
            resourceType: 'file',
            fileKey,
            fileName: 'voice.opus',
            kindHint: 'audio'
          }
        ],
        supported: true
      }
    }

    if (messageType === 'media') {
      const fileKey = typeof parsed.file_key === 'string' ? parsed.file_key.trim() : ''
      const fileName =
        typeof parsed.file_name === 'string' && parsed.file_name.trim()
          ? parsed.file_name.trim()
          : 'video.mp4'
      if (!fileKey) return { text: '', resources: [], supported: true }
      return {
        text: '',
        resources: [
          {
            resourceType: 'file',
            fileKey,
            fileName,
            kindHint: 'media'
          }
        ],
        supported: true
      }
    }

    return { text: '', resources: [], supported: false }
  } catch {
    return { text: '', resources: [], supported: false }
  }
}

function extractTurnExchange(messages: ChatMessage[], lastError?: string): {
  userPrompt: string
  assistantText: string
  toolSummary: string
} {
  let userPrompt = ''
  const assistantTextParts: string[] = []
  const toolNotes: string[] = []

  // Only inspect assistant messages strictly after the latest user message.
  // Never cross a user message boundary to pick up a stale reply from an earlier turn.
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (msg.role === 'user') {
      userPrompt = msg.content.trim()
      break
    }
    if (msg.role === 'assistant') {
      const textParts: string[] = []
      for (const blk of msg.blocks) {
        if (blk.type === 'text' && blk.content.trim()) {
          textParts.push(blk.content.trim())
        } else if (blk.type === 'error' && blk.message.trim()) {
          textParts.push(`错误：${blk.message.trim()}`)
        } else if (blk.type === 'tool_call') {
          toolNotes.push(
            `${blk.toolName}(${blk.status === 'success' ? '成功' : blk.status})`
          )
        }
      }
      const joined = textParts.join('\n\n').trim()
      if (joined) {
        assistantTextParts.unshift(joined)
      }
    }
  }

  let assistantText = assistantTextParts.join('\n\n').trim()
  if (!assistantText && lastError) {
    assistantText = `执行失败：${lastError}`
  }

  return {
    userPrompt,
    assistantText,
    toolSummary: toolNotes.reverse().slice(-6).join('、')
  }
}

function formatSessionTranscriptForTool(messages: ChatMessage[], maxTurns: number): string {
  const recent = messages.slice(-Math.max(2, maxTurns * 2))
  if (recent.length === 0) return '（该会话暂无消息记录）'

  const lines: string[] = []
  let totalChars = 0
  const MAX_CHARS = 18_000

  for (const msg of recent) {
    let entry = ''
    if (msg.role === 'user') {
      const attNote = msg.attachments?.length
        ? `\n[附件: ${msg.attachments.map((a) => (a.path ? `${a.name} (${a.path})` : a.name)).join(', ')}]`
        : ''
      entry = `[用户]\n${msg.content.trim()}${attNote}`
    } else if (msg.role === 'system') {
      entry = `[系统通知] ${msg.title ? `${msg.title}：` : ''}${msg.content.trim()}`
    } else {
      const parts: string[] = []
      for (const blk of msg.blocks) {
        if (blk.type === 'text' && blk.content.trim()) {
          parts.push(blk.content.trim())
        } else if (blk.type === 'tool_call') {
          const argsPreview = JSON.stringify(blk.args).slice(0, 220)
          const resPreview = (blk.resultText || blk.partialOutput || '').slice(0, 500)
          parts.push(
            `[工具 ${blk.toolName}(${argsPreview}) -> ${blk.status}]${resPreview ? `\n${resPreview}` : ''}`
          )
        } else if (blk.type === 'error') {
          parts.push(`[错误] ${blk.message}`)
        }
      }
      entry = `[助手]\n${parts.join('\n\n')}`
    }
    if (!entry.trim()) continue
    if (totalChars + entry.length > MAX_CHARS) {
      const remain = MAX_CHARS - totalChars
      if (remain > 200) {
        lines.push(`${entry.slice(0, remain)}\n...(输出过长已截断)`)
      }
      break
    }
    totalChars += entry.length
    lines.push(entry)
  }

  return lines.join('\n\n---\n\n')
}

function buildFallbackSummary(
  title: string,
  assistantText: string,
  toolSummary: string,
  reason: 'done' | 'aborted' | 'error',
  maxChars = 300,
  structured = true
): string {
  const cleanTitle = truncateChars(title || '任务', 24)
  if (reason === 'error') {
    const errText = assistantText || '执行异常'
    if (structured) {
      return truncateMarkdownPreservingLines(`**${cleanTitle}（异常）**\n${errText}`, maxChars)
    }
    return truncateChars(`${cleanTitle}失败：${errText}`, maxChars)
  }
  const body = assistantText || (toolSummary ? `已执行 ${toolSummary}` : '已完成')
  if (structured) {
    return truncateMarkdownPreservingLines(`**${cleanTitle}**\n${body}`, maxChars)
  }
  return truncateChars(`${cleanTitle}：${body}`, maxChars)
}

function formatNotificationPreamble(
  notices: NotificationDigest[],
  quotedMeta?: NoticeMessageMeta,
  extraNotes?: string
): string | undefined {
  const sections: string[] = []

  if (notices.length > 0) {
    const rows = notices.map((n, idx) => {
      const timeStr = new Date(n.timestamp).toLocaleTimeString('zh-CN', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      })
      const statusLabel = n.status === 'error' ? '异常' : '完成'
      return `${idx + 1}. [${timeStr}] 项目「${n.workspaceName}」(workspaceId: ${n.workspaceId || 'standalone'}, cwd: ${n.cwd}) · 会话「${n.sessionTitle}」(sessionId: ${n.sessionId}) · 状态: ${statusLabel}\n   摘要：${n.summary}`
    })
    sections.push(
      `以下是自上次对话以来，本地各项目或 Pi-Bot 新增的动态通知（已同步推送至飞书；普通项目会话可调用 im_read_session_detail / im_dispatch_task；Pi-Bot 单聊或群聊（sessionId 为 dm_* 或 group_*）可调用 im_list_bots / im_read_bot_chat 读取完整记录，并用 im_send_bot_message 直接向目标 Bot 或群聊发消息）：\n${rows.join('\n')}`
    )
  }

  if (quotedMeta) {
    sections.push(
      `用户在飞书中引用了历史通知：项目「${quotedMeta.workspaceName}」· 会话「${quotedMeta.sessionTitle}」(sessionId: ${quotedMeta.sessionId})。请优先围绕该任务/项目回答或调度。`
    )
  }

  if (extraNotes?.trim()) {
    sections.push(extraNotes.trim())
  }

  if (sections.length === 0) return undefined
  return sections.join('\n\n')
}

export function createPiImWorkerPlugin(): WorkerPlugin {
  let pluginCtx: WorkerPluginContext | null = null
  let config: StoredPiImConfig = { ...DEFAULT_STORED_CONFIG }
  let noticeMetaMap: Record<string, NoticeMessageMeta> = {}
  let pendingNotifications: Record<string, NotificationDigest[]> = {}
  let larkClient: lark.Client | null = null
  let wsClient: lark.WSClient | null = null
  let connectionState: PiImConnectionState = 'disconnected'
  let connectionError: string | undefined
  let qrState: PiImQrState = { status: 'idle' }
  let qrAbortController: AbortController | null = null
  let isActive = false

  const processedMessageIds = new Set<string>()
  const pendingFeishuTurns = new Map<string, PendingFeishuTurn[]>()
  const liveTurnBuffers = new Map<string, LiveTurnBuffer>()
  const dispatchedTaskSessions = new Set<string>()
  const lastSessionErrors = new Map<string, string>()

  const getActivePendingFeishuTurn = (
    sessionId: string
  ): PendingFeishuTurn | undefined => pendingFeishuTurns.get(sessionId)?.[0]

  const hasPendingFeishuTurn = (sessionId: string): boolean =>
    (pendingFeishuTurns.get(sessionId)?.length ?? 0) > 0

  const enqueuePendingFeishuTurn = (
    sessionId: string,
    turn: PendingFeishuTurn
  ): void => {
    const queue = pendingFeishuTurns.get(sessionId)
    if (queue) {
      queue.push(turn)
    } else {
      pendingFeishuTurns.set(sessionId, [turn])
    }
  }

  const replaceOrPushActivePendingFeishuTurn = (
    sessionId: string,
    turn: PendingFeishuTurn
  ): void => {
    const queue = pendingFeishuTurns.get(sessionId)
    if (queue && queue.length > 0) {
      queue[0] = turn
    } else {
      pendingFeishuTurns.set(sessionId, [turn])
    }
  }

  const removePendingFeishuTurn = (
    sessionId: string,
    turn: PendingFeishuTurn
  ): void => {
    const queue = pendingFeishuTurns.get(sessionId)
    if (!queue) return
    const idx = queue.indexOf(turn)
    if (idx !== -1) {
      queue.splice(idx, 1)
    }
    if (queue.length === 0) {
      pendingFeishuTurns.delete(sessionId)
    }
  }

  const shiftPendingFeishuTurn = (
    sessionId: string,
    clearRemaining: boolean
  ): PendingFeishuTurn | undefined => {
    const queue = pendingFeishuTurns.get(sessionId)
    if (!queue || queue.length === 0) return undefined
    const head = queue.shift()
    if (clearRemaining || queue.length === 0) {
      pendingFeishuTurns.delete(sessionId)
    }
    return head
  }

  const clearPendingFeishuTurns = (sessionId: string): void => {
    pendingFeishuTurns.delete(sessionId)
  }
  const seenBotNotificationIds = new Set<string>()
  const lastBotForwardAtByChat = new Map<string, number>()
  const dispatchedBotChats = new Map<string, number>()
  const DISPATCHED_BOT_CHAT_TTL_MS = 15 * 60_000
  const pendingUiNoticeByMsgId = new Map<string, string>()
  const pendingUiMetaByReqId = new Map<
    string,
    { request: UIRequest; sessionTitle: string; workspaceName: string; feishuMessageId?: string }
  >()

  const markBotChatDispatchedFromFeishu = (chatId: string): void => {
    dispatchedBotChats.set(chatId, Date.now())
  }

  const isRecentlyDispatchedBotChat = (chatId?: string): boolean => {
    if (!chatId) return false
    const ts = dispatchedBotChats.get(chatId)
    if (!ts) return false
    if (Date.now() - ts > DISPATCHED_BOT_CHAT_TTL_MS) {
      dispatchedBotChats.delete(chatId)
      return false
    }
    return true
  }

  const formatBotChatTranscript = (
    messages: BotTimelineMessage[],
    maxCount: number
  ): string => {
    const recent = messages.slice(-Math.max(1, maxCount))
    if (recent.length === 0) return '（该 Bot 会话暂无消息记录）'
    const lines: string[] = []
    let totalChars = 0
    const MAX_CHARS = 24_000

    for (const msg of recent) {
      const ts = new Date(msg.createdAt).toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
      })
      let entry = ''
      if (msg.kind === 'user') {
        entry = `[${ts}][用户]\n${msg.content.trim()}`
      } else if (msg.kind === 'bot') {
        entry = `[${ts}][${msg.botName}]\n${msg.content.trim()}`
      } else if (msg.kind === 'system') {
        entry = `[${ts}][系统] ${msg.content.trim()}`
      } else if (msg.kind === 'helper_card' && msg.helper.resultSummary) {
        entry = `[${ts}][${msg.helper.botName} · ${msg.helper.title}]\n${msg.helper.resultSummary.trim()}`
      }
      if (!entry.trim()) continue
      if (totalChars + entry.length > MAX_CHARS) {
        const remain = MAX_CHARS - totalChars
        if (remain > 200) {
          lines.push(`${entry.slice(0, remain)}\n...(消息过长已截断)`)
        }
        break
      }
      totalChars += entry.length
      lines.push(entry)
    }
    return lines.join('\n\n---\n\n')
  }

  const getPiBotSnapshotSafe = async (): Promise<PiBotSnapshot | null> => {
    if (!pluginCtx) return null
    try {
      return await pluginCtx.host.invokePlugin<PiBotSnapshot>('pi-bot', 'getSnapshot')
    } catch {
      return null
    }
  }

  const findBotByQuery = (
    snap: PiBotSnapshot,
    query?: string
  ): PiBotSnapshot['bots'][number] | undefined => {
    const q = String(query ?? '').trim().toLowerCase()
    if (!q) return undefined
    const clean = q.replace(/^@/, '')
    return (
      snap.bots.find((b) => b.id.toLowerCase() === clean) ??
      snap.bots.find((b) => b.name.toLowerCase() === clean) ??
      snap.bots.find(
        (b) =>
          b.name.toLowerCase().includes(clean) ||
          clean.includes(b.name.toLowerCase()) ||
          b.roleSummary.toLowerCase().includes(clean)
      )
    )
  }

  const findGroupByQuery = (
    snap: PiBotSnapshot,
    query?: string
  ): PiBotSnapshot['groups'][number] | undefined => {
    const q = String(query ?? '').trim().toLowerCase()
    if (!q) return undefined
    return (
      snap.groups.find((g) => g.id.toLowerCase() === q) ??
      snap.groups.find((g) => g.name.toLowerCase() === q) ??
      snap.groups.find(
        (g) =>
          g.name.toLowerCase().includes(q) || q.includes(g.name.toLowerCase())
      )
    )
  }

  const toPublicConfig = (): PiImPublicConfig => ({
    appId: config.appId,
    hasAppSecret: Boolean(config.appSecret),
    domain: config.domain,
    boundOpenId: config.boundOpenId,
    boundChatId: config.boundChatId,
    pairingCode: config.pairingCode,
    defaultWorkspaceId: config.defaultWorkspaceId,
    defaultModel: config.defaultModel ? { ...config.defaultModel } : undefined,
    defaultThinkingLevel: config.defaultThinkingLevel,
    presence: config.presence,
    summaryPreset: normalizeSummaryPreset(config.summaryPreset),
    summaryMaxChars: clampSummaryMaxChars(config.summaryMaxChars, 300),
    summaryCustomPrompt: config.summaryCustomPrompt ?? '',
    summaryDirectBypass: config.summaryDirectBypass !== false
  })

  const getSnapshot = (): PiImStatusSnapshot => ({
    config: toPublicConfig(),
    connectionState,
    connectionError,
    activeSessionId: config.activeSessionId,
    botName: config.botName,
    qr: { ...qrState }
  })

  const emitStatus = (): void => {
    pluginCtx?.emit('status_updated', getSnapshot())
  }

  const persistConfig = async (): Promise<void> => {
    if (!pluginCtx) return
    await pluginCtx.storage.set('config', config)
  }

  const persistNoticeMetaMap = async (): Promise<void> => {
    if (!pluginCtx) return
    const entries = Object.entries(noticeMetaMap)
    if (entries.length > MAX_NOTICE_META_ENTRIES) {
      noticeMetaMap = Object.fromEntries(entries.slice(-MAX_NOTICE_META_ENTRIES))
    }
    await pluginCtx.storage.set('noticeMetaMap', noticeMetaMap)
  }

  const persistPendingNotifications = async (): Promise<void> => {
    if (!pluginCtx) return
    await pluginCtx.storage.set('pendingNotifications', pendingNotifications)
  }

  const recordNoticeMeta = async (
    feishuMessageId: string | undefined,
    meta: NoticeMessageMeta
  ): Promise<void> => {
    if (!feishuMessageId) return
    noticeMetaMap[feishuMessageId] = meta
    await persistNoticeMetaMap()
  }

  const loadPersisted = async (ctx: WorkerPluginContext): Promise<void> => {
    const saved = await ctx.storage.get<Partial<StoredPiImConfig>>('config')
    const appSettings = ctx.host.getSettings()
    const workspaces = ctx.host.listWorkspaces()
    config = {
      ...DEFAULT_STORED_CONFIG,
      defaultWorkspaceId: workspaces[0]?.id ?? '',
      defaultThinkingLevel: appSettings.defaultThinkingLevel ?? 'medium',
      ...(saved ?? {})
    }
    config.summaryPreset = normalizeSummaryPreset(config.summaryPreset)
    config.summaryMaxChars = clampSummaryMaxChars(config.summaryMaxChars, 300)
    config.summaryCustomPrompt = String(config.summaryCustomPrompt ?? '')
    config.summaryDirectBypass = config.summaryDirectBypass !== false
    if (
      config.defaultWorkspaceId &&
      !workspaces.some((w) => w.id === config.defaultWorkspaceId)
    ) {
      config.defaultWorkspaceId = workspaces[0]?.id ?? ''
    }

    const savedNoticeMeta = await ctx.storage.get<Record<string, NoticeMessageMeta>>(
      'noticeMetaMap'
    )
    noticeMetaMap =
      savedNoticeMeta && typeof savedNoticeMeta === 'object' ? { ...savedNoticeMeta } : {}

    const savedPending = await ctx.storage.get<Record<string, NotificationDigest[]>>(
      'pendingNotifications'
    )
    pendingNotifications =
      savedPending && typeof savedPending === 'object' ? { ...savedPending } : {}
  }

  const resolveDomainEnum = (domain: PiImDomain): lark.Domain =>
    domain === 'lark' ? lark.Domain.Lark : lark.Domain.Feishu

  const sendFeishuText = async (
    target: { chatId?: string; openId?: string; replyToMessageId?: string },
    text: string
  ): Promise<string | undefined> => {
    if (!larkClient) return undefined
    try {
      if (target.replyToMessageId) {
        const res = await larkClient.im.v1.message.reply({
          path: { message_id: target.replyToMessageId },
          data: {
            msg_type: 'text',
            content: JSON.stringify({ text })
          }
        })
        return res?.data?.message_id
      }

      const receiveId = target.chatId || target.openId
      if (!receiveId) return undefined
      const receiveIdType = target.chatId ? 'chat_id' : 'open_id'

      const res = await larkClient.im.v1.message.create({
        params: { receive_id_type: receiveIdType },
        data: {
          receive_id: receiveId,
          msg_type: 'text',
          content: JSON.stringify({ text })
        }
      })
      return res?.data?.message_id
    } catch (err) {
      console.error('[pi-im] Failed to send Feishu text:', err)
      return undefined
    }
  }

  const sendFeishuCard = async (
    target: { chatId?: string; openId?: string },
    card: object,
    fallbackText: string
  ): Promise<string | undefined> => {
    if (!larkClient) return undefined
    const receiveId = target.chatId || target.openId
    if (!receiveId) return undefined
    const receiveIdType = target.chatId ? 'chat_id' : 'open_id'

    try {
      const res = await larkClient.im.v1.message.create({
        params: { receive_id_type: receiveIdType },
        data: {
          receive_id: receiveId,
          msg_type: 'interactive',
          content: JSON.stringify(card)
        }
      })
      if (res?.data?.message_id) {
        return res.data.message_id
      }
    } catch (err) {
      console.warn('[pi-im] Card send failed, falling back to plain text:', err)
    }
    return sendFeishuText(target, fallbackText)
  }

  const addFeishuReaction = async (
    messageId: string,
    emojiType = 'OK'
  ): Promise<void> => {
    if (!larkClient || !messageId) return
    try {
      await larkClient.im.v1.messageReaction.create({
        path: { message_id: messageId },
        data: {
          reaction_type: { emoji_type: emojiType }
        }
      })
    } catch {
      // Optional feedback; ignore if bot lacks reaction scope
    }
  }

  const sendFeishuRawMessage = async (
    target: { chatId?: string; openId?: string; replyToMessageId?: string },
    msgType: string,
    contentObj: Record<string, unknown>
  ): Promise<string> => {
    if (!larkClient) {
      throw new Error('飞书机器人尚未连接')
    }
    const content = JSON.stringify(contentObj)
    if (target.replyToMessageId) {
      const res = await larkClient.im.v1.message.reply({
        path: { message_id: target.replyToMessageId },
        data: {
          msg_type: msgType,
          content
        }
      })
      if (res?.code && res.code !== 0) {
        throw new Error(`[${res.code}] ${res.msg || '飞书消息发送失败'}`)
      }
      return res?.data?.message_id ?? ''
    }

    const receiveId = target.chatId || target.openId
    if (!receiveId) {
      throw new Error('尚未绑定飞书聊天对象（chatId / openId）')
    }
    const receiveIdType = target.chatId ? 'chat_id' : 'open_id'
    const res = await larkClient.im.v1.message.create({
      params: { receive_id_type: receiveIdType },
      data: {
        receive_id: receiveId,
        msg_type: msgType,
        content
      }
    })
    if (res?.code && res.code !== 0) {
      throw new Error(`[${res.code}] ${res.msg || '飞书消息发送失败'}`)
    }
    return res?.data?.message_id ?? ''
  }

  const sendFeishuFile = async (
    target: { chatId?: string; openId?: string; replyToMessageId?: string },
    filePath: string,
    opts?: { fileName?: string; caption?: string }
  ): Promise<{
    msgType: 'file'
    messageId: string
    fileKey: string
    fileName: string
    filePath: string
    sizeBytes: number
  }> => {
    if (!larkClient) {
      throw new Error('飞书机器人尚未连接，请先在「设置 → 飞书IM助理」中绑定并连接。')
    }
    if (!existsSync(filePath)) {
      throw new Error(`找不到本地文件：${filePath}`)
    }
    const st = statSync(filePath)
    if (!st.isFile()) {
      throw new Error(`目标路径不是普通文件（不能直接发送文件夹，请先打包为 zip）：${filePath}`)
    }
    if (st.size <= 0) {
      throw new Error(`文件内容为空（0 字节），飞书不支持上传空文件：${filePath}`)
    }
    if (st.size > FEISHU_FILE_MAX_BYTES) {
      throw new Error(
        `文件大小为 ${formatByteSize(st.size)}，超过飞书机器人 30 MB 的单文件上传上限：${filePath}`
      )
    }

    const displayName = sanitizeFilename(opts?.fileName || basename(filePath), basename(filePath))
    const fileType = resolveFeishuFileType(displayName)

    let fileKey = ''
    try {
      const uploaded = await larkClient.im.v1.file.create({
        data: {
          file_type: fileType,
          file_name: displayName,
          file: createReadStream(filePath)
        }
      })
      fileKey = uploaded?.file_key?.trim() ?? ''
    } catch (err) {
      throw new Error(`上传文件到飞书失败：${formatFeishuApiError(err)}`)
    }
    if (!fileKey) {
      throw new Error('上传文件到飞书成功但未返回 file_key')
    }

    let messageId = ''
    try {
      messageId = await sendFeishuRawMessage(target, 'file', { file_key: fileKey })
    } catch (err) {
      throw new Error(`发送飞书文件消息失败：${formatFeishuApiError(err)}`)
    }

    if (opts?.caption?.trim()) {
      await sendFeishuText(
        { chatId: target.chatId, openId: target.openId },
        opts.caption.trim()
      )
    }

    return {
      msgType: 'file',
      messageId,
      fileKey,
      fileName: displayName,
      filePath,
      sizeBytes: st.size
    }
  }

  const sendFeishuImage = async (
    target: { chatId?: string; openId?: string; replyToMessageId?: string },
    filePath: string,
    opts?: { caption?: string }
  ): Promise<{
    msgType: 'image' | 'file'
    messageId: string
    imageKey?: string
    fileKey?: string
    fileName: string
    filePath: string
    sizeBytes: number
    fallbackReason?: string
  }> => {
    if (!larkClient) {
      throw new Error('飞书机器人尚未连接，请先在「设置 → 飞书IM助理」中绑定并连接。')
    }
    if (!existsSync(filePath)) {
      throw new Error(`找不到本地图片：${filePath}`)
    }
    const st = statSync(filePath)
    if (!st.isFile()) {
      throw new Error(`目标路径不是图片文件：${filePath}`)
    }
    if (st.size <= 0) {
      throw new Error(`图片文件为空（0 字节），飞书不支持上传空图片：${filePath}`)
    }

    const ext = extname(filePath).toLowerCase()
    const isNativeImage = FEISHU_NATIVE_IMAGE_EXTS.has(ext)
    if (!isNativeImage || st.size > FEISHU_IMAGE_MAX_BYTES) {
      if (st.size <= FEISHU_FILE_MAX_BYTES) {
        const fallbackReason = !isNativeImage
          ? `格式 ${ext || '未知'} 不属于飞书原生图片消息格式，已自动改用文件消息发送`
          : `图片大小 ${formatByteSize(st.size)} 超过飞书图片消息 10 MB 限制，已自动改用文件消息发送`
        const sentFile = await sendFeishuFile(target, filePath, {
          caption: opts?.caption
        })
        return {
          ...sentFile,
          fallbackReason
        }
      }
      throw new Error(
        `图片大小为 ${formatByteSize(st.size)}，超过飞书 10 MB 图片上限与 30 MB 文件上限：${filePath}`
      )
    }

    let imageKey = ''
    try {
      const uploaded = await larkClient.im.v1.image.create({
        data: {
          image_type: 'message',
          image: createReadStream(filePath)
        }
      })
      imageKey = uploaded?.image_key?.trim() ?? ''
    } catch (err) {
      throw new Error(`上传图片到飞书失败：${formatFeishuApiError(err)}`)
    }
    if (!imageKey) {
      throw new Error('上传图片到飞书成功但未返回 image_key')
    }

    let messageId = ''
    try {
      messageId = await sendFeishuRawMessage(target, 'image', { image_key: imageKey })
    } catch (err) {
      throw new Error(`发送飞书图片消息失败：${formatFeishuApiError(err)}`)
    }

    if (opts?.caption?.trim()) {
      await sendFeishuText(
        { chatId: target.chatId, openId: target.openId },
        opts.caption.trim()
      )
    }

    return {
      msgType: 'image',
      messageId,
      imageKey,
      fileName: basename(filePath),
      filePath,
      sizeBytes: st.size
    }
  }

  const downloadFeishuMessageResource = async (
    ctx: WorkerPluginContext,
    messageId: string,
    ref: InboundFeishuResourceRef
  ): Promise<Attachment> => {
    if (!larkClient) {
      throw new Error('飞书机器人尚未连接')
    }
    let res: {
      getReadableStream: () => NodeJS.ReadableStream
      headers?: Record<string, unknown>
    }
    try {
      res = await larkClient.im.v1.messageResource.get({
        path: {
          message_id: messageId,
          file_key: ref.fileKey
        },
        params: {
          type: ref.resourceType
        }
      })
    } catch (err) {
      throw new Error(`下载飞书资源失败：${await extractFeishuErrorMessage(err)}`)
    }

    const chunks: Buffer[] = []
    let totalBytes = 0
    const stream = res.getReadableStream()
    await new Promise<void>((resolvePromise, rejectPromise) => {
      stream.on('data', (chunk: Buffer | string) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        totalBytes += buf.length
        if (totalBytes > FEISHU_DOWNLOAD_MAX_BYTES) {
          rejectPromise(new Error('资源超过 100 MB 下载大小限制'))
          return
        }
        chunks.push(buf)
      })
      stream.on('end', () => resolvePromise())
      stream.on('error', (err) => rejectPromise(err))
    })

    const buffer = Buffer.concat(chunks)
    const contentType = String(
      res.headers?.['content-type'] ?? res.headers?.['Content-Type'] ?? ''
    ).toLowerCase()
    const disposition = String(
      res.headers?.['content-disposition'] ?? res.headers?.['Content-Disposition'] ?? ''
    )

    // Detect JSON error payload accidentally returned on a 200 stream
    if (contentType.includes('application/json') && buffer.length < 64 * 1024) {
      try {
        const maybeErr = JSON.parse(buffer.toString('utf-8')) as {
          code?: number
          msg?: string
        }
        if (typeof maybeErr.code === 'number' && maybeErr.code !== 0) {
          throw new Error(formatFeishuApiError(maybeErr))
        }
      } catch (parseErr) {
        if (parseErr instanceof Error && parseErr.message.includes('[')) {
          throw parseErr
        }
      }
    }

    const detectedImg = detectImageFormatFromBuffer(buffer)
    const dispName = extractFilenameFromDisposition(disposition)
    const rawName = ref.fileName || dispName

    let displayName: string
    if (ref.kindHint === 'image') {
      const ext =
        (rawName ? extname(rawName).toLowerCase() : '') ||
        detectedImg?.ext ||
        extFromContentType(contentType) ||
        '.png'
      displayName = sanitizeFilename(
        rawName || `feishu-image-${ref.fileKey.slice(-8)}${ext}`,
        `feishu-image${ext}`
      )
      if (!extname(displayName)) displayName += ext
    } else {
      const fallbackExt =
        detectedImg?.ext ||
        extFromContentType(contentType) ||
        (ref.kindHint === 'audio' ? '.opus' : ref.kindHint === 'media' ? '.mp4' : '')
      const fallbackName = `feishu-${ref.kindHint}-${ref.fileKey.slice(-8)}${fallbackExt}`
      displayName = sanitizeFilename(rawName, fallbackName)
      if (!extname(displayName) && fallbackExt) {
        displayName += fallbackExt
      }
    }

    const now = new Date()
    const dateFolder = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    const inboxDir = join(ctx.pluginDataDir, 'inbox', dateFolder)
    mkdirSync(inboxDir, { recursive: true })

    const stamp = `${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`
    const shortId = Math.random().toString(36).slice(2, 6)
    const savedPath = join(inboxDir, `${stamp}_${shortId}_${displayName}`)
    writeFileSync(savedPath, buffer)

    const ext = extname(displayName).toLowerCase()
    const mimeType =
      detectedImg?.mimeType ||
      (contentType && !contentType.includes('octet-stream')
        ? contentType.split(';')[0].trim()
        : '') ||
      guessMimeTypeFromExt(displayName)

    const isImageAttachment =
      ref.kindHint === 'image' ||
      (Boolean(detectedImg) && VISION_INLINE_IMAGE_EXTS.has(ext) && buffer.length <= INLINE_IMAGE_DATA_URL_MAX_BYTES)

    const includeDataUrl =
      isImageAttachment &&
      VISION_INLINE_IMAGE_EXTS.has(ext) &&
      buffer.length <= INLINE_IMAGE_DATA_URL_MAX_BYTES

    return {
      id: `feishu-${isImageAttachment ? 'img' : 'file'}-${Date.now()}-${shortId}`,
      kind: isImageAttachment ? 'image' : 'file',
      name: displayName,
      path: savedPath,
      mimeType,
      dataUrl: includeDataUrl
        ? `data:${mimeType};base64,${buffer.toString('base64')}`
        : undefined,
      sizeBytes: buffer.length
    }
  }

  const disconnectFeishu = (): void => {
    if (wsClient) {
      try {
        wsClient.close({ force: true })
      } catch {
        // ignore close errors
      }
      wsClient = null
    }
    larkClient = null
    connectionState = 'disconnected'
    connectionError = undefined
    emitStatus()
  }

  const createConfiguredFeishuSession = async (ctx: WorkerPluginContext) => {
    const workspaces = ctx.host.listWorkspaces()
    const ws = config.defaultWorkspaceId
      ? workspaces.find((w) => w.id === config.defaultWorkspaceId)
      : undefined
    const detail = await ctx.host.createSession({
      workspaceId: ws?.id ?? '',
      cwd: ws?.path,
      source: 'feishu',
      model: config.defaultModel ? { ...config.defaultModel } : undefined,
      thinkingLevel: config.defaultThinkingLevel
    })
    config.activeSessionId = detail.id
    await persistConfig()
    emitStatus()
    return detail
  }

  /**
   * Always resolves to a single active `source === 'feishu'` command-center session.
   * Only `/new` (or clicking `+` in the desktop Feishu section) creates a new one.
   */
  const ensureActiveFeishuSession = async (ctx: WorkerPluginContext) => {
    const all = ctx.host.listSessions()
    if (config.activeSessionId) {
      const existing = all.find(
        (s) => s.id === config.activeSessionId && s.source === 'feishu' && !s.archived
      )
      if (existing) {
        return ctx.host.getSession(existing.id)
      }
    }

    // Fall back to the most recent non-archived Feishu session if present
    const latestFeishu = all.find((s) => s.source === 'feishu' && !s.archived)
    if (latestFeishu) {
      config.activeSessionId = latestFeishu.id
      await persistConfig()
      emitStatus()
      return ctx.host.getSession(latestFeishu.id)
    }

    return createConfiguredFeishuSession(ctx)
  }

  const enqueueNotificationForFeishuSession = async (
    ctx: WorkerPluginContext,
    digest: NotificationDigest
  ): Promise<string> => {
    const feishuSession = await ensureActiveFeishuSession(ctx)
    const list = pendingNotifications[feishuSession.id] ?? []
    list.push(digest)
    pendingNotifications[feishuSession.id] = list.slice(
      -MAX_PENDING_NOTIFICATIONS_PER_SESSION
    )
    await persistPendingNotifications()

    // Also render a clean notice in the desktop Feishu session timeline
    ctx.host.emitSystemNotice(feishuSession.id, {
      kind: digest.status === 'error' ? 'warning' : 'info',
      title: `飞书通知 · ${digest.workspaceName}`,
      content: `${digest.summary}（来源会话：${digest.sessionTitle}）`
    })

    return feishuSession.id
  }

  const executeFeishuPrompt = async (
    ctx: WorkerPluginContext,
    sessionId: string,
    text: string,
    chatId: string,
    messageId: string,
    quotedMeta?: NoticeMessageMeta,
    attachments?: Attachment[],
    extraPreamble?: string,
    alreadyAcked?: boolean
  ): Promise<void> => {
    if (!alreadyAcked) {
      void addFeishuReaction(messageId, 'OK')
    }

    let detail
    try {
      detail = await ctx.host.getSession(sessionId)
    } catch {
      detail = await createConfiguredFeishuSession(ctx)
      sessionId = detail.id
    }

    // Drain any unread task notifications accumulated for this unified Feishu session
    const queuedNotices = pendingNotifications[sessionId] ?? []
    if (queuedNotices.length > 0) {
      delete pendingNotifications[sessionId]
      await persistPendingNotifications()
    }

    const preamble = formatNotificationPreamble(queuedNotices, quotedMeta, extraPreamble)
    const pendingTurnEntry: PendingFeishuTurn = {
      chatId,
      replyToMessageId: messageId,
      startedAt: Date.now()
    }

    let insertedTurn = false
    try {
      const isBusy =
        detail.status === 'streaming' ||
        detail.status === 'waiting_ui' ||
        detail.status === 'compacting'
      if (isBusy) {
        const sendMode =
          ctx.host.getSettings().defaultMessageSendMode === 'follow_up'
            ? 'follow_up'
            : 'steer'
        const busyText = preamble
          ? `<feishu_context_preamble>\n${preamble}\n</feishu_context_preamble>\n\n${text}`
          : text
        if (sendMode === 'steer') {
          await ctx.host.steer(sessionId, busyText, attachments)
          replaceOrPushActivePendingFeishuTurn(sessionId, pendingTurnEntry)
          insertedTurn = true
          await sendFeishuText(
            { chatId, replyToMessageId: messageId },
            '⚡ 当前飞书会话正在执行中，已将你的消息直接插入引导。'
          )
        } else {
          await ctx.host.followUp(sessionId, busyText, attachments)
          enqueuePendingFeishuTurn(sessionId, pendingTurnEntry)
          insertedTurn = true
          await sendFeishuText(
            { chatId, replyToMessageId: messageId },
            '⏳ 当前飞书会话正在执行中，已将你的消息加入排队。'
          )
        }
      } else {
        enqueuePendingFeishuTurn(sessionId, pendingTurnEntry)
        insertedTurn = true
        await ctx.host.prompt({
          sessionId,
          text,
          attachments: attachments?.length ? attachments : undefined,
          contextPreamble: preamble
        })
      }
    } catch (err) {
      if (insertedTurn) {
        removePendingFeishuTurn(sessionId, pendingTurnEntry)
      }
      // Restore notices if prompt failed before reaching the model
      if (queuedNotices.length > 0) {
        pendingNotifications[sessionId] = [
          ...queuedNotices,
          ...(pendingNotifications[sessionId] ?? [])
        ].slice(-MAX_PENDING_NOTIFICATIONS_PER_SESSION)
        await persistPendingNotifications()
      }
      const errMsg = err instanceof Error ? err.message : String(err)
      await sendFeishuText(
        { chatId, replyToMessageId: messageId },
        `❌ 任务启动失败：${errMsg}`
      )
    }
  }

  const handleFeishuCommand = async (
    ctx: WorkerPluginContext,
    text: string,
    chatId: string,
    messageId: string
  ): Promise<boolean> => {
    const trimmed = text.trim()
    if (!trimmed.startsWith('/')) return false

    const spaceIdx = trimmed.indexOf(' ')
    const cmd = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).toLowerCase()
    const arg = spaceIdx === -1 ? '' : trimmed.slice(spaceIdx + 1).trim()

    if (cmd === '/help' || cmd === '/h') {
      await sendFeishuText(
        { chatId, replyToMessageId: messageId },
        [
          '🤖 Pi Desktop 飞书总控助手指令：',
          '/new [任务] - 开启全新飞书总控会话（可选直接执行任务）',
          '/stop - 中止当前飞书会话运行中的任务',
          '/status - 查看工作/摸鱼状态、摘要设置与当前飞书会话',
          '/mode work | slack - 切换「工作 / 摸鱼」状态（也可用 /工作、/摸鱼）',
          '/summary [简洁|标准|详细|自定义 <字数>] - 查看或切换推送摘要风格（支持 /summary 直发 开|关）',
          '/ui - 查看当前等待远程确认的交互弹窗',
          '/confirm [ID] | /cancel [ID] | /reply [ID:]<内容> - 远程响应交互确认弹窗（也可直接引用确认卡片回复）',
          '',
          '📎 双向图片与文件：可直接向机器人发图片、图文或文件，也可让助手把本地图片/截图/文档发送到你的手机飞书。',
          '🛠️ 全托管控制：可直接用自然语言让助手增删工作区、管理/切换会话模型与思考强度、管理定时任务、修改应用设置/全局指令/插件，以及远程确认弹窗。'
        ].join('\n')
      )
      return true
    }

    if (cmd === '/status') {
      const workspaces = ctx.host.listWorkspaces()
      const wsName =
        workspaces.find((w) => w.id === config.defaultWorkspaceId)?.name ?? '独立对话'
      const activeFeishu = ctx.host
        .listSessions()
        .find((s) => s.id === config.activeSessionId && s.source === 'feishu' && !s.archived)
      const summaryProfile = resolveSummaryProfile(config)
      const pendingUiCount = ctx.host.listPendingUIRequests().length
      await sendFeishuText(
        { chatId, replyToMessageId: messageId },
        [
          `状态：${config.presence === 'slacking' ? '🐟 摸鱼（桌面任务完成将自动推送摘要）' : '💼 工作（桌面模式）'}`,
          `推送摘要：${summaryProfile.label}（≤${summaryProfile.maxChars} 字${summaryProfile.structured ? ' · 结构化' : ' · 纯文本'} · 短回复直发：${config.summaryDirectBypass !== false ? '开' : '关'}）`,
          `默认工作区：${wsName}`,
          `默认模型：${config.defaultModel ? `${config.defaultModel.provider} / ${config.defaultModel.id}` : '跟随应用默认'}`,
          `思考强度：${config.defaultThinkingLevel}`,
          `当前飞书总控会话：${activeFeishu ? `${activeFeishu.title} (${activeFeishu.status})` : '尚未创建，发消息自动新建'}`,
          `本地项目数：${workspaces.length} 个 · 待确认弹窗：${pendingUiCount} 个`
        ].join('\n')
      )
      return true
    }

    if (cmd === '/summary' || cmd === '/摘要') {
      const profile = resolveSummaryProfile(config)
      if (!arg) {
        await sendFeishuText(
          { chatId, replyToMessageId: messageId },
          [
            `当前推送摘要配置：${profile.label}（≤${profile.maxChars} 字${profile.structured ? ' · 结构化 Markdown' : ' · 纯文本'}）`,
            `短回复免总结直发：${config.summaryDirectBypass !== false ? '已开启' : '已关闭'}`,
            ...(profile.customPrompt ? [`自定义要求：${profile.customPrompt}`] : []),
            '',
            '快捷用法：',
            '- /summary 简洁（100字） / 标准（300字） / 详细（800字）',
            '- /summary 自定义 500 [可选：自定义摘要要求]',
            '- /summary 直发 开 | 关'
          ].join('\n')
        )
        return true
      }

      const tokens = arg.split(/\s+/)
      const sub = (tokens[0] ?? '').toLowerCase()
      const rest = arg.slice(tokens[0].length).trim()

      if (sub === 'bypass' || sub === 'direct' || sub === '直发') {
        const val = (tokens[1] ?? '').toLowerCase()
        if (val === 'on' || val === 'true' || val === '1' || val === '开' || val === '开启') {
          config.summaryDirectBypass = true
        } else if (val === 'off' || val === 'false' || val === '0' || val === '关' || val === '关闭') {
          config.summaryDirectBypass = false
        } else {
          await sendFeishuText(
            { chatId, replyToMessageId: messageId },
            '用法：/summary 直发 开 或 /summary 直发 关'
          )
          return true
        }
        await persistConfig()
        emitStatus()
        await sendFeishuText(
          { chatId, replyToMessageId: messageId },
          `✅ 短回复免总结直发已${config.summaryDirectBypass ? '开启（原文不超过字数上限时直接发送，省去一次摘要调用）' : '关闭（所有任务完成均调用摘要模型总结）'}。`
        )
        return true
      }

      if (sub === 'concise' || sub === '简洁') {
        config.summaryPreset = 'concise'
      } else if (sub === 'standard' || sub === '标准') {
        config.summaryPreset = 'standard'
      } else if (sub === 'detailed' || sub === '详细') {
        config.summaryPreset = 'detailed'
      } else if (sub === 'custom' || sub === '自定义') {
        config.summaryPreset = 'custom'
        if (tokens[1]) {
          const parsedChars = Number(tokens[1])
          if (!Number.isFinite(parsedChars)) {
            await sendFeishuText(
              { chatId, replyToMessageId: messageId },
              `用法：/summary 自定义 <${SUMMARY_MIN_CHARS}-${SUMMARY_MAX_CHARS}> [可选自定义要求]`
            )
            return true
          }
          config.summaryMaxChars = clampSummaryMaxChars(parsedChars, config.summaryMaxChars)
          const extraPrompt = rest.slice(tokens[1].length).trim()
          if (extraPrompt) {
            config.summaryCustomPrompt = extraPrompt
          }
        }
      } else if (/^\d+$/.test(sub)) {
        config.summaryPreset = 'custom'
        config.summaryMaxChars = clampSummaryMaxChars(Number(sub), config.summaryMaxChars)
        if (rest) {
          config.summaryCustomPrompt = rest
        }
      } else {
        await sendFeishuText(
          { chatId, replyToMessageId: messageId },
          '用法：/summary 简洁 | 标准 | 详细 | 自定义 <字数> [自定义要求] | 直发 开/关'
        )
        return true
      }

      await persistConfig()
      emitStatus()
      const updated = resolveSummaryProfile(config)
      await sendFeishuText(
        { chatId, replyToMessageId: messageId },
        `✅ 已切换飞书推送摘要为「${updated.label}」（上限 ${updated.maxChars} 字${updated.structured ? ' · 结构化 Markdown' : ' · 纯文本'}）${updated.customPrompt ? `\n自定义要求：${updated.customPrompt}` : ''}`
      )
      return true
    }

    if (cmd === '/ui') {
      const list = ctx.host.listPendingUIRequests()
      if (list.length === 0) {
        await sendFeishuText(
          { chatId, replyToMessageId: messageId },
          '当前没有等待确认的交互弹窗。'
        )
        return true
      }
      const sessions = ctx.host.listSessions()
      const lines = list.map((req, idx) => {
        const sess = sessions.find((s) => s.id === req.sessionId)
        const shortId = req.requestId.slice(-6)
        const kindLabel =
          req.payload.kind === 'confirm'
            ? '确认'
            : req.payload.kind === 'select'
              ? '单选'
              : req.payload.kind === 'input'
                ? '输入'
                : '文本编辑'
        const extra =
          req.payload.kind === 'select'
            ? `\n   选项：${req.payload.options.map((o, i) => `${i + 1}.${o.label}`).join(' / ')}`
            : ''
        return `${idx + 1}. [${kindLabel}] 「${req.payload.title}」 (ID: ${shortId} · 会话: ${sess?.title ?? req.sessionId})${extra}`
      })
      await sendFeishuText(
        { chatId, replyToMessageId: messageId },
        [
          `当前有 ${list.length} 个待处理交互请求：`,
          ...lines,
          '',
          '用法：直接引用对应通知卡片回复，或发 /confirm [ID]、/cancel [ID]、/reply [ID:]<内容>。'
        ].join('\n')
      )
      return true
    }

    if (cmd === '/confirm' || cmd === '/cancel' || cmd === '/reply') {
      const pendingList = ctx.host.listPendingUIRequests()
      if (pendingList.length === 0) {
        await sendFeishuText(
          { chatId, replyToMessageId: messageId },
          '当前没有等待确认的交互请求。'
        )
        return true
      }

      const pickRequest = (idHint?: string): UIRequest | undefined => {
        const cleanHint = (idHint ?? '').trim()
        if (cleanHint) {
          return (
            pendingList.find((r) => r.requestId === cleanHint) ??
            pendingList.find(
              (r) => r.requestId.endsWith(cleanHint) || r.requestId.includes(cleanHint)
            )
          )
        }
        if (pendingList.length === 1) return pendingList[0]
        return undefined
      }

      if (cmd === '/confirm' || cmd === '/cancel') {
        const targetReq = pickRequest(arg)
        if (!targetReq) {
          await sendFeishuText(
            { chatId, replyToMessageId: messageId },
            pendingList.length > 1
              ? `当前有 ${pendingList.length} 个待确认请求，请附带请求 ID 后 6 位（如 ${cmd} ${pendingList[pendingList.length - 1].requestId.slice(-6)}），或先发 /ui 查看列表。`
              : `未找到 ID 匹配的待确认请求：${arg}`
          )
          return true
        }
        if (cmd === '/confirm' && targetReq.payload.kind !== 'confirm') {
          await sendFeishuText(
            { chatId, replyToMessageId: messageId },
            `请求「${targetReq.payload.title}」类型为 ${targetReq.payload.kind}，请使用 /reply <内容> 或引用原卡片回复。`
          )
          return true
        }
        const ok = ctx.host.respondUI(
          targetReq.requestId,
          cmd === '/confirm' ? { cancelled: false, value: true } : { cancelled: true }
        )
        await sendFeishuText(
          { chatId, replyToMessageId: messageId },
          ok
            ? `✅ ${cmd === '/confirm' ? '已同意' : '已取消'}「${targetReq.payload.title}」。`
            : '该交互请求已过期或已在桌面端处理。'
        )
        return true
      }

      // /reply [idPrefix:]<text>
      if (!arg) {
        await sendFeishuText(
          { chatId, replyToMessageId: messageId },
          '用法：/reply <选项序号或输入内容>（多个请求时可用 /reply <ID后6位>:<内容>）'
        )
        return true
      }
      let targetReq: UIRequest | undefined
      let replyBody = arg
      const colonIdx = arg.indexOf(':')
      if (colonIdx > 0 && colonIdx <= 24) {
        const maybeId = arg.slice(0, colonIdx).trim()
        const matched = pickRequest(maybeId)
        if (matched) {
          targetReq = matched
          replyBody = arg.slice(colonIdx + 1).trim()
        }
      }
      if (!targetReq) {
        targetReq = pickRequest()
      }
      if (!targetReq) {
        await sendFeishuText(
          { chatId, replyToMessageId: messageId },
          `当前有 ${pendingList.length} 个待处理请求，请用 /reply <ID后6位>:<内容> 指定目标，或先发 /ui 查看。`
        )
        return true
      }
      const parsedReply = parseUiReplyFromText(targetReq, replyBody)
      if (!parsedReply.response) {
        await sendFeishuText(
          { chatId, replyToMessageId: messageId },
          `⚠️ ${parsedReply.error ?? '回复内容无效'}`
        )
        return true
      }
      const ok = ctx.host.respondUI(targetReq.requestId, parsedReply.response)
      await sendFeishuText(
        { chatId, replyToMessageId: messageId },
        ok
          ? `✅ ${parsedReply.summary ?? '已提交响应'}。`
          : '该交互请求已过期或已在桌面端处理。'
      )
      return true
    }

    if (cmd === '/mode' || cmd === '/工作' || cmd === '/摸鱼') {
      let nextMode: PiImPresenceMode | null = null
      if (cmd === '/工作' || arg === 'work' || arg === 'working' || arg === '工作') {
        nextMode = 'working'
      } else if (
        cmd === '/摸鱼' ||
        arg === 'slack' ||
        arg === 'slacking' ||
        arg === 'away' ||
        arg === '摸鱼'
      ) {
        nextMode = 'slacking'
      }
      if (!nextMode) {
        await sendFeishuText(
          { chatId, replyToMessageId: messageId },
          '用法：/mode work（工作）或 /mode slack（摸鱼）'
        )
        return true
      }
      config.presence = nextMode
      await persistConfig()
      emitStatus()
      const summaryProfile = resolveSummaryProfile(config)
      await sendFeishuText(
        { chatId, replyToMessageId: messageId },
        nextMode === 'slacking'
          ? `🐟 已切换为「摸鱼」模式：任意项目会话完成后将自动推送「${summaryProfile.label}（≤${summaryProfile.maxChars} 字）」摘要到本对话。`
          : '💼 已切换为「工作」模式：暂停桌面会话完成摘要推送（通过飞书派发的任务完成后仍会汇报）。'
      )
      return true
    }

    if (cmd === '/new') {
      const detail = await createConfiguredFeishuSession(ctx)
      const workspaces = ctx.host.listWorkspaces()
      const wsName =
        workspaces.find((w) => w.id === detail.workspaceId)?.name ?? '独立对话'
      if (!arg) {
        await sendFeishuText(
          { chatId, replyToMessageId: messageId },
          `🆕 已开启新的飞书总控会话（默认工作区：${wsName} · 思考强度：${detail.thinkingLevel}），请发送你的指令。`
        )
        return true
      }
      await executeFeishuPrompt(ctx, detail.id, arg, chatId, messageId)
      return true
    }

    if (cmd === '/stop' || cmd === '/abort') {
      const activeFeishu = ctx.host
        .listSessions()
        .find((s) => s.id === config.activeSessionId && s.source === 'feishu' && !s.archived)
      if (!activeFeishu) {
        await sendFeishuText({ chatId, replyToMessageId: messageId }, '当前没有正在运行的飞书会话。')
        return true
      }
      clearPendingFeishuTurns(activeFeishu.id)
      liveTurnBuffers.delete(activeFeishu.id)
      await ctx.host.abort(activeFeishu.id)
      await sendFeishuText({ chatId, replyToMessageId: messageId }, '🛑 已中止当前飞书会话的执行。')
      return true
    }

    return false
  }

  const handleInboundMessage = async (
    ctx: WorkerPluginContext,
    data: {
      sender?: {
        sender_id?: { open_id?: string; user_id?: string; union_id?: string }
        sender_type?: string
      }
      message?: {
        message_id?: string
        parent_id?: string
        root_id?: string
        chat_id?: string
        chat_type?: string
        message_type?: string
        content?: string
      }
    }
  ): Promise<void> => {
    const msg = data.message
    const senderOpenId = data.sender?.sender_id?.open_id
    if (!msg?.message_id || !msg.chat_id) return
    if (data.sender?.sender_type === 'app') return

    // Deduplicate event redeliveries
    if (processedMessageIds.has(msg.message_id)) return
    processedMessageIds.add(msg.message_id)
    if (processedMessageIds.size > MAX_PROCESSED_MSG_IDS) {
      const first = processedMessageIds.values().next().value
      if (first) processedMessageIds.delete(first)
    }

    // Check owner binding BEFORE parsing or downloading any files
    if (config.boundOpenId && senderOpenId && senderOpenId !== config.boundOpenId) {
      await sendFeishuText(
        { chatId: msg.chat_id, replyToMessageId: msg.message_id },
        '⛔ 该机器人已绑定其他 Pi Desktop 拥有者，无权操作。'
      )
      return
    }

    const parsed = parseInboundFeishuMessage(
      msg.message_type ?? 'text',
      msg.content ?? '{}'
    )
    if (!parsed.supported) {
      await sendFeishuText(
        { chatId: msg.chat_id, replyToMessageId: msg.message_id },
        '当前支持文本、富文本、图片、文件及音视频消息，暂不支持该消息类型。'
      )
      return
    }
    if (!parsed.text && parsed.resources.length === 0) return

    // 1. Pairing / identity verification
    if (!config.boundOpenId) {
      if (config.pairingCode) {
        if (!parsed.text) {
          await sendFeishuText(
            { chatId: msg.chat_id, replyToMessageId: msg.message_id },
            '🔐 尚未完成身份绑定，请先发送 Pi Desktop「设置 → 飞书IM助理」中显示的 6 位数字配对码。'
          )
          return
        }
        const cleaned = parsed.text.replace(/^\/bind\s+/i, '').trim()
        if (cleaned !== config.pairingCode) {
          await sendFeishuText(
            { chatId: msg.chat_id, replyToMessageId: msg.message_id },
            '🔐 尚未完成身份绑定，请发送 Pi Desktop「pi-im 插件设置」中显示的 6 位配对码。'
          )
          return
        }
        config.boundOpenId = senderOpenId
        config.boundChatId = msg.chat_type === 'p2p' ? msg.chat_id : config.boundChatId
        config.pairingCode = undefined
        await persistConfig()
        emitStatus()
        await sendFeishuText(
          { chatId: msg.chat_id, replyToMessageId: msg.message_id },
          '✅ 飞书账号绑定成功！直接发送文字、图片或文件即可与 Pi Desktop 交互，发送 /help 查看可用指令。'
        )
        return
      } else if (senderOpenId) {
        config.boundOpenId = senderOpenId
        config.boundChatId = msg.chat_type === 'p2p' ? msg.chat_id : config.boundChatId
        await persistConfig()
        emitStatus()
      }
    }

    if (msg.chat_type === 'p2p' && config.boundChatId !== msg.chat_id) {
      config.boundChatId = msg.chat_id
      await persistConfig()
      emitStatus()
    }

    // 1.5 Direct quote-reply to a pending ui.request card -> resolve immediately without LLM round-trip
    if (parsed.resources.length === 0 && parsed.text) {
      const quotedUiReqId =
        (msg.parent_id ? pendingUiNoticeByMsgId.get(msg.parent_id) : undefined) ??
        (msg.root_id ? pendingUiNoticeByMsgId.get(msg.root_id) : undefined)
      if (quotedUiReqId) {
        const activeReq = ctx.host
          .listPendingUIRequests()
          .find((r) => r.requestId === quotedUiReqId)
        if (activeReq) {
          const parsedReply = parseUiReplyFromText(activeReq, parsed.text)
          if (!parsedReply.response) {
            await sendFeishuText(
              { chatId: msg.chat_id, replyToMessageId: msg.message_id },
              `⚠️ ${parsedReply.error ?? '未能识别你的回复内容'}`
            )
            return
          }
          const ok = ctx.host.respondUI(activeReq.requestId, parsedReply.response)
          await sendFeishuText(
            { chatId: msg.chat_id, replyToMessageId: msg.message_id },
            ok
              ? `✅ ${parsedReply.summary ?? '已远程完成交互确认'}，目标会话已继续执行。`
              : '该交互确认请求已过期或已在桌面端处理。'
          )
          return
        }
      }
    }

    // 2. Slash commands (text-only messages)
    if (
      parsed.resources.length === 0 &&
      parsed.text &&
      (await handleFeishuCommand(ctx, parsed.text, msg.chat_id, msg.message_id))
    ) {
      return
    }

    // 3. Download any inbound image / file resources to local inbox
    const attachments: Attachment[] = []
    const downloadErrors: string[] = []
    let acked = false
    if (parsed.resources.length > 0) {
      void addFeishuReaction(msg.message_id, 'OK')
      acked = true
      for (const ref of parsed.resources) {
        try {
          const att = await downloadFeishuMessageResource(ctx, msg.message_id, ref)
          attachments.push(att)
        } catch (err) {
          downloadErrors.push(err instanceof Error ? err.message : String(err))
        }
      }

      if (attachments.length === 0 && !parsed.text) {
        await sendFeishuText(
          { chatId: msg.chat_id, replyToMessageId: msg.message_id },
          `❌ 接收飞书附件失败：${downloadErrors.join('；')}`
        )
        return
      }
    }

    let promptText = parsed.text
    if (!promptText && attachments.length > 0) {
      const allImages = attachments.every((a) => a.kind === 'image')
      if (allImages) {
        promptText =
          attachments.length > 1
            ? `我通过飞书发送了 ${attachments.length} 张图片，请查看。`
            : '我通过飞书发送了一张图片，请查看。'
      } else {
        const names = attachments.map((a) => `「${a.name}」`).join('、')
        promptText = `我通过飞书发送了附件 ${names}，请查看。`
      }
    }

    let inboundMediaNote: string | undefined
    if (attachments.length > 0 || downloadErrors.length > 0) {
      const lines: string[] = []
      if (attachments.length > 0) {
        lines.push(
          '用户本次通过飞书发送了以下附件（均已自动保存到本地磁盘，可直接读取、编辑、复制或传递给脚本/项目会话处理）：'
        )
        for (const att of attachments) {
          const kindLabel = att.kind === 'image' ? '图片' : '文件'
          const sizeLabel =
            typeof att.sizeBytes === 'number' ? `, ${formatByteSize(att.sizeBytes)}` : ''
          lines.push(`- [${kindLabel}] ${att.name} (${att.path}${sizeLabel})`)
        }
      }
      if (downloadErrors.length > 0) {
        lines.push(`（另有 ${downloadErrors.length} 个飞书附件下载失败：${downloadErrors.join('；')}）`)
      }
      inboundMediaNote = lines.join('\n')
    }

    // 4. Always stay inside the single unified Feishu Command Center session!
    // If user quoted a specific notification card, pass its metadata as a context hint without leaving the session.
    const quotedMeta =
      (msg.parent_id ? noticeMetaMap[msg.parent_id] : undefined) ??
      (msg.root_id ? noticeMetaMap[msg.root_id] : undefined)

    const feishuSession = await ensureActiveFeishuSession(ctx)
    await executeFeishuPrompt(
      ctx,
      feishuSession.id,
      promptText,
      msg.chat_id,
      msg.message_id,
      quotedMeta,
      attachments.length > 0 ? attachments : undefined,
      inboundMediaNote,
      acked
    )
  }

  const connectFeishu = async (ctx: WorkerPluginContext): Promise<void> => {
    if (!config.appId || !config.appSecret) {
      disconnectFeishu()
      return
    }

    if (wsClient) {
      try {
        wsClient.close({ force: true })
      } catch {
        // ignore
      }
      wsClient = null
    }

    const domainEnum = resolveDomainEnum(config.domain)
    larkClient = new lark.Client({
      appId: config.appId,
      appSecret: config.appSecret,
      domain: domainEnum,
      loggerLevel: lark.LoggerLevel.warn
    })

    connectionState = 'connecting'
    connectionError = undefined
    emitStatus()

    const dispatcher = new lark.EventDispatcher({
      loggerLevel: lark.LoggerLevel.warn
    }).register({
      'im.message.receive_v1': async (data) => {
        try {
          await handleInboundMessage(ctx, data as Parameters<typeof handleInboundMessage>[1])
        } catch (err) {
          console.error('[pi-im] Error handling im.message.receive_v1:', err)
        }
      }
    })

    const nextWs = new lark.WSClient({
      appId: config.appId,
      appSecret: config.appSecret,
      domain: domainEnum,
      autoReconnect: true,
      loggerLevel: lark.LoggerLevel.warn,
      onReady: () => {
        if (wsClient !== nextWs) return
        connectionState = 'connected'
        connectionError = undefined
        emitStatus()
      },
      onReconnecting: () => {
        if (wsClient !== nextWs) return
        connectionState = 'reconnecting'
        emitStatus()
      },
      onReconnected: () => {
        if (wsClient !== nextWs) return
        connectionState = 'connected'
        connectionError = undefined
        emitStatus()
      },
      onError: (err) => {
        if (wsClient !== nextWs) return
        connectionState = 'error'
        connectionError = err instanceof Error ? err.message : String(err)
        emitStatus()
      }
    })

    wsClient = nextWs
    try {
      await nextWs.start({ eventDispatcher: dispatcher })
    } catch (err) {
      if (wsClient === nextWs) {
        connectionState = 'error'
        connectionError = err instanceof Error ? err.message : String(err)
        emitStatus()
      }
    }
  }

  const generateSlackingSummary = async (
    ctx: WorkerPluginContext,
    params: {
      workspaceName: string
      sessionTitle: string
      userPrompt: string
      assistantText: string
      toolSummary: string
      reason: 'done' | 'aborted' | 'error'
    }
  ): Promise<string> => {
    const profile = resolveSummaryProfile(config)
    const fallback = buildFallbackSummary(
      params.sessionTitle,
      params.assistantText,
      params.toolSummary,
      params.reason,
      profile.maxChars,
      profile.structured
    )

    // Smart direct bypass: if the assistant's reply itself already fits within maxChars, push directly without a second LLM call
    const rawAssistantText = cleanMarkdownText(params.assistantText || '')
    if (config.summaryDirectBypass !== false && rawAssistantText) {
      const directCandidate =
        params.reason === 'error' &&
        !/失败|错误|异常|error/i.test(rawAssistantText)
          ? `⚠️ 执行异常：\n${rawAssistantText}`
          : rawAssistantText
      if (Array.from(directCandidate).length <= profile.maxChars) {
        return profile.structured
          ? directCandidate
          : directCandidate.replace(/\s+/g, ' ').trim()
      }
    }

    try {
      // Full injection into a standalone summary API call (never pollutes the Feishu Command Center conversation)
      const fullResultText =
        params.assistantText.trim() || params.toolSummary || '任务已结束'
      const fullPromptText = params.userPrompt.trim() || params.sessionTitle

      const customExtra = profile.customPrompt
        ? `附加要求：${profile.customPrompt}`
        : ''

      const systemPrompt = profile.structured
        ? [
            '你是任务结果摘要助手。请根据给定的完整任务与执行结果，生成一份适合手机飞书卡片阅读的 Markdown 摘要（使用飞书 lark_md 语法）。',
            `硬性要求：1）总字数严格控制在 ${profile.maxChars} 字以内；2）第一行用 **粗体** 概括核心结论（做了什么 + 最终状态/成败）；3）随后用 2～6 条简洁要点（以 "- " 开头）提炼关键改动、涉及文件、核心结果、报错原因或后续建议；4）不要输出外层引号、代码块包裹或多余寒暄。`,
            customExtra
          ]
            .filter(Boolean)
            .join('\n')
        : [
            '你是任务结果摘要助手。请根据给定的完整任务与执行结果，用 1～2 句简洁自然的中文总结「什么任务 + 返回了什么核心结果/报错」。',
            `硬性要求：1）总字数严格控制在 ${profile.maxChars} 字以内；2）纯文本单段输出，不要使用 Markdown、换行、引号或前缀说明。`,
            customExtra
          ]
            .filter(Boolean)
            .join('\n')

      const promptLines = [
        `工作区：${params.workspaceName}`,
        `会话标题：${params.sessionTitle}`,
        `状态：${params.reason === 'error' ? '执行出错' : '执行完成'}`,
        `用户任务：\n${fullPromptText}`
      ]
      if (params.toolSummary) {
        promptLines.push(`工具调用概览：${params.toolSummary}`)
      }
      promptLines.push(`完整执行结果：\n${fullResultText}`)

      const raw = await ctx.host.completeText({
        providerId: config.defaultModel?.provider,
        modelId: config.defaultModel?.id,
        thinkingLevel: config.defaultThinkingLevel,
        systemPrompt,
        prompt: promptLines.join('\n\n'),
        maxTokens: profile.maxTokens,
        timeoutMs: 45_000
      })

      const unwrapped = stripOuterSummaryWrappers(raw)
      if (!unwrapped) return fallback
      return profile.structured
        ? truncateMarkdownPreservingLines(unwrapped, profile.maxChars)
        : truncateChars(unwrapped, profile.maxChars)
    } catch (err) {
      console.warn('[pi-im] Summary generation failed, using fallback:', err)
      return fallback
    }
  }

  const handleTurnCompleted = async (
    ctx: WorkerPluginContext,
    sessionId: string,
    reason: 'done' | 'aborted' | 'error',
    continuation?: 'steer' | 'follow_up',
    liveTurn?: LiveTurnBuffer
  ): Promise<void> => {
    if (sessionId.startsWith('pibot-')) return
    // Workspace scheduled task sessions handle their own Feishu forwarding based on task config
    if (isScheduledTaskSession(sessionId)) return

    // A steer (or background-task callback) only splits the UI assistant bubble mid-run;
    // the agent is still actively generating the steered reply, so keep pending turns intact.
    if (continuation === 'steer') return

    const pendingTurn = shiftPendingFeishuTurn(sessionId, !continuation)
    const wasDispatchedFromFeishu = continuation
      ? dispatchedTaskSessions.has(sessionId)
      : dispatchedTaskSessions.delete(sessionId)

    const lastError = lastSessionErrors.get(sessionId)
    lastSessionErrors.delete(sessionId)

    if (reason === 'aborted') return

    // Skip ephemeral side-inquiry sessions (not listed in persisted sessions)
    const persisted = ctx.host.listSessions().find((s) => s.id === sessionId)
    if (!persisted) return

    let detail
    try {
      detail = await ctx.host.getSession(sessionId)
    } catch {
      return
    }

    if (detail.source === 'pi-bot') return

    const liveAssistantText = liveTurn
      ? liveTurn.blockOrder
          .map((id) => liveTurn.textBlocks.get(id)?.trim() ?? '')
          .filter(Boolean)
          .join('\n\n')
          .trim()
      : ''
    const liveToolSummary = liveTurn ? liveTurn.toolNotes.slice(-6).join('、') : ''

    const fallbackExchange = extractTurnExchange(detail.messages, lastError)
    const userPrompt = fallbackExchange.userPrompt
    let assistantText: string
    let toolSummary: string

    if (liveTurn && (liveAssistantText || liveToolSummary)) {
      assistantText = liveAssistantText || (lastError ? `执行失败：${lastError}` : '')
      toolSummary = liveToolSummary
    } else if (lastError) {
      assistantText = `执行失败：${lastError}`
      toolSummary = liveToolSummary || fallbackExchange.toolSummary
    } else if (!continuation) {
      assistantText = fallbackExchange.assistantText
      toolSummary = fallbackExchange.toolSummary
    } else {
      assistantText = ''
      toolSummary = ''
    }

    // Case 1: Turn was directly inside the unified Feishu conversation -> send full reply back
    if (pendingTurn) {
      const fullReply =
        assistantText ||
        (toolSummary
          ? `✅ 已完成执行（工具：${toolSummary}）。`
          : '✅ 本轮任务已执行完成。')
      const chunks = splitLongText(fullReply)
      for (let i = 0; i < chunks.length; i++) {
        await sendFeishuText(
          {
            chatId: pendingTurn.chatId,
            replyToMessageId: i === 0 ? pendingTurn.replyToMessageId : undefined
          },
          chunks[i]
        )
      }
      return
    }

    // Do not self-notify when the active Feishu Command Center session itself finishes a desktop-triggered turn
    if (detail.source === 'feishu' && detail.id === config.activeSessionId) {
      return
    }

    // Case 2: Desktop project session (or Feishu-dispatched background task) finished
    // Notify if in 摸鱼 mode OR if this task was explicitly dispatched from Feishu via im_dispatch_task
    const shouldPushNotification =
      config.presence === 'slacking' || wasDispatchedFromFeishu
    if (!shouldPushNotification) return
    if (!larkClient || (!config.boundChatId && !config.boundOpenId)) return

    const workspaces = ctx.host.listWorkspaces()
    const workspaceName =
      workspaces.find((w) => w.id === detail.workspaceId)?.name ?? '独立对话'

    const summary = await generateSlackingSummary(ctx, {
      workspaceName,
      sessionTitle: detail.title,
      userPrompt,
      assistantText,
      toolSummary,
      reason
    })

    const commandCenterDigest = truncateChars(
      summary.replace(/\s+/g, ' ').trim(),
      COMMAND_CENTER_DIGEST_MAX_CHARS
    )

    const digest: NotificationDigest = {
      timestamp: Date.now(),
      workspaceId: detail.workspaceId,
      workspaceName,
      cwd: detail.cwd,
      sessionId: detail.id,
      sessionTitle: detail.title,
      status: reason === 'error' ? 'error' : 'done',
      summary: commandCenterDigest
    }

    // Inject compact notification digest into the single unified Feishu Command Center session
    await enqueueNotificationForFeishuSession(ctx, digest)

    const statusIcon = reason === 'error' ? '⚠️' : wasDispatchedFromFeishu ? '✅' : '🐟'
    const headerTitle =
      reason === 'error'
        ? `${statusIcon} 任务异常 · ${workspaceName}`
        : `${statusIcon} 任务完成 · ${workspaceName}`

    const card = {
      config: { wide_screen_mode: true },
      header: {
        title: { tag: 'plain_text', content: headerTitle },
        template: reason === 'error' ? 'red' : 'blue'
      },
      elements: [
        {
          tag: 'div',
          text: {
            tag: 'lark_md',
            content: summary
          }
        },
        {
          tag: 'note',
          elements: [
            {
              tag: 'plain_text',
              content: `会话：${detail.title} · 已同步至飞书总控上下文，可直接追问或派发任务（/new 开新会话）`
            }
          ]
        }
      ]
    }

    const fallbackText = `${headerTitle}\n${summary}\n（会话：${detail.title} · 已同步至飞书总控上下文，可直接追问或派发任务）`
    const sentMsgId = await sendFeishuCard(
      { chatId: config.boundChatId, openId: config.boundOpenId },
      card,
      fallbackText
    )

    await recordNoticeMeta(sentMsgId, {
      sessionId: detail.id,
      workspaceName,
      sessionTitle: detail.title
    })
  }

  // ============================================================================
  // Command Center Tools (only attached to source === 'feishu' sessions)
  // ============================================================================

  const feishuTools: AppToolDefinition[] = [
    {
      name: 'im_list_projects_and_sessions',
      label: '查看本地项目与会话状态',
      description:
        '列出 Pi Desktop 中所有已添加的本地项目（workspace）及各项目最近的会话列表与运行状态，便于跟踪进度和定位要查询或派发的目标。',
      scope: 'all',
      matchSession(meta) {
        return meta.source === 'feishu' || meta.source === 'pi-bot'
      },
      parameters: {
        type: 'object',
        properties: {
          limitPerWorkspace: {
            type: 'integer',
            description: '每个项目最多返回的近期会话数量，默认 5'
          }
        }
      },
      async execute(args) {
        if (!pluginCtx) {
          return { content: 'pi-im 插件尚未初始化', isError: true }
        }
        const limit = Math.min(20, Math.max(1, Number(args.limitPerWorkspace ?? 5) || 5))
        const workspaces = pluginCtx.host.listWorkspaces()
        const allSessions = pluginCtx.host.listSessions().filter((s) => !s.archived)
        const wsMap = new Map(workspaces.map((w) => [w.id, w]))

        const projects = workspaces.map((ws) => ({
          workspaceId: ws.id,
          name: ws.name,
          path: ws.path,
          sessions: allSessions
            .filter((s) => s.source !== 'feishu' && s.workspaceId === ws.id)
            .slice(0, limit)
            .map((s) => ({
              sessionId: s.id,
              title: s.title,
              status: s.status,
              messageCount: s.messageCount,
              updatedAt: new Date(s.updatedAt).toLocaleString('zh-CN')
            }))
        }))

        const standaloneSessions = allSessions
          .filter((s) => s.source !== 'feishu' && (!s.workspaceId || !wsMap.has(s.workspaceId)))
          .slice(0, limit)
          .map((s) => ({
            sessionId: s.id,
            title: s.title,
            status: s.status,
            messageCount: s.messageCount,
            updatedAt: new Date(s.updatedAt).toLocaleString('zh-CN')
          }))

        return {
          content: JSON.stringify({ projects, standaloneSessions }, null, 2),
          details: { projectCount: projects.length }
        }
      }
    },
    {
      name: 'im_read_session_detail',
      label: '查阅项目会话详情',
      description:
        '按需读取指定历史会话的近期对话记录、工具执行结果和错误信息。当用户追问某个已完成任务的具体细节（修改了什么文件、详细报错等）时调用。',
      scope: 'all',
      matchSession(meta) {
        return meta.source === 'feishu' || meta.source === 'pi-bot'
      },
      parameters: {
        type: 'object',
        properties: {
          sessionId: {
            type: 'string',
            description: '要读取的目标会话 ID（可从通知上下文或 im_list_projects_and_sessions 获取）'
          },
          maxTurns: {
            type: 'integer',
            description: '最多读取最近多少轮对话，默认 6（范围 1-20）'
          }
        },
        required: ['sessionId']
      },
      async execute(args) {
        if (!pluginCtx) {
          return { content: 'pi-im 插件尚未初始化', isError: true }
        }
        const sessionId = String(args.sessionId ?? '').trim()
        if (!sessionId) {
          return { content: '缺少 sessionId 参数', isError: true }
        }
        const maxTurns = Math.min(20, Math.max(1, Number(args.maxTurns ?? 6) || 6))
        try {
          // Seamlessly support reading Pi-Bot chatIds (dm_* / group_*) too
          if (sessionId.startsWith('dm_') || sessionId.startsWith('group_')) {
            const msgs = await pluginCtx.host.invokePlugin<BotTimelineMessage[]>(
              'pi-bot',
              'getChatMessages',
              { chatId: sessionId, limit: Math.min(50, maxTurns * 3) }
            )
            const snap = await getPiBotSnapshotSafe()
            const chatTitle = sessionId.startsWith('group_')
              ? (snap?.groups.find((g) => g.id === sessionId.slice(6))?.name ?? sessionId)
              : (snap?.bots.find((b) => b.id === sessionId.slice(3))?.name ?? sessionId)
            return {
              content: [
                `Pi-Bot ${sessionId.startsWith('group_') ? '群聊' : '单聊'}：${chatTitle} (chatId: ${sessionId})`,
                '',
                formatBotChatTranscript(msgs ?? [], maxTurns * 3)
              ].join('\n'),
              details: { chatId: sessionId, count: msgs?.length ?? 0 }
            }
          }

          const detail = await pluginCtx.host.getSession(sessionId)
          const ws = pluginCtx.host
            .listWorkspaces()
            .find((w) => w.id === detail.workspaceId)
          const transcript = formatSessionTranscriptForTool(detail.messages, maxTurns)
          return {
            content: [
              `项目：${ws?.name ?? '独立对话'} (${detail.cwd})`,
              `会话：${detail.title} (sessionId: ${detail.id})`,
              `状态：${detail.status}`,
              '',
              transcript
            ].join('\n'),
            details: { sessionId: detail.id, title: detail.title, status: detail.status }
          }
        } catch (err) {
          return {
            content: `读取会话失败：${err instanceof Error ? err.message : String(err)}`,
            isError: true
          }
        }
      }
    },
    {
      name: 'im_dispatch_task',
      label: '向项目会话派发任务',
      description:
        '将任务派发给指定项目的真实会话在后台执行。传 sessionId 时会在原会话中继续执行（保留原上下文）；不传 sessionId 而传 workspaceId 或 workspaceName 时，会在目标项目下新建一个独立会话执行。派发后立即返回，任务完成后会自动按配置的摘要风格向飞书推送卡片摘要并同步到本总控会话。',
      scope: 'all',
      matchSession(meta) {
        return meta.source === 'feishu' || meta.source === 'pi-bot'
      },
      parameters: {
        type: 'object',
        properties: {
          prompt: {
            type: 'string',
            description: '需要派发执行的明确任务指令'
          },
          sessionId: {
            type: 'string',
            description: '可选：目标已有会话 ID（用于在原任务上下文中继续追问或追加工作）'
          },
          workspaceId: {
            type: 'string',
            description: '可选：目标项目 workspaceId（不传 sessionId 时在此项目新建任务会话）'
          },
          workspaceName: {
            type: 'string',
            description: '可选：目标项目名称（不传 sessionId 和 workspaceId 时按名称匹配项目）'
          }
        },
        required: ['prompt']
      },
      async execute(args, toolCtx) {
        if (!pluginCtx) {
          return { content: 'pi-im 插件尚未初始化', isError: true }
        }
        const prompt = String(args.prompt ?? '').trim()
        if (!prompt) {
          return { content: '缺少 prompt 任务指令', isError: true }
        }

        const workspaces = pluginCtx.host.listWorkspaces()
        const targetSessionId = String(args.sessionId ?? '').trim()

        try {
          if (targetSessionId) {
            if (targetSessionId === toolCtx.sessionId) {
              return {
                content: '不能将任务派发给当前飞书总控会话自身，请直接回答或指定具体的项目会话。',
                isError: true
              }
            }
            // Seamlessly support dispatching to Pi-Bot chatIds (dm_* / group_*)
            if (targetSessionId.startsWith('dm_')) {
              const botId = targetSessionId.slice(3)
              markBotChatDispatchedFromFeishu(targetSessionId)
              await pluginCtx.host.invokePlugin('pi-bot', 'sendDm', {
                botId,
                text: prompt
              })
              return {
                content: JSON.stringify(
                  { ok: true, mode: 'pi_bot_dm', chatId: targetSessionId, botId },
                  null,
                  2
                ),
                details: { chatId: targetSessionId, botId }
              }
            }
            if (targetSessionId.startsWith('group_')) {
              const groupId = targetSessionId.slice(6)
              markBotChatDispatchedFromFeishu(targetSessionId)
              await pluginCtx.host.invokePlugin('pi-bot', 'sendGroupMessage', {
                groupId,
                text: prompt
              })
              return {
                content: JSON.stringify(
                  { ok: true, mode: 'pi_bot_group', chatId: targetSessionId, groupId },
                  null,
                  2
                ),
                details: { chatId: targetSessionId, groupId }
              }
            }
            const existing = await pluginCtx.host.getSession(targetSessionId)
            const wsName =
              workspaces.find((w) => w.id === existing.workspaceId)?.name ?? '独立对话'
            dispatchedTaskSessions.add(existing.id)

            const isBusy =
              existing.status === 'streaming' ||
              existing.status === 'waiting_ui' ||
              existing.status === 'compacting'
            const sendMode =
              pluginCtx.host.getSettings().defaultMessageSendMode === 'follow_up'
                ? 'follow_up'
                : 'steer'
            if (isBusy) {
              if (sendMode === 'steer') {
                await pluginCtx.host.steer(existing.id, prompt)
              } else {
                await pluginCtx.host.followUp(existing.id, prompt)
              }
            } else {
              await pluginCtx.host.prompt({ sessionId: existing.id, text: prompt })
            }

            return {
              content: JSON.stringify(
                {
                  ok: true,
                  mode: 'existing_session',
                  deliveryMode: isBusy ? sendMode : 'normal',
                  queued: isBusy && sendMode === 'follow_up',
                  steered: isBusy && sendMode === 'steer',
                  workspaceName: wsName,
                  sessionId: existing.id,
                  sessionTitle: existing.title
                },
                null,
                2
              ),
              details: { sessionId: existing.id, workspaceName: wsName }
            }
          }

          // Resolve target workspace for a brand-new project task session
          const wsIdArg = String(args.workspaceId ?? '').trim()
          const wsNameArg = String(args.workspaceName ?? '').trim().toLowerCase()
          let targetWs = wsIdArg
            ? workspaces.find((w) => w.id === wsIdArg)
            : undefined
          if (!targetWs && wsNameArg) {
            targetWs =
              workspaces.find((w) => w.name.toLowerCase() === wsNameArg) ??
              workspaces.find(
                (w) =>
                  w.name.toLowerCase().includes(wsNameArg) ||
                  w.path.toLowerCase().includes(wsNameArg)
              )
          }
          if (!targetWs && config.defaultWorkspaceId) {
            targetWs = workspaces.find((w) => w.id === config.defaultWorkspaceId)
          }

          const created = await pluginCtx.host.createSession({
            workspaceId: targetWs?.id ?? '',
            cwd: targetWs?.path,
            source: 'desktop',
            notifyCreated: true,
            model: config.defaultModel ? { ...config.defaultModel } : undefined,
            thinkingLevel: config.defaultThinkingLevel
          })

          dispatchedTaskSessions.add(created.id)
          await pluginCtx.host.prompt({ sessionId: created.id, text: prompt })

          return {
            content: JSON.stringify(
              {
                ok: true,
                mode: 'new_session',
                workspaceId: created.workspaceId,
                workspaceName: targetWs?.name ?? '独立对话',
                cwd: created.cwd,
                sessionId: created.id,
                sessionTitle: created.title
              },
              null,
              2
            ),
            details: { sessionId: created.id, workspaceName: targetWs?.name ?? '独立对话' }
          }
        } catch (err) {
          return {
            content: `派发任务失败：${err instanceof Error ? err.message : String(err)}`,
            isError: true
          }
        }
      }
    },
    {
      name: 'im_list_bots',
      label: '列出 Pi-Bot 团队与群聊',
      description:
        '列出 Pi-Bot 中所有已创建的 Bot 成员（ID、名称、职责、单聊 chatId、当前状态）与群聊（ID、群名、群聊 chatId、成员列表、最新消息预览）。当用户提到某个 Bot 或群聊时先调用本工具确认准确 ID 与名称。',
      scope: 'feishu',
      parameters: {
        type: 'object',
        properties: {}
      },
      async execute() {
        const snap = await getPiBotSnapshotSafe()
        if (!snap) {
          return { content: '当前无法访问 Pi-Bot 插件（可能未启用）。', isError: true }
        }
        const botsMap = new Map(snap.bots.map((b) => [b.id, b]))
        const bots = snap.bots.map((b) => {
          const cid = dmChatId(b.id)
          return {
            botId: b.id,
            name: b.name,
            isChief: Boolean(b.isChief),
            roleSummary: b.roleSummary,
            chatId: cid,
            state: snap.runtimeStates[b.id] ?? 'idle',
            lastMessagePreview: snap.chatPreviews[cid]?.lastMessageText ?? ''
          }
        })
        const groups = snap.groups.map((g) => {
          const cid = groupChatId(g.id)
          return {
            groupId: g.id,
            name: g.name,
            description: g.description ?? '',
            chatId: cid,
            maxHops: g.maxHops,
            members: g.memberBotIds
              .map((id) => botsMap.get(id))
              .filter(Boolean)
              .map((m) => ({ botId: m!.id, name: m!.name, roleSummary: m!.roleSummary })),
            lastMessagePreview: snap.chatPreviews[cid]?.lastMessageText ?? ''
          }
        })
        return {
          content: JSON.stringify({ bots, groups }, null, 2),
          details: { botCount: bots.length, groupCount: groups.length }
        }
      }
    },
    {
      name: 'im_read_bot_chat',
      label: '读取 Pi-Bot 完整聊天记录',
      description:
        '读取指定 Pi-Bot 单聊或群聊的完整近期聊天记录（包含完整文章、原稿、Bot 之间的 @ 讨论与反馈，不会被截断成简短摘要）。支持传 chatId（dm_* 或 group_*）、groupId/groupName 或 botId/botName。',
      scope: 'feishu',
      parameters: {
        type: 'object',
        properties: {
          chatId: {
            type: 'string',
            description: '可选：目标聊天 ID（如 group_grp-xxx 或 dm_chief）'
          },
          groupId: {
            type: 'string',
            description: '可选：目标群聊 ID'
          },
          groupName: {
            type: 'string',
            description: '可选：目标群聊名称（如「公众号」）'
          },
          botId: {
            type: 'string',
            description: '可选：目标 Bot ID'
          },
          botName: {
            type: 'string',
            description: '可选：目标 Bot 名称（如「总管Bot」「公众号写作助手」）'
          },
          limit: {
            type: 'integer',
            description: '最多读取最近多少条消息，默认 20（范围 1-50）'
          }
        }
      },
      async execute(args) {
        if (!pluginCtx) return { content: 'pi-im 插件尚未初始化', isError: true }
        const snap = await getPiBotSnapshotSafe()
        if (!snap) return { content: '无法访问 Pi-Bot 插件', isError: true }

        let targetChatId = String(args.chatId ?? '').trim()
        let title = targetChatId
        if (!targetChatId) {
          const group =
            findGroupByQuery(snap, args.groupId ? String(args.groupId) : undefined) ??
            findGroupByQuery(snap, args.groupName ? String(args.groupName) : undefined)
          if (group) {
            targetChatId = groupChatId(group.id)
            title = `群聊「${group.name}」`
          } else {
            const bot =
              findBotByQuery(snap, args.botId ? String(args.botId) : undefined) ??
              findBotByQuery(snap, args.botName ? String(args.botName) : undefined)
            if (bot) {
              targetChatId = dmChatId(bot.id)
              title = `单聊「${bot.name}」`
            }
          }
        } else if (targetChatId.startsWith('group_')) {
          const g = snap.groups.find((x) => x.id === targetChatId.slice(6))
          title = g ? `群聊「${g.name}」` : targetChatId
        } else if (targetChatId.startsWith('dm_')) {
          const b = snap.bots.find((x) => x.id === targetChatId.slice(3))
          title = b ? `单聊「${b.name}」` : targetChatId
        }

        if (!targetChatId) {
          return {
            content: '未匹配到目标 Bot 或群聊，请先调用 im_list_bots 确认准确 ID 或名称。',
            isError: true
          }
        }

        const limit = Math.min(50, Math.max(1, Number(args.limit ?? 20) || 20))
        try {
          const msgs = await pluginCtx.host.invokePlugin<BotTimelineMessage[]>(
            'pi-bot',
            'getChatMessages',
            { chatId: targetChatId, limit }
          )
          return {
            content: [
              `${title} (chatId: ${targetChatId}，共读取 ${msgs?.length ?? 0} 条近期消息)`,
              '',
              formatBotChatTranscript(msgs ?? [], limit)
            ].join('\n'),
            details: { chatId: targetChatId, count: msgs?.length ?? 0 }
          }
        } catch (err) {
          return {
            content: `读取 Pi-Bot 聊天记录失败：${err instanceof Error ? err.message : String(err)}`,
            isError: true
          }
        }
      }
    },
    {
      name: 'im_send_bot_message',
      label: '向 Pi-Bot 单聊或群聊发消息',
      description:
        '直接以用户身份向指定的 Pi-Bot 单聊或群聊发送消息并触发对应 Bot 执行（群聊中支持通过 @成员名 或 mentionedBotIds/botName 定向点名某位 Bot）。发送后立即返回，目标 Bot 回复完成后会自动把结果回传到飞书。',
      scope: 'feishu',
      parameters: {
        type: 'object',
        properties: {
          text: {
            type: 'string',
            description: '要发送给 Bot 或群聊的完整指令消息'
          },
          chatId: {
            type: 'string',
            description: '可选：目标 chatId（group_* 发到群聊，dm_* 发到单聊）'
          },
          groupId: {
            type: 'string',
            description: '可选：目标群聊 ID'
          },
          groupName: {
            type: 'string',
            description: '可选：目标群聊名称（如「公众号」）'
          },
          botId: {
            type: 'string',
            description: '可选：目标 Bot ID（若同时指定了群聊，则会在群里 @ 该 Bot；否则发私聊给该 Bot）'
          },
          botName: {
            type: 'string',
            description: '可选：目标 Bot 名称（支持简称匹配，如「写作助手」「总管Bot」；若同时指定群聊则在群里 @ 该 Bot）'
          },
          mentionedBotIds: {
            type: 'array',
            description: '可选：群聊中要显式 @ 的 Bot ID 或名称列表',
            items: { type: 'string' }
          }
        },
        required: ['text']
      },
      async execute(args) {
        if (!pluginCtx) return { content: 'pi-im 插件尚未初始化', isError: true }
        const rawText = String(args.text ?? '').trim()
        if (!rawText) return { content: '缺少要发送的 text 内容', isError: true }

        const snap = await getPiBotSnapshotSafe()
        if (!snap) return { content: '无法访问 Pi-Bot 插件', isError: true }

        const chatIdArg = String(args.chatId ?? '').trim()
        let targetGroup =
          (chatIdArg.startsWith('group_')
            ? snap.groups.find((g) => g.id === chatIdArg.slice(6))
            : undefined) ??
          findGroupByQuery(snap, args.groupId ? String(args.groupId) : undefined) ??
          findGroupByQuery(snap, args.groupName ? String(args.groupName) : undefined)

        const targetBot =
          (chatIdArg.startsWith('dm_')
            ? snap.bots.find((b) => b.id === chatIdArg.slice(3))
            : undefined) ??
          findBotByQuery(snap, args.botId ? String(args.botId) : undefined) ??
          findBotByQuery(snap, args.botName ? String(args.botName) : undefined)

        try {
          if (targetGroup) {
            const chatId = groupChatId(targetGroup.id)
            const mentionIds = new Set<string>()
            if (Array.isArray(args.mentionedBotIds)) {
              for (const token of args.mentionedBotIds) {
                const matched = findBotByQuery(snap, String(token))
                if (matched && targetGroup.memberBotIds.includes(matched.id)) {
                  mentionIds.add(matched.id)
                }
              }
            }
            if (targetBot && targetGroup.memberBotIds.includes(targetBot.id)) {
              mentionIds.add(targetBot.id)
            }

            // Ensure explicit @BotName appears in the group message so users can clearly see who was mentioned
            let finalText = rawText
            const missingMentions: string[] = []
            for (const id of mentionIds) {
              const member = snap.bots.find((b) => b.id === id)
              if (
                member &&
                !finalText.toLowerCase().includes(`@${member.name.toLowerCase()}`)
              ) {
                missingMentions.push(`@${member.name}`)
              }
            }
            if (missingMentions.length > 0) {
              finalText = `${missingMentions.join(' ')} ${finalText}`
            }

            markBotChatDispatchedFromFeishu(chatId)
            await pluginCtx.host.invokePlugin('pi-bot', 'sendGroupMessage', {
              groupId: targetGroup.id,
              text: finalText,
              mentionedBotIds: mentionIds.size > 0 ? Array.from(mentionIds) : undefined
            })

            return {
              content: JSON.stringify(
                {
                  ok: true,
                  mode: 'group',
                  groupId: targetGroup.id,
                  groupName: targetGroup.name,
                  chatId,
                  mentionedBotIds: Array.from(mentionIds),
                  sentText: finalText
                },
                null,
                2
              ),
              details: { chatId, groupId: targetGroup.id }
            }
          }

          if (targetBot) {
            const chatId = dmChatId(targetBot.id)
            markBotChatDispatchedFromFeishu(chatId)
            await pluginCtx.host.invokePlugin('pi-bot', 'sendDm', {
              botId: targetBot.id,
              text: rawText
            })
            return {
              content: JSON.stringify(
                {
                  ok: true,
                  mode: 'dm',
                  botId: targetBot.id,
                  botName: targetBot.name,
                  chatId,
                  sentText: rawText
                },
                null,
                2
              ),
              details: { chatId, botId: targetBot.id }
            }
          }

          return {
            content:
              '未能定位目标 Bot 或群聊，请先调用 im_list_bots 确认准确名称或 ID 后重试。',
            isError: true
          }
        } catch (err) {
          return {
            content: `发送 Pi-Bot 消息失败：${err instanceof Error ? err.message : String(err)}`,
            isError: true
          }
        }
      }
    },
    {
      name: 'im_send_message',
      label: '发送消息到手机飞书',
      description:
        '直接向用户绑定的手机飞书对话发送一条文本或标题卡片消息（适合汇报结果、主动推送汇总或发送长文本）。',
      scope: 'all',
      matchSession(meta) {
        if (meta.source === 'feishu' || meta.source === 'pi-bot') return true
        return Boolean(
          config.appId &&
            config.appSecret &&
            (config.boundChatId || config.boundOpenId)
        )
      },
      parameters: {
        type: 'object',
        properties: {
          text: {
            type: 'string',
            description: '要发送到飞书的正文内容（支持纯文本或 Markdown）'
          },
          title: {
            type: 'string',
            description: '可选：卡片标题；填写后将以飞书交互卡片形式发送，留空则发送普通文本消息'
          }
        },
        required: ['text']
      },
      async execute(args, toolCtx) {
        if (!pluginCtx) {
          return { content: 'pi-im 插件尚未初始化', isError: true }
        }
        const text = String(args.text ?? '').trim()
        if (!text) {
          return { content: '缺少 text 参数（消息正文不能为空）', isError: true }
        }
        const pending = getActivePendingFeishuTurn(toolCtx.sessionId)
        const target = {
          chatId: pending?.chatId ?? config.boundChatId,
          openId: config.boundOpenId
        }
        if (!larkClient || (!target.chatId && !target.openId)) {
          return {
            content:
              '当前尚未绑定或连接飞书机器人，无法发送消息到飞书。请先在 Pi Desktop「设置 → 飞书IM助理」完成绑定。',
            isError: true
          }
        }
        const title =
          typeof args.title === 'string' && args.title.trim()
            ? args.title.trim()
            : undefined
        try {
          let messageId: string | undefined
          if (title) {
            const card = {
              config: { wide_screen_mode: true },
              header: {
                title: { tag: 'plain_text', content: title },
                template: 'blue'
              },
              elements: [
                {
                  tag: 'markdown',
                  content: text
                }
              ]
            }
            messageId = await sendFeishuCard(target, card, `${title}\n${text}`)
          } else {
            messageId = await sendFeishuText(target, text)
          }
          return {
            content: JSON.stringify(
              { ok: true, msgType: title ? 'interactive' : 'text', messageId },
              null,
              2
            ),
            details: { msgType: title ? 'interactive' : 'text', title, messageId }
          }
        } catch (err) {
          return {
            content: err instanceof Error ? err.message : String(err),
            isError: true
          }
        }
      }
    },
    {
      name: 'im_send_image',
      label: '发送图片到手机飞书',
      description:
        '将本地磁盘上的图片（JPG/PNG/WEBP/GIF/BMP 等）直接上传并推送到用户绑定的手机飞书对话中，供用户即时预览保存。若图片超过 10 MB 或为 SVG 等非原生图片格式，会自动降级为飞书文件消息发送（上限 30 MB）。',
      scope: 'all',
      matchSession(meta) {
        if (meta.source === 'feishu' || meta.source === 'pi-bot') return true
        return Boolean(
          config.appId &&
            config.appSecret &&
            (config.boundChatId || config.boundOpenId)
        )
      },
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: '本地图片的绝对路径或相对当前工作区的路径'
          },
          caption: {
            type: 'string',
            description: '可选：附带发送的一句简短说明文字'
          }
        },
        required: ['path']
      },
      async execute(args, toolCtx) {
        if (!pluginCtx) {
          return { content: 'pi-im 插件尚未初始化', isError: true }
        }
        const rawPath = String(args.path ?? '').trim()
        if (!rawPath) {
          return { content: '缺少 path 参数（请提供本地图片路径）', isError: true }
        }
        const pending = getActivePendingFeishuTurn(toolCtx.sessionId)
        const target = {
          chatId: pending?.chatId ?? config.boundChatId,
          openId: config.boundOpenId
        }
        if (!larkClient || (!target.chatId && !target.openId)) {
          return {
            content:
              '当前尚未绑定或连接飞书机器人，无法发送图片到飞书。请先在 Pi Desktop「设置 → 飞书IM助理」完成绑定。',
            isError: true
          }
        }

        const workspaces = pluginCtx.host.listWorkspaces()
        const defaultWsPath = config.defaultWorkspaceId
          ? workspaces.find((w) => w.id === config.defaultWorkspaceId)?.path
          : undefined
        const resolvedPath = resolveLocalMediaPath(rawPath, toolCtx.cwd, defaultWsPath)
        const caption =
          typeof args.caption === 'string' && args.caption.trim()
            ? args.caption.trim()
            : undefined

        try {
          const result = await sendFeishuImage(target, resolvedPath, { caption })
          return {
            content: JSON.stringify({ ok: true, ...result }, null, 2),
            details: {
              msgType: result.msgType,
              fileName: result.fileName,
              filePath: result.filePath,
              sizeBytes: result.sizeBytes,
              messageId: result.messageId
            }
          }
        } catch (err) {
          return {
            content: err instanceof Error ? err.message : String(err),
            isError: true
          }
        }
      }
    },
    {
      name: 'im_send_file',
      label: '发送文件到手机飞书',
      description:
        '将本地磁盘上的任意文件（PDF、Word/Excel/PPT、Markdown、代码、压缩包、音视频等，单文件最大 30 MB）上传并推送到用户绑定的手机飞书对话中，方便用户在手机端查看或下载。不支持直接发文件夹（需先打包成 zip）。',
      scope: 'all',
      matchSession(meta) {
        if (meta.source === 'feishu' || meta.source === 'pi-bot') return true
        return Boolean(
          config.appId &&
            config.appSecret &&
            (config.boundChatId || config.boundOpenId)
        )
      },
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: '本地文件的绝对路径或相对当前工作区的路径'
          },
          fileName: {
            type: 'string',
            description: '可选：在飞书中显示的文件名（默认使用原文件名）'
          },
          caption: {
            type: 'string',
            description: '可选：附带发送的一句简短说明文字'
          }
        },
        required: ['path']
      },
      async execute(args, toolCtx) {
        if (!pluginCtx) {
          return { content: 'pi-im 插件尚未初始化', isError: true }
        }
        const rawPath = String(args.path ?? '').trim()
        if (!rawPath) {
          return { content: '缺少 path 参数（请提供本地文件路径）', isError: true }
        }
        const pending = getActivePendingFeishuTurn(toolCtx.sessionId)
        const target = {
          chatId: pending?.chatId ?? config.boundChatId,
          openId: config.boundOpenId
        }
        if (!larkClient || (!target.chatId && !target.openId)) {
          return {
            content:
              '当前尚未绑定或连接飞书机器人，无法发送文件到飞书。请先在 Pi Desktop「设置 → 飞书IM助理」完成绑定。',
            isError: true
          }
        }

        const workspaces = pluginCtx.host.listWorkspaces()
        const defaultWsPath = config.defaultWorkspaceId
          ? workspaces.find((w) => w.id === config.defaultWorkspaceId)?.path
          : undefined
        const resolvedPath = resolveLocalMediaPath(rawPath, toolCtx.cwd, defaultWsPath)
        const fileName =
          typeof args.fileName === 'string' && args.fileName.trim()
            ? args.fileName.trim()
            : undefined
        const caption =
          typeof args.caption === 'string' && args.caption.trim()
            ? args.caption.trim()
            : undefined

        try {
          const result = await sendFeishuFile(target, resolvedPath, {
            fileName,
            caption
          })
          return {
            content: JSON.stringify({ ok: true, ...result }, null, 2),
            details: {
              msgType: result.msgType,
              fileName: result.fileName,
              filePath: result.filePath,
              sizeBytes: result.sizeBytes,
              messageId: result.messageId
            }
          }
        } catch (err) {
          return {
            content: err instanceof Error ? err.message : String(err),
            isError: true
          }
        }
      }
    },
    {
      name: 'im_list_models',
      label: '列出可用模型目录',
      description:
        '列出 Pi Desktop 当前已配置的所有可用模型（含 provider、providerId、id、name、reasoning、isDefault），用于在切换会话模型或默认模型前获取准确的 provider 和 modelId。',
      scope: 'feishu',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '可选：按模型名/ID/提供商模糊过滤'
          }
        }
      },
      async execute(args) {
        if (!pluginCtx) {
          return { content: 'pi-im 插件尚未初始化', isError: true }
        }
        const query = String(args.query ?? '').trim().toLowerCase()
        const models = pluginCtx.host.listModels().filter((m) => {
          if (!query) return true
          return (
            m.id.toLowerCase().includes(query) ||
            (m.name ?? '').toLowerCase().includes(query) ||
            m.provider.toLowerCase().includes(query) ||
            (m.providerId ?? '').toLowerCase().includes(query)
          )
        })
        return {
          content: JSON.stringify(
            {
              count: models.length,
              models: models.map((m) => ({
                provider: m.provider,
                providerId: m.providerId ?? m.provider,
                id: m.id,
                name: m.name,
                reasoning: m.reasoning,
                isDefault: Boolean(m.isDefault)
              }))
            },
            null,
            2
          ),
          details: { count: models.length }
        }
      }
    },
    {
      name: 'im_manage_workspace',
      label: '管理本地工作区（增删查）',
      description:
        '列出、添加或移除 Pi Desktop 中的本地项目工作区（workspace）。移除工作区会同步清理其归属会话与该工作区下的定时任务。',
      scope: 'feishu',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['list', 'add', 'remove'],
            description: '操作类型：list（列出）、add（添加目录为工作区）、remove（移除工作区）'
          },
          path: {
            type: 'string',
            description: 'action=add 时必填：本地文件夹路径（支持绝对路径或 ~/ 路径）'
          },
          name: {
            type: 'string',
            description: 'action=add 时可选：工作区显示名称（留空则默认取目录名）'
          },
          workspaceId: {
            type: 'string',
            description: 'action=remove 时可选：目标工作区 ID'
          },
          workspaceName: {
            type: 'string',
            description: 'action=remove 时可选：目标工作区名称（未传 workspaceId 时按名称匹配）'
          }
        },
        required: ['action']
      },
      async execute(args) {
        if (!pluginCtx) {
          return { content: 'pi-im 插件尚未初始化', isError: true }
        }
        const action = String(args.action ?? '').trim()
        const workspaces = pluginCtx.host.listWorkspaces()

        if (action === 'list') {
          return {
            content: JSON.stringify({ count: workspaces.length, workspaces }, null, 2),
            details: { count: workspaces.length }
          }
        }

        if (action === 'add') {
          const rawPath = String(args.path ?? '').trim()
          if (!rawPath) {
            return { content: '缺少 path 参数（本地目录路径）', isError: true }
          }
          const resolved = resolveLocalMediaPath(rawPath)
          if (!existsSync(resolved)) {
            return { content: `目录不存在：${resolved}`, isError: true }
          }
          try {
            if (!statSync(resolved).isDirectory()) {
              return { content: `路径不是目录：${resolved}`, isError: true }
            }
          } catch (err) {
            return {
              content: `无法读取目录信息：${err instanceof Error ? err.message : String(err)}`,
              isError: true
            }
          }
          const name = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : undefined
          const ws = pluginCtx.host.addWorkspace(resolved, name)
          return {
            content: JSON.stringify({ ok: true, workspace: ws }, null, 2),
            details: { workspaceId: ws.id, name: ws.name, path: ws.path }
          }
        }

        if (action === 'remove') {
          const targetId = String(args.workspaceId ?? '').trim()
          const targetName = String(args.workspaceName ?? '').trim().toLowerCase()
          const matched =
            (targetId ? workspaces.find((w) => w.id === targetId) : undefined) ??
            (targetName
              ? workspaces.find((w) => w.name.toLowerCase() === targetName) ??
                workspaces.find((w) => w.name.toLowerCase().includes(targetName))
              : undefined)
          if (!matched) {
            return {
              content: `未找到目标工作区。可用工作区：${workspaces.map((w) => `${w.name}(${w.id})`).join('、') || '无'}`,
              isError: true
            }
          }
          await pluginCtx.host.removeWorkspace(matched.id)
          if (config.defaultWorkspaceId === matched.id) {
            const remaining = pluginCtx.host.listWorkspaces()
            config.defaultWorkspaceId = remaining[0]?.id ?? ''
            await persistConfig()
            emitStatus()
          }
          return {
            content: JSON.stringify(
              { ok: true, removedWorkspace: { id: matched.id, name: matched.name, path: matched.path } },
              null,
              2
            ),
            details: { workspaceId: matched.id, name: matched.name }
          }
        }

        return { content: `不支持的 action：${action}`, isError: true }
      }
    },
    {
      name: 'im_manage_session',
      label: '管理项目会话生命周期与配置',
      description:
        '对 Pi Desktop 中的指定会话执行控制操作：停止生成（stop）、归档（archive）、取消归档（unarchive）、删除（delete）、重命名（rename）、切换模型（set_model）、切换思考强度（set_thinking）或压缩上下文（compact）。',
      scope: 'feishu',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: [
              'stop',
              'archive',
              'unarchive',
              'delete',
              'rename',
              'set_model',
              'set_thinking',
              'compact'
            ],
            description: '操作类型'
          },
          sessionId: {
            type: 'string',
            description: '目标会话 ID（可先通过 im_list_projects_and_sessions 获取）'
          },
          title: {
            type: 'string',
            description: 'action=rename 时必填：新会话标题'
          },
          provider: {
            type: 'string',
            description: 'action=set_model 时可选：模型提供商名称或 providerId（不传时按 modelId 自动匹配）'
          },
          modelId: {
            type: 'string',
            description: 'action=set_model 时必填：目标模型 ID（可先调 im_list_models 查看）'
          },
          thinkingLevel: {
            type: 'string',
            enum: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
            description: 'action=set_thinking 时必填：思考强度档位'
          },
          customInstructions: {
            type: 'string',
            description: 'action=compact 时可选：压缩上下文的附加指令'
          }
        },
        required: ['action', 'sessionId']
      },
      async execute(args, toolCtx) {
        if (!pluginCtx) {
          return { content: 'pi-im 插件尚未初始化', isError: true }
        }
        const action = String(args.action ?? '').trim()
        const sessionId = String(args.sessionId ?? '').trim()
        if (!sessionId) {
          return { content: '缺少 sessionId 参数', isError: true }
        }

        const targetSummary = pluginCtx.host.listSessions().find((s) => s.id === sessionId)
        if (!targetSummary) {
          return { content: `未找到会话：${sessionId}`, isError: true }
        }

        try {
          if (action === 'stop') {
            await pluginCtx.host.abort(sessionId)
            return {
              content: JSON.stringify({ ok: true, action, sessionId, title: targetSummary.title }, null, 2),
              details: { action, sessionId }
            }
          }

          if (action === 'archive' || action === 'unarchive') {
            if (action === 'archive' && sessionId === toolCtx.sessionId) {
              return {
                content: '不能在当前飞书总控会话运行中归档自身；如需切换新会话请使用 /new。',
                isError: true
              }
            }
            const archived = action === 'archive'
            await pluginCtx.host.setSessionArchived(sessionId, archived)
            return {
              content: JSON.stringify(
                { ok: true, action, sessionId, title: targetSummary.title, archived },
                null,
                2
              ),
              details: { action, sessionId, archived }
            }
          }

          if (action === 'delete') {
            if (sessionId === toolCtx.sessionId) {
              return {
                content: '不能删除当前正在对话的飞书总控会话自身。',
                isError: true
              }
            }
            await pluginCtx.host.deleteSession(sessionId)
            return {
              content: JSON.stringify(
                { ok: true, action, deletedSessionId: sessionId, title: targetSummary.title },
                null,
                2
              ),
              details: { action, sessionId }
            }
          }

          if (action === 'rename') {
            const title = String(args.title ?? '').trim()
            if (!title) {
              return { content: '缺少 title 参数', isError: true }
            }
            await pluginCtx.host.renameSession(sessionId, title)
            return {
              content: JSON.stringify({ ok: true, action, sessionId, title }, null, 2),
              details: { action, sessionId, title }
            }
          }

          if (action === 'set_model') {
            const rawModelId = String(args.modelId ?? '').trim()
            const rawProvider = String(args.provider ?? '').trim()
            if (!rawModelId) {
              return { content: '缺少 modelId 参数', isError: true }
            }
            const models = pluginCtx.host.listModels()
            const matched =
              models.find(
                (m) =>
                  m.id === rawModelId &&
                  (!rawProvider ||
                    m.providerId === rawProvider ||
                    m.provider.toLowerCase() === rawProvider.toLowerCase())
              ) ??
              models.find(
                (m) =>
                  m.id.toLowerCase() === rawModelId.toLowerCase() ||
                  (m.name ?? '').toLowerCase() === rawModelId.toLowerCase()
              )
            const providerToUse = rawProvider || matched?.providerId || matched?.provider
            const modelIdToUse = matched?.id ?? rawModelId
            if (!providerToUse) {
              return {
                content: `未找到模型「${rawModelId}」，请先调用 im_list_models 查看可用模型与 provider。`,
                isError: true
              }
            }
            await pluginCtx.host.setSessionModel(sessionId, providerToUse, modelIdToUse)
            return {
              content: JSON.stringify(
                {
                  ok: true,
                  action,
                  sessionId,
                  title: targetSummary.title,
                  model: { provider: providerToUse, id: modelIdToUse, name: matched?.name ?? modelIdToUse }
                },
                null,
                2
              ),
              details: { action, sessionId, provider: providerToUse, modelId: modelIdToUse }
            }
          }

          if (action === 'set_thinking') {
            const level = String(args.thinkingLevel ?? '').trim() as ThinkingLevel
            const allowed: ThinkingLevel[] = [
              'off',
              'minimal',
              'low',
              'medium',
              'high',
              'xhigh',
              'max'
            ]
            if (!allowed.includes(level)) {
              return {
                content: `无效的 thinkingLevel：${level}，可选值为 ${allowed.join(' / ')}`,
                isError: true
              }
            }
            await pluginCtx.host.setSessionThinking(sessionId, level)
            return {
              content: JSON.stringify(
                { ok: true, action, sessionId, title: targetSummary.title, thinkingLevel: level },
                null,
                2
              ),
              details: { action, sessionId, thinkingLevel: level }
            }
          }

          if (action === 'compact') {
            const customInstructions =
              typeof args.customInstructions === 'string' && args.customInstructions.trim()
                ? args.customInstructions.trim()
                : undefined
            await pluginCtx.host.compactSession(sessionId, customInstructions)
            return {
              content: JSON.stringify({ ok: true, action, sessionId, title: targetSummary.title }, null, 2),
              details: { action, sessionId }
            }
          }

          return { content: `不支持的 action：${action}`, isError: true }
        } catch (err) {
          return {
            content: `操作会话失败：${err instanceof Error ? err.message : String(err)}`,
            isError: true
          }
        }
      }
    },
    {
      name: 'im_manage_scheduled_tasks',
      label: '管理工作区定时任务',
      description:
        '增删改查、启停或立即触发 Pi Desktop 的工作区定时任务（Scheduled Tasks）。支持 cron（5段：分 时 日 月 周）、interval（固定分钟间隔）和 once（单次定时）。',
      scope: 'feishu',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['list', 'create', 'update', 'delete', 'toggle', 'run_now'],
            description: '操作类型'
          },
          taskId: {
            type: 'string',
            description: 'update / delete / toggle / run_now 时必填：定时任务 ID'
          },
          workspaceId: {
            type: 'string',
            description: '所属工作区 ID（create 必填或传 workspaceName；list 时可选过滤）'
          },
          workspaceName: {
            type: 'string',
            description: '所属工作区名称（未传 workspaceId 时按名称匹配）'
          },
          title: {
            type: 'string',
            description: '任务标题'
          },
          prompt: {
            type: 'string',
            description: '触发时发送给 AI 执行的任务提示词'
          },
          enabled: {
            type: 'boolean',
            description: '是否启用（toggle 时必填，create 时默认 true）'
          },
          scheduleType: {
            type: 'string',
            enum: ['cron', 'interval', 'once'],
            description: '调度类型：cron / interval / once'
          },
          cronExpr: {
            type: 'string',
            description: 'scheduleType=cron 时必填：5 段 Cron 表达式（分 时 日 月 周，如 "0 9 * * *"）'
          },
          intervalMinutes: {
            type: 'integer',
            description: 'scheduleType=interval 时必填：间隔分钟数（≥1）'
          },
          runAt: {
            type: 'string',
            description: 'scheduleType=once 时必填：触发时间（毫秒时间戳或 ISO 时间字符串，如 "2026-12-25T09:00:00+08:00"）'
          },
          sessionMode: {
            type: 'string',
            enum: ['new_session', 'reuse_session'],
            description: '会话策略：new_session（每次新建，默认）或 reuse_session（复用固定会话）'
          },
          targetSessionId: {
            type: 'string',
            description: 'sessionMode=reuse_session 时可选：复用的目标会话 ID'
          },
          modelProvider: {
            type: 'string',
            description: '可选：指定执行模型 provider（传入空字符串可清除覆盖，跟随默认）'
          },
          modelId: {
            type: 'string',
            description: '可选：指定执行模型 ID'
          },
          thinkingLevel: {
            type: 'string',
            enum: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
            description: '可选：指定思考强度'
          },
          forwardToFeishu: {
            type: 'boolean',
            description: '是否在执行完成后转发摘要到飞书（默认 true）'
          }
        },
        required: ['action']
      },
      async execute(args) {
        if (!pluginCtx) {
          return { content: 'pi-im 插件尚未初始化', isError: true }
        }
        const action = String(args.action ?? '').trim()
        const workspaces = pluginCtx.host.listWorkspaces()
        const resolveWsId = (): string | undefined => {
          const id = String(args.workspaceId ?? '').trim()
          if (id) return id
          const name = String(args.workspaceName ?? '').trim().toLowerCase()
          if (!name) return undefined
          return (
            workspaces.find((w) => w.name.toLowerCase() === name)?.id ??
            workspaces.find((w) => w.name.toLowerCase().includes(name))?.id
          )
        }
        const parseRunAt = (val: unknown): number | undefined => {
          if (val === undefined || val === null || val === '') return undefined
          const num = Number(val)
          if (Number.isFinite(num) && num > 0) return num
          const ts = Date.parse(String(val))
          return Number.isFinite(ts) ? ts : undefined
        }

        try {
          if (action === 'list') {
            const filterWsId = resolveWsId()
            const tasks = pluginCtx.host
              .listScheduledTasks()
              .filter((t) => (!filterWsId ? true : t.workspaceId === filterWsId))
            const wsMap = new Map(workspaces.map((w) => [w.id, w.name]))
            return {
              content: JSON.stringify(
                {
                  count: tasks.length,
                  tasks: tasks.map((t) => ({
                    ...t,
                    workspaceName: wsMap.get(t.workspaceId) ?? t.workspaceId
                  }))
                },
                null,
                2
              ),
              details: { count: tasks.length }
            }
          }

          if (action === 'create') {
            const wsId = resolveWsId() ?? config.defaultWorkspaceId
            if (!wsId) {
              return { content: '请指定 workspaceId 或 workspaceName', isError: true }
            }
            const scheduleType = (String(args.scheduleType ?? 'cron').trim() ||
              'cron') as WorkspaceScheduleType
            const sessionMode = (String(args.sessionMode ?? 'new_session').trim() ||
              'new_session') as WorkspaceSessionMode
            const modelProvider =
              typeof args.modelProvider === 'string' ? args.modelProvider.trim() : ''
            const modelId = typeof args.modelId === 'string' ? args.modelId.trim() : ''

            const input: WorkspaceScheduledTaskInput = {
              workspaceId: wsId,
              title: String(args.title ?? '').trim(),
              prompt: String(args.prompt ?? '').trim(),
              enabled: args.enabled !== undefined ? Boolean(args.enabled) : true,
              scheduleType,
              cronExpr: typeof args.cronExpr === 'string' ? args.cronExpr.trim() : undefined,
              intervalMinutes:
                args.intervalMinutes !== undefined ? Number(args.intervalMinutes) : undefined,
              runAt: parseRunAt(args.runAt),
              sessionMode,
              targetSessionId:
                typeof args.targetSessionId === 'string' && args.targetSessionId.trim()
                  ? args.targetSessionId.trim()
                  : undefined,
              model:
                modelProvider && modelId
                  ? { provider: modelProvider, id: modelId }
                  : undefined,
              thinkingLevel:
                typeof args.thinkingLevel === 'string' && args.thinkingLevel.trim()
                  ? (args.thinkingLevel.trim() as ThinkingLevel)
                  : undefined,
              forwardToFeishu:
                args.forwardToFeishu !== undefined ? Boolean(args.forwardToFeishu) : true
            }
            const created = pluginCtx.host.createScheduledTask(input)
            return {
              content: JSON.stringify({ ok: true, task: created }, null, 2),
              details: { taskId: created.id, title: created.title }
            }
          }

          const taskId = String(args.taskId ?? '').trim()
          if (!taskId) {
            return { content: '缺少 taskId 参数', isError: true }
          }

          if (action === 'update') {
            const patch: WorkspaceScheduledTaskPatch = {}
            const wsId = resolveWsId()
            if (wsId) patch.workspaceId = wsId
            if (typeof args.title === 'string') patch.title = args.title.trim()
            if (typeof args.prompt === 'string') patch.prompt = args.prompt.trim()
            if (typeof args.enabled === 'boolean') patch.enabled = args.enabled
            if (typeof args.scheduleType === 'string') {
              patch.scheduleType = args.scheduleType.trim() as WorkspaceScheduleType
            }
            if (typeof args.cronExpr === 'string') patch.cronExpr = args.cronExpr.trim()
            if (args.intervalMinutes !== undefined) {
              patch.intervalMinutes = Number(args.intervalMinutes)
            }
            if (args.runAt !== undefined) patch.runAt = parseRunAt(args.runAt)
            if (typeof args.sessionMode === 'string') {
              patch.sessionMode = args.sessionMode.trim() as WorkspaceSessionMode
            }
            if (typeof args.targetSessionId === 'string') {
              patch.targetSessionId = args.targetSessionId.trim() || null
            }
            if (args.modelProvider !== undefined || args.modelId !== undefined) {
              const mp = String(args.modelProvider ?? '').trim()
              const mi = String(args.modelId ?? '').trim()
              patch.model = mp && mi ? { provider: mp, id: mi } : null
            }
            if (typeof args.thinkingLevel === 'string') {
              patch.thinkingLevel = (args.thinkingLevel.trim() as ThinkingLevel) || null
            }
            if (typeof args.forwardToFeishu === 'boolean') {
              patch.forwardToFeishu = args.forwardToFeishu
            }
            const updated = pluginCtx.host.updateScheduledTask(taskId, patch)
            return {
              content: JSON.stringify({ ok: true, task: updated }, null, 2),
              details: { taskId: updated.id, title: updated.title }
            }
          }

          if (action === 'delete') {
            const deleted = pluginCtx.host.deleteScheduledTask(taskId)
            return {
              content: JSON.stringify({ ok: deleted, taskId }, null, 2),
              isError: !deleted,
              details: { taskId, deleted }
            }
          }

          if (action === 'toggle') {
            if (typeof args.enabled !== 'boolean') {
              return { content: 'action=toggle 时必须传入布尔值 enabled', isError: true }
            }
            const updated = pluginCtx.host.setScheduledTaskEnabled(taskId, args.enabled)
            return {
              content: JSON.stringify({ ok: true, task: updated }, null, 2),
              details: { taskId: updated.id, enabled: updated.enabled }
            }
          }

          if (action === 'run_now') {
            const result = await pluginCtx.host.runScheduledTaskNow(taskId)
            return {
              content: JSON.stringify({ ok: result.status !== 'error', result }, null, 2),
              isError: result.status === 'error',
              details: { taskId, status: result.status }
            }
          }

          return { content: `不支持的 action：${action}`, isError: true }
        } catch (err) {
          return {
            content: `定时任务操作失败：${err instanceof Error ? err.message : String(err)}`,
            isError: true
          }
        }
      }
    },
    {
      name: 'im_manage_app_settings',
      label: '查看与修改 Pi Desktop 全局设置',
      description:
        '查看或修改 Pi Desktop 的应用级全局设置（主题、字号、发送快捷键、忙碌消息模式 steer/follow_up、默认模型、默认思考强度、思考折叠、运行中工具展开、提示音开关等）。',
      scope: 'feishu',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['get', 'update'],
            description: '操作类型：get 查看当前设置，update 修改设置'
          },
          theme: {
            type: 'string',
            enum: ['light', 'dark', 'system'],
            description: '应用主题'
          },
          fontSize: {
            type: 'string',
            enum: ['sm', 'md', 'lg'],
            description: '字号'
          },
          sendShortcut: {
            type: 'string',
            enum: ['enter', 'mod+enter'],
            description: '发送快捷键'
          },
          defaultMessageSendMode: {
            type: 'string',
            enum: ['steer', 'follow_up'],
            description: '流式输出期间发消息模式：steer（插话引导）或 follow_up（排队等待）'
          },
          defaultModelProvider: {
            type: 'string',
            description: '默认模型提供商（传空字符串可清除）'
          },
          defaultModelId: {
            type: 'string',
            description: '默认模型 ID（可先调 im_list_models 查看）'
          },
          defaultThinkingLevel: {
            type: 'string',
            enum: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
            description: '默认思考强度'
          },
          autoCollapseThinking: {
            type: 'boolean',
            description: '是否自动折叠思考过程'
          },
          autoExpandRunningTool: {
            type: 'boolean',
            description: '是否自动展开运行中的工具卡片'
          },
          notificationSoundEnabled: {
            type: 'boolean',
            description: '是否开启桌面提示音'
          }
        },
        required: ['action']
      },
      async execute(args) {
        if (!pluginCtx) {
          return { content: 'pi-im 插件尚未初始化', isError: true }
        }
        const action = String(args.action ?? '').trim()
        if (action === 'get') {
          return {
            content: JSON.stringify(
              {
                appSettings: pluginCtx.host.getSettings(),
                feishuConfig: toPublicConfig()
              },
              null,
              2
            )
          }
        }
        if (action === 'update') {
          const patch: Partial<AppSettings> = {}
          if (args.theme === 'light' || args.theme === 'dark' || args.theme === 'system') {
            patch.theme = args.theme
          }
          if (args.fontSize === 'sm' || args.fontSize === 'md' || args.fontSize === 'lg') {
            patch.fontSize = args.fontSize
          }
          if (args.sendShortcut === 'enter' || args.sendShortcut === 'mod+enter') {
            patch.sendShortcut = args.sendShortcut
          }
          if (
            args.defaultMessageSendMode === 'steer' ||
            args.defaultMessageSendMode === 'follow_up'
          ) {
            patch.defaultMessageSendMode = args.defaultMessageSendMode
          }
          if (args.defaultModelProvider !== undefined || args.defaultModelId !== undefined) {
            const mp = String(args.defaultModelProvider ?? '').trim()
            const mi = String(args.defaultModelId ?? '').trim()
            if (!mp && !mi) {
              patch.defaultModel = undefined
            } else {
              const models = pluginCtx.host.listModels()
              const matched = models.find(
                (m) =>
                  m.id === mi &&
                  (!mp || m.providerId === mp || m.provider.toLowerCase() === mp.toLowerCase())
              )
              const resolvedProvider = mp || matched?.providerId || matched?.provider
              if (!resolvedProvider || !mi) {
                return {
                  content: '修改默认模型需要有效的 defaultModelProvider 和 defaultModelId（可先调 im_list_models）',
                  isError: true
                }
              }
              patch.defaultModel = { provider: resolvedProvider, id: matched?.id ?? mi }
            }
          }
          if (typeof args.defaultThinkingLevel === 'string') {
            patch.defaultThinkingLevel = args.defaultThinkingLevel as ThinkingLevel
          }
          if (typeof args.autoCollapseThinking === 'boolean') {
            patch.autoCollapseThinking = args.autoCollapseThinking
          }
          if (typeof args.autoExpandRunningTool === 'boolean') {
            patch.autoExpandRunningTool = args.autoExpandRunningTool
          }
          if (typeof args.notificationSoundEnabled === 'boolean') {
            patch.notificationSoundEnabled = args.notificationSoundEnabled
          }

          const updated = pluginCtx.host.updateSettings(patch)
          return {
            content: JSON.stringify({ ok: true, settings: updated }, null, 2),
            details: { updatedKeys: Object.keys(patch) }
          }
        }
        return { content: `不支持的 action：${action}`, isError: true }
      }
    },
    {
      name: 'im_manage_global_instructions',
      label: '读写全局指令（AGENTS.md）',
      description:
        '查看或更新 Pi Desktop 的全局指令文件（AGENTS.md），该指令会影响后续所有会话的全局行为规范。',
      scope: 'feishu',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['get', 'save'],
            description: '操作类型：get 读取当前全局指令，save 保存新内容（全量写入，建议先 get 再改）'
          },
          content: {
            type: 'string',
            description: 'action=save 时必填：要写入 AGENTS.md 的完整文本内容'
          }
        },
        required: ['action']
      },
      async execute(args) {
        if (!pluginCtx) {
          return { content: 'pi-im 插件尚未初始化', isError: true }
        }
        const action = String(args.action ?? '').trim()
        if (action === 'get') {
          const data = pluginCtx.host.getGlobalInstructions()
          return {
            content: JSON.stringify(data, null, 2),
            details: { path: data.path, exists: data.exists }
          }
        }
        if (action === 'save') {
          if (typeof args.content !== 'string') {
            return { content: '缺少字符串类型的 content 参数', isError: true }
          }
          const saved = await pluginCtx.host.saveGlobalInstructions(args.content)
          return {
            content: JSON.stringify({ ok: true, ...saved }, null, 2),
            details: { path: saved.path, length: saved.content.length }
          }
        }
        return { content: `不支持的 action：${action}`, isError: true }
      }
    },
    {
      name: 'im_manage_plugins',
      label: '查看与启停插件',
      description:
        '列出 Pi Desktop 所有插件的启用状态，或开启/停用指定插件。注意：停用 pi-im 自身会立即断开飞书连接，需显式传 confirmSelfDisable=true 才允许执行。',
      scope: 'feishu',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['list', 'enable', 'disable'],
            description: '操作类型：list / enable / disable'
          },
          pluginId: {
            type: 'string',
            description: 'enable / disable 时必填：目标插件 ID（如 pi-memory、pi-web-search、pi-browser-control、pi-image-gen、pi-subagent、pi-bot 等）'
          },
          confirmSelfDisable: {
            type: 'boolean',
            description: '仅在明确需要停用 pi-im 自身（会立刻断开飞书）时传 true'
          }
        },
        required: ['action']
      },
      async execute(args) {
        if (!pluginCtx) {
          return { content: 'pi-im 插件尚未初始化', isError: true }
        }
        const action = String(args.action ?? '').trim()
        const plugins = pluginCtx.host.listPlugins()

        if (action === 'list') {
          return {
            content: JSON.stringify({ count: plugins.length, plugins }, null, 2),
            details: { count: plugins.length }
          }
        }

        const pluginId = String(args.pluginId ?? '').trim()
        if (!pluginId) {
          return { content: '缺少 pluginId 参数', isError: true }
        }
        const target = plugins.find((p) => p.id === pluginId)
        if (!target) {
          return {
            content: `未找到插件「${pluginId}」。可用插件：${plugins.map((p) => `${p.id}(${p.name})`).join('、')}`,
            isError: true
          }
        }

        if (action === 'disable' && pluginId === 'pi-im' && !args.confirmSelfDisable) {
          return {
            content:
              '安全保护：停用 pi-im 插件会立即断开飞书机器人连接，请确认用户明确要求停用后再传 confirmSelfDisable=true。',
            isError: true
          }
        }

        if (action === 'enable' || action === 'disable') {
          const enabled = action === 'enable'
          await pluginCtx.host.setPluginEnabled(pluginId, enabled)
          return {
            content: JSON.stringify(
              { ok: true, pluginId, name: target.name, enabled },
              null,
              2
            ),
            details: { pluginId, enabled }
          }
        }

        return { content: `不支持的 action：${action}`, isError: true }
      }
    },
    {
      name: 'im_list_pending_ui_requests',
      label: '查看待确认交互弹窗',
      description:
        '列出 Pi Desktop 中所有正在等待用户确认的交互弹窗请求（confirm / select / input / editor），包含 requestId、所属会话、标题、说明与选项列表。',
      scope: 'feishu',
      parameters: {
        type: 'object',
        properties: {}
      },
      async execute() {
        if (!pluginCtx) {
          return { content: 'pi-im 插件尚未初始化', isError: true }
        }
        const list = pluginCtx.host.listPendingUIRequests()
        const sessions = pluginCtx.host.listSessions()
        const workspaces = pluginCtx.host.listWorkspaces()
        const wsMap = new Map(workspaces.map((w) => [w.id, w.name]))
        const items = list.map((req) => {
          const sess = sessions.find((s) => s.id === req.sessionId)
          return {
            requestId: req.requestId,
            shortId: req.requestId.slice(-6),
            sessionId: req.sessionId,
            sessionTitle: sess?.title ?? req.sessionId,
            workspaceName: (sess?.workspaceId ? wsMap.get(sess.workspaceId) : undefined) ?? '独立对话',
            payload: req.payload,
            createdAt: new Date(req.createdAt).toLocaleString('zh-CN')
          }
        })
        return {
          content: JSON.stringify({ count: items.length, requests: items }, null, 2),
          details: { count: items.length }
        }
      }
    },
    {
      name: 'im_respond_ui_request',
      label: '远程响应交互确认弹窗',
      description:
        '替用户在飞书端远程响应 Pi Desktop 中某个等待确认的交互弹窗（ui.request），桌面端弹窗会自动关闭且目标会话立即继续执行。',
      scope: 'feishu',
      parameters: {
        type: 'object',
        properties: {
          requestId: {
            type: 'string',
            description: '目标交互请求的 requestId 或其后 6 位短 ID（若当前仅有 1 个待处理请求可省略）'
          },
          cancelled: {
            type: 'boolean',
            description: '是否取消/拒绝该交互请求（默认 false）'
          },
          confirmed: {
            type: 'boolean',
            description: 'confirm 类型弹窗时使用：true 表示同意确认，false 表示拒绝'
          },
          value: {
            type: 'string',
            description: 'select / input / editor 类型弹窗时提交的值（select 可传 option.value、选项名或 1-based 序号）'
          }
        }
      },
      async execute(args) {
        if (!pluginCtx) {
          return { content: 'pi-im 插件尚未初始化', isError: true }
        }
        const list = pluginCtx.host.listPendingUIRequests()
        if (list.length === 0) {
          return { content: '当前没有任何等待确认的交互弹窗。', isError: true }
        }
        const idHint = String(args.requestId ?? '').trim()
        const target = idHint
          ? list.find((r) => r.requestId === idHint) ??
            list.find((r) => r.requestId.endsWith(idHint) || r.requestId.includes(idHint))
          : list.length === 1
            ? list[0]
            : undefined
        if (!target) {
          return {
            content:
              list.length > 1
                ? `当前存在 ${list.length} 个待确认请求，请指定 requestId（可先调用 im_list_pending_ui_requests 查看）。`
                : `未找到匹配的交互请求：${idHint}`,
            isError: true
          }
        }

        const cancelled = Boolean(args.cancelled)
        let response: UIResponse
        if (cancelled) {
          response = { cancelled: true }
        } else if (target.payload.kind === 'confirm') {
          const okVal = args.confirmed !== undefined ? Boolean(args.confirmed) : true
          response = okVal ? { cancelled: false, value: true } : { cancelled: true }
        } else if (target.payload.kind === 'select') {
          const rawVal = String(args.value ?? '').trim()
          if (!rawVal) {
            return {
              content: `select 类型请求「${target.payload.title}」需要传入 value（选项值、名称或序号）。`,
              isError: true
            }
          }
          const parsed = parseUiReplyFromText(target, rawVal)
          if (!parsed.response) {
            return { content: parsed.error ?? '未匹配到有效选项', isError: true }
          }
          response = parsed.response
        } else {
          if (typeof args.value !== 'string') {
            return {
              content: `${target.payload.kind} 类型请求「${target.payload.title}」需要传入字符串 value。`,
              isError: true
            }
          }
          response = { cancelled: false, value: args.value }
        }

        const resolved = pluginCtx.host.respondUI(target.requestId, response)
        return {
          content: JSON.stringify(
            {
              ok: resolved,
              requestId: target.requestId,
              title: target.payload.title,
              response
            },
            null,
            2
          ),
          isError: !resolved,
          details: { requestId: target.requestId, resolved }
        }
      }
    }
  ]

  return {
    manifest: {
      id: 'pi-im',
      name: '飞书 IM 助手 (pi-im)',
      version: '0.2.0',
      description:
        '扫码绑定飞书机器人：统一飞书总控会话跟踪各项目通知、支持双向收发图片与文件、按需查阅详情与跨项目派发任务，侧边栏支持「工作 | 摸鱼」状态切换。',
      author: 'Pi-App',
      defaultEnabled: true
    },

    tools: feishuTools,

    systemPromptSection(_cwd, meta) {
      if (meta?.source === 'pi-bot') {
        const bound = Boolean(
          config.appId &&
            config.appSecret &&
            (config.boundChatId || config.boundOpenId)
        )
        return [
          '## 飞书 IM 助手能力 (pi-im)',
          bound
            ? '当前已绑定用户手机飞书，你可以直接调用以下工具向用户手机推送消息/图片/文件，或查看与派发本地代码项目任务：'
            : '飞书 IM 插件已启用（如用户尚未扫码绑定，工具会返回提示）：',
          '- `im_send_message`：向用户手机飞书发送文本或标题卡片消息。',
          '- `im_send_image` / `im_send_file`：将本地图片、截图、生成图或文档文件直接推送到用户手机飞书。',
          '- `im_list_projects_and_sessions` / `im_read_session_detail` / `im_dispatch_task`：查看本地代码项目会话进度或向项目会话派发后台任务。'
        ].join('\n')
      }
      if (meta?.source !== 'feishu') return undefined
      const workspaces = pluginCtx?.host.listWorkspaces() ?? []
      const wsLines =
        workspaces.length > 0
          ? workspaces
              .map((w) => `- ${w.name}（workspaceId: ${w.id}，路径：${w.path}）`)
              .join('\n')
          : '- 暂无已添加项目'

      return [
        '## 飞书总控助手模式（Pi-IM Command Center）',
        '你正在用户的统一飞书总控会话中工作。用户与你的所有日常交流、以及各本地项目与 Pi-Bot 团队（单聊/群聊）的动态通知，均汇总在当前会话中，直到用户主动发送 /new 开启新会话。',
        '当前 Pi Desktop 已管理的本地项目：',
        wsLines,
        '工作原则：',
        '1. 追踪与追问（本地代码项目）：如果用户问及某个已完成任务的具体改动、日志或报错，先调用 `im_read_session_detail` 读取对应会话记录后再精准作答；如果不确定 sessionId，可先调用 `im_list_projects_and_sessions`。',
        '2. 跨项目派发任务（本地代码项目）：如果用户要求对某个项目执行编码、测试、排查等操作，优先调用 `im_dispatch_task` 派发给对应项目会话在后台运行，并简洁告知用户已派发到哪个项目/会话。',
        '3. Pi-Bot 智能体团队与群聊读写、直接派发（你拥有完整权限）：当用户提到某个 Bot（如总管Bot、写作助手、选题助手）或 Bot 群聊（如「公众号」群），或者要求“让 XX Bot 根据刚才的反馈重写/继续处理”时：',
        '   - 先调用 `im_list_bots` 确认准确的 Bot ID / 群聊 ID，再调用 `im_read_bot_chat` 读取完整的聊天记录、原稿与反馈（通知里的摘要是被截断的，务必用 `im_read_bot_chat` 读全文，不要说“读不到原稿”或让用户自己去群里发）；',
        '   - 接着调用 `im_send_bot_message` 直接向对应群聊或 Bot 单聊发出指令（如果是在群聊中指派给某位 Bot，传入 `groupId`/`groupName` 并传 `botName` 或在正文里 `@成员名` 即可直接触发该 Bot 公开接手）；派发成功后简短告知用户已发送给哪个群/Bot，等待对方完成后自动把结果回传到飞书。',
        '4. 工作区与会话全生命周期控制（最高权限）：',
        '   - 可调用 `im_manage_workspace` 列出、新增或移除本地项目工作区；',
        '   - 可调用 `im_manage_session` 对任意会话执行停止（stop）、归档/取消归档（archive/unarchive）、删除（delete）、重命名（rename）、切换模型（set_model）、切换思考强度（set_thinking）或压缩上下文（compact）；切换模型前可先调用 `im_list_models` 获取准确模型 ID。',
        '5. 工作区定时任务管理：可调用 `im_manage_scheduled_tasks` 查看、创建、修改、删除、启停或立即执行工作区定时任务。',
        '6. 应用级设置、全局指令与插件管理：',
        '   - 可调用 `im_manage_app_settings` 查看与修改 Pi Desktop 全局设置（主题、字号、默认模型/思考强度、忙碌发送模式、提示音等）；',
        '   - 可调用 `im_manage_global_instructions` 读取与更新全局指令（AGENTS.md，修改前先读取全文以免误删原有内容）；',
        '   - 可调用 `im_manage_plugins` 查看插件状态并开启/停用插件。',
        '7. 远程交互弹窗确认（ui.request）：当本地会话弹出需要确认的交互窗口时，你可以调用 `im_list_pending_ui_requests` 查看详情，并按用户意图调用 `im_respond_ui_request` 直接在飞书端远程确认/选择/输入或取消（无需用户回到电脑前操作）。',
        '8. 双向图片与文件传输（已原生支持）：',
        '   - 发给用户手机：当用户要求发送本地图片、截图、生成的图表或任意文档/代码/压缩包到飞书时，直接调用 `im_send_image`（图片消息，≤10MB，超限或 SVG 自动改文件）或 `im_send_file`（文件消息，≤30MB），发送成功后简洁确认即可。',
        '   - 接收用户手机发来的附件：用户从飞书发来的图片、富文本配图与文件会自动下载到本地收件箱并在上下文中附带本地路径（图片同时以多模态视觉附件传入），你可以直接查看内容或用工具读写处理，也可把路径转交给项目会话或 Bot 继续加工。',
        '9. 手机端阅读友好：回复尽量简洁、有条理，避免无意义的冗长铺垫；对删除工作区/删除会话/改写全局指令等不可逆操作，在意图明确时直接执行并清晰汇报结果，意图模糊时先向用户简短确认。'
      ].join('\n')
    },

    async onActivate(ctx) {
      pluginCtx = ctx
      isActive = true
      await loadPersisted(ctx)
      emitStatus()
      if (config.appId && config.appSecret) {
        void connectFeishu(ctx)
      }
    },

    async onDeactivate() {
      isActive = false
      if (qrAbortController) {
        qrAbortController.abort()
        qrAbortController = null
      }
      qrState = { status: 'idle' }
      liveTurnBuffers.clear()
      disconnectFeishu()
    },

    async onEvent(event: AppEvent, ctx: WorkerPluginContext) {
      if (!isActive) return
      pluginCtx = ctx

      if (
        event.type === 'plugin.event' &&
        event.pluginId === 'pi-bot' &&
        event.event === 'bot.notification'
      ) {
        const p = (event.payload ?? {}) as {
          notificationId?: string
          botId?: string
          botName?: string
          chatId?: string
          chatType?: 'dm' | 'group'
          chatTitle?: string
          kind?: 'reply' | 'proactive' | 'routine' | 'delegation' | 'group_update' | 'error' | 'report' | 'event'
          urgency?: 'low' | 'normal' | 'high'
          title?: string
          summary?: string
          forwardToFeishu?: boolean
          forceForward?: boolean
          timestamp?: number
        }
        const isDispatchedFromFeishu = isRecentlyDispatchedBotChat(p.chatId)
        if (!p.forwardToFeishu && !isDispatchedFromFeishu) return
        const isSlacking = config.presence === 'slacking'
        const allowHighBypass = Boolean(p.forceForward && p.urgency === 'high')
        if (!isSlacking && !allowHighBypass && !isDispatchedFromFeishu) return
        if (!larkClient || (!config.boundChatId && !config.boundOpenId)) return

        const notifId = p.notificationId || `${p.chatId ?? ''}:${p.timestamp ?? Date.now()}`
        if (seenBotNotificationIds.has(notifId)) return
        seenBotNotificationIds.add(notifId)
        if (seenBotNotificationIds.size > 300) {
          const first = seenBotNotificationIds.values().next().value
          if (first) seenBotNotificationIds.delete(first)
        }

        // Throttle bursts from same chat within 20s for automated alerts (never throttle direct replies, high urgency, or Feishu-dispatched replies)
        const chatKey = p.chatId || p.botId || 'default'
        const now = Date.now()
        const prevAt = lastBotForwardAtByChat.get(chatKey) ?? 0
        if (
          p.urgency !== 'high' &&
          p.kind !== 'reply' &&
          !isDispatchedFromFeishu &&
          now - prevAt < 20_000
        ) {
          return
        }
        lastBotForwardAtByChat.set(chatKey, now)

        const botName = p.botName || 'Bot'
        const chatTitle = p.chatTitle || botName
        const summary = truncateChars(p.summary || p.title || '有新的 Bot 动态', 600)

        let headerTitle = `🤖 Bot 通知 · ${botName}`
        let headerTemplate = 'blue'
        switch (p.kind) {
          case 'reply':
            headerTitle = `💬 Bot 回复 · ${botName}`
            headerTemplate = 'blue'
            break
          case 'proactive':
            headerTitle = `✨ 主动发现 · ${botName}`
            headerTemplate = 'purple'
            break
          case 'routine':
            headerTitle = `⏰ 定时完成 · ${botName}`
            headerTemplate = 'blue'
            break
          case 'delegation':
            headerTitle = `🤝 委派完成 · ${botName}`
            headerTemplate = 'indigo'
            break
          case 'report':
            headerTitle = `📣 主动汇报 · ${botName}`
            headerTemplate = 'orange'
            break
          case 'event':
            headerTitle = `⚡ 事件触发 · ${botName}`
            headerTemplate = 'violet'
            break
          case 'group_update':
            headerTitle = `💬 群聊通知 · ${chatTitle}`
            headerTemplate = 'turquoise'
            break
          case 'error':
            headerTitle = `⚠️ Bot 异常 · ${botName}`
            headerTemplate = 'red'
            break
        }

        const card = {
          config: { wide_screen_mode: true },
          header: {
            title: { tag: 'plain_text', content: headerTitle },
            template: headerTemplate
          },
          elements: [
            ...(p.title && p.title !== summary
              ? [
                  {
                    tag: 'div',
                    text: {
                      tag: 'lark_md',
                      content: `**${p.title}**`
                    }
                  }
                ]
              : []),
            {
              tag: 'div',
              text: {
                tag: 'lark_md',
                content: summary
              }
            },
            {
              tag: 'note',
              elements: [
                {
                  tag: 'plain_text',
                  content: `来源：Pi-Bot「${chatTitle}」· ${p.chatType === 'group' ? '群聊' : '单聊'} · ${isDispatchedFromFeishu ? '飞书指令回报' : '摸鱼模式自动转发'}`
                }
              ]
            }
          ]
        }

        const fallbackText = `${headerTitle}\n${p.title ? `${p.title}\n` : ''}${summary}`
        await sendFeishuCard(
          { chatId: config.boundChatId, openId: config.boundOpenId },
          card,
          fallbackText
        )

        // Append summary-only digest to Feishu command center (never reads plugins/pi-bot/ files)
        await enqueueNotificationForFeishuSession(ctx, {
          timestamp: p.timestamp ?? now,
          workspaceId: '',
          workspaceName: `Pi-Bot · ${chatTitle}`,
          cwd: '',
          sessionId: p.chatId || `bot-${p.botId ?? 'unknown'}`,
          sessionTitle: p.title || headerTitle,
          status: p.kind === 'error' ? 'error' : 'done',
          summary: truncateChars(`[${botName}] ${summary}`, 120)
        })
        return
      }

      if (
        event.type === 'plugin.event' &&
        event.pluginId === 'scheduler' &&
        event.event === 'workspace.notification'
      ) {
        const p = (event.payload ?? {}) as {
          notificationId?: string
          taskId?: string
          taskTitle?: string
          workspaceId?: string
          workspaceName?: string
          cwd?: string
          sessionId?: string
          status?: 'ok' | 'skipped' | 'error'
          summary?: string
          forwardToFeishu?: boolean
          timestamp?: number
        }
        if (!p.forwardToFeishu) return
        if (config.presence !== 'slacking') return
        if (!larkClient || (!config.boundChatId && !config.boundOpenId)) return

        const now = Date.now()
        const notifId =
          p.notificationId || `ws-sched:${p.taskId ?? ''}:${p.timestamp ?? now}`
        if (seenBotNotificationIds.has(notifId)) return
        seenBotNotificationIds.add(notifId)
        if (seenBotNotificationIds.size > 300) {
          const first = seenBotNotificationIds.values().next().value
          if (first) seenBotNotificationIds.delete(first)
        }

        const taskTitle = p.taskTitle || '工作区定时任务'
        const workspaceName = p.workspaceName || '未命名工作区'
        const isError = p.status === 'error'
        const headerTitle = isError
          ? `⚠️ 定时任务异常 · ${taskTitle}`
          : `⏰ 定时任务完成 · ${taskTitle}`
        const headerTemplate = isError ? 'red' : 'blue'
        const summary = truncateChars(p.summary || '定时任务已执行完毕', 600)

        const card = {
          config: { wide_screen_mode: true },
          header: {
            title: { tag: 'plain_text', content: headerTitle },
            template: headerTemplate
          },
          elements: [
            {
              tag: 'div',
              text: {
                tag: 'lark_md',
                content: summary
              }
            },
            {
              tag: 'note',
              elements: [
                {
                  tag: 'plain_text',
                  content: `来源：工作区「${workspaceName}」· 定时任务 · 摸鱼模式自动转发`
                }
              ]
            }
          ]
        }

        const fallbackText = `${headerTitle}\n${summary}`
        const sentId = await sendFeishuCard(
          { chatId: config.boundChatId, openId: config.boundOpenId },
          card,
          fallbackText
        )
        if (p.sessionId) {
          await recordNoticeMeta(sentId, {
            sessionId: p.sessionId,
            workspaceName,
            sessionTitle: `[定时] ${taskTitle}`
          })
        }

        await enqueueNotificationForFeishuSession(ctx, {
          timestamp: p.timestamp ?? now,
          workspaceId: p.workspaceId || '',
          workspaceName,
          cwd: p.cwd || '',
          sessionId: p.sessionId || `ws-sched:${p.taskId ?? 'unknown'}`,
          sessionTitle: `[定时] ${taskTitle}`,
          status: isError ? 'error' : 'done',
          summary: truncateChars(`[定时] ${summary}`, 120)
        })
        return
      }

      if (event.type === 'turn.start') {
        lastSessionErrors.delete(event.sessionId)
        liveTurnBuffers.set(event.sessionId, {
          messageId: event.messageId,
          blockOrder: [],
          textBlocks: new Map(),
          toolNamesByCallId: new Map(),
          toolNotes: []
        })
        return
      }

      if (event.type === 'assistant.block.start') {
        if (event.blockType === 'text') {
          const buf = liveTurnBuffers.get(event.sessionId)
          if (buf && buf.messageId === event.messageId && !buf.textBlocks.has(event.blockId)) {
            buf.blockOrder.push(event.blockId)
            buf.textBlocks.set(event.blockId, '')
          }
        }
        return
      }

      if (event.type === 'assistant.delta') {
        if (event.blockType === 'text' && event.delta) {
          let buf = liveTurnBuffers.get(event.sessionId)
          if (!buf || buf.messageId !== event.messageId) {
            buf = {
              messageId: event.messageId,
              blockOrder: [],
              textBlocks: new Map(),
              toolNamesByCallId: new Map(),
              toolNotes: []
            }
            liveTurnBuffers.set(event.sessionId, buf)
          }
          if (!buf.textBlocks.has(event.blockId)) {
            buf.blockOrder.push(event.blockId)
            buf.textBlocks.set(event.blockId, event.delta)
          } else {
            buf.textBlocks.set(
              event.blockId,
              (buf.textBlocks.get(event.blockId) ?? '') + event.delta
            )
          }
        }
        return
      }

      if (event.type === 'tool.start') {
        const buf = liveTurnBuffers.get(event.sessionId)
        if (buf && buf.messageId === event.messageId) {
          buf.toolNamesByCallId.set(event.toolCallId, event.toolName)
        }
        return
      }

      if (event.type === 'tool.end') {
        const buf = liveTurnBuffers.get(event.sessionId)
        if (buf && buf.messageId === event.messageId) {
          const name = buf.toolNamesByCallId.get(event.toolCallId) ?? 'tool'
          buf.toolNotes.push(
            `${name}(${event.status === 'success' ? '成功' : event.status})`
          )
        }
        return
      }

      if (event.type === 'session.error') {
        lastSessionErrors.set(event.sessionId, event.message)
        return
      }

      if (event.type === 'ui.request') {
        if (event.sessionId.startsWith('pibot-')) return
        const shouldNotifyFeishu =
          hasPendingFeishuTurn(event.sessionId) ||
          dispatchedTaskSessions.has(event.sessionId) ||
          config.presence === 'slacking'
        if (shouldNotifyFeishu && larkClient && (config.boundChatId || config.boundOpenId)) {
          const pending = getActivePendingFeishuTurn(event.sessionId)
          const sess = ctx.host.listSessions().find((s) => s.id === event.sessionId)
          const workspaces = ctx.host.listWorkspaces()
          const wsName =
            workspaces.find((w) => w.id === sess?.workspaceId)?.name ?? '独立对话'
          const sessionTitle = sess?.title ?? event.sessionId
          const { card, fallbackText } = formatUiRequestFeishuCard(
            event.request,
            wsName,
            sessionTitle
          )
          const sentId = await sendFeishuCard(
            {
              chatId: pending?.chatId ?? config.boundChatId,
              openId: config.boundOpenId
            },
            card,
            fallbackText
          )
          pendingUiMetaByReqId.set(event.request.requestId, {
            request: event.request,
            sessionTitle,
            workspaceName: wsName,
            feishuMessageId: sentId
          })
          if (sentId) {
            pendingUiNoticeByMsgId.set(sentId, event.request.requestId)
            if (pendingUiNoticeByMsgId.size > 100) {
              const oldest = pendingUiNoticeByMsgId.keys().next().value
              if (oldest) pendingUiNoticeByMsgId.delete(oldest)
            }
          }
          await recordNoticeMeta(sentId, {
            sessionId: event.sessionId,
            workspaceName: wsName,
            sessionTitle
          })
        }
        return
      }

      if (event.type === 'ui.cancel') {
        const meta = pendingUiMetaByReqId.get(event.requestId)
        if (meta?.feishuMessageId) {
          pendingUiNoticeByMsgId.delete(meta.feishuMessageId)
        }
        pendingUiMetaByReqId.delete(event.requestId)
        return
      }

      if (event.type === 'turn.end') {
        const currentBuf = liveTurnBuffers.get(event.sessionId)
        const matchedLiveBuf =
          currentBuf && currentBuf.messageId === event.messageId
            ? currentBuf
            : undefined
        if (matchedLiveBuf) {
          liveTurnBuffers.delete(event.sessionId)
        }
        await handleTurnCompleted(
          ctx,
          event.sessionId,
          event.reason,
          event.continuation,
          matchedLiveBuf
        )
      }
    },

    actions: {
      async getStatus(_payload, ctx) {
        pluginCtx = ctx
        if (!isActive) {
          await loadPersisted(ctx)
        }
        return getSnapshot()
      },

      async updateConfig(payload, ctx) {
        pluginCtx = ctx
        const patch = (payload ?? {}) as PiImConfigPatch
        let shouldReconnect = false

        if (patch.defaultWorkspaceId !== undefined) {
          config.defaultWorkspaceId = String(patch.defaultWorkspaceId)
        }
        if (patch.defaultModel !== undefined) {
          config.defaultModel = patch.defaultModel ?? undefined
        }
        if (patch.defaultThinkingLevel !== undefined) {
          config.defaultThinkingLevel = patch.defaultThinkingLevel
        }
        if (patch.presence !== undefined) {
          config.presence = patch.presence
        }
        if (patch.domain !== undefined && patch.domain !== config.domain) {
          config.domain = patch.domain
          shouldReconnect = Boolean(config.appId && config.appSecret)
        }
        if (patch.summaryPreset !== undefined) {
          config.summaryPreset = normalizeSummaryPreset(patch.summaryPreset)
        }
        if (patch.summaryMaxChars !== undefined) {
          config.summaryMaxChars = clampSummaryMaxChars(
            patch.summaryMaxChars,
            config.summaryMaxChars
          )
        }
        if (patch.summaryCustomPrompt !== undefined) {
          config.summaryCustomPrompt =
            patch.summaryCustomPrompt === null ? '' : String(patch.summaryCustomPrompt)
        }
        if (patch.summaryDirectBypass !== undefined) {
          config.summaryDirectBypass = Boolean(patch.summaryDirectBypass)
        }

        await persistConfig()
        emitStatus()
        if (shouldReconnect && isActive) {
          void connectFeishu(ctx)
        }
        return getSnapshot()
      },

      async setPresence(payload, ctx) {
        pluginCtx = ctx
        const input = (payload ?? {}) as { presence?: PiImPresenceMode }
        if (input.presence === 'working' || input.presence === 'slacking') {
          config.presence = input.presence
          await persistConfig()
          emitStatus()
        }
        return getSnapshot()
      },

      async startQrBind(payload, ctx) {
        pluginCtx = ctx
        const input = (payload ?? {}) as { domain?: PiImDomain }
        const domain: PiImDomain = input.domain ?? config.domain ?? 'feishu'

        if (qrAbortController) {
          qrAbortController.abort()
          qrAbortController = null
        }

        const controller = new AbortController()
        qrAbortController = controller
        qrState = {
          status: 'pending',
          message: '正在向飞书开放平台请求扫码授权二维码…'
        }
        emitStatus()

        void lark
          .registerApp({
            domain: domain === 'lark' ? 'https://accounts.larksuite.com' : undefined,
            signal: controller.signal,
            appPreset: {
              name: 'Pi Desktop 助手',
              desc: '连接本地 Pi Desktop 工作台，统一飞书总控会话跟踪项目进度与派发任务'
            },
            addons: {
              preset: true,
              scopes: {
                tenant: [
                  'im:message',
                  'im:message:send_as_bot',
                  'im:message.p2p_msg:readonly',
                  'im:message.group_at_msg:readonly',
                  'im:message.reactions:write_only',
                  'im:resource'
                ]
              },
              events: {
                items: {
                  tenant: ['im.message.receive_v1']
                }
              }
            },
            onQRCodeReady: (info) => {
              void QRCode.toDataURL(info.url, {
                width: 240,
                margin: 2,
                color: { dark: '#111827', light: '#FFFFFF' }
              })
                .then((qrDataUrl) => {
                  if (controller.signal.aborted) return
                  qrState = {
                    status: 'pending',
                    url: info.url,
                    qrDataUrl,
                    expireAt: Date.now() + (info.expireIn || 300) * 1000,
                    message: '请使用手机飞书扫描二维码，确认创建并绑定机器人'
                  }
                  emitStatus()
                })
                .catch(() => {
                  if (controller.signal.aborted) return
                  qrState = {
                    status: 'pending',
                    url: info.url,
                    expireAt: Date.now() + (info.expireIn || 300) * 1000,
                    message: '请打开授权链接或在飞书中确认绑定'
                  }
                  emitStatus()
                })
            },
            onStatusChange: (info) => {
              if (controller.signal.aborted) return
              qrState = {
                ...qrState,
                status: info.status === 'slow_down' ? 'slow_down' : 'polling',
                message:
                  info.status === 'domain_switched'
                    ? '已自动切换飞书/Lark 域名，等待确认…'
                    : '等待手机飞书确认授权…'
              }
              emitStatus()
            }
          })
          .then(async (result) => {
            if (controller.signal.aborted) return
            qrAbortController = null

            config.appId = result.client_id
            config.appSecret = result.client_secret
            config.domain =
              result.user_info?.tenant_brand === 'lark' ? 'lark' : domain
            config.boundChatId = undefined
            if (result.user_info?.open_id) {
              config.boundOpenId = result.user_info.open_id
              config.pairingCode = undefined
            } else {
              config.boundOpenId = undefined
              config.pairingCode = generatePairingCode()
            }

            qrState = {
              status: 'success',
              message: config.boundOpenId
                ? '飞书机器人与应用身份绑定成功！'
                : '飞书机器人已创建，请在飞书私聊机器人发送配对码完成个人绑定。'
            }
            await persistConfig()
            emitStatus()
            await connectFeishu(ctx)

            if (config.boundOpenId) {
              void sendFeishuText(
                { openId: config.boundOpenId },
                '✅ Pi Desktop 飞书总控助手已绑定成功！所有交流与摸鱼任务通知都将汇总在同一会话中，发 /new 可随时开启新会话。'
              )
            }
          })
          .catch((err) => {
            if (controller.signal.aborted) return
            qrAbortController = null
            const code = (err as { code?: string })?.code
            const desc =
              (err as { description?: string })?.description ??
              (err instanceof Error ? err.message : String(err))
            qrState = {
              status: code === 'expired_token' ? 'expired' : 'error',
              message:
                code === 'expired_token'
                  ? '二维码已过期，请重新生成扫码'
                  : `扫码绑定失败：${desc}`
            }
            emitStatus()
          })

        return getSnapshot()
      },

      async cancelQrBind(_payload, ctx) {
        pluginCtx = ctx
        if (qrAbortController) {
          qrAbortController.abort()
          qrAbortController = null
        }
        qrState = { status: 'idle' }
        emitStatus()
        return getSnapshot()
      },

      async manualBind(payload, ctx) {
        pluginCtx = ctx
        const input = (payload ?? {}) as Partial<PiImManualBindPayload>
        const appId = String(input.appId ?? '').trim()
        const appSecret = String(input.appSecret ?? '').trim()
        if (!appId || !appSecret) {
          throw new Error('请填写完整的 App ID 和 App Secret')
        }

        if (qrAbortController) {
          qrAbortController.abort()
          qrAbortController = null
        }
        qrState = { status: 'idle' }

        config.appId = appId
        config.appSecret = appSecret
        config.domain = input.domain ?? config.domain ?? 'feishu'
        const cleanOpenId = input.boundOpenId?.trim() || undefined
        config.boundOpenId = cleanOpenId
        config.boundChatId = undefined
        config.pairingCode = cleanOpenId ? undefined : generatePairingCode()

        await persistConfig()
        emitStatus()
        await connectFeishu(ctx)
        return getSnapshot()
      },

      async regeneratePairingCode(_payload, ctx) {
        pluginCtx = ctx
        config.boundOpenId = undefined
        config.boundChatId = undefined
        config.pairingCode = generatePairingCode()
        await persistConfig()
        emitStatus()
        return getSnapshot()
      },

      async reconnect(_payload, ctx) {
        pluginCtx = ctx
        await connectFeishu(ctx)
        return getSnapshot()
      },

      async unbind(_payload, ctx) {
        pluginCtx = ctx
        if (qrAbortController) {
          qrAbortController.abort()
          qrAbortController = null
        }
        qrState = { status: 'idle' }
        disconnectFeishu()
        config.appId = undefined
        config.appSecret = undefined
        config.boundOpenId = undefined
        config.boundChatId = undefined
        config.pairingCode = undefined
        config.botName = undefined
        config.activeSessionId = undefined
        config.presence = 'working'
        pendingNotifications = {}
        noticeMetaMap = {}
        pendingFeishuTurns.clear()
        liveTurnBuffers.clear()
        dispatchedTaskSessions.clear()
        pendingUiNoticeByMsgId.clear()
        pendingUiMetaByReqId.clear()
        await persistConfig()
        await persistPendingNotifications()
        await persistNoticeMetaMap()
        emitStatus()
        return getSnapshot()
      },

      async createFeishuSession(_payload, ctx) {
        pluginCtx = ctx
        const detail = await createConfiguredFeishuSession(ctx)
        return detail
      },

      async sendImage(payload, ctx) {
        pluginCtx = ctx
        const input = (payload ?? {}) as {
          path?: string
          caption?: string
          chatId?: string
          openId?: string
        }
        const rawPath = String(input.path ?? '').trim()
        if (!rawPath) throw new Error('缺少图片路径 path')
        const workspaces = ctx.host.listWorkspaces()
        const defaultWsPath = config.defaultWorkspaceId
          ? workspaces.find((w) => w.id === config.defaultWorkspaceId)?.path
          : undefined
        const resolvedPath = resolveLocalMediaPath(rawPath, defaultWsPath)
        return sendFeishuImage(
          {
            chatId: input.chatId || config.boundChatId,
            openId: input.openId || config.boundOpenId
          },
          resolvedPath,
          { caption: input.caption }
        )
      },

      async sendFile(payload, ctx) {
        pluginCtx = ctx
        const input = (payload ?? {}) as {
          path?: string
          fileName?: string
          caption?: string
          chatId?: string
          openId?: string
        }
        const rawPath = String(input.path ?? '').trim()
        if (!rawPath) throw new Error('缺少文件路径 path')
        const workspaces = ctx.host.listWorkspaces()
        const defaultWsPath = config.defaultWorkspaceId
          ? workspaces.find((w) => w.id === config.defaultWorkspaceId)?.path
          : undefined
        const resolvedPath = resolveLocalMediaPath(rawPath, defaultWsPath)
        return sendFeishuFile(
          {
            chatId: input.chatId || config.boundChatId,
            openId: input.openId || config.boundOpenId
          },
          resolvedPath,
          { fileName: input.fileName, caption: input.caption }
        )
      }
    }
  }
}
