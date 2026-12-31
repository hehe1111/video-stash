import fs from 'node:fs';
import { spawn } from 'node:child_process';
import * as vscode from 'vscode';
import {
  checkLocalEnvSync, checkLocalEnvAsync, getLuxBin,
  checkYoutubeEnvSync, checkYoutubeEnvAsync, getCachedYoutubeEnv, getYtDlpRunSpec,
  getPythonRunSpec, getGoBin,
} from './env-check.js';
import { createCookieStore } from './cookie-store.js';
import { CdpLoginService } from './cdp-login.js';
import { DownloadRunner } from './download-runner.js';
import { createLuxAdapter } from './adapters/lux-adapter.js';
import { createYtdlpAdapter, normalizeProxy, detectWindowsSystemProxy } from './adapters/ytdlp-adapter.js';
import { upgradeYtDlpFlow, upgradeLuxFlow, upgradeFfmpegFlow, resolveFfmpegTargetDir, installOrUpgradeRuntimeFlow } from './updater.js';
import { renderPanelHtml } from './html-template.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function normalizePlatform(p) {
  return p === 'youtube' ? 'youtube' : 'bilibili';
}

/** Webview 面板生命周期与前后端消息协调（消息处理器映射表替代大 switch；双平台上下文隔离） */
export class PanelController {
  constructor(context) {
    this.context = context;
    this.panel = null;
    this.platform = normalizePlatform(context.workspaceState.get('activePlatform', 'bilibili'));

    this.adapters = {
      bilibili: createLuxAdapter({ getLuxBin }),
      youtube: createYtdlpAdapter({ getBinSpec: getYtDlpRunSpec, getEnvInfo: getCachedYoutubeEnv }),
    };
    this.cookieStores = {
      bilibili: createCookieStore(context.secrets, this.adapters.bilibili.secretKey),
      youtube: createCookieStore(context.secrets, this.adapters.youtube.secretKey),
    };
    this.verifyStates = {
      bilibili: { tested: false },
      youtube: { tested: false },
    };

    this.post = (msg) => {
      this.panel?.webview.postMessage(msg);
    };
    this.postCdpStatus = (text, ok = false) => {
      this.post({ type: 'cdpStatus', platform: this.platform, text, ok });
    };

    // 各平台独立队列快照：后端实时同步运行中 itemStatus，前端节流保存增删改
    const storedSnapshots = context.workspaceState.get('queueSnapshots') || {};
    const legacyBili = context.workspaceState.get('queueSnapshot');
    this.queueSnapshots = {
      bilibili: Array.isArray(storedSnapshots.bilibili) ? storedSnapshots.bilibili : (Array.isArray(legacyBili) ? legacyBili : []),
      youtube: Array.isArray(storedSnapshots.youtube) ? storedSnapshots.youtube : [],
    };
    this.snapshotPersistTimer = null;
    this.upgradingTool = '';
    this.toolUpgradeState = { tool: '', running: false, text: '', ok: true };

    this.luxRunner = new DownloadRunner({
      post: (msg) => {
        this.syncSnapshotFromRunnerMsg(msg);
        this.post(msg);
      },
      getAdapter: (p) => this.adapters[normalizePlatform(p)],
    });

    this.cdpLogin = new CdpLoginService({
      context,
      post: this.post,
      postCdpStatus: this.postCdpStatus,
      saveAndVerify: (cookie) => this.saveAndVerify(cookie, this.platform),
      getSite: () => this.adapters[this.platform],
    });

    this.messageHandlers = this.createMessageHandlers();
  }

  get cookieStore() {
    return this.cookieStores[this.platform];
  }

  get verifyState() {
    return this.verifyStates[this.platform];
  }

  set verifyState(v) {
    this.verifyStates[this.platform] = v;
  }

  get lastQueueSnapshot() {
    return this.queueSnapshots[this.platform];
  }

