/**
 * OpenAI（及兼容 OpenAI 格式的接口）客户端：生成词条、语境释义、翻译。
 * 走 Chat Completions 接口，兼容性最好；模型不支持的参数会自动去掉重试。
 */
const { UNCLASSIFIED } = require('./constants');

class AIError extends Error {
  constructor(message, { status = 0, code = '', retryable = false, detail = '' } = {}) {
    super(message);
    this.name = 'AIError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
    this.detail = detail;
  }
}

function errorFromResponse(status, bodyText) {
  let msg = '';
  let code = '';
  try {
    const j = JSON.parse(bodyText);
    msg = (j.error && (j.error.message || j.error)) || j.message || '';
    code = (j.error && (j.error.code || j.error.type)) || '';
  } catch {
    msg = String(bodyText || '').slice(0, 300);
  }
  msg = String(msg);
  const opts = { status, code, detail: msg };
  if (status === 401) return new AIError('API Key 无效或已失效，请到设置里检查', opts);
  if (status === 403) return new AIError(`没有权限使用这个模型或接口：${msg}`, opts);
  if (status === 404) return new AIError(`模型或接口地址不存在，请检查设置：${msg}`, opts);
  if (status === 429) {
    if (/quota|billing|insufficient/i.test(code + msg)) return new AIError('API 账户额度不足，请检查 OpenAI 账单', opts);
    return new AIError('请求太频繁，稍后自动重试', { ...opts, retryable: true });
  }
  if (status >= 500) return new AIError('AI 服务暂时不可用，稍后自动重试', { ...opts, retryable: true });
  return new AIError(`AI 请求失败（${status}）：${msg}`, opts);
}

async function* sseData(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, '');
        buf = buf.slice(i + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') return;
        if (data) yield data;
      }
    }
  } finally {
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
}

/** 从模型输出里取出 JSON（兼容 ```json 代码块或前后多余文字） */
function parseJSONLoose(text) {
  const s = String(text || '').trim();
  try {
    return JSON.parse(s);
  } catch { /* 继续尝试 */ }
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(s);
  if (fenced) {
    try { return JSON.parse(fenced[1]); } catch { /* 继续 */ }
  }
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(s.slice(a, b + 1));
  throw new AIError('AI 返回的内容不是有效的 JSON');
}

