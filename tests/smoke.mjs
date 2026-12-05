import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  initStore,
  loadMemories,
  createMemory,
  writeMemoryFile,
  readRules,
} from '../lib/store.mjs';
import { searchMemories } from '../lib/search.mjs';
import { buildBootstrap } from '../lib/context.mjs';
import { analyzeDream, loadPending, applyProposals } from '../lib/dream.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(__dirname, '..', 'cli.mjs');
const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'lpm-test-'));
const old = new Date(Date.now() - 200 * 86400000).toISOString();

try {
  await initStore(home);
  assert.ok(fs.existsSync(path.join(home, 'RULES.md')));
  assert.ok(fs.existsSync(path.join(home, 'MEMORY.md')));

  const pref = await createMemory(home, {
    type: 'preference',
    title: '表达风格',
    content: '用户喜欢直接、简洁的中文回答，不要客套和重复总结。',
    tags: ['表达', '中文'],
    importance: 5,
    source: 'test',
  });
  const decision = await createMemory(home, {
    type: 'decision',
    title: '记忆网关选型',
    content: '采用 MCP stdio 作为统一入口，Markdown 文件作为存储，便于多模型共享。',
    tags: ['架构', 'mcp'],
    importance: 5,
    source: 'test',
  });
  const duplicate = await createMemory(home, {
    type: 'decision',
    title: '记忆网关选型方案',
    content: '采用 MCP stdio 作为统一入口，Markdown 文件作为存储，便于多模型共享。',
    tags: ['架构', 'mcp'],
    importance: 4,
    source: 'test',
  });
  const stale = await createMemory(home, {
    type: 'fact',
    title: '旧的环境事实',
    content: '这是一个已经过期且不重要的旧事实，只用于测试归档提案。',
    tags: ['测试'],
    importance: 1,
    source: 'test',
  });

  // 把这条事实改为 200 天前，制造“过期”场景
  const loaded = await loadMemories(home);
  const staleMem = loaded.memories.find((m) => m.id === stale.id);
  staleMem.created = old;
  staleMem.updated = old;
  staleMem.last_used = old;
  await writeMemoryFile(staleMem, { overwrite: true });

  const { memories } = await loadMemories(home);

  const r1 = searchMemories(memories, 'MCP 统一入口');
  assert.ok(r1.results.length >= 1);
  assert.ok([decision.id, duplicate.id].includes(r1.results[0].memory.id));

  const r2 = searchMemories(memories, '表达 简洁');
  assert.ok(r2.results.some((r) => r.memory.id === pref.id));

  const boot = await buildBootstrap(home, { budgetChars: 20000 });
  assert.ok(boot.text.includes('共享记忆最高规则'));
  assert.ok(boot.text.includes('表达风格'));
  assert.ok(boot.text.includes('RULES.md'));

  // 敏感信息拒绝入库
  let refused = false;
  try {
    await createMemory(home, {
      type: 'fact',
      title: '泄漏的 key',
      content: 'sk-abcdefghijklmnopqrstuvwxyz1234567890',
      source: 'test',
    });
  } catch {
    refused = true;
  }
  assert.ok(refused, '敏感信息应被拒绝');

  // CLI 检索与启动包
  const cliOut = execFileSync(process.execPath, [CLI, '--home', home, 'recall', 'MCP'], {
    encoding: 'utf8',
  });
  assert.ok(cliOut.includes('记忆网关选型'), cliOut);
  const ctxOut = execFileSync(process.execPath, [CLI, '--home', home, 'context'], {
    encoding: 'utf8',
  });
  assert.ok(ctxOut.includes('共享记忆启动包'), ctxOut);

  // 做梦：应提出合并 + 归档
  const dream = await analyzeDream(home);
  assert.ok(dream.proposals.some((p) => p.action === 'merge'), '应提出合并');
  assert.ok(
    dream.proposals.some((p) => p.action === 'archive' && p.ids.includes(stale.id)),
    '应提出归档过期事实',
  );
  const pending = await loadPending(home);
  assert.equal(pending.proposals.length, dream.proposals.length);

  // 未确认时拒绝执行
  let blocked = false;
  try {
    await applyProposals(home, ['all'], { yes: false });
  } catch {
    blocked = true;
  }
  assert.ok(blocked, '未确认时应拒绝 apply');

  // 人工确认后执行
  const applied = await applyProposals(home, ['all'], { yes: true });
  assert.ok(applied.applied.length >= 2, JSON.stringify(applied));

  const after = await loadMemories(home, { includeArchived: true });
  const staleAfter = after.memories.find((m) => m.id === stale.id);
  assert.equal(staleAfter.status, 'archived');
  assert.ok(staleAfter.path.includes('archive'));
  assert.ok(after.memories.some((m) => m.merged_into), '应有被合并的记忆');
  assert.equal((await loadPending(home)).proposals.length, 0);

  const idx = await fsp.readFile(path.join(home, 'MEMORY.md'), 'utf8');
  assert.ok(idx.includes('表达风格'));
  const rules = await readRules(home);
  assert.ok(rules.includes('遗忘'));

  console.log('✔ smoke ok:', home);
} finally {
  await fsp.rm(home, { recursive: true, force: true });
}
