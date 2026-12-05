import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  loadMemories,
  loadConfig,
  saveConfig,
  nowIso,
  ageDays,
  formatLocal,
  stampForFile,
  writeMemoryFile,
  moveMemoryTo,
  appendJournal,
  regenerateIndex,
  findByRef,
} from './store.mjs';
import { tokenSet, jaccard, retentionScore } from './search.mjs';

function proposalId(date, index) {
  const p = (n) => String(n).padStart(2, '0');
  return `prop_${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}_${index}`;
}

function shortList(memories) {
  return memories.map((m) => `«${m.title}»(${m.id})`).join('、');
}

function unionFind(n) {
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  return { find, union };
}

function duplicateClusters(active, config) {
  const candidates = active.filter((m) => m.type !== 'session' && m.body.length >= 20);
  const n = candidates.length;
  const sets = candidates.map((m) => tokenSet(`${m.title} ${m.tags.join(' ')} ${m.body}`));
  const titleSets = candidates.map((m) => tokenSet(m.title));
  const uf = unionFind(n);
  const pairSim = new Map();

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (candidates[i].type !== candidates[j].type) continue;
      const bodySim = jaccard(sets[i], sets[j]);
      const titleSim = jaccard(titleSets[i], titleSets[j]);
      const sim = Math.max(bodySim, titleSim * 0.95);
      if (sim >= config.duplicateJaccard) {
        uf.union(i, j);
        pairSim.set(`${i}-${j}`, Math.round(sim * 100) / 100);
      }
    }
  }

  const groups = new Map();
  for (let i = 0; i < n; i++) {
    const root = uf.find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(i);
  }

  const clusters = [];
  for (const idxs of groups.values()) {
    if (idxs.length < 2) continue;
    const members = idxs.map((i) => candidates[i]);
    const keep = members
      .slice()
      .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || retentionScore(b) - retentionScore(a))[0];
    const sources = members.filter((m) => m.id !== keep.id);
    let maxSim = 0;
    for (const key of pairSim.keys()) {
      const [a, b] = key.split('-').map(Number);
      if (idxs.includes(a) && idxs.includes(b)) maxSim = Math.max(maxSim, pairSim.get(key));
    }
    clusters.push({ keep, sources, similarity: maxSim });
  }
  return clusters;
}

export async function analyzeDream(home, options = {}) {
  const config = await loadConfig(home);
  const { memories } = await loadMemories(home, { includeArchived: true });
  const active = memories.filter(
    (m) => m.status === 'active' && m.path.startsWith(path.join(home, 'memories')),
  );
  const now = Date.now();
  const date = new Date();
  const proposals = [];
  let counter = 1;

  // 1) 相似记忆合并
  const clusters = duplicateClusters(active, config);
  const inMerge = new Set();
  for (const cluster of clusters) {
    cluster.sources.forEach((m) => inMerge.add(m.id));
    proposals.push({
      id: proposalId(date, counter++),
      action: 'merge',
      keep: cluster.keep.id,
      ids: cluster.sources.map((m) => m.id),
      reason: `同一类型的相似记忆（最高相似度 ${cluster.similarity}），建议合并去重`,
      titles: [cluster.keep.title, ...cluster.sources.map((m) => m.title)],
      similarity: cluster.similarity,
    });
  }

  // 2) 过期 / 低价值归档（偏好与决策不自动提案）
  const staleCandidates = [];
  for (const m of active) {
    if (m.pinned || inMerge.has(m.id)) continue;
    if (m.type === 'preference' || m.type === 'decision') continue;
    const age = ageDays(m.last_used || m.updated, now);
    if (m.type === 'session' && age > config.sessionRetentionDays) {
      staleCandidates.push({ m, reason: `临时上下文已 ${Math.round(age)} 天未使用（阈值 ${config.sessionRetentionDays} 天）` });
    } else if (
      ['fact', 'project'].includes(m.type) &&
      age > config.staleDays &&
      m.importance <= 2 &&
      m.use_count === 0
    ) {
      staleCandidates.push({ m, reason: `已 ${Math.round(age)} 天未使用、重要度 ${m.importance} 且从未被检索（阈值 ${config.staleDays} 天）` });
    }
  }
  for (const { m, reason } of staleCandidates) {
    proposals.push({
      id: proposalId(date, counter++),
      action: 'archive',
      ids: [m.id],
      keep: null,
      reason,
      titles: [m.title],
    });
  }

  // 3) 容量上限：优先归档最不常用的低价值记忆
  const proposedArchive = new Set(proposals.filter((p) => p.action === 'archive').flatMap((p) => p.ids));
  if (active.length > config.maxActiveMemories) {
    const excess = active.length - config.maxActiveMemories;
    const pool = active
      .filter((m) => !m.pinned && !inMerge.has(m.id) && !proposedArchive.has(m.id))
      .filter((m) => ['fact', 'project', 'session'].includes(m.type))
      .sort((a, b) => retentionScore(a, now) - retentionScore(b, now))
      .slice(0, excess);
    for (const m of pool) {
      proposals.push({
        id: proposalId(date, counter++),
        action: 'archive',
        ids: [m.id],
        keep: null,
        reason: `活跃记忆超过上限 ${config.maxActiveMemories} 条，按留存分从低到高归档`,
        titles: [m.title],
      });
    }
  }

  const pending = {
    generatedAt: nowIso(),
    config: {
      staleDays: config.staleDays,
      sessionRetentionDays: config.sessionRetentionDays,
      maxActiveMemories: config.maxActiveMemories,
      duplicateJaccard: config.duplicateJaccard,
    },
    proposals,
  };
  await fsp.mkdir(path.join(home, 'dream', 'reports'), { recursive: true });
  await fsp.writeFile(path.join(home, 'dream', 'pending.json'), JSON.stringify(pending, null, 2) + '\n', 'utf8');

  const reportName = `${stampForFile(date)}-dream.md`;
  const reportPath = path.join(home, 'dream', 'reports', reportName);
  const report = renderReport(pending, active, memories, reportPath);
  await fsp.writeFile(reportPath, report, 'utf8');
  await regenerateIndex(home, memories);

  return {
    generatedAt: pending.generatedAt,
    activeCount: active.length,
    archivedCount: memories.length - active.length,
    proposals,
    pendingPath: path.join(home, 'dream', 'pending.json'),
    reportPath,
    report,
  };
}

