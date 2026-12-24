import type { Attachment, SystemNoticeMessage } from '@/types/models'
import { makeUserMessage, useAppStore } from '@/stores/app-store'
import { useChecklistStore } from '@/plugins/_demo-checklist/checklist-store'

interface ActiveRun {
  aborted: boolean
  steerMessages: string[]
  messageId: string
  settled: Promise<void>
  resolveSettled: () => void
}

const activeRuns = new Map<string, ActiveRun>()

function sleep(ms: number, run?: ActiveRun): Promise<void> {
  return new Promise((resolve) => {
    const start = Date.now()
    const tick = () => {
      if (run?.aborted) {
        resolve()
        return
      }
      if (Date.now() - start >= ms) {
        resolve()
        return
      }
      window.setTimeout(tick, Math.min(40, ms - (Date.now() - start)))
    }
    tick()
  })
}

async function streamTextBlock(
  sessionId: string,
  messageId: string,
  blockType: 'thinking' | 'text',
  fullText: string,
  run: ActiveRun,
  chunkSize = 5,
  delayMs = 18
) {
  const store = useAppStore.getState()
  const blockId = `blk-${blockType}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  const startedAt = Date.now()

  store.appendAssistantBlock(sessionId, messageId, {
    type: blockType,
    blockId,
    content: '',
    isStreaming: true
  })

  let cursor = 0
  while (cursor < fullText.length) {
    if (run.aborted) break
    const nextCursor = Math.min(fullText.length, cursor + chunkSize)
    const slice = fullText.slice(0, nextCursor)
    cursor = nextCursor

    useAppStore.getState().updateAssistantBlock(sessionId, messageId, blockId, (b) => {
      if (b.type === blockType) {
        return { ...b, content: slice }
      }
      return b
    })

    await sleep(delayMs, run)
  }

  const durationMs = Date.now() - startedAt
  useAppStore.getState().updateAssistantBlock(sessionId, messageId, blockId, (b) => {
    if (b.type === 'thinking') {
      return { ...b, isStreaming: false, durationMs }
    }
    if (b.type === 'text') {
      return { ...b, isStreaming: false }
    }
    return b
  })
}

async function runToolCall(
  sessionId: string,
  messageId: string,
  opts: {
    toolName: string
    args: Record<string, unknown>
    partialSteps?: string[]
    resultText: string
    isError?: boolean
    durationMs?: number
    meta?: Record<string, unknown>
  },
  run: ActiveRun
) {
  const store = useAppStore.getState()
  const blockId = `blk-tool-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  const toolCallId = `tc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  const startedAt = Date.now()

  store.appendAssistantBlock(sessionId, messageId, {
    type: 'tool_call',
    blockId,
    toolCallId,
    toolName: opts.toolName,
    args: opts.args,
    status: 'running',
    partialOutput: '',
    startedAt,
    meta: opts.meta
  })

  if (opts.partialSteps && opts.partialSteps.length > 0) {
    let acc = ''
    for (const step of opts.partialSteps) {
      if (run.aborted) break
      acc += (acc ? '\n' : '') + step
      useAppStore.getState().updateAssistantBlock(sessionId, messageId, blockId, (b) =>
        b.type === 'tool_call' ? { ...b, partialOutput: acc } : b
      )
      await sleep(320, run)
    }
  } else {
    await sleep(opts.durationMs ?? 720, run)
  }

  const finalStatus = run.aborted
    ? 'aborted'
    : opts.isError
      ? 'error'
      : 'success'

  useAppStore.getState().updateAssistantBlock(sessionId, messageId, blockId, (b) =>
    b.type === 'tool_call'
      ? {
          ...b,
          status: finalStatus,
          resultText: run.aborted ? '已由用户中止执行。' : opts.resultText,
          isError: opts.isError,
          endedAt: Date.now()
        }
      : b
  )
}

function addTokenUsage(sessionId: string, addIn: number, addOut: number) {
  const sess = useAppStore.getState().sessions[sessionId]
  if (!sess) return
  const inputTokens = sess.usage.inputTokens + addIn
  const outputTokens = sess.usage.outputTokens + addOut
  const contextUsed = Math.min(
    sess.usage.contextWindow,
    sess.usage.contextUsed + addIn + addOut
  )
  const costUsd = Number(
    ((sess.usage.costUsd ?? 0) + (addIn * 0.000003 + addOut * 0.000015)).toFixed(4)
  )
  useAppStore.getState().updateSessionUsage(sessionId, {
    inputTokens,
    outputTokens,
    contextUsed,
    costUsd
  })
}

function flushPendingSteers(sessionId: string, run: ActiveRun): string[] {
  if (run.aborted) return []
  const store = useAppStore.getState()
  const queue = store.sessions[sessionId]?.queuedMessages ?? []
  const pendingSteers = queue.filter((item) => item.mode === 'steer')
  if (pendingSteers.length === 0) return []

  const remaining = queue.filter((item) => item.mode !== 'steer')
  store.completeAssistantTurn(sessionId, run.messageId, 'done', 'steer')
  store.setSessionQueuedMessages(sessionId, remaining)

  for (const item of pendingSteers) {
    store.appendMessage(
      sessionId,
      makeUserMessage(item.content, item.attachments, 'steer')
    )
    run.steerMessages.push(item.content)
  }

  const nextMessageId = `msg-a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  run.messageId = nextMessageId
  store.startAssistantTurn(sessionId, nextMessageId)
  return pendingSteers.map((item) => item.content)
}

