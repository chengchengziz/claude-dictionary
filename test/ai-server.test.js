// AI 客户端（降级重试、流式、错误提示）和本地接口（权限校验）的测试
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { AIClient, parseJSONLoose, normalizeEntry } = require('../src/main/ai');
const { LocalServer } = require('../src/main/server');
const { OfflineDict } = require('../src/main/dict');
const { Scheduler } = require('../src/main/srs');
const { SettingsStore, VocabStore } = require('../src/main/store');
const { VocabService } = require('../src/main/vocab-service');
const mock = require('./mock-openai');

/** 一个可编程的假接口：handler(body) 返回 { status, json } 或 { stream: [...] } */
function fakeOpenAI(handler) {
  const bodies = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      bodies.push(body);
      const out = handler(body, bodies.length);
      if (out.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        for (const piece of out.stream) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
        res.end('data: [DONE]\n\n');
        return;
      }
      res.writeHead(out.status || 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out.json));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, bodies, url: `http://127.0.0.1:${server.address().port}/v1` })));
}

const ENTRY = { word: 'ubiquitous', phonetic: 'juːˈbɪkwɪtəs', pos: 'adj.', zh: 'adj. 无所不在的', en: 'adj. everywhere', examples: [{ en: 'A', zh: 'B' }], collocations: [], synonyms: [], memory_tip: '', subject: '学术通用', context_meaning: '', context_zh: '' };

test('模型不支持 reasoning_effort / json_schema 时自动降级重试', async () => {
  const { server, bodies, url } = await fakeOpenAI((body, n) => {
    if (body.reasoning_effort) return { status: 400, json: { error: { message: "Unsupported parameter: 'reasoning_effort'" } } };
    if (body.response_format && body.response_format.type === 'json_schema') return { status: 400, json: { error: { message: 'response_format json_schema is not supported' } } };
    return { json: { choices: [{ message: { content: '```json\n' + JSON.stringify(ENTRY) + '\n```' } }] } };
  });
  const ai = new AIClient(() => ({ apiKey: 'k', baseURL: url, model: 'm', reasoningEffort: 'none' }));
  const e = await ai.generateEntry('ubiquitous', { subjects: ['学术通用', '其他'] });
  assert.equal(e.zh, 'adj. 无所不在的');
  assert.equal(e.phonetic, '/juːˈbɪkwɪtəs/', '音标补上斜杠');
  assert.equal(bodies.length, 3);
  assert.equal(bodies[2].response_format.type, 'json_object');
  // 之后同一个模型直接用降级后的参数
  await ai.generateEntry('ubiquitous', { subjects: ['学术通用'] });
  assert.equal(bodies.length, 4);
  server.close(); server.closeAllConnections();
});

test('错误提示：Key 无效、额度不足、限流可重试', async () => {
  const cases = [
    [{ status: 401, json: { error: { message: 'Incorrect API key' } } }, /API Key 无效/, false],
    [{ status: 429, json: { error: { message: 'You exceeded your current quota', code: 'insufficient_quota' } } }, /额度不足/, false],
    [{ status: 429, json: { error: { message: 'Rate limit reached' } } }, /太频繁/, true],
    [{ status: 503, json: { error: { message: 'overloaded' } } }, /暂时不可用/, true],
  ];
  for (const [resp, re, retryable] of cases) {
    const { server, url } = await fakeOpenAI(() => resp);
    const ai = new AIClient(() => ({ apiKey: 'k', baseURL: url, model: 'm', reasoningEffort: 'auto' }));
    await assert.rejects(ai.generateEntry('x', { subjects: ['其他'] }), (err) => re.test(err.message) && err.retryable === retryable);
    server.close(); server.closeAllConnections();
  }
});

test('流式输出逐段回调', async () => {
  const { server, url } = await fakeOpenAI(() => ({ stream: ['释义：', 'adj. 无所不在的', '\n译文：手机无处不在。'] }));
  const ai = new AIClient(() => ({ apiKey: 'k', baseURL: url, model: 'm', reasoningEffort: 'auto' }));
  const pieces = [];
  const full = await ai.explain('ubiquitous', 'Phones are ubiquitous.', { onDelta: (d) => pieces.push(d) });
  assert.equal(pieces.length, 3);
  assert.equal(full, '释义：adj. 无所不在的\n译文：手机无处不在。');
  server.close(); server.closeAllConnections();
});

