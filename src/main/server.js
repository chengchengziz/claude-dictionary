/**
 * 给浏览器扩展用的本地接口，只监听 127.0.0.1。
 * 只接受来自本扩展（固定 ID）的请求，或带正确 X-CD-Token 的本机请求；普通网页无法调用。
 * 注意：扩展后台发出的 GET 请求不带 Origin 头，所以扩展一律用 POST（参数放在 JSON 里），
 * 这样每个请求都能校验来源。GET 只给带 Token 的本机脚本用。
 */
const http = require('http');
const crypto = require('crypto');
const { EXTENSION_ID, SERVER_PORTS } = require('./constants');

function sameSecret(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}

const MAX_BODY = 64 * 1024;
const MAX_SYNC_BODY = 32 * 1024 * 1024; // 同步时一次传全部生词

function summary(entry) {
  if (!entry) return null;
  return {
    id: entry.id,
    kind: entry.kind === 'chunk' ? 'chunk' : 'word',
    word: entry.word,
    phonetic: entry.phonetic,
    zh: entry.zh,
    en: entry.en,
    mastery: entry.mastery,
    subject: entry.subject,
    ai: entry.ai && entry.ai.status,
  };
}

class LocalServer {
  constructor({ service, ai, token, version, onShow, onSeen, getSyncKey, onSynced, onQuit = null, ui = null }) {
    this.service = service;
    this.ai = ai;
    this.ui = ui;
    this.onQuit = onQuit;
    this.token = token;
    this.version = version;
    this.onShow = onShow;
    this.onSeen = onSeen;
    this.getSyncKey = getSyncKey || (() => '');
    this.onSynced = onSynced;
    this.server = null;
    this.port = null;
    this.allowedOrigins = new Set([`chrome-extension://${EXTENSION_ID}`]);
  }

  start() {
    return new Promise((resolve) => {
      const tryPort = (i) => {
        if (i >= SERVER_PORTS.length) {
          console.error('本地接口启动失败：端口都被占用');
          resolve(null);
          return;
        }
        const server = http.createServer((req, res) => this._handle(req, res).catch((err) => this._error(res, err)));
        server.once('error', (err) => {
          if (err.code === 'EADDRINUSE') tryPort(i + 1);
          else { console.error('本地接口启动失败：', err); resolve(null); }
        });
        server.listen(SERVER_PORTS[i], '127.0.0.1', () => {
          this.server = server;
          this.port = SERVER_PORTS[i];
          resolve(this.port);
        });
      };
      tryPort(0);
    });
  }

  stop() {
    if (this.server) {
      this.server.close();
      if (this.server.closeAllConnections) this.server.closeAllConnections();
    }
    this.server = null;
  }

