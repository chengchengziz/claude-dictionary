// 界面里的全局状态：生词、设置、应用信息。主进程推送变化后自动刷新订阅的组件。
import { useEffect, useReducer } from './preact.js';

const api = window.api;

export const state = {
  ready: false,
  words: new Map(),
  version: 0,
  settings: null,
  info: null,
  queue: { queued: 0, running: 0, waiting: 0 },
};

const listeners = new Set();

function emit() {
  state.version++;
  for (const fn of listeners) fn();
}

export function useStore() {
  const [, force] = useReducer((x) => x + 1, 0);
  const seen = state.version;
  useEffect(() => {
    listeners.add(force);
    // 首次渲染到订阅生效之间如果数据已经变了（比如启动时数据先到），补一次刷新
    if (state.version !== seen) force();
    return () => listeners.delete(force);
  }, []);
  return state;
}

export function allWords() {
  return [...state.words.values()];
}

export async function initStore() {
  const [list, settings, info] = await Promise.all([api.listWords(), api.getSettings(), api.info()]);
  state.words = new Map(list.map((w) => [w.id, w]));
  state.settings = settings;
  state.info = info;
  state.queue = info.queue || state.queue;
  state.ready = true;

  api.on('vocab:changed', (msg) => {
    if (msg.type === 'remove') for (const id of msg.ids) state.words.delete(id);
    else for (const e of msg.entries) state.words.set(e.id, e);
    emit();
  });
  api.on('settings:changed', (s) => {
    state.settings = s;
    emit();
  });
  api.on('queue:status', (q) => {
    state.queue = q;
    emit();
  });
  emit();
}

export async function refreshInfo() {
  state.info = await api.info();
  emit();
}

export async function saveSettings(patch) {
  const s = await api.setSettings(patch);
  state.settings = s;
  emit();
  return s;
}

// ---------------- 提示条 ----------------
const toastListeners = new Set();
let toastId = 0;
export const toasts = [];

export function toast(message, { type = 'info', action = null, duration = 3500 } = {}) {
  const t = { id: ++toastId, message, type, action };
  toasts.push(t);
  toastListeners.forEach((fn) => fn());
  setTimeout(() => dismissToast(t.id), duration);
  return t.id;
}

export function dismissToast(id) {
  const i = toasts.findIndex((t) => t.id === id);
  if (i >= 0) toasts.splice(i, 1);
  toastListeners.forEach((fn) => fn());
}

export function useToasts() {
  const [, force] = useReducer((x) => x + 1, 0);
  useEffect(() => {
    toastListeners.add(force);
    return () => toastListeners.delete(force);
  }, []);
  return toasts;
}

export function errMsg(err) {
  const m = String((err && err.message) || err || '出错了');
  // ipcRenderer.invoke 抛出的错误带前缀 "Error invoking remote method 'x': Error: ..."
  return m.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '');
}
