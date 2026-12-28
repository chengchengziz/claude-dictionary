// 测试用的假 OpenAI 接口：返回固定格式的词条 JSON 和流式文本，不需要真实 API Key
const http = require('http');

const SAMPLE = {
  ubiquitous: { zh: 'adj. 无所不在的；普遍存在的', en: 'adj. present, appearing, or found everywhere', subject: '学术通用', phonetic: '/juːˈbɪkwɪtəs/', pos: 'adj.' },
  algorithm: { zh: 'n. 算法；运算法则', en: 'n. a set of rules a computer follows to solve a problem', subject: '计算机', phonetic: '/ˈælɡərɪðəm/', pos: 'n.' },
  mitochondria: { zh: 'n. 线粒体（mitochondrion 的复数）', en: 'n. the parts of a cell that produce energy', subject: '生物/生命科学', phonetic: '/ˌmaɪtəˈkɑːndriə/', pos: 'n.' },
  run: { zh: 'v. 跑；经营；运行\nn. 跑步；连续', en: 'v. to move quickly on foot\nv. to manage or operate', subject: '日常生活', phonetic: '/rʌn/', pos: 'v. / n.' },
};

const ROLE_RE = /\bplay\w*\b.*\brole in\b/i;

function entryFor(word, context) {
  const key = word.toLowerCase();
  const s = SAMPLE[key] || { zh: `n. ${word} 的中文释义`, en: `n. the meaning of ${word}`, subject: '学术通用', phonetic: '/test/', pos: 'n.' };
  return {
    word: key === 'running' ? 'run' : word,
    phonetic: s.phonetic,
    pos: s.pos,
    zh: s.zh,
    en: s.en,
    examples: [
      { en: `Smartphones have become ${word} in modern life.`, zh: `智能手机在现代生活中已经${word}。` },
      { en: `The ${word} was discussed in class today.`, zh: `今天课上讨论了 ${word}。` },
    ],
    chunks: [
      { text: `become ${key}`, zh: `变得${s.zh.replace(/^\w+\.\s*/, '').split('；')[0]}`, en: `to start being ${key}`, example_en: `Phones have become ${key} on campus.`, example_zh: `手机在校园里已经变得很普遍。` },
      { text: `${key} in sth`, zh: `在……中${key}`, en: `${key} in a place`, example_en: `It is ${key} in modern life.`, example_zh: '它在现代生活中很常见。' },
    ],
    context_chunk: context && ROLE_RE.test(context) ? { text: 'play a role in', zh: '在……中起作用', en: 'to be part of something and affect it' } : { text: '', zh: '', en: '' },
    synonyms: ['omnipresent', 'pervasive'],
    memory_tip: 'ubi(到处) + -ous(形容词后缀) → 无处不在的',
    subject: s.subject,
    context_meaning: context ? `在这句话里表示“${s.zh.split('；')[0]}”` : '',
    context_zh: context ? '（原句翻译）' : '',
  };
}

function chunkFor(text, context) {
  const t = ROLE_RE.test(text) ? 'play a role in' : text.trim();
  return {
    text: t,
    pattern: t === 'play a role in' ? 'play a/an (adj.) role in sth' : '',
    zh: t === 'play a role in' ? '在……中起作用' : `${t} 的意思`,
    en: t === 'play a role in' ? 'to be part of something and affect it' : `the meaning of ${t}`,
    usage: '中性，口语和写作都常用',
    examples: [
      { en: `Luck can ${t} more than we think.`, zh: '运气的作用可能比我们想的大。' },
      { en: `Teachers often ${t} a student's choices.`, zh: '老师常常影响学生的选择。' },
      { en: `Diet will ${t} how you feel.`, zh: '饮食会影响你的感受。' },
    ],
    scene: { situation: 'Your friend asks why you chose your major. You want to say luck mattered a lot.', answer: t === 'play a role in' ? 'Luck played a big role in my choice of major.' : `Honestly, I would ${t} that.` },
    subject: '学术通用',
    context_meaning: context ? '在原句里表示起到重要作用' : '',
    context_zh: context ? '（原句翻译）' : '',
  };
}

