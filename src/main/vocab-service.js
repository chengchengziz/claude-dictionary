/**
 * 生词本的业务逻辑：查词、添加（去重、合并原句）、编辑、AI 结果写回、复习排程、统计、导入导出。
 * 桌面界面（IPC）和浏览器扩展（本地 HTTP 接口）都调用这里。
 *
 * 词条有两种：单词（没有 kind 字段）和语块（kind: 'chunk'，key 以 "chunk:" 开头）。
 * 两种存在同一个列表里、各有自己的 FSRS 复习进度，同步规则完全一样。
 */
const crypto = require('crypto');
const { cleanTerm, hasLatin, hasCJK, dayKey, nextRollover } = require('./util');
const { masteryOf, isDue, State } = require('./srs');
const { UNCLASSIFIED } = require('./constants');
const { mergeAll, sameWord } = require('./sync-merge');
const chunkMatch = require('../shared/chunk-match');

const ID_RE = /^[A-Za-z0-9_\-.~:@+]{1,80}$/;

const EDITABLE = ['word', 'phonetic', 'pos', 'zh', 'en', 'examples', 'collocations', 'synonyms', 'memoryTip', 'subject', 'tags', 'note', 'contexts', 'pattern', 'usage', 'scene'];
const MAX_CONTEXTS = 10;
const MAX_CHUNK_LEN = 80;
const MAX_STORIES = 20;

const isChunk = (e) => Boolean(e && e.kind === 'chunk');
const chunkKey = (text) => `chunk:${chunkMatch.normalize(text)}`;
const normText = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');

/** 语块文字：统一引号空白，去掉首尾标点 */
function cleanChunk(raw) {
  const s = cleanTerm(raw);
  return s.replace(/\s+/g, ' ').trim();
}

/** 原句太多时腾位置：先删网页上自动记下的、再删故事里的，最后删最旧的 */
function capContexts(list) {
  while (list.length > MAX_CONTEXTS) {
    let i = list.findIndex((c) => c.seen);
    if (i < 0) i = list.findIndex((c) => c.story);
    if (i < 0) i = list.length - 1;
    list.splice(i, 1);
  }
}

function firstLine(s) {
  return String(s || '').split('\n')[0].trim();
}

function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cur += '"'; i++; } else quoted = false;
      } else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cur); rows.push(row); row = []; cur = '';
    } else cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

const MASTERY_NAMES = { new: '新词', learning: '学习中', mastered: '已掌握' };

class VocabService {
  constructor({ store, settings, dict, scheduler, ai }) {
    this.store = store;
    this.settings = settings;
    this.dict = dict;
    this.scheduler = scheduler;
    this.ai = ai;
    this.queue = null; // 由 main.js 注入（AIQueue 依赖 applyAI）
  }

  get cfg() {
    return this.settings.get();
  }

  view(entry) {
    if (!entry) return null;
    return { ...entry, mastery: masteryOf(entry, this.cfg.review.masteredDays) };
  }

  list() {
    return this.store.list().map((e) => this.view(e));
  }

  get(id) {
    return this.view(this.store.get(id));
  }

  // ---------------- 查词 ----------------

  findEntryFor(term, result) {
    const s = this.store;
    const t = cleanTerm(term);
    if (chunkMatch.isMultiWord(t)) {
      return s.getByKey(chunkKey(t)) || (result && s.getByKey(chunkKey(result.word))) || s.getByKey(t) || (result && s.getByKey(result.word)) || null;
    }
    return (
      (result && s.getByKey(result.word)) ||
      s.getByKey(t) ||
      (result && result.inflection && s.getByKey(result.inflection.base)) ||
      null
    );
  }

  lookup(term) {
    const query = cleanTerm(term);
    const result = query ? this.dict.lookup(query) : null;
    const entry = query ? this.findEntryFor(query, result) : null;
    return { query, result, entry: this.view(entry), aiReady: this.ai.isReady() };
  }

  // ---------------- 添加 ----------------

  /** 把一段文字拆成生词列表：支持换行、逗号、分号、顿号分隔；“word 中文释义”这种会把中文当作笔记 */
  parseTerms(input) {
    const parts = Array.isArray(input) ? input : String(input || '').split(/[\n\r,;，；、\t]+/);
    const out = [];
    const seen = new Set();
    for (const raw of parts) {
      let text = String(raw || '').trim();
      if (!text) continue;
      let note = '';
      if (hasCJK(text) && hasLatin(text)) {
        const m = /^([A-Za-z][A-Za-z0-9'\-. ]*?)\s*[:：\-–—=]?\s*([^A-Za-z].*)$/.exec(text);
        if (m) { text = m[1]; note = m[2].trim(); }
      }
      const term = cleanTerm(text);
      if (!term || !hasLatin(term) || term.length > 64) continue;
      const k = term.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ term, note });
    }
    return out;
  }

  _context(ctx) {
    if (!ctx) return null;
    const text = String(ctx.text || ctx.context || '').replace(/\s+/g, ' ').trim().slice(0, 600);
    if (!text) return null;
    return {
      text,
      source: String(ctx.source || '').slice(0, 200),
      url: /^https?:\/\//i.test(ctx.url || '') ? String(ctx.url).slice(0, 1000) : '',
      at: Date.now(),
    };
  }

