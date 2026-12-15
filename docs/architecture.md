# Pi Desktop（Pi-App）架构与接口设计方案

> **版本**：v1.1（完全隔离本地数据目录、模型供应商与会话持久化设计修订）  
> **目标仓库**：`d:\WorkSpace\Pi-App`  
> **实施策略**：**契约先行 → 前端页面先行（Mock Runtime 驱动）→ Electron + Worker + Pi SDK 真机对接 → 双端插件生态演进**

---

## 1. 项目定位与核心架构决策

基于 [`@earendil-works/pi-coding-agent`](https://github.com/earendil-works/pi)（当前已核实版本 `1.10.0`）构建可扩展的桌面端 AI 编码工作台：
- **前期**：快速交付干净、现代、双主题的桌面对话与工作区界面（Linear / Claude Desktop 风格）。
- **中后期**：支持自由迭代个人双端插件（同时具备 Agent 后端工具能力与富前端交互面板）。
- **长期演进**：严格隔离上游 Pi SDK 变更，升级 Pi 版本时仅需修改单个适配层文件。

### 1.1 已核实的环境与技术栈基线

| 维度 | 选型 / 实测基线 | 关键说明 |
| :--- | :--- | :--- |
| **本机环境** | Windows / Node `v24.14.0` / pnpm `11.7.0` | 原生满足 Pi 要求的 `node >= 22.19.0`；与本机可能安装的官网 Pi CLI（`~/.pi`）完全隔离 |
| **桌面框架** | Electron `45.x` + `electron-vite` `6.x` | 内置 Node 24；Worker 作为 `main` 构建的第二 ESM 入口（`.mjs`） |
| **前端技术栈** | React 19 + TypeScript（严格模式）+ Tailwind CSS + Zustand | 轻量状态管理、现代组件生态、便于插件复用 |
| **富内容渲染** | `react-markdown` + `remark-gfm` + `shiki` | 流式按帧合批 + 代码块闭合后异步高亮 |
| **Pi 接入方式** | TypeScript SDK（`@earendil-works/pi-coding-agent@1.10.0`） | 纯 ESM；**完全隔离配置**，独立指向本项目 `models/`、`plugins/`、`sessions/`，不读写也不导入 `~/.pi` |
| **Agent 运行隔离** | Electron `utilityProcess` | 独立 Node 后台进程，避免重任务阻塞窗口渲染 |
| **包管理与打包** | pnpm（`.npmrc` 配 `node-linker=hoisted`）+ `electron-builder` | 规避 WASM 依赖（`photon-node` / `quickjs-wasi`）与符号链接打包问题 |

### 1.2 系统分层与通信拓扑

```mermaid
flowchart TB
    subgraph Renderer["Renderer 渲染进程 (React 19 + Tailwind + Zustand)"]
        UI["三栏现代工作台 (Sidebar / ChatView / RightDrawer)"]
        Store["Zustand Stores (Workspace / Session / Stream / UI / Plugin)"]
        Client["PiDesktopClient 抽象入口 (真实 Preload 或 Mock Runtime)"]
        PluginUI["RendererPluginRegistry (工具卡片 / 面板 / 斜杠命令 / 设置)"]
    end

    subgraph Preload["Preload 桥接层 (contextIsolation: true)"]
        Bridge["window.piDesktop (严格实现 PiDesktopAPI 契约)"]
    end

    subgraph Main["Main 主进程 (Electron)"]
        WinMgr["窗口 / 主题同步 / 系统目录选择框 / 外部打开"]
        WorkerMgr["WorkerHost (utilityProcess 守护 / 崩溃恢复 / Windows 进程树清理)"]
    end

    subgraph Worker["Agent Worker (Electron utilityProcess — ESM)"]
        SessionHub["SessionHub (多工作区会话调度，严禁 process.chdir)"]
        PluginHost["WorkerPluginHost (应用级插件工具 / 动作 / 存储)"]
        Adapter["pi-adapter.ts ★ 全仓库唯一依赖 @earendil-works/pi-* 的防腐层"]
        PiSDK["@earendil-works/pi-coding-agent + 独立目录 (./models · ./plugins · ./sessions)"]
    end

    UI <--> Store
    UI <--> PluginUI
    Store <--> Client
    PluginUI <--> Client
    Client <-->|"Electron 环境"| Bridge
    Bridge <-->|"ipcRenderer / ipcMain"| Main
    Main <-->|"utilityProcess parentPort"| Worker
    SessionHub <--> PluginHost
    SessionHub <--> Adapter
    Adapter <--> PiSDK
```

> [!NOTE]
> **通信链路说明**：Phase 1 控制面与流式事件统一经 `Main ↔ Worker (parentPort)` 转发，结构最简洁；若后续多 Tab 并发流式输出出现主进程转发瓶颈，可在不改 `PiDesktopAPI` 的前提下升级为 `MessageChannelMain` 直连 Renderer 与 Worker。

### 1.3 本地数据完全隔离设计（与官网 Pi CLI 零冲突）

Pi-App 采用**彻底隔离**策略，**不读写、也不导入**用户目录下官网 Pi CLI 默认使用的 `~/.pi/agent/`，避免配置删改互相干扰及 OAuth Token 并发写冲突：

| 本地目录 | 职责与文件结构 | Pi SDK 原生绑定方式 |
| :--- | :--- | :--- |
| `models/` | `models.json`（供应商与模型定义）、`auth.json`（API Key 凭证，加入 `.gitignore`）、`models-store.json`（缓存，加入 `.gitignore`）、可选 `meta.json`（备注等 UI 元信息） | `ModelRuntime.create({ modelsPath, authPath, modelsStorePath })` + 运行时 `registerProvider()` / `unregisterProvider()` 热更新 |
| `plugins/` | 应用级双端插件与插件配置（一插件一目录） | 独立 `agentDir` / 自定义 `ResourceLoader` 与 `WorkerPluginHost` |
| `sessions/` | 本地会话历史（Pi 原生树形 `.jsonl`，按工作区隔离，加入 `.gitignore`） | `SessionManager.create / open / list / listAll / forkFrom(..., sessionDir)` 原生接管分支、压缩与恢复 |

- **协议原生支持（无需手写转换）**：`@earendil-works/pi-coding-agent`（底层 `@earendil-works/pi-ai`）原生内置 4 种接口协议——`openai-completions`、`openai-responses`、`anthropic-messages`、`google-generative-ai`。前端下拉选项直接映射这 4 个原生 `api` 值，落盘至 `models/models.json` 即可直接驱动流式对话、Thinking、Tool Calling 与缓存；仅「获取模型列表」与「检测连通性」需在 Worker 层按协议发起轻量 HTTP 探测。
- **开发期与打包期路径约定**：开发期读写项目根目录 `models/`、`plugins/`、`sessions/`；正式打包安装到只读目录（如 `Program Files`）时，生产环境自动切换至 `app.getPath('userData')/{models,plugins,sessions}`（或便携模式读写可执行文件同级目录）。

---

## 2. 「前端先行」开发与无缝联调策略

为了先快速打磨出顺手、高颜值的界面而不被后端细节阻塞，采用 **契约驱动 + Mock Runtime** 架构：

1. **零直接依赖**：前端所有组件与 Zustand Store 只能通过 `src/renderer/src/services/desktop-client.ts` 获取 `PiDesktopAPI` 实例，绝不直接引用 `electron` 或 `@earendil-works/pi-*`。
2. **双模式切换**：
   - **纯浏览器预览模式（`pnpm dev:web`）**：检测到无 `window.piDesktop` 时，自动启用 `MockPiDesktopClient`，支持在普通浏览器中秒开调试全部页面状态。
   - **Electron 联调模式（`pnpm dev`）**：自动注入真实 `window.piDesktop`，前端业务代码 **零改动** 切换为真实 Pi Agent 引擎。
3. **Mock Runtime 内置演示剧本**（覆盖前端所有交互分支）：
   - 多工作区 & 历史会话列表切换；
   - 流式 Thinking 折叠块 + 流式 Markdown + 代码块高亮；
   - `read` / `write` / `edit` / `bash` 四种内置工具的 `running → partialOutput → success/error` 全生命周期；
   - 中途点击 **Abort** 中止生成、运行中 **Steer / Follow-up** 插话排队；
   - Pi Extension 阻塞型弹窗（`confirm` / `select` / `input` / `editor`）与非阻塞 `notify` Toast；
   - 示范插件的自定义 Tool 卡片、右侧插件面板、`/` 斜杠命令与 `plugin.invoke` 交互。

---

## 3. 核心接口契约（待确认）

以下三份文件位于 `src/shared/`，三端共享且 **零 Pi SDK 依赖**。本节确认后即作为前后端并行/先后开发的唯一真源（Single Source of Truth）。

### 3.1 领域模型（`src/shared/models.ts`）

> 设计重点：单条助手消息采用**有序内容块数组 `AssistantBlock[]`**（`thinking` / `text` / `tool_call` 可任意穿插），精确还原 Agent「思考 → 调工具 → 再思考 → 回答」的真实时间线。

```ts
import type { UIRequest } from './protocol'

export type AppTheme = 'light' | 'dark' | 'system'

export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh'

export type SessionStatus =
  | 'idle'
  | 'streaming'
  | 'waiting_ui'
  | 'compacting'
  | 'error'

export interface Workspace {
  id: string
  name: string
  path: string
  createdAt: number
  lastOpenedAt: number
}

export type ProviderApiFormat =
  | 'openai-completions'
  | 'openai-responses'
  | 'anthropic-messages'
  | 'google-generative-ai'

export interface ProviderModelConfig {
  id: string
  name: string
  reasoning: boolean
  contextWindow?: number
  inputModalities?: Array<'text' | 'image'>
  isDefault?: boolean
}

export interface ModelProvider {
  id: string
  name: string
  note?: string
  apiFormat: ProviderApiFormat
  apiKey: string
  baseUrl: string
  models: ProviderModelConfig[]
  createdAt: number
  updatedAt: number
}

export interface ModelInfo {
  provider: string
  providerId?: string
  id: string
  name: string
  reasoning: boolean
  contextWindow?: number
  inputModalities?: Array<'text' | 'image'>
  /** 是否为当前本地 models/ 配置中的默认模型 */
  isDefault?: boolean
}

export interface SessionUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  costUsd?: number
  /** 当前上下文已占用 token 数 */
  contextUsed: number
  /** 当前模型上下文上限 */
  contextWindow: number
}

export interface SessionSummary {
  id: string
  workspaceId: string
  cwd: string
  title: string
  status: SessionStatus
  model?: Pick<ModelInfo, 'provider' | 'id' | 'name'>
  thinkingLevel: ThinkingLevel
  messageCount: number
  updatedAt: number
  createdAt: number
}

export interface Attachment {
  id: string
  kind: 'image' | 'file'
  name: string
  path?: string
  mimeType?: string
  /** 图片预览或内联发送用（可选） */
  dataUrl?: string
  sizeBytes?: number
}

export type ToolCallStatus = 'running' | 'success' | 'error' | 'aborted'

export interface ToolCallBlock {
  type: 'tool_call'
  blockId: string
  toolCallId: string
  toolName: string
  args: Record<string, unknown>
  status: ToolCallStatus
  /** 流式增量输出（如 bash 实时 stdout） */
  partialOutput?: string
  /** 最终结构化或文本结果 */
  result?: unknown
  resultText?: string
  isError?: boolean
  startedAt: number
  endedAt?: number
  /** 供自定义插件渲染器或 Diff 视图使用的扩展元数据 */
  meta?: Record<string, unknown>
}

export interface ThinkingBlock {
  type: 'thinking'
  blockId: string
  content: string
  isStreaming: boolean
  durationMs?: number
}

export interface TextBlock {
  type: 'text'
  blockId: string
  content: string
  isStreaming: boolean
}

export interface ErrorBlock {
  type: 'error'
  blockId: string
  message: string
  code?: string
}

export type AssistantBlock =
  | ThinkingBlock
  | TextBlock
  | ToolCallBlock
  | ErrorBlock

export interface UserMessage {
  id: string
  role: 'user'
  content: string
  attachments?: Attachment[]
  createdAt: number
  /** 标记是否为运行中插话/排队消息 */
  deliveryMode?: 'normal' | 'steer' | 'follow_up'
}

export interface AssistantMessage {
  id: string
  role: 'assistant'
  blocks: AssistantBlock[]
  model?: Pick<ModelInfo, 'provider' | 'id' | 'name'>
  createdAt: number
  completedAt?: number
}

export interface SystemNoticeMessage {
  id: string
  role: 'system'
  kind: 'compaction' | 'info' | 'warning'
  content: string
  createdAt: number
}

export type ChatMessage = UserMessage | AssistantMessage | SystemNoticeMessage

export interface SessionDetail extends SessionSummary {
  messages: ChatMessage[]
  usage: SessionUsage
  /** 当前是否存在挂起的扩展交互请求 */
  pendingUIRequest?: UIRequest | null
  /** 底部状态栏临时文本（来自 Pi 扩展 setStatus） */
  statusText?: string
}

export interface AppSettings {
  theme: AppTheme
  fontSize: 'sm' | 'md' | 'lg'
  sendShortcut: 'enter' | 'mod+enter'
  defaultThinkingLevel: ThinkingLevel
  autoCollapseThinking: boolean
  autoExpandRunningTool: boolean
  enabledPlugins: Record<string, boolean>
  deletedPlugins?: string[]
}
```

---

### 3.2 通信协议与 `window.piDesktop` 契约（`src/shared/protocol.ts`）

> 设计重点：
> 1. 所有推送事件统一带 `seq`（单调递增序号）和 `timestamp`，防止乱序。
> 2. 阻塞型扩展交互（`ui.request` + `ui.respond`）与非阻塞提示（`ui.notify` / `ui.status`）明确分离；会话 `abort` / `dispose` 时由 Worker 主动发 `ui.cancel` 清理前端弹窗。

```ts
import type {
  AppSettings,
  Attachment,
  ModelInfo,
  ModelProvider,
  ProviderApiFormat,
  ProviderModelConfig,
  SessionDetail,
  SessionStatus,
  SessionSummary,
  SessionUsage,
  ThinkingLevel,
  ToolCallStatus,
  UserMessage,
  Workspace
} from './models'
import type { PluginManifest } from './plugin-types'

// ============================================================================
// 1. Extension UI 交互协议（对应 Pi session.bindExtensions({ uiContext })）
// ============================================================================

export type UIRequestPayload =
  | {
      kind: 'confirm'
      title: string
      message: string
      confirmLabel?: string
      cancelLabel?: string
      destructive?: boolean
    }
  | {
      kind: 'select'
      title: string
      message?: string
      options: Array<{ value: string; label: string; description?: string }>
      defaultValue?: string
    }
  | {
      kind: 'input'
      title: string
      message?: string
      placeholder?: string
      defaultValue?: string
      password?: boolean
    }
  | {
      kind: 'editor'
      title: string
      message?: string
      initialText?: string
      language?: string
    }

export interface UIRequest {
  requestId: string
  sessionId: string
  source?: string // 如触发该弹窗的扩展名
  payload: UIRequestPayload
  createdAt: number
}

export type UIResponse =
  | { cancelled: true }
  | { cancelled: false; value: boolean | string }

// ============================================================================
// 2. Worker -> Renderer 规范化事件流（AppEvent）
// ============================================================================

interface EventEnvelope {
  seq: number
  timestamp: number
}

export type SessionEvent = EventEnvelope &
  (
    | { type: 'session.status'; sessionId: string; status: SessionStatus; error?: string }
    | { type: 'session.title'; sessionId: string; title: string }
    | { type: 'message.user'; sessionId: string; message: UserMessage }
    | {
        type: 'turn.start'
        sessionId: string
        messageId: string
        model?: Pick<ModelInfo, 'provider' | 'id' | 'name'>
      }
    | { type: 'turn.end'; sessionId: string; messageId: string; reason: 'done' | 'aborted' | 'error' }
    | {
        type: 'assistant.block.start'
        sessionId: string
        messageId: string
        blockId: string
        blockType: 'thinking' | 'text'
      }
    | {
        type: 'assistant.delta'
        sessionId: string
        messageId: string
        blockId: string
        blockType: 'thinking' | 'text'
        delta: string
      }
    | {
        type: 'assistant.block.end'
        sessionId: string
        messageId: string
        blockId: string
        durationMs?: number
      }
    | {
        type: 'tool.start'
        sessionId: string
        messageId: string
        blockId: string
        toolCallId: string
        toolName: string
        args: Record<string, unknown>
      }
    | {
        type: 'tool.update'
        sessionId: string
        messageId: string
        blockId: string
        toolCallId: string
        partialOutput: string
        /** 'append' 追加流式输出，'replace' 覆盖当前快照 */
        mode: 'append' | 'replace'
      }
    | {
        type: 'tool.end'
        sessionId: string
        messageId: string
        blockId: string
        toolCallId: string
        status: Exclude<ToolCallStatus, 'running'>
        result?: unknown
        resultText?: string
        isError?: boolean
        meta?: Record<string, unknown>
      }
    | { type: 'session.usage'; sessionId: string; usage: SessionUsage }
    | {
        type: 'session.compaction'
        sessionId: string
        phase: 'start' | 'end'
        summary?: string
      }
    | { type: 'ui.request'; sessionId: string; request: UIRequest }
    | { type: 'ui.cancel'; sessionId: string; requestId: string; reason: 'aborted' | 'disposed' | 'timeout' }
    | {
        type: 'ui.notify'
        sessionId?: string
        level: 'info' | 'success' | 'warning' | 'error'
        message: string
        title?: string
      }
    | { type: 'ui.status'; sessionId: string; text: string | null }
    | { type: 'session.error'; sessionId: string; message: string; code?: string }
  )

export type GlobalEvent = EventEnvelope &
  (
    | { type: 'plugin.event'; pluginId: string; event: string; payload: unknown; sessionId?: string }
    | {
        type: 'worker.lifecycle'
        state: 'ready' | 'crashed' | 'restarting'
        message?: string
      }
  )

export type AppEvent = SessionEvent | GlobalEvent

// ============================================================================
// 3. Renderer -> Main/Worker 请求类型
// ============================================================================

export interface CreateSessionRequest {
  workspaceId: string
  cwd: string
  model?: { provider: string; id: string }
  thinkingLevel?: ThinkingLevel
}

export interface SendPromptRequest {
  sessionId: string
  text: string
  attachments?: Attachment[]
}

export interface RuntimeInfo {
  mode: 'electron' | 'mock'
  appVersion: string
  platform: 'win32' | 'darwin' | 'linux' | 'web'
  piSdkVersion?: string
  piConfigDir?: string
  workerState: 'ready' | 'crashed' | 'restarting'
}

// ============================================================================
// 4. Preload 暴露给 Renderer 的总契约（window.piDesktop）
// ============================================================================

export interface PiDesktopAPI {
  app: {
    getInfo(): Promise<RuntimeInfo>
    getSettings(): Promise<AppSettings>
    updateSettings(patch: Partial<AppSettings>): Promise<AppSettings>
    restartWorker(): Promise<void>
  }

  workspace: {
    pickDirectory(): Promise<{ path: string; name: string } | null>
    list(): Promise<Workspace[]>
    add(path: string, name?: string): Promise<Workspace>
    remove(workspaceId: string): Promise<void>
    openInExplorer(targetPath: string): Promise<void>
    openInEditor(targetPath: string, line?: number): Promise<void>
  }

  session: {
    list(workspaceId?: string): Promise<SessionSummary[]>
    create(req: CreateSessionRequest): Promise<SessionDetail>
    get(sessionId: string): Promise<SessionDetail>
    delete(sessionId: string): Promise<void>
    prompt(req: SendPromptRequest): Promise<void>
    steer(sessionId: string, text: string): Promise<void>
    followUp(sessionId: string, text: string): Promise<void>
    abort(sessionId: string): Promise<void>
    setModel(sessionId: string, provider: string, modelId: string): Promise<void>
    setThinking(sessionId: string, level: ThinkingLevel): Promise<void>
    compact(sessionId: string): Promise<void>
  }

  model: {
    /** 列出本项目 models/ 目录中已配置的可用模型（由已配置供应商汇总生成） */
    list(): Promise<ModelInfo[]>
    refresh(): Promise<ModelInfo[]>
  }

  provider: {
    /** 读写本项目 models/ 目录的供应商配置（models.json + auth.json） */
    list(): Promise<ModelProvider[]>
    add(input: Omit<ModelProvider, 'id' | 'createdAt' | 'updatedAt'>): Promise<ModelProvider>
    update(providerId: string, input: Omit<ModelProvider, 'id' | 'createdAt' | 'updatedAt'>): Promise<ModelProvider>
    delete(providerId: string): Promise<void>
    checkConnectivity(providerId: string): Promise<{ ok: boolean; latencyMs?: number; error?: string }>
    fetchModels(providerIdOrDraft: { apiFormat: ProviderApiFormat; baseUrl: string; apiKey: string }): Promise<ProviderModelConfig[]>
  }

  ui: {
    respond(requestId: string, response: UIResponse): Promise<void>
  }

  plugin: {
    list(): Promise<Array<PluginManifest & { enabled: boolean }>>
    setEnabled(pluginId: string, enabled: boolean): Promise<void>
    delete(pluginId: string): Promise<void>
    invoke<TResult = unknown>(pluginId: string, action: string, payload?: unknown): Promise<TResult>
  }

  /** 订阅所有 Worker / Main 推送事件，返回取消订阅函数 */
  subscribe(listener: (event: AppEvent) => void): () => void
}
```

---

### 3.3 双端插件接口（`src/shared/plugin-types.ts`）

> 设计重点：
> 1. 工具参数使用标准 **JSON Schema**，彻底脱离 Pi 内部的 `typebox` 依赖，由 `pi-adapter.ts` 统一转换。
> 2. 插件拥有独立 `manifest.ts`、按插件隔离的 `storage`、前后端 RPC（`invoke`）和主动事件推送（`emit`）。
> 3. 前端插槽涵盖：**自定义工具卡片**、**右侧/左侧面板**、**输入框斜杠命令**、**设置页签**。

```ts
import type { ComponentType } from 'react'
import type { ToolCallBlock } from './models'
import type { AppEvent } from './protocol'

export interface JsonSchemaProperty {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object'
  description?: string
  enum?: Array<string | number | boolean>
  items?: JsonSchemaProperty
  properties?: Record<string, JsonSchemaProperty>
  required?: string[]
  default?: unknown
}

export interface JsonSchemaObject {
  type: 'object'
  properties: Record<string, JsonSchemaProperty>
  required?: string[]
  additionalProperties?: boolean
}

export interface PluginManifest {
  id: string
  name: string
  version: string
  description: string
  author?: string
  defaultEnabled?: boolean
}

// ============================================================================
// Worker 侧插件接口（运行在 utilityProcess）
// ============================================================================

export interface AppToolResult {
  content: string
  details?: unknown
  isError?: boolean
  meta?: Record<string, unknown>
}

export interface AppToolExecutionContext {
  sessionId: string
  cwd: string
  signal: AbortSignal
  /** 向前端实时推送部分进度输出 */
  onProgress: (output: string, mode?: 'append' | 'replace') => void
}

export interface AppToolDefinition {
  name: string
  label: string
  description: string
  parameters: JsonSchemaObject
  execute(args: Record<string, unknown>, ctx: AppToolExecutionContext): Promise<AppToolResult>
}

export interface PluginStorage {
  get<T = unknown>(key: string): Promise<T | undefined>
  set<T = unknown>(key: string, value: T): Promise<void>
  delete(key: string): Promise<void>
}

export interface WorkerPluginContext {
  pluginId: string
  storage: PluginStorage
  emit(event: string, payload: unknown, sessionId?: string): void
  getSessionCwd(sessionId: string): string | undefined
}

export interface WorkerPlugin {
  manifest: PluginManifest
  tools?: AppToolDefinition[]
  actions?: Record<string, (payload: unknown, ctx: WorkerPluginContext) => Promise<unknown>>
  onEvent?: (event: AppEvent, ctx: WorkerPluginContext) => void | Promise<void>
  systemPromptSection?: (cwd: string) => string | undefined
  onActivate?: (ctx: WorkerPluginContext) => void | Promise<void>
  onDeactivate?: () => void | Promise<void>
}

// ============================================================================
// Renderer 侧插件接口（运行在前端页面）
// ============================================================================

export interface RendererPluginContext {
  pluginId: string
  activeSessionId: string | null
  activeWorkspacePath: string | null
  invoke<TResult = unknown>(action: string, payload?: unknown): Promise<TResult>
  onEvent(event: string, handler: (payload: unknown, sessionId?: string) => void): () => void
  notify(message: string, level?: 'info' | 'success' | 'warning' | 'error'): void
  openPanel(panelId: string): void
  /** 向主输入框填入或追加指令 */
  insertPrompt(text: string, autoSubmit?: boolean): void
}

export interface ToolCardProps {
  block: ToolCallBlock
  sessionId: string
  cwd: string
  pluginCtx?: RendererPluginContext
}

export interface PluginPanelProps {
  ctx: RendererPluginContext
}

export interface PluginPanelDefinition {
  id: string
  title: string
  /** lucide-react 图标名或自定义 ReactNode */
  icon: string
  position: 'right' | 'left'
  component: ComponentType<PluginPanelProps>
}

export interface SlashCommandDefinition {
  name: string
  description: string
  usage?: string
  run(args: string, ctx: RendererPluginContext): void | Promise<void>
}

export interface RendererPlugin {
  manifest: PluginManifest
  /** key 为 toolName，命中时替换默认工具卡片渲染 */
  toolRenderers?: Record<string, ComponentType<ToolCardProps>>
  panels?: PluginPanelDefinition[]
  slashCommands?: SlashCommandDefinition[]
  settingsTab?: ComponentType<{ ctx: RendererPluginContext }>
}
```

---

## 4. 前端页面设计与视觉规范（Phase 1A 实施蓝图）

前端采用 **React 19 + Tailwind CSS + Zustand**，整体风格对标 **Linear / Claude Desktop 现代极简工作台（深/浅双主题）**。

### 4.1 三栏工作台布局

```text
┌────────────────────────────────────────────────────────────────────────────┐
│  [Sidebar Toggle]  Workspace / Session Title    [Model ▾] [Thinking ▾] [⚡] [⚙] [Panel] │
├──────────────────┬───────────────────────────────────────┬─────────────────┤
│  Workspaces      │                                       │  Right Drawer   │
│  + 添加目录       │   消息流（居中最大宽度 820px）           │  (可折叠 320px) │
│                  │   ┌─ User Bubble ──────────────────┐  │                 │
│  ▸ Pi-App        │   │ 请帮我检查构建配置               │  │  Tabs:          │
│    • 构建配置排查  │   └────────────────────────────────┘  │  • 上下文/会话信息 │
│    • 插件架构讨论  │                                       │  • 插件面板插槽  │
│  ▸ Notes         │   ▾ Thinking (2.4s) [折叠块]           │    (示例插件)    │
│    • 新建会话     │   ┌─ Tool: read (electron.vite.ts) ┐  │                 │
│                  │   │ ✓ 已读取 48 行 · 点击展开        │  │                 │
│                  │   └────────────────────────────────┘  │                 │
│                  │   Markdown 回答 + Shiki 代码块(复制)   │                 │
│                  │                                       │                 │
│                  ├───────────────────────────────────────┤                 │
│  ──────────────  │  [状态条: Context 18% · Streaming...] │                 │
│  [Mock/Live 标识] │  ┌─────────────────────────────────┐ │                 │
│  [☀/☾]  [设置]   │  │ 输入指令，/ 唤起命令，支持粘贴图片  │ │                 │
│                  │  │ [附件] [/命令]        [停止 / 发送] │ │                 │
└──────────────────┴──┴─────────────────────────────────┴──┴─────────────────┘
```

### 4.2 视觉 Token 与双主题规范

使用语义化 CSS 变量（支持 `light / dark / system` 瞬时切换），后续所有自定义插件面板直接复用，保持视觉高度统一：

| Token | 浅色主题（Light） | 深色主题（Dark） | 用途 |
| :--- | :--- | :--- | :--- |
| `--bg-canvas` | `#FFFFFF` | `#111214` | 主对话区画布 |
| `--bg-sidebar` | `#F7F7F8` | `#16181C` | 左侧栏与右侧抽屉 |
| `--bg-surface` | `#F3F4F6` | `#1D2026` | 卡片、输入框、工具折叠块 |
| `--bg-elevated` | `#FFFFFF` | `#242830` | 悬浮弹层、Dropdown、Dialog |
| `--border-subtle` | `#E5E7EB` | `#2A2E37` | 1px 精致分隔线 |
| `--text-primary` | `#111827` | `#ECEEF2` | 正文与标题 |
| `--text-secondary` | `#6B7280` | `#9CA3AF` | 辅助信息、时间戳、路径 |
| `--accent` | `#4F46E5` | `#6366F1` | 主强调色（聚焦态、发送按钮、选中态） |
| `--status-success` | `#16A34A` | `#22C55E` | 工具执行成功 |
| `--status-warning` | `#D97706` | `#F59E0B` | 等待弹窗确认 / 上下文告警 |
| `--status-danger` | `#DC2626` | `#EF4444` | 错误态 / Abort 停止按钮 |

### 4.3 Phase 1A 前端页面与核心组件清单

1. **AppShell & TopBar**：三栏自适应布局、侧边栏/右抽屉折叠、当前工作区与会话标题、**模型切换器**（按 Provider 分组 + 搜索）、**Thinking Level 切换器**、Token/Context 占比胶囊。
2. **Sidebar（工作区与会话栏）**：添加/切换本地工作区、按工作区折叠会话列表、新建/删除会话、会话运行中呼吸灯状态、底部主题切换与设置入口、运行模式徽章（`Mock` / `Live`）。
3. **ChatView（对话主视图）**：
   - 空态欢迎页（快捷示例卡片 + 当前工作区提示）；
   - 流式消息列表（`rAF` 合批更新、`React.memo` 隔离历史消息、智能滚动贴底 + “回到底部”按钮）；
   - **ThinkingBlock**：默认可折叠，流式思考时自动脉冲展示耗时与摘要；
   - **MarkdownRenderer**：GFM 表格/任务列表 + Shiki 代码块（语言标签、一键复制、流式闭合后再高亮防掉帧）；
   - **ToolCard（默认渲染器 + 插件接管路由）**：针对 `read`、`write`、`edit`、`bash` 做专属摘要头与可折叠输出面板，同时支持按 `toolName` 优先匹配已注册的 `RendererPlugin.toolRenderers`。
4. **Composer（富输入框）**：自适应多行输入、`Enter` / `Ctrl+Enter` 发送切换、`/` 斜杠命令浮层补全（内置 `/clear`、`/compact` + 插件注册命令）、图片/文件附件预览条、流式生成中切换为 **Abort 中止** + **Steer 插话 / Follow-up 排队**。
5. **ExtensionUI（弹窗与通知层）**：完整实现 `confirm` / `select` / `input` / `editor` 模态框（支持键盘 Esc 取消、Enter 确认）与右上角 `notify` Toast 栈。
6. **SettingsModal（设置弹窗）**：
   - **通用设置**：外观主题、对话正文字号、发送快捷键、新会话默认 Thinking 深度；
   - **模型供应商**：
     - 列表视图：顶部 `已添加 · N`（附完全隔离说明）、搜索框与 `+ 添加供应商` 按钮；卡片展示首字母标识、名称、接口格式、模型数量、Base URL（不展示备注标签），右侧提供「检测连通性」符号按钮与 `...` 更多菜单（收拢「编辑供应商」与「删除供应商」，删除带行内二次确认）；
     - 添加/编辑视图：`名称 *`、`备注`、`接口格式`（原生支持 `OpenAI Chat Completions` / `OpenAI Responses` / `Anthropic Messages` / `Google Generative AI` 4 种选项）、`API Key`（带显隐切换）、`Base URL *` 与 `模型配置`（`获取模型列表` + `+ 添加模型`），不含官网链接输入；
   - **插件管理**：列出 `plugins/` 已注册插件、启停开关、挂载插件自定义 `settingsTab`，并在每个插件开关下方提供带行内二次确认的「删除」按钮（删除同步停用并卸载其工具卡片、右侧面板与斜杠命令）；
   - **关于版本**：展示当前 APP 版本号、Pi SDK 目标版本、本地隔离目录与「检查更新」操作。
7. **示范插件占位（`src/plugins/_demo-checklist/`）**：提供 1 个极简完整示范插件（含自定义 Tool 渲染卡片 + 右侧任务清单面板 + `/checklist` 斜杠命令），直接在 Mock 模式下验证整个插件 UI 扩展链路。

---

## 5. 目录规划与分阶段实施路线

### 5.1 最终目录结构

```text
d:\WorkSpace\Pi-App\
├── .gitignore                      # 忽略 node_modules / dist / models/auth.json / models/models-store.json / sessions/
├── .npmrc                          # node-linker=hoisted（规避 pnpm + electron-builder WASM 坑）
├── package.json
├── electron.vite.config.ts         # main(含 worker 第二入口) / preload / renderer
├── models/                         # 独立模型供应商配置目录（与 ~/.pi 完全隔离）
│   ├── models.json                 # Pi SDK 原生供应商与模型定义
│   ├── auth.json                   # Pi SDK 原生 API Key 凭证（不提交 Git）
│   ├── models-store.json           # Pi SDK 模型缓存（不提交 Git）
│   └── meta.json                   # 可选 UI 扩展元信息（备注等）
├── plugins/                        # 独立插件配置与插件目录（与 ~/.pi 完全隔离）
├── sessions/                       # 独立本地会话目录（Pi 原生树形 .jsonl，不提交 Git）
├── docs/
│   └── architecture.md             # 本文档（架构与接口唯一真源）
├── frontend/                       # Phase 1A 纯前端工作台（后续合入或对接 Electron renderer）
├── src/
│   ├── shared/                     # 三端共享契约（零 Pi / Electron 依赖）
│   │   ├── models.ts
│   │   ├── protocol.ts
│   │   └── plugin-types.ts
│   ├── main/                       # Electron 主进程（Phase 1B）
│   │   ├── index.ts
│   │   ├── worker-host.ts
│   │   └── ipc-handlers.ts
│   ├── preload/                    # 安全桥接层（Phase 1B）
│   │   └── index.ts
│   ├── worker/                     # utilityProcess 后台引擎（Phase 1B）
│   │   ├── index.ts
│   │   ├── session-hub.ts
│   │   ├── plugin-host.ts
│   │   └── adapters/
│   │       └── pi-adapter.ts       # ★ 唯一允许 import @earendil-works/pi-* 的文件
│   ├── renderer/                   # React 19 前端应用
│   │   ├── index.html
│   │   └── src/
│   │       ├── main.tsx
│   │       ├── App.tsx
│   │       ├── styles/tokens.css
│   │       ├── services/
│   │       │   ├── desktop-client.ts
│   │       │   └── mock-client.ts  # 完整交互剧本的 Mock Runtime
│   │       ├── stores/             # app / workspace / session / ui / plugin
│   │       ├── plugins/            # RendererPluginRegistry
│   │       └── components/         # Layout / Sidebar / ChatView / ToolCards / Composer / ExtensionUI / Settings
│   └── plugins/                    # 内置示范/个人定制双端插件源码（一插件一目录）
│       ├── registry.ts
│       └── _demo-checklist/
│           ├── manifest.ts
│           ├── worker.ts
│           └── renderer.tsx
```

### 5.2 分阶段交付里程碑

| 阶段 | 目标 | 验收标准 |
| :--- | :--- | :--- |
| **Phase 0（已完成）** | 接口契约与方案定稿 | 确认 `models.ts` / `protocol.ts` / `plugin-types.ts`、完全隔离目录规划及页面布局 |
| **Phase 1A（进行中）** | **纯前端工作台 + Mock Runtime** | 浏览器可运行全部页面、双主题、流式 Markdown/Thinking/Tool 卡片、弹窗、模型供应商管理、插件管理及示范插件面板 |
| **Phase 1B** | **Electron + Worker + Pi SDK 联调** | 接入真实 `@earendil-works/pi-coding-agent@1.10.0`，通过 `ModelRuntime.create({ modelsPath, authPath, modelsStorePath })`、`SessionManager(..., sessionDir)` 与独立 `agentDir` 绑定 `models/`、`plugins/`、`sessions/`（完全隔离 `~/.pi`），对接真实连通性检测与模型列表拉取，Windows 下优雅退出无残留进程 |
| **Phase 2** | 日常主力体验补齐 | 多 Tab 并行会话、基于 `sessions/` 的分支树（Tree View）与会话恢复、高亮 Diff 视图、`@文件` 路径补全 |
| **Phase 3** | 个人插件体系深化 | 插件独立持久化存储与安装/删除落盘 `plugins/`、更多 UI 插槽（消息操作栏/顶栏快捷按钮）、2–3 个实用个人插件落地 |
| **Phase 4** | 工程化加固与打包 | `electron-builder` 安装包（含 WASM `asarUnpack` 与生产环境 `userData` 目录映射）、Worker 崩溃一键恢复、可选远程 `rpc-adapter.ts` |

---

## 6. 关键工程防坑备忘（Phase 1B & 4 执行约束）

1. **防腐层铁律**：除 `src/worker/adapters/` 外，全项目禁止导入任何 `@earendil-works/pi-*` 包（后续可通过 ESLint `no-restricted-imports` 强制约束）。
2. **ESM + WASM 外部化**：`electron.vite.config.ts` 中将 Worker 编译为 `.mjs`，并将 `@earendil-works/pi-*`、`@silvia-odwyer/photon-node`、`quickjs-wasi`、`jiti` 设为外部依赖，打包时加入 `asarUnpack`。
3. **Windows 进程树清理**：窗口关闭时先发 `disposeAll` 等待 3 秒优雅退出；超时后对 Worker PID 调用 `taskkill /PID <pid> /T /F` 兜底，防止 `bash` 子进程残留。
4. **Pi SDK 实际类型校准**：Phase 1B 安装 `@earendil-works/pi-coding-agent@1.10.0` 后，以 `node_modules/@earendil-works/pi-coding-agent/dist/index.d.ts` 的真实导出签名为准实现 `pi-adapter.ts`。
5. **配置完全隔离与打包可写目录**：Worker 启动时严禁依赖默认 `~/.pi/agent/`，必须显式注入 `modelsPath` / `authPath` / `modelsStorePath` / `sessionDir` / `agentDir`；打包安装至只读系统目录时统一切换至 `app.getPath('userData')`（或便携目录），并确保 `models/auth.json`、`models/models-store.json` 与 `sessions/` 始终位于 `.gitignore` 中。
