import type { PiDynamicSlashCommand, SessionStatsSnapshot } from '@shared/protocol'
import type {
  ModelInfo,
  SessionDetail,
  SystemNoticeMessage,
  ThinkingLevel
} from '@/types/models'
import type { SlashCommandDefinition } from '@/types/plugin'
import { useAppStore, type SettingsTabId } from '@/stores/app-store'
import { getDesktopAPI } from '@/services/desktop-client'
import {
  compactSession,
  followUpSession,
  sendPrompt,
  steerSession
} from '@/services/session-runtime'
import { formatTokens, resolveTheme } from '@/utils/format'

export interface ArgumentCompletionItem {
  value: string
  label: string
  description?: string
}

export const THINKING_LEVEL_OPTIONS: Array<{
  level: ThinkingLevel
  label: string
  zhLabel: string
  shortZh: string
  description: string
}> = [
  { level: 'off', label: 'Off', zhLabel: '关闭', shortZh: '关', description: '关闭思考 · 最快响应' },
  { level: 'minimal', label: 'Minimal', zhLabel: '极简', shortZh: '极简', description: '极简思考' },
  { level: 'low', label: 'Low', zhLabel: '低', shortZh: '低', description: '轻度推理' },
  { level: 'medium', label: 'Medium', zhLabel: '中', shortZh: '中', description: '平衡推理' },
  { level: 'high', label: 'High', zhLabel: '高', shortZh: '高', description: '深度推理' },
  { level: 'xhigh', label: 'X-High', zhLabel: '超高', shortZh: '超高', description: '超高强度推理' },
  { level: 'max', label: 'Max', zhLabel: '最大', shortZh: '最大', description: '最大推理预算' }
]

export function getThinkingShortZh(level: ThinkingLevel): string {
  return THINKING_LEVEL_OPTIONS.find((o) => o.level === level)?.shortZh ?? level
}

export const SETTINGS_TAB_OPTIONS: Array<{
  tab: SettingsTabId
  label: string
  description: string
}> = [
  { tab: 'general', label: 'general', description: '通用设置（主题、字号、发送快捷键）' },
  { tab: 'models', label: 'models', description: '模型供应商与模型配置' },
  { tab: 'plugins', label: 'plugins', description: '插件管理' },
  { tab: 'instructions', label: 'instructions', description: '全局指令（AGENTS.md）' },
  { tab: 'archived', label: 'archived', description: '已归档会话' },
  { tab: 'about', label: 'about', description: '关于与运行环境信息' }
]

async function copyTextToClipboard(text: string): Promise<void> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    await navigator.clipboard.writeText(text)
    return
  }
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  document.body.appendChild(textarea)
  textarea.select()
  document.execCommand('copy')
  document.body.removeChild(textarea)
}

function appendSystemCard(
  sessionId: string,
  title: string,
  markdownContent: string,
  kind: SystemNoticeMessage['kind'] = 'info'
) {
  const notice: SystemNoticeMessage = {
    id: `msg-sys-cmd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    role: 'system',
    kind,
    title,
    markdown: true,
    content: markdownContent,
    createdAt: Date.now()
  }
  useAppStore.getState().appendMessage(sessionId, notice)
}

function formatSessionStatsMarkdown(
  stats: SessionStatsSnapshot,
  sessionTitle: string
): string {
  const ctxPct = Math.min(
    100,
    Math.round((stats.contextUsed / Math.max(1, stats.contextWindow)) * 100)
  )
  const promptTokens =
    stats.tokens.input + stats.tokens.cacheRead + stats.tokens.cacheWrite
  const cacheHitRate =
    promptTokens > 0 && stats.tokens.cacheRead > 0
      ? ` (${((stats.tokens.cacheRead / promptTokens) * 100).toFixed(1)}% 命中)`
      : ''

  const lines: string[] = [
    `**会话名称**：${stats.sessionName || sessionTitle}`,
    `**会话 ID**：\`${stats.sessionId}\``,
    `**工作目录**：\`${stats.cwd}\``,
    `**存储文件**：${stats.sessionFile ? `\`${stats.sessionFile}\`` : '内存会话（尚未写入）'}`,
    `**当前模型**：${stats.model ? `\`${stats.model.provider}/${stats.model.id}\`` : '未选择'} · 思考深度 \`${stats.thinkingLevel}\``,
    '',
    '| 统计项 | 数值 |',
    '| --- | --- |',
    `| 消息数 | 共 ${stats.totalMessages} 条（用户 ${stats.userMessages} · 助手 ${stats.assistantMessages}） |`,
    `| 工具调用 | ${stats.toolCalls} 次调用 · ${stats.toolResults} 条结果 |`,
    `| 上下文占用 | ${formatTokens(stats.contextUsed)} / ${formatTokens(stats.contextWindow)} (**${ctxPct}%**) |`,
    `| 输入 Token | ${promptTokens.toLocaleString()}${stats.tokens.cacheRead > 0 ? `（缓存读取 ${stats.tokens.cacheRead.toLocaleString()}${cacheHitRate}）` : ''} |`,
    `| 输出 Token | ${stats.tokens.output.toLocaleString()} |`,
    `| 总计 Token | ${stats.tokens.total.toLocaleString()} |`
  ]

  if (stats.costUsd > 0) {
    lines.push(`| 估算费用 | \$${stats.costUsd.toFixed(4)} |`)
  }

  return lines.join('\n')
}

