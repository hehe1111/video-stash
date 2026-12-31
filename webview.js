/**
 * Webview 主入口（ES Module，声明式单向数据流）
 * 数据流：用户事件 / 后端消息 -> 更新 state（同步 render）-> 统一把 state 映射到各组件视图模型
 */
import * as rules from './src/webview/rules.js';
import { createStatusLine, createLinkList } from './src/webview/components.js';
import { spinner } from './src/webview/dom.js';

const vscode = acquireVsCodeApi();
const $ = (id) => document.getElementById(id);
const send = (msg) => vscode.postMessage(msg);
const INIT = window.__INIT_STATE__ || {};

// ---------- 组件实例 ----------
const goLine = createStatusLine($('stGo'));
const luxLine = createStatusLine($('stLux'));
const cookieSpinNode = spinner({ style: { marginRight: '0', width: '16px', height: '16px', borderWidth: '2.5px', borderColor: '#34d399', borderRightColor: 'transparent' } });

// ---------- 单一视图状态树 ----------
const initSummary = INIT.summary || { saved: false };
const state = {
  cookieSaved: Boolean(initSummary.saved),
  cookieLine: initSummary.saved
    ? { text: 'Cookie 已连接', tone: 'ok' }
    : { text: 'Cookie 未连接', tone: '' },
  verifyLine: INIT.verifyLine || { text: '验证状态：尚未测试', tone: '' },
  summaryText: rules.formatSummaryText(initSummary),
  verifyResult: { text: '尚未验证', tone: '' },
  cdpStatus: { text: 'CDP 状态：未连接', tone: '' },
  envChecking: false,
  envGoLine: rules.formatEnvGoLine(INIT.env || {}),
  envLuxLine: rules.formatEnvLuxLine(INIT.env || {}),
  envOk: Boolean(INIT.envOk),
  dir: INIT.dir || '',
  isChoosingDir: false,
  isDownloading: false,
  isTaskBusy: false,
  cookieFetching: false,
};

let pasteTimer = null;
let chooseDirFallbackTimer = null;

if ($('versionTag') && INIT.version) $('versionTag').textContent = 'v' + INIT.version;

// ---------- 全局字体大小缩放（等比缩放并补偿视口高度保持内部滚动） ----------
// 最小档位锁在 1.0（默认字号），不允许调到比默认更小，避免文字太小看不清
const FONT_SCALES = [1.0, 1.1, 1.2, 1.3, 1.4, 1.5];
let fontScale = FONT_SCALES.includes(INIT.fontScale) && INIT.fontScale >= 1.0 ? INIT.fontScale : 1.0;

function applyFontScale(persist) {
  document.body.style.zoom = String(fontScale);
  // 用 minHeight 而非固定 height 补偿缩放：空间充足时铺满一屏由队列内部滚动；窗口过矮时允许外层滚动不截断左列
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

// ---------- 链接卡片组件（队列只读，事件回调只更新状态并触发 render） ----------
const rowCallbacks = {
  onDelete(id) {
    // 运行中或排队中的行删除时，先通知后端取消对应任务，再移除卡片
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
    send({ type: 'resumeDownload', id, url, dir });
  },
  onRetry(id) {
    const url = linkList.getInputValue(id).trim();
    const dir = state.dir.trim();
    if (!url || !dir) return;
    linkList.updateTaskInfo(id, { percent: 0, sizeText: '', speedText: '' });
    linkList.setTaskStatus(id, 'running');
    render();
    send({ type: 'retryOne', id, url, dir });
  },
};

const linkList = createLinkList($('linksContainer'), rowCallbacks);

// 首次 render 之前先从持久化快照恢复上次队列（避免空队列快照覆盖磁盘记录）
let queueReadyToPersist = false;
let persistTimer = null;

function persistQueueNow() {
  if (!queueReadyToPersist) return;
  send({ type: 'saveQueueSnapshot', items: linkList.getSnapshot() });
}

function schedulePersistQueue() {
  if (!queueReadyToPersist || persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persistQueueNow();
  }, 1000);
}

if (Array.isArray(INIT.queueSnapshot) && INIT.queueSnapshot.length > 0) {
  linkList.restoreRows(INIT.queueSnapshot, INIT.backendTaskStates || {});
}
queueReadyToPersist = true;
window.addEventListener('beforeunload', persistQueueNow);