  /** 加一条原句；front=true 放最前面（用户自己遇到的），否则放后面（网页上又遇到的、故事里的、自己写的） */
  _addContext(entry, ctx, front = true) {
    if (!ctx) return false;
    const list = entry.contexts || (entry.contexts = []);
    if (list.some((c) => normText(c.text) === normText(ctx.text))) return false;
    if (front) list.unshift(ctx);
    else list.push(ctx);
    capContexts(list);
    return list.includes(ctx);
  }

  _newEntry(word, result, ctx, note) {
    const now = Date.now();
    return {
      id: crypto.randomUUID(),
      word,
      key: word.toLowerCase(),
      phonetic: (result && result.phonetic) || '',
      pos: '',
      zh: (result && result.zh) || '',
      en: (result && result.en) || '',
      dictZh: (result && result.zh) || '',
      examples: [],
      collocations: [],
      synonyms: [],
      memoryTip: '',
      contexts: ctx ? [ctx] : [],
      subject: UNCLASSIFIED,
      subjectLocked: false,
      tags: [],
      note: note || '',
      exam: (result && result.tags) || [],
      ai: { status: this.ai.isReady() ? 'pending' : 'none' },
      srs: this.scheduler.newCard(now),
      mastered: false,
      log: [],
      createdAt: now,
      updatedAt: now,
    };
  }

  /**
   * 添加生词。input 可以是一段文字或数组。多个词组成的（如 take into account）存为语块。
   * 返回 { added, existing }，已经在生词本里的词会合并新的原句。
   */
  addTerms(input, opts = {}) {
    const items = this.parseTerms(input);
    const ctx = this._context(opts.context ? { text: opts.context, source: opts.source, url: opts.url } : null);
    const added = [];
    const existing = [];
    for (const { term, note } of items) {
      if (chunkMatch.isMultiWord(term)) {
        const r = this.addChunk({ text: term, context: opts.context, source: opts.source, url: opts.url, note, origin: opts.origin || 'manual' });
        (r.created ? added : existing).push(r.entry);
        continue;
      }
      const result = this.dict.lookup(term);
      const word = result ? result.word : term;
      const found = this.store.getByKey(word) || this.findEntryFor(term, result);
      if (found) {
        // 已存在：只合并新的原句，不重复添加
        this.store.update(found.id, (e) => {
          this._addContext(e, ctx);
          if (note && !e.note) e.note = note;
        });
        existing.push(this.view(found));
        continue;
      }
      const entry = this._newEntry(word, result, ctx, note);
      this.store.insert(entry);
      this.store.bumpActivity('a');
      added.push(this.view(entry));
      if (entry.ai.status === 'pending' && this.queue) this.queue.enqueue(entry.id);
    }
    return { added, existing };
  }

  _newChunk({ text, ctx, head = '', parentId = '', origin = 'manual', zh = '', en = '', pattern = '', examples = [], note = '' }) {
    const now = Date.now();
    return {
      id: crypto.randomUUID(),
      kind: 'chunk',
      word: text,
      key: chunkKey(text),
      head: String(head || '').slice(0, 64),
      parentId: String(parentId || ''),
      pattern: String(pattern || ''),
      zh: String(zh || ''),
      en: String(en || ''),
      usage: '',
      examples: (examples || []).filter((x) => x && x.en),
      scene: null,
      contexts: ctx ? [ctx] : [],
      subject: UNCLASSIFIED,
      subjectLocked: false,
      tags: [],
      note: note || '',
      origin,
      ai: { status: this.ai.isReady() ? 'pending' : 'none' },
      srs: this.scheduler.newCard(now),
      mastered: false,
      log: [],
      seen: 0,
      createdAt: now,
      updatedAt: now,
    };
  }

  /**
   * 添加语块。来源 origin：context 原句里自动找到的 / suggest AI 推荐的 / select 划词 / sentence 整句里找的 / manual 手动。
   * 返回 { entry, created }；已有的语块会合并新的原句。
   */
  addChunk({ text, context = '', source = '', url = '', head = '', parentId = '', origin = 'manual', zh = '', en = '', pattern = '', example = null, note = '' } = {}) {
    let t = cleanChunk(text);
    if (!t || !hasLatin(t) || !chunkMatch.isMultiWord(t)) throw new Error('语块至少要有两个英文单词');
    if (t.length > MAX_CHUNK_LEN) throw new Error('语块太长了，挑出最关键的几个词就好');
    // 离线词典里有的短语用词典的标准形式（took into account → take into account），顺便带上释义
    const r = this.dict.lookup(t);
    if (r && chunkMatch.isMultiWord(r.word) && r.word.split(' ').length === t.split(' ').length) t = r.word;
    const ctx = this._context(context ? { text: context, source, url } : null);
    const found = this.store.getByKey(chunkKey(t)) || this.store.getByKey(t.toLowerCase());
    if (found) {
      this.store.update(found.id, (e) => {
        this._addContext(e, ctx);
        if (!e.head && head) e.head = head;
        if (!e.parentId && parentId) e.parentId = parentId;
      });
      return { entry: this.view(found), created: false };
    }
    const entry = this._newChunk({
      text: t,
      ctx,
      head,
      parentId,
      origin,
      zh: zh || (r && r.zh ? r.zh.split('\n')[0] : ''),
      en: en || (r && r.en ? r.en.split('\n')[0] : ''),
      pattern,
      examples: example && example.en ? [example] : [],
      note,
    });
    this.store.insert(entry);
    this.store.bumpActivity('ac');
    if (entry.ai.status === 'pending' && this.queue) this.queue.enqueue(entry.id);
    return { entry: this.view(entry), created: true };
  }

