import {
  buildDemoSubagentFixture,
  DEMO_SUBAGENT_PARENT_SESSION_ID
} from '@shared/pi-subagent-demo'
import type {
  AppSettings,
  ModelInfo,
  ModelProvider,
  RuntimeInfo,
  SessionDetail,
  Workspace
} from '@/types/models'

const now = Date.now()
const min = 60 * 1000
const hour = 60 * min

export const MOCK_RUNTIME_INFO: RuntimeInfo = {
  mode: 'mock',
  appVersion: '0.1.0-mvp',
  platform: 'web',
  piSdkVersion: '1.10.0 (Mock Preview)',
  piConfigDir: './models · ./plugins · ./sessions · ./skills (Isolated)',
  workerState: 'ready'
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  fontSize: 'md',
  sendShortcut: 'enter',
  defaultMessageSendMode: 'steer',
  defaultThinkingLevel: 'medium',
  autoCollapseThinking: true,
  autoExpandRunningTool: true,
  notificationSoundEnabled: true,
  enabledPlugins: {
    'pi-bot': true,
    'pi-subagent': true,
    'pi-im': true,
    'pi-without-tun': true,
    'demo-checklist': true,
    'git-diff-lens': true,
    'prompt-snippets': false
  }
}

export function flattenProviderModels(providers: ModelProvider[]): ModelInfo[] {
  const list: ModelInfo[] = []
  for (const p of providers) {
    for (const m of p.models) {
      list.push({
        provider: p.name,
        providerId: p.id,
        id: m.id,
        name: m.name || m.id,
        reasoning: m.reasoning,
        contextWindow: m.contextWindow,
        maxTokens: m.maxTokens,
        inputModalities: m.inputModalities,
        thinkingLevelMap: m.thinkingLevelMap,
        isDefault: m.isDefault
      })
    }
  }
  return list
}

export const MOCK_PROVIDERS: ModelProvider[] = [
  {
    id: 'prov-deepseek',
    name: 'DeepSeek',
    apiFormat: 'openai-completions',
    apiKey: '',
    baseUrl: 'https://api.deepseek.com/v1',
    createdAt: now - 72 * hour,
    updatedAt: now - 10 * hour,
    models: [
      {
        id: 'deepseek-chat',
        name: 'DeepSeek Chat',
        reasoning: false,
        contextWindow: 128000,
        inputModalities: ['text']
      },
      {
        id: 'deepseek-reasoner',
        name: 'DeepSeek Reasoner',
        reasoning: true,
        contextWindow: 128000,
        inputModalities: ['text']
      }
    ]
  },
  {
    id: 'prov-anthropic',
    name: 'Anthropic',
    apiFormat: 'anthropic-messages',
    apiKey: '',
    baseUrl: 'https://api.anthropic.com',
    createdAt: now - 60 * hour,
    updatedAt: now - 6 * hour,
    models: [
      {
        id: 'claude-sonnet-4-20250514',
        name: 'Claude Sonnet 4',
        reasoning: true,
        contextWindow: 200000,
        inputModalities: ['text', 'image'],
        isDefault: true
      },
      {
        id: 'claude-opus-4-20250514',
        name: 'Claude Opus 4',
        reasoning: true,
        contextWindow: 200000,
        inputModalities: ['text', 'image']
      },
      {
        id: 'claude-3-5-haiku-latest',
        name: 'Claude 3.5 Haiku',
        reasoning: false,
        contextWindow: 200000,
        inputModalities: ['text', 'image']
      }
    ]
  },
  {
    id: 'prov-openai',
    name: 'OpenAI',
    apiFormat: 'openai-responses',
    apiKey: '',
    baseUrl: 'https://api.openai.com/v1',
    createdAt: now - 48 * hour,
    updatedAt: now - 4 * hour,
    models: [
      {
        id: 'gpt-4.1',
        name: 'GPT-4.1',
        reasoning: false,
        contextWindow: 1000000,
        inputModalities: ['text', 'image']
      },
      {
        id: 'o3',
        name: 'o3',
        reasoning: true,
        contextWindow: 200000,
        inputModalities: ['text', 'image']
      }
    ]
  },
  {
    id: 'prov-google',
    name: 'Google',
    apiFormat: 'google-generative-ai',
    apiKey: '',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    createdAt: now - 36 * hour,
    updatedAt: now - 2 * hour,
    models: [
      {
        id: 'gemini-2.5-pro',
        name: 'Gemini 2.5 Pro',
        reasoning: true,
        contextWindow: 1000000,
        inputModalities: ['text', 'image']
      },
      {
        id: 'gemini-2.5-flash',
        name: 'Gemini 2.5 Flash',
        reasoning: true,
        contextWindow: 1000000,
        inputModalities: ['text', 'image']
      }
    ]
  }
]

