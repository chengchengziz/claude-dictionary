// 语块详情抽屉：意思、遇到它的句子、例句、情景练习、用它说说你自己、复习情况
import { html, useState, useEffect } from '../lib/preact.js';
import { useStore, toast, errMsg } from '../lib/store.js';
import { SubjectChip, MasteryChip, highlight, lines, dueLabel, relTime, fmtDate, SENTENCE_KIND, CHUNK_ORIGIN, firstLine } from '../lib/format.js';
import { Icon } from '../components/icons.js';
import { SpeakButton, confirmDialog } from '../components/common.js';
import { CoachBox } from '../components/chunk.js';

const api = window.api;

function ChunkEditor({ entry, subjects, onDone }) {
  const [f, setF] = useState(() => ({
    word: entry.word,
    pattern: entry.pattern || '',
    zh: entry.zh || '',
    en: entry.en || '',
    usage: entry.usage || '',
    examples: (entry.examples || []).map((x) => ({ ...x })),
    scene: { situation: (entry.scene && entry.scene.situation) || '', answer: (entry.scene && entry.scene.answer) || '' },
    subject: entry.subject,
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
    <div class="edit-field"><label>语块（可替换的部分用 sb / sth / doing）</label><input class="input en" value=${f.word} onInput=${(e) => set('word', e.target.value)} /></div>
    <div class="edit-field"><label>句型（可选，如 play a/an (adj.) role in sth）</label><input class="input en" value=${f.pattern} onInput=${(e) => set('pattern', e.target.value)} /></div>
    <div class="edit-field"><label>英文解释</label><input class="input en" value=${f.en} onInput=${(e) => set('en', e.target.value)} /></div>
    <div class="edit-field"><label>中文意思</label><input class="input" value=${f.zh} onInput=${(e) => set('zh', e.target.value)} /></div>
    <div class="edit-field"><label>用法提示</label><input class="input" value=${f.usage} onInput=${(e) => set('usage', e.target.value)} /></div>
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
      <label>情景表达练习</label>
      <textarea class="input en" rows="2" placeholder="场景（英文）：Your friend asks… You want to say…" value=${f.scene.situation} onInput=${(e) => set('scene', { ...f.scene, situation: e.target.value })}></textarea>
      <input class="input en" style="margin-top:6px" placeholder="母语者会说的一句话" value=${f.scene.answer} onInput=${(e) => set('scene', { ...f.scene, answer: e.target.value })} />
    </div>
    <div class="edit-field">
      <label>学科</label>
      <select class="input" value=${f.subject} onChange=${(e) => set('subject', e.target.value)}>
        ${subjectList.map((s) => html`<option value=${s}>${s}</option>`)}
      </select>
    </div>
    <div class="edit-field"><label>笔记</label><textarea class="input" rows="2" value=${f.note} onInput=${(e) => set('note', e.target.value)}></textarea></div>
    <div class="row" style="justify-content:flex-end;margin-top:8px">
      <button class="btn" onClick=${onDone}>取消</button>
      <button class="btn primary" disabled=${saving} onClick=${save}>保存</button>
    </div>
  </div>`;
}

export function ChunkDetail({ entry, onClose, onOpen }) {
  const st = useStore();
  const speech = st.settings.speech;
  const [editing, setEditing] = useState(false);
  const e = entry;

  useEffect(() => setEditing(false), [e.id]);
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
  const parent = e.parentId ? st.words.get(e.parentId) : [...st.words.values()].find((w) => w.kind !== 'chunk' && e.head && w.key === e.head.toLowerCase());

  return html`<div class="drawer chunk-drawer" role="dialog" aria-label=${`${e.word} 详情`}>
    <div class="drawer-head">
      <div class="row" style="align-items:flex-start">
        <div style="flex:1;min-width:0">
          <div class="word">${e.word}</div>
          <div class="row" style="gap:4px;margin-top:4px">
            <${SpeakButton} text=${e.word} speech=${speech} size="" />
            ${e.pattern && e.pattern.toLowerCase() !== e.word.toLowerCase() && html`<span class="pattern en">${e.pattern}</span>`}
          </div>
        </div>
        <button class="icon-btn" title="关闭 (Esc)" onClick=${onClose}><${Icon} name="x" /></button>
      </div>
      <div class="meta">
        <span class="chip chunk-chip">语块</span>
        <${MasteryChip} m=${e.mastery} chunk=${true} />
        ${e.subject && e.subject !== '未分类' && html`<${SubjectChip} name=${e.subject} />`}
        ${e.origin && CHUNK_ORIGIN[e.origin] && html`<span class="chip">${CHUNK_ORIGIN[e.origin]}</span>`}
        ${parent && html`<button class="chip tag link" title="打开这个单词" onClick=${() => onOpen && onOpen(parent.id)}>来自 <b class="en">${parent.word}</b></button>`}
        ${e.seen > 0 && html`<span class="chip" title="扩展在你读的网页上又遇到它的次数">网页上遇到 ${e.seen} 次</span>`}
      </div>
      ${!editing &&
      html`<div class="drawer-actions">
        <button class="btn sm" onClick=${() => setEditing(true)}><${Icon} name="edit" /> 编辑</button>
        <button class="btn sm" disabled=${aiBusy || !st.settings.ai.hasKey} title=${st.settings.ai.hasKey ? '' : '需要先设置 OpenAI API Key'} onClick=${() => act(() => api.regenerate([e.id]), 'AI 正在重新生成')}>
          ${aiBusy ? html`<span class="spinner"></span> 生成中` : html`<${Icon} name="sparkles" /> AI 重新生成`}
        </button>
        ${e.mastery === 'mastered' || e.mastered
          ? html`<button class="btn sm" onClick=${() => act(() => (e.mastered ? api.setMastered([e.id], false) : api.resetProgress([e.id])), '已放回复习')}><${Icon} name="review" /> 重新学习</button>`
          : html`<button class="btn sm" onClick=${() => act(() => api.setMastered([e.id], true), '已标记为已掌握')}><${Icon} name="checkCircle" /> 我已掌握</button>`}
        <span class="spacer"></span>
        <button class="btn sm danger" onClick=${remove}><${Icon} name="trash" /> 删除</button>
      </div>`}
    </div>

    <div class="drawer-body">
      ${editing
        ? html`<${ChunkEditor} entry=${e} subjects=${st.settings.subjects} onDone=${() => setEditing(false)} />`
        : html`
          ${e.ai && e.ai.status === 'error' && html`<div class="banner" style="margin-top:14px"><${Icon} name="alert" /><span>AI 生成失败：${e.ai.error}</span></div>`}

          <div class="sec">
            <h4>意思</h4>
            ${aiBusy && !e.en ? html`<span class="shimmer"></span>` : e.en && html`<div class="en-mean en">${lines(e.en).map((l) => html`<div>${l}</div>`)}</div>`}
            ${e.zh && html`<div class="zh-lines" style="margin-top:4px">${lines(e.zh).map((l) => html`<div>${l}</div>`)}</div>`}
            ${!e.en && !e.zh && !aiBusy && html`<span class="muted">${st.settings.ai.hasKey ? '还没有解释，点上面的“AI 重新生成”' : '设置 OpenAI API Key 后会自动生成解释和例句'}</span>`}
            ${e.usage && html`<div class="usage">💡 ${e.usage}</div>`}
          </div>

          ${(e.contexts || []).length > 0 &&
          html`<div class="sec">
            <h4>遇到它的句子 <span class="muted small" style="font-weight:400">复习时每次换一句</span></h4>
            ${e.contexts.map(
              (c, i) => html`<div class="ctx-item">
                <div class="row" style="align-items:flex-start">
                  <div class="en" style="flex:1">${highlight(c.text, e.word, 'chunk')} <${SpeakButton} text=${c.text} speech=${speech} /></div>
                  <button class="icon-btn sm" title="删除这句" onClick=${() => removeContext(i)}><${Icon} name="x" /></button>
                </div>
                ${c.meaning && html`<div class="meaning">💡 ${c.meaning}</div>`}
                ${c.zh && html`<div class="meaning muted">${c.zh}</div>`}
                <div class="src">
                  <span class="chip">${SENTENCE_KIND[c.own ? 'own' : c.story ? 'story' : c.seen ? 'seen' : 'met']}</span>
                  ${c.url ? html`<a href=${c.url} title=${c.url} onClick=${(ev) => { ev.preventDefault(); api.openExternal(c.url); }}>${c.source || c.url}</a>` : c.own ? '' : c.source}
                  ${c.at ? html` · ${relTime(c.at)}` : ''}
                </div>
              </div>`,
            )}
          </div>`}

          <div class="sec">
            <h4>例句</h4>
            ${aiBusy && !(e.examples || []).length
              ? html`<span class="shimmer"></span><span class="shimmer" style="width:80%"></span>`
              : (e.examples || []).length
                ? e.examples.map(
                    (x) => html`<div class="example">
                      <div class="en">${highlight(x.en, e.word, 'chunk')} <${SpeakButton} text=${x.en} speech=${speech} title="朗读例句" /></div>
                      <div class="zh">${x.zh}</div>
                    </div>`,
                  )
                : html`<span class="muted">还没有例句</span>`}
          </div>

          ${e.scene &&
          html`<div class="sec">
            <h4>情景表达</h4>
            <div class="situation-sm en">${e.scene.situation}</div>
            <div class="example"><div class="en">→ ${highlight(e.scene.answer, e.word, 'chunk')} <${SpeakButton} text=${e.scene.answer} speech=${speech} /></div></div>
          </div>`}

          <div class="sec">
            <h4>用它说说你自己</h4>
            <${CoachBox} entry=${e} open=${true} />
          </div>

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
              const ok = await confirmDialog({ title: '重置复习进度？', message: '这个语块会变回“新的”，重新开始复习。' });
              if (ok) act(() => api.resetProgress([e.id]), '已重置');
            }}><${Icon} name="reset" /> 重置进度</button>`}
          </div>
        `}
    </div>
  </div>`;
}

/** 生词本里一个单词相关的语块（详情抽屉里用） */
export function ChunkRow({ c, onOpen }) {
  return html`<button class="wc-item link" onClick=${() => onOpen && onOpen(c.id)}>
    <span class="en wc-text">${c.word}</span>
    <span class="muted small">${firstLine(c.zh)}</span>
    <span class="spacer"></span>
    <${MasteryChip} m=${c.mastery} chunk=${true} />
  </button>`;
}
