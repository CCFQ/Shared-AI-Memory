import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_DIR = path.resolve(__dirname, '..');
export const TEMPLATE_DIR = path.join(REPO_DIR, 'templates');
export const DEFAULT_HOME = path.join(REPO_DIR, 'store');

export const TYPES = ['preference', 'decision', 'fact', 'project', 'session'];
export const TYPE_LABELS = {
  preference: '个人偏好 / 表达风格',
  decision: '关键决策',
  fact: '稳定事实',
  project: '项目架构',
  session: '临时上下文',
};

export const DEFAULT_CONFIG = {
  version: 1,
  staleDays: 120,
  sessionRetentionDays: 30,
  maxActiveMemories: 500,
  duplicateJaccard: 0.55,
  contextBudgetChars: 9000,
  touchOnRecall: true,
  maxContentChars: 50000,
};

const SECRET_PATTERNS = [
  { name: 'OpenAI/Anthropic 风格密钥', re: /\b(?:sk|rk)-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'GitHub Token', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { name: 'AWS Access Key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: '私钥', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: '疑似密码赋值', re: /\b(?:password|passwd|pwd|api[_-]?key|secret|token)\s*[:=]\s*['"]?[^\s'"]{8,}/i },
];

export function resolveHome(explicit) {
  const home = explicit || process.env.LPM_HOME || DEFAULT_HOME;
  return path.resolve(home);
}

export function nowIso() {
  return new Date().toISOString();
}

export function stampForFile(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

export function formatLocal(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function ageDays(iso, now = Date.now()) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return Infinity;
  return (now - t) / 86400000;
}

export function checkSecrets(text) {
  const found = [];
  for (const p of SECRET_PATTERNS) {
    if (p.re.test(text)) found.push(p.name);
  }
  return found;
}

export async function ensureDirs(home) {
  const dirs = [
    '',
    'memories',
    ...TYPES.map((t) => path.join('memories', t)),
    'inbox',
    'dream',
    'dream/reports',
    'archive',
    'trash',
  ];
  for (const d of dirs) {
    await fsp.mkdir(path.join(home, d), { recursive: true });
  }
}

export async function initStore(home) {
  await ensureDirs(home);
  const created = [];

  const rulesPath = path.join(home, 'RULES.md');
  if (!fs.existsSync(rulesPath)) {
    await fsp.copyFile(path.join(TEMPLATE_DIR, 'RULES.md'), rulesPath);
    created.push('RULES.md');
  }

  const configPath = path.join(home, 'config.json');
  if (!fs.existsSync(configPath)) {
    await fsp.writeFile(configPath, JSON.stringify(DEFAULT_CONFIG, null, 2) + '\n', 'utf8');
    created.push('config.json');
  }

  const indexTpl = path.join(TEMPLATE_DIR, 'MEMORY.md');
  const indexPath = path.join(home, 'MEMORY.md');
  if (!fs.existsSync(indexPath)) {
    await fsp.copyFile(indexTpl, indexPath);
    created.push('MEMORY.md');
  }

  // 首次初始化时重建一次索引，保证格式最新。
  const { memories } = await loadMemories(home);
  await regenerateIndex(home, memories);

  return { home, created };
}

export async function loadConfig(home) {
  const p = path.join(home, 'config.json');
  try {
    const raw = await fsp.readFile(p, 'utf8');
    return { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export async function saveConfig(home, config) {
  const p = path.join(home, 'config.json');
  await fsp.writeFile(p, JSON.stringify(config, null, 2) + '\n', 'utf8');
}

export function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const raw = line.slice(idx + 1).trim();
    meta[key] = parseScalar(raw);
  }
  return { meta, body: text.slice(m[0].length) };
}

function parseScalar(raw) {
  if (raw === '') return '';
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (raw === 'null' || raw === '~') return null;
  if (raw.startsWith('[') || raw.startsWith('{')) {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  if (/^-?\d+(?:\.\d+)?$/.test(raw)) return Number(raw);
  if (raw.startsWith('"')) {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  return raw;
}

function fmtValue(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(v);
}

const META_ORDER = [
  'id', 'type', 'scope', 'title', 'tags', 'importance', 'confidence', 'status',
  'pinned', 'created', 'updated', 'last_used', 'use_count', 'source',
  'supersedes', 'merged_into',
];

export function serializeMemory(meta, body) {
  const lines = ['---'];
  for (const key of META_ORDER) {
    if (meta[key] !== undefined) lines.push(`${key}: ${fmtValue(meta[key])}`);
  }
  for (const [key, value] of Object.entries(meta)) {
    if (!META_ORDER.includes(key)) lines.push(`${key}: ${fmtValue(value)}`);
  }
  lines.push('---', '');
  return `${lines.join('\n')}${body.replace(/^\n+/, '')}`;
}

export function normalizeMeta(meta, filePath) {
  const m = { ...meta };
  m.id = String(m.id || path.basename(filePath, '.md'));
  m.type = TYPES.includes(m.type) ? m.type : 'fact';
  m.scope = String(m.scope || 'global');
  m.title = String(m.title || path.basename(filePath, '.md'));
  m.tags = Array.isArray(m.tags) ? m.tags.map(String) : [];
  m.importance = Number.isFinite(Number(m.importance)) ? Math.min(5, Math.max(1, Number(m.importance))) : 3;
  m.confidence = Number.isFinite(Number(m.confidence)) ? Math.min(1, Math.max(0, Number(m.confidence))) : 0.9;
  m.status = String(m.status || 'active');
  m.pinned = Boolean(m.pinned);
  m.created = String(m.created || nowIso());
  m.updated = String(m.updated || m.created);
  m.last_used = String(m.last_used || m.updated);
  m.use_count = Number.isFinite(Number(m.use_count)) ? Number(m.use_count) : 0;
  m.source = normalizeSource(m.source);
  m.supersedes = Array.isArray(m.supersedes) ? m.supersedes.map(String) : [];
  m.merged_into = m.merged_into ? String(m.merged_into) : null;
  m.path = filePath;
  return m;
}

export function memoryToMeta(mem) {
  const { path: _p, ...rest } = mem;
  return rest;
}

async function walkMarkdown(dir) {
  const out = [];
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch (e) {
    if (e.code === 'ENOENT') return out;
    throw e;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await walkMarkdown(full)));
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      out.push(full);
    }
  }
  return out;
}

export async function loadMemories(home, options = {}) {
  const { includeArchived = false } = options;
  const root = path.join(home, 'memories');
  const files = await walkMarkdown(root);
  if (includeArchived) files.push(...(await walkMarkdown(path.join(home, 'archive'))));

  const memories = [];
  const errors = [];
  for (const file of files) {
    try {
      const text = await fsp.readFile(file, 'utf8');
      const { meta, body } = parseFrontmatter(text);
      const m = normalizeMeta(meta, file);
      m.body = body.trim();
      memories.push(m);
    } catch (e) {
      errors.push({ file, error: e.message });
    }
  }
  memories.sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
  return { memories, errors };
}

function cleanTitle(title) {
  return String(title)
    .normalize('NFKC')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36) || 'memory';
}

