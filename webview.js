/**
 * Webview 主入口（ES Module，声明式单向数据流）
 * 数据流：用户事件 / 后端消息 -> 更新 state（同步 render）-> 统一把 state 映射到各组件视图模型
 * 支持 B 站（Lux）与 YouTube（yt-dlp）双平台切换：各自队列、Cookie、环境、目录与代理独立保存互不覆盖。
 */
import * as rules from './src/webview/rules.js';
import { createStatusLine, createLinkList } from './src/webview/components.js';
import { spinner } from './src/webview/dom.js';
import { setLang, getLang, t } from './src/shared/i18n.js';

const vscode = acquireVsCodeApi();
const $ = (id) => document.getElementById(id);
const INIT = window.__INIT_STATE__ || {};
const INIT_PLATFORM = INIT.platform === 'youtube' ? 'youtube' : 'bilibili';
setLang(INIT.lang === 'en' ? 'en' : 'zh');
document.documentElement.lang = getLang() === 'en' ? 'en' : 'zh-CN';

// ---------- 平台展示文案（随当前语言实时取 t()） ----------
function getPlatformUi(p) {
  const isYt = p === 'youtube';
  return {
    subtitle: t(isYt ? 'app.ytSubtitle' : 'app.biliSubtitle'),
    manualHint: t(isYt ? 'pUi.ytManualHint' : 'pUi.biliManualHint'),
    cookiePlaceholder: t(isYt ? 'pUi.ytCookiePlaceholder' : 'pUi.biliCookiePlaceholder'),
    copyBtnText: t(isYt ? 'pUi.copyYt' : 'pUi.copyBili'),
    envLabel1: t(isYt ? 'ui.ytRuntimeLabel' : 'ui.biliRuntimeLabel'),
    envLabel2: t(isYt ? 'ui.ytEngineLabel' : 'ui.biliEngineLabel'),
    linkPlaceholder: t(isYt ? 'ui.linkPlaceholderYt' : 'ui.linkPlaceholderBili'),
  };
}

function applyStaticI18n() {
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  });
  document.querySelectorAll('[data-i18n-title]').forEach((el) => {
    el.title = t(el.dataset.i18nTitle);
  });
}

function makePlatformCacheEntry(pd = {}) {
  const p = pd.platform === 'youtube' ? 'youtube' : (pd.env && pd.env.platform) || INIT_PLATFORM;
  const summary = pd.summary || { saved: false };
  const env = pd.env || {};
  return {
    dir: pd.dir || '',
    proxy: pd.proxy || '',
    env,
    envOk: pd.envOk !== undefined ? Boolean(pd.envOk) : rules.formatEnvOk(p, env),
    summary,
    verify: pd.verify || { tested: false },
    verifyResult: { text: t('verify.notVerified'), tone: '' },
    queueSnapshot: Array.isArray(pd.queueSnapshot) ? pd.queueSnapshot : [],
  };
}

const PD = INIT.platformData || {};
const platformCache = {
  bilibili: makePlatformCacheEntry(PD.bilibili || (INIT_PLATFORM === 'bilibili' ? {
    platform: 'bilibili',
    env: INIT.env,
    envOk: INIT.envOk,
    summary: INIT.summary,
    dir: INIT.dir,
    queueSnapshot: INIT.queueSnapshot,
  } : {})),
  youtube: makePlatformCacheEntry(PD.youtube || { platform: 'youtube' }),
};

// ---------- 组件实例 ----------
const goLine = createStatusLine($('stGo'));
const luxLine = createStatusLine($('stLux'));
const ffmpegLine = createStatusLine($('stFfmpeg'));
const cookieSpinNode = spinner({ style: { marginRight: '0', width: '16px', height: '16px', borderWidth: '2.5px', borderColor: '#34d399', borderRightColor: 'transparent' } });

function envLinesFor(p, env) {
  return {
    envGoLine: rules.formatEnvRow1(p, env),
    envLuxLine: rules.formatEnvRow2(p, env),
    envFfmpegLine: rules.formatEnvFfmpegLine(env),
  };
}

