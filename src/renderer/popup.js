// 划词弹窗（桌面全局划词）
import { html, render, useState, useEffect, useRef, useLayoutEffect } from './lib/preact.js';
import { MASTERY, SubjectChip, lines, highlight } from './lib/format.js';
import { speak } from './lib/speak.js';
import { Icon } from './components/icons.js';

const api = window.api;
let reqSeq = 0;

// 在模块加载时就注册监听（不能等组件的 useEffect：窗口隐藏时定时器被节流，
// 监听注册晚了会漏掉主进程发来的第一条消息）。缓存最新一条，组件挂载后补上。
const channel = { payload: null, subs: new Set() };
api.on('popup:show', (p) => {
  channel.payload = p;
  channel.subs.forEach((fn) => fn(p));
});

function useAIStream() {
  const [state, setState] = useState({ text: '', status: 'idle', error: '' });
  const cur = useRef(null);
  useEffect(() => {
    const off = api.on('ai:delta', ({ reqId, delta }) => {
      if (reqId !== cur.current) return;
      setState((s) => ({ ...s, text: s.text + delta }));
    });
    return off;
  }, []);
  const cancel = () => {
    if (cur.current) api.aiCancel(cur.current);
    cur.current = null;
  };
  const start = (req) => {
    cancel();
    const reqId = `p${Date.now()}-${++reqSeq}`;
    cur.current = reqId;
    setState({ text: '', status: 'loading', error: '' });
    api
      .aiStream({ ...req, reqId })
      .then((full) => {
        if (cur.current !== reqId) return;
        setState({ text: full, status: 'done', error: '' });
      })
      .catch((err) => {
        if (cur.current !== reqId) return;
        const msg = String(err.message || err).replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '');
        setState((s) => ({ ...s, status: msg === '已取消' ? 'idle' : 'error', error: msg }));
      });
  };
  const reset = () => {
    cancel();
    setState({ text: '', status: 'idle', error: '' });
  };
  return [state, start, reset];
}

