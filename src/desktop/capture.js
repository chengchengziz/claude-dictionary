/**
 * 全局划词：
 *   1. 连按两次 Ctrl+C —— 读取剪贴板里刚复制的文字
 *   2. 快捷键（默认 Ctrl+Alt+Q）—— 模拟一次 Ctrl+C 取到选中的文字，读完后恢复原来的剪贴板
 * 用 uiohook-napi 监听全局键盘/鼠标（只监听，不拦截），也用来在弹窗外点击时关闭弹窗。
 * 剪贴板的读写交给窗口外壳（shell.ps1，.NET 的 Clipboard）。
 * 坐标都是屏幕的实际像素（和外壳一致，高分屏上也对得上）。
 */
const { EventEmitter } = require('events');
const { sleep } = require('../main/util');

let uIOhook = null;
let K = {};
try {
  ({ uIOhook, UiohookKey: K } = require('uiohook-napi'));
} catch (err) {
  console.error('uiohook-napi 加载失败，划词不可用：', err.message);
}

const DOUBLE_COPY_MS = 500;

// 设置里快捷键的写法（Ctrl+Alt+Q、Ctrl+Shift+F12……）→ uiohook 的按键码
const KEY_NAMES = { '`': 'Backquote', '-': 'Minus', '=': 'Equal', '[': 'BracketLeft', ']': 'BracketRight', ';': 'Semicolon', "'": 'Quote', ',': 'Comma', '.': 'Period', '/': 'Slash', '\\': 'Backslash' };

function parseHotkey(accel) {
  const parts = String(accel || '').split('+').map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return null;
  const hk = { ctrl: false, alt: false, shift: false, meta: false, key: null };
  for (const p of parts) {
    const l = p.toLowerCase();
    if (['ctrl', 'control', 'commandorcontrol', 'cmdorctrl'].includes(l)) hk.ctrl = true;
    else if (['alt', 'option'].includes(l)) hk.alt = true;
    else if (l === 'shift') hk.shift = true;
    else if (['super', 'meta', 'cmd', 'command', 'win'].includes(l)) hk.meta = true;
    else {
      const name = KEY_NAMES[p] || (p.length === 1 ? p.toUpperCase() : p);
      if (K[name] == null) return null;
      hk.key = K[name];
    }
  }
  return hk.key == null ? null : hk;
}

class CaptureWatcher extends EventEmitter {
  /**
   * @param {object} deps
   * @param {() => object} deps.getSettings
   * @param {import('./shell').ShellBridge} deps.shell
   */
  constructor({ getSettings, shell }) {
    super();
    this.getSettings = getSettings;
    this.shell = shell;
    this.mods = { ctrl: false, alt: false, shift: false, meta: false };
    this.cHeld = false;
    this.lastCopyAt = 0;
    this.hookStarted = false;
    this.hotkey = null;
    this.hotkeyDown = false;
    this.busy = false;
    this.ignoreC = 0;
    this.ignoreCUntil = 0;
    this.mouse = { x: 0, y: 0 };
  }

  start() {
    this._startHook();
    return this.applySettings();
  }

  stop() {
    if (this.hookStarted) {
      try { uIOhook.stop(); } catch { /* ignore */ }
      this.hookStarted = false;
    }
  }

  /** 设置变化后重新解析快捷键；返回 { hotkeyOk, hookOk } */
  applySettings() {
    const cap = this.getSettings().capture;
    this.hotkey = cap.enabled && cap.hotkey ? parseHotkey(cap.hotkey) : null;
    const hotkeyOk = !(cap.enabled && cap.hotkey) || Boolean(this.hotkey);
    return { hotkeyOk: hotkeyOk && this.hookStarted, hookOk: this.hookStarted };
  }

  _startHook() {
    if (!uIOhook || this.hookStarted) return;
    uIOhook.on('keydown', (e) => this._keydown(e));
    uIOhook.on('keyup', (e) => this._keyup(e));
    uIOhook.on('mousemove', (e) => { this.mouse = { x: e.x, y: e.y }; });
    uIOhook.on('mousedown', (e) => {
      this.mouse = { x: e.x, y: e.y };
      this.emit('mousedown', { x: e.x, y: e.y });
    });
    try {
      uIOhook.start();
      this.hookStarted = true;
    } catch (err) {
      console.error('全局键盘监听启动失败：', err.message);
    }
  }

  _modName(code) {
    switch (code) {
      case K.Ctrl: case K.CtrlRight: return 'ctrl';
      case K.Alt: case K.AltRight: return 'alt';
      case K.Shift: case K.ShiftRight: return 'shift';
      case K.Meta: case K.MetaRight: return 'meta';
      default: return null;
    }
  }

