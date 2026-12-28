// 语块：匹配、添加、AI 写回、复习排程、网页遇见、故事、同步
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const C = require('../src/shared/chunk-match');
const { OfflineDict } = require('../src/main/dict');
const { Scheduler, State } = require('../src/main/srs');
const { SettingsStore, VocabStore } = require('../src/main/store');
const { VocabService } = require('../src/main/vocab-service');
const { AIClient, normalizeEntry, normalizeChunk, parseStory } = require('../src/main/ai');
const { dayKey } = require('../src/main/util');
const mock = require('./mock-openai');

const dict = new OfflineDict(path.join(__dirname, '..', 'resources', 'dict')).open();
const dirs = [];
const stores = [];
test.after(() => {
  for (const s of stores) s.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function makeService({ aiReady = false, ai = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-chunk-'));
  dirs.push(dir);
  const settings = new SettingsStore(dir);
  const store = new VocabStore(dir);
  stores.push(store);
  const queued = [];
  const service = new VocabService({ store, settings, dict, scheduler: new Scheduler(), ai: { isReady: () => aiReady, ...ai } });
  service.queue = { enqueue: (ids) => queued.push(...[].concat(ids)) };
  return { service, store, settings, queued };
}

const spans = (text, item) => C.find(text, item).map((s) => text.slice(s.start, s.end));

test('共用的语块匹配模块已同步到扩展和手机版（改了 src/shared/chunk-match.js 要运行 npm run sync:shared）', () => {
  const { expected } = require('../scripts/sync-shared');
  const { ext, mobile, html } = expected();
  assert.equal(fs.readFileSync(path.join(__dirname, '..', 'extension', 'chunk-match.js'), 'utf8').replace(/\r\n/g, '\n'), ext);
  assert.equal(html, mobile);
});

test('语块匹配：变形、插入修饰词、冠词、占位、不跨句', () => {
  assert.deepEqual(spans('Serendipity plays a surprisingly large role in discovery.', 'play a role in'), ['plays a surprisingly large role in']);
  assert.deepEqual(spans('It played an important role in history.', 'play a role in'), ['played an important role in']);
  assert.deepEqual(spans('We must take the cost into account.', 'take sth into account'), ['take the cost into account']);
  assert.deepEqual(spans('We must take into account the cost.', 'take sth into account'), ['take into account']);
  assert.deepEqual(spans('She made several decisions quickly.', 'make a decision'), ['made several decisions']);
  assert.deepEqual(spans('He finally made up his mind.', "make up one's mind"), ['made up his mind']);
  assert.deepEqual(spans('A great deal of effort.', 'a great deal of'), ['A great deal of']);
  assert.deepEqual(spans('They gave a role. In the end it worked.', 'role in'), [], '不跨过句号');
  assert.deepEqual(spans('Phones are ubiquitous now.', 'ubiquitous'), ['ubiquitous']);
  assert.deepEqual(spans('He ran fast and kept running.', 'run'), ['ran', 'running']);
  assert.equal(C.normalize(' Play a (key) role in… '), 'play a role in');
  assert.equal(C.isMultiWord('take off'), true);
  assert.equal(C.isMultiWord('ubiquitous'), false);
});

test('一次编译很多词：语块优先，语块里的单词不重复标', () => {
  const idx = C.index([{ id: 'c', t: 'play a role in' }, { id: 'w1', t: 'role' }, { id: 'w2', t: 'discovery' }]);
  const hits = idx.scan('Luck played a key role in the discovery. The role was big.');
  assert.deepEqual(hits.map((h) => h.item.id), ['c', 'w2', 'w1']);
});

test('多个词输入存为语块：key 带前缀、去重、合并原句', () => {
  const { service, store, queued } = makeService({ aiReady: true });
  const r = service.addTerms('take into account, ubiquitous', { context: 'You should take the weather into account.' });
  assert.equal(r.added.length, 2);
  const chunk = r.added.find((e) => e.kind === 'chunk');
  assert.ok(chunk, '短语存为语块');
  assert.equal(chunk.key, 'chunk:take into account');
  assert.equal(chunk.contexts.length, 1);
  assert.ok(queued.includes(chunk.id), '语块也排队让 AI 生成');
  const again = service.addChunk({ text: 'Take into account.', context: 'Take my advice into account.' });
  assert.equal(again.created, false, '同一个语块不重复添加');
  assert.equal(store.get(chunk.id).contexts.length, 2, '新原句合并进去');
  assert.throws(() => service.addChunk({ text: 'ubiquitous' }), /两个英文单词/);
  assert.equal(store.activity[dayKey()].ac, 1, '新增语块单独计数');
});

test('AI 写回单词：保存推荐语块；原句里的语块自动加入学习', () => {
  const { service, store, settings } = makeService({ aiReady: true });
  const [w] = service.addTerms(['serendipity'], { context: 'Serendipity plays a surprisingly large role in scientific discovery.' }).added;
  service.applyAI(store.get(w.id), normalizeEntry(mock.entryFor('serendipity', 'Serendipity plays a surprisingly large role in scientific discovery.'), { word: 'serendipity', subjects: settings.get().subjects }));
  const fresh = store.get(w.id);
  assert.equal(fresh.chunks.length, 2, '推荐语块存在单词上');
  assert.ok(fresh.collocations[0].startsWith('become serendipity'), '旧字段“常见搭配”同时有');
  const chunk = store.getByKey('chunk:play a role in');
  assert.ok(chunk, '原句语块自动加入');
  assert.equal(chunk.parentId, w.id);
  assert.equal(chunk.origin, 'context');
  assert.equal(chunk.contexts[0].text, fresh.contexts[0].text, '语块带着你遇到它的那句原句');
  assert.deepEqual(service.chunksOf(w.id).map((c) => c.id), [chunk.id]);

  // 关掉“自动从原句提取”后不再自动加
  settings.set({ chunks: { autoFromContext: false } });
  const [w2] = service.addTerms(['luck'], { context: 'Luck played a big role in it.' }).added;
  service.applyAI(store.get(w2.id), normalizeEntry({ ...mock.entryFor('luck', 'x'), context_chunk: { text: 'play a big role in', zh: '', en: '' } }, { word: 'luck', subjects: settings.get().subjects }));
  assert.equal(store.getByKey('chunk:play a big role in'), null);

  // 学推荐的语块
  const r = service.learnSuggestion(w.id, 0);
  assert.equal(r.created, true);
  assert.equal(r.entry.origin, 'suggest');
  assert.equal(r.entry.examples.length, 1, '推荐语块的例句一起带上');
});

test('AI 写回语块：改成标准形式、例句、情景练习', () => {
  const { service, store, settings } = makeService({ aiReady: true });
  const { entry } = service.addChunk({ text: 'played a key role in', context: 'Luck played a key role in it.' });
  service.applyAI(store.get(entry.id), normalizeChunk(mock.chunkFor('played a key role in', 'Luck played a key role in it.'), { text: 'played a key role in', subjects: settings.get().subjects }));
  const c = store.get(entry.id);
  assert.equal(c.word, 'play a role in');
  assert.equal(c.key, 'chunk:play a role in');
  assert.equal(c.examples.length, 3);
  assert.ok(c.scene && c.scene.answer.includes('role in'));
  assert.equal(c.ai.status, 'done');
  assert.equal(c.contexts[0].meaning, '在原句里表示起到重要作用');
});

test('复习队列：新语块排在它的单词后面，每天新语块单独限量', () => {
  const { service, store, settings } = makeService();
  settings.set({ chunks: { newPerDay: 2 } });
  const [w] = service.addTerms(['ubiquitous']).added;
  const a = service.addChunk({ text: 'become ubiquitous', parentId: w.id }).entry;
  const b = service.addChunk({ text: 'take sth into account' }).entry;
  service.addChunk({ text: 'make up one\'s mind' });
  const q = service.reviewQueue();
  assert.deepEqual(q.fresh.slice(0, 2).map((e) => e.id), [w.id, a.id], '先学单词，紧接着是它的语块');
  assert.equal(q.counts.chunkFresh, 2, '新语块每天最多 2 个');
  assert.equal(q.chunkNewTotal, 3);
  assert.ok(q.fresh.some((e) => e.id === b.id));
  assert.equal(service.reviewQueue({ kind: 'word' }).fresh.length, 1, '只复习单词');
  assert.equal(service.reviewQueue({ kind: 'chunk' }).fresh.length, 2, '只复习语块');

  service.review(a.id, 3, 'meet');
  const day = store.activity[dayKey()];
  assert.equal(day.nc, 1, '新学语块记在 nc');
  assert.equal(day.n || 0, 0, '不占新词名额');
  assert.equal(store.get(a.id).log[0].m, 'meet');
  const st = service.stats();
  assert.equal(st.total, 1, '单词总数不含语块');
  assert.equal(st.chunk.total, 3);
  assert.equal(st.chunk.mastery.learning, 1);
});

test('网页上又遇到：同一网页只记一次，句子里必须真有这个语块', () => {
  const { service, store } = makeService();
  const { entry } = service.addChunk({ text: 'play a role in' });
  const [w] = service.addTerms(['ubiquitous']).added;
  const list = service.watchlist();
  assert.equal(list.items.length, 2);
  assert.equal(list.items.find((x) => x.id === entry.id).k, 'c');
  assert.equal(service.watchlist(list.v).unchanged, true, '没变化时不重发词表');

  const page = { url: 'https://example.com/a', title: 'Example article' };
  const r1 = service.encounter([
    { id: entry.id, text: 'Sleep plays a surprisingly big role in how we learn new words.', ...page },
    { id: w.id, text: 'Cameras are now ubiquitous in every city we visit.', ...page },
    { id: entry.id, text: 'This sentence does not contain it at all, sadly.', url: 'https://example.com/b', title: 'B' },
  ]);
  assert.equal(r1.logged, 2);
  const c = store.get(entry.id);
  assert.equal(c.seen, 1);
  assert.equal(c.contexts[0].seen, true);
  assert.equal(c.contexts[0].source, 'Example article');
  const r2 = service.encounter([{ id: entry.id, text: 'Sleep plays a big role in memory, says this other line.', ...page }]);
  assert.equal(r2.logged, 0, '同一个网页不重复记');
  assert.ok(service.watchlist(list.v).items, '有变化后返回新词表');

  // 原句最多 10 条：先挤掉网页上自动记下的
  for (let i = 0; i < 12; i++) service.saveOwnSentence(entry.id, `My plan ${i} will play a role in my future.`);
  const after = store.get(entry.id).contexts;
  assert.equal(after.length, 10);
  assert.equal(after.filter((x) => x.seen).length, 0);
  assert.ok(after.every((x) => x.own));
});

test('故事：用语块写故事，读完后把句子存为例句', async () => {
  let asked = null;
  const ai = {
    story: async (req) => {
      asked = req;
      return parseStory(mock.__storyRaw || { title: 'T', title_zh: '题', story: `Mia had to [[1|${req.chunks[0].text}]] fast.\n\nThen she would [[2|${req.chunks[1].text}]] again.` }, req.chunks.length);
    },
  };
  const { service, store } = makeService({ aiReady: true, ai });
  const a = service.addChunk({ text: 'take sth into account' }).entry;
  const b = service.addChunk({ text: 'make up one\'s mind' }).entry;
  await assert.rejects(() => makeService({ aiReady: true, ai }).service.makeStory(), /至少要有 2 个语块/);
  const story = await service.makeStory({ theme: 'cooking' });
  assert.equal(asked.theme, 'cooking');
  assert.equal(story.chunks.length, 2);
  assert.equal(story.paragraphs[0].find((x) => x.n === 0).text, asked.chunks[0].text);
  assert.equal(service.listStories()[0].id, story.id);
  const done = service.finishStory(story.id);
  assert.equal(done.added, 2);
  assert.ok(store.get(a.id).contexts[0].story);
  assert.ok(store.get(b.id).contexts[0].source.startsWith('故事：'));
});

test('parseStory：标记解析、编号越界、残缺括号', () => {
  const s = parseStory({ title: 'A', story: 'One [[1|took it into account]] two [[9|bad]] three [[2|oops' }, 2);
  assert.deepEqual(s.paragraphs[0].map((x) => x.n), [undefined, 0, undefined, undefined, undefined]);
  assert.equal(s.paragraphs[0].map((x) => x.text).join(''), 'One took it into account two bad three oops');
});

test('同步：手机上的语块 key 带前缀，和电脑上同一个语块合并', () => {
  const { service, store } = makeService();
  const local = service.addChunk({ text: 'take into account', context: 'Take it into account.' }).entry;
  const card = { due: 1, stability: 0, difficulty: 0, elapsed_days: 0, scheduled_days: 0, learning_steps: 0, reps: 0, lapses: 0, state: 0, last_review: null };
  const now = Date.now();
  const res = service.syncPush({
    words: [
      { id: 'p1', kind: 'chunk', word: 'Take into account', key: 'take into account', zh: '考虑', contexts: [{ text: 'Please take my age into account.' }], srs: card, log: [], createdAt: now + 10, updatedAt: now + 10 },
      { id: 'p2', kind: 'chunk', word: 'single', zh: 'x', srs: card, createdAt: now, updatedAt: now },
      { id: 'p3', kind: 'chunk', word: 'on the other hand', head: 'hand', scene: { situation: 's', answer: 'a' }, srs: { ...card, state: State.Review, reps: 1, last_review: now, due: now + 86400000 }, log: [{ t: now, r: 3, m: 'meet' }], createdAt: now, updatedAt: now },
    ],
  });
  assert.equal(res.added, 1, '只多了 on the other hand（single 不是语块，丢掉）');
  const merged = store.getByKey('chunk:take into account');
  assert.equal(merged.id, local.id, '同一个语块合并成一条，保留先加的');
  assert.equal(merged.contexts.length, 2);
  const p3 = store.get('p3');
  assert.equal(p3.key, 'chunk:on the other hand');
  assert.deepEqual(p3.scene, { situation: 's', answer: 'a' });
  assert.equal(store.activity[dayKey()].nc, 1, '手机上新学的语块计入 nc');
  assert.ok(service.syncPull().words.some((w) => w.kind === 'chunk'));
});

test('AI 客户端：语块卡片、陪练、故事、找语块（假接口）', async (t) => {
  const { server, port } = await mock.start(0, { delayMs: 5 });
  t.after(() => server.close());
  const ai = new AIClient(() => ({ apiKey: 'test-key', baseURL: `http://127.0.0.1:${port}/v1`, model: 'gpt-6-luna', reasoningEffort: 'none' }));
  const subjects = ['学术通用', '日常生活', '其他'];
  const c = await ai.generateChunk('plays a key role in', { context: 'Sleep plays a key role in memory.', subjects });
  assert.equal(c.text, 'play a role in');
  assert.equal(c.examples.length, 3);
  assert.equal(c.subject, '学术通用');
  assert.ok(c.scene.situation);
  const coach = await ai.coach({ chunk: 'play a role in', sentence: 'luck play big role for my major' });
  assert.equal(coach.ok, false);
  assert.ok(coach.natural.includes('played a big role in'));
  assert.ok(coach.note);
  const story = await ai.story({ chunks: [{ text: 'play a role in', zh: '起作用' }, { text: 'take sth into account', zh: '考虑' }] });
  assert.equal(story.title, 'The Lucky Lab');
  assert.equal(story.paragraphs.flat().filter((x) => x.n != null).length, 2);
  const found = await ai.extractChunks('Serendipity plays a surprisingly large role in discovery.');
  assert.deepEqual(found.map((x) => x.base), ['play a role in']);
  const entry = await ai.generateEntry('serendipity', { context: 'Serendipity plays a large role in science.', subjects });
  assert.equal(entry.contextChunk.text, 'play a role in');
  assert.equal(entry.chunks.length, 2);
});