  _cors(origin) {
    if (!origin || !this.allowedOrigins.has(origin)) return {};
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-CD-Token',
      'Access-Control-Allow-Private-Network': 'true',
      Vary: 'Origin',
    };
  }

  _send(res, status, data, headers = {}) {
    if (res.headersSent) return;
    const body = JSON.stringify(data);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    res.end(body);
  }

  _error(res, err) {
    this._send(res, 500, { error: err && err.message ? err.message : String(err) });
  }

  /** 只接受发给本机地址的请求（防 DNS rebinding：恶意网页把自己的域名解析到 127.0.0.1） */
  _hostOk(req) {
    const host = String(req.headers.host || '').replace(/:\d+$/, '');
    return host === '127.0.0.1' || host === 'localhost';
  }

  _authorized(req) {
    if (!this._hostOk(req)) return false;
    const origin = req.headers.origin;
    if (origin) return this.allowedOrigins.has(origin);
    return Boolean(this.token) && req.headers['x-cd-token'] === this.token;
  }

  _readBody(req, limit = MAX_BODY) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > limit) { reject(new Error('请求太大')); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        if (!chunks.length) return resolve({});
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new Error('请求格式错误')); }
      });
      req.on('error', reject);
    });
  }

  /** 把 AI 的流式输出用 SSE 推给扩展 */
  async _stream(req, res, cors, run) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', ...cors });
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    const push = (obj) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(obj)}\n\n`); };
    try {
      const text = await run((delta) => push({ delta }), ac.signal);
      push({ done: true, text });
    } catch (err) {
      push({ error: err.message || String(err) });
    } finally {
      if (!res.writableEnded) res.end();
    }
  }

  async _handle(req, res) {
    // 生词本自己的界面（主窗口、划词弹窗）走 ui.js，有自己的令牌校验
    if (this.ui) {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (this.ui.handles(u.pathname)) {
        if (!this._hostOk(req)) return this._send(res, 403, { error: 'forbidden' });
        return this.ui.handle(req, res, u);
      }
    }
    const origin = req.headers.origin;
    const cors = this._cors(origin);
    if (req.method === 'OPTIONS') {
      res.writeHead(this.allowedOrigins.has(origin) ? 204 : 403, cors);
      res.end();
      return;
    }
    if (!this._authorized(req)) {
      this._send(res, 403, { error: 'forbidden' });
      return;
    }
    if (origin && this.onSeen) this.onSeen();
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method !== 'GET' && req.method !== 'POST') return this._send(res, 405, { error: 'method not allowed' }, cors);
    // GET 的参数在 URL 里，POST 的参数在 JSON 里
    const body = req.method === 'POST' ? await this._readBody(req, url.pathname === '/api/sync/push' ? MAX_SYNC_BODY : MAX_BODY) : Object.fromEntries(url.searchParams);
    const svc = this.service;

    switch (url.pathname) {
      case '/api/ping':
        return this._send(res, 200, { ok: true, app: 'ClaudeDictionary', version: this.version, aiReady: this.ai.isReady(), port: this.port }, cors);

      case '/api/lookup': {
        const r = svc.lookup(String(body.q || ''));
        return this._send(res, 200, { query: r.query, result: r.result, entry: summary(r.entry), aiReady: r.aiReady }, cors);
      }

      case '/api/stats': {
        const s = svc.stats();
        return this._send(res, 200, { total: s.total, chunks: s.chunk.total, due: s.due, newLeft: s.newLeft, mastery: s.mastery, streak: s.streak }, cors);
      }
    }

    // 以下会修改数据或触发 AI，只接受 POST
    if (req.method !== 'POST') return this._send(res, 405, { error: '请用 POST' }, cors);
    switch (url.pathname) {
      case '/api/words': {
        if (!body.word) return this._send(res, 400, { error: '缺少 word' }, cors);
        const { added, existing } = svc.addTerms([String(body.word)], { context: body.context, source: body.source, url: body.url });
        const entry = added[0] || existing[0];
        if (!entry) return this._send(res, 400, { error: '无法识别的单词' }, cors);
        return this._send(res, 200, { entry: summary(entry), created: Boolean(added[0]) }, cors);
      }

      // 划词选中的短语 / 整句里找到的语块，存为语块
      case '/api/chunks': {
        if (!body.text) return this._send(res, 400, { error: '缺少 text' }, cors);
        const origin = ['select', 'sentence'].includes(body.origin) ? body.origin : 'select';
        const { entry, created } = svc.addChunk({ text: String(body.text), context: body.context, source: body.source, url: body.url, origin, zh: body.zh, en: body.en });
        return this._send(res, 200, { entry: summary(entry), created }, cors);
      }

      case '/api/chunks/extract':
        return this._send(res, 200, { chunks: await this.ai.extractChunks(String(body.text || '').slice(0, 1500)) }, cors);

      // 网页标注：正在学的词表 / 在网页上又遇到了
      case '/api/watchlist':
        return this._send(res, 200, svc.watchlist(body.v), cors);

      case '/api/encounter':
        return this._send(res, 200, svc.encounter(body.items), cors);

      case '/api/remove':
        return this._send(res, 200, { removed: svc.remove([String(body.id || '')]) }, cors);

      case '/api/relearn': {
        const [entry] = svc.setMastered([String(body.id || '')], false);
        return this._send(res, 200, { entry: summary(entry) }, cors);
      }

      case '/api/explain':
        return this._stream(req, res, cors, (onDelta, signal) => this.ai.explain(String(body.word || ''), String(body.context || '').slice(0, 1500), { onDelta, signal }));

      case '/api/translate':
        return this._stream(req, res, cors, (onDelta, signal) => this.ai.translate(String(body.text || '').slice(0, 3000), { onDelta, signal }));

      case '/api/show':
        // q：浏览器右键“在生词本中查询”时网页里显示不了卡片，由电脑版弹窗来查
        if (this.onShow) this.onShow(String(body.view || 'words'), body.id ? String(body.id) : null, body.q ? String(body.q).slice(0, 1000) : '');
        return this._send(res, 200, { ok: true }, cors);

      // 安装 / 更新程序请正在运行的生词本退出（只接受带令牌的本机脚本，扩展和网页不行）
      case '/api/quit':
        if (origin || !this.onQuit) return this._send(res, 403, { error: 'forbidden' }, cors);
        this._send(res, 200, { ok: true });
        setTimeout(() => this.onQuit(), 50);
        return undefined;

      // 手机版同步：经扩展中转，必须带上配对码
      case '/api/sync/pull':
      case '/api/sync/push': {
        if (!sameSecret(body.key, this.getSyncKey())) return this._send(res, 403, { error: '配对码不对' }, cors);
        if (url.pathname === '/api/sync/pull') return this._send(res, 200, svc.syncPull(), cors);
        const result = svc.syncPush({ words: body.words, tombstones: body.tombstones });
        if (this.onSynced) this.onSynced(result);
        return this._send(res, 200, result, cors);
      }

      default:
        return this._send(res, 404, { error: 'not found' }, cors);
    }
  }
}

module.exports = { LocalServer };
