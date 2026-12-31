import { spawn } from 'node:child_process';
import { summarizeCookie, verifyCookie } from '../cookie-store.js';
import { t } from '../../shared/i18n.js';

export const BILI_HOME_URL = 'https://www.bilibili.com/';

/** 用 lux -i 探测全部可用视频流格式 */
export function probeLuxStreams(luxBin, cookie, url, onChild, spawnImpl = spawn) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let done = false;
    const child = spawnImpl(luxBin, ['-i', '-c', cookie, url], { windowsHide: true });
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
      finishProbe({ ok: code === 0 && streams.length > 0, streams, title });
    });
  });
}

/** 选择最高清格式：按分辨率档位排序，兼顾 60帧/HDR/高码率；同档优先 avc1 保证兼容 */
export function pickBestStream(streams) {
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
    if (s.includes('AVC1') || s.includes('H264')) base += 2;
    return base;
  };
  return streams
    .map((st, idx) => ({ st, sc: score(st.quality), idx }))
    .sort((a, b) => (b.sc - a.sc) || (a.idx - b.idx))[0].st;
}

export function isAsciiProgressLine(text) {
  return /\[[>=\-\s]{8,}\]/.test(text);
}

export function parseProgressInfo(text, info) {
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
}

/** B 站下载适配器（Go + Lux） */
export function createLuxAdapter(deps = {}) {
  const getBin = deps.getLuxBin || (() => 'lux');
  return {
    platform: 'bilibili',
    label: 'B 站',
    shortLabel: 'B 站',
    homeUrl: BILI_HOME_URL,
    domainKeyword: 'bilibili.com',
    cookieDomain: '.bilibili.com',
    secretKey: 'bilibili.cookie',
    loginCookieKeys: ['SESSDATA'],
    loginCookieLabel: 'SESSDATA',
    requireCookie: true,
    engineLabel: 'Lux',
    get subtitle() { return t('app.biliSubtitle'); },
    get envMissingMessage() { return t('backend.envMissingBili'); },
    get manualCookieHint() { return t('pUi.biliManualHint'); },
    get cookiePlaceholder() { return t('pUi.biliCookiePlaceholder'); },

    isEnvOk(env) {
      return Boolean(env && env.goInstalled && env.luxInstalled);
    },
    getBinSpec() {
      return { bin: getBin(), prefixArgs: [] };
    },
    prepareCookies(rawCookie) {
      return { value: rawCookie || '', cleanup() {} };
    },
    probe({ cookieVal, url, onChild, spawnImpl = spawn }) {
      return probeLuxStreams(getBin(), cookieVal, url, onChild, spawnImpl);
    },
    pickBest(probeResult) {
      if (!probeResult || !probeResult.ok || !probeResult.streams || probeResult.streams.length === 0) return null;
      const best = pickBestStream(probeResult.streams);
      if (!best) return null;
      return {
        formatArg: best.id,
        formatTag: '1080P',
        formatText: t('lux.bestFormatText', { id: best.id, quality: best.quality }),
        streams: probeResult.streams,
      };
    },
    formatStreamLogLine(st, isSelected) {
      const sizeShort = st.size ? `  (${st.size.split(' (')[0]})` : '';
      return `  ${isSelected ? '▶' : ' '} [${st.id}]  ${st.quality}${sizeShort}${isSelected ? t('lux.selectedSuffix') : ''}`;
    },
    buildDownloadArgs({ cookieVal, url, dir, formatArg }) {
      const dlArgs = ['-c', cookieVal];
      if (formatArg) dlArgs.push('-f', formatArg);
      dlArgs.push('-o', dir, url);
      return dlArgs;
    },
    parseProgress: parseProgressInfo,
    shouldKeepLogLine(t, sep) {
      if (isAsciiProgressLine(t)) return false;
      if (sep === '\r' && t.includes('%')) return false;
      return true;
    },
    summarizeCookie: summarizeCookie,
    async verifyCookie(cookie) {
      const data = await verifyCookie(cookie);
      const ok = Boolean(data && data.code === 0 && data.data && data.data.isLogin);
      return { ok, data };
    },
  };
}
