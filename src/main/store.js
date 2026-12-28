/**
 * 数据持久化：
 *   vocab.json     生词 + 每日学习记录
 *   settings.json  设置
 * 都放在 %APPDATA%\ClaudeDictionary\ 下，每天自动备份一份 vocab.json 到 backups\（保留 30 天）。
 */
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { writeFileAtomic, readJSON, dayKey } = require('./util');
const { DEFAULT_SETTINGS } = require('./constants');

const BACKUP_KEEP = 30;

function isPlainObject(v) {
  return v && typeof v === 'object' && !Array.isArray(v);
}

function deepMerge(base, over) {
  if (!isPlainObject(base) || !isPlainObject(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = deepMerge(base[k], v);
  return out;
}

class SettingsStore extends EventEmitter {
  constructor(dir) {
    super();
    this.file = path.join(dir, 'settings.json');
    this.data = deepMerge(DEFAULT_SETTINGS, readJSON(this.file, {}));
    if (!Array.isArray(this.data.subjects) || !this.data.subjects.length) this.data.subjects = [...DEFAULT_SETTINGS.subjects];
  }

  get() {
    return this.data;
  }

  /** patch 是部分设置，深合并；数组整体替换 */
  set(patch) {
    const prev = this.data;
    this.data = deepMerge(this.data, patch || {});
    this.flush();
    this.emit('changed', this.data, prev);
    return this.data;
  }

  flush() {
    writeFileAtomic(this.file, JSON.stringify(this.data, null, 2));
  }
}

class VocabStore extends EventEmitter {
  constructor(dir) {
    super();
    this.dir = dir;
    this.file = path.join(dir, 'vocab.json');
    this.words = [];
    this.byId = new Map();
    this.byKey = new Map();
    this.activity = {};
    // 删除记录（墓碑），同步时告诉手机版哪些词删掉了：{id: {at, key}}
    this.tombstones = {};
    // 用语块写的小故事（只存在电脑上，最近 20 篇）
    this.stories = [];
    // 每次数据变化加一，扩展用它判断网页标注的词表要不要重新取
    this.version = 0;
    this._timer = null;
    this.load();
  }

  load() {
    let data = readJSON(this.file, null);
    if (data === null && fs.existsSync(this.file)) {
      // 文件存在但解析失败：保留损坏的文件，尝试最近的备份
      const broken = `${this.file}.broken-${Date.now()}`;
      fs.copyFileSync(this.file, broken);
      console.error(`vocab.json 损坏，已另存为 ${broken}，尝试从备份恢复`);
      data = this._latestBackup();
    }
    data = data || { version: 1, words: [], activity: {} };
    this.words = Array.isArray(data.words) ? data.words : [];
    this.activity = isPlainObject(data.activity) ? data.activity : {};
    this.tombstones = isPlainObject(data.tombstones) ? data.tombstones : {};
    this.stories = Array.isArray(data.stories) ? data.stories : [];
    // 墓碑保留 180 天就够了（手机版至少半年会同步一次）
    const cutoff = Date.now() - 180 * 86400000;
    for (const [id, t] of Object.entries(this.tombstones)) if (!t || (t.at || 0) < cutoff) delete this.tombstones[id];
    this.reindex();
  }

  _latestBackup() {
    const dir = path.join(this.dir, 'backups');
    try {
      const files = fs.readdirSync(dir).filter((f) => /^vocab-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().reverse();
      for (const f of files) {
        const d = readJSON(path.join(dir, f), null);
        if (d && Array.isArray(d.words)) return d;
      }
    } catch { /* 没有备份 */ }
    return null;
  }

  reindex() {
    this.byId = new Map(this.words.map((w) => [w.id, w]));
    this.byKey = new Map(this.words.map((w) => [w.key, w]));
  }

  list() {
    return this.words;
  }

  get(id) {
    return this.byId.get(id) || null;
  }

  getByKey(key) {
    return this.byKey.get(String(key || '').toLowerCase()) || null;
  }

  insert(entry) {
    this.words.push(entry);
    this.byId.set(entry.id, entry);
    this.byKey.set(entry.key, entry);
    delete this.tombstones[entry.id]; // 撤销删除
    this._changed('upsert', [entry]);
    return entry;
  }

  /** patch 可以是对象，也可以是 (entry) => void 的修改函数 */
  update(id, patch, { touch = true } = {}) {
    const entry = this.byId.get(id);
    if (!entry) return null;
    const oldKey = entry.key;
    if (typeof patch === 'function') patch(entry);
    else Object.assign(entry, patch);
    if (touch) entry.updatedAt = Date.now();
    if (entry.key !== oldKey) {
      if (this.byKey.get(oldKey) === entry) this.byKey.delete(oldKey);
      this.byKey.set(entry.key, entry);
    }
    this._changed('upsert', [entry]);
    return entry;
  }

  remove(ids) {
    const set = new Set(ids);
    const removed = this.words.filter((w) => set.has(w.id));
    if (!removed.length) return [];
    this.words = this.words.filter((w) => !set.has(w.id));
    const now = Date.now();
    for (const w of removed) {
      this.byId.delete(w.id);
      if (this.byKey.get(w.key) === w) this.byKey.delete(w.key);
      this.tombstones[w.id] = { at: now, key: w.key };
    }
    this._changed('remove', removed);
    return removed;
  }

  /** 当天学习记录：r 复习次数、c 答对次数、n 新学单词、a 新增单词、nc 新学语块、ac 新增语块 */
  bumpActivity(field, by = 1, ts = Date.now()) {
    const k = dayKey(ts);
    const day = this.activity[k] || (this.activity[k] = { r: 0, c: 0, n: 0, a: 0 });
    day[field] = (day[field] || 0) + by;
    this.save();
  }

  _changed(type, entries) {
    this.version++;
    this.save();
    this.emit('changed', { type, entries });
  }

  save(delay = 400) {
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.flush(), delay);
  }

  flush() {
    clearTimeout(this._timer);
    this._timer = null;
    const data = { version: 1, savedAt: Date.now(), words: this.words, activity: this.activity, tombstones: this.tombstones, stories: this.stories };
    writeFileAtomic(this.file, JSON.stringify(data));
  }

  /** 取消还没执行的延迟保存（测试清理用；正常退出请用 flush） */
  close() {
    clearTimeout(this._timer);
    this._timer = null;
  }

  /** 每天第一次启动时备份 */
  backup() {
    if (!fs.existsSync(this.file)) return;
    const dir = path.join(this.dir, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, `vocab-${dayKey()}.json`);
    if (!fs.existsSync(target)) fs.copyFileSync(this.file, target);
    const files = fs.readdirSync(dir).filter((f) => /^vocab-.*\.json$/.test(f)).sort();
    for (const f of files.slice(0, Math.max(0, files.length - BACKUP_KEEP))) {
      try { fs.unlinkSync(path.join(dir, f)); } catch { /* ignore */ }
    }
  }
}

module.exports = { SettingsStore, VocabStore, deepMerge };
