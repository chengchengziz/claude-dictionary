// 界面和后台的通信（代替原来 Electron 的预加载脚本）：
//   调用后台   → POST /ui/api/<频道>（带页面里的令牌）
//   后台推送   ← /ui/events（SSE）
//   窗口操作   → 窗口外壳（WebView2 的 window.chrome.webview.postMessage）
// 提供和以前一样的 window.api，界面其余代码不用改。
(() => {
  const token = (document.querySelector('meta[name="cd-token"]') || {}).content || '';
  const webview = window.chrome && window.chrome.webview;
  const host = (msg) => webview && webview.postMessage(msg);
  const isPopup = /popup\.html$/.test(location.pathname);
  const listeners = {};
  const emit = (channel, payload) => (listeners[channel] || []).slice().forEach((fn) => fn(payload));

  async function invoke(channel, ...args) {
    const res = await fetch(`/ui/api/${encodeURIComponent(channel)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CD-UI': token },
      body: JSON.stringify(args),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || `请求失败（${res.status}）`);
    return j.result;
  }
  const call = (channel) => (...args) => invoke(channel, ...args);

  // ---- 后台推送 ----
  let anchor = { x: 0, y: 0, t0: 0 };
  function connect() {
    const es = new EventSource(`/ui/events?t=${encodeURIComponent(token)}`);
    es.onmessage = (m) => {
      let msg;
      try { msg = JSON.parse(m.data); } catch { return; }
      const { channel, payload } = msg;
      if (channel === 'popup:show') {
        if (!isPopup) return;
        anchor = payload.anchor || anchor;
      }
      if (channel === 'nav' && isPopup) return;
      emit(channel, payload);
    };
    es.onerror = () => {
      // 后台重启或暂时连不上：EventSource 会自己重连；连接彻底关掉时手动重连
      if (es.readyState === EventSource.CLOSED) setTimeout(connect, 1000);
    };
  }
  connect();

  // 主窗口刚打开时，补上打开它的那次跳转（比如托盘里点了“开始复习”）
  if (!isPopup) {
    invoke('app:takeNav').then((nav) => { if (nav) emit('nav', nav); }).catch(() => {});
  }

  // ---- 窗口外壳发来的消息（弹窗被收起、被拖动后固定） ----
  if (webview) {
    webview.addEventListener('message', (e) => {
      const d = e.data || {};
      if (d.type === 'hidden') emit('popup:hidden');
      else if (d.type === 'pinned') emit('popup:pinned', Boolean(d.on));
    });
  }

  const EVENTS = new Set(['vocab:changed', 'nav', 'popup:show', 'popup:hidden', 'popup:pinned', 'ai:delta', 'settings:changed', 'queue:status']);

  window.api = {
    info: call('app:info'),
    showMain: call('app:showMain'),
    createShortcuts: call('app:createShortcuts'),
    openMobile: call('sync:openMobile'),
    newSyncKey: call('sync:newKey'),

    listWords: call('vocab:list'),
    addWords: call('vocab:add'),
    updateWord: call('vocab:update'),
    removeWords: call('vocab:remove'),
    restoreWords: call('vocab:restore'),
    regenerate: call('vocab:regenerate'),
    completeMissing: call('vocab:completeMissing'),
    setMastered: call('vocab:setMastered'),
    resetProgress: call('vocab:reset'),

    addChunk: call('chunk:add'),
    learnSuggestion: call('chunk:learnSuggestion'),
    chunksOf: call('chunk:of'),
    extractChunks: call('chunk:extract'),
    coach: call('chunk:coach'),
    saveSentence: call('chunk:saveSentence'),
    storyCandidates: call('story:candidates'),
    makeStory: call('story:make'),
    listStories: call('story:list'),
    finishStory: call('story:finish'),
    removeStory: call('story:remove'),

    lookup: call('dict:lookup'),

    reviewQueue: call('review:queue'),
    practiceSet: call('review:practice'),
    previewIntervals: call('review:preview'),
    answer: call('review:answer'),
    distractors: call('review:distractors'),

    stats: call('stats:get'),

    aiStream: call('ai:stream'),
    aiCancel: call('ai:cancel'),
    aiTest: call('ai:test'),
    aiModels: call('ai:models'),

    getSettings: call('settings:get'),
    setSettings: call('settings:set'),

    exportData: call('data:export'),
    importData: call('data:import'),
    openDataFolder: call('data:openFolder'),
    openExtensionFolder: call('ext:openFolder'),
    openExternal: call('shell:open'),

    // 划词弹窗：内容渲染好后告诉外壳高度，外壳把它放到鼠标旁边显示
    popupReady: async (h) => host({ type: 'ready', h, x: anchor.x, y: anchor.y, t0: anchor.t0 }),
    popupResize: async (h) => host({ type: 'resize', h }),
    popupClose: async () => host({ type: 'close' }),
    popupPin: async (flag) => host({ type: 'pin', on: Boolean(flag) }),
    popupOpenMain: async (view, id) => invoke('app:showMain', view || 'words', id || null),

    on(channel, cb) {
      if (!EVENTS.has(channel)) throw new Error(`unknown event ${channel}`);
      (listeners[channel] = listeners[channel] || []).push(cb);
      return () => {
        listeners[channel] = (listeners[channel] || []).filter((f) => f !== cb);
      };
    },
  };
})();