function newId() {
  const stamp = Date.now().toString(36);
  const rand = crypto.randomBytes(3).toString('hex');
  return `mem_${stamp}${rand}`;
}

function normalizeSource(value) {
  const raw = String(value || 'unknown').split(/[;；,\n]/)[0].trim();
  return raw.slice(0, 40) || 'unknown';
}

function normalizeTags(tags) {
  if (tags === undefined || tags === null) return [];
  const list = Array.isArray(tags) ? tags : String(tags).split(/[,，]/);
  return [...new Set(list.map((t) => String(t).trim()).filter(Boolean))].slice(0, 20);
}

export async function createMemory(home, input, options = {}) {
  const config = await loadConfig(home);
  const type = String(input.type || '').trim();
  if (!TYPES.includes(type)) {
    throw new Error(`type 必须是 ${TYPES.join(' / ')} 之一`);
  }
  const title = String(input.title || '').trim();
  const content = String(input.content || '').trim();
  if (!title) throw new Error('title 不能为空');
  if (!content) throw new Error('content 不能为空');
  if (content.length > config.maxContentChars) {
    throw new Error(`content 超过上限 ${config.maxContentChars} 字符`);
  }
  if (!options.allowSecrets) {
    const secrets = checkSecrets(`${title}\n${content}`);
    if (secrets.length) {
      throw new Error(`疑似敏感信息（${secrets.join('、')}）。规则禁止入库；如确需记录请改用 --allow-secrets，并只存位置不存值。`);
    }
  }

  const now = nowIso();
  const id = newId();
  const mem = {
    id,
    type,
    scope: String(input.scope || 'global').trim() || 'global',
    title,
    tags: normalizeTags(input.tags),
    importance: input.importance ?? 3,
    confidence: input.confidence ?? 0.9,
    status: 'active',
    pinned: Boolean(input.pinned),
    created: now,
    updated: now,
    last_used: now,
    use_count: 0,
    source: normalizeSource(input.source || 'unknown'),
    supersedes: Array.isArray(input.supersedes)
      ? input.supersedes.map(String)
      : input.supersedes
        ? String(input.supersedes).split(/[,，]/).map((s) => s.trim()).filter(Boolean)
        : [],
    merged_into: null,
    body: content,
  };
  mem.importance = Math.min(5, Math.max(1, Number(mem.importance) || 3));

  const fileName = `${stampForFile()}-${id.slice(-6)}-${cleanTitle(title)}.md`;
  const dir = path.join(home, 'memories', type);
  await fsp.mkdir(dir, { recursive: true });
  const filePath = path.join(dir, fileName);
  mem.path = filePath;

  await writeMemoryFile(mem, { overwrite: false });
  await appendJournal(home, {
    ts: now,
    action: 'create',
    id,
    type,
    title,
    source: mem.source,
    scope: mem.scope,
  });

  const { memories } = await loadMemories(home);
  await regenerateIndex(home, memories);
  return mem;
}

