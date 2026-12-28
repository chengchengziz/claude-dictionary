// 生词本扩展的后台：所有请求都经过这里转发给本机的生词本软件（127.0.0.1）。
// 一律用 POST：浏览器只在 POST 请求里带上扩展的 Origin，桌面软件靠它确认请求来自本扩展。
const PORTS = [47921, 47922, 47923, 47924, 47925];
const DEFAULTS = { mode: 'icon', aiExplain: true, autoSpeak: false, ignoreEditable: true, blockedSites: [], highlight: true, logEncounters: true };

// 网页标注用的词表（正在学的词和语块），按桌面软件的数据版本缓存
let watch = { v: null, items: [], at: 0 };

let base = null;

function post(url, data, init = {}) {
  return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data || {}), ...init });
}

async function probe(port) {
  try {
    const r = await post(`http://127.0.0.1:${port}/api/ping`, {}, { signal: AbortSignal.timeout(900) });
    if (!r.ok) return null;
    const j = await r.json();
    return j && j.app === 'ClaudeDictionary' ? j : null;
  } catch {
    return null;
  }
}

/** 找到生词本软件监听的端口（先试上次成功的） */
async function findBase(force = false) {
  if (base && !force) return base;
  const { cdPort } = await chrome.storage.local.get('cdPort');
  const order = cdPort ? [cdPort, ...PORTS.filter((p) => p !== cdPort)] : PORTS;
  for (const p of order) {
    if (await probe(p)) {
      base = `http://127.0.0.1:${p}`;
      if (p !== cdPort) chrome.storage.local.set({ cdPort: p });
      return base;
    }
  }
  base = null;
  return null;
}

class Offline extends Error {
  constructor() {
    super('offline');
    this.offline = true;
  }
}

async function call(path, data = {}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const b = await findBase(attempt > 0);
    if (!b) throw new Offline();
    try {
      const r = await post(b + path, data);
      const j = await r.json().catch(() => ({}));
      if (r.status === 403) throw new Error(j.error && j.error !== 'forbidden' ? j.error : '生词本软件拒绝了请求（扩展 ID 不匹配？）');
      if (!r.ok) throw new Error(j.error || `请求失败 ${r.status}`);
      flushPending();
      return j;
    } catch (err) {
      if (err instanceof TypeError || err.name === 'TypeError') {
        base = null; // 连接失败，换端口重试
        continue;
      }
      throw err;
    }
  }
  throw new Offline();
}

// ---------------- 离线暂存：软件没开时加的词，下次连上后同步 ----------------
let flushing = false;
async function flushPending() {
  if (flushing) return;
  const { pending = [] } = await chrome.storage.local.get('pending');
  if (!pending.length) return;
  flushing = true;
  try {
    const rest = [];
    for (const item of pending) {
      try {
        const b = await findBase();
        if (!b) { rest.push(item); continue; }
        const r = await post(`${b}/api/words`, item);
        if (!r.ok) rest.push(item);
      } catch {
        rest.push(item);
      }
    }
    await chrome.storage.local.set({ pending: rest });
    updateBadge(rest.length);
  } finally {
    flushing = false;
  }
}

async function queueWord(item) {
  const { pending = [] } = await chrome.storage.local.get('pending');
  if (!pending.some((p) => p.word.toLowerCase() === item.word.toLowerCase())) pending.push({ ...item, queuedAt: Date.now() });
  await chrome.storage.local.set({ pending });
  updateBadge(pending.length);
  return pending.length;
}

function updateBadge(n) {
  chrome.action.setBadgeText({ text: n ? String(n) : '' });
  if (n) chrome.action.setBadgeBackgroundColor({ color: '#e08a00' });
}

