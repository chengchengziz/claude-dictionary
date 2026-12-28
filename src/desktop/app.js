/**
 * 生词本 ClaudeDictionary —— 电脑版（后台）
 *
 * 以前是 Electron 程序；Electron 的程序没有数字签名，2026-10-20 起被 Windows 的“智能应用控制”拦截。
 * 现在全部用有签名的程序运行：
 *   - 后台：Node.js（node.exe，OpenJS 基金会签名）——数据、词典、复习、AI、给扩展的本地接口、全局划词监听
 *   - 窗口：PowerShell + WinForms + WebView2（微软签名），见 shell.ps1
 *   - 界面：src/renderer 里的网页，经本地接口（ui.js）和后台通信
 * 数据、词典、复习、AI 这些逻辑（src/main）和原来完全一样。
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const { PROTOCOL, SERVER_PORTS } = require('../main/constants');
const { classifySelection } = require('../main/util');
const { SettingsStore, VocabStore } = require('../main/store');
const { OfflineDict } = require('../main/dict');
const { Scheduler } = require('../main/srs');
const { AIClient } = require('../main/ai');
const { AIQueue } = require('../main/ai-queue');
const { VocabService } = require('../main/vocab-service');
const { LocalServer } = require('../main/server');
const { ShellBridge } = require('./shell');
const { CaptureWatcher } = require('./capture');
const { UiServer } = require('./ui');
const { buildHandlers } = require('./handlers');

// 开发时 ROOT 是项目文件夹；安装后是 <安装目录>\app（旁边是 node\ 和 resources\）
const ROOT = path.join(__dirname, '..', '..');
const PACKAGED = fs.existsSync(path.join(ROOT, 'packaged.json'));
const INSTALL = PACKAGED ? path.join(ROOT, '..') : ROOT;
const RES = PACKAGED ? path.join(INSTALL, 'resources') : path.join(ROOT, 'resources');
const PATHS = {
  root: ROOT,
  src: path.join(ROOT, 'src'),
  dict: path.join(RES, 'dict'),
  icon: path.join(RES, 'icons', 'icon.ico'),
  extension: PACKAGED ? path.join(RES, 'extension') : path.join(ROOT, 'extension'),
  webview2: path.join(ROOT, 'vendor', 'webview2'),
  node: PACKAGED ? path.join(INSTALL, 'node', 'node.exe') : process.execPath,
  launch: path.join(__dirname, 'launch.js'),
  conhost: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'conhost.exe'),
};
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const AUMID = 'com.chenr.claudedictionary';

function dataDirOf() {
  return path.resolve(process.env.CD_USER_DATA || path.join(process.env.APPDATA || require('os').homedir(), 'ClaudeDictionary'));
}

/** 快捷方式 / 开机启动 / 协议用的启动命令：conhost --headless 让 Node 在后台运行，不弹黑色命令行窗口 */
function launchCommand(extraArgs = '') {
  return { target: PATHS.conhost, args: `--headless "${PATHS.node}" "${PATHS.launch}"${extraArgs ? ` ${extraArgs}` : ''}`, workdir: INSTALL };
}

// ---------------- 日志 ----------------
function setupLog(dir) {
  const file = path.join(dir, 'logs', 'app.log');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    if (fs.statSync(file).size > 1024 * 1024) fs.renameSync(file, `${file}.old`);
  } catch { /* 没有旧日志 */ }
  const write = (level, args) => {
    const line = `[${new Date().toISOString()}] ${level} ${args.map((a) => (a instanceof Error ? a.stack : typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`;
    try { fs.appendFileSync(file, line); } catch { /* ignore */ }
  };
  const origErr = console.error.bind(console);
  console.error = (...args) => { write('ERROR', args); origErr(...args); };
  process.on('uncaughtException', (err) => console.error('uncaughtException', err));
  process.on('unhandledRejection', (err) => console.error('unhandledRejection', err));
  return (...args) => write('INFO', args);
}

/** 手机版配对码：10 位，去掉容易看错的 0/O、1/I */
function newSyncKey() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return [...crypto.randomBytes(10)].map((b) => abc[b % abc.length]).join('');
}

function apiToken(dir) {
  const file = path.join(dir, 'api-token.txt');
  try {
    const t = fs.readFileSync(file, 'utf8').trim();
    if (t.length >= 32) return t;
  } catch { /* 首次运行 */ }
  const t = crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(file, t);
  return t;
}

