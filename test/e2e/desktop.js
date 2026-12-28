/**
 * 端到端测试用：在测试进程里启动电脑版（Node 后台 + PowerShell/WebView2 窗口外壳），
 * 再通过 WebView2 的调试端口连上主窗口和划词弹窗（Playwright connectOverCDP）。
 *
 *   const d = await launchDesktop({ userData });
 *   d.ctx    后台（和以前 Electron 测试里的 global.__cd 一样）
 *   d.main   主窗口页面，d.popup 划词弹窗页面（Playwright Page）
 *   await d.close()
 */
const { chromium } = require('playwright-core');
const fs = require('fs');
const net = require('net');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function launchDesktop({ userData, show = true } = {}) {
  const debugPort = await freePort();
  process.env.CD_USER_DATA = userData;
  process.env.CD_TEST = '1';
  process.env.CD_WEBVIEW2_DEBUG_PORT = String(debugPort);
  const { start } = require('../../src/desktop/app');
  const ctx = await start({ hidden: !show, argv: [] });
  if (!ctx) throw new Error('电脑版没有启动（已经有一份在运行？）');
  await ctx.shell.whenReady(40000);

  let browser = null;
  for (let i = 0; i < 100 && !browser; i++) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
    } catch {
      await sleep(200);
    }
  }
  if (!browser) throw new Error('连不上 WebView2 的调试端口');
  const pageOf = async (name) => {
    for (let i = 0; i < 150; i++) {
      for (const c of browser.contexts()) {
        for (const p of c.pages()) if (p.url().includes(`/ui/${name}`)) return p;
      }
      await sleep(100);
    }
    throw new Error(`没有找到窗口 ${name}`);
  };
  const main = await pageOf('index.html');
  const popup = await pageOf('popup.html');

  return {
    ctx,
    browser,
    main,
    popup,
    debugPort,
    /** 模拟一次划词（和真的按快捷键后一样的流程） */
    capture(text, point = { x: 900, y: 500 }) {
      ctx.capture.emit('text', { text, trigger: 'hotkey', point, t0: Date.now() });
    },
    async close() {
      try { await browser.close(); } catch { /* ignore */ }
      await ctx.quit();
      for (let i = 0; i < 50 && !ctx.shell.exited; i++) await sleep(100);
      await sleep(500); // WebView2 的进程稍后才完全退出
    },
  };
}

/** 删除测试用的临时数据（WebView2 的文件可能还被占用一会儿） */
function removeDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch (err) {
    console.log(`  （临时文件夹没删掉：${err.message}）`);
  }
}

module.exports = { launchDesktop, removeDir, sleep };
