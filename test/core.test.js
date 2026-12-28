// 核心逻辑的单元测试：node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { cleanTerm, classifySelection, dayKey, nextRollover } = require('../src/main/util');
const { OfflineDict } = require('../src/main/dict');
const { Scheduler, masteryOf, isDue, State, formatInterval } = require('../src/main/srs');
const { SettingsStore, VocabStore } = require('../src/main/store');
const { VocabService, parseCsv } = require('../src/main/vocab-service');

const DICT_DIR = path.join(__dirname, '..', 'resources', 'dict');
const dict = new OfflineDict(DICT_DIR).open();

const created = [];
const stores = [];
function tmpDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-test-'));
  created.push(d);
  return d;
}
test.after(() => {
  for (const s of stores) s.close();
  for (const d of created) fs.rmSync(d, { recursive: true, force: true });
});

function makeService({ aiReady = false } = {}) {
  const dir = tmpDir();
  const settings = new SettingsStore(dir);
  const store = new VocabStore(dir);
  stores.push(store);
  const scheduler = new Scheduler();
  const ai = { isReady: () => aiReady };
  const service = new VocabService({ store, settings, dict, scheduler, ai });
  const queued = [];
  service.queue = { enqueue: (ids) => queued.push(...[].concat(ids)) };
  return { dir, settings, store, scheduler, service, queued };
}

test('cleanTerm 去掉标点、统一引号、合并 PDF 断词', () => {
  assert.equal(cleanTerm('  “Ubiquitous,”  '), 'Ubiquitous');
  assert.equal(cleanTerm('exam-\nple'), 'example');
  assert.equal(cleanTerm('don’t'), "don't");
  assert.equal(cleanTerm('e.g.'), 'e.g.');
  assert.equal(cleanTerm('(algorithm).'), 'algorithm');
});

test('classifySelection 区分查词和整句翻译', () => {
  assert.deepEqual(classifySelection('ubiquitous'), { kind: 'lookup', text: 'ubiquitous' });
  assert.equal(classifySelection('take into account').kind, 'lookup');
  assert.equal(classifySelection('This is a fairly long sentence that should be translated.').kind, 'translate');
  assert.equal(classifySelection('  ').kind, 'none');
  assert.equal(classifySelection('无处不在').kind, 'translate');
});

test('dayKey / nextRollover 以凌晨 4 点为界', () => {
  const lateNight = new Date(2026, 9, 12, 2, 30).getTime(); // 10 月 12 日 2:30
  assert.equal(dayKey(lateNight), '2026-10-11');
  assert.equal(dayKey(new Date(2026, 9, 12, 9, 0).getTime()), '2026-10-12');
  assert.equal(new Date(nextRollover(lateNight)).getHours(), 4);
  assert.equal(new Date(nextRollover(lateNight)).getDate(), 12);
  assert.equal(new Date(nextRollover(new Date(2026, 9, 12, 9).getTime())).getDate(), 13);
});

test('离线词典：原形、词形还原、短语、找不到', () => {
  assert.equal(dict.lookup('ubiquitous').word, 'ubiquitous');
  const ran = dict.lookup('ran');
  assert.equal(ran.word, 'run');
  assert.deepEqual(ran.inflection.types, ['过去式']);
  assert.equal(dict.lookup('studies').word, 'study');
  assert.equal(dict.lookup('took off').word, 'take off');
  assert.equal(dict.lookup('Algorithms').word, 'algorithm');
  assert.equal(dict.lookup('qwertyuiopzz'), null);
  assert.ok(dict.lookup('data').zh.includes('数据'));
  assert.ok(dict.lookup('ubiquitous').zh.startsWith('adj.'), 'a. 统一成 adj.');
});

test('FSRS：新卡片评分后的间隔和掌握程度', () => {
  const s = new Scheduler();
  const now = Date.now();
  const card = s.newCard(now);
  assert.equal(card.state, State.New);
  const p = s.preview(card, now);
  assert.ok(p[1].due < p[3].due && p[3].due <= p[4].due, '忘了 < 记得 <= 简单');
  const learned = s.review(card, 3, now);
  assert.equal(learned.reps, 1);
  assert.notEqual(learned.state, State.New);
  const entry = { srs: learned, mastered: false };
  assert.equal(masteryOf(entry), 'learning');
  assert.equal(masteryOf({ srs: { ...learned, state: State.Review, scheduled_days: 30 } }), 'mastered');
  assert.equal(masteryOf({ srs: card }), 'new');
  assert.equal(masteryOf({ srs: learned, mastered: true }), 'mastered');
  assert.equal(formatInterval(10 * 60000), '10分钟');
  assert.equal(formatInterval(3 * 86400000), '3天');
});

