# 项目约定

## 技术结构
- 纯 JavaScript VS Code 插件，无编译步骤、无前端框架。
- 后端：`extension.js`（主逻辑 + Webview HTML 骨架）与 `cdp.js`（CDP 客户端）。
- 前端样式：独立在 `webview.css`（通过 `<link>` 引入，不要写进模板字符串）。
- 前端脚本采用声明式结构，普通 `<script>` 按序加载并挂在 `window.LuxApp` 下：
  - `src/webview/dom.js`：声明式 `h()` / `s()` 节点与 SVG 图标工厂（禁止再用 `innerHTML` 拼接 HTML/SVG 字符串）。
  - `src/webview/rules.js`：纯函数规则与视图派生（无 DOM，可在 Node 直接 require 单测）。
  - `src/webview/components.js`：声明式 UI 组件（接收 viewModel 幂等 `render`，状态不进 DOM dataset）。
  - `webview.js`：主入口，集中 `state` + 同步 `setState` + 统一 `render()` + 声明式消息路由表（只改 state，不散落操作 DOM）。
  - 注意：不要把正则或业务脚本放进 `getHtml` 模板字符串里（外层模板会吞反斜杠导致 SyntaxError）。

## 修改与提交纪律
- **每次修改代码后，都必须执行 git commit 提交改动**（不要只改文件或只打包安装不提交）。
- 提交前必须通过语法检查与测试：
  - `node --check extension.js` 及所有前端 `.js` 文件
  - `node tests/rules.test.js`（纯函数单元测试）
  - `node tests/webview.behavior.test.js`（真实 Chrome 行为回归测试）
- 需要安装到本机 VS Code 验证时，升级 `package.json` 的 `version` 后执行：
  `npx --yes @vscode/vsce package --allow-missing-repository` 和 `code --install-extension <生成的.vsix>`，并提醒用户 `Reload Window` 后才生效。
- 不要把 Cookie、token 或本地 cookie 文本文件提交进仓库（`.gitignore` 已拦截常见模式）。
- 历史踩坑与排障经验详见 `docs/LESSONS.md`，改代码前建议先参考。