function renderReport(pending, active, all, reportPath) {
  const lines = [
    '# 梦整理报告',
    '',
    `- 生成时间：${formatLocal(pending.generatedAt)}`,
    `- 活跃记忆：${active.length} 条 · 非活跃：${all.length - active.length} 条`,
    `- 待确认提案：${pending.proposals.length} 条`,
    `- 策略：staleDays=${pending.config.staleDays} · sessionRetentionDays=${pending.config.sessionRetentionDays} · maxActive=${pending.config.maxActiveMemories} · 相似阈值=${pending.config.duplicateJaccard}`,
    '',
    '> 本报告只做建议，不自动删除或合并。确认后执行 `node cli.mjs apply all --yes`，或指定提案 id。',
    '',
  ];

  const merges = pending.proposals.filter((p) => p.action === 'merge');
  const archives = pending.proposals.filter((p) => p.action === 'archive');

  lines.push(`## 建议合并（${merges.length}）`, '');
  if (!merges.length) lines.push('_无_', '');
  for (const p of merges) {
    lines.push(`- **${p.id}** 保留 \`${p.keep}\`，吸收 ${p.ids.map((i) => `\`${i}\``).join('、')}`);
    lines.push(`  - 标题：${p.titles.map((t) => `«${t}»`).join(' ← ')}`);
    lines.push(`  - 原因：${p.reason}`);
  }
  lines.push('');

  lines.push(`## 建议归档 / 遗忘（${archives.length}）`, '');
  if (!archives.length) lines.push('_无_', '');
  for (const p of archives) {
    lines.push(`- **${p.id}** 归档 \`${p.ids[0]}\` «${p.titles[0]}»`);
    lines.push(`  - 原因：${p.reason}`);
  }
  lines.push('');

  lines.push('## 如何确认', '');
  lines.push('```bash');
  lines.push('node cli.mjs review                  # 查看待确认提案');
  lines.push('node cli.mjs apply all --yes          # 全部执行');
  lines.push('node cli.mjs apply prop_20261205_1 --yes');
  lines.push('```');
  lines.push('');
  lines.push(`报告文件：\`${reportPath}\``);
  return lines.join('\n');
}

export async function loadPending(home) {
  try {
    const raw = await fsp.readFile(path.join(home, 'dream', 'pending.json'), 'utf8');
    const pending = JSON.parse(raw);
    if (!Array.isArray(pending.proposals)) pending.proposals = [];
    return pending;
  } catch {
    return { generatedAt: null, proposals: [] };
  }
}

