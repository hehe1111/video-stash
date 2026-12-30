const path = require('path');
const vscode = require('vscode');
const cdp = require('./cdp');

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

function getHtml(webview) {
  const nonce = String(Date.now()) + String(Math.random()).slice(2);
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; frame-src https://www.bilibili.com;">
<style>
  body { font-family: var(--vscode-font-family); padding: 16px; max-width: 880px; color: var(--vscode-foreground); }
  button { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; padding: 6px 14px; border-radius: 4px; cursor: pointer; margin-right: 8px; margin-bottom: 6px; }
  button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
  textarea { width: 100%; height: 80px; box-sizing: border-box; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border); padding: 8px; font-family: monospace; }
  pre, .card { background: var(--vscode-editor-inactiveSelectionBackground); padding: 10px; border-radius: 4px; white-space: pre-wrap; word-break: break-all; }
  h3 { margin-top: 0; margin-bottom: 6px; }
  .ok { color: var(--vscode-testing-iconPassed); }
  .err { color: var(--vscode-errorForeground); }
  iframe { width: 100%; height: 220px; border: 1px dashed var(--vscode-input-border); }
  ol, ul { margin-top: 4px; }
  li { margin: 3px 0; }
</style>
</head>
<body>
  <h2>B 站 Cookie 获取验证（配合 Lux 下载）</h2>

  <div class="card" style="border: 1px solid var(--vscode-focusBorder)">
    <h3>方式 A（自动，推荐）：CDP 直连受控 Chrome（Chrome DevTools MCP 同原理）</h3>
    <ol>
      <li>点「打开受控 Chrome 登录 B 站」→ 弹出带调试端口的独立 Chrome 窗口并打开 B 站</li>
      <li>在这个 Chrome 里扫码/账号登录（登录态会保存在插件专属 profile，下次打开免登）</li>
      <li>插件通过 CDP <code>Storage.getCookies</code> 自动读取全量 Cookie（<strong>含 HttpOnly 的 SESSDATA</strong>），检测到登录后自动保存并验证</li>
    </ol>
    <button id="launchCdp">1. 打开受控 Chrome 登录 B 站</button>
    <button id="fetchNow" class="secondary">立即手动抓一次 Cookie</button>
    <button id="stopPoll" class="secondary">停止自动监听</button>
    <pre id="cdpStatus">CDP 状态：未连接</pre>
  </div>

  <div class="card">
    <h3>方式 B（兜底）：系统浏览器登录 → 手动粘贴 Cookie</h3>
    <button id="openBili" class="secondary">系统默认浏览器打开 bilibili.com</button>
    <p style="margin:6px 0">粘贴完整 Cookie（F12 → Network → 请求头 Cookie，需含 SESSDATA）：</p>
    <textarea id="cookieInput" placeholder="SESSDATA=xxx; bili_jct=xxx; DedeUserID=xxx; ..."></textarea>
    <div style="margin-top:6px">
      <button id="saveVerify" class="secondary">保存并验证粘贴的 Cookie</button>
    </div>
  </div>

  <div class="card">
    <h3>当前已保存 Cookie 状态（SecretStorage 加密存储）</h3>
    <div style="margin-bottom:6px">
      <button id="verifySaved" class="secondary">重新验证已保存的 Cookie</button>
      <button id="copyLux" class="secondary">复制 lux -c 命令参数</button>
      <button id="clearCookie" class="secondary">清除已保存 Cookie</button>
    </div>
    <pre id="status">读取中...</pre>
    <h3>B 站 nav 接口返回（验证 Cookie 是否真能登录）</h3>
    <pre id="verifyResult">尚未验证</pre>
  </div>

  <div class="card">
    <h3>附：Webview 内嵌 B 站对比实验</h3>
    <button id="tryIframe" class="secondary">尝试在 iframe 内嵌打开 B 站</button>
    <div id="iframeBox"></div>
  </div>

