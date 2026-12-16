import {
  OBSERVATION_TYPES,
  type MemoryScope,
  type ObservationType,
  type PiMemoryConfig,
  type PiMemoryToolDetails
} from '../../../shared/pi-memory-types'
import type { AppToolDefinition, AppToolExecutionContext } from '../../../shared/plugin-types'
import {
  canReadMemory,
  canWriteOrCaptureMemory,
  normalizeProjectPath,
  resolveProjectKey,
  sanitizeMemoryText,
  sanitizeStringArray,
  type MemoryAccessMeta
} from './guard'
import type { HybridRetriever } from './retriever'
import type { SqliteMemoryStore } from './sqlite-store'

export interface MemoryToolsDeps {
  getStore: () => SqliteMemoryStore | null
  getRetriever: () => HybridRetriever | null
  getConfig: () => PiMemoryConfig
  resolveSessionMeta: (sessionId: string, cwd: string) => MemoryAccessMeta
  emitMemoryUpdated: (projectKey: string, sessionId?: string) => void
}

function formatDate(ts: number): string {
  const d = new Date(ts)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${mm}-${dd}`
}

function normalizeObservationType(val: unknown): ObservationType {
  const clean = String(val ?? '').trim().toLowerCase() as ObservationType
  return (OBSERVATION_TYPES as readonly string[]).includes(clean) ? clean : 'discovery'
}

export function createMemoryTools(deps: MemoryToolsDeps): AppToolDefinition[] {
  const resolveContext = (ctx: AppToolExecutionContext) => {
    const meta = deps.resolveSessionMeta(ctx.sessionId, ctx.cwd)
    const projectKey = resolveProjectKey(meta.workspaceId, ctx.cwd)
    return { meta, projectKey }
  }

  const memorySearchTool: AppToolDefinition = {
    name: 'memory_search',
    label: '检索工程记忆索引',
    description:
      '【Layer 1 紧凑索引检索】按关键词、类型、作用域或文件名检索当前工作区及全局的长期工程记忆。返回紧凑索引表格（ID、类型、日期、标题、涉及文件、预估 Token），省 Token 且支持中英文混合检索。后续可配合 memory_timeline 或 memory_get_observations 按需展开全文。',
    scope: 'non_bot',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '搜索关键词（支持中文短语、英文标识符、文件名或概念；留空则返回最近重要记忆）'
        },
        type: {
          type: 'string',
          enum: [...OBSERVATION_TYPES],
          description: '按记忆类型过滤'
        },
        scope: {
          type: 'string',
          enum: ['project', 'global', 'all'],
          description: '检索范围：project（当前工作区）、global（跨项目个人偏好）、all（默认，两者兼查）'
        },
        file: {
          type: 'string',
          description: '按涉及文件路径片段过滤（如 session-hub.ts）'
        },
        dateFrom: {
          type: 'string',
          description: '起始日期过滤，ISO 日期字符串（如 2026-12-01）'
        },
        limit: {
          type: 'integer',
          description: '返回条数上限（默认 10，最大 20）'
        }
      }
    },
    async execute(args, ctx) {
      const { meta, projectKey } = resolveContext(ctx)
      if (!canReadMemory(meta)) {
        return {
          content: '当前会话源与 PI-Memory 已启用硬隔离，禁止访问工程记忆库。',
          isError: true
        }
      }
      const retriever = deps.getRetriever()
      if (!retriever) {
        return { content: 'PI-Memory 存储尚未初始化。', isError: true }
      }

      const query = typeof args.query === 'string' ? args.query.trim() : ''
      const type =
        typeof args.type === 'string' &&
        (OBSERVATION_TYPES as readonly string[]).includes(args.type)
          ? (args.type as ObservationType)
          : undefined
      const scope =
        args.scope === 'project' || args.scope === 'global' || args.scope === 'all'
          ? args.scope
          : 'all'
      const file = typeof args.file === 'string' ? args.file.trim() : undefined
      let dateFrom: number | undefined
      if (typeof args.dateFrom === 'string' && args.dateFrom.trim()) {
        const parsed = Date.parse(args.dateFrom.trim())
        if (!Number.isNaN(parsed)) dateFrom = parsed
      }
      const limit = Math.max(1, Math.min(Number(args.limit) || 10, 20))

      const res = retriever.search({
        projectKey,
        query,
        type,
        scope,
        file,
        dateFrom,
        limit
      })

      const details: PiMemoryToolDetails = {
        tool: 'memory_search',
        count: res.items.length,
        query,
        items: res.items.map((it) => ({
          id: it.id,
          type: it.type,
          scope: it.scope,
          title: it.title,
          pinned: it.pinned,
          createdAt: it.createdAt
        }))
      }

      if (res.items.length === 0) {
        return {
          content: query
            ? `未在当前工作区或全局记忆中找到与「${query}」匹配的条目。`
            : '当前工作区与全局记忆库暂无记录。',
          details
        }
      }

      const lines = [
        `检索到 ${res.items.length} 条记忆（共命中 ${res.total} 条）：`,
        '',
        '| ID | 类型 | 范围 | 日期 | 标题 | 涉及文件 | 约Token |',
        '| --- | --- | --- | --- | --- | --- | --- |'
      ]
      for (const it of res.items) {
        const pinMark = it.pinned ? '📌 ' : ''
        const files =
          it.filesModified.length > 0
            ? it.filesModified
                .slice(0, 2)
                .map((f) => f.replace(/\\/g, '/').split('/').pop() || f)
                .join(', ')
            : '-'
        lines.push(
          `| #${it.id} | ${it.type} | ${it.scope} | ${formatDate(it.updatedAt)} | ${pinMark}${it.title.replace(/\|/g, '/')} | ${files.replace(/\|/g, '/')} | ~${it.tokenEstimate} |`
        )
      }
      lines.push(
        '',
        '提示：使用 `memory_timeline(anchorId)` 查看某条记忆前后脉络，或使用 `memory_get_observations(ids)` 拉取完整事实与背景。'
      )

      return {
        content: lines.join('\n'),
        details
      }
    }
  }

  const memoryTimelineTool: AppToolDefinition = {
    name: 'memory_timeline',
    label: '查看记忆时间线脉络',
    description:
      '【Layer 2 脉络层】围绕指定记忆条目 anchorId，按时间顺序展示同一工作区前后关联的记忆索引及所属会话接续摘要。',
    scope: 'non_bot',
    parameters: {
      type: 'object',
      properties: {
        anchorId: {
          type: 'integer',
          description: '锚点记忆 ID（来自 memory_search 或启动索引）'
        },
        depthBefore: {
          type: 'integer',
          description: '向前追溯条数（默认 3，最大 10）'
        },
        depthAfter: {
          type: 'integer',
          description: '向后延伸条数（默认 3，最大 10）'
        }
      },
      required: ['anchorId']
    },
    async execute(args, ctx) {
      const { meta, projectKey } = resolveContext(ctx)
      if (!canReadMemory(meta)) {
        return {
          content: '当前会话源与 PI-Memory 已启用硬隔离，禁止访问工程记忆库。',
          isError: true
        }
      }
      const retriever = deps.getRetriever()
      if (!retriever) {
        return { content: 'PI-Memory 存储尚未初始化。', isError: true }
      }

      const anchorId = Math.round(Number(args.anchorId))
      if (!Number.isInteger(anchorId) || anchorId <= 0) {
        return { content: '参数 anchorId 必须是正整数。', isError: true }
      }
      const depthBefore = Math.max(0, Math.min(Number(args.depthBefore ?? 3), 10))
      const depthAfter = Math.max(0, Math.min(Number(args.depthAfter ?? 3), 10))

      const tl = retriever.timeline(anchorId, projectKey, depthBefore, depthAfter)
      if (!tl) {
        return {
          content: `未找到记忆 #${anchorId}（或不属于当前工作区）。`,
          isError: true
        }
      }

      const orderedItems = [
        ...tl.before.map((o) => ({ ...o, isAnchor: false })),
        {
          id: tl.anchor.id,
          type: tl.anchor.type,
          scope: tl.anchor.scope,
          title: tl.anchor.title,
          pinned: tl.anchor.pinned,
          createdAt: tl.anchor.createdAt,
          updatedAt: tl.anchor.updatedAt,
          isAnchor: true
        },
        ...tl.after.map((o) => ({ ...o, isAnchor: false }))
      ]

      const lines: string[] = [
        `记忆 #${anchorId} 前后时间线（前 ${tl.before.length} 条 / 后 ${tl.after.length} 条）：`,
        ''
      ]
      for (const item of orderedItems) {
        const marker = item.isAnchor ? '👉 **[当前锚点]** ' : '- '
        lines.push(
          `${marker}[#${item.id}] (${formatDate(item.createdAt)} · ${item.type}) ${item.title}`
        )
      }

      if (tl.sessionSummary) {
        const s = tl.sessionSummary
        lines.push(
          '',
          `### 关联会话摘要：${s.sessionTitle || s.sessionId}`,
          s.request ? `- **目标**：${s.request}` : '',
          s.completed ? `- **已完成**：${s.completed}` : '',
          s.nextSteps ? `- **下一步**：${s.nextSteps}` : ''
        )
      }

      const details: PiMemoryToolDetails = {
        tool: 'memory_timeline',
        anchorId,
        count: orderedItems.length,
        items: orderedItems.map((it) => ({
          id: it.id,
          type: it.type,
          scope: it.scope,
          title: it.title,
          pinned: it.pinned,
          createdAt: it.createdAt
        }))
      }

      return {
        content: lines.filter((l) => l !== undefined).join('\n'),
        details
      }
    }
  }

  const memoryGetObservationsTool: AppToolDefinition = {
    name: 'memory_get_observations',
    label: '读取工程记忆全文',
    description:
      '【Layer 3 详情层】按 ID 列表精确获取完整记忆内容（含原子事实 facts、详细背景 narrative、读写文件清单与关键词）。单次最多 10 条。',
    scope: 'non_bot',
    parameters: {
      type: 'object',
      properties: {
        ids: {
          type: 'array',
          description: '需要展开全文的记忆 ID 数组（单次上限 10 条）',
          items: { type: 'integer' }
        }
      },
      required: ['ids']
    },
    async execute(args, ctx) {
      const { meta, projectKey } = resolveContext(ctx)
      if (!canReadMemory(meta)) {
        return {
          content: '当前会话源与 PI-Memory 已启用硬隔离，禁止访问工程记忆库。',
          isError: true
        }
      }
      const retriever = deps.getRetriever()
      if (!retriever) {
        return { content: 'PI-Memory 存储尚未初始化。', isError: true }
      }

      const rawIds = Array.isArray(args.ids) ? args.ids : []
      const ids = rawIds
        .map((x) => Math.round(Number(x)))
        .filter((n) => Number.isInteger(n) && n > 0)
        .slice(0, 10)

      if (ids.length === 0) {
        return { content: '请提供至少一个有效的记忆 ID。', isError: true }
      }

      const records = retriever.getObservations(ids, projectKey)
      const details: PiMemoryToolDetails = {
        tool: 'memory_get_observations',
        count: records.length,
        items: records.map((r) => ({
          id: r.id,
          type: r.type,
          scope: r.scope,
          title: r.title,
          pinned: r.pinned,
          createdAt: r.createdAt
        }))
      }

      if (records.length === 0) {
        return {
          content: `未找到可访问的记忆条目（IDs: ${ids.join(', ')}）。`,
          details
        }
      }

      const sections = records.map((obs) => {
        const block: string[] = [
          `### ${obs.pinned ? '📌 ' : ''}[#${obs.id}] [${obs.type}] ${obs.title}`
        ]
        if (obs.subtitle) block.push(`> ${obs.subtitle}`)
        block.push(
          `- **范围**：${obs.scope} | **重要度**：${obs.importance}/5 | **更新时间**：${new Date(obs.updatedAt).toLocaleString('zh-CN')}`
        )
        if (obs.facts.length > 0) {
          block.push('**核心事实**：', ...obs.facts.map((f) => `- ${f}`))
        }
        if (obs.narrative) {
          block.push(`**背景与说明**：\n${obs.narrative}`)
        }
        if (obs.filesModified.length > 0) {
          block.push(`- **修改文件**：\`${obs.filesModified.join('`, `')}\``)
        }
        if (obs.filesRead.length > 0) {
          block.push(`- **参考文件**：\`${obs.filesRead.join('`, `')}\``)
        }
        if (obs.concepts.length > 0) {
          block.push(`- **关键词**：${obs.concepts.join('、')}`)
        }
        return block.join('\n')
      })

      return {
        content: sections.join('\n\n---\n\n'),
        details
      }
    }
  }

  const memorySaveTool: AppToolDefinition = {
    name: 'memory_save',
    label: '保存工程记忆',
    description:
      '【显式写入/置顶记忆】当用户明确说“记住 XXX”、确立重要架构/规范结论、或需要跨会话保留个人偏好时调用。立即同步落盘到 PI-Memory SQLite 并可在右侧记忆面板实时查看。子会话与临时会话禁止写入。',
    scope: 'main_only_non_bot',
    parameters: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: '简洁标题（≤ 60 字），一眼看懂核心结论'
        },
        content: {
          type: 'string',
          description: '详细说明、事实或背景内容'
        },
        type: {
          type: 'string',
          enum: [...OBSERVATION_TYPES],
          description:
            '记忆类型：decision（架构决策）、bugfix（缺陷修复）、feature（功能实现）、refactor（重构）、discovery（调研踩坑）、convention（项目规范）、preference（个人偏好）'
        },
        scope: {
          type: 'string',
          enum: ['project', 'global'],
          description: '归属范围：project（当前工作区，默认）或 global（跨项目个人偏好）'
        },
        pinned: {
          type: 'boolean',
          description: '是否置顶（置顶记忆会在每次新会话启动时优先注入系统提示词，用户显式要求记住时建议 true）'
        },
        facts: {
          type: 'array',
          description: '可选：2~5 条原子化事实要点',
          items: { type: 'string' }
        },
        files: {
          type: 'array',
          description: '可选：关联文件路径列表',
          items: { type: 'string' }
        },
        importance: {
          type: 'integer',
          description: '重要度 1~5（默认 4）'
        }
      },
      required: ['title', 'content']
    },
    async execute(args, ctx) {
      const config = deps.getConfig()
      const { meta, projectKey } = resolveContext(ctx)
      if (!canWriteOrCaptureMemory(meta, config.includeFeishu)) {
        return {
          content:
            '当前会话处于只读或隔离模式（如子代理、侧边临时询问或 pi-bot 会话），禁止写入 PI-Memory。',
          isError: true
        }
      }
      const store = deps.getStore()
      if (!store) {
        return { content: 'PI-Memory 存储尚未初始化。', isError: true }
      }

      const redact = config.redactSecrets
      const title = sanitizeMemoryText(String(args.title ?? ''), redact).slice(0, 80)
      const content = sanitizeMemoryText(String(args.content ?? ''), redact)
      if (!title || title === '[PRIVATE_OMITTED]') {
        return { content: '标题为空或被隐私标签屏蔽，未保存记忆。', isError: true }
      }

      const obsType = normalizeObservationType(args.type ?? 'convention')
      const scope: MemoryScope =
        args.scope === 'global' || (args.scope === undefined && obsType === 'preference')
          ? 'global'
          : 'project'

      const facts = sanitizeStringArray(
        Array.isArray(args.facts) ? (args.facts as string[]) : undefined,
        redact
      )
      const filesModified = sanitizeStringArray(
        Array.isArray(args.files) ? (args.files as string[]) : undefined,
        false
      )
      const pinned = Boolean(args.pinned)
      const importanceRaw = Number(args.importance ?? (pinned ? 5 : 4))
      const importance = (
        importanceRaw <= 1
          ? 1
          : importanceRaw === 2
            ? 2
            : importanceRaw === 3
              ? 3
              : importanceRaw === 4
                ? 4
                : 5
      ) as 1 | 2 | 3 | 4 | 5

      const subtitle =
        facts[0] ||
        content
          .replace(/\s+/g, ' ')
          .slice(0, 96)

      const record = store.insertObservation(
        {
          projectKey,
          projectPath: normalizeProjectPath(ctx.cwd) || undefined,
          sessionId: ctx.sessionId,
          source: meta.source === 'feishu' ? 'feishu' : 'desktop',
          scope,
          type: obsType,
          title,
          subtitle,
          facts: facts.length > 0 ? facts : content ? [content.slice(0, 160)] : [],
          narrative: content,
          concepts: [],
          filesRead: [],
          filesModified,
          importance,
          pinned
        },
        config.maxObservationsPerProject
      )

      deps.emitMemoryUpdated(projectKey, ctx.sessionId)

      const details: PiMemoryToolDetails = {
        tool: 'memory_save',
        savedId: record.id,
        savedTitle: record.title,
        savedScope: record.scope,
        savedPinned: record.pinned,
        items: [
          {
            id: record.id,
            type: record.type,
            scope: record.scope,
            title: record.title,
            pinned: record.pinned,
            createdAt: record.createdAt
          }
        ]
      }

      return {
        content: `已保存${record.pinned ? '置顶' : ''}记忆 #${record.id}（${record.scope === 'global' ? '全局偏好' : '当前工作区'} · ${record.type}）：${record.title}`,
        details
      }
    }
  }

  return [
    memorySearchTool,
    memoryTimelineTool,
    memoryGetObservationsTool,
    memorySaveTool
  ]
}
