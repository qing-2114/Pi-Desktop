# PI-Bot（`pi-bot`）插件搭建方案

> **目标项目**：Pi Desktop（`Pi-App`）  
> **插件 ID**：`pi-bot`  
> **本地数据目录**：`plugins/pi-bot/`（与常规工作区主会话、飞书总控会话彻底隔离）  
> **参考方案**：融合 `OpenMausBot`（四层结构化记忆、Fold 折叠换新、折叠子线程）与 `OpenBot`（UI 线程与底层 Session 解耦、Session Rotation 摘要交接、受控条目上限记忆、空闲回收、几何动态头像）

---

## 1. 产品定位与核心目标

在 Pi-App 现有双端插件体系上，以**可独立启停的插件形式**构建一个参考**飞书「消息 + 机器人」**形态的 **Bots 工作区**，实现以下核心体验：

1. **日常主管 Agent Bot（Chief Bot）**：内置置顶的日常总管 Bot，负责与你日常沟通、帮你创建/配置其他专业 Bot、拉群协作、委派后台任务与汇总汇报。
2. **自定义多 Bot 体系**：像 Grok Bot 一样自由创建、命名 Bot，配置专属提示词（Persona）、**默认模型与思考强度（Thinking Level）**、**是否允许新建子会话调用其他模型完成任务**、可选关联工作区以及 **OpenBot 风格几何动态头像**（或自定义图片）。
3. **飞书风 Bots 工作区与群聊模式**：提供独立的 Bots 视图，支持 1v1 单聊、拉已有 Bot 组建群聊、`@Bot` 定向回复以及多 Bot 自动协作路由（带防刷屏上限）。
4. **定时自动干活 & Muse 式主动发现**：支持 Cron 定时例程（Routines）与低打扰的主动发现巡检（Heartbeat / Discovery），在发现有价值信息或任务完成时，主动发消息推送提醒。
5. **严格隔离的插件级记忆**：所有 Bot 人设、长期记忆、话题笔记和日志统一落在 `plugins/pi-bot/`，**绝不被 Pi-App 常规编程主会话读取或注入**。
6. **与 `pi-im` 飞书插件摸鱼联动**：当 `pi-im` 处于 **摸鱼模式（`presence === 'slacking'`）** 时，`pi-bot` 的主动发现、定时汇报、重要群消息自动通过飞书卡片转发到你的飞书。

---

## 2. 总体架构与隔离防线

### 2.1 系统拓扑

```mermaid
flowchart TB
    subgraph Renderer["Renderer 渲染进程 (React 19 + Zustand)"]
        Nav["侧边栏一级切换：编程工作区 | Bots (带未读角标)"]
        BotsUI["pi-bot 前端工作区 (飞书三栏：会话列表 / 单群聊流 / 右侧详情抽屉)"]
        Avatar["BotAvatar 几何动态 SVG 组件 (响应 idle/thinking/working/unread)"]
    end

    subgraph Main["Main 主进程 (Electron)"]
        Notify["原生桌面 Notification (点击直达对应 Bot 会话)"]
    end

    subgraph Worker["Agent Worker (Electron utilityProcess)"]
        Hub["SessionHub (按 source 严格隔离 desktop / feishu / pi-bot)"]
        Host["WorkerPluginHost (事件总线 + 工具/提示词按 scope 隔离)"]
        subgraph PiBot["src/worker/plugins/pi-bot/"]
            BotMgr["Bot & Group Manager"]
            Runtime["ThreadRuntime (主线程 / 群聊路由 / Fold轮转 / 空闲回收)"]
            MemStore["MemoryManager (plugins/pi-bot/ 物理隔离)"]
            Sched["Routine & Proactive Scheduler (Cron + Muse 巡检门控)"]
        end
        PiIm["src/worker/plugins/pi-im/ (监听 bot.notification，摸鱼时转发飞书)"]
    end

    Nav --> BotsUI
    BotsUI --> Avatar
    BotsUI <-->|"plugin.invoke / plugin.event"| Host
    Host <--> PiBot
    PiBot <-->|"source: 'pi-bot'"| Hub
    PiBot -->|"plugin.event: bot.notification"| Host
    Host -->|"dispatchEvent"| PiIm
    PiBot -->|"notifyDesktop"| Notify
```

### 2.2 四道硬隔离防线（确保不污染主会话）

