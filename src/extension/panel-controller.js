import fs from 'node:fs';
import { spawn } from 'node:child_process';
import * as vscode from 'vscode';
import { checkLocalEnvSync, checkLocalEnvAsync, getLuxBin } from './env-check.js';
import { createCookieStore, summarizeCookie, verifyCookie, BILI_URL } from './cookie-store.js';
import { CdpLoginService } from './cdp-login.js';
import { LuxRunner } from './lux-runner.js';
import { renderPanelHtml } from './html-template.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Webview 面板生命周期与前后端消息协调（消息处理器映射表替代大 switch） */
export class PanelController {
  constructor(context) {
    this.context = context;
    this.panel = null;
    this.cookieStore = createCookieStore(context.secrets);
    this.verifyState = { tested: false };

    this.post = (msg) => {
      this.panel?.webview.postMessage(msg);
    };
    this.postCdpStatus = (text, ok = false) => {
      this.post({ type: 'cdpStatus', text, ok });
    };

    // 队列快照：内存实时同步后端 itemStatus 状态，磁盘写盘做节流；扩展停用时立即落盘
    this.lastQueueSnapshot = Array.isArray(context.workspaceState.get('queueSnapshot')) ? context.workspaceState.get('queueSnapshot') : [];
    this.snapshotPersistTimer = null;
    this.luxRunner = new LuxRunner({
      post: (msg) => {
        this.syncSnapshotFromRunnerMsg(msg);
        this.post(msg);
      },
      getLuxBin,
    });
    this.cdpLogin = new CdpLoginService({
      context,
      post: this.post,
      postCdpStatus: this.postCdpStatus,
      saveAndVerify: (cookie) => this.saveAndVerify(cookie),
    });

    this.messageHandlers = this.createMessageHandlers();
  }

  dispose() {
    this.cdpLogin.dispose();
    // 关闭 VS Code / 重载扩展时：暂停并终止子进程保留 .download，立即写最终快照
    this.luxRunner.pauseAll();
    this.persistQueueSnapshotNow(this.lastQueueSnapshot);
    if (this.snapshotPersistTimer) {
      clearTimeout(this.snapshotPersistTimer);
      this.snapshotPersistTimer = null;
    }
  }

  syncSnapshotFromRunnerMsg(msg) {
    if (msg.type !== 'itemStatus' || !Array.isArray(this.lastQueueSnapshot)) return;
    const item = this.lastQueueSnapshot.find((it) => it.id === msg.id);
    if (!item) return;
    item.taskStatus = msg.status;
    if (typeof msg.percent === 'number') item.percent = msg.percent;
    if (msg.sizeText) item.sizeText = msg.sizeText;
    this.scheduleSnapshotPersist();
  }

  scheduleSnapshotPersist() {
    if (this.snapshotPersistTimer) return;
    this.snapshotPersistTimer = setTimeout(() => {
      this.snapshotPersistTimer = null;
      this.persistQueueSnapshotNow(this.lastQueueSnapshot);
    }, 800);
  }

  persistQueueSnapshotNow(items) {
    const copy = JSON.parse(JSON.stringify(items || []));
    this.context.workspaceState.update('queueSnapshot', copy);
  }

  async pushSummary() {
    const raw = await this.cookieStore.getRaw();
    this.post({ type: 'summary', summary: summarizeCookie(raw), verify: this.verifyState });
  }

  async runVerify(cookie) {
    try {
      const data = await verifyCookie(cookie);
      this.post({ type: 'verifyResult', data });
      const ok = Boolean(data && data.code === 0 && data.data && data.data.isLogin);
      this.verifyState = { tested: true, ok, uname: ok && data.data ? data.data.uname : '' };
      await this.pushSummary();
      return ok;
    } catch (err) {
      this.post({ type: 'verifyResult', error: '请求失败: ' + (err instanceof Error ? err.message : String(err)) });
      this.verifyState = { tested: true, ok: false, uname: '' };
      await this.pushSummary();
      return false;
    }
  }

