import path from 'node:path';
import * as vscode from 'vscode';
import * as cdp from '../../cdp.js';
import { t, getLang } from '../shared/i18n.js';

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

  siteLabelText(site) {
    return site.label === 'B 站' && getLang() === 'en' ? 'Bilibili' : site.label;
  }

  async grabOnce(silentIfNotLoggedIn) {
    const site = this.getSite();
    const label = this.siteLabelText(site);
    try {
      const res = await cdp.fetchSiteCookies(this.getPort(), site.domainKeyword, site.extraCookieKeywords || []);
      if (this.hasLoginCookie(res, site)) {
        const ok = await this.saveAndVerify(res.cookieString);
        const extra = site.label === 'B 站' ? t('cdp.biliUserSuffix', { id: res.dedeUserId || '' }) : '';
        const tail = ok ? t('cdp.grabVerifyPass', { label }) : t('cdp.grabSavedOnly');
        this.postCdpStatus(t('cdp.grabOk', { count: res.count, loginKey: site.loginCookieLabel, extra, tail }));
        return true;
      }
      if (!silentIfNotLoggedIn) {
        this.postCdpStatus(t('cdp.grabNoLogin', { count: res.count, loginKey: site.loginCookieLabel, label }));
      }
      return false;
    } catch (err) {
      if (!silentIfNotLoggedIn) this.postCdpStatus(t('cdp.grabErr', { msg: (err instanceof Error ? err.message : String(err)) }));
      return false;
    }
  }

  async openOrReuseAndEnsureLogin() {
    const site = this.getSite();
    const label = this.siteLabelText(site);
    const port = this.getPort();
    const profileDir = path.join(this.context.globalStorageUri.fsPath, 'chrome-profile');
    const customPath = vscode.workspace.getConfiguration('videoStash').get('chromePath', '');

    if (await cdp.isCdpAlive(port)) {
      const { reused } = await cdp.openOrReuseSiteTab(port, site.homeUrl, site.domainKeyword);
      this.postCdpStatus(t(reused ? 'cdp.reusedTab' : 'cdp.reusedNewTab', { label }));
    } else {
      this.postCdpStatus(t('cdp.launching', { label }));
      const exe = cdp.launchBrowser({ port, profileDir, url: site.homeUrl, customPath });
      let ready = false;
      for (let i = 0; i < 30; i++) {
        await sleep(500);
        if (await cdp.isCdpAlive(port)) { ready = true; break; }
      }
      if (!ready) throw new Error(t('cdp.launchTimeout', { exe }));
    }

    if (await this.grabOnce(true)) return;

    const savedRaw = await this.context.secrets.get(site.secretKey);
    if (savedRaw && site.loginCookieKeys.some((k) => savedRaw.includes(k + '='))) {
      this.postCdpStatus(t('cdp.injectRecover'));
      try {
        await cdp.injectCookiesToBrowser(port, savedRaw, site.cookieDomain, site.domainKeyword);
        await sleep(2500);
        if (await this.grabOnce(true)) {
          this.postCdpStatus(t('cdp.injectOk'), true);
          return;
        }
      } catch (e) {
        this.postCdpStatus(t('cdp.injectErr', { msg: (e instanceof Error ? e.message : String(e)) }));
      }
    }

    this.startPolling();
  }

  startPolling() {
    this.stopPolling();
    const site = this.getSite();
    const label = this.siteLabelText(site);
    const deadline = Date.now() + 5 * 60 * 1000;
    let checking = false;
    this.postCdpStatus(t('cdp.waitLogin', { label, loginKey: site.loginCookieLabel }));
    this.pollTimer = setInterval(async () => {
      if (Date.now() > deadline) {
        this.stopPolling();
        this.postCdpStatus(t('cdp.pollTimeout'));
        return;
      }
      if (checking) return;
      checking = true;
      try {
        if (await cdp.isCdpAlive(this.getPort())) {
          const done = await this.grabOnce(true);
          if (done) this.stopPolling();
        } else {
          this.postCdpStatus(t('cdp.waitingPort'));
        }
      } finally {
        checking = false;
      }
    }, 2500);
  }
}
