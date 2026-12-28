import { html, useState, useEffect, useRef, useLayoutEffect } from '../lib/preact.js';
import { useStore } from '../lib/store.js';
import { MASTERY } from '../lib/format.js';
import { Icon } from '../components/icons.js';
import { Empty } from '../components/common.js';

const api = window.api;
const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const MASTERY_ORDER = ['new', 'learning', 'mastered'];
const MASTERY_MARK = { new: 'var(--mark-new)', learning: 'var(--mark-learning)', mastered: 'var(--mark-mastered)' };

function useWidth(ref) {
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    setW(Math.floor(el.getBoundingClientRect().width));
    const ro = new ResizeObserver(([entry]) => setW(Math.floor(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return w;
}

function parseDay(k) {
  const [y, m, d] = k.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function dayLabel(k) {
  const d = parseDay(k);
  return `${d.getMonth() + 1}月${d.getDate()}日 周${WEEKDAYS[(d.getDay() + 6) % 7]}`;
}

function niceMax(v) {
  if (v <= 4) return 4;
  const raw = v / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw);
  return Math.ceil(v / step) * step;
}

function colPath(x, y, w, h) {
  if (h <= 0) return '';
  const r = Math.min(4, h, w / 2);
  return `M${x},${y + h}V${y + r}A${r},${r} 0 0 1 ${x + r},${y}H${x + w - r}A${r},${r} 0 0 1 ${x + w},${y + r}V${y + h}Z`;
}

function rowPath(x, y, w, h) {
  if (w <= 0) return '';
  const r = Math.min(4, w, h / 2);
  return `M${x},${y}H${x + w - r}A${r},${r} 0 0 1 ${x + w},${y + r}V${y + h - r}A${r},${r} 0 0 1 ${x + w - r},${y + h}H${x}Z`;
}

// ---------------- 悬停提示 ----------------
function useTip() {
  const [tip, setTip] = useState(null);
  const bind = (value, label) => ({
    tabindex: 0,
    onPointerMove: (e) => setTip({ x: e.clientX, y: e.clientY, value, label }),
    onPointerLeave: () => setTip(null),
    onFocus: (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      setTip({ x: r.left + r.width / 2, y: r.top, value, label });
    },
    onBlur: () => setTip(null),
  });
  const el = tip
    ? html`<div class="viz-tip" style=${`left:${Math.min(tip.x + 12, window.innerWidth - 230)}px;top:${Math.max(8, tip.y - 52)}px`}>
        <div class="v">${tip.value}</div>
        <div class="l">${tip.label}</div>
      </div>`
    : null;
  return [bind, el];
}

function Panel({ title, sub, children, table }) {
  const [asTable, setAsTable] = useState(false);
  return html`<div class="card panel">
    <h3>${title} ${sub && html`<span class="muted">${sub}</span>`}
      <span class="spacer"></span>
      ${table &&
      html`<div class="seg" style="padding:2px">
        <button class=${!asTable ? 'on' : ''} style="height:24px;padding:0 10px;font-size:12px" onClick=${() => setAsTable(false)}>图表</button>
        <button class=${asTable ? 'on' : ''} style="height:24px;padding:0 10px;font-size:12px" onClick=${() => setAsTable(true)}>表格</button>
      </div>`}
    </h3>
    ${asTable ? table : children}
  </div>`;
}

function DataTable({ head, rows }) {
  return html`<div style="max-height:260px;overflow:auto">
    <table class="data-table">
      <thead><tr>${head.map((h) => html`<th>${h}</th>`)}</tr></thead>
      <tbody>${rows.map((r) => html`<tr>${r.map((c) => html`<td>${c}</td>`)}</tr>`)}</tbody>
    </table>
  </div>`;
}

// ---------------- 掌握程度：堆叠条 ----------------
function MasteryBar({ mastery, total }) {
  const ref = useRef(null);
  const w = useWidth(ref);
  const [bind, tip] = useTip();
  const H = 22;
  const GAP = 2;
  const parts = MASTERY_ORDER.map((k) => ({ k, n: mastery[k] || 0 })).filter((p) => p.n > 0);
  const avail = Math.max(0, w - GAP * Math.max(0, parts.length - 1));
  let x = 0;
  return html`<div ref=${ref}>
    ${w > 0 &&
    html`<svg width=${w} height=${H} class="viz" role="img" aria-label="掌握程度分布">
      ${parts.map((p, i) => {
        const pw = total ? (p.n / total) * avail : 0;
        const last = i === parts.length - 1;
        const d = last ? rowPath(x, 0, pw, H) : `M${x},0H${x + pw}V${H}H${x}Z`;
        const el = html`<path class="mark" d=${d} fill=${MASTERY_MARK[p.k]} ...${bind(`${p.n} 个（${Math.round((p.n / total) * 100)}%）`, MASTERY[p.k].label)} />`;
        x += pw + GAP;
        return el;
      })}
    </svg>`}
    <div class="legend">
      ${MASTERY_ORDER.map(
        (k) => html`<span class="item"><span class="sw" style=${`background:${MASTERY_MARK[k]}`}></span>${MASTERY[k].label} <b>${mastery[k] || 0}</b><span class="muted">${total ? ` ${Math.round(((mastery[k] || 0) / total) * 100)}%` : ''}</span></span>`,
      )}
    </div>
    ${tip}
  </div>`;
}

// ---------------- 复习日历热力图 ----------------
function Heatmap({ activity }) {
  const ref = useRef(null);
  const w = useWidth(ref);
  const [bind, tip] = useTip();
  const GAP = 3;
  const days = activity.map((a) => ({ ...a, date: parseDay(a.day) }));
  const firstDow = (days[0].date.getDay() + 6) % 7; // 周一 = 0
  const max = Math.max(1, ...days.map((d) => d.r));
  const level = (v) => (v <= 0 ? 0 : Math.min(4, Math.ceil((v / max) * 4)));
  const cols = Math.ceil((days.length + firstDow) / 7);
  const left = 22;
  const top = 18;
  // 格子大小跟着面板宽度走（10–20px）
  const CELL = Math.max(10, Math.min(20, Math.floor((Math.max(0, w - left) / cols) - GAP)));
  const width = left + cols * (CELL + GAP);
  const height = top + 7 * (CELL + GAP);
  const months = [];
  days.forEach((d, i) => {
    const col = Math.floor((i + firstDow) / 7);
    if (d.date.getDate() <= 7 && (i + firstDow) % 7 === 0) months.push({ col, label: `${d.date.getMonth() + 1}月` });
  });
  return html`<div ref=${ref} style="overflow-x:auto">
    ${w > 0 && html`<svg width=${width} height=${height} class="viz" role="img" aria-label="最近的复习记录">
      ${months.map((m) => html`<text x=${left + m.col * (CELL + GAP)} y="11" class="axis-text">${m.label}</text>`)}
      ${[0, 2, 4].map((r) => html`<text x="0" y=${top + r * (CELL + GAP) + CELL / 2 + 4} class="axis-text">${WEEKDAYS[r]}</text>`)}
      ${days.map((d, i) => {
        const idx = i + firstDow;
        const col = Math.floor(idx / 7);
        const row = idx % 7;
        const detail = d.r ? `复习 ${d.r} 次，答对 ${d.c} 次${d.n ? `，新学 ${d.n} 个` : ''}${d.a ? `，新增 ${d.a} 个` : ''}` : `没有复习${d.a ? `，新增 ${d.a} 个` : ''}`;
        return html`<rect class="mark cell" x=${left + col * (CELL + GAP)} y=${top + row * (CELL + GAP)} width=${CELL} height=${CELL} rx="3" fill=${`var(--heat-${level(d.r)})`} ...${bind(detail, dayLabel(d.day))} />`;
      })}
    </svg>`}
    <div class="legend" style="justify-content:flex-end">
      <span class="muted small">少</span>
      ${[0, 1, 2, 3, 4].map((l) => html`<span class="sw" style=${`background:var(--heat-${l});margin:0`}></span>`)}
      <span class="muted small">多（最多一天 ${max} 次）</span>
    </div>
    ${tip}
  </div>`;
}

// ---------------- 未来 30 天到期预测：柱状图 ----------------
function ForecastChart({ forecast, activityLastDay }) {
  const ref = useRef(null);
  const w = useWidth(ref);
  const [bind, tip] = useTip();
  const H = 170;
  const padL = 30;
  const padB = 22;
  const padT = 16;
  const plotH = H - padB - padT;
  const max = niceMax(Math.max(...forecast));
  const ticks = [0, max / 2, max];
  const band = w > padL ? (w - padL) / forecast.length : 0;
  const bw = Math.max(2, Math.min(24, band * 0.62));
  const today = parseDay(activityLastDay);
  const label = (i) => {
    if (i === 0) return '今天';
    if (i === 1) return '明天';
    const d = new Date(today);
    d.setDate(d.getDate() + i);
    return `${d.getMonth() + 1}/${d.getDate()}`;
  };
  const peak = forecast.indexOf(Math.max(...forecast));
  return html`<div ref=${ref}>
    ${w > 0 &&
    html`<svg width=${w} height=${H} class="viz" role="img" aria-label="未来 30 天每天到期的词数">
      ${ticks.map((t) => {
        const y = padT + plotH - (t / max) * plotH;
        return html`<g>
          <line x1=${padL} x2=${w} y1=${y} y2=${y} class=${t === 0 ? 'baseline' : 'grid'} />
          <text x=${padL - 6} y=${y + 4} text-anchor="end" class="axis-text num">${t}</text>
        </g>`;
      })}
      ${forecast.map((v, i) => {
        const h = (v / max) * plotH;
        const x = padL + i * band + (band - bw) / 2;
        const y = padT + plotH - h;
        return html`<g>
          <rect x=${padL + i * band} y=${padT} width=${band} height=${plotH} fill="transparent" ...${bind(`${v} 个词到期`, label(i))} />
          ${v > 0 && html`<path class="mark" d=${colPath(x, y, bw, h)} fill="var(--mark-series)" pointer-events="none" />`}
          ${i === peak && v > 0 && html`<text x=${x + bw / 2} y=${y - 5} text-anchor="middle" class="value-text num">${v}</text>`}
        </g>`;
      })}
      ${[0, 7, 14, 21, 28].map((i) => html`<text x=${padL + i * band + band / 2} y=${H - 5} text-anchor="middle" class="axis-text">${label(i)}</text>`)}
    </svg>`}
    ${tip}
  </div>`;
}

// ---------------- 学科分布：横向条形图 ----------------
function SubjectBars({ subjects }) {
  const ref = useRef(null);
  const w = useWidth(ref);
  const [bind, tip] = useTip();
  const rows = Object.entries(subjects).sort((a, b) => b[1] - a[1]);
  const labelW = 104;
  const valueW = 36;
  const ROW = 26;
  const BAR = 14;
  const max = Math.max(1, ...rows.map((r) => r[1]));
  const plotW = Math.max(0, w - labelW - valueW);
  const total = rows.reduce((s, r) => s + r[1], 0);
  return html`<div ref=${ref}>
    ${w > 0 &&
    html`<svg width=${w} height=${rows.length * ROW} class="viz" role="img" aria-label="各学科的词数">
      ${rows.map(([name, n], i) => {
        const y = i * ROW;
        const bw = (n / max) * plotW;
        return html`<g ...${bind(`${n} 个词（${Math.round((n / total) * 100)}%）`, name)}>
          <rect x="0" y=${y} width=${w} height=${ROW} fill="transparent" />
          <text x=${labelW - 10} y=${y + ROW / 2 + 4} text-anchor="end" class="label-text">${name}</text>
          <path class="mark" d=${rowPath(labelW, y + (ROW - BAR) / 2, Math.max(2, bw), BAR)} fill="var(--mark-series)" />
          <text x=${labelW + Math.max(2, bw) + 6} y=${y + ROW / 2 + 4} class="value-text num">${n}</text>
        </g>`;
      })}
    </svg>`}
    ${tip}
  </div>`;
}

export function StatsView() {
  const st = useStore();
  const [s, setS] = useState(null);
  useEffect(() => {
    let alive = true;
    api.stats().then((r) => alive && setS(r));
    return () => {
      alive = false;
    };
  }, [st.version]);

  if (!s) return html`<div class="view"><div class="empty"><span class="spinner"></span></div></div>`;
  if (!s.total && !s.chunk.total) return html`<div class="view"><div class="view-head"><h1>统计</h1></div><${Empty} icon="📊" title="还没有数据">添加生词、开始复习之后，这里会显示你的学习情况。</${Empty}></div>`;

  const lastDay = s.activity[s.activity.length - 1].day;
  const totalReviews = s.activity.reduce((n, a) => n + a.r, 0);
  const r30 = s.activity.slice(-30).reduce((n, a) => n + a.r, 0);

  return html`<div class="view">
    <div class="view-head"><h1>统计</h1><span class="sub">最近 120 天共复习 ${totalReviews} 次</span></div>

    <div class="stats-grid">
      <div class="card stat-tile">
        <div class="label">生词总数</div>
        <div class="value">${s.total}</div>
        <div class="foot">已掌握 ${s.mastery.mastered} · 学习中 ${s.mastery.learning} · 新词 ${s.mastery.new}</div>
        <div class="foot">语块 ${s.chunk.total} 个（已掌握 ${s.chunk.mastery.mastered}）${s.chunk.seen ? ` · 网页上又遇到 ${s.chunk.seen} 次` : ''}</div>
      </div>
      <div class="card stat-tile">
        <div class="label">今天复习</div>
        <div class="value">${s.today.r}<small>次</small></div>
        <div class="foot">${s.today.r ? `答对 ${Math.round((s.today.c / s.today.r) * 100)}%` : '今天还没复习'}${s.due ? ` · 还有 ${s.due} 个到期` : ''}</div>
      </div>
      <div class="card stat-tile">
        <div class="label"><${Icon} name="flame" size=${14} /> 连续打卡</div>
        <div class="value">${s.streak}<small>天</small></div>
        <div class="foot">${s.streak ? '保持住，每天复习一点' : '今天复习一次就开始打卡'}</div>
      </div>
      <div class="card stat-tile">
        <div class="label">近 30 天答对率</div>
        <div class="value">${s.accuracy30 == null ? '—' : `${Math.round(s.accuracy30 * 100)}%`}</div>
        <div class="foot">近 30 天复习 ${r30} 次</div>
      </div>
    </div>

    <${Panel}
      title="掌握程度"
      sub="复习间隔达到 ${st.settings.review.masteredDays} 天算已掌握"
      table=${html`<${DataTable} head=${['掌握程度', '词数', '占比']} rows=${MASTERY_ORDER.map((k) => [MASTERY[k].label, s.mastery[k] || 0, `${Math.round(((s.mastery[k] || 0) / Math.max(1, s.total)) * 100)}%`])} />`}
    >
      <${MasteryBar} mastery=${s.mastery} total=${s.total} />
    </${Panel}>

    <${Panel}
      title="复习日历"
      sub="最近 120 天，颜色越深复习越多"
      table=${html`<${DataTable} head=${['日期', '复习', '答对', '新学', '新增']} rows=${[...s.activity].reverse().filter((a) => a.r || a.a).map((a) => [dayLabel(a.day), a.r, a.c, a.n, a.a])} />`}
    >
      <${Heatmap} activity=${s.activity} />
    </${Panel}>

    <div class="panels-2">
      <${Panel}
        title="未来 30 天到期"
        sub="每天要复习的词数"
        table=${html`<${DataTable} head=${['日期', '到期词数']} rows=${s.forecast.map((v, i) => [i === 0 ? '今天' : i === 1 ? '明天' : `${i} 天后`, v])} />`}
      >
        <${ForecastChart} forecast=${s.forecast} activityLastDay=${lastDay} />
      </${Panel}>
      <${Panel}
        title="学科分布"
        sub="AI 按词的主要使用领域分类"
        table=${html`<${DataTable} head=${['学科', '词数']} rows=${Object.entries(s.subjects).sort((a, b) => b[1] - a[1])} />`}
      >
        <${SubjectBars} subjects=${s.subjects} />
      </${Panel}>
    </div>
  </div>`;
}
