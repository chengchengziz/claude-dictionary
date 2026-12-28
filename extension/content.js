// 生词本 · 网页划词（内容脚本）。界面放在 closed Shadow DOM 里，不受网页样式影响，也不影响网页。
(() => {
  if (window.__cdDictLoaded) return;
  window.__cdDictLoaded = true;

  const DEFAULTS = { mode: 'icon', aiExplain: true, autoSpeak: false, ignoreEditable: true, blockedSites: [], highlight: true, logEncounters: true };
  const settings = { ...DEFAULTS };
  const MASTERY = { new: '新词', learning: '学习中', mastered: '已掌握' };
  let settingsReady = false;

  try {
    chrome.storage.sync.get(DEFAULTS, (s) => {
      Object.assign(settings, s);
      settingsReady = true;
      highlighter.init();
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'sync') return;
      for (const [k, v] of Object.entries(changes)) settings[k] = v.newValue;
      if (settings.mode === 'off' || blocked()) hideAll();
      if ('highlight' in changes || 'blockedSites' in changes) highlighter.init();
    });
  } catch {
    return; // 扩展上下文失效（扩展刚更新），等页面刷新
  }

  const blocked = () => (settings.blockedSites || []).includes(location.hostname);

  // ---------------- 小工具 ----------------
  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) {
      if (c == null || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  const ICONS = {
    book: '<path d="M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z"/><path d="M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z"/>',
    volume: '<path d="M11 5 6 9H2v6h4l5 4z"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    plus: '<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/><path d="M12 7v6M9 10h6"/>',
    check: '<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2Z"/><path d="m9 10 2 2 4-4"/>',
    sparkles: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/>',
    translate: '<path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/>',
    external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  };
  function icon(name, size = 16) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', size);
    svg.setAttribute('height', size);
    svg.setAttribute('class', 'ic');
    svg.innerHTML = ICONS[name];
    return svg;
  }

  function send(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          if (chrome.runtime.lastError) resolve({ ok: false, error: '扩展已更新，请刷新页面后再试' });
          else resolve(res || { ok: false, error: '没有响应' });
        });
      } catch {
        resolve({ ok: false, error: '扩展已更新，请刷新页面后再试' });
      }
    });
  }

  function stream(req, onMsg) {
    let port;
    try {
      port = chrome.runtime.connect({ name: 'ai' });
    } catch {
      onMsg({ error: '扩展已更新，请刷新页面后再试' });
      return () => {};
    }
    port.onMessage.addListener(onMsg);
    port.postMessage(req);
    return () => {
      try { port.disconnect(); } catch { /* ignore */ }
    };
  }

  // ---------------- 选中文字 → 查词还是翻译 ----------------
  function clean(text) {
    return text
      .replace(/­/g, '')
      .replace(/[‘’]/g, "'")
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9.]+$/g, '')
      .replace(/\.$/, '');
  }

  function classify(raw) {
    const text = raw.replace(/\s+/g, ' ').trim();
    if (!text || text.length > 3000) return null;
    const word = clean(text);
    if (word && /^[A-Za-z][A-Za-z'\-. ]{0,60}$/.test(word) && word.split(' ').length <= 5) return { kind: 'lookup', text: word };
    if (/[A-Za-z]{2,}/.test(text) && text.split(' ').length > 1) return { kind: 'translate', text };
    return null;
  }

  function isEditable(node) {
    let el = node && node.nodeType === 1 ? node : node && node.parentElement;
    while (el) {
      if (el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return true;
      el = el.parentElement;
    }
    return false;
  }

  const BLOCK_TAGS = new Set(['P', 'LI', 'TD', 'TH', 'DD', 'DT', 'BLOCKQUOTE', 'PRE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'FIGCAPTION', 'ARTICLE', 'SECTION', 'DIV', 'BODY', 'CAPTION', 'SUMMARY', 'LABEL']);

  function blockOf(node) {
    let el = node.nodeType === 1 ? node : node.parentElement;
    while (el && el !== document.body) {
      if (BLOCK_TAGS.has(el.tagName)) return el;
      const d = getComputedStyle(el).display;
      if (d === 'block' || d === 'list-item' || d === 'table-cell' || d === 'flex' || d === 'grid') return el;
      el = el.parentElement;
    }
    return el || document.body;
  }

  /** 取选中词所在的那一句话，作为“原句”保存和给 AI 判断语境 */
  function contextOf(range, word) {
    try {
      const block = blockOf(range.startContainer);
      const pre = document.createRange();
      pre.selectNodeContents(block);
      pre.setEnd(range.startContainer, range.startOffset);
      const start = pre.toString().length;
      const text = block.textContent || '';
      if (text.length > 20000) return '';
      const end = start + range.toString().length;
      let s = start;
      while (s > 0 && !(/[.!?。！？]/.test(text[s - 1]) && /\s/.test(text[s] || ' ')) && text[s - 1] !== '\n') s--;
      let e = end;
      while (e < text.length && !(/[.!?。！？]/.test(text[e]) && (e + 1 >= text.length || /\s/.test(text[e + 1])))) e++;
      let sentence = text.slice(s, Math.min(text.length, e + 1)).replace(/\s+/g, ' ').trim();
      if (sentence.length > 420) {
        const i = sentence.toLowerCase().indexOf(word.toLowerCase());
        const a = Math.max(0, i - 200);
        sentence = `${a > 0 ? '…' : ''}${sentence.slice(a, a + 400)}…`;
      }
      return sentence.length > word.length + 3 ? sentence : '';
    } catch {
      return '';
    }
  }

  // ---------------- 界面容器 ----------------
  let host = null;
  let root = null;
  let iconEl = null;
  let cardEl = null;
  let current = null;
  let stopStream = null;

  const STYLE = `
  :host { all: initial; }
  * { box-sizing: border-box; }
  .wrap { --bg:#ffffff; --bg2:#f3f4f7; --line:#e3e6ea; --text:#1f2329; --text2:#555d69; --text3:#8a919b; --accent:#4f5bd5; --accent-soft:#eceefc; --ok:#0b8a5e; --err:#d23b3b; --mark:#fff0b3;
    font-family: "Segoe UI Variable Text","Segoe UI","Microsoft YaHei UI","Microsoft YaHei","PingFang SC",system-ui,sans-serif; font-size:14px; line-height:1.55; color:var(--text); }
  @media (prefers-color-scheme: dark) {
    .wrap { --bg:#1f2228; --bg2:#272b33; --line:#343943; --text:#e6e8eb; --text2:#b0b6bf; --text3:#808893; --accent:#8b93f8; --accent-soft:#2a2e52; --ok:#4cc9a0; --err:#f07070; --mark:#5a4b12; }
  }
  .ic { stroke: currentColor; fill: none; stroke-width: 1.9; stroke-linecap: round; stroke-linejoin: round; flex: none; }
  .fab { position:absolute; width:28px; height:28px; border-radius:9px; border:none; padding:0; display:flex; align-items:center; justify-content:center; cursor:pointer;
    background: linear-gradient(135deg,#5865f2,#7c4ddb); color:#fff; box-shadow:0 2px 8px rgba(30,30,80,.28); animation: pop .12s ease; }
  .fab:hover { filter: brightness(1.08); }
  .card { position:absolute; width:360px; max-width:calc(100vw - 16px); background:var(--bg); border:1px solid var(--line); border-radius:12px; box-shadow:0 12px 36px rgba(15,20,35,.22); overflow:hidden; animation: pop .14s ease; }
  @keyframes pop { from { transform: translateY(4px); opacity:0; } }
  .head { display:flex; align-items:center; gap:6px; padding:10px 8px 8px 14px; border-bottom:1px solid var(--line); }
  .title { flex:1; min-width:0; display:flex; flex-wrap:wrap; align-items:baseline; gap:2px 8px; }
  .word { font-family:"Segoe UI Variable Display","Segoe UI",system-ui,sans-serif; font-size:19px; font-weight:650; word-break:break-word; }
  .ipa { font-family:"Segoe UI","Lucida Sans Unicode","Arial Unicode MS",sans-serif; color:var(--text3); font-size:13px; }
  .btn-i { width:26px; height:26px; border:none; border-radius:7px; background:transparent; color:var(--text2); display:inline-flex; align-items:center; justify-content:center; cursor:pointer; padding:0; flex:none; }
  .btn-i:hover { background:var(--bg2); color:var(--text); }
  .body { padding:10px 14px 12px; max-height:320px; overflow:auto; }
  .zh div { margin:1px 0; }
  .en { margin-top:6px; color:var(--text3); font-size:12.5px; }
  .note { margin-bottom:6px; padding:4px 8px; border-radius:6px; background:var(--bg2); color:var(--text2); font-size:12.5px; }
  .muted { color:var(--text3); font-size:12.5px; }
  .ctx { margin-top:10px; padding:6px 10px; border-left:3px solid var(--line); color:var(--text2); font-size:13px; }
  .ctx mark { background:var(--mark); color:inherit; border-radius:3px; padding:0 1px; }
  .ai { margin-top:10px; padding:8px 10px; border-radius:8px; background:var(--accent-soft); font-size:13.5px; white-space:pre-line; }
  .ai .t { display:flex; align-items:center; gap:5px; margin-bottom:3px; color:var(--accent); font-size:12px; font-weight:600; }
  .ai.err { color:var(--err); }
  .tags { display:flex; flex-wrap:wrap; gap:4px; margin-top:8px; }
  .chip { display:inline-flex; align-items:center; height:20px; padding:0 7px; border-radius:999px; background:var(--bg2); color:var(--text2); font-size:11.5px; }
  .foot { display:flex; align-items:center; gap:8px; padding:9px 12px 10px 14px; border-top:1px solid var(--line); background:var(--bg2); }
  .btn { display:inline-flex; align-items:center; gap:5px; height:28px; padding:0 11px; border-radius:7px; border:1px solid var(--line); background:var(--bg); color:var(--text); font:inherit; font-size:13px; cursor:pointer; white-space:nowrap; }
  .btn:hover { border-color: var(--text3); }
  .btn.primary { background:var(--accent); border-color:var(--accent); color:#fff; }
  .btn.primary:hover { filter:brightness(1.07); }
  .btn:disabled { opacity:.55; cursor:default; }
  .ok { display:inline-flex; align-items:center; gap:5px; color:var(--ok); font-weight:600; font-size:13px; }
  .spacer { flex:1; }
  .spin { width:13px; height:13px; border-radius:50%; border:2px solid currentColor; border-top-color:transparent; animation: spin .8s linear infinite; display:inline-block; flex:none; }
  @keyframes spin { to { transform: rotate(360deg); } }
  .src { font-size:13.5px; display:-webkit-box; -webkit-line-clamp:5; -webkit-box-orient:vertical; overflow:hidden; }
  .err-box { color:var(--err); font-size:13px; }
  .chunks { margin-top:10px; padding:8px 10px; border-radius:8px; background:var(--bg2); }
  .chunks .t { display:flex; align-items:center; gap:5px; margin-bottom:4px; color:var(--text2); font-size:12px; font-weight:600; }
  .chunk-row { display:flex; align-items:center; gap:8px; padding:5px 0; border-top:1px solid var(--line); }
  .chunk-row:first-of-type { border-top:none; }
  .chunk-row .c { flex:1; min-width:0; }
  .chunk-row b { font-weight:650; }
  .tip { position:absolute; width:300px; max-width:calc(100vw - 16px); padding:10px 12px; background:var(--bg); border:1px solid var(--line); border-radius:10px; box-shadow:0 8px 28px rgba(15,20,35,.2); animation: pop .12s ease; }
  .tip .w { font-family:"Segoe UI Variable Display","Segoe UI",system-ui,sans-serif; font-size:16px; font-weight:650; }
  .tip .k { display:inline-flex; align-items:center; height:18px; padding:0 6px; margin-left:6px; border-radius:999px; background:var(--accent-soft); color:var(--accent); font-size:11px; font-weight:600; vertical-align:2px; }
  .tip .e { margin-top:3px; color:var(--text); font-size:13px; }
  .tip .z { margin-top:2px; color:var(--text2); font-size:13px; }
  .tip .f { display:flex; align-items:center; gap:6px; margin-top:7px; color:var(--text3); font-size:12px; }
  .tip .f .btn { height:24px; padding:0 8px; font-size:12px; }
  `;

  function ensureHost() {
    if (host && host.isConnected) return;
    host = document.createElement('cd-dict-root');
    host.style.cssText = 'all:initial;position:absolute;top:0;left:0;width:0;height:0;z-index:2147483647;';
    // 自动化测试页面（<html data-cd-test="1">）用 open 模式，方便测试脚本读取；平时用 closed
    const shadow = host.attachShadow({ mode: document.documentElement.dataset.cdTest === '1' ? 'open' : 'closed' });
    shadow.append(h('style', null, STYLE));
    root = h('div', { class: 'wrap' });
    shadow.append(root);
    (document.documentElement || document.body).append(host);
  }

  function hideIcon() {
    if (iconEl) iconEl.remove();
    iconEl = null;
  }

  function hideCard() {
    if (stopStream) stopStream();
    stopStream = null;
    if (cardEl) cardEl.remove();
    cardEl = null;
  }

  function hideAll() {
    hideIcon();
    hideCard();
  }

  function selectionInfo() {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    const raw = sel.toString();
    const cls = classify(raw);
    if (!cls) return null;
    const range = sel.getRangeAt(0);
    const rects = range.getClientRects();
    const last = rects.length ? rects[rects.length - 1] : range.getBoundingClientRect();
    const all = range.getBoundingClientRect();
    if (!last || (!last.width && !last.height)) return null;
    // 记录文档坐标（随页面滚动不变）
    const sx = window.scrollX;
    const sy = window.scrollY;
    return {
      ...cls,
      context: cls.kind === 'lookup' ? contextOf(range, cls.text) : '',
      pos: { left: all.left + sx, top: all.top + sy, right: last.right + sx, bottom: last.bottom + sy },
    };
  }

  function showIcon(info) {
    ensureHost();
    hideIcon();
    const x = info.pos.right + 4;
    const y = info.pos.bottom + 4;
    iconEl = h('button', { class: 'fab', title: info.kind === 'lookup' ? `查“${info.text}”` : '翻译选中的文字', 'aria-label': '生词本查词' }, icon(info.kind === 'lookup' ? 'book' : 'translate', 16));
    iconEl.style.left = `${Math.min(x, window.scrollX + document.documentElement.clientWidth - 34)}px`;
    iconEl.style.top = `${y}px`;
    iconEl.addEventListener('mousedown', (e) => e.preventDefault()); // 不要清掉页面上的选区
    iconEl.addEventListener('click', (e) => {
      e.stopPropagation();
      hideIcon();
      openCard(info);
    });
    root.append(iconEl);
  }

  /** 卡片放在选区下方；下方放不下就放上方。用文档坐标，页面滚动时卡片跟着文字走 */
  function placeCard(info) {
    const sx = window.scrollX;
    const sy = window.scrollY;
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const w = Math.min(360, vw - 16);
    const left = Math.max(sx + 8, Math.min(info.pos.left, sx + vw - w - 8));
    const h0 = cardEl.offsetHeight || 220;
    const below = info.pos.bottom + 8;
    const above = info.pos.top - h0 - 8;
    const top = below + h0 > sy + vh - 8 && above > sy + 8 ? above : below;
    cardEl.style.left = `${left}px`;
    cardEl.style.top = `${top}px`;
  }

  function highlight(sentence, word) {
    const out = [];
    const re = new RegExp(`(${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[a-z]*)`, 'ig');
    sentence.split(re).forEach((p, i) => out.push(i % 2 ? h('mark', null, p) : p));
    return out;
  }

  function aiBlock(label) {
    const text = h('span', null, '');
    const spin = h('span', { class: 'spin' });
    const el = h('div', { class: 'ai' }, h('div', { class: 't' }, icon('sparkles', 13), label, spin), text);
    return {
      el,
      append(d) { text.textContent += d; },
      done(full) { spin.remove(); if (full) text.textContent = full; },
      error(msg) { spin.remove(); el.classList.add('err'); text.textContent = msg; },
    };
  }

  function speak(text) {
    send({ type: 'speak', text });
  }

  // ---------------- 查词卡片 ----------------
  async function openCard(info) {
    ensureHost();
    hideCard();
    current = info;
    cardEl = h('div', { class: 'card', role: 'dialog', 'aria-label': '生词本查词' });
    cardEl.addEventListener('mousedown', (e) => e.stopPropagation());
    root.append(cardEl);
    if (info.kind === 'translate') return renderTranslate(info);
    cardEl.append(
      h('div', { class: 'head' }, h('div', { class: 'title' }, h('span', { class: 'word' }, info.text)), closeBtn()),
      h('div', { class: 'body' }, h('span', { class: 'muted' }, h('span', { class: 'spin' }), ' 查询中…')),
    );
    placeCard(info);
    if (settings.autoSpeak) speak(info.text);
    const res = await send({ type: 'lookup', q: info.text });
    if (current !== info || !cardEl) return;
    renderLookup(info, res);
  }

  function closeBtn() {
    return h('button', { class: 'btn-i', title: '关闭 (Esc)', onClick: hideAll }, icon('x', 15));
  }

  function renderLookup(info, res) {
    cardEl.textContent = '';
    if (!res.ok) {
      cardEl.append(
        h('div', { class: 'head' }, h('div', { class: 'title' }, h('span', { class: 'word' }, info.text)), closeBtn()),
        h('div', { class: 'body' },
          h('div', { class: 'err-box' }, res.offline ? '没有连接到生词本软件。请先打开桌面版“生词本”（托盘里有图标即可）。' : res.error),
          res.offline && h('div', { class: 'muted', style: 'margin-top:6px' }, '也可以先加入，软件打开后会自动同步。')),
        h('div', { class: 'foot' },
          addButton(info, null, false),
          h('span', { class: 'spacer' }),
          h('button', { class: 'btn', onClick: () => openCard(info) }, '重试')),
      );
      placeCard(info);
      return;
    }
    const r = res.result;
    const entry = res.entry;
    const word = r ? r.word : res.query || info.text;
    const phonetic = (entry && entry.phonetic) || (r && r.phonetic) || '';
    const body = h('div', { class: 'body' });
    if (r && r.inflection && !r.inflection.independent) body.append(h('div', { class: 'note' }, `${r.inflection.form} 是 ${r.inflection.base} 的${(r.inflection.types || []).join('、') || '变形'}`));
    if (r) {
      body.append(h('div', { class: 'zh' }, r.zh.split('\n').slice(0, 4).map((l) => h('div', null, l))));
      if (r.en) body.append(h('div', { class: 'en' }, r.en.split('\n').slice(0, 2).map((l) => h('div', null, l))));
    } else {
      body.append(h('div', { class: 'muted' }, `离线词典里没有“${info.text}”。${res.aiReady ? '加入生词本后 AI 会生成释义。' : ''}`));
    }
    if (info.context) body.append(h('div', { class: 'ctx' }, highlight(info.context, info.text)));
    if (info.context && res.aiReady && settings.aiExplain) {
      const ai = aiBlock('语境释义');
      body.append(ai.el);
      let full = '';
      stopStream = stream({ kind: 'explain', word: info.text, context: info.context }, (m) => {
        if (m.delta) { full += m.delta; ai.append(m.delta); }
        else if (m.done) ai.done(m.text || full);
        else if (m.error) ai.error(m.error);
        if (cardEl) placeCard(info);
      });
    }
    if (r && r.tags && r.tags.length) body.append(h('div', { class: 'tags' }, r.tags.map((t) => h('span', { class: 'chip' }, t))));

    const foot = h('div', { class: 'foot' });
    const phrase = isPhrase(word);
    const fillFoot = (e) => {
      foot.textContent = '';
      if (e) {
        const chunk = e.kind === 'chunk';
        foot.append(
          ...[
            h('span', { class: 'ok' }, icon('check', 15), `${chunk ? '已在语块本' : '已在生词本'} · ${e.mastery === 'new' && chunk ? '新的' : MASTERY[e.mastery] || '新词'}`),
            h('span', { class: 'spacer' }),
            e.mastery === 'mastered' && h('button', { class: 'btn', onClick: async () => { const x = await send({ type: 'relearn', id: e.id }); if (x.ok && x.entry) fillFoot(x.entry); } }, '重新学习'),
            h('button', { class: 'btn', title: '在生词本软件里打开', onClick: () => send({ type: 'show', view: chunk ? 'chunks' : 'words', id: e.id }) }, icon('external', 14), '详情'),
          ].filter(Boolean),
        );
        highlighter.refresh();
      } else {
        foot.append(...[addButton(info, word, true, fillFoot), h('span', { class: 'spacer' }), res.aiReady && h('span', { class: 'muted' }, phrase ? '复习时会在不同句子里再遇到它' : 'AI 会自动补全例句')].filter(Boolean));
      }
    };
    fillFoot(entry);

    cardEl.append(
      h('div', { class: 'head' },
        h('div', { class: 'title' }, h('span', { class: 'word' }, word), phonetic && h('span', { class: 'ipa' }, phonetic)),
        h('button', { class: 'btn-i', title: '发音', onClick: () => speak(word) }, icon('volume', 15)),
        closeBtn()),
      body,
      foot,
    );
    placeCard(info);
  }

  /** 多个词组成的短语存为语块 */
  function isPhrase(text) {
    return Boolean(window.CDChunk && window.CDChunk.isMultiWord(text || ''));
  }

  function addButton(info, word, online, onAdded) {
    const btn = h('button', { class: 'btn primary' }, icon('plus', 15), isPhrase(word || info.text) ? '存为语块' : '加入生词本');
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      const res = await send({ type: 'add', word: word || info.text, context: info.context, source: document.title, url: location.href });
      if (res.ok && res.entry && onAdded) onAdded(res.entry);
      else if (res.ok && res.queued) {
        btn.replaceWith(h('span', { class: 'ok' }, icon('check', 15), '已暂存，打开软件后自动同步'));
      } else if (!res.ok) {
        btn.disabled = false;
        btn.textContent = res.error || '添加失败';
      }
    });
    return btn;
  }

  function renderTranslate(info) {
    const body = h('div', { class: 'body' }, h('div', { class: 'src' }, info.text));
    cardEl.append(
      h('div', { class: 'head' }, h('div', { class: 'title' }, icon('translate', 16), h('b', null, '翻译')), closeBtn()),
      body,
    );
    placeCard(info);
    const ai = aiBlock('AI 翻译');
    body.append(ai.el);
    let full = '';
    stopStream = stream({ kind: 'translate', text: info.text }, (m) => {
      if (m.delta) { full += m.delta; ai.append(m.delta); }
      else if (m.done) {
        ai.done(m.text || full);
        if (/[A-Za-z]{2,}/.test(info.text) && info.text.length <= 1500) body.append(chunkFinder(info));
      } else if (m.error) ai.error(/offline|未连接/.test(m.error) ? '没有连接到生词本软件，请先打开它（翻译需要在软件里设置 OpenAI API Key）' : m.error);
      if (cardEl) placeCard(info);
    });
  }

  /** 整句里值得学的语块：AI 找出来，点“学这个”连同这句话一起存为语块 */
  function chunkFinder(info) {
    const box = h('div', { class: 'chunks' });
    const btn = h('button', { class: 'btn' }, icon('book', 14), '找出值得学的语块');
    box.append(btn);
    btn.addEventListener('click', async () => {
      box.textContent = '';
      box.append(h('div', { class: 't' }, icon('book', 13), '这句话里值得学的语块', h('span', { class: 'spin' })));
      const res = await send({ type: 'extract', text: info.text });
      if (!cardEl) return;
      box.textContent = '';
      box.append(h('div', { class: 't' }, icon('book', 13), '这句话里值得学的语块'));
      if (!res.ok) box.append(h('div', { class: 'err-box' }, res.error || '没找到'));
      else if (!res.chunks || !res.chunks.length) box.append(h('div', { class: 'muted' }, '这句话里没有特别值得学的语块。'));
      else {
        for (const c of res.chunks) {
          const learn = h('button', { class: 'btn' }, icon('plus', 14), '学这个');
          learn.addEventListener('click', async () => {
            learn.disabled = true;
            const r = await send({ type: 'addChunk', text: c.base, context: info.text.length <= 600 ? info.text : '', source: document.title, url: location.href, origin: 'sentence', zh: c.zh, en: c.en });
            if (r.ok) {
              learn.replaceWith(h('span', { class: 'ok' }, icon('check', 14), r.created ? '已加入' : '已在学'));
              highlighter.refresh();
            } else {
              learn.disabled = false;
              learn.textContent = r.error || '失败了';
            }
          });
          box.append(h('div', { class: 'chunk-row' },
            h('div', { class: 'c' }, h('b', null, c.base), ' ', h('span', { class: 'muted' }, c.zh)),
            learn));
        }
      }
      if (cardEl) placeCard(info);
    });
    return box;
  }

  // ---------------- 网页上“又遇到”：标出正在学的词和语块 ----------------
  // 用浏览器的 CSS 自定义高亮（CSS.highlights）画下划线，不改动网页的 DOM，不会弄坏网页。
  // 鼠标停在下划线上显示意思；这句话会存为它的新例句（同一网页只记一次），以后复习时在这句话里再遇到它。
  const highlighter = (() => {
    const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'CODE', 'PRE', 'KBD', 'SAMP', 'SVG', 'MATH', 'CANVAS', 'IFRAME', 'BUTTON', 'TITLE', 'HEAD', 'CD-DICT-ROOT', 'NAV']);
    const BLOCK = new Set(['P', 'LI', 'TD', 'TH', 'DD', 'DT', 'BLOCKQUOTE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'FIGCAPTION', 'ARTICLE', 'SECTION', 'DIV', 'BODY', 'CAPTION', 'SUMMARY', 'LABEL', 'MAIN', 'ASIDE', 'HEADER', 'FOOTER', 'TR', 'UL', 'OL', 'DL', 'FORM', 'FIELDSET', 'DETAILS', 'TABLE']);
    // 邮箱、银行、登录页：只标注，不把句子存下来
    const PRIVATE_HOST = /(^|\.)(mail|outlook|inbox|accounts?|login|signin|auth|bank|banking|pay|paypal|wallet)\./i;
    const MAX_CHARS = 400000;
    const st = { on: false, index: null, v: null, url: '', hits: [], logged: new Set(), timer: 0, observer: null, scanMs: 0, hover: null, hoverTimer: 0, hideTimer: 0, tip: null, lastMove: 0 };

    const supported = () => Boolean(window.CSS && CSS.highlights && window.Highlight && window.CDChunk && (document.caretPositionFromPoint || document.caretRangeFromPoint));
    const allowed = () => settingsReady && settings.highlight !== false && !blocked() && window.top === window && /^(https?|file):$/.test(location.protocol) && location.hostname !== 'claude.ai' && supported() && document.body;
    const canLog = () => settings.logEncounters !== false && /^https?:$/.test(location.protocol) && !PRIVATE_HOST.test(`${location.hostname}.`) && !document.querySelector('input[type="password"]');

    /** 把页面文字按段落（块级元素）拼起来，记住每段文字对应哪些文本节点 */
    function collect() {
      const blocks = new Map();
      const blockOfEl = new Map();
      const findBlock = (el) => {
        const path = [];
        let cur = el;
        while (cur && !blockOfEl.has(cur)) {
          path.push(cur);
          if (BLOCK.has(cur.tagName) || cur === document.body) break;
          cur = cur.parentElement;
        }
        const b = cur && blockOfEl.has(cur) ? blockOfEl.get(cur) : cur || document.body;
        for (const p of path) blockOfEl.set(p, b);
        return b;
      };
      let chars = 0;
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
        acceptNode(n) {
          if (n.nodeType === 1) {
            if (SKIP.has(n.tagName) || n.isContentEditable || n.getAttribute('aria-hidden') === 'true') return NodeFilter.FILTER_REJECT;
            return n.tagName === 'BR' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
          }
          return /[A-Za-z]/.test(n.data) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
        },
      });
      for (let n = walker.nextNode(); n && chars < MAX_CHARS; n = walker.nextNode()) {
        const parent = n.parentElement;
        if (!parent) continue;
        const b = findBlock(parent);
        let rec = blocks.get(b);
        if (!rec) blocks.set(b, (rec = { el: b, nodes: [], text: '' }));
        if (n.nodeType === 1) {
          rec.text += '\n'; // <br> 换行：语块不跨行
          continue;
        }
        rec.nodes.push({ node: n, start: rec.text.length });
        rec.text += n.data;
        chars += n.data.length;
      }
      return [...blocks.values()];
    }

    function pointAt(rec, off, isEnd) {
      const list = rec.nodes;
      for (let i = list.length - 1; i >= 0; i--) {
        const s = list[i].start;
        const e = s + list[i].node.data.length;
        if (isEnd ? off > s && off <= e : off >= s && off < e) return { node: list[i].node, offset: off - s };
      }
      return null;
    }

    /** 找出命中所在的那句话（存为例句用） */
    function sentenceAround(text, start, end) {
      let s = start;
      while (s > 0 && !/[.!?。！？\n]/.test(text[s - 1])) s--;
      let e = end;
      while (e < text.length && !/[.!?。！？\n]/.test(text[e])) e++;
      return text.slice(s, Math.min(text.length, e + 1)).replace(/\s+/g, ' ').trim().slice(0, 500);
    }

    function scan() {
      st.timer = 0;
      if (!st.on || !st.index) return;
      const url = location.href.split('#')[0];
      if (url !== st.url) {
        st.url = url; // 单页应用换了页面：新页面里遇到的重新记
        st.logged = new Set();
      }
      const t0 = performance.now();
      const chunks = [];
      const words = [];
      st.hits = [];
      for (const rec of collect()) {
        for (const hit of st.index.scan(rec.text)) {
          const a = pointAt(rec, hit.start, false);
          const b = pointAt(rec, hit.end, true);
          if (!a || !b) continue;
          const range = document.createRange();
          try {
            range.setStart(a.node, a.offset);
            range.setEnd(b.node, b.offset);
          } catch {
            continue;
          }
          st.hits.push({ range, item: hit.item, sentence: '', rec, start: hit.start, end: hit.end });
          (hit.item.k === 'c' ? chunks : words).push(range);
        }
      }
      CSS.highlights.set('cd-chunk', new Highlight(...chunks));
      CSS.highlights.set('cd-word', new Highlight(...words));
      st.scanMs = performance.now() - t0;
      if (document.documentElement.dataset.cdTest === '1') document.documentElement.dataset.cdHits = `${chunks.length},${words.length}`;
      logEncounters();
    }

    function logEncounters() {
      if (!canLog()) return;
      const items = [];
      for (const hit of st.hits) {
        if (st.logged.has(hit.item.id) || items.length >= 20) continue;
        const sentence = sentenceAround(hit.rec.text, hit.start, hit.end);
        const n = sentence.split(/\s+/).length;
        if (n < 5 || n > 60) continue;
        st.logged.add(hit.item.id);
        items.push({ id: hit.item.id, text: sentence, url: location.href.split('#')[0], title: document.title.slice(0, 200) });
      }
      if (items.length) send({ type: 'encounter', items });
    }

    function schedule(delay) {
      if (st.timer) return;
      st.timer = setTimeout(() => {
        if (document.visibilityState === 'hidden') {
          st.timer = 0;
          return; // 回到页面时再扫
        }
        scan();
      }, delay);
    }

    async function load(force = false) {
      const res = await send({ type: 'watchlist', force });
      if (!st.on) return;
      if (!res.ok || !res.items || !res.items.length) {
        st.index = null;
        clear();
        return;
      }
      if (res.v !== st.v || !st.index) {
        st.v = res.v;
        st.index = window.CDChunk.index(res.items);
      }
      schedule(50);
    }

    function clear() {
      st.hits = [];
      if (window.CSS && CSS.highlights) {
        CSS.highlights.delete('cd-chunk');
        CSS.highlights.delete('cd-word');
      }
      hideTip(true);
    }

    function onMutate(list) {
      if (!st.on) return;
      if (list.every((m) => host && (m.target === host || host.contains(m.target)))) return;
      // 网页内容变了（滚动加载、单页应用切换）：稍后重新扫描，扫描越慢等得越久
      schedule(Math.min(10000, Math.max(1500, st.scanMs * 25)));
    }

    // ---- 鼠标停在下划线上：显示意思 ----
    function caretAt(x, y) {
      if (document.caretPositionFromPoint) {
        const p = document.caretPositionFromPoint(x, y);
        return p ? { node: p.offsetNode, offset: p.offset } : null;
      }
      const r = document.caretRangeFromPoint(x, y);
      return r ? { node: r.startContainer, offset: r.startOffset } : null;
    }

    function hitAt(x, y) {
      const c = caretAt(x, y);
      if (!c || !c.node || c.node.nodeType !== 3) return null;
      for (const hit of st.hits) {
        const r = hit.range;
        if (r.startContainer !== c.node && r.endContainer !== c.node && !r.intersectsNode(c.node)) continue;
        try {
          if (!r.isPointInRange(c.node, c.offset) && !(r.endContainer === c.node && r.endOffset === c.offset)) continue;
        } catch {
          continue;
        }
        for (const rect of r.getClientRects()) {
          if (x >= rect.left - 2 && x <= rect.right + 2 && y >= rect.top - 2 && y <= rect.bottom + 2) return hit;
        }
      }
      return null;
    }

    function onMove(e) {
      if (!st.hits.length || e.buttons) return;
      const now = performance.now();
      if (now - st.lastMove < 90) return;
      st.lastMove = now;
      if (host && e.composedPath && e.composedPath().includes(host)) {
        clearTimeout(st.hideTimer); // 鼠标在提示框上，不关
        return;
      }
      const hit = hitAt(e.clientX, e.clientY);
      if (hit && st.hover && hit.item.id === st.hover.item.id && st.tip) {
        clearTimeout(st.hideTimer);
        return;
      }
      st.hover = hit;
      clearTimeout(st.hoverTimer);
      if (hit) st.hoverTimer = setTimeout(() => showTip(hit), 380);
      else hideTip(false);
    }

    function showTip(hit) {
      if (cardEl) return; // 正在查词，不打扰
      ensureHost();
      hideTip(true);
      const it = hit.item;
      const chunk = it.k === 'c';
      const rects = hit.range.getClientRects();
      const rect = rects.length ? rects[rects.length - 1] : hit.range.getBoundingClientRect();
      const tip = h('div', { class: 'tip', role: 'tooltip' },
        h('div', null, h('span', { class: 'w' }, it.t), h('span', { class: 'k' }, chunk ? '语块' : '生词'),
          h('button', { class: 'btn-i', title: '朗读', style: 'vertical-align:-6px', onClick: () => speak(it.t) }, icon('volume', 14))),
        it.e && h('div', { class: 'e' }, it.e),
        it.z && h('div', { class: 'z' }, it.z),
        h('div', { class: 'f' },
          h('span', null, `你正在学 · ${MASTERY[it.m] && !(chunk && it.m === 'new') ? MASTERY[it.m] : '新的'}`),
          h('span', { class: 'spacer' }),
          h('button', { class: 'btn', onClick: () => send({ type: 'show', view: chunk ? 'chunks' : 'words', id: it.id }) }, icon('external', 13), '详情')));
      tip.addEventListener('mouseenter', () => clearTimeout(st.hideTimer));
      tip.addEventListener('mouseleave', () => hideTip(false));
      tip.addEventListener('mousedown', (e) => e.stopPropagation());
      root.append(tip);
      const vw = document.documentElement.clientWidth;
      const left = Math.max(8, Math.min(rect.left, vw - tip.offsetWidth - 8)) + window.scrollX;
      let top = rect.bottom + 6 + window.scrollY;
      if (rect.bottom + tip.offsetHeight + 12 > window.innerHeight && rect.top > tip.offsetHeight + 12) top = rect.top - tip.offsetHeight - 6 + window.scrollY;
      tip.style.left = `${left}px`;
      tip.style.top = `${top}px`;
      st.tip = tip;
    }

    function hideTip(now) {
      clearTimeout(st.hideTimer);
      clearTimeout(st.hoverTimer);
      const go = () => {
        if (st.tip) st.tip.remove();
        st.tip = null;
      };
      if (now) go();
      else st.hideTimer = setTimeout(go, 300);
    }

    function onVisible() {
      if (document.visibilityState === 'visible' && st.on) load(false);
    }

    return {
      init() {
        const want = allowed();
        if (want && !st.on) {
          st.on = true;
          st.observer = new MutationObserver(onMutate);
          st.observer.observe(document.body, { childList: true, subtree: true, characterData: true });
          document.addEventListener('mousemove', onMove, { passive: true, capture: true });
          document.addEventListener('visibilitychange', onVisible);
          window.addEventListener('scroll', () => hideTip(true), { passive: true, capture: true });
          load(false);
        } else if (!want && st.on) {
          st.on = false;
          if (st.observer) st.observer.disconnect();
          document.removeEventListener('mousemove', onMove, { capture: true });
          document.removeEventListener('visibilitychange', onVisible);
          clearTimeout(st.timer);
          st.timer = 0;
          clear();
        }
      },
      /** 加了新词 / 语块后：重新取词表、重新标注 */
      refresh() {
        if (st.on) setTimeout(() => load(true), 300);
      },
      hideTip,
      _state: st,
    };
  })();

  // ---------------- 事件 ----------------
  document.addEventListener(
    'mouseup',
    (e) => {
      if (e.button !== 0 || settings.mode === 'off' || blocked()) return;
      if (host && e.composedPath().includes(host)) return;
      if (settings.ignoreEditable && isEditable(e.target)) return;
      setTimeout(() => {
        const info = selectionInfo();
        if (!info) return;
        if (settings.mode === 'direct' && info.kind === 'lookup') openCard(info);
        else showIcon(info);
      }, 10);
    },
    true,
  );

  document.addEventListener(
    'mousedown',
    (e) => {
      if (host && e.composedPath().includes(host)) return;
      hideAll();
    },
    true,
  );

  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape') hideAll();
    },
    true,
  );

  window.addEventListener('resize', hideAll);

  // ---------------- 手机版同步中转 ----------------
  // 手机版生词本是 claude.ai 上的页面，运行在 claude.ai 的多层 iframe 里。扩展只在 claude.ai 的顶层页面
  // 等它用 postMessage 打招呼，然后把它的同步请求转给本机的生词本软件。请求必须带配对码，桌面软件会校验，
  // 所以别的网页 / 别的 Artifact 拿不到你的生词。
  if (window.top === window && (location.hostname === 'claude.ai' || document.documentElement.dataset.cdTest === '1')) {
    const clients = new Set();
    window.addEventListener('message', async (e) => {
      const d = e.data;
      if (!d || typeof d !== 'object' || d.__cd !== 'page' || !e.source || e.source === window) return;
      const reply = (msg) => {
        try {
          e.source.postMessage({ __cd: 'ext', ...msg }, '*');
        } catch { /* 页面已经关了 */ }
      };
      if (d.type === 'cd:hello') {
        clients.add(e.source);
        reply({ type: 'cd:ack', v: 1 });
        return;
      }
      if (d.type !== 'cd:req' || !clients.has(e.source) || !['pull', 'push'].includes(d.op)) return;
      const res = await send({ type: 'sync', op: d.op, payload: d.payload });
      reply({ type: 'cd:res', id: d.id, ok: Boolean(res.ok), data: res.ok ? res.data : undefined, error: res.ok ? undefined : res.error });
    });
  }

  // 右键“在生词本中查询”：回复后台卡片显示出来没有，显示不了的话后台会让电脑版来查
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type !== 'menu-lookup') return;
    const info = selectionInfo();
    if (info) {
      hideIcon();
      openCard(info);
      sendResponse({ ok: true });
      return;
    }
    const cls = classify(msg.text || '');
    if (!cls) {
      sendResponse({ ok: false });
      return;
    }
    const x = window.scrollX + window.innerWidth / 2 - 180;
    const y = window.scrollY + 80;
    openCard({ ...cls, context: '', pos: { left: x, top: y, right: x, bottom: y } });
    sendResponse({ ok: true });
  });
})();
