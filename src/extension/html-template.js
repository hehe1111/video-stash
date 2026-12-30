import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const TEMPLATE_PATH = fileURLToPath(new URL('../panel.html', import.meta.url));
let cachedTemplate = null;

function readTemplate() {
  if (!cachedTemplate) cachedTemplate = fs.readFileSync(TEMPLATE_PATH, 'utf8');
  return cachedTemplate;
}

/**
 * 用纯字符串占位替换渲染 panel.html（不经过 JS 模板字面量求值，避免正则/反斜杠转义坑）
 * 使用 split().join() 避免 replacement 字符串中 $& 等特殊模式被意外展开
 */
export function renderPanelHtml({ cspSource, cssUri, entryScriptUri, initData, nonce: customNonce }) {
  const nonce = customNonce || String(Date.now()) + String(Math.random()).slice(2);
  const initJson = JSON.stringify(initData).replace(/</g, '\\u003c');

  const initScript = `<script nonce="${nonce}">window.__INIT_STATE__ = ${initJson};</script>`;
  const moduleScript = `<script type="module" nonce="${nonce}" src="${entryScriptUri}"></script>`;

  let html = readTemplate();
  const replacements = [
    ['__CSP_SOURCE__', cspSource],
    ['__NONCE__', nonce],
    ['__CSS_URI__', cssUri],
    ['__INIT_SCRIPT__', initScript],
    ['__MODULE_SCRIPT__', moduleScript],
  ];
  for (const [token, value] of replacements) {
    html = html.split(token).join(value);
  }
  return html;
}
