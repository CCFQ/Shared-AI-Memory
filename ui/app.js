'use strict';

/* global window, document, fetch, URL, Blob */

const MODE = new URLSearchParams(location.search).get('mode') === 'pet' ? 'pet' : 'panel';
const IS_ELECTRON = Boolean(window.lpm && window.lpm.isElectron);
const TYPE_META = {
  preference: { label: '偏好', color: '#ff8fc3' },
  decision: { label: '决策', color: '#b58cff' },
  project: { label: '项目', color: '#7fb6ff' },
  fact: { label: '事实', color: '#6fe0b0' },
  session: { label: '临时', color: '#9b8c99' },
};
const TYPE_ORDER = ['preference', 'decision', 'project', 'fact', 'session'];
const SOURCE_NAMES = {
  ui: 'UI 面板',
  cli: 'CLI',
  claude: 'Claude',
  gemini: 'Gemini',
  glm: 'GLM',
  gpt: 'GPT',
  deepseek: 'DeepSeek',
  codex: 'Codex',
  system: '系统',
  dream: '梦整理',
};
const SOURCE_COLORS = ['#ff8fc3', '#b58cff', '#7fb6ff', '#6fe0b0', '#ffb86b', '#ff6b7a', '#5fd6e0', '#d7d17a'];

const state = {
  tab: 'memories',
  type: '',
  status: 'active',
  query: '',
  stats: null,
  config: null,
  pending: [],
  reports: [],
  agents: [],
  gateway: null,
  electronState: null,
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function setText(id, text) {
  const node = document.getElementById(id);
  if (node) node.textContent = String(text);
}

function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n) => String(n).padStart(2, '0');
  const now = new Date();
  if (d.getFullYear() === now.getFullYear()) {
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function fmtAgo(iso) {
  if (!iso) return '从未';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '—';
  const mins = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins} 分钟前`;
  const h = Math.round(mins / 60);
  if (h < 24) return `${h} 小时前`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} 天前`;
  return fmtDate(iso);
}

async function api(pathname, options = {}) {
  const headers = { 'X-LPM': '1', ...(options.headers || {}) };
  if (options.body !== undefined && typeof options.body !== 'string') {
    headers['Content-Type'] = 'application/json';
    options = { ...options, body: JSON.stringify(options.body) };
  }
  const res = await fetch(pathname, { ...options, headers });
  let data = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
  }
  if (!res.ok) throw new Error((data && data.error) || `HTTP ${res.status}`);
  return data;
}

function toast(message, kind = 'info', ms = 3200) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const node = el('div', `toast ${kind}`, message);
  root.append(node);
  requestAnimationFrame(() => node.classList.add('show'));
  setTimeout(() => {
    node.classList.remove('show');
    setTimeout(() => node.remove(), 260);
  }, ms);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('已复制到剪贴板', 'success');
  } catch {
    const ta = el('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    try {
      document.execCommand('copy');
      toast('已复制到剪贴板', 'success');
    } catch {
      toast('复制失败，请手动选择文本', 'error');
    }
    ta.remove();
  }
}

/* ---------------- modal ---------------- */

function openModal({ title, subtitle, content, footer, wide = false, onClose }) {
  const overlay = el('div', 'modal-overlay');
  const card = el('div', 'modal-card');
  if (wide) card.style.maxWidth = '440px';
  const head = el('div', 'modal-head');
  const headText = el('div');
  headText.append(el('h3', '', title));
  if (subtitle) headText.append(el('p', '', subtitle));
  const closeBtn = el('button', 'modal-close', '×');
  head.append(headText, closeBtn);
  const body = el('div', 'modal-body');
  if (content instanceof Node) body.append(content);
  else if (typeof content === 'string') body.append(el('p', 'modal-text', content));
  const foot = el('div', 'modal-foot');
  if (Array.isArray(footer)) footer.forEach((node) => foot.append(node));
  card.append(head, body, foot);
  overlay.append(card);
  document.getElementById('modal-root').append(overlay);

  let closed = false;
  const esc = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  };
  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', esc);
    overlay.remove();
    if (typeof onClose === 'function') onClose();
  }
  closeBtn.addEventListener('click', close);
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) close();
  });
  document.addEventListener('keydown', esc);
  requestAnimationFrame(() => {
    const focusable = card.querySelector('input, textarea, select, button');
    if (focusable) focusable.focus();
  });
  return { overlay, card, body, foot, close };
}

function confirmAction({ title = '确认', message, detail, confirmLabel = '确认', danger = true }) {
  return new Promise((resolve) => {
    let settled = false;
    const content = el('div');
    content.append(el('p', 'modal-text', message));
    if (detail) {
      const d = el('p', 'modal-text');
      d.style.marginTop = '8px';
      d.style.color = '#8f7d8b';
      d.textContent = detail;
      content.append(d);
    }
    const modal = openModal({
      title,
      content,
      footer: [],
      onClose: () => {
        if (!settled) {
          settled = true;
          resolve(false);
        }
      },
    });
    const cancel = el('button', 'btn ghost', '取消');
    cancel.addEventListener('click', () => {
      if (settled) return;
      settled = true;
      resolve(false);
      modal.close();
    });
    const ok = el('button', `btn ${danger ? 'danger' : 'primary'}`, confirmLabel);
    ok.addEventListener('click', () => {
      if (settled) return;
      settled = true;
      resolve(true);
      modal.close();
    });
    modal.foot.append(cancel, ok);
    ok.focus();
  });
}

