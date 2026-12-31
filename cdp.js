import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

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
    throw new Error('未找到 Chrome/Edge 可执行文件，可在设置 videoStash.chromePath 中指定路径');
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

/** 列出受控浏览器所有目标（标签页等） */
async function listTargets(port = DEFAULT_PORT) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`);
  if (!res.ok) throw new Error(`查询标签失败: HTTP ${res.status}`);
  return res.json();
}

/** 让已开调试端口的浏览器新开一个 B 站标签页 */
async function openTabViaCdp(port = DEFAULT_PORT, url = 'https://www.bilibili.com/') {
  const res = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  if (!res.ok) throw new Error(`新开标签失败: HTTP ${res.status}`);
  return res.json();
}

/** 激活已有标签页，避免重复开新标签 */
async function activateTabViaCdp(port = DEFAULT_PORT, targetId) {
  const res = await fetch(`http://127.0.0.1:${port}/json/activate/${encodeURIComponent(targetId)}`, { method: 'PUT' });
  return res.ok;
}

/** 复用已打开的指定站点标签页（激活并置顶），没有才新开；返回是否复用了已有标签 */
async function openOrReuseSiteTab(port = DEFAULT_PORT, url = 'https://www.bilibili.com/', domainKeyword = 'bilibili.com') {
  const targets = await listTargets(port);
  const existing = targets.find(
    (t) => t.type === 'page' && typeof t.url === 'string' && t.url.includes(domainKeyword) && !t.url.startsWith('devtools://')
  );
  if (existing) {
    await activateTabViaCdp(port, existing.id);
    try {
      await sendCdpCommand(existing.webSocketDebuggerUrl, 'Page.bringToFront');
    } catch {}
    return { reused: true };
  }
  await openTabViaCdp(port, url);
  return { reused: false };
}

function openOrReuseBiliTab(port = DEFAULT_PORT, url = 'https://www.bilibili.com/') {
  return openOrReuseSiteTab(port, url, 'bilibili.com');
}

/** 把 Cookie 字符串注入浏览器（CDP Storage.setCookies），并刷新对应站点标签使登录态生效 */
async function injectCookiesToBrowser(port = DEFAULT_PORT, cookieString, domain = '.bilibili.com', urlKeyword = 'bilibili.com') {
  const version = await getCdpVersion(port);
  const cookies = [];
  for (const part of cookieString.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!name) continue;
    cookies.push({
      name,
      value,
      domain,
      path: '/',
      secure: true,
      httpOnly: name === 'SESSDATA',
    });
  }
  if (cookies.length === 0) throw new Error('Cookie 字符串为空或格式不对');

  await sendCdpCommand(version.webSocketDebuggerUrl, 'Storage.setCookies', { cookies });

  // 刷新对应站点标签页让 Cookie 生效
  const targets = await listTargets(port);
  const pages = targets.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl && t.url.includes(urlKeyword));
  await Promise.all(
    pages.map(async (t) => {
      try {
        await sendCdpCommand(t.webSocketDebuggerUrl, 'Page.reload', { ignoreCache: true });
      } catch {}
    })
  );
  return cookies.length;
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

/** 从受控浏览器抓取指定域名的 Cookie（含 HttpOnly），返回字符串与字段映射 */
async function fetchSiteCookies(port = DEFAULT_PORT, domainKeyword = 'bilibili.com', extraDomainKeywords = []) {
  const version = await getCdpVersion(port);
  if (!version.webSocketDebuggerUrl) throw new Error('未获取到 webSocketDebuggerUrl');
  const result = await sendCdpCommand(version.webSocketDebuggerUrl, 'Storage.getCookies');
  const keywords = [domainKeyword, ...extraDomainKeywords];
  const cookies = (result.cookies || []).filter((c) => c.domain && keywords.some((k) => c.domain.includes(k)));
  const map = new Map();
  for (const c of cookies) {
    map.set(c.name, c.value);
  }
  const parts = [...map.entries()].map(([k, v]) => `${k}=${v}`);
  const plainMap = Object.fromEntries(map.entries());
  return {
    cookieString: parts.join('; '),
    map: plainMap,
    hasSessdata: Boolean(plainMap.SESSDATA),
    dedeUserId: plainMap.DedeUserID || '',
    count: parts.length,
  };
}

function fetchBilibiliCookies(port = DEFAULT_PORT) {
  return fetchSiteCookies(port, 'bilibili.com');
}

export {
  DEFAULT_PORT,
  isCdpAlive,
  launchBrowser,
  openTabViaCdp,
  openOrReuseSiteTab,
  openOrReuseBiliTab,
  injectCookiesToBrowser,
  fetchSiteCookies,
  fetchBilibiliCookies,
};
