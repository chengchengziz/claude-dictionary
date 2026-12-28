#!/usr/bin/env node
// 把 preact / preact/hooks / htm 的 ES 模块复制到 src/renderer/vendor，界面不需要打包工具
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'src', 'renderer', 'vendor');
fs.mkdirSync(OUT, { recursive: true });

const copy = (from, to, rewrite = (s) => s) => {
  const src = fs.readFileSync(path.join(ROOT, 'node_modules', from), 'utf8').replace(/\n\/\/# sourceMappingURL=.*$/m, '');
  fs.writeFileSync(path.join(OUT, to), rewrite(src));
  console.log(`${from} -> vendor/${to}`);
};

copy('preact/dist/preact.mjs', 'preact.mjs');
copy('preact/hooks/dist/hooks.mjs', 'hooks.mjs', (s) => s.replace(/from\s*"preact"/g, 'from"./preact.mjs"'));
copy('htm/dist/htm.mjs', 'htm.mjs');
// 设置页里“在手机上打开”的二维码（普通脚本，定义全局 qrcode）
copy('qrcode-generator/qrcode.js', 'qrcode.js');
