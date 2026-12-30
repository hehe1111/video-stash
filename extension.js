import * as vscode from 'vscode';
import { PanelController } from './src/extension/panel-controller.js';

/** VS Code 插件激活入口（薄入口，业务拆到 src/extension/ 各模块） */
export function activate(context) {
  const panelManager = new PanelController(context);

  context.subscriptions.push(
    vscode.commands.registerCommand('luxBilibili.open', () => panelManager.open()),
    vscode.window.registerWebviewViewProvider('luxBilibili.launcher', {
      resolveWebviewView(view) {
        view.webview.options = { enableScripts: true };
        view.webview.html = `<!DOCTYPE html><html><body style="font-family:var(--vscode-font-family);padding:10px">
          <p>Cookie 验证面板会自动在右侧/主编辑区打开。快捷键：Ctrl+Alt+L</p>
        </body></html>`;
        setTimeout(() => panelManager.open(), 200);
      }
    }),
    { dispose: () => panelManager.dispose() }
  );
}

export function deactivate() {}