export async function applyProposals(home, refs, options = {}) {
  if (!options.yes) {
    throw new Error('拒绝执行：归档 / 合并需要人工确认，请加 --yes。');
  }
  const pending = await loadPending(home);
  if (!pending.proposals.length) {
    return { applied: [], skipped: [], message: '没有待确认的提案。先运行 dream。' };
  }

  const wantAll = refs.includes('all');
  const chosen = pending.proposals.filter((p) => wantAll || refs.includes(p.id));
  if (!chosen.length) {
    throw new Error(`没有匹配的提案：${refs.join(', ')}`);
  }

  const { memories } = await loadMemories(home, { includeArchived: true });
  const byId = new Map(memories.map((m) => [m.id, m]));
  const applied = [];
  const skipped = [];

  for (const p of chosen) {
    try {
      if (p.action === 'merge') {
        const keep = byId.get(p.keep);
        if (!keep) {
          skipped.push({ id: p.id, reason: `找不到保留项 ${p.keep}` });
          continue;
        }
        const sources = p.ids.map((id) => byId.get(id)).filter(Boolean);
        if (!sources.length) {
          skipped.push({ id: p.id, reason: '找不到可合并的记忆' });
          continue;
        }
        let appended = '';
        for (const src of sources) {
          appended += `\n\n---\n\n## 合并记录 · ${formatLocal(nowIso())}\n\n来源：«${src.title}»（\`${src.id}\`，${formatLocal(src.updated)}）\n\n${src.body}\n`;
          src.status = 'archived';
          src.merged_into = keep.id;
          src.updated = nowIso();
          await writeMemoryFile(src, { overwrite: true });
          await moveMemoryTo(home, src, 'archive');
        }
        keep.body = `${keep.body.trimEnd()}${appended}`;
        keep.tags = [...new Set([...keep.tags, ...sources.flatMap((s) => s.tags)])].slice(0, 20);
        keep.importance = Math.max(keep.importance, ...sources.map((s) => s.importance));
        keep.pinned = keep.pinned || sources.some((s) => s.pinned);
        keep.updated = nowIso();
        await writeMemoryFile(keep, { overwrite: true });
        await appendJournal(home, {
          ts: keep.updated,
          action: 'merge',
          id: keep.id,
          type: keep.type,
          title: keep.title,
          merged: sources.map((s) => s.id),
          source: 'dream',
        });
        applied.push({ id: p.id, action: 'merge', keep: keep.id, archived: sources.map((s) => s.id) });
      } else if (p.action === 'archive') {
        const mem = byId.get(p.ids[0]);
        if (!mem) {
          skipped.push({ id: p.id, reason: `找不到记忆 ${p.ids[0]}` });
          continue;
        }
        mem.status = 'archived';
        mem.updated = nowIso();
        await writeMemoryFile(mem, { overwrite: true });
        await moveMemoryTo(home, mem, 'archive');
        applied.push({ id: p.id, action: 'archive', archived: [mem.id] });
      } else if (p.action === 'pin') {
        const mem = byId.get(p.ids[0]);
        if (!mem) {
          skipped.push({ id: p.id, reason: `找不到记忆 ${p.ids[0]}` });
          continue;
        }
        mem.pinned = true;
        mem.updated = nowIso();
        await writeMemoryFile(mem, { overwrite: true });
        applied.push({ id: p.id, action: 'pin', id: mem.id });
      } else {
        skipped.push({ id: p.id, reason: `未知动作 ${p.action}` });
      }
    } catch (e) {
      skipped.push({ id: p.id, reason: e.message });
    }
  }

  const appliedIds = new Set(applied.map((a) => a.id));
  pending.proposals = pending.proposals.filter((p) => !appliedIds.has(p.id));
  pending.lastAppliedAt = nowIso();
  await fsp.writeFile(path.join(home, 'dream', 'pending.json'), JSON.stringify(pending, null, 2) + '\n', 'utf8');

  const { memories: after } = await loadMemories(home);
  await regenerateIndex(home, after);
  return { applied, skipped, remaining: pending.proposals.length };
}

export async function softForget(home, ref, options = {}) {
  const { memories } = await loadMemories(home);
  const { memory, error } = findByRef(memories, ref);
  if (!memory) throw new Error(error);
  memory.status = 'deleted';
  memory.updated = nowIso();
  await writeMemoryFile(memory, { overwrite: true });
  const dest = await moveMemoryTo(home, memory, 'trash');
  await appendJournal(home, {
    ts: nowIso(),
    action: 'forget',
    id: memory.id,
    type: memory.type,
    title: memory.title,
    reason: options.reason || '',
    source: 'cli',
  });
  const { memories: after } = await loadMemories(home);
  await regenerateIndex(home, after);
  return { memory, dest };
}

export async function updateConfig(home, patch) {
  const config = await loadConfig(home);
  for (const [key, value] of Object.entries(patch)) {
    if (!(key in config)) continue;
    config[key] = value;
  }
  await saveConfig(home, config);
  return config;
}
