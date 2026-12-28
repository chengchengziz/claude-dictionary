/**
 * 手机版 ↔ 电脑同步的端到端测试：
 *   电脑软件（Electron）+ 本地模拟的 claude.ai 页面结构（test/mobile/harness.js）+ Edge 加载扩展。
 * 验证：配对 → 电脑的词同步到手机版 → 手机版加词、复习 → 同步回电脑 → 电脑删词 → 手机版跟着删。
 *
 * 用法：node test/e2e/mobile-sync.js [截图目录]
 */
const { chromium } = require('playwright-core');
const { launchDesktop, removeDir } = require('./desktop');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { startHarness } = require('../mobile/harness');

const ROOT = path.join(__dirname, '..', '..');
const EXT = path.join(ROOT, 'extension');
const KEY = 'TESTKEY234';

function assert(cond, msg) {
  if (!cond) throw new Error(`断言失败：${msg}`);
  console.log(`  ✓ ${msg}`);
}

async function waitFor(fn, ms = 15000, step = 200) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, step));
  }
}

async function main() {
  const outDir = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'cd-mobile-shots'));
  fs.mkdirSync(outDir, { recursive: true });

  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-data-'));
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ sync: { key: KEY } }));
  const desk = await launchDesktop({ userData, show: false });

  // 电脑版就在这个测试进程里运行：app.evaluate(fn, 参数) 直接调用 fn（和以前 Electron 测试的写法兼容）

  const app = { evaluate: async (fn, arg) => fn({}, arg), close: () => desk.close() };
  await app.evaluate(() => global.__cd.service.addTerms('ubiquitous, algorithm, mitochondria'));

  const harness = await startHarness(0, { pairKey: KEY });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-browser-'));
  const ctx = await chromium.launchPersistentContext(profile, {
    channel: 'msedge',
    headless: false,
    viewport: { width: 420, height: 860 },
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-first-run', '--no-default-browser-check'],
  });
  const logs = [];
  try {
    // 电脑上可能还开着正式安装的生词本（占着默认端口），让扩展直接连这次测试的实例
    const port = await app.evaluate(() => global.__cd.server.port);
    let [sw] = ctx.serviceWorkers();
    if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 });
    await sw.evaluate((p) => chrome.storage.local.set({ cdPort: p }), port);
    const page = await ctx.newPage();
    page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
    page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
    await page.goto(harness.top);
    const frame = await waitFor(() => page.frames().find((f) => f.url().includes('/page.html')));
    assert(frame, '手机版页面在两层跨域 iframe 里加载了');
    await frame.waitForSelector('.top h1', { timeout: 15000 });

    console.log('配对并首次同步');
    const words = () => frame.evaluate(() => [...window.__mockdb.entries()].filter(([k, v]) => k.startsWith('words/') && !v.deleted).map(([, v]) => v));
    const synced = await waitFor(async () => (await words()).length === 3, 20000);
    assert(synced, '电脑上的 3 个词同步到了手机版');
    // 同步时先写词条、再推给电脑，最后才记同步时间
    const meta = await waitFor(() => frame.evaluate(() => { const m = window.__mockdb.get('meta/sync'); return m && m.lastSyncAt ? m : null; }), 15000);
    assert(meta && meta.key === KEY && meta.lastSyncAt > 0, '配对码已保存，记录了同步时间');
    await frame.waitForSelector('.sync-chip.ok');
    await page.screenshot({ path: path.join(outDir, 'm1-synced.png') });
    const deskSync = await app.evaluate(() => global.__cd.settings.get().sync.lastSyncAt);
    assert(deskSync > 0, '电脑端也记录了同步时间');

    console.log('手机上加词、复习');
    await frame.click('.tab:has-text("查词")');
    await frame.fill('#lookup-q', 'serendipity');
    await frame.press('#lookup-q', 'Enter');
    await frame.waitForSelector('button:has-text("加入生词本")', { timeout: 8000 });
    await frame.click('button:has-text("加入生词本")');
    const added4 = await waitFor(async () => (await words()).length === 4);
    assert(added4, '手机上加了 serendipity');
    await frame.click('.tab:has-text("复习")');
    await frame.click('button:has-text("开始复习")');
    await frame.click('button:has-text("显示答案")');
    await frame.click('.rate.r3');
    await page.waitForTimeout(500);
    const reviewed = (await words()).find((w) => (w.log || []).length);
    assert(reviewed, `手机上复习了“${reviewed && reviewed.word}”`);
    await frame.click('button[aria-label="结束复习"]');

    console.log('同步回电脑');
    await frame.waitForSelector('button.sync-chip', { timeout: 15000 });
    await frame.click('button.sync-chip');
    const toastText = await waitFor(() => frame.evaluate(() => { const t = document.querySelector('.toast'); return t && /同步完成|配对码|失败|没有/.test(t.textContent) ? t.textContent : ''; }), 20000);
    console.log(`    （提示：${toastText}）`);
    let lastDesk = null;
    const desk = await waitFor(async () => {
      // electronApplication.evaluate 的第一个参数是 electron 模块，自己传的值在第二个
      const r = await app.evaluate((_electron, wid) => {
        const s = global.__cd.store;
        const ser = s.getByKey('serendipity');
        const rv = s.get(wid);
        return { ser: ser && { origin: ser.origin, zh: ser.zh }, reps: rv && rv.srs.reps, log: rv && rv.log.length, words: s.list().map((w) => `${w.word}:${w.srs.reps}`) };
      }, reviewed.id);
      lastDesk = r;
      return r.ser && r.reps === 1 ? r : null;
    }, 15000);
    if (!desk) console.log('    电脑端数据：', JSON.stringify(lastDesk), '手机端复习的词：', reviewed.id, JSON.stringify(reviewed.srs));
    assert(desk && desk.ser.origin === 'phone', '手机上加的词到了电脑');
    assert(desk && desk.reps === 1 && desk.log === 1, '手机上的复习进度到了电脑');
    const today = await app.evaluate(() => global.__cd.service.stats().today.r);
    assert(today === 1, '手机复习计入电脑的今日统计');

    console.log('电脑上删词，手机版跟着删');
    await app.evaluate(() => {
      const s = global.__cd.store;
      global.__cd.service.remove([s.getByKey('mitochondria').id]);
    });
    await frame.click('.sync-chip');
    const deleted = await waitFor(async () => !(await words()).some((w) => w.word === 'mitochondria'), 15000);
    assert(deleted, '电脑上删掉的词，手机版也删了');
    const tomb = await frame.evaluate(() => [...window.__mockdb.values()].some((v) => v.deleted && v.key === 'mitochondria'));
    assert(tomb, '手机版留了删除记录');
    await frame.click('.tab:has-text("同步与设置")');
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(outDir, 'm2-settings.png') });

    console.log('配对码不对时拒绝同步');
    await frame.evaluate(() => {
      const m = window.__mockdb.get('meta/sync');
      window.__mockdb.set('meta/sync', { ...m, key: 'WRONGKEY99' });
    });
    await frame.evaluate(() => window.claude.use('db').then((db) => db.doc('meta/sync').get().then((s) => db.doc('meta/sync').set(s.data()))));
    await frame.click('.tab:has-text("同步与设置")');
    await frame.click('button:has-text("立即同步")');
    const err = await waitFor(() => frame.evaluate(() => (document.querySelector('.note.warn') || {}).textContent || ''), 10000);
    assert(/配对码/.test(err), `配对码错误时提示：${err}`);
  } finally {
    const errs = logs.filter((l) => /pageerror|\[error\]/.test(l));
    if (errs.length) console.log(`\n---- 页面错误 ----\n${errs.join('\n')}`);
    await ctx.close().catch(() => {});
    await app.close().catch(() => {});
    harness.server.close();
    for (const d of [userData, profile]) removeDir(d);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
