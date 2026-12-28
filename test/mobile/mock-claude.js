// 本地测试用：模拟 claude.ai 给页面提供的 window.claude（db 用内存实现，sample 返回固定词条）
(function () {
  var store = new Map();
  var listeners = new Set();
  var clone = function (v) { return v == null ? v : JSON.parse(JSON.stringify(v)); };
  var segs = function (p) { return p.split('/').length; };
  var later = function (fn) { setTimeout(fn, 5); };

  function docSnap(path) {
    var data = store.get(path);
    return { id: path.split('/').pop(), exists: data !== undefined, data: function () { return clone(data); }, metadata: { fromCache: false, hasPendingWrites: false } };
  }
  function querySnap(col) {
    var docs = [];
    store.forEach(function (_v, k) {
      if (k.slice(0, k.lastIndexOf('/')) === col) docs.push(docSnap(k));
    });
    docs.sort(function (a, b) { return a.id < b.id ? -1 : 1; });
    return { docs: docs, size: docs.length, empty: !docs.length, docChanges: function () { return []; }, metadata: { fromCache: false, hasPendingWrites: false } };
  }
  function notify() {
    later(function () {
      listeners.forEach(function (l) { l.fire(); });
    });
  }
  function docRef(path) {
    if (segs(path) % 2) throw new TypeError('document path needs an even number of segments: ' + path);
    return {
      id: path.split('/').pop(),
      path: path,
      get: function () { return Promise.resolve(docSnap(path)); },
      set: function (data) { window.__mockWrites = (window.__mockWrites || 0) + 1; store.set(path, clone(data)); notify(); return Promise.resolve(); },
      update: function (data) {
        if (!store.has(path)) return Promise.reject({ code: 'invalid_argument', message: 'missing' });
        store.set(path, Object.assign({}, store.get(path), clone(data)));
        notify();
        return Promise.resolve();
      },
      delete: function () { store.delete(path); notify(); return Promise.resolve(); },
      onSnapshot: function (next) {
        var l = { fire: function () { next(docSnap(path)); } };
        listeners.add(l);
        later(l.fire);
        return function () { listeners.delete(l); };
      },
      collection: function (sub) { return colRef(path + '/' + sub); },
    };
  }
  function colRef(path) {
    if (!(segs(path) % 2)) throw new TypeError('collection path needs an odd number of segments: ' + path);
    var q = {
      path: path,
      doc: function (id) { return docRef(path + '/' + (id || Math.random().toString(36).slice(2))); },
      add: function (data) { var r = q.doc(); return r.set(data).then(function () { return r; }); },
      where: function () { return q; },
      orderBy: function () { return q; },
      limit: function () { return q; },
      get: function () { return Promise.resolve(querySnap(path)); },
      onSnapshot: function (next) {
        var l = { fire: function () { next(querySnap(path)); } };
        listeners.add(l);
        later(l.fire);
        return function () { listeners.delete(l); };
      },
    };
    return q;
  }

  var db = Object.freeze({ doc: docRef, collection: colRef });

  function sample(input) {
    return sample.json(input).then(function (v) { return { text: JSON.stringify(v), truncated: false, modelTierApplied: 'quick' }; });
  }
  function wordEntry(word, ctx) {
    var hasCtx = ctx && ctx !== '（无）';
    return {
      word: word,
      phonetic: '/ˈtest/',
      pos: 'n.',
      zh: 'n. ' + word + ' 的中文释义（手机）',
      en: 'n. the meaning of ' + word,
      examples: [{ en: 'This is an example with ' + word + '.', zh: '这是一个例句。' }, { en: 'Another ' + word + ' sentence.', zh: '另一个例句。' }],
      chunks: [{ text: word + ' theory', zh: word + ' 理论', en: 'a theory about ' + word, example_en: 'The ' + word + ' theory changed science.', example_zh: '这个理论改变了科学。' }],
      context_chunk: hasCtx && /role in/i.test(ctx) ? { text: 'play a role in', zh: '在……中起作用', en: 'to be part of something and affect it' } : { text: '', zh: '', en: '' },
      synonyms: ['example'],
      memory_tip: '',
      subject: '学术通用',
      context_meaning: hasCtx ? '在句子里的意思' : '',
      context_zh: '',
    };
  }
  function chunkCard(text) {
    var t = /role in/i.test(text) ? 'play a role in' : text;
    return {
      text: t,
      pattern: t === 'play a role in' ? 'play a/an (adj.) role in sth' : '',
      zh: t + ' 的意思（手机）',
      en: 'the meaning of ' + t,
      usage: '口语和写作都常用',
      examples: [{ en: 'You should ' + t + ' every time.', zh: '例句一' }, { en: 'They will ' + t + ' later.', zh: '例句二' }, { en: 'We often ' + t + ' at work.', zh: '例句三' }],
      scene: { situation: 'Your friend asks about your plan. You want to say it matters.', answer: 'I will ' + t + ' tomorrow.' },
      subject: '学术通用',
      context_meaning: '',
      context_zh: '',
    };
  }
  function storyOf(input) {
    var items = [];
    String(input).replace(/^(\d+)\. ([^（\n]+)/gm, function (_m, n, t) { items.push({ n: Number(n), t: t.trim() }); return ''; });
    return {
      title: 'A Day on Campus',
      title_zh: '校园的一天',
      story: 'Lin woke up late.\n\n' + items.map(function (x) { return 'At noon, Lin had to [[' + x.n + '|' + x.t + ']] quickly.'; }).join(' ') + '\n\nIt was a good day.',
    };
  }
  sample.json = function (input) {
    var s = String(input);
    window.__sampleCalls = (window.__sampleCalls || 0) + 1;
    var out;
    if (/语块列表：/.test(s)) out = storyOf(s);
    else if (/我的句子：/.test(s)) {
      var mine = ((/我的句子：(.+)/.exec(s) || [])[1] || '').trim();
      out = { reply: 'That sounds fun!', natural: 'Luck played a big role in my plan.', ok: false, note: '这里用 play a role in 更自然' };
      if (!mine) out.natural = '';
    } else if (/^语块：/m.test(s)) out = chunkCard(((/^语块：(.+)/m.exec(s) || [])[1] || 'some chunk').trim());
    else out = wordEntry(((/生词：(.+)/.exec(s) || [])[1] || 'word').trim(), (/原文语境：(.+)/.exec(s) || [])[1]);
    return new Promise(function (resolve) {
      setTimeout(function () { resolve(out); }, 300);
    });
  };
  sample.limits = function () { return Promise.resolve({ maxPromptBytes: 262144 }); };

  window.__mockdb = store;
  window.claude = Object.freeze({
    use: function (name) {
      return new Promise(function (resolve) {
        setTimeout(function () { resolve(name === 'db' ? db : name === 'sample' ? sample : null); }, 30);
      });
    },
  });
})();