<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const $ = (id) => document.getElementById(id);

  $('launchCdp').onclick = () => vscode.postMessage({ type: 'launchCdp' });
  $('fetchNow').onclick = () => vscode.postMessage({ type: 'fetchNow' });
  $('stopPoll').onclick = () => vscode.postMessage({ type: 'stopPoll' });
  $('openBili').onclick = () => vscode.postMessage({ type: 'openBilibili' });
  $('saveVerify').onclick = () => {
    const cookie = $('cookieInput').value.trim();
    if (!cookie) { $('verifyResult').textContent = '请先粘贴 Cookie'; return; }
    vscode.postMessage({ type: 'saveAndVerify', cookie });
  };
  $('verifySaved').onclick = () => vscode.postMessage({ type: 'verifySaved' });
  $('copyLux').onclick = () => vscode.postMessage({ type: 'copyLux' });
  $('clearCookie').onclick = () => vscode.postMessage({ type: 'clear' });
  $('tryIframe').onclick = () => {
    $('iframeBox').innerHTML = '<iframe src="https://www.bilibili.com/"></iframe><p class="err">B 站通过 X-Frame-Options 禁止被 iframe 嵌入。</p>';
  };

  window.addEventListener('message', (e) => {
    const msg = e.data;
    if (msg.type === 'summary') {
      $('status').textContent = msg.summary.saved
        ? JSON.stringify(msg.summary, null, 2)
        : '尚未保存 Cookie';
    } else if (msg.type === 'cdpStatus') {
      const el = $('cdpStatus');
      el.textContent = 'CDP 状态：' + msg.text;
      el.className = msg.ok ? 'ok' : '';
    } else if (msg.type === 'verifyResult') {
      const el = $('verifyResult');
      if (msg.error) {
        el.textContent = msg.error;
        el.className = 'err';
      } else {
        const d = msg.data;
        const ok = d.code === 0 && d.data && d.data.isLogin;
        el.className = ok ? 'ok' : 'err';
        el.textContent = (ok ? '✅ 登录有效！用户: ' + d.data.uname + ' (mid=' + d.data.mid + ')\\n' : '❌ 未登录或 Cookie 无效\\n') + JSON.stringify(d, null, 2).slice(0, 1500);
      }
    }
  });

  vscode.postMessage({ type: 'ready' });
</script>
</body>
</html>`;
}

function createPanel(context) {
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

  panel.webview.html = getHtml(panel.webview);

  const postCdpStatus = (text, ok = false) => {
    panel?.webview.postMessage({ type: 'cdpStatus', text, ok });
  };

  const pushSummary = async () => {
    const raw = await context.secrets.get(SECRET_KEY);
    panel?.webview.postMessage({ type: 'summary', summary: summarizeCookie(raw) });
  };

  const runVerify = async (cookie) => {
    try {
      const data = await verifyCookie(cookie);
      panel?.webview.postMessage({ type: 'verifyResult', data });
      return Boolean(data && data.code === 0 && data.data && data.data.isLogin);
    } catch (err) {
      panel?.webview.postMessage({ type: 'verifyResult', error: '请求失败: ' + (err instanceof Error ? err.message : String(err)) });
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

  panel.webview.onDidReceiveMessage(async (msg) => {
    try {
      switch (msg.type) {
        case 'ready':
          await pushSummary();
          if (await cdp.isCdpAlive(getPort())) {
            postCdpStatus('检测到有受控 Chrome 已在运行（可直接点「立即手动抓一次 Cookie」）');
          }
          break;
        case 'openBilibili':
          await vscode.env.openExternal(vscode.Uri.parse(BILI_URL));
          break;
        case 'launchCdp': {
          const port = getPort();
          const profileDir = path.join(context.globalStorageUri.fsPath, 'chrome-profile');
          if (await cdp.isCdpAlive(port)) {
            await cdp.openTabViaCdp(port, BILI_URL);
            postCdpStatus('受控 Chrome 已在运行，已新开 B 站标签页，继续监听登录状态…');
          } else {
            postCdpStatus('正在启动受控 Chrome（独立 profile，不影响你日常浏览器）…');
            const exe = cdp.launchBrowser({
              port,
              profileDir,
              url: BILI_URL,
              customPath: vscode.workspace.getConfiguration('luxBilibili').get('chromePath', ''),
            });
            postCdpStatus(`已启动受控 Chrome (${exe})，请在弹出窗口中登录 B 站`);
          }
          startPolling();
          break;
        }
        case 'fetchNow':
          await grabOnce(false);
          break;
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
    vscode.commands.registerCommand('luxBilibili.openBilibili', () =>
      vscode.env.openExternal(vscode.Uri.parse(BILI_URL))
    ),
    vscode.window.registerWebviewViewProvider('luxBilibili.launcher', {
      resolveWebviewView(view) {
        view.webview.options = { enableScripts: true };
        view.webview.html = `<!DOCTYPE html><html><body style="font-family:var(--vscode-font-family);padding:8px">
          <p>正在打开 Cookie 验证 Tab 页…</p>
        </body></html>`;
        setTimeout(() => createPanel(context), 300);
      }
    })
  );
}

function deactivate() {
  if (pollTimer) clearInterval(pollTimer);
}

module.exports = { activate, deactivate };