function buildStateForPlatform(p) {
  const c = platformCache[p];
  const ui = getPlatformUi(p);
  return {
    platform: p,
    dir: c.dir,
    proxy: c.proxy,
    env: c.env,
    envOk: c.envOk,
    ...envLinesFor(p, c.env),
    cookieSaved: Boolean(c.summary.saved),
    cookieLine: c.summary.saved ? { text: t('cookie.connected'), tone: 'ok' } : { text: t('cookie.disconnected'), tone: '' },
    verifyLine: rules.formatVerifyLine(c.verify),
    summaryText: rules.formatSummaryText(c.summary),
    verifyResult: c.verifyResult || { text: t('verify.notVerified'), tone: '' },
    envLabel1: ui.envLabel1,
    envLabel2: ui.envLabel2,
  };
}

const initBuilt = buildStateForPlatform(INIT_PLATFORM);

// ---------- 单一视图状态树 ----------
const state = {
  ...initBuilt,
  verifyLine: INIT.verifyLine && INIT_PLATFORM === 'bilibili' && getLang() === 'zh' ? INIT.verifyLine : initBuilt.verifyLine,
  cdpStatus: { text: t('status.cdpInit'), tone: '' },
  envChecking: false,
  isChoosingDir: false,
  isDownloading: false,
  isTaskBusy: false,
  cookieFetching: false,
  toolUpgrade: INIT.toolUpgradeState || { tool: '', running: false, text: '', ok: true },
};

const send = (msg) => vscode.postMessage({ platform: state.platform, ...msg });

let pasteTimer = null;
let chooseDirFallbackTimer = null;
let proxySaveTimer = null;

if ($('versionTag') && INIT.version) $('versionTag').textContent = 'v' + INIT.version;

// ---------- 全局字体大小缩放 ----------
const FONT_SCALES = [1.0, 1.1, 1.2, 1.3, 1.4, 1.5];
let fontScale = FONT_SCALES.includes(INIT.fontScale) && INIT.fontScale >= 1.0 ? INIT.fontScale : 1.0;

function applyFontScale(persist) {
  document.body.style.zoom = String(fontScale);
  document.body.style.height = 'auto';
  document.body.style.minHeight = (100 / fontScale) + 'vh';
  $('fontMinusBtn').disabled = fontScale <= FONT_SCALES[0];
  $('fontPlusBtn').disabled = fontScale >= FONT_SCALES[FONT_SCALES.length - 1];
  if (persist) send({ type: 'saveFontScale', scale: fontScale });
}

$('fontMinusBtn').addEventListener('click', () => {
  const idx = FONT_SCALES.indexOf(fontScale);
  if (idx > 0) {
    fontScale = FONT_SCALES[idx - 1];
    applyFontScale(true);
  }
});
$('fontPlusBtn').addEventListener('click', () => {
  const idx = FONT_SCALES.indexOf(fontScale);
  if (idx !== -1 && idx < FONT_SCALES.length - 1) {
    fontScale = FONT_SCALES[idx + 1];
    applyFontScale(true);
  }
});
applyFontScale(false);

function isLocked(stateObj) {
  return Boolean(stateObj.isDownloading || stateObj.isTaskBusy);
}

/** 有下载/排队任务（或抓 Cookie 中）禁止切换平台；全部完成或全部暂停后允许切换 */
function isPlatformSwitchLocked() {
  if (isLocked(state) || state.cookieFetching) return true;
  return linkList.getRowsData().some((r) => r.taskStatus === 'running' || r.taskStatus === 'queued');
}

// ---------- 链接卡片组件 ----------
const rowCallbacks = {
  onDelete(id) {
    const row = linkList.getRowsData().find((r) => r.id === id);
    if (row && (row.taskStatus === 'running' || row.taskStatus === 'queued')) {
      send({ type: 'cancelDownload', id });
    }
    linkList.removeRow(id);
    render();
  },
  onPause(id) {
    send({ type: 'pauseDownload', id });
  },
  onResume(id) {
    const url = linkList.getInputValue(id).trim();
    const dir = state.dir.trim();
    if (!url || !dir) return;
    linkList.setTaskStatus(id, 'queued');
    render();
    send({ type: 'resumeDownload', id, url, dir, proxy: state.proxy });
  },
  onRetry(id) {
    const url = linkList.getInputValue(id).trim();
    const dir = state.dir.trim();
    if (!url || !dir) return;
    linkList.updateTaskInfo(id, { percent: 0, sizeText: '', speedText: '', errorText: '' });
    linkList.setTaskStatus(id, 'running');
    render();
    send({ type: 'retryOne', id, url, dir, proxy: state.proxy });
  },
};

