/**
 * 浏览器扩展联调：启动桌面软件（假 OpenAI 接口）+ 用本机 Edge/Chrome 加载扩展，
 * 在测试网页上：正在学的词和语块被标出来 → 鼠标停上去看意思 → 记下“又遇到” →
 * 划词查词卡片 → 语境释义 → 加入生词本 → 划选短语存为语块 → 整句翻译 → 找语块，并截图。
 *
 * 用法：node test/e2e/extension.js [截图目录] [msedge|chrome]
 */
const { chromium } = require('playwright-core');
const { launchDesktop, removeDir } = require('./desktop');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const mock = require('../mock-openai');

const ROOT = path.join(__dirname, '..', '..');
const EXT = path.join(ROOT, 'extension');

const PAGE = `<!doctype html><html lang="en" data-cd-test="1"><head><meta charset="utf-8"><title>Test Article</title>
<style>body{font:18px/1.7 Georgia,serif;max-width:720px;margin:60px auto;color:#222}</style></head><body>
<h1>The Science of Luck</h1>
<p id="p1">Researchers argue that serendipity plays a surprisingly large role in scientific discovery. Smartphones have become ubiquitous in modern society, and they changed how we search for information.</p>
<p id="p2">The new algorithm was running much faster than expected, which marks a paradigm shift in the field.</p>
<p id="p3">In <em>many</em> labs, chance <b>played</b> a key <i>role</i> in progress.</p>
</body></html>`;

function assert(cond, msg) {
  if (!cond) throw new Error(`断言失败：${msg}`);
  console.log(`  ✓ ${msg}`);
}

async function selectText(page, pid, text) {
  return page.evaluate(({ pid, text }) => {
    const p = document.getElementById(pid);
    const node = p.firstChild;
    const i = node.textContent.indexOf(text);
    const r = document.createRange();
    r.setStart(node, i);
    r.setEnd(node, i + text.length);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    const rect = r.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, right: rect.right, bottom: rect.bottom };
  }, { pid, text });
}

async function textCenter(page, pid, text) {
  return page.evaluate(({ pid, text }) => {
    const node = document.getElementById(pid).firstChild;
    const i = node.textContent.indexOf(text);
    const r = document.createRange();
    r.setStart(node, i);
    r.setEnd(node, i + text.length);
    const rect = r.getClientRects()[0];
    return { x: rect.left + Math.min(rect.width / 2, 60), y: rect.top + rect.height / 2 };
  }, { pid, text });
}