export async function writeMemoryFile(mem, options = {}) {
  const meta = memoryToMeta(mem);
  const text = serializeMemory(meta, mem.body || '');
  if (options.overwrite === false && fs.existsSync(mem.path)) {
    throw new Error(`文件已存在：${mem.path}`);
  }
  await fsp.writeFile(mem.path, text, 'utf8');
}

export async function updateMemory(home, id, patch, options = {}) {
  const { memories } = await loadMemories(home);
  const { memory, error } = findByRef(memories, id);
  if (!memory) throw new Error(error || `找不到记忆：${id}`);

  const allowed = ['title', 'tags', 'importance', 'confidence', 'scope', 'status', 'pinned', 'source', 'supersedes', 'body'];
  for (const key of allowed) {
    if (patch[key] === undefined) continue;
    if (key === 'tags') memory.tags = normalizeTags(patch.tags);
    else if (key === 'importance') memory.importance = Math.min(5, Math.max(1, Number(patch.importance) || 3));
    else if (key === 'confidence') memory.confidence = Math.min(1, Math.max(0, Number(patch.confidence) || 0));
    else if (key === 'pinned') memory.pinned = Boolean(patch.pinned);
    else if (key === 'supersedes') {
      memory.supersedes = Array.isArray(patch.supersedes)
        ? patch.supersedes.map(String)
        : String(patch.supersedes).split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    } else if (key === 'source') {
      memory.source = normalizeSource(patch.source);
    } else if (key === 'importance' || key === 'scope' || key === 'status' || key === 'title') {
      memory[key] = String(patch[key]);
    } else if (key === 'body') {
      memory.body = String(patch.body);
    }
  }
  memory.updated = nowIso();
  await writeMemoryFile(memory, { overwrite: true });
  await appendJournal(home, {
    ts: memory.updated,
    action: 'update',
    id: memory.id,
    type: memory.type,
    title: memory.title,
    source: memory.source,
  });
  if (options.regenerate !== false) {
    const { memories: all } = await loadMemories(home);
    await regenerateIndex(home, all);
  }
  return memory;
}

export async function touchMemories(home, ids) {
  if (!ids.length) return 0;
  const { memories } = await loadMemories(home);
  let changed = 0;
  for (const m of memories) {
    if (!ids.includes(m.id)) continue;
    m.last_used = nowIso();
    m.use_count += 1;
    await writeMemoryFile(m, { overwrite: true });
    changed++;
  }
  return changed;
}

export function findByRef(memories, ref) {
  const raw = String(ref || '').trim();
  if (!raw) return { memory: null, error: '缺少 id' };
  const exact = memories.find((m) => m.id === raw);
  if (exact) return { memory: exact };
  const prefix = memories.filter((m) => m.id.startsWith(raw));
  if (prefix.length === 1) return { memory: prefix[0] };
  if (prefix.length > 1) return { memory: null, error: `id 前缀不唯一：${raw}` };
  const byTitle = memories.filter((m) => m.title === raw);
  if (byTitle.length === 1) return { memory: byTitle[0] };
  if (byTitle.length > 1) return { memory: null, error: `标题不唯一：${raw}` };
  return { memory: null, error: `找不到记忆：${raw}` };
}

export async function appendJournal(home, entry) {
  const day = new Date().toISOString().slice(0, 10);
  const file = path.join(home, 'inbox', `${day}.jsonl`);
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.appendFile(file, JSON.stringify(entry) + '\n', 'utf8');
}

