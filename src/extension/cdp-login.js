import path from 'node:path';
import * as vscode from 'vscode';
import * as cdp from '../../cdp.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 受控 Chrome 的启动/复用、Cookie 自动抓取与轮询监听流程（按当前平台站点配置工作） */
export class CdpLoginService {
  constructor({ context, post, postCdpStatus, saveAndVerify, getSite }) {
    this.context = context;
    this.post = post;
    this.postCdpStatus = postCdpStatus;
    this.saveAndVerify = saveAndVerify;
    this.getSite = getSite || (() => ({
      label: 'B 站',
      homeUrl: 'https://www.bilibili.com/',
      domainKeyword: 'bilibili.com',
      cookieDomain: '.bilibili.com',
      loginCookieKeys: ['SESSDATA'],
      loginCookieLabel: 'SESSDATA',
      secretKey: 'bilibili.cookie',
    }));
    this.pollTimer = null;
  }

  getPort() {
    return vscode.workspace.getConfiguration('videoStash').get('cdpPort', cdp.DEFAULT_PORT);
  }

  isAlive() {
    return cdp.isCdpAlive(this.getPort());
  }

  dispose() {
    this.stopPolling();
  }

  stopPolling() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  hasLoginCookie(res, site) {
    return site.loginCookieKeys.some((k) => Boolean(res.map && res.map[k]));
  }

  async grabOnce(silentIfNotLoggedIn) {
    const site = this.getSite();
    try {
      const res = await cdp.fetchSiteCookies(this.getPort(), site.domainKeyword, site.extraCookieKeywords || []);
      if (this.hasLoginCookie(res, site)) {
        const ok = await this.saveAndVerify(res.cookieString);
        const extra = site.label === 'B 站' ? `，DedeUserID=${res.dedeUserId || ''}` : '';
        this.postCdpStatus(`✅ 已通过 CDP 自动抓到登录 Cookie（共 ${res.count} 个字段，含 ${site.loginCookieLabel}${extra}），${ok ? `${site.label} 登录验证通过！` : '已保存到 SecretStorage'}`);
        return true;
      }
      if (!silentIfNotLoggedIn) {
        this.postCdpStatus(`已连接受控 Chrome，当前抓到 ${res.count} 个 Cookie，但还没有 ${site.loginCookieLabel}（请先在受控 Chrome 里登录 ${site.label}）`);
      }
      return false;
    } catch (err) {
      if (!silentIfNotLoggedIn) this.postCdpStatus('抓取失败：' + (err instanceof Error ? err.message : String(err)));
      return false;
    }
  }

  async openOrReuseAndEnsureLogin() {
    const site = this.getSite();
    const port = this.getPort();
    const profileDir = path.join(this.context.globalStorageUri.fsPath, 'chrome-profile');
    const customPath = vscode.workspace.getConfiguration('videoStash').get('chromePath', '');

    if (await cdp.isCdpAlive(port)) {
      const { reused } = await cdp.openOrReuseSiteTab(port, site.homeUrl, site.domainKeyword);
      this.postCdpStatus(
        reused
          ? `已复用正在运行的 Chrome 窗口和已有 ${site.label} 标签（未重启浏览器），正在检查登录态…`
          : `已复用正在运行的 Chrome 窗口（新开了一个 ${site.label} 标签），正在检查登录态…`
      );
    } else {
      this.postCdpStatus(`受控 Chrome 未在运行，正在用固定 profile 启动（打开 ${site.label}，保留历史登录态）…`);
      const exe = cdp.launchBrowser({ port, profileDir, url: site.homeUrl, customPath });
      let ready = false;
      for (let i = 0; i < 30; i++) {
        await sleep(500);
        if (await cdp.isCdpAlive(port)) { ready = true; break; }
      }
      if (!ready) throw new Error(`受控 Chrome 已拉起但 15 秒内未连上调试端口 (${exe})，请检查端口是否被占用`);
    }

    if (await this.grabOnce(true)) return;

    const savedRaw = await this.context.secrets.get(site.secretKey);
    if (savedRaw && site.loginCookieKeys.some((k) => savedRaw.includes(k + '='))) {
      this.postCdpStatus('浏览器当前未登录，正在把插件已保存的 Cookie 注入浏览器恢复登录态（避免重新扫码/登录）…');
      try {
        await cdp.injectCookiesToBrowser(port, savedRaw, site.cookieDomain, site.domainKeyword);
        await sleep(2500);
        if (await this.grabOnce(true)) {
          this.postCdpStatus('✅ 已通过注入本地 Cookie 恢复浏览器登录态，无需重新登录！', true);
          return;
        }
      } catch (e) {
        this.postCdpStatus('自动注入 Cookie 出错：' + (e instanceof Error ? e.message : String(e)) + '，请手动登录一次');
      }
    }

    this.startPolling();
  }

  startPolling() {
    this.stopPolling();
    const site = this.getSite();
    const deadline = Date.now() + 5 * 60 * 1000;
    let checking = false;
    this.postCdpStatus(`正在等待你在受控 Chrome 中登录 ${site.label}（每 2.5 秒自动检测一次，检测到 ${site.loginCookieLabel} 自动保存）…`);
    this.pollTimer = setInterval(async () => {
      if (Date.now() > deadline) {
        this.stopPolling();
        this.postCdpStatus('监听超时已停止（5 分钟未检测到登录），可点击「立即手动抓一次 Cookie」重试');
        return;
      }
      if (checking) return;
      checking = true;
      try {
        if (await cdp.isCdpAlive(this.getPort())) {
          const done = await this.grabOnce(true);
          if (done) this.stopPolling();
        } else {
          this.postCdpStatus('等待受控 Chrome 启动调试端口（或 Chrome 已被关闭）…');
        }
      } finally {
        checking = false;
      }
    }, 2500);
  }
}