  /** 把单词卡片上 AI 推荐的语块（chunks[i]）加入学习 */
  learnSuggestion(wordId, index) {
    const w = this.store.get(wordId);
    const s = w && (w.chunks || [])[index];
    if (!s) throw new Error('找不到这个语块');
    return this.addChunk({ text: s.text, head: w.word, parentId: w.id, origin: 'suggest', zh: s.zh, en: s.en, example: s.example });
  }

  /** 和某个单词相关的语块（从它那里来的，或者语块里含有这个词） */
  chunksOf(wordId) {
    const w = this.store.get(wordId);
    if (!w) return [];
    const forms = chunkMatch.formsOf(w.word);
    return this.store
      .list()
      .filter((e) => isChunk(e) && (e.parentId === w.id || (e.head || '').toLowerCase() === w.key || chunkMatch.tokenize(e.word).some((t) => forms[t.w])))
      .map((e) => this.view(e));
  }

  // ---------------- 编辑 ----------------

  update(id, patch) {
    const entry = this.store.get(id);
    if (!entry) throw new Error('词条不存在');
    const clean = {};
    for (const k of EDITABLE) if (k in patch) clean[k] = patch[k];
    if ('word' in clean) {
      const chunk = isChunk(entry);
      const w = chunk ? cleanChunk(clean.word) : cleanTerm(clean.word);
      if (!w) throw new Error(chunk ? '语块不能为空' : '单词不能为空');
      if (chunk && !chunkMatch.isMultiWord(w)) throw new Error('语块至少要有两个英文单词');
      const key = chunk ? chunkKey(w) : w.toLowerCase();
      const other = this.store.getByKey(key);
      if (other && other.id !== id) throw new Error(`“${w}”已经在生词本里了`);
      clean.word = w;
      clean.key = key;
    }
    if ('scene' in clean) {
      const sc = clean.scene;
      clean.scene = sc && sc.situation && sc.answer ? { situation: String(sc.situation).trim(), answer: String(sc.answer).trim() } : null;
    }
    if ('subject' in clean) clean.subjectLocked = true;
    if ('tags' in clean) clean.tags = [...new Set((clean.tags || []).map((t) => String(t).trim()).filter(Boolean))];
    if ('examples' in clean) clean.examples = (clean.examples || []).filter((e) => e && e.en && e.en.trim());
    if ('contexts' in clean) clean.contexts = (clean.contexts || []).filter((c) => c && c.text && c.text.trim());
    return this.view(this.store.update(id, clean));
  }

  remove(ids) {
    return this.store.remove([].concat(ids)).map((e) => e.id);
  }

  /** 撤销删除：把删除前的词条原样放回 */
  restore(entries) {
    const out = [];
    for (const e of [].concat(entries || [])) {
      if (!e || !e.id || !e.key || this.store.get(e.id) || this.store.getByKey(e.key)) continue;
      const { mastery, ...raw } = e;
      out.push(this.view(this.store.insert(raw)));
    }
    return out;
  }

  regenerate(ids) {
    if (!this.ai.isReady()) throw new Error('还没有设置 OpenAI API Key');
    const list = [].concat(ids).filter((id) => this.store.get(id));
    for (const id of list) this.store.update(id, (e) => { e.ai = { status: 'pending' }; e.subjectLocked = false; }, { touch: false });
    if (this.queue) this.queue.enqueue(list);
    return list.length;
  }

  /** 还没用 AI 生成过（或失败了）的词，全部补全 */
  completeMissing() {
    const ids = this.store.list().filter((e) => !e.ai || e.ai.status === 'none' || e.ai.status === 'error').map((e) => e.id);
    if (ids.length) this.regenerate(ids);
    return ids.length;
  }

  setMastered(ids, flag) {
    return [].concat(ids).map((id) => this.view(this.store.update(id, { mastered: Boolean(flag) }))).filter(Boolean);
  }

  resetProgress(ids) {
    return [].concat(ids)
      .map((id) => this.view(this.store.update(id, (e) => { e.srs = this.scheduler.newCard(); e.mastered = false; e.log = []; })))
      .filter(Boolean);
  }

  applyAI(entry, data) {
    if (isChunk(entry)) return this.applyChunkAI(entry, data);
    this.store.update(entry.id, (e) => {
      const newKey = (data.word || '').toLowerCase();
      if (newKey && newKey !== e.key) {
        const other = this.store.getByKey(newKey);
        if (!other) { e.word = data.word; e.key = newKey; }
      } else if (newKey === e.key) {
        e.word = data.word;
      }
      if (data.phonetic) e.phonetic = data.phonetic;
      if (data.pos) e.pos = data.pos;
      if (data.zh) e.zh = data.zh;
      if (data.en) e.en = data.en;
      if (data.examples.length) e.examples = data.examples;
      e.chunks = data.chunks || [];
      e.collocations = data.collocations;
      e.synonyms = data.synonyms;
      e.memoryTip = data.memoryTip;
      if (!e.subjectLocked) e.subject = data.subject;
      if (e.contexts && e.contexts[0] && (data.contextMeaning || data.contextZh)) {
        e.contexts[0] = { ...e.contexts[0], meaning: data.contextMeaning, zh: data.contextZh };
      }
      e.ai = { status: 'done', model: this.cfg.ai.model, at: Date.now() };
    });
    // 原句里这个词所在的语块：它来自你真实读到的句子，自动加入学习
    const fresh = this.store.get(entry.id);
    const cc = data.contextChunk;
    const ctx = fresh && fresh.contexts && fresh.contexts[0];
    if (cc && cc.text && ctx && this.cfg.chunks.autoFromContext) {
      try {
        this.addChunk({ text: cc.text, context: ctx.text, source: ctx.source, url: ctx.url, head: fresh.word, parentId: fresh.id, origin: 'context', zh: cc.zh, en: cc.en });
      } catch (err) {
        console.error('保存原句语块失败：', err.message);
      }
    }
    return undefined;
  }

