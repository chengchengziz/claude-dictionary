/**
 * 间隔重复：FSRS 算法（Anki 23.10+ 同款），用 ts-fsrs 实现。
 * 卡片在 JSON 里存为普通对象，日期存毫秒时间戳。
 */
const { fsrs, generatorParameters, createEmptyCard, Rating, State } = require('ts-fsrs');
const { nextRollover } = require('./util');

const RATINGS = [Rating.Again, Rating.Hard, Rating.Good, Rating.Easy];

function toPlain(card) {
  return {
    due: +card.due,
    stability: card.stability,
    difficulty: card.difficulty,
    elapsed_days: card.elapsed_days,
    scheduled_days: card.scheduled_days,
    learning_steps: card.learning_steps,
    reps: card.reps,
    lapses: card.lapses,
    state: card.state,
    last_review: card.last_review ? +card.last_review : null,
  };
}

function toInput(plain) {
  return { ...plain, due: plain.due, last_review: plain.last_review || null };
}

/** 把间隔格式化成按钮上的提示：<1分钟 / 10分钟 / 3天 / 2个月 */
function formatInterval(ms) {
  const min = ms / 60000;
  if (min < 1) return '<1分钟';
  if (min < 60) return `${Math.round(min)}分钟`;
  const h = min / 60;
  if (h < 24) return `${Math.round(h)}小时`;
  const d = h / 24;
  if (d < 30) return `${Math.round(d)}天`;
  if (d < 365) return `${Math.round(d / 30)}个月`;
  return `${(d / 365).toFixed(1).replace(/\.0$/, '')}年`;
}

class Scheduler {
  constructor(opts = {}) {
    this.configure(opts);
  }

  configure({ retention = 0.9, maxInterval = 36500 } = {}) {
    this.f = fsrs(
      generatorParameters({
        request_retention: Math.min(0.97, Math.max(0.7, Number(retention) || 0.9)),
        maximum_interval: maxInterval,
        enable_fuzz: true,
        enable_short_term: true,
      }),
    );
  }

  newCard(now = Date.now()) {
    return toPlain(createEmptyCard(new Date(now)));
  }

  /** 四个按钮各自的下次复习时间 */
  preview(plain, now = Date.now()) {
    const log = this.f.repeat(toInput(plain), new Date(now));
    const out = {};
    for (const r of RATINGS) {
      const due = +log[r].card.due;
      out[r] = { due, label: formatInterval(due - now) };
    }
    return out;
  }

  review(plain, rating, now = Date.now()) {
    const r = Number(rating);
    if (!RATINGS.includes(r)) throw new Error(`无效评分：${rating}`);
    const { card } = this.f.next(toInput(plain), new Date(now), r);
    return toPlain(card);
  }

  forget(now = Date.now()) {
    return this.newCard(now);
  }
}

/** 掌握程度：new 新词 / learning 学习中 / mastered 已掌握 */
function masteryOf(entry, masteredDays = 21) {
  if (entry.mastered) return 'mastered';
  const s = entry.srs;
  if (!s || s.state === State.New || !s.reps) return 'new';
  if (s.state === State.Review && s.scheduled_days >= masteredDays) return 'mastered';
  return 'learning';
}

/**
 * 是否到期：学习阶段（分钟级间隔）按精确时间；复习阶段按“天”，今天分界点前到期的都算今天的任务。
 */
function isDue(entry, now = Date.now(), learnAheadMs = 0) {
  if (entry.mastered) return false;
  const s = entry.srs;
  if (!s || s.state === State.New) return false;
  if (s.state === State.Learning || s.state === State.Relearning) return s.due <= now + learnAheadMs;
  return s.due < nextRollover(now);
}

module.exports = { Scheduler, Rating, State, masteryOf, isDue, formatInterval };
