/**
 * 界面（主窗口、划词弹窗都是 WebView2 里的网页）和后台之间的通信，代替原来 Electron 的 IPC：
 *   GET  /ui/…              界面文件（src/renderer）；/shared/… 共用模块（src/shared）
 *   POST /ui/api/<频道>      调用后台：参数是 JSON 数组，返回 {result} 或 {error}
 *   GET  /ui/events?t=…      服务器推送（SSE）：vocab:changed、settings:changed、nav、popup:show、ai:delta……
 * 安全：和扩展接口共用 127.0.0.1 上的端口（已经挡掉了 DNS rebinding）；调用和推送都要带启动时随机生成的令牌，
 * 令牌只写在本程序发出的页面里（别的网页读不到），页面也禁止被别的网页嵌入。
 */
const fs = require('fs');
const path = require('path');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};
const MAX_BODY = 32 * 1024 * 1024; // 导入备份时会传整份数据

class UiServer {
  /**
   * @param {object} opts
   * @param {string} opts.srcDir   src 文件夹
   * @param {string} opts.token    令牌
   * @param {Record<string, Function>} opts.handlers  频道 → 处理函数（参数展开传入）
   */
  constructor({ srcDir, token, handlers }) {
    this.roots = { '/ui/': path.join(srcDir, 'renderer'), '/shared/': path.join(srcDir, 'shared') };
    this.token = token;
    this.handlers = handlers;
    this.clients = new Set();
    this.origin = '';
    this.heartbeat = setInterval(() => {
      for (const res of this.clients) res.write(': ping\n\n');
    }, 25000);
    this.heartbeat.unref();
  }

  handles(pathname) {
    return pathname.startsWith('/ui/') || pathname.startsWith('/shared/');
  }

  broadcast(channel, payload) {
    const data = `data: ${JSON.stringify({ channel, payload: payload === undefined ? null : payload })}\n\n`;
    for (const res of this.clients) res.write(data);
  }

  close() {
    clearInterval(this.heartbeat);
    for (const res of this.clients) res.end();
    this.clients.clear();
  }

  /** 处理 /ui/ 和 /shared/ 下的请求（Host 已经由 server.js 检查过） */
  async handle(req, res, url) {
    const own = `http://${req.headers.host}`;
    if (req.method === 'GET' && url.pathname === '/ui/events') {
      if (url.searchParams.get('t') !== this.token) return this._send(res, 403, { error: 'forbidden' });
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(': hello\n\n');
      this.clients.add(res);
      req.on('close', () => this.clients.delete(res));
      return undefined;
    }

    if (url.pathname.startsWith('/ui/api/')) {
      if (req.method !== 'POST') return this._send(res, 405, { error: 'method not allowed' });
      const origin = req.headers.origin;
      if ((origin && origin !== own) || req.headers['x-cd-ui'] !== this.token) return this._send(res, 403, { error: 'forbidden' });
      const channel = decodeURIComponent(url.pathname.slice('/ui/api/'.length));
      const fn = this.handlers[channel];
      if (!fn) return this._send(res, 404, { error: `未知的请求：${channel}` });
      let args;
      try {
        args = await this._readJSON(req);
      } catch (err) {
        return this._send(res, 400, { error: err.message });
      }
      try {
        const result = await fn(...(Array.isArray(args) ? args : []));
        return this._send(res, 200, { result: result === undefined ? null : result });
      } catch (err) {
        return this._send(res, 500, { error: (err && err.message) || String(err) });
      }
    }

    if (req.method !== 'GET') return this._send(res, 405, { error: 'method not allowed' });
    const prefix = url.pathname.startsWith('/ui/') ? '/ui/' : '/shared/';
    const base = this.roots[prefix];
    const rel = decodeURIComponent(url.pathname.slice(prefix.length)) || 'index.html';
    const file = path.normalize(path.join(base, rel));
    if (!file.startsWith(base + path.sep)) return this._send(res, 403, { error: 'forbidden' });
    let buf;
    try {
      buf = await fs.promises.readFile(file);
    } catch {
      return this._send(res, 404, { error: 'not found' });
    }
    const ext = path.extname(file).toLowerCase();
    const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    if (ext === '.html') {
      buf = Buffer.from(buf.toString('utf8').replace('<meta name="cd-token" content="" />', `<meta name="cd-token" content="${this.token}" />`), 'utf8');
      headers['X-Frame-Options'] = 'DENY';
      headers['Content-Security-Policy'] = "frame-ancestors 'none'";
    }
    res.writeHead(200, headers);
    res.end(buf);
    return undefined;
  }

  _readJSON(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) {
          reject(new Error('请求太大'));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        if (!chunks.length) return resolve([]);
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new Error('请求格式错误')); }
      });
      req.on('error', reject);
    });
  }

  _send(res, status, data) {
    if (res.headersSent) return;
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  }
}

module.exports = { UiServer };