function tokenize(text) {
  return text.split(/([A-Za-z][A-Za-z'’-]*)/g);
}

function AIBlock({ ai, label }) {
  if (ai.status === 'idle') return null;
  return html`<div class="ai-block">
    <div class="ai-head"><${Icon} name="sparkles" size=${14} /> ${label} ${ai.status === 'loading' && html`<span class="spinner"></span>`}</div>
    ${ai.status === 'error' ? html`<div class="err">${ai.error}</div>` : html`<div class="pre">${ai.text || (ai.status === 'loading' ? '思考中…' : '')}</div>`}
  </div>`;
}

function Lookup({ view, settings, setView, onBack }) {
  const [data, setData] = useState(view.data);
  const [busy, setBusy] = useState(false);
  const [ai, startAI, resetAI] = useAIStream();
  const r = data && data.result;
  const entry = data && data.entry;
  const word = r ? r.word : view.query;
  const phrase = Boolean(window.CDChunk && window.CDChunk.isMultiWord(word || view.query));

  useEffect(() => {
    setData(view.data);
    resetAI();
    if (settings.autoSpeak && word) speak(word, settings.speech);
    if (view.context && settings.aiReady && settings.popupAuto) startAI({ kind: 'explain', word: view.query, context: view.context });
  }, [view]);

  const add = async () => {
    setBusy(true);
    try {
      const res = await api.addWords([word], view.context ? { context: view.context, source: '桌面划词' } : {});
      const e = res.added[0] || res.existing[0];
      if (e) setData({ ...data, entry: e });
    } finally {
      setBusy(false);
    }
  };
  const relearn = async () => {
    const [e] = await api.setMastered([entry.id], false);
    if (e) setData({ ...data, entry: e });
  };

  return html`<div>
    <div class="head drag">
      ${onBack && html`<button class="icon-btn sm no-drag" title="返回" onClick=${onBack}><${Icon} name="back" /></button>`}
      <div class="title">
        <span class="word en">${word}</span>
        ${((entry && entry.phonetic) || (r && r.phonetic)) && html`<span class="ipa">${(entry && entry.phonetic) || r.phonetic}</span>`}
        ${word && html`<button class="icon-btn sm no-drag" title="发音" onClick=${() => speak(word, settings.speech)}><${Icon} name="volume" /></button>`}
      </div>
      <${HeadActions} setView=${setView} />
    </div>
    <div class="body">
      ${r && r.inflection && !r.inflection.independent && html`<div class="note">${r.inflection.form} 是 <b class="en">${r.inflection.base}</b> 的${r.inflection.types.join('、') || '变形'}</div>`}
      ${r && r.inflection && r.inflection.independent && html`<div class="note">原形：<a href="#" class="en" onClick=${(e) => { e.preventDefault(); api.lookup(r.inflection.base).then((d) => setView({ kind: 'lookup', query: r.inflection.base, data: d, context: view.context })); }}>${r.inflection.base}</a></div>`}
      ${r
        ? html`<div class="zh">${lines(r.zh).slice(0, 5).map((l) => html`<div>${l}</div>`)}</div>
            ${r.en && html`<div class="en-def en">${lines(r.en).slice(0, 2).map((l) => html`<div>${l}</div>`)}</div>`}`
        : html`<div class="muted">离线词典里没有“${view.query}”。${settings.aiReady ? '加入生词本后 AI 会生成释义。' : ''}</div>`}
      ${view.context && html`<div class="ctx en">${view.context}</div>`}
      <${AIBlock} ai=${ai} label="语境释义" />
      ${r && r.tags && r.tags.length > 0 && html`<div class="tags">${r.tags.map((t) => html`<span class="chip">${t}</span>`)}</div>`}
    </div>
    <div class="foot">
      ${entry
        ? html`<span class="in-book"><${Icon} name="bookmarkCheck" size=${16} /> ${entry.kind === 'chunk' ? '已在语块本' : '已在生词本'} · ${MASTERY[entry.mastery] ? MASTERY[entry.mastery].label : ''}</span>
            ${entry.subject && entry.subject !== '未分类' && html`<${SubjectChip} name=${entry.subject} />`}
            <span class="spacer"></span>
            ${entry.mastery === 'mastered' && entry.mastered && html`<button class="btn sm" onClick=${relearn}>重新学习</button>`}
            <button class="btn sm" onClick=${() => api.popupOpenMain(entry.kind === 'chunk' ? 'chunks' : 'words', entry.id)}>详情</button>`
        : html`<button class="btn primary sm" disabled=${busy || !word} onClick=${add}>${busy ? html`<span class="spinner"></span>` : html`<${Icon} name="bookmarkPlus" size=${16} />`} ${phrase ? '存为语块' : '加入生词本'}</button>
            <span class="spacer"></span>
            ${settings.aiReady && html`<span class="muted small">${phrase ? '复习时会在不同句子里再遇到它' : 'AI 会自动补全例句'}</span>`}`}
      ${view.context && !entry && settings.aiReady && !settings.popupAuto && ai.status === 'idle' &&
      html`<button class="btn sm" onClick=${() => startAI({ kind: 'explain', word: view.query, context: view.context })}><${Icon} name="sparkles" size=${14} /> 语境释义</button>`}
    </div>
  </div>`;
}

/** 整句里值得学的语块：AI 找出来，点“学这个”连同这句话一起存下 */
function SentenceChunks({ text }) {
  const [state, setState] = useState({ status: 'idle', list: [], added: {} });
  useEffect(() => setState({ status: 'idle', list: [], added: {} }), [text]);
  const find = async () => {
    setState({ status: 'loading', list: [], added: {} });
    try {
      const list = await api.extractChunks(text);
      setState({ status: 'done', list, added: {} });
    } catch (err) {
      setState({ status: 'error', list: [], added: {}, error: String(err.message || err).replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '') });
    }
  };
  const learn = async (c, i) => {
    try {
      const r = await api.addChunk({ text: c.base, context: text.length <= 600 ? text : '', source: '桌面划词', origin: 'sentence', zh: c.zh, en: c.en });
      setState((s) => ({ ...s, added: { ...s.added, [i]: r.created ? 'new' : 'old' } }));
    } catch (err) {
      setState((s) => ({ ...s, error: String(err.message || err) }));
    }
  };
  if (state.status === 'idle') {
    return html`<button class="btn sm" style="margin-top:8px" onClick=${find}><${Icon} name="layers" size=${14} /> 找出值得学的语块</button>`;
  }
  return html`<div class="ai-block chunks-found">
    <div class="ai-head"><${Icon} name="layers" size=${14} /> 这句话里值得学的语块 ${state.status === 'loading' && html`<span class="spinner"></span>`}</div>
    ${state.status === 'error' && html`<div class="err">${state.error}</div>`}
    ${state.status === 'done' && !state.list.length && html`<div class="muted small">这句话里没有特别值得学的语块。</div>`}
    ${state.list.map((c, i) => html`<div class="found">
      <div style="flex:1;min-width:0">
        <div><b class="en">${c.base}</b> <span class="muted small">${c.zh}</span></div>
        ${c.text && c.text.toLowerCase() !== c.base.toLowerCase() && html`<div class="muted small en">句子里是：${c.text}</div>`}
      </div>
      ${state.added[i]
        ? html`<span class="in-book"><${Icon} name="check" size=${14} /> ${state.added[i] === 'new' ? '已加入' : '已在学'}</span>`
        : html`<button class="btn sm" onClick=${() => learn(c, i)}><${Icon} name="plus" size=${14} /> 学这个</button>`}
    </div>`)}
  </div>`;
}

function Translate({ view, settings, setView }) {
  const [ai, startAI, resetAI] = useAIStream();
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    resetAI();
    if (settings.aiReady) startAI({ kind: 'translate', text: view.text });
  }, [view]);
  const pick = async (w) => {
    const d = await api.lookup(w);
    setView({ kind: 'lookup', query: w, data: d, context: view.text.length <= 600 ? view.text : '' }, true);
  };
  return html`<div>
    <div class="head drag">
      <div class="title"><${Icon} name="translate" size=${16} /> <span style="font-weight:600">翻译</span></div>
      <${HeadActions} setView=${setView} />
    </div>
    <div class="body">
      <div class=${`source en ${expanded ? '' : 'clamp'}`} onClick=${() => setExpanded(true)}>
        ${tokenize(view.text).map((t, i) => (i % 2 === 1 ? html`<span class="tok" onClick=${(e) => { e.stopPropagation(); pick(t); }}>${t}</span>` : t))}
      </div>
      <div class="muted small" style="margin:4px 0 2px">点击句子里的单词可以单独查</div>
      ${settings.aiReady
        ? html`<${AIBlock} ai=${ai} label="AI 翻译" />
            ${/[A-Za-z]{2,}/.test(view.text) && view.text.length <= 1500 && html`<${SentenceChunks} text=${view.text} />`}`
        : html`<div class="note">设置 OpenAI API Key 后可以翻译整段文字、找出句子里值得学的语块。</div>`}
    </div>
  </div>`;
}

