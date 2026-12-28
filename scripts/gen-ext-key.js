#!/usr/bin/env node
/**
 * 生成浏览器扩展的固定公钥（manifest.json 的 "key"），这样以“加载解压缩的扩展”方式安装时
 * 扩展 ID 是固定的，桌面软件只接受来自这个 ID 的请求。
 * 私钥写到 .cache/extension-key.pem（打包 .crx 时才需要，不要提交）。
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'der' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const key = publicKey.toString('base64');
const hex = crypto.createHash('sha256').update(publicKey).digest('hex').slice(0, 32);
const id = [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');

const cacheDir = path.join(__dirname, '..', '.cache');
fs.mkdirSync(cacheDir, { recursive: true });
fs.writeFileSync(path.join(cacheDir, 'extension-key.pem'), privateKey);

console.log(JSON.stringify({ id, key }, null, 2));
