/**
 * Webview 主入口（声明式单向数据流）
 * 数据流：用户事件 / 后端消息 -> 更新 state（同步 render）-> 统一把 state 映射到各组件视图模型
 */
import * as rules from './src/webview/rules.js';
import { createStatusLine, createProgressCard, createLinkList } from './src/webview/components.js';

(function () {
  'use strict';

  const vscode = acquireVsCodeApi();
  const $ = (id) => document.getElementById(id);
  const send = (msg) => vscode.postMessage(msg);
  const INIT = window.__INIT_STATE__ || {};

  const MIN_LEFT = 580;
  const DEFAULT_LEFT = 580;

  // ---------- 组件实例 ----------
  const goLine = createStatusLine($('stGo'));
  const luxLine = createStatusLine($('stLux'));
  const progressCard = createProgressCard({
    card: $('dlProgressCard'),
    title: $('dlProgTitle'),
    format: $('dlProgFormat'),
    fill: $('dlProgFill'),
    pct: $('dlProgPct'),
    meta: $('dlProgMeta'),
  });

  // ---------- 单一视图状态树 ----------
  const initSummary = INIT.summary || { saved: false };
  const state = {
    cookieSaved: Boolean(initSummary.saved),
    cookieLine: initSummary.saved
      ? { text: 'Cookie 状态：✅ 已保存', tone: 'ok' }
      : { text: 'Cookie 状态：❌ 未保存', tone: '' },
    verifyLine: INIT.verifyLine || { text: '验证状态：尚未测试', tone: '' },
    summaryText: rules.formatSummaryText(initSummary),
    verifyResult: { text: $('verifyResult').textContent, tone: $('verifyResult').className },
    cdpStatus: { text: $('cdpStatus').textContent, tone: $('cdpStatus').className },
    envChecking: false,
    envGoLine: rules.formatEnvGoLine(INIT.env || {}),
    envLuxLine: rules.formatEnvLuxLine(INIT.env || {}),
    envOk: Boolean(INIT.envOk),
    dir: INIT.dir || '',
    isChoosingDir: false,
    isDownloading: false,
    isTaskBusy: false,
    progress: { visible: false, title: '准备下载…', formatText: '', percent: 0, percentText: '0%', metaText: '' },
    logText: '暂无下载任务',
  };

  // 一次性瞬态标记：本次 render 由哪个输入框的 blur 触发（render 后即清空）
  let pendingBlurRowId = null;
  let pasteTimer = null;
  let chooseDirFallbackTimer = null;

  function isLocked(stateObj) {
    return Boolean(stateObj.isDownloading || stateObj.isTaskBusy);
  }

  // ---------- 链接行组件（事件回调只更新状态并触发 render） ----------
  const rowCallbacks = {
    onBlur(id) {
      pendingBlurRowId = id;
      render();
    },
    onInput() {
      render();
    },
    onClear(id) {
      linkList.setInputValue(id, '');
      linkList.setErrorShownFlag(id, false);
      render();
      linkList.focusRow(id);
    },
    onDelete(id) {
      linkList.removeRow(id);
      render();
    },
    onCancel(id) {
      // 防连点已在组件内置灰，这里只发消息（等待后端回 cancelled 状态）
      send({ type: 'cancelDownload', id });
    },
    onRetry(id) {
      const url = linkList.getInputValue(id).trim();
      const dir = state.dir.trim();
      if (!url || !dir) return;
      linkList.setTaskStatus(id, 'running');
      state.logText = '';
      state.progress = { ...state.progress, visible: true, title: '正在重试：' + url, percent: 0, percentText: '0%', metaText: '' };
      $('dlLogFold').open = true;
      render();
      send({ type: 'retryOne', id, url, dir });
    },
  };

  const linkList = createLinkList($('linksContainer'), rowCallbacks);

  // ---------- 声明式统一渲染函数：state -> 所有组件 ----------
  function render() {
    const locked = isLocked(state);
    const dirText = state.dir.trim();

    // 左栏门控与控件锁定
    $('cookieGate').disabled = !state.cookieSaved;
    $('dirGate').disabled = !dirText;
    $('openDirBtn').disabled = !dirText;
    $('chooseDir').disabled = locked || state.isChoosingDir;
    $('dirPathInput').disabled = locked;
    $('addLinkBtn').disabled = locked;
    $('chooseDirLabel').textContent = state.isChoosingDir ? '正在打开…' : '选择保存目录';
    $('dirSpin').style.display = state.isChoosingDir ? 'inline-block' : 'none';
    if ($('dirPathInput').value !== state.dir) $('dirPathInput').value = state.dir;

    // 环境与 Cookie 状态行
    goLine.render(state.envChecking ? { text: 'Go 环境：正在重新检测…', loading: true } : state.envGoLine);
    luxLine.render(state.envChecking ? { text: 'Lux 工具：正在重新检测…', loading: true } : state.envLuxLine);
    $('recheckEnvBtn').disabled = state.envChecking;
    $('recheckSpin').style.display = state.envChecking ? 'inline-block' : 'none';
    $('recheckLabel').textContent = state.envChecking ? '检测中…' : '重新检测';

    $('stSaved').textContent = state.cookieLine.text;
    $('stSaved').className = state.cookieLine.tone;
    $('stVerify').textContent = state.verifyLine.text;
    $('stVerify').className = state.verifyLine.tone;

    // 通用状态输出
    $('status').textContent = state.summaryText;
    $('verifyResult').textContent = state.verifyResult.text;
    $('verifyResult').className = state.verifyResult.tone;
    $('cdpStatus').textContent = state.cdpStatus.text;
    $('cdpStatus').className = state.cdpStatus.tone;

    // 进度卡片与日志
    progressCard.render(state.progress);
    $('luxLog').textContent = state.logText;

    // 链接列表视图派生（纯函数计算错误与下载可用态）
    const rowsData = linkList.getRowsData();
    const { views, canDownload } = rules.computeLinksView(rowsData, {
      blurredId: pendingBlurRowId,
      envOk: state.envOk,
      busy: isLocked(state),
      locked,
    });
    pendingBlurRowId = null;

    // 把每行的任务状态合并进视图模型一次性下发
    const taskStatusMap = new Map(rowsData.map((r) => [r.id, r.taskStatus]));
    linkList.renderViews(views.map((v) => ({ ...v, locked, taskStatus: taskStatusMap.get(v.id) || '' })));
    $('downloadBtn').disabled = !canDownload;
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
    ['fetchNow', 'click', () => send({ type: 'fetchNow' })],
    ['importFile', 'click', () => send({ type: 'importCookieFile' })],
    ['stopPoll', 'click', () => send({ type: 'stopPoll' })],
    ['verifySaved', 'click', () => send({ type: 'verifySaved' })],
    ['copyLux', 'click', () => send({ type: 'copyLux' })],
    ['clearCookie', 'click', () => send({ type: 'clear' })],
    ['recheckEnvBtn', 'click', () => {
      setState({ envOk: false, envChecking: true });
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
      linkList.addRow();
      render();
    }],
    ['downloadBtn', 'click', () => {
      const rows = linkList.getRowsData();
      const dir = state.dir.trim();
      const urls = rows.map((r) => r.value.trim());
      if (!dir || rows.length === 0 || !urls.every(rules.isValidBiliUrl)) return;
      rows.forEach((r) => linkList.setTaskStatus(r.id, 'running'));
      setState({
        isDownloading: true,
        logText: '',
        progress: { ...state.progress, visible: true, title: '准备下载…（共 ' + rows.length + ' 个任务）', formatText: '', percent: 0, percentText: '0%', metaText: '' },
      });
      send({ type: 'download', items: rows.map((r) => ({ id: r.id, url: r.value.trim() })), dir });
    }],
  ];

  for (const [id, eventName, handler] of COMMAND_BINDINGS) {
    const el = $(id);
    if (el) el.addEventListener(eventName, handler);
  }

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

  // ---------- 左右分栏拖拽 ----------
  (function setupDivider() {
    const leftCol = document.querySelector('.left-col');
    const divider = $('divider');
    let currentLeftW = Math.max(MIN_LEFT, INIT.leftWidth || DEFAULT_LEFT);

    const applyLeftWidth = (w) => {
      leftCol.style.flex = '0 0 ' + w + 'px';
      divider.title = '左栏宽度: ' + w + 'px（拖拽调整）';
      $('widthTip').textContent = w + 'px';
    };
    applyLeftWidth(currentLeftW);

    divider.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = leftCol.getBoundingClientRect().width;
      divider.classList.add('dragging');
      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'col-resize';

      const onMove = (ev) => {
        const maxLeft = Math.max(MIN_LEFT, window.innerWidth - 420);
        currentLeftW = Math.min(maxLeft, Math.max(MIN_LEFT, Math.round(startW + (ev.clientX - startX))));
        applyLeftWidth(currentLeftW);
        const actualW = Math.round(leftCol.getBoundingClientRect().width);
        divider.title = '左栏宽度: ' + actualW + 'px（拖拽调整）';
        $('widthTip').textContent = actualW + 'px';
      };
      const onUp = () => {
        divider.classList.remove('dragging');
        document.body.style.userSelect = '';
        document.body.style.cursor = '';
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        vscode.setState({ leftWidth: currentLeftW });
        send({ type: 'saveLeftWidth', width: currentLeftW });
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
  })();

  // ---------- 声明式后端消息路由表（替代 else-if 链） ----------
  const messageHandlers = {
    summary(msg) {
      const s = msg.summary || { saved: false };
      setState({
        cookieSaved: s.saved,
        cookieLine: { text: s.saved ? 'Cookie 状态：✅ 已保存' : 'Cookie 状态：❌ 未保存', tone: s.saved ? 'ok' : '' },
        summaryText: rules.formatSummaryText(s),
        verifyLine: rules.formatVerifyLine(msg.verify),
      });
    },
    cdpStatus(msg) {
      setState({ cdpStatus: { text: 'CDP 状态：' + msg.text, tone: msg.ok ? 'ok' : '' } });
    },
    dirSelected(msg) {
      setState({ dir: msg.dir });
    },
    dirChoosing() {
      setState({ isChoosingDir: true });
    },
    dirChooseDone(msg) {
      const next = { isChoosingDir: false };
      setState(next);
      if (msg.message) postCdpStatusLocal(msg.message, Boolean(msg.ok));
    },
    downloadStart(msg) {
      setState({
        isDownloading: true,
        logText: '',
        progress: {
          visible: true,
          title: '准备下载…（共 ' + (msg.totalCount || 1) + ' 个任务）',
          formatText: '',
          percent: 0,
          percentText: '0%',
          metaText: '',
        },
      });
      $('dlLogFold').open = true;
    },
    downloadFormat(msg) {
      setState({ progress: { ...state.progress, formatText: msg.formatText || '' } });
    },
    downloadUpdate(msg) {
      const meta = [];
      if (msg.sizeText) meta.push(msg.sizeText);
      if (msg.speedText) meta.push('速度: ' + msg.speedText);
      const percent = typeof msg.percent === 'number' ? msg.percent : state.progress.percent;
      setState({
        logText: msg.logText || '',
        progress: {
          ...state.progress,
          title: msg.videoTitle ? msg.taskLabel + '：' + msg.videoTitle : msg.taskLabel,
          percent,
          percentText: typeof msg.percent === 'number' ? rules.formatPercentText(msg.percent) : state.progress.percentText,
          metaText: meta.join('   ·   '),
        },
      });
    },
    downloadEnd(msg) {
      setState({
        isDownloading: false,
        isTaskBusy: false,
        progress: { ...state.progress, metaText: rules.formatEndMetaText(msg) },
      });
    },
    downloadBusyState(msg) {
      setState({ isTaskBusy: Boolean(msg.busy) });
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
})();
