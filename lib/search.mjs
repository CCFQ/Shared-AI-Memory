const TYPE_WEIGHT = {
  preference: 1.18,
  decision: 1.15,
  project: 1.06,
  fact: 1.0,
  session: 0.9,
};

/**
 * 中英文混合分词：
 * - 拉丁字母/数字按词切分
 * - 中文按相邻二字（bigram）切分，单字片段保留
 */
export function tokenize(text) {
  const s = String(text || '').toLowerCase().normalize('NFKC');
  const tokens = [];
  const latin = s.match(/[a-z0-9_]{2,}/g) || [];
  tokens.push(...latin);
  const cjkRuns = s.match(/[\u3400-\u9fff\uf900-\ufaff]+/g) || [];
  for (const run of cjkRuns) {
    if (run.length === 1) {
      tokens.push(run);
    } else {
      for (let i = 0; i < run.length - 1; i++) tokens.push(run.slice(i, i + 2));
    }
  }
  return tokens;
}

export function tokenSet(text) {
  return new Set(tokenize(text));
}

export function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const t of small) if (large.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

function countTokens(text) {
  const counts = new Map();
  for (const t of tokenize(text)) counts.set(t, (counts.get(t) || 0) + 1);
  return counts;
}

export function retentionScore(m, now = Date.now()) {
  const last = Date.parse(m.last_used || m.updated || m.created) || 0;
  const days = last ? (now - last) / 86400000 : 3650;
  const recency = 20 * Math.exp(-Math.max(0, days) / 60);
  const use = Math.min(m.use_count || 0, 20) * 2;
  const importance = (m.importance || 3) * 8;
  const pin = m.pinned ? 50 : 0;
  return Math.round((importance + recency + use + pin) * 10) / 10;
}

function makeSnippet(body, terms, width = 150) {
  const text = String(body || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const lower = text.toLowerCase();
  let at = -1;
  for (const term of terms) {
    const i = lower.indexOf(term.toLowerCase());
    if (i !== -1 && (at === -1 || i < at)) at = i;
  }
  if (at === -1) return text.slice(0, width);
  const start = Math.max(0, at - 40);
  return `${start > 0 ? '…' : ''}${text.slice(start, start + width)}${start + width < text.length ? '…' : ''}`;
}

/**
 * 关键词检索。query 为空时按留存分排序。
 */
export function searchMemories(memories, query, options = {}) {
  const { limit = 8, types = null, includeArchived = false } = options;
  const pool = memories.filter((m) => {
    if (!includeArchived && m.status !== 'active') return false;
    if (types && types.length && !types.includes(m.type)) return false;
    return true;
  });

  const qTerms = [...new Set(tokenize(query))];
  const docs = pool.map((m) => ({
    m,
    title: countTokens(m.title),
    tags: countTokens(m.tags.join(' ')),
    body: countTokens(m.body),
    all: tokenSet(`${m.title} ${m.tags.join(' ')} ${m.body}`),
  }));

  if (!qTerms.length) {
    return {
      query,
      terms: [],
      results: docs
        .map((d) => ({ memory: d.m, score: retentionScore(d.m), snippet: makeSnippet(d.m.body, []) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, limit),
    };
  }

  const N = docs.length || 1;
  const df = new Map();
  for (const term of qTerms) {
    let c = 0;
    for (const d of docs) if (d.all.has(term)) c++;
    df.set(term, c);
  }

  const now = Date.now();
  const results = [];
  for (const d of docs) {
    let score = 0;
    for (const term of qTerms) {
      const idf = Math.log((N + 1) / ((df.get(term) || 0) + 1)) + 1;
      const tf = (count) => (count ? 1 + Math.log(count) : 0);
      const s =
        tf(d.title.get(term)) * 4.0 +
        tf(d.tags.get(term)) * 3.0 +
        tf(d.body.get(term)) * 1.0;
      if (s > 0) score += idf * s;
    }
    if (score <= 0) continue;
    const last = Date.parse(d.m.last_used || d.m.updated) || 0;
    const days = last ? (now - last) / 86400000 : 3650;
    const recency = 1.5 * Math.exp(-Math.max(0, days) / 90);
    score = score * (TYPE_WEIGHT[d.m.type] || 1) + (d.m.pinned ? 3 : 0) + recency;
    results.push({
      memory: d.m,
      score: Math.round(score * 100) / 100,
      snippet: makeSnippet(d.m.body, qTerms),
    });
  }
  results.sort((a, b) => b.score - a.score || (b.memory.importance - a.memory.importance));
  return { query, terms: qTerms, results: results.slice(0, limit) };
}

/**
 * 写入前查重：返回与草稿最相似的若干条已有记忆。
 */
export function findSimilar(memories, draft, options = {}) {
  const { limit = 3, minSimilarity = 0.35 } = options;
  const draftSet = tokenSet(`${draft.title} ${(draft.tags || []).join(' ')} ${draft.content || draft.body || ''}`);
  const draftTitle = tokenSet(draft.title || '');
  const out = [];
  for (const m of memories) {
    if (m.status !== 'active') continue;
    const set = tokenSet(`${m.title} ${m.tags.join(' ')} ${m.body}`);
    const titleSim = jaccard(draftTitle, tokenSet(m.title));
    const sim = Math.max(jaccard(draftSet, set), titleSim);
    if (sim >= minSimilarity) out.push({ memory: m, similarity: Math.round(sim * 100) / 100 });
  }
  out.sort((a, b) => b.similarity - a.similarity);
  return out.slice(0, limit);
}

export function groupByType(memories) {
  const map = new Map();
  for (const m of memories) {
    if (!map.has(m.type)) map.set(m.type, []);
    map.get(m.type).push(m);
  }
  return map;
}
