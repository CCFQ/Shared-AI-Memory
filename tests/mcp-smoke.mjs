import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { initStore } from '../lib/store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(__dirname, '..', 'mcp-server.mjs');
const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'lpm-mcp-'));
let child;

try {
  await initStore(home);
  child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, LPM_HOME: home },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d.toString()));

  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map();
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve } = pending.get(msg.id);
      pending.delete(msg.id);
      resolve(msg);
    }
  });

  let nextId = 1;
  function request(method, params) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`MCP 请求超时：${method}\nstderr: ${stderr}`));
      }, 8000);
      pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  function notify(method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  const init = await request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'smoke', version: '1.0.0' },
  });
  assert.equal(init.result.serverInfo.name, 'life-memory');
  assert.equal(init.result.protocolVersion, '2025-06-18');
  notify('notifications/initialized', {});

  const tools = await request('tools/list', {});
  const names = tools.result.tools.map((t) => t.name);
  for (const required of ['memory_bootstrap', 'memory_recall', 'memory_write', 'memory_dream', 'memory_review']) {
    assert.ok(names.includes(required), `缺少工具 ${required}`);
  }

  const write = await request('tools/call', {
    name: 'memory_write',
    arguments: {
      type: 'preference',
      title: '回答风格',
      content: '用户偏好直接、简洁的中文回答，不喜欢重复总结。',
      tags: ['表达'],
      importance: 5,
      source: 'mcp-test',
    },
  });
  assert.ok(write.result.content[0].text.includes('已写入'), JSON.stringify(write));

  const recall = await request('tools/call', {
    name: 'memory_recall',
    arguments: { query: '回答 简洁', limit: 5 },
  });
  assert.ok(recall.result.content[0].text.includes('回答风格'), JSON.stringify(recall));

  const boot = await request('tools/call', {
    name: 'memory_bootstrap',
    arguments: {},
  });
  assert.ok(boot.result.content[0].text.includes('共享记忆最高规则'));
  assert.ok(boot.result.content[0].text.includes('回答风格'));

  const rules = await request('resources/read', { uri: 'lpm://rules' });
  assert.ok(rules.result.contents[0].text.includes('遗忘'));

  const dream = await request('tools/call', { name: 'memory_dream', arguments: {} });
  assert.ok(dream.result.content[0].text.includes('梦整理完成'));

  const review = await request('tools/call', { name: 'memory_review', arguments: {} });
  assert.ok(review.result.content[0].text.length > 0);

  // 敏感信息应返回 isError，而不是写入
  const secret = await request('tools/call', {
    name: 'memory_write',
    arguments: {
      type: 'fact',
      title: 'key',
      content: 'sk-abcdefghijklmnopqrstuvwxyz1234567890',
      source: 'mcp-test',
    },
  });
  assert.equal(secret.result.isError, true);

  const ping = await request('tools/call', {
    name: 'memory_ping',
    arguments: { note: 'smoke-test' },
  });
  assert.ok(ping.result.content[0].text.includes('网关连通'), JSON.stringify(ping));

  const connLog = await fsp.readFile(path.join(home, 'connections.jsonl'), 'utf8');
  assert.ok(connLog.includes('smoke'), '连接日志应记录客户端名');
  assert.ok(connLog.includes('ping'), '连接日志应记录心跳');

  console.log('✔ mcp smoke ok:', home);
} finally {
  if (child && !child.killed) {
    child.stdin.end();
    child.kill();
  }
  await fsp.rm(home, { recursive: true, force: true });
}
