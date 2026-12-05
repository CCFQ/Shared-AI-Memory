# life-partner-memory

本地、跨模型的共享记忆库 + 统一接入口。让 Claude / Gemini / GLM / DeepSeek 等模型读写**同一份规则**和**同一份长期记忆**，换模型不丢上下文；同时用“做梦整理”主动遗忘无用信息，删除前必须人工确认。

> 网关只统一**记忆与规则**，不代理模型推理。任何能读文件或调用 CLI / MCP 的模型都能接入。

```
┌─────────┐   ┌─────────┐   ┌─────────┐   ┌──────────┐
│ Claude  │   │ Gemini  │   │  GLM    │   │ DeepSeek │
└────┬────┘   └────┬────┘   └────┬────┘   └────┬─────┘
     └─────────────┴─────────┬───┴─────────────┘
                    ┌────────▼─────────┐
                    │   统一共享入口    │
                    │ MCP stdio / CLI  │
                    │ 读同一份 RULES   │
                    └────────┬─────────┘
                             │
              ┌──────────────▼───────────────┐
              │ store/  本地共享记忆库        │
              │  ├ preference 个人偏好/表达   │
              │  ├ decision   关键决策        │
              │  ├ project    项目架构        │
              │  ├ fact       稳定事实        │
              │  └ session    临时上下文      │
              └──────────────┬───────────────┘
                             │
              ┌──────────────▼───────────────┐
              │ dream 做梦整理               │
              │ 相似合并 / 过期归档 / 容量裁剪 │
              │ 只生成提案 → 人来 --yes 确认  │
              └──────────────────────────────┘
```

## 从 GitHub 安装

```bash
git clone https://github.com/CCFQ/Shared-AI-Memory.git
cd Shared-AI-Memory
npm install
node cli.mjs init
node cli.mjs install-global   # 可选：自动接入本机 Claude Code / Codex / Gemini CLI
npm run ui                    # 启动桌面 UI
```

默认记忆库是仓库下的 `store/`（已被 git 忽略，不包含任何个人记忆）；所有路径按仓库实际位置解析。Electron 体积较大，首次 `npm install` 需要下载运行时。

## 安装后状态

- 运行 `node cli.mjs init` 生成 `store/`（已被 git 忽略，不包含任何个人记忆）
- `node cli.mjs install-global` 写入本机 Claude Code / Codex / Gemini CLI 的全局 MCP 配置与启动指令
- `npm run ui` 启动桌宠 + 管理面板
- `wiring/` 是已渲染的接入示例；`adapters/` 是可复用模板
- 以下示例中的 `E:/life-partner-memory` 是本机路径，克隆到其他位置时替换为实际路径

## 快速开始

```bash
cd E:/life-partner-memory

node cli.mjs context                         # 给任意模型用的启动包
node cli.mjs recall "记忆 架构"              # 检索
node cli.mjs add --type preference \
  --title "表达风格" \
  --content "回答直接、简洁，不重复总结。" \
  --tags 表达 --importance 5 --source claude

node cli.mjs dream                           # 复盘，只生成提案
node cli.mjs review                          # 看待确认提案
node cli.mjs apply all --yes                 # 人工确认后执行
node cli.mjs stats
node cli.mjs doctor
```

`node cli.mjs help` 查看全部命令。

## 桌面 UI

常驻桌面的桌宠 + 管理面板（Electron，零后台云依赖）。

