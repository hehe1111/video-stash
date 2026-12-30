import fs from 'node:fs';
import { spawn, execFile } from 'node:child_process';
import { getLuxBin } from './env-check.js';

/** 跨平台杀整棵进程树（包含 lux 拉起的 ffmpeg 等子进程） */
export function killProcessTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
  } else {
    try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch {} }
  }
}

/** 用 lux -i 探测全部可用视频流格式 */
export function probeLuxStreams(luxBin, cookie, url, onChild) {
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

/** 解析 lux 进度条片段，提取百分比、大小对、速度、标题 */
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

/** Lux 下载执行器：管理子进程生命周期、进度解析、批量循环与行级终止 */
export class LuxRunner {
  constructor({ post }) {
    this.post = post; // (msgObj) => void，向前端推送消息
    this.logLines = [];
    this.pendingLine = '';
    this.runningIds = new Set();
    this.cancelHandlers = new Map();
    this.isBatchRunning = false;
  }

  isBusy() {
    return this.isBatchRunning || this.runningIds.size > 0;
  }

  pushBusyState() {
    this.post({ type: 'downloadBusyState', busy: this.isBusy() });
  }

  postItemStatus(id, status, percent) {
    this.post({ type: 'itemStatus', id, status, percent });
  }

  pushFormalLog(line) {
    const t = String(line).replace(/\s+$/, '');
    if (!t.trim()) return;
    this.logLines.push(t);
    if (this.logLines.length > 400) this.logLines = this.logLines.slice(-300);
  }

  emitProgress(logLinesSnapshot, taskLabel, info) {
    this.post({
      type: 'downloadUpdate',
      logText: logLinesSnapshot,
      taskLabel,
      percent: info.percent,
      sizeText: info.sizeText,
      speedText: info.speedText,
      videoTitle: info.videoTitle,
    });
  }

  cancel(id) {
    const handler = this.cancelHandlers.get(String(id || ''));
    if (!handler) return false;
    handler();
    return true;
  }

  runBatch(items, dir, cookie) {
    this.logLines = [];
    this.pendingLine = '';
    this.isBatchRunning = true;
    this.pushBusyState();
    this.post({ type: 'downloadStart', totalCount: items.length });

    return (async () => {
      let okCount = 0;
      let failCount = 0;
      let cancelCount = 0;
      try {
        for (let i = 0; i < items.length; i++) {
          const it = items[i];
          const label = `第 ${i + 1}/${items.length} 个`;
          const r = await this.runSingle(it.id, String(it.url).trim(), dir, cookie, label);
          if (r === 'done') okCount++;
          else if (r === 'cancelled') cancelCount++;
          else failCount++;
        }
      } finally {
        this.isBatchRunning = false;
        this.post({ type: 'downloadEnd', successCount: okCount, failCount, cancelCount });
        this.pushBusyState();
      }
    })();
  }

  runSingle(id, url, dir, cookie, label = '') {
    if (this.runningIds.has(id)) return Promise.resolve('error');
    this.runningIds.add(id);

    let cancelled = false;
    let activeChild = null;
    this.cancelHandlers.set(id, () => {
      if (cancelled) return;
      cancelled = true;
      if (activeChild && activeChild.pid) killProcessTree(activeChild.pid);
    });
    this.pushBusyState();

    const luxBin = getLuxBin();
    fs.mkdirSync(dir, { recursive: true });

    const info = { percent: null, sizeText: '', speedText: '', videoTitle: '' };
    const taskLabel = label || url;
    let lastEmitAt = 0;
    const self = this;

    const emitUpdate = (force = false) => {
      const now = Date.now();
      if (!force && now - lastEmitAt < 150) return;
      lastEmitAt = now;
      self.emitProgress(self.logLines.join('\n'), taskLabel, info);
    };

    const feedOutput = (raw) => {
      const clean = String(raw).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
      parseProgressInfo(clean, info);
      const parts = clean.split(/(\r\n|\r|\n)/);
      for (let i = 0; i < parts.length; i++) {
        const seg = parts[i];
        if (seg === '\n' || seg === '\r\n') {
          const t = self.pendingLine.trim();
          self.pendingLine = '';
          if (t && !isAsciiProgressLine(t)) self.pushFormalLog(t);
        } else if (seg === '\r') {
          const t = self.pendingLine.trim();
          if (t && !isAsciiProgressLine(t) && !t.includes('%')) self.pushFormalLog(t);
          self.pendingLine = '';
        } else if (seg) {
          self.pendingLine += seg;
          if (self.pendingLine.length > 800) self.pendingLine = self.pendingLine.slice(-400);
        }
      }
      if (info.percent !== null) self.postItemStatus(id, 'running', info.percent);
      emitUpdate(false);
    };

    const appendNote = (text) => {
      if (self.pendingLine.trim() && !isAsciiProgressLine(self.pendingLine)) self.pushFormalLog(self.pendingLine);
      self.pendingLine = '';
      self.pushFormalLog(text);
      emitUpdate(true);
    };

    const finishCancelledBeforeDl = () => {
      activeChild = null;
      self.runningIds.delete(id);
      self.cancelHandlers.delete(id);
      self.pushBusyState();
      self.postItemStatus(id, 'cancelled');
      appendNote(`>>> 已终止下载（用户取消）：${url}`);
      return 'cancelled';
    };

    const execFlow = async () => {
      self.postItemStatus(id, 'running', null);
      appendNote(`>>> 正在解析视频格式${label ? `（${label}）` : ''}: ${url}`);
      self.post({ type: 'downloadFormat', formatText: '正在解析可用格式…' });

      const probe = await probeLuxStreams(luxBin, cookie, url, (c) => { activeChild = c; });
      if (cancelled) return finishCancelledBeforeDl();

      let best = null;
      if (probe.ok && probe.streams.length > 0) {
        best = pickBestStream(probe.streams);
        self.pushFormalLog(`>>> 可用视频格式（共 ${probe.streams.length} 个）：`);
        for (const st of probe.streams) {
          const isSelected = best && st.id === best.id;
          const sizeShort = st.size ? `  (${st.size.split(' (')[0]})` : '';
          self.pushFormalLog(`  ${isSelected ? '▶' : ' '} [${st.id}]  ${st.quality}${sizeShort}${isSelected ? '   ← 本次选择（最高清）' : ''}`);
        }
        emitUpdate(true);
        if (best) self.post({ type: 'downloadFormat', formatText: `已选最高清：[${best.id}] ${best.quality}` });
      } else {
        appendNote('格式探测未成功或列表为空，回退使用默认最高清下载');
        self.post({ type: 'downloadFormat', formatText: '使用默认清晰度（探测回退）' });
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
          self.runningIds.delete(id);
          self.cancelHandlers.delete(id);
          self.pushBusyState();
          self.postItemStatus(id, status, status === 'done' ? 100 : undefined);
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

    return execFlow();
  }
}
