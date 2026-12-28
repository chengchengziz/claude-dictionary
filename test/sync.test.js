// 手机版同步：合并规则、桌面端合并、接口鉴权
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { mergeWord, mergeAll, sameWord } = require('../src/main/sync-merge');
const { OfflineDict } = require('../src/main/dict');
const { Scheduler } = require('../src/main/srs');
const { SettingsStore, VocabStore } = require('../src/main/store');
const { VocabService } = require('../src/main/vocab-service');
const { LocalServer } = require('../src/main/server');

const dict = new OfflineDict(path.join(__dirname, '..', 'resources', 'dict')).open();
const dirs = [];
const stores = [];
test.after(() => {
  for (const s of stores) s.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function makeService({ aiReady = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-sync-'));
  dirs.push(dir);
  const settings = new SettingsStore(dir);
  const store = new VocabStore(dir);
  stores.push(store);
  const queued = [];
  const service = new VocabService({ store, settings, dict, scheduler: new Scheduler(), ai: { isReady: () => aiReady } });
  service.queue = { enqueue: (ids) => queued.push(...[].concat(ids)) };
  return { service, store, settings, queued };
}

const card = (over = {}) => ({ due: 1, stability: 0, difficulty: 0, elapsed_days: 0, scheduled_days: 0, learning_steps: 0, reps: 0, lapses: 0, state: 0, last_review: null, ...over });
const word = (over = {}) => ({ id: 'w1', word: 'paradigm', key: 'paradigm', zh: '范式', en: 'model', examples: [], contexts: [], srs: card(), log: [], createdAt: 100, updatedAt: 100, ...over });

test('mergeWord：内容取较新的，复习进度取较晚复习的，记录合并', () => {
  const desktop = word({ zh: '范式（电脑改过）', updatedAt: 300, srs: card({ reps: 1, last_review: 1000, state: 1 }), log: [{ t: 1000, r: 3 }] });
  const phone = word({ zh: '范式', updatedAt: 200, srs: card({ reps: 2, last_review: 2000, state: 2 }), log: [{ t: 1000, r: 3 }, { t: 2000, r: 4 }] });
  const m = mergeWord(desktop, phone);
  assert.equal(m.zh, '范式（电脑改过）', '电脑上后改的释义保留');
  assert.equal(m.srs.reps, 2, '手机上后复习的进度保留');
  assert.deepEqual(m.log.map((x) => x.t), [1000, 2000], '复习记录合并去重');
  assert.equal(m.updatedAt, 300);
  assert.ok(sameWord(m, mergeWord(phone, desktop)), '合并与顺序无关');
});

test('mergeAll：删除、删除后又修改、同一个词两边分别添加', () => {
  const a = word({ id: 'a', updatedAt: 100 });
  const r1 = mergeAll([a], {}, [], { a: { at: 200, key: 'paradigm' } });
  assert.equal(r1.words.length, 0, '对方删除了（删除时间更晚）');
  const r2 = mergeAll([word({ id: 'a', updatedAt: 300 })], {}, [], { a: { at: 200 } });
  assert.equal(r2.words.length, 1, '删除后又改过，保留');
  assert.equal(r2.tombstones.a, undefined);
  const older = word({ id: 'old', createdAt: 50, updatedAt: 60, contexts: [{ text: 'A new paradigm.' }] });
  const newer = word({ id: 'new', createdAt: 70, updatedAt: 80, contexts: [{ text: 'Paradigm shift.' }], srs: card({ reps: 1, last_review: 90 }) });
  const r3 = mergeAll([older], {}, [newer], {});
  assert.equal(r3.words.length, 1);
  assert.equal(r3.words[0].id, 'old', '保留先添加的 id');
  assert.equal(r3.words[0].srs.reps, 1, '复习进度合进来');
  assert.equal(r3.words[0].contexts.length, 2, '原句合并');
  assert.ok(r3.tombstones.new, '重复的那条记删除');
});

test('syncPull / syncPush：手机新加的词、手机复习、手机删除', () => {
  const { service, store, queued } = makeService({ aiReady: true });
  const [ubi] = service.addTerms('ubiquitous, algorithm').added;
  const pulled = service.syncPull();
  assert.equal(pulled.words.length, 2);
  assert.equal(pulled.settings.newPerDay, 20);

  // 手机上：复习了 ubiquitous、新加了 serendipity（没有 AI 释义）、删除了 algorithm
  const now = Date.now();
  const phoneWords = pulled.words
    .filter((w) => w.word !== 'algorithm')
    .map((w) => (w.id === ubi.id ? { ...w, srs: { ...w.srs, reps: 1, state: 1, last_review: now }, log: [{ t: now, r: 3, m: 'card' }] } : w));
  phoneWords.push({ id: 'phone-1', word: 'serendipity', key: 'serendipity', zh: '', srs: card({ due: now }), ai: { status: 'pending' }, log: [], createdAt: now, updatedAt: now, origin: 'phone' });
  const algo = store.getByKey('algorithm');
  const res = service.syncPush({ words: phoneWords, tombstones: { [algo.id]: { at: now + 1, key: 'algorithm' } } });
  assert.deepEqual({ added: res.added, updated: res.updated, removed: res.removed }, { added: 1, updated: 1, removed: 1 });
  assert.equal(store.get(ubi.id).srs.reps, 1, '手机上的复习进度进来了');
  assert.equal(store.getByKey('algorithm'), null, '手机上删的词电脑上也删了');
  assert.equal(store.getByKey('serendipity').origin, 'phone');
  assert.deepEqual(queued.slice(-1), ['phone-1'], '手机上没释义的词交给电脑 AI 补全');
  const s = service.stats();
  assert.equal(s.today.r, 1, '手机复习计入今天的统计');
  assert.ok(service.syncPull().tombstones[algo.id], '删除记录会告诉手机');

  // 再推一次同样的数据：没有变化
  const again = service.syncPush({ words: service.syncPull().words, tombstones: {} });
  assert.deepEqual({ added: again.added, updated: again.updated, removed: again.removed }, { added: 0, updated: 0, removed: 0 });
});

test('syncPush 丢掉格式不对的数据', () => {
  const { service, store } = makeService();
  const res = service.syncPush({ words: [{ id: '../bad', word: 'x' }, { id: 'ok-1', word: '' }, null, { id: 'ok-2', word: 'valid' }], tombstones: { 'bad id': { at: 1 } } });
  assert.equal(res.added, 1);
  assert.equal(store.list()[0].word, 'valid');
  assert.throws(() => service.syncPush({ words: 'nope' }), /格式/);
});

test('同步接口必须带正确的配对码', async (t) => {
  const { service, store } = makeService();
  service.addTerms('paradigm');
  const synced = [];
  const server = new LocalServer({ service, ai: { isReady: () => false }, token: 'tok-1234567890abcdef1234567890abcdef', version: 't', getSyncKey: () => 'ABCDE23456', onSynced: (r) => synced.push(r) });
  const port = await server.start();
  t.after(() => server.stop());
  const EXT = 'chrome-extension://oeffdeglnjanclbblnklphjjiakaaekl';
  const post = (p, body) => fetch(`http://127.0.0.1:${port}${p}`, { method: 'POST', headers: { Origin: EXT, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const bad = await post('/api/sync/pull', { key: 'WRONGKEY00' });
  assert.equal(bad.status, 403);
  assert.equal((await bad.json()).error, '配对码不对');
  const ok = await (await post('/api/sync/pull', { key: 'ABCDE23456' })).json();
  assert.equal(ok.words.length, 1);
  const pushed = await (await post('/api/sync/push', { key: 'ABCDE23456', words: ok.words, tombstones: {} })).json();
  assert.equal(pushed.total, 1);
  assert.equal(synced.length, 1, '同步完成会通知');
  const big = { key: 'ABCDE23456', words: Array.from({ length: 300 }, (_, i) => ({ id: `p${i}`, word: `word${i}`, zh: 'x'.repeat(200), createdAt: 1, updatedAt: 1 })), tombstones: {} };
  const bigRes = await post('/api/sync/push', big);
  assert.equal(bigRes.status, 200, '几百个词的同步数据也能收（超过普通接口的 64KB 限制）');
  assert.equal(store.list().length, 301);
});