- 启动：双击桌面「共享记忆库」，或 `start-ui.vbs` / `npm run ui`
- 桌宠常驻；点击「打开记忆库」或 `Ctrl+Alt+M` 打开面板；`Ctrl+Alt+N` 快速记一条
- 面板默认小尺寸 `360 × 520`；拖动窗口边缘可缩放，右上角 `⤢` 循环 小 / 中 / 大
- 关闭面板只隐藏到系统托盘，不退出；托盘菜单可快速记录、做梦整理、调大小、开机自启
- 「记忆」页：搜索、类型筛选、新增、查看/编辑、软删除
- 「待确认」页：运行梦整理、勾选提案、人工确认后合并/归档
- 「接入」页：SHARED GATEWAY 命令、已发现模型 source 统计、复制 Claude / Gemini 配置；后续接入新模型统一走同一个 MCP 网关
- 「设置」页：阈值、窗口尺寸/置顶、开机自启、桌面快捷方式、导出、复制启动包
- 浏览器备用：`npm run ui:web`，打开输出的 `http://127.0.0.1:<port>`
- 调试截图：`electron desktop/main.cjs --capture`（输出到 `desktop/captures/`）

## 让所有 Agent 自动接入

```bash
node cli.mjs install-global --dry-run   # 预览
node cli.mjs install-global             # 实际写入（自动备份 *.lpm.bak）
```

桌面 UI 的「接入 → 让所有 Agent 自动接入」是同一个功能。

会自动处理已安装的：

- **Claude Code**：`~/.claude.json` 的 MCP + `~/.claude/CLAUDE.md` 全局指令
- **Codex**：`~/.codex/config.toml` 的 MCP + `~/.codex/AGENTS.md` 全局指令
- **Gemini CLI**：`~/.gemini/settings.json` 的 MCP + `~/.gemini/GEMINI.md` 全局指令
- 已存在的 Claude Desktop / Cursor / Windsurf 配置会被检测并只修改已有文件

全局指令要求每次会话开始调用 `memory_bootstrap`，所以新会话会自动加载规则与记忆并留下连接记录。**重启客户端后生效**（已运行的 MCP 进程需要重新连接）。

GLM 等 Claude Code 兼容客户端通常复用 Claude 的全局配置；独立的 MCP 客户端在 UI「接入」页复制 gateway 配置，并在其全局规则中要求调用 `memory_bootstrap`。不存在 OS 级别强制所有客户端的通用标准，因此每个新客户端需要接一次 MCP。

## 记忆类型

| 类型 | 用途 | 自动清理 |
|---|---|---|
| `preference` | 个人偏好、表达风格、禁区 | 不自动清理 |
| `decision` | 已拍板的选择 + 原因 + 影响 | 不自动清理 |
| `project` | 项目架构、目录约定、进行中状态 | 120 天未用 + 重要度 ≤2 + 从未检索 |
| `fact` | 稳定事实、环境配置 | 同上 |
| `session` | 临时上下文 | 30 天 |

每条记忆是一个 Markdown 文件，带 frontmatter：

```markdown
---
id: "mem_xxx"
type: "decision"
scope: "global"
title: "记忆网关选型"
tags: ["架构", "mcp"]
importance: 5
confidence: 0.9
status: "active"
pinned: false
created: "2026-12-05T12:00:00.000Z"
updated: "2026-12-05T12:00:00.000Z"
last_used: "2026-12-05T12:00:00.000Z"
use_count: 0
source: "claude"
supersedes: []
merged_into: null
---

正文……
```

`importance` 1–5；`source` 必填；新决策可用 `--supersedes 旧id`。`MEMORY.md` 是自动生成的索引，不要手改。

## 换模型不丢上下文的正确用法

共享的是**长期记忆与规则**，不是实时聊天记录。切换模型时：

1. 当前模型把进展 / 下一步写成 `session`（或 `decision` / `project`）记忆：

```bash
node cli.mjs add --type session --title "交接：记忆库接入进度" \
  --content "已完成 Claude 接线；待做 Gemini 全局配置；下一步补测试。" --source claude
```

2. 新模型会话开始调用 `memory_bootstrap`，或执行 `node cli.mjs context`。
3. 交接用的 `session` 记忆 30 天后自动进入归档提案，不会长期堆积。

## 统一接入口

### 方式一：MCP（推荐）

MCP 服务器 `mcp-server.mjs`，零依赖，本地 stdio。

