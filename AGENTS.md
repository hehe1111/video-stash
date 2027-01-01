# 项目约定

## 技术栈与模块规范
- **全 ESM（ES Modules）**：`package.json` 含 `"type": "module"`，`engines.vscode` 为 `^1.98.0`（VS Code 自 1.98 起支持 ESM 扩展）。所有 `.js`（后端、前端、测试）均使用 `import` / `export`，**禁止再使用 `require` 或 `module.exports`**。
- Node 内置模块导入建议写 `'node:fs'`、`'node:path'` 等；引入 VS Code API 统一写 `import * as vscode from 'vscode'`。

## 代码结构
- **插件入口**：根目录 `extension.js`（薄入口，导出 `activate` / `deactivate` 并装配 `PanelController`；同时注册左侧活动栏 `videoStash.launcher` 启动视图——`src/extension/launcher-html.js` 生成中英双语 HTML，含显式「打开 / 定位下载面板」按钮，且通过 `onDidChangeVisibility` 在侧栏从隐藏变可见时再次唤起主面板，避免首次 resolve 后点图标不打开）。
- **后端模块**（`src/extension/`）：
  - `env-check.js`：本机 Go / Lux（B 站）与 Python / yt-dlp / ffmpeg（YouTube）环境检测（同步与异步共用候选配置）。
  - `cookie-store.js`：SecretStorage 读写封装（`createCookieStore` 支持按平台 key 隔离，B 站 `bilibili.cookie`、YouTube `youtube.cookie`）、B 站 Cookie 摘要与 `nav` 验证。
  - `cdp-login.js`：受控 Chrome 启动/复用、CDP 按站点域名抓取 Cookie、自动监听轮询与 Cookie 回灌（`getSite` 注入当前平台配置）。
  - `updater.js`：全局组件安装与升级（Lux `go install @master` 写 GOPATH/bin、yt-dlp `pip install -U yt-dlp[default]` 对齐 EJS、FFmpeg 统一「下载 ZIP→解压→原地覆盖真实安装目录 / 未装则装托管目录并加 User PATH」；Go 与 Python 运行时统一走 `winget install -e --id` 一条命令兼顾安装/升级不按原安装方式分支，完成后重读注册表刷新当前进程 PATH；含备份回滚与 `go version -m` 真实模块版本读取）；纯 Node 无 `vscode` 依赖，可在 Node 直接单测。
  - `download-runner.js`：平台无关的全局严格串行队列内核（`DownloadRunner` + `killProcessTree`；所有平台下载/重试进同一 `queueTail`，同一时刻最多 1 个下载子进程；支持取消、暂停/继续、暂停全部）。
  - `adapters/lux-adapter.js` / `adapters/ytdlp-adapter.js`：平台适配器（环境判定、格式探测与选最高清、命令参数构造、进度解析、Cookie 处理、Cookie 验证；YouTube 走 Netscape `cookies.txt` 临时文件并支持 `--proxy`）。`lux-runner.js` 保留 `LuxRunner` 兼容包装。
  - `html-template.js`：读取 `src/panel.html` 并用 `split().join()` 替换纯占位符（禁止用含 `$` 未防护的字符串 replace 直接拼用户数据）。
  - `panel-controller.js`：面板生命周期与前后端消息路由（`messageHandlers` 映射表，不用大 switch）。
- **页面模板与样式**：`src/panel.html`（纯静态 HTML 骨架 + `__CSP_SOURCE__` / `__NONCE__` / `__CSS_URI__` / `__INIT_SCRIPT__` / `__MODULE_SCRIPT__` 占位符，静态文案用 `data-i18n` / `data-i18n-placeholder` / `data-i18n-title` 标记，禁止在 HTML 标签里拼 JS 表达式）、`webview.css`。
- **国际化（中英双语，默认中文）**：字典集中在纯 ESM 共享模块 `src/shared/i18n.js`（前后端共用但分属不同进程实例，切换语言须前后端分别 `setLang`）。前端按钮文案统一走 `t(key, vars)` 并在 `render()` 中重算（切语言不清 DOM、不丢队列快照）；后端持久化在 `workspaceState.uiLanguage`（`zh` 或 `en`）。新增 `t('...')` 键必须中英同时补齐（`rules.test.js` 会扫描校验）。原生清单文案走 `package.nls.json`（中文默认）与 `package.nls.en.json`。
- **CDP 工具**：`cdp.js`（ESM，依赖 `ws`）。
- **前端模块**（原生 ESM，`<script type="module">` 加载入口 `webview.js`，内部 `import` 依赖）：
  - `src/webview/dom.js`：声明式 `h()` / `s()` 与 SVG 图标工厂（禁止 `innerHTML` 拼 HTML 字符串）。
  - `src/webview/rules.js`：纯函数规则与视图派生（无 DOM，Node 可直接 `import` 单测）。
  - `src/webview/components.js`：声明式组件（接收 viewModel 幂等 `render`）。
  - `webview.js`：入口，单一 `state` + 同步 `setState` + 统一 `render()` + 消息路由表（从 `window.__INIT_STATE__` 初始化首帧状态）。

## 修改与提交纪律
- **每次修改代码后，都必须执行 git commit 提交改动**（不要只改文件或只打包安装不提交）。
- 提交前必须通过：
  - `node --check` 检查所有后端/前端 `.js` 文件
  - `node tests/rules.test.js`（ESM 纯函数单测）
  - `node tests/serial-queue.test.js`（全局串行队列并发度与排队取消验证）
  - `node tests/updater.test.js`（Lux/yt-dlp/FFmpeg 全局升级参数与覆盖回滚单测）
  - `node tests/webview.behavior.test.js`（本地 HTTP 加载原生 ESM 模块 + 真实 Chrome 行为回归测试；测试自带空闲端口选择与浏览器清理）
- 安装本机验证：升 `package.json` 的 `version` → `npx --yes @vscode/vsce package --allow-missing-repository` → `code --install-extension <vsix>` → 提醒用户 **`Reload Window`**（VS Code 不重载会继续跑内存里的旧扩展代码）。
- 保持项目目录下只保留最新版本的 `.vsix` 包（旧版清理掉）。
- 不要把 Cookie、token 提交进仓库（`.gitignore` 已拦截常见模式）。
- 历史踩坑复盘见 `docs/LESSONS.md`；下载失败与 YouTube / yt-dlp / 代理排查 FAQ 见 `docs/FAQ.md`（遇到用户报下载失败先看 FAQ 第 4 节排障 SOP）。
