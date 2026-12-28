// 发音：优先用在线真人/高质量发音（有道），失败或离线时退回系统语音
let audio = null;
let reading = null; // 正在朗读的一组句子（故事）

function tts(text, accent, rate = 0.92, onEnd = null) {
  const synth = window.speechSynthesis;
  if (!synth) {
    if (onEnd) onEnd();
    return;
  }
  synth.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = accent === 'uk' ? 'en-GB' : 'en-US';
  const voices = synth.getVoices();
  const v = voices.find((x) => x.lang === u.lang) || voices.find((x) => x.lang && x.lang.startsWith('en'));
  if (v) u.voice = v;
  u.rate = rate;
  if (onEnd) {
    u.onend = onEnd;
    u.onerror = onEnd;
  }
  synth.speak(u);
}

function stopAll() {
  if (audio) {
    audio.onended = null;
    audio.onerror = null;
    audio.pause();
  }
  audio = null;
  if (window.speechSynthesis) window.speechSynthesis.cancel();
}

/**
 * 朗读一段文字。opts.slow：放慢（用系统语音，0.65 倍速），跟读时听清每个词。
 * opts.onEnd：读完回调。
 */
export function speak(text, speech = {}, opts = {}) {
  const t = String(text || '').trim().slice(0, 300);
  if (reading && !opts.keepReading) stopReading();
  if (!t) {
    if (opts.onEnd) opts.onEnd();
    return;
  }
  const accent = speech.accent === 'uk' ? 'uk' : 'us';
  if (opts.slow) {
    stopAll();
    tts(t, accent, 0.65, opts.onEnd);
    return;
  }
  // 有道的在线发音只支持单词和常见短语，整句会返回错误，直接用系统语音
  const short = t.split(/\s+/).length <= 6 && !/[.!?;]\s*\S/.test(t);
  if (speech.source !== 'system' && short) {
    try {
      stopAll();
      const a = new Audio(`https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(t)}&type=${accent === 'uk' ? 1 : 2}`);
      audio = a;
      if (opts.onEnd) {
        a.onended = () => opts.onEnd();
        a.onerror = () => tts(t, accent, 0.92, opts.onEnd);
      }
      a.play().catch(() => tts(t, accent, 0.92, opts.onEnd));
      return;
    } catch {
      /* 退回系统语音 */
    }
  }
  stopAll();
  tts(t, accent, 0.92, opts.onEnd);
}

/** 一句一句朗读（故事）；onIndex(i) 报告正在读第几句，读完是 -1。返回停止函数 */
export function readAloud(sentences, speech = {}, onIndex = () => {}) {
  stopReading();
  const token = {};
  reading = token;
  let i = 0;
  const next = () => {
    if (reading !== token) return;
    if (i >= sentences.length) {
      reading = null;
      onIndex(-1);
      return;
    }
    onIndex(i);
    speak(sentences[i++], speech, { onEnd: () => setTimeout(next, 250), keepReading: true });
  };
  next();
  return () => {
    if (reading === token) stopReading();
    onIndex(-1);
  };
}

export function stopReading() {
  reading = null;
  stopAll();
}