| 隔离维度 | 实现机制 | 效果保证 |
| :--- | :--- | :--- |
| **1. 常规主会话隔离** | 在 `SessionSource` 中新增 `'pi-bot'`；`pi-bot` 的所有 `tools` 标记 `scope: 'pi-bot'`，`systemPromptSection` 仅在 `meta?.source === 'pi-bot'` 时生效 | 常规编程工作区主会话（`source: 'desktop'`）与飞书总控会话（`source: 'feishu'`）**零读取、零注入** `plugins/pi-bot/` 下任何文件或工具 |
| **2. 会话列表隔离** | `SessionHub.listSessions()` 默认过滤 `source === 'pi-bot'` 的底层运行会话 | 常规工作区左侧会话列表保持干净，不会被 Bot 后台会话和定时子会话刷屏 |
| **3. Bot 之间物理隔离** | 每个 Bot 独立子目录 `plugins/pi-bot/bots/<botId>/`，记忆读写按 `botId` 强校验路径 | Bot A 不会意外读到 Bot B 的私聊记忆或人设 |
| **4. 飞书推送防重复** | `pi-im` 在通用 `turn.end` 处理器中显式跳过 `detail.source === 'pi-bot'`，仅响应 `pi-bot` 主动发出的 `bot.notification` 事件 | Bot 后台静默巡检、内部思考不会误触飞书的“桌面任务完成”推送 |

---

## 3. 单个 Bot 的会话与记忆管理（OpenMausBot + OpenBot 融合方案）

### 3.1 核心原则：UI 连续时间线，底层分轨与轮转

* **用户看到的**：像飞书/Telegram 一样，和某个 Bot 的单聊是**一条从始而终、可无限回看的连续消息流**（保存在 `plugins/pi-bot/chats/<chatId>.jsonl`）。
* **模型实际跑的**：底层 Pi SDK Session 只是可随时轮转、可空闲回收的**执行缓存**，与前端 UI 线程完全解耦。

```mermaid
flowchart LR
    UI["前端飞书式单聊时间线\nchats/dm_<botId>.jsonl"]
    MainSess["活跃主 Pi Session\n(source: pi-bot, 日常对话)"]
    SideSess["一次性 Side Session\n(定时任务 / Muse 巡检 / 委派)"]
    Mem["受控磁盘记忆\nplugins/pi-bot/bots/<botId>/"]

    UI <-->|"日常收发"| MainSess
    MainSess -->|"超阈值或 /new：\n1.提炼记忆 2.摘要交接 3.换新Session"| Mem
    Mem -->|"启动注入 ≤ 8KB"| MainSess
    Mem -->|"只读注入"| SideSess
    SideSess -->|"仅高价值结果投递为\n可折叠卡片"| UI
    SideSess -->|"写入事件摘要"| Mem
```

### 3.2 四类运行机制

1. **主线程 Fold / Session Rotation（折叠轮转，替代无限长会话）**
   * 持续监控当前主 Pi Session 的 `contextUsed / contextWindow`。
   * 当上下文占用达到阈值（默认 **75%**）或用户点击「开启新上下文」/ 输入 `/new` 时，执行 **Rotation**：
     1. **记忆提炼（Silent Extract）**：后台静默调用一次轻量模型，从本轮新增对话中提取值得长期保留的事实/偏好，去重写入该 Bot 的受控记忆库；
     2. **生成交接摘要（History Handoff）**：将近期关键进展浓缩为一段简洁摘要（≤ 1,500 tokens）；
     3. **无缝换新 Session**：销毁旧底层 Pi Session，创建一个全新的 `source: 'pi-bot'` Session，载入 `persona.md + 受控记忆 + 交接摘要`；
     4. **前端无感衔接**：聊天流**不清空历史**，仅在消息流中插入一条浅色分割线 `── 已开启新上下文（记忆已保留）──`。

2. **Routine / Helper / 跨模型子会话（彻底隔离后台与重型任务）**
   * 每次**定时任务（Routine）**、**Muse 主动发现巡检**、**主管委派子任务**，以及 **Bot 自主新建会话调用其他模型完成专项任务**，均在独立的 **Ephemeral Side Session**（`source: 'pi-bot'`）中运行：
     * **跨模型按需协作**：例如某 Bot 默认用轻快便宜的模型做日常对话，遇到深度架构推演、复杂代码重构或读图任务时，可先查询 Pi-App `models/` 中已配置的可用模型，再按需新建一个指定 `provider + modelId + thinkingLevel` 的临时子会话完成攻坚，最后把精炼结果汇总回主对话；
     * **安全与成本护栏**：按 Bot 提供「允许调用其他模型新建子会话」开关与可选模型白名单（默认允许全部已配置模型），强制限制**禁止递归嵌套（`maxSubtaskDepth = 1`）**及单轮最大子会话数（默认 `3`），避免循环烧 Token；
     * **前端可观测与主线无污染**：巡检无发现时静默销毁；跨模型子会话与定时任务完成后，在主聊时间线中以**可折叠子线程卡片**（类似 OpenMausBot 的 Helper Thread，卡片头清晰标注所使用的**模型名、Thinking 强度、耗时与 Token**）呈现，可随时点击展开查看工具调用细节或中途 Abort 中止，同时把精炼摘要补入主线上下文以便无缝追问。

