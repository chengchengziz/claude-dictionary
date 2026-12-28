/**
 * 端到端冒烟测试：启动真实的电脑版（Node 后台 + WebView2 窗口，临时数据目录 + 假 OpenAI 接口），
 * 走一遍添加生词 → 详情 → 复习 → 统计 → 设置 → 划词弹窗 → 扩展接口，并截图。
 *
 * 用法：node test/e2e/smoke.js [截图目录]
 */
const { launchDesktop, removeDir } = require('./desktop');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');
const mock = require('../mock-openai');

const ROOT = path.join(__dirname, '..', '..');
const EXT_ORIGIN = 'chrome-extension://oeffdeglnjanclbblnklphjjiakaaekl';

function assert(cond, msg) {
  if (!cond) throw new Error(`断言失败：${msg}`);
  console.log(`  ✓ ${msg}`);
}

/** 从测试进程外面调 user32：像任务栏那样给窗口发消息、挪窗口 */
function user32(signature, call) {
  const script = `$ProgressPreference = 'SilentlyContinue'; Add-Type -Name W -Namespace CdTest -MemberDefinition '[DllImport("user32.dll")] public static extern ${signature};'; [void][CdTest.W]::${call}`;
  execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, stdio: 'ignore' });
}
const postMessage = (hwnd, msg) => user32('bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l)', `PostMessage([IntPtr]${hwnd}, ${msg}, [IntPtr]::Zero, [IntPtr]::Zero)`);
// SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE
const moveWindow = (hwnd, x, y) => user32('bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f)', `SetWindowPos([IntPtr]${hwnd}, [IntPtr]::Zero, ${x}, ${y}, 0, 0, 0x15)`);

