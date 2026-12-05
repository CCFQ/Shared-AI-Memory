#!/usr/bin/env node
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  REPO_DIR,
  TYPES,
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
  regenerateIndex,
  checkSecrets,
  formatLocal,
  nowIso,
} from './lib/store.mjs';
import { searchMemories, findSimilar, tokenSet, jaccard, retentionScore } from './lib/search.mjs';
import { buildBootstrap } from './lib/context.mjs';
import { analyzeDream, loadPending, applyProposals, softForget, updateConfig } from './lib/dream.mjs';

const VERSION = '1.0.0';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.join(__dirname, 'cli.mjs');
const MCP_PATH = path.join(__dirname, 'mcp-server.mjs');
const posix = (p) => p.replace(/\\/g, '/');

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const body = a.slice(2);
      const eq = body.indexOf('=');
      if (eq !== -1) {
        flags[body.slice(0, eq)] = body.slice(eq + 1);
      } else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) {
        flags[body] = argv[++i];
      } else {
        flags[body] = true;
      }
    } else {
      positionals.push(a);
    }
  }
  return { positionals, flags };
}

function extractHome(argv) {
  let home = null;
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--home') {
      home = argv[++i];
    } else if (a.startsWith('--home=')) {
      home = a.slice(7);
    } else {
      out.push(a);
    }
  }
  return { home, argv: out };
}

const isOn = (v) => v === true || v === 'true' || v === '1' || v === 'yes' || v === 'on';

async function readInput(flags) {
  if (flags.content) return String(flags.content);
  if (flags.file) {
    if (flags.file === '-') return (await readStdin()).trim();
    return (await fsp.readFile(path.resolve(String(flags.file)), 'utf8')).trim();
  }
  if (flags.stdin) return (await readStdin()).trim();
  return '';
}

function readStdin() {
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => (data += chunk));
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', reject);
  });
}

function usage() {
  console.log(`
本地共享记忆库 · life-partner-memory v${VERSION}

用法：
  node cli.mjs <command> [options]

核心命令：
  init                              初始化记忆库（幂等）
  add --type <t> --title <t> --content <c>
                                    写入一条记忆
       可选：--tags a,b --importance 1-5 --scope global --source claude
             --pinned --supersedes id1,id2 --file <路径> --stdin
  recall <关键词>                   检索（默认 8 条；--limit N --types preference,decision）
  context                           输出“启动包”：规则 + 分层记忆（给任意模型用）
  list                              列出记忆（--type --status --all --limit）
  show <id>                         查看完整记忆
  update <id>                       更新字段（--body --title --importance --tags --pinned ...）
  forget <id>                       软删除到 trash/（可恢复）

做梦整理：
  dream                             复盘：查重 / 过期 / 容量，生成提案（不自动执行）
  review                            查看待人工确认的提案
  apply <id...|all> --yes           执行已确认的提案（合并 / 归档）
  stats                             统计
  doctor [--fix-index]              健康检查
  export [--out 文件]               导出全部记忆为 Markdown

接入：
  wire claude|gemini|agents|all [--out 目录]
                                    生成对应模型的接入文件与 MCP 配置
  install-global [--dry-run]        写入 Claude / Codex / Gemini 的全局 MCP 配置与启动指令
  mcp                               以 stdio MCP 服务器方式启动（供各模型调用）
  config [key=value ...]            查看 / 修改阈值配置

记忆类型：${TYPES.join(' / ')}
记忆库位置：LPM_HOME 或 ${posix(path.join(REPO_DIR, 'store'))}
`);
}

function printMemoryResult(r, i, total) {
  const m = r.memory;
  console.log(`${i + 1}. [${m.type}] ${m.title}${m.pinned ? ' 📌' : ''}`);
  console.log(`   ${m.id} · 分数 ${r.score} · imp ${m.importance} · 用过 ${m.use_count} 次 · ${formatLocal(m.updated)}`);
  if (m.tags.length) console.log(`   #${m.tags.join(' #')}`);
  if (r.snippet) console.log(`   ${r.snippet}`);
  if (i < total - 1) console.log('');
}

async function cmdInit(home, flags) {
  const { created } = await initStore(home);
  if (isOn(flags.seed)) {
    console.log('（已初始化；如需示例记忆请用 add 写入）');
  }
  console.log(`✔ 记忆库已就绪：${home}`);
  if (created.length) console.log(`  新建：${created.join('、')}`);
  console.log(`  规则：${path.join(home, 'RULES.md')}`);
  console.log(`  索引：${path.join(home, 'MEMORY.md')}`);
}