function coachFor(text) {
  const sentence = (/我的句子：(.+)/.exec(text) || [])[1] || '';
  const fixed = /luck/i.test(sentence) ? 'Luck played a big role in my choice of major.' : sentence.trim();
  return { reply: 'Oh nice, that sounds like a lucky break!', natural: fixed, ok: fixed === sentence.trim(), note: fixed === sentence.trim() ? '' : '“起作用”要说 play a role in，介词用 in' };
}

function storyFor(text) {
  const items = [...text.matchAll(/^(\d+)\. ([^（\n]+)/gm)].map((m) => ({ n: Number(m[1]), t: m[2].trim() }));
  const body = items.map((x) => `On day ${x.n}, Mia tried to [[${x.n}|${x.t}]] without thinking too hard.`).join(' ');
  return { title: 'The Lucky Lab', title_zh: '幸运的实验室', story: `Mia was new on campus.\n\n${body}\n\nIn the end, she laughed about it.` };
}

function extractFor(text) {
  if (/role in/i.test(text)) return { chunks: [{ text: 'plays a surprisingly large role in', base: 'play a role in', zh: '在……中起作用', en: 'to be important in something' }] };
  return { chunks: [] };
}

function start(port = 0, { delayMs = 300, failWords = [] } = {}) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.headers.authorization !== 'Bearer test-key') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Incorrect API key provided', code: 'invalid_api_key' } }));
        return;
      }
      if (req.method === 'GET' && req.url.endsWith('/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'gpt-6-luna' }, { id: 'gpt-6.1-sol' }, { id: 'text-embedding-3-small' }] }));
        return;
      }
      if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
        res.writeHead(404);
        res.end();
        return;
      }
      const j = JSON.parse(body || '{}');
      calls.push(j);
      const user = (j.messages || []).find((m) => m.role === 'user');
      const text = (user && user.content) || '';
      const word = (/生词：(.+)/.exec(text) || [])[1];
      const ctx = (/原文语境：(.+)/.exec(text) || [])[1];
      setTimeout(() => {
        if (j.stream) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          const out = /选中：/.test(text) ? '释义：adj. 无所不在的，到处都有的\n译文：智能手机在现代社会已经无处不在。' : '这是一段测试译文。';
          const parts = out.match(/.{1,6}/gs);
          let i = 0;
          const tick = () => {
            if (i >= parts.length) {
              res.write('data: [DONE]\n\n');
              res.end();
              return;
            }
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: parts[i++] } }] })}\n\n`);
            setTimeout(tick, 30);
          };
          tick();
          return;
        }
        if (word && failWords.includes(word.trim())) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'server error' } }));
          return;
        }
        const chunk = (/^语块：(.+)/m.exec(text) || [])[1];
        const ctxChunk = (/^原句：(.+)/m.exec(text) || [])[1];
        let content;
        if (/语块列表：/.test(text)) content = JSON.stringify(storyFor(text));
        else if (/我的句子：/.test(text)) content = JSON.stringify(coachFor(text));
        else if (chunk) content = JSON.stringify(chunkFor(chunk, ctxChunk && ctxChunk !== '（无）' ? ctxChunk : ''));
        else if (/^句子：/.test(text)) content = JSON.stringify(extractFor(text));
        else content = word ? JSON.stringify(entryFor(word.trim(), ctx && ctx !== '（无）' ? ctx : '')) : '成功';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
      }, delayMs);
    });
  });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => resolve({ server, port: server.address().port, calls }));
  });
}

module.exports = { start, entryFor, chunkFor };

if (require.main === module) {
  start(Number(process.argv[2]) || 18080).then(({ port }) => console.log(`mock openai on http://127.0.0.1:${port}/v1`));
}
