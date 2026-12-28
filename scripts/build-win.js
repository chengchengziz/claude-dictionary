/**
 * 打包电脑版：dist/ClaudeDictionary/（解压就能安装）和 dist/ClaudeDictionary-<版本>-x64.zip
 *
 *   node/node.exe                 这台电脑上的 Node.js（有 OpenJS 基金会的数字签名，复制后签名不变，“智能应用控制”放行）
 *   app/                          生词本程序：src、生产依赖（node_modules）、WebView2 组件（微软签名）
 *   resources/                    离线词典、图标、浏览器扩展
 *   install.ps1、安装生词本.cmd    安装到 %LOCALAPPDATA%\Programs\ClaudeDictionary 并创建快捷方式
 *   uninstall.ps1                 卸载（“应用和功能”里也能卸载）
 *
 * 不再用 Electron：它的程序没有签名，2026-10-20 起被“智能应用控制”拦截。
 * 用法：npm run dist
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const OUT = path.join(ROOT, 'dist', 'ClaudeDictionary');
const ZIP = path.join(ROOT, 'dist', `ClaudeDictionary-${pkg.version}-x64.zip`);

function copy(from, to, filter = () => true) {
  const st = fs.statSync(from);
  if (st.isDirectory()) {
    if (!filter(from, true)) return;
    fs.mkdirSync(to, { recursive: true });
    for (const name of fs.readdirSync(from)) copy(path.join(from, name), path.join(to, name), filter);
  } else if (filter(from, false)) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
  }
}

/** PowerShell 5.1 要“带 BOM 的 UTF-8 + CRLF”才能正确读中文 */
function writePs1(from, to) {
  const text = fs.readFileSync(from, 'utf8').replace(/^﻿/, '').replace(/\r?\n/g, '\r\n');
  fs.writeFileSync(to, `﻿${text}`);
}

function signature(file) {
  try {
    return execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `(Get-AuthenticodeSignature '${file.replace(/'/g, "''")}').Status`], { windowsHide: true }).toString().trim();
  } catch {
    return 'Unknown';
  }
}

/** 生产依赖（递归），返回包所在的文件夹 */
function prodDeps() {
  const seen = new Map();
  const visit = (name, fromDir) => {
    if (seen.has(name)) return;
    let dir = null;
    for (let d = fromDir; ; d = path.dirname(d)) {
      const cand = path.join(d, 'node_modules', name);
      if (fs.existsSync(path.join(cand, 'package.json'))) { dir = cand; break; }
      if (path.dirname(d) === d) break;
    }
    if (!dir) throw new Error(`找不到依赖 ${name}，先运行 npm install`);
    seen.set(name, dir);
    const p = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    for (const dep of Object.keys(p.dependencies || {})) visit(dep, dir);
  };
  for (const dep of Object.keys(pkg.dependencies || {})) visit(dep, ROOT);
  return seen;
}

