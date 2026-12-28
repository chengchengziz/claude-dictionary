import { html, useState, useEffect } from '../lib/preact.js';
import { useStore, saveSettings, toast, errMsg, refreshInfo } from '../lib/store.js';
import { relTime } from '../lib/format.js';
import { speak } from '../lib/speak.js';
import { Icon } from '../components/icons.js';
import { Toggle } from '../components/common.js';

const api = window.api;

const DEFAULT_SUBJECTS = ['学术通用', '日常生活', '计算机', '数学/统计', '物理/工程', '化学/材料', '生物/生命科学', '医学/健康', '心理学', '经济/商科', '法律/政治', '人文/社科', '文学/艺术', '环境/地理', '其他'];

function Setting({ title, desc, children, col = false }) {
  return html`<div class=${`setting ${col ? 'col' : ''}`}>
    <div class="label"><div class="t">${title}</div>${desc && html`<div class="d">${desc}</div>`}</div>
    <div class="ctl">${children}</div>
  </div>`;
}

async function save(patch, okMsg) {
  try {
    const s = await saveSettings(patch);
    if (s._status && patch.capture && 'hotkey' in patch.capture && !s._status.hotkeyOk) {
      toast('快捷键注册失败，可能被其他软件占用了，换一个试试', { type: 'error', duration: 5000 });
    } else if (okMsg) toast(okMsg);
    return s;
  } catch (err) {
    toast(errMsg(err), { type: 'error' });
    return null;
  }
}