// ---------- 声明式统一渲染函数：state -> 所有组件 ----------
function render() {
  const locked = isLocked(state);
  const dirText = state.dir.trim();

  // Cookie 未连接时下方目录与队列区全禁用
  $('cookieGate').disabled = !state.cookieSaved;
  $('dirGate') && ($('dirGate').disabled = !dirText || !state.cookieSaved);
  $('dirPathInput').disabled = locked || !state.cookieSaved;
  $('openDirBtn').disabled = !dirText || !state.cookieSaved;
  $('chooseDir').disabled = locked || state.isChoosingDir || !state.cookieSaved;
  $('addLinkBtn').disabled = locked || !dirText || !state.cookieSaved;
  $('quickLinkInput').disabled = locked || !dirText || !state.cookieSaved;
  $('chooseDirLabel').textContent = state.isChoosingDir ? '正在打开…' : '选择保存目录';
  $('dirSpin').style.display = state.isChoosingDir ? 'inline-block' : 'none';
  if ($('dirPathInput').value !== state.dir) $('dirPathInput').value = state.dir;

  // Cookie 连接状态展示（抓取中显示 loading，完成后恢复已连接/已登录验证文案）
  if (state.cookieFetching) {
    $('stSaved').textContent = '正在抓取 Cookie…';
    $('stSaved').className = '';
    $('stVerify').textContent = '清除旧 Cookie 并重新获取验证中';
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
  goLine.render(state.envChecking ? { text: '正在检测…', loading: true } : state.envGoLine);
  luxLine.render(state.envChecking ? { text: '正在检测…', loading: true } : state.envLuxLine);
  $('recheckEnvBtn').disabled = state.envChecking;
  $('recheckSpin').style.display = state.envChecking ? 'inline-block' : 'none';
  $('recheckLabel').textContent = state.envChecking ? '检测中…' : '重新检测 ↻';

  // 详情输出与全局 CDP 状态小字
  $('status').textContent = state.summaryText;
  $('verifyResult').textContent = state.verifyResult.text;
  $('verifyResult').className = state.verifyResult.tone;
  $('cdpStatus').textContent = state.cdpStatus.text;
  $('cdpStatus').className = state.cdpStatus.tone || '';

  // 链接列表视图派生
  const rowsData = linkList.getRowsData();
  const { views, canDownload } = rules.computeLinksView(rowsData, {
    envOk: state.envOk,
    busy: isLocked(state),
    locked,
  });

  linkList.renderViews(views.map((v) => ({ ...v, locked: locked || !state.cookieSaved })));
  $('downloadBtn').disabled = !canDownload || !state.cookieSaved || !dirText;

  const rowIds = linkList.getRowIds();
  $('emptyQueueTip').style.display = rowIds.length === 0 ? 'block' : 'none';
  $('queueCountLabel').textContent = rowIds.length + ' 个任务';
  $('clearQueueBtn').disabled = rowIds.length === 0;

  // 批量控制按钮：全部开始 / 全部暂停 / 清空队列（常显，按可用性置灰）
  const startableCount = rowsData.filter((r) => r.taskStatus !== 'done' && r.taskStatus !== 'running' && r.taskStatus !== 'queued').length;
  const hasActiveRows = rowsData.some((r) => r.taskStatus === 'running' || r.taskStatus === 'queued');
  $('startAllBtn').disabled = startableCount === 0 || !state.cookieSaved || !dirText;
  $('pauseAllBtn').disabled = !hasActiveRows;
  schedulePersistQueue();
}

function setState(patch) {
  Object.assign(state, patch);
  render();
}

function postCdpStatusLocal(text, ok) {
  setState({ cdpStatus: { text: 'CDP 状态：' + text, tone: ok ? 'ok' : '' } });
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
  ['recheckEnvBtn', 'click', () => {
    // 仅切换环境行 loading 显示，不清零 envOk，避免下载按钮闪禁用造成视觉跳动
    setState({ envChecking: true });
    send({ type: 'recheckEnv' });
  }],
  ['openDirBtn', 'click', () => {
    const dir = state.dir.trim();
    if (dir) send({ type: 'openDir', dir });
  }],
  ['chooseDir', 'click', () => {
    if (isLocked(state)) return;
    setState({ isChoosingDir: true, cdpStatus: { text: 'CDP 状态：已点击选择目录，正在请求打开系统目录窗口…（若未看到弹窗，请按 Alt+Tab 查看是否被其他窗口遮挡）', tone: '' } });
    send({ type: 'chooseDir', currentDir: state.dir.trim() });
    clearTimeout(chooseDirFallbackTimer);
    chooseDirFallbackTimer = setTimeout(() => setState({ isChoosingDir: false }), 15000);
  }],
  ['addLinkBtn', 'click', () => {
    addFromQuickInput();
  }],
  ['startAllBtn', 'click', () => {
    // 所有非完成且未在运行/排队的任务入全局串行队列下载（复用批量 download 消息）
    const rows = linkList.getRowsData().filter((r) => r.taskStatus !== 'done' && r.taskStatus !== 'running' && r.taskStatus !== 'queued');
    const dir = state.dir.trim();
    if (rows.length === 0 || !dir || !state.cookieSaved) return;
    rows.forEach((r) => linkList.setTaskStatus(r.id, 'queued'));
    render();
    send({ type: 'download', items: rows.map((r) => ({ id: r.id, url: r.value.trim() })), dir });
  }],
  ['pauseAllBtn', 'click', () => {
    // 本地立即把运行/排队行切换为已暂停反馈，同时发后端杀停并取消后续排队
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
    if (!dir || rows.length === 0 || !urls.every(rules.isValidBiliUrl)) return;
    rows.forEach((r) => {
      linkList.updateTaskInfo(r.id, { percent: 0 });
      linkList.setTaskStatus(r.id, 'running');
    });
    setState({ isDownloading: true });
    send({ type: 'download', items: rows.map((r) => ({ id: r.id, url: r.value.trim() })), dir });
  }],
];

for (const [id, eventName, handler] of COMMAND_BINDINGS) {
  const el = $(id);
  if (el) el.addEventListener(eventName, handler);
}

// 多行输入框高度自适应（平时紧凑，粘贴多行时展开，添加后收回）
function resizeQuickInput() {
  const el = $('quickLinkInput');
  el.style.height = '40px';
  if (el.value) {
    const nextH = Math.max(40, Math.min(220, el.scrollHeight + 4));
    el.style.height = nextH + 'px';
    el.style.overflowY = el.scrollHeight + 4 > 220 ? 'auto' : 'hidden';
  } else {
    el.style.overflowY = 'hidden';
  }
}

let dedupeHideTimer = null;

// 去重提示：显示并闪烁 5 下（每次 0.6s，共 3s），随后自动隐藏
function showDedupeNotice() {
  const el = $('dedupeNotice');
  clearTimeout(dedupeHideTimer);
  el.classList.remove('blinking');
  el.style.display = 'block';
  // 强制 reflow 确保连续触发时动画重新从第 1 下开始
  void el.offsetWidth;
  el.classList.add('blinking');
  dedupeHideTimer = setTimeout(() => {
    el.style.display = 'none';
    el.classList.remove('blinking');
  }, 5 * 600 + 100);
}

// 唯一添加入口：上方多行输入框，按换行拆成多个任务加入队列（先去重：重复的去掉并提示）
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
  // 普通回车正常换行；Ctrl+Enter 快捷添加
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
      setState({ verifyResult: { ...state.verifyResult, text: '正在验证粘贴的 Cookie…' } });
      send({ type: 'saveAndVerify', cookie });
    }
  }, 800);
});