3. **空闲回收与按需唤醒（Idle Release & Wake，借鉴 OpenBot）**
   * 每个 Bot 的底层 Pi Session 在空闲超过 **5 分钟**（可配）后自动释放内存句柄（`disposeSession`），保留持久化会话 ID 与记忆。
   * 当用户发消息、群聊 `@` 到它或定时任务触发时，瞬时按需重建/恢复实例。建十几个 Bot 也不会拖慢 Electron 内存占用。

4. **群聊独立上下文（不与私聊串台）**
   * 每个群聊独立持久化消息流 `plugins/pi-bot/chats/group_<groupId>.jsonl`。
   * 轮到某 Bot 在群里发言时，动态拼装：`该 Bot 的 persona.md + 该 Bot 的受控记忆（≤ 8KB）+ 群资料与成员名单 + 群近期消息窗口（带 [发言人] 标注）`。
   * 私聊与群聊互不污染，但 Bot 在群里依然保持自身人设与长期记忆。

### 3.3 严格隔离的受控分层记忆（全部存于 `plugins/pi-bot/`）

融合 OpenMausBot 的四层结构与 OpenBot 的硬上限约束，每个 Bot 目录下包含：

```text
plugins/pi-bot/
├── config.json                     # 插件全局配置（默认路由模型、免打扰时段、飞书联动开关等）
├── bots.json                       # 所有 Bot 元数据索引（id、名称、头像JSON、角色、模型绑定等）
├── groups.json                     # 群聊列表与成员关系、群路由规则
├── routines.json                   # 定时例程与主动发现规则定义
├── shared/
│   └── user-profile.md             # 仅 pi-bot 内部可选共享的用户画像（绝不注入常规主会话）
├── chats/
│   ├── dm_<botId>.jsonl            # 单聊 UI 连续时间线（含 Fold 分割线、子线程卡片）
│   └── group_<groupId>.jsonl       # 群聊 UI 连续时间线
└── bots/
    └── <botId>/
        ├── persona.md              # [层1] Bot 自定义提示词、职责与行为边界
        ├── memories.json           # [层2] 条目化精选记忆（硬上限：≤256条，单条≤300字，注入≤8KB UTF-8）
        ├── notes/                  # [层3] 按项目/话题拆分的专项笔记（*.md，按需检索加载）
        └── journal.jsonl           # [层4] 追加式近期事件/后台任务摘要日志（仅取最近 N 条）
```

**记忆注入预算控制（避免 Token 失控）**：
* 启动或轮转底层 Session 时，固定预算组装：
  * `persona.md`（全量注入）
  * `memories.json`（按 `pinned` 优先 + 最近访问/置信度排序，**硬截断在 8,192 UTF-8 字节以内**）
  * `journal.jsonl`（最近 10 条摘要，≤ 2KB）
  * `notes/*.md`（仅列出标题索引，Bot 需要时通过 `bot_read_note` 工具按需读取）
* **可视化可控**：前端右侧抽屉直接展示该 Bot 的「记忆卡片列表」，支持手动新增、置顶（Pinned）、编辑、删除与一键清空。

---

## 4. 飞书风 Bots 工作区 UI 与动态头像设计

### 4.1 飞书风三栏布局

