import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { installGlobal } from '../lib/global-install.mjs';

const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'lpm-global-'));
const store = path.join(home, 'store');

try {
  await fsp.mkdir(path.join(home, '.claude'), { recursive: true });
  await fsp.mkdir(path.join(home, '.codex'), { recursive: true });
  await fsp.mkdir(path.join(home, '.gemini'), { recursive: true });
  await fsp.writeFile(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: {} }, null, 2), 'utf8');
  await fsp.writeFile(path.join(home, '.codex', 'config.toml'), '[features]\ncodex_hooks = true\n', 'utf8');
  await fsp.writeFile(path.join(home, '.gemini', 'settings.json'), JSON.stringify({ hooks: {} }, null, 2), 'utf8');

  const report = await installGlobal({ homeDir: home, storeHome: store, includeOptional: false });
  assert.equal(report.targets.length, 3);
  assert.deepEqual(report.targets.map((t) => t.agent), ['Claude Code', 'Codex', 'Gemini CLI']);
  assert.equal(report.targets[0].mcp.status, 'added');
  assert.equal(report.targets[0].instruction.status, 'created');
  assert.equal(report.targets[1].mcp.status, 'appended');
  assert.equal(report.targets[1].instruction.status, 'created');
  assert.equal(report.targets[2].mcp.status, 'added');
  assert.equal(report.targets[2].instruction.status, 'created');

  const claude = JSON.parse(await fsp.readFile(path.join(home, '.claude.json'), 'utf8'));
  assert.ok(claude.mcpServers['life-memory']);
  assert.ok(claude.mcpServers['life-memory'].args[0].endsWith('mcp-server.mjs'));

  const gemini = JSON.parse(await fsp.readFile(path.join(home, '.gemini', 'settings.json'), 'utf8'));
  assert.ok(gemini.mcpServers['life-memory']);
  assert.ok(gemini.hooks, '原有配置应保留');

  const codex = await fsp.readFile(path.join(home, '.codex', 'config.toml'), 'utf8');
  assert.ok(codex.includes('[mcp_servers.life-memory]'));
  assert.equal((codex.match(/\[mcp_servers\.life-memory\]/g) || []).length, 1);

  for (const file of [
    path.join(home, '.claude', 'CLAUDE.md'),
    path.join(home, '.codex', 'AGENTS.md'),
    path.join(home, '.gemini', 'GEMINI.md'),
  ]) {
    const text = await fsp.readFile(file, 'utf8');
    assert.ok(text.includes('LIFE-MEMORY:BEGIN'));
    assert.ok(text.includes('memory_bootstrap'));
    assert.ok(text.includes('RULES.md'));
  }

  const backupTargets = [
    path.join(home, '.claude.json'),
    path.join(home, '.codex', 'config.toml'),
    path.join(home, '.gemini', 'settings.json'),
  ];
  for (const full of backupTargets) {
    const bak = `${full}.lpm.bak`;
    assert.ok(fs.existsSync(bak), `缺少备份 ${bak}`);
  }

  const second = await installGlobal({ homeDir: home, storeHome: store, includeOptional: false });
  assert.ok(second.targets.every((t) => t.mcp.status === 'exists'));
  assert.ok(second.targets.every((t) => t.instruction.status === 'unchanged'));
  const codex2 = await fsp.readFile(path.join(home, '.codex', 'config.toml'), 'utf8');
  assert.equal((codex2.match(/\[mcp_servers\.life-memory\]/g) || []).length, 1);

  console.log('✔ global install ok:', home);
} finally {
  await fsp.rm(home, { recursive: true, force: true });
}
