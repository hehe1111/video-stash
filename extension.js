import * as vscode from 'vscode';
import { PanelController } from './src/extension/panel-controller.js';
import { renderLauncherHtml } from './src/extension/launcher-html.js';
import { getLang } from './src/shared/i18n.js';

/** VS Code 插件激活入口（薄入口，业务拆到 src/extension/ 各模块） */
export function activate(context) {
  const panelManager = new PanelController(context);
  let launcherView = null;
  let nonceSeq = 0;

  const refreshLauncher = () => {
    if (!launcherView) return;
    launcherView.webview.html = renderLauncherHtml({ lang: getLang(), nonce: String(Date.now()) + '-' + (++nonceSeq) });
  };

  panelManager.onLangChanged = () => refreshLauncher();

  context.subscriptions.push(
    vscode.commands.registerCommand('videoStash.open', () => panelManager.open()),
    vscode.window.registerWebviewViewProvider('videoStash.launcher', {
      resolveWebviewView(view) {
        launcherView = view;
        view.webview.options = { enableScripts: true };

        // 消息监听只注册一次（重刷 webview.html 不会重复绑定）
        view.webview.onDidReceiveMessage((msg) => {
          if (msg && msg.type === 'openLauncherPanel') {
            panelManager.open().then(() => {
              view.webview.postMessage({ type: 'launcherOpened' });
            });
          }
        });

        view.onDidDispose(() => {
          if (launcherView === view) launcherView = null;
        });

        let wasVisible = true;
        // 修复「点击图标有时不主动打开」：侧栏从隐藏切为可见（点击活动栏图标）时再次唤起/定位主面板
        view.onDidChangeVisibility(() => {
          if (view.visible && !wasVisible) {
            wasVisible = true;
            panelManager.open();
          } else if (!view.visible) {
            wasVisible = false;
          }
        });

        refreshLauncher();
        setTimeout(() => panelManager.open(), 200);
      }
    }),
    { dispose: () => panelManager.dispose() }
  );
}

export function deactivate() {}