function maskKey(k) {
  if (!k) return '';
  return k.length <= 10 ? '••••' : `${k.slice(0, 5)}••••${k.slice(-4)}`;
}

// ---------------- 只运行一份 ----------------
function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/** 已经在运行的生词本：让它显示主窗口。返回 true 表示有 */
function pokeRunning(token, view = 'words', timeoutMs = 1500) {
  const tryPort = (port) => new Promise((resolve) => {
    const body = JSON.stringify({ view });
    const req = http.request({ host: '127.0.0.1', port, path: '/api/show', method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CD-Token': token, 'Content-Length': Buffer.byteLength(body) }, timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.end(body);
  });
  return SERVER_PORTS.reduce((p, port) => p.then((ok) => ok || tryPort(port)), Promise.resolve(false));
}

async function acquireLock(dir, token, view) {
  const lock = path.join(dir, 'app.lock');
  for (let i = 0; i < 3; i++) {
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
      return lock;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const pid = Number(fs.readFileSync(lock, 'utf8')) || 0;
      if (pid && pid !== process.pid && isAlive(pid) && (await pokeRunning(token, view))) return null;
      fs.rmSync(lock, { force: true }); // 上次没正常退出留下的
    }
  }
  return null;
}

// ---------------- 启动 ----------------
async function start({ hidden = false, argv = process.argv } = {}) {
  const dataDir = dataDirOf();
  fs.mkdirSync(dataDir, { recursive: true });
  const log = setupLog(dataDir);
  const token = apiToken(dataDir);
  const urlArg = argv.find((a) => String(a).startsWith(`${PROTOCOL}://`));
  const lock = await acquireLock(dataDir, token, urlArg ? 'review' : 'words');
  if (!lock) {
    log('已经在运行，显示已有的窗口');
    return null;
  }

  const settings = new SettingsStore(dataDir);
  if (!settings.get().sync.key) settings.set({ sync: { key: newSyncKey() } });
  const store = new VocabStore(dataDir);
  try { store.backup(); } catch (err) { console.error('备份失败：', err.message); }

  let apiKey = '';
  const dict = new OfflineDict(PATHS.dict).open();
  const scheduler = new Scheduler({ retention: settings.get().review.retention });
  const ai = new AIClient(() => {
    const a = settings.get().ai;
    return { apiKey, baseURL: a.baseURL, model: a.model, reasoningEffort: a.reasoningEffort };
  }, (url, init) => fetch(url, init));
  const service = new VocabService({ store, settings, dict, scheduler, ai });
  const queue = new AIQueue({ store, ai, getSettings: () => settings.get(), apply: (entry, data) => service.applyAI(entry, data) });
  service.queue = queue;

  // ---- 窗口外壳 ----
  const uiToken = crypto.randomBytes(18).toString('hex');
  const debugPort = Number(process.env.CD_WEBVIEW2_DEBUG_PORT) || 0;
  const shellEnv = { ...process.env };
  // 调试 / 测试：开远程调试端口；窗口被别的窗口挡住时也照常绘制，免得截图等不到画面
  if (debugPort) shellEnv.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = `--remote-debugging-port=${debugPort} --disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows`;

  let quitting = false;
  let extensionSeenAt = 0;
  let captureStatus = { hotkeyOk: false, hookOk: false };
  let pendingNav = null;
  let shell = null;
  let capture = null;
  let ui = null;

  const sanitizedSettings = () => {
    const s = JSON.parse(JSON.stringify(settings.get()));
    delete s.ai.apiKeyEnc;
    s.ai.hasKey = Boolean(apiKey);
    s.ai.apiKeyMasked = maskKey(apiKey);
    return s;
  };

  const startupShortcut = () => path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', '生词本.lnk');
  async function applyLoginItem(enabled) {
    if (process.env.CD_TEST) return;
    const file = startupShortcut();
    try {
      if (enabled) await shell.shortcut({ path: file, ...launchCommand('--hidden'), icon: PATHS.icon, description: '生词本：开机后在托盘里运行，随时可以划词' });
      else fs.rmSync(file, { force: true });
    } catch (err) {
      console.error('设置开机启动失败：', err.message);
    }
  }

  async function encryptKey(plain) {
    if (!plain) return '';
    try {
      return `dpapi:${await shell.protect(plain)}`;
    } catch (err) {
      console.error('API Key 加密失败，改用普通编码保存：', err.message);
      return `plain:${Buffer.from(plain, 'utf8').toString('base64')}`;
    }
  }

  async function decryptKey(stored) {
    if (!stored) return '';
    try {
      if (stored.startsWith('dpapi:')) return await shell.unprotect(stored.slice(6));
      if (stored.startsWith('plain:')) return Buffer.from(stored.slice(6), 'base64').toString('utf8');
      if (stored.startsWith('enc:')) console.error('旧版（Electron）加密保存的 API Key 读不出来了，请在设置里重新填一次');
    } catch (err) {
      console.error('API Key 解密失败：', err.message);
    }
    return '';
  }

  const settingsApi = {
    get: sanitizedSettings,
    set: async (patch) => {
      const p = JSON.parse(JSON.stringify(patch || {}));
      let keyChanged = false;
      if (p.ai && 'apiKey' in p.ai) {
        apiKey = String(p.ai.apiKey || '').trim();
        p.ai.apiKeyEnc = await encryptKey(apiKey);
        delete p.ai.apiKey;
        keyChanged = true;
      }
      const before = settings.get();
      const prevLogin = before.general.launchAtLogin;
      const prevRetention = before.review.retention;
      const next = settings.set(p);
      if (p.capture && capture) captureStatus = capture.applySettings();
      if (p.general && next.general.launchAtLogin !== prevLogin) await applyLoginItem(next.general.launchAtLogin);
      if (p.review && next.review.retention !== prevRetention) scheduler.configure({ retention: next.review.retention });
      if (keyChanged && apiKey) queue.resume();
      if (shell && (p.general || p.capture)) shell.send({ cmd: 'config', theme: next.general.theme, closeToTray: next.general.closeToTray, captureOn: next.capture.enabled });
      const out = { ...sanitizedSettings(), _status: captureStatus };
      if (ui) ui.broadcast('settings:changed', out);
      return out;
    },
  };

  const info = () => ({
    version: VERSION,
    dataDir,
    extensionDir: PATHS.extension,
    port: server.port,
    dictReady: dict.ready,
    hookOk: captureStatus.hookOk,
    hotkeyOk: captureStatus.hotkeyOk,
    extensionSeenAt,
    queue: queue.status(),
  });

  function showMain(view = null, id = null) {
    if (view) {
      pendingNav = { view, id };
      if (ui) ui.broadcast('nav', { view, id });
    }
    if (shell) shell.send({ cmd: 'showMain' });
  }

  async function createShortcuts() {
    const places = [
      path.join(process.env.USERPROFILE || '', 'Desktop', '生词本.lnk'),
      path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', '生词本.lnk'),
    ];
    const made = [];
    for (const p of places) {
      try {
        await shell.shortcut({ path: p, ...launchCommand(), icon: PATHS.icon, description: '生词本：划词查询、AI 释义、间隔复习' });
        made.push(p);
      } catch (err) {
        console.error('创建快捷方式失败：', p, err.message);
      }
    }
    return made;
  }

  const mobile = {
    // 在默认浏览器（Edge）里打开手机版页面，带上配对码；装了扩展就会自动同步
    open: () => {
      const s = settings.get().sync;
      shell.open(`${s.artifactUrl}#pair-${s.key}`);
      return true;
    },
    newKey: () => settingsApi.set({ sync: { key: newSyncKey() } }),
  };

  // ---- 本地接口（扩展 + 界面） ----
  const server = new LocalServer({
    service,
    ai,
    token,
    version: VERSION,
    onShow: (view, id, q) => (q ? popupFor(q, capture ? capture.mouse : null, Date.now()) : showMain(view, id)),
    onSeen: () => { extensionSeenAt = Date.now(); },
    getSyncKey: () => settings.get().sync.key,
    onSynced: () => settingsApi.set({ sync: { lastSyncAt: Date.now() } }),
  });

  const ctx = { settings, store, dict, ai, service, queue, server, settingsApi, info, createShortcuts, mobile, showMain, paths: PATHS, version: VERSION };
  const handlers = buildHandlers({
    ...ctx,
    takeNav: () => {
      const n = pendingNav;
      pendingNav = null;
      return n;
    },
    shell: () => shell,
    broadcast: (channel, payload) => ui && ui.broadcast(channel, payload),
    hidePopup: () => shell && shell.send({ cmd: 'hidePopup' }),
  });
  ui = new UiServer({ srcDir: PATHS.src, token: uiToken, handlers });
  server.ui = ui;
  ctx.ui = ui;

  const port = await server.start();
  if (!port) throw new Error('本地接口启动失败：端口都被占用');
  const base = `http://127.0.0.1:${port}`;

  // ---- 窗口外壳 ----
  const startShell = () => {
    const s = settings.get();
    shell = new ShellBridge({
      base,
      mainUrl: `${base}/ui/index.html`,
      popupUrl: `${base}/ui/popup.html`,
      dll: PATHS.webview2,
      dataDir: path.join(dataDir, 'webview2'),
      icon: PATHS.icon,
      aumid: AUMID,
      showMain: !hidden,
      theme: s.general.theme || 'system',
      closeToTray: s.general.closeToTray,
      captureOn: s.capture.enabled,
      bounds: s.window || null,
      devtools: Boolean(debugPort),
    }, { env: shellEnv, log: (m) => console.error(m) }).start();
    ctx.shell = shell;
    let boundsTimer = null;
    shell.on('main-bounds', (b) => {
      clearTimeout(boundsTimer);
      boundsTimer = setTimeout(() => settings.set({ window: { x: b.x, y: b.y, w: b.w, h: b.h, max: Boolean(b.max) } }), 300);
    });
    shell.on('tray', (m) => {
      if (m.action === 'open') showMain();
      else if (m.action === 'review') showMain('review');
      else if (m.action === 'settings') showMain('settings');
      else if (m.action === 'lookup') openPopup({ kind: 'search' }, capture ? capture.mouse : null, Date.now());
      else if (m.action === 'toggle-capture') settingsApi.set({ capture: { enabled: Boolean(m.on) } });
      else if (m.action === 'quit') quit({ close: '关闭了主窗口', shutdown: 'Windows 关机或注销' }[m.from] || '托盘菜单“退出”');
    });
    shell.on('exit', (code) => {
      if (quitting) return;
      console.error(`窗口外壳意外退出（${code}），正在重新启动`);
      if (Date.now() - shellStartedAt < 15000) {
        console.error('窗口外壳反复退出，生词本退出');
        quit('窗口外壳反复退出');
        return;
      }
      shellStartedAt = Date.now();
      startShell();
    });
  };
  let shellStartedAt = Date.now();
  startShell();

  // 外壳起来后才能解密 API Key（用的是 Windows 的 DPAPI）
  shell.call({ cmd: 'fg' }, 20000)
    .then(() => decryptKey(settings.get().ai.apiKeyEnc))
    .then((k) => {
      apiKey = k;
      const resumed = queue.resume();
      if (resumed) log(`继续 AI 补全 ${resumed} 个词`);
      if (ui) ui.broadcast('settings:changed', sanitizedSettings());
      // 预热：PowerShell 第一次处理剪贴板要多花几百毫秒，提前做一次，第一次划词就快
      return shell.clipText().catch(() => '');
    })
    .catch((err) => console.error('读取 API Key 失败：', err.message));

  // ---- 划词弹窗 ----
  function popupSettings() {
    const s = settings.get();
    return { aiReady: ai.isReady(), popupAuto: s.ai.popupAuto, speech: s.speech, autoSpeak: s.capture.autoSpeak };
  }
  function openPopup(payload, point, t0) {
    const p = point || { x: 600, y: 400 };
    ui.broadcast('popup:show', { ...payload, settings: popupSettings(), anchor: { x: Math.round(p.x), y: Math.round(p.y), t0 } });
  }

  capture = new CaptureWatcher({ getSettings: () => settings.get(), shell: { clipText: () => shell.clipText(), clipSetText: (t) => shell.clipSetText(t), clipSave: () => shell.clipSave(), clipRestore: () => shell.clipRestore() } });
  ctx.capture = capture;
  capture.on('text', async ({ text, trigger, point, t0 }) => {
    if (trigger === 'double-copy') {
      // 在生词本自己的窗口里复制，不弹窗
      try {
        if ((await shell.call({ cmd: 'fg' }, 1500)).ours) return;
      } catch { /* 外壳忙，照常弹 */ }
    }
    popupFor(text, point, t0);
  });
  // 按选中的内容弹出查词或整句翻译（划词，以及浏览器右键“在生词本中查询”）
  function popupFor(text, point, t0) {
    const cls = classifySelection(text);
    if (cls.kind === 'lookup') openPopup({ kind: 'lookup', query: cls.text, data: service.lookup(cls.text) }, point, t0);
    else if (cls.kind === 'translate') openPopup({ kind: 'translate', text: cls.text }, point, t0);
    else openPopup({ kind: 'search' }, point, t0);
  }
  capture.on('mousedown', (pt) => shell.send({ cmd: 'mousedown', x: pt.x, y: pt.y }));
  capture.on('escape', () => shell.send({ cmd: 'escape' }));
  captureStatus = capture.start();
  ctx.openPopup = openPopup;

  // ---- 数据变化推给界面；托盘显示待复习数量 ----
  store.on('changed', ({ type, entries }) => {
    ui.broadcast('vocab:changed', type === 'remove' ? { type, ids: entries.map((e) => e.id) } : { type, entries: entries.map((e) => service.view(e)) });
    scheduleTrayUpdate();
  });
  queue.on('status', (s) => ui.broadcast('queue:status', s));
  let trayTimer = null;
  function scheduleTrayUpdate() {
    clearTimeout(trayTimer);
    trayTimer = setTimeout(() => shell && shell.send({ cmd: 'config', due: service.stats().due }), 1500);
  }
  scheduleTrayUpdate();
  const trayInterval = setInterval(scheduleTrayUpdate, 60 * 1000);

  // ---- 开机启动、claudedict:// 协议（自动化测试时不改系统设置） ----
  if (!process.env.CD_TEST) {
    if (settings.get().general.launchAtLogin && !fs.existsSync(startupShortcut())) applyLoginItem(true);
    const cmd = launchCommand('"%1"');
    const key = `HKCU\\Software\\Classes\\${PROTOCOL}`;
    const reg = (args) => spawnSync('reg.exe', args, { windowsHide: true });
    reg(['add', key, '/ve', '/d', `URL:${PROTOCOL}`, '/f']);
    reg(['add', key, '/v', 'URL Protocol', '/d', '', '/f']);
    reg(['add', `${key}\\shell\\open\\command`, '/ve', '/d', `"${cmd.target}" ${cmd.args}`, '/f']);
  }
  if (urlArg) handleProtocolUrl(urlArg);

  function handleProtocolUrl(url) {
    let view = 'words';
    try {
      const u = new URL(url);
      view = u.searchParams.get('view') || (u.hostname === 'review' ? 'review' : 'words');
    } catch { /* 默认打开主窗口 */ }
    showMain(view);
  }

  // ---- 退出 ----
  // 记下退出原因：生词本“自己没了”的时候，日志里能查到是谁让它退的（没有这一行就是被强行结束的）
  async function quit(reason = '') {
    if (quitting) return;
    quitting = true;
    log(`退出${reason ? `：${reason}` : ''}`);
    clearInterval(trayInterval);
    try { store.flush(); } catch (err) { console.error('保存失败：', err); }
    try { capture.stop(); } catch { /* ignore */ }
    try { ui.close(); } catch { /* ignore */ }
    try { server.stop(); } catch { /* ignore */ }
    try { dict.close(); } catch { /* ignore */ }
    try { shell.quit(); } catch { /* ignore */ }
    try { fs.rmSync(lock, { force: true }); } catch { /* ignore */ }
    if (!process.env.CD_TEST) setTimeout(() => process.exit(0), 600);
  }
  ctx.quit = quit;
  ctx.isQuitting = () => quitting;
  server.onQuit = () => quit('安装 / 卸载程序请求退出');
  process.on('SIGINT', () => quit('SIGINT'));
  process.on('SIGTERM', () => quit('SIGTERM'));

  if (process.env.CD_TEST) global.__cd = ctx;
  log(`生词本 ${VERSION} 已启动，端口 ${port}`);
  return ctx;
}

module.exports = { start, PATHS, launchCommand, dataDirOf, pokeRunning, apiToken };