function tidyLines(s) {
  return String(s || '')
    .replace(/\\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n');
}

const STR = { type: 'string' };
const obj = (props) => ({ type: 'object', additionalProperties: false, required: Object.keys(props), properties: props });
const EXAMPLES = { type: 'array', items: obj({ en: STR, zh: STR }) };

function entrySchema(subjects) {
  return obj({
    word: STR,
    phonetic: STR,
    pos: STR,
    zh: STR,
    en: STR,
    examples: EXAMPLES,
    chunks: { type: 'array', items: obj({ text: STR, zh: STR, en: STR, example_en: STR, example_zh: STR }) },
    context_chunk: obj({ text: STR, zh: STR, en: STR }),
    synonyms: { type: 'array', items: STR },
    memory_tip: STR,
    subject: { type: 'string', enum: subjects },
    context_meaning: STR,
    context_zh: STR,
  });
}

function chunkSchema(subjects) {
  return obj({
    text: STR,
    pattern: STR,
    zh: STR,
    en: STR,
    usage: STR,
    examples: EXAMPLES,
    scene: obj({ situation: STR, answer: STR }),
    subject: { type: 'string', enum: subjects },
    context_meaning: STR,
    context_zh: STR,
  });
}

const COACH_SCHEMA = obj({ reply: STR, natural: STR, ok: { type: 'boolean' }, note: STR });
const STORY_SCHEMA = obj({ title: STR, title_zh: STR, story: STR });
const EXTRACT_SCHEMA = obj({ chunks: { type: 'array', items: obj({ text: STR, base: STR, zh: STR, en: STR }) } });

const ENTRY_SYSTEM = `你是资深的英汉双语词典编辑，也是经验丰富的大学英语老师。用户是在英语国家读大学的中国学生，会把阅读中遇到的英文生词（单词或短语）发给你，有时附带原文句子。请为他的生词本写一条词条，严格输出 JSON，字段如下：

- word：词典标准形式。屈折变化还原为原形（running→run，studies→study，analysed→analyse）；如果该形式本身就是独立词条（如 data，glasses 表示“眼镜”），保留原样。短语保持原样。若有拼写错误，给出正确拼写。
- phonetic：美式 IPA 音标，用斜杠包围，如 /juːˈbɪkwɪtəs/。短语填空字符串。
- pos：词性缩写，如 n. / v. / adj. / adv. / prep. / phr.，多个词性用 " / " 连接。
- zh：中文释义。按词性分行（用换行符分隔），每行形如“adj. 无所不在的；普遍存在的”，同一词性的不同义项用“；”分隔。只保留最常用的 1–3 个词性，每个词性 1–4 个义项。如果提供了原文语境，把语境里用到的义项放在最前面。
- en：英文释义，学习型词典风格（类似 Oxford Learner's / Longman），简洁易懂；按词性分行，形如“adj. present, appearing, or found everywhere”。
- examples：恰好 2 个例句，每个含 en（地道自然的英文句子，8–20 个词，大学学术或日常场景）和 zh（对应的中文翻译）。如果提供了原文语境，第一个例句使用与语境相同的义项，但不要照抄原句。
- chunks：2–3 个含有这个词、母语者最常整块使用的语块（搭配、固定表达或句型，如 play a role in、take sth into account、it is widely believed that）。按真实使用频率挑最常用的，不要生僻的。每项含 text（语块原形，可替换的部分用 sb / sth / doing / one's 表示）、zh（简短中文意思）、en（简单英文解释，不超过 12 个词）、example_en（用到这个语块的自然完整例句，8–18 个词）、example_zh（例句的中文翻译）。
- context_chunk：如果提供了原文语境，找出这个词在原句里所在的语块（它和前后哪些词总是连在一起用），给出语块原形 text（如原句里是 "plays a surprisingly large role in"，就给 "play a role in"）以及 zh、en；如果这个词在原句里是单独用的、没有固定搭配，或者没有原文语境，三个字段都填空字符串。
- synonyms：2–4 个近义词（英文）。
- memory_tip：一句中文记忆提示，优先用词根词缀拆分，如“ubi(到处) + -ous(形容词后缀) → 无处不在的”；没有好的提示就填空字符串。
- subject：从给定的学科列表中选最贴切的一项，必须与列表中的文字完全一致。依据是这个词最主要的使用领域：跨学科通用的学术词汇（如 analyze、significant、hypothesis、ubiquitous）选“学术通用”；日常生活、口语词汇选“日常生活”；明显属于某学科的术语选对应学科（如 algorithm→计算机，mitochondria→生物/生命科学，tort→法律/政治）。原文语境只用来判断义项，不要因为文章属于某个领域就把通用词归进该学科。
- context_meaning：如果提供了原文语境，用一句简短的中文说明该词在原句中的具体意思；否则填空字符串。
- context_zh：如果提供了原文语境，给出原句的中文翻译；否则填空字符串。`;

const CHUNK_SYSTEM = `你是以英语为母语的语言老师，也懂中文。用户是在英语国家读大学的中国学生，正在学英语语块（母语者整块使用的词组：搭配、固定表达、句型）。他会发给你一个语块，有时附带他遇到它的原句。请为他写一张语块卡片，严格输出 JSON，字段如下：

- text：语块的标准形式：动词用原形，可替换的部分用 sb / sth / doing / one's 表示。如 "plays a key role in" → "play a role in"，"took it into account" → "take sth into account"。如果给出的不是常用语块（只是随便几个词），保持原样。
- pattern：如果这个语块中间常插入修饰词、或有可替换的部分，给出带括号说明的句型，如 "play a/an (adj.) role in sth"；否则填空字符串。
- zh：简短的中文意思，不超过 15 个字。
- en：简单的英文解释，像跟朋友解释那样，不超过 15 个词，不要用比语块本身更难的词。
- usage：一句中文，说明什么场合用、语气（正式 / 口语 / 学术写作），或中国学生常见的错用；没有值得说的就填空字符串。
- examples：恰好 3 个 {en, zh}。三个句子放在三个不同的真实场景里（比如课堂或学术、日常生活、工作或新闻），是母语者真的会说的话，8–18 个词，语块可以按语法变形。不要教科书式的生硬句子。
- scene：一个“情景表达”练习 {situation, answer}。situation 用简单英文、第二人称描述一个具体场景和他想表达的意思（如 "Your friend asks why you chose your major. You want to say that luck mattered a lot."），不要出现语块里的词；answer 是母语者在这个场景里会自然说出的一句话，用到这个语块。
- subject：从给定的学科列表中选最贴切的一项，必须与列表文字完全一致；通用的语块选“学术通用”或“日常生活”。
- context_meaning：如果提供了原句，用一句中文说明这个语块在原句里的意思；否则空字符串。
- context_zh：如果提供了原句，给出原句的中文翻译；否则空字符串。`;

const COACH_SYSTEM = `你是一个友善的英语母语者朋友。用户是在英语国家读大学的中国学生，正在练习用一个英语语块说自己的事。他会告诉你语块和他写的句子（可能有错，也可能中英文混着写）。像朋友聊天那样回应，严格输出 JSON：
- reply：用自然的英文，针对他说的内容接一句话（真诚地回应或追问，像朋友那样；不要评价他的英语），不超过 20 个词。
- natural：把他想表达的意思，用这个语块改写成母语者会自然说出的一句话。他的句子已经自然就原样返回。保留他的意思和信息，不要添加新内容。
- ok：他的原句是否已经自然、正确（true / false）。
- note：如果改了，用一句简短的中文说明最关键的那一处（搭配、介词、语序……），不要讲语法术语；没改就填空字符串。`;

const STORY_SYSTEM = `你是给英语学习者写分级读物的作家。用户是在英语国家读大学的中国学生。请用他正在学的语块写一个有意思的小故事，让他像小孩反复听故事书那样，在真实情境里再遇到这些语块。要求：
- 180–260 个英文词，CEFR B1–B2 难度：除了这些语块，尽量用常见词。
- 每个语块都自然地用到一次（可以按语法变形），用得像母语者，不要生硬堆砌。
- 有人物、有情节，有一点转折或幽默；没有指定主题时，写大学生活里的事。
- 故事里每个语块出现的地方标成 [[编号|故事里的原文]]，编号是语块列表里的编号，例如 [[2|played a huge role in]]。
- 严格输出 JSON：title（英文标题）、title_zh（中文标题）、story（故事正文，段落之间用 \\n\\n 分隔）。`;

const EXTRACT_SYSTEM = `你是英语老师。用户在阅读时遇到了下面这句话。请找出句子里最值得中国学生学的 1–3 个语块：母语者整块使用的搭配、固定表达或句型，学会了能直接用在自己的口语和写作里。不要选单个单词，不要选太基础的（如 in the、of the），也不要选专有名词。严格输出 JSON：chunks 数组，每项含 text（语块在句子里实际出现的样子）、base（语块原形：动词用原形，可替换的部分用 sb / sth 表示）、zh（简短中文意思）、en（简单英文解释，不超过 12 个词）。句子里没有值得学的语块时返回空数组。`;

const EXPLAIN_SYSTEM = `你是英语老师。用户在阅读英文时选中了一个词或短语，请结合原句，用中文简洁说明它在这句话里的意思。严格按下面两行输出，不要多余内容：
释义：<该词在此句中的意思，带词性，一句话>
译文：<整句的中文翻译>`;

const TRANSLATE_SYSTEM = '你是专业翻译。把用户给出的文本翻译成自然流畅的简体中文；如果原文主要是中文，就翻译成地道的英文。只输出译文，不要任何解释。';

class AIClient {
  /**
   * @param {() => {apiKey: string, baseURL: string, model: string, reasoningEffort: string}} getConfig
   * @param {typeof fetch} fetchImpl  默认用 Node 自带的 fetch
   */
  constructor(getConfig, fetchImpl = globalThis.fetch) {
    this.getConfig = getConfig;
    this.fetch = fetchImpl;
    this.noReasoning = new Set();
    this.noSchema = new Set();
    this.noFormat = new Set();
  }

  isReady() {
    const c = this.getConfig();
    return Boolean(c.apiKey && c.baseURL && c.model);
  }

  _url(p) {
    return this.getConfig().baseURL.trim().replace(/\/+$/, '') + p;
  }

  async _post(body, signal, timeoutMs) {
    const { apiKey } = this.getConfig();
    const signals = [AbortSignal.timeout(timeoutMs)];
    if (signal) signals.push(signal);
    let res;
    try {
      res = await this.fetch(this._url('/chat/completions'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.any(signals),
      });
    } catch (err) {
      if (signal && signal.aborted) throw new AIError('已取消', { code: 'aborted' });
      if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) throw new AIError('AI 请求超时', { retryable: true, code: 'timeout' });
      throw new AIError(`网络连接失败：${err && err.message ? err.message : err}`, { retryable: true, code: 'network' });
    }
    if (!res.ok) throw errorFromResponse(res.status, await res.text().catch(() => ''));
    return res;
  }

  /**
   * 调用一次对话。schema 有值时要求 JSON 输出；stream 时边生成边回调 onDelta。
   * 模型不认识 reasoning_effort / json_schema 时会自动降级重试。
   */
  async complete({ system, user, schema = null, stream = false, onDelta = null, signal = null, timeoutMs = 60000 }) {
    if (!this.isReady()) throw new AIError('还没有设置 OpenAI API Key', { code: 'no_key' });
    const cfg = this.getConfig();
    const model = cfg.model.trim();
    const effort = cfg.reasoningEffort;
    let useReasoning = Boolean(effort && effort !== 'auto') && !this.noReasoning.has(model);
    let format = schema ? (this.noSchema.has(model) ? (this.noFormat.has(model) ? 'none' : 'json_object') : 'json_schema') : 'none';

    let res;
    for (let attempt = 0; attempt < 5; attempt++) {
      const body = {
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      };
      if (useReasoning) body.reasoning_effort = effort;
      if (format === 'json_schema') body.response_format = { type: 'json_schema', json_schema: { name: 'result', strict: true, schema } };
      if (format === 'json_object') body.response_format = { type: 'json_object' };
      if (stream) body.stream = true;
      try {
        res = await this._post(body, signal, timeoutMs);
        break;
      } catch (err) {
        const text = `${err.detail || ''} ${err.code || ''}`;
        if (err.status === 400 && useReasoning && /reasoning/i.test(text)) {
          useReasoning = false;
          this.noReasoning.add(model);
          continue;
        }
        if (err.status === 400 && format === 'json_schema' && /response_format|json_schema|schema|strict/i.test(text)) {
          format = 'json_object';
          this.noSchema.add(model);
          continue;
        }
        if (err.status === 400 && format === 'json_object' && /response_format|json_object/i.test(text)) {
          format = 'none';
          this.noFormat.add(model);
          continue;
        }
        throw err;
      }
    }
    if (!res) throw new AIError('AI 请求失败');

    if (!stream) {
      const json = await res.json();
      const msg = json && json.choices && json.choices[0] && json.choices[0].message;
      if (msg && msg.refusal) throw new AIError(`模型拒绝回答：${msg.refusal}`);
      const content = msg && (typeof msg.content === 'string' ? msg.content : Array.isArray(msg.content) ? msg.content.map((p) => p.text || '').join('') : '');
      if (!content) throw new AIError('AI 没有返回内容', { retryable: true });
      return content;
    }

    let full = '';
    for await (const data of sseData(res.body)) {
      let j;
      try { j = JSON.parse(data); } catch { continue; }
      if (j.error) throw new AIError(`AI 出错：${j.error.message || JSON.stringify(j.error)}`);
      const delta = j.choices && j.choices[0] && j.choices[0].delta;
      const piece = delta && typeof delta.content === 'string' ? delta.content : '';
      if (piece) {
        full += piece;
        if (onDelta) onDelta(piece, full);
      }
    }
    return full;
  }

  /** 为生词生成完整词条 */
  async generateEntry(word, { context = '', subjects = [], signal = null } = {}) {
    const list = subjects.length ? subjects : ['其他'];
    const user = `生词：${word}\n原文语境：${context ? context : '（无）'}\n学科列表：${list.join('、')}`;
    const text = await this.complete({ system: ENTRY_SYSTEM, user, schema: entrySchema(list), signal, timeoutMs: 90000 });
    return normalizeEntry(parseJSONLoose(text), { word, subjects: list });
  }

  /** 为语块生成卡片：标准形式、意思、3 个不同场景的例句、情景表达练习 */
  async generateChunk(text, { context = '', head = '', subjects = [], signal = null } = {}) {
    const list = subjects.length ? subjects : ['其他'];
    const user = `语块：${text}\n来自单词：${head || '（无）'}\n原句：${context || '（无）'}\n学科列表：${list.join('、')}`;
    const out = await this.complete({ system: CHUNK_SYSTEM, user, schema: chunkSchema(list), signal, timeoutMs: 90000 });
    return normalizeChunk(parseJSONLoose(out), { text, subjects: list });
  }

  /** “用它说说你自己”：像朋友一样回应，再给出地道说法 */
  async coach({ chunk, meaning = '', sentence }, { signal = null } = {}) {
    const user = `语块：${chunk}${meaning ? `（${meaning}）` : ''}\n我的句子：${String(sentence).slice(0, 600)}`;
    const out = await this.complete({ system: COACH_SYSTEM, user, schema: COACH_SCHEMA, signal, timeoutMs: 45000 });
    const raw = parseJSONLoose(out);
    const str = (v) => (typeof v === 'string' ? v.trim() : '');
    return { reply: str(raw.reply), natural: str(raw.natural) || String(sentence).trim(), ok: raw.ok === true, note: str(raw.note) };
  }

  /** 用一组语块写小故事；chunks: [{text, zh}] */
  async story({ chunks, theme = '' }, { signal = null } = {}) {
    const list = chunks.map((c, i) => `${i + 1}. ${c.text}${c.zh ? `（${c.zh}）` : ''}`).join('\n');
    const user = `语块列表：\n${list}\n主题：${theme ? String(theme).slice(0, 100) : '（不限，写大学生活）'}`;
    const out = await this.complete({ system: STORY_SYSTEM, user, schema: STORY_SCHEMA, signal, timeoutMs: 120000 });
    return parseStory(parseJSONLoose(out), chunks.length);
  }

  /** 找出一句话里值得学的语块 */
  async extractChunks(sentence, { signal = null } = {}) {
    const out = await this.complete({ system: EXTRACT_SYSTEM, user: `句子：${String(sentence).slice(0, 1500)}`, schema: EXTRACT_SCHEMA, signal, timeoutMs: 45000 });
    const raw = parseJSONLoose(out);
    const str = (v) => (typeof v === 'string' ? v.trim() : '');
    return (Array.isArray(raw.chunks) ? raw.chunks : [])
      .map((c) => ({ text: str(c && c.text), base: str(c && c.base) || str(c && c.text), zh: str(c && c.zh), en: str(c && c.en) }))
      .filter((c) => c.base && c.base.includes(' ') && c.base.length <= 80)
      .slice(0, 3);
  }

  explain(word, context, { onDelta, signal } = {}) {
    const user = `选中：${word}\n原句：${context}`;
    return this.complete({ system: EXPLAIN_SYSTEM, user, stream: true, onDelta, signal, timeoutMs: 45000 });
  }

  translate(text, { onDelta, signal } = {}) {
    return this.complete({ system: TRANSLATE_SYSTEM, user: text, stream: true, onDelta, signal, timeoutMs: 60000 });
  }

  async listModels() {
    const { apiKey } = this.getConfig();
    if (!apiKey) throw new AIError('还没有设置 API Key', { code: 'no_key' });
    let res;
    try {
      res = await this.fetch(this._url('/models'), { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(20000) });
    } catch (err) {
      throw new AIError(`网络连接失败：${err.message}`, { code: 'network' });
    }
    if (!res.ok) throw errorFromResponse(res.status, await res.text().catch(() => ''));
    const json = await res.json();
    const skip = /embed|whisper|tts|dall-e|image|audio|moderation|realtime|transcribe|search|computer-use|babbage|davinci|sora/i;
    return (json.data || [])
      .map((m) => m.id)
      .filter((id) => id && !skip.test(id))
      .sort();
  }

  async test() {
    const t0 = Date.now();
    const text = await this.complete({ system: '你是连通性测试助手。', user: '只回复两个字：成功', timeoutMs: 30000 });
    return { ok: true, ms: Date.now() - t0, reply: text.trim().slice(0, 40), model: this.getConfig().model };
  }
}

