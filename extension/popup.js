// 扩展工具栏弹窗
const DEFAULTS = { mode: 'icon', aiExplain: true, autoSpeak: false, ignoreEditable: true, blockedSites: [], highlight: true, logEncounters: true };
const MASTERY = { new: '新词', learning: '学习中', mastered: '已掌握' };
const $ = (id) => document.getElementById(id);

function send(msg) {
  return new Promise((resolve) => chrome.runtime.sendMessage(msg, (r) => resolve(r || { ok: false })));
}

function el(tag, props, ...children) {
  const e = document.createElement(tag);
  Object.entries(props || {}).forEach(([k, v]) => {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2).toLowerCase(), v);
    else e.setAttribute(k, v);
  });
  children.flat().forEach((c) => c != null && c !== false && e.append(c instanceof Node ? c : document.createTextNode(String(c))));
  return e;
}

let tabHost = '';

async function refresh() {
  const st = $('status');
  st.textContent = '正在连接…';
  st.className = 'status';
  const s = await send({ type: 'status' });
  if (s.ok && s.online) {
    st.textContent = s.aiReady ? '已连接 · AI 已就绪' : '已连接 · 未设置 OpenAI API Key';
    st.className = 'status ok';
    $('offline').hidden = true;
    $('online').hidden = false;
    const stats = await send({ type: 'stats' });
    if (stats.ok) {
      $('due').textContent = stats.due;
      $('total').textContent = stats.total;
      $('streak').textContent = `${stats.streak}天`;
      $('review').textContent = stats.due ? `开始复习（${stats.due}）` : '开始复习';
    }
  } else {
    st.textContent = '未连接';
    st.className = 'status bad';
    $('offline').hidden = false;
    $('online').hidden = true;
    const { pending = [] } = await send({ type: 'pending' });
    const note = $('pending-note');
    note.hidden = !pending.length;
    note.textContent = pending.length ? `有 ${pending.length} 个词已暂存，打开软件后会自动同步：${pending.map((p) => p.word).slice(0, 6).join('、')}${pending.length > 6 ? '…' : ''}` : '';
  }
}

async function lookup(q) {
  const box = $('result');
  box.textContent = '查询中…';
  const res = await send({ type: 'lookup', q });
  box.textContent = '';
  if (!res.ok) {
    box.append(el('div', { class: 'muted' }, res.error || '查询失败'));
    return;
  }
  const r = res.result;
  if (!r) {
    box.append(el('div', { class: 'muted' }, `离线词典里没有“${q}”`));
  } else {
    box.append(
      el('div', { class: 'w' }, el('b', null, r.word), el('span', { class: 'ipa' }, r.phonetic || ''), el('button', { class: 'btn sm', onClick: () => send({ type: 'speak', text: r.word }) }, '🔊')),
      el('div', { class: 'zh' }, r.zh.split('\n').slice(0, 4).map((l) => el('div', null, l))),
    );
  }
  const foot = el('div', { class: 'foot' });
  const fill = (entry) => {
    foot.textContent = '';
    if (entry) {
      const chunk = entry.kind === 'chunk';
      foot.append(el('span', { class: 'ok' }, `✓ ${chunk ? '已在语块本' : '已在生词本'} · ${MASTERY[entry.mastery] || '新词'}`), el('button', { class: 'btn sm', onClick: () => send({ type: 'show', view: chunk ? 'chunks' : 'words', id: entry.id }) }, '详情'));
    } else {
      foot.append(
        el('button', {
          class: 'btn sm',
          onClick: async () => {
            const a = await send({ type: 'add', word: r ? r.word : q });
            if (a.ok && a.entry) fill(a.entry);
          },
        }, /\s/.test(r ? r.word : q) ? '存为语块' : '加入生词本'),
      );
    }
  };
  fill(res.entry);
  box.append(foot);
}

async function initSettings() {
  const s = { ...DEFAULTS, ...(await chrome.storage.sync.get(null)) };
  const seg = $('mode');
  const paint = () => seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === s.mode));
  paint();
  seg.addEventListener('click', (e) => {
    const v = e.target.dataset && e.target.dataset.v;
    if (!v) return;
    s.mode = v;
    chrome.storage.sync.set({ mode: v });
    paint();
  });
  for (const k of ['aiExplain', 'highlight', 'logEncounters', 'autoSpeak', 'ignoreEditable']) {
    $(k).checked = Boolean(s[k]);
    $(k).addEventListener('change', (e) => chrome.storage.sync.set({ [k]: e.target.checked }));
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try {
    const u = tab && tab.url ? new URL(tab.url) : null;
    tabHost = u && /^https?:$/.test(u.protocol) ? u.hostname : '';
  } catch {
    tabHost = '';
  }
  $('host').textContent = tabHost || '本站';
  const block = $('blockSite');
  block.disabled = !tabHost;
  block.checked = Boolean(tabHost) && (s.blockedSites || []).includes(tabHost);
  block.addEventListener('change', (e) => {
    const list = new Set(s.blockedSites || []);
    if (e.target.checked) list.add(tabHost);
    else list.delete(tabHost);
    s.blockedSites = [...list];
    chrome.storage.sync.set({ blockedSites: s.blockedSites });
  });
}

$('retry').addEventListener('click', refresh);
$('launch').addEventListener('click', () => {
  // 生词本软件注册了 claudedict:// 协议，浏览器会询问是否打开
  chrome.tabs.create({ url: 'claudedict://open' });
  setTimeout(refresh, 4000);
});
$('review').addEventListener('click', () => send({ type: 'show', view: 'review' }).then(() => window.close()));
$('open').addEventListener('click', () => send({ type: 'show', view: 'words' }).then(() => window.close()));
$('q').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.value.trim()) lookup(e.target.value.trim());
});

refresh();
initSettings();
