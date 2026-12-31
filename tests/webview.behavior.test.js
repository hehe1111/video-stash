/**
 * Webview 行为回归测试（真实 Chrome + 本地 HTTP 加载原生 ES Module）
 * 用法：node tests/webview.behavior.test.js [--out=result.json]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import * as cdp from '../cdp.js';
import { renderPanelHtml } from '../src/extension/html-template.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const STUB_SCRIPT = `<script>
  window.__sent = [];
  window.acquireVsCodeApi = function() {
    return { postMessage(m){ window.__sent.push(JSON.parse(JSON.stringify(m))); }, getState(){ return {}; }, setState(s){ window.__savedState = s; } };
  };
  window.__sendFromExt = function(data){ window.dispatchEvent(new MessageEvent('message', { data: data })); };
</script>`;

function buildTestHtmlHttp(httpPort, saved) {
  const html = renderPanelHtml({
    cspSource: '*',
    cssUri: `http://127.0.0.1:${httpPort}/assets/webview.css`,
    entryScriptUri: `http://127.0.0.1:${httpPort}/assets/webview.js`,
    initData: {
      leftWidth: 580,
      envOk: true,
      env: { goInstalled: true, goVersion: 'go1.23.1', luxInstalled: true, luxVersion: 'v0.0.0' },
      summary: saved ? { saved: true, length: 2312 } : { saved: false },
      dir: '',
      verifyLine: { text: '验证状态：尚未测试', tone: '' },
    },
  });
  return html
    .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '')
    .replace('</head>', STUB_SCRIPT + '</head>');
}

function startStaticServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname === '/test-page') {
        const saved = u.searchParams.get('saved') === '1';
        const htmlPort = server.address().port;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(buildTestHtmlHttp(htmlPort, saved));
        return;
      }
      if (u.pathname.startsWith('/assets/')) {
        const rel = decodeURIComponent(u.pathname.slice('/assets/'.length));
        const fullPath = path.resolve(ROOT, rel);
        if (!fullPath.startsWith(ROOT) || !fs.existsSync(fullPath)) {
          res.writeHead(404); res.end('not found'); return;
        }
        const ext = path.extname(fullPath);
        const mime = ext === '.css' ? 'text/css; charset=utf-8' : ext === '.html' ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8';
        res.writeHead(200, { 'Content-Type': mime, 'Access-Control-Allow-Origin': '*' });
        res.end(fs.readFileSync(fullPath));
        return;
      }
      res.writeHead(404); res.end('not found');
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

// 在浏览器页面内执行的完整行为测试脚本
const PAGE_TEST_SCRIPT = `(async function() {
  // 等待真实 ESM 模块加载并发出 ready（最多 5 秒）
  for (let i = 0; i < 100 && !window.__sent.some((m) => m.type === 'ready'); i++) { await new Promise((r) => setTimeout(r, 50)); }
  const results = {}; window.__liveResults = results; try {
  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const lastMsg = (type) => [...window.__sent].reverse().find((m) => m.type === type);
  const itemOrIconHasSpinner = () => $('cookieStateIcon').querySelector('.spinner') !== null;
  const clearSent = () => { window.__sent.length = 0; };

  // 0. 初始加载与默认状态
  results.initSentReady = lastMsg('ready') && lastMsg('ready').type === 'ready';
  results.defaultTabAutoActive = $('panel-auto').classList.contains('active') && !$('panel-manual').classList.contains('active');
  results.detailsCollapsedByDefault = Array.from(document.querySelectorAll('details.fold')).every((d) => !d.open);

  // 1. Tab 切换
  $('tabBtnManual').click();
  results.tabSwitchToManual = $('panel-manual').classList.contains('active') && !$('panel-auto').classList.contains('active');
  $('tabBtnAuto').click();
  results.tabSwitchBackAuto = $('panel-auto').classList.contains('active');

  // 2. 简单按钮消息映射
  const simpleBtns = [
    ['launchCdp', 'launchCdp'], ['fetchNow', 'fetchNow'], ['importFile', 'importCookieFile'], ['stopPoll', 'stopPoll'],
    ['verifySaved', 'verifySaved'], ['copyLux', 'copyLux'], ['clearCookie', 'clear']
  ];
  const btnResults = {};
  for (const [id, type] of simpleBtns) {
    clearSent();
    $(id).click();
    btnResults[id] = lastMsg(type) != null;
    if (id === 'fetchNow') {
      // 立即抓 Cookie 点击后应立即进入 loading 且期间发送请求
      results.fetchNowShowsLoadingImmediately = $('stSaved').textContent.includes('正在抓取') && Boolean(itemOrIconHasSpinner());
    }
    if (id === 'fetchNow') window.__sendFromExt({ type: 'fetchCookieDone' }); // 模拟后端完成回执，复位 loading 以便后续测试
  }
  results.simpleButtonMessages = btnResults;

  // 3. Cookie summary 状态与 cookieGate 联动
  window.__sendFromExt({ type: 'summary', summary: { saved: false }, verify: { tested: false } });
  results.cookieGateDisabledWhenNotSaved = $('cookieGate').disabled === true;
  results.stSavedTextNotSaved = $('stSaved').textContent;

  // 模拟抓取成功回执后的恢复状态
  window.__sendFromExt({ type: 'summary', summary: { saved: true, length: 2312 }, verify: { tested: true, ok: true, uname: '测试用户' } });
  window.__sendFromExt({ type: 'fetchCookieDone' });
  results.fetchDoneRestoresConnectedText = $('stSaved').textContent === 'Cookie 已连接' && itemOrIconHasSpinner() === false;
  results.cookieGateEnabledWhenSaved = $('cookieGate').disabled === false;
  results.stVerifyTextOk = $('stVerify').textContent;
  results.statusPreHasJson = $('status').textContent.includes('"length": 2312');

  window.__sendFromExt({ type: 'summary', summary: { saved: true }, verify: { tested: true, ok: false } });
  results.stVerifyTextFail = $('stVerify').textContent;

  // 4. 手动粘贴防抖（800ms 后才发）
  clearSent();
  $('cookieInput').value = 'SESSDATA=' + 'x'.repeat(30);
  $('cookieInput').dispatchEvent(new Event('input'));
  results.pasteNotSentImmediately = lastMsg('saveAndVerify') === undefined;
  await sleep(950);
  results.pasteSentAfterDebounce = lastMsg('saveAndVerify') && lastMsg('saveAndVerify').cookie.startsWith('SESSDATA=');

  // 5. verifyResult 与 cdpStatus 消息
  window.__sendFromExt({ type: 'verifyResult', data: { code: 0, data: { isLogin: true, uname: '橘子', mid: 808 } } });
  results.verifyResultOkClass = $('verifyResult').className === 'ok' && $('verifyResult').textContent.includes('登录有效！用户: 橘子');
  window.__sendFromExt({ type: 'verifyResult', error: '请求失败: timeout' });
  results.verifyResultErrClass = $('verifyResult').className === 'err' && $('verifyResult').textContent.includes('timeout');
  window.__sendFromExt({ type: 'cdpStatus', text: '测试状态文本', ok: true });
  results.cdpStatusText = $('cdpStatus').textContent === 'CDP 状态：测试状态文本' && $('cdpStatus').className === 'ok';

  // 6. 环境检测：recheck 立即 loading，envStatus 恢复
  clearSent();
  const envCard = document.querySelector('.left-env-card');
  const dlBtnBeforeRecheck = $('downloadBtn').disabled;
  const envH0 = envCard.getBoundingClientRect().height;
  $('recheckEnvBtn').click();
  const envH1 = envCard.getBoundingClientRect().height;
  results.recheckNoLayoutJitter = envH0 === envH1 && $('downloadBtn').disabled === dlBtnBeforeRecheck;
  results.recheckImmediateLoading = $('recheckEnvBtn').disabled === true && $('stGo').textContent.includes('正在') && $('recheckLabel').textContent === '检测中…';
  results.recheckSentMsg = Boolean(lastMsg('recheckEnv'));
  window.__sendFromExt({ type: 'envStatus', env: { goInstalled: true, goVersion: 'go1.23.1', luxInstalled: true, luxVersion: 'v0.0.0' } });
  results.envOkText = $('stGo').textContent.includes('go1.23.1') && $('stGo').className === 'ok' && $('recheckEnvBtn').disabled === false && envCard.getBoundingClientRect().height === envH0;
  results.envBadgeNotStretched = $('stGo').querySelector('.env-badge').getBoundingClientRect().width <= 20;

  // 7. 目录选择：chooseDir 点击锁定与反馈、dirSelected、openDir、saveDir、清空目录禁用
  clearSent();
  $('chooseDir').click();
  results.chooseDirLoadingImmediate = $('chooseDir').disabled && $('chooseDirLabel').textContent === '正在打开…' && $('dirSpin').style.display !== 'none';
  results.chooseDirMsgSent = Boolean(lastMsg('chooseDir'));
  window.__sendFromExt({ type: 'dirChooseDone', ok: false, message: '已取消目录选择' });
  results.chooseDirRestoredAfterCancel = !$('chooseDir').disabled && $('chooseDirLabel').textContent === '选择保存目录';
  results.cdpStatusUpdatedByDirCancel = $('cdpStatus').textContent.includes('已取消目录选择');

  clearSent();
  $('dirPathInput').value = '';
  $('dirPathInput').dispatchEvent(new Event('input'));
  results.dirGateDisabledWhenEmpty = $('dirGate').disabled === true && $('openDirBtn').disabled === true;

  $('dirPathInput').value = 'D:\\\\videos\\\\out';
  $('dirPathInput').dispatchEvent(new Event('input'));
  $('dirPathInput').dispatchEvent(new Event('change'));
  results.dirGateEnabledWithPath = $('dirGate').disabled === false && $('openDirBtn').disabled === false;
  results.saveDirMsgSent = Boolean(lastMsg('saveDir') && lastMsg('saveDir').dir.length > 0);

  clearSent();
  $('openDirBtn').click();
  results.openDirMsgSent = Boolean(lastMsg('openDir') && lastMsg('openDir').dir.length > 0);

  window.__sendFromExt({ type: 'dirSelected', dir: 'E:\\\\picked' });
  results.dirSelectedEcho = $('dirPathInput').value === 'E:\\\\picked';

  // 8. 队列只读、仅上方入口添加、非法与重复提示、删除重加
  clearSent();
  $('quickLinkInput').value = '';
  $('addLinkBtn').click();
  results.noEmptyRowAdded = document.querySelectorAll('.link-item').length === 0;

  $('quickLinkInput').value = 'https://www.bilibili.com/video/BV19uW76YE7B';
  $('addLinkBtn').click();
  let item0 = document.querySelectorAll('.link-item')[0];
  results.rowAddedAndZeroNotApplicable = Boolean(item0) && $('quickLinkInput').value === '';
  results.readonlyNoInputNoClear = Boolean(item0) && item0.querySelector('.link-input') === null && item0.querySelector('.clear-btn') === null && item0.querySelector('.link-readonly').textContent === 'https://www.bilibili.com/video/BV19uW76YE7B';
  results.downloadEnabledWithOneValid = $('downloadBtn').disabled === false;

  // 填错的链接只读标红，不可编辑，删除后恢复
  $('quickLinkInput').value = 'https://example.com/not-bili';
  $('addLinkBtn').click();
  let items = document.querySelectorAll('.link-item');
  let badItem = items[items.length - 1];
  results.invalidBlurErrText = badItem.querySelector('.link-err').textContent;
  results.invalidBlurErrShown = badItem.querySelector('.link-err').style.display === 'block' && badItem.querySelector('.link-readonly').classList.contains('has-err') && badItem.querySelector('.link-input') === null && $('downloadBtn').disabled === true;
  badItem.querySelector('.del-btn').click();
  results.errClearedWhenFixed = document.querySelectorAll('.link-item').length === 1 && $('downloadBtn').disabled === false;

  // 添加重复链接：自动去重不添加，提示「有重复链接，已自动去重」闪烁，队列不污染且下载仍可点
  $('quickLinkInput').value = 'https://www.bilibili.com/video/BV19uW76YE7B';
  $('addLinkBtn').click();
  results.dupSecondRowText = $('dedupeNotice').textContent;
  results.dupFirstRowNormal = item0.querySelector('.link-err').style.display === 'none';
  results.dupDoesNotBlockDownload = document.querySelectorAll('.link-item').length === 1 && $('downloadBtn').disabled === false;
  results.dedupeNoticeBlinking = $('dedupeNotice').style.display === 'block' && $('dedupeNotice').classList.contains('blinking');
  $('dedupeNotice').style.display = 'none';

  // Ctrl+Enter 添加 b23.tv 合法链接
  $('quickLinkInput').value = 'https://b23.tv/abc123';
  $('quickLinkInput').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
  results.b23Valid = document.querySelectorAll('.link-item').length === 2 && document.querySelectorAll('.link-item')[1].querySelector('.link-readonly').textContent === 'https://b23.tv/abc123' && $('downloadBtn').disabled === false;
  document.querySelectorAll('.link-item')[1].querySelector('.del-btn').click();

  // 一次粘贴多行链接（含多余空行），点击添加拆成多个任务卡片
  $('quickLinkInput').value = [
    'https://www.bilibili.com/video/BV1LBkYzyEiL',
    '',
    'https://www.bilibili.com/video/BV1x1CgzeEjC',
    'https://www.bilibili.com/video/BV19uW76YE7B https://www.bilibili.com/video/BV1i1CFz9E8k'
  ].join(String.fromCharCode(10));
  $('addLinkBtn').click();
  const batchItems = Array.from(document.querySelectorAll('.link-item'));
  results.batchSplitIntoRows = batchItems.length === 4;
  results.batchIgnoresBlankAndFlagsInlineDup = batchItems[2].querySelector('.link-readonly').textContent === 'https://www.bilibili.com/video/BV1x1CgzeEjC' && batchItems[3].querySelector('.link-err').textContent === '非法 B 站视频链接' && $('downloadBtn').disabled === true;
  // 清理多行测试卡片，仅保留初始合法 item0 供后续下载测试
  batchItems.slice(1).forEach((it) => it.querySelector('.del-btn').click());
  results.cleanupBatchRestoreDownload = document.querySelectorAll('.link-item').length === 1 && $('downloadBtn').disabled === false;

  // 添加去重：重复链接直接去掉不添加，同时提示并闪烁动画
  $('quickLinkInput').value = [
    'https://www.bilibili.com/video/BV19uW76YE7B', // 与队列已有重复
    'https://b23.tv/new1', // 新链接
    'https://b23.tv/new1', // 本次内部重复
  ].join(String.fromCharCode(10));
  $('addLinkBtn').click();
  results.dedupeOnlyAddsUnique = document.querySelectorAll('.link-item').length === 2 && $('dedupeNotice').style.display === 'block' && $('dedupeNotice').textContent.includes('有重复链接，已自动去重');
  // 清理新增的新链接卡片，保留 item0
  document.querySelectorAll('.link-item')[1].querySelector('.del-btn').click();
  $('dedupeNotice').style.display = 'none';

  // error 状态展示后端传回的具体失败原因（如人机验证风控提示）
  window.__sendFromExt({ type: 'itemStatus', id: item0.dataset.rowId, status: 'error', errorText: '触发 YouTube 人机验证风控：请检查代理端口配置' });
  results.errorCardShowsReason = item0.querySelector('.task-meta').textContent.includes('触发 YouTube 人机验证风控');
  window.__sendFromExt({ type: 'itemStatus', id: item0.dataset.rowId, status: '' });

  // 运行环境卡片升级按钮：B 站模式只显示「升级 Lux」，点击发 upgradeTool 消息，升级完成后恢复
  results.biliUpgradeBtnVisibleOnly = $('upgradeLuxBtn').style.display !== 'none' && $('upgradeGoBtn').style.display !== 'none' && $('upgradeYtDlpBtn').style.display === 'none' && $('upgradeFfmpegBtn').style.display === 'none' && $('upgradePythonBtn').style.display === 'none'
    && document.querySelector('.tool-upgrade-btns').firstElementChild.id === 'upgradeGoBtn';
  results.goBtnLabelFollowsEnv = $('upgradeGoBtn').textContent === '升级 Go';
  window.__sendFromExt({ type: 'envStatus', env: { goInstalled: false, luxInstalled: true, luxVersion: 'v0.24.1' } });
  results.missingGoShowsInstallLabel = $('upgradeGoBtn').textContent === '安装 Go' && $('upgradeLuxBtn').textContent === '升级 Lux';
  clearSent();
  $('upgradeGoBtn').click();
  results.installGoMsgSent = Boolean(lastMsg('upgradeTool') && lastMsg('upgradeTool').tool === 'go');
  window.__sendFromExt({ type: 'toolUpgradeState', tool: 'go', running: false, ok: true, text: '' });
  window.__sendFromExt({ type: 'envStatus', env: { goInstalled: true, goVersion: 'go1.23.1', luxInstalled: true, luxVersion: 'v0.24.1' } });
  clearSent();
  $('upgradeLuxBtn').click();
  results.upgradeLuxMsgSent = Boolean(lastMsg('upgradeTool') && lastMsg('upgradeTool').tool === 'lux') && $('upgradeLuxBtn').disabled === true;
  window.__sendFromExt({ type: 'toolUpgradeState', tool: 'lux', running: false, ok: true, text: '模拟升级成功' });
  results.upgradeDoneRestoresAndShowsStatus = $('upgradeLuxBtn').disabled === false && $('toolUpgradeStatus').textContent === '模拟升级成功';

  // 9. 批量下载生命周期、锁定、状态图标、重试、终止、进度展示、结束解锁
  clearSent();
  $('downloadBtn').click();
  const dlMsg = lastMsg('download');
  results.downloadMsgShape = Boolean(dlMsg && dlMsg.dir && Array.isArray(dlMsg.items) && dlMsg.items.length === 1 && dlMsg.items[0].id === item0.dataset.rowId);
  const rowId = item0.dataset.rowId;

  window.__sendFromExt({ type: 'downloadStart', totalCount: 1 });
  results.upgradeBtnDisabledDuringDownload = $('upgradeLuxBtn').disabled === true;
  window.__sendFromExt({ type: 'downloadBusyState', busy: true });
  results.lockedDuringBusy = $('chooseDir').disabled && $('dirPathInput').disabled && $('addLinkBtn').disabled && $('downloadBtn').disabled;
  results.progressCardVisibleOnStart = item0.querySelector('.task-fill') !== null;
  results.logPanelRemoved = !$('dlLogFold') && !$('luxLog');

  window.__sendFromExt({ type: 'itemStatus', id: rowId, status: 'running' });
  const spinnerEl = item0.querySelector('.status-col .spinner');
  window.__sendFromExt({ type: 'itemStatus', id: rowId, status: 'running', percent: 55 });
  results.spinnerNotRecreatedOnRepeatRunning = Boolean(spinnerEl) && item0.querySelector('.status-col .spinner') === spinnerEl;

  // 行内任务进度与格式信息展示（处于 running 阶段）
  window.__sendFromExt({ type: 'downloadFormat', formatText: '已选最高清：[80-7]' });
  results.formatTextSet = item0.querySelector('.thumb-badge .tag').textContent === '1080P';
  window.__sendFromExt({ type: 'itemStatus', id: rowId, status: 'running', percent: 73.26, sizeText: '50 / 100 MiB', speedText: '2 MiB/s', videoTitle: '测试标题' });
  results.progressUpdateOk = item0.querySelector('.task-pct').textContent === '73.3%' && item0.querySelector('.task-fill').style.width === '73.26%' && item0.querySelector('.task-meta').textContent.includes('测试标题') && item0.querySelector('.task-meta').textContent.includes('2 MiB/s');

  // 排队中状态：显示「排队中」文本、不显示下载 spinner，且终止按钮可点击取消
  window.__sendFromExt({ type: 'itemStatus', id: rowId, status: 'queued' });
  results.queuedShowsTextNotSpinner = item0.querySelector('.task-pct').textContent === '排队中' && item0.querySelector('.status-col .spinner') === null && item0.classList.contains('queued');
  // 终止按钮已移除；排队中行点「删除」会自动发 cancelDownload 并移除卡片
  results.cancelBtnRemoved = !document.querySelector('.cancel-btn');
  window.__sendFromExt({ type: 'itemStatus', id: rowId, status: 'running', percent: 73.26 });

  // 暂停与继续按钮：下载中可点暂停，暂停后显示「继续」且删除可点，点继续发 resumeDownload
  const pauseBtn = item0.querySelector('.pause-btn');
  results.pauseBtnEnabledWhenRunning = pauseBtn && pauseBtn.disabled === false && pauseBtn.textContent === '暂停';
  clearSent();
  pauseBtn.click();
  results.pauseMsgSent = Boolean(lastMsg('pauseDownload') && lastMsg('pauseDownload').id === rowId);
  window.__sendFromExt({ type: 'itemStatus', id: rowId, status: 'paused' });
  results.pausedShowsResumeAndDeletable = pauseBtn.textContent === '继续' && pauseBtn.disabled === false && item0.querySelector('.del-btn').disabled === false && item0.querySelector('.task-meta').textContent.includes('已暂停');
  clearSent();
  pauseBtn.click();
  results.resumeMsgSent = Boolean(lastMsg('resumeDownload') && lastMsg('resumeDownload').id === rowId);

  // cancelled 状态：显示重试图标
  window.__sendFromExt({ type: 'itemStatus', id: rowId, status: 'cancelled' });
  results.cancelledHasRetryBtn = Boolean(item0.querySelector('.retry-btn'));

  // 重试按钮触发 retryOne
  clearSent();
  item0.querySelector('.retry-btn').click();
  results.retryMsgSent = Boolean(lastMsg('retryOne') && lastMsg('retryOne').id === rowId);

  // done 状态绿勾
  window.__sendFromExt({ type: 'itemStatus', id: rowId, status: 'done' });
  results.doneHasSvgOk = item0.querySelector('.status-col svg') !== null;

  // downloadEnd 解锁全部按钮
  window.__sendFromExt({ type: 'downloadEnd', successCount: 1, failCount: 0, cancelCount: 1 });
  results.unlockedAfterDownloadEnd = !$('chooseDir').disabled && !$('dirPathInput').disabled && !$('addLinkBtn').disabled && !item0.querySelector('.del-btn').disabled && !$('downloadBtn').disabled;
  results.endMetaOk = item0.querySelector('.task-meta').textContent.includes('已完成');

  // 「开始下载」自动跳过已完成的 done 行：只提交未完成项入队，done 行保持绿勾不闪 loading
  $('quickLinkInput').value = 'https://b23.tv/skip-done-new-task';
  $('addLinkBtn').click();
  const newCard = Array.from(document.querySelectorAll('.link-item')).find((el) => el !== item0);
  const newCardId = newCard.dataset.rowId;
  clearSent();
  $('downloadBtn').click();
  const partialDlMsg = lastMsg('download');
  results.startDownloadSkipsDoneRows = Boolean(partialDlMsg && partialDlMsg.items.length === 1 && partialDlMsg.items[0].id === newCardId)
    && item0.querySelector('.task-meta').textContent.includes('已完成')
    && item0.querySelector('.status-col .spinner') === null
    && !item0.querySelector('.task-meta').textContent.includes('排队中');
  // 清理新增临时行并恢复空闲状态
  newCard.querySelector('.del-btn').click();
  window.__sendFromExt({ type: 'downloadEnd', successCount: 0, failCount: 0 });
  window.__sendFromExt({ type: 'downloadBusyState', busy: false });
  // 全部行均已完成时：点「开始下载」不发 download 请求
  clearSent();
  $('downloadBtn').click();
  results.startDownloadAllDoneNoRequest = !lastMsg('download') && item0.querySelector('.task-meta').textContent.includes('已完成');

  // 解锁后测试：排队中 / 运行中的行点「删除」会自动发 cancelDownload 通知后台停止并移除卡片
  window.__sendFromExt({ type: 'downloadBusyState', busy: false });
  $('quickLinkInput').value = 'https://b23.tv/temp-delete-queued';
  $('addLinkBtn').click();
  let tempRow = document.querySelectorAll('.link-item')[1];
  const tempRowId = tempRow.dataset.rowId;
  window.__sendFromExt({ type: 'itemStatus', id: tempRowId, status: 'queued' });
  clearSent();
  tempRow.querySelector('.del-btn').click();
  results.queuedCancelMsgSent = Boolean(lastMsg('cancelDownload') && lastMsg('cancelDownload').id === tempRowId);
  results.queuedCancelToCancelledOk = document.querySelectorAll('.link-item').length === 1;

  $('quickLinkInput').value = 'https://b23.tv/temp-delete-running';
  $('addLinkBtn').click();
  const runRow = document.querySelectorAll('.link-item')[1];
  const runRowId = runRow.dataset.rowId;
  window.__sendFromExt({ type: 'itemStatus', id: runRowId, status: 'running', percent: 20 });
  clearSent();
  runRow.querySelector('.del-btn').click();
  results.cancelMsgSent = Boolean(lastMsg('cancelDownload') && lastMsg('cancelDownload').id === runRowId);
  results.cancelBtnDisabledAfterClick = document.querySelectorAll('.link-item').length === 1;

  // envOk=false 时下载禁用
  window.__sendFromExt({ type: 'envStatus', env: { goInstalled: false, luxInstalled: true } });
  results.downloadDisabledWhenEnvMissing = $('downloadBtn').disabled === true && $('stGo').className === 'err';

  // 10. C2 Bento 网格布局结构检查
  clearSent();
  results.bentoLayoutOk = Boolean(document.querySelector('.layout-grid') && document.querySelector('.dir-card') && document.querySelector('.left-env-card') && document.querySelector('.left-cookie-card'));

  // 字体大小调整按钮：默认（最小档）小 A 禁用；放大后可调回默认，调回后小 A 重新禁用
  results.fontMinusDisabledAtDefault = $('fontMinusBtn').disabled === true;
  clearSent();
  $('fontPlusBtn').click();
  results.fontScaleUpOk = document.body.style.zoom === '1.1' && $('fontMinusBtn').disabled === false && Boolean(lastMsg('saveFontScale') && lastMsg('saveFontScale').scale === 1.1);
  $('fontMinusBtn').click();
  results.fontScaleDownOk = document.body.style.zoom === '1' && $('fontMinusBtn').disabled === true && Boolean(lastMsg('saveFontScale') && lastMsg('saveFontScale').scale === 1.0);

  // 队列快照节流持久化：等待超过 1s 节流窗口后应向 backend 发送 saveQueueSnapshot
  await sleep(1150);
  results.snapshotPersistSent = Boolean(lastMsg('saveQueueSnapshot') && Array.isArray(lastMsg('saveQueueSnapshot').items));

  // 「全部开始」已移除，由「开始下载」统一下载/续传未完成任务；保留「全部暂停」批量暂停
  window.__sendFromExt({ type: 'envStatus', env: { goInstalled: true, luxInstalled: true, goVersion: 'go1.23.1' } });
  window.__sendFromExt({ type: 'itemStatus', id: rowId, status: 'paused' });
  $('quickLinkInput').value = 'https://b23.tv/resume-second';
  $('addLinkBtn').click();
  const secondRow = document.querySelectorAll('.link-item')[1];
  const secondId = secondRow.dataset.rowId;
  window.__sendFromExt({ type: 'itemStatus', id: secondId, status: 'paused' });
  const startAllBtnRemoved = !$('startAllBtn');
  const pauseAllDisabledWhenPausedOnly = $('pauseAllBtn').disabled === true;
  clearSent();
  $('downloadBtn').click();
  const lastDl = lastMsg('download');
  results.resumeAllPausedWorks = startAllBtnRemoved && pauseAllDisabledWhenPausedOnly && Boolean(lastDl && lastDl.items.length === 2) && !$('pauseAllBtn').disabled;
  // 点击「开始下载」后行处于下载中，点击「全部暂停」全部转为已暂停
  clearSent();
  $('pauseAllBtn').click();
  results.pauseAllBtnOk = Boolean(lastMsg('pauseAllDownloads')) && item0.querySelector('.pause-btn').textContent === '继续' && item0.querySelector('.pause-btn').disabled === false;
  // 清理第二条测试行，保留 item0
  document.querySelectorAll('.link-item')[1].querySelector('.del-btn').click();

  // 删除按钮按行独立：其他任务下载中，已完成行的删除按钮仍可点击
  window.__sendFromExt({ type: 'downloadBusyState', busy: true });
  window.__sendFromExt({ type: 'itemStatus', id: rowId, status: 'done' });
  results.doneRowDeleteIndependentOk = item0.querySelector('.del-btn').disabled === false;

  // 一键清空队列按钮：只要队列非空下载中也保持可点；点击请求后端确认，收到 queueCleared 后清空全部
  const busyClearEnabled = $('clearQueueBtn').disabled === false;
  clearSent();
  $('clearQueueBtn').click();
  const sentReq = Boolean(lastMsg('requestClearQueue')) && document.querySelectorAll('.link-item').length > 0;
  window.__sendFromExt({ type: 'queueCleared' });
  results.clearQueueBtnOk = busyClearEnabled && sentReq && document.querySelectorAll('.link-item').length === 0 && $('clearQueueBtn').disabled === true;
  // 恢复一条合法卡片供环境检查等断言不受影响（本段已接近末尾，仍保持队列干净即可）
  window.__sendFromExt({ type: 'envStatus', env: { goInstalled: true, luxInstalled: true, goVersion: 'go1.23.1' } });

  // 11. 双平台切换：队列互不清理、运行/排队时锁定开关、暂停后可切、代理输入与 YouTube 链接校验
  window.__sendFromExt({ type: 'summary', summary: { saved: true, length: 500 }, verify: { tested: true, ok: true } });
  window.__sendFromExt({ type: 'downloadBusyState', busy: false });
  window.__sendFromExt({ type: 'downloadEnd', successCount: 0, failCount: 0 });
  const dirInputEl = $('dirPathInput');
  dirInputEl.value = 'D:/bili-videos';
  dirInputEl.dispatchEvent(new Event('input', { bubbles: true }));
  dirInputEl.dispatchEvent(new Event('change', { bubbles: true }));

  results.platformTabInitiallyEnabled = $('tabPlatformBili').classList.contains('active') && $('tabPlatformYt').disabled === false;
  $('quickLinkInput').value = 'https://www.bilibili.com/video/BV19uW76YE7B';
  $('addLinkBtn').click();
  const biliCard = document.querySelector('.link-item');
  const biliRowId = biliCard.dataset.rowId;
  window.__sendFromExt({ type: 'itemStatus', id: biliRowId, status: 'running', percent: 30 });
  results.platformSwitchLockedWhenRunning = $('tabPlatformYt').disabled === true && $('tabPlatformBili').disabled === true;
  clearSent();
  $('tabPlatformYt').click();
  results.platformSwitchBlockedClickDoesNotSwitch = $('tabPlatformYt').classList.contains('active') === false && !lastMsg('switchPlatform');

  // 全部暂停后允许切换
  $('pauseAllBtn').click();
  results.platformSwitchUnlockedAfterPauseAll = $('tabPlatformYt').disabled === false && $('tabPlatformBili').disabled === false;

  clearSent();
  $('tabPlatformYt').click();
  results.switchedToYoutubeUi = $('tabPlatformYt').classList.contains('active') && $('tabPlatformBili').classList.contains('active') === false
    && document.querySelectorAll('.link-item').length === 0
    && $('envLabel1').textContent === 'Python 运行时' && $('envLabel2').textContent === 'yt-dlp 下载引擎'
    && $('envRow3').style.display !== 'none' && $('proxyWrap').style.display !== 'none'
    && $('copyLux').textContent === '复制 Cookie 文本'
    && Boolean(lastMsg('switchPlatform') && lastMsg('switchPlatform').platform === 'youtube')
    && Boolean(lastMsg('saveQueueSnapshot') && lastMsg('saveQueueSnapshot').platform === 'bilibili');

  // YouTube 环境与 Cookie 状态
  window.__sendFromExt({ type: 'envStatus', platform: 'youtube', env: { platform: 'youtube', pythonInstalled: true, pythonVersion: 'Python 3.13.0', ytDlpInstalled: true, ytDlpVersion: '2026.12.12', ffmpegInstalled: true, ffmpegVersion: '2024-11-28' } });
  window.__sendFromExt({ type: 'summary', platform: 'youtube', summary: { saved: true, length: 900 }, verify: { tested: true, ok: true } });
  results.youtubeEnvAndCookieRendered = $('stGo').textContent.includes('Python 3.13.0') && $('stLux').textContent.includes('2026.12.12') && $('stFfmpeg').className === 'ok';
  results.youtubeUpgradeBtnsVisible = $('upgradeLuxBtn').style.display === 'none' && $('upgradeGoBtn').style.display === 'none' && $('upgradeYtDlpBtn').style.display !== 'none' && $('upgradeFfmpegBtn').style.display !== 'none' && $('upgradePythonBtn').style.display !== 'none';
  window.__sendFromExt({ type: 'envStatus', platform: 'youtube', env: { platform: 'youtube', pythonInstalled: false, ytDlpInstalled: false, ffmpegInstalled: false } });
  results.missingPythonAndYtdlpShowInstallLabel = $('upgradePythonBtn').textContent === '安装 Python' && $('upgradeYtDlpBtn').textContent === '安装 yt-dlp' && $('upgradeFfmpegBtn').textContent === '安装 FFmpeg';
  clearSent();
  $('upgradePythonBtn').click();
  results.installPythonMsgSent = Boolean(lastMsg('upgradeTool') && lastMsg('upgradeTool').tool === 'python');
  window.__sendFromExt({ type: 'toolUpgradeState', tool: 'python', running: false, ok: true, text: '' });
  clearSent();
  $('upgradeYtDlpBtn').click();
  results.upgradeYtDlpMsgSent = Boolean(lastMsg('upgradeTool') && lastMsg('upgradeTool').tool === 'ytdlp' && lastMsg('upgradeTool').platform === 'youtube');
  window.__sendFromExt({ type: 'toolUpgradeState', tool: 'ytdlp', running: false, ok: true, text: '' });
  // 超长无空格版本串自动折行且不溢出卡片右边界，标签不折行
  window.__sendFromExt({ type: 'envStatus', platform: 'youtube', env: { platform: 'youtube', pythonInstalled: true, pythonVersion: 'Python 3.13.0', ytDlpInstalled: true, ytDlpVersion: '2026.12.12', ffmpegInstalled: true, ffmpegVersion: '2024-11-28-git-bc991ca048-full_build-www-gyan-dev-verylongsuffix' } });
  const envCardBox = document.querySelector('.left-env-card').getBoundingClientRect();
  results.ffmpegLongTextWrapsNoOverflow = $('stFfmpeg').getBoundingClientRect().right <= envCardBox.right - 4 && document.querySelector('#envRow3 > span:first-child').getBoundingClientRect().height < 24;
  window.__sendFromExt({ type: 'envStatus', platform: 'youtube', env: { platform: 'youtube', pythonInstalled: true, pythonVersion: 'Python 3.13.0', ytDlpInstalled: true, ytDlpVersion: '2026.12.12', ffmpegInstalled: true, ffmpegVersion: '2024-11-28' } });

  const dirYtInput = $('dirPathInput');
  dirYtInput.value = 'D:/yt-videos';
  dirYtInput.dispatchEvent(new Event('input', { bubbles: true }));
  $('quickLinkInput').value = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
  $('addLinkBtn').click();
  results.youtubeValidLinkAdded = document.querySelectorAll('.link-item').length === 1 && $('downloadBtn').disabled === false;

  // 在 YouTube 模式下粘贴 B 站链接判为非法
  $('quickLinkInput').value = 'https://www.bilibili.com/video/BV19uW76YE7B';
  $('addLinkBtn').click();
  const cardsInYt = document.querySelectorAll('.link-item');
  const lastCardInYt = cardsInYt[cardsInYt.length - 1];
  results.biliLinkInvalidInYoutubeMode = lastCardInYt.querySelector('.link-err').textContent === '非法 YouTube 视频链接' && $('downloadBtn').disabled === true;
  lastCardInYt.querySelector('.del-btn').click();

  // 代理输入框输入端口号，不触发 render 清空正在输入内容，且发 saveProxy
  clearSent();
  $('proxyInput').value = '7890';
  $('proxyInput').dispatchEvent(new Event('input', { bubbles: true }));
  results.proxyInputAcceptsPort = $('proxyInput').value === '7890';
  await sleep(600);
  results.proxySavedSent = Boolean(lastMsg('saveProxy') && lastMsg('saveProxy').proxy === '7890' && lastMsg('saveProxy').platform === 'youtube');

  // 点击「开始下载」走 YouTube 链路（带代理与平台标识），同时顶部平台开关再次禁用；全部暂停后又解锁
  clearSent();
  $('downloadBtn').click();
  const ytDlMsg = lastMsg('download');
  results.youtubeDownloadUsesProxyAndPlatform = Boolean(ytDlMsg && ytDlMsg.platform === 'youtube' && ytDlMsg.proxy === '7890' && ytDlMsg.dir === 'D:/yt-videos')
    && $('tabPlatformBili').disabled === true;
  $('pauseAllBtn').click();
  results.afterPauseAllCanSwitchBackToBili = $('tabPlatformBili').disabled === false;

  // 切回 B 站：B 站队列恢复（保留刚才已暂停的行），环境/目录/代理各自独立
  $('tabPlatformBili').click();
  const backBiliCards = document.querySelectorAll('.link-item');
  const backBiliUrl = backBiliCards[0] ? backBiliCards[0].querySelector('.link-readonly').textContent : '';
  results.biliQueueRestoredAfterSwitchBack = backBiliCards.length === 1 && backBiliUrl === 'https://www.bilibili.com/video/BV19uW76YE7B'
    && backBiliCards[0].querySelector('.task-meta').textContent.includes('已暂停')
    && $('envLabel1').textContent === 'Go 运行时' && $('proxyWrap').style.display === 'none'
    && $('dirPathInput').value === 'D:/bili-videos';

  // 再切到 YouTube：YouTube 队列也未丢，再切回 B 站收尾保持后续默认状态
  $('tabPlatformYt').click();
  const backYtCards = document.querySelectorAll('.link-item');
  results.youtubeQueueRestoredWhenSwitchAgain = backYtCards.length === 1 && backYtCards[0].querySelector('.link-readonly').textContent === 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
    && backYtCards[0].querySelector('.pause-btn').textContent === '继续'
    && $('dirPathInput').value === 'D:/yt-videos';
  $('tabPlatformBili').click();

  // 12. 国际化与顶栏顺序：版本号 → 平台切换 → 字体 A/A → 中/EN；默认中文，切英文不丢队列，再切回中文
  const topRight = document.querySelector('.top-right');
  results.topRightOrderVersionFirst = topRight.children[0].id === 'versionTag' && topRight.children[1].id === 'platformTabs'
    && topRight.children[2].classList.contains('font-ctrl') && topRight.children[3].classList.contains('lang-ctrl');
  results.defaultLangIsChinese = $('langZhBtn').classList.contains('active') && !$('langEnBtn').classList.contains('active')
    && $('downloadBtnText').textContent === '开始下载' && document.documentElement.lang === 'zh-CN';
  const rowCountBeforeLang = document.querySelectorAll('.link-item').length;
  const urlBeforeLang = document.querySelector('.link-readonly') ? document.querySelector('.link-readonly').textContent : '';

  clearSent();
  $('langEnBtn').click();
  const enItem = document.querySelector('.link-item');
  results.switchToEnglishUi = $('langEnBtn').classList.contains('active') && !$('langZhBtn').classList.contains('active')
    && $('clearQueueBtn').textContent === 'Clear Queue' && $('pauseAllBtn').textContent === 'Pause All'
    && $('downloadBtnText').textContent === 'Start Download' && $('addLinkBtn').textContent === '+ Add Link'
    && $('cookieManualHint').textContent.startsWith('Paste YouTube') === false
    && Boolean(lastMsg('setLanguage') && lastMsg('setLanguage').lang === 'en')
    && document.documentElement.lang === 'en';
  results.enSwitchKeepsRowsAndCards = document.querySelectorAll('.link-item').length === rowCountBeforeLang
    && (rowCountBeforeLang === 0 || (enItem.querySelector('.link-readonly').textContent === urlBeforeLang
      && enItem.querySelector('.pause-btn').textContent === 'Resume'
      && enItem.querySelector('.del-btn').textContent === 'Delete'
      && enItem.querySelector('.task-meta').textContent.includes('Paused')));

  clearSent();
  $('langZhBtn').click();
  const zhItem = document.querySelector('.link-item');
  results.switchBackChineseOk = $('langZhBtn').classList.contains('active') && $('clearQueueBtn').textContent === '清空队列'
    && $('downloadBtnText').textContent === '开始下载'
    && document.querySelectorAll('.link-item').length === rowCountBeforeLang
    && (rowCountBeforeLang === 0 || (zhItem.querySelector('.pause-btn').textContent === '继续' && zhItem.querySelector('.task-meta').textContent.includes('已暂停')))
    && Boolean(lastMsg('setLanguage') && lastMsg('setLanguage').lang === 'zh')
    && document.documentElement.lang === 'zh-CN';

  return results;
  } catch (err) { results.__error = String((err && err.stack) || err); return results; }
})()`;

async function main() {
  const mode = 'esm-module';
  const server = await startStaticServer();
  const httpPort = server.address().port;
  const scenarios = [];
  const usedPorts = [];

  try {
    for (const saved of [false, true]) {
      // 选未占用的空闲高位 CDP 端口
      let cdpPort = 20000 + Math.floor(Math.random() * 20000);
      while (usedPorts.includes(cdpPort) || (await cdp.isCdpAlive(cdpPort))) {
        cdpPort = 20000 + Math.floor(Math.random() * 20000);
      }
      usedPorts.push(cdpPort);
      const profileDir = path.join(os.tmpdir(), `lux-esm-test-profile-${Date.now()}-${saved ? 's' : 'e'}`);
      const pageUrl = `http://127.0.0.1:${httpPort}/test-page?saved=${saved ? 1 : 0}`;

      cdp.launchBrowser({ port: cdpPort, profileDir, url: pageUrl });
      for (let i = 0; i < 40; i++) { await new Promise((r) => setTimeout(r, 300)); if (await cdp.isCdpAlive(cdpPort)) break; }
      await new Promise((r) => setTimeout(r, 800));

      const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
      const page = targets.find((t) => t.type === 'page' && t.url.startsWith(pageUrl));
      if (!page) throw new Error('测试页未找到: ' + pageUrl);

      const ws = new WebSocket(page.webSocketDebuggerUrl);
      await new Promise((r) => ws.on('open', r));
      let msgId = 0;
      const call = (expression) => new Promise((resolve, reject) => {
        const id = ++msgId;
        const timer = setTimeout(() => reject(new Error('CDP 执行超时')), 40000);
        const handler = (d) => {
          const m = JSON.parse(d.toString());
          if (m.id === id) { clearTimeout(timer); ws.off('message', handler); resolve(m.result); }
        };
        ws.on('message', handler);
        ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
      });

      try {
        const res = await call(PAGE_TEST_SCRIPT);
        if (res.exceptionDetails) {
          console.error('页面脚本异常:', JSON.stringify(res.exceptionDetails).slice(0, 1500));
        }
        scenarios.push({ saved, value: (res && res.result && res.result.value) || res });
      } finally {
        ws.close();
        const ver = await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json();
        const ws2 = new WebSocket(ver.webSocketDebuggerUrl);
        ws2.on('open', () => ws2.send(JSON.stringify({ id: 1, method: 'Browser.close' })));
        await new Promise((r) => setTimeout(r, 800));
      }
    }
  } finally {
    server.close();
  }

  const out = { mode, scenarios };
  const outJson = JSON.stringify(out, null, 2);
  const savePath = process.argv.find((a) => a.startsWith('--out='));
  if (savePath) {
    fs.writeFileSync(savePath.split('=')[1], outJson);
  }
  console.log(outJson);

  let pass = 0, fail = 0;
  for (const sc of scenarios) {
    const v = sc.value || {};
    for (const [k, val] of Object.entries(v)) {
      if (typeof val === 'boolean') { if (val) pass++; else { fail++; console.error(`FAIL [saved=${sc.saved}] ${k}`); } }
      else if (val && typeof val === 'object') {
        for (const [sub, b] of Object.entries(val)) {
          if (typeof b === 'boolean') { if (b) pass++; else { fail++; console.error(`FAIL ${k}.${sub}`); } }
        }
      }
    }
  }
  console.log(`\n=== [${mode}] 布尔断言统计: 通过 ${pass}，失败 ${fail} ===`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
