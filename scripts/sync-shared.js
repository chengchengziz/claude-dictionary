/**
 * 把共用模块 src/shared/chunk-match.js 复制到浏览器扩展，并内嵌进手机版页面（Artifact 只能是一个 HTML）。
 *
 *   node scripts/sync-shared.js          同步
 *   node scripts/sync-shared.js --check  只检查是否已同步（单元测试里用），没同步时退出码 1
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'src', 'shared', 'chunk-match.js');
const EXT = path.join(ROOT, 'extension', 'chunk-match.js');
const MOBILE = path.join(ROOT, 'mobile', 'index.html');
const START = '<!-- @shared:chunk-match:start（由 npm run sync:shared 从 src/shared/chunk-match.js 生成，不要直接改） -->';
const END = '<!-- @shared:chunk-match:end -->';

function expected() {
  const src = fs.readFileSync(SRC, 'utf8').replace(/\r\n/g, '\n');
  const ext = `// 自动生成：复制自 src/shared/chunk-match.js（npm run sync:shared），不要直接改这个文件\n${src}`;
  const html = fs.readFileSync(MOBILE, 'utf8').replace(/\r\n/g, '\n');
  const a = html.indexOf(START);
  const b = html.indexOf(END);
  if (a < 0 || b < a) throw new Error(`mobile/index.html 里找不到 ${START} … ${END} 标记`);
  const block = `${START}\n<script>\n${src.trim()}\n</script>\n${END}`;
  const mobile = html.slice(0, a) + block + html.slice(b + END.length);
  return { ext, mobile, html };
}

function main() {
  const check = process.argv.includes('--check');
  const { ext, mobile, html } = expected();
  const curExt = fs.existsSync(EXT) ? fs.readFileSync(EXT, 'utf8').replace(/\r\n/g, '\n') : '';
  const stale = [];
  if (curExt !== ext) stale.push('extension/chunk-match.js');
  if (html !== mobile) stale.push('mobile/index.html');
  if (check) {
    if (stale.length) {
      console.error(`没有同步：${stale.join('、')}。请运行 npm run sync:shared`);
      process.exit(1);
    }
    console.log('共用模块已同步');
    return;
  }
  if (curExt !== ext) fs.writeFileSync(EXT, ext);
  if (html !== mobile) fs.writeFileSync(MOBILE, mobile);
  console.log(stale.length ? `已同步：${stale.join('、')}` : '已经是最新的');
}

if (require.main === module) main();

module.exports = { expected };