export const MOCK_MODELS: ModelInfo[] = flattenProviderModels(MOCK_PROVIDERS)

export const MOCK_WORKSPACES: Workspace[] = [
  {
    id: 'ws-pi-app',
    name: 'Pi-App',
    path: 'D:\\WorkSpace\\Pi-App',
    createdAt: now - 5 * hour,
    lastOpenedAt: now - 2 * min
  },
  {
    id: 'ws-notes',
    name: 'Notes',
    path: 'D:\\WorkSpace\\Notes',
    createdAt: now - 24 * hour,
    lastOpenedAt: now - 3 * hour
  },
  {
    id: 'ws-api',
    name: 'Edge-Gateway',
    path: 'D:\\WorkSpace\\Edge-Gateway',
    createdAt: now - 48 * hour,
    lastOpenedAt: now - 12 * hour
  }
]

const demoSubagentFixture = buildDemoSubagentFixture({
  parentSessionId: DEMO_SUBAGENT_PARENT_SESSION_ID,
  workspaceId: 'ws-pi-app',
  cwd: 'D:\\WorkSpace\\Pi-App',
  model: {
    provider: 'Anthropic',
    id: 'claude-sonnet-4-20250514',
    name: 'Claude Sonnet 4'
  },
  baseTime: now
})

export const MOCK_SUBAGENT_FIXTURE = demoSubagentFixture