test('isDue：复习阶段按天算，学习阶段按分钟算', () => {
  const now = new Date(2026, 9, 12, 10, 0).getTime();
  const laterToday = new Date(2026, 9, 12, 22, 0).getTime();
  const tomorrowMorning = new Date(2026, 9, 13, 9, 0).getTime();
  assert.equal(isDue({ srs: { state: State.Review, due: laterToday } }, now), true, '今天晚上到期的算今天的任务');
  assert.equal(isDue({ srs: { state: State.Review, due: tomorrowMorning } }, now), false);
  assert.equal(isDue({ srs: { state: State.Learning, due: now + 5 * 60000 } }, now), false);
  assert.equal(isDue({ srs: { state: State.Learning, due: now - 1000 } }, now), true);
  assert.equal(isDue({ srs: { state: State.Review, due: now - 1000 }, mastered: true }, now), false);
});

test('添加生词：拆分、去重、词形还原、合并原句、中文笔记', () => {
  const { service, store, queued } = makeService({ aiReady: true });
  const r1 = service.addTerms('ubiquitous, running\nalgorithms；Ubiquitous');
  assert.deepEqual(r1.added.map((e) => e.word), ['ubiquitous', 'running', 'algorithm']);
  assert.equal(queued.length, 3, '新词进入 AI 队列');
  const r2 = service.addTerms(['ubiquitous'], { context: 'Phones are ubiquitous now.', source: 'BBC', url: 'https://bbc.com/x' });
  assert.equal(r2.added.length, 0);
  assert.equal(r2.existing[0].word, 'ubiquitous');
  const e = store.getByKey('ubiquitous');
  assert.equal(e.contexts.length, 1);
  assert.equal(e.contexts[0].source, 'BBC');
  service.addTerms(['ubiquitous'], { context: 'Phones are ubiquitous now.' });
  assert.equal(store.getByKey('ubiquitous').contexts.length, 1, '同一句原句不重复保存');
  const r3 = service.addTerms('serendipity 意外发现珍宝的运气');
  assert.equal(r3.added[0].word, 'serendipity');
  assert.equal(r3.added[0].note, '意外发现珍宝的运气');
  assert.ok(service.addTerms('ran').existing.length === 0, 'ran 还原为 run 后是新词');
  assert.equal(store.getByKey('run').word, 'run');
});

test('编辑：改成已存在的词会报错；手动改学科后 AI 不覆盖', () => {
  const { service, store } = makeService();
  const [a] = service.addTerms('ubiquitous').added;
  service.addTerms('algorithm');
  assert.throws(() => service.update(a.id, { word: 'algorithm' }), /已经在生词本里/);
  service.update(a.id, { subject: '计算机' });
  service.applyAI(store.get(a.id), { word: 'ubiquitous', phonetic: '/x/', pos: 'adj.', zh: 'adj. 无所不在的', en: 'adj. everywhere', examples: [{ en: 'E', zh: 'Z' }], collocations: [], synonyms: [], memoryTip: '', subject: '学术通用', contextMeaning: '', contextZh: '' });
  const e = store.get(a.id);
  assert.equal(e.subject, '计算机');
  assert.equal(e.zh, 'adj. 无所不在的');
  assert.equal(e.ai.status, 'done');
});

test('AI 结果把词形改成原形；原形已存在时保留', () => {
  const { service, store } = makeService();
  const [x] = service.addTerms('running').added;
  service.applyAI(store.get(x.id), { word: 'run', phonetic: '', pos: '', zh: 'v. 跑', en: '', examples: [], collocations: [], synonyms: [], memoryTip: '', subject: '日常生活', contextMeaning: '', contextZh: '' });
  assert.equal(store.get(x.id).word, 'run');
  assert.equal(store.getByKey('run').id, x.id);
});

