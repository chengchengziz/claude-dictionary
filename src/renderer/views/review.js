import { html, useState, useEffect, useMemo, useRef } from '../lib/preact.js';
import { useStore, toast, errMsg, saveSettings, allWords } from '../lib/store.js';
import { highlight, highlightInChunk, cloze, lines, firstLine, isChunk, sentencePool, SENTENCE_KIND, initials, relTime } from '../lib/format.js';
import { speak, readAloud, stopReading } from '../lib/speak.js';
import { Icon } from '../components/icons.js';
import { Empty, SpeakButton, confirmDialog } from '../components/common.js';
import { ZhHint, CoachBox, Sentence } from '../components/chunk.js';

const api = window.api;

const MODES = {
  card: { label: '闪卡', desc: '看单词（和它出现的句子）回忆意思，再根据记得的程度打分，系统按 FSRS 算法安排下次复习。' },
  spell: { label: '拼写', desc: '看中文释义和挖空的例句，拼出这个单词。拼对算“记得”，拼错算“忘了”。' },
  choice: { label: '选择题', desc: '看单词，从四个中文释义里选出正确的。选对算“记得”，选错算“忘了”。' },
};

const KINDS = { all: '单词和语块', word: '只复习单词', chunk: '只复习语块' };

const STAGES = {
  meet: { label: '再遇见', tip: '在一个新句子里再遇到它：先听，从上下文理解意思' },
  use: { label: '情景表达', tip: '给你一个场景，先自己说出来，再听母语者的说法' },
  say: { label: '说你自己', tip: '用它说一句你自己的事' },
};

const RATING_LABELS = { 1: '忘了', 2: '模糊', 3: '记得', 4: '简单' };
const LEARN_AGAIN_MS = 20 * 60000;