export async function sendPrompt(
  sessionId: string,
  text: string,
  attachments?: Attachment[],
  deliveryMode: 'normal' | 'steer' | 'follow_up' = 'normal'
) {
  const store = useAppStore.getState()
  const sess = store.sessions[sessionId]
  if (!sess) return

  // If already running, treat as steer or follow_up based on mode
  if (activeRuns.has(sessionId)) {
    const mode = store.settings.defaultMessageSendMode ?? store.streamingDeliveryMode
    if (mode === 'steer') {
      steerSession(sessionId, text, attachments)
    } else {
      followUpSession(sessionId, text, attachments)
    }
    return
  }

  store.appendMessage(sessionId, makeUserMessage(text, attachments, deliveryMode))

  const messageId = `msg-a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  let resolveSettled!: () => void
  const settled = new Promise<void>((resolve) => {
    resolveSettled = resolve
  })
  const run: ActiveRun = {
    aborted: false,
    steerMessages: [],
    messageId,
    settled,
    resolveSettled
  }
  activeRuns.set(sessionId, run)

  store.startAssistantTurn(sessionId, messageId)
  store.setSessionStatus(sessionId, 'streaming', 'Thinking & planning...')

  const lower = text.toLowerCase()
  const thinkingEnabled = sess.thinkingLevel !== 'off'

  try {
    if (
      lower.includes('弹窗') ||
      lower.includes('confirm') ||
      lower.includes('select') ||
      lower.includes('交互')
    ) {
      if (thinkingEnabled) {
        await streamTextBlock(
          sessionId,
          run.messageId,
          'thinking',
          '该任务涉及变更执行策略，需要通过 Pi Extension UI 协议先向用户发起阻塞型选择确认，再根据用户的实际选择继续流式输出。',
          run,
          4,
          20
        )
        flushPendingSteers(sessionId, run)
      }
      if (!run.aborted) {
        const res = await useAppStore.getState().requestExtensionUI(
          sessionId,
          {
            kind: 'select',
            title: '选择前端打包优化策略',
            message: 'Pi 扩展 `build-advisor` 请求你确认接下来的执行方案：',
            defaultValue: 'chunk-split',
            options: [
              {
                value: 'chunk-split',
                label: 'Shiki 按需懒加载 + 手动分包（推荐）',
                description: '首屏体积减少 ~62%，代码块闭合后异步高亮零掉帧'
              },
              {
                value: 'worker-highlight',
                label: 'Web Worker 离线语法高亮',
                description: '彻底释放主线程，适合超长日志与大文件 Diff 渲染'
              },
              {
                value: 'minimal',
                label: '仅保留基础主题，暂不拆包',
                description: '零额外配置，最快完成 MVP 预览构建'
              }
            ]
          },
          'build-advisor'
        )
        flushPendingSteers(sessionId, run)

        if (!run.aborted) {
          useAppStore
            .getState()
            .setSessionStatus(sessionId, 'streaming', 'Applying selected strategy...')
          if (res.cancelled) {
            await streamTextBlock(
              sessionId,
              run.messageId,
              'text',
              '已收到取消指令，未对当前构建策略做任何变更。你可以随时重新发起或切换其他策略。',
              run
            )
          } else {
            const chosen = String(res.value)
            useAppStore
              .getState()
              .pushToast(`已应用策略：${chosen}`, 'success', 'Extension UI 响应成功')
            await streamTextBlock(
              sessionId,
              run.messageId,
              'text',
              `已收到你的选择：**\`${chosen}\`**。\n\n以下为对应的前端实现要点：\n- 通过动态 \`import('shiki')\` 缓存单实例高亮器，避免重复初始化 WASM；\n- 流式阶段先用纯文本等宽渲染，代码块闭合后再异步替换为 Shiki HTML；\n- 配合 \`React.memo\` 隔离历史消息节点，保障长对话 60fps 滚动体验。`,
              run
            )
          }
        }
      }
    } else if (
      lower.includes('重构') ||
      lower.includes('插件') ||
      lower.includes('清单') ||
      lower.includes('checklist')
    ) {
      if (thinkingEnabled) {
        await streamTextBlock(
          sessionId,
          run.messageId,
          'thinking',
          '用户希望验证插件体系与代码重构流程。\n1. 先读取插件注册表 src/plugins/registry.ts。\n2. 演示 edit 工具的代码 Diff 预览。\n3. 调用自定义插件工具 checklist_update 同步新增任务到右侧面板。',
          run,
          5,
          18
        )
        flushPendingSteers(sessionId, run)
      }
      if (!run.aborted) {
        useAppStore.getState().setSessionStatus(sessionId, 'streaming', 'Reading registry.ts...')
        await runToolCall(
          sessionId,
          run.messageId,
          {
            toolName: 'read',
            args: { path: 'src/plugins/registry.ts', offset: 1, limit: 45 },
            resultText: `export function getActiveToolRenderers(enabled: Record<string, boolean>) {\n  return plugins.filter((p) => enabled[p.manifest.id])\n    .reduce((acc, p) => ({ ...acc, ...p.toolRenderers }), {})\n}`,
            meta: { lineCount: 38 }
          },
          run
        )
        flushPendingSteers(sessionId, run)
      }
      if (!run.aborted) {
        useAppStore.getState().setSessionStatus(sessionId, 'streaming', 'Applying edit...')
        await runToolCall(
          sessionId,
          run.messageId,
          {
            toolName: 'edit',
            args: {
              path: 'src/plugins/_demo-checklist/index.tsx',
              oldText: `export const demoChecklistPlugin: RendererPlugin = {\n  manifest,\n  panels: [checklistPanel]\n}`,
              newText: `export const demoChecklistPlugin: RendererPlugin = {\n  manifest,\n  toolRenderers: { checklist_update: ChecklistToolCard },\n  panels: [checklistPanel],\n  slashCommands: [checklistSlashCommand]\n}`
            },
            resultText: 'Updated src/plugins/_demo-checklist/index.tsx (+4 / -2 lines).'
          },
          run
        )
        flushPendingSteers(sessionId, run)
      }
      if (!run.aborted) {
        const newTasks = [
          { title: '验收 RendererPlugin 自定义工具卡片接管路由', done: true, tag: 'Plugin' },
          { title: '验收 /checklist 斜杠命令与右侧插槽双向联动', done: false, tag: 'Plugin' }
        ]
        useChecklistStore.getState().syncFromTool(newTasks)
        await runToolCall(
          sessionId,
          run.messageId,
          {
            toolName: 'checklist_update',
            args: { action: 'sync', items: newTasks },
            resultText: 'Synced 2 plugin tasks.'
          },
          run
        )
        flushPendingSteers(sessionId, run)
      }
      if (!run.aborted) {
        await streamTextBlock(
          sessionId,
          run.messageId,
          'text',
          `已完成插件链路重构与验证：\n\n1. **工具渲染器路由**：命中 \`checklist_update\` 时自动交由 \`_demo-checklist\` 插件自定义卡片渲染；\n2. **Edit Diff 预览**：可点击上方 \`edit\` 工具卡片展开查看增删差异行。`,
          run
        )
      }
    } else if (
      lower.includes('长输出') ||
      lower.includes('abort') ||
      lower.includes('steer') ||
      lower.includes('测试')
    ) {
      if (thinkingEnabled) {
        await streamTextBlock(
          sessionId,
          run.messageId,
          'thinking',
          '正在执行较长周期的诊断与构建流式输出，你可以在任意时刻点击下方「停止」按钮体验 Abort，或在输入框直接发送一条 Steer（立即插话）/ Follow-up（排队追问）消息。',
          run,
          3,
          32
        )
        flushPendingSteers(sessionId, run)
      }
      if (!run.aborted) {
        useAppStore.getState().setSessionStatus(sessionId, 'streaming', 'Running bash diagnostics...')
        await runToolCall(
          sessionId,
          run.messageId,
          {
            toolName: 'bash',
            args: { command: 'pnpm test --reporter=verbose && pnpm build' },
            partialSteps: [
              '$ pnpm test --reporter=verbose',
              '✓ src/stores/app-store.test.ts (8 tests) 42ms',
              '✓ src/components/ToolCard.test.tsx (5 tests) 68ms',
              '✓ src/plugins/registry.test.ts (4 tests) 31ms',
              'Building production bundle with Vite 6...',
              'dist/index.html                   0.62 kB │ gzip: 0.38 kB',
              'dist/assets/index-D9f8a1.js     184.20 kB │ gzip: 59.40 kB',
              '✓ Build completed in 1.92s.'
            ],
            resultText:
              'All 17 tests passed. Production bundle built cleanly in 1.92s.'
          },
          run
        )
        flushPendingSteers(sessionId, run)
      }
      if (!run.aborted && run.steerMessages.length > 0) {
        const steerText = run.steerMessages.join('；')
        await streamTextBlock(
          sessionId,
          run.messageId,
          'text',
          `> **已收到你的运行中插话（Steer）**：「${steerText}」\n\n我已立即调整后续输出方向，优先聚焦于你刚才补充的要求：\n- 保持现有组件状态树最小化，不引入多余重渲染；\n- 所有流式事件均带单调顺序与状态收敛，Abort 后无残留定时器。`,
          run,
          4,
          24
        )
      } else if (!run.aborted) {
        await streamTextBlock(
          sessionId,
          run.messageId,
          'text',
          `长周期诊断流程已完成！\n\n### 交互控制验证要点\n- **Abort 中止**：点击红色停止按钮可立即中断流式输出与运行中工具；\n- **Steer 立即插话**：流式过程中发送消息会实时注入当前轮次并调整回答；\n- **Follow-up 排队**：切换到「排队追问」模式，消息会在本轮结束后自动衔接执行。\n\n\`\`\`ts\n// 流式合批与安全中止示意\nexport function abortActiveTurn(sessionId: string) {\n  const run = activeRuns.get(sessionId)\n  if (run) run.aborted = true\n}\n\`\`\``,
          run,
          4,
          24
        )
      }
    } else {
      // General smart coding assistant response
      if (thinkingEnabled) {
        await streamTextBlock(
          sessionId,
          run.messageId,
          'thinking',
          `分析用户请求：「${text.slice(0, 80)}」\n先检索当前工作区 ${sess.cwd} 的核心模块结构，确认上下文依赖后再给出清晰可执行的实现建议。`,
          run,
          5,
          18
        )
        flushPendingSteers(sessionId, run)
      }
      if (!run.aborted) {
        useAppStore.getState().setSessionStatus(sessionId, 'streaming', 'Inspecting workspace...')
        await runToolCall(
          sessionId,
          run.messageId,
          {
            toolName: 'read',
            args: { path: `${sess.cwd}\\docs\\architecture.md`, offset: 670, limit: 65 },
            resultText:
              '## 4. 前端页面设计与视觉规范\n三栏工作台布局 (Sidebar / ChatView / RightDrawer) + 语义化 CSS 变量双主题 + RendererPlugin 插件插槽。',
            meta: { lineCount: 65 }
          },
          run
        )
        flushPendingSteers(sessionId, run)
      }
      if (!run.aborted) {
        const steerPrefix =
          run.steerMessages.length > 0
            ? `> **已融合你的插话补充**：「${run.steerMessages.join('；')}」\n\n`
            : ''
        const attachNote =
          attachments && attachments.length > 0
            ? `\n\n已识别随附的 **${attachments.length} 个附件**（${attachments.map((a) => `\`${a.name}\``).join('、')}），已纳入当前上下文分析。`
            : ''

        await streamTextBlock(
          sessionId,
          run.messageId,
          'text',
          `${steerPrefix}收到！针对 **「${text.trim().slice(0, 60)}」**，结合当前工作区 \`${sess.cwd}\` 的架构规范，整理建议如下：${attachNote}

### 核心实现思路

1. **契约隔离**：前端所有视图与 Store 只依赖统一领域模型（\`SessionDetail\` / \`AssistantBlock[]\`），不耦合底层 SDK 细节。
2. **有序块流式渲染**：单条助手消息支持 \`thinking → tool_call → text\` 自由穿插，精准还原 Agent 真实思考与工具执行时间线。
3. **双主题与插件扩展**：所有组件和插件面板共享同一套语义化 CSS 变量，确保深浅主题无缝切换。

\`\`\`tsx
// 示例：基于语义 Token 的自适应表面卡片
export function SurfaceCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
      <h4 className="text-sm font-semibold text-[var(--text-primary)]">{title}</h4>
      <div className="mt-2 text-sm text-[var(--text-secondary)]">{children}</div>
    </section>
  )
}
\`\`\`

如果你想继续测试更多交互，可以试试在输入框直接键入 \`/\` 唤起斜杠命令（如 \`/session\`、\`/model\`、\`/thinking\`、\`/tree\`、\`/compact\`、\`/hotkeys\`）！`,
          run,
          6,
          16
        )
      }
    }

    // Handle any steer queued during the final response block
    while (!run.aborted) {
      const lateSteers = flushPendingSteers(sessionId, run)
      if (lateSteers.length === 0) break
      await streamTextBlock(
        sessionId,
        run.messageId,
        'text',
        `> **已收到你的运行中插话（Steer）**：「${lateSteers.join('；')}」\n\n已基于你的最新指令补充处理并紧跟在插话消息下方输出。`,
        run,
        5,
        20
      )
    }

    addTokenUsage(sessionId, 1280 + text.length * 4, run.aborted ? 320 : 960)
  } finally {
    const wasAborted = run.aborted
    activeRuns.delete(sessionId)
    run.resolveSettled()
    useAppStore
      .getState()
      .completeAssistantTurn(sessionId, run.messageId, wasAborted ? 'aborted' : 'done')
    useAppStore
      .getState()
      .setSessionStatus(
        sessionId,
        'idle',
        wasAborted ? '已中止本次生成' : 'Ready'
      )

    // Process queued follow-up / steer if not aborted
    if (!wasAborted) {
      const currentQueue =
        useAppStore.getState().sessions[sessionId]?.queuedMessages ?? []
      if (currentQueue.length > 0) {
        const [nextQueued, ...rest] = currentQueue
        useAppStore.getState().setSessionQueuedMessages(sessionId, rest)
        window.setTimeout(() => {
          void sendPrompt(
            sessionId,
            nextQueued.content,
            nextQueued.attachments,
            nextQueued.mode
          )
        }, 250)
      }
    }
  }
}