async function cmdAdd(home, positionals, flags) {
  const type = String(flags.type || '').trim();
  const title = String(flags.title || positionals[0] || '').trim();
  const content = await readInput(flags);
  if (!type || !title || !content) {
    throw new Error('缺少参数。示例：node cli.mjs add --type preference --title "称呼" --content "叫我..." --tags 表达 --source claude');
  }
  const { memories } = await loadMemories(home);
  const tags = flags.tags ? String(flags.tags).split(/[,，]/).map((s) => s.trim()).filter(Boolean) : [];
  const similar = findSimilar(memories, { title, tags, content });
  const mem = await createMemory(
    home,
    {
      type,
      title,
      content,
      tags,
      importance: Number(flags.importance || 3),
      scope: flags.scope || 'global',
      source: flags.source || process.env.LPM_AGENT || 'cli',
      pinned: isOn(flags.pinned),
      supersedes: flags.supersedes,
      confidence: flags.confidence,
    },
    { allowSecrets: isOn(flags['allow-secrets']) },
  );

  console.log(`✔ 已写入 ${mem.type} / ${mem.title}`);
  console.log(`  id: ${mem.id}`);
  console.log(`  文件: ${mem.path}`);
  if (similar.length) {
    console.log('\n⚠ 检测到可能相似的已有记忆（确认是否需要合并 / 更新，而不是新增）：');
    for (const s of similar) {
      console.log(`  - [${s.memory.type}] ${s.memory.title} (${s.memory.id}) · 相似度 ${s.similarity}`);
    }
  }
}

async function cmdRecall(home, positionals, flags) {
  const query = String(flags.query || positionals.join(' ')).trim();
  const config = await loadConfig(home);
  const { memories } = await loadMemories(home, { includeArchived: isOn(flags['include-archived']) });
  const types = flags.types ? String(flags.types).split(/[,，]/).map((s) => s.trim()).filter(Boolean) : null;
  const limit = Math.max(1, Number(flags.limit || 8));
  const out = searchMemories(memories, query, {
    limit,
    types,
    includeArchived: isOn(flags['include-archived']),
  });
  if (!out.results.length) {
    console.log(query ? `没有找到与「${query}」相关的记忆。` : '记忆库还是空的。');
    return;
  }
  if (config.touchOnRecall && !isOn(flags['no-touch'])) {
    await touchMemories(home, out.results.map((r) => r.memory.id));
    for (const r of out.results) {
      r.memory.use_count += 1;
      r.memory.last_used = nowIso();
    }
  }
  console.log(query ? `检索「${query}」：${out.results.length} 条\n` : `按留存分排序：${out.results.length} 条\n`);
  out.results.forEach((r, i) => printMemoryResult(r, i, out.results.length));
}

async function cmdList(home, flags) {
  const { memories } = await loadMemories(home, { includeArchived: isOn(flags.all) });
  const type = flags.type ? String(flags.type) : null;
  const status = flags.status ? String(flags.status) : isOn(flags.all) ? null : 'active';
  const limit = Math.max(1, Number(flags.limit || 50));
  let list = memories.filter((m) => (!type || m.type === type) && (!status || m.status === status));
  list = list
    .slice()
    .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || retentionScore(b) - retentionScore(a))
    .slice(0, limit);
  if (!list.length) {
    console.log('没有匹配的记忆。');
    return;
  }
  for (const m of list) {
    console.log(`${m.pinned ? '📌 ' : '   '}[${m.type}] ${m.title}`);
    console.log(`      ${m.id} · imp ${m.importance} · ${m.status} · 用过 ${m.use_count} 次 · ${formatLocal(m.updated)}`);
  }
}

async function cmdShow(home, positionals, flags) {
  if (!positionals[0]) throw new Error('用法：node cli.mjs show <id|标题>');
  const { memories } = await loadMemories(home, { includeArchived: true });
  const { memory, error } = findByRef(memories, positionals[0]);
  if (!memory) throw new Error(error);
  console.log(`# ${memory.title}`);
  console.log(`id: ${memory.id}`);
  console.log(`type: ${memory.type} · scope: ${memory.scope} · status: ${memory.status}${memory.pinned ? ' · pinned' : ''}`);
  console.log(`importance: ${memory.importance} · confidence: ${memory.confidence} · use_count: ${memory.use_count}`);
  console.log(`source: ${memory.source} · created: ${formatLocal(memory.created)} · updated: ${formatLocal(memory.updated)}`);
  if (memory.tags.length) console.log(`tags: ${memory.tags.join(', ')}`);
  if (memory.supersedes.length) console.log(`supersedes: ${memory.supersedes.join(', ')}`);
  if (memory.merged_into) console.log(`merged_into: ${memory.merged_into}`);
  console.log(`file: ${memory.path}`);
  console.log('\n---\n');
  console.log(memory.body);
}

