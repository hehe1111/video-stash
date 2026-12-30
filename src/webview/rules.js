/**
 * 纯函数业务规则与视图模型计算（不依赖 DOM，可在 Node 中直接 require 做单元测试）
 */
(function (global) {
  'use strict';

  const LuxApp = (global.LuxApp = global.LuxApp || {});

  function isValidBiliUrl(val) {
    const v = (val || '').trim();
    if (!v) return false;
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

  function normalizeLinkKey(v) {
    return (v || '').trim().replace(/\/+$/, '');
  }

  function isPasteCookieReady(text) {
    const v = (text || '').trim();
    return v.length > 20 && v.includes('=');
  }

  /**
   * 声明式计算链接列表的视图模型（纯函数）
   * @param {Array<{id:string, value:string, errorShown:boolean}>} rows 当前行数据快照
   * @param {{ blurredId?: string|null, envOk:boolean, busy:boolean, locked:boolean }} opts
   */
  function computeLinksView(rows, opts) {
    const { blurredId = null, envOk, busy, locked } = opts;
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
      } else if (!isValidBiliUrl(val) && (blurredId === row.id || row.errorShown)) {
        errorText = '非法 B 站视频链接';
      }

      const errorShown = Boolean(errorText);
      return { id: row.id, value: row.value, errorText, errorShown };
    });

    const canDownload =
      Boolean(envOk) &&
      !busy &&
      views.length > 0 &&
      !hasDuplicate &&
      rows.every((r) => isValidBiliUrl(r.value));

    return { views, canDownload, hasDuplicate };
  }

  function formatPercentText(p) {
    return (Math.round(p * 10) / 10) + '%';
  }

  function formatSummaryText(summary) {
    return summary && summary.saved ? JSON.stringify(summary, null, 2) : '尚未保存 Cookie';
  }

  function formatVerifyLine(info) {
    if (!info || !info.tested) return { text: '验证状态：⭕ 尚未测试', tone: '' };
    if (info.ok) {
      return { text: '验证状态：✅ 已测过（登录有效' + (info.uname ? '：' + info.uname : '') + '）', tone: 'ok' };
    }
    return { text: '验证状态：⚠️ 已测过（验证未通过）', tone: 'err' };
  }

  function formatEnvGoLine(env) {
    return env && env.goInstalled
      ? { text: 'Go 环境：✅ 已安装（' + (env.goVersion || '') + '）', tone: 'ok' }
      : { text: 'Go 环境：❌ 未安装（下载功能需要先安装 Go）', tone: 'err' };
  }

  function formatEnvLuxLine(env) {
    return env && env.luxInstalled
      ? { text: 'Lux 工具：✅ 已安装（' + (env.luxVersion || '') + '）', tone: 'ok' }
      : { text: 'Lux 工具：❌ 未安装', tone: 'err' };
  }

  function formatVerifyResultText(msg) {
    if (msg.error) return { text: msg.error, tone: 'err' };
    const d = msg.data;
    const ok = d.code === 0 && d.data && d.data.isLogin;
    const prefix = ok
      ? '✅ 登录有效！用户: ' + d.data.uname + ' (mid=' + d.data.mid + ')\\n'
      : '❌ 未登录或 Cookie 无效\\n';
    return { text: prefix + JSON.stringify(d, null, 2).slice(0, 1500), tone: ok ? 'ok' : 'err' };
  }

  function formatEndMetaText(msg) {
    return '本批任务结束：成功 ' + (msg.successCount || 0) + ' 个，失败 ' + (msg.failCount || 0) + ' 个' + (msg.cancelCount ? '，已终止 ' + msg.cancelCount + ' 个' : '');
  }

  LuxApp.rules = {
    isValidBiliUrl,
    normalizeLinkKey,
    isPasteCookieReady,
    computeLinksView,
    formatPercentText,
    formatSummaryText,
    formatVerifyLine,
    formatEnvGoLine,
    formatEnvLuxLine,
    formatVerifyResultText,
    formatEndMetaText,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = LuxApp.rules;
  }
})(typeof window !== 'undefined' ? window : globalThis);