const linkList = createLinkList($('linksContainer'), rowCallbacks);

// 首次 render 之前先从持久化快照恢复上次队列（避免空队列快照覆盖磁盘记录）
let queueReadyToPersist = false;
let persistTimer = null;

function persistQueueNow() {
  if (!queueReadyToPersist) return;
  const items = linkList.getSnapshot();
  platformCache[state.platform].queueSnapshot = items;
  send({ type: 'saveQueueSnapshot', platform: state.platform, items });
}

function schedulePersistQueue() {
  if (!queueReadyToPersist || persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persistQueueNow();
  }, 1000);
}

if (Array.isArray(platformCache[state.platform].queueSnapshot) && platformCache[state.platform].queueSnapshot.length > 0) {
  linkList.restoreRows(platformCache[state.platform].queueSnapshot, INIT.backendTaskStates || {});
}
queueReadyToPersist = true;
window.addEventListener('beforeunload', persistQueueNow);

// ---------- 平台切换 ----------
function cacheCurrentPlatformState() {
  const c = platformCache[state.platform];
  c.dir = state.dir;
  c.proxy = state.proxy;
  c.env = state.env;
  c.envOk = state.envOk;
  c.verifyResult = state.verifyResult;
  c.queueSnapshot = linkList.getSnapshot();
}

function applyCachedPlatform(p) {
  const b = buildStateForPlatform(p);
  Object.assign(state, b, {
    isDownloading: false,
    isTaskBusy: false,
    cookieFetching: false,
    envChecking: false,
  });
}

function switchPlatformTo(next) {
  if (next !== 'bilibili' && next !== 'youtube') return;
  if (next === state.platform || isPlatformSwitchLocked()) return;

  // 先把当前平台队列快照同步给后端缓存与磁盘，再清空 DOM 恢复目标平台队列
  cacheCurrentPlatformState();
  clearTimeout(persistTimer);
  persistTimer = null;
  send({ type: 'saveQueueSnapshot', platform: state.platform, items: platformCache[state.platform].queueSnapshot });
  send({ type: 'switchPlatform', platform: next });

  state.platform = next;
  applyCachedPlatform(next);
  if (!state.env || Object.keys(state.env).length === 0 || !state.env.checked) state.envChecking = true;

  linkList.clear();
  const snap = platformCache[next].queueSnapshot || [];
  if (snap.length > 0) linkList.restoreRows(snap, {});

  $('cookieInput').value = '';
  setState({ cdpStatus: { text: t('status.cdpPrefix') + t('msg.switchedCtx', { engine: next === 'youtube' ? 'yt-dlp' : 'Lux' }), tone: '' } });
}

// ---------- 语言切换（中文 / English，默认中文，持久化到后端 workspaceState） ----------
function applyLocalLanguage(lang) {
  setLang(lang === 'en' ? 'en' : 'zh');
  document.documentElement.lang = getLang() === 'en' ? 'en' : 'zh-CN';
  const c = platformCache[state.platform];
  state.verifyLine = rules.formatVerifyLine(c ? c.verify : { tested: false });
  state.summaryText = rules.formatSummaryText(c ? c.summary : { saved: false });
  state.cookieLine = state.cookieSaved ? { text: t('cookie.connected'), tone: 'ok' } : { text: t('cookie.disconnected'), tone: '' };
  applyStaticI18n();
}

function switchLanguage(lang) {
  const next = lang === 'en' ? 'en' : 'zh';
  if (next === getLang()) return;
  applyLocalLanguage(next);
  render();
  send({ type: 'setLanguage', lang: next });
}

$('langZhBtn').addEventListener('click', () => switchLanguage('zh'));
$('langEnBtn').addEventListener('click', () => switchLanguage('en'));

document.querySelectorAll('.platform-tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchPlatformTo(btn.dataset.platform));
});

