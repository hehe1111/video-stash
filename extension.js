const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile, execFileSync } = require('child_process');
const vscode = require('vscode');
const cdp = require('./cdp');

let cachedEnv = { checked: false, goInstalled: false, goVersion: '', luxInstalled: false, luxVersion: '', luxBin: '' };

function tryExecAsync(cmd, args, timeoutMs = 2000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      if (err) return resolve({ ok: false, output: '' });
      resolve({ ok: true, output: String(stdout || '').trim() });
    });
  });
}

async function checkLocalEnvAsync() {
  const goCandidates = [
    'go',
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Go', 'bin', 'go.exe'),
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Go', 'bin', 'go.exe') : null,
  ].filter(Boolean);
  const configuredLux = vscode.workspace.getConfiguration('luxBilibili').get('luxPath', '');
  const luxCandidates = [
    configuredLux,
    path.join(os.homedir(), 'go', 'bin', 'lux.exe'),
    process.env.GOPATH ? path.join(process.env.GOPATH.split(path.delimiter)[0], 'bin', 'lux.exe') : null,
    'lux',
  ].filter(Boolean);

  // 并行测所有候选，找到第一个可用的，提速
  const goResults = await Promise.all(goCandidates.map(async (bin) => ({ bin, r: await tryExecAsync(bin, ['version']) })));
  const goHit = goResults.find((x) => x.r.ok && /go\d+\.\d+/.test(x.r.output));
  const luxResults = await Promise.all(luxCandidates.map(async (bin) => ({ bin, r: await tryExecAsync(bin, ['--version']) })));
  const luxHit = luxResults.find((x) => x.r.ok);

  cachedEnv = {
    checked: true,
    goInstalled: Boolean(goHit),
    goVersion: goHit ? ((goHit.r.output.match(/go\d+(?:\.\d+)+/) || [])[0] || goHit.r.output.slice(0, 30)) : '',
    luxInstalled: Boolean(luxHit),
    luxVersion: luxHit ? (luxHit.r.output.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0]?.slice(0, 40) || 'lux') : '',
    luxBin: luxHit ? luxHit.bin : '',
  };
  return cachedEnv;
}

/** 跨平台杀整棵进程树（包含 lux 拉起的 ffmpeg 等子进程），防止残留后台继续下载 */
function killProcessTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
  } else {
    try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch {} }
  }
}

function tryExecSync(cmd, args, timeoutMs = 2000) {
  try {
    const out = execFileSync(cmd, args, { timeout: timeoutMs, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true, output: String(out || '').trim() };
  } catch {
    return { ok: false, output: '' };
  }
}

/** 同步快速检测本机 Go 与 Lux（实测合计约 50~80ms），直接出结果无悬挂风险 */
function checkLocalEnvSync() {
  const goCandidates = [
    'go',
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Go', 'bin', 'go.exe'),
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Go', 'bin', 'go.exe') : null,
  ].filter(Boolean);

  let goInstalled = false;
  let goVersion = '';
  for (const bin of goCandidates) {
    const r = tryExecSync(bin, ['version']);
    if (r.ok && /go\d+\.\d+/.test(r.output)) {
      goInstalled = true;
      goVersion = (r.output.match(/go\d+(?:\.\d+)+/) || [])[0] || r.output.slice(0, 30);
      break;
    }
  }

  const configuredLux = vscode.workspace.getConfiguration('luxBilibili').get('luxPath', '');
  const luxCandidates = [
    configuredLux,
    path.join(os.homedir(), 'go', 'bin', 'lux.exe'),
    process.env.GOPATH ? path.join(process.env.GOPATH.split(path.delimiter)[0], 'bin', 'lux.exe') : null,
    'lux',
  ].filter(Boolean);

  let luxInstalled = false;
  let luxVersion = '';
  let luxBin = '';
  for (const bin of luxCandidates) {
    const r = tryExecSync(bin, ['--version']);
    if (r.ok) {
      luxInstalled = true;
      luxBin = bin;
      luxVersion = r.output.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0]?.slice(0, 40) || 'lux';
      break;
    }
  }

  cachedEnv = { checked: true, goInstalled, goVersion, luxInstalled, luxVersion, luxBin };
  return cachedEnv;
}

const SECRET_KEY = 'bilibili.cookie';
const BILI_URL = 'https://www.bilibili.com/';
let panel = null;
let pollTimer = null;

function getPort() {
  return vscode.workspace.getConfiguration('luxBilibili').get('cdpPort', cdp.DEFAULT_PORT);
}

/** 返回 Cookie 关键字段摘要（不泄露完整值） */
function summarizeCookie(raw) {
  if (!raw) return { saved: false };
  const jar = {};
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    jar[k] = v;
  }
  const pick = (k) => (jar[k] ? `${jar[k].slice(0, 6)}…(${jar[k].length}字符)` : '❌ 缺失');
  return {
    saved: true,
    length: raw.length,
    SESSDATA: pick('SESSDATA'),
    bili_jct: pick('bili_jct'),
    DedeUserID: jar.DedeUserID || '❌ 缺失',
    hasSessdata: Boolean(jar.SESSDATA),
  };
}

async function verifyCookie(cookie) {
  const res = await fetch('https://api.bilibili.com/x/web-interface/nav', {
    headers: {
      Cookie: cookie,
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Referer: 'https://www.bilibili.com/',
    },
  });
  return res.json();
}

