import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../server.mjs';

const headers = { 'Content-Type': 'application/json', 'X-LPM': '1' };
let serverInfo = null;
let home = null;

try {
  let base = process.env.LPM_TEST_URL;
  if (!base) {
    home = await fsp.mkdtemp(path.join(os.tmpdir(), 'lpm-ui-'));
    serverInfo = await startServer({ home, port: 0 });
    base = serverInfo.url;
  }

  async function req(pathname, options = {}) {
    const res = await fetch(base + pathname, { ...options, headers: { ...headers, ...(options.headers || {}) } });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!res.ok) throw new Error(`${pathname} → ${res.status}: ${text}`);
    return data;
  }

  const health = await req('/api/health');
  assert.equal(health.ok, true);

  const created = await req('/api/memories', {
    method: 'POST',
    body: JSON.stringify({
      type: 'preference',
      title: '编码测试偏好',
      content: '用户喜欢粉黑色的桌面小组件，回答要简洁。',
      tags: ['测试', '表达'],
      importance: 4,
      source: 'ui',
    }),
  });
  assert.equal(created.memory.title, '编码测试偏好');
  assert.equal(created.memory.body, '用户喜欢粉黑色的桌面小组件，回答要简洁。');

  const found = await req(`/api/memories?q=${encodeURIComponent('粉黑')}`);
  assert.ok(found.total >= 1, `中文检索失败：${JSON.stringify(found)}`);
  assert.ok(found.memories.some((m) => m.title === '编码测试偏好'));

  const registered = await req('/api/agents', {
    method: 'POST',
    body: JSON.stringify({ name: 'Gemini' }),
  });
  assert.ok(registered.agents.some((a) => a.name === 'Gemini' && a.registered));
  assert.ok(registered.agents.some((a) => a.name === 'ui'));

  const gateway = await req('/api/gateway');
  assert.ok(gateway.mcpPath.endsWith('mcp-server.mjs'));
  assert.ok(gateway.claudeConfig.mcpServers['life-memory']);
  assert.ok(gateway.geminiConfig.mcpServers['life-memory']);

  const dream = await req('/api/dream', { method: 'POST', body: '{}' });
  assert.ok(Array.isArray(dream.proposals));

  const pending = await req('/api/pending');
  assert.ok(Array.isArray(pending.proposals));

  const connections = await req('/api/connections');
  assert.ok(Array.isArray(connections.connections));

  const context = await req('/api/context');
  assert.ok(context.text.includes('共享记忆最高规则'));
  assert.ok(context.text.includes('编码测试偏好'));

  const html = await fetch(base + '/').then((r) => r.text());
  assert.ok(html.includes('共享记忆库'));
  assert.ok(html.includes('模型接入'));

  const exported = await fetch(base + '/api/export', { headers: { 'X-LPM': '1' } }).then((r) => r.text());
  assert.ok(exported.includes('编码测试偏好'));

  const deleted = await req(`/api/memories/${created.memory.id}`, {
    method: 'DELETE',
    body: JSON.stringify({ reason: '测试清理' }),
  });
  assert.equal(deleted.ok, true);

  const after = await req(`/api/memories?q=${encodeURIComponent('粉黑')}`);
  assert.equal(after.total, 0);

  console.log('✔ ui api ok:', base);
} finally {
  if (serverInfo) await serverInfo.close();
  if (home) await fsp.rm(home, { recursive: true, force: true });
}
