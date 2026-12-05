# 本机共享记忆接入（Claude Code）

本项目已接入本机共享记忆库，跨模型共用同一份规则与同一份记忆。

## 路径

- 最高规则：`{{STORE}}/RULES.md`
- 记忆索引：`{{STORE}}/MEMORY.md`
- MCP 服务器：`life-memory`（项目 `.mcp.json` 已配置）
- CLI：`node "{{CLI}}"`

## 会话开始（必须）

1. 调用 MCP 工具 `memory_bootstrap`（可带 `project` 参数）。
2. 如果 MCP 未加载，至少读取 `RULES.md` 与 `MEMORY.md`。
3. 若启动包提示有“待确认的梦整理提案”，先告诉用户，不要自行应用。

## 何时写入记忆

- 用户表达长期偏好、纠正你的工作方式 → `memory_write`，`type: preference`
- 做出架构 / 选型 / 方案决策 → `type: decision`，写清原因与影响
- 项目结构、目录约定、进行中状态 → `type: project`
- 稳定环境事实 → `type: fact`
- 一次性上下文 → `type: session`（会被自动清理）

写入前先 `memory_recall` 查重；每条写入标注 `source: claude`；闲聊、寒暄、过程输出不写；不存密码 / 密钥 / 证件号。

## 会话结束

1. 有值得留存的信息就 `memory_write`。
2. 调用 `memory_dream` 生成复盘提案（只生成，不删除）。
3. 把待确认提案数量告诉用户。

## CLI 等价命令

```bash
node "{{CLI}}" context
node "{{CLI}}" recall "关键词"
node "{{CLI}}" add --type preference --title "标题" --content "内容" --source claude
node "{{CLI}}" dream
node "{{CLI}}" review
```

删除 / 归档只能由用户执行：`node "{{CLI}}" apply all --yes`。