async function cmdUpdate(home, positionals, flags) {
  const ref = positionals[0] || flags.id;
  if (!ref) throw new Error('用法：node cli.mjs update <id> [--body ...] [--importance 4] ...');
  const patch = {};
  for (const key of ['title', 'tags', 'importance', 'confidence', 'scope', 'status', 'source', 'supersedes']) {
    if (flags[key] !== undefined) patch[key] = flags[key];
  }
  if (flags.pinned !== undefined) patch.pinned = isOn(flags.pinned);
  const body = await readInput({ content: flags.body, file: flags.file, stdin: flags.stdin });
  if (body) patch.body = body;
  if (!Object.keys(patch).length) throw new Error('没有要更新的字段。');
  const mem = await updateMemory(home, String(ref), patch);
  console.log(`✔ 已更新 ${mem.id} «${mem.title}»`);
}

async function cmdForget(home, positionals, flags) {
  if (!positionals[0]) throw new Error('用法：node cli.mjs forget <id> [--reason 原因]');
  const { memory, dest } = await softForget(home, positionals[0], { reason: flags.reason });
  console.log(`✔ 已移入回收站：${memory.title} (${memory.id})`);
  console.log(`  ${dest}`);
  console.log('  可恢复：把文件移回 memories/ 并重建索引（doctor --fix-index）。');
}

async function cmdContext(home, flags) {
  const out = await buildBootstrap(home, {
    budgetChars: flags.budget ? Number(flags.budget) : undefined,
    project: flags.project,
  });
  if (flags.out) {
    const file = path.resolve(String(flags.out));
    await fsp.writeFile(file, out.text, 'utf8');
    console.log(`✔ 启动包已写入：${file}`);
    console.log(`  活跃 ${out.stats.active} 条 · 纳入 ${out.stats.included} 条 · 约 ${out.stats.chars} 字符`);
    return;
  }
  console.log(out.text);
}

async function cmdDream(home, flags) {
  const result = await analyzeDream(home);
  if (isOn(flags.json)) {
    const { report, ...rest } = result;
    console.log(JSON.stringify(rest, null, 2));
    return;
  }
  console.log('✔ 梦整理完成（只生成提案，不自动执行）');
  console.log(`  活跃记忆：${result.activeCount} 条`);
  console.log(`  待确认提案：${result.proposals.length} 条`);
  console.log(`  报告：${result.reportPath}`);
  if (result.proposals.length) {
    const merges = result.proposals.filter((p) => p.action === 'merge').length;
    const archives = result.proposals.filter((p) => p.action === 'archive').length;
    console.log(`  其中：合并 ${merges} 组、归档 ${archives} 条`);
    console.log('\n下一步：node cli.mjs review');
  }
}

async function cmdReview(home) {
  const pending = await loadPending(home);
  if (!pending.proposals.length) {
    console.log('没有待确认的提案。运行 node cli.mjs dream 生成复盘。');
    return;
  }
  console.log(`待确认提案：${pending.proposals.length} 条（生成于 ${formatLocal(pending.generatedAt)}）\n`);
  for (const p of pending.proposals) {
    if (p.action === 'merge') {
      console.log(`- ${p.id} [合并] 保留 ${p.keep} ← ${p.ids.join(', ')}`);
      console.log(`  标题：${p.titles.map((t) => `«${t}»`).join(' ← ')}`);
    } else {
      console.log(`- ${p.id} [${p.action}] ${p.ids.join(', ')} «${p.titles?.[0] || ''}»`);
    }
    console.log(`  原因：${p.reason}`);
  }
  console.log('\n确认后执行：');
  console.log('  node cli.mjs apply all --yes');
  console.log('  node cli.mjs apply ' + pending.proposals[0].id + ' --yes');
}

