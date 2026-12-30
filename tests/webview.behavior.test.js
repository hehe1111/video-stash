/**
 * Webview 行为回归测试（真实 Chrome 环境）
 * 用法：
 *   node tests/webview.behavior.test.js --mode=legacy    # 重构前：仅加载 webview.js
 *   node tests/webview.behavior.test.js --mode=modular   # 重构后：加载 src/webview/*.js + webview.js
 *   node tests/webview.behavior.test.js                  # 默认自动按文件存在与否选择模式
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');
const cdp = require('../cdp');

const ROOT = path.resolve(__dirname, '..');

function buildTestHtml(mode, initialSummary) {
  const src = fs.readFileSync(path.join(ROOT, 'extension.js'), 'utf8');
  const sIdx = src.indexOf('function getHtml(');
  const eIdx = src.indexOf('async function createPanel(');
  if (sIdx === -1 || eIdx === -1) throw new Error('未找到 getHtml');
  const getHtml = new Function('cachedEnv', src.slice(sIdx, eIdx) + '; return getHtml;')({ goInstalled: true });

  const assetUris = { cssUri: 'vscode-webview://test/webview.css', scriptUris: ['vscode-webview://test/webview.js'] };
  let full = getHtml({ cspSource: 'vscode-webview://test' }, assetUris, 580, '', { goInstalled: true, goVersion: 'go1.23.1', luxInstalled: true, luxVersion: 'v0.0.0' }, initialSummary);
  full = full.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '');
  // 去掉 link 标签，测试统一用内联 CSS / 脚本
  full = full.replace(/<link rel="stylesheet"[^>]*>/g, '');

  // 收集需要内联的脚本文件列表
  let scriptFiles = [];
  full = full.replace(/<script nonce="[^"]*" src="[^"]*"><\/script>/g, '');
  if (mode === 'legacy') {
    scriptFiles = ['webview.js'];
  } else {
    scriptFiles = ['src/webview/dom.js', 'src/webview/rules.js', 'src/webview/components.js', 'webview.js'];
  }

  // 样式：重构前在 <style> 内，重构后若存在外部 css 则内联
  const cssFile = path.join(ROOT, 'webview.css');
  if (fs.existsSync(cssFile)) {
    const cssText = fs.readFileSync(cssFile, 'utf8');
    full = full.replace('<head>', '<head><style>' + cssText + '</style>');
  }

  const stub = `<script>
    window.__sent = [];
    window.acquireVsCodeApi = function() {
      return { postMessage(m){ window.__sent.push(JSON.parse(JSON.stringify(m))); }, getState(){ return {}; }, setState(s){ window.__savedState = s; } };
    };
    window.__sendFromExt = function(data){ window.dispatchEvent(new MessageEvent('message', { data: data })); };
  </script>`;
  const inlineScripts = scriptFiles.map((f) => `<script>\n${fs.readFileSync(path.join(ROOT, f), 'utf8')}\n</script>`).join('\n');
  full = full.replace('</body>', stub + inlineScripts + '</body>');
  return full;
}

// 在浏览器页面内执行的完整行为测试脚本
const PAGE_TEST_SCRIPT = `(async function() {
  const results = {};
  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const lastMsg = (type) => [...window.__sent].reverse().find((m) => m.type === type);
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
  }
  results.simpleButtonMessages = btnResults;

  // 3. Cookie summary 状态与 cookieGate 联动
  window.__sendFromExt({ type: 'summary', summary: { saved: false }, verify: { tested: false } });
  results.cookieGateDisabledWhenNotSaved = $('cookieGate').disabled === true;
  results.stSavedTextNotSaved = $('stSaved').textContent;

  window.__sendFromExt({ type: 'summary', summary: { saved: true, length: 2312 }, verify: { tested: true, ok: true, uname: '测试用户' } });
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
  $('recheckEnvBtn').click();
  results.recheckImmediateLoading = $('recheckEnvBtn').disabled === true && $('stGo').textContent.includes('正在') && $('recheckLabel').textContent === '检测中…';
  results.recheckSentMsg = Boolean(lastMsg('recheckEnv'));
  window.__sendFromExt({ type: 'envStatus', env: { goInstalled: true, goVersion: 'go1.23.1', luxInstalled: true, luxVersion: 'v0.0.0' } });
  results.envOkText = $('stGo').textContent.includes('go1.23.1') && $('stGo').className === 'ok' && $('recheckEnvBtn').disabled === false;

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

  // 8. 链接行增删、合法性、清空、重复检测
  clearSent();
  $('addLinkBtn').click();
  results.rowAddedAndZeroNotApplicable = document.querySelectorAll('.link-item').length === 1 && $('downloadBtn').disabled === true;
  let item0 = document.querySelectorAll('.link-item')[0];
  let inp0 = item0.querySelector('.link-input');

  inp0.value = 'https://www.bilibili.com/video/BV19uW76YE7B';
  inp0.dispatchEvent(new Event('input'));
  results.downloadEnabledWithOneValid = $('downloadBtn').disabled === false;

  // 非法链接失焦标红
  inp0.value = 'https://example.com/not-bili';
  inp0.dispatchEvent(new Event('blur'));
  results.invalidBlurErrText = item0.querySelector('.link-err').textContent;
  results.invalidBlurErrShown = item0.querySelector('.link-err').style.display === 'block' && inp0.style.borderColor !== '' && $('downloadBtn').disabled;

  // 输入改成合法立即恢复（已标红状态）
  inp0.value = 'https://www.bilibili.com/video/av12345';
  inp0.dispatchEvent(new Event('input'));
  results.errClearedWhenFixed = item0.querySelector('.link-err').style.display === 'none' && $('downloadBtn').disabled === false;

  // 添加第二行重复链接
  $('addLinkBtn').click();
  const items = document.querySelectorAll('.link-item');
  const item1 = items[1];
  const inp1 = item1.querySelector('.link-input');
  inp1.value = inp0.value;
  inp1.dispatchEvent(new Event('input'));
  results.dupSecondRowText = item1.querySelector('.link-err').textContent;
  results.dupFirstRowNormal = item0.querySelector('.link-err').style.display === 'none';
  results.dupDisablesDownload = $('downloadBtn').disabled === true;

  // 清空图标清空第二行
  item1.querySelector('.clear-btn').click();
  results.clearBtnEmptiesInput = inp1.value === '' && item1.querySelector('.link-err').style.display === 'none' && document.activeElement === inp1 && $('downloadBtn').disabled === true;

  // 删除第二行恢复
  item1.querySelector('.del-btn').click();
  results.deleteRowRemovesDom = document.querySelectorAll('.link-item').length === 1 && $('downloadBtn').disabled === false;

  // b23.tv 合法
  inp0.value = 'https://b23.tv/abc123';
  inp0.dispatchEvent(new Event('input'));
  results.b23Valid = $('downloadBtn').disabled === false;

  // 9. 批量下载生命周期、锁定、状态图标、重试、终止、进度卡片、结束解锁
  clearSent();
  inp0.value = 'https://www.bilibili.com/video/BV19uW76YE7B';
  inp0.dispatchEvent(new Event('input'));
  item0.querySelector('.link-input').value = 'https://www.bilibili.com/video/BV19uW76YE7B';
  // 手动把行内值设合法后触发 input
  inp0.value = 'https://www.bilibili.com/video/BV19uW76YE7B';
  inp0.dispatchEvent(new Event('input'));
  $('downloadBtn').click();
  const dlMsg = lastMsg('download');
  results.downloadMsgShape = Boolean(dlMsg && dlMsg.dir && Array.isArray(dlMsg.items) && dlMsg.items.length === 1 && dlMsg.items[0].id === item0.dataset.rowId);
  const rowId = item0.dataset.rowId;

  window.__sendFromExt({ type: 'downloadStart', totalCount: 1 });
  window.__sendFromExt({ type: 'downloadBusyState', busy: true });
  results.lockedDuringBusy = $('chooseDir').disabled && $('dirPathInput').disabled && $('addLinkBtn').disabled && item0.querySelector('.del-btn').disabled && $('downloadBtn').disabled;
  results.progressCardVisibleOnStart = $('dlProgressCard').style.display === 'block';
  results.logFoldOpenOnStart = $('dlLogFold').open === true;

  window.__sendFromExt({ type: 'itemStatus', id: rowId, status: 'running' });
  const spinnerEl = item0.querySelector('.status-col .spinner');
  window.__sendFromExt({ type: 'itemStatus', id: rowId, status: 'running', percent: 55 });
  results.spinnerNotRecreatedOnRepeatRunning = Boolean(spinnerEl) && item0.querySelector('.status-col .spinner') === spinnerEl;

  // 下载中终止按钮可用，点击发 cancelDownload
  const cancelBtn = item0.querySelector('.cancel-btn');
  clearSent();
  cancelBtn.click();
  results.cancelMsgSent = Boolean(lastMsg('cancelDownload') && lastMsg('cancelDownload').id === rowId);
  results.cancelBtnDisabledAfterClick = cancelBtn.disabled === true;

  // cancelled 状态：显示重试图标
  window.__sendFromExt({ type: 'itemStatus', id: rowId, status: 'cancelled' });
  results.cancelledHasRetryBtn = Boolean(item0.querySelector('.retry-btn')) && !item0.querySelector('.cancel-btn').disabled === false;

  // 进度卡片 downloadFormat 和 downloadUpdate
  window.__sendFromExt({ type: 'downloadFormat', formatText: '已选最高清：[80-7]' });
  results.formatTextSet = $('dlProgFormat').textContent === '已选最高清：[80-7]';
  window.__sendFromExt({ type: 'downloadUpdate', logText: '日志正文', taskLabel: '第 1/1 个', videoTitle: '测试标题', percent: 73.26, sizeText: '50 / 100 MiB', speedText: '2 MiB/s' });
  results.progressUpdateText = $('luxLog').textContent === '日志正文' && $('dlProgTitle').textContent.includes('测试标题') && $('dlProgPct').textContent === '73.3%' && $('dlProgFill').style.width === '73.26%' && $('dlProgMeta').textContent.includes('50 / 100 MiB') && $('dlProgMeta').textContent.includes('2 MiB/s');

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
  results.endMetaText = $('dlProgMeta').textContent;

  // envOk=false 时下载禁用
  window.__sendFromExt({ type: 'envStatus', env: { goInstalled: false, luxInstalled: true } });
  results.downloadDisabledWhenEnvMissing = $('downloadBtn').disabled === true && $('stGo').className === 'err';

  // 10. 拖拽分栏最小宽度与保存
  clearSent();
  const divider = $('divider');
  divider.dispatchEvent(new MouseEvent('mousedown', { clientX: 400, bubbles: true }));
  document.dispatchEvent(new MouseEvent('mousemove', { clientX: -1000, bubbles: true }));
  document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  results.leftWidthMinClamp = Math.round(document.querySelector('.left-col').getBoundingClientRect().width) === 580 && Boolean(lastMsg('saveLeftWidth'));

  return results;
})()`;

async function main() {
  const argMode = (process.argv.find((a) => a.startsWith('--mode=')) || '').split('=')[1];
  const mode = argMode || (fs.existsSync(path.join(ROOT, 'src/webview/dom.js')) ? 'modular' : 'legacy');
  // 随机选未占用的空闲端口，防止残留测试浏览器实例占用端口导致连错浏览器
  let port = 20000 + Math.floor(Math.random() * 20000);
  while (await cdp.isCdpAlive(port) || await cdp.isCdpAlive(port + 3)) {
    port = 20000 + Math.floor(Math.random() * 20000);
  }
  const profileDir = path.join(os.tmpdir(), 'lux-test-profile-' + Date.now());

  // 跑两组初始场景（Cookie 未保存 / 已保存）覆盖首屏差异
  const scenarios = [];
  let roundIdx = 0;
  for (const saved of [false, true]) {
    const curPort = port + roundIdx * 3;
    roundIdx++;
    const summary = saved ? { saved: true, length: 2312 } : { saved: false };
    const html = buildTestHtml(mode, summary);
    const htmlFile = path.join(os.tmpdir(), `lux-behavior-${saved ? 'saved' : 'empty'}-${curPort}.html`);
    fs.writeFileSync(htmlFile, html);

    cdp.launchBrowser({ port: curPort, profileDir: profileDir + '-' + roundIdx, url: 'file:///' + htmlFile.split(path.sep).join('/') });
    for (let i = 0; i < 40; i++) { await new Promise((r) => setTimeout(r, 300)); if (await cdp.isCdpAlive(curPort)) break; }
    await new Promise((r) => setTimeout(r, 1200));

    const targets = await (await fetch(`http://127.0.0.1:${curPort}/json/list`)).json();
    const page = targets.find((t) => t.type === 'page' && t.url.includes(`lux-behavior-${saved ? 'saved' : 'empty'}-${curPort}.html`));
    if (!page) throw new Error('测试页未找到');

    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r) => ws.on('open', r));
    let msgId = 0;
    const call = (expression) => new Promise((resolve, reject) => {
      const id = ++msgId;
      const timer = setTimeout(() => reject(new Error('CDP 执行超时')), 30000);
      const handler = (d) => {
        const m = JSON.parse(d.toString());
        if (m.id === id) { clearTimeout(timer); ws.off('message', handler); resolve(m.result); }
      };
      ws.on('message', handler);
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    });

    const res = await call(PAGE_TEST_SCRIPT);
    if (res.exceptionDetails) {
      console.error('页面脚本异常:', JSON.stringify(res.exceptionDetails).slice(0, 1000));
    }
    scenarios.push({ saved, value: (res && res.result && res.result.value) || res });
    ws.close();

    // 每轮都关闭测试浏览器，避免残留
    const ver = await (await fetch(`http://127.0.0.1:${curPort}/json/version`)).json();
    const ws2 = new WebSocket(ver.webSocketDebuggerUrl);
    ws2.on('open', () => ws2.send(JSON.stringify({ id: 1, method: 'Browser.close' })));
    await new Promise((r) => setTimeout(r, 800));
  }

  const out = { mode, scenarios };
  const outJson = JSON.stringify(out, null, 2);
  const savePath = process.argv.find((a) => a.startsWith('--out='));
  if (savePath) {
    fs.writeFileSync(savePath.split('=')[1], outJson);
  }
  console.log(outJson);

  // 输出断言摘要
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
