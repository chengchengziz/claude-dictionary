/**
 * AI 补全队列：新加的词（和语块）排队调用 AI 生成释义、例句、学科分类。
 * 同时最多 N 个请求；网络/限流错误自动退避重试；退出时未完成的会在下次启动继续。
 */
const { EventEmitter } = require('events');

const RETRY_DELAYS = [3000, 15000, 60000];

class AIQueue extends EventEmitter {
  /**
   * @param {object} deps
   * @param {import('./store').VocabStore} deps.store
   * @param {import('./ai').AIClient} deps.ai
   * @param {() => object} deps.getSettings
   * @param {(entry: object, data: object) => void} deps.apply  把 AI 结果写回词条
   */
  constructor({ store, ai, getSettings, apply }) {
    super();
    this.store = store;
    this.ai = ai;
    this.getSettings = getSettings;
    this.apply = apply;
    this.queue = [];
    this.running = new Set();
    this.timers = new Map();
    this.attempts = new Map();
  }

  get concurrency() {
    const n = Number(this.getSettings().ai.concurrency) || 3;
    return Math.min(6, Math.max(1, n));
  }

  enqueue(ids) {
    for (const id of [].concat(ids)) {
      if (this.queue.includes(id) || this.running.has(id)) continue;
      clearTimeout(this.timers.get(id));
      this.timers.delete(id);
      this.attempts.delete(id);
      this.queue.push(id);
    }
    this._pump();
  }

  /** 启动时把上次没做完的（pending / running）重新排队 */
  resume() {
    if (!this.ai.isReady()) return 0;
    const ids = this.store
      .list()
      .filter((w) => w.ai && (w.ai.status === 'pending' || w.ai.status === 'running'))
      .map((w) => w.id);
    this.enqueue(ids);
    return ids.length;
  }

  status() {
    return { queued: this.queue.length, running: this.running.size, waiting: this.timers.size };
  }

  _pump() {
    while (this.running.size < this.concurrency && this.queue.length) {
      const id = this.queue.shift();
      this._run(id);
    }
    this.emit('status', this.status());
  }

  async _run(id) {
    const entry = this.store.get(id);
    if (!entry) return;
    if (!this.ai.isReady()) {
      this.store.update(id, { ai: { status: 'none' } }, { touch: false });
      return;
    }
    const attempt = this.attempts.get(id) || 0;
    this.running.add(id);
    this.store.update(id, (e) => { e.ai = { ...(e.ai || {}), status: 'running', error: '' }; }, { touch: false });
    try {
      const ctx = (entry.contexts && entry.contexts[0] && entry.contexts[0].text) || '';
      const subjects = this.getSettings().subjects;
      const data = entry.kind === 'chunk'
        ? await this.ai.generateChunk(entry.word, { context: ctx, head: entry.head || '', subjects })
        : await this.ai.generateEntry(entry.word, { context: ctx, subjects });
      this.attempts.delete(id);
      const fresh = this.store.get(id);
      if (fresh) this.apply(fresh, data);
    } catch (err) {
      const retry = Boolean(err.retryable) && attempt < RETRY_DELAYS.length;
      this.store.update(id, (e) => {
        e.ai = { ...(e.ai || {}), status: retry ? 'pending' : 'error', error: err.message || String(err) };
      }, { touch: false });
      if (retry) {
        this.attempts.set(id, attempt + 1);
        const t = setTimeout(() => {
          this.timers.delete(id);
          this.queue.push(id);
          this._pump();
        }, RETRY_DELAYS[attempt]);
        this.timers.set(id, t);
      } else {
        this.attempts.delete(id);
      }
    } finally {
      this.running.delete(id);
      this._pump();
    }
  }
}

module.exports = { AIQueue };
