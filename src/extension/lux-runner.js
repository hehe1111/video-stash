import fs from 'node:fs';
import { spawn, execFile } from 'node:child_process';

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

/**
 * Lux 下载执行器
 * 核心保证：所有下载任务（批量、单条重试）都进入同一个全局串行队列，同一时刻最多只有 1 个 lux 下载进程在跑。
 * 支持取消排队中尚未开始的任务（轮到它时自动跳过）和运行中的任务（杀进程树），单行取消不影响同批其他行。
 */
export class LuxRunner {
  constructor({ post, getLuxBin, spawnImpl = spawn }) {
    this.post = post;
    this.getLuxBin = getLuxBin; // 由外部注入
    this.spawnImpl = spawnImpl; // 默认原生 spawn，可注入用于测试
    this.logLines = [];
    this.pendingLine = '';
    this.queueTail = Promise.resolve(); // 全局串行任务链
    this.activeTasks = new Set();       // 队列里所有未结束任务（含排队中与运行中）
    this.runningIds = new Set();        // 当前真正在执行 lux 子进程的行 id（最多 1 个）
  }

  isBusy() {
    return this.activeTasks.size > 0 || this.runningIds.size > 0;
  }

  pushBusyState() {
    this.post({ type: 'downloadBusyState', busy: this.isBusy() });
  }

