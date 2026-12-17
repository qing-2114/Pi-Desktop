<div align="center">

# Pi Desktop

**基于 Pi Coding Agent 构建的桌面端 AI 编码工作台与多智能体协作平台**

[![Release](https://img.shields.io/github/v/release/qing-2114/Pi-Desktop?style=flat-square&color=3b82f6)](https://github.com/qing-2114/Pi-Desktop/releases)
[![Electron](https://img.shields.io/badge/Electron-45-47848F?style=flat-square&logo=electron&logoColor=white)](https://www.electronjs.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Platform](https://img.shields.io/badge/Platform-Windows%20x64-0078D6?style=flat-square&logo=windows&logoColor=white)](https://github.com/qing-2114/Pi-Desktop/releases)

</div>

---

**Pi Desktop** 是一款面向开发者与重度 AI 工作流用户的桌面客户端，底层由 [`@earendil-works/pi-coding-agent`](https://github.com/earendil-works/pi-coding-agent) 驱动，采用 **Electron + UtilityProcess 独立 Worker + React 19 + 双端插件架构**。

它不仅提供流畅的多模型对话与本地代码读写执行能力，还集成了**右侧全功能工作台**（文件预览 / Git Diff / 侧边并行会话 / 内置浏览器 / 集成终端）、**可扩展双端插件体系**（Pi-Bot 团队、浏览器自动化控制、免 TUN 系统代理、工程记忆、多 Agent 协作、飞书 IM 远程助理、图像生成、多源优先级联网搜索与网页/PDF 阅读），并支持**系统托盘常驻**与 **GitHub Releases 静默检查与自动更新**。

---

## 界面展示

> 以下展示均截取自纯前端 Mock 预览模式，不包含任何真实密钥或个人数据。

### 主工作台（深色模式 / 浅色模式）

左侧支持工作区项目分组、多会话管理、「工作区 / Bots」视图切换与飞书「工作｜摸鱼」状态栏；中间支持流式 Markdown、思考过程折叠、自定义工具卡片与多 Agent 实时进度徽章；右侧集成文件树、代码/图片/PDF 预览、Git、侧边会话、内置浏览器、集成终端与工程记忆面板。

![Pi Desktop 深色主界面](docs/assets/main-dark.png)

![Pi Desktop 浅色主界面](docs/assets/main-light.png)

### 插件管理与动态设置扩展

每个内置功能均以双端插件形式解耦：在「插件管理」中启用插件后，设置栏会动态出现对应配置页，同时向 Pi Agent 暴露该插件的工具；停用插件后，对应设置页与 Agent 工具会同步隐藏。

![插件管理](docs/assets/settings-plugins.png)

### 多模型供应商配置

统一管理多家模型接口，支持一键拉取远端模型列表、连通性测试、上下文窗口与 Thinking 思考等级映射配置。

![模型供应商配置](docs/assets/settings-models.png)

### 多源优先级联网搜索插件

支持配置多个搜索 API，并通过**拖拽排序**实时设定调用优先级；当高优先级搜索源超时、报错或额度耗尽时，自动按顺位降级切换至下一可用搜索源。

![联网搜索多源优先级配置](docs/assets/settings-web-search.png)

---

## 核心特性

### 1. 多协议模型管理与推理深度控制
- 支持四大主流 API 协议：**OpenAI Responses**（默认）、**OpenAI Chat Completions**、**Anthropic Messages**、**Google Generative AI**。
- 内置主流模型参数预设（上下文长度、最大输出、图像多模态能力与 Thinking 思考等级映射），并支持一键从接口拉取模型与连通性检测。
- 对话输入框内置模型切换器、Thinking 思考深度控制、附件/图片粘贴与完整斜杠命令体系（支持会话分支树查看、会话克隆/分叉、HTML/JSONL 导入导出、上下文压缩），工具调用结果亦支持多模态图片内容块回传。

### 2. 一体化右侧工作台与高效交互
- **工作区项目管理**：侧边栏项目支持右键菜单，一键在系统资源管理器打开、批量归档全部会话或移出工作区。
- **文件树与多格式预览**：浏览工作区文件并直接预览代码（Shiki 语法高亮）、Markdown、图片与 PDF。
- **Git 面板**：实时查看分支、工作区变更、暂存/未暂存 Unified Diff 及分支切换。
- **上下文侧边会话（Side Inquiry）**：在不打断主对话上下文的前提下，临时开启侧边子会话快速查错或追问，同样支持拖拽与剪贴板附件。
- **右键菜单、划词引用与拖拽附件**：主会话与侧边会话统一支持自定义右键菜单（复制 / 剪切 / 粘贴）、选中任意回复或代码片段一键划词引用至主/侧边输入框，以及文件/图片拖拽与剪贴板粘贴。
- **内置浏览器 & 集成终端**：在应用内直接预览本地前端页面（被 AI 自动化调试时顶部展示状态横幅并支持一键断开）并运行多标签集成终端。
- **全局个性化指令（`AGENTS.md`）**：可视化编辑 `AGENTS.md`，保存后自动注入工作区（Code Agent）会话的系统提示词（与 Bots 团队彻底隔离）。

### 3. 系统托盘常驻与单实例运行
- 点击窗口关闭按钮或 `Alt+F4` 默认隐藏到 Windows 系统托盘，后台 Agent Worker、定时任务、飞书长连接与终端会话持续运行。
- 支持单实例唤醒：隐藏到托盘时再次启动应用，直接恢复已有主窗口。
- 仅通过托盘右键菜单「退出 Pi Desktop」执行优雅清理并完全结束进程。

### 4. GitHub Releases 自动更新与数据隔离
- 集成 `electron-updater`，支持启动延迟检查与每 6 小时后台静默轮询 GitHub Releases；发现新版本时在侧边栏设置入口与「关于版本」页签显示红点提醒，支持一键查看更新日志、下载进度并重启自动覆盖安装。
- 打包版数据完全独立存放于用户主目录下的 `~/.pi_desktop`（Windows 为 `%USERPROFILE%\.pi_desktop`），覆盖升级与重装均不会丢失已有模型、插件、Skills 与会话数据；从旧版 `%APPDATA%\pi-desktop` 升级时会在首次启动自动无损迁移并保留旧目录备份。

### 5. 分域 Skills 体系与 `.agents/skills` 兼容
- 数据目录下的 `skills/` 按职责划分为三个子目录：**`code-agent/`**（仅工作区）、**`bots/`**（仅 Bots 团队）、**`general/`**（通用，工作区与 Bots 共同接入）。
- **工作区（Code Agent）** 在加载 `skills/code-agent/` 与 `skills/general/` 的同时，原生兼容 **项目级 `<project>/.agents/skills`**（向上检索至 Git 根目录）与 **全局 `~/.agents/skills`**；同名 Skill 按 `项目 .agents/skills > skills/code-agent > skills/general > 全局 ~/.agents/skills` 优先级生效。
- **Bots 智能体团队** 严格只加载 `skills/bots/` 与 `skills/general/`，避免与编码工作区 Skill 互相干扰。
- **开箱内置通用 Skill**：默认预置 `writing-for-agents`（位于 `skills/general/writing-for-agents/`，含 `SKILL.md` 与 `SKILL-MECHANICS.md`），安装后首次启动自动释放，支持 `/skill:<name>` 斜杠调用与 `/reload` 热重载。

---

## Pi-Bot 智能体团队（`pi-bot`）

点击侧边栏顶部 **`工作区 | Bots`** 即可切入独立的飞书风格 **Bots 智能体团队工作区**，把零散的日常事务、深度调研、多角色讨论与定时巡检交给专属 AI 团队协作完成：

![Pi-Bot 智能体团队与群聊接力协作](docs/assets/bots-workspace.png)

- **内置「主管 Bot（Chief）」全权团队编排**
  - 默认自带「日常主管 Bot」，除常规对话外，内置完整的 Bot / 群聊 CRUD、定时例程、事件触发器管理以及跨会话消息投递工具。
  - 可以直接用自然语言让主管帮你创建/调整专业成员（如架构师、调研员、产品经理、文案审校）、自动建群编排，并接收各成员完成后的主动汇报与跨群同步。
- **独立系统提示词与全工具能力**
  - **彻底脱离 Coding Agent 底层提示词**：Bot 会话直接使用专属的 Bot 系统提示词（人设、用户画像、长期记忆、笔记索引、近期日志、交接摘要与工具规则）作为顶层提示词，关闭工作区 `AGENTS.md` / `CLAUDE.md` 自动加载，并与工程记忆（`pi-memory`）、多代理调度（`pi-subagent`）完全硬隔离；应用重启或空闲唤醒后自动重载最新人设与记忆。
  - **自然分段流式气泡交互**：Bot 聊天窗隐藏内部思考与工具调用折叠噪音，支持在单轮多段回复中自动按文本块拆分为多条自然气泡实时流式呈现。
  - 支持 **9 种几何外形 × 11 种眼神 × 7 种配饰**的动态 SVG 头像（也支持自定义图片头像），并支持置顶与未读角标提醒。
  - 所有 Bot 会话（含单聊、群聊、定时例程、主动发现与事件触发）均开放本地文件读写、终端命令、`web_search` / `fetch_content` 联网阅读、`generate_image` 图像生成、`browser_*` 浏览器自动化及飞书消息/媒体推送（`im_send_message` / `im_send_image` / `im_send_file`）能力，自动继承免 TUN 系统代理，并支持在专属临时目录按需编写临时脚本并自动清理，同时接入 `skills/bots/` 与 `skills/general/` 技能库。
  - 每个 Bot 独立绑定人设（`persona.md`）、默认模型、Thinking 深度与默认关联工作区。
- **三种群聊协作模式 + 共享产物区（Group Artifacts）**
  - **接力模式（`relay`）**：成员按角色分工自动接力推进，支持 `@成员` 高亮与精准点名。
  - **圆桌模式（`roundtable`）**：围绕同一议题由群内所有成员依次发表独立意见，适合方案评审与头脑风暴。
  - **仅 @ 触发模式（`mention_only`）**：仅当被显式 `@` 时才发言，避免多人闲聊刷屏。
  - **共享产物区**：群内所有 Bot 可通过 `group_artifact_list / read / write` 共同读写结构化文档（如 `brief.md`、`draft.md`、`final.md`），沉淀团队最终交付物。
- **四层隔离记忆与自动上下文折叠交接**
  - 与代码区的「工程记忆（`pi-memory`）」严格双向硬隔离，每个 Bot 独立维护四层记忆：**人设（`persona.md`）+ 长期记忆（`memories.json`）+ 每日日志（`journal.jsonl`）+ 共享用户画像（`user-profile.md`）**。
  - 当会话上下文接近阈值（默认 75%）自动折叠换窗时，会生成交接摘要（`handoffSummary`）平滑注入新会话，保持长期连续性。
- **定时例程（Routine）、主动发现（Muse）与事件触发器（Event Triggers）**
  - 支持配置 **`routine`（定时必执行）**（如每日简报、定时巡检）、**`proactive`（Muse 主动发现）**（附评分阈值、冷却时间与每日推送上限）以及 **本地文件/事件触发器（Event Triggers）**，并支持**勿扰时段（Quiet Hours）**与高紧急度穿透。
  - 产出结果可触发桌面通知、向主管或指定会话跨聊投递，开启 `forwardToFeishu` 后在「摸鱼模式」下会自动同步推送到飞书。

---

## 「工作｜摸鱼」机制与飞书 IM 远程联动（`pi-im`）

Pi Desktop 侧边栏内置了 **`💼 工作 | 🐟 摸鱼`** 状态切换开关，与飞书机器人深度联动，专为「长时间 AI 编程 / 离开电脑随时掌握进度」的场景打造：

```mermaid
flowchart LR
  User["电脑前 / 离开工位"] -->|点击侧边栏或飞书指令切换| Mode{"状态模式"}
  Mode -->|"💼 工作模式 (Working)"| Quiet["专注开发 · 暂停桌面完成推送\n避免飞书反复弹窗打扰"]
  Mode -->|"🐟 摸鱼模式 (Slacking)"| Active["监听桌面项目会话 & Pi-Bot 定时产出"]
  Active -->|任务完成| Summary["AI 自动提炼 ≤ 50 字结果摘要"]
  Summary -->|飞书长连接实时推送| Feishu["手机 / 桌面飞书总控会话"]
  Feishu -->|"/mode · /status · /new · 直接发消息"| Dispatch["远程查详情 / 跨项目派发新任务到本机执行"]
```

### 双态切换说明
- **💼 工作模式（Working）**：你在电脑前正常办公，各工作区会话与后台任务在桌面安静执行，**暂停**向飞书自动推送桌面会话完成摘要，保证专注不被打断。
- **🐟 摸鱼模式（Slacking）**：离开工位、倒杯咖啡或外出时开启——侧边栏「摸鱼」图标会点亮绿色呼吸灯（表示飞书长连接就绪）：
  - 任意桌面项目会话跑完长任务后，后台自动调用你配置的摘要模型生成一句 **≤ 50 字的结果摘要**，秒推到你的飞书手机端。
  - 配合**系统托盘常驻**，关掉桌面窗口也能在后台继续跑任务并第一时间飞书报喜。
  - Pi-Bot 的定时例程与 Muse 主动发现也会在摸鱼模式下自动同步转发到飞书。

### 安全绑定与飞书总控指令
- **一键扫码绑定 + 6 位安全配对码**：在「设置 → 飞书IM助理」支持飞书（中国大陆）与 Lark（国际版）一键扫码绑定（也支持手动填写自建应用 `App ID / App Secret`）；首次绑定生成 6 位一次性配对码，在飞书私聊机器人发送即可锁定个人 `open_id` 权限，防止他人误控本机。
- **统一飞书总控会话与多媒体收发**：所有工作区的完成通知汇总在同一飞书会话中，支持接收并解析飞书入站图片、文件及富文本附件，也支持 AI 通过 `im_send_message`、`im_send_image`、`im_send_file` 主动推送文本卡片、截图、生成图与本地文件，或直接下达指令跨项目远程派发任务到本机 Pi 执行。
- **常用飞书快捷指令**：
  - `/mode work`（或 `/工作`）：手机端远程切回「工作」模式
  - `/mode slack`（或 `/摸鱼`）：手机端远程开启「摸鱼」推送模式
  - `/status`：查看当前工作/摸鱼状态、默认工作区、模型配置与活跃总控会话
  - `/new [任务]`：开启全新飞书总控会话（可选直接附带首个远程任务）

---

## 内置双端插件生态

| 插件 ID | 名称 | 说明 | 暴露给 Pi 的工具 / 能力 |
| :--- | :--- | :--- | :--- |
| `pi-bot` | **Pi-Bot 智能体团队** | 飞书风格多 Bot 工作区，独立 Bot 系统提示词与环境隔离，支持动态头像、分段流式气泡、四层隔离记忆、群聊协作、产物区、定时例程、事件触发与飞书联动 | 独立 Bots 主视图与专属 Bot 工具集 |
| `pi-browser-control` | **浏览器控制** | 多端浏览器自动化控制插件，支持 Chrome / Edge 伴侣扩展（一键引导加载）、CDP 远程调试与右侧内置浏览器；支持无障碍快照、表单交互、脚本执行、日志/网络抓包与视觉截图多模态回传 | `browser_status`、`browser_tabs`、`browser_navigate`、`browser_snapshot`、`browser_interact`、`browser_screenshot`、`browser_inspect`、`browser_evaluate` |
| `pi-without-tun` | **免 TUN 系统代理** | 自动检测系统代理（支持 PAC 与本地常见代理端口扫描）或手动配置 HTTP/HTTPS/SOCKS 代理及绕过列表，无需开启系统 TUN 模式即可让模型、联网搜索、生图、飞书与 Bot 流量无缝走代理 | 全局 Worker 网络代理调度与连通性测试 |
| `pi-memory` | **工程记忆 (PI-Memory)** | 零外部依赖跨会话工程记忆引擎（基于 `node:sqlite` FTS5 全文检索 + 异步结构化提炼 + 3 层渐进披露 + 会话启动受控注入；与 `pi-bot` 硬隔离） | `memory_search`、`memory_timeline`、`memory_get_observations`、`memory_save` |
| `pi-subagent` | **多 Agent 协作** | 面向工作区主会话，根据复杂任务自动派发单任务、并行或链式子 Agent；右上角徽章实时显示运行中子 Agent，可一键切入子会话插话（与 `pi-bot` 隔离） | `subagent` 调度工具与自定义角色管理 |
| `pi-im` | **飞书 IM 助手** | 扫码绑定飞书机器人，建立飞书远程总控会话，支持入站图片/文件解析、主动推送文本/图片/文件、跨项目派发任务与侧边栏「工作｜摸鱼」状态摘要推送 | `im_send_message`、`im_send_image`、`im_send_file`、飞书长连接网关与跨会话通知联动 |
| `pi-image-gen` | **图像生成** | 自由配置 API URL、API Key 与模型（支持一键拉取远端模型列表），兼容 OpenAI Images、OpenAI Chat 与 Google Gemini / Imagen 原生协议 | `generate_image`（自动落盘并在对话卡片内嵌缩略图预览） |
| `pi-web-search` | **联网搜索与网页阅读** | 支持添加多个搜索 API 并通过**拖拽排序**管理优先级与故障自动降级；原生内置 Exa MCP、豆包、DeepSeek、知乎开放平台、Keenable、TinyFish、Tavily、博查、Exa、Serper、Brave、SearXNG、通用远程 MCP 及支持 cURL 导入的自定义 HTTP 引擎；内置 Readability + PDF 正文抓取与 Jina/Exa 回退 | `web_search`（带调用链路与降级记录）、`fetch_content`（网页/GitHub/PDF 全文分页抓取） |

---

## 架构概览

```mermaid
flowchart LR
  subgraph Renderer["Renderer Process (React 19 + Zustand + Tailwind v4)"]
    UI["主工作台 / 设置弹窗 / 右侧栏"]
    FPlugins["前端插件注册表\n(设置页 / 自定义 ToolCard / 面板 / 斜杠命令)"]
  end

  subgraph Main["Electron Main Process"]
    Win["BrowserWindow & 系统托盘常驻"]
    IPC["IPC Handlers & Preload ContextBridge"]
    FS["本地文件预览 / Git / 集成终端"]
    Updater["electron-updater\n(GitHub Releases)"]
  end

  subgraph Worker["UtilityProcess (独立 Node Worker)"]
    Hub["SessionHub & Pi SDK Adapter"]
    Providers["ProviderService\n(本地隔离 models / auth)"]
    WPlugins["WorkerPluginHost\n(插件生命周期 / 工具注入 / 独立存储)"]
  end

  UI <--> IPC
  FPlugins <--> IPC
  IPC <--> Win
  IPC <--> FS
  IPC <--> Updater
  IPC <--> Hub
  Hub <--> Providers
  Hub <--> WPlugins
```

### 目录结构

```text
Pi-App/
├── build/                    # 应用图标资源 (icon.ico / icon.png) 与 NSIS 安装脚本 (installer.nsh)
├── docs/assets/              # README 界面展示截图（全部来自纯前端 Mock 数据）
├── extensions/               # 配套 Chrome / Edge 浏览器控制伴侣扩展（pi-browser-control-extension）
├── frontend/                 # React 19 渲染进程前端
│   └── src/
│       ├── components/       # 聊天流、划词引用、右键菜单、输入框、右侧工作台、设置弹窗
│       ├── mock/             # 纯前端 Mock 预览数据（用于无 Electron 调试与界面演示）
│       ├── plugins/          # 前端双端插件（pi-bot / pi-browser-control / pi-without-tun / pi-memory / pi-subagent / pi-im / pi-image-gen / pi-web-search）
│       ├── services/         # Desktop IPC 客户端、斜杠命令、会话运行时
│       └── stores/           # Zustand 状态管理
├── skills/                   # 分域 Skills 目录（code-agent / bots / general，内置 writing-for-agents）
├── src/
│   ├── main/                 # Electron 主进程（窗口、托盘、剪贴板、自动更新、IPC、Git、终端、文件预览）
│   ├── preload/              # 安全隔离的 contextBridge API
│   ├── shared/               # 主进程 / Worker / 前端共享类型与模型预设表
│   └── worker/               # 独立 UtilityProcess（Pi SDK 适配、路径隔离与迁移、供应商管理、后端插件宿主）
├── electron-builder.yml      # Windows NSIS 打包与 GitHub Releases 发布配置
├── electron.vite.config.ts   # electron-vite 多入口构建配置
└── package.json
```

---

## 快速开始

### 方式一：直接下载安装包（推荐）

前往 [GitHub Releases](https://github.com/qing-2114/Pi-Desktop/releases) 下载最新的 `Pi-Desktop-Setup-x.y.z.exe` 安装即可。安装后支持在客户端「设置 → 关于版本 → 检查更新」中自动检测并覆盖升级。

### 方式二：从源码运行与打包

环境要求：
- **Node.js** >= 22（需支持内置 `node:sqlite`）
- **pnpm** >= 10

```bash
# 1. 克隆仓库
git clone https://github.com/qing-2114/Pi-Desktop.git
cd Pi-Desktop

# 2. 安装依赖
pnpm install

# 3. 启动完整 Electron 桌面开发模式
pnpm dev

# （可选）仅启动纯前端 Mock 浏览器预览模式（无 Electron 依赖）
pnpm dev:web
```

### 类型校验与打包发布

```bash
# TypeScript 全量类型检查（主进程 + Worker + 前端）
pnpm typecheck

# 构建生产包 (out/)
pnpm build

# 打包 Windows NSIS 安装程序（输出至 releases/，含 .exe / .blockmap / latest.yml）
pnpm dist:win
```

---

## 本地数据隔离说明

为防止敏感凭证意外泄漏，所有运行时密钥、插件存储与聊天记录均已配置在 `.gitignore` 中，并与程序安装目录分离：

- **开发模式**：存放于仓库根目录下的 `models/`、`plugins/`、`sessions/`、`skills/`。
- **打包安装版（Windows）**：存放于 `%USERPROFILE%\.pi_desktop\`（即 `~/.pi_desktop`，包含 `models/`、`plugins/`、`sessions/`、`skills/` 与全局 `AGENTS.md`；首次升级会自动从旧版 `%APPDATA%\pi-desktop\` 迁移，也支持通过环境变量 `PI_APP_DATA_DIR` 覆盖）。
- **Skills 分域目录（`skills/`）**：
  - `skills/code-agent/`：仅工作区会话（含工作区子代理与侧边询问）加载；同时兼容项目级 `<project>/.agents/skills` 与全局 `~/.agents/skills`（优先级：项目 `.agents/skills` > `skills/code-agent/` > `skills/general/` > 全局 `~/.agents/skills`）；
  - `skills/bots/`：仅 Bots 智能体团队会话加载；
  - `skills/general/`：通用 Skills，工作区与 Bots 都会接入加载（同名时以专属目录优先；默认内置 `writing-for-agents`）。

---

## 版本发布与自动更新流程

1. 更新 `package.json` 中的 `version`（例如 `0.1.5`）。
2. 执行 `pnpm dist:win`，在 `releases/` 目录生成：
   - `Pi-Desktop-Setup-<version>.exe`
   - `Pi-Desktop-Setup-<version>.exe.blockmap`
   - `latest.yml`
3. 在 GitHub 仓库创建对应 Tag（如 `v0.1.5`）的 Release 并上传上述 3 个文件，已安装的客户端即可通过「检查更新」自动拉取更新。