export async function editUserMessage(
  sessionId: string,
  messageId: string,
  text: string,
  attachments?: Attachment[]
) {
  const existingRun = activeRuns.get(sessionId)
  if (existingRun) {
    existingRun.aborted = true
    useAppStore.getState().cancelExtensionUI(sessionId, '已中止当前任务以重新发送')
    await existingRun.settled
  }

  useAppStore.getState().truncateSessionMessages(sessionId, messageId)
  await sendPrompt(sessionId, text, attachments)
}

export function steerSession(
  sessionId: string,
  text: string,
  attachments?: Attachment[]
) {
  const run = activeRuns.get(sessionId)
  if (!run) {
    void sendPrompt(sessionId, text, attachments)
    return
  }
  const store = useAppStore.getState()
  const existing = store.sessions[sessionId]?.queuedMessages ?? []
  const existingSteers = existing.filter((item) => item.mode === 'steer')
  const existingFollowUps = existing.filter((item) => item.mode !== 'steer')
  store.setSessionQueuedMessages(sessionId, [
    ...existingSteers,
    {
      id: `msg-u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      mode: 'steer',
      content: text,
      attachments: attachments?.length ? attachments : undefined,
      createdAt: Date.now()
    },
    ...existingFollowUps
  ])
  store.pushToast('已加入插话（Steer），当前步骤结束后立即生效', 'info')
}

export function followUpSession(
  sessionId: string,
  text: string,
  attachments?: Attachment[]
) {
  const run = activeRuns.get(sessionId)
  if (!run) {
    void sendPrompt(sessionId, text, attachments)
    return
  }
  const store = useAppStore.getState()
  const existing = store.sessions[sessionId]?.queuedMessages ?? []
  store.setSessionQueuedMessages(sessionId, [
    ...existing,
    {
      id: `msg-u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      mode: 'follow_up',
      content: text,
      attachments: attachments?.length ? attachments : undefined,
      createdAt: Date.now()
    }
  ])
  store.pushToast('已加入排队，当前轮次结束后自动发送', 'info')
}