  async saveAndVerify(cookie) {
    await this.cookieStore.saveRaw(cookie);
    await this.pushSummary();
    return this.runVerify(cookie.trim());
  }

  async open() {
    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.One);
      return;
    }
    this.panel = vscode.window.createWebviewPanel(
      'videoStashPanel',
      'VideoStash',
      vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true }
    );
    this.panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, 'icon-color.svg');

    this.panel.onDidDispose(() => {
      this.cdpLogin.stopPolling();
      this.panel = null;
    });
    this.panel.webview.onDidReceiveMessage(async (msg) => {
      const handler = this.messageHandlers[msg?.type];
      if (!handler) return;
      try {
        await handler(msg);
      } catch (err) {
        this.postCdpStatus('操作出错：' + (err instanceof Error ? err.message : String(err)));
      }
    });
    await this.renderInitialHtml();
  }

  renderInitialHtml() {
    const initialEnv = checkLocalEnvSync();
    return this.cookieStore.getRaw().then((rawCookie) => {
      const initialSummary = summarizeCookie(rawCookie);
      const assetUris = {
        cssUri: this.panel.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'webview.css')),
        entryScriptUri: this.panel.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'webview.js')),
      };
      const initData = {
        leftWidth: this.context.workspaceState.get('leftWidth', 580),
        fontScale: this.context.workspaceState.get('fontScale', 1.0),
        envOk: Boolean(initialEnv.goInstalled && initialEnv.luxInstalled),
        env: initialEnv,
        summary: initialSummary,
        dir: this.context.workspaceState.get('downloadDir', ''),
        queueSnapshot: this.lastQueueSnapshot,
        backendTaskStates: this.luxRunner.getActiveTaskStates(),
        version: (this.context.extension && this.context.extension.packageJSON && this.context.extension.packageJSON.version) || '',
        verifyLine: { text: '验证状态：尚未测试', tone: '' },
      };
      this.panel.webview.html = renderPanelHtml({
        cspSource: this.panel.webview.cspSource,
        cssUri: assetUris.cssUri,
        entryScriptUri: assetUris.entryScriptUri,
        initData,
      });
    });
  }

  createMessageHandlers() {
    const ctx = this.context;
    const store = this.cookieStore;

    // 重试与暂停后继续共用：重新入全局串行队列执行，命中 .download 自动断点续传
    const runSingleAgain = async (msg) => {
      const env = checkLocalEnvSync();
      if (!env.goInstalled || !env.luxInstalled) {
        vscode.window.showWarningMessage('本机缺少 Go 或 Lux，无法下载');
        this.post({ type: 'itemStatus', id: msg.id, status: 'error' });
        return;
      }
      const cookie = await store.getRaw();
      const dir = String(msg.dir || '').trim();
      const url = String(msg.url || '').trim();
      if (!cookie || !dir || !url || !msg.id) {
        this.post({ type: 'itemStatus', id: msg.id, status: 'error' });
        return;
      }
      await this.luxRunner.runRetry(String(msg.id), url, dir, cookie);
    };

    return {
      ready: async () => {
        this.post({ type: 'envStatus', env: checkLocalEnvSync() });
        await this.pushSummary();
        if (await this.cdpLogin.isAlive()) {
          this.postCdpStatus('检测到有受控 Chrome 已在运行（可直接点「立即手动抓一次 Cookie」）');
        }
      },
      openBilibili: async () => {
        await vscode.env.openExternal(vscode.Uri.parse(BILI_URL));
      },
      launchCdp: async () => {
        await this.cdpLogin.openOrReuseAndEnsureLogin();
      },
      fetchNow: async () => {
        // 先清除本地已存 Cookie 再重新抓取，完成后统一回执通知前端关闭 loading
        await this.cookieStore.clear();
        this.verifyState = { tested: false };
        await this.pushSummary();
        try {
          await this.cdpLogin.grabOnce(false);
        } finally {
          this.post({ type: 'fetchCookieDone' });
        }
      },
      stopPoll: async () => {
        this.cdpLogin.stopPolling();
        this.postCdpStatus('已停止自动监听，可随时点击「立即手动抓一次 Cookie」');
      },
      saveLeftWidth: async (msg) => {
        if (typeof msg.width === 'number' && msg.width >= 340) {
          await ctx.workspaceState.update('leftWidth', msg.width);
        }
      },
      saveQueueSnapshot: async (msg) => {
        if (Array.isArray(msg.items)) {
          this.lastQueueSnapshot = msg.items.map((it) => ({
            id: String(it.id),
            url: String(it.url || ''),
            taskStatus: String(it.taskStatus || ''),
            percent: typeof it.percent === 'number' ? it.percent : null,
            sizeText: String(it.sizeText || ''),
          }));
          this.scheduleSnapshotPersist();
        }
      },
      saveFontScale: async (msg) => {
        if (typeof msg.scale === 'number' && msg.scale >= 1.0 && msg.scale <= 1.6) {
          await ctx.workspaceState.update('fontScale', msg.scale);
        }
      },
      chooseDir: async (msg) => {
        try {
          this.post({ type: 'dirChoosing' });
          this.postCdpStatus('后端已收到选择目录请求，正在弹出系统目录窗口…（若未看到，请按 Alt+Tab 检查窗口后方）');
          await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
          const currentDir = msg.currentDir || ctx.workspaceState.get('downloadDir', '');
          const options = {
            title: '选择视频保存目录',
            canSelectFiles: false,
            canSelectFolders: true,
            canSelectMany: false,
          };
          if (currentDir && fs.existsSync(currentDir)) options.defaultUri = vscode.Uri.file(currentDir);
          const pickedDir = await vscode.window.showOpenDialog(options);
          if (pickedDir && pickedDir[0]) {
            const dir = pickedDir[0].fsPath;
            await ctx.workspaceState.update('downloadDir', dir);
            this.post({ type: 'dirSelected', dir });
            this.post({ type: 'dirChooseDone', ok: true, message: '已选择保存目录：' + dir });
          } else {
            this.post({ type: 'dirChooseDone', ok: false, message: '已取消目录选择' });
          }
        } catch (err) {
          this.post({ type: 'dirChooseDone', ok: false, message: '打开目录选择框失败：' + (err && err.message ? err.message : String(err)) });
          vscode.window.showErrorMessage('打开目录选择框失败：' + (err && err.message ? err.message : String(err)));
        }
      },
      saveDir: async (msg) => {
        await ctx.workspaceState.update('downloadDir', msg.dir || '');
      },
      openDir: async (msg) => {
        const dir = String(msg.dir || '').trim();
        let isDir = false;
        try {
          isDir = Boolean(dir && fs.existsSync(dir) && fs.statSync(dir).isDirectory());
        } catch {
          isDir = false;
        }
        if (!isDir) {
          vscode.window.showWarningMessage('保存目录不存在或不是有效文件夹，无法打开：' + (dir || '(空)'));
          this.postCdpStatus('打开目录失败：目录不存在（' + dir + '）');
          return;
        }
        if (process.platform === 'win32') {
          const child = spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' });
          child.unref();
        } else {
          await vscode.env.openExternal(vscode.Uri.file(dir));
        }
      },
      requestClearQueue: async () => {
        // 有正在下载中的任务时先二次确认，确认后连同后台下载一起终止并清空
        if (this.luxRunner.isDownloadingNow()) {
          const pick = await vscode.window.showWarningMessage(
            '当前有任务正在下载中。清空队列将同时终止正在下载的任务，确定清空全部队列吗？',
            { modal: true },
            '清空并终止'
          );
          if (pick !== '清空并终止') return;
        }
        this.luxRunner.cancelAll();
        this.post({ type: 'queueCleared' });
      },
      cancelDownload: async (msg) => {
        if (this.luxRunner.cancel(msg.id)) {
          this.postCdpStatus('已发送终止指令，正在停止对应下载进程…');
        }
      },
      recheckEnv: async () => {
        this.post({ type: 'envChecking' });
        const [env] = await Promise.all([checkLocalEnvAsync(), sleep(500)]);
        this.post({ type: 'envStatus', env });
      },
      download: async (msg) => {
        const env = checkLocalEnvSync();
        this.post({ type: 'envStatus', env });
        const items = Array.isArray(msg.items) ? msg.items.filter((it) => it && it.id && it.url) : [];
        if (!env.goInstalled || !env.luxInstalled) {
          items.forEach((it) => this.post({ type: 'itemStatus', id: it.id, status: 'none' }));
          vscode.window.showWarningMessage('本机缺少 Go 或 Lux，请先安装后再下载');
          this.post({ type: 'downloadEnd', successCount: 0, failCount: 0 });
          return;
        }
        const cookie = await store.getRaw();
        const dir = String(msg.dir || '').trim();
        if (!cookie) {
          vscode.window.showWarningMessage('尚未保存 Cookie，请先在上方获取 Cookie');
          this.post({ type: 'downloadEnd', successCount: 0, failCount: 0 });
          return;
        }
        if (!dir || items.length === 0) {
          this.post({ type: 'downloadEnd', successCount: 0, failCount: 0 });
          return;
        }
        await ctx.workspaceState.update('downloadDir', dir);
        this.postCdpStatus(`开始下载 ${items.length} 个视频，输出目录：${dir}`, true);
        await this.luxRunner.runBatch(items, dir, cookie);
      },
      pauseAllDownloads: async () => {
        this.luxRunner.pauseAll();
      },
      pauseDownload: async (msg) => {
        if (this.luxRunner.pause(msg.id)) {
          this.postCdpStatus('已发送暂停指令，正在停止该任务并保留进度…');
        }
      },
      retryOne: runSingleAgain,
      resumeDownload: runSingleAgain,
      importCookieFile: async () => {
        const picked = await vscode.window.showOpenDialog({
          title: '选择之前保存的 Cookie 文件（纯文本，一行 Cookie 字符串）',
          canSelectMany: false,
          filters: { '文本文件': ['txt'] },
        });
        if (!picked || !picked[0]) return;
        const raw = fs.readFileSync(picked[0].fsPath, 'utf8').trim().split(/\r?\n/)[0].trim();
        if (!raw.includes('=')) {
          vscode.window.showWarningMessage('文件内容不像有效的 Cookie 字符串');
          return;
        }
        const ok = await this.saveAndVerify(raw);
        this.postCdpStatus(ok
          ? '✅ 已从文件导入 Cookie 并验证登录有效，已存入 SecretStorage。以后浏览器掉登录会自动用它恢复。'
          : '已从文件导入并保存 Cookie，但 B 站验证未通过（可能已过期，请重新获取）', ok);
      },
      saveAndVerify: async (msg) => {
        await this.saveAndVerify(msg.cookie);
      },
      verifySaved: async () => {
        const raw = await store.getRaw();
        if (!raw) {
          this.post({ type: 'verifyResult', error: '还没有保存 Cookie' });
          return;
        }
        await this.runVerify(raw);
      },
      copyLux: async () => {
        const raw = await store.getRaw();
        if (!raw) {
          vscode.window.showWarningMessage('尚未保存 Cookie');
          return;
        }
        await vscode.env.clipboard.writeText(`lux -c "${raw}"`);
        vscode.window.showInformationMessage('已复制 lux -c "<cookie>" 命令到剪贴板');
      },
      clear: async () => {
        await store.clear();
        this.verifyState = { tested: false };
        await this.pushSummary();
        this.post({ type: 'verifyResult', error: '已清除 Cookie' });
      },
    };
  }
}