  postItemStatus(id, status, percent, info = {}) {
    for (const t of this.activeTasks) {
      if (t.id === String(id)) t.status = status;
    }
    this.post({
      type: 'itemStatus',
      id,
      status,
      percent,
      speedText: info.speedText,
      sizeText: info.sizeText,
      videoTitle: info.videoTitle,
    });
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

  /** 是否有正在下载中的子进程 */
  isDownloadingNow() {
    return this.runningIds.size > 0;
  }

  /** 返回后端当前仍在运行或排队的任务真实状态 { [id]: status } */
  getActiveTaskStates() {
    const map = {};
    for (const t of this.activeTasks) map[t.id] = t.status;
    return map;
  }

  /** 扩展停用时调用：暂停所有任务并杀进程树保留 .download 供下次断点续传 */
  pauseAll() {
    for (const t of this.activeTasks) {
      t.paused = true;
      if (t.activeChild && t.activeChild.pid) killProcessTree(t.activeChild.pid);
      this.postItemStatus(t.id, 'paused');
    }
  }

  /** 取消队列里全部未完成任务（排队中的直接跳过，运行中的杀进程树） */
  cancelAll() {
    for (const t of this.activeTasks) {
      t.cancelled = true;
      if (t.activeChild && t.activeChild.pid) killProcessTree(t.activeChild.pid);
    }
  }

  /** 取消指定行 id 的任务（排队中的直接标记跳过，运行中的杀进程树） */
  cancel(id) {
    const key = String(id || '');
    let hit = false;
    for (const t of this.activeTasks) {
      if (t.id === key) {
        t.cancelled = true;
        hit = true;
        if (t.activeChild && t.activeChild.pid) killProcessTree(t.activeChild.pid);
        if (!t.started) this.postItemStatus(t.id, 'cancelled');
      }
    }
    return hit;
  }

  /** 暂停指定任务（排队中的标记跳过不下载，运行中的杀进程树保留 .download 临时文件供续传） */
  pause(id) {
    const key = String(id || '');
    let hit = false;
    for (const t of this.activeTasks) {
      if (t.id === key && !t.paused) {
        t.paused = true;
        hit = true;
        if (t.activeChild && t.activeChild.pid) killProcessTree(t.activeChild.pid);
        if (!t.started) this.postItemStatus(t.id, 'paused');
      }
    }
    return hit;
  }

  /** 单条任务入全局串行队列（唯一执行入口） */
  enqueueOne(id, url, dir, cookie, label = '') {
    const task = { id: String(id), status: 'queued', cancelled: false, paused: false, started: false, activeChild: null };
    this.activeTasks.add(task);
    this.pushBusyState();
    // 排队中先给 queued 状态（显示排队中而非下载 loading），真正轮到执行时 runSingle 才推 running
    this.postItemStatus(task.id, 'queued');

    const runWhenTurn = async () => {
      try {
        if (task.cancelled) {
          this.postItemStatus(task.id, 'cancelled');
          return 'cancelled';
        }
        if (task.paused) {
          this.postItemStatus(task.id, 'paused');
          return 'paused';
        }
        task.started = true;
        task.status = 'running';
        this.runningIds.add(task.id);
        try {
          return await this.runSingle(task.id, url, dir, cookie, label, task);
        } finally {
          // runningIds 在 Promise resolve 前清理完毕，保证下一个串行任务启动时前一个彻底退出
          this.runningIds.delete(task.id);
          this.pushBusyState();
        }
      } catch {
        return 'error';
      }
    };

    const promise = this.queueTail.then(runWhenTurn, runWhenTurn);
    this.queueTail = promise.then(() => undefined, () => undefined);

    return promise.then((r) => {
      this.activeTasks.delete(task);
      this.pushBusyState();
      return r;
    });
  }

  /** 批量任务：逐条排入全局串行队列（严格一条接一条），全部结束后统一发 downloadEnd */
  runBatch(items, dir, cookie) {
    this.logLines = [];
    this.pendingLine = '';
    this.post({ type: 'downloadStart', totalCount: items.length });
    this.pushBusyState();

    const promises = items.map((it, i) =>
      this.enqueueOne(it.id, String(it.url).trim(), dir, cookie, `第 ${i + 1}/${items.length} 个`)
    );

    return Promise.all(promises).then((results) => {
      let okCount = 0, failCount = 0, cancelCount = 0, pausedCount = 0;
      for (const r of results) {
        if (r === 'done') okCount++;
        else if (r === 'cancelled') cancelCount++;
        else if (r === 'paused') pausedCount++;
        else failCount++;
      }
      this.post({ type: 'downloadEnd', successCount: okCount, failCount, cancelCount, pausedCount });
      this.pushBusyState();
      return { okCount, failCount, cancelCount, pausedCount };
    });
  }

  /** 单条重试：同样进全局串行队列，绝不与正在下载的任务并行 */
  runRetry(id, url, dir, cookie) {
    return this.enqueueOne(id, url, dir, cookie, '单条重试');
  }

  runSingle(id, url, dir, cookie, label = '', task) {
    const luxBin = this.getLuxBin();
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
      if (info.percent !== null) self.postItemStatus(id, 'running', info.percent, info);
      emitUpdate(false);
    };

    const appendNote = (text) => {
      if (self.pendingLine.trim() && !isAsciiProgressLine(self.pendingLine)) self.pushFormalLog(self.pendingLine);
      self.pendingLine = '';
      self.pushFormalLog(text);
      emitUpdate(true);
    };

    const finishCancelled = () => {
      task.activeChild = null;
      self.postItemStatus(id, 'cancelled', undefined, info);
      appendNote(`>>> 已终止下载（用户取消）：${url}`);
      return 'cancelled';
    };

    const finishPaused = () => {
      task.activeChild = null;
      self.postItemStatus(id, 'paused', info.percent || undefined, info);
      appendNote(`>>> 已暂停下载（进度已保留，可点击继续断点续传）：${url}`);
      return 'paused';
    };

    const execFlow = async () => {
      self.postItemStatus(id, 'running', info.percent, info);
      appendNote(`>>> 正在解析视频格式${label ? `（${label}）` : ''}: ${url}`);
      self.post({ type: 'downloadFormat', formatText: '正在解析可用格式…' });

      const probe = await probeLuxStreams(luxBin, cookie, url, (c) => { task.activeChild = c; }, this.spawnImpl);
      if (task.cancelled) return finishCancelled();
      if (task.paused) return finishPaused();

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

      if (task.cancelled) return finishCancelled();
      if (task.paused) return finishPaused();
      if (task.paused) return finishPaused();
      appendNote(`>>> lux 开始下载${label ? `（${label}）` : ''}: ${url}`);

      return new Promise((resolveTask) => {
        const dlArgs = ['-c', cookie];
        if (best) dlArgs.push('-f', best.id);
        dlArgs.push('-o', dir, url);

        const child = this.spawnImpl(luxBin, dlArgs, { cwd: dir, windowsHide: true });
        task.activeChild = child;
        child.stdout?.on('data', feedOutput);
        child.stderr?.on('data', feedOutput);

        let settled = false;
        const finish = (status, msg) => {
          if (settled) return;
          settled = true;
          task.activeChild = null;
          self.postItemStatus(id, status, status === 'done' ? 100 : info.percent, info);
          appendNote(msg);
          resolveTask(status);
        };

        child.on('error', (err) => {
          const st = task.cancelled ? 'cancelled' : task.paused ? 'paused' : 'error';
          const msg = task.cancelled ? `>>> 已终止下载（用户取消）：${url}` : task.paused ? `>>> 已暂停下载（进度已保留）：${url}` : `>>> 启动 lux 失败：${err.message}`;
          finish(st, msg);
        });
        child.on('close', (code) => {
          if (task.cancelled) finish('cancelled', `>>> 已终止下载（用户取消，已下载分片保留可重试续传）：${url}`);
          else if (task.paused) finish('paused', `>>> 已暂停下载（进度已保留，点击「继续」断点续传）：${url}`);
          else if (code === 0) finish('done', `>>> 下载完成：${url}`);
          else finish('error', `>>> 下载失败（exit code=${code}）：${url}，可点击该行右侧重试图标重试`);
        });
      });
    };

    return execFlow();
  }
}
