#!/usr/bin/env node
/**
 * 零依赖 MCP stdio 服务器。
 * 协议：JSON-RPC 2.0，每条消息一行 JSON（MCP stdio transport）。
 * stdout 只用于协议消息；日志一律走 stderr。
 */
import readline from 'node:readline';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  TYPES,
  TYPE_LABELS,
  resolveHome,
  initStore,
  loadMemories,
  loadConfig,
  createMemory,
  updateMemory,
  touchMemories,
  findByRef,
  readRules,
  countStore,
  checkSecrets,
  formatLocal,
} from './lib/store.mjs';
import { searchMemories, findSimilar, retentionScore } from './lib/search.mjs';
import { buildBootstrap } from './lib/context.mjs';
import { analyzeDream, loadPending } from './lib/dream.mjs';

const VERSION = '1.0.0';
const SUPPORTED_PROTOCOLS = ['2024-11-05', '2025-03-26', '2025-06-18'];
const HOME = resolveHome();
const CONNECTION_LOG = path.join(HOME, 'connections.jsonl');
let homeReady = initStore(HOME);
let clientInfo = { name: 'unknown-mcp', version: '' };

async function logConnection(type, extra = {}) {
  try {
    await fsp.mkdir(path.dirname(CONNECTION_LOG), { recursive: true });
    await fsp.appendFile(
      CONNECTION_LOG,
      JSON.stringify({
        ts: new Date().toISOString(),
        type,
        client: clientInfo.name,
        clientVersion: clientInfo.version,
        pid: process.pid,
        ...extra,
      }) + '\n',
      'utf8',
    );
  } catch {
    // 记录连接失败不应影响工具调用
  }
}

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function reply(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function replyError(id, code, message, data) {
  send({ jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } });
}