export const MOCK_SESSIONS: SessionDetail[] = [
  {
    id: DEMO_SUBAGENT_PARENT_SESSION_ID,
    workspaceId: 'ws-pi-app',
    cwd: 'D:\\WorkSpace\\Pi-App',
    title: '多 Agent 协作演示（并行侦察 / 编码 / 审查）',
    status: 'idle',
    model: {
      provider: 'Anthropic',
      id: 'claude-sonnet-4-20250514',
      name: 'Claude Sonnet 4'
    },
    thinkingLevel: 'medium',
    messageCount: 2,
    createdAt: now - 2 * min,
    updatedAt: now - 5 * 1000,
    usage: {
      inputTokens: 4490,
      outputTokens: 560,
      contextUsed: 5050,
      contextWindow: 200000
    },
    statusText: 'Ready',
    messages: [
      {
        id: 'msg-demo-sub-u1',
        role: 'user',
        content:
          '请帮我并行拆解以下任务：1）侦察插件宿主与子会话生命周期实现；2）补充并发调度中的 Abort 取消信号传播；3）审查事件流隔离与防递归边界。',
        createdAt: now - 72 * 1000
      },
      {
        id: 'msg-demo-sub-a1',
        role: 'assistant',
        model: {
          provider: 'Anthropic',
          id: 'claude-sonnet-4-20250514',
          name: 'Claude Sonnet 4'
        },
        createdAt: now - 70 * 1000,
        completedAt: now - 45 * 1000,
        blocks: [
          {
            type: 'thinking',
            blockId: 'blk-demo-sub-th1',
            isStreaming: false,
            durationMs: 1800,
            content:
              '用户的需求包含三个相对独立的维度（架构侦察、实现补丁、代码安全审计），适合通过 `subagent` 工具的并行模式分别委派给 `scout`、`worker` 和 `reviewer` 三个隔离上下文的子 Agent 协同推进。'
          },
          {
            type: 'text',
            blockId: 'blk-demo-sub-tx0',
            isStreaming: false,
            content:
              '我将使用 `subagent` 并行模式，把这项任务智能分配给 3 个专职子 Agent 协同执行：\n- **scout**：快速侦察 `plugin-host.ts` 与 `session-hub.ts` 核心入口\n- **worker**：实现并发取消信号传播并校验类型\n- **reviewer**：审计事件流隔离与防递归边界'
          },
          {
            type: 'tool_call',
            blockId: 'blk-demo-sub-tc1',
            toolCallId: 'tc-demo-subagent-1',
            toolName: 'subagent',
            args: {
              tasks: [
                {
                  agent: 'scout',
                  title: '侦察插件宿主与会话生命周期',
                  task: '侦察 src/worker/plugin-host.ts 与 src/worker/session-hub.ts，梳理插件工具注册、系统提示词注入以及会话生命周期清理逻辑。'
                },
                {
                  agent: 'worker',
                  title: '实现并发调度与取消传播',
                  task: '基于 scout 的架构梳理，补充并发任务重试与 Abort 信号传播处理，并输出核心改动 diff。'
                },
                {
                  agent: 'reviewer',
                  title: '审计并发隔离与事件状态机',
                  task: '审查本次并发调度与子会话隔离改动，重点排查取消信号泄漏、状态竞争以及递归调用风险。'
                }
              ]
            },
            status: 'success',
            startedAt: now - 68 * 1000,
            endedAt: now - 49 * 1000,
            result: demoSubagentFixture.toolDetails,
            resultText:
              'Parallel subagents dispatched (3 agents): scout completed, worker & reviewer in progress.',
            meta: demoSubagentFixture.toolDetails as unknown as Record<string, unknown>
          },
          {
            type: 'text',
            blockId: 'blk-demo-sub-tx1',
            isStreaming: false,
            content: `已为当前任务派发 3 个独立子 Agent（**scout** 已完成，**worker** 与 **reviewer** 正在工作中）：

### 交互体验指引
1. **查看右上角实时状态**：留意本会话右上角的 **「2 个 Agent 工作中 · 共 3」** 徽章，随时掌握后台并行 Agent 数量与进度。
2. **一键切入子 Agent 会话页**：点击右上角徽章展开列表，或直接点击上方卡片中任意一行的 **「查看会话 ↗」**，即可切换到该 Agent 的专属会话页面，查看其完整的思考过程、工具调用与 Diff。
3. **在子会话输入框直接对话 / 插话**：进入任意 Subagent 页面后，可直接在底部输入框发送指令继续追问、引导方向，或点击顶部 **「← 返回主会话」** 随时切回。`
          }
        ]
      }
    ]
  },
  {
    id: 'sess-demo-preview-all',
    workspaceId: 'ws-pi-app',
    cwd: 'D:\\WorkSpace\\Pi-App',
    title: '右侧边栏预览演示（代码 / MD / 图片 / PDF）',
    status: 'idle',
    model: {
      provider: 'Anthropic',
      id: 'claude-sonnet-4-20250514',
      name: 'Claude Sonnet 4'
    },
    thinkingLevel: 'medium',
    messageCount: 2,
    createdAt: now - 3 * min,
    updatedAt: now - 1 * min,
    usage: {
      inputTokens: 4280,
      outputTokens: 1120,
      contextUsed: 5400,
      contextWindow: 200000
    },
    statusText: 'Ready',
    messages: [
      {
        id: 'msg-demo-u1',
        role: 'user',
        content:
          '帮我整理一份当前项目的快速预览清单，包含 Markdown、源码、图片、PDF 和代码块，方便测试右侧边栏。',
        createdAt: now - 3 * min
      },
      {
        id: 'msg-demo-a1',
        role: 'assistant',
        model: {
          provider: 'Anthropic',
          id: 'claude-sonnet-4-20250514',
          name: 'Claude Sonnet 4'
        },
        createdAt: now - 2 * min,
        completedAt: now - 2 * min + 2800,
        blocks: [
          {
            type: 'text',
            blockId: 'blk-demo-1',
            isStreaming: false,
            content: `已准备好全类型预览入口，**直接左键点击**下方文件链接、路径、图片或代码块右上角的 **「预览」** 即可在右侧边栏打开：

### 1. 文件与文档预览
- **Markdown**：[architecture.md](docs/architecture.md) · \`docs/openai-gpt-6-token-limits.md\`
- **源码文件**：[RightSidebar.tsx](frontend/src/components/RightSidebar/RightSidebar.tsx) · \`src/main/git-service.ts\`
- **PDF 文档**：[right-sidebar-demo.pdf](docs/right-sidebar-demo.pdf)
- **图片预览**：[icon.png](build/icon.png)

### 2. 代码块右侧预览
\`\`\`tsx
export function HarnessStatusBadge({ branch, changes }: { branch: string; changes: number }) {
  return (
    <div className="inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs">
      <span className="font-mono font-medium">{branch}</span>
      {changes > 0 && <span className="text-amber-500">{changes} modified</span>}
    </div>
  )
}
\`\`\`

> 提示：可拖拽右侧边栏左边缘大范围拉伸宽度，或在顶部切换 **文件 / Git / 侧边会话 / 浏览器 / 终端**。`
          }
        ]
      }
    ]
  },
  {
    id: 'sess-build-check',
    workspaceId: 'ws-pi-app',
    cwd: 'D:\\WorkSpace\\Pi-App',
    title: '构建配置排查与 ESM 外部化',
    status: 'idle',
    model: {
      provider: 'Anthropic',
      id: 'claude-sonnet-4-20250514',
      name: 'Claude Sonnet 4'
    },
    thinkingLevel: 'medium',
    messageCount: 3,
    createdAt: now - 35 * min,
    updatedAt: now - 4 * min,
    usage: {
      inputTokens: 28420,
      outputTokens: 6180,
      cacheReadTokens: 19200,
      cacheWriteTokens: 4100,
      costUsd: 0.048,
      contextUsed: 34600,
      contextWindow: 200000
    },
    statusText: 'Ready · isolated plugins synced (3 active)',
    messages: [
      {
        id: 'msg-u-1',
        role: 'user',
        content:
          '请帮我检查 `electron.vite.config.ts` 的 Worker 入口和 WASM 外部化配置，看看有没有遗漏。',
        createdAt: now - 34 * min
      },
      {
        id: 'msg-a-1',
        role: 'assistant',
        model: {
          provider: 'Anthropic',
          id: 'claude-sonnet-4-20250514',
          name: 'Claude Sonnet 4'
        },
        createdAt: now - 33 * min,
        completedAt: now - 33 * min + 6200,
        blocks: [
          {
            type: 'thinking',
            blockId: 'blk-th-1',
            isStreaming: false,
            durationMs: 2400,
            content:
              '用户希望检查 electron.vite.config.ts 的 Worker 入口与 WASM 外部化配置。\n1. 先读取 electron.vite.config.ts 查看 main 的 rollupOptions.input 和 external 列表。\n2. 核对 @earendil-works/pi-*、@silvia-odwyer/photon-node、quickjs-wasi、jiti 是否全部声明为外部依赖。\n3. 顺便跑一次类型检查确认构建管线状态，然后给出最小化修改方案。'
          },
          {
            type: 'text',
            blockId: 'blk-tx-pre-1',
            isStreaming: false,
            content:
              '我会先读取 `electron.vite.config.ts` 检查 Worker 入口与外部依赖，再补充缺失的 WASM 外部化规则并验证类型检查。'
          },
          {
            type: 'tool_call',
            blockId: 'blk-tc-1',
            toolCallId: 'tc-read-1',
            toolName: 'read',
            args: { path: 'electron.vite.config.ts', offset: 1, limit: 60 },
            status: 'success',
            startedAt: now - 33 * min + 2500,
            endedAt: now - 33 * min + 2920,
            resultText: `import { defineConfig, externalizeDepsPlugin } from 'electron-vite'\nimport react from '@vitejs/plugin-react'\nimport { resolve } from 'path'\n\nexport default defineConfig({\n  main: {\n    plugins: [externalizeDepsPlugin()],\n    build: {\n      rollupOptions: {\n        input: {\n          index: resolve('src/main/index.ts'),\n          worker: resolve('src/worker/index.ts')\n        },\n        external: ['@earendil-works/pi-coding-agent', 'jiti']\n      }\n    }\n  },\n  preload: {\n    plugins: [externalizeDepsPlugin()]\n  },\n  renderer: {\n    plugins: [react()]\n  }\n})`,
            meta: { lineCount: 24 }
          },
          {
            type: 'tool_call',
            blockId: 'blk-tc-2',
            toolCallId: 'tc-edit-1',
            toolName: 'edit',
            args: {
              path: 'electron.vite.config.ts',
              oldText: `        external: ['@earendil-works/pi-coding-agent', 'jiti']`,
              newText: `        external: [\n          /^@earendil-works\\/pi-.*/,\n          '@silvia-odwyer/photon-node',\n          'quickjs-wasi',\n          'jiti'\n        ]`
            },
            status: 'success',
            startedAt: now - 33 * min + 3200,
            endedAt: now - 33 * min + 3650,
            resultText: 'Successfully updated external dependencies in electron.vite.config.ts (+6 / -1 lines).'
          },
          {
            type: 'tool_call',
            blockId: 'blk-tc-3',
            toolCallId: 'tc-bash-1',
            toolName: 'bash',
            args: { command: 'pnpm typecheck && pnpm build --dry-run' },
            status: 'success',
            startedAt: now - 33 * min + 3800,
            endedAt: now - 33 * min + 5400,
            resultText: `$ pnpm typecheck && pnpm build --dry-run\n> pi-desktop@0.1.0 typecheck\n> tsc --noEmit\n\n✓ main (2 entries: index.mjs, worker.mjs)\n✓ preload (index.js)\n✓ renderer (react 19 + tailwind v4)\nDone in 1.58s with 0 errors.`
          },
          {
            type: 'text',
            blockId: 'blk-tx-1',
            isStreaming: false,
            content: `已检查完毕，发现 **2 处关键遗漏** 并已给出修复方案：

### 排查结果汇总

| 检查项 | 当前状态 | 风险说明 |
| :--- | :--- | :--- |
| Worker ESM 入口 | ✅ 已配置 \`worker.mjs\` | 独立 \`utilityProcess\` 入口正常 |
| Pi SDK 正则外部化 | ⚠️ 仅匹配了主包 | 子包如 \`@earendil-works/pi-ai\` 仍会被错误打包 |
| WASM 原生依赖 | ❌ 缺失 \`photon-node\` / \`quickjs-wasi\` | 打包后在 Windows 下触发 WASM 路径解析失败 |

### 推荐配置片段

\`\`\`ts
export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/main/index.ts'),
          worker: resolve('src/worker/index.ts')
        },
        output: { format: 'es', entryFileNames: '[name].mjs' },
        external: [
          /^@earendil-works\\/pi-.*/,
          '@silvia-odwyer/photon-node',
          'quickjs-wasi',
          'jiti'
        ]
      }
    }
  }
})
\`\`\`

> 提示：正式打包阶段请同步在 \`electron-builder\` 的 \`asarUnpack\` 中放行上述 WASM 包，并确认 \`.npmrc\` 已开启 \`node-linker=hoisted\`。`
          }
        ]
      },
      {
        id: 'msg-s-1',
        role: 'system',
        kind: 'info',
        content: '当前处于 Mock 预览模式：可直接输入指令或键入 / 体验流式对话、工具卡片与扩展弹窗。',
        createdAt: now - 4 * min
      }
    ]
  },
  {
    id: 'sess-plugin-arch',
    workspaceId: 'ws-pi-app',
    cwd: 'D:\\WorkSpace\\Pi-App',
    title: '双端插件架构与任务清单验证',
    status: 'idle',
    model: {
      provider: 'Anthropic',
      id: 'claude-sonnet-4-20250514',
      name: 'Claude Sonnet 4'
    },
    thinkingLevel: 'high',
    messageCount: 2,
    createdAt: now - 2 * hour,
    updatedAt: now - 18 * min,
    usage: {
      inputTokens: 14200,
      outputTokens: 3250,
      cacheReadTokens: 8400,
      costUsd: 0.022,
      contextUsed: 17450,
      contextWindow: 200000
    },
    messages: [
      {
        id: 'msg-u-2',
        role: 'user',
        content: '帮我把 Phase 1A 前端 MVP 的验收项同步到任务清单插件里，方便我逐项核对。',
        createdAt: now - 19 * min
      },
      {
        id: 'msg-a-2',
        role: 'assistant',
        model: {
          provider: 'Anthropic',
          id: 'claude-sonnet-4-20250514',
          name: 'Claude Sonnet 4'
        },
        createdAt: now - 18 * min,
        completedAt: now - 18 * min + 3800,
        blocks: [
          {
            type: 'thinking',
            blockId: 'blk-th-2',
            isStreaming: false,
            durationMs: 1650,
            content:
              '检查当前已启用的 RendererPlugin，发现 _demo-checklist 注册了自定义工具渲染器 checklist_update 和右侧面板。我将调用 checklist_update 写入核心验收任务。'
          },
          {
            type: 'tool_call',
            blockId: 'blk-tc-chk-1',
            toolCallId: 'tc-chk-1',
            toolName: 'checklist_update',
            args: {
              action: 'sync',
              items: [
                { title: '确认三栏工作台与深浅双主题 Token', done: true, tag: 'UI' },
                { title: '验证 Thinking / Markdown / Shiki 流式渲染与代码高亮', done: true, tag: 'Chat' },
                { title: '联调 read / write / edit / bash 工具折叠卡片', done: false, tag: 'Tools' },
                { title: '体验 Extension UI 阻塞弹窗与 Toast 通知栈', done: false, tag: 'UX' }
              ]
            },
            status: 'success',
            startedAt: now - 18 * min + 1700,
            endedAt: now - 18 * min + 2100,
            resultText: 'Synced 4 tasks to Checklist panel.'
          },
          {
            type: 'text',
            blockId: 'blk-tx-2',
            isStreaming: false,
            content:
              '已通过 **`checklist_update`** 工具将 4 项验收清单同步展示为自定义插件卡片！\n\n你可以：\n- 在 **设置 → 插件管理** 中关闭「任务清单」开关，观察上方自定义卡片自动回退为默认工具卡片。'
          }
        ]
      }
    ]
  },
  {
    id: 'sess-notes-empty',
    workspaceId: 'ws-notes',
    cwd: 'D:\\WorkSpace\\Notes',
    title: '新会话',
    status: 'idle',
    model: {
      provider: 'Google',
      id: 'gemini-2.5-pro',
      name: 'Gemini 2.5 Pro'
    },
    thinkingLevel: 'medium',
    messageCount: 0,
    createdAt: now - 3 * hour,
    updatedAt: now - 3 * hour,
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      contextUsed: 0,
      contextWindow: 1000000
    },
    messages: []
  },
  {
    id: 'sess-api-perf',
    workspaceId: 'ws-api',
    cwd: 'D:\\WorkSpace\\Edge-Gateway',
    title: '流式限流中间件延迟分析',
    status: 'idle',
    model: {
      provider: 'OpenAI',
      id: 'o3',
      name: 'o3'
    },
    thinkingLevel: 'high',
    messageCount: 2,
    createdAt: now - 12 * hour,
    updatedAt: now - 11 * hour,
    usage: {
      inputTokens: 9840,
      outputTokens: 2150,
      costUsd: 0.031,
      contextUsed: 11990,
      contextWindow: 200000
    },
    messages: [
      {
        id: 'msg-u-3',
        role: 'user',
        content: '帮我定位一下 Edge-Gateway 在高并发下 P99 延迟突增的原因。',
        createdAt: now - 12 * hour
      },
      {
        id: 'msg-a-3',
        role: 'assistant',
        model: {
          provider: 'OpenAI',
          id: 'o3',
          name: 'o3'
        },
        createdAt: now - 12 * hour + 5000,
        completedAt: now - 12 * hour + 12000,
        blocks: [
          {
            type: 'text',
            blockId: 'blk-tx-3',
            isStreaming: false,
            content:
              '已定位到主要瓶颈：令牌桶中间件在每个请求周期都执行了同步的 `JSON.parse` 与全量 Map 扫描。建议改用 **滑动窗口环形缓冲区** 并按租户分片锁，预计可将 P99 从 `142ms` 降至 `< 18ms`。'
          }
        ]
      }
    ]
  },
  {
    id: 'sess-conv-1',
    workspaceId: '',
    cwd: '~',
    title: 'Pi Desktop 前端交互细节梳理',
    status: 'idle',
    model: {
      provider: 'Anthropic',
      id: 'claude-sonnet-4-20250514',
      name: 'Claude Sonnet 4'
    },
    thinkingLevel: 'medium',
    messageCount: 2,
    createdAt: now - 45 * min,
    updatedAt: now - 41 * min,
    usage: {
      inputTokens: 4120,
      outputTokens: 1380,
      costUsd: 0.011,
      contextUsed: 5500,
      contextWindow: 200000
    },
    messages: [
      {
        id: 'msg-u-c1',
        role: 'user',
        content: '对比一下 Electron utilityProcess 和 Node worker_threads 在隔离 Agent 引擎时的优缺点。',
        createdAt: now - 45 * min
      },
      {
        id: 'msg-a-c1',
        role: 'assistant',
        model: {
          provider: 'Anthropic',
          id: 'claude-sonnet-4-20250514',
          name: 'Claude Sonnet 4'
        },
        createdAt: now - 44 * min,
        completedAt: now - 41 * min,
        blocks: [
          {
            type: 'text',
            blockId: 'blk-tx-c1',
            isStreaming: false,
            content:
              '在 Electron 架构下，**`utilityProcess`** 更适合承载 Agent 引擎：\n\n- **进程级故障隔离**：Worker 崩溃不会拖垮主进程与窗口 UI，可直接拉起恢复；\n- **干净的进程树清理**：Windows 下退出时可直接针对 Worker PID 执行进程树回收，避免 `bash` 子进程残留；\n- **原生 ESM 与 WASM 支持**：避免与主进程 CommonJS/打包配置产生冲突。'
          }
        ]
      }
    ]
  },
  {
    id: 'sess-conv-2',
    workspaceId: '',
    cwd: '~',
    title: 'React 19 流式 Markdown 性能优化',
    status: 'idle',
    model: {
      provider: 'Google',
      id: 'gemini-2.5-pro',
      name: 'Gemini 2.5 Pro'
    },
    thinkingLevel: 'low',
    messageCount: 0,
    createdAt: now - 26 * hour,
    updatedAt: now - 26 * hour,
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      contextUsed: 0,
      contextWindow: 1000000
    },
    messages: []
  },
  {
    id: 'sess-conv-3',
    workspaceId: '',
    cwd: '~',
    title: 'Shiki 按需语言分包方案对比',
    status: 'idle',
    model: {
      provider: 'OpenAI',
      id: 'gpt-4.1',
      name: 'GPT-4.1'
    },
    thinkingLevel: 'off',
    messageCount: 0,
    createdAt: now - 72 * hour,
    updatedAt: now - 72 * hour,
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      contextUsed: 0,
      contextWindow: 1000000
    },
    messages: []
  }
]