// ---------- 声明式统一渲染函数 ----------
function render() {
  const locked = isLocked(state);
  const dirText = state.dir.trim();
  const isYt = state.platform === 'youtube';
  const ui = getPlatformUi(state.platform);

  $('langZhBtn').classList.toggle('active', getLang() === 'zh');
  $('langEnBtn').classList.toggle('active', getLang() === 'en');

  // 平台切换 Tab：运行/排队/抓 Cookie 中禁用，其余空闲或暂停状态可切换
  const switchLocked = isPlatformSwitchLocked();
  document.querySelectorAll('.platform-tab-btn').forEach((btn) => {
    const active = btn.dataset.platform === state.platform;
    btn.classList.toggle('active', active);
    btn.disabled = switchLocked;
    btn.title = switchLocked ? t('msg.switchLockedTip') : (active ? t('msg.tabCurrentTip') : t('msg.tabSwitchTip'));
  });

  $('siteSubtitle').textContent = ui.subtitle;
  $('cookieManualHint').textContent = ui.manualHint;
  $('cookieInput').placeholder = ui.cookiePlaceholder;
  $('copyLux').textContent = ui.copyBtnText;
  $('quickLinkInput').placeholder = ui.linkPlaceholder;
  $('proxyWrap').style.display = isYt ? 'block' : 'none';
  if ($('proxyInput').value !== state.proxy && document.activeElement !== $('proxyInput')) {
    $('proxyInput').value = state.proxy;
  }

  $('cookieGate').disabled = !state.cookieSaved;
  $('dirGate') && ($('dirGate').disabled = !dirText || !state.cookieSaved);
  $('dirPathInput').disabled = locked || !state.cookieSaved;
  $('openDirBtn').disabled = !dirText || !state.cookieSaved;
  $('chooseDir').disabled = locked || state.isChoosingDir || !state.cookieSaved;
  $('addLinkBtn').disabled = locked || !dirText || !state.cookieSaved;
  $('quickLinkInput').disabled = locked || !dirText || !state.cookieSaved;
  $('chooseDirLabel').textContent = state.isChoosingDir ? t('ui.choosingDir') : t('ui.chooseDir');
  $('dirSpin').style.display = state.isChoosingDir ? 'inline-block' : 'none';
  if ($('dirPathInput').value !== state.dir) $('dirPathInput').value = state.dir;

  if (state.cookieFetching) {
    $('stSaved').textContent = t('cookie.fetching');
    $('stSaved').className = '';
    $('stVerify').textContent = t('cookie.fetchingSub');
    $('stVerify').className = 'cookie-sub';
    $('cookieBadge').textContent = '● LOADING';
    $('cookieBadge').style.color = '#38bdf8';
    $('cookieStateBox').classList.remove('not-connected');
    if ($('cookieStateIcon').dataset.mode !== 'loading') {
      $('cookieStateIcon').dataset.mode = 'loading';
      $('cookieStateIcon').replaceChildren(cookieSpinNode);
    }
  } else {
    $('stSaved').textContent = state.cookieLine.text;
    $('stSaved').className = state.cookieLine.tone;
    $('cookieBadge').textContent = state.cookieSaved ? '● CONNECTED' : '○ OFFLINE';
    $('cookieBadge').style.color = state.cookieSaved ? '#34d399' : '#7d8590';
    $('cookieStateBox').classList.toggle('not-connected', !state.cookieSaved);
    if ($('cookieStateIcon').dataset.mode !== 'icon') {
      $('cookieStateIcon').dataset.mode = 'icon';
    }
    $('cookieStateIcon').textContent = state.cookieSaved ? '✓' : '○';
  }
  $('stVerify').textContent = state.verifyLine.text;
  $('stVerify').className = state.verifyLine.tone;

  // 运行环境状态行
  $('envLabel1').textContent = state.envLabel1;
  $('envLabel2').textContent = state.envLabel2;
  $('envRow3').style.display = isYt ? 'flex' : 'none';
  goLine.render(state.envChecking ? { text: t('ui.checking'), loading: true } : state.envGoLine);
  luxLine.render(state.envChecking ? { text: t('ui.checking'), loading: true } : state.envLuxLine);
  ffmpegLine.render(state.envChecking ? { text: t('ui.checking'), loading: true } : state.envFfmpegLine);
  $('recheckEnvBtn').disabled = state.envChecking;
  $('recheckSpin').style.display = state.envChecking ? 'inline-block' : 'none';
  $('recheckLabel').textContent = state.envChecking ? t('ui.rechecking') : t('ui.recheck');

  // 环境卡片底部：全局升级按钮（下载/排队/升级进行中禁用）
  const up = state.toolUpgrade || { running: false, text: '', ok: true };
  const upDisabled = locked || Boolean(up.running);
  $('upgradeLuxBtn').style.display = isYt ? 'none' : 'inline-block';
  $('upgradeGoBtn').style.display = isYt ? 'none' : 'inline-block';
  $('upgradeYtDlpBtn').style.display = isYt ? 'inline-block' : 'none';
  $('upgradeFfmpegBtn').style.display = isYt ? 'inline-block' : 'none';
  $('upgradePythonBtn').style.display = isYt ? 'inline-block' : 'none';

  const envObj = state.env || {};
  $('upgradeLuxBtn').textContent = envObj.luxInstalled ? t('ui.upgradeLux') : t('ui.installLux');
  $('upgradeGoBtn').textContent = envObj.goInstalled ? t('ui.upgradeGo') : t('ui.installGo');
  $('upgradeYtDlpBtn').textContent = envObj.ytDlpInstalled ? t('ui.upgradeYtDlp') : t('ui.installYtDlp');
  $('upgradePythonBtn').textContent = envObj.pythonInstalled ? t('ui.upgradePython') : t('ui.installPython');
  $('upgradeFfmpegBtn').textContent = envObj.ffmpegInstalled ? t('ui.upgradeFfmpeg') : t('ui.installFfmpeg');

  const defaultTitles = {
    upgradeLuxBtn: t('ui.upLuxTitle'),
    upgradeGoBtn: t('ui.upGoTitle'),
    upgradeYtDlpBtn: t('ui.upYtDlpTitle'),
    upgradeFfmpegBtn: t('ui.upFfmpegTitle'),
    upgradePythonBtn: t('ui.upPythonTitle'),
  };
  for (const id of ['upgradeLuxBtn', 'upgradeGoBtn', 'upgradeYtDlpBtn', 'upgradeFfmpegBtn', 'upgradePythonBtn']) {
    $(id).disabled = upDisabled;
    $(id).title = locked ? t('ui.upgradeLockedTitle') : defaultTitles[id];
  }
  $('toolUpgradeStatus').style.display = up.text ? 'block' : 'none';
  $('toolUpgradeStatus').className = 'tool-upgrade-status' + (up.text ? (up.ok === false ? ' err' : up.running ? '' : ' ok') : '');
  $('toolUpgradeStatus').textContent = up.text || '';

  $('status').textContent = state.summaryText;
  $('verifyResult').textContent = state.verifyResult.text;
  $('verifyResult').className = state.verifyResult.tone;
  $('cdpStatus').textContent = state.cdpStatus.text;
  $('cdpStatus').className = state.cdpStatus.tone || '';

  // 链接列表视图派生
  const rowsData = linkList.getRowsData();
  const { views, canDownload } = rules.computeLinksView(rowsData, {
    platform: state.platform,
    envOk: state.envOk,
    busy: locked,
    locked,
  });

  linkList.renderViews(views.map((v) => ({ ...v, platform: state.platform, locked: locked || !state.cookieSaved })));
  $('downloadBtn').disabled = !canDownload || !state.cookieSaved || !dirText;

  const rowIds = linkList.getRowIds();
  $('emptyQueueTip').style.display = rowIds.length === 0 ? 'block' : 'none';
  $('queueCountLabel').textContent = t('ui.taskCount', { n: rowIds.length });
  $('clearQueueBtn').disabled = rowIds.length === 0;

  const hasActiveRows = rowsData.some((r) => r.taskStatus === 'running' || r.taskStatus === 'queued');
  $('pauseAllBtn').disabled = !hasActiveRows;
  schedulePersistQueue();
}