function main() {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.rmSync(ZIP, { force: true });
  fs.mkdirSync(OUT, { recursive: true });

  // Node.js 运行时
  const nodeExe = process.execPath;
  const sig = signature(nodeExe);
  if (sig !== 'Valid') console.warn(`⚠ ${nodeExe} 的签名状态是 ${sig}，装到开着“智能应用控制”的电脑上可能被拦截`);
  copy(nodeExe, path.join(OUT, 'node', 'node.exe'));
  for (const extra of ['LICENSE']) {
    const f = path.join(path.dirname(nodeExe), extra);
    if (fs.existsSync(f)) copy(f, path.join(OUT, 'node', extra));
  }

  // 程序
  const app = path.join(OUT, 'app');
  const runtime = { name: pkg.name, productName: pkg.productName, version: pkg.version, description: pkg.description, license: pkg.license, dependencies: pkg.dependencies };
  fs.mkdirSync(app, { recursive: true });
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify(runtime, null, 2));
  fs.writeFileSync(path.join(app, 'packaged.json'), JSON.stringify({ version: pkg.version, builtAt: new Date().toISOString(), node: process.version }, null, 2));
  for (const dir of ['main', 'desktop', 'renderer', 'shared']) copy(path.join(ROOT, 'src', dir), path.join(app, 'src', dir));
  writePs1(path.join(ROOT, 'src', 'desktop', 'shell.ps1'), path.join(app, 'src', 'desktop', 'shell.ps1'));
  copy(path.join(ROOT, 'vendor', 'webview2'), path.join(app, 'vendor', 'webview2'));
  for (const [name, dir] of prodDeps()) {
    // uiohook-napi 只要 Windows x64 的预编译文件
    copy(dir, path.join(app, 'node_modules', name), (f, isDir) => {
      const rel = path.relative(dir, f).split(path.sep);
      if (rel[0] === 'node_modules') return false;
      if (name === 'uiohook-napi' && rel[0] === 'prebuilds' && rel[1] && rel[1] !== 'win32-x64') return false;
      if (name === 'uiohook-napi' && ['src', 'libuiohook', 'build'].includes(rel[0])) return false;
      return isDir || !/\.(md|map|ts|cc|h|c|gyp)$/i.test(f) || /LICENSE/i.test(f);
    });
  }

  // 资源
  const res = path.join(OUT, 'resources');
  for (const f of ['ecdict.dat', 'ecdict.idx.json', 'common.json', 'LICENSE-ECDICT.txt']) copy(path.join(ROOT, 'resources', 'dict', f), path.join(res, 'dict', f));
  copy(path.join(ROOT, 'resources', 'icons'), path.join(res, 'icons'), (f, isDir) => isDir || /\.(ico|png)$/i.test(f));
  copy(path.join(ROOT, 'extension'), path.join(res, 'extension'));

  // 安装 / 卸载
  writePs1(path.join(__dirname, 'install.ps1'), path.join(OUT, 'install.ps1'));
  writePs1(path.join(__dirname, 'uninstall.ps1'), path.join(OUT, 'uninstall.ps1'));
  // 在压缩包里直接双击 cmd 时，Windows 只把这一个文件解压到临时文件夹，找不到 install.ps1：提示先解压。
  // cmd 读 UTF-8 中文会把行切乱，所以 cmd 文件里只放英文字符，提示交给 PowerShell 显示（-EncodedCommand 是 base64）
  const tip = [
    '',
    '请先解压再安装：右键压缩包，选“全部解压缩”，然后双击解压出来的文件夹里的“安装生词本.cmd”。',
    '这台电脑已经装好了生词本的话，不用再装，双击桌面上的“生词本”就能打开。',
    '',
  ].reduce((ps, s) => `${ps}; Write-Host '${s}'`, "$ProgressPreference = 'SilentlyContinue'");
  const cmd = [
    '@echo off',
    'if not exist "%~dp0install.ps1" (',
    `  powershell -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(tip, 'utf16le').toString('base64')}`,
    '  pause',
    '  exit /b 1',
    ')',
    'powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"',
    'echo.',
    'pause',
  ];
  fs.writeFileSync(path.join(OUT, '安装生词本.cmd'), `${cmd.join('\r\n')}\r\n`);

  // 压缩：Windows 自带的 tar（bsdtar）可以直接打 zip；不能用 Git 带的 GNU tar（它把 C: 当成远程主机）
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  execFileSync(tar, ['-a', '-c', '-f', ZIP, '-C', path.dirname(OUT), path.basename(OUT)], { windowsHide: true });
  const size = (p) => {
    let n = 0;
    const walk = (f) => { const s = fs.statSync(f); if (s.isDirectory()) fs.readdirSync(f).forEach((x) => walk(path.join(f, x))); else n += s.size; };
    walk(p);
    return n;
  };
  console.log(`打包完成：${path.relative(ROOT, OUT)}（${(size(OUT) / 1048576).toFixed(0)} MB），${path.relative(ROOT, ZIP)}（${(fs.statSync(ZIP).size / 1048576).toFixed(0)} MB）`);
  console.log(`Node.js ${process.version}，签名：${sig}`);
}

main();