function buildFallbackStats(session: SessionDetail): SessionStatsSnapshot {
  let userMessages = 0
  let assistantMessages = 0
  let toolCalls = 0
  let toolResults = 0
  for (const m of session.messages) {
    if (m.role === 'user') userMessages++
    else if (m.role === 'assistant') {
      assistantMessages++
      for (const b of m.blocks) {
        if (b.type === 'tool_call') {
          toolCalls++
          if (b.status !== 'running') toolResults++
        }
      }
    }
  }
  const input = session.usage.inputTokens ?? 0
  const output = session.usage.outputTokens ?? 0
  const cacheRead = session.usage.cacheReadTokens ?? 0
  const cacheWrite = session.usage.cacheWriteTokens ?? 0
  return {
    sessionId: session.id,
    sessionName: session.title,
    cwd: session.cwd,
    model: session.model,
    thinkingLevel: session.thinkingLevel,
    userMessages,
    assistantMessages,
    toolCalls,
    toolResults,
    totalMessages: userMessages + assistantMessages,
    tokens: {
      input,
      output,
      cacheRead,
      cacheWrite,
      total: input + output + cacheRead + cacheWrite
    },
    costUsd: session.usage.costUsd ?? 0,
    contextUsed: session.usage.contextUsed,
    contextWindow: session.usage.contextWindow
  }
}

function extractLastAssistantText(session: SessionDetail): string {
  for (let i = session.messages.length - 1; i >= 0; i--) {
    const m = session.messages[i]
    if (m.role !== 'assistant') continue
    const text = m.blocks
      .filter((b) => b.type === 'text')
      .map((b) => b.content)
      .join('\n\n')
      .trim()
    if (text) return text
  }
  return ''
}

function matchModelByQuery(models: ModelInfo[], query: string): ModelInfo[] {
  const q = query.trim().toLowerCase()
  if (!q) return models
  const exact = models.filter(
    (m) =>
      `${m.provider}/${m.id}`.toLowerCase() === q ||
      `${m.providerId ?? m.provider}/${m.id}`.toLowerCase() === q ||
      m.id.toLowerCase() === q ||
      m.name.toLowerCase() === q
  )
  if (exact.length > 0) return exact
  return models.filter(
    (m) =>
      `${m.provider}/${m.id}`.toLowerCase().includes(q) ||
      `${m.providerId ?? m.provider}/${m.id}`.toLowerCase().includes(q) ||
      m.id.toLowerCase().includes(q) ||
      m.name.toLowerCase().includes(q)
  )
}

function parseQuotedPathArg(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const first = trimmed[0]
  if ((first === '"' || first === "'") && trimmed.endsWith(first) && trimmed.length > 1) {
    return trimmed.slice(1, -1).trim() || undefined
  }
  return trimmed
}