async function cmdApply(home, positionals, flags) {
  const refs = positionals.length ? positionals : ['all'];
  if (!isOn(flags.yes)) {
    throw new Error('归档 / 合并需要人工确认。查看提案后，加 --yes 执行。');
  }
  const out = await applyProposals(home, refs, { yes: true });
  console.log(`✔ 已执行 ${out.applied.length} 条提案`);
  for (const a of out.applied) {
    if (a.action === 'merge') console.log(`  [合并] 保留 ${a.keep}，归档 ${a.archived.join(', ')}`);
    else console.log(`  [${a.action}] ${(a.archived || [a.id]).join(', ')}`);
  }
  if (out.skipped.length) {
    console.log(`⚠ 跳过 ${out.skipped.length} 条：`);
    for (const s of out.skipped) console.log(`  - ${s.id}: ${s.reason}`);
  }
  console.log(`  剩余待确认：${out.remaining} 条`);
}

async function cmdStats(home) {
  const stats = await countStore(home);
  const config = await loadConfig(home);
  console.log(`记忆库：${home}`);
  console.log(`活跃：${stats.active} · 归档：${stats.archived} · 回收站：${stats.trash} · 待确认：${stats.pending}`);
  console.log('按类型：');
  for (const t of TYPES) console.log(`  ${t.padEnd(12)} ${stats.byType[t]}`);
  if (stats.errors) console.log(`⚠ 解析失败文件：${stats.errors}`);
  console.log('\n阈值：');
  for (const key of ['staleDays', 'sessionRetentionDays', 'maxActiveMemories', 'duplicateJaccard', 'contextBudgetChars', 'touchOnRecall']) {
    console.log(`  ${key}: ${config[key]}`);
  }
}

async function cmdDoctor(home, flags) {
  const issues = [];
  const checks = [];
  const mustExist = ['RULES.md', 'MEMORY.md', 'config.json', 'memories', 'inbox', 'dream', 'trash', 'archive'];
  for (const item of mustExist) {
    const exists = fs.existsSync(path.join(home, item));
    checks.push(`${exists ? '✔' : '✖'} ${item}`);
    if (!exists) issues.push(`缺少 ${item}，运行 node cli.mjs init`);
  }

  const { memories, errors } = await loadMemories(home, { includeArchived: true });
  if (errors.length) {
    for (const e of errors) issues.push(`解析失败：${e.file}（${e.error}）`);
  } else {
    checks.push(`✔ ${memories.length} 个记忆文件可解析`);
  }

  const active = memories.filter((m) => m.status === 'active' && m.path.startsWith(path.join(home, 'memories')));
  const config = await loadConfig(home);
  const secretHits = [];
  for (const m of active) {
    const found = checkSecrets(`${m.title}\n${m.body}`);
    if (found.length) secretHits.push(`${m.id} «${m.title}»：${found.join('、')}`);
  }
  if (secretHits.length) {
    issues.push(...secretHits.map((s) => `疑似敏感信息：${s}`));
  } else {
    checks.push('✔ 未发现明显密钥 / 密码模式');
  }

  const dupPairs = [];
  const eligible = active.filter((m) => m.type !== 'session' && m.body.length >= 20);
  for (let i = 0; i < eligible.length; i++) {
    for (let j = i + 1; j < eligible.length; j++) {
      if (eligible[i].type !== eligible[j].type) continue;
      const sim = jaccard(
        tokenSet(`${eligible[i].title} ${eligible[i].tags.join(' ')} ${eligible[i].body}`),
        tokenSet(`${eligible[j].title} ${eligible[j].tags.join(' ')} ${eligible[j].body}`),
      );
      if (sim >= config.duplicateJaccard) dupPairs.push({ a: eligible[i], b: eligible[j], sim });
    }
  }
  if (dupPairs.length) {
    issues.push(`发现 ${dupPairs.length} 对高相似记忆，建议运行 dream 合并`);
  } else {
    checks.push('✔ 未发现高相似重复');
  }

  const pending = await loadPending(home);
  checks.push(pending.proposals.length ? `⚠ ${pending.proposals.length} 条梦整理提案待确认` : '✔ 无待确认提案');

  if (isOn(flags['fix-index'])) {
    await regenerateIndex(home, memories);
    checks.push('✔ 索引已重建');
  } else {
    const idx = fs.existsSync(path.join(home, 'MEMORY.md')) ? await fsp.readFile(path.join(home, 'MEMORY.md'), 'utf8') : '';
    checks.push(idx.includes(`活跃 ${active.length} 条`) ? '✔ 索引计数一致' : '⚠ 索引可能过期，运行 doctor --fix-index');
  }

  for (const c of checks) console.log(c);
  if (issues.length) {
    console.log(`\n发现 ${issues.length} 个问题：`);
    for (const i of issues) console.log(`  - ${i}`);
    process.exitCode = errors.length ? 1 : 0;
  } else {
    console.log('\n✔ 记忆库健康。');
  }
}