  applyChunkAI(entry, data) {
    this.store.update(entry.id, (e) => {
      const key = chunkKey(data.text || '');
      if (data.text && key !== e.key) {
        // AI 给出了标准形式（played a key role in → play a role in）：没有重复才改名
        if (!this.store.getByKey(key)) { e.word = data.text; e.key = key; }
      }
      e.pattern = data.pattern || '';
      if (data.zh) e.zh = data.zh;
      if (data.en) e.en = data.en;
      e.usage = data.usage || '';
      if (data.examples && data.examples.length) e.examples = data.examples;
      if (data.scene) e.scene = data.scene;
      if (!e.subjectLocked) e.subject = data.subject;
      if (e.contexts && e.contexts[0] && (data.contextMeaning || data.contextZh)) {
        e.contexts[0] = { ...e.contexts[0], meaning: data.contextMeaning, zh: data.contextZh };
      }
      e.ai = { status: 'done', model: this.cfg.ai.model, at: Date.now() };
    });
  }

  // ---------------- 复习 ----------------

  /** scope：{subject} / {tag} / {ids} 和 {kind: 'word' | 'chunk'} 可以组合 */
  _matches(e, scope) {
    if (!scope) return true;
    if (scope.kind === 'word' && isChunk(e)) return false;
    if (scope.kind === 'chunk' && !isChunk(e)) return false;
    if (scope.subject && e.subject !== scope.subject) return false;
    if (scope.tag && !(e.tags || []).includes(scope.tag)) return false;
    if (scope.ids && !scope.ids.includes(e.id)) return false;
    return true;
  }

  newLeftToday() {
    const today = this.store.activity[dayKey()] || {};
    return Math.max(0, (Number(this.cfg.review.newPerDay) || 0) - (today.n || 0));
  }

  newChunksLeftToday() {
    const today = this.store.activity[dayKey()] || {};
    return Math.max(0, (Number(this.cfg.chunks.newPerDay) || 0) - (today.nc || 0));
  }

  /**
   * 今天的复习队列：到期的 + 今天还能学的新词和新语块。
   * 新语块排在它来自的那个新词后面（先认识词，马上在语块里再见到它）。
   */
  reviewQueue(scope = null) {
    const now = Date.now();
    const items = this.store.list().filter((e) => this._matches(e, scope));
    const due = items
      .filter((e) => isDue(e, now, 20 * 60000))
      .sort((a, b) => a.srs.due - b.srs.due);
    const isNew = (e) => !e.mastered && e.srs && e.srs.state === State.New;
    const byAge = (a, b) => a.createdAt - b.createdAt;
    const wordsAll = items.filter((e) => !isChunk(e) && isNew(e)).sort(byAge);
    const chunksAll = items.filter((e) => isChunk(e) && isNew(e)).sort(byAge);
    const words = wordsAll.slice(0, this.newLeftToday());
    const chunks = chunksAll.slice(0, this.newChunksLeftToday());
    const fresh = [];
    const used = new Set();
    for (const w of words) {
      fresh.push(w);
      for (const c of chunks) if (!used.has(c.id) && c.parentId === w.id) { fresh.push(c); used.add(c.id); }
    }
    // 其余的新语块均匀插到新词之间
    const rest = chunks.filter((c) => !used.has(c.id));
    const step = rest.length ? Math.max(1, Math.floor(fresh.length / rest.length)) : 0;
    rest.forEach((c, i) => fresh.splice(Math.min(fresh.length, (i + 1) * step + i), 0, c));
    return {
      due: due.map((e) => this.view(e)),
      fresh: fresh.map((e) => this.view(e)),
      newTotal: wordsAll.length,
      chunkNewTotal: chunksAll.length,
      counts: {
        wordDue: due.filter((e) => !isChunk(e)).length,
        chunkDue: due.filter(isChunk).length,
        wordFresh: words.length,
        chunkFresh: chunks.length,
      },
    };
  }

  /** 额外练习：不论是否到期，随机挑一些学习中的词（不影响排程时 rating 不写回） */
  practiceSet(scope = null, n = 20) {
    const words = this.store.list().filter((e) => this._matches(e, scope) && !e.mastered);
    for (let i = words.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [words[i], words[j]] = [words[j], words[i]];
    }
    return words.slice(0, n).map((e) => this.view(e));
  }

  preview(id) {
    const e = this.store.get(id);
    return e ? this.scheduler.preview(e.srs) : null;
  }

  review(id, rating, mode = 'card') {
    const e = this.store.get(id);
    if (!e) throw new Error('词条不存在');
    const now = Date.now();
    const wasNew = !e.srs || e.srs.state === State.New;
    const srs = this.scheduler.review(e.srs || this.scheduler.newCard(now), rating, now);
    this.store.update(id, (x) => {
      x.srs = srs;
      x.log = [...(x.log || []), { t: now, r: Number(rating), m: mode }].slice(-60);
    }, { touch: false });
    this.store.bumpActivity('r', 1, now);
    if (Number(rating) > 1) this.store.bumpActivity('c', 1, now);
    if (wasNew) this.store.bumpActivity(isChunk(e) ? 'nc' : 'n', 1, now);
    return this.get(id);
  }

