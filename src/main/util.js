const fs = require('fs');
const path = require('path');
const { DAY_ROLLOVER_HOUR } = require('./constants');

/** 统一引号、连字符、空白，去掉首尾标点。保留内部的 ' - . 和空格（短语、缩写）。 */
function cleanTerm(raw) {
  let s = String(raw == null ? '' : raw).normalize('NFKC');
  s = s.replace(/[‘’ʼ′]/g, "'").replace(/[‐-―−]/g, '-');
  s = s.replace(/­/g, ''); // 软连字符（PDF 换行断词常见）
  s = s.replace(/-\s*\n\s*/g, ''); // PDF 里跨行断开的单词：exam-\nple → example
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/^[^A-Za-z0-9À-ɏ一-鿿]+/, '');
  const t = s.replace(/[^A-Za-z0-9À-ɏ一-鿿]+$/, '');
  // 结尾标点全部去掉，但 e.g. / i.e. / U.S. 这类缩写保留最后的点
  return /^(?:[A-Za-z]\.)+[A-Za-z]$/.test(t) && /\.\W*$/.test(s) ? `${t}.` : t;
}

const LATIN_RE = /[A-Za-z]/;
const CJK_RE = /[㐀-鿿]/;

/** 像一个可查的英文单词/短语（最多 6 个词） */
function isLookupTerm(s) {
  if (!s || s.length > 64) return false;
  if (!/^[A-Za-z][A-Za-z0-9'\-. ]*$/.test(s)) return false;
  return s.split(' ').length <= 6;
}

function hasLatin(s) {
  return LATIN_RE.test(s || '');
}

function hasCJK(s) {
  return CJK_RE.test(s || '');
}

/** 选中文本的分类：lookup 查词 / translate 整句翻译 / none */
function classifySelection(raw) {
  const text = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!text) return { kind: 'none', text: '' };
  const term = cleanTerm(text);
  if (isLookupTerm(term)) return { kind: 'lookup', text: term };
  if (hasLatin(text) || hasCJK(text)) return { kind: 'translate', text: text.slice(0, 3000) };
  return { kind: 'none', text };
}

/** 本地日期 key（凌晨 4 点分界） */
function dayKey(ts = Date.now()) {
  const d = new Date(ts - DAY_ROLLOVER_HOUR * 3600 * 1000);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

/** 下一次分界时刻（今天的复习截止点） */
function nextRollover(ts = Date.now()) {
  const d = new Date(ts);
  const r = new Date(d.getFullYear(), d.getMonth(), d.getDate(), DAY_ROLLOVER_HOUR, 0, 0, 0);
  if (r.getTime() <= ts) r.setDate(r.getDate() + 1);
  return r.getTime();
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** 原子写入：先写临时文件再改名，避免写到一半断电损坏数据 */
function writeFileAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content);
  let lastErr;
  for (let i = 0; i < 5; i++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (err) {
      // Windows 上文件可能被杀毒软件短暂占用
      lastErr = err;
      const until = Date.now() + 40 * (i + 1);
      while (Date.now() < until) { /* busy wait，次数很少 */ }
    }
  }
  try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  throw lastErr;
}

function readJSON(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') console.error(`读取 ${file} 失败：`, err.message);
    return fallback;
  }
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

module.exports = {
  cleanTerm,
  isLookupTerm,
  hasLatin,
  hasCJK,
  classifySelection,
  dayKey,
  nextRollover,
  sleep,
  writeFileAtomic,
  readJSON,
  escapeRegExp,
};
