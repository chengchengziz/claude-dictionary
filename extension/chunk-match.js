// 自动生成：复制自 src/shared/chunk-match.js（npm run sync:shared），不要直接改这个文件
/**
 * 在句子里找出单词 / 语块（共用模块：桌面主进程、界面、浏览器扩展、手机版都用这一份）。
 *
 * 语块按“像母语者那样认”来匹配，而不是死板的字符串比较：
 *   - 动词、名词的变形都算：play a role in ≈ played a role in / plays a role in
 *   - 中间可以插进修饰词：play a role in ≈ play a key role in / play an important role in
 *   - a / an / the / 物主代词可以互换，也可以省略：make a decision ≈ make decisions
 *   - sb / sth / doing 是占位：take sth into account ≈ take the cost into account / take into account
 *   - one's / oneself 匹配 my / his / their…… 和 myself / themselves……
 * 不跨句子（中间有 . ! ? ; : 就断开）。
 *
 * 改了这个文件后运行 `npm run sync:shared`，会复制到 extension/ 并内嵌进 mobile/index.html。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CDChunk = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 常见不规则动词 / 名词（原形 → 变形）
  var IRREGULAR = {
    be: 'am is are was were been being', have: 'has had having', do: 'does did done doing', go: 'goes went gone going',
    say: 'says said', make: 'makes made making', take: 'takes took taken taking', get: 'gets got gotten getting',
    give: 'gives gave given giving', come: 'comes came coming', see: 'sees saw seen seeing', know: 'knows knew known',
    think: 'thinks thought', find: 'finds found', tell: 'tells told', become: 'becomes became becoming', leave: 'leaves left leaving',
    feel: 'feels felt', bring: 'brings brought', begin: 'begins began begun beginning', keep: 'keeps kept', hold: 'holds held',
    write: 'writes wrote written writing', stand: 'stands stood', hear: 'hears heard', let: 'lets letting', mean: 'means meant',
    set: 'sets setting', meet: 'meets met', run: 'runs ran running', pay: 'pays paid', sit: 'sits sat sitting', speak: 'speaks spoke spoken',
    lie: 'lies lay lain lying', lead: 'leads led', read: 'reads', grow: 'grows grew grown', lose: 'loses lost losing', fall: 'falls fell fallen',
    send: 'sends sent', build: 'builds built', understand: 'understands understood', draw: 'draws drew drawn', break: 'breaks broke broken',
    spend: 'spends spent', cut: 'cuts cutting', rise: 'rises rose risen rising', drive: 'drives drove driven driving', buy: 'buys bought',
    wear: 'wears wore worn', choose: 'chooses chose chosen choosing', seek: 'seeks sought', throw: 'throws threw thrown', catch: 'catches caught',
    deal: 'deals dealt', win: 'wins won winning', teach: 'teaches taught', put: 'puts putting', fight: 'fights fought', sell: 'sells sold',
    show: 'shows showed shown', forget: 'forgets forgot forgotten forgetting', bear: 'bears bore borne born', strike: 'strikes struck striking',
    hang: 'hangs hung', shake: 'shakes shook shaken shaking', stick: 'sticks stuck', eat: 'eats ate eaten', blow: 'blows blew blown',
    hide: 'hides hid hidden hiding', light: 'lights lit lighted', feed: 'feeds fed', lay: 'lays laid', shed: 'sheds shedding',
    fly: 'flies flew flown', forgive: 'forgives forgave forgiven forgiving', freeze: 'freezes froze frozen freezing', ride: 'rides rode ridden riding',
    ring: 'rings rang rung', sing: 'sings sang sung', sink: 'sinks sank sunk', swim: 'swims swam swum swimming', tear: 'tears tore torn',
    wake: 'wakes woke woken waking', bend: 'bends bent', bind: 'binds bound', bite: 'bites bit bitten biting', dig: 'digs dug digging',
    lend: 'lends lent', quit: 'quits quitting', shoot: 'shoots shot', shut: 'shuts shutting', slide: 'slides slid sliding', spread: 'spreads',
    spin: 'spins spun spinning', split: 'splits splitting', swing: 'swings swung', undergo: 'undergoes underwent undergone',
    undertake: 'undertakes undertook undertaken undertaking', withdraw: 'withdraws withdrew withdrawn', overcome: 'overcomes overcame overcoming',
    arise: 'arises arose arisen arising', foresee: 'foresees foresaw foreseen', mislead: 'misleads misled', upset: 'upsets upsetting',
    child: 'children', man: 'men', woman: 'women', person: 'people persons', mouse: 'mice', foot: 'feet', tooth: 'teeth',
    datum: 'data', medium: 'media mediums', criterion: 'criteria', phenomenon: 'phenomena', analysis: 'analyses', hypothesis: 'hypotheses',
    basis: 'bases', crisis: 'crises', thesis: 'theses', life: 'lives', half: 'halves', leaf: 'leaves', knife: 'knives', self: 'selves',
    good: 'better best', bad: 'worse worst', far: 'further furthest farther farthest', little: 'less least', much: 'more most', many: 'more most',
  };

  var ARTICLES = toSet('a an the this that these those my your his her its our their some any no every each another');
  var POSSESSIVE = toSet("my your his her its our their one's someone's somebody's sb's");
  var REFLEXIVE = toSet('myself yourself himself herself itself ourselves yourselves themselves oneself');
  var GAP_WORDS = toSet("sb sth someone somebody something sb's sth's doing");
  var MAX_INSERT = 2; // 两个词之间最多插几个词
  var MAX_INSERT_TOTAL = 3; // 整个语块最多插几个词
  var MAX_GAP = 4; // sb / sth 最多代表几个词

  function toSet(s) {
    var o = Object.create(null);
    s.split(' ').forEach(function (w) { if (w) o[w] = true; });
    return o;
  }

  function lower(s) {
    return String(s || '').toLowerCase().replace(/[’‘]/g, "'");
  }

  /** 一个英文单词可能的变形（多生成一些不存在的词没关系，反正不会出现在文章里） */
  function formsOf(word) {
    var w = lower(word).trim();
    var out = Object.create(null);
    var add = function (s) { if (s) out[s] = true; };
    add(w);
    if (!/^[a-z][a-z'-]*$/.test(w)) return out;
    if (IRREGULAR[w]) IRREGULAR[w].split(' ').forEach(add);
    add(w + 's');
    add(w + "'s");
    if (/(s|x|z|ch|sh|o)$/.test(w)) add(w + 'es');
    if (/[^aeiou]y$/.test(w)) {
      var b = w.slice(0, -1);
      add(b + 'ies'); add(b + 'ied'); add(b + 'ier'); add(b + 'iest'); add(b + 'ily');
    }
    if (/ie$/.test(w)) add(w.slice(0, -2) + 'ying');
    if (/e$/.test(w)) {
      add(w + 'd'); add(w + 'r'); add(w + 'st'); add(w.slice(0, -1) + 'ing');
    } else {
      add(w + 'ed'); add(w + 'ing'); add(w + 'er'); add(w + 'est');
    }
    // 辅音-元音-辅音结尾：stop → stopped, admit → admitted
    if (/(^|[^aeiou])[aeiou][bdgklmnprtvz]$/.test(w)) {
      var d = w + w.slice(-1);
      add(d + 'ed'); add(d + 'ing'); add(d + 'er'); add(d + 'est');
    }
    add(w + 'ly');
    if (/le$/.test(w)) add(w.slice(0, -1) + 'y');
    if (/ic$/.test(w)) add(w + 'ally');
    if (/sis$/.test(w)) add(w.slice(0, -2) + 'es');
    if (/(um|on)$/.test(w)) add(w.slice(0, -2) + 'a');
    if (/fe?$/.test(w)) add(w.replace(/fe?$/, 'ves'));
    if (/i[sz]e$/.test(w)) {
      var other = w.slice(0, -2) + (w.slice(-2, -1) === 's' ? 'z' : 's') + 'e';
      add(other); add(other + 's'); add(other + 'd'); add(other.slice(0, -1) + 'ing');
    }
    return out;
  }

  var TOKEN_RE = /[A-Za-z0-9]+(?:['’][A-Za-z]+)*(?:-[A-Za-z0-9]+)*/g;

  /** 拆词：[{w: 小写词, s: 起始位置, e: 结束位置}] */
  function tokenize(text) {
    var out = [];
    var s = String(text || '');
    var m;
    TOKEN_RE.lastIndex = 0;
    while ((m = TOKEN_RE.exec(s))) out.push({ w: lower(m[0]), s: m.index, e: m.index + m[0].length });
    return out;
  }

  /** 规范化的语块文字（做 key 用）：小写、去括号里的可选部分、合并空格、去首尾标点 */
  function normalize(text) {
    return lower(text)
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\s*(\.\.\.|…)\s*/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[^a-z0-9]+|[^a-z0-9']+$/g, '');
  }

  function isMultiWord(text) {
    return normalize(text).split(' ').filter(Boolean).length > 1;
  }

  /** 把语块编译成匹配用的元素序列；不是英文语块时返回 null */
  function compile(text) {
    var norm = normalize(text);
    if (!norm) return null;
    var parts = norm.split(' ').filter(Boolean);
    var elems = [];
    parts.forEach(function (p) {
      var alts = p.split('/').map(function (a) { return a.replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, ''); }).filter(Boolean);
      if (!alts.length) return;
      if (alts.every(function (a) { return GAP_WORDS[a]; })) elems.push({ t: 'gap' });
      else if (alts.every(function (a) { return ARTICLES[a]; })) elems.push({ t: 'art' });
      else if (alts.length === 1 && (alts[0] === "one's" || alts[0] === "someone's" || alts[0] === "sb's")) elems.push({ t: 'poss' });
      else if (alts.length === 1 && alts[0] === 'oneself') elems.push({ t: 'refl' });
      else {
        var forms = Object.create(null);
        alts.forEach(function (a) {
          if (GAP_WORDS[a]) return;
          var f = formsOf(a);
          for (var k in f) forms[k] = true;
        });
        elems.push({ t: 'w', forms: forms });
      }
    });
    // 去掉首尾的占位；开头的冠词单独记下（匹配到后把前面的冠词也算进来）
    var leadArt = false;
    while (elems.length && (elems[0].t === 'gap' || elems[0].t === 'art')) {
      if (elems[0].t === 'art') leadArt = true;
      elems.shift();
    }
    while (elems.length && (elems[elems.length - 1].t === 'gap' || elems[elems.length - 1].t === 'art')) elems.pop();
    if (!elems.length || elems[0].t !== 'w') return null;
    return { text: norm, elems: elems, leadArt: leadArt, words: elems.filter(function (e) { return e.t === 'w'; }).length };
  }

  function elemMatches(el, w) {
    if (el.t === 'w') return !!el.forms[w];
    if (el.t === 'poss') return !!POSSESSIVE[w] || /'s$/.test(w);
    if (el.t === 'refl') return !!REFLEXIVE[w];
    if (el.t === 'art') return !!ARTICLES[w];
    return false;
  }

  /** 两个词之间有没有句子分隔（不能跨过去） */
  function blocked(text, tokens, a, b) {
    if (a < 0) return false;
    var between = text.slice(tokens[a].e, tokens[b].s);
    return /[.!?;:\n\r]|\s[-–—]\s/.test(between);
  }

  /**
   * 从第 i 个词开始匹配（第一个元素必须正好是第 i 个词）；成功返回结束的词序号（不含），失败 -1。
   * rec(ei, ti, inserted)：第 ei 个元素从第 ti 个词开始找；ti-1 是上一个用掉的词。
   */
  function matchAt(text, tokens, i, c) {
    if (!elemMatches(c.elems[0], tokens[i].w)) return -1;
    function rec(ei, ti, inserted) {
      if (ei === c.elems.length) return ti;
      var el = c.elems[ei];
      var r;
      var k;
      if (el.t === 'gap') {
        // 占位代表 0–4 个词
        for (k = 0; k <= MAX_GAP && ti + k <= tokens.length; k++) {
          if (k > 0 && blocked(text, tokens, ti + k - 2, ti + k - 1)) break;
          r = rec(ei + 1, ti + k, inserted);
          if (r >= 0) return r;
        }
        return -1;
      }
      if (el.t === 'art') {
        // 冠词可有可无
        if (ti < tokens.length && ARTICLES[tokens[ti].w] && !blocked(text, tokens, ti - 1, ti)) {
          r = rec(ei + 1, ti + 1, inserted);
          if (r >= 0) return r;
        }
        return rec(ei + 1, ti, inserted);
      }
      // 普通词：前面可以插进几个修饰词
      for (k = 0; k <= MAX_INSERT && inserted + k <= MAX_INSERT_TOTAL; k++) {
        var j = ti + k;
        if (j >= tokens.length || blocked(text, tokens, j - 1, j)) break;
        if (elemMatches(el, tokens[j].w)) {
          r = rec(ei + 1, j + 1, inserted + k);
          if (r >= 0) return r;
        }
      }
      return -1;
    }
    return rec(1, i + 1, 0);
  }

  function spanOf(text, tokens, i, end, c) {
    var start = tokens[i].s;
    if (c.leadArt && i > 0 && ARTICLES[tokens[i - 1].w] && !blocked(text, tokens, i - 1, i)) start = tokens[i - 1].s;
    return { start: start, end: tokens[end - 1].e };
  }

  /** 句子里所有出现这个语块的位置 [{start, end}]（字符位置） */
  function findChunk(text, chunk, tokens) {
    var c = typeof chunk === 'string' ? compile(chunk) : chunk;
    if (!c) return [];
    var toks = tokens || tokenize(text);
    var out = [];
    for (var i = 0; i < toks.length; i++) {
      var end = matchAt(text, toks, i, c);
      if (end > 0) {
        out.push(spanOf(text, toks, i, end, c));
        i = end - 1;
      }
    }
    return out;
  }

  /** 句子里所有出现这个单词（含变形）的位置 */
  function findWord(text, word, tokens) {
    var forms = formsOf(word);
    var toks = tokens || tokenize(text);
    var out = [];
    for (var i = 0; i < toks.length; i++) if (forms[toks[i].w]) out.push({ start: toks[i].s, end: toks[i].e });
    return out;
  }

  /** 单词或语块都行：多词的按语块匹配 */
  function find(text, item) {
    var t = String(item || '');
    return isMultiWord(t) ? findChunk(text, t) : findWord(text, t);
  }

  /**
   * 网页标注用：一次编译很多个词和语块，然后在一大段文字里一起找。
   * items: [{id, t: 文字, k: 'w' | 'c'}]；返回 { scan(text) → [{start, end, item}] }
   */
  function index(items) {
    var wordMap = Object.create(null);
    var chunkMap = Object.create(null);
    (items || []).forEach(function (item) {
      if (!item || !item.t) return;
      if (isMultiWord(item.t)) {
        var c = compile(item.t);
        if (!c) return;
        c.item = item;
        for (var f in c.elems[0].forms) (chunkMap[f] || (chunkMap[f] = [])).push(c);
      } else {
        var forms = formsOf(item.t);
        for (var g in forms) if (!wordMap[g]) wordMap[g] = item;
      }
    });
    for (var k in chunkMap) chunkMap[k].sort(function (a, b) { return b.words - a.words; });
    return {
      scan: function (text, opts) {
        var toks = tokenize(text);
        var out = [];
        var covered = -1; // 已经被语块覆盖到的位置（语块里的单词不再单独标）
        for (var i = 0; i < toks.length; i++) {
          var cands = chunkMap[toks[i].w];
          var hit = null;
          if (cands) {
            for (var n = 0; n < cands.length && !hit; n++) {
              var end = matchAt(text, toks, i, cands[n]);
              if (end > 0) hit = { span: spanOf(text, toks, i, end, cands[n]), item: cands[n].item, end: end };
            }
          }
          if (hit) {
            out.push({ start: hit.span.start, end: hit.span.end, item: hit.item });
            covered = hit.span.end;
            i = hit.end - 1;
            continue;
          }
          if (toks[i].s < covered || (opts && opts.chunksOnly)) continue;
          var wi = wordMap[toks[i].w];
          if (wi) out.push({ start: toks[i].s, end: toks[i].e, item: wi });
        }
        return out;
      },
    };
  }

  /** 把 [{start, end}] 切成 [{text, hit}]，界面高亮用 */
  function split(text, spans) {
    var s = String(text || '');
    var list = (spans || []).slice().sort(function (a, b) { return a.start - b.start; });
    var out = [];
    var pos = 0;
    list.forEach(function (sp) {
      if (sp.start < pos) return;
      if (sp.start > pos) out.push({ text: s.slice(pos, sp.start), hit: false });
      out.push({ text: s.slice(sp.start, sp.end), hit: true, item: sp.item });
      pos = sp.end;
    });
    if (pos < s.length) out.push({ text: s.slice(pos), hit: false });
    return out;
  }

  return {
    formsOf: formsOf,
    tokenize: tokenize,
    normalize: normalize,
    isMultiWord: isMultiWord,
    compile: compile,
    findChunk: findChunk,
    findWord: findWord,
    find: find,
    index: index,
    split: split,
  };
});