  /** 选择题的干扰项：优先取生词本里其他词的中文释义 */
  distractors(id, n = 3) {
    const e = this.store.get(id);
    const answer = firstLine(e && e.zh);
    const pool = this.store
      .list()
      .filter((x) => x.id !== id && !isChunk(x) && x.zh && firstLine(x.zh) !== answer)
      .map((x) => ({ word: x.word, zh: firstLine(x.zh) }));
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const out = pool.slice(0, n);
    if (out.length < n) {
      const exclude = new Set([e && e.key, ...out.map((o) => o.word.toLowerCase())]);
      for (const r of this.dict.randomCommon(n - out.length, exclude)) out.push({ word: r.word, zh: firstLine(r.zh) });
    }
    return out;
  }

  // ---------------- 统计 ----------------

  stats() {
    const now = Date.now();
    const all = this.store.list();
    const words = all.filter((e) => !isChunk(e));
    const mastery = { new: 0, learning: 0, mastered: 0 };
    const chunk = { total: 0, due: 0, mastery: { new: 0, learning: 0, mastered: 0 }, seen: 0, own: 0 };
    const subjects = {};
    const tags = {};
    let due = 0;
    const forecast = new Array(30).fill(0);
    const todayStart = nextRollover(now) - 86400000;
    for (const e of all) {
      const m = masteryOf(e, this.cfg.review.masteredDays);
      const dueNow = isDue(e, now);
      if (dueNow) due++;
      if (!e.mastered && e.srs && e.srs.state !== State.New) {
        const d = Math.floor((Math.max(e.srs.due, todayStart) - todayStart) / 86400000);
        if (d >= 0 && d < 30) forecast[d]++;
      }
      if (isChunk(e)) {
        chunk.total++;
        chunk.mastery[m]++;
        if (dueNow) chunk.due++;
        chunk.seen += e.seen || 0;
        chunk.own += (e.contexts || []).filter((c) => c.own).length;
        continue;
      }
      mastery[m]++;
      subjects[e.subject || UNCLASSIFIED] = (subjects[e.subject || UNCLASSIFIED] || 0) + 1;
      for (const t of e.tags || []) tags[t] = (tags[t] || 0) + 1;
    }
    chunk.newLeft = Math.min(this.newChunksLeftToday(), chunk.mastery.new);
    const activity = [];
    for (let i = 119; i >= 0; i--) {
      const k = dayKey(now - i * 86400000);
      const a = this.store.activity[k] || {};
      activity.push({ day: k, r: a.r || 0, c: a.c || 0, n: (a.n || 0) + (a.nc || 0), a: (a.a || 0) + (a.ac || 0), nc: a.nc || 0, ac: a.ac || 0 });
    }
    // 连续打卡：从今天（今天还没复习则从昨天）往前数有复习记录的天数
    let streak = 0;
    for (let i = activity.length - 1; i >= 0; i--) {
      if (activity[i].r > 0) streak++;
      else if (i === activity.length - 1) continue;
      else break;
    }
    const last30 = activity.slice(-30);
    const r30 = last30.reduce((s, a) => s + a.r, 0);
    const c30 = last30.reduce((s, a) => s + a.c, 0);
    return {
      total: words.length,
      mastery,
      due,
      newLeft: Math.min(this.newLeftToday(), mastery.new),
      chunk,
      subjects,
      tags,
      activity,
      forecast,
      streak,
      today: activity[activity.length - 1],
      accuracy30: r30 ? c30 / r30 : null,
      aiPending: all.filter((e) => e.ai && (e.ai.status === 'pending' || e.ai.status === 'running')).length,
      aiMissing: all.filter((e) => !e.ai || e.ai.status === 'none' || e.ai.status === 'error').length,
    };
  }

  // ---------------- 网页上又遇到（扩展标注） ----------------

  /** 给扩展的词表：正在学的词和语块（已掌握的不标）。since 和当前版本一样时只回 unchanged */
  watchlist(since) {
    const v = this.store.version;
    if (since != null && Number(since) === v) return { v, unchanged: true };
    const items = [];
    for (const e of this.store.list()) {
      if (masteryOf(e, this.cfg.review.masteredDays) === 'mastered') continue;
      items.push({
        id: e.id,
        t: e.word,
        k: isChunk(e) || chunkMatch.isMultiWord(e.word) ? 'c' : 'w',
        z: firstLine(e.zh).slice(0, 80),
        e: firstLine(e.en).slice(0, 120),
        m: masteryOf(e, this.cfg.review.masteredDays),
      });
      if (items.length >= 4000) break;
    }
    return { v, items };
  }