  getDir(p = this.platform) {
    const key = p === 'youtube' ? 'downloadDir_youtube' : 'downloadDir';
    return this.context.workspaceState.get(key, '') || (p === 'bilibili' ? this.context.workspaceState.get('downloadDir', '') : '');
  }

  getProxy(p = this.platform) {
    if (p !== 'youtube') return '';
    // 代理输入留空（含首次未配置）时自动带出 Windows 系统代理（如 127.0.0.1:7890），避免系统代理模式下 yt-dlp 直连被风控；
    // 只有填了具体端口/地址才优先使用用户填写的值。
    const saved = this.context.workspaceState.get('youtubeProxy');
    if (typeof saved === 'string' && saved.trim()) return saved.trim();
    return detectWindowsSystemProxy();
  }

  checkEnvSyncFor(p = this.platform) {
    return p === 'youtube' ? checkYoutubeEnvSync() : checkLocalEnvSync();
  }

  checkEnvAsyncFor(p = this.platform) {
    return p === 'youtube' ? checkYoutubeEnvAsync() : checkLocalEnvAsync();
  }

  dispose() {
    this.cdpLogin.dispose();
    // 关闭 VS Code / 重载扩展时：暂停并终止子进程保留 .download/.part，立即写最终快照
    this.luxRunner.pauseAll();
    this.persistQueueSnapshotNow();
    if (this.snapshotPersistTimer) {
      clearTimeout(this.snapshotPersistTimer);
      this.snapshotPersistTimer = null;
    }
  }

