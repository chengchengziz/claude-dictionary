import { html, render, useState, useEffect, useMemo } from './lib/preact.js';
import { initStore, useStore, allWords } from './lib/store.js';
import { isDue, MASTERY, subjectHue, isChunk } from './lib/format.js';
import { Icon } from './components/icons.js';
import { Toasts, Modals } from './components/common.js';
import { WordsView } from './views/words.js';
import { ChunksView } from './views/chunks.js';
import { ReviewView } from './views/review.js';
import { StatsView } from './views/stats.js';
import { SettingsView } from './views/settings.js';

const api = window.api;

// 主进程发来的“跳转到某页”在模块加载时就开始监听，组件挂载前到达的也不会丢
const navChannel = { last: null, subs: new Set() };
api.on('nav', (msg) => {
  navChannel.last = msg;
  navChannel.subs.forEach((fn) => fn(msg));
});

function Sidebar({ nav, setNav }) {
  const st = useStore();
  const all = allWords();
  const words = all.filter((w) => !isChunk(w));
  const counts = useMemo(() => {
    const mastery = { new: 0, learning: 0, mastered: 0 };
    const subjects = {};
    const tags = {};
    let due = 0;
    let chunks = 0;
    const now = Date.now();
    for (const w of all) {
      if (isDue(w, now)) due++;
      if (isChunk(w)) {
        chunks++;
        continue;
      }
      mastery[w.mastery] = (mastery[w.mastery] || 0) + 1;
      subjects[w.subject] = (subjects[w.subject] || 0) + 1;
      for (const t of w.tags || []) tags[t] = (tags[t] || 0) + 1;
    }
    return { mastery, subjects, tags, due, chunks };
  }, [st.version]);

  const subjectOrder = (st.settings && st.settings.subjects) || [];
  const subjects = Object.entries(counts.subjects).sort((a, b) => {
    const ia = subjectOrder.indexOf(a[0]);
    const ib = subjectOrder.indexOf(b[0]);
    return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || b[1] - a[1];
  });
  const tags = Object.entries(counts.tags).sort((a, b) => a[0].localeCompare(b[0], 'zh'));
  const isFilter = (kind, value) => nav.view === 'words' && nav.filter.kind === kind && nav.filter.value === value;
  const go = (filter) => setNav({ view: 'words', filter, search: '' });

  return html`<aside class="sidebar">
    <button class=${`nav-item ${isFilter('all', null) && !nav.search ? 'active' : ''}`} onClick=${() => go({ kind: 'all', value: null })}>
      <${Icon} name="book" /> 生词本 <span class="count">${words.length}</span>
    </button>
    <button class=${`nav-item ${nav.view === 'chunks' ? 'active' : ''}`} onClick=${() => setNav({ ...nav, view: 'chunks', search: '' })}>
      <${Icon} name="layers" /> 语块 <span class="count">${counts.chunks}</span>
    </button>
    <button class=${`nav-item ${nav.view === 'review' ? 'active' : ''}`} onClick=${() => setNav({ ...nav, view: 'review' })}>
      <${Icon} name="review" /> 复习 ${counts.due ? html`<span class="badge">${counts.due}</span>` : null}
    </button>
    <button class=${`nav-item ${nav.view === 'stats' ? 'active' : ''}`} onClick=${() => setNav({ ...nav, view: 'stats' })}>
      <${Icon} name="chart" /> 统计
    </button>
    <button class=${`nav-item ${nav.view === 'settings' ? 'active' : ''}`} onClick=${() => setNav({ ...nav, view: 'settings' })}>
      <${Icon} name="settings" /> 设置
    </button>

    <div class="side-title">掌握程度</div>
    ${Object.entries(MASTERY).map(
      ([k, info]) => html`<button class=${`nav-item sub ${isFilter('mastery', k) ? 'active' : ''}`} onClick=${() => go({ kind: 'mastery', value: k })}>
        <span class=${`dot ${info.cls}`}></span> ${info.label} <span class="count">${counts.mastery[k] || 0}</span>
      </button>`,
    )}

    ${subjects.length > 0 &&
    html`<div class="side-title">学科</div>
      ${subjects.map(
        ([name, n]) => html`<button class=${`nav-item sub ${isFilter('subject', name) ? 'active' : ''}`} onClick=${() => go({ kind: 'subject', value: name })}>
          <span class="dot" style=${`background:hsl(${subjectHue(name)} 55% 55%)`}></span> ${name} <span class="count">${n}</span>
        </button>`,
      )}`}

    ${tags.length > 0 &&
    html`<div class="side-title">分组</div>
      ${tags.map(
        ([name, n]) => html`<button class=${`nav-item sub ${isFilter('tag', name) ? 'active' : ''}`} onClick=${() => go({ kind: 'tag', value: name })}>
          <${Icon} name="tag" size=${15} /> ${name} <span class="count">${n}</span>
        </button>`,
      )}`}
  </aside>`;
}

function Topbar({ nav, setNav }) {
  const st = useStore();
  const q = st.queue;
  const busy = q.queued + q.running + q.waiting;
  return html`<header class="topbar">
    <div class="brand"><img src="assets/icon.png" alt="" onError=${(e) => (e.target.style.display = 'none')} /> 生词本</div>
    <div class="search">
      <${Icon} name="search" />
      <input
        class="input"
        id="global-search"
        placeholder="搜索生词或查词典（Ctrl+F）"
        value=${nav.search}
        onInput=${(e) => setNav({ view: 'words', filter: { kind: 'all', value: null }, search: e.target.value })}
        onKeyDown=${(e) => e.key === 'Escape' && setNav({ ...nav, search: '' })}
      />
    </div>
    <div class="spacer"></div>
    ${busy > 0 && html`<div class="status"><span class="spinner"></span> AI 正在生成 ${busy} 个词</div>`}
  </header>`;
}

function App() {
  const st = useStore();
  const [nav, setNav] = useState({ view: 'words', filter: { kind: 'all', value: null }, search: '', openId: null });

  useEffect(() => {
    const onNav = ({ view, id }) => {
      if ((view === 'words' || view === 'chunks') && id) setNav({ view, filter: { kind: 'all', value: null }, search: '', openId: id });
      else setNav((n) => ({ ...n, view: view || 'words' }));
    };
    navChannel.subs.add(onNav);
    if (navChannel.last) onNav(navChannel.last);
    const off = () => navChannel.subs.delete(onNav);
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        const el = document.getElementById('global-search');
        if (el) { el.focus(); el.select(); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      off();
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  if (!st.ready) return html`<div class="empty" style="height:100%"><span class="spinner"></span></div>`;

  let view;
  if (nav.view === 'review') view = html`<${ReviewView} setNav=${setNav} />`;
  else if (nav.view === 'stats') view = html`<${StatsView} />`;
  else if (nav.view === 'settings') view = html`<${SettingsView} />`;
  else if (nav.view === 'chunks') view = html`<${ChunksView} nav=${nav} setNav=${setNav} />`;
  else view = html`<${WordsView} nav=${nav} setNav=${setNav} />`;

  return html`<div class="shell">
    <${Topbar} nav=${nav} setNav=${setNav} />
    <${Sidebar} nav=${nav} setNav=${setNav} />
    <main class="main">${view}</main>
    <${Toasts} />
    <${Modals} />
  </div>`;
}

initStore().catch((err) => {
  document.getElementById('app').textContent = `加载失败：${err.message}`;
});
render(html`<${App} />`, document.getElementById('app'));