  /**
   * 扩展在网页上又碰到了正在学的词 / 语块：记一次“遇见”，把这句话存为新的例句（同一个网页只记一次）。
   * items: [{id, text: 所在的句子, url, title}]
   */
  encounter(items) {
    let logged = 0;
    for (const it of [].concat(items || []).slice(0, 30)) {
      const e = it && this.store.get(String(it.id || ''));
      if (!e) continue;
      const ctx = this._context({ text: it.text, source: it.title, url: it.url });
      if (!ctx || !ctx.url) continue;
      const n = ctx.text.split(/\s+/).length;
      if (n < 5 || n > 60) continue;
      if ((e.contexts || []).some((c) => c.url === ctx.url)) continue;
      if (!chunkMatch.find(ctx.text, e.word).length) continue; // 句子里确实有这个词
      this.store.update(e.id, (x) => {
        x.seen = (x.seen || 0) + 1;
        x.seenAt = Date.now();
        this._addContext(x, { ...ctx, seen: true }, false);
      });
      logged++;
    }
    return { logged };
  }

  // ---------------- 用它说说你自己 ----------------

  async coach(id, sentence) {
    const e = this.store.get(id);
    if (!e) throw new Error('词条不存在');
    const s = String(sentence || '').trim();
    if (!s) throw new Error('先写一句话');
    return this.ai.coach({ chunk: e.word, meaning: firstLine(e.zh), sentence: s });
  }

  /** 把自己写的（AI 改过的）句子存为这个词条的例句，以后复习时会出现 */
  saveOwnSentence(id, text) {
    const e = this.store.get(id);
    if (!e) throw new Error('词条不存在');
    const ctx = this._context({ text, source: '我写的句子' });
    if (!ctx) throw new Error('句子是空的');
    let added = false;
    this.store.update(id, (x) => { added = this._addContext(x, { ...ctx, own: true }, false); });
    return { added, entry: this.get(id) };
  }

  // ---------------- 语块小故事 ----------------

  /** 今天适合写进故事的语块：先挑到期的，再挑正在学的、新的 */
  storyCandidates(n = 8) {
    const now = Date.now();
    const chunks = this.store.list().filter((e) => isChunk(e) && !e.mastered);
    const due = chunks.filter((e) => isDue(e, now, 20 * 60000)).sort((a, b) => a.srs.due - b.srs.due);
    const learning = chunks.filter((e) => !due.includes(e) && e.srs && e.srs.state !== State.New).sort((a, b) => (a.srs.stability || 0) - (b.srs.stability || 0));
    const fresh = chunks.filter((e) => e.srs && e.srs.state === State.New).sort((a, b) => b.createdAt - a.createdAt);
    return [...due, ...learning, ...fresh].slice(0, n).map((e) => this.view(e));
  }

  async makeStory({ ids = null, theme = '' } = {}) {
    if (!this.ai.isReady()) throw new Error('写故事需要先设置 OpenAI API Key');
    const list = (ids && ids.length ? ids.map((id) => this.store.get(id)).filter(isChunk) : this.storyCandidates(8)).slice(0, 10);
    if (list.length < 2) throw new Error('至少要有 2 个语块才能写故事，先去加一些语块吧');
    const out = await this.ai.story({ chunks: list.map((c) => ({ text: c.word, zh: firstLine(c.zh) })), theme });
    const story = {
      id: crypto.randomUUID(),
      at: Date.now(),
      theme: String(theme || '').slice(0, 100),
      title: out.title,
      titleZh: out.titleZh,
      chunks: list.map((c) => ({ id: c.id, word: c.word })),
      paragraphs: out.paragraphs,
      readAt: 0,
    };
    this.store.stories.unshift(story);
    this.store.stories.length = Math.min(this.store.stories.length, MAX_STORIES);
    this.store.save();
    return story;
  }

  listStories() {
    return this.store.stories;
  }

  removeStory(id) {
    this.store.stories = this.store.stories.filter((s) => s.id !== id);
    this.store.save();
    return true;
  }

  /** 读完故事：每个语块所在的那句话存为它的例句（标成“故事”），以后复习时能在新句子里再遇到 */
  finishStory(id) {
    const story = this.store.stories.find((s) => s.id === id);
    if (!story) throw new Error('找不到这篇故事');
    const text = story.paragraphs.map((p) => p.map((x) => x.text).join('')).join('\n');
    const sentences = text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
    let added = 0;
    for (const c of story.chunks) {
      const e = this.store.get(c.id);
      if (!e) continue;
      const sentence = sentences.find((s) => chunkMatch.find(s, e.word).length);
      if (!sentence) continue;
      const ctx = this._context({ text: sentence, source: `故事：${story.title}` });
      let ok = false;
      this.store.update(e.id, (x) => { ok = this._addContext(x, { ...ctx, story: true }, false); });
      if (ok) added++;
    }
    story.readAt = Date.now();
    this.store.save();
    return { added };
  }

  // ---------------- 手机版同步 ----------------

  /** 给手机版的全部数据（原始词条，不含计算出来的字段） */
  syncPull() {
    const r = this.cfg.review;
    return {
      words: this.store.list(),
      tombstones: this.store.tombstones,
      settings: { newPerDay: r.newPerDay, retention: r.retention, masteredDays: r.masteredDays, subjects: this.cfg.subjects, chunkNewPerDay: this.cfg.chunks.newPerDay, autoFromContext: this.cfg.chunks.autoFromContext },
      now: Date.now(),
    };
  }

