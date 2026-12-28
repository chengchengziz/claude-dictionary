// 语块相关的小组件：点开才显示的中文、“用它说说你自己”、带朗读的句子
import { html, useState, useEffect, useRef } from '../lib/preact.js';
import { useStore, toast, errMsg } from '../lib/store.js';
import { highlight, lines } from '../lib/format.js';
import { speak } from '../lib/speak.js';
import { Icon } from './icons.js';

const api = window.api;

/** 中文意思：默认模糊，点一下（或按 C）才显示——先试着用英文和上下文理解 */
export function ZhHint({ text, mode, revealKey = '', label = '中文' }) {
  const [shown, setShown] = useState(mode === 'show');
  useEffect(() => setShown(mode === 'show'), [mode, revealKey]);
  useEffect(() => {
    if (mode === 'show') return undefined;
    const onKey = (e) => {
      if (e.target && /INPUT|TEXTAREA/.test(e.target.tagName)) return;
      if (e.key === 'c' || e.key === 'C') setShown((v) => !v);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mode]);
  if (!text) return null;
  return html`<div
    class=${`zh-hint ${shown ? 'shown' : ''}`}
    role="button"
    tabindex="0"
    title=${shown ? '' : '点一下看中文（C）'}
    onClick=${() => setShown(true)}
    onKeyDown=${(e) => (e.key === 'Enter' || e.key === ' ') && setShown(true)}
  >
    ${lines(text).map((l) => html`<div>${l}</div>`)}
    ${!shown && html`<span class="zh-hint-tip">${label} · 点一下（C）</span>`}
  </div>`;
}

/** 一句英文：高亮词/语块，后面跟朗读按钮 */
export function Sentence({ text, word, speech, big = false, cls = 'chunk' }) {
  return html`<div class=${`sentence en ${big ? 'big' : ''}`}>
    ${highlight(text, word, cls)}
    <button class="icon-btn sm" title="朗读" onClick=${(e) => { e.stopPropagation(); speak(text, speech); }}><${Icon} name="volume" /></button>
  </div>`;
}

/**
 * “用它说说你自己”：写一句关于自己的话，AI 像外国朋友一样先回应内容，再给出地道说法（不讲语法）。
 * 改好的句子可以存为例句，以后复习时会出现——自己的事最好记。
 */
export function CoachBox({ entry, initial = '', open: openProp = false, compact = false }) {
  const st = useStore();
  const speech = st.settings.speech;
  const [open, setOpen] = useState(openProp || Boolean(initial));
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState(null);
  const [saved, setSaved] = useState(false);
  const ref = useRef(null);
  const hasKey = st.settings.ai.hasKey;

  useEffect(() => {
    setText(initial);
    setRes(null);
    setSaved(false);
    setOpen(openProp || Boolean(initial));
  }, [entry.id, initial]);

  useEffect(() => {
    if (open && !initial && ref.current) ref.current.focus();
  }, [open]);

  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setRes(null);
    setSaved(false);
    try {
      setRes(await api.coach(entry.id, text.trim()));
    } catch (err) {
      toast(errMsg(err), { type: 'error' });
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    try {
      const r = await api.saveSentence(entry.id, res.natural);
      setSaved(true);
      toast(r.added ? '已存为你的例句，以后复习时会在这句话里再见到它' : '这句已经存过了');
    } catch (err) {
      toast(errMsg(err), { type: 'error' });
    }
  };

  if (!open) {
    return html`<button class="btn sm coach-open" onClick=${(e) => { e.stopPropagation(); setOpen(true); }}>
      <${Icon} name="edit" /> 用它说说你自己
    </button>`;
  }
  return html`<div class=${`coach ${compact ? 'compact' : ''}`} onClick=${(e) => e.stopPropagation()}>
    <div class="coach-q">用 <b class="en">${entry.word}</b> 说一句关于你自己的事——你的课、你的朋友、你今天遇到的事。中英文混着写也行。</div>
    <div class="coach-input">
      <textarea
        ref=${ref}
        class="input en"
        rows="2"
        placeholder=${`比如：${entry.kind === 'chunk' ? 'Luck played a big role in my choice of major.' : `My roommate is really ${entry.word}.`}`}
        value=${text}
        onInput=${(e) => setText(e.target.value)}
        onKeyDown=${(e) => {
          e.stopPropagation();
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); }
        }}
      ></textarea>
      <button class="btn primary" disabled=${!hasKey || busy || !text.trim()} onClick=${send} title="Ctrl+Enter">
        ${busy ? html`<span class="spinner"></span>` : html`<${Icon} name="sparkles" />`} 说给 AI 朋友听
      </button>
    </div>
    ${!hasKey && html`<div class="muted small">需要先在设置里填 OpenAI API Key。没有的话，大声说出来也很好。</div>`}
    ${res &&
    html`<div class="coach-res">
      <div class="bubble en">${res.reply}</div>
      <div class="natural">
        <div class="lbl">${res.ok ? '✓ 很自然，母语者也会这么说' : '母语者会这样说'}</div>
        <div class="en">${highlight(res.natural, entry.word, 'chunk')}
          <button class="icon-btn sm" title="朗读" onClick=${() => speak(res.natural, speech)}><${Icon} name="volume" /></button></div>
        ${res.note && html`<div class="muted small">${res.note}</div>`}
      </div>
      <div class="row">
        ${saved
          ? html`<span class="ok-text"><${Icon} name="check" size=${15} /> 已存为例句</span>`
          : html`<button class="btn sm" onClick=${save}><${Icon} name="bookmarkPlus" /> 存为我的例句</button>`}
        <button class="btn sm ghost" onClick=${() => { setRes(null); setText(''); if (ref.current) ref.current.focus(); }}>再说一句</button>
      </div>
    </div>`}
  </div>`;
}