export function getBuiltinArgumentCompletions(
  commandName: string,
  argPrefix: string,
  models: ModelInfo[]
): ArgumentCompletionItem[] | null {
  const cmd = commandName.toLowerCase()
  const q = argPrefix.trim().toLowerCase()

  if (cmd === 'model') {
    const matched = models.filter(
      (m) =>
        !q ||
        `${m.provider}/${m.id}`.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        m.name.toLowerCase().includes(q)
    )
    return matched.slice(0, 20).map((m) => ({
      value: `${m.provider}/${m.id}`,
      label: m.name || m.id,
      description: `${m.provider} · ${m.id}${m.reasoning ? ' · 推理' : ''}`
    }))
  }

  if (cmd === 'thinking') {
    return THINKING_LEVEL_OPTIONS.filter(
      (o) => !q || o.level.includes(q) || o.description.toLowerCase().includes(q)
    ).map((o) => ({
      value: o.level,
      label: o.level,
      description: o.description
    }))
  }

  if (cmd === 'settings') {
    return SETTINGS_TAB_OPTIONS.filter(
      (o) => !q || o.tab.includes(q) || o.description.toLowerCase().includes(q)
    ).map((o) => ({
      value: o.tab,
      label: o.label,
      description: o.description
    }))
  }

  return null
}