// ---------------- OpenAI ----------------
function AISection({ s }) {
  const st = useStore();
  const [key, setKey] = useState('');
  const [show, setShow] = useState(false);
  const [baseURL, setBaseURL] = useState(s.ai.baseURL);
  const [model, setModel] = useState(s.ai.model);
  const [models, setModels] = useState([]);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null);
  const [loadingModels, setLoadingModels] = useState(false);
  const [missing, setMissing] = useState(0);

  useEffect(() => {
    api.stats().then((x) => setMissing(x.aiMissing));
  }, [st.version]);

  const saveKey = async () => {
    if (!key.trim()) return;
    const r = await save({ ai: { apiKey: key.trim() } }, 'API Key 已加密保存');
    if (r) {
      setKey('');
      setTestResult(null);
    }
  };
  const test = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const r = await api.aiTest();
      setTestResult({ ok: true, text: `连接成功（${r.model}，${(r.ms / 1000).toFixed(1)} 秒）` });
    } catch (err) {
      setTestResult({ ok: false, text: errMsg(err) });
    } finally {
      setTesting(false);
    }
  };
  const loadModels = async () => {
    setLoadingModels(true);
    try {
      const list = await api.aiModels();
      setModels(list);
      toast(`获取到 ${list.length} 个模型`);
    } catch (err) {
      toast(errMsg(err), { type: 'error' });
    } finally {
      setLoadingModels(false);
    }
  };

  return html`<div class="card panel">
    <${Setting} title="API Key" desc=${s.ai.hasKey ? `已设置：${s.ai.apiKeyMasked}（用 Windows 加密保存在本机）` : '在 platform.openai.com 的 API keys 页面创建，只保存在你的电脑上'}>
      <input class="input" type=${show ? 'text' : 'password'} style="width:240px" placeholder=${s.ai.hasKey ? '输入新的 Key 以替换' : 'sk-...'} value=${key} onInput=${(e) => setKey(e.target.value)} onKeyDown=${(e) => e.key === 'Enter' && saveKey()} />
      <button class="icon-btn" title=${show ? '隐藏' : '显示'} onClick=${() => setShow(!show)}><${Icon} name=${show ? 'eyeOff' : 'eye'} /></button>
      <button class="btn primary" disabled=${!key.trim()} onClick=${saveKey}>保存</button>
      ${s.ai.hasKey && html`<button class="btn ghost" title="从本机删除已保存的 Key" onClick=${() => save({ ai: { apiKey: '' } }, '已清除 API Key')}>清除</button>`}
    </${Setting}>
    <${Setting} title="测试连接" desc=${testResult ? html`<span style=${`color:${testResult.ok ? 'var(--mastered)' : 'var(--danger)'}`}>${testResult.text}</span>` : '保存 Key 之后点一下，确认可以正常调用'}>
      <button class="btn" disabled=${testing || !s.ai.hasKey} onClick=${test}>${testing ? html`<span class="spinner"></span>` : html`<${Icon} name="sparkles" />`} 测试</button>
    </${Setting}>
    <${Setting} title="模型" desc="默认 gpt-6-luna（OpenAI 目前最便宜、最快的模型，生成 1000 个词大约 0.3 美元）">
      <input class="input en" style="width:200px" list="model-list" value=${model} onInput=${(e) => setModel(e.target.value)} onBlur=${() => model.trim() && model !== s.ai.model && save({ ai: { model: model.trim() } }, '模型已更新')} />
      <datalist id="model-list">${models.map((m) => html`<option value=${m}></option>`)}</datalist>
      <button class="btn" disabled=${loadingModels || !s.ai.hasKey} onClick=${loadModels} title="从你的账号获取可用模型列表">${loadingModels ? html`<span class="spinner"></span>` : html`<${Icon} name="refresh" />`} 列表</button>
    </${Setting}>
    <${Setting} title="推理强度" desc="生成词条不需要深度思考，选 none 最快最省钱；模型不支持时会自动忽略">
      <select class="input" style="width:200px" value=${s.ai.reasoningEffort} onChange=${(e) => save({ ai: { reasoningEffort: e.target.value } })}>
        <option value="none">none（推荐）</option>
        <option value="low">low</option>
        <option value="medium">medium</option>
        <option value="high">high</option>
        <option value="auto">不指定（模型默认）</option>
      </select>
    </${Setting}>
    <${Setting} title="接口地址" desc="默认是 OpenAI 官方；也可以填其他兼容 OpenAI 格式的服务地址">
      <input class="input en" style="width:300px" value=${baseURL} onInput=${(e) => setBaseURL(e.target.value)} onBlur=${() => baseURL.trim() && baseURL !== s.ai.baseURL && save({ ai: { baseURL: baseURL.trim() } }, '接口地址已更新')} />
    </${Setting}>
    <${Setting} title="划词时给出语境释义" desc="在网页里划词时（有原句），用 AI 解释这个词在这句话里的意思并翻译整句">
      <${Toggle} on=${s.ai.popupAuto} onChange=${(v) => save({ ai: { popupAuto: v } })} />
    </${Setting}>
    ${s.ai.hasKey && missing > 0 &&
    html`<${Setting} title="补全旧词" desc=${`有 ${missing} 个词还没有 AI 释义（可能是设置 Key 之前加的，或者生成失败了）`}>
      <button class="btn" onClick=${async () => { try { const n = await api.completeMissing(); toast(`AI 开始为 ${n} 个词生成释义`); } catch (err) { toast(errMsg(err), { type: 'error' }); } }}><${Icon} name="sparkles" /> 一键补全</button>
    </${Setting}>`}
  </div>`;
}

// ---------------- 手机版 ----------------
function QrCode({ text }) {
  if (!window.qrcode || !text) return null;
  const qr = window.qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  // 二维码始终黑白，深色模式下也能扫
  return html`<div class="qr" dangerouslySetInnerHTML=${{ __html: qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true }) }}></div>`;
}

