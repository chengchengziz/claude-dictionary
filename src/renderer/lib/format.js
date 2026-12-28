import { html } from './preact.js';

export const MASTERY = {
  new: { label: '新词', cls: 'm-new' },
  learning: { label: '学习中', cls: 'm-learning' },
  mastered: { label: '已掌握', cls: 'm-mastered' },
};

const SUBJECT_HUES = {
  学术通用: 245,
  日常生活: 28,
  计算机: 205,
  '数学/统计': 265,
  '物理/工程': 190,
  '化学/材料': 160,
  '生物/生命科学': 120,
  '医学/健康': 350,
  心理学: 300,
  '经济/商科': 40,
  '法律/政治': 0,
  '人文/社科': 15,
  '文学/艺术': 320,
  '环境/地理': 95,
  其他: 220,
  未分类: 220,
};

export function subjectHue(name) {
  if (name in SUBJECT_HUES) return SUBJECT_HUES[name];
  let h = 0;
  for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

export function SubjectChip({ name }) {
  if (!name) return null;
  return html`<span class="chip subject" style=${`--h:${subjectHue(name)}`}>${name}</span>`;
}

export function MasteryChip({ m, chunk = false }) {
  const info = MASTERY[m] || MASTERY.new;
  return html`<span class=${`chip ${info.cls}`}>${chunk && (m || 'new') === 'new' ? '新的' : info.label}</span>`;
}

export function lines(s) {
  return String(s || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

export function firstLine(s) {
  return lines(s)[0] || '';
}

export function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// 共用的单词 / 语块匹配（src/shared/chunk-match.js，在 index.html 里以普通脚本加载）
const CD = window.CDChunk;

export const isChunk = (e) => Boolean(e && e.kind === 'chunk');

/** 句子里单词 / 语块出现的位置（语块认得变形和中间插入的词） */
export function findSpans(text, word) {
  if (!CD || !text || !word) return [];
  return CD.find(String(text), String(word));
}

/** 例句/原句里高亮生词或语块（包括词形变化；语块中间插了修饰词也认得） */
export function highlight(text, word, cls = '') {
  const t = String(text || '');
  const w = String(word || '').trim();
  if (!w || !t) return t;
  const spans = findSpans(t, w);
  if (spans.length) return CD.split(t, spans).map((p) => (p.hit ? html`<mark class=${cls}>${p.text}</mark>` : p.text));
  let stem = w;
  if (!w.includes(' ') && w.length > 4) stem = w.replace(/(e|y|ies|es|s)$/i, '');
  const re = new RegExp(`(\\b${escapeRegExp(stem)}[a-z]*)`, 'ig');
  const parts = t.split(re);
  if (parts.length === 1) return t;
  return parts.map((p, i) => (i % 2 === 1 ? html`<mark class=${cls}>${p}</mark>` : p));
}

/**
 * 单词卡片上的句子：如果句子里有这个词的语块，整块标出来（词本身加粗）——在语块里认词。
 * chunkTexts：这个词相关的语块文字
 */
export function highlightInChunk(text, word, chunkTexts = []) {
  const t = String(text || '');
  if (!CD || !t) return highlight(t, word);
  for (const c of chunkTexts) {
    const spans = findSpans(t, c);
    if (!spans.length) continue;
    return CD.split(t, spans).map((p) => {
      if (!p.hit) return p.text;
      const inner = findSpans(p.text, word);
      return html`<mark class="chunk">${inner.length ? CD.split(p.text, inner).map((q) => (q.hit ? html`<b>${q.text}</b>` : q.text)) : p.text}</mark>`;
    });
  }
  return highlight(t, word);
}

/** 例句挖空（拼写/填空用） */
export function cloze(text, word) {
  const w = String(word || '').trim();
  if (!w) return text;
  const t = String(text || '');
  const spans = findSpans(t, w);
  const blank = (m) => '_'.repeat(Math.max(4, Math.min(m.length, 12)));
  if (spans.length) return CD.split(t, spans).map((p) => (p.hit ? blank(p.text) : p.text)).join('');
  let stem = w;
  if (!w.includes(' ') && w.length > 4) stem = w.replace(/(e|y|ies|es|s)$/i, '');
  return t.replace(new RegExp(`\\b${escapeRegExp(stem)}[a-z]*`, 'ig'), blank);
}

/** 语块的首字母提示：play a role in → p___ a r___ in（占位词 sb/sth 原样保留） */
export function initials(text) {
  return String(text || '')
    .split(/\s+/)
    .map((w) => (w.length <= 2 || /^(sb|sth|sb's|one's|doing|oneself)$/i.test(w) ? w : `${w[0]}${'_'.repeat(Math.min(w.length - 1, 5))}`))
    .join(' ');
}

/** 语块的“句子池”：遇到它的原句、网页上又遇到的、自己写的、故事里的、例句。每次复习换一句 */
export function sentencePool(e) {
  const out = [];
  for (const c of e.contexts || []) {
    if (!c || !c.text) continue;
    const kind = c.own ? 'own' : c.story ? 'story' : c.seen ? 'seen' : 'met';
    out.push({ text: c.text, zh: c.zh || '', kind, source: c.source || '', url: c.url || '' });
  }
  for (const x of e.examples || []) if (x && x.en) out.push({ text: x.en, zh: x.zh || '', kind: 'example', source: '', url: '' });
  // 能找到这个词/语块的句子优先（高亮才有意义）
  const hit = out.filter((s) => findSpans(s.text, e.word).length);
  return hit.length ? hit.concat(out.filter((s) => !hit.includes(s))) : out;
}

export const SENTENCE_KIND = {
  met: '你遇到它的原句',
  seen: '在网页上又遇到',
  own: '你自己写的',
  story: '故事里',
  example: '例句',
};

export const CHUNK_ORIGIN = {
  context: '来自原句',
  suggest: 'AI 推荐',
  select: '划词保存',
  sentence: '整句里找到',
  manual: '自己添加',
  phone: '手机上加的',
};

export function relTime(ts) {
  if (!ts) return '';
  const diff = Date.now() - ts;
  const min = Math.round(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} 小时前`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} 天前`;
  return fmtDate(ts);
}

export function fmtDate(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const ROLLOVER = 4;

function dayStart(ts) {
  const d = new Date(ts - ROLLOVER * 3600000);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** 下次复习时间的说明：今天 / 明天 / 3 天后 / 10 分钟后 */
export function dueLabel(entry) {
  const s = entry && entry.srs;
  if (!s || s.state === 0) return '未学习';
  if (entry.mastered) return '已标记掌握';
  const now = Date.now();
  if (s.state === 1 || s.state === 3) {
    const min = Math.round((s.due - now) / 60000);
    return min <= 0 ? '现在' : `${min} 分钟后`;
  }
  const days = Math.round((dayStart(s.due) - dayStart(now)) / 86400000);
  if (days < 0) return `已过期 ${-days} 天`;
  if (days === 0) return '今天';
  if (days === 1) return '明天';
  if (days < 30) return `${days} 天后`;
  if (days < 365) return `${Math.round(days / 30)} 个月后`;
  return `${(days / 365).toFixed(1)} 年后`;
}

/** 与主进程 srs.isDue 相同的规则 */
export function isDue(entry, now = Date.now()) {
  const s = entry && entry.srs;
  if (!s || entry.mastered || s.state === 0) return false;
  if (s.state === 1 || s.state === 3) return s.due <= now;
  const next = new Date(now);
  const r = new Date(next.getFullYear(), next.getMonth(), next.getDate(), ROLLOVER);
  if (r.getTime() <= now) r.setDate(r.getDate() + 1);
  return s.due < r.getTime();
}

export function pluralCount(n, unit = '个词') {
  return `${n} ${unit}`;
}
