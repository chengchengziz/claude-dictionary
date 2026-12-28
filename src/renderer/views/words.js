import { html, useState, useEffect, useMemo, useRef } from '../lib/preact.js';
import { useStore, allWords, toast, errMsg } from '../lib/store.js';
import { MASTERY, SubjectChip, MasteryChip, highlight, isDue, isChunk } from '../lib/format.js';
import { Icon } from '../components/icons.js';
import { Empty, SpeakButton, confirmDialog } from '../components/common.js';
import { EntryDrawer } from './detail.js';

const api = window.api;
const PAGE = 150;

const SORTS = {
  recent: { label: '最近添加', fn: (a, b) => b.createdAt - a.createdAt },
  oldest: { label: '最早添加', fn: (a, b) => a.createdAt - b.createdAt },
  alpha: { label: '字母顺序', fn: (a, b) => a.word.localeCompare(b.word, 'en', { sensitivity: 'base' }) },
  due: {
    label: '最该复习的在前',
    fn: (a, b) => {
      const da = a.srs && a.srs.state ? a.srs.due : Infinity;
      const db = b.srs && b.srs.state ? b.srs.due : Infinity;
      return da - db;
    },
  },
  hard: { label: '最常忘的在前', fn: (a, b) => (b.srs ? b.srs.lapses : 0) - (a.srs ? a.srs.lapses : 0) || (b.srs ? b.srs.difficulty : 0) - (a.srs ? a.srs.difficulty : 0) },
};

function matchSearch(w, q) {
  if (!q) return true;
  const s = q.toLowerCase();
  return w.word.toLowerCase().includes(s) || (w.zh || '').toLowerCase().includes(s) || (w.en || '').toLowerCase().includes(s) || (w.note || '').toLowerCase().includes(s);
}

function filterTitle(nav) {
  if (nav.search) return `搜索“${nav.search}”`;
  const f = nav.filter;
  if (f.kind === 'mastery') return MASTERY[f.value].label;
  if (f.kind === 'subject') return f.value;
  if (f.kind === 'tag') return `分组 · ${f.value}`;
  return '全部生词';
}