  syncSnapshotFromRunnerMsg(msg) {
    if (msg.type !== 'itemStatus') return;
    const p = msg.platform ? normalizePlatform(msg.platform) : this.platform;
    const list = this.queueSnapshots[p];
    if (!Array.isArray(list)) return;
    const item = list.find((it) => it.id === msg.id);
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
      this.persistQueueSnapshotNow();
    }, 800);
  }

  persistQueueSnapshotNow() {
    const copy = JSON.parse(JSON.stringify(this.queueSnapshots));
    this.context.workspaceState.update('queueSnapshots', copy);
    // 兼容旧字段（仅 B 站）
    this.context.workspaceState.update('queueSnapshot', copy.bilibili || []);
  }

  async pushSummary(p = this.platform) {
    const platform = normalizePlatform(p);
    const raw = await this.cookieStores[platform].getRaw();
    const summary = this.adapters[platform].summarizeCookie(raw);
    this.post({ type: 'summary', platform, summary, verify: this.verifyStates[platform] });
  }

  async runVerify(cookie, p = this.platform) {
    const platform = normalizePlatform(p);
    const adapter = this.adapters[platform];
    try {
      const { ok, data } = await adapter.verifyCookie(cookie, { proxy: normalizeProxy(this.getProxy(platform)) });
      this.post({ type: 'verifyResult', platform, data });
      this.verifyStates[platform] = { tested: true, ok: Boolean(ok) };
      await this.pushSummary(platform);
      return Boolean(ok);
    } catch (err) {
      this.post({ type: 'verifyResult', platform, error: '请求失败: ' + (err instanceof Error ? err.message : String(err)) });
      this.verifyStates[platform] = { tested: true, ok: false };
      await this.pushSummary(platform);
      return false;
    }
  }

  async saveAndVerify(cookie, p = this.platform) {
    const platform = normalizePlatform(p);
    await this.cookieStores[platform].saveRaw(cookie);
    await this.pushSummary(platform);
    return this.runVerify(cookie.trim(), platform);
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

  async buildPlatformInitData(p) {
    const adapter = this.adapters[p];
    let env;
    if (p === 'youtube') {
      // 首屏未缓存时不为 YouTube 做同步阻塞检测（切到 YouTube 时 switchPlatform 会即时检测）
      env = getCachedYoutubeEnv();
    } else {
      env = checkLocalEnvSync();
    }
    const rawCookie = await this.cookieStores[p].getRaw();
    return {
      platform: p,
      env,
      envOk: adapter.isEnvOk(env),
      summary: adapter.summarizeCookie(rawCookie),
      verify: this.verifyStates[p],
      dir: this.getDir(p),
      proxy: this.getProxy(p),
      queueSnapshot: this.queueSnapshots[p] || [],
    };
  }

  renderInitialHtml() {
    return Promise.all([this.buildPlatformInitData('bilibili'), this.buildPlatformInitData('youtube')]).then(([bili, yt]) => {
      const active = this.platform === 'youtube' ? yt : bili;
      const assetUris = {
        cssUri: this.panel.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'webview.css')),
        entryScriptUri: this.panel.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'webview.js')),
      };
      const initData = {
        platform: active.platform,
        leftWidth: this.context.workspaceState.get('leftWidth', 580),
        fontScale: this.context.workspaceState.get('fontScale', 1.0),
        envOk: active.envOk,
        env: active.env,
        summary: active.summary,
        dir: active.dir,
        proxy: active.proxy,
        queueSnapshot: active.queueSnapshot,
        platformData: { bilibili: bili, youtube: yt },
        backendTaskStates: this.luxRunner.getActiveTaskStates(),
        toolUpgradeState: this.toolUpgradeState,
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

    // 重试与暂停后继续共用：按平台入同一个全局串行队列执行，命中断点临时文件自动续传
    const runSingleAgain = async (msg) => {
      const platform = normalizePlatform(msg.platform || this.platform);
      const adapter = this.adapters[platform];
      const env = this.checkEnvSyncFor(platform);
      this.post({ type: 'envStatus', platform, env });
      if (!adapter.isEnvOk(env)) {
        vscode.window.showWarningMessage(adapter.envMissingMessage);
        this.post({ type: 'itemStatus', platform, id: msg.id, status: 'error' });
        return;
      }
      const cookie = await this.cookieStores[platform].getRaw();
      const dir = String(msg.dir || '').trim();
      const url = String(msg.url || '').trim();
      if (!cookie || !dir || !url || !msg.id) {
        this.post({ type: 'itemStatus', platform, id: msg.id, status: 'error' });
        return;
      }
      const proxy = platform === 'youtube' ? normalizeProxy(msg.proxy || this.getProxy('youtube')) : '';
      await this.luxRunner.runRetry(String(msg.id), url, dir, cookie, { platform, proxy });
    };

    return {
      ready: async (msg) => {
        const platform = msg.platform ? normalizePlatform(msg.platform) : this.platform;
        this.post({ type: 'envStatus', platform, env: this.checkEnvSyncFor(platform) });
        await this.pushSummary(platform);
        if (await this.cdpLogin.isAlive()) {
          this.postCdpStatus('检测到有受控 Chrome 已在运行（可直接点「立即手动抓一次 Cookie」）');
        }
      },
      switchPlatform: async (msg) => {
        const next = normalizePlatform(msg.platform);
        // 后端兜底保护：有运行中或排队任务时拒绝切换
        if (this.luxRunner.isBusy()) {
          this.post({ type: 'platformSwitchRejected', platform: this.platform });
          return;
        }
        const prev = this.platform;
        if (prev !== next) {
          if (Array.isArray(msg.currentItems)) {
            this.queueSnapshots[prev] = msg.currentItems.map((it) => ({
              id: String(it.id),
              url: String(it.url || ''),
              taskStatus: String(it.taskStatus || ''),
              percent: typeof it.percent === 'number' ? it.percent : null,
              sizeText: String(it.sizeText || ''),
            }));
          }
          this.persistQueueSnapshotNow();
        }
        this.platform = next;
        await ctx.workspaceState.update('activePlatform', next);
        this.cdpLogin.stopPolling();

        const adapter = this.adapters[next];
        const env = this.checkEnvSyncFor(next);
        const rawCookie = await this.cookieStores[next].getRaw();
        this.post({
          type: 'platformSwitched',
          platform: next,
          env,
          envOk: adapter.isEnvOk(env),
          summary: adapter.summarizeCookie(rawCookie),
          verify: this.verifyStates[next],
          dir: this.getDir(next),
          proxy: this.getProxy(next),
        });
      },
      upgradeTool: async (msg) => {
        const tool = String(msg.tool || '');
        if (!['lux', 'go', 'ytdlp', 'python', 'ffmpeg'].includes(tool)) return;

        if (this.upgradingTool) {
          this.post({ type: 'toolUpgradeState', ...this.toolUpgradeState });
          return;
        }
        if (this.luxRunner.isBusy()) {
          this.toolUpgradeState = { tool, running: false, ok: false, text: '有任务正在下载或排队中，请先完成或全部暂停后再升级' };
          this.post({ type: 'toolUpgradeState', ...this.toolUpgradeState });
          return;
        }

        // 升级前准备与原生模态确认（清楚展示将更新的全局路径/方式）
        let confirmDetail = '';
        let bEnv = null;
        let yEnv = null;
        let ytProxy = '';
        const labelMap = { lux: 'Lux', go: 'Go', ytdlp: 'yt-dlp', python: 'Python 3.13', ffmpeg: 'FFmpeg' };
        if (tool === 'lux') {
          bEnv = checkLocalEnvSync();
          if (!bEnv.goInstalled) {
            vscode.window.showWarningMessage('未检测到 Go，请先点击「安装 Go」按钮安装 Go 后再安装 Lux');
            return;
          }
          const luxTarget = bEnv.luxBin || getLuxBin();
          confirmDetail = `将执行 go install github.com/iawia002/lux@master，重新编译并写入本机全局 Lux：\n${luxTarget}\n（已装则更新，未装则直接安装；自动使用国内镜像加速，失败回退官方代理）`;
        } else if (tool === 'go' || tool === 'python') {
          ytProxy = normalizeProxy(detectWindowsSystemProxy());
          const isGo = tool === 'go';
          const envObj = isGo ? checkLocalEnvSync() : checkYoutubeEnvSync();
          const already = isGo ? Boolean(envObj.goInstalled) : Boolean(envObj.pythonInstalled);
          confirmDetail = `将通过 Windows 自带 winget 官方包源${already ? '升级' : '安装'} ${labelMap[tool]}（包 ID：${isGo ? 'GoLang.Go' : 'Python.Python.3.13'}）：\nwinget install -e --id ${isGo ? 'GoLang.Go' : 'Python.Python.3.13'} --silent\n统一使用这一条命令处理安装与升级，不判断原安装方式；如弹出系统 UAC 授权窗口请点击允许。`;
        } else if (tool === 'ytdlp') {
          yEnv = checkYoutubeEnvSync();
          if (!yEnv.pythonInstalled) {
            vscode.window.showWarningMessage('未检测到 Python，请先点击「安装 Python」安装 Python 后再安装 yt-dlp');
            return;
          }
          ytProxy = normalizeProxy(this.getProxy('youtube'));
          confirmDetail = `将通过 pip 安装/升级当前全局 Python 环境的 yt-dlp：\npython -m pip install -U "yt-dlp[default]"\n未装则直接安装、已装则升级；同时自动对齐官方匹配的 yt-dlp-ejs 版本。${ytProxy ? `\n网络走代理：${ytProxy}` : ''}`;
        } else {
          yEnv = checkYoutubeEnvSync();
          ytProxy = normalizeProxy(this.getProxy('youtube'));
          const plan = resolveFfmpegTargetDir(yEnv.ffmpegBin || '');
          confirmDetail = plan.needsPathRegister
            ? `将下载最新 FFmpeg 构建压缩包安装到：\n${plan.targetDir}\n并自动把其 bin 目录加入用户 PATH（当前插件立即生效，新开的终端也可直接使用全局 ffmpeg）。`
            : `将下载最新 FFmpeg 构建压缩包，原地覆盖更新当前生效的全局安装目录：\n${plan.targetDir}\n不改动 PATH，本机所有终端的全局 ffmpeg 命令同步变为新版本（带备份回滚保护）。`;
        }

        const toolLabel = labelMap[tool];

        const actionWord = (tool === 'go' || tool === 'python' || tool === 'lux' || tool === 'ytdlp' || tool === 'ffmpeg') ? '安装 / 升级' : '升级';
        const pick = await vscode.window.showWarningMessage(`确认对 ${toolLabel} 执行全局安装 / 升级吗？`, { modal: true, detail: confirmDetail }, actionWord);
        if (pick !== actionWord) {
          this.toolUpgradeState = { tool, running: false, ok: true, text: '' };
          this.post({ type: 'toolUpgradeState', ...this.toolUpgradeState });
          return;
        }
        // 模态确认期间可能用户又点了开始下载，执行前再次校验
        if (this.luxRunner.isBusy()) {
          this.toolUpgradeState = { tool, running: false, ok: false, text: '检测到下载任务已启动，本次升级已取消' };
          this.post({ type: 'toolUpgradeState', ...this.toolUpgradeState });
          return;
        }

        this.upgradingTool = tool;
        this.toolUpgradeState = { tool, running: true, ok: true, text: '正在准备升级…' };
        this.post({ type: 'toolUpgradeState', ...this.toolUpgradeState });

        let lastStageAt = 0;
        const onStage = (text) => {
          const now = Date.now();
          if (now - lastStageAt < 350) return;
          lastStageAt = now;
          this.toolUpgradeState = { tool, running: true, ok: true, text: String(text).slice(0, 110) };
          this.post({ type: 'toolUpgradeState', ...this.toolUpgradeState });
        };

        try {
          let result;
          if (tool === 'lux') {
            result = await upgradeLuxFlow({ goBin: getGoBin(), luxBinPath: (bEnv && bEnv.luxBin) || getLuxBin(), proxy: normalizeProxy(detectWindowsSystemProxy()), onStage });
          } else if (tool === 'ytdlp') {
            const pySpec = getPythonRunSpec();
            result = await upgradeYtDlpFlow({ pythonBin: pySpec.bin, pythonPrefix: pySpec.prefixArgs, proxy: ytProxy, onStage });
          } else if (tool === 'go' || tool === 'python') {
            result = await installOrUpgradeRuntimeFlow({ runtime: tool, proxy: ytProxy, onStage });
          } else {
            result = await upgradeFfmpegFlow({ currentFfmpegPath: (getCachedYoutubeEnv().ffmpegBin || ''), proxy: ytProxy, onStage });
          }

          // 安装/升级完成后刷新环境检测行（UI 展示新版本号；Python/Go 新装后立即重读 PATH 与常见安装目录）
          const targetPlatform = (tool === 'lux' || tool === 'go') ? 'bilibili' : 'youtube';
          const newEnv = await (targetPlatform === 'youtube' ? checkYoutubeEnvAsync() : checkLocalEnvAsync());
          this.post({ type: 'envStatus', platform: targetPlatform, env: newEnv });

          let finalText = result.message;
          if (tool === 'go') {
            finalText = newEnv.goInstalled ? `Go 当前已就绪：${newEnv.goVersion || '已安装'}` : 'Go 安装命令已结束，但未自动探测到（可点「重新检测」或重载窗口）';
          } else if (tool === 'python') {
            finalText = newEnv.pythonInstalled ? `Python 当前已就绪：${newEnv.pythonVersion || '已安装'}` : 'Python 安装命令已结束，但未自动探测到（可点「重新检测」或重载窗口）';
          }
          this.toolUpgradeState = { tool, running: false, ok: true, text: finalText };
          this.post({ type: 'toolUpgradeState', ...this.toolUpgradeState });
          vscode.window.showInformationMessage('VideoStash：' + finalText);
        } catch (err) {
          const msgText = err && err.message ? err.message : String(err);
          this.toolUpgradeState = { tool, running: false, ok: false, text: msgText.slice(0, 180) };
          this.post({ type: 'toolUpgradeState', ...this.toolUpgradeState });
          vscode.window.showWarningMessage(`VideoStash ${toolLabel} 安装/升级未完成：` + msgText.slice(0, 300));
        } finally {
          this.upgradingTool = '';
        }
      },
      openBilibili: async () => {
        await vscode.env.openExternal(vscode.Uri.parse(this.adapters[this.platform].homeUrl));
      },
      launchCdp: async () => {
        await this.cdpLogin.openOrReuseAndEnsureLogin();
      },
      fetchNow: async () => {
        const p = this.platform;
        await this.cookieStores[p].clear();
        this.verifyStates[p] = { tested: false };
        await this.pushSummary(p);
        try {
          await this.cdpLogin.grabOnce(false);
        } finally {
          this.post({ type: 'fetchCookieDone', platform: p });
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
        const p = msg.platform ? normalizePlatform(msg.platform) : this.platform;
        if (Array.isArray(msg.items)) {
          this.queueSnapshots[p] = msg.items.map((it) => ({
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
      saveProxy: async (msg) => {
        if (typeof msg.proxy === 'string') {
          await ctx.workspaceState.update('youtubeProxy', msg.proxy.trim());
        }
      },
      chooseDir: async (msg) => {
        try {
          this.post({ type: 'dirChoosing', platform: this.platform });
          this.postCdpStatus('后端已收到选择目录请求，正在弹出系统目录窗口…（若未看到，请按 Alt+Tab 检查窗口后方）');
          await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
          const currentDir = msg.currentDir || this.getDir(this.platform);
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
            const key = this.platform === 'youtube' ? 'downloadDir_youtube' : 'downloadDir';
            await ctx.workspaceState.update(key, dir);
            this.post({ type: 'dirSelected', platform: this.platform, dir });
            this.post({ type: 'dirChooseDone', platform: this.platform, ok: true, message: '已选择保存目录：' + dir });
          } else {
            this.post({ type: 'dirChooseDone', platform: this.platform, ok: false, message: '已取消目录选择' });
          }
        } catch (err) {
          this.post({ type: 'dirChooseDone', platform: this.platform, ok: false, message: '打开目录选择框失败：' + (err && err.message ? err.message : String(err)) });
          vscode.window.showErrorMessage('打开目录选择框失败：' + (err && err.message ? err.message : String(err)));
        }
      },
      saveDir: async (msg) => {
        const p = msg.platform ? normalizePlatform(msg.platform) : this.platform;
        const key = p === 'youtube' ? 'downloadDir_youtube' : 'downloadDir';
        await ctx.workspaceState.update(key, msg.dir || '');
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
        if (this.luxRunner.isDownloadingNow()) {
          const pick = await vscode.window.showWarningMessage(
            '当前有任务正在下载中。清空队列将同时终止正在下载的任务，确定清空全部队列吗？',
            { modal: true },
            '清空并终止'
          );
          if (pick !== '清空并终止') return;
        }
        this.luxRunner.cancelAll();
        this.queueSnapshots[this.platform] = [];
        this.persistQueueSnapshotNow();
        this.post({ type: 'queueCleared', platform: this.platform });
      },
      cancelDownload: async (msg) => {
        if (this.luxRunner.cancel(msg.id)) {
          this.postCdpStatus('已发送终止指令，正在停止对应下载进程…');
        }
      },
      recheckEnv: async (msg) => {
        const p = msg.platform ? normalizePlatform(msg.platform) : this.platform;
        this.post({ type: 'envChecking', platform: p });
        const [env] = await Promise.all([this.checkEnvAsyncFor(p), sleep(500)]);
        this.post({ type: 'envStatus', platform: p, env });
      },
      download: async (msg) => {
        const platform = normalizePlatform(msg.platform || this.platform);
        const adapter = this.adapters[platform];
        const env = this.checkEnvSyncFor(platform);
        this.post({ type: 'envStatus', platform, env });
        const items = Array.isArray(msg.items) ? msg.items.filter((it) => it && it.id && it.url) : [];
        if (!adapter.isEnvOk(env)) {
          items.forEach((it) => this.post({ type: 'itemStatus', platform, id: it.id, status: 'none' }));
          vscode.window.showWarningMessage(adapter.envMissingMessage);
          this.post({ type: 'downloadEnd', platform, successCount: 0, failCount: 0 });
          return;
        }
        const cookie = await this.cookieStores[platform].getRaw();
        const dir = String(msg.dir || '').trim();
        if (!cookie) {
          vscode.window.showWarningMessage('尚未保存 Cookie，请先在上方获取 Cookie');
          this.post({ type: 'downloadEnd', platform, successCount: 0, failCount: 0 });
          return;
        }
        if (!dir || items.length === 0) {
          this.post({ type: 'downloadEnd', platform, successCount: 0, failCount: 0 });
          return;
        }
        const dirKey = platform === 'youtube' ? 'downloadDir_youtube' : 'downloadDir';
        await ctx.workspaceState.update(dirKey, dir);
        let proxy = '';
        if (platform === 'youtube') {
          const rawProxyInput = msg.proxy ? String(msg.proxy) : this.getProxy('youtube');
          if (msg.proxy !== undefined) await ctx.workspaceState.update('youtubeProxy', rawProxyInput.trim());
          proxy = normalizeProxy(rawProxyInput);
        }
        this.postCdpStatus(`开始下载 ${items.length} 个 ${adapter.label} 视频，输出目录：${dir}`, true);
        await this.luxRunner.runBatch(items, dir, cookie, { platform, proxy });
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
        const p = this.platform;
        const picked = await vscode.window.showOpenDialog({
          title: `选择之前保存的 ${this.adapters[p].label} Cookie 文件（纯文本，一行 Cookie 字符串）`,
          canSelectMany: false,
          filters: { '文本文件': ['txt'] },
        });
        if (!picked || !picked[0]) return;
        const raw = fs.readFileSync(picked[0].fsPath, 'utf8').trim().split(/\r?\n/)[0].trim();
        if (!raw.includes('=')) {
          vscode.window.showWarningMessage('文件内容不像有效的 Cookie 字符串');
          return;
        }
        const ok = await this.saveAndVerify(raw, p);
        this.postCdpStatus(ok
          ? `✅ 已从文件导入 ${this.adapters[p].label} Cookie 并验证登录有效，已存入 SecretStorage。`
          : `已从文件导入并保存 Cookie，但 ${this.adapters[p].label} 验证未通过（可能已过期或需代理），仍可尝试下载`, ok);
      },
      saveAndVerify: async (msg) => {
        await this.saveAndVerify(msg.cookie, msg.platform || this.platform);
      },
      verifySaved: async () => {
        const p = this.platform;
        const raw = await this.cookieStores[p].getRaw();
        if (!raw) {
          this.post({ type: 'verifyResult', platform: p, error: '还没有保存 Cookie' });
          return;
        }
        await this.runVerify(raw, p);
      },
      copyLux: async () => {
        const p = this.platform;
        const raw = await this.cookieStores[p].getRaw();
        if (!raw) {
          vscode.window.showWarningMessage('尚未保存 Cookie');
          return;
        }
        if (p === 'youtube') {
          await vscode.env.clipboard.writeText(raw);
          vscode.window.showInformationMessage('已复制 YouTube Cookie 文本到剪贴板');
        } else {
          await vscode.env.clipboard.writeText(`lux -c "${raw}"`);
          vscode.window.showInformationMessage('已复制 lux -c "<cookie>" 命令到剪贴板');
        }
      },
      clear: async () => {
        const p = this.platform;
        await this.cookieStores[p].clear();
        this.verifyStates[p] = { tested: false };
        await this.pushSummary(p);
        this.post({ type: 'verifyResult', platform: p, error: '已清除 Cookie' });
      },
    };
  }
}
