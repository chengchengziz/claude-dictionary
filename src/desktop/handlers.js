/**
 * 界面（主窗口、划词弹窗）能调用的后台功能：频道名 → 处理函数。
 * 和原来 Electron 版的 IPC 接口一一对应，界面那边见 src/renderer/api.js。
 */
const fs = require('fs');
const path = require('path');

function buildHandlers(ctx) {
  const { service, ai, settingsApi, info, createShortcuts, mobile, showMain, takeNav, broadcast, hidePopup } = ctx;
  const shell = () => ctx.shell();
  const streams = new Map();

  const exportFilters = { json: 'JSON 备份|*.json', csv: 'CSV 表格|*.csv', anki: 'Anki 导入文件|*.txt' };

  return {
    'app:info': () => info(),
    'app:showMain': (view, id) => {
      hidePopup();
      showMain(view || null, id || null);
    },
    'app:takeNav': () => takeNav(),
    'app:createShortcuts': () => createShortcuts(),
    'sync:openMobile': () => mobile.open(),
    'sync:newKey': () => mobile.newKey(),

    // 生词
    'vocab:list': () => service.list(),
    'vocab:add': (text, opts) => service.addTerms(text, opts || {}),
    'vocab:update': (id, patch) => service.update(id, patch || {}),
    'vocab:remove': (ids) => {
      const list = [].concat(ids).map((id) => service.get(id)).filter(Boolean);
      service.remove(ids);
      return list; // 返回被删的完整词条，用于撤销
    },
    'vocab:restore': (entries) => service.restore(entries),
    'vocab:regenerate': (ids) => service.regenerate(ids),
    'vocab:completeMissing': () => service.completeMissing(),
    'vocab:setMastered': (ids, flag) => service.setMastered(ids, flag),
    'vocab:reset': (ids) => service.resetProgress(ids),

    // 语块
    'chunk:add': (opts) => service.addChunk(opts || {}),
    'chunk:learnSuggestion': (wordId, index) => service.learnSuggestion(wordId, Number(index) || 0),
    'chunk:of': (wordId) => service.chunksOf(wordId),
    'chunk:extract': (text) => ai.extractChunks(String(text || '').slice(0, 1500)),
    'chunk:coach': (id, sentence) => service.coach(id, sentence),
    'chunk:saveSentence': (id, text) => service.saveOwnSentence(id, text),
    'story:candidates': (n) => service.storyCandidates(n || 8),
    'story:make': (opts) => service.makeStory(opts || {}),
    'story:list': () => service.listStories(),
    'story:finish': (id) => service.finishStory(id),
    'story:remove': (id) => service.removeStory(id),

    'dict:lookup': (term) => service.lookup(term),

    // 复习
    'review:queue': (scope) => service.reviewQueue(scope || null),
    'review:practice': (scope, n) => service.practiceSet(scope || null, n || 20),
    'review:preview': (id) => service.preview(id),
    'review:answer': (id, rating, mode) => service.review(id, rating, mode),
    'review:distractors': (id, n) => service.distractors(id, n || 3),

    'stats:get': () => service.stats(),

    // AI：流式输出通过 ai:delta 事件推送，返回完整文本
    'ai:stream': async (req) => {
      const { reqId, kind, word, context, text } = req || {};
      const ac = new AbortController();
      streams.set(reqId, ac);
      const onDelta = (delta) => broadcast('ai:delta', { reqId, delta });
      try {
        if (kind === 'explain') return await ai.explain(String(word || ''), String(context || '').slice(0, 1500), { onDelta, signal: ac.signal });
        if (kind === 'translate') return await ai.translate(String(text || '').slice(0, 3000), { onDelta, signal: ac.signal });
        throw new Error(`未知请求：${kind}`);
      } finally {
        streams.delete(reqId);
      }
    },
    'ai:cancel': (reqId) => {
      const ac = streams.get(reqId);
      if (ac) ac.abort();
    },
    'ai:test': () => ai.test(),
    'ai:models': () => ai.listModels(),

    // 设置
    'settings:get': () => settingsApi.get(),
    'settings:set': (patch) => settingsApi.set(patch || {}),

    // 数据
    'data:export': async (format) => {
      const { filename, content } = service.exportData(format);
      const file = await shell().saveDialog({
        title: '导出生词本',
        filename,
        dir: path.join(process.env.USERPROFILE || '', 'Documents'),
        filter: exportFilters[format] || '所有文件|*.*',
      });
      if (!file) return null;
      fs.writeFileSync(file, content, 'utf8');
      return file;
    },
    'data:import': async () => {
      const file = await shell().openDialog({ title: '导入生词', filter: '生词本备份 / 单词列表|*.json;*.csv;*.txt' });
      if (!file) return null;
      return service.importData(fs.readFileSync(file, 'utf8'), path.basename(file));
    },
    'data:openFolder': () => shell().open(info().dataDir),
    'ext:openFolder': () => shell().open(info().extensionDir),
    'shell:open': (url) => {
      if (/^https?:\/\//i.test(String(url))) shell().open(String(url));
    },

    // 划词弹窗（窗口的显示、大小由弹窗页面直接告诉外壳，这里只处理需要后台参与的）
    'popup:close': () => hidePopup(),
  };
}

module.exports = { buildHandlers };