async function main() {
  const outDir = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'cd-shots'));
  fs.mkdirSync(outDir, { recursive: true });
  const { server, port, calls } = await mock.start(0, { delayMs: 250 });
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-data-'));
  fs.writeFileSync(
    path.join(userData, 'settings.json'),
    JSON.stringify({ ai: { baseURL: `http://127.0.0.1:${port}/v1`, apiKeyEnc: `plain:${Buffer.from('test-key').toString('base64')}` } }),
  );

  const logs = [];
  const desk = await launchDesktop({ userData });
  const cd = desk.ctx;
  const shot = async (page, name) => {
    await page.screenshot({ path: path.join(outDir, `${name}.png`) });
    console.log(`  📸 ${name}.png`);
  };

  try {
    const win = desk.main;
    win.on('console', (m) => logs.push(`[console.${m.type()}] ${m.text()}`));
    win.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
    await win.waitForSelector('.shell', { timeout: 15000 });
    // 主窗口挪到屏幕外再测：屏幕上的窗口被用电脑的人的其他窗口完全盖住时 WebView2 不出新画面，截图、等待会超时；
    // 屏幕外照常绘制，也不挡人
    moveWindow((await cd.shell.call({ cmd: 'state' })).mainHwnd, -12000, -12000);
    // 窗口在后台时动画会被节流，截图前关掉过渡动画，免得截到半截状态
    await win.addStyleTag({ content: '*{transition:none!important}' });
    await win.waitForTimeout(500);
    await shot(win, '01-empty');

    console.log('窗口');
    let st = await cd.shell.call({ cmd: 'state' });
    assert(st.mainVisible, '启动后主窗口真的显示出来了');
    postMessage(st.mainHwnd, 0x10);
    await win.waitForTimeout(800);
    st = await cd.shell.call({ cmd: 'state' });
    assert(!st.mainVisible && !cd.isQuitting(), '从任务栏关闭窗口只是缩到托盘，生词本还在运行');
    await cd.shell.call({ cmd: 'showMain' });
    st = await cd.shell.call({ cmd: 'state' });
    assert(st.mainVisible, '再打开时主窗口又显示出来');

    console.log('添加生词');
    await win.fill('.addbar textarea', 'ubiquitous, algorithm\nmitochondria, running');
    await win.keyboard.press('Enter');
    await win.waitForTimeout(400);
    await shot(win, '02-adding');
    await win.waitForFunction(() => document.querySelectorAll('table.words tbody tr').length === 4 && !document.querySelector('.ai-state .spinner'), null, { timeout: 15000 });
    await win.waitForTimeout(300);
    await shot(win, '03-words');
    const rows = await win.$$eval('table.words tbody tr .cell-word .w', (els) => els.map((e) => e.textContent.trim()));
    assert(rows.includes('run') && rows.includes('ubiquitous'), `表格里有 4 个词：${rows.join(', ')}`);

    console.log('详情');
    await win.click('table.words tbody tr:has-text("ubiquitous")');
    await win.waitForSelector('.drawer');
    await win.waitForTimeout(300);
    await shot(win, '04-detail');
    await win.keyboard.press('Escape');

    console.log('搜索 + 词典结果');
    await win.fill('#global-search', 'serendipity');
    await win.waitForTimeout(600);
    await shot(win, '05-search');
    await win.fill('#global-search', '');

    console.log('语块：输入短语存为语块');
    await win.fill('.addbar textarea', 'take into account');
    await win.keyboard.press('Enter');
    await win.waitForFunction(() => document.querySelector('.sidebar .nav-item:nth-child(2) .count') && document.querySelector('.sidebar .nav-item:nth-child(2) .count').textContent.trim() === '1', null, { timeout: 5000 });
    const wordRows = await win.$$eval('table.words tbody tr', (els) => els.length);
    assert(wordRows === 4, '短语不出现在单词表里（存为语块）');

    console.log('语块：单词详情里的推荐语块 → 学这个');
    await win.click('table.words tbody tr:has-text("ubiquitous")');
    await win.waitForSelector('.drawer .wc-item:has-text("become ubiquitous")');
    await win.waitForTimeout(200);
    await shot(win, '05b-word-chunks');
    await win.click('.drawer .wc-item:has-text("become ubiquitous") button:has-text("学这个")');
    await win.waitForSelector('.drawer .wc-item.link:has-text("become ubiquitous")', { timeout: 5000 });
    assert(true, '推荐语块加入学习，出现在“语块”里');
    await win.keyboard.press('Escape');

    console.log('语块本');
    await win.click('.sidebar .nav-item:has-text("语块")');
    await win.waitForSelector('table.words.chunks tbody tr');
    await win.waitForFunction(() => !document.querySelector('table.chunks .ai-state .spinner'), null, { timeout: 15000 });
    await win.waitForTimeout(300);
    await shot(win, '05c-chunks');
    const chunkRows = await win.$$eval('table.words.chunks tbody tr .cell-word .txt', (els) => els.map((e) => e.textContent.trim()));
    assert(chunkRows.includes('take into account') && chunkRows.includes('become ubiquitous'), `语块本里有 ${chunkRows.join(', ')}`);

    console.log('语块详情 + 用它说说你自己');
    await win.click('table.words.chunks tbody tr:has-text("take into account")');
    await win.waitForSelector('.chunk-drawer .coach textarea');
    await win.fill('.chunk-drawer .coach textarea', 'luck play big role for my major');
    await win.click('.chunk-drawer .coach button:has-text("说给 AI 朋友听")');
    await win.waitForSelector('.chunk-drawer .coach-res .bubble', { timeout: 10000 });
    await win.waitForTimeout(200);
    await shot(win, '05d-coach');
    const natural = await win.textContent('.chunk-drawer .coach-res .natural');
    assert(natural.includes('played a big role in'), 'AI 朋友给出地道说法');
    await win.click('.chunk-drawer .coach-res button:has-text("存为我的例句")');
    await win.waitForSelector('.chunk-drawer .ctx-item:has-text("Luck played a big role")', { timeout: 5000 });
    assert(true, '自己写的句子存为例句');
    await win.keyboard.press('Escape');

    console.log('复习：只复习语块');
    await win.click('.sidebar .nav-item:has-text("复习")');
    await win.waitForSelector('.review-home');
    await win.click('.seg button:has-text("只复习语块")');
    await win.waitForTimeout(400);
    await shot(win, '05e-review-chunks-home');
    await win.click('button:has-text("开始复习")');
    await win.waitForSelector('.chunk-card .stage-line');
    await win.waitForTimeout(300);
    await shot(win, '05f-chunk-meet-front');
    const stage = await win.textContent('.chunk-card .stage-line .chip');
    assert(stage.includes('再遇见'), '新语块用“再遇见”：在句子里先听懂');
    await win.keyboard.press('Space');
    await win.waitForSelector('.chunk-card .back .chunk-head');
    await win.waitForTimeout(300);
    await shot(win, '05g-chunk-meet-back');
    const blurred = await win.$eval('.chunk-card .zh-hint', (el) => !el.classList.contains('shown'));
    assert(blurred, '中文默认模糊，点一下才显示');
    await win.keyboard.press('c');
    await win.waitForSelector('.chunk-card .zh-hint.shown');
    await win.keyboard.press('3');
    await win.waitForTimeout(300);
    await win.keyboard.press('Escape');

    console.log('读故事');
    await win.waitForSelector('.story-card button:has-text("写一个故事")');
    await win.fill('.story-card input', '校园');
    await win.click('.story-card button:has-text("写一个故事")');
    await win.waitForSelector('.story-body .story-chunk', { timeout: 15000 });
    await win.click('.story-body .story-chunk');
    await win.waitForSelector('.story-pop');
    await win.waitForTimeout(300);
    await shot(win, '05h-story');
    await win.click('.story-foot button:has-text("读完了")');
    await win.waitForSelector('.story-foot .ok-text');
    assert(true, '故事读完，句子存为语块例句');
    await win.click('.session-top .icon-btn[title="返回"]');

    console.log('复习');
    await win.click('.sidebar .nav-item:has-text("复习")');
    await win.waitForSelector('.review-home');
    await win.click('.seg button:has-text("单词和语块")');
    await win.waitForTimeout(300);
    await shot(win, '06-review-home');
    await win.click('button:has-text("开始复习")');
    await win.waitForSelector('.flash');
    await win.waitForTimeout(300);
    await shot(win, '07-card-front');
    await win.keyboard.press('Space');
    await win.waitForSelector('.rate-row');
    await win.waitForTimeout(300);
    await shot(win, '08-card-back');
    await win.keyboard.press('3');
    await win.waitForTimeout(300);
    await win.keyboard.press('Space');
    await win.keyboard.press('1');
    await win.waitForTimeout(300);
    await win.keyboard.press('Escape');

    console.log('拼写模式');
    await win.click('.seg button:has-text("只复习单词")');
    await win.waitForTimeout(300);
    await win.click('.seg button:has-text("拼写")');
    await win.click('button:has-text("开始复习")');
    await win.waitForSelector('.spell-input input');
    await win.fill('.spell-input input', 'wrnog');
    await win.keyboard.press('Enter');
    await win.waitForTimeout(300);
    await shot(win, '09-spell');
    await win.keyboard.press('Escape');

    console.log('选择题');
    await win.click('.seg button:has-text("选择题")');
    await win.click('button:has-text("开始复习")');
    await win.waitForSelector('.choice');
    await win.waitForTimeout(400);
    await shot(win, '10-choice');
    await win.keyboard.press('Escape');

    console.log('统计');
    await win.click('.sidebar .nav-item:has-text("统计")');
    await win.waitForSelector('.stats-grid');
    await win.waitForTimeout(500);
    await shot(win, '11-stats');

    console.log('设置');
    await win.click('.sidebar .nav-item:has-text("设置")');
    await win.waitForSelector('.settings');
    await win.waitForTimeout(400);
    await shot(win, '12-settings');
    await win.click('button:has-text("测试")');
    await win.waitForTimeout(1200);
    const testText = await win.textContent('.settings');
    assert(testText.includes('连接成功'), '测试连接成功');

    console.log('划词弹窗');
    const popup = desk.popup;
    let shown = 0;
    cd.shell.on('shown', () => { shown++; });
    desk.capture('ubiquitous', { x: 700, y: 400 });
    popup.on('pageerror', (e) => logs.push(`[popup pageerror] ${e.message}`));
    popup.on('console', (m) => logs.push(`[popup console.${m.type()}] ${m.text()}`));
    await popup.waitForSelector('.head .word');
    await popup.waitForTimeout(400);
    await shot(popup, '13-popup-lookup');
    assert(shown >= 1, '弹窗已显示在鼠标旁边');

    desk.capture('Serendipity plays a surprisingly large role in scientific discovery.', { x: 760, y: 400 });
    await popup.waitForSelector('.source');
    await popup.waitForTimeout(1200);
    await shot(popup, '14-popup-translate');
    await popup.click('button:has-text("找出值得学的语块")');
    await popup.waitForSelector('.chunks-found .found');
    await popup.click('.chunks-found button:has-text("学这个")');
    await popup.waitForSelector('.chunks-found .in-book');
    await popup.waitForTimeout(200);
    await shot(popup, '14b-popup-sentence-chunks');
    assert(Boolean(cd.store.getByKey('chunk:play a role in')), '整句里找到的语块存下来了');
    await popup.click('.tok:has-text("Serendipity")');
    await popup.waitForTimeout(1200);
    await shot(popup, '15-popup-context');
    await popup.click('button:has-text("加入生词本")');
    await popup.waitForSelector('.in-book');
    await popup.waitForTimeout(300);
    await shot(popup, '16-popup-added');

    console.log('扩展接口');
    const portUsed = cd.server.port;
    const base = `http://127.0.0.1:${portUsed}`;
    const noOrigin = await fetch(`${base}/api/ping`);
    assert(noOrigin.status === 403, '没有扩展来源的请求被拒绝');
    const evil = await fetch(`${base}/api/ping`, { headers: { Origin: 'https://evil.example.com' } });
    assert(evil.status === 403, '普通网页来源被拒绝');
    const ping = await (await fetch(`${base}/api/ping`, { headers: { Origin: EXT_ORIGIN } })).json();
    assert(ping.ok && ping.aiReady, '扩展可以连接，AI 已就绪');
    const lk = await (await fetch(`${base}/api/lookup?q=ubiquitous`, { headers: { Origin: EXT_ORIGIN } })).json();
    assert(lk.entry && lk.entry.word === 'ubiquitous', '查词能识别已在生词本里的词');
    const add = await (
      await fetch(`${base}/api/words`, {
        method: 'POST',
        headers: { Origin: EXT_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ word: 'paradigm', context: 'This marks a paradigm shift in physics.', source: 'Test page', url: 'https://example.com/a' }),
      })
    ).json();
    assert(add.created && add.entry.word === 'paradigm', '扩展可以添加生词');
    const sse = await fetch(`${base}/api/explain`, {
      method: 'POST',
      headers: { Origin: EXT_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ word: 'paradigm', context: 'This marks a paradigm shift in physics.' }),
    });
    const sseText = await sse.text();
    assert(sseText.includes('"done":true'), '语境释义流式返回');
    const postJ = async (p, body) => (await fetch(`${base}${p}`, { method: 'POST', headers: { Origin: EXT_ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
    const addChunk = await postJ('/api/chunks', { text: 'make up my mind', context: 'I finally made up my mind to switch majors.', source: 'Blog', url: 'https://example.com/b', origin: 'select' });
    assert(addChunk.created && addChunk.entry.kind === 'chunk', '扩展可以把划选的短语存为语块');
    const wl = await postJ('/api/watchlist', {});
    assert(wl.items.some((x) => x.k === 'c' && x.t.includes('mind')) && wl.items.some((x) => x.k === 'w'), '扩展拿到正在学的词和语块');
    const enc = await postJ('/api/encounter', { items: [{ id: addChunk.entry.id, text: 'She made up her mind about the job offer yesterday.', url: 'https://example.com/c', title: 'News' }] });
    assert(enc.logged === 1, '网页上又遇到的语块记下了新句子');
    const ex = await postJ('/api/chunks/extract', { text: 'Serendipity plays a surprisingly large role in scientific discovery.' });
    assert(ex.chunks[0].base === 'play a role in', '扩展可以找出整句里的语块');

    await win.click('.sidebar .nav-item:has-text("生词本")');
    await win.waitForTimeout(1500);
    await shot(win, '17-words-final');

    cd.store.flush();
    const data = JSON.parse(fs.readFileSync(path.join(userData, 'vocab.json'), 'utf8'));
    const nWords = data.words.filter((w) => w.kind !== 'chunk').length;
    const nChunks = data.words.filter((w) => w.kind === 'chunk').length;
    assert(nWords === 6 && nChunks >= 4, `vocab.json 已保存 ${nWords} 个词、${nChunks} 个语块`);
    assert(data.stories && data.stories.length === 1, '故事保存了');
    console.log(`\nAI 请求次数：${calls.length}`);
  } finally {
    const errors = logs.filter((l) => /error|Error|异常|失败/.test(l));
    if (errors.length) {
      console.log('\n---- 日志中的错误 ----');
      for (const l of errors) console.log(l);
    }
    fs.writeFileSync(path.join(outDir, 'logs.txt'), logs.join('\n'));
    await desk.close().catch(() => {});
    server.close();
    removeDir(userData);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