在 Pi-App 最左侧（或 Sidebar 顶部）增加一级视图切换：**「工作区」 / 「Bots（带未读红点）」**。切入 Bots 视图后展示：

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│ [编程工作区 | 🤖 Bots (3)]   # 当前聊天标题（单聊/群聊）  [成员/设置] [右抽屉] │
├────────────────────┬────────────────────────────────────┬────────────────────┤
│ Bots 工作区         │  消息时间线 (连续滚动)              │ 详情抽屉 (可折叠)   │
│ [🔍 搜索] [+ 创建]  │                                    │                    │
│                    │  ── 昨日 ──                         │ [概览] [记忆] [例程] │
│ ★ 主管 Bot         │  [头像] 主管 Bot  09:00 [主动发现]   │                    │
│   刚刚 · 帮你看了…  │  ┌──────────────────────────────┐  │ • Bot 头像 (动态)   │
│                    │  │ 🌅 早上好！发现 Pi-App 有 3 个  │  │ • 名称 / 角色       │
│ ── 我的 Bots ──    │  │ 未提交改动，需要我让代码评审    │  │ • 自定义提示词编辑  │
│ ● 代码评审官   [1]  │  │ Bot 帮你先过一遍吗？           │  │ • 默认模型 & 思考强度│
│ ○ 情报研究员        │  │ ▸ 查看后台巡检过程 (Side)     │  │ • 跨模型子会话权限  │
│ ○ 摸鱼早报员        │  └──────────────────────────────┘  │ • 绑定工作区 (可选) │
│                    │                                    │ • 定时与主动发现开关 │
│ ── 群聊 ── [+建群] │  [头像] 我  09:05                   │ • 飞书摸鱼转发开关  │
│ # 每日研报小组 [2]  │  @情报研究员 @代码评审官 帮我看下… │ ── 精选记忆 (18/256)│
│ # 项目攻坚群        │                                    │ 📌 偏好简洁中文回复 │
│                    ├────────────────────────────────────┤ 📌 常用 pnpm 管理   │
│                    │ [@ 呼出Bot] [/new 新上下文] [附件]  │ [+ 添加记忆]        │
│                    │ 输入消息...            [停止 / 发送] │                    │
└────────────────────┴────────────────────────────────────┴────────────────────┘
```

### 4.2 参考 `openbot-hub/openbot` 的动态头像系统

参考 [openbot-hub/openbot](https://github.com/openbot-hub/openbot) 生态的几何动态头像方案（`open-bot-avatar` 思路），在前端插件内实现零依赖纯 SVG 组件 `<BotAvatar />`：

* **头像数据模型（`BotAvatarSpec`）**：
  * 支持两种模式：`mode: 'geometric'`（默认，JSON 驱动 SVG）或 `mode: 'image'`（本地上传图片保存至 `plugins/pi-bot/bots/<botId>/avatar.png`）。
  * 几何模式由紧凑 JSON 配置：`shape`（圆角方块/胶囊/猫耳/幽灵/六边形等）、`palette`（主色/渐变/背景色）、`eyes`（圆眼/弯眼/像素眼/眼镜）、`accessory`（皇冠给主管/天线/耳机/徽章）。
* **实时状态动效联动**：
  * 头像直接订阅 Bot 运行态：`idle`（柔和呼吸 + 偶发眨眼）、`thinking`（眼神上抬 + 思考微光）、`working`（专注微动画 + 工具执行脉动）、`waiting`（等待确认提示点）、`unread`（角标高亮）。
* **创建体验**：新建 Bot 弹窗内置「🎲 随机换一个」和配色/造型/配件快捷选择器，5 秒即可捏出高辨识度队友头像。

### 4.3 创建 / 编辑 Bot 配置项（`CreateBotModal`）

创建或编辑每个 Bot 时支持配置以下核心字段：
* **基础身份**：名称、一句话职责描述、自定义提示词（写入 `persona.md`）、动态几何头像或本地图片；
* **默认模型与思考强度**：
  * `defaultModel`：从 Pi-App `models/` 已配置供应商模型列表中选择（也支持「跟随应用默认模型」）；
  * `defaultThinkingLevel`：`off | minimal | low | medium | high | xhigh | max`；
  * 生效范围：该 Bot 的日常单聊主 Session、群聊发言及默认定时例程。
* **跨模型子会话能力**：
  * `allowCrossModelSubtask: boolean`：是否允许该 Bot 在执行任务时新建临时子会话调用其他模型（默认开启）；
  * `allowedSubtaskModels?: Array<{ provider: string; modelId: string }>`：可选白名单（留空表示可调用 Pi-App 中已配置的全部模型）；
  * `maxSubtasksPerTurn?: number`：单轮最多允许拉起的子会话数量（默认 `3`）。
* **工作区与通知**：可选默认绑定工作区 `defaultWorkspaceId`、是否允许摸鱼时转发飞书 `forwardToFeishu`。

---

## 5. 主管 Agent Bot 与群聊编排

### 5.1 主管 Bot（Chief Bot）与通用 Bot 工具
* 首次启用 `pi-bot` 时自动初始化为置顶默认 Bot（`id: 'chief'`, `isChief: true`），允许改名、改提示词、换头像、改默认模型/思考强度，不可删除。
* **所有 Bot 通用工具（均标记 `scope: 'pi-bot'`，按权限开关挂载）**：
  * `bot_list_models`：查询当前 Pi-App 已配置且允许该 Bot 调用的可用模型列表（返回模型名、是否支持推理、上下文窗口、多模态能力等）；
  * `bot_run_subtask`：当 `allowCrossModelSubtask === true` 时可用——新建一个临时 `Side Session`（`source: 'pi-bot'`, `ephemeral: true`），传入目标 `provider`、`modelId`、`thinkingLevel`、`taskPrompt` 及可选 `cwd` / `readOnly`，执行完成后自动释放子会话并返回精炼结果与用量统计（强制 `maxSubtaskDepth = 1` 防递归）；
  * `bot_memory_write` / `bot_note_read` / `bot_note_write`：读写当前 Bot 自己的记忆与笔记；
  * `bot_notify_user`：主动向用户推送通知（触发未读红点、桌面通知及摸鱼飞书转发）。
* **主管 Bot 专属管理工具（`scope: 'pi-bot'` 且仅 `isChief === true` 挂载）**：
  * `bot_list`：列出当前所有 Bot 的名称、职责、默认模型/思考强度与运行态；
  * `bot_create` / `bot_update`：根据你的口头描述直接创建/修改新 Bot（自动生成提示词、随机几何头像，并可指定默认模型与思考强度）；
  * `bot_delegate`：向指定 Bot 派发任务（在目标 Bot 的 `Side Session` 执行并返回结果）；
  * `group_create` / `group_manage_members`：拉指定 Bot 组建群聊或增删群成员；
  * `routine_create` / `routine_toggle`：给主管或指定 Bot 创建/开关定时任务或主动发现规则。

### 5.2 群聊编排器（Group Orchestrator）
支持从已有 Bot 中任意勾选拉群，群内可随时拉入/移出 Bot。防死循环与防烧 Token 的三层路由策略：

1. **显式 `@` 优先**：消息中包含 `@BotA` 或 `@BotA @BotB`，严格按顺序仅触发被 `@` 的 Bot。
2. **自然发言路由**：未 `@` 任何人时，先用一次低成本 `ctx.host.completeText`（路由 Prompt 仅包含群成员职责摘要 + 最近 6 条消息），输出 JSON `{ speakers: string[], reason: string }`，最多选出 **0～2 个**最合适的 Bot 依次发言（没人需要说话则返回空）。
3. **接力熔断保护**：
   * 群内 Bot 之间允许在发言中 `@` 另一位 Bot 接力协作，但强制受 `maxHops`（默认 **2 轮**，群设置中可调 1～5）限制；
   * 任意时刻用户点击 **停止（Abort）**，立即中断整条群聊调度链。

---

## 6. 定时自动干活 & Muse 式主动发现推送

在 `pi-bot` Worker 侧内置轻量 `BotScheduler`（随 `onActivate` 启动、`onDeactivate` 清理全部 timer，重启后从 `routines.json` 自动恢复）：

### 6.1 两类触发器

| 类型 | 典型场景 | 执行方式 | 输出策略 |
| :--- | :--- | :--- | :--- |
| **定时例程（`routine`）** | 每天 09:00 汇总关联仓库昨日 Git 提交；每周五 17:00 生成周报草稿；每 2 小时抓取关注列表更新 | 到点启动目标 Bot 的独立 **Side Session** 执行指令与工具 | 执行完毕后必投递一条结果卡片到对应单聊/群聊 |
| **主动发现（`proactive` / Muse 模式）** | 定期巡检工作区未提交/阻塞事项、翻看近期记忆中的待办/截止日、根据关注主题主动寻找灵感或异常并找你聊 | 按配置间隔（如每 60～180 分钟）跑一次低成本 **Side Session** 探测 | 经过**防打扰门控**后，仅高价值发现才以自然口吻主动发消息 |

### 6.2 防打扰门控（Muse 体验的关键）
为了让“主动推送”像贴心同事而不是烦人弹窗，主动发现必须通过 4 道闸门：
1. **价值评分门控**：巡检结束前由模型自评 `{ worthNotifying: boolean, score: 1-10, urgency: 'low' | 'normal' | 'high', summary, message }`，低于阈值（默认 `score < 7`）直接静默丢弃；
2. **冷却时间（Cooldown）**：同一 Bot 的同主题主动推送至少间隔 `cooldownMinutes`（默认 120 分钟）；
3. **每日配额（Daily Cap）**：每个 Bot 每日主动打扰次数上限（默认 3～5 条，可配）；
4. **勿扰时段（Quiet Hours）**：例如 `23:00 - 08:30` 期间仅静默写入聊天流，不弹系统通知也不推飞书（除非紧急度为 `high` 且用户开启紧急穿透）。

---

## 7. 与飞书插件（`pi-im`）的摸鱼联动设计

充分利用 Pi-App 现有的 `SessionHub.emit → WorkerPluginHost.dispatchEvent` 机制，实现**事件解耦、零循环依赖**的插件联动。

### 7.1 通知事件契约
当 `pi-bot` 产生需要提醒用户的消息时（定时任务完成、Muse 主动发现通过门控、后台委派完成、群聊中被点名汇报或任务异常），统一发送标准事件：

```ts
// pi-bot Worker 侧触发
ctx.emit('bot.notification', {
  notificationId: string,
  botId: string,
  botName: string,
  chatId: string,                   // 'dm_<botId>' | 'group_<groupId>'
  chatType: 'dm' | 'group',
  chatTitle: string,                // Bot 名或群聊名
  kind: 'proactive' | 'routine' | 'delegation' | 'group_update' | 'error',
  urgency: 'low' | 'normal' | 'high',
  title: string,                    // 简短标题
  summary: string,                  // 推送正文摘要（≤ 600 字）
  forwardToFeishu: boolean,         // 受该 Bot / 规则的“摸鱼时转发飞书”开关控制
  timestamp: number
})
```

### 7.2 `pi-im` 侧响应逻辑（[src/worker/plugins/pi-im/index.ts](file:///d:/WorkSpace/Pi-App/src/worker/plugins/pi-im/index.ts)）
1. **屏蔽原始内部会话噪音**：在现有 `turn.end` 处理逻辑前加一行守卫：
   ```ts
   if (detail.source === 'pi-bot') return
   ```
2. **监听 `pi-bot` 通知事件**：在 `pi-im` 的 `onEvent` 中新增分支：
   * 命中 `event.type === 'plugin.event' && event.pluginId === 'pi-bot' && event.event === 'bot.notification'`；
   * 校验条件：
     * `payload.forwardToFeishu === true`；
     * `config.presence === 'slacking'`（**处于摸鱼模式**，或未来支持用户勾选“紧急通知无视模式强制转发”）；
     * `larkClient` 已连接且已绑定 `boundChatId` / `boundOpenId`；
     * 经过简单去重与频控（如 60 秒内合并突发通知）。
   * **推送飞书卡片**：复用现有的 `sendFeishuCard`，样式区分为：
     * 主动发现：`✨ 主动发现 · <Bot名>`（紫色/靛蓝顶栏）
     * 定时汇报：`⏰ 定时完成 · <Bot名>`（蓝色顶栏）
     * 群聊动态：`💬 群聊通知 · <群名>`（青色顶栏）
     * 执行异常：`⚠️ Bot 异常 · <Bot名>`（红色顶栏）
   * **可选上下文衔接（二期增强）**：把通知摘要追加到 `pi-im` 的待读通知上下文（注意**仅传摘要文本，绝不读取 `plugins/pi-bot/` 记忆文件**），让你在飞书里回复时能知道刚才哪个 Bot 发了什么提醒；后续还可支持在飞书里直接通过 `/bot <Bot名> <内容>` 隔空给对应 Bot 下达指令。

---

## 8. Pi-App 宿主需补齐的最小扩展点清单

为保证 `pi-bot` 作为标准插件干净接入（禁用即完全隐藏，不侵入原工作台代码），宿主仅需做以下 5 处克制的通用扩展：

| 涉及文件 | 改动内容 | 说明 |
| :--- | :--- | :--- |
| [src/shared/models.ts](file:///d:/WorkSpace/Pi-App/src/shared/models.ts) | `SessionSource = 'desktop' \| 'feishu' \| 'pi-bot'` | 正式区分 `pi-bot` 底层会话来源 |
| [src/shared/plugin-types.ts](file:///d:/WorkSpace/Pi-App/src/shared/plugin-types.ts) | 1. `AppToolDefinition.scope?: 'all' \| 'feishu' \| 'pi-bot'`<br>2. `WorkerPluginHostAPI` 补充：`createSession` 支持 `source` / `customSystemPrompt` / `ephemeral`；新增 `disposeSession(sessionId)`、`compactSession(sessionId)`、`notifyDesktop(payload)`<br>3. `WorkerPluginContext` 提供 `pluginDataDir: string`（指向 `plugins/<pluginId>/`） | 给插件提供完整、隔离的 Bot 生命周期与通知能力 |
| [src/worker/session-hub.ts](file:///d:/WorkSpace/Pi-App/src/worker/session-hub.ts)<br>[src/worker/plugin-host.ts](file:///d:/WorkSpace/Pi-App/src/worker/plugin-host.ts) | 1. `listSessions` 默认过滤 `source === 'pi-bot'`<br>2. `getActiveTools` / `getSystemPromptSections` 严格校验 `scope === 'pi-bot'` 仅对 `source === 'pi-bot'` 生效<br>3. `WorkerPluginHost` 注册 `createPiBotWorkerPlugin()` | 落实现实隔离防线，确保常规主会话零读取 `pi-bot` 数据 |
| [src/main/ipc-handlers.ts](file:///d:/WorkSpace/Pi-App/src/main/ipc-handlers.ts)<br>[src/preload/index.ts](file:///d:/WorkSpace/Pi-App/src/preload/index.ts) | 透出原生 `Notification` 推送与点击回调（点击通知时激活主窗口并广播导航事件跳到对应 Bot 会话） | 支撑桌面端 Muse 式主动提醒 |
| [frontend/src/types/plugin.ts](file:///d:/WorkSpace/Pi-App/frontend/src/types/plugin.ts)<br>[frontend/src/plugins/registry.ts](file:///d:/WorkSpace/Pi-App/frontend/src/plugins/registry.ts)<br>[frontend/src/App.tsx](file:///d:/WorkSpace/Pi-App/frontend/src/App.tsx)<br>[frontend/src/components/Sidebar/Sidebar.tsx](file:///d:/WorkSpace/Pi-App/frontend/src/components/Sidebar/Sidebar.tsx) | 在 `RendererPlugin` 新增通用 `mainViews?: PluginMainViewDefinition[]`（含 `id`、`label`、`icon`、`badgeCount`、`component`），`App.tsx` 根据 `activeMainViewId` 在默认编程工作台与插件主视图间切换 | 通用插件主视图插槽，飞书风 Bots 工作区直接挂载于此 |

---

## 9. 代码目录规划

```text
src/
├── shared/
│   └── pi-bot-types.ts                 # Bot、AvatarSpec、Group、Routine、MemoryItem、ChatMessage 共享类型
└── worker/
    └── plugins/
        └── pi-bot/
            ├── index.ts                # WorkerPlugin 入口（actions、tools、onActivate/onDeactivate）
            ├── storage.ts              # plugins/pi-bot/ 读写封装（原子写、jsonl 追加、路径越界校验）
            ├── memory-manager.ts       # 四层记忆管理（8KB 预算裁剪、256 条上限、静默提炼）
            ├── thread-runtime.ts       # 单聊主线程、Fold/Rotation 轮转、跨模型 Side Session、空闲回收
            ├── group-orchestrator.ts   # 群聊 @ 路由、轻量自动路由、maxHops 熔断
            ├── scheduler.ts            # Cron / Interval 定时例程与 Muse 主动发现巡检 + 防打扰门控
            └── bot-tools.ts            # Bot 通用工具（bot_list_models/bot_run_subtask/记忆）与主管专属工具（均 scope: 'pi-bot'）