  /** 检查手机版传来的词条，补齐字段；不合格的丢掉 */
  _sanitizeIncoming(w) {
    if (!w || typeof w !== 'object' || !ID_RE.test(String(w.id || ''))) return null;
    const chunk = w.kind === 'chunk';
    const word = chunk ? cleanChunk(w.word) : cleanTerm(w.word);
    if (!word || word.length > (chunk ? MAX_CHUNK_LEN : 64)) return null;
    if (chunk && !chunkMatch.isMultiWord(word)) return null;
    const str = (v, n = 4000) => (typeof v === 'string' ? v.slice(0, n) : '');
    const arr = (v) => (Array.isArray(v) ? v : []);
    const srs = w.srs && typeof w.srs === 'object' && typeof w.srs.due === 'number' ? w.srs : this.scheduler.newCard();
    const extra = {};
    if (chunk) {
      extra.kind = 'chunk';
      extra.head = str(w.head, 64);
      extra.parentId = ID_RE.test(String(w.parentId || '')) ? String(w.parentId) : '';
      extra.pattern = str(w.pattern, 160);
      extra.usage = str(w.usage, 600);
      extra.scene = w.scene && typeof w.scene.situation === 'string' && typeof w.scene.answer === 'string'
        ? { situation: w.scene.situation.slice(0, 600), answer: w.scene.answer.slice(0, 400) }
        : null;
      extra.origin = str(w.origin, 20);
      extra.seen = Number(w.seen) || 0;
    } else {
      extra.kind = undefined;
      if (Array.isArray(w.chunks)) {
        extra.chunks = w.chunks
          .filter((c) => c && typeof c.text === 'string' && c.text.length <= MAX_CHUNK_LEN)
          .slice(0, 5)
          .map((c) => ({ text: c.text, zh: str(c.zh, 200), en: str(c.en, 300), example: { en: str(c.example && c.example.en, 400), zh: str(c.example && c.example.zh, 400) } }));
      }
    }
    return {
      ...w,
      ...extra,
      id: String(w.id),
      word,
      key: chunk ? chunkKey(word) : word.toLowerCase(),
      phonetic: str(w.phonetic, 200),
      pos: str(w.pos, 100),
      zh: str(w.zh),
      en: str(w.en),
      examples: arr(w.examples).filter((x) => x && typeof x.en === 'string').slice(0, 5),
      collocations: arr(w.collocations).filter((x) => typeof x === 'string').slice(0, 6),
      synonyms: arr(w.synonyms).filter((x) => typeof x === 'string').slice(0, 8),
      memoryTip: str(w.memoryTip, 500),
      contexts: arr(w.contexts).filter((c) => c && typeof c.text === 'string').slice(0, 10),
      subject: str(w.subject, 40) || UNCLASSIFIED,
      tags: arr(w.tags).filter((t) => typeof t === 'string').slice(0, 20),
      note: str(w.note),
      exam: arr(w.exam).filter((t) => typeof t === 'string'),
      ai: w.ai && typeof w.ai === 'object' ? w.ai : { status: 'none' },
      srs,
      mastered: Boolean(w.mastered),
      log: arr(w.log).filter((x) => x && typeof x.t === 'number').slice(-60),
      createdAt: Number(w.createdAt) || Date.now(),
      updatedAt: Number(w.updatedAt) || Date.now(),
    };
  }

  /** 手机上复习过的记录计入电脑上的每日统计 */
  _countPhoneReviews(prevLog, nextLog, chunk = false) {
    const seen = new Set((prevLog || []).map((x) => `${x.t}:${x.r}`));
    const fresh = (nextLog || []).filter((x) => !seen.has(`${x.t}:${x.r}`));
    for (const x of fresh) {
      this.store.bumpActivity('r', 1, x.t);
      if (x.r > 1) this.store.bumpActivity('c', 1, x.t);
    }
    if (!(prevLog && prevLog.length) && fresh.length) this.store.bumpActivity(chunk ? 'nc' : 'n', 1, fresh[0].t);
  }

  /** 合并手机版传来的全部数据；返回这次的变化 */
  syncPush({ words = [], tombstones = {} } = {}) {
    if (!Array.isArray(words) || words.length > 25000) throw new Error('数据格式不对');
    const incoming = words.map((w) => this._sanitizeIncoming(w)).filter(Boolean);
    const remoteTomb = {};
    for (const [id, t] of Object.entries(tombstones && typeof tombstones === 'object' ? tombstones : {})) {
      if (ID_RE.test(id) && t && typeof t.at === 'number') remoteTomb[id] = { at: t.at, key: String(t.key || '') };
    }
    const merged = mergeAll(this.store.list(), this.store.tombstones, incoming, remoteTomb);
    const keep = new Set(merged.words.map((w) => w.id));
    const gone = this.store.list().filter((w) => !keep.has(w.id)).map((w) => w.id);
    let added = 0;
    let updated = 0;
    const removed = gone.length ? this.store.remove(gone).length : 0;
    const toComplete = [];
    for (const m of merged.words) {
      const cur = this.store.get(m.id);
      if (!cur) {
        this.store.insert(m);
        this.store.bumpActivity(isChunk(m) ? 'ac' : 'a', 1, m.createdAt);
        this._countPhoneReviews([], m.log, isChunk(m));
        if (m.ai && m.ai.status === 'pending') toComplete.push(m.id);
        added++;
      } else if (!sameWord(cur, m)) {
        const prevLog = cur.log;
        this.store.update(m.id, (e) => {
          for (const k of Object.keys(e)) delete e[k];
          Object.assign(e, m);
        }, { touch: false });
        this._countPhoneReviews(prevLog, m.log, isChunk(m));
        updated++;
      }
    }
    for (const [id, t] of Object.entries(merged.tombstones)) {
      if (!this.store.tombstones[id]) this.store.tombstones[id] = t;
    }
    this.store.save();
    // 手机上没生成释义的词，交给电脑上的 AI 补全
    if (toComplete.length && this.ai.isReady() && this.queue) this.queue.enqueue(toComplete);
    return { added, updated, removed, total: merged.words.length };
  }

