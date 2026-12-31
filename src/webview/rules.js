/**
 * 纯函数业务规则与视图模型计算（ES Module，无 DOM 依赖，可直接被浏览器与 Node import）
 */
import { t } from '../shared/i18n.js';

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

/** YouTube 链接合法性：watch?v= / youtu.be / shorts / live，URL 内部不允许空白字符 */
export function isValidYoutubeUrl(val) {
  const v = (val || '').trim();
  if (!v || /\s/.test(v)) return false;
  try {
    const u = new URL(v);
    const host = u.hostname.toLowerCase();
    if (host === 'youtu.be' || host === 'www.youtu.be') {
      return /^\/[A-Za-z0-9_-]{6,20}(\/|$)/.test(u.pathname);
    }
    if (host === 'youtube.com' || host === 'www.youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
      if (u.pathname === '/watch') return Boolean(u.searchParams.get('v'));
      return /^\/(shorts|live|embed)\/[A-Za-z0-9_-]{6,20}(\/|$)/.test(u.pathname);
    }
    return false;
  } catch {
    return false;
  }
}

export function isValidUrlForPlatform(val, platform) {
  return platform === 'youtube' ? isValidYoutubeUrl(val) : isValidBiliUrl(val);
}

export function computeLinksView(rows, opts) {
  const { envOk, busy, platform = 'bilibili' } = opts;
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
      errorText = t('rule.dupLink');
    } else if (!isValidUrlForPlatform(val, platform)) {
      errorText = t(platform === 'youtube' ? 'rule.invalidYt' : 'rule.invalidBili');
    }

    return { id: row.id, value: row.value, errorText, errorShown: Boolean(errorText) };
  });

  const canDownload =
    Boolean(envOk) &&
    !busy &&
    views.length > 0 &&
    !hasDuplicate &&
    rows.every((r) => isValidUrlForPlatform(r.value, platform));

  return { views, canDownload, hasDuplicate };
}

export function formatPercentText(p) {
  return (Math.round(p * 10) / 10) + '%';
}

export function formatSummaryText(summary) {
  return summary && summary.saved ? JSON.stringify(summary, null, 2) : t('rule.noCookie');
}

export function formatVerifyLine(info) {
  if (!info || !info.tested) return { text: t('verify.untested'), tone: '' };
  if (info.ok) {
    return { text: t('verify.ok'), tone: 'ok' };
  }
  return { text: t('verify.fail'), tone: 'err' };
}

export function formatEnvGoLine(env) {
  return env && env.goInstalled
    ? { text: (env.goVersion || t('common.installed')), tone: 'ok' }
    : { text: t('common.notInstalled'), tone: 'err' };
}

export function formatEnvLuxLine(env) {
  return env && env.luxInstalled
    ? { text: (env.luxVersion && env.luxVersion !== 'v0.0.0') ? env.luxVersion : t('common.installed'), tone: 'ok' }
    : { text: t('common.notInstalled'), tone: 'err' };
}

export function formatEnvRow1(platform, env) {
  if (platform !== 'youtube') return formatEnvGoLine(env);
  return env && env.pythonInstalled
    ? { text: (env.pythonVersion || t('common.installed')), tone: 'ok' }
    : { text: t('common.notInstalled'), tone: 'err' };
}

export function formatEnvRow2(platform, env) {
  if (platform !== 'youtube') return formatEnvLuxLine(env);
  return env && env.ytDlpInstalled
    ? { text: (env.ytDlpVersion || t('common.installed')), tone: 'ok' }
    : { text: t('common.notInstalled'), tone: 'err' };
}

export function formatEnvFfmpegLine(env) {
  return env && env.ffmpegInstalled
    ? { text: (env.ffmpegVersion || t('common.installed')), tone: 'ok' }
    : { text: t('common.notInstalled'), tone: 'err' };
}

export function formatEnvOk(platform, env) {
  if (!env) return false;
  return platform === 'youtube' ? Boolean(env.pythonInstalled && env.ytDlpInstalled) : Boolean(env.goInstalled && env.luxInstalled);
}

export function formatVerifyResultText(msg) {
  if (msg.error) return { text: msg.error, tone: 'err' };
  const d = msg.data || {};
  if (d.platform === 'youtube') {
    return { text: (d.ok ? t('verify.ytPass') : t('verify.ytWarn')) + (d.detail || ''), tone: d.ok ? 'ok' : 'err' };
  }
  const ok = d.code === 0 && d.data && d.data.isLogin;
  const prefix = ok
    ? t('verify.biliLoginOk') + d.data.uname + ' (mid=' + d.data.mid + ')\\n'
    : t('verify.biliLoginFail');
  return { text: prefix + JSON.stringify(d, null, 2).slice(0, 1500), tone: ok ? 'ok' : 'err' };
}

export function formatEndMetaText(msg) {
  return '本批任务结束：成功 ' + (msg.successCount || 0) + ' 个，失败 ' + (msg.failCount || 0) + ' 个' + (msg.cancelCount ? '，已终止 ' + msg.cancelCount + ' 个' : '');
}