frontend/src/plugins/pi-bot/
├── index.tsx                           # RendererPlugin 注册（mainViews + settingsTab + slashCommands）
├── pi-bot-store.ts                     # Zustand 状态（bots、groups、unreadCounts、流式消息、运行态）
├── components/
│   ├── BotAvatar.tsx                   # 参考 openbot-hub/openbot 的零依赖动态几何 SVG 头像组件
│   ├── AvatarEditor.tsx                # 头像随机生成 / 配色造型微调 / 本地上传编辑器
│   ├── BotsWorkspace.tsx               # 飞书风三栏主容器
│   ├── BotChatList.tsx                 # 左栏：主管置顶、Bot 列表、群聊列表、未读红点、搜索与新建入口
│   ├── BotChatPane.tsx                 # 中栏：单聊/群聊消息流、Fold 分割线、折叠子线程卡片、@Bot 输入框
│   ├── BotDetailDrawer.tsx             # 右栏：人设编辑、精选记忆卡片管理、定时与主动发现规则、群成员管理
│   ├── CreateBotModal.tsx              # 创建/编辑 Bot 弹窗（名称、提示词、头像、默认模型/思考强度、跨模型子会话权限、工作区）
│   └── CreateGroupModal.tsx            # 飞书风拉人建群弹窗
└── settings/
    └── PiBotSettingsTab.tsx            # 插件全局设置（默认路由模型、免打扰时段、摸鱼转发飞书策略）
