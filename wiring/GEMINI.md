# 本机共享记忆接入（Gemini CLI）

本机共享记忆库与 Claude / GLM 等模型共用同一份规则和记忆。

## 路径

- 最高规则：`E:/life-partner-memory/store/RULES.md`
- 索引：`E:/life-partner-memory/store/MEMORY.md`
- MCP 服务器：`life-memory`（stdio，见 `gemini-mcp.lpm.json`）
- CLI：`node "E:/life-partner-memory/cli.mjs"`

## 会话开始

1. 优先调用 MCP `memory_bootstrap`。
2. MCP 未加载时执行 `node "E:/life-partner-memory/cli.mjs" context`，或读取 `RULES.md` + `MEMORY.md`。
3. 有待确认的梦整理提案时，先告知用户。

## 读写

- `memory_recall` 查重后再 `memory_write`；`source` 填 `gemini`。
- 结束前 `memory_dream` 生成复盘，并报告待确认项。
- 不存敏感信息，不擅自删除 / 归档。

## 合并 MCP 配置

把 `gemini-mcp.lpm.json` 里的 `mcpServers.life-memory` 合并进 `~/.gemini/settings.json` 的 `mcpServers` 字段。