function shuffle(a) {
  const arr = [...a];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** 把到期的和新的交错排列：每 3 个复习插 1 个新的 */
function interleave(due, fresh) {
  const out = [];
  let i = 0;
  let j = 0;
  while (i < due.length || j < fresh.length) {
    for (let k = 0; k < 3 && i < due.length; k++) out.push(due[i++]);
    if (j < fresh.length) out.push(fresh[j++]);
  }
  return out;
}

/**
 * 语块用哪种方式复习：先听懂，再会用。
 * 记得还不牢（间隔不到一周）时都是“再遇见”；记牢以后轮流“情景表达 → 再遇见 → 说你自己”，
 * 每次的句子 / 场景都不一样，不会变成背同一张卡片。
 */
export function chunkStage(item) {
  const s = item.srs || {};
  if (s.state !== 2 || (s.stability || 0) < 7) return 'meet';
  const n = (item.log || []).filter((x) => x.m === 'use' || x.m === 'say' || x.m === 'meet').length;
  const k = n % 3;
  if (k === 0) return item.scene ? 'use' : 'say';
  return k === 1 ? 'meet' : 'say';
}

function RateRow({ onRate, intervals, practice }) {
  if (practice) {
    return html`<div class="rate-row" style="grid-template-columns:1fr 1fr">
      <button class="rate r1" onClick=${() => onRate(1)}><span class="lbl">忘了</span><span class="ivl"><span class="kbd">1</span></span></button>
      <button class="rate r3" onClick=${() => onRate(3)}><span class="lbl">记得</span><span class="ivl"><span class="kbd">3</span></span></button>
    </div>`;
  }
  return html`<div class="rate-row">
    ${[1, 2, 3, 4].map(
      (r) => html`<button class=${`rate r${r}`} onClick=${() => onRate(r)}>
        <span class="lbl">${RATING_LABELS[r]}</span>
        <span class="ivl"><span class="kbd">${r}</span> ${intervals ? intervals[r].label : ''}</span>
      </button>`,
    )}
  </div>`;
}

// ---------------- 复习首页 ----------------
function ReviewHome({ onStart, onStory }) {
  const st = useStore();
  const cfg = st.settings.review;
  const chunkCfg = st.settings.chunks;
  const [scope, setScope] = useState('');
  const [kind, setKind] = useState('all');
  const [mode, setMode] = useState(cfg.mode || 'card');
  const [includeNew, setIncludeNew] = useState(true);
  const [q, setQ] = useState(null);
  const [stats, setStats] = useState(null);

  const scopeObj = useMemo(() => {
    const out = {};
    if (scope) {
      const [k, value] = scope.split('::');
      if (k === 'subject') out.subject = value;
      else out.tag = value;
    }
    if (kind !== 'all') out.kind = kind;
    return Object.keys(out).length ? out : null;
  }, [scope, kind]);

  useEffect(() => {
    let alive = true;
    api.reviewQueue(scopeObj).then((r) => alive && setQ(r));
    api.stats().then((s) => alive && setStats(s));
    return () => {
      alive = false;
    };
  }, [st.version, scope, kind]);

  const entries = allWords();
  const subjects = useMemo(() => [...new Set(entries.filter((w) => !isChunk(w)).map((w) => w.subject))].sort(), [st.version]);
  const tags = useMemo(() => [...new Set(entries.flatMap((w) => w.tags || []))].sort(), [st.version]);

  if (!q || !stats) return html`<div class="view"><div class="empty"><span class="spinner"></span></div></div>`;

  const c = q.counts;
  const total = q.due.length + (includeNew ? q.fresh.length : 0);
  const start = () => {
    if (mode !== cfg.mode) saveSettings({ review: { mode } });
    onStart({ mode, items: interleave(q.due, includeNew ? q.fresh : []), practice: false });
  };
  const practice = async () => {
    const items = await api.practiceSet(scopeObj, 20);
    if (!items.length) return toast('还没有可以练习的词');
    onStart({ mode, items, practice: true });
  };

  return html`<div class="view">
    <div class="review-home">
      <div class="view-head"><h1>复习</h1><span class="sub">快忘的时候，在新的句子里再遇到它</span></div>
      <div class="review-stats">
        <div class="card stat-tile">
          <div class="label">到期要复习</div>
          <div class="value">${q.due.length}<small>个</small></div>
          <div class="foot">单词 ${c.wordDue} · 语块 ${c.chunkDue}</div>
        </div>
        <div class="card stat-tile">
          <div class="label">今天新学</div>
          <div class="value">${c.wordFresh + c.chunkFresh}<small>个</small></div>
          <div class="foot">新词 ${c.wordFresh}/${cfg.newPerDay} · 新语块 ${c.chunkFresh}/${chunkCfg.newPerDay}</div>
        </div>
        <div class="card stat-tile">
          <div class="label">连续打卡</div>
          <div class="value">${stats.streak}<small>天</small></div>
          <div class="foot">今天已复习 ${stats.today.r} 次${stats.today.r ? `，答对 ${Math.round((stats.today.c / stats.today.r) * 100)}%` : ''}</div>
        </div>
      </div>

      <div class="card review-setup">
        <div class="line">
          <label>复习内容</label>
          <div class="seg">
            ${Object.entries(KINDS).map(([k, l]) => html`<button class=${kind === k ? 'on' : ''} onClick=${() => setKind(k)}>${l}</button>`)}
          </div>
        </div>
        ${kind !== 'chunk' &&
        html`<div class="line">
            <label>单词</label>
            <div class="seg">
              ${Object.entries(MODES).map(([k, m]) => html`<button class=${mode === k ? 'on' : ''} onClick=${() => setMode(k)}>${m.label}</button>`)}
            </div>
          </div>
          <div class="line"><label></label><span class="mode-desc">${MODES[mode].desc}</span></div>`}
        ${kind !== 'word' &&
        html`<div class="line"><label>语块</label><span class="mode-desc">
          先“再遇见”：每次换一个新句子，先听、从上下文懂意思、跟读一遍；记牢以后变成“情景表达”和“说你自己”，用它说出你想说的话。
        </span></div>`}
        <div class="line">
          <label>范围</label>
          <select class="input" style="width:240px" value=${scope} onChange=${(e) => setScope(e.target.value)}>
            <option value="">全部</option>
            ${subjects.length > 0 && html`<optgroup label="学科">${subjects.map((s) => html`<option value=${`subject::${s}`}>${s}</option>`)}</optgroup>`}
            ${tags.length > 0 && html`<optgroup label="分组">${tags.map((t) => html`<option value=${`tag::${t}`}>${t}</option>`)}</optgroup>`}
          </select>
          <label style="width:auto;display:flex;align-items:center;gap:6px;margin-left:12px;cursor:pointer">
            <input type="checkbox" checked=${includeNew} onChange=${(e) => setIncludeNew(e.target.checked)} /> 包含今天的新词和新语块
          </label>
        </div>
        <div class="row" style="margin-top:20px">
          ${total > 0
            ? html`<button class="btn primary lg" onClick=${start}><${Icon} name="review" /> 开始复习（${total} 个）</button>`
            : html`<span style="font-size:15px">🎉 今天的复习任务都完成了</span>`}
          <span class="spacer"></span>
          <button class="btn" onClick=${practice} title="随机抽 20 个没掌握的练习，不影响复习安排"><${Icon} name="target" /> 额外练习</button>
        </div>
      </div>

      <${StoryCard} onOpen=${onStory} chunkTotal=${stats.chunk.total} />
      ${entries.length === 0 && html`<${Empty} icon="📚" title="生词本还是空的">先去添加一些生词和语块，再来复习吧。</${Empty}>`}
    </div>
  </div>`;
}

// ---------------- 单词闪卡 ----------------
function wordChunkTexts(item) {
  const saved = allWords().filter((c) => isChunk(c) && (c.parentId === item.id || (c.head || '').toLowerCase() === item.key)).map((c) => c.word);
  return [...saved, ...(item.chunks || []).map((c) => c.text)];
}

function CardMode({ item, revealed, onReveal, onRate, intervals, practice, speech, showContext }) {
  const pool = useMemo(() => sentencePool(item), [item.id, (item.contexts || []).length, (item.examples || []).length]);
  const pick = pool.length ? pool[(item.log || []).length % pool.length] : null;
  const chunkTexts = useMemo(() => wordChunkTexts(item), [item.id, item.chunks]);
  return html`<div class="card flash">
    <div class="front">
      <div class="big-word">${item.word}</div>
      <div class="ipa-line"><span class="ipa" style="font-size:16px">${item.phonetic}</span><${SpeakButton} text=${item.word} speech=${speech} size="" /></div>
      ${showContext && pick &&
      html`<div class="ctx-hint en">
        ${highlightInChunk(pick.text, item.word, chunkTexts)}
        <button class="icon-btn sm" title="朗读这句" onClick=${() => speak(pick.text, speech)}><${Icon} name="volume" /></button>
        <div class="ctx-kind">${SENTENCE_KIND[pick.kind]}</div>
      </div>`}
    </div>
    ${revealed && html`<${Answer} item=${item} speech=${speech} />`}
  </div>
  <div class="session-foot">
    ${!revealed
      ? html`<button class="btn primary reveal" onClick=${onReveal}>显示答案 <span class="kbd" style="color:inherit;border-color:currentColor">空格</span></button>`
      : html`<${RateRow} onRate=${onRate} intervals=${intervals} practice=${practice} />`}
  </div>`;
}

/** 单词卡片背面的“语块”：已经在学的 + AI 推荐的（可以一键加入） */
function WordChunks({ item, speech }) {
  const st = useStore();
  const saved = allWords().filter((c) => isChunk(c) && (c.parentId === item.id || (c.head || '').toLowerCase() === item.key));
  const savedKeys = new Set(saved.map((c) => c.word.toLowerCase()));
  const sugg = (item.chunks || []).map((c, i) => ({ ...c, i })).filter((c) => !savedKeys.has(c.text.toLowerCase()));
  if (!saved.length && !sugg.length) return null;
  const learn = async (i) => {
    try {
      const r = await api.learnSuggestion(item.id, i);
      toast(r.created ? `已加入语块：${r.entry.word}` : '这个语块已经在学了');
    } catch (err) {
      toast(errMsg(err), { type: 'error' });
    }
  };
  return html`<div class="word-chunks" data-v=${st.version}>
    <div class="wc-title">在语块里记它</div>
    ${saved.map((c) => html`<div class="wc-item"><span class="en wc-text">${c.word}</span><span class="muted small">${firstLine(c.zh)}</span><span class="chip">在学</span></div>`)}
    ${sugg.map(
      (c) => html`<div class="wc-item">
        <span class="en wc-text">${c.text}</span>
        <span class="muted small">${c.zh}</span>
        ${c.example && c.example.en && html`<span class="wc-ex en">${highlight(c.example.en, c.text, 'chunk')}<${SpeakButton} text=${c.example.en} speech=${speech} /></span>`}
        <button class="btn sm" onClick=${() => learn(c.i)}><${Icon} name="plus" /> 学这个</button>
      </div>`,
    )}
  </div>`;
}

function Answer({ item, speech, compact = false }) {
  const ctx = item.contexts && item.contexts[0];
  return html`<div class="back">
    <div class="zh-main">${lines(item.zh).map((l) => html`<div>${l}</div>`)}</div>
    ${item.en && html`<div class="en-def en">${lines(item.en).slice(0, compact ? 1 : 3).map((l) => html`<div>${l}</div>`)}</div>`}
    ${!compact && (item.examples || []).length > 0 &&
    html`<div class="examples">
      ${item.examples.slice(0, 2).map(
        (x) => html`<div class="example"><div class="en">${highlight(x.en, item.word)} <${SpeakButton} text=${x.en} speech=${speech} title="朗读例句" /></div><div class="zh">${x.zh}</div></div>`,
      )}
    </div>`}
    ${!compact && ctx && ctx.meaning && html`<div class="muted small" style="margin-top:6px">原句里的意思：${ctx.meaning}</div>`}
    ${!compact && html`<${WordChunks} item=${item} speech=${speech} />`}
  </div>`;
}

// ---------------- 语块卡片 ----------------
function ChunkHead({ item, speech }) {
  return html`<div class="chunk-head">
    <span class="chunk-text en">${item.word}</span>
    <${SpeakButton} text=${item.word} speech=${speech} size="" />
    ${item.pattern && item.pattern.toLowerCase() !== item.word.toLowerCase() && html`<span class="pattern en">${item.pattern}</span>`}
  </div>`;
}

function ChunkMeaning({ item, zhMode }) {
  return html`<div class="chunk-meaning">
    ${item.en && html`<div class="en-mean en">${firstLine(item.en)}</div>`}
    <${ZhHint} text=${item.zh} mode=${zhMode} revealKey=${item.id} label="中文意思" />
    ${item.usage && html`<div class="usage">💡 ${item.usage}</div>`}
  </div>`;
}

function ChunkCard({ item, stage, onRate, intervals, practice, speech, cfg }) {
  const [revealed, setRevealed] = useState(false);
  const [typed, setTyped] = useState('');
  const [hint, setHint] = useState(false);
  const pool = useMemo(() => sentencePool(item), [item.id]);
  const pick = pool.length ? pool[(item.log || []).length % pool.length] : null;
  const others = pool.filter((s) => s !== pick).slice(0, 2);
  const zhMode = cfg.zhHint === 'show' ? 'show' : 'tap';
  const scene = item.scene;
  const actual = stage === 'use' && !scene ? 'say' : stage;

  useEffect(() => {
    setRevealed(false);
    setTyped('');
    setHint(false);
    if (cfg.autoSpeak && actual === 'meet' && pick) speak(pick.text, speech);
  }, [item.id, stage]);

  const reveal = () => {
    if (revealed) return;
    setRevealed(true);
    if (actual === 'use' && scene) speak(scene.answer, speech);
  };

  useEffect(() => {
    const onKey = (e) => {
      if (e.target && /INPUT|TEXTAREA/.test(e.target.tagName)) return;
      if (document.querySelector('.modal-mask')) return;
      if (!revealed && (e.key === ' ' || e.key === 'Enter')) {
        e.preventDefault();
        reveal();
      } else if (revealed && /^[1-4]$/.test(e.key)) {
        const r = Number(e.key);
        if (practice && r !== 1 && r !== 3) return;
        onRate(r, actual);
      } else if ((e.key === 'r' || e.key === 'R') && pick) {
        speak(actual === 'use' && revealed && scene ? scene.answer : pick.text, speech);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  let front;
  if (actual === 'meet') {
    front = html`<div class="meet">
      ${pick
        ? html`<div class="meet-sentence en">${highlight(pick.text, item.word, 'chunk')}</div>
            <div class="meet-tools">
              <button class="btn sm" onClick=${() => speak(pick.text, speech)}><${Icon} name="volume" /> 再听一遍 <span class="kbd">R</span></button>
              <button class="btn sm" onClick=${() => speak(pick.text, speech, { slow: true })}>慢一点</button>
              <span class="ctx-kind">${SENTENCE_KIND[pick.kind]}${pick.source && pick.kind !== 'own' ? ` · ${pick.source}` : ''}</span>
            </div>`
        : html`<div class="meet-sentence en"><mark class="chunk">${item.word}</mark></div>`}
      ${!revealed && html`<div class="meet-q">这里的 <b class="en">${item.word}</b> 是什么意思？先自己想一想${pick ? '，也可以跟着读一遍' : ''}。</div>`}
    </div>`;
  } else if (actual === 'use') {
    front = html`<div class="use">
      <div class="situation en">${scene.situation}</div>
      <div class="use-hint">
        用上这个语块：<b class="en">${hint || revealed ? item.word : initials(item.word)}</b>
        ${!hint && !revealed && html`<button class="btn sm ghost" onClick=${() => setHint(true)}>看完整语块</button>`}
        ${item.en && html`<span class="muted small"> · ${firstLine(item.en)}</span>`}
      </div>
      ${!revealed &&
      html`<textarea class="input en" rows="2" placeholder="先大声说出来；也可以打在这里（可选），看完答案能让 AI 帮你看看"
        value=${typed} onInput=${(e) => setTyped(e.target.value)}
        onKeyDown=${(e) => { e.stopPropagation(); if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); reveal(); } }}></textarea>`}
    </div>`;
  } else {
    front = html`<div class="say">
      <div class="say-q">用 <b class="en">${item.word}</b> 说一句你自己的事</div>
      <div class="muted small">${item.en ? firstLine(item.en) : ''}</div>
      <div class="muted small" style="margin-top:6px">比如你的课、你的朋友、你最近在忙的事。说出来就好；想让 AI 帮你看看，就写下来。</div>
      <div style="margin-top:12px"><${CoachBox} entry=${item} open=${true} compact=${true} /></div>
    </div>`;
  }

  return html`<div class="card flash chunk-card">
    <div class="stage-line">
      <span class=${`chip stage-${actual}`}>${STAGES[actual].label}</span>
      <span class="muted small">${STAGES[actual].tip}</span>
    </div>
    ${front}
    ${revealed &&
    html`<div class="back">
      ${actual === 'use' &&
      html`<div class="model">
        <div class="lbl">母语者会这样说</div>
        <${Sentence} text=${scene.answer} word=${item.word} speech=${speech} big=${true} />
        ${typed.trim() && html`<div class="yours"><span class="lbl">你的说法</span><span class="en">${typed.trim()}</span></div>`}
      </div>`}
      <${ChunkHead} item=${item} speech=${speech} />
      <${ChunkMeaning} item=${item} zhMode=${zhMode} />
      ${actual === 'meet' && pick && pick.zh && html`<div class="sentence-zh"><${ZhHint} text=${pick.zh} mode=${zhMode} revealKey=${`${item.id}-s`} label="整句翻译" /></div>`}
      ${actual === 'meet' && pick && html`<div class="shadow-tip"><${Icon} name="volume" size=${15} /> 跟读：<b>听一遍，整句大声说一遍</b>，注意语块连起来的节奏。</div>`}
      ${actual !== 'say' && others.length > 0 &&
      html`<div class="more-ctx">
        <div class="lbl">它还出现在</div>
        ${others.map((s) => html`<${Sentence} text=${s.text} word=${item.word} speech=${speech} />`)}
      </div>`}
      ${actual === 'use'
        ? html`<${CoachBox} entry=${item} initial=${typed.trim()} />`
        : actual === 'meet' && html`<${CoachBox} entry=${item} />`}
    </div>`}
  </div>
  <div class="session-foot">
    ${!revealed
      ? html`<button class="btn primary reveal" onClick=${reveal}>${actual === 'say' ? '说完了，看看例句' : actual === 'use' ? '说完了，看答案' : '显示意思'} <span class="kbd" style="color:inherit;border-color:currentColor">空格</span></button>`
      : html`<${RateRow} onRate=${(r) => onRate(r, actual)} intervals=${intervals} practice=${practice} />`}
  </div>`;
}

// ---------------- 拼写 ----------------
function diffParts(typed, answer) {
  const a = typed.toLowerCase();
  const b = answer.toLowerCase();
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { out.push({ t: answer[j], k: 'ok' }); i++; j++; }
    else if (j < b.length && (i >= a.length || dp[i][j + 1] >= dp[i + 1][j])) { out.push({ t: answer[j], k: 'miss' }); j++; }
    else { out.push({ t: typed[i], k: 'bad' }); i++; }
  }
  return out;
}

const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/[’]/g, "'");

function SpellMode({ item, onRate, speech }) {
  const [typed, setTyped] = useState('');
  const [result, setResult] = useState(null); // 'ok' | 'bad'
  const [hint, setHint] = useState(0);
  const inputRef = useRef(null);
  const ex = item.examples && item.examples[0];
  const ctx = item.contexts && item.contexts[0];
  const sentence = ex ? ex.en : ctx ? ctx.text : '';

  useEffect(() => {
    setTyped('');
    setResult(null);
    setHint(0);
    setTimeout(() => inputRef.current && inputRef.current.focus(), 30);
  }, [item.id]);

  const check = () => {
    if (result) return;
    if (!typed.trim()) return;
    setResult(norm(typed) === norm(item.word) ? 'ok' : 'bad');
  };
  const rating = result === 'ok' ? (hint > 0 ? 2 : 3) : 1;
  const next = (r = rating) => onRate(r);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Enter' && result) {
        e.preventDefault();
        next();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [result, hint]);

  return html`<div class="card flash">
    <div class="prompt-defs">
      <div class="zh-main">${lines(item.zh).map((l) => html`<div>${l}</div>`)}</div>
      ${item.en && html`<div class="en-def en">${firstLine(item.en)}</div>`}
      ${sentence && html`<div class="cloze en">${cloze(sentence, item.word)}</div>`}
    </div>
    <div class=${`spell-input ${result || ''}`}>
      <input
        ref=${inputRef}
        class="input"
        placeholder=${hint ? item.word.slice(0, hint) + '…' : '拼写这个单词'}
        value=${typed}
        disabled=${Boolean(result)}
        spellcheck="false"
        autocomplete="off"
        onInput=${(e) => setTyped(e.target.value)}
        onKeyDown=${(e) => {
          if (e.key === 'Enter' && !result) {
            e.preventDefault();
            e.stopPropagation();
            check();
          }
        }}
      />
      ${result === 'bad' && html`<div class="diff">${diffParts(typed.trim(), item.word).map((p) => (p.k === 'ok' ? p.t : html`<span class=${p.k}>${p.t}</span>`))}</div>`}
    </div>
    ${result &&
    html`<div style="text-align:center;margin-top:14px">
      <div class="big-word" style="font-size:30px">${item.word}</div>
      <div class="ipa-line"><span class="ipa">${item.phonetic}</span><${SpeakButton} text=${item.word} speech=${speech} size="" /></div>
    </div>`}
  </div>
  <div class="session-foot">
    ${!result
      ? html`<div class="row">
          <button class="btn" onClick=${() => speak(item.word, speech)}><${Icon} name="volume" /> 听发音</button>
          <button class="btn" disabled=${hint >= item.word.length - 1} onClick=${() => { setHint(hint + 1); inputRef.current && inputRef.current.focus(); }}>提示一个字母</button>
          <span class="spacer"></span>
          <button class="btn" onClick=${() => setResult('bad')}>不会</button>
          <button class="btn primary" disabled=${!typed.trim()} onClick=${check}>检查 <span class="kbd" style="color:inherit;border-color:currentColor">Enter</span></button>
        </div>`
      : html`<div class="row">
          ${result === 'ok'
            ? html`<span style="color:var(--mastered);font-weight:600">✓ 拼对了${hint ? '（用了提示，算“模糊”）' : ''}</span>`
            : html`<span style="color:var(--danger);font-weight:600">✗ 拼错了</span>
                <button class="btn sm" onClick=${() => next(3)} title="比如英式/美式拼写差异">其实我答对了</button>`}
          <span class="spacer"></span>
          <button class="btn primary" onClick=${() => next()}>下一个 <span class="kbd" style="color:inherit;border-color:currentColor">Enter</span></button>
        </div>`}
  </div>`;
}