function field(label, control, hint) {
  const wrap = el('label', 'form-field');
  wrap.append(el('span', '', label), control);
  if (hint) {
    const h = el('small');
    h.style.fontSize = '8.5px';
    h.style.color = '#8f7d8b';
    h.textContent = hint;
    wrap.append(h);
  }
  return wrap;
}

function typeBadge(type, ghost = false) {
  const meta = TYPE_META[type] || { label: type };
  return el('span', `badge ${ghost ? 'ghost' : `type-${type}`}`, meta.label);
}

function stars(n) {
  const value = Math.max(1, Math.min(5, Number(n) || 3));
  return el('span', 'stars', '★'.repeat(value) + '☆'.repeat(5 - value));
}

function sourceName(name) {
  return SOURCE_NAMES[name] || name || '未知';
}

function sourceColor(name) {
  let hash = 0;
  for (const ch of String(name || '')) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return SOURCE_COLORS[hash % SOURCE_COLORS.length];
}

/* ---------------- pet ---------------- */

async function initPet() {
  document.body.classList.add('pet-mode');
  if (IS_ELECTRON) document.body.classList.add('electron');
  document.body.classList.remove('loading');
  $('#pet-view').classList.remove('hidden');

  const open = (tab) => {
    if (IS_ELECTRON) window.lpm.openPanel(tab);
    else window.open('/?mode=panel', 'lpm-panel', 'width=460,height=720,resizable=yes');
  };
  $('#pet-open').addEventListener('click', () => open());
  $('#pet-pet').addEventListener('dblclick', () => open());
  $('#pet-pending-pill').addEventListener('click', (e) => {
    e.stopPropagation();
    open('pending');
  });
  await refreshPet();
  setInterval(refreshPet, 8000);
}

async function refreshPet() {
  try {
    const s = await api('/api/stats');
    setText('pet-mem', s.active);
    setText('pet-pending', s.pending);
    const dot = $('#pet-dot');
    dot.classList.toggle('warn', s.pending > 0);
    dot.classList.remove('off');
    $('#pet-pending-pill').classList.toggle('has', s.pending > 0);
    document.title = `共享记忆库 · ${s.active} 条`;
  } catch {
    $('#pet-dot').classList.remove('warn');
    $('#pet-dot').classList.add('off');
  }
}

/* ---------------- panel boot ---------------- */

async function initPanel() {
  document.body.classList.add('panel-mode');
  if (IS_ELECTRON) document.body.classList.add('electron');
  document.body.classList.remove('loading');
  $('#panel-view').classList.remove('hidden');
  if (!IS_ELECTRON) document.body.classList.add('browser-mode');

  wireTabs();
  wireMemoryTab();
  wirePendingTab();
  wireModelsTab();
  wireSettingsTab();
  wireWindowButtons();

  if (IS_ELECTRON && window.lpm.onAction) {
    window.lpm.onAction((action) => {
      if (action === 'open-add') openAddModal();
      else if (action === 'open-pending') switchTab('pending');
      else if (action === 'open-models') switchTab('models');
      else if (action === 'refresh') refreshAll();
    });
  }

  await Promise.all([refreshStats(), loadMemories()]);
  await loadPending(true);
  if (IS_ELECTRON) {
    try {
      state.electronState = await window.lpm.getState();
      applyPin(state.electronState.panelPinned);
      applyPanelSize(state.electronState.panelSize || 'small');
      setText('settings-env', `Electron ${state.electronState.electron} · Node ${state.electronState.node}`);
      if (state.electronState.shortcuts) setText('settings-shortcut', state.electronState.shortcuts);
      applyAutostart(state.electronState.autostart);
    } catch {
      // ignore
    }
  } else {
    setText('settings-env', '浏览器模式');
    $$('[data-electron-only]').forEach((b) => {
      b.disabled = true;
      b.title = '仅桌面版可用';
    });
  }

  const tab = new URLSearchParams(location.search).get('tab');
  if (tab && ['memories', 'pending', 'models', 'settings'].includes(tab)) switchTab(tab);

  setInterval(async () => {
    if (!document.hidden) await refreshStats().catch(() => {});
  }, 10000);
  setInterval(async () => {
    if (!document.hidden && state.tab === 'pending') await loadPending(true).catch(() => {});
  }, 15000);
  setInterval(async () => {
    if (!document.hidden && state.tab === 'models') await loadAgents().catch(() => {});
  }, 15000);
}

async function refreshAll() {
  await refreshStats().catch(() => {});
  await loadMemories().catch(() => {});
  await loadPending(true).catch(() => {});
  if (state.tab === 'models') await loadAgents().catch(() => {});
}

/* ---------------- tabs ---------------- */

