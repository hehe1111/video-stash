/**
 * 纯函数业务规则与视图模型计算（ES Module，无 DOM 依赖，可直接被浏览器与 Node import）
 */

export function isValidBiliUrl(val) {
  const v = (val || '').trim();
  if (!v) return false;
  // URL 内部不允许有空白字符（若把多个链接挤在同一行如空格分隔，直接判为非法）
  if (/\s/.test(v)) return false;
  try {
    const u = new URL(v);
    const host = u.hostname.toLowerCase();
    if (host === 'www.bilibili.com' || host === 'bilibili.com') {
      return /^\/video\/(BV[0-9A-Za-z]{10}|[aA][vV]\d+)(\/|$)/.test(u.pathname);
    }
    if (host === 'b23.tv') {
      return u.pathname.length > 1;
    }
    return false;
  } catch {
    return false;
  }
}

/** 解析多行链接输入：按换行分隔，每行一个链接，忽略中间多余空行 */
export function parseLinkInput(raw) {
  return String(raw || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function normalizeLinkKey(v) {
  return (v || '').trim().replace(/\/+$/, '');
}

/** 添加前去重：与队列已有链接重复或本次内部重复的链接直接去掉 */
export function dedupeLinks(lines, existingValues = []) {
  const seen = new Set((existingValues || []).map((v) => normalizeLinkKey(v)).filter(Boolean));
  const toAdd = [];
  let hasDuplicate = false;
  for (const line of lines) {
    const key = normalizeLinkKey(line);
    if (key && seen.has(key)) {
      hasDuplicate = true;
      continue;
    }
    if (key) seen.add(key);
    toAdd.push(line);
  }
  return { toAdd, hasDuplicate };
}

export function isPasteCookieReady(text) {
  const v = (text || '').trim();
  return v.length > 20 && v.includes('=');
}

export function computeLinksView(rows, opts) {
  const { blurredId = null, envOk, busy } = opts;
  const seen = new Set();
  let hasDuplicate = false;

  const views = rows.map((row) => {
    const val = (row.value || '').trim();
    const key = normalizeLinkKey(val);
    const isDup = Boolean(key && seen.has(key));
    if (isDup) hasDuplicate = true;
    if (key) seen.add(key);

    let errorText = '';
    if (isDup) {
      errorText = '存在重复链接';
    } else if (!isValidBiliUrl(val)) {
      // 队列项为只读（只能从上方输入框添加），非法链接入队即标红提示，引导用户删除后重新添加
      errorText = '非法 B 站视频链接';
    }

    return { id: row.id, value: row.value, errorText, errorShown: Boolean(errorText) };
  });

  const canDownload =
    Boolean(envOk) &&
    !busy &&
    views.length > 0 &&
    !hasDuplicate &&
    rows.every((r) => isValidBiliUrl(r.value));

  return { views, canDownload, hasDuplicate };
}

export function formatPercentText(p) {
  return (Math.round(p * 10) / 10) + '%';
}

export function formatSummaryText(summary) {
  return summary && summary.saved ? JSON.stringify(summary, null, 2) : '尚未保存 Cookie';
}

export function formatVerifyLine(info) {
  if (!info || !info.tested) return { text: '验证状态：尚未测试', tone: '' };
  if (info.ok) {
    return { text: '已登录 · 验证有效', tone: 'ok' };
  }
  return { text: '验证状态：未通过或已过期', tone: 'err' };
}

export function formatEnvGoLine(env) {
  return env && env.goInstalled
    ? { text: '✅ ' + (env.goVersion || '已安装'), tone: 'ok' }
    : { text: '❌ 未安装', tone: 'err' };
}

export function formatEnvLuxLine(env) {
  return env && env.luxInstalled
    ? { text: '✅ 已安装', tone: 'ok' }
    : { text: '❌ 未安装', tone: 'err' };
}

export function formatVerifyResultText(msg) {
  if (msg.error) return { text: msg.error, tone: 'err' };
  const d = msg.data;
  const ok = d.code === 0 && d.data && d.data.isLogin;
  const prefix = ok
    ? '✅ 登录有效！用户: ' + d.data.uname + ' (mid=' + d.data.mid + ')\\n'
    : '❌ 未登录或 Cookie 无效\\n';
  return { text: prefix + JSON.stringify(d, null, 2).slice(0, 1500), tone: ok ? 'ok' : 'err' };
}

export function formatEndMetaText(msg) {
  return '本批任务结束：成功 ' + (msg.successCount || 0) + ' 个，失败 ' + (msg.failCount || 0) + ' 个' + (msg.cancelCount ? '，已终止 ' + msg.cancelCount + ' 个' : '');
}
