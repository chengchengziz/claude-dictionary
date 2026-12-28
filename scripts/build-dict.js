#!/usr/bin/env node
/**
 * 把 ECDICT 的 ecdict.csv + lemma.en.txt 转成程序运行时用的离线词典：
 *   resources/dict/ecdict.dat       按 key 排序的 TSV（每行一个词条）
 *   resources/dict/ecdict.idx.json  分块索引（每块第一个 key + 字节偏移），运行时二分查找，不必整本载入内存
 *
 * 用法：node scripts/build-dict.js [ecdict 数据目录，默认 .cache/ecdict]
 * 数据来源：https://github.com/skywind3000/ECDICT （MIT License）
 */
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const ROOT = path.join(__dirname, '..');
const SRC_DIR = path.resolve(process.argv[2] || path.join(ROOT, '.cache', 'ecdict'));
const OUT_DIR = path.join(ROOT, 'resources', 'dict');
const BLOCK_SIZE = 64;

// 字段顺序（运行时 src/main/dict.js 按同样的顺序解析）
// key, word, phonetic, translation, definition, collins, oxford, tag, frq, exchange
const MAX_DEF_LINES = 4;
const MAX_DEF_CHARS = 420;
const MAX_TRANS_CHARS = 900;

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let i = 0;
  let quoted = false;
  while (i < line.length) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      cur += ch; i++; continue;
    }
    if (ch === '"') { quoted = true; i++; continue; }
    if (ch === ',') { out.push(cur); cur = ''; i++; continue; }
    cur += ch; i++;
  }
  out.push(cur);
  return { fields: out, open: quoted };
}