function wireTabs() {
  $$('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
}

function switchTab(name) {
  state.tab = name;
  $$('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  $$('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${name}`));
  if (name === 'pending') loadPending();
  if (name === 'models') loadAgents();
  if (name === 'settings') loadSettings();
}

/* ---------------- stats ---------------- */

async function refreshStats() {
  const s = await api('/api/stats');
  state.stats = s;
  state.config = s.config;
  setText('stat-active', s.active);
  setText('stat-pending', s.pending);
  setText('stat-archived', s.archived);
  setText('stat-trash', s.trash);
  setText('panel-status', `在线 · ${s.active} 条记忆 · ${s.pending} 项待确认`);
  setText('settings-home', s.home);
  updatePendingBadge(s.pending);
}

function updatePendingBadge(count) {
  const badge = $('#tab-pending-count');
  if (!badge) return;
  badge.textContent = String(count);
  badge.classList.toggle('hidden', count <= 0);
  const stat = $('#stat-pending');
  if (stat) stat.style.color = count > 0 ? 'var(--orange)' : '';
}

/* ---------------- memories ---------------- */

function wireMemoryTab() {
  let timer = null;
  const search = $('#search');
  search.addEventListener('input', () => {
    state.query = search.value.trim();
    $('#search-clear').classList.toggle('hidden', !state.query);
    clearTimeout(timer);
    timer = setTimeout(loadMemories, 220);
  });
  $('#search-clear').addEventListener('click', () => {
    search.value = '';
    state.query = '';
    $('#search-clear').classList.add('hidden');
    loadMemories();
  });
  $('#type-chips').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    const value = chip.dataset.type;
    if (value === '__archived') {
      state.status = 'archived';
      state.type = '';
    } else {
      state.status = 'active';
      state.type = value;
    }
    $$('#type-chips .chip').forEach((c) => c.classList.toggle('active', c === chip));
    loadMemories();
  });
  $('#btn-add').addEventListener('click', openAddModal);
  $('#btn-add-empty').addEventListener('click', openAddModal);
}

async function loadMemories() {
  const qs = new URLSearchParams();
  if (state.query) qs.set('q', state.query);
  if (state.type) qs.set('type', state.type);
  qs.set('status', state.status);
  try {
    const data = await api(`/api/memories?${qs.toString()}`);
    renderMemories(data.memories || []);
    setText('list-count', `${data.total ?? 0} 条`);
    setText('list-hint', state.query ? `搜索「${state.query}」` : state.status === 'archived' ? '归档记忆' : '');
  } catch (e) {
    toast(`读取记忆失败：${e.message}`, 'error');
  }
}

function renderMemories(list) {
  const root = $('#memory-list');
  const empty = $('#list-empty');
  clear(root);
  if (!list.length) {
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');
  for (const m of list) {
    const card = el('article', `mem-card type-${m.type}${m.status === 'archived' ? ' is-archived' : ''}`);
    const top = el('div', 'mem-top');
    top.append(typeBadge(m.type));
    if (m.pinned) top.append(el('span', 'badge ghost', '置顶'));
    if (m.status === 'archived') top.append(el('span', 'badge ghost', '已归档'));
    top.append(stars(m.importance));
    top.append(el('span', 'mem-date', fmtDate(m.updated)));
    const title = el('h3', 'mem-title', m.title);
    const snippet = el('p', 'mem-snippet', m.snippet || '');
    const tags = el('div', 'mem-tags');
    (m.tags || []).slice(0, 4).forEach((t) => tags.append(el('span', 'mem-tag', `#${t}`)));
    const foot = el('div', 'mem-foot');
    foot.append(el('span', '', `用过 ${m.useCount || 0} 次`));
    foot.append(el('span', '', m.source || 'unknown'));
    card.append(top, title, snippet, tags, foot);
    card.addEventListener('click', () => openDetail(m.id));
    root.append(card);
  }
}

function openAddModal() {
  let type = state.type || 'preference';
  const picker = el('div', 'type-picker');
  const chips = [];
  for (const t of TYPE_ORDER) {
    const chip = el('button', 'chip', (TYPE_META[t] && TYPE_META[t].label) || t);
    chip.type = 'button';
    chip.dataset.type = t;
    if (t === type) chip.classList.add('active');
    chip.addEventListener('click', () => {
      type = t;
      chips.forEach((c) => c.classList.toggle('active', c.dataset.type === t));
    });
    chips.push(chip);
    picker.append(chip);
  }

  const title = el('input');
  title.placeholder = '一句话标题';
  const content = el('textarea');
  content.placeholder = '完整内容。决策请写清原因与影响。';
  const tags = el('input');
  tags.placeholder = '标签，用逗号分隔';
  const importance = el('select');
  for (const n of [1, 2, 3, 4, 5]) {
    importance.append(new Option(`${n}${n === 5 ? ' · 核心' : n === 1 ? ' · 可有可无' : ''}`, String(n)));
  }
  importance.value = '3';
  const scope = el('input');
  scope.value = 'global';
  const source = el('input');
  source.value = 'ui';
  const pinned = el('input');
  pinned.type = 'checkbox';
  const pinnedLabel = el('label', 'form-inline');
  pinnedLabel.append(pinned, document.createTextNode('置顶（慎用）'));

  const form = el('div');
  form.append(
    field('类型', picker),
    field('标题', title),
    field('内容', content),
    field('标签', tags, '例如：表达, 架构, 项目名'),
  );
  const row = el('div', 'form-row');
  row.append(field('重要度 1-5', importance), field('范围', scope));
  form.append(row);
  form.append(field('来源 source', source, '会自动显示在“接入”页，例如 claude / gemini / glm'));
  form.append(pinnedLabel);

  const modal = openModal({
    title: '写一条记忆',
    subtitle: '写入前会自动做一次相似度检查',
    content: form,
    wide: true,
    footer: [],
  });
  const cancel = el('button', 'btn ghost', '取消');
  cancel.addEventListener('click', modal.close);
  const save = el('button', 'btn primary', '写入记忆');
  modal.foot.append(cancel, save);
  save.addEventListener('click', async () => {
    if (!title.value.trim() || !content.value.trim()) {
      toast('标题和内容不能为空', 'error');
      return;
    }
    save.disabled = true;
    save.textContent = '写入中…';
    try {
      const out = await api('/api/memories', {
        method: 'POST',
        body: {
          type,
          title: title.value.trim(),
          content: content.value.trim(),
          tags: tags.value,
          importance: Number(importance.value),
          scope: scope.value.trim() || 'global',
          source: source.value.trim() || 'ui',
          pinned: pinned.checked,
        },
      });
      modal.close();
      if (out.similar && out.similar.length) {
        toast(`已写入；发现 ${out.similar.length} 条相似记忆，可在详情里合并/更新`, 'success', 4200);
      } else {
        toast('已写入记忆', 'success');
      }
      switchTab('memories');
      await Promise.all([refreshStats(), loadMemories()]);
    } catch (e) {
      toast(`写入失败：${e.message}`, 'error');
      save.disabled = false;
      save.textContent = '写入记忆';
    }
  });
}

async function openDetail(id) {
  let data;
  try {
    data = await api(`/api/memories/${encodeURIComponent(id)}`);
  } catch (e) {
    toast(`读取失败：${e.message}`, 'error');
    return;
  }
  const m = data.memory;
  const meta = el('div', 'meta-grid');
  const metaRows = [
    ['ID', m.id],
    ['状态', m.status],
    ['来源', m.source],
    ['更新', fmtDate(m.updated)],
    ['使用', `${m.useCount} 次`],
    ['范围', m.scope],
  ];
  for (const [k, v] of metaRows) {
    const item = el('div');
    item.append(el('span', 'muted', `${k} `));
    item.append(el('b', '', v));
    meta.append(item);
  }

  const title = el('input');
  title.value = m.title;
  const content = el('textarea');
  content.value = m.body || '';
  const tags = el('input');
  tags.value = (m.tags || []).join(', ');
  const importance = el('select');
  for (const n of [1, 2, 3, 4, 5]) importance.append(new Option(String(n), String(n)));
  importance.value = String(m.importance);
  const scope = el('input');
  scope.value = m.scope || 'global';
  const status = el('select');
  for (const s of ['active', 'archived', 'superseded']) {
    status.append(new Option({ active: '活跃', archived: '归档', superseded: '已被取代' }[s], s));
  }
  status.value = ['active', 'archived', 'superseded'].includes(m.status) ? m.status : 'active';
  const pinned = el('input');
  pinned.type = 'checkbox';
  pinned.checked = Boolean(m.pinned);
  const pinnedLabel = el('label', 'form-inline');
  pinnedLabel.append(pinned, document.createTextNode('置顶'));

  const body = el('div');
  body.append(meta);
  body.append(field('标题', title), field('内容', content));
  const row1 = el('div', 'form-row');
  row1.append(field('重要度', importance), field('状态', status));
  body.append(row1);
  const row2 = el('div', 'form-row');
  row2.append(field('范围', scope), field('标签', tags));
  body.append(row2, pinnedLabel);

  const modal = openModal({
    title: '记忆详情',
    subtitle: `${TYPE_META[m.type]?.label || m.type} · ${m.id}`,
    content: body,
    wide: true,
    footer: [],
  });

  const del = el('button', 'btn danger', '删除');
  const close = el('button', 'btn ghost', '关闭');
  const save = el('button', 'btn primary', '保存');
  del.style.marginRight = 'auto';
  modal.foot.append(del, close, save);
  close.addEventListener('click', modal.close);

  save.addEventListener('click', async () => {
    if (!title.value.trim()) return toast('标题不能为空', 'error');
    save.disabled = true;
    save.textContent = '保存中…';
    try {
      await api(`/api/memories/${encodeURIComponent(m.id)}`, {
        method: 'PATCH',
        body: {
          title: title.value.trim(),
          body: content.value,
          tags: tags.value,
          importance: Number(importance.value),
          scope: scope.value.trim() || 'global',
          status: status.value,
          pinned: pinned.checked,
        },
      });
      modal.close();
      toast('已保存', 'success');
      await Promise.all([refreshStats(), loadMemories()]);
    } catch (e) {
      toast(`保存失败：${e.message}`, 'error');
      save.disabled = false;
      save.textContent = '保存';
    }
  });

  del.addEventListener('click', async () => {
    const ok = await confirmAction({
      title: '移入回收站',
      message: `确定删除《${m.title}》吗？`,
      detail: '会移动到 store/trash/，可恢复，不会硬删除。',
      confirmLabel: '移入回收站',
    });
    if (!ok) return;
    try {
      await api(`/api/memories/${encodeURIComponent(m.id)}`, {
        method: 'DELETE',
        body: { reason: 'UI 手动删除' },
      });
      modal.close();
      toast('已移入回收站', 'success');
      await Promise.all([refreshStats(), loadMemories(), loadPending(true)]);
    } catch (e) {
      toast(`删除失败：${e.message}`, 'error');
    }
  });
}

/* ---------------- pending / dream ---------------- */

function wirePendingTab() {
  $('#btn-dream').addEventListener('click', runDream);
  $('#select-all').addEventListener('change', (e) => {
    $$('#proposal-list input[type="checkbox"]').forEach((cb) => (cb.checked = e.target.checked));
  });
  $('#btn-apply-selected').addEventListener('click', () => applySelected(false));
  $('#btn-apply-all').addEventListener('click', () => applySelected(true));
  $('#btn-latest-report').addEventListener('click', showLatestReport);
}

async function loadPending(silent = false) {
  try {
    const data = await api('/api/pending');
    state.pending = data.proposals || [];
    state.reports = data.reports || [];
    renderPending(data);
    updatePendingBadge(state.pending.length);
  } catch (e) {
    if (!silent) toast(`读取提案失败：${e.message}`, 'error');
  }
}

function renderPending(data) {
  const root = $('#proposal-list');
  clear(root);
  const proposals = data.proposals || [];
  const actions = $('#pending-actions');
  const empty = $('#pending-empty');
  setText('pending-meta', data.generatedAt ? `生成于 ${fmtDate(data.generatedAt)} · ${proposals.length} 条` : '还没有运行过整理');
  setText('report-hint', state.reports.length ? `${state.reports.length} 份历史报告` : '暂无历史报告');

  if (!proposals.length) {
    actions.classList.add('hidden');
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');
  actions.classList.remove('hidden');

  for (const p of proposals) {
    const card = el('div', 'proposal');
    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = true;
    cb.dataset.id = p.id;
    const body = el('div', 'proposal-body');
    const top = el('div', 'proposal-top');
    const merge = p.action === 'merge';
    top.append(el('span', `proposal-action ${merge ? 'merge' : 'archive'}`, merge ? '建议合并' : '建议归档'));
    top.append(el('span', 'badge ghost', p.id));
    body.append(top);

    let title = '';
    if (merge) {
      const keepTitle = (p.titles && p.titles[0]) || p.keep;
      title = `保留《${keepTitle}》，吸收另外 ${Math.max(0, (p.ids || []).length)} 条`;
    } else {
      title = `《${(p.titles && p.titles[0]) || (p.ids && p.ids[0]) || '未知'}》`;
    }
    body.append(el('p', 'proposal-title', title));
    body.append(el('p', 'proposal-reason', p.reason || ''));
    if (p.ids && p.ids.length) body.append(el('div', 'proposal-ids', p.ids.join(' · ')));
    card.append(cb, body);
    root.append(card);
  }
}

async function runDream() {
  const btn = $('#btn-dream');
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = '整理中…';
  try {
    const out = await api('/api/dream', { method: 'POST', body: {} });
    toast(
      out.proposals.length
        ? `整理完成：${out.proposals.length} 条提案待确认`
        : '整理完成：没有需要处理的记忆',
      'success',
      4200,
    );
    await loadPending(true);
    await refreshStats();
  } catch (e) {
    toast(`整理失败：${e.message}`, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
}

async function applySelected(all) {
  let ids;
  let proposals;
  if (all) {
    proposals = state.pending;
    ids = ['all'];
  } else {
    ids = $$('#proposal-list input[type="checkbox"]')
      .filter((cb) => cb.checked)
      .map((cb) => cb.dataset.id);
    proposals = state.pending.filter((p) => ids.includes(p.id));
  }
  if (!ids.length) {
    toast('先勾选要执行的提案', 'error');
    return;
  }
  const merges = proposals.filter((p) => p.action === 'merge').length;
  const archives = proposals.filter((p) => p.action === 'archive').length;
  const ok = await confirmAction({
    title: '确认执行整理提案',
    message: `将执行 ${proposals.length} 条提案（合并 ${merges} 组 / 归档 ${archives} 条）。`,
    detail: '合并会把来源内容附在保留项下；归档会移动到 store/archive/，不会硬删除。',
    confirmLabel: '确认执行',
  });
  if (!ok) return;
  const btn = all ? $('#btn-apply-all') : $('#btn-apply-selected');
  btn.disabled = true;
  try {
    const out = await api('/api/apply', { method: 'POST', body: { ids, yes: true } });
    const skipped = out.skipped?.length ? `，跳过 ${out.skipped.length} 条` : '';
    toast(`已执行 ${out.applied.length} 条提案${skipped}`, 'success', 4200);
    await Promise.all([loadPending(true), refreshStats(), loadMemories()]);
  } catch (e) {
    toast(`执行失败：${e.message}`, 'error');
  } finally {
    btn.disabled = false;
  }
}

async function showLatestReport() {
  try {
    const list = state.reports.length ? state.reports : (await api('/api/reports')).reports;
    if (!list.length) {
      toast('还没有整理报告，先运行一次“现在整理”', 'error');
      return;
    }
    const latest = list[0];
    const data = await api(`/api/reports/${encodeURIComponent(latest.name)}`);
    const pre = el('pre', '', data.text);
    const modal = openModal({
      title: '梦整理报告',
      subtitle: latest.name,
      content: pre,
      wide: true,
      footer: [],
    });
    const close = el('button', 'btn ghost', '关闭');
    close.addEventListener('click', modal.close);
    modal.foot.append(close);
  } catch (e) {
    toast(`读取报告失败：${e.message}`, 'error');
  }
}

/* ---------------- models / gateway ---------------- */

function wireModelsTab() {
  $('#btn-refresh-agents').addEventListener('click', loadAgents);
  $('#btn-install-global').addEventListener('click', installGlobalAgents);
  $('#agent-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('#agent-name');
    const name = input.value.trim();
    if (!name) return;
    try {
      await api('/api/agents', { method: 'POST', body: { name } });
      input.value = '';
      toast(`已登记 ${name}`, 'success');
      await loadAgents();
    } catch (err) {
      toast(`登记失败：${err.message}`, 'error');
    }
  });
  $$('.gw-actions [data-copy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!state.gateway) await loadGateway();
      if (!state.gateway) return;
      const kind = btn.dataset.copy;
      let text = '';
      if (kind === 'command') {
        text = `node "${state.gateway.mcpPath}"\n# LPM_HOME=${state.gateway.storePath}`;
      } else if (kind === 'claude') {
        text = JSON.stringify(state.gateway.claudeConfig, null, 2);
      } else if (kind === 'gemini') {
        text = JSON.stringify(state.gateway.geminiConfig, null, 2);
      }
      await copyText(text);
    });
  });
}

