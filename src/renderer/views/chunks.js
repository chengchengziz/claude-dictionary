// 语块本：母语者整块使用的词组。来自你读到的句子、AI 推荐、划词保存
import { html, useState, useEffect, useMemo, useRef } from '../lib/preact.js';
import { useStore, allWords, toast, errMsg } from '../lib/store.js';
import { MASTERY, MasteryChip, highlight, isDue, isChunk, firstLine, CHUNK_ORIGIN } from '../lib/format.js';
import { Icon } from '../components/icons.js';
import { Empty, SpeakButton } from '../components/common.js';
import { EntryDrawer } from './detail.js';

const api = window.api;
const PAGE = 150;

function ChunkAddBar() {
  const [text, setText] = useState('');
  const [ctx, setCtx] = useState('');
  const [showCtx, setShowCtx] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef(null);
  const submit = async () => {
    const t = text.trim();
    if (!t || busy) return;
    setBusy(true);
    try {
      const r = await api.addChunk({ text: t, context: ctx.trim(), source: ctx.trim() ? '手动添加' : '', origin: 'manual' });
      toast(r.created ? `已加入语块：${r.entry.word}` : `“${r.entry.word}”已经在学了${ctx.trim() ? '，已补充这句' : ''}`);
      setText('');
      setCtx('');
      if (ref.current) ref.current.focus();
    } catch (err) {
      toast(errMsg(err), { type: 'error' });
    } finally {
      setBusy(false);
    }
  };
  return html`<div class="card addbar">
    <div class="row">
      <input ref=${ref} class="input en" placeholder="输入一个语块，比如 take sth into account、it turns out that…，回车添加" value=${text}
        onInput=${(e) => setText(e.target.value)} onKeyDown=${(e) => e.key === 'Enter' && !e.isComposing && submit()} />
      <button class=${`btn ${showCtx ? 'active' : ''}`} title="附上你遇到它的句子：复习时会先在这句话里再遇到它" onClick=${() => setShowCtx(!showCtx)}>
        <${Icon} name="link" /> 原句
      </button>
      <button class="btn primary" disabled=${busy || !text.trim()} onClick=${submit}>
        ${busy ? html`<span class="spinner"></span>` : html`<${Icon} name="plus" />`} 添加
      </button>
    </div>
    ${showCtx && html`<div class="ctx"><textarea class="input en" rows="2" placeholder="（推荐）粘贴你遇到它的那句话" value=${ctx} onInput=${(e) => setCtx(e.target.value)}></textarea></div>`}
  </div>`;
}

function Intro() {
  return html`<div class="card chunk-intro">
    <h3>为什么要学语块？</h3>
    <p>母语者说话不是一个词一个词拼起来的，而是一块一块地说：<b class="en">play a role in</b>、<b class="en">take sth into account</b>、<b class="en">it turns out that</b>。外国小孩也不是背出来的：他们在不同场景里一遍遍听到同一个语块，从情境里明白意思，然后拿来表达自己。</p>
    <p>所以这里的语块主要来自<b>你真正读到的句子</b>：</p>
    <ul>
      <li>加生词时附上原句，AI 会把这个词在原句里所在的语块存下来</li>
      <li>在网页或任何软件里选中一个短语，点“存为语块”；翻译整句时点“找出值得学的语块”</li>
      <li>单词详情里有 AI 推荐的最常用语块，点“学这个”</li>
    </ul>
    <p>复习时它会出现在<b>不同的句子</b>里（你遇到的原句、网页上又遇到的、你自己写的、故事里的）：先听、从上下文理解、跟读；记牢以后，再给你一个场景让你自己说出来。</p>
  </div>`;
}

