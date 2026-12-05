# 本机共享记忆接入（通用 Agent / GLM / Codex 等）

本机存在一份跨模型共享记忆库。无论当前使用哪个模型，都读写同一个目录、遵守同一份规则。

## 路径

- 记忆库：`E:/life-partner-memory/store`
- 最高规则：`E:/life-partner-memory/store/RULES.md`（优先阅读）
- 索引：`E:/life-partner-memory/store/MEMORY.md`
- CLI：`node "E:/life-partner-memory/cli.mjs"`

## 会话开始

1. 若支持 MCP，调用 `memory_bootstrap`。
2. 否则执行 `node "E:/life-partner-memory/cli.mjs" context`，或读取 `RULES.md` + `MEMORY.md`。
3. 有待确认的梦整理提案时，先提醒用户。

## 读写规则

- 检索：`node "E:/life-partner-memory/cli.mjs" recall "关键词"`（或 MCP `memory_recall`）
- 写入：`node "E:/life-partner-memory/cli.mjs" add --type preference|decision|fact|project|session --title "..." --content "..." --source glm`
- 复盘：`node "E:/life-partner-memory/cli.mjs" dream`（只生成提案）
- 不直接手改 `memories/`；不存密钥；删除必须由用户确认。

## 结束

写入本次产生的长期偏好 / 决策 / 项目事实，运行 `dream`，并报告待确认数量。
