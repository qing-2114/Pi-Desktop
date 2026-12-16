export interface MentionTextSegment {
  text: string
  isMention: boolean
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Build a case-insensitive regex matching `@Name` tokens from a list of known mention names.
 * - Matches longest names first so prefixed names do not cut off longer names.
 * - Avoids matching inside email addresses or identifiers (disallows ASCII word chars before `@`).
 * - For names ending in ASCII word chars, requires a non-word boundary after the name.
 */
export function buildMentionRegex(mentionNames?: readonly string[]): RegExp | null {
  if (!mentionNames || mentionNames.length === 0) return null

  const seen = new Set<string>()
  const normalized: string[] = []
  for (const raw of mentionNames) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    normalized.push(trimmed)
  }

  if (normalized.length === 0) return null

  normalized.sort((a, b) => b.length - a.length)

  const alternatives = normalized.map((name) => {
    const escaped = escapeRegExp(name)
    return /[A-Za-z0-9_-]$/.test(name) ? `${escaped}(?![A-Za-z0-9_-])` : escaped
  })

  return new RegExp(`(?<![A-Za-z0-9._%+-])@(?:${alternatives.join('|')})`, 'gi')
}

/**
 * Split plain text into alternating normal and `@mention` segments.
 */
export function splitTextByMentions(
  text: string,
  mentionRegex: RegExp | null
): MentionTextSegment[] {
  if (!text || !mentionRegex) {
    return text ? [{ text, isMention: false }] : []
  }

  const regex = new RegExp(mentionRegex.source, mentionRegex.flags)
  const segments: MentionTextSegment[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = regex.exec(text)) !== null) {
    const start = match.index
    const matched = match[0]
    if (!matched) {
      regex.lastIndex += 1
      continue
    }
    if (start > lastIndex) {
      segments.push({ text: text.slice(lastIndex, start), isMention: false })
    }
    segments.push({ text: matched, isMention: true })
    lastIndex = start + matched.length
  }

  if (lastIndex === 0) {
    return [{ text, isMention: false }]
  }

  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex), isMention: false })
  }

  return segments
}