function Row({ e, selected, onOpen, speech, parentWord }) {
  const busy = e.ai && (e.ai.status === 'pending' || e.ai.status === 'running');
  const ctx = (e.contexts || [])[0];
  const ex = (e.examples || [])[0];
  const sample = ctx ? ctx.text : ex ? ex.en : '';
  return html`<tr class=${selected ? 'selected' : ''} onClick=${() => onOpen(e.id)}>
    <td>
      <div class="cell-word">
        <div class="w"><span class="txt">${e.word}</span><${SpeakButton} text=${e.word} speech=${speech} /></div>
        ${e.pattern && e.pattern.toLowerCase() !== e.word.toLowerCase() && html`<div class="pattern en">${e.pattern}</div>`}
      </div>
    </td>
    <td>${busy && !e.en && !e.zh ? html`<span class="shimmer"></span><span class="shimmer" style="width:60%"></span>` : html`
      ${e.en && html`<div class="clamp-2 en">${firstLine(e.en)}</div>`}
      <div class="clamp-2 muted">${firstLine(e.zh)}</div>`}</td>
    <td class="cell-ex">${sample ? html`<div class="clamp-2 en">${highlight(sample, e.word, 'chunk')}</div>${ctx && html`<div class="muted small">${ctx.own ? '你写的' : ctx.seen ? '网页上遇到' : ctx.story ? '故事里' : '你遇到的原句'}</div>`}` : busy ? html`<span class="ai-state"><span class="spinner"></span> AI 生成中…</span>` : html`<span class="muted">—</span>`}</td>
    <td>${parentWord ? html`<span class="chip en">${parentWord}</span>` : html`<span class="muted small">${CHUNK_ORIGIN[e.origin] || ''}</span>`}</td>
    <td><${MasteryChip} m=${e.mastery} chunk=${true} /></td>
  </tr>`;
}

export function ChunksView({ nav, setNav }) {
  const st = useStore();
  const [filter, setFilter] = useState('all');
  const [limit, setLimit] = useState(PAGE);
  const [openId, setOpenId] = useState(nav.openId || null);
  const speech = st.settings.speech;

  useEffect(() => {
    if (nav.openId) setOpenId(nav.openId);
  }, [nav.openId]);

  const chunks = useMemo(() => allWords().filter(isChunk), [st.version]);
  const list = useMemo(
    () => chunks.filter((c) => filter === 'all' || c.mastery === filter).sort((a, b) => b.createdAt - a.createdAt),
    [st.version, filter],
  );
  const due = chunks.filter((c) => isDue(c)).length;
  const counts = { all: chunks.length, new: 0, learning: 0, mastered: 0 };
  for (const c of chunks) counts[c.mastery]++;
  const shown = list.slice(0, limit);
  const openEntry = openId ? st.words.get(openId) : null;

  return html`<div class="view">
    <div class="view-head">
      <h1>语块</h1>
      <span class="sub">${chunks.length} 个 · 母语者整块使用的词组</span>
      <span class="spacer"></span>
      ${due > 0 && html`<button class="btn primary" onClick=${() => setNav({ ...nav, view: 'review' })}><${Icon} name="review" /> 复习 ${due} 个到期的</button>`}
    </div>

    <${ChunkAddBar} />
    ${chunks.length < 3 && html`<${Intro} />`}

    ${chunks.length > 0 &&
    html`<div class="seg" style="margin-bottom:12px;display:inline-flex">
      <button class=${filter === 'all' ? 'on' : ''} onClick=${() => setFilter('all')}>全部 ${counts.all}</button>
      ${Object.entries(MASTERY).map(([k, m]) => html`<button class=${filter === k ? 'on' : ''} onClick=${() => setFilter(k)}>${k === 'new' ? '新的' : m.label} ${counts[k]}</button>`)}
    </div>`}

    ${list.length === 0
      ? chunks.length > 0 && html`<${Empty} icon="🧩" title="这里还没有语块">换个分类看看吧。</${Empty}>`
      : html`<div class="card table-wrap">
          <table class="words chunks">
            <thead>
              <tr>
                <th class="c-word">语块</th>
                <th class="c-en">意思</th>
                <th class="c-ex">遇到它的句子</th>
                <th class="c-subject">来自</th>
                <th class="c-mastery">掌握</th>
              </tr>
            </thead>
            <tbody>
              ${shown.map((e) => {
                const parent = e.parentId ? st.words.get(e.parentId) : null;
                return html`<${Row} key=${e.id} e=${e} selected=${openId === e.id} onOpen=${setOpenId} speech=${speech} parentWord=${parent ? parent.word : e.head} />`;
              })}
            </tbody>
          </table>
          ${list.length > limit && html`<div class="load-more"><button class="btn" onClick=${() => setLimit(limit + PAGE)}>再显示 ${Math.min(PAGE, list.length - limit)} 个（共 ${list.length}）</button></div>`}
        </div>`}

    ${openEntry && html`<${EntryDrawer} entry=${openEntry} onClose=${() => setOpenId(null)} onOpen=${setOpenId} />`}
  </div>`;
}