export function createBuiltinSlashCommands(): SlashCommandDefinition[] {
  return [
    {
      name: 'new',
      description: '开启一个全新的会话',
      usage: '/new',
      source: 'builtin',
      run: async () => {
        const state = useAppStore.getState()
        const cur = state.sessions[state.activeSessionId]
        const created = await state.createSession(cur?.workspaceId || null)
        if (created) {
          state.pushToast('已创建新会话', 'success')
        }
      }
    },
    {
      name: 'clear',
      description: '清空当前会话的历史消息并重置上下文统计',
      usage: '/clear',
      source: 'builtin',
      run: () => {
        const state = useAppStore.getState()
        if (!state.activeSessionId) return
        state.clearSessionMessages(state.activeSessionId)
        state.pushToast('已清空当前会话', 'info')
      }
    },
    {
      name: 'compact',
      description: '手动压缩会话上下文以释放 Token（可附带摘要侧重点说明）',
      usage: '/compact [说明]',
      argumentHint: '[instructions]',
      source: 'builtin',
      run: async (args) => {
        const state = useAppStore.getState()
        if (!state.activeSessionId) return
        await compactSession(state.activeSessionId, args.trim() || undefined)
      }
    },
    {
      name: 'model',
      description: '切换当前会话的模型（支持快捷键 Alt+M 或直接传参匹配）',
      usage: '/model [provider/model]',
      argumentHint: '<provider/model>',
      source: 'builtin',
      run: (args) => {
        const state = useAppStore.getState()
        const sessionId = state.activeSessionId
        if (!sessionId) return
        if (state.models.length === 0) {
          state.pushToast('尚未配置模型，正在打开模型供应商设置', 'warning')
          state.setSettingsOpen(true, 'models')
          return
        }

        const query = args.trim()
        if (query) {
          const matches = matchModelByQuery(state.models, query)
          if (matches.length === 1) {
            const target = matches[0]
            state.setSessionModel(sessionId, target)
            state.pushToast(
              `已切换模型为 ${target.provider} / ${target.name || target.id}`,
              'success'
            )
            return
          }
          if (matches.length === 0) {
            state.pushToast(`未找到匹配「${query}」的模型`, 'warning')
            return
          }
          state.openInlinePicker('model', query)
          return
        }

        state.openInlinePicker('model')
      }
    },
    {
      name: 'thinking',
      description: '设置当前会话的思考强度（支持快捷键 Alt+T 或传参指定档位）',
      usage: '/thinking [level]',
      argumentHint: '<level>',
      source: 'builtin',
      run: (args) => {
        const state = useAppStore.getState()
        const sessionId = state.activeSessionId
        const session = state.sessions[sessionId]
        if (!sessionId || !session) return

        const normalized = args.trim().toLowerCase()
        if (normalized) {
          const found = THINKING_LEVEL_OPTIONS.find(
            (o) =>
              o.level === normalized ||
              o.zhLabel === normalized ||
              o.shortZh === normalized
          )
          if (!found) {
            state.pushToast(
              `无效的思考强度「${args.trim()}」，可选：${THINKING_LEVEL_OPTIONS.map((o) => o.level).join(', ')}`,
              'warning'
            )
            return
          }
          state.setSessionThinking(sessionId, found.level)
          state.pushToast(`思考强度已设为 ${found.zhLabel} (${found.level})`, 'success')
          return
        }

        state.openInlinePicker('thinking')
      }
    },
    {
      name: 'name',
      description: '设置当前会话的显示名称',
      usage: '/name [新标题]',
      argumentHint: '<title>',
      source: 'builtin',
      run: async (args) => {
        const state = useAppStore.getState()
        const sessionId = state.activeSessionId
        const session = state.sessions[sessionId]
        if (!sessionId || !session) return

        const direct = args.trim()
        if (direct) {
          state.renameSession(sessionId, direct, true)
          state.pushToast(`会话已重命名为「${direct}」`, 'success')
          return
        }

        const res = await state.requestExtensionUI(
          sessionId,
          {
            kind: 'input',
            title: '重命名当前会话',
            placeholder: '输入新的会话标题...',
            defaultValue: session.title
          },
          'slash:name'
        )
        if (!res.cancelled && typeof res.value === 'string' && res.value.trim()) {
          const nextTitle = res.value.trim()
          state.renameSession(sessionId, nextTitle, true)
          state.pushToast(`会话已重命名为「${nextTitle}」`, 'success')
        }
      }
    },
    {
      name: 'copy',
      description: '复制最后一条助手回复内容到剪贴板',
      usage: '/copy',
      source: 'builtin',
      run: async () => {
        const state = useAppStore.getState()
        const session = state.sessions[state.activeSessionId]
        if (!session) return
        const lastText = extractLastAssistantText(session)
        if (!lastText) {
          state.pushToast('当前会话还没有可复制的助手回复', 'warning')
          return
        }
        try {
          await copyTextToClipboard(lastText)
          state.pushToast(`已复制最后一条助手回复（${lastText.length} 字符）`, 'success')
        } catch (err) {
          state.pushToast(
            `复制失败：${err instanceof Error ? err.message : String(err)}`,
            'error'
          )
        }
      }
    },
    {
      name: 'session',
      description: '查看当前会话信息、消息数量、Token 与费用统计',
      usage: '/session',
      source: 'builtin',
      run: async () => {
        const state = useAppStore.getState()
        const session = state.sessions[state.activeSessionId]
        if (!session) return
        const api = getDesktopAPI()
        try {
          const stats = api
            ? await api.session.getStats(session.id)
            : buildFallbackStats(session)
          appendSystemCard(
            session.id,
            '会话统计 · /session',
            formatSessionStatsMarkdown(stats, session.title),
            'info'
          )
        } catch (err) {
          state.pushToast(
            `获取会话信息失败：${err instanceof Error ? err.message : String(err)}`,
            'error'
          )
        }
      }
    },
    {
      name: 'fork',
      description: '从某条历史用户消息分叉出全新会话并回填原消息',
      usage: '/fork',
      source: 'builtin',
      run: async () => {
        const state = useAppStore.getState()
        const sessionId = state.activeSessionId
        if (!sessionId) return
        const api = getDesktopAPI()
        if (!api) {
          state.pushToast('/fork 需要在桌面客户端（Electron）环境中使用', 'info')
          return
        }
        try {
          const candidates = await api.session.getForkMessages(sessionId)
          if (candidates.length === 0) {
            state.pushToast('当前会话还没有可供分叉的用户消息', 'info')
            return
          }
          const reversed = [...candidates].reverse()
          const res = await state.requestExtensionUI(
            sessionId,
            {
              kind: 'select',
              title: '选择分叉起点（/fork）',
              message:
                '将创建一个保留该消息之前完整上下文的新会话，并把选中的用户输入放回输入框以便修改重发。',
              options: reversed.map((c, idx) => ({
                value: c.entryId,
                label: `#${candidates.length - idx} · ${c.text.replace(/\s+/g, ' ').slice(0, 72)}${c.text.length > 72 ? '…' : ''}`,
                description: c.text.length > 72 ? c.text.slice(0, 140) : undefined
              })),
              defaultValue: reversed[0].entryId
            },
            'slash:fork'
          )
          if (res.cancelled || typeof res.value !== 'string') return

          const forked = await api.session.fork(sessionId, res.value)
          state.upsertAndSelectSession(forked.session, true)
          if (forked.selectedText) {
            state.setComposerDraft(forked.selectedText)
          }
          state.pushToast(`已分叉到新会话「${forked.session.title}」`, 'success')
        } catch (err) {
          state.pushToast(
            `分叉会话失败：${err instanceof Error ? err.message : String(err)}`,
            'error'
          )
        }
      }
    },
    {
      name: 'clone',
      description: '在当前位置完整克隆一份新会话副本',
      usage: '/clone',
      source: 'builtin',
      run: async () => {
        const state = useAppStore.getState()
        const sessionId = state.activeSessionId
        if (!sessionId) return
        const api = getDesktopAPI()
        if (!api) {
          state.pushToast('/clone 需要在桌面客户端（Electron）环境中使用', 'info')
          return
        }
        try {
          const cloned = await api.session.clone(sessionId)
          state.upsertAndSelectSession(cloned, true)
          state.pushToast(`已克隆到新会话「${cloned.title}」`, 'success')
        } catch (err) {
          state.pushToast(
            `克隆会话失败：${err instanceof Error ? err.message : String(err)}`,
            'error'
          )
        }
      }
    },
    {
      name: 'tree',
      description: '打开会话分支树，自由切换或回顾不同对话分支',
      usage: '/tree',
      source: 'builtin',
      run: () => {
        useAppStore.getState().setSessionTreeModalOpen(true)
      }
    },
    {
      name: 'export',
      description: '导出当前会话（默认 HTML 交互报告，也可指定 .jsonl 路径）',
      usage: '/export [路径]',
      argumentHint: '[path.html|.jsonl]',
      source: 'builtin',
      run: async (args) => {
        const state = useAppStore.getState()
        const session = state.sessions[state.activeSessionId]
        if (!session) return
        const api = getDesktopAPI()
        if (!api) {
          state.pushToast('/export 需要在桌面客户端（Electron）环境中使用', 'info')
          return
        }
        try {
          let targetPath = parseQuotedPathArg(args)
          if (!targetPath) {
            const safeName = (session.title || 'pi-session')
              .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
              .slice(0, 40)
            const picked = await api.session.pickExportPath(`${safeName}.html`)
            if (!picked) return
            targetPath = picked
          }
          const resolvedTheme = resolveTheme(state.settings.theme)
          const res = await api.session.export(session.id, targetPath, resolvedTheme)
          state.pushToast(
            `已导出 ${res.format.toUpperCase()} 至 ${res.filePath}`,
            'success',
            '导出成功'
          )
          appendSystemCard(
            session.id,
            '会话导出完成 · /export',
            `已成功将当前会话导出为 **${res.format.toUpperCase()}**：\n\n\`${res.filePath}\``,
            'info'
          )
        } catch (err) {
          state.pushToast(
            `导出失败：${err instanceof Error ? err.message : String(err)}`,
            'error'
          )
        }
      }
    },
    {
      name: 'import',
      description: '导入外部 Pi JSONL 会话文件到当前工作区',
      usage: '/import [path.jsonl]',
      argumentHint: '[path.jsonl]',
      source: 'builtin',
      run: async (args) => {
        const state = useAppStore.getState()
        const api = getDesktopAPI()
        if (!api) {
          state.pushToast('/import 需要在桌面客户端（Electron）环境中使用', 'info')
          return
        }
        try {
          let inputPath = parseQuotedPathArg(args)
          if (!inputPath) {
            const picked = await api.session.pickImportPath()
            if (!picked) return
            inputPath = picked
          }
          const curSession = state.sessions[state.activeSessionId]
          const wsId = curSession?.workspaceId || state.activeWorkspaceId || undefined
          const imported = await api.session.import(inputPath, wsId)
          state.upsertAndSelectSession(imported, true)
          state.pushToast(`已导入会话「${imported.title}」`, 'success')
        } catch (err) {
          state.pushToast(
            `导入会话失败：${err instanceof Error ? err.message : String(err)}`,
            'error'
          )
        }
      }
    },
    {
      name: 'resume',
      description: '搜索并快速切换到其他历史会话（含归档会话）',
      usage: '/resume [关键词]',
      argumentHint: '[query]',
      source: 'builtin',
      run: async (args) => {
        const state = useAppStore.getState()
        const sessionId = state.activeSessionId
        const query = args.trim().toLowerCase()
        const allSessions = Object.values(state.sessions)
          .filter((s) => s.id !== sessionId)
          .filter(
            (s) =>
              !query ||
              s.title.toLowerCase().includes(query) ||
              s.cwd.toLowerCase().includes(query)
          )
          .sort((a, b) => b.updatedAt - a.updatedAt)

        if (allSessions.length === 0) {
          state.pushToast(
            query ? `未找到匹配「${args.trim()}」的历史会话` : '暂无其他历史会话可切换',
            'info'
          )
          return
        }

        if (query && allSessions.length === 1) {
          const target = allSessions[0]
          if (target.archived) await state.unarchiveSession(target.id)
          state.selectSession(target.id)
          state.pushToast(`已切换到会话「${target.title}」`, 'success')
          return
        }

        const res = await state.requestExtensionUI(
          sessionId,
          {
            kind: 'select',
            title: '切换 / 恢复历史会话（/resume）',
            options: allSessions.slice(0, 30).map((s) => ({
              value: s.id,
              label: `${s.title}${s.archived ? '（已归档）' : ''}`,
              description: `${s.messageCount} 条消息 · ${s.cwd}`
            })),
            defaultValue: allSessions[0].id
          },
          'slash:resume'
        )
        if (!res.cancelled && typeof res.value === 'string') {
          const target = state.sessions[res.value]
          if (target) {
            if (target.archived) await state.unarchiveSession(target.id)
            state.selectSession(target.id)
            state.pushToast(`已切换到会话「${target.title}」`, 'success')
          }
        }
      }
    },
    {
      name: 'reload',
      description: '重载 Pi 扩展、Skills、Prompt 模板、全局 AGENTS.md 与模型目录',
      usage: '/reload',
      source: 'builtin',
      run: async () => {
        const state = useAppStore.getState()
        const sessionId = state.activeSessionId
        if (!sessionId) return
        const api = getDesktopAPI()
        if (!api) {
          state.pushToast('浏览器预览模式无需重载后端资源', 'info')
          return
        }
        try {
          const res = await api.session.reload(sessionId)
          state.setPiDynamicCommands(sessionId, res.commands)
          await state.refreshModelsFromBackend()
          state.pushToast(res.message, 'success', '资源重载完成')
        } catch (err) {
          state.pushToast(
            `重载失败：${err instanceof Error ? err.message : String(err)}`,
            'error'
          )
        }
      }
    },
    {
      name: 'settings',
      description: '打开 Pi Desktop 设置面板',
      usage: '/settings [tab]',
      argumentHint: '[general|models|plugins|instructions|archived|about]',
      source: 'builtin',
      run: (args) => {
        const state = useAppStore.getState()
        const arg = args.trim().toLowerCase()
        const matched = SETTINGS_TAB_OPTIONS.find((o) => o.tab === arg)
        state.setSettingsOpen(true, matched?.tab ?? 'general')
      }
    },
    {
      name: 'hotkeys',
      description: '查看 Pi Desktop 快捷键与常用斜杠命令速查',
      usage: '/hotkeys',
      source: 'builtin',
      run: () => {
        const state = useAppStore.getState()
        const sessionId = state.activeSessionId
        if (!sessionId) return
        const sendKey =
          state.settings.sendShortcut === 'mod+enter' ? 'Ctrl/Cmd + Enter' : 'Enter'
        const newlineKey =
          state.settings.sendShortcut === 'mod+enter' ? 'Enter' : 'Shift + Enter'
        const defaultStreamMode = state.settings.defaultMessageSendMode ?? 'steer'
        const enterStreamingDesc =
          defaultStreamMode === 'follow_up'
            ? '排队发送（Follow-up，等待当前回复结束后发送）'
            : '引导插话（Steer，直接插话）'
        const modEnterStreamingDesc =
          defaultStreamMode === 'follow_up'
            ? '引导插话（Steer，直接插话）'
            : '排队发送（Follow-up，等待当前回复结束后发送）'

        const md = [
          '### 编辑与发送',
          '| 快捷键 | 功能 |',
          '| --- | --- |',
          `| \`${sendKey}\` | 发送消息 |`,
          `| \`${newlineKey}\` | 换行 |`,
          `| \`Enter\`（运行中） | ${enterStreamingDesc} |`,
          `| \`Ctrl/Cmd + Enter\`（运行中） | ${modEnterStreamingDesc} |`,
          '| `Ctrl/Cmd + V` | 粘贴图片或文件作为附件 |',
          '',
          '### 导航与界面',
          '| 快捷键 | 功能 |',
          '| --- | --- |',
          '| `/` | 唤起斜杠命令与参数补全 |',
          '| `Alt + M` | 快捷打开 / 切换模型选择浮层 |',
          '| `Alt + T` | 快捷打开 / 切换思考强度选择浮层 |',
          '| `↑` / `↓` · `1-9` · `Enter` | 选择、快捷编号选中或执行命令 |',
          '| `Esc` | 关闭命令弹窗 / 关闭对话框 |',
          '| `Ctrl/Cmd + Shift + B` | 展开 / 收起右侧工作台边栏 |',
          '',
          '### 常用斜杠命令',
          '`/new` 新建 · `/clear` 清空 · `/compact` 压缩 · `/model` 切模型 · `/thinking` 调思考 · `/tree` 分支树 · `/fork` 分叉 · `/clone` 克隆 · `/export` 导出 · `/import` 导入 · `/session` 统计 · `/copy` 复制 · `/reload` 重载'
        ].join('\n')

        appendSystemCard(sessionId, '快捷键速查 · /hotkeys', md, 'info')
      }
    },
    {
      name: 'changelog',
      description: '查看当前内置 Pi SDK 更新日志',
      usage: '/changelog',
      source: 'builtin',
      run: async () => {
        const state = useAppStore.getState()
        const sessionId = state.activeSessionId
        if (!sessionId) return
        const api = getDesktopAPI()
        if (!api) {
          appendSystemCard(
            sessionId,
            'Pi SDK 更新日志 · /changelog',
            `当前版本：**v${state.runtimeInfo.piSdkVersion ?? '1.10.0'}**（完整更新日志请在桌面端查看）。`,
            'info'
          )
          return
        }
        try {
          const data = await api.app.getChangelog()
          appendSystemCard(
            sessionId,
            `Pi SDK 更新日志 (v${data.version}) · /changelog`,
            data.markdown,
            'info'
          )
        } catch (err) {
          state.pushToast(
            `读取更新日志失败：${err instanceof Error ? err.message : String(err)}`,
            'error'
          )
        }
      }
    },
    {
      name: 'quit',
      description: '退出 Pi Desktop 客户端',
      usage: '/quit',
      source: 'builtin',
      run: async () => {
        const state = useAppStore.getState()
        const session = state.sessions[state.activeSessionId]
        const api = getDesktopAPI()
        if (!api) {
          state.pushToast('浏览器预览模式不支持直接退出应用', 'info')
          return
        }
        if (session && (session.status === 'streaming' || session.status === 'compacting')) {
          const res = await state.requestExtensionUI(
            session.id,
            {
              kind: 'confirm',
              title: '确认退出 Pi Desktop？',
              message: '当前仍有正在执行的任务，退出将立即中止该任务。',
              confirmLabel: '确认退出',
              cancelLabel: '继续使用',
              destructive: true
            },
            'slash:quit'
          )
          if (res.cancelled || !res.value) return
        }
        await api.app.quit()
      }
    }
  ]
}

export function mapPiDynamicCommands(
  dynamicCmds: PiDynamicSlashCommand[],
  builtinNames: Set<string>
): SlashCommandDefinition[] {
  return dynamicCmds
    .filter((cmd) => !builtinNames.has(cmd.name.toLowerCase()))
    .map((cmd) => ({
      name: cmd.name,
      description: cmd.description,
      argumentHint: cmd.argumentHint,
      usage: cmd.argumentHint ? `/${cmd.name} ${cmd.argumentHint}` : `/${cmd.name}`,
      source: cmd.source,
      run: async (args) => {
        const state = useAppStore.getState()
        const sessionId = state.activeSessionId
        if (!sessionId) return
        const session = state.sessions[sessionId]
        const fullCommand = args.trim() ? `/${cmd.name} ${args.trim()}` : `/${cmd.name}`
        if (
          (cmd.source === 'prompt' || cmd.source === 'skill') &&
          session?.status === 'streaming'
        ) {
          if (state.settings.defaultMessageSendMode === 'follow_up') {
            await followUpSession(sessionId, fullCommand)
          } else {
            await steerSession(sessionId, fullCommand)
          }
        } else {
          await sendPrompt(sessionId, fullCommand)
        }
      }
    }))
}