| 工具 | 作用 |
|---|---|
| `memory_bootstrap` | 会话启动：规则 + 待确认提案 + 分层记忆 |
| `memory_recall` | 中英文混合检索；写入前查重 |
| `memory_write` | 写入记忆（自动敏感信息拦截、相似提醒） |
| `memory_list` / `memory_get` | 浏览 / 读取 |
| `memory_update` | 更新、标记 superseded |
| `memory_dream` | 生成整理提案（不执行） |
| `memory_review` | 查看待确认提案 |
| `memory_stats` / `memory_rules` | 统计 / 读取最高规则 |

资源：`lpm://rules`、`lpm://index`、`lpm://pending`、`lpm://stats`。

MCP **不提供**删除 / 归档 / 应用提案的工具——这类操作只能由人在 CLI 执行，符合“遗忘必须人工确认”的规则。

### 方式二：CLI（所有模型通用）

任何支持执行 shell 的模型都可以用：

```bash
node "E:/life-partner-memory/cli.mjs" context
node ".../cli.mjs" recall "关键词"
node ".../cli.mjs" add --type fact --title "..." --content "..." --source glm
```

## 各模型接入

### Claude Code（已接线）

- 项目根目录已有 `.mcp.json`，指向 `life-partner-memory/mcp-server.mjs`
- 项目根目录已有 `CLAUDE.md`，要求会话开始调用 `memory_bootstrap`、结束调用 `memory_dream`
- 首次在新会话中使用时会请求授权 MCP 服务器，允许 `life-memory` 即可
- 想让**所有项目**共享：把 `CLAUDE.md` 内容合并进 `~/.claude/CLAUDE.md`，把 `.mcp.json` 的 `life-memory` 合并进用户级 MCP 配置（`claude mcp add` 或对应设置）

### Gemini CLI

1. 把 `wiring/gemini-mcp.lpm.json` 中的 `mcpServers.life-memory` 合并进 `~/.gemini/settings.json` 的 `mcpServers`
2. 把 `wiring/GEMINI.md` 放到工作目录根（或加入 Gemini 的上下文文件）
3. 会话开始调用 `memory_bootstrap`

### GLM / 智谱

- 如果使用兼容 Claude Code 的 GLM Coding Plan：直接复用项目 `.mcp.json`
- 如果使用支持 `AGENTS.md` 的 CLI：把 `wiring/AGENTS.md` 放到项目根
- 如果两者都不支持：模型执行 CLI 命令即可（`recall` / `add` / `dream`），记忆完全互通

### DeepSeek / 其他

- 支持 MCP：指向同一个 `mcp-server.mjs`
- 不支持 MCP：用 CLI
- 让某个模型担任“做梦整理”：会话结束时调用 `memory_dream`，把报告交给用户确认

### 一次性生成接入文件

```bash
node cli.mjs wire claude --out <目录>
node cli.mjs wire gemini --out <目录>
node cli.mjs wire agents --out <目录>
node cli.mjs wire all --out <目录>
```

不会覆盖已有同名文件；`.mcp.json` 会安全合并并留 `.lpm.bak` 备份。

## 做梦整理（Dream）

`node cli.mjs dream` 会做三类分析：

1. **相似记忆合并**：同类型、内容/标题 Jaccard 相似度 ≥ `duplicateJaccard`（默认 0.55）的聚成一簇，保留留存分最高的一条，其余折叠进保留项。
2. **过期低价值归档**：`fact/project` 超过 `staleDays`（120 天）未使用、重要度 ≤2、从未被检索；`session` 超过 `sessionRetentionDays`（30 天）。偏好与决策不参与自动过期。
3. **容量裁剪**：活跃数超过 `maxActiveMemories`（500）时，从留存分最低的 `fact/project/session` 开始提出归档。

结果写入：

- `store/dream/reports/<时间>-dream.md`：人类可读报告
- `store/dream/pending.json`：待确认提案

**不会自动执行。** 人工确认后：

```bash
node cli.mjs review
node cli.mjs apply all --yes
# 或 node cli.mjs apply prop_20261205_1 --yes
```

