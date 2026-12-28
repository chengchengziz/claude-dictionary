/**
 * 离线英汉词典（ECDICT）。数据由 scripts/build-dict.js 生成：
 * ecdict.dat 是按小写 key 排序的 TSV，ecdict.idx.json 记录每 64 行一块的首个 key 和字节偏移。
 * 查询时二分定位到块，只读那一小段，内存占用很小。
 */
const fs = require('fs');
const path = require('path');
const { cleanTerm } = require('./util');

const F = { key: 0, word: 1, phonetic: 2, zh: 3, en: 4, collins: 5, oxford: 6, tag: 7, frq: 8, exchange: 9 };

const TAG_NAMES = {
  zk: '中考',
  gk: '高考',
  cet4: '四级',
  cet6: '六级',
  ky: '考研',
  toefl: '托福',
  ielts: '雅思',
  gre: 'GRE',
};

const EXCHANGE_NAMES = {
  p: '过去式',
  d: '过去分词',
  i: '现在分词',
  3: '第三人称单数',
  r: '比较级',
  t: '最高级',
  s: '复数',
};

const INFLECTION_ONLY_RE = /(的)?(过去式|过去分词|现在分词|复数|第三人称单数|比较级|最高级)/;

function parseExchange(s) {
  const out = {};
  if (!s) return out;
  for (const part of s.split('/')) {
    const i = part.indexOf(':');
    if (i <= 0) continue;
    out[part.slice(0, i)] = part.slice(i + 1);
  }
  return out;
}

/** WordNet 风格的英文释义前缀（n / v / a / s / r）换成常见缩写 */
function formatEnglish(def) {
  if (!def) return '';
  return def
    .split('\\n')
    .map((line) => line.trim().replace(/^([nvasr])\.?\s+/, (m, p) => ({ n: 'n. ', v: 'v. ', a: 'adj. ', s: 'adj. ', r: 'adv. ' })[p]))
    .filter(Boolean)
    .join('\n');
}

function formatChinese(trans) {
  if (!trans) return '';
  return trans
    .split('\\n')
    .map((l) => l.trim().replace(/^a\.\s*/, 'adj. ').replace(/^ad\.\s*/, 'adv. '))
    .filter(Boolean)
    .join('\n');
}

function parseLine(line) {
  const f = line.split('\t');
  if (f.length < 10) return null;
  return {
    key: f[F.key],
    word: f[F.word],
    phonetic: f[F.phonetic],
    zhRaw: f[F.zh],
    enRaw: f[F.en],
    collins: Number(f[F.collins]) || 0,
    oxford: f[F.oxford] === '1',
    tag: f[F.tag],
    frq: Number(f[F.frq]) || 0,
    exchange: f[F.exchange],
  };
}

class OfflineDict {
  constructor(dir) {
    this.dir = dir;
    this.fd = null;
    this.blocks = [];
    this.size = 0;
    this.cache = new Map();
    this.cacheLimit = 256;
    this.error = null;
  }

  open() {
    try {
      const idx = JSON.parse(fs.readFileSync(path.join(this.dir, 'ecdict.idx.json'), 'utf8'));
      this.blocks = idx.blocks;
      this.size = idx.size;
      this.count = idx.count;
      this.fd = fs.openSync(path.join(this.dir, 'ecdict.dat'), 'r');
    } catch (err) {
      this.error = err;
      console.error('离线词典加载失败：', err.message);
    }
    return this;
  }

  get ready() {
    return this.fd != null;
  }

  close() {
    if (this.fd != null) fs.closeSync(this.fd);
    this.fd = null;
  }

  _block(i) {
    let rows = this.cache.get(i);
    if (rows) {
      this.cache.delete(i);
      this.cache.set(i, rows);
      return rows;
    }
    const start = this.blocks[i][1];
    const end = i + 1 < this.blocks.length ? this.blocks[i + 1][1] : this.size;
    const buf = Buffer.alloc(end - start);
    fs.readSync(this.fd, buf, 0, buf.length, start);
    rows = buf.toString('utf8').split('\n').filter(Boolean).map(parseLine).filter(Boolean);
    this.cache.set(i, rows);
    if (this.cache.size > this.cacheLimit) this.cache.delete(this.cache.keys().next().value);
    return rows;
  }