function setState(patch) {
  Object.assign(state, patch);
  render();
}

function startToolUpgrade(tool) {
  if (isLocked(state) || (state.toolUpgrade && state.toolUpgrade.running)) return;
  setState({ toolUpgrade: { tool, running: true, ok: true, text: t('ui.upgradeWaitingConfirm') } });
  send({ type: 'upgradeTool', tool });
}

function postCdpStatusLocal(text, ok) {
  setState({ cdpStatus: { text: t('status.cdpPrefix') + text, tone: ok ? 'ok' : '' } });
}

// ---------- 声明式按钮命令绑定表 ----------
const COMMAND_BINDINGS = [
  ['launchCdp', 'click', () => send({ type: 'launchCdp' })],
  ['fetchNow', 'click', () => {
    if (state.cookieFetching) return;
    setState({ cookieFetching: true, cookieSaved: false });
    send({ type: 'fetchNow' });
  }],
  ['importFile', 'click', () => send({ type: 'importCookieFile' })],
  ['stopPoll', 'click', () => send({ type: 'stopPoll' })],
  ['verifySaved', 'click', () => send({ type: 'verifySaved' })],
  ['copyLux', 'click', () => send({ type: 'copyLux' })],
  ['clearCookie', 'click', () => send({ type: 'clear' })],
  ['upgradeLuxBtn', 'click', () => startToolUpgrade('lux')],
  ['upgradeGoBtn', 'click', () => startToolUpgrade('go')],
  ['upgradePythonBtn', 'click', () => startToolUpgrade('python')],
  ['upgradeYtDlpBtn', 'click', () => startToolUpgrade('ytdlp')],
  ['upgradeFfmpegBtn', 'click', () => startToolUpgrade('ffmpeg')],
  ['recheckEnvBtn', 'click', () => {
    setState({ envChecking: true });
    send({ type: 'recheckEnv' });
  }],
  ['openDirBtn', 'click', () => {
    const dir = state.dir.trim();
    if (dir) send({ type: 'openDir', dir });
  }],
  ['chooseDir', 'click', () => {
    if (isLocked(state)) return;
    setState({ isChoosingDir: true, cdpStatus: { text: t('status.cdpPrefix') + t('msg.dirReq'), tone: '' } });
    send({ type: 'chooseDir', currentDir: state.dir.trim() });
    clearTimeout(chooseDirFallbackTimer);
    chooseDirFallbackTimer = setTimeout(() => setState({ isChoosingDir: false }), 15000);
  }],
  ['addLinkBtn', 'click', () => {
    addFromQuickInput();
  }],
  ['pauseAllBtn', 'click', () => {
    linkList.getRowsData().forEach((r) => {
      if (r.taskStatus === 'running' || r.taskStatus === 'queued') linkList.setTaskStatus(r.id, 'paused');
    });
    setState({ isDownloading: false, isTaskBusy: false });
    send({ type: 'pauseAllDownloads' });
  }],
  ['clearQueueBtn', 'click', () => {
    if (linkList.getRowIds().length === 0) return;
    send({ type: 'requestClearQueue' });
  }],
  ['downloadBtn', 'click', () => {
    const rows = linkList.getRowsData();
    const dir = state.dir.trim();
    const urls = rows.map((r) => r.value.trim());
    if (!dir || rows.length === 0 || !urls.every((u) => rules.isValidUrlForPlatform(u, state.platform))) return;

    // 已完成的 done 项自动跳过不再入队（避免先闪一下加载再变回已完成）；暂停项保留原进度位置等待续传
    const pending = rows.filter((r) => r.taskStatus !== 'done' && r.taskStatus !== 'running' && r.taskStatus !== 'queued');
    if (pending.length === 0) {
      postCdpStatusLocal(t('msg.startSkipped'), true);
      return;
    }
    pending.forEach((r) => {
      linkList.updateTaskInfo(r.id, { errorText: '' });
      linkList.setTaskStatus(r.id, 'queued');
    });
    setState({ isDownloading: true });
    send({ type: 'download', items: pending.map((r) => ({ id: r.id, url: r.value.trim() })), dir, proxy: state.proxy });
  }],
];

