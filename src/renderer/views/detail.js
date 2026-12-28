import { html, useState, useEffect } from '../lib/preact.js';
import { useStore, toast, errMsg, allWords } from '../lib/store.js';
import { SubjectChip, MasteryChip, highlight, lines, dueLabel, relTime, fmtDate, isChunk, findSpans } from '../lib/format.js';
import { Icon } from '../components/icons.js';
import { SpeakButton, confirmDialog } from '../components/common.js';
import { ChunkDetail, ChunkRow } from './chunk-detail.js';

const api = window.api;

/** 抽屉：单词和语块用不同的详情页，可以互相跳转 */
export function EntryDrawer({ entry, onClose, onOpen }) {
  if (isChunk(entry)) return html`<${ChunkDetail} entry=${entry} onClose=${onClose} onOpen=${onOpen} />`;
  return html`<${WordDetail} entry=${entry} onClose=${onClose} onOpen=${onOpen} />`;
}

/** 旧词条只有“常见搭配”（如 "ubiquitous presence 无处不在的存在"）：拆出英文部分 */
function splitCollocation(s) {
  const m = /^([A-Za-z][A-Za-z'’\-/ .]*[A-Za-z.])\s*(.*)$/.exec(String(s || '').trim());
  return m ? { text: m[1].trim(), zh: m[2].trim() } : null;
}

/** 单词详情里的“语块”：在学的、AI 推荐的、自己加 */
function WordChunksSection({ e, onOpen, speech }) {
  const st = useStore();
  const [text, setText] = useState('');
  const forms = (window.CDChunk && window.CDChunk.formsOf(e.word)) || {};
  const saved = allWords().filter((c) => isChunk(c) && (c.parentId === e.id || (c.head || '').toLowerCase() === e.key || window.CDChunk.tokenize(c.word).some((t) => forms[t.w])));
  const savedKeys = new Set(saved.map((c) => window.CDChunk.normalize(c.word)));
  let sugg = (e.chunks || []).map((c, i) => ({ ...c, i }));
  if (!sugg.length) sugg = (e.collocations || []).map(splitCollocation).filter((c) => c && c.text.includes(' ')).map((c) => ({ ...c, legacy: true }));
  sugg = sugg.filter((c) => !savedKeys.has(window.CDChunk.normalize(c.text)));

  const learn = async (c) => {
    try {
      const r = c.legacy
        ? await api.addChunk({ text: c.text, zh: c.zh, head: e.word, parentId: e.id, origin: 'suggest' })
        : await api.learnSuggestion(e.id, c.i);
      toast(r.created ? `已加入语块：${r.entry.word}` : '这个语块已经在学了');
    } catch (err) {
      toast(errMsg(err), { type: 'error' });
    }
  };
  const addOwn = async () => {
    const t = text.trim();
    if (!t) return;
    try {
      const ctx = (e.contexts || []).find((c) => findSpans(c.text, t).length);
      const r = await api.addChunk({ text: t, head: e.word, parentId: e.id, origin: 'manual', context: ctx ? ctx.text : '', source: ctx ? ctx.source : '', url: ctx ? ctx.url : '' });
      setText('');
      toast(r.created ? `已加入语块：${r.entry.word}` : '这个语块已经在学了');
    } catch (err) {
      toast(errMsg(err), { type: 'error' });
    }
  };

  return html`<div class="sec" data-v=${st.version}>
    <h4>语块 <span class="muted small" style="font-weight:400">母语者总是连着说的词组，在语块里记单词更牢</span></h4>
    ${saved.map((c) => html`<${ChunkRow} c=${c} onOpen=${onOpen} />`)}
    ${sugg.map(
      (c) => html`<div class="wc-item">
        <div style="flex:1;min-width:0">
          <div><span class="en wc-text">${c.text}</span> <span class="muted small">${c.zh}</span></div>
          ${c.example && c.example.en && html`<div class="wc-ex en">${highlight(c.example.en, c.text, 'chunk')} <${SpeakButton} text=${c.example.en} speech=${speech} /></div>`}
        </div>
        <button class="btn sm" onClick=${() => learn(c)}><${Icon} name="plus" /> 学这个</button>
      </div>`,
    )}
    ${!saved.length && !sugg.length && html`<div class="muted small">${st.settings.ai.hasKey ? 'AI 生成释义时会推荐这个词最常用的语块。' : '设置 OpenAI API Key 后，AI 会推荐这个词最常用的语块。'}</div>`}
    <div class="row" style="margin-top:8px">
      <input class="input en" style="flex:1;height:30px" placeholder=${`自己加一个含 ${e.word} 的语块，回车`} value=${text}
        onInput=${(ev) => setText(ev.target.value)} onKeyDown=${(ev) => ev.key === 'Enter' && !ev.isComposing && addOwn()} />
    </div>
  </div>`;
}

function TagsInput({ value, onChange }) {
  const [text, setText] = useState('');
  const add = () => {
    const t = text.trim();
    if (t && !value.includes(t)) onChange([...value, t]);
    setText('');
  };
  return html`<div class="input tags-input" style="height:auto;min-height:34px;padding:3px 6px">
    ${value.map(
      (t) => html`<span class="chip tag">${t}<button class="icon-btn sm" style="width:18px;height:18px" onClick=${() => onChange(value.filter((x) => x !== t))} title="移除"><${Icon} name="x" size=${12} /></button></span>`,
    )}
    <input placeholder=${value.length ? '' : '输入分组名，回车添加（如：期中复习、BIO 101）'} value=${text} onInput=${(e) => setText(e.target.value)}
      onKeyDown=${(e) => {
        if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); add(); }
        if (e.key === 'Backspace' && !text && value.length) onChange(value.slice(0, -1));
      }} onBlur=${add} />
  </div>`;
}

function Editor({ entry, subjects, onDone }) {
  const [f, setF] = useState(() => ({
    word: entry.word,
    phonetic: entry.phonetic || '',
    pos: entry.pos || '',
    zh: entry.zh || '',
    en: entry.en || '',
    examples: (entry.examples || []).map((x) => ({ ...x })),
    subject: entry.subject,
    tags: [...(entry.tags || [])],
    note: entry.note || '',
  }));
  const [saving, setSaving] = useState(false);
  const set = (k, v) => setF({ ...f, [k]: v });
  const setEx = (i, k, v) => set('examples', f.examples.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const save = async () => {
    setSaving(true);
    try {
      await api.updateWord(entry.id, f);
      toast('已保存');
      onDone();
    } catch (err) {
      toast(errMsg(err), { type: 'error' });
    } finally {
      setSaving(false);
    }
  };
  const subjectList = subjects.includes(f.subject) ? subjects : [f.subject, ...subjects];
  return html`<div style="padding-top:14px">
    <div class="edit-field"><label>单词</label><input class="input en" value=${f.word} onInput=${(e) => set('word', e.target.value)} /></div>
    <div class="row" style="align-items:flex-start">
      <div class="edit-field" style="flex:1"><label>音标</label><input class="input ipa" style="color:var(--text)" value=${f.phonetic} onInput=${(e) => set('phonetic', e.target.value)} /></div>
      <div class="edit-field" style="width:140px"><label>词性</label><input class="input" value=${f.pos} onInput=${(e) => set('pos', e.target.value)} /></div>
    </div>
    <div class="edit-field"><label>中文释义（每行一个词性）</label><textarea class="input" rows="3" value=${f.zh} onInput=${(e) => set('zh', e.target.value)}></textarea></div>
    <div class="edit-field"><label>英文释义</label><textarea class="input en" rows="3" value=${f.en} onInput=${(e) => set('en', e.target.value)}></textarea></div>
    <div class="edit-field">
      <label>例句</label>
      ${f.examples.map(
        (x, i) => html`<div class="card" style="padding:8px;margin-bottom:8px;box-shadow:none">
          <div class="row">
            <input class="input en" placeholder="英文例句" value=${x.en} onInput=${(e) => setEx(i, 'en', e.target.value)} />
            <button class="icon-btn" title="删除例句" onClick=${() => set('examples', f.examples.filter((_, j) => j !== i))}><${Icon} name="trash" /></button>
          </div>
          <input class="input" style="margin-top:6px" placeholder="中文翻译" value=${x.zh} onInput=${(e) => setEx(i, 'zh', e.target.value)} />
        </div>`,
      )}
      <button class="btn sm" onClick=${() => set('examples', [...f.examples, { en: '', zh: '' }])}><${Icon} name="plus" /> 添加例句</button>
    </div>
    <div class="edit-field">
      <label>学科</label>
      <select class="input" value=${f.subject} onChange=${(e) => set('subject', e.target.value)}>
        ${subjectList.map((s) => html`<option value=${s}>${s}</option>`)}
      </select>
    </div>
    <div class="edit-field"><label>分组</label><${TagsInput} value=${f.tags} onChange=${(v) => set('tags', v)} /></div>
    <div class="edit-field"><label>笔记</label><textarea class="input" rows="3" placeholder="自己的理解、联想、易混词……" value=${f.note} onInput=${(e) => set('note', e.target.value)}></textarea></div>
    <div class="row" style="justify-content:flex-end;margin-top:8px">
      <button class="btn" onClick=${onDone}>取消</button>
      <button class="btn primary" disabled=${saving} onClick=${save}>保存</button>
    </div>
  </div>`;
}

export function WordDetail({ entry, onClose, onOpen }) {
  const st = useStore();
  const speech = st.settings.speech;
  const [editing, setEditing] = useState(false);
  const [dict, setDict] = useState(null);
  const [showDict, setShowDict] = useState(false);
  const e = entry;

  useEffect(() => {
    setEditing(false);
    setShowDict(false);
    let alive = true;
    api.lookup(e.word).then((r) => alive && setDict(r.result));
    return () => {
      alive = false;
    };
  }, [e.id]);

  useEffect(() => {
    const onKey = (ev) => {
      if (ev.key === 'Escape' && !editing && !document.querySelector('.modal-mask')) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing, onClose]);

  const act = async (fn, msg) => {
    try {
      await fn();
      if (msg) toast(msg);
    } catch (err) {
      toast(errMsg(err), { type: 'error' });
    }
  };

  const remove = async () => {
    const ok = await confirmDialog({ title: `删除“${e.word}”？`, message: '复习记录会一起删除，可以在提示条里撤销。', okText: '删除', danger: true });
    if (!ok) return;
    const removed = await api.removeWords([e.id]);
    onClose();
    toast(`已删除“${e.word}”`, { action: { label: '撤销', run: () => api.restoreWords(removed) }, duration: 6000 });
  };

  const removeContext = (i) => act(() => api.updateWord(e.id, { contexts: e.contexts.filter((_, j) => j !== i) }));

  const aiBusy = e.ai && (e.ai.status === 'pending' || e.ai.status === 'running');
  const s = e.srs || {};

  return html`<div class="drawer" role="dialog" aria-label=${`${e.word} 详情`}>
    <div class="drawer-head">
      <div class="row" style="align-items:flex-start">
        <div style="flex:1;min-width:0">
          <div class="word">${e.word}</div>
          <div class="row" style="gap:4px;margin-top:4px">
            ${e.phonetic && html`<span class="ipa" style="font-size:15px">${e.phonetic}</span>`}
            <${SpeakButton} text=${e.word} speech=${speech} size="" />
            ${e.pos && html`<span class="muted small">${e.pos}</span>`}
          </div>
        </div>
        <button class="icon-btn" title="关闭 (Esc)" onClick=${onClose}><${Icon} name="x" /></button>
      </div>
      <div class="meta">
        <${MasteryChip} m=${e.mastery} />
        <${SubjectChip} name=${e.subject} />
        ${(e.tags || []).map((t) => html`<span class="chip tag"><${Icon} name="tag" size=${12} /> ${t}</span>`)}
        ${(e.exam || []).map((t) => html`<span class="chip">${t}</span>`)}
      </div>
      ${!editing &&
      html`<div class="drawer-actions">
        <button class="btn sm" onClick=${() => setEditing(true)}><${Icon} name="edit" /> 编辑</button>
        <button class="btn sm" disabled=${aiBusy || !st.settings.ai.hasKey} title=${st.settings.ai.hasKey ? '' : '需要先设置 OpenAI API Key'} onClick=${() => act(() => api.regenerate([e.id]), 'AI 正在重新生成')}>
          ${aiBusy ? html`<span class="spinner"></span> 生成中` : html`<${Icon} name="sparkles" /> AI 重新生成`}
        </button>
        ${e.mastery === 'mastered' || e.mastered
          ? html`<button class="btn sm" onClick=${() => act(() => (e.mastered ? api.setMastered([e.id], false) : api.resetProgress([e.id])), '已放回复习，会重新安排复习')}><${Icon} name="review" /> 重新学习</button>`
          : html`<button class="btn sm" onClick=${() => act(() => api.setMastered([e.id], true), '已标记为已掌握，不再出现在复习里')}><${Icon} name="checkCircle" /> 我已掌握</button>`}
        <span class="spacer"></span>
        <button class="btn sm danger" onClick=${remove}><${Icon} name="trash" /> 删除</button>
      </div>`}
    </div>

    <div class="drawer-body">
      ${editing
        ? html`<${Editor} entry=${e} subjects=${st.settings.subjects} onDone=${() => setEditing(false)} />`
        : html`
          ${e.ai && e.ai.status === 'error' &&
          html`<div class="banner" style="margin-top:14px"><${Icon} name="alert" /><span>AI 生成失败：${e.ai.error}</span></div>`}

          <div class="sec">
            <h4>中文释义</h4>
            ${aiBusy && !e.zh ? html`<span class="shimmer"></span>` : html`<div class="zh-lines">${lines(e.zh).map((l) => html`<div>${l}</div>`)}</div>`}
          </div>

          <div class="sec">
            <h4>英文释义</h4>
            ${aiBusy && !e.en
              ? html`<span class="shimmer"></span><span class="shimmer" style="width:70%"></span>`
              : e.en
                ? html`<div class="zh-lines en">${lines(e.en).map((l) => html`<div>${l}</div>`)}</div>`
                : html`<span class="muted">—</span>`}
          </div>

          <div class="sec">
            <h4>例句</h4>
            ${aiBusy && !(e.examples || []).length
              ? html`<span class="shimmer"></span><span class="shimmer" style="width:80%"></span>`
              : (e.examples || []).length
                ? e.examples.map(
                    (x) => html`<div class="example">
                      <div class="en">${highlight(x.en, e.word)} <${SpeakButton} text=${x.en} speech=${speech} title="朗读例句" /></div>
                      <div class="zh">${x.zh}</div>
                    </div>`,
                  )
                : html`<span class="muted">${st.settings.ai.hasKey ? '还没有例句，点上面的“AI 重新生成”' : '设置 OpenAI API Key 后会自动生成例句'}</span>`}
          </div>

          ${(e.contexts || []).length > 0 &&
          html`<div class="sec">
            <h4>遇到它的原句</h4>
            ${e.contexts.map(
              (c, i) => html`<div class="ctx-item">
                <div class="row" style="align-items:flex-start">
                  <div class="en" style="flex:1">${highlight(c.text, e.word)}</div>
                  <button class="icon-btn sm" title="删除这条原句" onClick=${() => removeContext(i)}><${Icon} name="x" /></button>
                </div>
                ${c.meaning && html`<div class="meaning">💡 ${c.meaning}</div>`}
                ${c.zh && html`<div class="meaning muted">${c.zh}</div>`}
                ${(c.source || c.url) &&
                html`<div class="src">
                  ${c.url ? html`<a href=${c.url} title=${c.url} onClick=${(ev) => { ev.preventDefault(); api.openExternal(c.url); }}>${c.source || c.url}</a>` : c.source}
                  ${c.at ? html` · ${relTime(c.at)}` : ''}
                </div>`}
              </div>`,
            )}
          </div>`}

          <${WordChunksSection} e=${e} onOpen=${onOpen} speech=${speech} />

          ${((e.synonyms || []).length > 0 || e.memoryTip) &&
          html`<div class="sec">
            ${(e.synonyms || []).length > 0 &&
            html`<h4>近义词</h4>
              <div class="row" style="flex-wrap:wrap;gap:6px;margin-bottom:10px">${e.synonyms.map((w) => html`<span class="chip en">${w}</span>`)}</div>`}
            ${e.memoryTip && html`<h4>记忆提示</h4><div>${e.memoryTip}</div>`}
          </div>`}

          ${dict && dict.forms && dict.forms.length > 0 &&
          html`<div class="sec">
            <h4>词形变化</h4>
            <div class="row" style="flex-wrap:wrap;gap:4px 14px">${dict.forms.map((x) => html`<span><span class="muted small">${x.type}</span> <span class="en">${x.form}</span></span>`)}</div>
          </div>`}

          ${e.note && html`<div class="sec"><h4>笔记</h4><div class="pre">${e.note}</div></div>`}

          <div class="sec">
            <h4>复习情况</h4>
            <div class="kv">
              <span class="k">下次复习</span><span>${dueLabel(e)}</span>
              <span class="k">复习次数</span><span>${s.reps || 0} 次${s.lapses ? `，忘记 ${s.lapses} 次` : ''}</span>
              ${s.stability ? html`<span class="k">记忆稳定性</span><span>${s.stability < 1 ? '不到 1 天' : `约 ${Math.round(s.stability)} 天`}</span>` : null}
              ${s.last_review ? html`<span class="k">上次复习</span><span>${relTime(s.last_review)}</span>` : null}
              <span class="k">添加时间</span><span>${fmtDate(e.createdAt)}</span>
            </div>
            ${(s.reps || 0) > 0 &&
            html`<button class="btn sm" style="margin-top:10px" onClick=${async () => {
              const ok = await confirmDialog({ title: '重置复习进度？', message: '这个词会变回“新词”，重新开始复习。' });
              if (ok) act(() => api.resetProgress([e.id]), '已重置');
            }}><${Icon} name="reset" /> 重置进度</button>`}
          </div>

          ${dict &&
          html`<div class="sec">
            <h4 style="cursor:pointer" onClick=${() => setShowDict(!showDict)}>
              <${Icon} name="book" size=${14} /> 词典释义（ECDICT）<${Icon} name="chevronDown" size=${14} />
            </h4>
            ${showDict && html`<div class="pre small" style="color:var(--text-2)">${dict.zh}${dict.en ? `\n\n${dict.en}` : ''}</div>`}
          </div>`}
        `}
    </div>
  </div>`;
}
