# PI-Memory（`pi-memory`）内置记忆插件搭建方案

> **目标项目**：Pi Desktop（`Pi-App`）  
> **插件 ID**：`pi-memory`  
> **本地数据目录**：`plugins/pi-memory/`（单文件 SQLite `memory.db` + 配置文件）  
> **参考方案**：移植 [thedotmack/claude-mem](https://github.com/thedotmack/claude-mem) 的核心架构（生命周期事件观察 + 后台异步结构化压缩 + 3 层渐进式披露检索 `search → timeline → get_observations` + 会话启动受控注入），并针对 `Pi-App`（Electron 45 / Node 24 + 多工作区 + 内置模型体系）做深度原生化改造  
> **隔离原则**：**严格双向隔离（纯隔离方案 A）**——仅服务主编程工作区（`desktop`）及可选飞书总控（`feishu`），与 `pi-bot` 插件做到**零读取、零写入、零交叉**

---

## 1. 核心定位与原生化优势

不同于外挂 Docker / PostgreSQL / Bun 守护进程的外部记忆服务，`pi-memory` 作为 `Pi-App` 的**内置双端标准插件**，实现开箱即用的跨会话工程记忆：

1. **零外部运行依赖（已实测验证）**：
   * `Pi-App` 当前运行于 Electron 45（内置 **Node.js v24.23.0**），原生自带 `node:sqlite`（`DatabaseSync`）及完整的 **SQLite FTS5（支持 `trigram` 与 `unicode61` 分词器）**；
   * **无需 Docker、无需 PostgreSQL、无需 Bun、无需 ChromaDB、无需 `better-sqlite3` 原生 C++ 编译**，直接兼容现有 [electron-builder.yml](file:///d:/WorkSpace/Pi-App/electron-builder.yml) Windows NSIS 打包流程。
2. **零重复 API Key 配置**：
   * 后台记忆压缩与会话总结直接复用宿主已有的 `ctx.host.completeText(...)`（[plugin-types.ts](file:///d:/WorkSpace/Pi-App/src/shared/plugin-types.ts#L114-L122)），直接调用用户在 `Pi-App` `models/` 中已配置的任意模型（支持指定轻量快速模型如 Flash / Mini / DeepSeek，强制关闭深度思考以控成本）。
3. **专为 Coding Workbench 优化的 3 层渐进式检索**：
   * 完整保留 `claude-mem` 最精华的 Token 节流设计：`memory_search`（紧凑索引）→ `memory_timeline`（开发脉络）→ `memory_get_observations`（按需拉取全文），避免传统 RAG 动辄注入数千 Token 噪音。
4. **原生 UI 与透明可控**：
   * 在 `Pi-App` 右侧边栏直接提供「记忆面板」，支持按当前工作区/全局浏览、搜索、置顶（Pin）、编辑、手动新增与一键删除，用户始终对“AI 记住了什么”拥有 100% 掌控权。

---

## 2. 总体架构与五道硬隔离防线

### 2.1 系统拓扑

```mermaid
flowchart TB
    subgraph Renderer["Renderer 渲染进程 (React 19)"]
        Panel["右侧记忆面板 (PiMemoryPanel)\n当前工作区 / 全局偏好 / 会话摘要 / 置顶与编辑"]
        Cards["自定义工具卡片\nmemory_search / timeline / get_observations / save"]
        Settings["插件设置页 (PiMemorySettingsTab)\n开关 / 压缩模型 / 预算 / 脱敏规则 / 导出清理"]
        Slash["斜杠命令\n/memory /remember"]
    end

    subgraph Worker["Agent Worker (Electron utilityProcess · Node 24)"]
        Hub["SessionHub\n(传递 source / workspaceId / isSubagent)"]
        Host["WorkerPluginHost\n(工具 scope 过滤 / systemPromptSection / onEvent)"]
        subgraph PiMemory["src/worker/plugins/pi-memory/"]
            Guard["IsolationGuard\n(强校验 source !== 'pi-bot')"]
            Collector["EventCollector\n(监听 turn.end / tool.end，去噪 + 脱敏)"]
            Queue["CompressionQueue\n(持久化队列 + completeText 异步提炼)"]
            Retriever["HybridRetriever\n(FTS5 trigram + unicode61 + 时间衰减 + 可选向量)"]
            Injector["ContextInjector\n(同步组装 ≤ 2,000 tokens 启动摘要)"]
            DB["SqliteMemoryStore\n(node:sqlite · WAL 模式)"]
        end
        PiBot["src/worker/plugins/pi-bot/\n(完全独立本地记忆 · 零交叉)"]
    end

    Disk[("plugins/pi-memory/memory.db")]

    Panel <-->|"plugin.invoke / plugin.event"| Host
    Settings <-->|"plugin.invoke"| Host
    Cards --- Hub
    Slash --> Panel
    Hub <-->|"source: desktop / feishu"| Host
    Host <--> Guard
    Guard --> Collector
    Guard --> Retriever
    Guard --> Injector
    Collector --> Queue
    Queue -->|"ctx.host.completeText"| Host
    Queue --> DB
    Retriever --> DB
    Injector --> DB
    DB <--> Disk
    Hub -.->|"source: pi-bot\n完全绕过 pi-memory"| PiBot
```

### 2.2 五道硬隔离与安全防线

| 隔离维度 | 实现机制 | 效果保证 |
| :--- | :--- | :--- |
| **1. 与 `pi-bot` 双向零互通（核心）** | 所有 `pi-memory` 工具在 `WorkerPluginHost.getActiveTools` 中硬排除 `source === 'pi-bot'`；`systemPromptSection` 与 `onEvent` 入口第一行强校验 `if (source === 'pi-bot') return` | `pi-bot` 既**不能写**、也**不能读** `pi-memory`；`pi-memory` 也绝不采集任何 `pi-bot` 会话或读取 `plugins/pi-bot/` |
| **2. 工作区项目分桶隔离** | 每条项目记忆绑定规范化 `projectKey`（优先 `workspaceId`，并关联标准化 `cwd` 路径）；检索与注入默认仅命中当前 `projectKey` + 显式标记为 `global` 的开发者偏好 | 项目 A 的接口约定、目录结构、Bug 历史绝不会串到项目 B |
| **3. 子会话与侧边询问只读防污染** | `isSubagent === true` 或临时侧边询问（`ephemeral`）仅允许调用只读检索工具（`memory_search` / `memory_timeline` / `memory_get_observations`），**禁止写入与自动采集**；`memory_save` 标记 `scope: 'main_only'` | 子代理大量试错与一次性侧边问答不会污染主记忆库 |
| **4. 防自递归死循环** | 后台压缩使用无会话的 `ctx.host.completeText`（不广播 `turn.end`）；采集器显式忽略所有 `memory_*` 工具调用自身 | 杜绝“记忆检索 → 被当成新事件 → 再次触发压缩”的递归烧 Token |
| **5. 隐私标签与密钥脱敏** | 支持 `claude-mem` 同款 `<private>...</private>` 显式免记标签；入库前经过内置脱敏器清洗 API Key、JWT、Bearer Token、私钥块与 `.env` 凭据 | 敏感凭据与标记为私密的对话片段绝不落盘进 `memory.db` |

---

## 3. 移植 `claude-mem` 的完整数据流设计

```mermaid
flowchart LR
    Ev["主会话事件流\nmessage.user / tool.end / turn.end"] --> Filter["去噪 & 隐私脱敏\n(跳过 pi-bot / subagent / 噪音)"]
    Filter --> Buffer["TurnBuffer\n合并单轮关键信息为 TurnDigest"]
    Buffer --> JobQ[("SQLite pending_jobs\n持久化队列")]
    JobQ --> Worker["异步压缩器 (并发=1)\ncompleteText + JSON 校验"]
    Worker --> Dedupe["去重/合并判定\n近 30 天相似条目防重复"]
    Dedupe --> Obs[("observations + FTS5\n(trigram + unicode61)")]
    Obs -->|"会话空闲/压缩"| Sum[("session_summaries\n会话级接续摘要")]
    Obs -->|"会话启动同步注入 ≤ 2k tok"| Prompt["systemPromptSection"]
    Obs -->|"按需 3 层渐进检索"| Tools["search → timeline → get_observations"]
```

### 3.1 Stage 1：低噪音事件采集（`EventCollector`）

直接订阅 `WorkerPlugin.onEvent(event, ctx)`（无需额外进程间通信），按 `sessionId` 在内存中维护轻量的 `TurnBuffer`：

1. **前置过滤（直接丢弃）**：
   * `session.source === 'pi-bot'`（硬隔离）；
   * 子会话或临时会话（`ephemeral` / `isSubagent`）；
   * 飞书会话若用户在设置中关闭了 `includeFeishu` 则跳过；
   * 工具名为 `memory_*` 的调用记录。
2. **工具调用精简规则（解决 Coding Agent 噪音爆炸）**：
   * `read` / `ls` / `find` / `grep`：仅提取涉及的**文件路径列表**写入 `filesRead`，**绝不保存完整文件内容**；
   * `edit` / `write`：记录文件路径写入 `filesModified`，保留 ≤ 300 字符的变更摘要或参数说明；
   * `bash` / 终端命令：保留命令本身、退出状态以及截断后的关键输出（≤ 600 字符，优先保留报错尾部）；
   * 其余自定义工具：仅记录工具名与 ≤ 300 字符结果摘要。
3. **单轮合批入队（省 Token 的关键）**：
   * 与原版 `claude-mem` 对每次 `PostToolUse` 单独排队不同，`pi-memory` 在 **`turn.end`（且 `reason === 'done'`）** 时，把本轮的「用户问题 + 助手最终回答（截断 ≤ 2,000 字符）+ 精简工具摘要 + 读写文件清单」合并为一条紧凑的 `TurnDigest`；
   * 若本轮既无文件/命令操作、且用户与助手内容总长 < 80 字符（如“好的”“收到”“谢谢”），直接跳过不入队；
   * 经 `redactSecrets()` 与剥离 `<private>...</private>` 后，持久化写入 SQLite `pending_jobs` 表。

### 3.2 Stage 2：后台异步结构化压缩（`CompressionQueue`）

* **串行限流消费**：后台按 `concurrency = 1` 异步消费 `pending_jobs`（启动插件时自动恢复未完成任务），每次压缩前加 `1.5s` 防抖窗口，若同一会话短时间内连续完成多轮则合并批处理，失败自动指数退避（最多重试 3 次，超限标记 `failed` 不阻塞队列）。
* **模型调用策略**：
  * 调用 `ctx.host.completeText({ providerId, modelId, thinkingLevel: 'off', systemPrompt, prompt, maxTokens: 1200, timeoutMs: 30000 })`；
  * 默认引导用户在设置里选择便宜快速的模型（如 Flash / Mini / DeepSeek Chat），未指定时自动跟随当前应用默认模型。
* **结构化提炼 Schema（移植自 `claude-mem` 观察模型）**：

```ts
export type ObservationType =
  | 'decision'     // 架构/技术选型与权衡结论
  | 'bugfix'       // Bug 根因与修复方案
  | 'feature'      // 新增功能与关键实现入口
  | 'refactor'     // 重构原因与新旧结构映射
  | 'discovery'    // 对代码库、第三方库或环境的踩坑发现
  | 'convention'   // 项目编码规范、构建命令、目录约定
  | 'preference'   // 用户跨项目通用个人偏好（自动归入 scope: 'global'）

export interface ExtractedObservation {
  shouldSave: boolean           // 若本轮无长期价值，模型直接返回 false 跳过入库
  scope: 'project' | 'global'   // preference 类归入 global，其余归入当前 project
  type: ObservationType
  title: string                 // ≤ 60 字，一眼看懂核心结论
  subtitle: string              // 一句话补充上下文
  facts: string[]               // 2~5 条原子化事实，每条 ≤ 120 字
  narrative: string             // ≤ 400 字：背景、根因、为什么这样决定
  concepts: string[]            // 3~8 个中英文技术关键词/模块名
  filesRead: string[]
  filesModified: string[]
  importance: 1 | 2 | 3 | 4 | 5 // 1=琐碎, 3=常规有价值, 5=核心架构/强偏好
}
```

* **去重与合并（防止记忆膨胀）**：
  * 入库前先在同 `projectKey` 近 30 天内按 FTS 检索 Top 3 候选；
  * 若存在同 `type` 且标题/文件高度重合（如同一功能的连续微调），直接合并更新 `facts`、`narrative`、`updated_at` 并增加 `hit_count`，而不是新增冗余记录。
* **会话级接续摘要（`SessionSummary`）**：
  * 当某会话产生 ≥ 2 条 Observation，且触发以下任一条件时生成/刷新一条会话摘要：
    1. 收到 `session.compaction`（`phase: 'end'`）事件；
    2. 该会话空闲超过 10 分钟；
    3. 应用退出 / 插件停用前的温和刷盘（带 3 秒超时上限）。
  * 摘要结构：`{ request, investigated, learned, completed, nextSteps }`，专门用于下次打开同一工作区时的快速接续。

### 3.3 Stage 3：中英文双轨检索与 3 层渐进式披露（`HybridRetriever`）

#### 1. 零依赖中英文混合检索策略（`node:sqlite` FTS5）

SQLite FTS5 单一分词器难以同时兼顾中文和英文代码标识符，因此采用**双虚拟表 + 短词回退**策略（已在本机 Electron 45 / Node 24 实测通过）：

1. **`observations_fts_trigram`（`tokenize='trigram'`）**：原生支持任意 ≥ 3 字中文子串模糊匹配（如“记忆隔离”“双向隔离”“打包配置”）及代码子串匹配，**零 CJK 分词扩展依赖**；
2. **`observations_fts_unicode`（`tokenize='unicode61'`）**：负责英文单词、技术缩写、文件名与标识符的精确 BM25 检索；
3. **2 字中文词自动回退**：若查询包含 1～2 字中文词（如“飞书”“打包”），自动追加 `LIKE '%词%'` 候选召回，彻底弥补 `trigram` 最小 3 字符限制；
4. **融合排序打分（RRF + 时效 + 重要度 + 文件命中）**：

$$\text{Score} = w_{\text{fts}} \cdot \text{RRF}_{\text{trigram}+\text{unicode}} + w_{\text{imp}} \cdot \frac{\text{importance}}{5} + w_{\text{rec}} \cdot e^{-\lambda \cdot \Delta t_{\text{days}}} + w_{\text{pin}} \cdot \mathbb{I}(\text{pinned}) + w_{\text{file}} \cdot \mathbb{I}(\text{fileMatch})$$

5. **二期可选轻量语义向量增强**：如需语义同义词召回（如搜“鉴权”命中“OAuth 登录”），直接在 SQLite 新增 `observation_vectors(observation_id, model, dim, vector BLOB)` 存储 `Float32Array`。单工作区几千条记忆在 Node.js 内存做余弦点积耗时 `< 3ms`，依然**零外部向量库依赖**。

#### 2. 暴露给 Agent 的 4 个标准工具

| 工具名 | 所属层级 | Scope | 核心参数 | 返回内容（Token 预算） |
| :--- | :--- | :--- | :--- | :--- |
| `memory_search` | Layer 1 索引层 | `non_bot` | `query`, `type?`, `scope?: 'project' \| 'global' \| 'all'`, `file?`, `dateFrom?`, `limit? (≤20)` | 紧凑表格：`#id \| 类型 \| 日期 \| 标题 \| 涉及文件 \| 预估Token`（~50 tok/条） |
| `memory_timeline` | Layer 2 脉络层 | `non_bot` | `anchorId`, `depthBefore? (默认3)`, `depthAfter? (默认3)` | 围绕锚点前后按时间排序的同项目 Observation 索引 + 关联会话摘要 |
| `memory_get_observations` | Layer 3 详情层 | `non_bot` | `ids: number[]`（单次上限 10 条） | 完整 `title`、`facts`、`narrative`、`filesRead`、`filesModified`、`createdAt` |
| `memory_save` | 显式写入/置顶 | `main_only_non_bot` | `title`, `content`, `type?`, `scope?: 'project' \| 'global'`, `pinned?: boolean` | 立即同步写入 SQLite 并返回新 `#id`（供用户说“记住 XXX”时直接落盘） |

### 3.4 Stage 4：会话启动自动注入（`ContextInjector`）

利用现有同步钩子 `WorkerPlugin.systemPromptSection(cwd, meta)`（直接同步读本地 SQLite，实测耗时 `< 2ms`，**无需改造主对话异步发送链路**），按固定预算（默认 **≤ 6,000 字节 / ~1,800 tokens**）组装注入区块：

```markdown
## 项目与开发者长期记忆（PI-Memory）

### 全局固定偏好（Pinned）
- [#12] 包管理偏好：始终使用 pnpm，不在仓库内混用 npm/yarn
- [#15] 回复风格：优先简洁中文回答，代码修改前先核对现有类型契约

### 当前工作区核心约定（Pinned）
- [#41] 插件隔离约定：pi-bot 与主记忆库严格双向零互通，不可跨源读写

### 近期会话接续摘要（最近 2 次）
- [2026-12-16] 完成了 pi-bot 插件架构方案编写；下一步：搭建内置 pi-memory 插件并验证 node:sqlite FTS5

### 近期关键工程记忆索引（共 10 条，按需展开）
| ID | 日期 | 类型 | 标题 | 关键文件 |
| --- | --- | --- | --- | --- |
| #58 | 12-16 | decision | 采用 Electron 45 内置 node:sqlite FTS5 实现零依赖记忆库 | plugin-host.ts |
| #54 | 12-15 | bugfix | 修复 Windows 环境下子会话取消后 UI 请求残留问题 | session-hub.ts |

> 提示：以上仅为高价值摘要与索引。如需查阅某项历史决策、Bug 根因或时间线脉络，请优先调用 `memory_search` → `memory_timeline` → `memory_get_observations` 按需获取，避免盲目全盘翻找代码。
```

---

## 4. SQLite 数据库表结构设计（`plugins/pi-memory/memory.db`）

启动时自动配置：
* `PRAGMA journal_mode = WAL;`（支持并发读写，避免界面浏览阻塞后台写入）
* `PRAGMA synchronous = NORMAL;`
* `PRAGMA busy_timeout = 3000;`
* `PRAGMA foreign_keys = ON;`

```sql
-- 1. Schema 版本迁移记录
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at INTEGER NOT NULL
);

-- 2. 核心观察记忆表（Observation）
CREATE TABLE IF NOT EXISTS observations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_key TEXT NOT NULL,             -- workspaceId，全局偏好为 '__global__'
  project_path TEXT,                     -- 规范化 cwd 路径（辅助展示与迁移匹配）
  session_id TEXT,                       -- 来源主会话 ID（手动添加可为空）
  source TEXT NOT NULL DEFAULT 'desktop',-- 'desktop' | 'feishu' | 'manual'（绝不含 'pi-bot'）
  scope TEXT NOT NULL DEFAULT 'project', -- 'project' | 'global'
  type TEXT NOT NULL,                    -- decision | bugfix | feature | refactor | discovery | convention | preference
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  facts_json TEXT NOT NULL DEFAULT '[]', -- JSON string[]
  narrative TEXT NOT NULL DEFAULT '',
  concepts_json TEXT NOT NULL DEFAULT '[]',
  files_read_json TEXT NOT NULL DEFAULT '[]',
  files_modified_json TEXT NOT NULL DEFAULT '[]',
  importance INTEGER NOT NULL DEFAULT 3, -- 1..5
  pinned INTEGER NOT NULL DEFAULT 0,     -- 0 | 1（置顶条目优先注入启动上下文）
  archived INTEGER NOT NULL DEFAULT 0,   -- 软删除/归档标记
  hit_count INTEGER NOT NULL DEFAULT 0,  -- 被检索命中的次数
  token_estimate INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_obs_project_time
  ON observations (project_key, archived, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_obs_scope_pinned
  ON observations (scope, project_key, pinned DESC, importance DESC, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_obs_session
  ON observations (session_id, created_at ASC);

-- 3. 会话级接续摘要表
CREATE TABLE IF NOT EXISTS session_summaries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_key TEXT NOT NULL,
  session_id TEXT NOT NULL UNIQUE,
  session_title TEXT NOT NULL DEFAULT '',
  request TEXT NOT NULL DEFAULT '',
  investigated TEXT NOT NULL DEFAULT '',
  learned TEXT NOT NULL DEFAULT '',
  completed TEXT NOT NULL DEFAULT '',
  next_steps TEXT NOT NULL DEFAULT '',
  observation_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sum_project_time
  ON session_summaries (project_key, updated_at DESC);

-- 4. 持久化异步压缩任务队列（防重启丢任务）
CREATE TABLE IF NOT EXISTS pending_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_type TEXT NOT NULL,                -- 'turn_digest' | 'session_summary'
  project_key TEXT NOT NULL,
  project_path TEXT,
  session_id TEXT NOT NULL,
  source TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',-- pending | processing | done | failed
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_jobs_status
  ON pending_jobs (status, created_at ASC);

-- 5. FTS5 双轨全文检索索引（中文 trigram + 英文/标识符 unicode61）
CREATE VIRTUAL TABLE IF NOT EXISTS observations_fts_trigram USING fts5(
  title,
  subtitle,
  facts,
  narrative,
  concepts,
  files,
  content='',
  tokenize='trigram'
);

CREATE VIRTUAL TABLE IF NOT EXISTS observations_fts_unicode USING fts5(
  title,
  subtitle,
  facts,
  narrative,
  concepts,
  files,
  content='',
  tokenize='unicode61 remove_diacritics 2'
);

-- 6. 二期可选：轻量语义向量表（纯 SQLite BLOB，无需外置向量库）
CREATE TABLE IF NOT EXISTS observation_vectors (
  observation_id INTEGER PRIMARY KEY REFERENCES observations(id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  dim INTEGER NOT NULL,
  vector BLOB NOT NULL,                  -- Float32Array 原始字节
  updated_at INTEGER NOT NULL
);
```

> **说明**：FTS5 使用 `content=''`（外置内容模式）并在 `SqliteMemoryStore` 的事务中同步 `INSERT / DELETE` 对应 `rowid = observations.id`，既节省一倍磁盘空间，又方便一键「重建 FTS 索引」。

---

## 5. 前端 UI 与交互设计（`frontend/src/plugins/pi-memory/`）

充分利用现有 [frontend/src/types/plugin.ts](file:///d:/WorkSpace/Pi-App/frontend/src/types/plugin.ts) 提供的 `panels`、`toolRenderers`、`settingsTab` 与 `slashCommands` 插槽，**零修改现有主聊天布局**：

### 5.1 右侧记忆面板（`PiMemoryPanel`，挂载到 `position: 'right'`）

```text
┌────────────────────────────────────┐
│ 🧠 工程记忆             [+ 新增] [↻] │
├────────────────────────────────────┤
│ [当前工作区 (42)] [全局 (8)] [摘要] │
│ [🔍 搜索标题、事实、文件名...      ] │
│ [全部] [决策] [修复] [规范] [偏好]  │
├────────────────────────────────────┤
│ 📌 [规范] 严格双向隔离 pi-bot  #41  │
│    主记忆与 pi-bot 零读零写...      │
│    plugin-host.ts · 12-16  [编辑][×]│
├────────────────────────────────────┤
│ 💡 [决策] 采用 node:sqlite FTS5 #58 │
│    零外部依赖，支持中文 trigram...  │
│    ▸ 展开 4 条事实与背景            │
│    session-hub.ts · 12-16  [📌][×]  │
├────────────────────────────────────┤
│ 状态：空闲 · 队列 0 · 已注入 1.1k/2k│
└────────────────────────────────────┘
```

### 5.2 插件设置页签（`PiMemorySettingsTab`）

* **基础控制**：启用自动观察采集、启用会话启动自动注入、注入预算滑块（默认 `2000` tokens）、是否接入 `feishu` 总控会话（默认开启）。
* **隔离状态声明**：展示固定只读提示条——「`pi-bot` 插件会话已启用双向硬隔离，不会读取或写入本记忆库」。
* **压缩模型设置**：下拉选择 `Pi-App` 中已配置的任意模型（默认「跟随应用默认模型」，强烈建议选择低价快速模型），附「测试压缩模型」按钮。
* **隐私与过滤**：开关自动密钥脱敏、自定义忽略文件路径 glob（如 `*.lock`, `dist/**`）。
* **维护工具**：导出当前工作区记忆为 Markdown、一键重建 FTS 索引、清空当前工作区记忆 / 清空历史失败队列。

### 5.3 工具卡片与斜杠命令

* **自定义工具卡片**：为 `memory_search` / `memory_timeline` / `memory_get_observations` / `memory_save` 提供紧凑折叠胶囊（默认单行展示“检索到 5 条项目记忆”或“已保存置顶记忆 #62”，点击展开详情）。
* **斜杠命令**：
  * `/memory [关键词]`：直接打开右侧记忆面板并填入搜索词；
  * `/remember <内容>`：快捷弹窗或直接写入一条置顶记忆（默认归入当前工作区，前缀 `global:` 归入全局偏好）。

---

## 6. Pi-App 宿主需补齐的最小扩展点清单

为保持低侵入且与 [PI-Bot插件搭建方案.md](file:///d:/WorkSpace/Pi-App/docs/PI-Bot插件搭建方案.md#L302-L313) 的宿主扩展保持一致，仅需做以下 5 处克制改动：

| 涉及文件 | 改动内容 | 说明 |
| :--- | :--- | :--- |
| [src/shared/plugin-types.ts](file:///d:/WorkSpace/Pi-App/src/shared/plugin-types.ts) | 1. `AppToolDefinition.scope` 扩展支持 `'non_bot' \| 'main_only_non_bot'`（与 `pi-bot` 方案中的 `'pi-bot'` 互补）<br>2. `WorkerPluginContext` 增加 `pluginDataDir: string`（指向 `plugins/<pluginId>/`）<br>3. `systemPromptSection` 的 `meta` 补充 `workspaceId?: string` | 为 `pi-memory`（及未来 `pi-bot`）提供统一的数据目录与硬作用域隔离 |
| [src/worker/plugin-host.ts](file:///d:/WorkSpace/Pi-App/src/worker/plugin-host.ts) | 1. `buildContext` 注入 `pluginDataDir: join(this.pluginsDir, pluginId)`<br>2. `getActiveTools` 严格落实 `scope` 校验（遇到 `source === 'pi-bot'` 强制排除 `non_bot` / `main_only_non_bot`）<br>3. 注册内置 `createPiMemoryWorkerPlugin()` | 宿主层兜底保证 `pi-bot` 绝对拿不到记忆工具 |
| [src/worker/session-hub.ts](file:///d:/WorkSpace/Pi-App/src/worker/session-hub.ts) | 1. `sessionMetaForPlugin` 补传 `workspaceId: meta.workspaceId`<br>2. `removeWorkspace` 时广播一个全局事件（如 `workspace.removed`）供插件做可选归档清理 | 让 `pi-memory` 精准识别工作区边界并感知工作区生命周期 |
| [frontend/src/plugins/registry.ts](file:///d:/WorkSpace/Pi-App/frontend/src/plugins/registry.ts) | `ALL_PLUGINS` 注册 `piMemoryPlugin` | 接入右侧面板、工具卡片、设置页与斜杠命令 |
| [electron.vite.config.ts](file:///d:/WorkSpace/Pi-App/electron.vite.config.ts) | 在 `main.build.rollupOptions.external` 中显式补充 `'node:sqlite'`（避免打包器误报内置模块解析警告） | 确保 `pnpm build` 与 `pnpm dist:win` 零告警通过 |

---

## 7. 代码目录规划

```text
src/
├── shared/
│   └── pi-memory-types.ts              # Observation、SessionSummary、Config、检索请求/响应共享类型
└── worker/
    └── plugins/
        └── pi-memory/
            ├── index.ts                # WorkerPlugin 入口（manifest / tools / actions / onEvent / systemPromptSection）
            ├── guard.ts                # 双向隔离守卫（排除 pi-bot / subagent / ephemeral）+ 隐私与密钥脱敏
            ├── sqlite-store.ts         # node:sqlite 封装（WAL、迁移、CRUD、FTS5 trigram + unicode61 维护）
            ├── collector.ts            # 会话事件监听、工具噪音清洗、TurnBuffer 单轮合批入队
            ├── compressor.ts           # pending_jobs 异步消费、completeText 结构化提炼、相似去重、会话摘要
            ├── retriever.ts            # 双轨 FTS5 + 2 字中文回退 + RRF/时效/重要度融合排序 + 3 层检索
            ├── injector.ts             # systemPromptSection 同步上下文预算组装器（≤ 2,000 tokens）
            └── memory-tools.ts         # memory_search / memory_timeline / memory_get_observations / memory_save

frontend/src/plugins/pi-memory/
├── index.tsx                           # RendererPlugin 注册（panels + toolRenderers + settingsTab + slashCommands）
├── components/
│   ├── PiMemoryPanel.tsx               # 右侧工程记忆管理面板（工作区/全局/摘要切换、搜索、置顶、增删改）
│   ├── ObservationEditorModal.tsx      # 手动新增 / 编辑记忆弹窗
│   └── MemoryToolCard.tsx              # 4 个 memory_* 工具的紧凑折叠卡片渲染器
└── settings/
    └── PiMemorySettingsTab.tsx         # 压缩模型、开关、注入预算、隐私脱敏、导出与索引维护设置页
```

---

## 8. 分阶段实施路线与验收标准

### Phase 0：宿主扩展点与 SQLite 地基（预计 0.5 天）
* **任务**：
  1. 补齐 `pluginDataDir`、`workspaceId` 透传、`scope` 过滤规则（含对 `pi-bot` 的硬拦截）以及 `electron.vite.config.ts` 的 `node:sqlite` external 配置；
  2. 实现 `sqlite-store.ts`（建表迁移、WAL、CRUD、FTS5 `trigram` + `unicode61` 双表同步）与 `guard.ts`（`<private>` 剥离 + 密钥脱敏）。
* **验收**：`pnpm typecheck` 与 `pnpm build` 通过；单测验证中英文（含 2 字中文、3 字以上中文、英文驼峰标识符）检索均可准确命中，且 `plugins/pi-memory/memory.db` 在重启后完好持久化。

### Phase 1：3 层渐进检索工具 + 启动自动注入 + 右侧面板 MVP（预计 1 天）
* **任务**：
  1. 落地 `retriever.ts`、`injector.ts` 与 `memory-tools.ts`（`memory_search` / `memory_timeline` / `memory_get_observations` / `memory_save`）；
  2. 落地前端 `PiMemoryPanel`、`ObservationEditorModal`、`MemoryToolCard`、`/memory` 与 `/remember` 命令；
  3. 落地基础 `PiMemorySettingsTab`。
* **验收**：
  * 主会话中说“记住这个项目以后都用 pnpm”可触发 `memory_save` 落盘，右侧面板实时可见；
  * 新建同工作区会话后，系统提示词自动注入置顶规范与近期索引，模型能按 `search → timeline → get_observations` 准确回忆历史内容；
  * 切换到另一工作区，原项目记忆完全不可见；
  * 禁用 `pi-memory` 插件后，右侧面板、工具与提示词注入立即彻底消失。

### Phase 2：后台无感自动采集与压缩队列 + 会话接续摘要（预计 1 天）
* **任务**：
  1. 实现 `collector.ts`（`turn.end` 精简合批 + 工具噪音清洗）与 `compressor.ts`（`pending_jobs` 持久化异步消费、`completeText` JSON 提炼、近 30 天去重合并）；
  2. 实现空闲 10 分钟 / `session.compaction` 触发 `session_summaries` 生成；
  3. 设置页补齐压缩模型选择、队列状态实时推送、导出 Markdown 与重建 FTS 索引。
* **验收**：
  * 完成一轮真实的修 Bug / 改功能对话后，不阻塞主聊天流，数秒后右侧面板自动出现结构化 Observation；
  * 含 `<private>...</private>` 或 `sk-xxx` 测试密钥的对话入库后被正确剔除/脱敏；
  * 连续开发多个会话后，新会话能准确接续上一次的 `completed / nextSteps`；
  * `pi-subagent` 子会话可查记忆但不产生任何自动写入；`pi-bot` 会话（接入后）全链路零读零写。

### Phase 3（可选增强）：轻量本地语义向量召回（预计 0.5～1 天）
* **任务**：
  1. 在 `Pi-App` 设置中支持可选配置 Embedding 模型接口；
  2. 为新老 Observation 异步写入 `observation_vectors`（`Float32Array` BLOB），在 `retriever.ts` 中将余弦相似度并入 RRF 排序。
* **验收**：输入语义相关但字面完全不同的查询（如搜“鉴权机制”命中“JWT 刷新令牌”），能够进入 Top 5 召回，且单次查询总耗时 `< 15ms`。

---

## 9. 关键边界与风险控制

| 风险点 | 应对措施 |
| :--- | :--- |
| **压缩模型返回非严格 JSON** | `compressor.ts` 做容错提取（剥离 Markdown 代码围栏 + 字段默认值兜底），解析失败记入 `attempts` 并最多重试 2 次，绝不影响主进程稳定性 |
| **频繁压缩消耗过多 Token** | 1）强制按 `turn.end` 合批而非每次工具调用压缩；2）过滤短寒暄与纯读取轮次；3）压缩 Prompt 强制 `thinkingLevel: 'off'`；4）支持绑定低价快速模型 |
| **Windows SQLite 文件锁或崩溃恢复** | 启用 `WAL` + `busy_timeout = 3000`；所有 DB 读写集中在唯一 Worker 进程（`utilityProcess`）内，天然单写入进程无跨进程锁竞争；插件 `onDeactivate` 与进程退出时显式执行 `db.close()` |
| **Electron 打包后路径问题** | 所有数据统一落在 `resolveAppPaths().pluginsDir`（[paths.ts](file:///d:/WorkSpace/Pi-App/src/worker/paths.ts#L23)）下的 `plugins/pi-memory/`，绝不写入 `asar` 包内或用户不可控临时目录 |
| **记忆库长期膨胀** | 1）近 30 天相似条目合并去重；2）超过可配上限（如单工作区 2,000 条）时自动归档最旧且 `pinned = 0`、`importance <= 2`、`hit_count = 0` 的冷记忆；3）提供一键清理与导出 |
