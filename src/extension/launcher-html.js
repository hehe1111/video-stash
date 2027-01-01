import { setLang, getLang, t } from '../shared/i18n.js';

/** 生成左侧活动栏启动页（纯函数，中英双语跟随 getLang / 显式 lang） */
export function renderLauncherHtml({ lang, nonce }) {
  const prev = getLang();
  setLang(lang);
  const subtitle = t('launcher.subtitle');
  const desc = t('launcher.desc');
  const openBtn = t('launcher.openBtn');
  const hint = t('launcher.hint');
  const openedMsg = t('launcher.openedMsg');
  setLang(prev);

  const n = String(nonce || 'launcher');
  return `<!DOCTYPE html>
<html lang="${lang === 'en' ? 'en' : 'zh-CN'}">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${n}';">
  <style>
    body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); padding: 16px 14px; font-size: 13px; line-height: 1.6; }
    .brand { display: flex; align-items: center; gap: 9px; margin-bottom: 12px; }
    .brand-logo { width: 28px; height: 28px; border-radius: 7px; background: linear-gradient(135deg, #0ea5e9, #3b82f6 60%, #6366f1); display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
    .brand-title { font-size: 15px; font-weight: 700; }
    .brand-sub { font-size: 12px; color: var(--vscode-descriptionForeground); margin-bottom: 10px; }
    .desc { color: var(--vscode-foreground); opacity: 0.88; margin: 0 0 16px; }
    .open-btn { width: 100%; padding: 8px 12px; border-radius: 6px; border: 1px solid var(--vscode-button-border, transparent); background: var(--vscode-button-background); color: var(--vscode-button-foreground); font-size: 13px; font-weight: 600; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 6px; }
    .open-btn:hover { background: var(--vscode-button-hoverBackground); }
    .status { margin-top: 10px; min-height: 18px; font-size: 12px; color: #34d399; }
    .hint { margin-top: 12px; font-size: 11.5px; color: var(--vscode-descriptionForeground); border-top: 1px dashed var(--vscode-panel-border, rgba(255,255,255,0.08)); padding-top: 10px; }
  </style>
</head>
<body>
  <div class="brand">
    <div class="brand-logo">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v14M5 11l7 7 7-7"/></svg>
    </div>
    <div class="brand-title">VideoStash</div>
  </div>
  <div class="brand-sub">${subtitle}</div>
  <p class="desc">${desc}</p>
  <button type="button" id="openPanelBtn" class="open-btn">${openBtn}</button>
  <div class="status" id="statusText"></div>
  <div class="hint">${hint}</div>
  <script nonce="${n}">
    const vscode = acquireVsCodeApi();
    const statusEl = document.getElementById('statusText');
    const openedMsg = ${JSON.stringify(openedMsg)};
    document.getElementById('openPanelBtn').addEventListener('click', () => {
      statusEl.textContent = '';
      vscode.postMessage({ type: 'openLauncherPanel' });
    });
    window.addEventListener('message', (e) => {
      if (e.data && e.data.type === 'launcherOpened') statusEl.textContent = openedMsg;
    });
  </script>
</body>
</html>`;
}