function getHtml(webview, scriptUri, initialLeftWidth = 580, initialDir = '', initialEnv = cachedEnv, initialSummary = { saved: false }) {
  const nonce = String(Date.now()) + String(Math.random()).slice(2);
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}' ${webview.cspSource};">
<style>
  * { box-sizing: border-box; }
  body { font-family: var(--vscode-font-family); padding: 16px; margin: 0; color: var(--vscode-foreground); }
  button { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; padding: 6px 14px; border-radius: 4px; cursor: pointer; margin-right: 8px; margin-bottom: 6px; }
  button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
  button.outline { background: transparent; color: var(--vscode-foreground); border: 1px solid var(--vscode-input-border, #555); }
  button.outline:hover { background: var(--vscode-toolbar-hoverBackground); }
  .btn-col { display: inline-flex; flex-direction: column; align-items: stretch; gap: 8px; width: auto; }
  .btn-col button { margin: 0; width: auto; white-space: nowrap; text-align: center; padding: 6px 24px; }
  .btn-row { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
  .btn-row button { margin: 0; }
  textarea { width: 100%; max-width: 100%; height: 140px; min-height: 80px; resize: vertical; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border); padding: 8px; font-family: monospace; }
  input.link-input, input.dir-input { background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, #555); border-radius: 3px; font-family: inherit; font-size: 12px; box-sizing: border-box; }
  input.dir-input { height: 32px; padding: 4px 12px; line-height: 22px; font-size: 13px; }
  input.link-input { height: 30px; padding: 4px 30px 4px 12px; line-height: 22px; }
  fieldset.clean-fs { border: none; padding: 0; margin: 0; min-width: 0; }
  fieldset.clean-fs:disabled { opacity: 0.45; }
  .zone-sep { border: none; border-top: 1px solid var(--vscode-panel-border, #444); margin: 20px 0 14px; }
  .input-box { flex: 1; position: relative; display: flex; align-items: center; min-width: 0; }
  .input-box input { width: 100%; }
  .clear-btn { position: absolute; right: 4px; top: 50%; transform: translateY(-50%); display: flex; align-items: center; justify-content: center; width: 22px; height: 22px; padding: 0; margin: 0; background: transparent; color: var(--vscode-foreground); opacity: 0.65; border: none; font-size: 13px; line-height: 1; border-radius: 3px; }
  .clear-btn:hover { opacity: 1; background: var(--vscode-toolbar-hoverBackground); }
  .link-item { margin-bottom: 10px; }
  .link-row { display: flex; align-items: center; gap: 8px; height: 30px; }
  .link-row .del-btn { height: 30px; padding: 0 14px; margin: 0; box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }
  .link-row .cancel-btn { height: 30px; padding: 0 10px; margin: 0; font-size: 12px; box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; color: var(--vscode-errorForeground, #f14c4c); border-color: rgba(241, 76, 76, 0.5); }
  .link-err { display: none; color: var(--vscode-errorForeground, #f14c4c); font-size: 12px; margin-top: 4px; }
  .status-col { flex: 0 0 60px; width: 60px; height: 30px; display: flex; align-items: center; justify-content: flex-start; gap: 6px; }
  .prog-wrap { display: flex; align-items: center; gap: 5px; }
  .prog-track { position: relative; width: 52px; height: 6px; background: rgba(128,128,128,0.25); border-radius: 3px; overflow: hidden; }
  .prog-fill { height: 100%; background: var(--vscode-progressBar-background, #0e70c0); border-radius: 3px; transition: width .2s; }
  .prog-fill.indet { position: absolute; width: 40% !important; animation: luxSlide 1.1s infinite ease-in-out; }
  @keyframes luxSlide { 0% { left: -40%; } 100% { left: 100%; } }
  .prog-text { font-size: 11px; min-width: 32px; text-align: right; opacity: .85; }
  .icon-btn { background: transparent; border: none; color: var(--vscode-foreground); cursor: pointer; padding: 3px; margin: 0; display: inline-flex; align-items: center; justify-content: center; border-radius: 3px; }
  .icon-btn:hover { background: var(--vscode-toolbar-hoverBackground); }
  .spinner { display: inline-block; width: 12px; height: 12px; border: 2px solid var(--vscode-progressBar-background, #0e70c0); border-right-color: transparent; border-radius: 50%; animation: spinRound .7s linear infinite; vertical-align: -1px; margin-right: 6px; }
  @keyframes spinRound { to { transform: rotate(360deg); } }
  .dl-actions { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
  .dl-actions button { margin: 0; }
  button:disabled { opacity: 0.4; cursor: not-allowed; }
  .dl-wrap { display: inline-block; }
  pre { background: var(--vscode-editor-inactiveSelectionBackground); padding: 10px; border-radius: 4px; white-space: pre-wrap; word-break: break-all; margin: 0 0 14px; }
  details.fold { margin-bottom: 14px; }
  details.fold summary { cursor: pointer; font-weight: 600; font-size: 13px; user-select: none; }
  details.fold[open] summary { margin-bottom: 10px; }
  h3 { margin-top: 0; margin-bottom: 8px; font-size: 13px; }
  .ok { color: var(--vscode-testing-iconPassed); }
  .err { color: var(--vscode-errorForeground); }
  .mini-status { margin-bottom: 10px; line-height: 1.7; font-size: 13px; }
  .mini-status .ok { font-weight: 600; }
  .env-box { margin-bottom: 12px; padding-bottom: 10px; border-bottom: 1px solid var(--vscode-panel-border, #444); }
  .env-title { display: flex; align-items: center; justify-content: space-between; font-weight: 600; font-size: 13px; margin-bottom: 4px; }
  .layout { display: flex; align-items: stretch; min-height: calc(100vh - 32px); }
  .left-col { flex: 0 0 580px; min-width: 580px; padding-right: 14px; }
  .divider { flex: 0 0 9px; width: 9px; cursor: col-resize; position: relative; user-select: none; }
  .divider::after { content: ''; position: absolute; top: 0; bottom: 0; left: 4px; width: 1px; background: var(--vscode-panel-border, #444); transition: background .15s; }
  .divider:hover::after, .divider.dragging::after { background: var(--vscode-focusBorder); width: 2px; left: 3.5px; }
  .width-tip { position: absolute; top: 8px; right: 12px; display: none; padding: 2px 8px; border-radius: 4px; background: var(--vscode-editorHoverWidget-background, #2d2d2d); color: var(--vscode-editorHoverWidget-foreground, #fff); border: 1px solid var(--vscode-editorHoverWidget-border, #555); font-size: 12px; white-space: nowrap; z-index: 10; pointer-events: none; }
  .divider.dragging .width-tip { display: block; }
  .right-col { flex: 1; min-width: 0; padding-left: 14px; }
  .tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--vscode-panel-border); margin-bottom: 16px; }
  .tab-btn { background: transparent; color: var(--vscode-tab-inactiveForeground); border: none; border-bottom: 2px solid transparent; border-radius: 0; padding: 8px 12px; margin: 0; font-size: 13px; }
  .tab-btn.active { color: var(--vscode-tab-activeForeground); border-bottom-color: var(--vscode-focusBorder); font-weight: 600; }
  .tab-btn:hover { color: var(--vscode-tab-hoverForeground); }
  .tab-panel { display: none; }
  .tab-panel.active { display: block; }
  .hint { margin: 0 0 8px; line-height: 1.5; }
  @media (max-width: 760px) {
    .layout { flex-direction: column; min-height: auto; }
    .left-col { flex: 1 1 auto !important; width: 100% !important; padding-right: 0; }
    .divider { display: none; }
    .right-col { border-top: 1px solid var(--vscode-panel-border); padding-left: 0; padding-top: 16px; width: 100%; }
  }
</style>
</head>
<body>

  <div class="layout">
    <div class="left-col">
      <div class="tabs">
        <button class="tab-btn active" id="tabBtnAuto" data-tab="auto">自动抓取 Cookie</button>
        <button class="tab-btn" id="tabBtnManual" data-tab="manual">手动粘贴 Cookie</button>
      </div>

      <div class="tab-panel active" id="panel-auto">
        <div class="btn-col">
          <button id="launchCdp">打开 / 复用受控 Chrome</button>
          <button id="fetchNow" class="outline">立即抓一次 Cookie</button>
          <button id="importFile" class="outline">从 Cookie 文件导入恢复</button>
          <button id="stopPoll" class="outline">停止自动监听</button>
        </div>
      </div>

      <div class="tab-panel" id="panel-manual">
        <p class="hint">粘贴完整 Cookie（F12 → Network → 请求头 Cookie，需含 SESSDATA），粘贴后自动保存并验证：</p>
        <textarea id="cookieInput" placeholder="SESSDATA=xxx; bili_jct=xxx; DedeUserID=xxx; ..."></textarea>
      </div>

      <hr class="zone-sep">

      <div class="download-zone">
        <fieldset id="cookieGate" class="clean-fs"${initialSummary.saved ? '' : ' disabled'}>
          <div style="display:flex; align-items:center; gap:8px; margin-bottom:8px">
            <button id="chooseDir" class="outline" type="button" style="margin:0; padding:6px 16px"><span id="dirSpin" class="spinner" style="display:none"></span><span id="chooseDirLabel">选择保存目录</span></button>
            <button id="openDirBtn" class="outline" type="button" style="margin:0; padding:6px 16px" title="在系统资源管理器中打开保存目录" disabled>打开保存目录</button>
          </div>
          <input type="text" id="dirPathInput" class="dir-input" style="width:100%; margin-bottom:10px; box-sizing:border-box" placeholder="目录绝对路径（可选目录后自动填入，也可手动修改）" value="${String(initialDir || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')}">

          <fieldset id="dirGate" class="clean-fs" disabled>
            <div class="dl-actions">
              <button id="addLinkBtn" class="outline" type="button">增加链接输入框</button>
              <span class="dl-wrap" title="输入框里必须都有合法的 B 站链接">
                <button id="downloadBtn" type="button" disabled>下载</button>
              </span>
            </div>
            <div id="linksContainer"></div>
          </fieldset>
        </fieldset>
      </div>
    </div>

    <div class="divider" id="divider" title="拖拽调整左右分栏宽度"><div class="width-tip" id="widthTip"></div></div>

    <div class="right-col">
      <h3>结果区域</h3>

      <div class="env-box">
        <div class="env-title">
          <span>本机运行环境</span>
          <button id="recheckEnvBtn" class="secondary" type="button" style="padding:2px 8px; font-size:12px"><span id="recheckSpin" class="spinner" style="display:none; width:10px; height:10px; margin-right:4px"></span><span id="recheckLabel">重新检测</span></button>
        </div>
        <div class="mini-status" style="margin-bottom:0" title="点击右上角「重新检测」可刷新环境状态">
          <div id="stGo" class="${initialEnv.goInstalled ? 'ok' : 'err'}">${initialEnv.goInstalled ? `Go 环境：✅ 已安装（${initialEnv.goVersion || ''}）` : 'Go 环境：❌ 未安装（下载功能需要先安装 Go）'}</div>
          <div id="stLux" class="${initialEnv.luxInstalled ? 'ok' : 'err'}">${initialEnv.luxInstalled ? `Lux 工具：✅ 已安装（${initialEnv.luxVersion || ''}）` : 'Lux 工具：❌ 未安装'}</div>
        </div>
      </div>

      <div class="mini-status">
        <div id="stSaved" class="${initialSummary.saved ? 'ok' : ''}">${initialSummary.saved ? 'Cookie 状态：✅ 已保存' : 'Cookie 状态：❌ 未保存'}</div>
        <div id="stVerify">验证状态：尚未测试</div>
      </div>
      <pre id="cdpStatus">CDP 状态：未连接</pre>

      <details class="fold">
        <summary>当前已保存 Cookie 状态（SecretStorage 加密存储）</summary>
        <div class="btn-row">
          <button id="verifySaved" class="secondary">重新验证已保存的 Cookie</button>
          <button id="copyLux" class="secondary">复制 lux -c 命令参数</button>
          <button id="clearCookie" class="secondary">清除已保存 Cookie</button>
        </div>
        <pre id="status">${initialSummary.saved ? JSON.stringify(initialSummary, null, 2).replace(/</g, '\\u003c') : '尚未保存 Cookie'}</pre>
      </details>

      <details class="fold">
        <summary>B 站登录验证结果（nav 接口）</summary>
        <pre id="verifyResult" style="margin-bottom:0">尚未验证</pre>
      </details>

      <details class="fold" id="dlLogFold">
        <summary>Lux 下载日志</summary>

        <div id="dlProgressCard" style="display:none; margin-top:10px; margin-bottom:12px; padding:10px 12px; background:var(--vscode-editor-inactiveSelectionBackground); border-radius:4px">
          <div id="dlProgTitle" style="font-size:13px; font-weight:600; margin-bottom:4px; word-break:break-all">准备下载…</div>
          <div id="dlProgFormat" style="font-size:12px; color:var(--vscode-textLink-foreground); margin-bottom:8px; word-break:break-all"></div>
          <div style="display:flex; align-items:center; gap:10px; margin-bottom:6px">
            <div style="flex:1; height:10px; background:rgba(128,128,128,0.25); border-radius:5px; overflow:hidden">
              <div id="dlProgFill" style="height:100%; width:0%; background:var(--vscode-progressBar-background, #0e70c0); transition:width .15s"></div>
            </div>
            <span id="dlProgPct" style="font-size:14px; font-weight:600; min-width:44px; text-align:right">0%</span>
          </div>
          <div id="dlProgMeta" style="font-size:12px; opacity:0.8"></div>
        </div>

        <pre id="luxLog" style="margin-bottom:0">暂无下载任务</pre>
      </details>
    </div>
  </div>

<script nonce="${nonce}">window.__INIT_STATE__ = ${JSON.stringify({ leftWidth: initialLeftWidth, envOk: Boolean(initialEnv.goInstalled && initialEnv.luxInstalled) })};</script>
<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

async function createPanel(context) {
  if (panel) {
    panel.reveal(vscode.ViewColumn.One);
    return;
  }
  panel = vscode.window.createWebviewPanel(
    'luxBilibiliPanel',
    'B 站 Cookie 获取验证',
    vscode.ViewColumn.One,
    { enableScripts: true, retainContextWhenHidden: true }
  );

  // 首屏直接完成环境与 Cookie 探测并把结果写进 HTML，彻底消除「检测中/检查中」中间态
  const initialEnv = checkLocalEnvSync();
  const rawCookie = await context.secrets.get(SECRET_KEY);
  const initialSummary = summarizeCookie(rawCookie);

  panel.webview.html = getHtml(
    panel.webview,
    panel.webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, 'webview.js')),
    context.workspaceState.get('leftWidth', 580),
    context.workspaceState.get('downloadDir', ''),
    initialEnv,
    initialSummary
  );

  const postCdpStatus = (text, ok = false) => {
    panel?.webview.postMessage({ type: 'cdpStatus', text, ok });
  };

  let verifyState = { tested: false };

  const pushSummary = async () => {
    const raw = await context.secrets.get(SECRET_KEY);
    panel?.webview.postMessage({ type: 'summary', summary: summarizeCookie(raw), verify: verifyState });
  };

  const runVerify = async (cookie) => {
    try {
      const data = await verifyCookie(cookie);
      panel?.webview.postMessage({ type: 'verifyResult', data });
      const ok = Boolean(data && data.code === 0 && data.data && data.data.isLogin);
      verifyState = { tested: true, ok, uname: ok && data.data ? data.data.uname : '' };
      await pushSummary();
      return ok;
    } catch (err) {
      panel?.webview.postMessage({ type: 'verifyResult', error: '请求失败: ' + (err instanceof Error ? err.message : String(err)) });
      verifyState = { tested: true, ok: false, uname: '' };
      await pushSummary();
      return false;
    }
  };

  const saveAndVerify = async (cookie) => {
    await context.secrets.store(SECRET_KEY, cookie.trim());
    await pushSummary();
    return runVerify(cookie.trim());
  };

  const stopPolling = () => {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const grabOnce = async (silentIfNotLoggedIn) => {
    try {
      const res = await cdp.fetchBilibiliCookies(getPort());
      if (res.hasSessdata) {
        const ok = await saveAndVerify(res.cookieString);
        postCdpStatus(`✅ 已通过 CDP 自动抓到登录 Cookie（共 ${res.count} 个字段，含 SESSDATA，DedeUserID=${res.dedeUserId}），${ok ? 'B 站登录验证通过！' : '已保存，但 nav 验证未通过'}` , true);
        return true;
      }
      if (!silentIfNotLoggedIn) {
        postCdpStatus(`已连接受控 Chrome，当前抓到 ${res.count} 个 Cookie，但还没有 SESSDATA（请先在受控 Chrome 里登录 B 站）`);
      }
      return false;
    } catch (err) {
      if (!silentIfNotLoggedIn) postCdpStatus('抓取失败：' + (err instanceof Error ? err.message : String(err)));
      return false;
    }
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const openOrReuseAndEnsureLogin = async () => {
    const port = getPort();
    const profileDir = path.join(context.globalStorageUri.fsPath, 'chrome-profile');
    const customPath = vscode.workspace.getConfiguration('luxBilibili').get('chromePath', '');

    if (await cdp.isCdpAlive(port)) {
      const { reused } = await cdp.openOrReuseBiliTab(port, BILI_URL);
      postCdpStatus(
        reused
          ? '已复用正在运行的 Chrome 窗口和已有 B 站标签（未重启浏览器），正在检查登录态…'
          : '已复用正在运行的 Chrome 窗口（新开了一个 B 站标签），正在检查登录态…'
      );
    } else {
      postCdpStatus('受控 Chrome 未在运行，正在用固定 profile 启动（保留历史登录态）…');
      const exe = cdp.launchBrowser({ port, profileDir, url: BILI_URL, customPath });
      // 等待 CDP 端口就绪
      let ready = false;
      for (let i = 0; i < 30; i++) {
        await sleep(500);
        if (await cdp.isCdpAlive(port)) { ready = true; break; }
      }
      if (!ready) throw new Error(`受控 Chrome 已拉起但 15 秒内未连上调试端口 (${exe})，请检查端口是否被占用`);
    }

    // 1) 先看浏览器当前 Cookie 是否已带 SESSDATA（已登录直接复用）
    if (await grabOnce(true)) {
      return;
    }

    // 2) 浏览器未登录 → 若插件本地已存过含 SESSDATA 的 Cookie，自动回灌注入恢复登录态，避免重新扫码
    const saved = await context.secrets.get(SECRET_KEY);
    if (saved && saved.includes('SESSDATA=')) {
      postCdpStatus('浏览器当前未登录，正在把插件已保存的 Cookie 注入浏览器恢复登录态（避免重新扫码）…');
      try {
        await cdp.injectCookiesToBrowser(port, saved);
        await sleep(2500);
        if (await grabOnce(true)) {
          postCdpStatus('✅ 已通过注入本地 Cookie 恢复浏览器登录态，无需重新扫码！', true);
          return;
        }
      } catch (e) {
        postCdpStatus('自动注入 Cookie 出错：' + (e instanceof Error ? e.message : String(e)) + '，请扫码登录一次');
      }
    }

    // 3) 本地 Cookie 无效或没有 → 让用户在受控 Chrome 里登录，自动监听抓取
    startPolling();
  };

  const startPolling = () => {
    stopPolling();
    const deadline = Date.now() + 5 * 60 * 1000; // 最多监听 5 分钟
    let checking = false;
    postCdpStatus('正在等待你在受控 Chrome 中登录 B 站（每 2.5 秒自动检测一次，检测到 SESSDATA 自动保存）…');
    pollTimer = setInterval(async () => {
      if (Date.now() > deadline) {
        stopPolling();
        postCdpStatus('监听超时已停止（5 分钟未检测到登录），可点击「立即手动抓一次 Cookie」重试');
        return;
      }
      if (checking) return;
      checking = true;
      try {
        if (await cdp.isCdpAlive(getPort())) {
          const done = await grabOnce(true);
          if (done) stopPolling();
        } else {
          postCdpStatus('等待受控 Chrome 启动调试端口（或 Chrome 已被关闭）…');
        }
      } finally {
        checking = false;
      }
    }, 2500);
  };

  panel.onDidDispose(() => {
    stopPolling();
    panel = null;
  });

  const resolveLuxBin = () => {
    const configured = vscode.workspace.getConfiguration('luxBilibili').get('luxPath', '');
    if (configured) return configured;
    const defaultBin = 'C:\\Users\\cdm\\go\\bin\\lux.exe';
    if (fs.existsSync(defaultBin)) return defaultBin;
    return 'lux';
  };

  const runningIds = new Set();
  const cancelHandlers = new Map();
  let isBatchRunning = false;

  const pushBusyState = () => {
    const busy = isBatchRunning || runningIds.size > 0;
    panel?.webview.postMessage({ type: 'downloadBusyState', busy });
  };

  const postItemStatus = (id, status, percent) => {
    panel?.webview.postMessage({ type: 'itemStatus', id, status, percent });
  };

  /** 先用 lux -i 探测全部可用视频流格式 */
  const probeLuxStreams = (luxBin, cookie, url, onChild) => {
    return new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      let done = false;
      const child = spawn(luxBin, ['-i', '-c', cookie, url], { windowsHide: true });
      if (typeof onChild === 'function') onChild(child);

      const finishProbe = (res) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (typeof onChild === 'function') onChild(null);
        resolve(res);
      };

      const timer = setTimeout(() => {
        try { child.kill(); } catch {}
        finishProbe({ ok: false, streams: [], title: '' });
      }, 30000);

      child.stdout?.on('data', (d) => { stdout += d.toString(); });
      child.stderr?.on('data', (d) => { stderr += d.toString(); });
      child.on('error', () => {
        finishProbe({ ok: false, streams: [], title: '' });
      });
      child.on('close', (code) => {
        if (done) return;
        clearTimeout(timer);
        const clean = (stdout + '\n' + stderr).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
        const titleM = clean.match(/^\s*Title:\s*(.+)$/m);
        const title = titleM ? titleM[1].trim() : '';
        const streams = [];
        let cur = null;
        for (const line of clean.split(/\r?\n/)) {
          const idM = line.match(/^\s*\[([^\]]+)\]\s*-{3,}/);
          if (idM) {
            cur = { id: idM[1].trim(), quality: '', size: '' };
            streams.push(cur);
            continue;
          }
          if (cur) {
            const qM = line.match(/^\s*Quality:\s*(.+)$/);
            if (qM) { cur.quality = qM[1].trim(); continue; }
            const sM = line.match(/^\s*Size:\s*(.+)$/);
            if (sM) cur.size = sM[1].trim();
          }
        }
        if (typeof onChild === 'function') onChild(null);
        resolve({ ok: code === 0 && streams.length > 0, streams, title });
      });
    });
  };

  /** 选择最高清格式：按分辨率档位排序，兼顾 60帧/HDR/高码率；同档优先 avc1 保证兼容 */
  const pickBestStream = (streams) => {
    if (!streams || streams.length === 0) return null;
    const score = (q) => {
      const s = q.toUpperCase();
      let base = 0;
      if (s.includes('8K') || s.includes('4320')) base = 8000;
      else if (s.includes('4K') || s.includes('2160')) base = 4000;
      else if (s.includes('2K') || s.includes('1440')) base = 2500;
      else if (s.includes('1080')) base = 1080;
      else if (s.includes('720')) base = 720;
      else if (s.includes('480')) base = 480;
      else if (s.includes('360')) base = 360;
      else if (s.includes('240')) base = 240;
      else base = 100;
      if (/60\s*(帧|FPS)/i.test(s) || s.includes('60帧')) base += 30;
      if (s.includes('HDR') || q.includes('杜比') || q.includes('高码率')) base += 50;
      if (s.includes('AVC1') || s.includes('H264')) base += 2; // 同画质优先 H.264 通用编码
      return base;
    };
    return streams
      .map((st, idx) => ({ st, sc: score(st.quality), idx }))
      .sort((a, b) => (b.sc - a.sc) || (a.idx - b.idx))[0].st;
  };

  /** 执行单条链接的 lux 下载：先探测并选最高清格式，再下载并解析百分比推进进度条 */
  let logLines = [];
  let pendingLine = '';

  const pushFormalLog = (line) => {
    const t = String(line).replace(/\s+$/, '');
    if (!t.trim()) return;
    logLines.push(t);
    if (logLines.length > 400) logLines = logLines.slice(-300);
  };

  /** 解析 lux 进度条片段，提取百分比、大小对、速度 */
  const parseProgressInfo = (text, info) => {
    const pctMatches = [...text.matchAll(/(\d{1,3}(?:\.\d+)?)\s*%/g)];
    if (pctMatches.length > 0) {
      const p = parseFloat(pctMatches[pctMatches.length - 1][1]);
      if (!Number.isNaN(p) && p >= 0 && p <= 100) info.percent = p;
    }
    const sizeM = text.match(/([\d.]+)\s*(KiB|MiB|GiB)\s*\/\s*([\d.]+)\s*(KiB|MiB|GiB)/i);
    if (sizeM) info.sizeText = `${sizeM[1]} / ${sizeM[3]} ${sizeM[4]}`;
    const speedM = text.match(/([\d.]+)\s*(KiB|MiB|GiB)\s*\/?\s*p?\/s/i);
    if (speedM) info.speedText = `${speedM[1]} ${speedM[2]}/s`;
    const titleM = text.match(/^\s*Title:\s*(.+)$/im);
    if (titleM) info.videoTitle = titleM[1].trim();
  };

  const isAsciiProgressLine = (text) => /\[[>=\-\s]{8,}\]/.test(text);

  /** 模拟终端：\r 覆盖当前行，\n 才提交为新行；进度条不进文本日志，单独走进度条卡片 */
  const runSingleLux = async (id, url, dir, cookie, label = '') => {
    if (runningIds.has(id)) return 'error';
    runningIds.add(id);
    let cancelled = false;
    let activeChild = null;
    cancelHandlers.set(id, () => {
      if (cancelled) return;
      cancelled = true;
      if (activeChild && activeChild.pid) killProcessTree(activeChild.pid);
    });
    pushBusyState();

    const luxBin = cachedEnv.luxBin || resolveLuxBin();
    fs.mkdirSync(dir, { recursive: true });

    const info = { percent: null, sizeText: '', speedText: '', videoTitle: '' };
    const taskLabel = label || url;
    let lastEmitAt = 0;

    const emitUpdate = (force = false) => {
      const now = Date.now();
      if (!force && now - lastEmitAt < 150) return;
      lastEmitAt = now;
      panel?.webview.postMessage({
        type: 'downloadUpdate',
        logText: logLines.join('\n'),
        taskLabel,
        percent: info.percent,
        sizeText: info.sizeText,
        speedText: info.speedText,
        videoTitle: info.videoTitle,
      });
    };

    const feedOutput = (raw) => {
      const clean = String(raw).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
      parseProgressInfo(clean, info);
      const parts = clean.split(/(\r\n|\r|\n)/);
      for (let i = 0; i < parts.length; i++) {
        const seg = parts[i];
        if (seg === '\n' || seg === '\r\n') {
          const t = pendingLine.trim();
          pendingLine = '';
          if (t && !isAsciiProgressLine(t)) pushFormalLog(t);
        } else if (seg === '\r') {
          // 回车覆盖：当前行内容作废（进度已提取到 info），后续新文本是同一行的新状态
          const t = pendingLine.trim();
          if (t && !isAsciiProgressLine(t) && !t.includes('%')) pushFormalLog(t);
          pendingLine = '';
        } else if (seg) {
          pendingLine += seg;
          if (pendingLine.length > 800) pendingLine = pendingLine.slice(-400);
        }
      }
      if (info.percent !== null) {
        postItemStatus(id, 'running', info.percent);
      }
      emitUpdate(false);
    };

    const appendNote = (text) => {
      if (pendingLine.trim() && !isAsciiProgressLine(pendingLine)) pushFormalLog(pendingLine);
      pendingLine = '';
      pushFormalLog(text);
      emitUpdate(true);
    };

    postItemStatus(id, 'running', null);
    appendNote(`>>> 正在解析视频格式${label ? `（${label}）` : ''}: ${url}`);
    panel?.webview.postMessage({ type: 'downloadFormat', formatText: '正在解析可用格式…' });

    // 1) 先用 lux -i 探测可用格式并选最高清（支持探测阶段被终止）
    const probe = await probeLuxStreams(luxBin, cookie, url, (c) => { activeChild = c; });

    const finishCancelledBeforeDl = () => {
      activeChild = null;
      runningIds.delete(id);
      cancelHandlers.delete(id);
      pushBusyState();
      postItemStatus(id, 'cancelled');
      appendNote(`>>> 已终止下载（用户取消）：${url}`);
      return 'cancelled';
    };

    if (cancelled) return finishCancelledBeforeDl();

    let best = null;
    if (probe.ok && probe.streams.length > 0) {
      best = pickBestStream(probe.streams);
      pushFormalLog(`>>> 可用视频格式（共 ${probe.streams.length} 个）：`);
      for (const st of probe.streams) {
        const isSelected = best && st.id === best.id;
        const sizeShort = st.size ? `  (${st.size.split(' (')[0]})` : '';
        pushFormalLog(`  ${isSelected ? '▶' : ' '} [${st.id}]  ${st.quality}${sizeShort}${isSelected ? '   ← 本次选择（最高清）' : ''}`);
      }
      emitUpdate(true);
      if (best) {
        // 列表中已用 ▶ 和“本次选择”标出选中项，不再单独重复打一行日志；进度卡片常驻显示所选格式
        panel?.webview.postMessage({ type: 'downloadFormat', formatText: `已选最高清：[${best.id}] ${best.quality}` });
      }
    } else {
      appendNote('格式探测未成功或列表为空，回退使用默认最高清下载');
      panel?.webview.postMessage({ type: 'downloadFormat', formatText: '使用默认清晰度（探测回退）' });
    }

    appendNote(`>>> lux 开始下载${label ? `（${label}）` : ''}: ${url}`);

    return new Promise((resolveTask) => {
      const dlArgs = ['-c', cookie];
      if (best) dlArgs.push('-f', best.id);
      dlArgs.push('-o', dir, url);
      if (cancelled) {
        resolveTask(finishCancelledBeforeDl());
        return;
      }
      const child = spawn(luxBin, dlArgs, { cwd: dir, windowsHide: true });
      activeChild = child;
      child.stdout?.on('data', feedOutput);
      child.stderr?.on('data', feedOutput);

      let settled = false;
      const finish = (status, msg) => {
        if (settled) return;
        settled = true;
        activeChild = null;
        runningIds.delete(id);
        cancelHandlers.delete(id);
        pushBusyState();
        postItemStatus(id, status, status === 'done' ? 100 : undefined);
        appendNote(msg);
        resolveTask(status);
      };

      child.on('error', (err) => {
        finish(cancelled ? 'cancelled' : 'error', cancelled ? `>>> 已终止下载（用户取消）：${url}` : `>>> 启动 lux 失败：${err.message}`);
      });
      child.on('close', (code) => {
        if (cancelled) finish('cancelled', `>>> 已终止下载（用户取消，已下载分片保留可重试续传）：${url}`);
        else if (code === 0) finish('done', `>>> 下载完成：${url}`);
        else finish('error', `>>> 下载失败（exit code=${code}）：${url}，可点击该行右侧重试图标重试`);
      });
    });
  };

  const pushEnvStatus = () => {
    const env = checkLocalEnvSync();
    panel?.webview.postMessage({ type: 'envStatus', env });
    return env;
  };

  panel.webview.onDidReceiveMessage(async (msg) => {
    try {
      switch (msg.type) {
        case 'ready':
          pushEnvStatus();
          await pushSummary();
          if (await cdp.isCdpAlive(getPort())) {
            postCdpStatus('检测到有受控 Chrome 已在运行（可直接点「立即手动抓一次 Cookie」）');
          }
          break;
        case 'openBilibili':
          await vscode.env.openExternal(vscode.Uri.parse(BILI_URL));
          break;
        case 'launchCdp':
          await openOrReuseAndEnsureLogin();
          break;
        case 'fetchNow':
          await grabOnce(false);
          break;
        case 'saveLeftWidth':
          if (typeof msg.width === 'number' && msg.width >= 580) {
            await context.workspaceState.update('leftWidth', msg.width);
          }
          break;
        case 'chooseDir': {
          try {
            panel?.webview.postMessage({ type: 'dirChoosing' });
            postCdpStatus('后端已收到选择目录请求，正在弹出系统目录窗口…（若未看到，请按 Alt+Tab 检查窗口后方）');
            // 先把焦点收回编辑器区域，避免原生对话框落在主窗口后面
            await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
            const currentDir = msg.currentDir || context.workspaceState.get('downloadDir', '');
            const options = {
              title: '选择视频保存目录',
              canSelectFiles: false,
              canSelectFolders: true,
              canSelectMany: false,
            };
            if (currentDir && fs.existsSync(currentDir)) {
              options.defaultUri = vscode.Uri.file(currentDir);
            }
            const pickedDir = await vscode.window.showOpenDialog(options);
            if (pickedDir && pickedDir[0]) {
              const dir = pickedDir[0].fsPath;
              await context.workspaceState.update('downloadDir', dir);
              panel?.webview.postMessage({ type: 'dirSelected', dir });
              panel?.webview.postMessage({ type: 'dirChooseDone', ok: true, message: '已选择保存目录：' + dir });
            } else {
              panel?.webview.postMessage({ type: 'dirChooseDone', ok: false, message: '已取消目录选择' });
            }
          } catch (err) {
            panel?.webview.postMessage({ type: 'dirChooseDone', ok: false, message: '打开目录选择框失败：' + (err && err.message ? err.message : String(err)) });
            vscode.window.showErrorMessage('打开目录选择框失败：' + (err && err.message ? err.message : String(err)));
          }
          break;
        }
        case 'saveDir':
          await context.workspaceState.update('downloadDir', msg.dir || '');
          break;
        case 'openDir': {
          const dir = String(msg.dir || '').trim();
          let isDir = false;
          try {
            isDir = Boolean(dir && fs.existsSync(dir) && fs.statSync(dir).isDirectory());
          } catch {
            isDir = false;
          }
          if (!isDir) {
            vscode.window.showWarningMessage('保存目录不存在或不是有效文件夹，无法打开：' + (dir || '(空)'));
            postCdpStatus('打开目录失败：目录不存在（' + dir + '）');
            return;
          }
          if (process.platform === 'win32') {
            const child = spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' });
            child.unref();
          } else {
            await vscode.env.openExternal(vscode.Uri.file(dir));
          }
          break;
        }
        case 'cancelDownload': {
          const handler = cancelHandlers.get(String(msg.id || ''));
          if (handler) {
            handler();
            postCdpStatus('已发送终止指令，正在停止对应下载进程…');
          }
          break;
        }
        case 'recheckEnv': {
          // 先立刻通知前端显示 loading，再异步检测；保证最短 500ms 的 loading 展示让用户能感知
          panel?.webview.postMessage({ type: 'envChecking' });
          const [env] = await Promise.all([
            checkLocalEnvAsync(),
            new Promise((r) => setTimeout(r, 500)),
          ]);
          panel?.webview.postMessage({ type: 'envStatus', env });
          break;
        }
        case 'download': {
          const env = checkLocalEnvSync();
          panel?.webview.postMessage({ type: 'envStatus', env });
          if (!env.goInstalled || !env.luxInstalled) {
            items.forEach((it) => panel?.webview.postMessage({ type: 'itemStatus', id: it.id, status: 'none' }));
            vscode.window.showWarningMessage('本机缺少 Go 或 Lux，请先安装后再下载');
            panel?.webview.postMessage({ type: 'downloadEnd', successCount: 0, failCount: 0 });
            return;
          }
          const cookie = await context.secrets.get(SECRET_KEY);
          const dir = String(msg.dir || '').trim();
          const items = Array.isArray(msg.items) ? msg.items.filter((it) => it && it.id && it.url) : [];
          if (!cookie) {
            vscode.window.showWarningMessage('尚未保存 Cookie，请先在上方获取 Cookie');
            panel?.webview.postMessage({ type: 'downloadEnd', successCount: 0, failCount: 0 });
            return;
          }
          if (!dir || items.length === 0) {
            panel?.webview.postMessage({ type: 'downloadEnd', successCount: 0, failCount: 0 });
            return;
          }
          await context.workspaceState.update('downloadDir', dir);
          postCdpStatus(`开始下载 ${items.length} 个视频，输出目录：${dir}`, true);
          logLines = [];
          pendingLine = '';
          isBatchRunning = true;
          pushBusyState();
          panel?.webview.postMessage({ type: 'downloadStart', totalCount: items.length });

          let okCount = 0;
          let failCount = 0;
          let cancelCount = 0;
          try {
            for (let i = 0; i < items.length; i++) {
              const it = items[i];
              const label = `第 ${i + 1}/${items.length} 个`;
              const r = await runSingleLux(it.id, String(it.url).trim(), dir, cookie, label);
              if (r === 'done') okCount++;
              else if (r === 'cancelled') cancelCount++;
              else failCount++;
            }
          } finally {
            isBatchRunning = false;
            panel?.webview.postMessage({ type: 'downloadEnd', successCount: okCount, failCount, cancelCount });
            pushBusyState();
          }
          break;
        }
        case 'retryOne': {
          const env = checkLocalEnvSync();
          if (!env.goInstalled || !env.luxInstalled) {
            vscode.window.showWarningMessage('本机缺少 Go 或 Lux，无法重试下载');
            panel?.webview.postMessage({ type: 'itemStatus', id: msg.id, status: 'error' });
            return;
          }
          const cookie = await context.secrets.get(SECRET_KEY);
          const dir = String(msg.dir || '').trim();
          const url = String(msg.url || '').trim();
          if (!cookie || !dir || !url || !msg.id) {
            panel?.webview.postMessage({ type: 'itemStatus', id: msg.id, status: 'error' });
            return;
          }
          await runSingleLux(String(msg.id), url, dir, cookie, '单条重试');
          break;
        }
        case 'importCookieFile': {
          const picked = await vscode.window.showOpenDialog({
            title: '选择之前保存的 Cookie 文件（纯文本，一行 Cookie 字符串）',
            canSelectMany: false,
            filters: { '文本文件': ['txt'] },
          });
          if (!picked || !picked[0]) return;
          const fs = require('fs');
          const raw = fs.readFileSync(picked[0].fsPath, 'utf8').trim().split(/\r?\n/)[0].trim();
          if (!raw.includes('=')) {
            vscode.window.showWarningMessage('文件内容不像有效的 Cookie 字符串');
            return;
          }
          const ok = await saveAndVerify(raw);
          postCdpStatus(ok
            ? '✅ 已从文件导入 Cookie 并验证登录有效，已存入 SecretStorage。以后浏览器掉登录会自动用它恢复。'
            : '已从文件导入并保存 Cookie，但 B 站验证未通过（可能已过期，请重新获取）', ok);
          break;
        }
        case 'stopPoll':
          stopPolling();
          postCdpStatus('已停止自动监听，可随时点击「立即手动抓一次 Cookie」');
          break;
        case 'saveAndVerify':
          await saveAndVerify(msg.cookie);
          break;
        case 'verifySaved': {
          const raw = await context.secrets.get(SECRET_KEY);
          if (!raw) {
            panel?.webview.postMessage({ type: 'verifyResult', error: '还没有保存 Cookie' });
            return;
          }
          await runVerify(raw);
          break;
        }
        case 'copyLux': {
          const raw = await context.secrets.get(SECRET_KEY);
          if (!raw) {
            vscode.window.showWarningMessage('尚未保存 Cookie');
            return;
          }
          await vscode.env.clipboard.writeText(`lux -c "${raw}"`);
          vscode.window.showInformationMessage('已复制 lux -c "<cookie>" 命令到剪贴板');
          break;
        }
        case 'clear':
          await context.secrets.delete(SECRET_KEY);
          verifyState = { tested: false };
          await pushSummary();
          panel?.webview.postMessage({ type: 'verifyResult', error: '已清除 Cookie' });
          break;
      }
    } catch (err) {
      postCdpStatus('操作出错：' + (err instanceof Error ? err.message : String(err)));
    }
  });
}

function activate(context) {
  context.subscriptions.push(
    vscode.commands.registerCommand('luxBilibili.open', () => createPanel(context)),
    vscode.window.registerWebviewViewProvider('luxBilibili.launcher', {
      resolveWebviewView(view) {
        view.webview.options = { enableScripts: true };
        view.webview.html = `<!DOCTYPE html><html><body style="font-family:var(--vscode-font-family);padding:10px">
          <p>Cookie 验证面板会自动在右侧/主编辑区打开。快捷键：Ctrl+Alt+L</p>
        </body></html>`;
        setTimeout(() => createPanel(context), 200);
      }
    })
  );
}

function deactivate() {
  if (pollTimer) clearInterval(pollTimer);
}

module.exports = { activate, deactivate };