for (const [id, eventName, handler] of COMMAND_BINDINGS) {
  const el = $(id);
  if (el) el.addEventListener(eventName, handler);
}

// 多行输入框高度自适应
function resizeQuickInput() {
  const el = $('quickLinkInput');
  el.style.height = 'auto';
  el.style.height = Math.min(110, Math.max(38, el.scrollHeight)) + 'px';
}

let dedupeHideTimer = null;

function showDedupeNotice() {
  const el = $('dedupeNotice');
  clearTimeout(dedupeHideTimer);
  el.classList.remove('blinking');
  el.style.display = 'block';
  void el.offsetWidth;
  el.classList.add('blinking');
  dedupeHideTimer = setTimeout(() => {
    el.style.display = 'none';
    el.classList.remove('blinking');
  }, 5 * 600 + 100);
}

function addFromQuickInput() {
  if (isLocked(state)) return;
  const input = $('quickLinkInput');
  const lines = rules.parseLinkInput(input.value);
  if (lines.length === 0) {
    input.focus();
    return;
  }
  const existing = linkList.getRowsData().map((r) => r.value);
  const { toAdd, hasDuplicate } = rules.dedupeLinks(lines, existing);
  for (const line of toAdd) {
    linkList.addRow(line);
  }
  input.value = '';
  resizeQuickInput();
  render();
  if (hasDuplicate) showDedupeNotice();
  input.focus();
}