  // ---------------- 导入导出 ----------------

  exportData(format) {
    const words = this.store.list();
    const date = dayKey();
    if (format === 'json') {
      return { filename: `生词本备份-${date}.json`, content: JSON.stringify({ app: 'ClaudeDictionary', version: 1, exportedAt: new Date().toISOString(), words, activity: this.store.activity }, null, 2) };
    }
    if (format === 'csv') {
      const head = ['单词', '音标', '词性', '中文释义', '英文释义', '例句', '原句', '学科', '分组', '掌握程度', '笔记', '添加日期'];
      const lines = [head.join(',')];
      for (const e of words) {
        lines.push([
          e.word,
          e.phonetic,
          isChunk(e) ? '语块' : e.pos,
          e.zh,
          e.en,
          (e.examples || []).map((x) => `${x.en} ${x.zh}`).join('\n'),
          (e.contexts || []).map((c) => c.text).join('\n'),
          e.subject,
          (e.tags || []).join(' '),
          MASTERY_NAMES[masteryOf(e, this.cfg.review.masteredDays)],
          e.note,
          dayKey(e.createdAt),
        ].map(csvCell).join(','));
      }
      return { filename: `生词本-${date}.csv`, content: '﻿' + lines.join('\r\n') };
    }
    if (format === 'anki') {
      const esc = (s) => String(s || '').replace(/\t/g, ' ').replace(/\r?\n/g, '<br>');
      const lines = ['#separator:tab', '#html:true', '#tags column:3'];
      for (const e of words) {
        const sample = isChunk(e) && ((e.contexts || [])[0] || (e.examples || [])[0]);
        const front = isChunk(e)
          ? `<b>${esc(e.word)}</b>${sample ? `<br><i style="color:#888">${esc(sample.text || sample.en)}</i>` : ''}`
          : `<b>${esc(e.word)}</b><br><span style="color:#888">${esc(e.phonetic)}</span>`;
        const ex = (e.examples || []).map((x) => `${esc(x.en)}<br><span style="color:#888">${esc(x.zh)}</span>`).join('<br>');
        const ctx = (e.contexts || [])[0] ? `<hr><i>${esc(e.contexts[0].text)}</i>` : '';
        const back = `${esc(e.zh)}<hr>${esc(e.en)}${ex ? '<hr>' + ex : ''}${ctx}`;
        const tags = [e.subject, ...(e.tags || [])].filter(Boolean).map((t) => t.replace(/[\s/]+/g, '_')).join(' ');
        lines.push([front, back, tags].join('\t'));
      }
      return { filename: `生词本-Anki-${date}.txt`, content: lines.join('\n') };
    }
    throw new Error(`不支持的导出格式：${format}`);
  }

  importData(content, filename = '') {
    const text = String(content || '').replace(/^﻿/, '');
    if (/\.json$/i.test(filename) || /^\s*\{/.test(text)) {
      const data = JSON.parse(text);
      const list = Array.isArray(data) ? data : data.words;
      if (!Array.isArray(list)) throw new Error('不是生词本的备份文件');
      let added = 0;
      let skipped = 0;
      for (const w of list) {
        if (!w || !w.word) { skipped++; continue; }
        const key = String(w.key || w.word).toLowerCase();
        if (this.store.getByKey(key)) { skipped++; continue; }
        const base = this._newEntry(String(w.word), null, null, '');
        const { mastery, ...rest } = w;
        const entry = { ...base, ...rest, id: rest.id && !this.store.get(rest.id) ? rest.id : base.id, key };
        if (!entry.srs || typeof entry.srs.due !== 'number') entry.srs = this.scheduler.newCard();
        if (!entry.ai || entry.ai.status === 'running' || entry.ai.status === 'pending') entry.ai = { status: entry.zh ? 'done' : 'none' };
        this.store.insert(entry);
        added++;
      }
      if (data.activity && typeof data.activity === 'object') {
        for (const [k, v] of Object.entries(data.activity)) {
          const cur = this.store.activity[k] || {};
          const day = {};
          for (const f of ['r', 'c', 'n', 'a', 'nc', 'ac']) day[f] = Math.max(cur[f] || 0, (v && v[f]) || 0);
          this.store.activity[k] = day;
        }
        this.store.save();
      }
      return { added, skipped, queued: 0 };
    }
    // CSV / TXT：第一列是单词；有表头时识别“单词/word”列和“原句/context”列
    let terms = [];
    if (/\.csv$/i.test(filename) || text.includes(',')) {
      const rows = parseCsv(text);
      const head = (rows[0] || []).map((h) => h.trim().toLowerCase());
      const wi = head.findIndex((h) => h === '单词' || h === 'word' || h === 'term');
      const body = wi >= 0 ? rows.slice(1) : rows;
      terms = body.map((r) => r[wi >= 0 ? wi : 0]).filter(Boolean);
    } else {
      terms = text.split(/\r?\n/);
    }
    const { added, existing } = this.addTerms(terms);
    return { added: added.length, skipped: existing.length, queued: added.filter((a) => a.ai.status === 'pending').length };
  }
}

module.exports = { VocabService, parseCsv, MASTERY_NAMES };