  _keydown(e) {
    const mod = this._modName(e.keycode);
    if (mod) {
      this.mods[mod] = true;
      return;
    }
    if (e.keycode === K.Escape) this.emit('escape');
    const cap = this.getSettings().capture;
    const ctrl = e.ctrlKey || this.mods.ctrl;
    const alt = e.altKey || this.mods.alt;
    const shift = e.shiftKey || this.mods.shift;
    const meta = e.metaKey || this.mods.meta;

    // 划词快捷键
    const hk = this.hotkey;
    if (hk && e.keycode === hk.key && ctrl === hk.ctrl && alt === hk.alt && shift === hk.shift && meta === hk.meta) {
      if (!this.hotkeyDown) {
        this.hotkeyDown = true;
        this._onHotkey();
      }
      return;
    }

    if (e.keycode !== K.C) {
      this.lastCopyAt = 0;
      return;
    }
    // 自己模拟的那一次 Ctrl+C 不算用户按键（按次数忽略，不依赖时间窗口）
    if (this.ignoreC > 0 && Date.now() < this.ignoreCUntil) {
      this.ignoreC--;
      return;
    }
    if (this.cHeld) return; // 按住不放时的自动重复
    this.cHeld = true;
    if (!cap.enabled || !cap.doubleCopy) return;
    // 事件自带的修饰键标记有时会滞后（Ctrl 已按下但 C 的事件里还是 false），结合自己记录的按键状态判断
    if (!ctrl || alt || shift || meta) return;
    const now = Date.now();
    if (now - this.lastCopyAt < DOUBLE_COPY_MS) {
      this.lastCopyAt = 0;
      const point = { ...this.mouse };
      // 等第二次复制写进剪贴板（写入过程中可能短暂读到空内容，多试几次）
      setTimeout(async () => {
        let text = '';
        for (let i = 0; i < 6 && !text.trim(); i++) {
          if (i) await sleep(60);
          try { text = await this.shell.clipText(); } catch { text = ''; }
        }
        if (text.trim()) this.emit('text', { text, trigger: 'double-copy', point, t0: now });
      }, 150);
    } else {
      this.lastCopyAt = now;
    }
  }

  _keyup(e) {
    const mod = this._modName(e.keycode);
    if (mod) this.mods[mod] = false;
    if (e.keycode === K.C) this.cHeld = false;
    if (this.hotkey && e.keycode === this.hotkey.key) this.hotkeyDown = false;
  }

  async _onHotkey() {
    if (this.busy) return;
    this.busy = true;
    const t0 = Date.now();
    const point = { ...this.mouse };
    try {
      const text = await this.copySelection();
      this.emit('text', { text: text || '', trigger: 'hotkey', point, t0 });
    } catch (err) {
      console.error('取词失败：', err);
      this.emit('text', { text: '', trigger: 'hotkey', point, t0 });
    } finally {
      this.busy = false;
    }
  }

  /** 模拟 Ctrl+C 取得当前选中的文字，之后恢复剪贴板原有内容 */
  async copySelection() {
    if (!this.hookStarted) return this.shell.clipText();

    // 等用户松开快捷键里的修饰键，否则目标程序收到的是 Ctrl+Alt+C
    const until = Date.now() + 700;
    while ((this.mods.alt || this.mods.shift || this.mods.meta || this.mods.ctrl) && Date.now() < until) await sleep(15);
    const stuck = [];
    if (this.mods.alt) stuck.push(K.Alt, K.AltRight);
    if (this.mods.shift) stuck.push(K.Shift, K.ShiftRight);
    if (this.mods.meta) stuck.push(K.Meta, K.MetaRight);
    if (this.mods.ctrl) stuck.push(K.Ctrl, K.CtrlRight);
    for (const k of stuck) {
      try { uIOhook.keyToggle(k, 'up'); } catch { /* ignore */ }
    }

    // 先存下原来的剪贴板，再写入一个特殊标记：复制成功后标记会被选中的文字替换掉，
    // 没有选中任何文字时标记不变，就知道“没选中”而不会误查剪贴板里的旧内容
    await this.shell.clipSave();
    const sentinel = `⁣cd-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try {
      await this.shell.clipSetText(sentinel);
    } catch {
      await this.shell.clipRestore().catch(() => {});
      return this.shell.clipText();
    }

    // 像真人一样按键：事件之间留点间隔（四个事件挤在同一毫秒里时，个别程序会漏掉）
    const press = async (key) => {
      uIOhook.keyToggle(K.Ctrl, 'down');
      try {
        await sleep(12);
        uIOhook.keyToggle(key, 'down');
        await sleep(25);
        uIOhook.keyToggle(key, 'up');
        await sleep(12);
      } finally {
        uIOhook.keyToggle(K.Ctrl, 'up');
      }
    };
    // 目标程序写剪贴板时会先清空再写入，中途读到空字符串不算结果，继续等
    const waitForCopy = async (ms) => {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline) {
        await sleep(30);
        let t = '';
        try { t = await this.shell.clipText(); } catch { /* 剪贴板被占用，下次再读 */ }
        if (t && t !== sentinel) return t;
      }
      return '';
    };

    await sleep(30);
    this.ignoreC = 1;
    this.ignoreCUntil = Date.now() + 1500;
    let text = '';
    try {
      await press(K.C);
      text = await waitForCopy(600);
      if (!text) {
        // 没复制到：再试一次 Ctrl+Insert（Windows 通用的复制键，在命令行窗口里不会像 Ctrl+C 那样中断程序）
        await press(K.Insert);
        text = await waitForCopy(1000);
      }
    } finally {
      await this.shell.clipRestore().catch((err) => console.error('恢复剪贴板失败：', err.message));
    }
    return text;
  }
}

module.exports = { CaptureWatcher, parseHotkey };