// ---------------- 消息 ----------------
async function handle(msg) {
  switch (msg.type) {
    case 'status': {
      const b = await findBase(true);
      if (!b) return { online: false };
      const ping = await probe(Number(b.split(':').pop()));
      flushPending();
      return { online: true, ...ping };
    }
    case 'lookup':
      return { online: true, ...(await call('/api/lookup', { q: msg.q || '' })) };
    case 'add': {
      const item = { word: msg.word, context: msg.context || '', source: msg.source || '', url: msg.url || '' };
      try {
        const r = await call('/api/words', item);
        watch.at = 0;
        return { online: true, ...r };
      } catch (err) {
        if (err.offline) return { online: false, queued: await queueWord(item) };
        throw err;
      }
    }
    case 'addChunk': {
      // 划选的短语 / 整句里找到的语块（连同所在的句子）存为语块
      const item = { text: msg.text, context: msg.context || '', source: msg.source || '', url: msg.url || '', origin: msg.origin || 'select', zh: msg.zh || '', en: msg.en || '' };
      const r = await call('/api/chunks', item);
      watch.at = 0;
      return { online: true, ...r };
    }
    case 'extract':
      return call('/api/chunks/extract', { text: msg.text || '' });
    case 'watchlist': {
      if (!msg.force && watch.at && Date.now() - watch.at < 60000) return { v: watch.v, items: watch.items };
      try {
        const r = await call('/api/watchlist', { v: watch.v });
        if (!r.unchanged) watch = { v: r.v, items: r.items || [], at: Date.now() };
        else watch.at = Date.now();
        return { v: watch.v, items: watch.items };
      } catch (err) {
        if (err.offline) return { v: null, items: [], offline: true };
        throw err;
      }
    }
    case 'encounter':
      return call('/api/encounter', { items: (msg.items || []).slice(0, 30) });
    case 'remove':
      return call('/api/remove', { id: msg.id });
    case 'relearn':
      return call('/api/relearn', { id: msg.id });
    case 'stats':
      return call('/api/stats');
    case 'show':
      return call('/api/show', { view: msg.view || 'words', id: msg.id || null, q: msg.q || null });
    case 'sync': {
      // 手机版页面的同步请求（pull 取电脑上的数据 / push 送回合并结果）
      if (!['pull', 'push'].includes(msg.op)) throw new Error('unknown sync op');
      return { data: await call(`/api/sync/${msg.op}`, msg.payload || {}) };
    }
    case 'speak':
      chrome.tts.stop();
      chrome.tts.speak(String(msg.text || '').slice(0, 300), { lang: msg.accent === 'uk' ? 'en-GB' : 'en-US', rate: 0.95 });
      return { ok: true };
    case 'pending': {
      const { pending = [] } = await chrome.storage.local.get('pending');
      return { pending };
    }
    default:
      throw new Error(`unknown message ${msg.type}`);
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  handle(msg)
    .then((r) => sendResponse({ ok: true, ...r }))
    .catch((err) => sendResponse({ ok: false, offline: Boolean(err.offline), error: err.offline ? '未连接到生词本软件' : err.message || String(err) }));
  return true;
});

// ---------------- 流式 AI（语境释义 / 翻译） ----------------
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'ai') return;
  const ac = new AbortController();
  port.onDisconnect.addListener(() => ac.abort());
  port.onMessage.addListener(async (msg) => {
    try {
      const b = await findBase();
      if (!b) throw new Offline();
      const path = msg.kind === 'translate' ? '/api/translate' : '/api/explain';
      const r = await post(b + path, msg, { signal: ac.signal });
      if (!r.ok || !r.body) throw new Error(`请求失败 ${r.status}`);
      const reader = r.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const line = chunk.split('\n').find((l) => l.startsWith('data:'));
          if (!line) continue;
          try {
            port.postMessage(JSON.parse(line.slice(5).trim()));
          } catch { /* 忽略坏数据 */ }
        }
      }
    } catch (err) {
      if (ac.signal.aborted) return;
      try {
        port.postMessage({ error: err.offline ? '未连接到生词本软件' : err.message || String(err) });
      } catch { /* 页面已关闭 */ }
    }
  });
});

// ---------------- 右键菜单 ----------------
chrome.runtime.onInstalled.addListener(async () => {
  chrome.contextMenus.create({ id: 'cd-lookup', title: '在生词本中查询“%s”', contexts: ['selection'] });
  const cur = await chrome.storage.sync.get(null);
  await chrome.storage.sync.set({ ...DEFAULTS, ...cur });
  const { pending = [] } = await chrome.storage.local.get('pending');
  updateBadge(pending.length);
});

// 网页里有扩展的脚本：在网页上弹出查词卡片。没有的话（PDF、浏览器自带的页面、扩展装上或重新加载之前就开着的网页），
// 让电脑版在鼠标旁边弹出查词，直接查选中的内容
async function menuLookup(info, tab) {
  const text = (info.selectionText || '').trim();
  if (tab && tab.id != null) {
    const r = await chrome.tabs.sendMessage(tab.id, { type: 'menu-lookup', text }, { frameId: info.frameId || 0 }).catch(() => null);
    if (r && r.ok) return;
  }
  await handle(text ? { type: 'show', q: text } : { type: 'show', view: 'words' }).catch(() => {});
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'cd-lookup') menuLookup(info, tab);
});