  /** 所有小写 key 等于 key 的行 */
  _rows(key) {
    if (!this.ready || !key) return [];
    // 最后一个首 key < key 的块（同一个 key 可能跨块，所以从严格小于的块开始往后扫）
    let lo = 0;
    let hi = this.blocks.length - 1;
    let start = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.blocks[mid][0] < key) {
        start = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    const out = [];
    for (let b = start; b < this.blocks.length; b++) {
      for (const r of this._block(b)) {
        if (r.key === key) out.push(r);
        else if (r.key > key) return out;
      }
    }
    return out;
  }

  _pick(term) {
    const rows = this._rows(term.toLowerCase());
    if (!rows.length) return null;
    return rows.find((r) => r.word === term) || rows.find((r) => r.zhRaw) || rows[0];
  }

  /** 原形：先查词条自带的 0:lemma，再用规则还原 */
  _lemmaOf(row) {
    const ex = parseExchange(row.exchange);
    return ex['0'] || null;
  }

  _isInflectionOnly(row) {
    if (!row.zhRaw) return true;
    return row.zhRaw.length <= 40 && INFLECTION_ONLY_RE.test(row.zhRaw) && !!this._lemmaOf(row);
  }

  /** 规则还原：studies→study, running→run, stopped→stop, making→make … */
  static ruleCandidates(w) {
    const out = [];
    const add = (s) => s && s.length > 1 && s !== w && !out.includes(s) && out.push(s);
    const lower = w.toLowerCase();
    if (/'s$/.test(lower)) add(lower.slice(0, -2));
    if (/s'$/.test(lower)) add(lower.slice(0, -1));
    if (/ies$/.test(lower)) add(lower.slice(0, -3) + 'y');
    if (/es$/.test(lower)) add(lower.slice(0, -2));
    if (/s$/.test(lower) && !/ss$/.test(lower)) add(lower.slice(0, -1));
    if (/ied$/.test(lower)) add(lower.slice(0, -3) + 'y');
    if (/ed$/.test(lower)) {
      const stem = lower.slice(0, -2);
      add(stem);
      add(stem + 'e');
      if (/([b-df-hj-np-tv-z])\1$/.test(stem)) add(stem.slice(0, -1));
    }
    if (/ing$/.test(lower)) {
      const stem = lower.slice(0, -3);
      add(stem);
      add(stem + 'e');
      if (/([b-df-hj-np-tv-z])\1$/.test(stem)) add(stem.slice(0, -1));
      if (/y$/.test(stem)) add(stem.slice(0, -1) + 'ie');
    }
    if (/ier$|iest$/.test(lower)) add(lower.replace(/ier$|iest$/, 'y'));
    if (/er$|est$/.test(lower)) {
      const stem = lower.replace(/er$|est$/, '');
      add(stem);
      add(stem + 'e');
      if (/([b-df-hj-np-tv-z])\1$/.test(stem)) add(stem.slice(0, -1));
    }
    if (/ily$/.test(lower)) add(lower.slice(0, -3) + 'y');
    if (/ly$/.test(lower)) add(lower.slice(0, -2));
    if (/isation|ise[ds]?$|ising$/.test(lower)) add(lower.replace(/isation/, 'ization').replace(/ise([ds]?)$/, 'ize$1').replace(/ising$/, 'izing'));
    if (/our$/.test(lower)) add(lower.replace(/our$/, 'or'));
    if (/tre$/.test(lower)) add(lower.replace(/tre$/, 'ter'));
    return out;
  }

  _findRow(term) {
    let row = this._pick(term);
    if (row) return { row, via: null };
    const variants = [];
    if (term.includes('-')) variants.push(term.replace(/-/g, ' '), term.replace(/-/g, ''));
    if (term.includes(' ')) variants.push(term.replace(/ /g, '-'));
    for (const v of variants) {
      row = this._pick(v);
      if (row) return { row, via: null };
    }
    if (!term.includes(' ')) {
      for (const c of OfflineDict.ruleCandidates(term)) {
        row = this._pick(c);
        if (row && row.zhRaw) return { row, via: 'rule' };
      }
      return null;
    }
    // 短语：逐个词还原原形再试（took off → take off，taking into account → take into account）
    const words = term.split(' ');
    for (let i = 0; i < words.length; i++) {
      const r = this._pick(words[i]);
      let base = r && this._lemmaOf(r);
      if (!base && !r) base = OfflineDict.ruleCandidates(words[i]).find((c) => this._pick(c));
      if (!base) continue;
      const phrase = [...words.slice(0, i), base, ...words.slice(i + 1)].join(' ');
      row = this._pick(phrase);
      if (row) return { row, via: 'phrase' };
    }
    return null;
  }

  _toResult(row) {
    const exchange = parseExchange(row.exchange);
    const forms = Object.entries(exchange)
      .filter(([k, v]) => EXCHANGE_NAMES[k] && v)
      .map(([k, v]) => ({ type: EXCHANGE_NAMES[k], form: v }));
    const tags = (row.tag || '').split(/\s+/).filter((t) => TAG_NAMES[t]).map((t) => TAG_NAMES[t]);
    return {
      word: row.word,
      phonetic: row.phonetic ? `/${row.phonetic}/` : '',
      zh: formatChinese(row.zhRaw),
      en: formatEnglish(row.enRaw),
      tags,
      collins: row.collins,
      oxford: row.oxford,
      frq: row.frq,
      forms,
    };
  }

  /**
   * 查词。返回 { query, word, phonetic, zh, en, tags, forms, inflection? } 或 null。
   * inflection 表示查的是某个词形（如 ran → run 的过去式）。
   */
  lookup(raw) {
    const query = cleanTerm(raw);
    if (!query || !this.ready) return null;
    const found = this._findRow(query);
    if (!found) return null;
    let { row } = found;
    let inflection = null;
    const lemma = this._lemmaOf(row);
    if (lemma && lemma.toLowerCase() !== row.key) {
      const baseRow = this._pick(lemma);
      if (baseRow) {
        const ex = parseExchange(row.exchange);
        const types = (ex['1'] || '').split('').map((c) => EXCHANGE_NAMES[c]).filter(Boolean);
        if (this._isInflectionOnly(row)) {
          inflection = { form: query, base: baseRow.word, types };
          row = baseRow;
        } else {
          inflection = { form: row.word, base: baseRow.word, types, independent: true };
        }
      }
    } else if (found.via === 'rule' && row.key !== query.toLowerCase()) {
      inflection = { form: query, base: row.word, types: [] };
    }
    if (!row.zhRaw && !row.enRaw) return null;
    return { query, ...this._toResult(row), inflection };
  }

  _commonWords() {
    if (!this.common) {
      try {
        this.common = JSON.parse(fs.readFileSync(path.join(this.dir, 'common.json'), 'utf8'));
      } catch {
        this.common = [];
      }
    }
    return this.common;
  }

  /** 随机取 n 个常用词（选择题干扰项不够时用） */
  randomCommon(n, exclude = new Set()) {
    const out = [];
    const list = this._commonWords();
    if (!this.ready || !list.length) return out;
    let guard = 0;
    while (out.length < n && guard++ < n * 20) {
      const w = list[Math.floor(Math.random() * list.length)];
      if (exclude.has(w.toLowerCase())) continue;
      const r = this._pick(w);
      if (!r || !r.zhRaw || INFLECTION_ONLY_RE.test(r.zhRaw.slice(0, 40))) continue;
      exclude.add(w.toLowerCase());
      out.push(this._toResult(r));
    }
    return out;
  }
}

module.exports = { OfflineDict, parseExchange, TAG_NAMES };
