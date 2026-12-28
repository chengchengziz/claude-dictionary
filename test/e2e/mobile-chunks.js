/**
 * 手机版的语块：电脑上的语块同步到手机 → 手机上查短语加入语块 → 加词时原句里的语块自动加入 →
 * 语块复习卡（再遇见）→ 用它说说你自己 → 读故事 → 同步回电脑。
 *
 * 用法：node test/e2e/mobile-chunks.js [截图目录]
 */
const { chromium } = require('playwright-core');
const { launchDesktop, removeDir } = require('./desktop');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { startHarness } = require('../mobile/harness');

const ROOT = path.join(__dirname, '..', '..');
const EXT = path.join(ROOT, 'extension');
const KEY = 'CHUNKKEY23';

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
  await app.evaluate(() => {
    const svc = global.__cd.service;
    svc.addTerms(['ubiquitous']);
    svc.addTerms(['fortune'], { context: 'Fortune plays a big role in success.' });
    svc.addChunk({ text: 'take sth into account', context: 'You should take the weather into account before you leave.', source: 'BBC', zh: '把……考虑进去', en: 'to think about something when deciding' });
  });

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
    const port = await app.evaluate(() => global.__cd.server.port);
    let [sw] = ctx.serviceWorkers();
    if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 });
    await sw.evaluate((p) => chrome.storage.local.set({ cdPort: p }), port);
    const page = await ctx.newPage();
    page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
    page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
    await page.goto(harness.top);
    const frame = await waitFor(() => page.frames().find((f) => f.url().includes('/page.html')));
    await frame.waitForSelector('.top h1', { timeout: 15000 });
    const docs = () => frame.evaluate(() => [...window.__mockdb.entries()].filter(([k, v]) => k.startsWith('words/') && !v.deleted).map(([, v]) => v));
    const byKey = async (k) => (await docs()).find((d) => d.key === k);

    console.log('电脑上的语块同步到手机');
    const synced = await waitFor(async () => (await byKey('chunk:take sth into account')) && (await docs()).length === 3, 20000);
    assert(synced, '电脑上的语块（key 带 chunk: 前缀）同步到了手机版');

    console.log('手机上查短语：加入语块');
    await frame.click('.tab:has-text("查词")');
    await frame.fill('#lookup-q', "make up one's mind");
    await frame.press('#lookup-q', 'Enter');
    await frame.waitForSelector('button:has-text("加入语块")', { timeout: 8000 });
    await page.screenshot({ path: path.join(outDir, 'mc1-chunk-lookup.png') });
    await frame.click('button:has-text("加入语块")');
    const mind = await waitFor(() => byKey("chunk:make up one's mind"));
    assert(mind && mind.kind === 'chunk' && mind.scene && mind.examples.length === 3, '短语存为语块，Claude 写了例句和情景练习');

    console.log('加词时附原句：原句里的语块自动加入');
    await frame.fill('#lookup-q', 'serendipity');
    await frame.click('button:has-text("附上原句")');
    await frame.fill('#lookup-ctx', 'Serendipity plays a surprisingly large role in science.');
    await frame.press('#lookup-q', 'Enter');
    await frame.waitForSelector('button:has-text("加入生词本")', { timeout: 8000 });
    await frame.waitForSelector('.wc:has-text("serendipity theory")');
    await frame.click('button:has-text("加入生词本")');
    const role = await waitFor(async () => {
      const d = await byKey('chunk:play a role in');
      return d && d.ai && d.ai.status === 'done' ? d : null;
    });
    const ser = await byKey('serendipity');
    assert(role && role.origin === 'context' && role.parentId === ser.id && role.contexts[0].text.includes('surprisingly large role'), '原句里的 play a role in 自动加入，带着原句');
    assert(role.scene && role.examples.length === 3, 'Claude 在后台补上了语块的例句和情景练习');
    await frame.click('.wc:has-text("serendipity theory") button:has-text("学这个")').catch(() => {});

    console.log('语块复习卡');
    await frame.click('.tab:has-text("复习")');
    await frame.click('.seg button:has-text("只语块")');
    await frame.click('button:has-text("开始复习")');
    await frame.waitForSelector('.chip.st-meet', { timeout: 8000 });
    await page.screenshot({ path: path.join(outDir, 'mc2-chunk-front.png') });
    await frame.click('button:has-text("显示意思")');
    await frame.waitForSelector('.chunk-head');
    const hidden = await frame.$eval('.zh-hint', (el) => el.classList.contains('hid'));
    assert(hidden, '中文默认模糊');
    await frame.click('.zh-hint');
    assert(!(await frame.$eval('.zh-hint', (el) => el.classList.contains('hid'))), '点一下显示中文');
    await page.screenshot({ path: path.join(outDir, 'mc3-chunk-back.png') });
    await frame.click('button:has-text("用它说说你自己")');
    await frame.fill('.coach textarea', 'luck play big role for my plan');
    await frame.click('.coach button:has-text("说给 AI 朋友听")');
    await frame.waitForSelector('.coach .bubble', { timeout: 8000 });
    await frame.click('.coach button:has-text("存为我的例句")');
    await frame.waitForSelector('.coach .ok-text');
    await page.screenshot({ path: path.join(outDir, 'mc4-coach.png') });
    const firstId = await frame.evaluate(() => {
      // 当前卡片对应的词条：有自己写的句子的那个
      return [...window.__mockdb.values()].filter((v) => v.contexts && v.contexts.some((c) => c.own)).map((v) => v.id)[0];
    });
    assert(firstId, '自己写的句子存为例句');
    await frame.click('.rate.r3');
    const rated = await waitFor(async () => (await docs()).find((d) => d.kind === 'chunk' && (d.log || []).some((x) => x.m === 'meet')));
    assert(rated, `语块复习记录（方式：再遇见）保存了：${rated && rated.word}`);
    await frame.click('button[aria-label="结束复习"]');

    console.log('读故事');
    await frame.click('button:has-text("写一个故事")');
    await frame.waitForSelector('.story-body .story-chunk', { timeout: 8000 });
    await frame.click('.story-body .story-chunk');
    await frame.waitForSelector('.chunk-head .t');
    await page.screenshot({ path: path.join(outDir, 'mc5-story.png') });
    await frame.click('button:has-text("读完了")');
    const storied = await waitFor(async () => (await docs()).filter((d) => (d.contexts || []).some((c) => c.story)).length >= 2);
    assert(storied, '故事里的句子存为语块的例句');
    await frame.click('button[aria-label="返回"]');

    console.log('用 Claude 补全电脑上没有释义的词');
    await frame.click('.tab:has-text("同步与设置")');
    await frame.click('button:has-text("补全")');
    const filled = await waitFor(async () => {
      const f = await byKey('fortune');
      const u = await byKey('ubiquitous');
      return f && u && f.ai.status === 'done' && u.ai.status === 'done' ? { f, u } : null;
    }, 20000);
    assert(filled && filled.f.zh.includes('（手机）') && filled.f.chunks.length === 1, '电脑上加的词用 Claude 补上了释义和推荐语块');
    const roles = (await docs()).filter((d) => d.key === 'chunk:play a role in').length;
    assert(roles === 1, '原句里的语块已经有了，没有重复加');
    await page.screenshot({ path: path.join(outDir, 'mc6-settings.png') });

    console.log('同步回电脑');
    await frame.click('button.sync-chip');
    const desk = await waitFor(() => app.evaluate(() => {
      const s = global.__cd.store;
      const role = s.getByKey('chunk:play a role in');
      const mind = s.getByKey("chunk:make up one's mind");
      const reviewed = s.list().filter((w) => w.kind === 'chunk' && (w.log || []).length).length;
      const stories = s.list().filter((w) => (w.contexts || []).some((c) => c.story)).length;
      return role && mind && reviewed && stories ? { role: role.origin, parent: role.parentId, scene: Boolean(mind.scene), reviewed, stories, nc: global.__cd.service.stats().today.nc } : null;
    }), 20000);
    assert(desk && desk.role === 'context' && desk.scene, '手机上加的语块到了电脑（含情景练习）');
    assert(desk.reviewed >= 1 && desk.nc >= 1, '手机上的语块复习计入电脑（新学语块单独计数）');
    assert(desk.stories >= 2, '故事例句也同步到了电脑');
  } finally {
    const errs = logs.filter((l) => /pageerror|\[error\]/.test(l) && !/404/.test(l));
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