async function installGlobalAgents() {
  const ok = await confirmAction({
    title: '全局接入所有 Agent',
    message: '将修改本机 Agent 的全局 MCP 配置与全局启动指令。',
    detail: '被修改的文件会备份为 *.lpm.bak。完成后需要重启各 Agent 才会生效。',
    confirmLabel: '开始接入',
  });
  if (!ok) return;
  const btn = $('#btn-install-global');
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = '接入中…';
  try {
    const report = await api('/api/install-global', { method: 'POST', body: { confirm: true } });
    showInstallReport(report);
    await loadAgents();
  } catch (e) {
    toast(`接入失败：${e.message}`, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
}

function showInstallReport(report) {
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
  const body = el('div');
  if (!report.targets.length) {
    body.append(el('p', 'modal-text', '未检测到 Claude Code / Codex / Gemini CLI 配置。'));
  }
  for (const t of report.targets) {
    const row = el('div', 'install-report-row');
    row.append(el('div', 'install-report-agent', t.agent));
    row.append(
      el(
        'div',
        'install-report-detail',
        `MCP：${labels[t.mcp.status] || t.mcp.status}${t.mcp.serverName ? `（${t.mcp.serverName}）` : ''} · 指令：${labels[t.instruction.status] || t.instruction.status}`,
      ),
    );
    body.append(row);
  }
  const notes = el('p', 'muted small');
  notes.style.marginTop = '10px';
  notes.textContent = report.notes.join(' ');
  body.append(notes);
  const modal = openModal({
    title: '全局接入完成',
    subtitle: report.dryRun ? 'dry-run，未写文件' : '重启各 Agent 后生效',
    content: body,
    footer: [],
  });
  const close = el('button', 'btn primary', '知道了');
  close.addEventListener('click', modal.close);
  modal.foot.append(close);
}

async function loadGateway() {
  try {
    state.gateway = await api('/api/gateway');
    setText('gw-command', `node "${state.gateway.mcpPath}"`);
    const glyph = $('#gw-command');
    if (glyph) glyph.title = `LPM_HOME=${state.gateway.storePath}`;
  } catch (e) {
    setText('gw-command', `读取失败：${e.message}`);
  }
}

async function loadAgents() {
  if (!state.gateway) await loadGateway();
  try {
    const [data, conn] = await Promise.all([
      api('/api/agents'),
      api('/api/connections').catch(() => ({ connections: [] })),
    ]);
    state.agents = data.agents || [];
    renderAgents(state.agents);
    renderConnections(conn.connections || []);
  } catch (e) {
    toast(`读取接入信息失败：${e.message}`, 'error');
  }
}

function renderConnections(list) {
  const root = $('#connection-list');
  const empty = $('#connection-empty');
  if (!root || !empty) return;
  clear(root);
  setText('connections-count', `${list.length} 条`);
  if (!list.length) {
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');
  const labels = { connect: '建立连接', bootstrap: '读取启动包', ping: '心跳' };
  for (const c of list.slice(0, 8)) {
    const card = el('div', 'conn-card');
    const dot = el('span', 'conn-dot');
    const color = sourceColor(c.client || 'unknown');
    dot.style.color = color;
    dot.style.background = color;
    const main = el('div', 'conn-main');
    main.append(el('div', 'conn-client', c.client || '未知客户端'));
    const meta = [labels[c.type] || c.type || '连接'];
    if (c.clientVersion) meta.push(c.clientVersion);
    if (c.project) meta.push(`project: ${c.project}`);
    if (c.note) meta.push(c.note);
    main.append(el('div', 'conn-meta', meta.join(' · ')));
    card.append(dot, main, el('span', 'conn-time', fmtAgo(c.ts)));
    root.append(card);
  }
}

function renderAgents(agents) {
  const root = $('#agent-list');
  clear(root);
  const empty = $('#agent-empty');
  setText('agents-count', `${agents.length} 个来源`);
  if (!agents.length) {
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');
  for (const a of agents) {
    const card = el('div', 'agent-card');
    const dot = el('span', 'agent-dot');
    dot.style.color = sourceColor(a.name);
    dot.style.background = sourceColor(a.name);
    const main = el('div', 'agent-main');
    const nameRow = el('div', 'agent-name');
    nameRow.append(document.createTextNode(sourceName(a.name)));
    if (a.registered) nameRow.append(el('span', 'agent-tag', '已登记'));
    else if (a.count > 0 || a.writes > 0) nameRow.append(el('span', 'agent-tag', '自动发现'));
    else nameRow.append(el('span', 'agent-tag', '等待接入'));
    main.append(nameRow);
    const types = Object.entries(a.types || {})
      .sort((x, y) => y[1] - x[1])
      .slice(0, 3)
      .map(([t, n]) => `${TYPE_META[t]?.label || t} ${n}`)
      .join(' · ');
    const note = a.note || (types ? `${types}` : a.registered ? '尚未写入记忆' : '');
    if (note) main.append(el('div', 'agent-note', note));

    const stats = el('div', 'agent-stats');
    const count = el('div', 'agent-count');
    count.append(document.createTextNode(String(a.activeCount ?? a.count ?? 0)));
    count.append(el('small', '', ' 条活跃'));
    stats.append(count, el('div', 'agent-time', a.lastActive ? fmtAgo(a.lastActive) : '还未使用'));
    card.append(dot, main, stats);

    if (a.registered) {
      const del = el('button', 'agent-del', '×');
      del.title = '仅移除登记，不删除记忆';
      del.addEventListener('click', async (e) => {
        e.stopPropagation();
        const ok = await confirmAction({
          title: '移除登记',
          message: `从接入列表移除「${sourceName(a.name)}」的登记？`,
          detail: '不会删除任何记忆；模型下次写入时仍会自动出现。',
          confirmLabel: '移除登记',
        });
        if (!ok) return;
        try {
          await api(`/api/agents/${encodeURIComponent(a.name)}`, { method: 'DELETE', body: {} });
          await loadAgents();
          toast('已移除登记', 'success');
        } catch (err) {
          toast(`移除失败：${err.message}`, 'error');
        }
      });
      card.append(del);
    }
    root.append(card);
  }
}

/* ---------------- settings ---------------- */

function wireSettingsTab() {
  $('#btn-save-config').addEventListener('click', saveConfig);
  $('#btn-pin-setting').addEventListener('click', togglePin);
  $('#btn-autostart').addEventListener('click', toggleAutostart);
  $('#btn-shortcut').addEventListener('click', createShortcut);
  $$('#tab-settings [data-size]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!IS_ELECTRON) return toast('仅桌面版可用', 'error');
      try {
        const out = await window.lpm.setPanelSize(btn.dataset.size);
        applyPanelSize(out.preset);
        const label = { small: '小', medium: '中', large: '大' }[out.preset] || out.preset;
        toast(`面板已切换为${label}尺寸`, 'success');
      } catch (e) {
        toast(e.message, 'error');
      }
    });
  });
  $('#btn-show-pet').addEventListener('click', () => window.lpm?.showPet?.());
  $('#btn-hide-pet').addEventListener('click', () => window.lpm?.hidePet?.());
  $('#btn-open-store').addEventListener('click', async () => {
    if (!IS_ELECTRON) return toast('仅桌面版可用', 'error');
    try {
      await window.lpm.openStore();
    } catch (e) {
      toast(e.message, 'error');
    }
  });
  $('#btn-copy-context').addEventListener('click', async () => {
    try {
      const data = await api('/api/context');
      await copyText(data.text);
    } catch (e) {
      toast(`读取启动包失败：${e.message}`, 'error');
    }
  });
  $('#btn-export').addEventListener('click', async () => {
    try {
      const res = await fetch('/api/export', { headers: { 'X-LPM': '1' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const a = el('a');
      a.href = URL.createObjectURL(blob);
      a.download = `life-memory-${new Date().toISOString().slice(0, 10)}.md`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      toast('已导出 Markdown', 'success');
    } catch (e) {
      toast(`导出失败：${e.message}`, 'error');
    }
  });
  $('#btn-quit').addEventListener('click', async () => {
    if (!IS_ELECTRON) return toast('浏览器模式请直接关闭页面', 'error');
    const ok = await confirmAction({
      title: '退出常驻程序',
      message: '确定退出桌宠和托盘程序吗？',
      detail: '记忆库文件不会受影响，下次启动仍可继续使用。',
      confirmLabel: '退出',
    });
    if (ok) window.lpm.quit();
  });
  for (const id of ['btn-autostart', 'btn-shortcut', 'btn-show-pet', 'btn-hide-pet', 'btn-open-store', 'btn-quit', 'btn-pin-setting']) {
    const node = document.getElementById(id);
    if (node) node.dataset.electronOnly = '1';
  }
  $$('#tab-settings [data-size]').forEach((b) => {
    b.dataset.electronOnly = '1';
  });
}

async function loadSettings() {
  try {
    const data = await api('/api/config');
    state.config = data.config;
    for (const key of ['staleDays', 'sessionRetentionDays', 'maxActiveMemories', 'duplicateJaccard', 'contextBudgetChars']) {
      const input = document.getElementById(`cfg-${key}`);
      if (input) input.value = data.config[key];
    }
    const touch = $('#cfg-touchOnRecall');
    if (touch) touch.checked = Boolean(data.config.touchOnRecall);
    if (state.stats) setText('settings-home', state.stats.home);
  } catch (e) {
    toast(`读取配置失败：${e.message}`, 'error');
  }
  if (IS_ELECTRON) {
    try {
      const st = await window.lpm.getState();
      state.electronState = st;
      applyPin(st.panelPinned);
      applyPanelSize(st.panelSize || 'small');
      applyAutostart(st.autostart);
      setText('settings-env', `Electron ${st.electron} · Node ${st.node}`);
      if (st.shortcuts) setText('settings-shortcut', st.shortcuts);
    } catch {
      // ignore
    }
  }
}

async function saveConfig() {
  const payload = {
    staleDays: Number($('#cfg-staleDays').value),
    sessionRetentionDays: Number($('#cfg-sessionRetentionDays').value),
    maxActiveMemories: Number($('#cfg-maxActiveMemories').value),
    duplicateJaccard: Number($('#cfg-duplicateJaccard').value),
    contextBudgetChars: Number($('#cfg-contextBudgetChars').value),
    touchOnRecall: $('#cfg-touchOnRecall').checked,
  };
  try {
    const out = await api('/api/config', { method: 'PATCH', body: payload });
    state.config = out.config;
    toast('阈值已保存', 'success');
    await refreshStats();
  } catch (e) {
    toast(`保存失败：${e.message}`, 'error');
  }
}

function applyPin(pinned) {
  const btn = $('#btn-pin');
  if (btn) btn.classList.toggle('active', Boolean(pinned));
  const setting = $('#btn-pin-setting');
  if (setting) setting.textContent = pinned ? '窗口置顶（已开启）' : '窗口置顶';
}

async function togglePin() {
  if (!IS_ELECTRON) return toast('仅桌面版可用', 'error');
  try {
    const pinned = await window.lpm.togglePin();
    applyPin(pinned);
    if (state.electronState) state.electronState.panelPinned = pinned;
  } catch (e) {
    toast(e.message, 'error');
  }
}

function applyPanelSize(size) {
  $$('#tab-settings [data-size]').forEach((b) => {
    b.classList.toggle('active-size', b.dataset.size === size);
  });
}

function applyAutostart(enabled) {
  const btn = $('#btn-autostart');
  if (btn) btn.textContent = enabled ? '开机自启（已开启）' : '开机自启';
  if (state.electronState) state.electronState.autostart = Boolean(enabled);
}

async function toggleAutostart() {
  if (!IS_ELECTRON) return toast('仅桌面版可用', 'error');
  try {
    const enabled = await window.lpm.setAutostart(!(state.electronState && state.electronState.autostart));
    applyAutostart(enabled);
    toast(enabled ? '已加入开机自启' : '已取消开机自启', 'success');
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function createShortcut() {
  if (!IS_ELECTRON) return toast('仅桌面版可用', 'error');
  try {
    const out = await window.lpm.createShortcut();
    toast(out && out.path ? `快捷方式已创建：${out.path}` : '快捷方式已创建', 'success', 4200);
  } catch (e) {
    toast(e.message, 'error');
  }
}

/* ---------------- window buttons ---------------- */

function wireWindowButtons() {
  $('#btn-close').addEventListener('click', () => {
    if (IS_ELECTRON) window.lpm.closePanel();
    else window.close();
  });
  $('#btn-min').addEventListener('click', () => {
    if (IS_ELECTRON) window.lpm.minimizePanel();
    else toast('浏览器模式不支持最小化', 'error');
  });
  $('#btn-pin').addEventListener('click', togglePin);
  $('#btn-size').addEventListener('click', async () => {
    if (!IS_ELECTRON) return toast('仅桌面版可用', 'error');
    const order = ['small', 'medium', 'large'];
    const labels = { small: '小', medium: '中', large: '大' };
    const current = (state.electronState && state.electronState.panelSize) || 'small';
    const index = order.includes(current) ? order.indexOf(current) : 0;
    const next = order[(index + 1) % order.length];
    try {
      const out = await window.lpm.setPanelSize(next);
      if (state.electronState) state.electronState.panelSize = out.preset;
      applyPanelSize(out.preset);
      toast(`面板已切换为${labels[out.preset]}尺寸`, 'success');
    } catch (e) {
      toast(e.message, 'error');
    }
  });

  if (!IS_ELECTRON) {
    $('#btn-pin').classList.add('hidden');
    $('#btn-min').classList.add('hidden');
    $('#btn-size').classList.add('hidden');
    document.body.classList.add('browser-mode');
  }
}

/* ---------------- boot ---------------- */

if (MODE === 'pet') {
  initPet().catch((e) => {
    document.title = '共享记忆库 · 离线';
    console.error(e);
  });
} else {
  initPanel().catch((e) => {
    toast(`初始化失败：${e.message}`, 'error', 6000);
    console.error(e);
  });
}
