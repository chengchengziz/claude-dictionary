/**
 * 桌面划词测试：在一个 Edge 测试窗口里选中单词，验证
 *   1. 快捷键取词（模拟 Ctrl+C）能拿到选中的词，并恢复原来的剪贴板
 *   2. 连按两次 Ctrl+C 会在鼠标旁边弹出查词窗口
 * 只有确认测试窗口在系统前台时才发送按键，避免按键落到你正在用的其他程序里。
 *
 * 用法：node test/e2e/capture.js [截图目录]
 */
const { chromium } = require('playwright-core');
const { execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launchDesktop, removeDir, sleep } = require('./desktop');

function assert(cond, msg) {
  if (!cond) throw new Error(`断言失败：${msg}`);
  console.log(`  ✓ ${msg}`);
}

/** Windows 真正的前台窗口属于哪个进程，返回它的命令行（用来确认是不是我们的测试浏览器） */
function foregroundCommandLine() {
  const ps =
    "Add-Type -Namespace W -Name U -MemberDefinition '[DllImport(\"user32.dll\")] public static extern System.IntPtr GetForegroundWindow(); [DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint p);'; $p = 0; [void][W.U]::GetWindowThreadProcessId([W.U]::GetForegroundWindow(), [ref]$p); (Get-CimInstance Win32_Process -Filter \"ProcessId=$p\").CommandLine";
  try {
    return execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 15000, windowsHide: true }).toString().trim();
  } catch {
    return '';
  }
}

async function main() {
  const outDir = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'cd-capture'));
  fs.mkdirSync(outDir, { recursive: true });
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-data-'));
  // 用一个不常用的快捷键，避免和平时用的生词本（Ctrl+Alt+Q）冲突
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ capture: { hotkey: 'Ctrl+Alt+Shift+F11' } }));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-browser-'));
  const desk = await launchDesktop({ userData, show: false });
  const cd = desk.ctx;
  const { uIOhook, UiohookKey: K } = require('uiohook-napi');
  let saved = false;
  let browser = null;
  try {
    assert(cd.capture.hookStarted, '全局键盘监听已启动');
    assert(Boolean(cd.capture.hotkey), '划词快捷键已识别（Ctrl+Alt+Shift+F11）');

    // 记下你原来的剪贴板（所有格式），测试结束后放回去；内容只留在窗口外壳进程里，不会打印出来
    await cd.shell.clipSave('test');
    saved = true;

    // 打开测试窗口并选中单词
    browser = await chromium.launchPersistentContext(profile, { channel: 'msedge', headless: false, viewport: { width: 640, height: 260 }, args: ['--no-first-run', '--no-default-browser-check'] });
    const page = browser.pages()[0] || (await browser.newPage());
    await page.setContent('<p id="p" style="font:20px sans-serif;margin:40px">Smartphones have become ubiquitous in modern society.</p>');
    await page.bringToFront();
    await sleep(800);
    const select = () => page.evaluate(() => {
      const t = document.getElementById('p').firstChild;
      const i = t.textContent.indexOf('ubiquitous');
      const r = document.createRange();
      r.setStart(t, i);
      r.setEnd(t, i + 10);
      const s = getSelection();
      s.removeAllRanges();
      s.addRange(r);
      return s.toString();
    });
    await select();
    const ours = () => foregroundCommandLine().includes(path.basename(profile));
    if (!ours()) {
      console.log('  ⚠ 测试窗口没能拿到系统前台焦点，跳过按键测试（避免按键发到其他程序）');
      return;
    }

    console.log('快捷键取词');
    await cd.shell.clipSetText('CLIP-ORIGINAL');
    const t0 = Date.now();
    const text = await cd.capture.copySelection();
    const after = await cd.shell.clipText();
    assert(text === 'ubiquitous', `模拟 Ctrl+C 取到了选中的词：${text}（${Date.now() - t0} ms）`);
    assert(after === 'CLIP-ORIGINAL', '取词后恢复了原来的剪贴板内容');

    console.log('连按两次 Ctrl+C');
    await select();
    if (!ours()) {
      console.log('  ⚠ 前台窗口已经不是测试窗口，跳过连按测试');
      return;
    }
    const got = new Promise((resolve) => {
      cd.capture.once('text', resolve);
      setTimeout(() => resolve(null), 3000);
    });
    const shown = new Promise((resolve) => {
      cd.shell.once('shown', resolve);
      setTimeout(() => resolve(null), 6000);
    });
    uIOhook.keyTap(K.C, [K.Ctrl]);
    await sleep(120);
    uIOhook.keyTap(K.C, [K.Ctrl]);
    const evt = await got;
    assert(evt && evt.trigger === 'double-copy' && evt.text === 'ubiquitous', `识别到连按两次 Ctrl+C，取到“${evt && evt.text}”`);
    const s = await shown;
    assert(Boolean(s), `查词弹窗显示出来了（按键到弹出 ${s ? Date.now() - s.t0 : '-'} ms 内）`);
    await desk.popup.waitForSelector('.head .word', { timeout: 5000 });
    const word = await desk.popup.textContent('.head .word');
    assert(word.trim() === 'ubiquitous', `弹窗里查的是“${word.trim()}”`);
    await desk.popup.screenshot({ path: path.join(outDir, 'c1-popup.png') });
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (saved) await cd.shell.clipRestore('test').catch(() => {});
    await desk.close().catch(() => {});
    removeDir(userData);
    removeDir(profile);
  }
}

main().then(() => process.exit(0)).catch((err) => {
  console.error(err);
  process.exit(1);
});
