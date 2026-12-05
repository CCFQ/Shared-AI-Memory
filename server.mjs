#!/usr/bin/env node
/**
 * 记忆库本地 UI 服务：
 * - 仅监听 127.0.0.1
 * - 静态文件 + JSON API
 * - 变更类请求要求 X-LPM: 1（防止跨站表单）
 */
import http from 'node:http';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  REPO_DIR,
  TYPES,
  TYPE_LABELS,
  resolveHome,
  initStore,
  loadMemories,
  loadConfig,
  createMemory,
  updateMemory,
  findByRef,
  countStore,
  readRules,
  formatLocal,
  nowIso,
} from './lib/store.mjs';
import { searchMemories, findSimilar, retentionScore } from './lib/search.mjs';
import { analyzeDream, loadPending, applyProposals, softForget, updateConfig } from './lib/dream.mjs';
import { buildBootstrap } from './lib/context.mjs';
import { installGlobal } from './lib/global-install.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_DIR = path.join(REPO_DIR, 'ui');
const VERSION = '1.0.0';
const MUTATING = new Set(['POST', 'PATCH', 'DELETE']);
const CONFIG_KEYS = [
  'staleDays',
  'sessionRetentionDays',
  'maxActiveMemories',
  'duplicateJaccard',
  'contextBudgetChars',
  'touchOnRecall',
];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.md': 'text/markdown; charset=utf-8',
};

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(data));
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message });
}

async function readJsonBody(req, limit = 1_000_000) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('请求体过大');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Error('请求体不是合法 JSON');
  }
}

function publicMemory(m, { body = false, snippet = '', score } = {}) {
  const out = {
    id: m.id,
    type: m.type,
    typeLabel: TYPE_LABELS[m.type] || m.type,
    scope: m.scope,
    title: m.title,
    tags: m.tags,
    importance: m.importance,
    confidence: m.confidence,
    status: m.status,
    pinned: m.pinned,
    created: m.created,
    updated: m.updated,
    lastUsed: m.last_used,
    useCount: m.use_count,
    source: m.source,
    supersedes: m.supersedes,
    mergedInto: m.merged_into,
  };
  if (body) out.body = m.body;
  if (snippet) out.snippet = snippet;
  if (score !== undefined) out.score = score;
  return out;
}

function inActiveArea(home, m) {
  return m.status === 'active' && m.path.startsWith(path.join(home, 'memories'));
}

async function listReports(home) {
  const dir = path.join(home, 'dream', 'reports');
  try {
    const files = (await fsp.readdir(dir)).filter((f) => f.endsWith('.md'));
    const out = [];
    for (const name of files) {
      const st = await fsp.stat(path.join(dir, name));
      out.push({ name, size: st.size, updated: st.mtime.toISOString() });
    }
    out.sort((a, b) => b.updated.localeCompare(a.updated));
    return out;
  } catch {
    return [];
  }
}

async function loadAgentRegistry(home) {
  try {
    const raw = await fsp.readFile(path.join(home, 'agents.json'), 'utf8');
    const data = JSON.parse(raw);
    if (!Array.isArray(data.agents)) return { version: 1, agents: [] };
    return { version: 1, agents: data.agents.filter((a) => a && typeof a.name === 'string') };
  } catch {
    return { version: 1, agents: [] };
  }
}

async function saveAgentRegistry(home, data) {
  await fsp.writeFile(path.join(home, 'agents.json'), JSON.stringify(data, null, 2) + '\n', 'utf8');
}

async function readRecentJournal(home, limit = 400) {
  const dir = path.join(home, 'inbox');
  let files = [];
  try {
    files = (await fsp.readdir(dir)).filter((f) => f.endsWith('.jsonl')).sort().reverse();
  } catch {
    return [];
  }
  const out = [];
  for (const file of files) {
    let lines = [];
    try {
      lines = (await fsp.readFile(path.join(dir, file), 'utf8')).split(/\r?\n/).filter(Boolean).reverse();
    } catch {
      continue;
    }
    for (const line of lines) {
      try {
        out.push(JSON.parse(line));
      } catch {
        // ignore bad line
      }
      if (out.length >= limit) return out;
    }
  }
  return out;
}

