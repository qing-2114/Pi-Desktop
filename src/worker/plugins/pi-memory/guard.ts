import { GLOBAL_PROJECT_KEY } from '../../../shared/pi-memory-types'

export interface MemoryAccessMeta {
  sessionId?: string
  workspaceId?: string
  source?: string
  isSubagent?: boolean
  isEphemeral?: boolean
}

export function isPiBotSource(source?: unknown): boolean {
  return String(source ?? '').trim().toLowerCase() === 'pi-bot'
}

export function isPiBotSessionId(sessionId?: string): boolean {
  if (!sessionId) return false
  return sessionId.toLowerCase().startsWith('pibot-')
}

export function isMemoryToolName(toolName: string): boolean {
  return toolName.trim().toLowerCase().startsWith('memory_')
}

export function isEphemeralSessionId(sessionId?: string): boolean {
  if (!sessionId) return false
  return (
    sessionId.startsWith('side-') ||
    sessionId.startsWith('subagent-') ||
    sessionId.startsWith('demo-subagent-')
  )
}

export function canReadMemory(meta?: MemoryAccessMeta): boolean {
  if (!meta) return true
  if (isPiBotSource(meta.source) || isPiBotSessionId(meta.sessionId)) return false
  return true
}

export function canWriteOrCaptureMemory(
  meta: MemoryAccessMeta | undefined,
  includeFeishu: boolean
): boolean {
  if (!meta) return false
  if (isPiBotSource(meta.source) || isPiBotSessionId(meta.sessionId)) return false
  if (meta.isSubagent || meta.isEphemeral) return false
  if (isEphemeralSessionId(meta.sessionId)) return false
  const src = String(meta.source ?? 'desktop').toLowerCase()
  if (src === 'feishu' && !includeFeishu) return false
  return src === 'desktop' || src === 'feishu' || src === ''
}

export function normalizeProjectPath(cwd?: string): string {
  if (!cwd) return ''
  const trimmed = cwd.trim()
  if (!trimmed) return ''
  let normalized = trimmed.replace(/\\/g, '/').replace(/\/+$/, '')
  if (process.platform === 'win32' || /^[a-zA-Z]:/.test(normalized)) {
    normalized = normalized.toLowerCase()
  }
  return normalized
}

export function resolveProjectKey(workspaceId?: string, cwd?: string): string {
  const ws = (workspaceId ?? '').trim()
  if (ws && ws !== GLOBAL_PROJECT_KEY) {
    return ws
  }
  const norm = normalizeProjectPath(cwd)
  if (norm) {
    return `path:${norm}`
  }
  return '__standalone__'
}

export function stripPrivateTags(text: string): string {
  if (!text) return ''
  // Remove paired <private>...</private> blocks (case-insensitive, multiline)
  let cleaned = text.replace(/<private\b[^>]*>[\s\S]*?<\/private>/gi, '[PRIVATE_OMITTED]')
  // Remove any unclosed <private> tag to the end of text to avoid leakage
  cleaned = cleaned.replace(/<private\b[^>]*>[\s\S]*$/gi, '[PRIVATE_OMITTED]')
  return cleaned
}