$('dirPathInput').addEventListener('input', () => {
  setState({ dir: $('dirPathInput').value });
});

$('dirPathInput').addEventListener('change', () => {
  const dir = $('dirPathInput').value.trim();
  setState({ dir: $('dirPathInput').value });
  send({ type: 'saveDir', dir });
});

// ---------- Tab 切换 ----------
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    $('panel-' + btn.dataset.tab).classList.add('active');
  });
});

// ---------- 声明式后端消息路由表 ----------
const messageHandlers = {
  summary(msg) {
    const s = msg.summary || { saved: false };
    const verifyLine = rules.formatVerifyLine(msg.verify);
    setState({
      cookieSaved: s.saved,
      cookieLine: s.saved ? { text: 'Cookie 已连接', tone: 'ok' } : { text: 'Cookie 未连接', tone: '' },
      summaryText: rules.formatSummaryText(s),
      verifyLine,
    });
  },
  cdpStatus(msg) {
    setState({ cdpStatus: { text: 'CDP 状态：' + msg.text, tone: msg.ok ? 'ok' : '' } });
  },
  fetchCookieDone() {
    setState({ cookieFetching: false });
  },
  dirSelected(msg) {
    setState({ dir: msg.dir });
  },
  dirChoosing() {
    setState({ isChoosingDir: true });
  },
  dirChooseDone(msg) {
    setState({ isChoosingDir: false });
    if (msg.message) postCdpStatusLocal(msg.message, Boolean(msg.ok));
  },
  downloadStart() {
    setState({ isDownloading: true });
  },
  downloadFormat(msg) {
    // 只把解析出的格式显示到当前正在下载（running）的行卡片上，不串到排队中的卡片
    linkList.getRowsData().filter((r) => r.taskStatus === 'running').forEach((r) => {
      linkList.updateTaskInfo(r.id, { formatText: msg.formatText || '' });
    });
    render();
  },
  downloadUpdate() {
    // 行级进度由 itemStatus 消息逐行驱动，无需单独日志卡片
  },
  downloadEnd() {
    setState({ isDownloading: false, isTaskBusy: false });
  },
  downloadBusyState(msg) {
    setState({ isTaskBusy: Boolean(msg.busy) });
  },
  queueCleared() {
    linkList.clear();
    setState({ isDownloading: false, isTaskBusy: false });
  },
  envChecking() {
    setState({ envChecking: true });
  },
  envStatus(msg) {
    const env = msg.env || {};
    setState({
      envChecking: false,
      envOk: Boolean(env.goInstalled && env.luxInstalled),
      envGoLine: rules.formatEnvGoLine(env),
      envLuxLine: rules.formatEnvLuxLine(env),
    });
  },
  itemStatus(msg) {
    linkList.setTaskStatus(msg.id, msg.status);
    linkList.updateTaskInfo(msg.id, {
      percent: msg.percent,
      speedText: msg.speedText,
      sizeText: msg.sizeText,
      videoTitle: msg.videoTitle,
      formatText: msg.formatText,
    });
    render();
  },
  verifyResult(msg) {
    setState({ verifyResult: rules.formatVerifyResultText(msg) });
  },
};

window.addEventListener('message', (e) => {
  const msg = e.data;
  if (!msg || typeof msg.type !== 'string') return;
  const handler = messageHandlers[msg.type];
  if (handler) handler(msg);
});

// 首次渲染同步初始状态
render();
send({ type: 'ready' });