async function cmdExport(home, flags) {
  const { memories } = await loadMemories(home, { includeArchived: !isOn(flags['active-only']) });
  const config = await loadConfig(home);
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const outFile = path.resolve(String(flags.out || `life-memory-export-${stamp}.md`));
  const lines = [
    '# 共享记忆导出',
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
  await fsp.writeFile(outFile, lines.join('\n'), 'utf8');
  console.log(`✔ 已导出 ${memories.length} 条记忆：${outFile}`);
}

async function cmdConfig(home, positionals) {
  if (!positionals.length) {
    console.log(JSON.stringify(await loadConfig(home), null, 2));
    return;
  }
  const patch = {};
  for (const pair of positionals) {
    const idx = pair.indexOf('=');
    if (idx === -1) throw new Error(`格式应为 key=value：${pair}`);
    const key = pair.slice(0, idx);
    const raw = pair.slice(idx + 1);
    const num = Number(raw);
    patch[key] = Number.isNaN(num) ? raw : num;
  }
  const config = await updateConfig(home, patch);
  console.log('✔ 配置已更新：');
  console.log(JSON.stringify(config, null, 2));
}

async function renderAdapter(name, home) {
  const tpl = await fsp.readFile(path.join(REPO_DIR, 'adapters', name), 'utf8');
  return tpl
    .replaceAll('{{MCP}}', posix(MCP_PATH))
    .replaceAll('{{CLI}}', posix(CLI_PATH))
    .replaceAll('{{STORE}}', posix(home))
    .replaceAll('{{LPM_DIR}}', posix(REPO_DIR));
}

async function writeDoc(dir, name, content) {
  const target = path.join(dir, name);
  if (fs.existsSync(target)) {
    const existing = await fsp.readFile(target, 'utf8');
    if (existing.trim() === content.trim()) {
      return { path: target, unchanged: true };
    }
    const ext = path.extname(name);
    const alt = path.join(dir, `${path.basename(name, ext)}.lpm${ext}`);
    await fsp.writeFile(alt, content, 'utf8');
    return { path: alt, alt: true, original: target };
  }
  await fsp.writeFile(target, content, 'utf8');
  return { path: target, created: true };
}

async function mergeMcpConfig(file, snippet) {
  const server = snippet.mcpServers['life-memory'];
  if (!fs.existsSync(file)) {
    await fsp.writeFile(file, JSON.stringify(snippet, null, 2) + '\n', 'utf8');
    return { path: file, created: true };
  }
  let existing;
  try {
    existing = JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch {
    return { error: `现有 ${file} 不是合法 JSON，未修改。请手动合并客户端配置。` };
  }
  await fsp.copyFile(file, `${file}.lpm.bak`);
  existing.mcpServers = existing.mcpServers || {};
  existing.mcpServers['life-memory'] = server;
  await fsp.writeFile(file, JSON.stringify(existing, null, 2) + '\n', 'utf8');
  return { path: file, merged: true, backup: `${file}.lpm.bak` };
}

async function cmdWire(home, positionals, flags) {
  const target = String(positionals[0] || 'all');
  const outDir = path.resolve(String(flags.out || process.cwd()));
  await fsp.mkdir(outDir, { recursive: true });
  const mcpSnippet = JSON.parse(await renderAdapter('mcp.json', home));
  const geminiSnippet = JSON.parse(await renderAdapter('gemini-settings.json', home));
  const results = [];

  const doClaude = target === 'claude' || target === 'all';
  const doAgents = target === 'agents' || target === 'glm' || target === 'all';
  const doGemini = target === 'gemini' || target === 'all';

  if (doClaude) {
    const mcp = await mergeMcpConfig(path.join(outDir, '.mcp.json'), mcpSnippet);
    results.push(mcp);
    const doc = await writeDoc(outDir, 'CLAUDE.md', await renderAdapter('CLAUDE.md', home));
    results.push(doc);
  }
  if (doAgents) {
    const doc = await writeDoc(outDir, 'AGENTS.md', await renderAdapter('AGENTS.md', home));
    results.push(doc);
  }
  if (doGemini) {
    const doc = await writeDoc(outDir, 'GEMINI.md', await renderAdapter('GEMINI.md', home));
    results.push(doc);
    const snippetPath = path.join(outDir, 'gemini-mcp.lpm.json');
    await fsp.writeFile(snippetPath, JSON.stringify(geminiSnippet, null, 2) + '\n', 'utf8');
    results.push({ path: snippetPath, snippet: true });
  }

  for (const r of results) {
    if (r.error) {
      console.log(`✖ ${r.error}`);
    } else if (r.snippet) {
      console.log(`✔ Gemini MCP 片段：${r.path}（合并进 ~/.gemini/settings.json 的 mcpServers）`);
    } else if (r.alt) {
      console.log(`⚠ ${r.original} 已存在，未覆盖；新内容写入：${r.path}`);
    } else if (r.merged) {
      console.log(`✔ 已合并 MCP 配置：${r.path}（备份 ${r.backup}）`);
    } else if (r.created) {
      console.log(`✔ 已创建：${r.path}`);
    } else {
      console.log(`= 未变化：${r.path}`);
    }
  }
  console.log('\n提示：Claude Code 首次使用项目 .mcp.json 时会请求授权，允许 life-memory 即可。');
}

async function cmdInstallGlobal(flags) {
  const { installGlobal } = await import('./lib/global-install.mjs');
  const report = await installGlobal({ dryRun: isOn(flags['dry-run']) });
  const labels = {
    exists: '已配置',
    added: '已添加',
    appended: '已添加',
    created: '已创建',
    prepended: '已写入',
    updated: '已更新',
    unchanged: '无变化',
    'not-detected': '未检测到',
    manual: '需手动配置',
    error: '失败',
  };
  console.log(`共享记忆库全局接入${report.dryRun ? '（dry-run，不写文件）' : ''}`);
  console.log(`记忆库：${report.storeHome}`);
  console.log(`MCP：${report.mcpPath}\n`);
  if (!report.targets.length) {
    console.log('未检测到 Claude Code / Codex / Gemini CLI 的配置目录。');
  }
  for (const t of report.targets) {
    console.log(`- ${t.agent}`);
    console.log(`  MCP：${labels[t.mcp.status] || t.mcp.status}${t.mcp.serverName ? `（${t.mcp.serverName}）` : ''} · ${t.mcp.file || '-'}`);
    if (t.mcp.message) console.log(`    ${t.mcp.message}`);
    console.log(`  指令：${labels[t.instruction.status] || t.instruction.status} · ${t.instruction.file || '-'}`);
    if (t.instruction.message) console.log(`    ${t.instruction.message}`);
    if (t.mcp.backup) console.log(`  备份：${t.mcp.backup}`);
    if (t.instruction.backup) console.log(`  备份：${t.instruction.backup}`);
  }
  console.log('\n' + report.notes.join('\n'));
}

async function main() {
  const { home: homeArg, argv } = extractHome(process.argv.slice(2));
  const { positionals, flags } = parseArgs(argv);
  const cmd = positionals.shift() || 'help';
  const home = resolveHome(homeArg);

  switch (cmd) {
    case 'init':
      return cmdInit(home, flags);
    case 'add':
      return cmdAdd(home, positionals, flags);
    case 'recall':
      return cmdRecall(home, positionals, flags);
    case 'list':
      return cmdList(home, flags);
    case 'show':
      return cmdShow(home, positionals, flags);
    case 'update':
      return cmdUpdate(home, positionals, flags);
    case 'forget':
      return cmdForget(home, positionals, flags);
    case 'context':
    case 'bootstrap':
      return cmdContext(home, flags);
    case 'dream':
      return cmdDream(home, flags);
    case 'review':
      return cmdReview(home);
    case 'apply':
      return cmdApply(home, positionals, flags);
    case 'stats':
      return cmdStats(home);
    case 'doctor':
      return cmdDoctor(home, flags);
    case 'export':
      return cmdExport(home, flags);
    case 'config':
      return cmdConfig(home, positionals);
    case 'wire':
      return cmdWire(home, positionals, flags);
    case 'install-global':
      return cmdInstallGlobal(flags);
    case 'mcp': {
      await import('./mcp-server.mjs');
      return;
    }
    case 'rules':
      console.log(await readRules(home));
      return;
    case 'version':
    case '--version':
    case '-v':
      console.log(VERSION);
      return;
    case 'help':
    case '--help':
    case '-h':
      usage();
      return;
    default:
      usage();
      process.exitCode = 2;
  }
}

main().catch((e) => {
  console.error(`✖ ${e.message}`);
  if (process.env.LPM_DEBUG) console.error(e.stack);
  process.exitCode = 1;
});