$('quickLinkInput').addEventListener('input', resizeQuickInput);
$('quickLinkInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    addFromQuickInput();
  }
});

// ---------- 输入事件 ----------
$('cookieInput').addEventListener('input', () => {
  clearTimeout(pasteTimer);
  pasteTimer = setTimeout(() => {
    const cookie = $('cookieInput').value.trim();
    if (rules.isPasteCookieReady(cookie)) {
      setState({ verifyResult: { ...state.verifyResult, text: t('msg.verifyingPaste') } });
      send({ type: 'saveAndVerify', cookie });
    }
  }, 800);
});

$('dirPathInput').addEventListener('input', () => {
  state.dir = $('dirPathInput').value;
  platformCache[state.platform].dir = state.dir;
  render();
});

$('dirPathInput').addEventListener('change', () => {
  const dir = $('dirPathInput').value.trim();
  state.dir = dir;
  platformCache[state.platform].dir = dir;
  send({ type: 'saveDir', dir });
});

$('proxyInput').addEventListener('input', () => {
  state.proxy = $('proxyInput').value;
  platformCache.youtube.proxy = state.proxy;
  clearTimeout(proxySaveTimer);
  proxySaveTimer = setTimeout(() => {
    send({ type: 'saveProxy', proxy: state.proxy });
  }, 500);
});

$('proxyInput').addEventListener('change', () => {
  clearTimeout(proxySaveTimer);
  send({ type: 'saveProxy', proxy: $('proxyInput').value });
});

// ---------- Cookie Tab 切换（只绑定 #cookieTabs 内的 Tab） ----------
document.querySelectorAll('#cookieTabs .tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#cookieTabs .tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    $('panel-' + btn.dataset.tab).classList.add('active');
  });
});