// ---------------- 添加生词 ----------------
function AddBar() {
  const [text, setText] = useState('');
  const [ctx, setCtx] = useState('');
  const [showCtx, setShowCtx] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef(null);
  const st = useStore();

  const grow = (el) => {
    el.style.height = 'auto';
    el.style.height = `${Math.min(160, el.scrollHeight + 2)}px`;
  };

  const submit = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const { added, existing } = await api.addWords(text, ctx.trim() ? { context: ctx.trim() } : {});
      const aiNote = added.some((a) => a.ai.status === 'pending') ? '，AI 正在生成释义和例句' : '';
      if (added.length && existing.length) toast(`已添加 ${added.length} 个词，另外 ${existing.length} 个原本就在生词本里${aiNote}`);
      else if (added.length === 1) toast(`已添加“${added[0].word}”${aiNote}`);
      else if (added.length) toast(`已添加 ${added.length} 个词${aiNote}`);
      else if (existing.length === 1) toast(`“${existing[0].word}”已经在生词本里了${ctx.trim() ? '，已补充这条原句' : ''}`);
      else if (existing.length) toast(`这 ${existing.length} 个词都已经在生词本里了`);
      else toast('没有识别到英文单词', { type: 'error' });
      setText('');
      setCtx('');
      if (ref.current) {
        ref.current.style.height = '';
        ref.current.focus();
      }
    } catch (err) {
      toast(errMsg(err), { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  return html`<div class="card addbar">
    <div class="row">
      <textarea
        ref=${ref}
        class="input en"
        rows="1"
        placeholder="输入生词，回车添加。可以一次粘贴很多个，用换行或逗号分隔；短语（如 take into account）会存为语块"
        value=${text}
        onInput=${(e) => { setText(e.target.value); grow(e.target); }}
        onKeyDown=${(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
            e.preventDefault();
            submit();
          }
        }}
      ></textarea>
      <button class=${`btn ${showCtx ? 'active' : ''}`} title="附上遇到这个词的原句，AI 会按原句里的意思解释" onClick=${() => setShowCtx(!showCtx)}>
        <${Icon} name="link" /> 原句
      </button>
      <button class="btn primary" disabled=${busy || !text.trim()} onClick=${submit}>
        ${busy ? html`<span class="spinner"></span>` : html`<${Icon} name="plus" />`} 添加
      </button>
    </div>
    ${showCtx &&
    html`<div class="ctx">
      <textarea class="input en" rows="2" placeholder="（可选）粘贴你遇到这个词的句子，例如：Smartphones have become ubiquitous in modern society." value=${ctx} onInput=${(e) => setCtx(e.target.value)}></textarea>
    </div>`}
    ${!st.settings.ai.hasKey &&
    html`<div class="hint">提示：设置 OpenAI API Key 后，每个新词会自动生成中英释义、例句并按学科分类。</div>`}
  </div>`;
}

// ---------------- 查词典（搜索的词不在生词本里时） ----------------
function DictCard({ query, speech }) {
  const [res, setRes] = useState(null);
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    let alive = true;
    const t = setTimeout(() => {
      api.lookup(query).then((r) => alive && setRes(r));
    }, 150);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [query]);
  if (!res || !res.result) return null;
  const r = res.result;
  if (res.entry) return null;
  const add = async () => {
    setAdding(true);
    try {
      const { added } = await api.addWords([r.word]);
      if (added[0]) toast(`已添加“${added[0].word}”`);
    } catch (err) {
      toast(errMsg(err), { type: 'error' });
    } finally {
      setAdding(false);
    }
  };
  return html`<div class="card" style="padding:14px 16px;margin-bottom:14px">
    <div class="row">
      <span class="en" style="font-size:18px;font-weight:650">${r.word}</span>
      <span class="ipa">${r.phonetic}</span>
      <${SpeakButton} text=${r.word} speech=${speech} />
      ${r.inflection && !r.inflection.independent && html`<span class="muted small">${r.inflection.form} 是 ${r.inflection.base} 的${r.inflection.types.join('/') || '变形'}</span>`}
      <span class="spacer"></span>
      <span class="muted small">词典结果 · 不在生词本里</span>
      <button class="btn primary sm" disabled=${adding} onClick=${add}><${Icon} name="bookmarkPlus" /> ${/\s/.test(r.word) ? '存为语块' : '加入生词本'}</button>
    </div>
    <div class="pre" style="margin-top:6px">${r.zh.split('\n').slice(0, 4).join('\n')}</div>
  </div>`;
}

// ---------------- 表格行 ----------------
function AIState({ e }) {
  const s = e.ai && e.ai.status;
  if (s === 'pending' || s === 'running') return html`<span class="ai-state"><span class="spinner"></span> AI 生成中…</span>`;
  if (s === 'error') return html`<span class="ai-state error" title=${e.ai.error || ''}><${Icon} name="alert" size=${14} /> AI 生成失败</span>`;
  return null;
}

function Row({ e, selected, checked, onCheck, onOpen, speech }) {
  const busy = e.ai && (e.ai.status === 'pending' || e.ai.status === 'running');
  const ex = e.examples && e.examples[0];
  const ctx = e.contexts && e.contexts[0];
  return html`<tr class=${selected ? 'selected' : ''} onClick=${() => onOpen(e.id)}>
    <td class="c-check" onClick=${(ev) => ev.stopPropagation()}>
      <input type="checkbox" checked=${checked} onChange=${() => onCheck(e.id)} aria-label=${`选择 ${e.word}`} />
    </td>
    <td>
      <div class="cell-word">
        <div class="w"><span class="txt">${e.word}</span><${SpeakButton} text=${e.word} speech=${speech} />${isChunk(e) && html`<span class="chip chunk-chip">语块</span>`}</div>
        ${e.phonetic && html`<div class="ipa">${e.phonetic}</div>`}
      </div>
    </td>
    <td>${busy && !e.zh ? html`<span class="shimmer"></span><span class="shimmer" style="width:60%"></span>` : html`<div class="clamp-3 pre">${e.zh}</div>`}</td>
    <td>${busy && !e.en ? html`<span class="shimmer"></span><span class="shimmer" style="width:70%"></span>` : html`<div class="clamp-3 pre en">${e.en || html`<span class="muted">—</span>`}</div>`}</td>
    <td class="cell-ex">
      ${ex
        ? html`<div class="clamp-2 en">${highlight(ex.en, e.word)}</div><div class="zh clamp-2">${ex.zh}</div>`
        : busy
          ? html`<${AIState} e=${e} />`
          : e.ai && e.ai.status === 'error'
            ? html`<${AIState} e=${e} />`
            : ctx
              ? html`<div class="clamp-2 en muted" title="原句">${highlight(ctx.text, e.word)}</div>`
              : html`<span class="muted">—</span>`}
    </td>
    <td>${busy && e.subject === '未分类' ? html`<span class="shimmer" style="width:60px"></span>` : html`<${SubjectChip} name=${e.subject} />`}</td>
    <td><${MasteryChip} m=${e.mastery} /></td>
  </tr>`;
}

// ---------------- 批量操作 ----------------
function BulkBar({ ids, clear, subjects }) {
  const n = ids.length;
  const [tag, setTag] = useState('');
  const run = async (fn, msg) => {
    try {
      await fn();
      if (msg) toast(msg);
      clear();
    } catch (err) {
      toast(errMsg(err), { type: 'error' });
    }
  };
  const remove = async () => {
    const ok = await confirmDialog({ title: `删除 ${n} 个词？`, message: '删除后复习记录也会一起删除。删除后可以在提示条里撤销。', okText: '删除', danger: true });
    if (!ok) return;
    const removed = await api.removeWords(ids);
    clear();
    toast(`已删除 ${removed.length} 个词`, { action: { label: '撤销', run: () => api.restoreWords(removed) }, duration: 6000 });
  };
  return html`<div class="bulkbar">
    <b>已选 ${n} 个</b>
    <button class="btn sm" onClick=${() => run(() => api.setMastered(ids, true), '已标记为已掌握')}><${Icon} name="checkCircle" /> 标记已掌握</button>
    <button class="btn sm" onClick=${() => run(() => api.setMastered(ids, false), '已放回复习')}><${Icon} name="review" /> 放回复习</button>
    <button class="btn sm" onClick=${() => run(() => api.regenerate(ids), 'AI 正在重新生成')}><${Icon} name="sparkles" /> AI 重新生成</button>
    <select class="input" style="width:auto;height:28px" onChange=${(e) => {
      const v = e.target.value;
      e.target.value = '';
      if (v) run(() => Promise.all(ids.map((id) => api.updateWord(id, { subject: v }))), `已改为“${v}”`);
    }}>
      <option value="">设置学科…</option>
      ${subjects.map((s) => html`<option value=${s}>${s}</option>`)}
    </select>
    <input class="input" style="width:130px;height:28px" placeholder="加入分组…" value=${tag} onInput=${(e) => setTag(e.target.value)}
      onKeyDown=${(e) => {
        if (e.key !== 'Enter' || !tag.trim()) return;
        const t = tag.trim();
        const words = allWords().filter((w) => ids.includes(w.id));
        run(() => Promise.all(words.map((w) => api.updateWord(w.id, { tags: [...(w.tags || []), t] }))), `已加入分组“${t}”`);
        setTag('');
      }} />
    <span class="spacer"></span>
    <button class="btn sm danger" onClick=${remove}><${Icon} name="trash" /> 删除</button>
    <button class="icon-btn sm" title="取消选择" onClick=${clear}><${Icon} name="x" /></button>
  </div>`;
}

// ---------------- 主视图 ----------------
export function WordsView({ nav, setNav }) {
  const st = useStore();
  const [sort, setSort] = useState('recent');
  const [limit, setLimit] = useState(PAGE);
  const [checked, setChecked] = useState(new Set());
  const [openId, setOpenId] = useState(nav.openId || null);
  const speech = st.settings.speech;

  useEffect(() => {
    if (nav.openId) setOpenId(nav.openId);
  }, [nav.openId]);
  useEffect(() => {
    setLimit(PAGE);
    setChecked(new Set());
  }, [nav.filter.kind, nav.filter.value, nav.search]);

  const list = useMemo(() => {
    const f = nav.filter;
    const q = nav.search.trim();
    return allWords()
      .filter((w) => {
        if (q) return matchSearch(w, q);
        if (isChunk(w)) return false;
        if (f.kind === 'mastery') return w.mastery === f.value;
        if (f.kind === 'subject') return w.subject === f.value;
        if (f.kind === 'tag') return (w.tags || []).includes(f.value);
        return true;
      })
      .sort(SORTS[sort].fn);
  }, [st.version, nav.filter.kind, nav.filter.value, nav.search, sort]);

  const stats = useMemo(() => {
    const all = allWords();
    return {
      missing: all.filter((w) => !isChunk(w) && (!w.ai || w.ai.status === 'none' || w.ai.status === 'error')).length,
      due: all.filter((w) => isDue(w)).length,
    };
  }, [st.version]);

  const toggle = (id) => {
    const s = new Set(checked);
    if (s.has(id)) s.delete(id);
    else s.add(id);
    setChecked(s);
  };
  const shown = list.slice(0, limit);
  const allChecked = shown.length > 0 && shown.every((w) => checked.has(w.id));
  const openEntry = openId ? st.words.get(openId) : null;

  const completeMissing = async () => {
    try {
      const n = await api.completeMissing();
      toast(`AI 开始为 ${n} 个词生成释义`);
    } catch (err) {
      toast(errMsg(err), { type: 'error' });
    }
  };

  return html`<div class="view">
    <div class="view-head">
      <h1>${filterTitle(nav)}</h1>
      <span class="sub">${list.length} 个词</span>
      <span class="spacer"></span>
      ${list.length > 1 &&
      html`<select class="input" style="width:auto;height:32px" value=${sort} onChange=${(e) => setSort(e.target.value)} title="排序">
        ${Object.entries(SORTS).map(([k, s]) => html`<option value=${k}>${s.label}</option>`)}
      </select>`}
      ${stats.due > 0 && html`<button class="btn primary" onClick=${() => setNav({ ...nav, view: 'review' })}><${Icon} name="review" /> 复习 ${stats.due} 个到期的</button>`}
    </div>

    ${!nav.search && html`<${AddBar} />`}

    ${!st.settings.ai.hasKey
      ? html`<div class="banner">
          <${Icon} name="info" />
          <span>还没有设置 OpenAI API Key，新词目前只有离线词典的释义，没有例句和学科分类。</span>
          <span class="spacer"></span>
          <button class="btn sm primary" onClick=${() => setNav({ ...nav, view: 'settings' })}>去设置</button>
        </div>`
      : stats.missing > 0 &&
        html`<div class="banner info">
          <${Icon} name="sparkles" />
          <span>有 ${stats.missing} 个词还没有 AI 释义和例句（或上次生成失败）。</span>
          <span class="spacer"></span>
          <button class="btn sm primary" onClick=${completeMissing}>一键补全</button>
        </div>`}

    ${nav.search.trim() && html`<${DictCard} query=${nav.search.trim()} speech=${speech} />`}

    ${checked.size > 0 && html`<${BulkBar} ids=${[...checked]} clear=${() => setChecked(new Set())} subjects=${st.settings.subjects} />`}

    ${list.length === 0
      ? nav.search
        ? html`<${Empty} icon="🔍" title="生词本里没有找到">换个关键词试试，或者把它加入生词本。</${Empty}>`
        : html`<${Empty} icon="📝" title=${nav.filter.kind === 'all' ? '生词本还是空的' : '这里还没有词'}>
            ${nav.filter.kind === 'all'
              ? html`在上面输入生词，或者在网页 / PDF 里选中单词后<b>连按两次 Ctrl+C</b>查词并加入。`
              : '换个分类看看吧。'}
          </${Empty}>`
      : html`<div class="card table-wrap">
          <table class="words">
            <thead>
              <tr>
                <th class="c-check"><input type="checkbox" checked=${allChecked} onChange=${() => setChecked(allChecked ? new Set() : new Set(shown.map((w) => w.id)))} aria-label="全选" /></th>
                <th class="c-word">单词</th>
                <th class="c-zh">中文释义</th>
                <th class="c-en">英文释义</th>
                <th class="c-ex">例句</th>
                <th class="c-subject">学科</th>
                <th class="c-mastery">掌握</th>
              </tr>
            </thead>
            <tbody>
              ${shown.map((e) => html`<${Row} key=${e.id} e=${e} selected=${openId === e.id} checked=${checked.has(e.id)} onCheck=${toggle} onOpen=${setOpenId} speech=${speech} />`)}
            </tbody>
          </table>
          ${list.length > limit && html`<div class="load-more"><button class="btn" onClick=${() => setLimit(limit + PAGE)}>再显示 ${Math.min(PAGE, list.length - limit)} 个（共 ${list.length}）</button></div>`}
        </div>`}

    ${openEntry && html`<${EntryDrawer} entry=${openEntry} onClose=${() => setOpenId(null)} onOpen=${setOpenId} />`}
  </div>`;
}
