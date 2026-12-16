import type { ModelInfo, SessionDetail } from './models'
import type {
  SubagentRunRecord,
  SubagentToolDetails
} from './pi-subagent-types'

export const DEMO_SUBAGENT_PARENT_SESSION_ID = 'sess-demo-subagent'
export const DEMO_SUBAGENT_SCOUT_ID = 'subagent-demo-scout'
export const DEMO_SUBAGENT_WORKER_ID = 'subagent-demo-worker'
export const DEMO_SUBAGENT_REVIEWER_ID = 'subagent-demo-reviewer'

export function buildDemoSubagentFixture(params: {
  parentSessionId?: string
  workspaceId?: string
  cwd: string
  model?: Pick<ModelInfo, 'provider' | 'id' | 'name'>
  baseTime?: number
}): {
  toolDetails: SubagentToolDetails
  runs: SubagentRunRecord[]
  sessions: Record<string, SessionDetail>
} {
  const parentId = params.parentSessionId ?? DEMO_SUBAGENT_PARENT_SESSION_ID
  const workspaceId = params.workspaceId ?? 'ws-pi-app-demo'
  const cwd = params.cwd
  const model = params.model ?? {
    provider: 'GPT',
    id: 'gpt-6.2-sol',
    name: 'GPT-6.2 Sol'
  }
  const now = params.baseTime ?? Date.now()
  const batchId = 'batch-demo-01'

  const scoutStarted = now - 68_000
  const scoutEnded = now - 49_000
  const workerStarted = now - 46_000
  const reviewerStarted = now - 28_000

  const scoutTask =
    '侦察 src/worker/plugin-host.ts 与 src/worker/session-hub.ts，梳理插件工具注册、系统提示词注入以及会话生命周期清理逻辑。'
  const workerTask =
    '基于 scout 的架构梳理，补充并发任务重试与 Abort 信号传播处理，并输出核心改动 diff。'
  const reviewerTask =
    '审查本次并发调度与子会话隔离改动，重点排查取消信号泄漏、状态竞争以及递归调用风险。'

  const scoutSession: SessionDetail = {
    id: DEMO_SUBAGENT_SCOUT_ID,
    workspaceId,
    cwd,
    title: '[scout] 侦察插件宿主与会话生命周期',
    status: 'idle',
    statusText: '已完成',
    model,
    thinkingLevel: 'medium',
    messageCount: 2,
    createdAt: scoutStarted,
    updatedAt: scoutEnded,
    usage: {
      inputTokens: 6420,
      outputTokens: 980,
      contextUsed: 7400,
      contextWindow: 200000
    },
    pendingUIRequest: null,
    messages: [
      {
        id: 'msg-demo-scout-u1',
        role: 'user',
        content: scoutTask,
        createdAt: scoutStarted
      },
      {
        id: 'msg-demo-scout-a1',
        role: 'assistant',
        model,
        createdAt: scoutStarted + 600,
        completedAt: scoutEnded,
        blocks: [
          {
            type: 'thinking',
            blockId: 'blk-demo-scout-th1',
            isStreaming: false,
            durationMs: 2100,
            content:
              '先用 find/read 定位插件注册与工具过滤入口，重点确认 WorkerPluginHost.getActiveTools 和 SessionHub.ensureSessionRuntime 之间的调用契约。'
          },
          {
            type: 'tool_call',
            blockId: 'blk-demo-scout-tc1',
            toolCallId: 'tc-demo-scout-1',
            toolName: 'read',
            args: { path: 'src/worker/plugin-host.ts', offset: 350, limit: 50 },
            status: 'success',
            startedAt: scoutStarted + 2800,
            endedAt: scoutStarted + 3600,
            resultText:
              'getActiveTools(meta) 按 enabledPlugins / deletedPlugins 过滤工具，支持 scope: "all" | "feishu" | "main_only"。',
            meta: { lineCount: 46 }
          },
          {
            type: 'tool_call',
            blockId: 'blk-demo-scout-tc2',
            toolCallId: 'tc-demo-scout-2',
            toolName: 'read',
            args: { path: 'src/worker/session-hub.ts', offset: 1410, limit: 70 },
            status: 'success',
            startedAt: scoutStarted + 4100,
            endedAt: scoutStarted + 5200,
            resultText:
              'ensureSessionRuntime 区分 ephemeralKind ("side" | "subagent")，子会话自动传入 tools/excludeTools 并排除 main_only 工具。',
            meta: { lineCount: 68 }
          },
          {
            type: 'text',
            blockId: 'blk-demo-scout-tx1',
            isStreaming: false,
            content: `## Files Retrieved
1. \`src/worker/plugin-host.ts\` (lines 356-395) — 管理插件启停状态、\`getActiveTools\` 与 \`getSystemPromptSections\` 过滤逻辑。
2. \`src/worker/session-hub.ts\` (lines 340-410, 1410-1505) — 管理临时子会话（\`ephemeralKind: 'subagent'\`）创建、运行等待与父会话删除时的级联清理。
3. \`src/worker/adapters/pi-adapter.ts\` (lines 750-780) — 透传 \`tools\` 与 \`excludeTools\` 至 Pi SDK \`createAgentSession\`。

## Architecture & Start Here
- 主会话通过 \`scope: 'main_only'\` 获得 \`subagent\` 工具；子会话创建时自动标记 \`isSubagent: true\`，天然杜绝递归分派。
- 建议直接从 \`src/worker/plugins/pi-subagent/index.ts\` 开始扩展调度逻辑。`
          }
        ]
      }
    ]
  }

  const workerSession: SessionDetail = {
    id: DEMO_SUBAGENT_WORKER_ID,
    workspaceId,
    cwd,
    title: '[worker] 实现并发调度与取消传播',
    status: 'streaming',
    statusText: '正在校验取消信号传播与边界用例...',
    model,
    thinkingLevel: 'high',
    messageCount: 2,
    createdAt: workerStarted,
    updatedAt: now - 3000,
    usage: {
      inputTokens: 9850,
      outputTokens: 1640,
      contextUsed: 11490,
      contextWindow: 200000
    },
    pendingUIRequest: null,
    messages: [
      {
        id: 'msg-demo-worker-u1',
        role: 'user',
        content: workerTask,
        createdAt: workerStarted
      },
      {
        id: 'msg-demo-worker-a1',
        role: 'assistant',
        model,
        createdAt: workerStarted + 800,
        blocks: [
          {
            type: 'thinking',
            blockId: 'blk-demo-worker-th1',
            isStreaming: false,
            durationMs: 3200,
            content:
              '在并行调度 mapWithConcurrencyLimit 中，需要确保父会话触发 AbortSignal 时，已启动的子会话立即调用 hub.abort(sessionId)，尚未出队的任务直接短路返回 aborted，避免僵尸会话残留。'
          },
          {
            type: 'tool_call',
            blockId: 'blk-demo-worker-tc1',
            toolCallId: 'tc-demo-worker-1',
            toolName: 'edit',
            args: {
              path: 'src/worker/session-hub.ts',
              oldText: `const onAbort = () => {\n  void this.abort(sessionId)\n}`,
              newText: `let abortedBySignal = false\nconst onAbort = () => {\n  abortedBySignal = true\n  void this.abort(sessionId).catch(() => {})\n}`
            },
            status: 'success',
            startedAt: workerStarted + 4500,
            endedAt: workerStarted + 6100,
            resultText: 'Updated AbortSignal propagation in src/worker/session-hub.ts.'
          },
          {
            type: 'tool_call',
            blockId: 'blk-demo-worker-tc2',
            toolCallId: 'tc-demo-worker-2',
            toolName: 'bash',
            args: { command: 'pnpm typecheck' },
            status: 'running',
            partialOutput: '$ tsc --noEmit -p tsconfig.node.json\n正在检查 Worker 与前端类型契约...',
            startedAt: now - 8000
          },
          {
            type: 'text',
            blockId: 'blk-demo-worker-tx1',
            isStreaming: true,
            content:
              '已完成 `AbortSignal` 级联中止与错误兜底补丁，正在执行 `pnpm typecheck` 校验类型一致性。\n\n> 💡 提示：你可以直接在下方输入框向我发消息（实时插话或追问），例如要求我补充超时控制或单元测试！'
          }
        ]
      }
    ]
  }

  const reviewerSession: SessionDetail = {
    id: DEMO_SUBAGENT_REVIEWER_ID,
    workspaceId,
    cwd,
    title: '[reviewer] 审计并发隔离与事件状态机',
    status: 'streaming',
    statusText: '正在审计事件流并发安全性...',
    model,
    thinkingLevel: 'medium',
    messageCount: 2,
    createdAt: reviewerStarted,
    updatedAt: now - 2000,
    usage: {
      inputTokens: 7320,
      outputTokens: 1120,
      contextUsed: 8440,
      contextWindow: 200000
    },
    pendingUIRequest: null,
    messages: [
      {
        id: 'msg-demo-rev-u1',
        role: 'user',
        content: reviewerTask,
        createdAt: reviewerStarted
      },
      {
        id: 'msg-demo-rev-a1',
        role: 'assistant',
        model,
        createdAt: reviewerStarted + 700,
        blocks: [
          {
            type: 'thinking',
            blockId: 'blk-demo-rev-th1',
            isStreaming: false,
            durationMs: 1900,
            content:
              '重点核查三点：1）子会话事件路由是否与主会话/侧边会话严格隔离；2）aborted 状态后收到 idle 事件是否会误覆盖状态；3）子会话触发 ExtensionUI 弹窗时的清理逻辑。'
          },
          {
            type: 'tool_call',
            blockId: 'blk-demo-rev-tc1',
            toolCallId: 'tc-demo-rev-1',
            toolName: 'bash',
            args: { command: 'git diff --stat src/worker/ frontend/src/plugins/pi-subagent/' },
            status: 'success',
            startedAt: reviewerStarted + 2900,
            endedAt: reviewerStarted + 4200,
            resultText:
              'src/worker/session-hub.ts | +283 -3\nsrc/worker/plugins/pi-subagent/index.ts | +512\nfrontend/src/plugins/pi-subagent/subagent-store.ts | +448'
          },
          {
            type: 'text',
            blockId: 'blk-demo-rev-tx1',
            isStreaming: true,
            content: `### 阶段性审查结论
- **✅ 事件路由隔离安全**：\`session-runtime.ts\` 将 \`subagent-*\` 事件与 delta 批处理定向至 \`useSubagentStore\`，不会污染主会话消息流。
- **✅ 递归防护到位**：\`subagent\` 工具标记为 \`scope: 'main_only'\` 且子会话传入 \`excludeTools: ['subagent']\`，双重防护。
- **🔍 正在复核**：当用户在子会话输入框发起二次追问时，右上角计数徽章的实时恢复逻辑...`
          }
        ]
      }
    ]
  }

  const runs: SubagentRunRecord[] = [
    {
      id: DEMO_SUBAGENT_WORKER_ID,
      parentSessionId: parentId,
      batchId,
      mode: 'parallel',
      stepIndex: 2,
      totalSteps: 3,
      agentName: 'worker',
      agentSource: 'builtin',
      task: workerTask,
      title: '实现并发调度与取消传播',
      cwd,
      status: 'running',
      createdAt: workerStarted,
      startedAt: workerStarted,
      turns: 1,
      toolCallCount: 2,
      lastActivity: '$ pnpm typecheck',
      model
    },
    {
      id: DEMO_SUBAGENT_REVIEWER_ID,
      parentSessionId: parentId,
      batchId,
      mode: 'parallel',
      stepIndex: 3,
      totalSteps: 3,
      agentName: 'reviewer',
      agentSource: 'builtin',
      task: reviewerTask,
      title: '审计并发隔离与事件状态机',
      cwd,
      status: 'running',
      createdAt: reviewerStarted,
      startedAt: reviewerStarted,
      turns: 1,
      toolCallCount: 1,
      lastActivity: '正在复核二次追问状态流转…',
      model
    },
    {
      id: DEMO_SUBAGENT_SCOUT_ID,
      parentSessionId: parentId,
      batchId,
      mode: 'parallel',
      stepIndex: 1,
      totalSteps: 3,
      agentName: 'scout',
      agentSource: 'builtin',
      task: scoutTask,
      title: '侦察插件宿主与会话生命周期',
      cwd,
      status: 'completed',
      createdAt: scoutStarted,
      startedAt: scoutStarted,
      endedAt: scoutEnded,
      turns: 1,
      toolCallCount: 2,
      lastActivity: '已完成',
      outputPreview: '已梳理 plugin-host.ts 与 session-hub.ts 核心入口与防递归机制。',
      model
    }
  ]

  const toolDetails: SubagentToolDetails = {
    mode: 'parallel',
    batchId,
    isError: false,
    results: [
      {
        sessionId: DEMO_SUBAGENT_SCOUT_ID,
        agent: 'scout',
        agentSource: 'builtin',
        title: '侦察插件宿主与会话生命周期',
        task: scoutTask,
        status: 'completed',
        step: 1,
        turns: 1,
        toolCallCount: 2,
        startedAt: scoutStarted,
        endedAt: scoutEnded,
        outputPreview: '已梳理 plugin-host.ts 与 session-hub.ts 核心入口与防递归机制。',
        model: model.name
      },
      {
        sessionId: DEMO_SUBAGENT_WORKER_ID,
        agent: 'worker',
        agentSource: 'builtin',
        title: '实现并发调度与取消传播',
        task: workerTask,
        status: 'running',
        step: 2,
        turns: 1,
        toolCallCount: 2,
        startedAt: workerStarted,
        outputPreview: '已完成 AbortSignal 传播修改，正在执行 typecheck 校验。',
        model: model.name
      },
      {
        sessionId: DEMO_SUBAGENT_REVIEWER_ID,
        agent: 'reviewer',
        agentSource: 'builtin',
        title: '审计并发隔离与事件状态机',
        task: reviewerTask,
        status: 'running',
        step: 3,
        turns: 1,
        toolCallCount: 1,
        startedAt: reviewerStarted,
        outputPreview: '正在审查事件隔离与递归防护边界。',
        model: model.name
      }
    ]
  }

  return {
    toolDetails,
    runs,
    sessions: {
      [DEMO_SUBAGENT_SCOUT_ID]: scoutSession,
      [DEMO_SUBAGENT_WORKER_ID]: workerSession,
      [DEMO_SUBAGENT_REVIEWER_ID]: reviewerSession
    }
  }
}