function MobileSection({ s }) {
  const [busy, setBusy] = useState(false);
  const url = s.sync.artifactUrl;
  const key = s.sync.key || '';
  const shown = key.length === 10 ? `${key.slice(0, 5)}-${key.slice(5)}` : key;
  const syncNow = async () => {
    setBusy(true);
    try {
      await api.openMobile();
      toast('已在浏览器里打开手机版，同步会自动进行（几秒钟）');
    } catch (err) {
      toast(errMsg(err), { type: 'error' });
    } finally {
      setTimeout(() => setBusy(false), 3000);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast('链接已复制');
    } catch {
      toast('复制失败，请手动选中链接复制', { type: 'error' });
    }
  };
  return html`<div class="card panel">
    <${Setting} title="同步到手机" desc=${s.sync.lastSyncAt ? `上次同步：${relTime(s.sync.lastSyncAt)}。点按钮会在 Edge 里打开手机版页面，电脑和手机的生词、复习进度自动双向同步（需要装好浏览器扩展）` : '还没同步过。点按钮会在 Edge 里打开手机版页面，电脑和手机的生词、复习进度自动双向同步（需要装好浏览器扩展）'}>
      <button class="btn primary" disabled=${busy} onClick=${syncNow}><${Icon} name="review" /> 同步到手机</button>
    </${Setting}>
    <${Setting} col title="在 iPhone 上打开" desc="用 iPhone 相机扫这个二维码，或者在 Claude App 的 Artifacts 里找“生词本”。手机上可以复习、查词加词（由 Claude 生成释义），数据存在你自己的 claude.ai 账号里，只有你能看到">
      <div class="row" style="align-items:center;gap:16px;margin-top:8px">
        <${QrCode} text=${url} />
        <div style="min-width:0">
          <code class="path">${url}</code>
          <div class="row" style="margin-top:8px"><button class="btn sm" onClick=${copy}>复制链接</button></div>
        </div>
      </div>
    </${Setting}>
    <${Setting} title="配对码" desc="第一次在电脑的 Edge 里打开手机版时用来确认是你本人；点上面的“同步到手机”会自动带上，一般不用手动输入">
      <code class="path" style="font-size:14px;letter-spacing:0.08em">${shown}</code>
      <button class="btn sm ghost" title="换一个新的配对码，旧的立即失效" onClick=${async () => { await api.newSyncKey(); toast('已换新配对码，下次点“同步到手机”会自动用新的'); }}>换一个</button>
    </${Setting}>
  </div>`;
}

// ---------------- 快捷键录制 ----------------
function codeToKey(code) {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^F\d{1,2}$/.test(code)) return code;
  const map = { Space: 'Space', Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backslash: '\\', Insert: 'Insert', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown' };
  return map[code] || null;
}