export function removeQueuedMessage(sessionId: string, queueId: string): boolean {
  const store = useAppStore.getState()
  const existing = store.sessions[sessionId]?.queuedMessages ?? []
  const next = existing.filter((item) => item.id !== queueId)
  if (next.length === existing.length) return false
  store.setSessionQueuedMessages(sessionId, next)
  return true
}

export function steerQueuedMessage(sessionId: string, queueId: string): boolean {
  const store = useAppStore.getState()
  const existing = store.sessions[sessionId]?.queuedMessages ?? []
  const target = existing.find((item) => item.id === queueId)
  if (!target) return false
  if (target.mode === 'steer') return true
  store.setSessionQueuedMessages(
    sessionId,
    existing.filter((item) => item.id !== queueId)
  )
  steerSession(sessionId, target.content, target.attachments)
  return true
}

export function abortSession(sessionId: string) {
  const run = activeRuns.get(sessionId)
  if (run) {
    run.aborted = true
  }
  useAppStore.getState().setSessionQueuedMessages(sessionId, [])
  useAppStore.getState().cancelExtensionUI(sessionId, '已中止会话并取消挂起弹窗')
  useAppStore.getState().setSessionStatus(sessionId, 'idle', '已中止生成')
  useAppStore.getState().pushToast('已中止当前生成任务', 'warning')
}

export async function compactSession(sessionId: string) {
  const store = useAppStore.getState()
  const sess = store.sessions[sessionId]
  if (!sess || sess.status !== 'idle') return

  store.setSessionStatus(sessionId, 'compacting', '正在压缩历史上下文...')
  await sleep(1100)

  const currentUsed = useAppStore.getState().sessions[sessionId]?.usage.contextUsed ?? 0
  const compactedUsed = Math.max(1800, Math.round(currentUsed * 0.28))

  useAppStore.getState().updateSessionUsage(sessionId, {
    contextUsed: compactedUsed
  })

  const notice: SystemNoticeMessage = {
    id: `msg-sys-cmp-${Date.now()}`,
    role: 'system',
    kind: 'compaction',
    content: `上下文压缩完成：已将占用从 ${currentUsed.toLocaleString()} tokens 压缩至 ${compactedUsed.toLocaleString()} tokens（释放 ${Math.max(0, currentUsed - compactedUsed).toLocaleString()} tokens）。`,
    createdAt: Date.now()
  }
  useAppStore.getState().appendMessage(sessionId, notice)
  useAppStore.getState().setSessionStatus(sessionId, 'idle', 'Context compacted')
  useAppStore.getState().pushToast('会话上下文压缩完成', 'success')
}
