// 浏览器扩展的固定 ID（由 extension/manifest.json 里的 "key" 决定，见 scripts/gen-ext-key.js）
const EXTENSION_ID = 'oeffdeglnjanclbblnklphjjiakaaekl';

// 本地接口端口：被占用时依次尝试后面的端口，扩展也按同样顺序探测
const SERVER_PORTS = [47921, 47922, 47923, 47924, 47925];

const PROTOCOL = 'claudedict';

// 每天的分界点（凌晨 4 点前算前一天，和 Anki 一致，熬夜复习不会被算到第二天）
const DAY_ROLLOVER_HOUR = 4;

const UNCLASSIFIED = '未分类';

// 手机版生词本（发布在用户自己的 claude.ai 上，只有本人能打开）
const MOBILE_URL = 'https://claude.ai/artifact/YOUR_ARTIFACT_ID';

const DEFAULT_SUBJECTS = [
  '学术通用',
  '日常生活',
  '计算机',
  '数学/统计',
  '物理/工程',
  '化学/材料',
  '生物/生命科学',
  '医学/健康',
  '心理学',
  '经济/商科',
  '法律/政治',
  '人文/社科',
  '文学/艺术',
  '环境/地理',
  '其他',
];

const DEFAULT_SETTINGS = {
  ai: {
    baseURL: 'https://api.openai.com/v1',
    model: 'gpt-6-luna',
    reasoningEffort: 'none',
    apiKeyEnc: '',
    // 划词弹窗里有原句时自动给出“语境释义”
    popupAuto: true,
    concurrency: 3,
  },
  capture: {
    doubleCopy: true,
    hotkey: 'Ctrl+Alt+Q',
    enabled: true,
    autoSpeak: false,
  },
  review: {
    newPerDay: 20,
    retention: 0.9,
    masteredDays: 21,
    showContextOnFront: true,
    autoSpeak: true,
    mode: 'card',
  },
  // 语块：像母语者那样在不同句子里一遍遍遇到，先听懂、再会用
  chunks: {
    autoFromContext: true, // 加词时附了原句：自动把这个词在原句里所在的语块存下来
    newPerDay: 10, // 每天最多开始学几个新语块
    zhHint: 'tap', // 复习时中文释义：tap 点一下才显示 / show 直接显示
    autoSpeak: true, // 语块卡片出现时朗读整句
  },
  speech: {
    accent: 'us',
    source: 'online',
  },
  general: {
    theme: 'system',
    launchAtLogin: false,
    closeToTray: true,
  },
  subjects: DEFAULT_SUBJECTS,
  // 手机版（claude.ai 上的页面）同步
  sync: {
    key: '', // 配对码，首次启动时生成
    artifactUrl: MOBILE_URL,
    lastSyncAt: 0,
  },
};

module.exports = {
  EXTENSION_ID,
  SERVER_PORTS,
  PROTOCOL,
  DAY_ROLLOVER_HOUR,
  UNCLASSIFIED,
  MOBILE_URL,
  DEFAULT_SUBJECTS,
  DEFAULT_SETTINGS,
};
