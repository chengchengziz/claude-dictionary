/**
 * 手机版页面的本地测试环境：模拟 claude.ai 的页面嵌套结构
 *   top.html（顶层，相当于 claude.ai 页面，扩展的中转在这里运行）
 *     └ 跨域 iframe（127.0.0.1，相当于沙箱域名）mid.html
 *         └ page.html = 模拟的 window.claude + mobile/index.html
 * 单独运行：node test/mobile/harness.js [端口]，然后打开 http://localhost:端口/page.html
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

// 和 Artifact 发布时外层骨架一样的最小重置
const SKELETON_HEAD = '<!doctype html><html><head><meta charset=utf8><meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover"><style>:root{color-scheme:light;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}body{margin:0;font:14px system-ui,sans-serif}img{max-width:100%}[hidden]{display:none!important}</style>';

function pageHtml() {
  const body = fs.readFileSync(path.join(ROOT, 'mobile', 'index.html'), 'utf8');
  return `${SKELETON_HEAD}<script src="/mock-claude.js"></script></head><body>${body}</body></html>`;
}

function startHarness(port = 0, { pairKey = '' } = {}) {
  let actualPort = 0;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (type, body) => {
      res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' });
      res.end(body);
    };
    if (url.pathname === '/top.html') {
      return send('text/html', `<!doctype html><html data-cd-test="1"><head><meta charset="utf-8"><title>top</title></head><body style="margin:0">
        <iframe id="sandbox" src="http://127.0.0.1:${actualPort}/mid.html${pairKey ? `?pair=${pairKey}` : ''}" sandbox="allow-scripts allow-same-origin allow-forms" style="border:0;width:100%;height:100vh"></iframe></body></html>`);
    }
    if (url.pathname === '/mid.html') {
      const pair = url.searchParams.get('pair');
      return send('text/html', `<!doctype html><html><body style="margin:0"><iframe id="artifact" src="/page.html${pair ? `#pair-${pair}` : ''}" style="border:0;width:100%;height:100vh"></iframe></body></html>`);
    }
    if (url.pathname === '/page.html') return send('text/html', pageHtml());
    if (url.pathname === '/mock-claude.js') return send('application/javascript', fs.readFileSync(path.join(__dirname, 'mock-claude.js'), 'utf8'));
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) => {
    server.listen(port, '0.0.0.0', () => {
      actualPort = server.address().port;
      resolve({ server, port: actualPort, top: `http://localhost:${actualPort}/top.html`, page: `http://localhost:${actualPort}/page.html` });
    });
  });
}

module.exports = { startHarness, pageHtml };

if (require.main === module) {
  startHarness(Number(process.argv[2]) || 18731).then(({ page, top }) => console.log(`page: ${page}\ntop:  ${top}`));
}