// ---------------- 选择题 ----------------
function ChoiceMode({ item, onRate, speech }) {
  const [options, setOptions] = useState(null);
  const [picked, setPicked] = useState(null);
  const answer = firstLine(item.zh);

  useEffect(() => {
    setPicked(null);
    setOptions(null);
    let alive = true;
    api.distractors(item.id, 3).then((ds) => {
      if (!alive) return;
      setOptions(shuffle([{ zh: answer, right: true }, ...ds.map((d) => ({ zh: d.zh, word: d.word, right: false }))]));
    });
    return () => {
      alive = false;
    };
  }, [item.id]);

  const pick = (i) => {
    if (picked != null || !options) return;
    setPicked(i);
    if (options[i].right) setTimeout(() => onRate(3), 750);
  };

  useEffect(() => {
    const onKey = (e) => {
      if (/^[1-4]$/.test(e.key) && picked == null) pick(Number(e.key) - 1);
      else if ((e.key === 'Enter' || e.key === ' ') && picked != null && options && !options[picked].right) {
        e.preventDefault();
        onRate(1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [picked, options]);

  const wrong = picked != null && options && !options[picked].right;
  return html`<div class="card flash">
    <div class="front">
      <div class="big-word">${item.word}</div>
      <div class="ipa-line"><span class="ipa" style="font-size:16px">${item.phonetic}</span><${SpeakButton} text=${item.word} speech=${speech} size="" /></div>
    </div>
    <div class="choices">
      ${options
        ? options.map(
            (o, i) => html`<button
              class=${`choice ${picked != null && o.right ? 'right' : ''} ${picked === i && !o.right ? 'wrong' : ''}`}
              disabled=${picked != null}
              onClick=${() => pick(i)}
            >
              <span class="kbd">${i + 1}</span>
              <span>${o.zh}${picked != null && !o.right && o.word ? html`<span class="muted small en"> — ${o.word}</span>` : ''}</span>
            </button>`,
          )
        : html`<span class="spinner"></span>`}
    </div>
    ${wrong && html`<${Answer} item=${item} speech=${speech} />`}
  </div>
  <div class="session-foot">
    ${wrong && html`<div class="row"><span style="color:var(--danger);font-weight:600">✗ 选错了，正确答案已标出</span><span class="spacer"></span><button class="btn primary" onClick=${() => onRate(1)}>下一个 <span class="kbd" style="color:inherit;border-color:currentColor">Enter</span></button></div>`}
  </div>`;
}

// ---------------- 复习过程 ----------------
function Session({ session, onExit }) {
  const st = useStore();
  const speech = st.settings.speech;
  const cfg = st.settings.review;
  const chunkCfg = st.settings.chunks;
  const [queue, setQueue] = useState(session.items);
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [intervals, setIntervals] = useState(null);
  const [tally, setTally] = useState({ done: 0, right: 0, again: 0, startedAt: Date.now() });
  const [busy, setBusy] = useState(false);
  const total = useRef(session.items.length);
  const stages = useRef({});

  const current = queue[index];
  // 用最新的数据（AI 可能刚补全了释义）
  const item = current ? st.words.get(current.id) || current : null;
  const chunk = isChunk(item);
  // 语块这一轮用哪种方式：开始时定下来，复习后进度变了也不会中途换
  const stageKey = current ? `${current.id}-${index}` : '';
  if (chunk && !stages.current[stageKey]) stages.current[stageKey] = chunkStage(item);
  const stage = chunk ? stages.current[stageKey] : null;

  useEffect(() => {
    setRevealed(false);
    setIntervals(null);
    if (!item) return;
    if ((session.mode === 'card' || chunk) && !session.practice) api.previewIntervals(item.id).then(setIntervals);
    if (!chunk && cfg.autoSpeak && session.mode !== 'spell') speak(item.word, speech);
  }, [index, current && current.id]);

  const rate = async (r, mode = session.mode) => {
    if (!item || busy) return;
    setBusy(true);
    try {
      let updated = null;
      if (!session.practice) updated = await api.answer(item.id, r, mode);
      setTally((t) => ({ ...t, done: t.done + 1, right: t.right + (r > 1 ? 1 : 0), again: t.again + (r === 1 ? 1 : 0) }));
      // 还在学习阶段（几分钟后就要再看）的，放到队尾这一轮再出现一次
      const again = session.practice ? r === 1 && !current.retried : updated && updated.srs && updated.srs.due - Date.now() < LEARN_AGAIN_MS && updated.srs.state !== 2;
      if (again) {
        setQueue((q) => [...q, { ...current, retried: true }]);
        total.current += 1;
      }
      setIndex((i) => i + 1);
    } catch (err) {
      toast(errMsg(err), { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (session.mode !== 'card' || chunk) return undefined;
    const onKey = (e) => {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      if (!revealed && (e.key === ' ' || e.key === 'Enter')) {
        e.preventDefault();
        setRevealed(true);
      } else if (revealed && /^[1-4]$/.test(e.key)) {
        const r = Number(e.key);
        if (session.practice && r !== 1 && r !== 3) return;
        rate(r);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape' && !document.querySelector('.modal-mask')) onExit();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      stopReading();
    };
  }, []);

  if (!item) {
    const mins = Math.max(1, Math.round((Date.now() - tally.startedAt) / 60000));
    return html`<div class="view">
      <div class="card summary">
        <div class="big">🎉</div>
        <h2>${session.practice ? '练习完成' : '这一轮复习完成了'}</h2>
        <div class="muted">${session.practice ? '额外练习不影响复习安排' : '下次复习时间已经按记忆情况安排好了'}</div>
        <div class="nums">
          <div><b>${tally.done}</b><span class="muted small">次作答</span></div>
          <div><b>${tally.done ? Math.round((tally.right / tally.done) * 100) : 0}%</b><span class="muted small">答对</span></div>
          <div><b>${mins}</b><span class="muted small">分钟</span></div>
        </div>
        <button class="btn primary lg" onClick=${onExit}>返回</button>
      </div>
    </div>`;
  }

  const pct = Math.round((index / Math.max(1, total.current)) * 100);
  let card;
  if (chunk) {
    card = html`<${ChunkCard} key=${stageKey} item=${item} stage=${stage} onRate=${rate} intervals=${intervals} practice=${session.practice} speech=${speech} cfg=${chunkCfg} />`;
  } else if (session.mode === 'spell') {
    card = html`<${SpellMode} key=${stageKey} item=${item} onRate=${rate} speech=${speech} />`;
  } else if (session.mode === 'choice') {
    card = html`<${ChoiceMode} key=${stageKey} item=${item} onRate=${rate} speech=${speech} />`;
  } else {
    card = html`<${CardMode}
      item=${item}
      revealed=${revealed}
      onReveal=${() => setRevealed(true)}
      onRate=${rate}
      intervals=${intervals}
      practice=${session.practice}
      speech=${speech}
      showContext=${cfg.showContextOnFront}
    />`;
  }
  return html`<div class="view">
    <div class="session">
      <div class="session-top">
        <button class="icon-btn" title="结束复习 (Esc)" onClick=${onExit}><${Icon} name="back" /></button>
        <div class="progress"><div style=${`width:${pct}%`}></div></div>
        <span class="muted small" style="font-variant-numeric:tabular-nums">${index + 1} / ${total.current}</span>
        ${session.practice && html`<span class="chip">练习模式</span>`}
        ${chunk && html`<span class="chip chunk-chip">语块</span>`}
        ${item.srs && item.srs.state === 0 && html`<span class="chip m-new">${chunk ? '新语块' : '新词'}</span>`}
      </div>
      ${card}
    </div>
  </div>`;
}

// ---------------- 读故事 ----------------
function StoryCard({ onOpen, chunkTotal }) {
  const st = useStore();
  const [stories, setStories] = useState([]);
  const [cands, setCands] = useState([]);
  const [theme, setTheme] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.listStories().then(setStories);
    api.storyCandidates(8).then(setCands);
  }, [st.version]);

  const make = async () => {
    setBusy(true);
    try {
      const story = await api.makeStory({ theme: theme.trim() });
      setTheme('');
      onOpen(story);
    } catch (err) {
      toast(errMsg(err), { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  return html`<div class="card story-card">
    <div class="row" style="align-items:flex-start">
      <div style="flex:1">
        <h3><${Icon} name="book" size=${17} /> 读故事</h3>
        <div class="muted small">用你正在学的语块写一个小故事——像小孩一遍遍听故事书那样，在情境里再遇到它们。读完，故事里的句子会成为它们的新例句。</div>
      </div>
    </div>
    ${chunkTotal < 2
      ? html`<div class="muted small" style="margin-top:12px">至少要有 2 个语块才能写故事。在单词详情里点“学这个”，或者在网页上划一个短语存为语块。</div>`
      : html`<div class="story-make">
          <div class="story-chunks">${cands.map((c) => html`<span class="chip en">${c.word}</span>`)}</div>
          <div class="row" style="margin-top:10px">
            <input class="input" style="flex:1" placeholder="主题（可选）：比如 校园、做饭、悬疑、找工作…" value=${theme} onInput=${(e) => setTheme(e.target.value)}
              onKeyDown=${(e) => e.key === 'Enter' && !e.isComposing && make()} />
            <button class="btn primary" disabled=${busy || !st.settings.ai.hasKey} onClick=${make} title=${st.settings.ai.hasKey ? '' : '需要先设置 OpenAI API Key'}>
              ${busy ? html`<span class="spinner"></span> 正在写…` : html`<${Icon} name="sparkles" /> 写一个故事`}
            </button>
          </div>
        </div>`}
    ${stories.length > 0 &&
    html`<div class="story-list">
      ${stories.slice(0, 5).map(
        (s) => html`<button class="story-item" onClick=${() => onOpen(s)}>
          <span class="en t">${s.title}</span>
          <span class="muted small">${s.titleZh || ''}</span>
          <span class="spacer"></span>
          <span class="muted small">${s.readAt ? '读过' : '没读'} · ${relTime(s.at)}</span>
        </button>`,
      )}
    </div>`}
  </div>`;
}

/** 把故事段落切成句子（朗读时逐句高亮）；语块片段不切开，保持可以点 */
function storySentences(story) {
  const out = [];
  story.paragraphs.forEach((p, pi) => {
    let cur = [];
    const flush = () => {
      if (cur.length) out.push({ pi, parts: cur });
      cur = [];
    };
    for (const part of p) {
      if (part.n != null) {
        cur.push(part);
        continue;
      }
      const pieces = part.text.match(/[^.!?]*[.!?]+["”’)]*\s*|[^.!?]+$/g) || [part.text];
      for (const txt of pieces) {
        cur.push({ text: txt });
        if (/[.!?]["”’)]*\s*$/.test(txt)) flush();
      }
    }
    flush();
  });
  return out;
}

function StoryReader({ story, onBack }) {
  const st = useStore();
  const speech = st.settings.speech;
  const zhMode = st.settings.chunks.zhHint === 'show' ? 'show' : 'tap';
  const [playing, setPlaying] = useState(-1);
  const [open, setOpen] = useState(null);
  const [done, setDone] = useState(Boolean(story.readAt));
  const stopRef = useRef(null);
  const sentences = useMemo(() => storySentences(story), [story.id]);
  const chunkEntries = story.chunks.map((c) => st.words.get(c.id) || { id: c.id, word: c.word, kind: 'chunk' });

  useEffect(() => () => stopReading(), []);

  const play = () => {
    if (playing >= 0) {
      if (stopRef.current) stopRef.current();
      setPlaying(-1);
      return;
    }
    stopRef.current = readAloud(sentences.map((s) => s.parts.map((p) => p.text).join('').replace(/\s+/g, ' ').trim()), speech, setPlaying);
  };
  const finish = async () => {
    try {
      const r = await api.finishStory(story.id);
      setDone(true);
      toast(r.added ? `读完了！${r.added} 个语块多了一个故事里的例句` : '读完了！');
    } catch (err) {
      toast(errMsg(err), { type: 'error' });
    }
  };
  const remove = async () => {
    const ok = await confirmDialog({ title: '删除这篇故事？', okText: '删除', danger: true });
    if (!ok) return;
    await api.removeStory(story.id);
    onBack();
  };

  const byPara = [];
  sentences.forEach((s, i) => {
    (byPara[s.pi] || (byPara[s.pi] = [])).push({ ...s, i });
  });
  const shown = open != null ? chunkEntries[open] : null;

  return html`<div class="view">
    <div class="story-view">
      <div class="session-top">
        <button class="icon-btn" title="返回" onClick=${() => { stopReading(); onBack(); }}><${Icon} name="back" /></button>
        <div style="flex:1;min-width:0">
          <h2 class="story-title en">${story.title}</h2>
          ${story.titleZh && html`<div class="muted small">${story.titleZh}${story.theme ? ` · 主题：${story.theme}` : ''}</div>`}
        </div>
        <button class=${`btn ${playing >= 0 ? 'active' : ''}`} onClick=${play}>
          <${Icon} name="volume" /> ${playing >= 0 ? '停止' : '朗读全文'}
        </button>
      </div>
      <div class="card story-body en">
        ${byPara.map(
          (ss) => html`<p>
            ${ss.map(
              (s) => html`<span class=${`story-sent ${playing === s.i ? 'reading' : ''}`}>
                ${s.parts.map((p) => (p.n != null
                  ? html`<button class=${`story-chunk ${open === p.n ? 'on' : ''}`} onClick=${() => setOpen(open === p.n ? null : p.n)}>${p.text}</button>`
                  : p.text))}
              </span>`,
            )}
          </p>`,
        )}
      </div>
      ${shown &&
      html`<div class="card story-pop">
        <div class="row">
          <span class="chunk-text en">${shown.word}</span>
          <${SpeakButton} text=${shown.word} speech=${speech} />
          <span class="spacer"></span>
          <button class="icon-btn sm" title="关闭" onClick=${() => setOpen(null)}><${Icon} name="x" /></button>
        </div>
        ${shown.en && html`<div class="en-mean en">${firstLine(shown.en)}</div>`}
        <${ZhHint} text=${shown.zh} mode=${zhMode} revealKey=${shown.id} />
      </div>`}
      <div class="story-foot">
        <div class="story-chunks">${chunkEntries.map((c, i) => html`<button class=${`chip en ${open === i ? 'on' : ''}`} onClick=${() => setOpen(open === i ? null : i)}>${c.word}</button>`)}</div>
        <div class="row" style="margin-top:14px">
          ${done
            ? html`<span class="ok-text"><${Icon} name="check" size=${16} /> 读过了。想再听就点“朗读全文”，小孩也是一个故事听很多遍。</span>`
            : html`<button class="btn primary" onClick=${finish}><${Icon} name="check" /> 读完了</button>
                <span class="muted small">故事里的句子会存为这些语块的例句，以后复习时会在这些句子里再遇到它们</span>`}
          <span class="spacer"></span>
          <button class="btn sm ghost" onClick=${remove}><${Icon} name="trash" /> 删除</button>
        </div>
      </div>
    </div>
  </div>`;
}

export function ReviewView() {
  const [session, setSession] = useState(null);
  const [story, setStory] = useState(null);
  if (session) return html`<${Session} session=${session} onExit=${() => setSession(null)} />`;
  if (story) return html`<${StoryReader} story=${story} onBack=${() => setStory(null)} />`;
  return html`<${ReviewHome} onStart=${setSession} onStory=${setStory} />`;
}