function HotkeyBox({ value, onChange }) {
  const [rec, setRec] = useState(false);
  useEffect(() => {
    if (!rec) return undefined;
    const onKey = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') return setRec(false);
      const key = codeToKey(e.code);
      if (!key) return undefined;
      const mods = [];
      if (e.ctrlKey) mods.push('Ctrl');
      if (e.altKey) mods.push('Alt');
      if (e.shiftKey) mods.push('Shift');
      if (e.metaKey) mods.push('Super');
      if (!mods.length && !/^F\d+$/.test(key)) return toast('至少要包含 Ctrl / Alt / Shift 中的一个');
      if (mods.length === 1 && mods[0] === 'Shift' && !/^F\d+$/.test(key)) return toast('只按 Shift 容易和打字冲突，再加上 Ctrl 或 Alt');
      setRec(false);
      onChange([...mods, key].join('+'));
      return undefined;
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [rec]);
  return html`<button class=${`hotkey-box ${rec ? 'recording' : ''}`} onClick=${() => setRec(!rec)} title="点击后按下新的快捷键，Esc 取消">
    ${rec ? '请按下快捷键…' : value || '未设置'}
  </button>`;
}

// ---------------- 学科列表 ----------------
function SubjectsEditor({ list }) {
  const [text, setText] = useState('');
  const update = (next) => save({ subjects: next }, '学科列表已更新');
  const add = () => {
    const t = text.trim();
    if (!t) return undefined;
    if (list.includes(t)) return toast('已经有这个学科了');
    // 新学科放在“其他”前面
    const i = list.indexOf('其他');
    update(i >= 0 ? [...list.slice(0, i), t, ...list.slice(i)] : [...list, t]);
    setText('');
    return undefined;
  };
  return html`<div style="width:100%">
    <div class="tags-input" style="margin:8px 0 10px">
      ${list.map(
        (t) => html`<span class="chip tag">${t}${list.length > 2 && html`<button class="icon-btn sm" style="width:18px;height:18px" title="移除" onClick=${() => update(list.filter((x) => x !== t))}><${Icon} name="x" size=${12} /></button>`}</span>`,
      )}
    </div>
    <div class="row">
      <input class="input" style="width:240px" placeholder="添加学科，例如：化学工程" value=${text} onInput=${(e) => setText(e.target.value)} onKeyDown=${(e) => e.key === 'Enter' && !e.isComposing && add()} />
      <button class="btn" onClick=${add}><${Icon} name="plus" /> 添加</button>
      <span class="spacer"></span>
      <button class="btn ghost sm" onClick=${() => update(DEFAULT_SUBJECTS)}>恢复默认</button>
    </div>
  </div>`;
}

export function SettingsView() {
  const st = useStore();
  const s = st.settings;
  const info = st.info || {};

  useEffect(() => {
    refreshInfo();
    const t = setInterval(refreshInfo, 5000);
    return () => clearInterval(t);
  }, []);

  const doExport = async (format) => {
    try {
      const p = await api.exportData(format);
      if (p) toast(`已导出到 ${p}`, { duration: 5000 });
    } catch (err) {
      toast(errMsg(err), { type: 'error' });
    }
  };
  const doImport = async () => {
    try {
      const r = await api.importData();
      if (r) toast(`导入完成：新增 ${r.added} 个，跳过 ${r.skipped} 个（已存在）`, { duration: 5000 });
    } catch (err) {
      toast(errMsg(err), { type: 'error' });
    }
  };

  const extConnected = info.extensionSeenAt && Date.now() - info.extensionSeenAt < 10 * 60000;

  return html`<div class="view">
    <div class="settings">
      <div class="view-head"><h1>设置</h1></div>

      <h2>OpenAI（生成释义、例句和学科分类）</h2>
      <${AISection} s=${s} />

      <h2>手机版（iPhone）</h2>
      <${MobileSection} s=${s} />

      <h2>划词查询</h2>
      <div class="card panel">
        <${Setting} title="启用划词" desc="关闭后快捷键和连按 Ctrl+C 都不会弹出查词窗口">
          <${Toggle} on=${s.capture.enabled} onChange=${(v) => save({ capture: { enabled: v } })} />
        </${Setting}>
        <${Setting} title="连按两次 Ctrl+C 查词" desc=${info.hookOk === false ? html`<span style="color:var(--danger)">全局键盘监听没有启动成功，这个功能暂时不可用，请用快捷键</span>` : '在任何软件里选中文字后快速按两次 Ctrl+C（网页、Edge 里的 PDF、WPS、Word 都可以）'}>
          <${Toggle} on=${s.capture.doubleCopy} onChange=${(v) => save({ capture: { doubleCopy: v } })} />
        </${Setting}>
        <${Setting} title="划词快捷键" desc=${info.hotkeyOk === false ? html`<span style="color:var(--danger)">快捷键注册失败，可能被其他软件占用，请换一个</span>` : '选中文字后按这个快捷键直接查词，不会弄乱剪贴板'}>
          <${HotkeyBox} value=${s.capture.hotkey} onChange=${(v) => save({ capture: { hotkey: v } }, `快捷键改为 ${v}`)} />
        </${Setting}>
        <${Setting} title="查词时自动发音">
          <${Toggle} on=${s.capture.autoSpeak} onChange=${(v) => save({ capture: { autoSpeak: v } })} />
        </${Setting}>
      </div>

      <h2>浏览器扩展（Edge / Chrome）</h2>
      <div class="card panel">
        <${Setting} title="连接状态" desc=${extConnected ? `扩展最近一次连接：${relTime(info.extensionSeenAt)}` : '还没有检测到扩展。装好扩展后，在网页上划一次词就会显示已连接'}>
          <span class=${`status-dot ${extConnected ? 'ok' : ''}`}>${extConnected ? '已连接' : '未连接'}</span>
        </${Setting}>
        <${Setting} col title="安装方法（一次就好）">
          <ol class="steps">
            <li>在 Edge 地址栏打开 <code class="path">edge://extensions</code>（Chrome 是 <code class="path">chrome://extensions</code>）</li>
            <li>打开页面上的 <b>开发人员模式</b> 开关</li>
            <li>点 <b>加载解压缩的扩展</b>，选择这个文件夹：<code class="path">${info.extensionDir || ''}</code>
              <button class="btn sm" style="margin-left:6px" onClick=${() => api.openExtensionFolder()}><${Icon} name="folder" /> 打开文件夹</button></li>
            <li>想在本地打开的 PDF/网页文件里也能用：在扩展的 <b>详细信息</b> 里打开 <b>允许访问文件 URL</b></li>
          </ol>
          <div class="muted small">提示：Edge/Chrome 自带的 PDF 阅读器不允许扩展工作，在 PDF 里请用“连按两次 Ctrl+C”或快捷键。扩展需要桌面软件在运行（托盘里有图标即可）。</div>
        </${Setting}>
      </div>

      <h2>复习</h2>
      <div class="card panel">
        <${Setting} title="每天新词数量" desc="每天最多开始学多少个新词，到期的复习不受限制">
          <input class="input" type="number" min="0" max="200" style="width:90px" value=${s.review.newPerDay} onChange=${(e) => save({ review: { newPerDay: Math.max(0, Math.min(200, Number(e.target.value) || 0)) } }, '已保存')} />
        </${Setting}>
        <${Setting} title="目标记忆保持率" desc="越高复习越频繁、记得越牢；90% 是大多数人的最佳平衡">
          <select class="input" style="width:150px" value=${String(s.review.retention)} onChange=${(e) => save({ review: { retention: Number(e.target.value) } }, '已保存')}>
            <option value="0.85">85%（复习少）</option>
            <option value="0.9">90%（推荐）</option>
            <option value="0.95">95%（复习多）</option>
          </select>
        </${Setting}>
        <${Setting} title="“已掌握”的标准" desc="复习间隔达到多少天，就算已掌握">
          <input class="input" type="number" min="7" max="365" style="width:90px" value=${s.review.masteredDays} onChange=${(e) => save({ review: { masteredDays: Math.max(7, Math.min(365, Number(e.target.value) || 21)) } }, '已保存')} />
          <span class="muted">天</span>
        </${Setting}>
        <${Setting} title="闪卡正面显示原句" desc="把你遇到这个词时的句子作为提示">
          <${Toggle} on=${s.review.showContextOnFront} onChange=${(v) => save({ review: { showContextOnFront: v } })} />
        </${Setting}>
        <${Setting} title="复习时自动发音">
          <${Toggle} on=${s.review.autoSpeak} onChange=${(v) => save({ review: { autoSpeak: v } })} />
        </${Setting}>
      </div>

      <h2>语块</h2>
      <div class="card panel">
        <${Setting} title="从原句里自动找语块" desc="加生词时附了原句：AI 会把这个词在原句里所在的语块（比如 plays a large role in → play a role in）一起加入学习">
          <${Toggle} on=${s.chunks.autoFromContext} onChange=${(v) => save({ chunks: { autoFromContext: v } })} />
        </${Setting}>
        <${Setting} title="每天新语块数量" desc="每天最多开始学多少个新语块（和新词分开算）">
          <input class="input" type="number" min="0" max="100" style="width:90px" value=${s.chunks.newPerDay} onChange=${(e) => save({ chunks: { newPerDay: Math.max(0, Math.min(100, Number(e.target.value) || 0)) } }, '已保存')} />
        </${Setting}>
        <${Setting} title="复习时的中文意思" desc="先试着从英文解释和上下文里理解，想确认时再看中文">
          <div class="seg">
            <button class=${s.chunks.zhHint !== 'show' ? 'on' : ''} onClick=${() => save({ chunks: { zhHint: 'tap' } })}>点一下才显示</button>
            <button class=${s.chunks.zhHint === 'show' ? 'on' : ''} onClick=${() => save({ chunks: { zhHint: 'show' } })}>直接显示</button>
          </div>
        </${Setting}>
        <${Setting} title="语块卡片自动朗读句子" desc="先听整句：像小孩那样先记住语块的声音和节奏">
          <${Toggle} on=${s.chunks.autoSpeak} onChange=${(v) => save({ chunks: { autoSpeak: v } })} />
        </${Setting}>
        <${Setting} col title="在网页上“又遇到”" desc="装了浏览器扩展后，你平时读的网页上会给正在学的词和语块画一条淡淡的下划线，鼠标停上去就能看意思，这句话也会存为新的例句。可以在扩展的弹窗里关掉。"></${Setting}>
      </div>

      <h2>发音</h2>
      <div class="card panel">
        <${Setting} title="口音">
          <div class="seg">
            <button class=${s.speech.accent !== 'uk' ? 'on' : ''} onClick=${() => save({ speech: { accent: 'us' } })}>美音</button>
            <button class=${s.speech.accent === 'uk' ? 'on' : ''} onClick=${() => save({ speech: { accent: 'uk' } })}>英音</button>
          </div>
        </${Setting}>
        <${Setting} title="发音来源" desc="在线发音更自然（需要联网）；系统语音离线也能用">
          <div class="seg">
            <button class=${s.speech.source !== 'system' ? 'on' : ''} onClick=${() => save({ speech: { source: 'online' } })}>在线</button>
            <button class=${s.speech.source === 'system' ? 'on' : ''} onClick=${() => save({ speech: { source: 'system' } })}>系统语音</button>
          </div>
          <button class="btn" onClick=${() => speak('ubiquitous', s.speech)}><${Icon} name="volume" /> 试听</button>
        </${Setting}>
      </div>

      <h2>学科分类</h2>
      <div class="card panel">
        <${Setting} col title="学科列表" desc="AI 会从这个列表里给每个词选一个最贴切的学科。可以按你的专业增删">
          <${SubjectsEditor} list=${s.subjects} />
        </${Setting}>
      </div>

      <h2>通用</h2>
      <div class="card panel">
        <${Setting} title="外观">
          <div class="seg">
            ${[['system', '跟随系统'], ['light', '浅色'], ['dark', '深色']].map(([v, l]) => html`<button class=${s.general.theme === v ? 'on' : ''} onClick=${() => save({ general: { theme: v } })}>${l}</button>`)}
          </div>
        </${Setting}>
        <${Setting} title="开机自动启动" desc="开机后在托盘里运行，随时可以划词">
          <${Toggle} on=${s.general.launchAtLogin} onChange=${(v) => save({ general: { launchAtLogin: v } })} />
        </${Setting}>
        <${Setting} title="关闭窗口时缩到托盘" desc="关掉窗口后划词功能继续可用；要彻底退出请在托盘图标上右键">
          <${Toggle} on=${s.general.closeToTray} onChange=${(v) => save({ general: { closeToTray: v } })} />
        </${Setting}>
        <${Setting} title="快捷方式" desc="在桌面和开始菜单放一个“生词本”图标（用免安装版或从源码运行时需要；用安装包装的已经有了）">
          <button class="btn" onClick=${async () => {
            try {
              const made = await api.createShortcuts();
              toast(made.length ? '已在桌面和开始菜单创建“生词本”快捷方式' : '创建失败，请查看日志', { type: made.length ? 'info' : 'error' });
            } catch (err) {
              toast(errMsg(err), { type: 'error' });
            }
          }}><${Icon} name="external" /> 创建快捷方式</button>
        </${Setting}>
      </div>

      <h2>数据</h2>
      <div class="card panel">
        <${Setting} title="数据位置" desc=${html`<code class="path">${info.dataDir || ''}</code><br />每天自动备份一份到 backups 文件夹，保留 30 天`}>
          <button class="btn" onClick=${() => api.openDataFolder()}><${Icon} name="folder" /> 打开</button>
        </${Setting}>
        <${Setting} title="导出" desc="JSON 是完整备份（含复习记录）；CSV 可以用 Excel 打开；Anki 格式可导入 Anki 在手机上复习">
          <button class="btn" onClick=${() => doExport('json')}><${Icon} name="download" /> JSON</button>
          <button class="btn" onClick=${() => doExport('csv')}>CSV</button>
          <button class="btn" onClick=${() => doExport('anki')}>Anki</button>
        </${Setting}>
        <${Setting} title="导入" desc="支持本软件导出的 JSON 备份，或每行一个单词的 TXT / CSV 单词表">
          <button class="btn" onClick=${doImport}><${Icon} name="upload" /> 导入文件</button>
        </${Setting}>
      </div>

      <h2>关于</h2>
      <div class="card panel">
        <${Setting} title=${`生词本 ClaudeDictionary ${info.version || ''}`} desc="离线词典数据来自 ECDICT（MIT 许可）；复习算法为 FSRS（ts-fsrs）">
          <span class="muted small">${info.dictReady ? '离线词典已加载' : '离线词典未加载'}</span>
        </${Setting}>
      </div>
    </div>
  </div>`;
}
