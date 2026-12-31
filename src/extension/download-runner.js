import fs from 'node:fs';
import { spawn, execFile } from 'node:child_process';
import { t } from '../shared/i18n.js';

/** 跨平台杀整棵进程树（包含下载引擎拉起的 ffmpeg 合并等子进程） */
export function killProcessTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
  } else {
    try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch {} }
  }
}

/**
 * 平台无关的全局严格串行下载执行器
 * 所有平台、批量与重试都进入同一个 queueTail 链，同一时刻最多只有 1 个下载子进程在运行。
 * 具体引擎差异（参数构造、探测选流、进度解析、Cookie 文件）全部委托给对应平台的 Adapter。
 */
export class DownloadRunner {
  constructor({ post, getAdapter, defaultAdapter, spawnImpl = spawn }) {
    this.post = post;
    this.getAdapter = getAdapter || (() => defaultAdapter);
    this.spawnImpl = spawnImpl;
    this.logLines = [];
    this.pendingLine = '';
    this.queueTail = Promise.resolve();
    this.activeTasks = new Set();
    this.runningIds = new Set();
  }

  adapterFor(taskOrPlatform) {
    const p = typeof taskOrPlatform === 'string' ? taskOrPlatform : (taskOrPlatform && taskOrPlatform.platform) || 'bilibili';
    return this.getAdapter(p);
  }

  isBusy() {
    return this.activeTasks.size > 0 || this.runningIds.size > 0;
  }

  pushBusyState() {
    this.post({ type: 'downloadBusyState', busy: this.isBusy() });
  }

