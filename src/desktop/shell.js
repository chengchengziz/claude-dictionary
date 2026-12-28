/**
 * 和窗口外壳（shell.ps1：PowerShell + WinForms + WebView2）通信。
 * 外壳是一个子进程：往它的标准输入写命令，从标准输出读回复和事件，每行一个 JSON。
 *   send(cmd)        只发命令
 *   call(cmd)        发命令并等回复（带 id）
 *   事件：'event'(msg) 以及按 evt 名字的事件，如 'ready' / 'tray' / 'shown' / 'main-bounds' / 'error'；'exit'
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const SCRIPT = path.join(__dirname, 'shell.ps1');

class ShellBridge extends EventEmitter {
  /**
   * @param {object} init  传给外壳的配置（见 app.js）
   * @param {object} opts  { env, log }
   */
  constructor(init, { env = process.env, log = () => {} } = {}) {
    super();
    this.init = init;
    this.env = env;
    this.log = log;
    this.proc = null;
    this.seq = 0;
    this.pending = new Map();
    this.ready = { main: false, popup: false };
    this.exited = false;
  }

  start() {
    const b64 = Buffer.from(JSON.stringify(this.init), 'utf8').toString('base64');
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const exe = fs.existsSync(powershell) ? powershell : 'powershell.exe';
    this.proc = spawn(exe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-STA', '-File', SCRIPT, '-Init', b64], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: this.env,
    });
    let buf = '';
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) this._onLine(line);
      }
    });
    let errBuf = '';
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (d) => {
      errBuf += d;
      if (errBuf.length > 4000) errBuf = errBuf.slice(-4000);
    });
    this.proc.on('exit', (code) => {
      this.exited = true;
      if (errBuf.trim()) this.log(`窗口外壳输出错误：${errBuf.trim()}`);
      for (const [, p] of this.pending) p.reject(new Error('窗口外壳已退出'));
      this.pending.clear();
      this.emit('exit', code);
    });
    this.proc.stdin.on('error', () => { /* 外壳退出后写入会报错，忽略 */ });
    return this;
  }

  _onLine(line) {
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      this.log(`窗口外壳：${line}`);
      return;
    }
    if (m.id && this.pending.has(m.id)) {
      const p = this.pending.get(m.id);
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.error) p.reject(new Error(m.error));
      else p.resolve(m);
      return;
    }
    if (m.evt === 'ready') this.ready[m.what] = true;
    if (m.evt === 'error') this.log(`窗口外壳出错：${m.msg}`);
    this.emit('event', m);
    if (m.evt) this.emit(m.evt, m);
  }

  send(cmd) {
    if (!this.proc || this.exited || !this.proc.stdin.writable) return;
    this.proc.stdin.write(`${JSON.stringify(cmd)}\n`);
  }

  call(cmd, timeoutMs = 4000) {
    return new Promise((resolve, reject) => {
      if (!this.proc || this.exited) {
        reject(new Error('窗口外壳没有运行'));
        return;
      }
      const id = ++this.seq;
      const timer = timeoutMs > 0 ? setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`窗口外壳没有响应（${cmd.cmd}）`));
      }, timeoutMs) : null;
      this.pending.set(id, { resolve, reject, timer });
      this.send({ ...cmd, id });
    });
  }

  /** 等两个网页窗口都加载好 */
  whenReady(timeoutMs = 20000) {
    if (this.ready.main && this.ready.popup) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('窗口外壳启动超时')), timeoutMs);
      const check = () => {
        if (this.ready.main && this.ready.popup) {
          clearTimeout(t);
          this.off('ready', check);
          resolve();
        }
      };
      this.on('ready', check);
      this.once('exit', () => {
        clearTimeout(t);
        reject(new Error('窗口外壳启动失败'));
      });
    });
  }

  // ---------------- 常用操作 ----------------
  clipText() { return this.call({ cmd: 'clip-text' }).then((r) => r.text || ''); }
  clipSetText(text) { return this.call({ cmd: 'clip-set', text }); }
  clipSave(slot = 'capture') { return this.call({ cmd: 'clip-save', slot }); }
  clipRestore(slot = 'capture') { return this.call({ cmd: 'clip-restore', slot }); }
  protect(text) { return this.call({ cmd: 'protect', text }).then((r) => r.data); }
  unprotect(data) { return this.call({ cmd: 'unprotect', data }).then((r) => r.text); }
  saveDialog(opts) { return this.call({ cmd: 'save-dialog', ...opts }, 0).then((r) => r.path || ''); }
  openDialog(opts) { return this.call({ cmd: 'open-dialog', ...opts }, 0).then((r) => r.path || ''); }
  open(target) { this.send({ cmd: 'open', target }); }
  shortcut(opts) { return this.call({ cmd: 'shortcut', ...opts }, 10000); }

  quit() {
    this.send({ cmd: 'quit' });
    setTimeout(() => {
      if (!this.exited && this.proc) {
        try { this.proc.kill(); } catch { /* ignore */ }
      }
    }, 3000).unref();
  }
}

module.exports = { ShellBridge };
