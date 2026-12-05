import fsp from 'node:fs/promises';
import path from 'node:path';
import { loadMemories, loadConfig, readRules, formatLocal, REPO_DIR } from './store.mjs';
import { retentionScore } from './search.mjs';

function truncate(text, max) {
  const t = String(text || '').trim();
  if (t.length <= max) return t;
  return `${t.slice(0, max)}…`;
}

function memoryBlock(m, maxBody) {
  const head = `### [${m.type}] ${m.title}${m.pinned ? ' 📌' : ''}`;
  const meta = [
    `id: ${m.id}`,
    `importance: ${m.importance}`,
    `scope: ${m.scope}`,
    `source: ${m.source}`,
    `updated: ${formatLocal(m.updated)}`,
  ];
  if (m.tags.length) meta.push(`tags: ${m.tags.join(', ')}`);
  return `${head}\n${meta.join(' · ')}\n\n${truncate(m.body, maxBody)}`;
}

export async function pendingCount(home) {
  try {
    const p = JSON.parse(await fsp.readFile(path.join(home, 'dream', 'pending.json'), 'utf8'));
    return Array.isArray(p.proposals) ? p.proposals.length : 0;
  } catch {
    return 0;
  }
}

/**
 * 生成给任意模型使用的“启动包”：最高规则 + 待确认事项 + 分层记忆 + 操作说明。
 */
export async function buildBootstrap(home, options = {}) {
  const config = await loadConfig(home);
  const budget = Number(options.budgetChars || config.contextBudgetChars || 9000);
  const project = options.project ? String(options.project) : null;
  const { memories } = await loadMemories(home);
  const active = memories.filter((m) => m.status === 'active');
  const rules = await readRules(home);
  const pending = await pendingCount(home);
  const cli = path.join(REPO_DIR, 'cli.mjs');

  const now = Date.now();
  const scored = active.map((m) => ({ m, score: retentionScore(m, now) }));
  const ordered = [];
  const seen = new Set();
  const push = (m) => {
    if (seen.has(m.id)) return;
    seen.add(m.id);
    ordered.push(m);
  };
  scored.filter((x) => x.m.pinned).sort((a, b) => b.score - a.score).forEach((x) => push(x.m));
  scored.filter((x) => x.m.type === 'preference').sort((a, b) => b.m.importance - a.m.importance || b.score - a.score).forEach((x) => push(x.m));
  scored.filter((x) => x.m.type === 'decision').sort((a, b) => b.m.importance - a.m.importance || b.score - a.score).forEach((x) => push(x.m));
  if (project) {
    scored.filter((x) => x.m.type === 'project' && (x.m.scope === project || x.m.scope === 'global'))
      .sort((a, b) => b.score - a.score).forEach((x) => push(x.m));
  }
  scored.filter((x) => x.m.type === 'project').sort((a, b) => b.score - a.score).forEach((x) => push(x.m));
  scored.sort((a, b) => b.score - a.score).forEach((x) => push(x.m));

  const sections = [];
  sections.push(`# 共享记忆启动包\n\n- 生成时间：${formatLocal(new Date().toISOString())}\n- 记忆库：\`${home}\`\n- 活跃记忆：${active.length} 条${project ? ` · 项目：${project}` : ''}`);

  if (pending > 0) {
    sections.push(`## ⚠ 待人工确认\n\n有 **${pending}** 条“梦整理”提案等待确认。先提示用户，不要自行应用。\n运行：\`node "${cli}" review\``);
  }

  sections.push(`## 最高规则（必须遵守）\n\n${rules.trim() || '（RULES.md 缺失，请运行 init）'}`);

  sections.push(`## 记忆操作\n\n- 检索：MCP \`memory_recall\` 或 \`node "${cli}" recall "关键词"\`\n- 写入：MCP \`memory_write\` 或 \`node "${cli}" add ...\`\n- 复盘：MCP \`memory_dream\` 或 \`node "${cli}" dream\`（只生成提案）\n- 删除 / 归档：只能由人类执行 \`node "${cli}" apply ... --yes\`\n- 写入前先查重；闲聊不记；不存密钥。`);

  const headerLen = sections.join('\n\n').length;
  let used = headerLen;
  const blocks = [];
  for (const m of ordered) {
    const block = memoryBlock(m, m.pinned ? 1200 : 700);
    if (used + block.length + 2 > budget) continue;
    blocks.push(block);
    used += block.length + 2;
  }
  if (blocks.length) {
    sections.push(`## 分层记忆（按优先级，已按 ${budget} 字符预算截取）\n\n${blocks.join('\n\n---\n\n')}`);
  } else {
    sections.push('## 分层记忆\n\n（暂无可用记忆）');
  }
  sections.push('---\n> 以上内容来自本机共享记忆库。换模型后仍应读取同一份规则。');

  return {
    text: sections.join('\n\n'),
    stats: { active: active.length, pending, included: blocks.length, chars: used },
  };
}