function normalizeEntry(raw, { word, subjects }) {
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  const arr = (v, n) => (Array.isArray(v) ? v.map(str).filter(Boolean).slice(0, n) : []);
  let phonetic = str(raw.phonetic);
  if (phonetic) phonetic = `/${phonetic.replace(/^[/[]+|[/\]]+$/g, '')}/`;
  const examples = Array.isArray(raw.examples)
    ? raw.examples.map((e) => ({ en: str(e && e.en), zh: str(e && e.zh) })).filter((e) => e.en).slice(0, 3)
    : [];
  let subject = str(raw.subject);
  if (!subjects.includes(subject)) {
    subject = subjects.find((s) => subject && (s.includes(subject) || subject.includes(s))) || (subjects.includes('其他') ? '其他' : UNCLASSIFIED);
  }
  const outWord = str(raw.word);
  const chunks = (Array.isArray(raw.chunks) ? raw.chunks : [])
    .map((c) => ({
      text: str(c && c.text),
      zh: str(c && c.zh),
      en: str(c && c.en),
      example: { en: str(c && (c.example_en || (c.example && c.example.en))), zh: str(c && (c.example_zh || (c.example && c.example.zh))) },
    }))
    .filter((c) => c.text && c.text.includes(' ') && c.text.length <= 80)
    .slice(0, 4);
  const cc = raw.context_chunk && typeof raw.context_chunk === 'object' ? raw.context_chunk : {};
  const ccText = str(cc.text);
  return {
    word: outWord && outWord.length <= 64 ? outWord : word,
    phonetic,
    pos: str(raw.pos),
    zh: tidyLines(raw.zh),
    en: tidyLines(raw.en),
    examples,
    chunks,
    // 旧版本和手机版旧页面显示的“常见搭配”
    collocations: chunks.length ? chunks.map((c) => `${c.text} ${c.zh}`.trim()) : arr(raw.collocations, 4),
    contextChunk: ccText && ccText.includes(' ') && ccText.length <= 80 ? { text: ccText, zh: str(cc.zh), en: str(cc.en) } : null,
    synonyms: arr(raw.synonyms, 6),
    memoryTip: str(raw.memory_tip),
    subject,
    contextMeaning: str(raw.context_meaning),
    contextZh: str(raw.context_zh),
  };
}