```

---

## 10. 分阶段实施路线与验收标准

### Phase 0：宿主通用插槽与隔离地基（预计 0.5～1 天）
* **任务**：
  1. 扩展 `SessionSource` 与 `AppToolDefinition.scope` 加入 `'pi-bot'`，在 `SessionHub` / `WorkerPluginHost` 落实严格隔离；
  2. 为 `WorkerPluginHostAPI` 补齐 `disposeSession`、`compactSession`、`notifyDesktop` 及 `createSession` 扩展参数；
  3. 为前端补齐通用 `mainViews` 插槽与一级切换导航；
  4. 为 `pi-im` 加上 `detail.source === 'pi-bot'` 跳过守卫与 `bot.notification` 监听入口。
* **验收**：开启/关闭 `pi-bot` 插件时导航入口即时出现/消失；常规编程主会话完全看不到 `pi-bot` 的任何工具、会话或提示词。

### Phase 1：飞书风工作区 + 主管 Bot + 创建自定义 Bot + 动态头像 + 隔离记忆（预计 2～3 天）
* **任务**：
  1. 完成 `plugins/pi-bot/` 存储层与四层受控记忆管理器（≤ 256 条 / ≤ 8KB 注入预算）；
  2. 实现 `BotAvatar` 几何动态 SVG 组件（支持 `idle` / `thinking` / `working` / `unread` 态）与创建/编辑 Bot 弹窗（支持选定默认模型、思考强度及「允许新建子会话调用其他模型」权限）；
  3. 落地飞书风 Bots 工作区（主管 Bot 置顶 + 自定义 Bot 单聊 + 右侧人设与记忆管理抽屉）；
  4. 实现单聊主线程的 **Fold / Rotation 轮转**（自动 & `/new` 手动）、**5 分钟空闲自动回收**，以及 `bot_list_models` + `bot_run_subtask` 跨模型子会话工具与折叠子线程卡片。
* **验收**：可自由新建多个不同默认模型与思考强度的 Bot 并单聊；开启跨模型权限的 Bot 可按需新建子会话调用其他模型解题并以折叠卡片回传结果；触发 `/new` 或上下文满后前端聊天流不断裂且 Bot 仍记得记忆条目；右侧抽屉可直接增删记忆；常规工作区主会话零污染。

### Phase 2：群聊模式 + 主管跨 Bot 委派（预计 1.5～2 天）
* **任务**：
  1. 实现拉已有 Bot 建群、群成员增删、群内 `@Bot` 自动补全；
  2. 落地 `GroupOrchestrator`（显式 `@` 定向 + 轻量自动发言路由 + `maxHops` 熔断 + Abort 中止）；
  3. 为主管 Bot 接入 `bot_create`、`bot_delegate`、`group_create` 等专属工具，实现“一句话让主管建 Bot / 派活 / 建群”。
* **验收**：群聊中 `@某Bot` 精准回复，不 `@` 时仅相关 Bot 发言且不会无限互回；主管 Bot 可通过 Side Session 向专业 Bot 委派任务并回传结果。

### Phase 3：定时自动干活 + Muse 式主动发现 + 飞书摸鱼联动（预计 2 天）
* **任务**：
  1. 实现 `BotScheduler`（Cron / Interval 定时例程 + Muse 主动发现周期巡检），全部在独立折叠 Side Session 中运行；
  2. 落地防打扰门控（价值评分、冷却时间、每日上限、勿扰时段）；
  3. 打通**三重通知通道**：Bots 视图未读红点 + Electron 原生桌面通知（点击跳转）+ `pi-im` **摸鱼模式（`slacking`）自动飞书卡片转发**。
* **验收**：定时任务到点在后台完成并推送可展开卡片；巡检无价值时静默不打扰，有价值时主动推送；切换到「摸鱼」状态后，Bot 主动发现与定时汇报自动以卡片送达飞书，切回「工作」状态后自动停止打扰飞书。