async function readConnections(home, limit = 50) {
  const file = path.join(home, 'connections.jsonl');
  try {
    const lines = (await fsp.readFile(file, 'utf8')).split(/\r?\n/).filter(Boolean);
    return lines
      .slice(-limit)
      .reverse()
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

function later(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  return Date.parse(b) > Date.parse(a) ? b : a;
}

async function buildAgents(home) {
  const registry = await loadAgentRegistry(home);
  const { memories } = await loadMemories(home, { includeArchived: true });
  const journal = await readRecentJournal(home);
  const map = new Map();
  const ensure = (name) => {
    const key = String(name || 'unknown');
    if (!map.has(key)) {
      map.set(key, {
        name: key,
        registered: false,
        note: '',
        count: 0,
        activeCount: 0,
        archivedCount: 0,
        writes: 0,
        types: {},
        lastActive: null,
      });
    }
    return map.get(key);
  };

  for (const a of registry.agents) {
    const item = ensure(a.name);
    item.registered = true;
    item.note = a.note || '';
  }
  for (const m of memories) {
    if (m.status === 'deleted') continue;
    const a = ensure(m.source || 'unknown');
    a.count++;
    if (m.status === 'active' && m.path.startsWith(path.join(home, 'memories'))) a.activeCount++;
    else a.archivedCount++;
    a.types[m.type] = (a.types[m.type] || 0) + 1;
    a.lastActive = later(a.lastActive, m.updated);
  }
  for (const e of journal) {
    const a = ensure(e.source || 'unknown');
    a.writes++;
    a.lastActive = later(a.lastActive, e.ts);
  }

  return [...map.values()]
    .filter((a) => a.registered || a.count > 0)
    .filter((a) => !['system', 'dream', 'unknown'].includes(a.name))
    .sort((a, b) => {
      const ta = Date.parse(a.lastActive || 0) || 0;
      const tb = Date.parse(b.lastActive || 0) || 0;
      if (tb !== ta) return tb - ta;
      if (a.registered !== b.registered) return a.registered ? -1 : 1;
      return b.count - a.count;
    });
}

async function buildExport(home) {
  const { memories } = await loadMemories(home, { includeArchived: true });
  const config = await loadConfig(home);
  const lines = [
    '# 共享记忆导出',
    '',
    `- 导出时间：${formatLocal(nowIso())}`,
    `- 记忆库：${home}`,
    `- 文件数：${memories.length}`,
    `- 配置：\`${JSON.stringify(config)}\``,
    '',
  ];
  for (const m of memories) {
    lines.push(`## [${m.type}] ${m.title}`, '');
    lines.push(`- id: ${m.id}`);
    lines.push(`- status: ${m.status} · importance: ${m.importance} · scope: ${m.scope}`);
    lines.push(`- source: ${m.source} · updated: ${formatLocal(m.updated)}`);
    if (m.tags.length) lines.push(`- tags: ${m.tags.join(', ')}`);
    lines.push('', m.body, '', '---', '');
  }
  return lines.join('\n');
}

async function handleApi(home, req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const resource = parts[1];
  const id = parts[2] ? decodeURIComponent(parts[2]) : null;

  if (req.method === 'GET' && resource === 'health') {
    return sendJson(res, 200, { ok: true, version: VERSION, home, pending: (await loadPending(home)).proposals.length });
  }

  if (req.method === 'GET' && resource === 'stats') {
    const stats = await countStore(home);
    const config = await loadConfig(home);
    const { memories } = await loadMemories(home);
    const active = memories
      .filter((m) => inActiveArea(home, m))
      .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || String(b.updated).localeCompare(String(a.updated)))
      .slice(0, 5)
      .map((m) => publicMemory(m));
    return sendJson(res, 200, {
      ...stats,
      home,
      version: VERSION,
      config,
      recent: active,
      reports: (await listReports(home)).slice(0, 3),
    });
  }

  if (req.method === 'GET' && resource === 'memories' && !id) {
    const q = (url.searchParams.get('q') || '').trim();
    const type = url.searchParams.get('type') || '';
    const status = url.searchParams.get('status') || 'active';
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 200));
    const types = type ? [type] : null;
    const { memories } = await loadMemories(home, { includeArchived: true });
    let results = [];

    if (q) {
      const out = searchMemories(memories, q, { limit: 500, types, includeArchived: true });
      results = out.results.map((r) => ({ m: r.memory, snippet: r.snippet, score: r.score }));
    } else {
      results = memories
        .filter((m) => !types || types.includes(m.type))
        .map((m) => ({ m, snippet: m.body.replace(/\s+/g, ' ').slice(0, 150) }));
      results.sort(
        (a, b) =>
          (b.m.pinned ? 1 : 0) - (a.m.pinned ? 1 : 0) ||
          retentionScore(b.m) - retentionScore(a.m) ||
          b.m.importance - a.m.importance,
      );
    }

    if (status === 'active') results = results.filter((r) => inActiveArea(home, r.m));
    else if (status === 'archived') results = results.filter((r) => r.m.status === 'archived');
    else if (status !== 'all') results = results.filter((r) => r.m.status === status);

    return sendJson(res, 200, {
      total: results.length,
      query: q,
      memories: results.slice(0, limit).map((r) => publicMemory(r.m, { snippet: r.snippet, score: r.score })),
    });
  }

  if (req.method === 'GET' && resource === 'memories' && id) {
    const { memories } = await loadMemories(home, { includeArchived: true });
    const { memory, error } = findByRef(memories, id);
    if (!memory) return sendError(res, 404, error || '找不到记忆');
    return sendJson(res, 200, { memory: publicMemory(memory, { body: true }) });
  }

  if (req.method === 'POST' && resource === 'memories') {
    const body = await readJsonBody(req);
    const { memories } = await loadMemories(home);
    const similar = findSimilar(memories, {
      title: body.title,
      tags: body.tags,
      content: body.content,
    });
    const mem = await createMemory(home, {
      type: body.type,
      title: body.title,
      content: body.content,
      tags: body.tags,
      importance: body.importance,
      scope: body.scope || 'global',
      source: body.source || 'ui',
      pinned: Boolean(body.pinned),
      supersedes: body.supersedes,
      confidence: body.confidence,
    });
    return sendJson(res, 201, {
      memory: publicMemory(mem, { body: true }),
      similar: similar.map((s) => ({
        id: s.memory.id,
        title: s.memory.title,
        type: s.memory.type,
        similarity: s.similarity,
      })),
    });
  }

  if (req.method === 'PATCH' && resource === 'memories' && id) {
    const body = await readJsonBody(req);
    const patch = {};
    for (const key of ['title', 'body', 'tags', 'importance', 'confidence', 'scope', 'status', 'pinned', 'source', 'supersedes']) {
      if (body[key] !== undefined) patch[key] = body[key];
    }
    if (!Object.keys(patch).length) return sendError(res, 400, '没有要更新的字段');
    const mem = await updateMemory(home, id, patch);
    return sendJson(res, 200, { memory: publicMemory(mem, { body: true }) });
  }

  if (req.method === 'DELETE' && resource === 'memories' && id) {
    const body = await readJsonBody(req);
    const { memory } = await softForget(home, id, { reason: body.reason || 'UI 删除' });
    return sendJson(res, 200, { ok: true, id: memory.id, title: memory.title });
  }

  if (req.method === 'GET' && resource === 'pending') {
    const pending = await loadPending(home);
    return sendJson(res, 200, {
      ...pending,
      reports: await listReports(home),
    });
  }

  if (req.method === 'POST' && resource === 'dream') {
    const result = await analyzeDream(home);
    return sendJson(res, 200, {
      generatedAt: result.generatedAt,
      activeCount: result.activeCount,
      proposals: result.proposals,
      reportName: path.basename(result.reportPath),
    });
  }

  if (req.method === 'POST' && resource === 'apply') {
    const body = await readJsonBody(req);
    if (body.yes !== true) return sendError(res, 400, '缺少人工确认：yes=true');
    const ids = Array.isArray(body.ids) && body.ids.length ? body.ids.map(String) : ['all'];
    const out = await applyProposals(home, ids, { yes: true });
    return sendJson(res, 200, out);
  }

  if (req.method === 'GET' && resource === 'config') {
    return sendJson(res, 200, { config: await loadConfig(home) });
  }

  if (req.method === 'PATCH' && resource === 'config') {
    const body = await readJsonBody(req);
    const patch = {};
    for (const key of CONFIG_KEYS) {
      if (body[key] === undefined) continue;
      if (key === 'touchOnRecall') patch[key] = Boolean(body[key]);
      else {
        const n = Number(body[key]);
        if (!Number.isFinite(n) || n < 0) return sendError(res, 400, `${key} 必须是正数`);
        patch[key] = n;
      }
    }
    if (!Object.keys(patch).length) return sendError(res, 400, '没有可更新的配置');
    return sendJson(res, 200, { config: await updateConfig(home, patch) });
  }

  if (req.method === 'GET' && resource === 'context') {
    const budget = url.searchParams.get('budget');
    const project = url.searchParams.get('project') || undefined;
    const out = await buildBootstrap(home, { budgetChars: budget ? Number(budget) : undefined, project });
    return sendJson(res, 200, { text: out.text, stats: out.stats });
  }

  if (req.method === 'GET' && resource === 'rules') {
    return sendJson(res, 200, { text: await readRules(home) });
  }

  if (req.method === 'GET' && resource === 'reports') {
    if (!id) return sendJson(res, 200, { reports: await listReports(home) });
    if (!/^[\w.-]+\.md$/.test(id)) return sendError(res, 400, '非法报告名');
    try {
      const text = await fsp.readFile(path.join(home, 'dream', 'reports', id), 'utf8');
      return sendJson(res, 200, { name: id, text });
    } catch {
      return sendError(res, 404, '报告不存在');
    }
  }

  if (req.method === 'GET' && resource === 'gateway') {
    const mcpPath = path.join(REPO_DIR, 'mcp-server.mjs').replace(/\\/g, '/');
    const cliPath = path.join(REPO_DIR, 'cli.mjs').replace(/\\/g, '/');
    const storePath = home.replace(/\\/g, '/');
    const server = {
      command: 'node',
      args: [mcpPath],
      env: { LPM_HOME: storePath },
    };
    return sendJson(res, 200, {
      mcpPath,
      cliPath,
      storePath,
      rulesPath: path.join(home, 'RULES.md').replace(/\\/g, '/'),
      command: `node "${mcpPath}"`,
      cliCommand: `node "${cliPath}"`,
      claudeConfig: { mcpServers: { 'life-memory': server } },
      geminiConfig: { mcpServers: { 'life-memory': { ...server, timeout: 20000 } } },
    });
  }

  if (req.method === 'GET' && resource === 'agents' && !id) {
    return sendJson(res, 200, { agents: await buildAgents(home), registry: await loadAgentRegistry(home) });
  }

  if (req.method === 'POST' && resource === 'agents') {
    const body = await readJsonBody(req);
    const name = String(body.name || '').trim();
    if (!name) return sendError(res, 400, '模型名不能为空');
    if (name.length > 32) return sendError(res, 400, '模型名最长 32 字符');
    if (/[\u0000-\u001f\u007f]/.test(name)) return sendError(res, 400, '模型名包含非法字符');
    const registry = await loadAgentRegistry(home);
    if (!registry.agents.some((a) => a.name.toLowerCase() === name.toLowerCase())) {
      registry.agents.push({ name, note: String(body.note || '').slice(0, 120), created: nowIso() });
      await saveAgentRegistry(home, registry);
    }
    return sendJson(res, 200, { agents: await buildAgents(home), registry });
  }

  if (req.method === 'DELETE' && resource === 'agents' && id) {
    const registry = await loadAgentRegistry(home);
    const before = registry.agents.length;
    registry.agents = registry.agents.filter((a) => a.name.toLowerCase() !== id.toLowerCase());
    await saveAgentRegistry(home, registry);
    return sendJson(res, 200, { removed: before - registry.agents.length, agents: await buildAgents(home), registry });
  }

  if (req.method === 'POST' && resource === 'install-global') {
    const body = await readJsonBody(req);
    if (body.confirm !== true) return sendError(res, 400, '需要 confirm=true');
    const report = await installGlobal({ dryRun: Boolean(body.dryRun) });
    return sendJson(res, 200, report);
  }

  if (req.method === 'GET' && resource === 'connections') {
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 50));
    return sendJson(res, 200, { connections: await readConnections(home, limit) });
  }

  if (req.method === 'GET' && resource === 'export') {
    const text = await buildExport(home);
    res.writeHead(200, {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': `attachment; filename="life-memory-${new Date().toISOString().slice(0, 10)}.md"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    return res.end(text);
  }

  return sendError(res, 404, `未知 API：${url.pathname}`);
}

async function serveStatic(req, res, url) {
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/' || pathname === '') pathname = '/index.html';
  const file = path.resolve(UI_DIR, `.${pathname}`);
  if (file !== UI_DIR && !file.startsWith(UI_DIR + path.sep)) {
    return sendError(res, 403, '禁止访问');
  }
  try {
    const st = await fsp.stat(file);
    if (!st.isFile()) return sendError(res, 404, 'Not found');
    const data = await fsp.readFile(file);
    const headers = {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
    };
    if (file.endsWith('.html')) {
      headers['Content-Security-Policy'] =
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self';";
    }
    res.writeHead(200, headers);
    res.end(data);
  } catch {
    sendError(res, 404, 'Not found');
  }
}

export async function startServer(options = {}) {
  const home = resolveHome(options.home);
  const host = options.host || '127.0.0.1';
  const port = Number.isFinite(options.port) ? options.port : 0;
  await initStore(home);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${host}`);
      if (!url.pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return sendError(res, 405, 'Method not allowed');
        return await serveStatic(req, res, url);
      }
      if (MUTATING.has(req.method) && req.headers['x-lpm'] !== '1') {
        return sendError(res, 403, '缺少 X-LPM 请求头');
      }
      return await handleApi(home, req, res, url);
    } catch (e) {
      if (!res.headersSent) sendError(res, 400, e.message || '请求失败');
      else res.end();
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });

  const actualPort = server.address().port;
  const url = `http://${host}:${actualPort}`;
  return {
    server,
    home,
    host,
    port: actualPort,
    url,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const envPort = Number(process.env.LPM_UI_PORT || 0);
  startServer({ port: Number.isFinite(envPort) ? envPort : 0 })
    .then((info) => {
      console.log(`共享记忆库 UI: ${info.url}`);
      console.log(`记忆库: ${info.home}`);
    })
    .catch((e) => {
      console.error(`启动失败: ${e.message}`);
      process.exit(1);
    });
}
