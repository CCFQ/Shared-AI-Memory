import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { REPO_DIR, resolveHome } from './store.mjs';

const BEGIN = '<!-- LIFE-MEMORY:BEGIN -->';
const END = '<!-- LIFE-MEMORY:END -->';

function toPosix(p) {
  return String(p).replace(/\\/g, '/');
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function markerRegExp() {
  return new RegExp(`${escapeRe(BEGIN)}[\\s\\S]*?${escapeRe(END)}`);
}

export function instructionBlock(storeHome) {
  const cli = toPosix(path.join(REPO_DIR, 'cli.mjs'));
  const rules = toPosix(path.join(storeHome, 'RULES.md'));
  return `${BEGIN}
## 共享记忆库（life-memory）· 每次会话必须执行

1. 会话开始调用 MCP 工具 \`memory_bootstrap\`：加载最高规则、待确认提案和分层记忆，并记录本次连接。
2. 用户提到“以前 / 上次 / 之前说过”时，先 \`memory_recall\`，不要凭印象编造。
3. 写入长期记忆前先 \`memory_recall\` 查重；只记偏好、决策、项目事实；闲聊不记；source 填当前模型名；不存密钥。
4. 结束前调用 \`memory_dream\` 生成整理提案，并告知用户待确认数量；删除/归档只能由用户执行。
5. MCP 不可用时，运行 \`node "${cli}" context\` 作为启动包。
6. 最高规则文件：\`${rules}\`。

${END}`;
}

async function readText(file) {
  try {
    return await fsp.readFile(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

async function backup(file, dryRun) {
  if (dryRun || !fs.existsSync(file)) return null;
  const dest = `${file}.lpm.bak`;
  await fsp.copyFile(file, dest);
  return dest;
}

async function writeText(file, text) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, text, 'utf8');
}

async function ensureInstruction(file, block, dryRun) {
  if (!fs.existsSync(path.dirname(file))) {
    return { file, status: 'not-detected' };
  }
  const text = await readText(file);
  if (text && text.includes(BEGIN)) {
    if (!text.includes(END)) {
      return { file, status: 'error', message: '标记不完整（缺少 END），请手动检查' };
    }
    const next = text.replace(markerRegExp(), block);
    if (next === text) return { file, status: 'unchanged' };
    const bak = await backup(file, dryRun);
    if (!dryRun) await writeText(file, next);
    return { file, status: 'updated', backup: bak };
  }
  const next = text ? `${block}\n\n${text}` : `${block}\n`;
  const bak = await backup(file, dryRun);
  if (!dryRun) await writeText(file, next);
  return { file, status: text ? 'prepended' : 'created', backup: bak };
}

function hasOurServer(servers, mcpPath, storeHome) {
  for (const [name, server] of Object.entries(servers || {})) {
    const args = Array.isArray(server?.args) ? server.args.map(String) : [];
    const hit = args.some((a) => toPosix(a).endsWith('/mcp-server.mjs'));
    if (!hit) continue;
    const envHome = server?.env?.LPM_HOME ? toPosix(server.env.LPM_HOME) : '';
    if (!envHome || envHome === toPosix(storeHome)) return name;
  }
  return null;
}

async function ensureJsonMcp(file, serverName, serverConfig, mcpPath, storeHome, dryRun) {
  if (!fs.existsSync(file)) return { file, status: 'not-detected' };
  let data;
  try {
    data = JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch (e) {
    return { file, status: 'error', message: `JSON 解析失败：${e.message}` };
  }
  data.mcpServers = data.mcpServers || {};
  const existing = hasOurServer(data.mcpServers, mcpPath, storeHome);
  if (existing) {
    return { file, status: 'exists', serverName: existing };
  }
  data.mcpServers[serverName] = serverConfig;
  const bak = await backup(file, dryRun);
  if (!dryRun) await fsp.writeFile(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
  return { file, status: 'added', serverName, backup: bak };
}

function tomlLiteral(value) {
  return `'${String(value).replace(/'/g, "\\'")}'`;
}

function tomlBasic(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

async function ensureTomlMcp(file, nodePath, mcpPath, storeHome, dryRun) {
  if (!fs.existsSync(file)) return { file, status: 'not-detected' };
  const text = await fsp.readFile(file, 'utf8');
  if (text.includes('mcp-server.mjs')) {
    const lines = text.split(/\r?\n/);
    let name = 'life-memory';
    for (const line of lines) {
      const m = line.match(/^\[mcp_servers\.([A-Za-z0-9_-]+)\]\s*$/);
      if (m) name = m[1];
      if (line.includes('mcp-server.mjs')) break;
    }
    return { file, status: 'exists', serverName: name };
  }
  const block = [
    '',
    '[mcp_servers.life-memory]',
    `command = ${tomlLiteral(nodePath)}`,
    `args = [${tomlBasic(mcpPath)}]`,
    '',
    '[mcp_servers.life-memory.env]',
    `LPM_HOME = ${tomlBasic(storeHome)}`,
    '',
  ].join('\n');
  const bak = await backup(file, dryRun);
  if (!dryRun) await fsp.writeFile(file, text.replace(/\s*$/, '') + '\n' + block, 'utf8');
  return { file, status: 'appended', serverName: 'life-memory', backup: bak };
}

export async function installGlobal(options = {}) {
  const homeDir = options.homeDir || os.homedir();
  const storeHome = options.storeHome || resolveHome();
  const dryRun = Boolean(options.dryRun);
  const includeOptional = options.includeOptional !== false;
  const mcpPath = toPosix(path.join(REPO_DIR, 'mcp-server.mjs'));
  const cliPath = toPosix(path.join(REPO_DIR, 'cli.mjs'));
  const nodePath = toPosix(process.execPath);
  const serverConfig = {
    command: process.execPath,
    args: [mcpPath],
    env: { LPM_HOME: toPosix(storeHome) },
  };
  const block = instructionBlock(storeHome);
  const targets = [];

  // Claude Code 全局
  const claudeDir = path.join(homeDir, '.claude');
  const claudeConfig = path.join(homeDir, '.claude.json');
  if (fs.existsSync(claudeDir) || fs.existsSync(claudeConfig)) {
    targets.push({
      agent: 'Claude Code',
      mcp: await ensureJsonMcp(claudeConfig, 'life-memory', serverConfig, mcpPath, storeHome, dryRun),
      instruction: await ensureInstruction(path.join(claudeDir, 'CLAUDE.md'), block, dryRun),
    });
  }

  // Codex 全局
  const codexDir = path.join(homeDir, '.codex');
  const codexConfig = path.join(codexDir, 'config.toml');
  if (fs.existsSync(codexDir) || fs.existsSync(codexConfig)) {
    targets.push({
      agent: 'Codex',
      mcp: await ensureTomlMcp(codexConfig, nodePath, mcpPath, toPosix(storeHome), dryRun),
      instruction: await ensureInstruction(path.join(codexDir, 'AGENTS.md'), block, dryRun),
    });
  }

  // Gemini CLI 全局
  const geminiDir = path.join(homeDir, '.gemini');
  const geminiConfig = path.join(geminiDir, 'settings.json');
  if (fs.existsSync(geminiDir) || fs.existsSync(geminiConfig)) {
    targets.push({
      agent: 'Gemini CLI',
      mcp: await ensureJsonMcp(
        geminiConfig,
        'life-memory',
        { ...serverConfig, timeout: 20000 },
        mcpPath,
        storeHome,
        dryRun,
      ),
      instruction: await ensureInstruction(path.join(geminiDir, 'GEMINI.md'), block, dryRun),
    });
  }

  // 可选的桌面客户端：只修改已存在的配置文件，不主动创建
  if (includeOptional) {
    const appData = process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    const desktopConfig = path.join(appData, 'Claude', 'claude_desktop_config.json');
    if (fs.existsSync(desktopConfig)) {
      targets.push({
        agent: 'Claude Desktop',
        mcp: await ensureJsonMcp(desktopConfig, 'life-memory', serverConfig, mcpPath, storeHome, dryRun),
        instruction: { file: null, status: 'manual', message: '需在客户端提示词中要求调用 memory_bootstrap' },
      });
    }
    const cursorConfig = path.join(homeDir, '.cursor', 'mcp.json');
    if (fs.existsSync(cursorConfig)) {
      targets.push({
        agent: 'Cursor',
        mcp: await ensureJsonMcp(cursorConfig, 'life-memory', serverConfig, mcpPath, storeHome, dryRun),
        instruction: { file: null, status: 'manual', message: '需在 Cursor Rules 中要求调用 memory_bootstrap' },
      });
    }
    const windsurfConfig = path.join(homeDir, '.codeium', 'windsurf', 'mcp_config.json');
    if (fs.existsSync(windsurfConfig)) {
      targets.push({
        agent: 'Windsurf',
        mcp: await ensureJsonMcp(windsurfConfig, 'life-memory', serverConfig, mcpPath, storeHome, dryRun),
        instruction: { file: null, status: 'manual', message: '需在全局规则中要求调用 memory_bootstrap' },
      });
    }
  }

  return {
    homeDir,
    storeHome: toPosix(storeHome),
    mcpPath,
    cliPath,
    dryRun,
    targets,
    notes: [
      '重启对应 Agent 后生效；已经在运行的 MCP 进程需要重新连接。',
      'GLM / 其他 Claude Code 兼容客户端通常会复用 Claude 的全局配置；独立客户端请用 UI 接入页复制 gateway 配置。',
      '验证连接：让模型调用 memory_ping，或在 UI「接入」页点击刷新，查看最近 MCP 连接。',
      '所有被修改的文件都会在同目录生成 *.lpm.bak 备份。',
    ],
  };
}