执行效果：合并会保留一条并把来源内容附在“合并记录”下；归档移入 `store/archive/`；手工 `forget` 移入 `store/trash/`，可恢复。没有硬删除命令。

调整阈值：

```bash
node cli.mjs config staleDays=90 sessionRetentionDays=21 maxActiveMemories=300
```

## 定期确认

- 每次 `memory_bootstrap` / `context` 都会提示“待确认提案数量”，任何模型都能提醒你
- 手动复盘：双击 `scripts/dream.bat`，或 `node cli.mjs dream`
- Windows 计划任务（示例，需自行执行）：

```bat
schtasks /Create /SC DAILY /TN "LifeMemoryDream" ^
  /TR "node \"E:\life-partner-memory\cli.mjs\" dream" /ST 22:00
```

- Claude Code hooks（可选）：`wiring/claude-hooks.example.json` 演示了 SessionStart 注入启动包、SessionEnd 自动复盘。是否启用由你决定，合并前请先看一遍。

## 目录结构

```
life-partner-memory/
├─ cli.mjs                 统一命令行
├─ mcp-server.mjs          零依赖 MCP stdio 网关
├─ server.mjs              UI 本地 HTTP API（仅 127.0.0.1）
├─ desktop/                Electron 桌宠 + 托盘 + 窗口控制
├─ ui/                     管理面板界面（HTML/CSS/JS + 简单桌宠图案）
├─ start-ui.vbs / .bat     桌面启动器
├─ lib/
│  ├─ store.mjs            文件存储、frontmatter、索引、敏感信息检测
│  ├─ search.mjs           中英文分词、检索、留存分
│  ├─ context.mjs          启动包
│  └─ dream.mjs            做梦整理与人工确认
├─ templates/              RULES / config / MEMORY 模板
├─ adapters/               Claude / Gemini / AGENTS 接入模板
├─ wiring/                 已渲染的 Gemini / GLM 接入文件、hooks 示例
├─ scripts/dream.bat       手动复盘
├─ tests/                  冒烟测试（lib + CLI + MCP 协议）
└─ store/                  ← 真正的记忆库
   ├─ RULES.md             最高规则（所有模型共用）
   ├─ MEMORY.md            自动索引
   ├─ config.json
   ├─ memories/{preference,decision,fact,project,session}/
   ├─ inbox/               写入日志（jsonl）
   ├─ dream/               pending.json + reports/
   ├─ archive/             归档
   └─ trash/               可恢复回收站
```

## 设计取舍与安全

- **零依赖**：只用 Node.js 内置模块，避免安装成本；Markdown 文件可读、可备份、可 Git 管理
- **检索**：中文 bigram + 英文词 + 字段权重 + 留存分，不做向量嵌入；个人规模足够，后续可替换
- **删除可恢复**：归档与遗忘都是移动文件，不直接删除
- **敏感信息拦截**：写入时检测常见 API Key / 私钥 / 密码模式并拒绝；规则也明确禁止存值
- **不加密**：纯文本在本机，默认不是加密存储；不要把 `store/` 推到公开仓库
- **单用户假设**：没有跨进程写锁，多个 Agent 同时写极端情况下可能产生重复条目；`doctor` 与 `dream` 可发现并合并

## 迁移 / 备份

```bash
# 导出全部记忆为单个 Markdown
node cli.mjs export --out backup-2026-12-05.md

# 迁移到别处
set LPM_HOME=D:\my-memory
node cli.mjs init
# 把旧 store 内容拷入新目录
```

所有接入配置都固定指向本目录；移动目录后重新运行 `wire` 即可更新 `.mcp.json`。

## 测试

```bash
npm test
```

包含：存储 / 检索 / 上下文包 / 敏感信息拦截 / 做梦与人工确认 / CLI 参数 / MCP initialize、tools、resources、错误处理 / UI HTTP API（中文编码、模型来源、gateway 配置、导出）。