const TOOLS = [
  {
    name: 'memory_bootstrap',
    description: '会话开始时调用。返回最高规则、待确认的梦整理提案、分层记忆（偏好/决策/项目等）与操作说明。多模型共用。',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: '可选：当前项目名，用于优先注入项目记忆' },
        budgetChars: { type: 'number', description: '可选：上下文预算字符数，默认取配置' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'memory_recall',
    description: '检索长期记忆（中英文混合关键词）。写入前应先调用本工具查重。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索关键词，可为空（按留存分排序）' },
        limit: { type: 'number', description: '返回条数，默认 8，最大 30' },
        types: {
          type: 'array',
          items: { type: 'string', enum: TYPES },
          description: '可选：限定记忆类型',
        },
        includeArchived: { type: 'boolean', description: '是否包含已归档记忆，默认 false' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'memory_write',
    description: `写入一条长期记忆。类型：${TYPES.map((t) => `${t}(${TYPE_LABELS[t]})`).join(' / ')}。禁止写入密码、密钥等敏感信息。`,
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: TYPES },
        title: { type: 'string', description: '一句话标题' },
        content: { type: 'string', description: '完整内容；决策请写清原因与影响' },
        tags: { type: 'array', items: { type: 'string' } },
        importance: { type: 'number', minimum: 1, maximum: 5, description: '1-5，默认 3；5 表示核心偏好/关键决策' },
        scope: { type: 'string', description: 'global 或项目名，默认 global' },
        source: { type: 'string', description: '来源模型/工具名，例如 claude / gemini / glm' },
        pinned: { type: 'boolean', description: '是否长期置顶，慎用' },
        supersedes: { type: 'array', items: { type: 'string' }, description: '被本记忆取代的旧记忆 id' },
        dryRun: { type: 'boolean', description: '仅查重，不写入' },
      },
      required: ['type', 'title', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'memory_list',
    description: '列出记忆。默认只列活跃记忆。',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: TYPES },
        status: { type: 'string', description: 'active / archived / deleted 等，默认 active' },
        limit: { type: 'number', description: '默认 30，最大 100' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'memory_get',
    description: '按 id 或标题读取一条完整记忆。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'memory_update',
    description: '更新已有记忆的字段（标题、内容、重要度、标签、状态等）。覆盖旧决策时可把旧记忆 status 设为 superseded。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        title: { type: 'string' },
        body: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        importance: { type: 'number', minimum: 1, maximum: 5 },
        confidence: { type: 'number', minimum: 0, maximum: 1 },
        scope: { type: 'string' },
        status: { type: 'string' },
        pinned: { type: 'boolean' },
        source: { type: 'string' },
        supersedes: { type: 'array', items: { type: 'string' } },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'memory_dream',
    description: '复盘整理：找出相似重复、过期低价值、超容量的记忆，生成待人工确认的提案。不会自动合并或删除。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'memory_review',
    description: '查看待人工确认的梦整理提案。应用 / 删除只能由用户在 CLI 执行。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'memory_stats',
    description: '记忆库统计与配置。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'memory_ping',
    description: '检查 MCP 网关连通性，并在桌面 UI 的“接入”页留下一条连接记录。新模型接入后建议先调用一次。',
    inputSchema: {
      type: 'object',
      properties: { note: { type: 'string', description: '可选备注，例如模型名' } },
      additionalProperties: false,
    },
  },
  {
    name: 'memory_rules',
    description: '读取共享记忆最高规则 RULES.md。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

const RESOURCES = [
  { uri: 'lpm://rules', name: '共享记忆最高规则', description: 'RULES.md', mimeType: 'text/markdown' },
  { uri: 'lpm://index', name: '记忆索引', description: 'MEMORY.md', mimeType: 'text/markdown' },
  { uri: 'lpm://pending', name: '待确认提案', description: 'dream/pending.json', mimeType: 'application/json' },
  { uri: 'lpm://stats', name: '记忆库统计', description: '计数与配置', mimeType: 'application/json' },
];

function normalizeTags(tags) {
  if (Array.isArray(tags)) return tags.map(String);
  if (typeof tags === 'string') return tags.split(/[,，]/);
  return [];
}

function formatMemory(m) {
  const lines = [];
  lines.push(`[${m.type}] ${m.title}${m.pinned ? ' 📌' : ''}`);
  lines.push(`id: ${m.id} · importance: ${m.importance} · scope: ${m.scope} · 用过 ${m.use_count} 次 · updated ${formatLocal(m.updated)}`);
  if (m.tags.length) lines.push(`tags: ${m.tags.join(', ')}`);
  if (m.body) lines.push(m.body);
  return lines.join('\n');
}

async function callTool(name, args = {}) {
  await homeReady;
  switch (name) {
    case 'memory_bootstrap': {
      const out = await buildBootstrap(HOME, {
        project: args.project,
        budgetChars: args.budgetChars,
      });
      await logConnection('bootstrap', { project: args.project || null });
      return { text: out.text };
    }
    case 'memory_ping': {
      const stats = await countStore(HOME);
      const now = new Date().toISOString();
      await logConnection('ping', { note: args.note || null });
      return {
        text: [
          '✔ life-memory 网关连通。',
          `记忆库：${HOME}`,
          `客户端：${clientInfo.name}${clientInfo.version ? ` ${clientInfo.version}` : ''}`,
          `活跃记忆：${stats.active} 条 · 待确认：${stats.pending} 条`,
          `时间：${now}`,
          '已记录到桌面 UI 的“接入”页。',
        ].join('\n'),
      };
    }
    case 'memory_recall': {
      const config = await loadConfig(HOME);
      const { memories } = await loadMemories(HOME, { includeArchived: Boolean(args.includeArchived) });
      const limit = Math.min(30, Math.max(1, Number(args.limit) || 8));
      const types = Array.isArray(args.types) ? args.types : null;
      const query = String(args.query || '');
      const out = searchMemories(memories, query, {
        limit,
        types,
        includeArchived: Boolean(args.includeArchived),
      });
      if (!out.results.length) {
        return { text: query ? `没有找到与「${query}」相关的记忆。` : '记忆库为空。' };
      }
      if (config.touchOnRecall) {
        await touchMemories(HOME, out.results.map((r) => r.memory.id));
        for (const r of out.results) {
          r.memory.use_count += 1;
          r.memory.last_used = new Date().toISOString();
        }
      }
      const body = out.results
        .map((r, i) => `${i + 1}. score ${r.score}\n${formatMemory(r.memory)}\n摘要：${r.snippet || '-'}`)
        .join('\n\n---\n\n');
      return { text: `检索「${query}」共 ${out.results.length} 条：\n\n${body}` };
    }
    case 'memory_write': {
      const { memories } = await loadMemories(HOME);
      const tags = normalizeTags(args.tags);
      const similar = findSimilar(memories, {
        title: String(args.title || ''),
        tags,
        content: String(args.content || ''),
      });
      const similarText = similar.length
        ? `\n\n⚠ 可能相似的已有记忆（考虑 update / supersedes，而不是重复新增）：\n${similar
            .map((s) => `- [${s.memory.type}] ${s.memory.title} (${s.memory.id}) 相似度 ${s.similarity}`)
            .join('\n')}`
        : '';
      if (args.dryRun) {
        const secrets = checkSecrets(`${args.title}\n${args.content}`);
        return {
          text: `dryRun：未写入。${secrets.length ? `\n⛔ 检测到疑似敏感信息：${secrets.join('、')}` : ''}${similarText || '\n未发现明显相似记忆。'}`,
        };
      }
      const mem = await createMemory(HOME, {
        type: args.type,
        title: args.title,
        content: args.content,
        tags,
        importance: args.importance,
        scope: args.scope,
        source: args.source || 'mcp',
        pinned: args.pinned,
        supersedes: args.supersedes,
      });
      return {
        text: `✔ 已写入记忆。\nid: ${mem.id}\ntype: ${mem.type} · importance: ${mem.importance} · scope: ${mem.scope}\n标题：${mem.title}${similarText}`,
      };
    }
    case 'memory_list': {
      const { memories } = await loadMemories(HOME, { includeArchived: true });
      const status = args.status || 'active';
      const limit = Math.min(100, Math.max(1, Number(args.limit) || 30));
      let list = memories.filter((m) => (!args.type || m.type === args.type) && (!status || m.status === status));
      list = list
        .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || retentionScore(b) - retentionScore(a))
        .slice(0, limit);
      if (!list.length) return { text: '没有匹配的记忆。' };
      return {
        text: list
          .map((m) => `- [${m.type}] ${m.title} (${m.id}) · imp ${m.importance} · ${m.status} · 用过 ${m.use_count} 次`)
          .join('\n'),
      };
    }
    case 'memory_get': {
      const { memories } = await loadMemories(HOME, { includeArchived: true });
      const { memory, error } = findByRef(memories, args.id);
      if (!memory) return { text: `找不到记忆：${error || args.id}` };
      return { text: formatMemory(memory) };
    }
    case 'memory_update': {
      const { memories } = await loadMemories(HOME, { includeArchived: true });
      const { memory, error } = findByRef(memories, args.id);
      if (!memory) return { text: `找不到记忆：${error || args.id}` };
      const patch = {};
      for (const key of ['title', 'body', 'importance', 'confidence', 'scope', 'status', 'pinned', 'source', 'supersedes']) {
        if (args[key] !== undefined) patch[key] = args[key];
      }
      if (args.tags !== undefined) patch.tags = normalizeTags(args.tags);
      const updated = await updateMemory(HOME, memory.id, patch);
      return { text: `✔ 已更新 ${updated.id} «${updated.title}»` };
    }
    case 'memory_dream': {
      const result = await analyzeDream(HOME);
      const merges = result.proposals.filter((p) => p.action === 'merge').length;
      const archives = result.proposals.filter((p) => p.action === 'archive').length;
      return {
        text: [
          '✔ 梦整理完成（只生成提案，不自动执行）。',
          `活跃记忆：${result.activeCount} 条`,
          `待确认提案：${result.proposals.length} 条（合并 ${merges} 组 / 归档 ${archives} 条）`,
          `报告：${result.reportPath}`,
          result.proposals.length ? '请把待确认提案告知用户；应用需用户在 CLI 执行 apply --yes。' : '暂无需要处理的内容。',
        ].join('\n'),
      };
    }
    case 'memory_review': {
      const pending = await loadPending(HOME);
      if (!pending.proposals.length) return { text: '没有待确认的提案。' };
      const lines = [`待确认提案 ${pending.proposals.length} 条（生成于 ${formatLocal(pending.generatedAt)}）：`];
      for (const p of pending.proposals) {
        if (p.action === 'merge') {
          lines.push(`- ${p.id} [合并] 保留 ${p.keep} ← ${p.ids.join(', ')}：${p.titles.map((t) => `«${t}»`).join(' ← ')}（${p.reason}）`);
        } else {
          lines.push(`- ${p.id} [${p.action}] ${p.ids.join(', ')} «${p.titles?.[0] || ''}»（${p.reason}）`);
        }
      }
      lines.push('应用方式：用户运行 `node cli.mjs apply ... --yes`。');
      return { text: lines.join('\n') };
    }
    case 'memory_stats': {
      const stats = await countStore(HOME);
      const config = await loadConfig(HOME);
      return {
        text: [
          `记忆库：${HOME}`,
          `活跃 ${stats.active} · 归档 ${stats.archived} · 回收站 ${stats.trash} · 待确认 ${stats.pending}`,
          `按类型：${TYPES.map((t) => `${t}=${stats.byType[t]}`).join(' · ')}`,
          `配置：${JSON.stringify(config)}`,
        ].join('\n'),
      };
    }
    case 'memory_rules':
      return { text: (await readRules(HOME)) || '（RULES.md 缺失）' };
    default:
      throw new Error(`未知工具：${name}`);
  }
}

