const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const WebSocket = require('ws');

const DEFAULT_PORT = 9222;

/** 查找本机 Chrome / Chromium / Edge 可执行文件路径 */
function findBrowserPath(customPath) {
  const candidates = [
    customPath,
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe') : null,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

async function getCdpVersion(port = DEFAULT_PORT, timeoutMs = 2000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function isCdpAlive(port = DEFAULT_PORT) {
  try {
    await getCdpVersion(port, 1500);
    return true;
  } catch {
    return false;
  }
}

/** 启动带 CDP 调试端口的独立 Chrome（独立 profile 目录，不污染日常浏览器） */
function launchBrowser({ port = DEFAULT_PORT, profileDir, url = 'https://www.bilibili.com/', customPath }) {
  const exe = findBrowserPath(customPath);
  if (!exe) {
    throw new Error('未找到 Chrome/Edge 可执行文件，可在设置 luxBilibili.chromePath 中指定路径');
  }
  fs.mkdirSync(profileDir, { recursive: true });
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    '--remote-allow-origins=*',
    '--no-first-run',
    '--no-default-browser-check',
    '--new-window',
    url,
  ];
  const child = spawn(exe, args, { detached: true, stdio: 'ignore' });
  child.unref();
  return exe;
}

/** 让已开调试端口的浏览器新开一个 B 站标签页 */
async function openTabViaCdp(port = DEFAULT_PORT, url = 'https://www.bilibili.com/') {
  const res = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  if (!res.ok) throw new Error(`新开标签失败: HTTP ${res.status}`);
  return res.json();
}

/** 发送一条 CDP 命令并等待响应 */
function sendCdpCommand(wsUrl, method, params = {}, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { handshakeTimeout: timeoutMs });
    const timer = setTimeout(() => {
      try { ws.terminate(); } catch {}
      reject(new Error('CDP 请求超时: ' + method));
    }, timeoutMs);

    ws.on('open', () => {
      ws.send(JSON.stringify({ id: 1, method, params }));
    });
    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.id === 1) {
          clearTimeout(timer);
          ws.close();
          if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else resolve(msg.result);
        }
      } catch (e) {
        // 忽略非本命令消息
      }
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

/** 从受控浏览器直接抓取所有 bilibili 域名 Cookie（含 HttpOnly 的 SESSDATA） */
async function fetchBilibiliCookies(port = DEFAULT_PORT) {
  const version = await getCdpVersion(port);
  if (!version.webSocketDebuggerUrl) throw new Error('未获取到 webSocketDebuggerUrl');
  const result = await sendCdpCommand(version.webSocketDebuggerUrl, 'Storage.getCookies');
  const cookies = (result.cookies || []).filter((c) => c.domain && c.domain.includes('bilibili.com'));
  // 同名 cookie 去重（保留优先级：精确域优先，简单起见后者覆盖）
  const map = new Map();
  for (const c of cookies) {
    map.set(c.name, c.value);
  }
  const parts = [...map.entries()].map(([k, v]) => `${k}=${v}`);
  return {
    cookieString: parts.join('; '),
    hasSessdata: map.has('SESSDATA') && Boolean(map.get('SESSDATA')),
    dedeUserId: map.get('DedeUserID') || '',
    count: parts.length,
  };
}

module.exports = {
  DEFAULT_PORT,
  isCdpAlive,
  launchBrowser,
  openTabViaCdp,
  fetchBilibiliCookies,
};