async function uniqueDest(dir, fileName) {
  await fsp.mkdir(dir, { recursive: true });
  let dest = path.join(dir, fileName);
  if (!fs.existsSync(dest)) return dest;
  const ext = path.extname(fileName);
  const base = path.basename(fileName, ext);
  dest = path.join(dir, `${base}-${Date.now().toString(36)}${ext}`);
  return dest;
}

export async function moveMemoryTo(home, mem, area) {
  if (!['archive', 'trash'].includes(area)) throw new Error(`未知区域：${area}`);
  const dir = area === 'archive' ? path.join(home, 'archive', mem.type) : path.join(home, 'trash');
  const dest = await uniqueDest(dir, path.basename(mem.path));
  await fsp.rename(mem.path, dest);
  mem.path = dest;
  await appendJournal(home, {
    ts: nowIso(),
    action: area === 'archive' ? 'archive' : 'trash',
    id: mem.id,
    type: mem.type,
    title: mem.title,
    source: 'system',
  });
  return dest;
}

export async function regenerateIndex(home, activeMemories) {
  const all = activeMemories || (await loadMemories(home)).memories;
  const active = all.filter((m) => m.status === 'active').sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (b.importance !== a.importance) return b.importance - a.importance;
    return String(b.updated).localeCompare(String(a.updated));
  });

  const groups = new Map(TYPES.map((t) => [t, []]));
  for (const m of active) groups.get(m.type).push(m);

  const lines = [
    '# 共享记忆索引（MEMORY.md）',
    '',
    '> 自动生成，请勿手改。运行 `node cli.mjs doctor --fix-index` 可重建。',
    `> 生成时间：${formatLocal(nowIso())} · 活跃 ${active.length} 条`,
    '',
    '## 使用方式',
    '',
    '- 程序调用：MCP `memory_recall` / `memory_write` / `memory_bootstrap`',
    '- 命令行：`node cli.mjs recall "关键词"`，`node cli.mjs context`',
    '',
  ];

  for (const type of TYPES) {
    const list = groups.get(type);
    lines.push(`## ${TYPE_LABELS[type]}（${list.length}）`, '');
    if (!list.length) {
      lines.push('_暂无_', '');
      continue;
    }
    for (const m of list) {
      const pin = m.pinned ? '📌 ' : '';
      const summary = m.body.replace(/\s+/g, ' ').slice(0, 90);
      const rel = path.relative(home, m.path).split(path.sep).join('/');
      const tags = m.tags.length ? ` · #${m.tags.join(' #')}` : '';
      lines.push(`- ${pin}**[${m.title}](${rel})** — ${summary}`);
      lines.push(`  \`${m.id}\` · imp ${m.importance} · 用过 ${m.use_count} 次 · 更新 ${formatLocal(m.updated)}${tags}`);
    }
    lines.push('');
  }

  const pendingPath = path.join(home, 'dream', 'pending.json');
  let pendingCount = 0;
  try {
    const pending = JSON.parse(await fsp.readFile(pendingPath, 'utf8'));
    pendingCount = Array.isArray(pending.proposals) ? pending.proposals.length : 0;
  } catch {
    // ignore
  }
  if (pendingCount > 0) {
    lines.push('## 待确认', '', `- 有 ${pendingCount} 条梦整理提案待人工确认：\`node cli.mjs review\``, '');
  }

  await fsp.writeFile(path.join(home, 'MEMORY.md'), lines.join('\n'), 'utf8');
  return { active: active.length, pending: pendingCount };
}

export async function readRules(home) {
  try {
    return await fsp.readFile(path.join(home, 'RULES.md'), 'utf8');
  } catch {
    return '';
  }
}

export async function countStore(home) {
  const { memories, errors } = await loadMemories(home, { includeArchived: true });
  const active = memories.filter((m) => m.status === 'active' && m.path.startsWith(path.join(home, 'memories')));
  const archived = memories.filter((m) => m.status === 'archived' || m.path.startsWith(path.join(home, 'archive')));
  let trash = 0;
  try {
    trash = (await fsp.readdir(path.join(home, 'trash'))).filter((f) => f.endsWith('.md')).length;
  } catch {
    // ignore
  }
  const byType = Object.fromEntries(TYPES.map((t) => [t, active.filter((m) => m.type === t).length]));
  let pending = 0;
  try {
    const p = JSON.parse(await fsp.readFile(path.join(home, 'dream', 'pending.json'), 'utf8'));
    pending = Array.isArray(p.proposals) ? p.proposals.length : 0;
  } catch {
    // ignore
  }
  return { active: active.length, archived: archived.length, trash, pending, byType, errors: errors.length };
}
