/**
 * 电脑和手机版之间同步生词时的合并规则（手机版页面里有一份相同逻辑的拷贝，改这里要同步改那边）：
 *   - 内容（释义、例句、学科、分组、笔记、已掌握标记……）：updatedAt 新的一方为准
 *   - 复习进度 srs：last_review 更晚的一方为准（复习只会往前走）；一样时取复习次数多的
 *   - 复习记录 log、原句 contexts：两边合并去重
 *   - 删除：墓碑时间晚于对方最后修改时间才生效
 *   - 同一个单词在两边分别添加（id 不同、key 相同）：合并成一条，保留较早创建的 id
 */

const MAX_LOG = 60;
const MAX_CONTEXTS = 10;

function lastReview(w) {
  return (w && w.srs && w.srs.last_review) || 0;
}

function mergeLog(a, b) {
  const seen = new Set();
  const all = [...((a && a.log) || []), ...((b && b.log) || [])].filter((x) => {
    if (!x || typeof x.t !== 'number') return false;
    const k = `${x.t}:${x.r}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  all.sort((x, y) => x.t - y.t);
  return all.slice(-MAX_LOG);
}

function mergeContexts(newer, older) {
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const seen = new Set();
  const out = [];
  for (const c of [...((newer && newer.contexts) || []), ...((older && older.contexts) || [])]) {
    if (!c || !c.text) continue;
    const k = norm(c.text);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(c);
  }
  return out.slice(0, MAX_CONTEXTS);
}

/** 合并同一个词的两个版本（任一可以为空） */
function mergeWord(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  const newer = (b.updatedAt || 0) > (a.updatedAt || 0) ? b : a;
  const older = newer === a ? b : a;
  const out = { ...older, ...newer };
  const la = lastReview(a);
  const lb = lastReview(b);
  if (lb > la) out.srs = b.srs;
  else if (la > lb) out.srs = a.srs;
  else out.srs = ((b.srs && b.srs.reps) || 0) > ((a.srs && a.srs.reps) || 0) ? b.srs : a.srs || b.srs;
  out.log = mergeLog(a, b);
  out.contexts = mergeContexts(newer, older);
  out.createdAt = Math.min(a.createdAt || Infinity, b.createdAt || Infinity);
  if (!Number.isFinite(out.createdAt)) out.createdAt = Date.now();
  out.updatedAt = Math.max(a.updatedAt || 0, b.updatedAt || 0);
  // 保留较早创建的那条的 id（同一个词两边分别添加时）
  out.id = (a.createdAt || Infinity) <= (b.createdAt || Infinity) ? a.id : b.id;
  return out;
}

/** 键排序后的序列化（字段顺序不同不算变化） */
function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v)
      .sort()
      .filter((k) => v[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stable(v[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v === undefined ? null : v);
}

/** 比较两份词条内容是否一样（决定要不要写回） */
function sameWord(a, b) {
  return stable(a) === stable(b);
}

/**
 * 合并两边的全部数据。
 * @param {object[]} localWords   本地全部词条
 * @param {object}   localTomb    本地墓碑 {id: {at, key}}
 * @param {object[]} remoteWords  对方全部词条
 * @param {object}   remoteTomb   对方墓碑
 * @returns {{ words: object[], tombstones: object }} 合并后的结果（两边都应变成这样）
 */
function mergeAll(localWords, localTomb, remoteWords, remoteTomb) {
  const tomb = { ...(remoteTomb || {}) };
  for (const [id, t] of Object.entries(localTomb || {})) {
    if (!tomb[id] || (t && t.at) > (tomb[id].at || 0)) tomb[id] = t;
  }
  const byId = new Map();
  for (const w of [...(localWords || []), ...(remoteWords || [])]) {
    if (!w || !w.id) continue;
    byId.set(w.id, mergeWord(byId.get(w.id), w));
  }
  // 墓碑：删除时间晚于最后修改才算删掉
  for (const [id, w] of byId) {
    const t = tomb[id];
    if (t && (t.at || 0) >= (w.updatedAt || 0)) byId.delete(id);
    else if (t) delete tomb[id]; // 删除后又改过（比如撤销删除），以词条为准
  }
  // 同一个 key 有多条：合并成一条，另一条记墓碑
  const byKey = new Map();
  for (const w of byId.values()) {
    const k = String(w.key || w.word || '').toLowerCase();
    const prev = byKey.get(k);
    if (!prev) {
      byKey.set(k, w);
      continue;
    }
    const merged = mergeWord(prev, w);
    const dropped = merged.id === prev.id ? w : prev;
    byKey.set(k, merged);
    tomb[dropped.id] = { at: Math.max(merged.updatedAt || 0, Date.now()), key: k };
  }
  return { words: [...byKey.values()], tombstones: tomb };
}

module.exports = { mergeWord, mergeAll, sameWord, mergeLog, stable };