function normPhonetic(p) {
  if (!p) return '';
  return p
    .replace(/ә/g, 'ə') // ECDICT 里常把 ə 写成西里尔字母 ә
    .replace(/'/g, 'ˈ')
    .replace(/,/g, 'ˌ')
    .replace(/:/g, 'ː')
    .trim();
}

function clean(s) {
  return (s || '').replace(/\t/g, ' ').replace(/\r?\n/g, '\\n').trim();
}

function trimDefinition(def) {
  if (!def) return '';
  const lines = def.split('\\n').map((l) => l.trim()).filter(Boolean).slice(0, MAX_DEF_LINES);
  let s = lines.join('\\n');
  if (s.length > MAX_DEF_CHARS) s = s.slice(0, MAX_DEF_CHARS).replace(/\\n?[^\\]*$/, '') || s.slice(0, MAX_DEF_CHARS);
  return s;
}

async function main() {
  const csvPath = path.join(SRC_DIR, 'ecdict.csv');
  const lemmaPath = path.join(SRC_DIR, 'lemma.en.txt');
  if (!fs.existsSync(csvPath)) {
    console.error(`找不到 ${csvPath}\n请先下载：https://raw.githubusercontent.com/skywind3000/ECDICT/master/ecdict.csv`);
    process.exit(1);
  }

  /** key -> array of rows */
  const rows = [];
  const keys = new Set();
  /** inflected form -> base（来自 exchange 字段） */
  const formToBase = new Map();

  const rl = readline.createInterface({ input: fs.createReadStream(csvPath, 'utf8'), crlfDelay: Infinity });
  let header = null;
  let pending = '';
  let total = 0;
  let kept = 0;
  for await (const rawLine of rl) {
    const line = pending ? pending + '\n' + rawLine : rawLine;
    const { fields, open } = parseCsvLine(line);
    if (open) { pending = line; continue; }
    pending = '';
    if (!header) { header = fields; continue; }
    total++;
    const [word, phonetic, definition, translation, , collins, oxford, tag, bnc, frq, exchange] = fields;
    const w = (word || '').trim();
    if (!w || w.length > 64) continue;
    const trans = clean(translation);
    const def = trimDefinition(clean(definition));
    if (!trans && !def) continue;
    const key = w.toLowerCase();
    const frqNum = Number(frq) || Number(bnc) || 0;
    rows.push([
      key,
      w,
      normPhonetic(clean(phonetic)),
      trans.length > MAX_TRANS_CHARS ? trans.slice(0, MAX_TRANS_CHARS) + '…' : trans,
      def,
      clean(collins),
      clean(oxford),
      clean(tag),
      frqNum ? String(frqNum) : '',
      clean(exchange),
    ]);
    keys.add(key);
    kept++;

    // 记录词形变化：p 过去式 d 过去分词 i 现在分词 3 三单 r 比较级 t 最高级 s 复数
    if (exchange) {
      for (const part of exchange.split('/')) {
        const m = /^([pdi3rts]):(.+)$/.exec(part.trim());
        if (!m) continue;
        for (const f of m[2].split(',')) {
          const form = f.trim().toLowerCase();
          if (form && form !== key && !formToBase.has(form)) formToBase.set(form, w);
        }
      }
    }
  }

  // lemma.en.txt：  base/freq -> form1,form2,...
  let lemmaAdded = 0;
  if (fs.existsSync(lemmaPath)) {
    const text = fs.readFileSync(lemmaPath, 'utf8');
    for (const line of text.split(/\r?\n/)) {
      if (!line || line.startsWith(';')) continue;
      const m = /^([^/]+)\/\d+\s*->\s*(.+)$/.exec(line.trim());
      if (!m) continue;
      const base = m[1].trim();
      if (!keys.has(base.toLowerCase())) continue;
      for (const f of m[2].split(',')) {
        const form = f.trim().toLowerCase();
        if (!form || form.length < 2 || /['\s]/.test(form) || form === base.toLowerCase()) continue;
        if (!formToBase.has(form)) formToBase.set(form, base);
      }
    }
  }

  // 没有独立词条的词形，补一条只含 "0:原形" 的占位行，查词时跳转到原形
  for (const [form, base] of formToBase) {
    if (keys.has(form)) continue;
    rows.push([form, form, '', '', '', '', '', '', '', `0:${base}`]);
    keys.add(form);
    lemmaAdded++;
  }

  rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const datPath = path.join(OUT_DIR, 'ecdict.dat');
  const fd = fs.openSync(datPath, 'w');
  const blocks = [];
  let offset = 0;
  let chunk = [];
  let chunkBytes = 0;
  const flush = () => {
    if (!chunk.length) return;
    const buf = Buffer.from(chunk.join(''), 'utf8');
    fs.writeSync(fd, buf);
    chunk = [];
    chunkBytes = 0;
  };
  rows.forEach((r, i) => {
    const line = r.join('\t') + '\n';
    if (i % BLOCK_SIZE === 0) blocks.push([r[0], offset]);
    const len = Buffer.byteLength(line, 'utf8');
    offset += len;
    chunk.push(line);
    chunkBytes += len;
    if (chunkBytes > 1 << 20) flush();
  });
  flush();
  fs.closeSync(fd);

  const idx = { version: 1, source: 'ECDICT', blockSize: BLOCK_SIZE, count: rows.length, size: offset, blocks };
  fs.writeFileSync(path.join(OUT_DIR, 'ecdict.idx.json'), JSON.stringify(idx));

  // 常用词表（柯林斯 2 星以上或四六级/高考/考研词汇），选择题的干扰项从这里随机挑
  const common = rows
    .filter((r) => /^[a-z]{3,}$/.test(r[0]) && r[3] && (Number(r[5]) >= 2 || /\b(cet4|cet6|gk|ky)\b/.test(r[7])))
    .map((r) => r[1]);
  fs.writeFileSync(path.join(OUT_DIR, 'common.json'), JSON.stringify(common));
  console.log(`常用词 ${common.length} 个`);
  const lic = path.join(SRC_DIR, 'LICENSE');
  if (fs.existsSync(lic)) fs.copyFileSync(lic, path.join(OUT_DIR, 'LICENSE-ECDICT.txt'));

  console.log(`读取 ${total} 行，保留 ${kept} 个词条，补充词形 ${lemmaAdded} 个，共 ${rows.length} 行`);
  console.log(`输出 ${datPath}（${(offset / 1024 / 1024).toFixed(1)} MB，${blocks.length} 块）`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