test('没有 Key 时不发请求', async () => {
  const ai = new AIClient(() => ({ apiKey: '', baseURL: 'http://127.0.0.1:1/v1', model: 'm' }));
  assert.equal(ai.isReady(), false);
  await assert.rejects(ai.generateEntry('x'), /API Key/);
});

test('parseJSONLoose / normalizeEntry 容错', () => {
  assert.deepEqual(parseJSONLoose('好的：{"a":1} 以上'), { a: 1 });
  const n = normalizeEntry({ ...ENTRY, subject: '计算机科学', zh: 'n. 甲\\nv. 乙', examples: [{ en: '' }, { en: 'ok', zh: '好' }] }, { word: 'w', subjects: ['计算机', '其他'] });
  assert.equal(n.subject, '计算机', '近似的学科名映射到列表里的项');
  assert.equal(n.zh, 'n. 甲\nv. 乙');
  assert.equal(n.examples.length, 1);
});

/** fetch 会忽略手动设置的 Host 头，测 DNS rebinding 防护要用 http.request */
function rawRequest(port, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/ping', method: 'GET', headers, agent: false }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.end();
  });
}

test('本地接口：只接受本扩展的来源或 Token，防 DNS rebinding', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-srv-'));
  const settings = new SettingsStore(dir);
  const store = new VocabStore(dir);
  const ai = { isReady: () => false };
  const service = new VocabService({ store, settings, dict: new OfflineDict(path.join(__dirname, '..', 'resources', 'dict')).open(), scheduler: new Scheduler(), ai });
  const server = new LocalServer({ service, ai, token: 'secret-token-1234567890abcdef1234', version: 't' });
  const port = await server.start();
  t.after(() => {
    server.stop();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  assert.ok(port);
  const base = `http://127.0.0.1:${port}`;
  const EXT = 'chrome-extension://oeffdeglnjanclbblnklphjjiakaaekl';
  const post = (p, body, headers = {}) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

  assert.equal((await post('/api/ping', {})).status, 403, '没有来源');
  assert.equal((await post('/api/ping', {}, { Origin: 'https://evil.com' })).status, 403, '网页来源');
  assert.equal((await post('/api/ping', {}, { Origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' })).status, 403, '别的扩展');
  assert.equal(await rawRequest(port, { Origin: EXT, Host: `evil.com:${port}` }), 403, 'Host 不是本机（DNS rebinding）');
  assert.equal(await rawRequest(port, { Origin: EXT, Host: `localhost:${port}` }), 200, 'Host 为 localhost 可以');
  assert.equal((await post('/api/ping', {}, { Origin: EXT })).status, 200);
  assert.equal((await fetch(`${base}/api/stats`, { headers: { 'X-CD-Token': 'secret-token-1234567890abcdef1234' } })).status, 200, 'Token 可以访问');
  assert.equal((await fetch(`${base}/api/words?word=x`, { headers: { 'X-CD-Token': 'secret-token-1234567890abcdef1234' } })).status, 405, '修改数据必须 POST');

  const add = await (await post('/api/words', { word: 'ubiquitous', context: 'Phones are ubiquitous.', url: 'https://a.com', source: 'A' }, { Origin: EXT })).json();
  assert.equal(add.created, true);
  const lk = await (await post('/api/lookup', { q: 'Ubiquitous' }, { Origin: EXT })).json();
  assert.equal(lk.entry.id, add.entry.id);
  assert.equal(lk.result.word, 'ubiquitous');
  const pre = await fetch(`${base}/api/words`, { method: 'OPTIONS', headers: { Origin: EXT } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), EXT);
});

test('假 OpenAI 接口本身可用（端到端测试依赖它）', async () => {
  const { server, port } = await mock.start(0, { delayMs: 0 });
  const ai = new AIClient(() => ({ apiKey: 'test-key', baseURL: `http://127.0.0.1:${port}/v1`, model: 'gpt-6-luna', reasoningEffort: 'none' }));
  const e = await ai.generateEntry('algorithm', { subjects: ['计算机', '其他'] });
  assert.equal(e.subject, '计算机');
  assert.deepEqual(await ai.listModels(), ['gpt-6-luna', 'gpt-6.1-sol']);
  server.close(); server.closeAllConnections();
});