async function main() {
  const outDir = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'cd-ext-shots'));
  const channel = process.argv[3] || 'msedge';
  fs.mkdirSync(outDir, { recursive: true });

  const { server: mockServer, port: mockPort } = await mock.start(0, { delayMs: 150 });
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-data-'));
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ ai: { baseURL: `http://127.0.0.1:${mockPort}/v1`, apiKeyEnc: `plain:${Buffer.from('test-key').toString('base64')}` } }));
  const desk = await launchDesktop({ userData, show: false });

  // 电脑版就在这个测试进程里运行：app.evaluate(fn, 参数) 直接调用 fn（和以前 Electron 测试的写法兼容）

  const app = { evaluate: async (fn, arg) => fn({}, arg), close: () => desk.close() };
  // 正在学的一个语块和一个单词：网页上应该被标出来
  await app.evaluate(() => {
    global.__cd.service.addChunk({ text: 'play a role in' });
    global.__cd.service.addTerms(['algorithm']);
  });

  const site = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(PAGE);
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const siteUrl = `http://localhost:${site.address().port}/article.html`;

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-browser-'));
  const ctx = await chromium.launchPersistentContext(profile, {
    channel,
    headless: false,
    viewport: { width: 1100, height: 760 },
    // 测试窗口放到屏幕外：真鼠标碰不到它（否则真鼠标的移动会打乱“鼠标停在语块上”的测试），也不挡着用电脑的人；
    // 看不见的窗口也算“可见”，悬停、计时器照常工作
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-first-run', '--no-default-browser-check', '--window-position=-12000,-12000', '--disable-features=CalculateNativeWinOcclusion', '--disable-backgrounding-occluded-windows'],
  });
  const logs = [];
  try {
    let [sw] = ctx.serviceWorkers();
    if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 });
    const extId = sw.url().split('/')[2];
    // 电脑上可能还开着正式安装的生词本（占着默认端口），让扩展连这次测试的实例
    await sw.evaluate((p) => chrome.storage.local.set({ cdPort: p }), await app.evaluate(() => global.__cd.server.port));
    assert(extId === 'oeffdeglnjanclbblnklphjjiakaaekl', `扩展已加载，ID 固定为 ${extId}`);

    const page = await ctx.newPage();
    page.on('console', (m) => logs.push(`[page] ${m.text()}`));
    page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
    await page.goto(siteUrl);

    console.log('网页上标出正在学的词和语块');
    await page.waitForFunction(() => document.documentElement.dataset.cdHits, null, { timeout: 8000 });
    const hits = await page.evaluate(() => document.documentElement.dataset.cdHits.split(',').map(Number));
    assert(hits[0] === 2, `语块标出 ${hits[0]} 处（plays a surprisingly large role in，以及跨了 <b>、<i> 标签的 played a key role in）`);
    assert(hits[1] === 1, `单词标出 ${hits[1]} 处（algorithm）`);
    const registry = await page.evaluate(() => {
      const c = CSS.highlights && CSS.highlights.get('cd-chunk');
      return c ? c.size : -1;
    });
    logs.push(`[test] 主页面看到的 cd-chunk 高亮数：${registry}`);
    await page.screenshot({ path: path.join(outDir, 'e0-highlight.png') });

    const pt = await textCenter(page, 'p1', 'plays a surprisingly large role in');
    await page.mouse.move(pt.x - 30, pt.y + 40);
    await page.waitForTimeout(150);
    await page.mouse.move(pt.x, pt.y);
    await page.waitForTimeout(150);
    await page.mouse.move(pt.x + 1, pt.y);
    await page.waitForSelector('cd-dict-root >> .tip', { timeout: 5000 });
    const tipText = await page.textContent('cd-dict-root >> .tip');
    assert(tipText.includes('play a role in') && tipText.includes('语块'), '鼠标停在语块上显示意思');
    await page.screenshot({ path: path.join(outDir, 'e0b-tip.png') });
    await page.mouse.move(10, 10);

    // 记下“又遇到”：网页上的句子存为语块的新例句
    let seen = null;
    for (let i = 0; i < 30 && !(seen && seen.seen); i++) {
      seen = await app.evaluate(() => {
        const c = global.__cd.store.getByKey('chunk:play a role in');
        return c && { seen: c.seen || 0, ctx: (c.contexts || []).map((x) => x.text), url: (c.contexts[0] || {}).url };
      });
      if (!seen.seen) await page.waitForTimeout(200);
    }
    assert(seen.seen === 1 && seen.ctx[0].includes('serendipity plays a surprisingly large role') && seen.url.includes('/article.html'), '网页上遇到的句子存为语块的新例句');

    console.log('划词：ubiquitous');
    const r1 = await selectText(page, 'p1', 'ubiquitous');
    await page.mouse.move(r1.x, r1.y);
    await page.mouse.up(); // 内容脚本监听 mouseup
    await page.dispatchEvent('#p1', 'mouseup', { button: 0 });
    await page.waitForSelector('cd-dict-root >> .fab', { timeout: 5000 });
    await page.screenshot({ path: path.join(outDir, 'e1-icon.png') });
    await page.click('cd-dict-root >> .fab');
    await page.waitForSelector('cd-dict-root >> .card .foot', { timeout: 8000 });
    await page.waitForTimeout(1500); // 等语境释义流式输出
    await page.screenshot({ path: path.join(outDir, 'e2-card.png') });
    const cardText = await page.textContent('cd-dict-root >> .card');
    assert(cardText.includes('无所不在'), '卡片显示了离线词典释义');
    assert(cardText.includes('释义：'), '卡片显示了 AI 语境释义');
    assert(cardText.includes('Smartphones have become ubiquitous'), '自动截取了原句');

    await page.click('cd-dict-root >> .card .btn.primary');
    await page.waitForSelector('cd-dict-root >> .card .ok', { timeout: 5000 });
    await page.screenshot({ path: path.join(outDir, 'e3-added.png') });
    const entry = await app.evaluate(() => {
      const e = global.__cd.store.getByKey('ubiquitous');
      return e && { word: e.word, ctx: e.contexts[0] };
    });
    assert(entry && entry.ctx && entry.ctx.url.includes('/article.html') && entry.ctx.source === 'Test Article', '生词连同原句、出处网页一起存进了桌面软件');
    await page.waitForFunction(() => document.documentElement.dataset.cdHits.split(',')[1] === '2', null, { timeout: 8000 });
    assert(true, '新加的词马上在网页上标出来');

    console.log('划选短语：存为语块');
    await page.keyboard.press('Escape');
    const r2 = await selectText(page, 'p2', 'paradigm shift');
    await page.mouse.move(r2.x, r2.y);
    await page.dispatchEvent('#p2', 'mouseup', { button: 0 });
    await page.click('cd-dict-root >> .fab');
    await page.waitForSelector('cd-dict-root >> .card .foot .btn.primary', { timeout: 8000 });
    const btnText = await page.textContent('cd-dict-root >> .card .foot .btn.primary');
    assert(btnText.includes('存为语块'), '短语的按钮是“存为语块”');
    await page.click('cd-dict-root >> .card .foot .btn.primary');
    await page.waitForSelector('cd-dict-root >> .card .ok', { timeout: 5000 });
    await page.screenshot({ path: path.join(outDir, 'e3b-chunk-added.png') });
    const chunk = await app.evaluate(() => {
      const e = global.__cd.store.getByKey('chunk:paradigm shift');
      return e && { kind: e.kind, ctx: (e.contexts[0] || {}).text };
    });
    assert(chunk && chunk.kind === 'chunk' && chunk.ctx.includes('marks a paradigm shift'), '短语连同原句存为语块');

    console.log('划词：整句翻译 + 找语块');
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      const p = document.getElementById('p1');
      const r = document.createRange();
      r.selectNodeContents(p);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
    });
    await page.dispatchEvent('#p1', 'mouseup', { button: 0 });
    await page.click('cd-dict-root >> .fab');
    await page.waitForSelector('cd-dict-root >> .card .ai', { timeout: 5000 });
    await page.waitForSelector('cd-dict-root >> .card .chunks .btn', { timeout: 8000 });
    await page.click('cd-dict-root >> .card .chunks .btn');
    await page.waitForSelector('cd-dict-root >> .card .chunk-row', { timeout: 8000 });
    await page.click('cd-dict-root >> .card .chunk-row .btn');
    await page.waitForSelector('cd-dict-root >> .card .chunk-row .ok', { timeout: 5000 });
    const rowText = await page.textContent('cd-dict-root >> .card .chunk-row');
    assert(rowText.includes('play a role in') && /已在学|已加入/.test(rowText), '整句里找到的语块可以一键加入');
    await page.screenshot({ path: path.join(outDir, 'e4-translate.png') });

    console.log('右键“在生词本中查询”');
    const activeTab = () => sw.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0].id);
    await page.keyboard.press('Escape');
    await page.waitForSelector('cd-dict-root >> .card', { state: 'detached', timeout: 3000 }).catch(() => {});
    await page.bringToFront();
    await selectText(page, 'p1', 'ubiquitous');
    await sw.evaluate(({ id }) => menuLookup({ menuItemId: 'cd-lookup', selectionText: 'ubiquitous', frameId: 0 }, { id }), { id: await activeTab() });
    await page.waitForSelector('cd-dict-root >> .card:has-text("无所不在")', { timeout: 8000 });
    assert(true, '网页里有扩展的脚本：直接在网页上弹出查词卡片');
    await page.waitForTimeout(800);
    assert(!(await desk.popup.evaluate(() => document.body.innerText.includes('ubiquitous'))), '这时不会再弹出电脑版');
    // 没有扩展脚本的页面（PDF、扩展重新加载之前就开着的网页等）：电脑版在鼠标旁边弹出查词，自动查好
    const bare = await ctx.newPage();
    await bare.goto('data:text/html,<p>serendipity</p>');
    await bare.bringToFront();
    await sw.evaluate(({ id }) => menuLookup({ menuItemId: 'cd-lookup', selectionText: 'serendipity', frameId: 0 }, { id }), { id: await activeTab() });
    await desk.popup.waitForFunction(() => document.body.innerText.includes('serendipity'), null, { timeout: 8000 });
    const popText = await desk.popup.evaluate(() => document.body.innerText);
    assert(/意外|偶然|机缘/.test(popText), '网页里用不了扩展脚本时，电脑版弹窗自动查好选中的词');
    await bare.close();

    console.log('工具栏弹窗');
    const pop = await ctx.newPage();
    await pop.goto(`chrome-extension://${extId}/popup.html`);
    await pop.waitForSelector('#online:not([hidden])', { timeout: 8000 });
    await pop.waitForTimeout(500);
    await pop.screenshot({ path: path.join(outDir, 'e5-popup.png'), fullPage: true });
    const total = await pop.textContent('#total');
    assert(Number(total) >= 1, `弹窗显示生词数 ${total}`);
    assert(await pop.isChecked('#highlight'), '弹窗里有“在网页上标出”开关，默认打开');

    console.log('关掉标注');
    await pop.uncheck('#highlight');
    await page.bringToFront();
    await page.waitForFunction(() => !CSS.highlights.has('cd-chunk') || CSS.highlights.get('cd-chunk').size === 0, null, { timeout: 5000 }).catch(() => {});
    const off = await sw.evaluate(() => chrome.storage.sync.get('highlight'));
    assert(off.highlight === false, '关掉后设置已保存');
  } finally {
    if (logs.length) fs.writeFileSync(path.join(outDir, 'ext-logs.txt'), logs.join('\n'));
    await ctx.close().catch(() => {});
    await app.close().catch(() => {});
    site.close();
    mockServer.close();
    for (const d of [userData, profile]) removeDir(d);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
