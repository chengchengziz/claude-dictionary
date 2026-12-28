#!/usr/bin/env node
// 生成软件图标（PNG / ICO）、托盘图标、扩展图标。用 resvg 把 SVG 渲染成 PNG。
const fs = require('fs');
const path = require('path');
const { Resvg } = require('@resvg/resvg-js');

const ROOT = path.join(__dirname, '..');

const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#5865f2"/>
      <stop offset="1" stop-color="#7c4ddb"/>
    </linearGradient>
  </defs>
  <rect x="8" y="8" width="240" height="240" rx="56" fill="url(#bg)"/>
  <path d="M46 82 Q86 64 124 84 L124 200 Q86 182 46 196 Z" fill="#ffffff"/>
  <path d="M132 84 Q170 64 210 82 L210 196 Q170 182 132 200 Z" fill="#eef0ff"/>
  <g stroke="#6b5be6" stroke-width="8" stroke-linecap="round" opacity="0.55">
    <path d="M66 110 Q86 103 106 111"/>
    <path d="M66 134 Q86 127 106 135"/>
    <path d="M66 158 Q80 153 94 157"/>
    <path d="M150 111 Q170 103 190 110"/>
    <path d="M150 135 Q170 127 190 134"/>
  </g>
  <path d="M196 30 L203 50 L223 57 L203 64 L196 84 L189 64 L169 57 L189 50 Z" fill="#ffd25e"/>
</svg>`;

// 托盘图标：小尺寸下去掉细节，只保留书本轮廓
const TRAY_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <rect x="1" y="1" width="30" height="30" rx="8" fill="#5b5fe6"/>
  <path d="M5.5 10 Q10.5 8 15 10.5 L15 25 Q10.5 23 5.5 24.5 Z" fill="#ffffff"/>
  <path d="M17 10.5 Q21.5 8 26.5 10 L26.5 24.5 Q21.5 23 17 25 Z" fill="#e3e6ff"/>
</svg>`;

function png(svg, size) {
  return new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();
}

function ico(svg, sizes) {
  const images = sizes.map((s) => ({ s, data: png(svg, s) }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const dir = Buffer.alloc(16 * images.length);
  let offset = 6 + dir.length;
  images.forEach(({ s, data }, i) => {
    const o = i * 16;
    dir.writeUInt8(s >= 256 ? 0 : s, o);
    dir.writeUInt8(s >= 256 ? 0 : s, o + 1);
    dir.writeUInt8(0, o + 2);
    dir.writeUInt8(0, o + 3);
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(data.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += data.length;
  });
  return Buffer.concat([header, dir, ...images.map((x) => x.data)]);
}

function write(rel, buf) {
  const file = path.join(ROOT, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  console.log(`${rel} (${buf.length} bytes)`);
}

write('resources/icons/icon.svg', Buffer.from(ICON_SVG));
write('resources/icons/icon.png', png(ICON_SVG, 512));
write('resources/icons/icon.ico', ico(ICON_SVG, [16, 24, 32, 48, 64, 128, 256]));
write('resources/icons/tray.png', png(TRAY_SVG, 16));
write('resources/icons/tray@2x.png', png(TRAY_SVG, 32));
write('src/renderer/assets/icon.png', png(ICON_SVG, 64));
for (const s of [16, 32, 48, 128]) write(`extension/icons/icon${s}.png`, png(s <= 32 ? TRAY_SVG : ICON_SVG, s));