function pickSubject(raw, subjects) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (subjects.includes(s)) return s;
  return subjects.find((x) => s && (x.includes(s) || s.includes(x))) || (subjects.includes('其他') ? '其他' : UNCLASSIFIED);
}

function normalizeChunk(raw, { text, subjects }) {
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  const examples = Array.isArray(raw.examples)
    ? raw.examples.map((e) => ({ en: str(e && e.en), zh: str(e && e.zh) })).filter((e) => e.en).slice(0, 4)
    : [];
  const scene = raw.scene && typeof raw.scene === 'object' && str(raw.scene.situation) && str(raw.scene.answer)
    ? { situation: str(raw.scene.situation), answer: str(raw.scene.answer) }
    : null;
  const out = str(raw.text);
  return {
    text: out && out.includes(' ') && out.length <= 80 ? out : text,
    pattern: str(raw.pattern),
    zh: tidyLines(raw.zh),
    en: tidyLines(raw.en),
    usage: str(raw.usage),
    examples,
    scene,
    subject: pickSubject(raw.subject, subjects),
    contextMeaning: str(raw.context_meaning),
    contextZh: str(raw.context_zh),
  };
}

/**
 * 解析故事里的 [[编号|原文]] 标记。
 * 返回 { title, titleZh, paragraphs: [[{text} | {text, n}]] }，n 是语块编号（从 0 开始）。
 */
function parseStory(raw, count) {
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  const body = str(raw.story).replace(/\\n/g, '\n');
  const paragraphs = body
    .split(/\n\s*\n|\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const parts = [];
      const re = /\[\[(\d+)\s*\|\s*([^\]]+?)\]\]/g;
      let pos = 0;
      let m;
      while ((m = re.exec(p))) {
        if (m.index > pos) parts.push({ text: p.slice(pos, m.index) });
        const n = Number(m[1]) - 1;
        parts.push(n >= 0 && n < count ? { text: m[2], n } : { text: m[2] });
        pos = m.index + m[0].length;
      }
      if (pos < p.length) parts.push({ text: p.slice(pos) });
      // 模型偶尔漏掉右括号之类：剩下的方括号去掉
      return parts.map((x) => ({ ...x, text: x.text.replace(/\[\[(\d+\s*\|)?|\]\]/g, '') }));
    });
  if (!paragraphs.length) throw new AIError('AI 没有写出故事', { retryable: true });
  return { title: str(raw.title) || 'A Short Story', titleZh: str(raw.title_zh), paragraphs };
}

module.exports = { AIClient, AIError, normalizeEntry, normalizeChunk, parseStory, parseJSONLoose, entrySchema, chunkSchema, sseData };