function Search({ setView }) {
  const [q, setQ] = useState('');
  const ref = useRef(null);
  useEffect(() => {
    setTimeout(() => ref.current && ref.current.focus(), 50);
  }, []);
  const go = async () => {
    const term = q.trim();
    if (!term) return;
    if (/^[A-Za-z][A-Za-z'\- ]*$/.test(term) && term.split(' ').length <= 6) {
      const d = await api.lookup(term);
      setView({ kind: 'lookup', query: d.query || term, data: d }, true);
    } else setView({ kind: 'translate', text: term }, true);
  };
  return html`<div>
    <div class="head drag">
      <div class="title"><${Icon} name="search" size=${16} /> <span style="font-weight:600">查词</span></div>
      <${HeadActions} setView=${setView} />
    </div>
    <div class="body">
      <input ref=${ref} class="input en" placeholder="输入单词、短语或一句话，回车" value=${q} onInput=${(e) => setQ(e.target.value)} onKeyDown=${(e) => e.key === 'Enter' && !e.isComposing && go()} />
      <div class="muted small" style="margin-top:8px">提示：在任何软件里选中文字后连按两次 Ctrl+C，或按划词快捷键，就会弹出这个窗口。</div>
    </div>
  </div>`;
}

function HeadActions({ setView }) {
  const [pinned, setPinned] = useState(false);
  useEffect(() => api.on('popup:pinned', (v) => setPinned(Boolean(v))), []);
  useEffect(() => api.on('popup:hidden', () => setPinned(false)), []);
  return html`<div class="actions no-drag">
    <button class="icon-btn sm" title="查别的词" onClick=${() => setView({ kind: 'search' }, true)}><${Icon} name="search" /></button>
    <button class=${`icon-btn sm ${pinned ? 'active' : ''}`} title=${pinned ? '取消固定' : '固定窗口（点别处不关闭）'} onClick=${() => { api.popupPin(!pinned); setPinned(!pinned); }}><${Icon} name="pin" /></button>
    <button class="icon-btn sm" title="关闭 (Esc)" onClick=${() => api.popupClose()}><${Icon} name="x" /></button>
  </div>`;
}

function Popup() {
  const [stack, setStack] = useState([]);
  const [settings, setSettings] = useState({ aiReady: false, popupAuto: true, speech: {} });
  const rootRef = useRef(null);
  const shown = useRef(false);

  useEffect(() => {
    const onShow = (payload) => {
      shown.current = false;
      setSettings(payload.settings || {});
      setStack([payload]);
    };
    channel.subs.add(onShow);
    if (channel.payload) onShow(channel.payload); // 挂载前就到了的消息
    const off2 = api.on('popup:hidden', () => {
      shown.current = false;
    });
    const onKey = (e) => {
      if (e.key === 'Escape') api.popupClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      channel.subs.delete(onShow);
      off2();
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  // 内容渲染后把高度告诉主进程：第一次是“可以显示了”，之后是调整高度
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el || !stack.length) return undefined;
    const report = () => {
      const h = Math.ceil(el.getBoundingClientRect().height) + 2;
      if (!shown.current) {
        shown.current = true;
        api.popupReady(h);
      } else api.popupResize(h);
    };
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [stack]);

  const view = stack[stack.length - 1];
  const setView = (v, push = false) => setStack((s) => (push ? [...s, v] : [...s.slice(0, -1), v]));
  const back = stack.length > 1 ? () => setStack((s) => s.slice(0, -1)) : null;

  let content = null;
  if (view) {
    if (view.kind === 'lookup') content = html`<${Lookup} view=${view} settings=${settings} setView=${setView} onBack=${back} />`;
    else if (view.kind === 'translate') content = html`<${Translate} view=${view} settings=${settings} setView=${setView} />`;
    else content = html`<${Search} setView=${setView} />`;
  }
  return html`<div class="popup" ref=${rootRef}>${content}</div>`;
}

render(html`<${Popup} />`, document.getElementById('popup'));
