/**
 * 启动器：桌面 / 开始菜单 / 开机启动的快捷方式运行的是它（conhost --headless node launch.js，不弹命令行窗口）。
 *   生词本已经在运行 → 让它显示主窗口（开机启动时什么也不做）
 *   没有运行         → 在后台启动 main.js，然后自己退出
 * 参数：--hidden（开机启动，只在托盘里）、claudedict://…（浏览器扩展里的“打开生词本”）
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { SERVER_PORTS, PROTOCOL } = require('../main/constants');

const args = process.argv.slice(2);
const hidden = args.includes('--hidden');
const url = args.find((a) => a.startsWith(`${PROTOCOL}://`));
const dataDir = path.resolve(process.env.CD_USER_DATA || path.join(process.env.APPDATA || os.homedir(), 'ClaudeDictionary'));

function token() {
  try { return fs.readFileSync(path.join(dataDir, 'api-token.txt'), 'utf8').trim(); } catch { return ''; }
}

function poke(port, tok, view) {
  return new Promise((resolve) => {
    const body = JSON.stringify({ view });
    const req = http.request({ host: '127.0.0.1', port, path: hidden ? '/api/ping' : '/api/show', method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CD-Token': tok, 'Content-Length': Buffer.byteLength(body) }, timeout: 1200 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.end(body);
  });
}

(async () => {
  const tok = token();
  let view = 'words';
  if (url) {
    try {
      const u = new URL(url);
      view = u.searchParams.get('view') || (u.hostname === 'review' ? 'review' : 'words');
    } catch { /* 默认打开主窗口 */ }
  }
  if (tok) {
    for (const port of SERVER_PORTS) {
      if (await poke(port, tok, view)) return; // 已经在运行
    }
  }
  const child = spawn(process.execPath, [path.join(__dirname, 'main.js'), ...args], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
})().catch(() => {}).finally(() => setTimeout(() => process.exit(0), 50));