// ---------- 声明式后端消息路由表 ----------
const messageHandlers = {
  summary(msg) {
    const p = msg.platform || state.platform;
    const s = msg.summary || { saved: false };
    const c = platformCache[p];
    if (c) {
      c.summary = s;
      if (msg.verify) c.verify = msg.verify;
    }
    if (p !== state.platform) return;
    const verifyLine = rules.formatVerifyLine(msg.verify);
    setState({
      cookieSaved: s.saved,
      cookieLine: s.saved ? { text: t('cookie.connected'), tone: 'ok' } : { text: t('cookie.disconnected'), tone: '' },
      summaryText: rules.formatSummaryText(s),
      verifyLine,
    });
  },
  platformSwitched(msg) {
    if (!msg.platform) return;
    const p = msg.platform;
    platformCache[p] = {
      ...platformCache[p],
      dir: msg.dir || '',
      proxy: msg.proxy || '',
      env: msg.env || {},
      envOk: Boolean(msg.envOk),
      summary: msg.summary || { saved: false },
      verify: msg.verify || { tested: false },
    };
    if (p !== state.platform) return;
    const summary = msg.summary || { saved: false };
    setState({
      ...buildStateForPlatform(p),
      envChecking: false,
      verifyLine: rules.formatVerifyLine(msg.verify),
      summaryText: rules.formatSummaryText(summary),
      cookieSaved: Boolean(summary.saved),
    });
  },
  platformSwitchRejected(msg) {
    // 后端仍有任务未完全退出导致拒绝切换：若当前页已切走则恢复原平台上下文
    if (msg.platform && msg.platform !== state.platform) {
      state.platform = msg.platform;
      applyCachedPlatform(msg.platform);
      linkList.clear();
      const snap = platformCache[msg.platform].queueSnapshot || [];
      if (snap.length) linkList.restoreRows(snap, {});
    }
    postCdpStatusLocal(t('msg.waitStop'));
  },
  cdpStatus(msg) {
    if (msg.platform && msg.platform !== state.platform) return;
    setState({ cdpStatus: { text: t('status.cdpPrefix') + msg.text, tone: msg.ok ? 'ok' : '' } });
  },
  languageChanged(msg) {
    if (!msg.lang || msg.lang === getLang()) return;
    applyLocalLanguage(msg.lang);
    render();
  },
  fetchCookieDone(msg) {
    if (msg.platform && msg.platform !== state.platform) return;
    setState({ cookieFetching: false });
  },
  dirSelected(msg) {
    if (msg.platform && msg.platform !== state.platform) return;
    platformCache[state.platform].dir = msg.dir || '';
    setState({ dir: msg.dir });
  },
  dirChoosing(msg) {
    if (msg.platform && msg.platform !== state.platform) return;
    setState({ isChoosingDir: true });
  },
  dirChooseDone(msg) {
    if (msg.platform && msg.platform !== state.platform) return;
    setState({ isChoosingDir: false });
    if (msg.message) postCdpStatusLocal(msg.message, Boolean(msg.ok));
  },
  downloadStart(msg) {
    if (msg.platform && msg.platform !== state.platform) return;
    setState({ isDownloading: true });
  },
  downloadFormat(msg) {
    if (msg.platform && msg.platform !== state.platform) return;
    linkList.getRowsData().filter((r) => r.taskStatus === 'running').forEach((r) => {
      linkList.updateTaskInfo(r.id, { formatText: msg.formatText || '', formatTag: msg.formatTag });
    });
    render();
  },
  downloadUpdate() {
    // 行级进度由 itemStatus 消息逐行驱动
  },
  downloadEnd(msg) {
    if (msg.platform && msg.platform !== state.platform) return;
    setState({ isDownloading: false, isTaskBusy: false });
  },
  downloadBusyState(msg) {
    setState({ isTaskBusy: Boolean(msg.busy) });
  },
  queueCleared(msg) {
    if (msg.platform && msg.platform !== state.platform) return;
    linkList.clear();
    platformCache[state.platform].queueSnapshot = [];
    setState({ isDownloading: false, isTaskBusy: false });
  },
  toolUpgradeState(msg) {
    setState({ toolUpgrade: { tool: msg.tool || '', running: Boolean(msg.running), text: msg.text || '', ok: msg.ok !== false } });
  },
  envChecking(msg) {
    if (msg.platform && msg.platform !== state.platform) return;
    setState({ envChecking: true });
  },
  envStatus(msg) {
    const env = msg.env || {};
    const p = msg.platform || env.platform || state.platform;
    if (platformCache[p]) {
      platformCache[p].env = env;
      platformCache[p].envOk = rules.formatEnvOk(p, env);
    }
    if (p !== state.platform) return;
    setState({
      env,
      envChecking: false,
      envOk: rules.formatEnvOk(p, env),
      ...envLinesFor(p, env),
    });
  },
  itemStatus(msg) {
    if (msg.platform && msg.platform !== state.platform) return;
    linkList.setTaskStatus(msg.id, msg.status);
    linkList.updateTaskInfo(msg.id, {
      percent: msg.percent,
      speedText: msg.speedText,
      sizeText: msg.sizeText,
      videoTitle: msg.videoTitle,
      formatText: msg.formatText,
      stageText: msg.stageText,
      errorText: msg.errorText,
    });
    render();
  },
  verifyResult(msg) {
    if (msg.platform && msg.platform !== state.platform) return;
    const vr = rules.formatVerifyResultText(msg);
    if (platformCache[state.platform]) platformCache[state.platform].verifyResult = vr;
    setState({ verifyResult: vr });
  },
};

window.addEventListener('message', (e) => {
  const msg = e.data;
  if (!msg || typeof msg.type !== 'string') return;
  const handler = messageHandlers[msg.type];
  if (handler) handler(msg);
});

// 首次渲染同步初始状态
applyStaticI18n();
render();
send({ type: 'ready' });