test('删除与撤销', () => {
  const { service, store } = makeService();
  const [a] = service.addTerms('paradigm').added;
  const full = service.get(a.id);
  service.remove([a.id]);
  assert.equal(store.get(a.id), null);
  const restored = service.restore([full]);
  assert.equal(restored.length, 1);
  assert.equal(store.getByKey('paradigm').id, a.id);
});

test('复习：队列、评分、每日新词上限、学习记录', () => {
  const { service, settings, store } = makeService();
  settings.set({ review: { newPerDay: 2 } });
  service.addTerms('ubiquitous, algorithm, paradigm, hypothesis');
  let q = service.reviewQueue();
  assert.equal(q.fresh.length, 2, '每天最多 2 个新词');
  assert.equal(q.newTotal, 4);
  const id = q.fresh[0].id;
  const after = service.review(id, 3, 'card');
  assert.equal(after.mastery, 'learning');
  assert.equal(store.get(id).log.length, 1);
  q = service.reviewQueue();
  assert.equal(q.fresh.length, 1, '今天还能学 1 个新词');
  const s = service.stats();
  assert.equal(s.today.r, 1);
  assert.equal(s.today.c, 1);
  assert.equal(s.today.n, 1);
  assert.equal(s.streak, 1);
  assert.equal(s.total, 4);
  service.setMastered([id], true);
  assert.equal(service.get(id).mastery, 'mastered');
  assert.equal(service.reviewQueue().due.find((e) => e.id === id), undefined, '已掌握的词不再出现在复习里');
});

test('按学科/分组复习', () => {
  const { service } = makeService();
  const [a, b] = service.addTerms('algorithm, mitochondria').added;
  service.update(a.id, { subject: '计算机', tags: ['期中'] });
  service.update(b.id, { subject: '生物/生命科学' });
  assert.deepEqual(service.reviewQueue({ subject: '计算机' }).fresh.map((e) => e.word), ['algorithm']);
  assert.deepEqual(service.reviewQueue({ tag: '期中' }).fresh.map((e) => e.word), ['algorithm']);
});

test('选择题干扰项：生词不够时用词典里的常用词补', () => {
  const { service } = makeService();
  const [a] = service.addTerms('ubiquitous').added;
  const ds = service.distractors(a.id, 3);
  assert.equal(ds.length, 3);
  assert.ok(ds.every((d) => d.zh && d.word));
});

test('导出 / 导入：JSON 往返保留复习记录，CSV 带表头', () => {
  const { service } = makeService();
  const [a] = service.addTerms('ubiquitous, algorithm').added;
  service.review(a.id, 3, 'card');
  const json = service.exportData('json');
  const csv = service.exportData('csv');
  const anki = service.exportData('anki');
  assert.ok(csv.content.startsWith('﻿单词,音标'));
  assert.ok(anki.content.startsWith('#separator:tab'));
  const other = makeService().service;
  const r = other.importData(json.content, json.filename);
  assert.equal(r.added, 2);
  const back = other.list().find((e) => e.word === 'ubiquitous');
  assert.equal(back.srs.reps, 1, '复习进度一起导入');
  assert.equal(other.importData(json.content, json.filename).skipped, 2, '重复导入会跳过');
  const fromCsv = makeService().service.importData(csv.content, 'x.csv');
  assert.equal(fromCsv.added, 2);
  const fromTxt = makeService().service.importData('paradigm\nhypothesis\n\n', 'words.txt');
  assert.equal(fromTxt.added, 2);
});

test('parseCsv 处理引号和换行', () => {
  const rows = parseCsv('a,"b,c","d ""e"""\r\n"x\ny",z\n');
  assert.deepEqual(rows, [['a', 'b,c', 'd "e"'], ['x\ny', 'z']]);
});

test('数据文件损坏时从备份恢复', () => {
  const dir = tmpDir();
  const s1 = new VocabStore(dir);
  stores.push(s1);
  s1.insert({ id: '1', key: 'test', word: 'test', srs: {} });
  s1.flush();
  s1.backup();
  fs.writeFileSync(path.join(dir, 'vocab.json'), '{ broken');
  const s2 = new VocabStore(dir);
  stores.push(s2);
  assert.equal(s2.list().length, 1);
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('vocab.json.broken-')), '损坏的文件被保留');
});