const SECRET_PATTERNS: Array<{ pattern: RegExp; replacement: string }> = [
  // PEM private key blocks
  {
    pattern:
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: '[REDACTED_PRIVATE_KEY]'
  },
  // JWT tokens
  {
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replacement: '[REDACTED_JWT]'
  },
  // OpenAI / Anthropic / DeepSeek / Stripe style sk- keys
  {
    pattern: /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g,
    replacement: '[REDACTED_API_KEY]'
  },
  // GitHub tokens
  {
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
    replacement: '[REDACTED_GITHUB_TOKEN]'
  },
  {
    pattern: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g,
    replacement: '[REDACTED_GITHUB_TOKEN]'
  },
  // AWS access key IDs
  {
    pattern: /\bAKIA[0-9A-Z]{16}\b/g,
    replacement: '[REDACTED_AWS_KEY]'
  },
  // Google API keys
  {
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    replacement: '[REDACTED_GOOGLE_KEY]'
  },
  // Slack tokens
  {
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g,
    replacement: '[REDACTED_SLACK_TOKEN]'
  },
  // Bearer authorization headers / tokens
  {
    pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b/gi,
    replacement: 'Bearer [REDACTED_TOKEN]'
  },
  // .env / config secret assignments (KEY=value or key: "value")
  {
    pattern:
      /\b([A-Z0-9_]*(?:API_KEY|SECRET_KEY|ACCESS_KEY|APP_SECRET|CLIENT_SECRET|PRIVATE_KEY|AUTH_TOKEN|ACCESS_TOKEN|REFRESH_TOKEN|BOT_TOKEN|WEBHOOK_SECRET|DB_PASSWORD|PASSWORD|PASSWD))\s*([:=])\s*(['"]?)([^\s'"`#,;\r\n]{8,})\3/gi,
    replacement: '$1$2$3[REDACTED_SECRET]$3'
  }
]

export function redactSecrets(text: string): string {
  if (!text) return ''
  let result = text
  for (const { pattern, replacement } of SECRET_PATTERNS) {
    result = result.replace(pattern, replacement)
  }
  return result
}

export function sanitizeMemoryText(text: string, enableRedactSecrets = true): string {
  if (!text) return ''
  let out = stripPrivateTags(text)
  if (enableRedactSecrets) {
    out = redactSecrets(out)
  }
  return out.trim()
}

export function sanitizeStringArray(
  items: string[] | undefined,
  enableRedactSecrets = true
): string[] {
  if (!Array.isArray(items)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of items) {
    const clean = sanitizeMemoryText(String(raw ?? ''), enableRedactSecrets)
    if (!clean || clean === '[PRIVATE_OMITTED]') continue
    if (!seen.has(clean)) {
      seen.add(clean)
      out.push(clean)
    }
  }
  return out
}

function globToRegex(glob: string): RegExp {
  const normalized = glob.trim().replace(/\\/g, '/')
  let re = '^'
  let i = 0
  while (i < normalized.length) {
    const ch = normalized[i]
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        // ** matches across path segments
        if (normalized[i + 2] === '/') {
          re += '(?:.*/)?'
          i += 3
        } else {
          re += '.*'
          i += 2
        }
      } else {
        re += '[^/]*'
        i += 1
      }
    } else if (ch === '?') {
      re += '[^/]'
      i += 1
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      re += `\\${ch}`
      i += 1
    } else {
      re += ch
      i += 1
    }
  }
  re += '$'
  return new RegExp(re, 'i')
}

export function matchesIgnoreGlob(filePath: string, globs: string[]): boolean {
  if (!filePath || !globs || globs.length === 0) return false
  const norm = filePath.trim().replace(/\\/g, '/').replace(/^\.\//, '')
  if (!norm) return false
  const base = norm.split('/').pop() ?? norm
  for (const rawGlob of globs) {
    const g = rawGlob.trim()
    if (!g) continue
    try {
      const regex = globToRegex(g)
      if (regex.test(norm) || (!g.includes('/') && regex.test(base))) {
        return true
      }
      // Also match patterns like dist/** when path is /abs/path/dist/foo.js
      if (g.includes('/') && !g.startsWith('**/')) {
        const subRegex = globToRegex(`**/${g}`)
        if (subRegex.test(norm)) return true
      }
    } catch {
      // ignore invalid glob
    }
  }
  return false
}

export function estimateTokens(text: string): number {
  if (!text) return 0
  let cjkCount = 0
  let otherCount = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjkCount++
    } else {
      otherCount++
    }
  }
  return Math.max(1, Math.ceil(cjkCount * 1.4 + otherCount * 0.28))
}
