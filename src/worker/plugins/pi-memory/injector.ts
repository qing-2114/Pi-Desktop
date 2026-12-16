import type { PiMemoryConfig } from '../../../shared/pi-memory-types'
import {
  canReadMemory,
  estimateTokens,
  isPiBotSource,
  resolveProjectKey,
  type MemoryAccessMeta
} from './guard'
import type { SqliteMemoryStore } from './sqlite-store'

const HEADER = '## 项目与开发者长期记忆（PI-Memory）'
const FOOTER_HINT =
  '> 提示：以上仅为高价值摘要与索引。如需查阅某项历史决策、Bug 根因或时间线脉络，请优先调用 `memory_search` → `memory_timeline` → `memory_get_observations` 按需获取，避免盲目全盘翻找代码。'

function formatShortDate(ts: number): string {
  const d = new Date(ts)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${mm}-${dd}`
}

function formatIsoDate(ts: number): string {
  const d = new Date(ts)
  const yyyy = d.getFullYear()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

function shortFileNames(files: string[], maxCount = 2): string {
  if (files.length === 0) return '-'
  const names = files
    .slice(0, maxCount)
    .map((f) => f.replace(/\\/g, '/').split('/').pop() || f)
  const suffix = files.length > maxCount ? ` +${files.length - maxCount}` : ''
  return `${names.join(', ')}${suffix}`.replace(/\|/g, '/')
}

function sanitizeCell(text: string, maxLen = 48): string {
  const clean = text.replace(/[\r\n|]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (clean.length <= maxLen) return clean
  return `${clean.slice(0, maxLen - 1)}…`
}

export class ContextInjector {
  constructor(private readonly store: SqliteMemoryStore) {}

  buildSystemPromptSection(
    cwd: string,
    meta: MemoryAccessMeta | undefined,
    config: PiMemoryConfig
  ): string | undefined {
    // Hard defense #1: zero read for pi-bot
    if (isPiBotSource(meta?.source) || !canReadMemory(meta)) {
      return undefined
    }
    if (!config.autoInject) {
      return undefined
    }

    const projectKey = resolveProjectKey(meta?.workspaceId, cwd)
    return this.buildForProjectKey(projectKey, config.injectTokenBudget)
  }

  buildForProjectKey(projectKey: string, tokenBudget = 2000): string | undefined {
    const budget = Math.max(400, Math.min(tokenBudget || 2000, 4000))
    const reservedTokens = estimateTokens(`${HEADER}\n\n${FOOTER_HINT}`)
    let remaining = Math.max(120, budget - reservedTokens)

    const sections: string[] = []

    const tryAppendBlock = (heading: string, lines: string[]): void => {
      if (lines.length === 0 || remaining <= 24) return
      const headingTokens = estimateTokens(heading) + 4
      if (headingTokens >= remaining) return

      const kept: string[] = []
      let used = headingTokens
      for (const line of lines) {
        const lineTokens = estimateTokens(line) + 2
        if (used + lineTokens > remaining) break
        kept.push(line)
        used += lineTokens
      }
      if (kept.length > 0) {
        sections.push(`${heading}\n${kept.join('\n')}`)
        remaining -= used
      }
    }

    // 1. Pinned Global Preferences
    const pinnedGlobal = this.store.listObservations({
      scope: 'global',
      pinnedOnly: true,
      limit: 12
    })
    const globalLines = pinnedGlobal.map((obs) => {
      const detail = obs.subtitle || obs.facts[0] || ''
      const suffix = detail ? `：${sanitizeCell(detail, 72)}` : ''
      return `- [#${obs.id}] ${sanitizeCell(obs.title, 48)}${suffix}`
    })
    tryAppendBlock('### 全局固定偏好（Pinned）', globalLines)

    // 2. Pinned Project Conventions & Decisions
    const pinnedProject = this.store.listObservations({
      projectKey,
      scope: 'project',
      pinnedOnly: true,
      limit: 12
    })
    const projectPinnedLines = pinnedProject.map((obs) => {
      const detail = obs.subtitle || obs.facts[0] || ''
      const suffix = detail ? `：${sanitizeCell(detail, 72)}` : ''
      return `- [#${obs.id}] ${sanitizeCell(obs.title, 48)}${suffix}`
    })
    tryAppendBlock('### 当前工作区核心约定（Pinned）', projectPinnedLines)

    // 3. Recent Session Summaries (latest 2)
    const summaries = this.store.listSessionSummaries(projectKey, 2)
    const summaryLines = summaries
      .map((s) => {
        const parts: string[] = []
        if (s.completed) parts.push(sanitizeCell(s.completed, 80))
        else if (s.request) parts.push(sanitizeCell(s.request, 80))
        if (s.nextSteps) parts.push(`下一步：${sanitizeCell(s.nextSteps, 70)}`)
        if (parts.length === 0) return ''
        return `- [${formatIsoDate(s.updatedAt)}] ${parts.join('；')}`
      })
      .filter(Boolean)
    tryAppendBlock(
      `### 近期会话接续摘要（最近 ${summaryLines.length} 次）`,
      summaryLines
    )

    // 4. Recent Key Project Observations Index (up to 10 non-pinned)
    const recentProject = this.store
      .listObservations({
        projectKey,
        scope: 'project',
        limit: 25
      })
      .filter((o) => !o.pinned)
      .slice(0, 10)

    if (recentProject.length > 0 && remaining > 50) {
      const tableHeader = `### 近期关键工程记忆索引（共 ${recentProject.length} 条，按需展开）\n| ID | 日期 | 类型 | 标题 | 关键文件 |\n| --- | --- | --- | --- | --- |`
      const tableHeaderTokens = estimateTokens(tableHeader) + 4
      if (tableHeaderTokens < remaining) {
        const rows: string[] = []
        let used = tableHeaderTokens
        for (const obs of recentProject) {
          const row = `| #${obs.id} | ${formatShortDate(obs.updatedAt)} | ${obs.type} | ${sanitizeCell(obs.title, 44)} | ${shortFileNames(obs.filesModified)} |`
          const rowTok = estimateTokens(row) + 2
          if (used + rowTok > remaining) break
          rows.push(row)
          used += rowTok
        }
        if (rows.length > 0) {
          sections.push(`${tableHeader}\n${rows.join('\n')}`)
          remaining -= used
        }
      }
    }

    if (sections.length === 0) {
      return undefined
    }

    return [HEADER, ...sections, FOOTER_HINT].join('\n\n')
  }

  estimateInjectedTokens(projectKey: string, tokenBudget = 2000): number {
    const content = this.buildForProjectKey(projectKey, tokenBudget)
    return content ? estimateTokens(content) : 0
  }
}
