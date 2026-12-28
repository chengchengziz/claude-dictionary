import { html, useEffect, useReducer } from '../lib/preact.js';
import { useToasts, dismissToast } from '../lib/store.js';
import { Icon } from './icons.js';

export function Toggle({ on, onChange, disabled = false, label = '' }) {
  return html`<button
    class=${`toggle ${on ? 'on' : ''}`}
    role="switch"
    aria-checked=${on ? 'true' : 'false'}
    aria-label=${label}
    disabled=${disabled}
    onClick=${() => onChange(!on)}
  ></button>`;
}

export function Spinner() {
  return html`<span class="spinner"></span>`;
}

export function Empty({ icon = '📭', title, children }) {
  return html`<div class="empty">
    <div class="big">${icon}</div>
    ${title && html`<h3>${title}</h3>`}
    <div>${children}</div>
  </div>`;
}

export function Toasts() {
  const list = useToasts();
  return html`<div class="toasts">
    ${list.map(
      (t) => html`<div class=${`toast ${t.type === 'error' ? 'error' : ''}`} key=${t.id}>
        <span>${t.message}</span>
        ${t.action &&
        html`<button
          onClick=${() => {
            t.action.run();
            dismissToast(t.id);
          }}
        >
          ${t.action.label}
        </button>`}
      </div>`,
    )}
  </div>`;
}

// ---------------- 确认对话框 ----------------
let modal = null;
const modalListeners = new Set();

export function confirmDialog({ title, message = '', okText = '确定', cancelText = '取消', danger = false }) {
  return new Promise((resolve) => {
    modal = { title, message, okText, cancelText, danger, resolve };
    modalListeners.forEach((fn) => fn());
  });
}

function closeModal(result) {
  if (!modal) return;
  const m = modal;
  modal = null;
  modalListeners.forEach((fn) => fn());
  m.resolve(result);
}

export function Modals() {
  const [, force] = useReducer((x) => x + 1, 0);
  useEffect(() => {
    modalListeners.add(force);
    return () => modalListeners.delete(force);
  }, []);
  useEffect(() => {
    if (!modal) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') closeModal(false);
      if (e.key === 'Enter') closeModal(true);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });
  if (!modal) return null;
  return html`<div class="modal-mask" onMouseDown=${(e) => e.target === e.currentTarget && closeModal(false)}>
    <div class="modal" role="dialog" aria-modal="true">
      <h3>${modal.title}</h3>
      ${modal.message && html`<p>${modal.message}</p>`}
      <div class="row">
        <button class="btn" onClick=${() => closeModal(false)}>${modal.cancelText}</button>
        <button class=${`btn ${modal.danger ? 'danger' : 'primary'}`} onClick=${() => closeModal(true)} autofocus>${modal.okText}</button>
      </div>
    </div>
  </div>`;
}

export function SpeakButton({ text, speech, size = 'sm', title = '发音' }) {
  return html`<button
    class=${`icon-btn ${size}`}
    title=${title}
    onClick=${(e) => {
      e.stopPropagation();
      import('../lib/speak.js').then((m) => m.speak(text, speech));
    }}
  >
    <${Icon} name="volume" />
  </button>`;
}