async function handle(msg) {
  const { id, method, params } = msg;
  if (!method) {
    if (id !== undefined) replyError(id, -32600, '无效请求');
    return;
  }

  if (method.startsWith('notifications/')) return;

  try {
    if (method === 'initialize') {
      const requested = params?.protocolVersion;
      const protocolVersion = SUPPORTED_PROTOCOLS.includes(requested) ? requested : '2024-11-05';
      clientInfo = {
        name: String(params?.clientInfo?.name || 'unknown-mcp'),
        version: String(params?.clientInfo?.version || ''),
      };
      await logConnection('connect', { protocolVersion });
      reply(id, {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
        },
        serverInfo: { name: 'life-memory', version: VERSION },
        instructions:
          '本地共享记忆库。会话开始先调用 memory_bootstrap；写入前先 memory_recall 查重；结束前 memory_dream。删除/归档只能由用户在 CLI 确认。',
      });
      return;
    }
    if (method === 'ping') {
      reply(id, {});
      return;
    }
    if (method === 'tools/list') {
      reply(id, { tools: TOOLS });
      return;
    }
    if (method === 'tools/call') {
      const name = params?.name;
      const args = params?.arguments || {};
      try {
        const out = await callTool(name, args);
        reply(id, { content: [{ type: 'text', text: out.text }], isError: false });
      } catch (e) {
        reply(id, {
          content: [{ type: 'text', text: `错误：${e.message}` }],
          isError: true,
        });
      }
      return;
    }
    if (method === 'resources/list') {
      reply(id, { resources: RESOURCES });
      return;
    }
    if (method === 'resources/read') {
      await homeReady;
      const uri = params?.uri;
      let text = '';
      let mimeType = 'text/plain';
      if (uri === 'lpm://rules') {
        text = (await readRules(HOME)) || '';
        mimeType = 'text/markdown';
      } else if (uri === 'lpm://index') {
        text = await fsp.readFile(path.join(HOME, 'MEMORY.md'), 'utf8').catch(() => '');
        mimeType = 'text/markdown';
      } else if (uri === 'lpm://pending') {
        text = JSON.stringify(await loadPending(HOME), null, 2);
        mimeType = 'application/json';
      } else if (uri === 'lpm://stats') {
        text = JSON.stringify(await countStore(HOME), null, 2);
        mimeType = 'application/json';
      } else {
        replyError(id, -32602, `未知资源：${uri}`);
        return;
      }
      reply(id, { contents: [{ uri, mimeType, text }] });
      return;
    }
    if (method === 'prompts/list') {
      reply(id, { prompts: [] });
      return;
    }
    if (method === 'logging/setLevel') {
      reply(id, {});
      return;
    }
    replyError(id, -32601, `不支持的方法：${method}`);
  } catch (e) {
    if (id !== undefined) replyError(id, -32603, e.message);
    else process.stderr.write(`[life-memory] ${e.stack || e.message}\n`);
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    replyError(null, -32700, 'JSON 解析失败');
    return;
  }
  if (Array.isArray(msg)) {
    // 批量请求（兼容老客户端）
    for (const m of msg) handle(m);
  } else {
    handle(msg);
  }
});

rl.on('close', () => {
  process.exit(0);
});

if (process.env.LPM_DEBUG) {
  process.stderr.write(`[life-memory] MCP server v${VERSION} · store=${HOME}\n`);
}