  postItemStatus(id, status, percent, info = {}, platform = 'bilibili') {
    for (const t of this.activeTasks) {
      if (t.id === String(id)) t.status = status;
    }
    this.post({
      type: 'itemStatus',
      platform,
      id,
      status,
      percent,
      speedText: info.speedText,
      sizeText: info.sizeText,
      videoTitle: info.videoTitle,
      stageText: info.stageText,
      errorText: status === 'error' ? (info.errorText || '') : '',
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

  isDownloadingNow() {
    return this.runningIds.size > 0;
  }

  getActiveTaskStates() {
    const map = {};
    for (const t of this.activeTasks) map[t.id] = t.status;
    return map;
  }

  /** 暂停所有未结束任务并杀进程树（保留 .download/.part 供断点续传；用于全部暂停与扩展停用） */
  pauseAll() {
    for (const t of this.activeTasks) {
      t.paused = true;
      if (t.activeChild && t.activeChild.pid) killProcessTree(t.activeChild.pid);
      this.postItemStatus(t.id, 'paused', undefined, {}, t.platform);
    }
  }

  cancelAll() {
    for (const t of this.activeTasks) {
      t.cancelled = true;
      if (t.activeChild && t.activeChild.pid) killProcessTree(t.activeChild.pid);
    }
  }

  cancel(id) {
    const key = String(id || '');
    let hit = false;
    for (const t of this.activeTasks) {
      if (t.id === key) {
        t.cancelled = true;
        hit = true;
        if (t.activeChild && t.activeChild.pid) killProcessTree(t.activeChild.pid);
        if (!t.started) this.postItemStatus(t.id, 'cancelled', undefined, {}, t.platform);
      }
    }
    return hit;
  }

  pause(id) {
    const key = String(id || '');
    let hit = false;
    for (const t of this.activeTasks) {
      if (t.id === key && !t.paused) {
        t.paused = true;
        hit = true;
        if (t.activeChild && t.activeChild.pid) killProcessTree(t.activeChild.pid);
        if (!t.started) this.postItemStatus(t.id, 'paused', undefined, {}, t.platform);
      }
    }
    return hit;
  }

  enqueueOne(id, url, dir, cookie, label = '', opts = {}) {
    const platform = opts.platform || 'bilibili';
    const task = {
      id: String(id),
      platform,
      proxy: opts.proxy || '',
      status: 'queued',
      cancelled: false,
      paused: false,
      started: false,
      activeChild: null,
    };
    this.activeTasks.add(task);
    this.pushBusyState();
    this.postItemStatus(task.id, 'queued', undefined, {}, task.platform);

    const runWhenTurn = async () => {
      try {
        if (task.cancelled) {
          this.postItemStatus(task.id, 'cancelled', undefined, {}, task.platform);
          return 'cancelled';
        }
        if (task.paused) {
          this.postItemStatus(task.id, 'paused', undefined, {}, task.platform);
          return 'paused';
        }
        task.started = true;
        task.status = 'running';
        this.runningIds.add(task.id);
        try {
          return await this.runSingle(task.id, url, dir, cookie, label, task);
        } finally {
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

  runBatch(items, dir, cookie, opts = {}) {
    const platform = opts.platform || 'bilibili';
    this.logLines = [];
    this.pendingLine = '';
    this.post({ type: 'downloadStart', platform, totalCount: items.length });
    this.pushBusyState();

    const promises = items.map((it, i) =>
      this.enqueueOne(it.id, String(it.url).trim(), dir, cookie, t('runner.taskBatchLabel', { i: i + 1, total: items.length }), { platform, proxy: opts.proxy || '' })
    );

    return Promise.all(promises).then((results) => {
      let okCount = 0, failCount = 0, cancelCount = 0, pausedCount = 0;
      for (const r of results) {
        if (r === 'done') okCount++;
        else if (r === 'cancelled') cancelCount++;
        else if (r === 'paused') pausedCount++;
        else failCount++;
      }
      this.post({ type: 'downloadEnd', platform, successCount: okCount, failCount, cancelCount, pausedCount });
      this.pushBusyState();
      return { okCount, failCount, cancelCount, pausedCount };
    });
  }

  runRetry(id, url, dir, cookie, opts = {}) {
    return this.enqueueOne(id, url, dir, cookie, t('runner.taskSingleLabel'), opts);
  }

  runSingle(id, url, dir, cookie, label = '', task) {
    const self = this;
    const adapter = this.adapterFor(task.platform || 'bilibili');
    const platform = adapter.platform || 'bilibili';
    fs.mkdirSync(dir, { recursive: true });

    const info = { percent: null, sizeText: '', speedText: '', videoTitle: '', stageText: '', errorText: '' };
    const taskLabel = label || url;
    let lastEmitAt = 0;
    let prepared = null;

    const emitUpdate = (force = false) => {
      const now = Date.now();
      if (!force && now - lastEmitAt < 150) return;
      lastEmitAt = now;
      self.emitProgress(self.logLines.join('\n'), taskLabel, info);
    };

    const feedOutput = (raw) => {
      const clean = String(raw).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
      adapter.parseProgress(clean, info);
      if (typeof adapter.parseErrorText === 'function') adapter.parseErrorText(clean, info);
      const parts = clean.split(/(\r\n|\r|\n)/);
      for (let i = 0; i < parts.length; i++) {
        const seg = parts[i];
        if (seg === '\n' || seg === '\r\n' || seg === '\r') {
          const t = self.pendingLine.trim();
          const keep = t && adapter.shouldKeepLogLine(t, seg === '\r\n' ? '\n' : seg);
          if (keep) self.pushFormalLog(t);
          self.pendingLine = '';
        } else if (seg) {
          self.pendingLine += seg;
          if (self.pendingLine.length > 800) self.pendingLine = self.pendingLine.slice(-400);
        }
      }
      if (info.percent !== null || info.videoTitle) self.postItemStatus(id, 'running', info.percent, info, platform);
      emitUpdate(false);
    };

    const appendNote = (text) => {
      if (self.pendingLine.trim() && adapter.shouldKeepLogLine(self.pendingLine.trim(), '\n')) self.pushFormalLog(self.pendingLine);
      self.pendingLine = '';
      self.pushFormalLog(text);
      emitUpdate(true);
    };

    const finishCancelled = () => {
      task.activeChild = null;
      self.postItemStatus(id, 'cancelled', undefined, info, platform);
      appendNote(t('runner.cancelledNote', { url }));
      return 'cancelled';
    };

    const finishPaused = () => {
      task.activeChild = null;
      self.postItemStatus(id, 'paused', info.percent || undefined, info, platform);
      appendNote(t('runner.pausedNote', { url }));
      return 'paused';
    };

    const execFlow = async () => {
      prepared = adapter.prepareCookies(cookie);
      const binSpec = adapter.getBinSpec();
      try {
        self.postItemStatus(id, 'running', info.percent, info, platform);
        appendNote(t('runner.probingFormat', { label: label ? ` (${label})` : '', url }));
        self.post({ type: 'downloadFormat', platform, formatText: t('adapter.parsingFormat') });

        const probe = await adapter.probe({
          binSpec,
          cookieVal: prepared.value,
          url,
          proxy: task.proxy,
          onChild: (c) => { task.activeChild = c; },
          spawnImpl: self.spawnImpl,
        });
        if (task.cancelled) return finishCancelled();
        if (task.paused) return finishPaused();
        if (probe && probe.title && !info.videoTitle) {
          info.videoTitle = probe.title;
          self.postItemStatus(id, 'running', info.percent, info, platform);
        }

        let best = adapter.pickBest(probe);
        if (best) {
          self.pushFormalLog(t('runner.availableFormats', { count: probe.streams ? probe.streams.length : 0 }));
          if (best.streams) {
            for (const st of best.streams.slice(0, 60)) {
              self.pushFormalLog(adapter.formatStreamLogLine(st, st.id === best.formatArg));
            }
          } else if (probe.streams && probe.streams.length) {
            const top = [...probe.streams].sort((a, b) => (b.height || 0) - (a.height || 0)).slice(0, 12);
            for (const st of top) {
              self.pushFormalLog(`  [${st.id}] ${st.quality}`);
            }
          }
          if (probe && probe.error) appendNote(`格式探测提示：${probe.error}`);
          emitUpdate(true);
          self.post({ type: 'downloadFormat', platform, formatText: best.formatText, formatTag: best.formatTag });
        } else {
          if (probe && probe.error) appendNote(t('runner.probeErrPrefix', { err: probe.error }));
          else appendNote(t('runner.noFormatProbe'));
          best = typeof adapter.fallbackFormat === 'function'
            ? adapter.fallbackFormat({ task, url })
            : null;
          self.post({ type: 'downloadFormat', platform, formatText: best ? best.formatText : t('lux.defaultFallbackText') });
        }

        if (task.cancelled) return finishCancelled();
        if (task.paused) return finishPaused();
        appendNote(t('runner.startEngineDl', { engine: adapter.engineLabel || 'Engine', label: label ? ` (${label})` : '', url }));

        return await new Promise((resolveTask) => {
          const dlArgs = adapter.buildDownloadArgs({
            binSpec,
            cookieVal: prepared.value,
            url,
            dir,
            formatArg: best ? best.formatArg : '',
            proxy: task.proxy,
          });
          const child = self.spawnImpl(binSpec.bin, [...(binSpec.prefixArgs || []), ...dlArgs], { cwd: dir, windowsHide: true });
          task.activeChild = child;
          child.stdout?.on('data', feedOutput);
          child.stderr?.on('data', feedOutput);

          let settled = false;
          const finish = (status, msg) => {
            if (settled) return;
            settled = true;
            task.activeChild = null;
            self.postItemStatus(id, status, status === 'done' ? 100 : info.percent, info, platform);
            appendNote(msg);
            resolveTask(status);
          };

          child.on('error', (err) => {
            const st = task.cancelled ? 'cancelled' : task.paused ? 'paused' : 'error';
            const msg = task.cancelled ? t('runner.cancelledNote', { url }) : task.paused ? t('runner.pausedNote', { url }) : t('runner.spawnFail', { msg: err.message });
            finish(st, msg);
          });
          child.on('close', (code) => {
            if (task.cancelled) finish('cancelled', t('runner.cancelledFinal', { url }));
            else if (task.paused) finish('paused', t('runner.pausedFinal', { url }));
            else if (code === 0) finish('done', t('runner.doneNote', { url }));
            else {
              if (!info.errorText) info.errorText = t('runner.errorExit', { code });
              finish('error', t('runner.errorNote', { code, url, reason: info.errorText }));
            }
          });
        });
      } finally {
        if (prepared && typeof prepared.cleanup === 'function') {
          try { prepared.cleanup(); } catch {}
        }
      }
    };

    return execFlow().catch(() => {
      self.postItemStatus(id, 'error', undefined, info, platform);
      return 'error';
    });
  }
}
