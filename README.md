# VideoStash 视频下载

**中文** | [English](README.en.md)

在 VS Code 内通过 CDP 自动抓取登录 Cookie，调用本机下载引擎（**B 站用 Go + Lux**，**YouTube 用 Python + yt-dlp**）严格串行保存视频的插件。全插件原生 ESM（ES Modules），无前端构建步骤。

采用**平台适配器模式**：平台无关的全局串行队列内核 `DownloadRunner` 共用一套调度，B 站与 YouTube 的差异封装在各自的 Adapter 中。

## 主要功能

- **双平台切换（顶部 `B 站` / `YouTube` Tab）**
  - 有下载中、排队中或正在抓 Cookie 的任务时切换 Tab 自动禁用；全部下载完成或点「全部暂停」后可自由切换。
  - 两边队列、队列快照、Cookie（分别存于 SecretStorage 的 `bilibili.cookie` 与 `youtube.cookie`）、验证状态、保存目录、代理设置**各自独立持久化**，来回切换不会清空对方队列。
- **Cookie 获取与验证**：内置 CDP 直连受控 Chrome（默认端口 9222，固定 profile 保留登录态），支持自动抓取、`SESSDATA` / `SAPISID` 登录标志识别、Cookie 回灌浏览器恢复登录态、5 分钟轮询监听；同时支持手动粘贴（防抖自动保存验证）和导入 Cookie 文本文件。Cookie 只存 VS Code `SecretStorage`，界面只展示连接/验证状态，不展示完整凭据。
- **全局严格串行队列**：批量下载、单条重试、暂停后继续全部进入同一条队列链，**同一时刻最多只有 1 个下载子进程**；「排队中」与「下载中」分开显示。
- **队列与卡片操作**：
  - 链接只读（只能从上方输入框添加；支持换行批量粘贴、自动去重并在标题后闪烁提示 5 下）。
  - 每张卡片右侧只有 **`暂停/继续`** 和 **`删除`**：暂停杀进程树保留断点临时文件且不卡后续排队任务；点「删除」时若该行在下载/排队中，会先通知后台终止再移除卡片。
  - 标题栏提供 **`全部暂停`**（一键暂停所有活跃任务）和 **`清空队列`**（有下载任务时弹二次确认后连后台一起终止清空）。
  - 点击 **`开始下载`** 自动跳过状态已为 `已完成`（绿勾）的条目，不会重复入队闪 loading；未完成任务统一先排队依次执行。
- **断点续传**：基于 Lux 的 `.download` 临时文件与 yt-dlp 的 `.part`（`--continue`），暂停/失败后重试/重开 VS Code 续传都会复用相同参数与输出目录。
- **队列快照与跨重启恢复**：
  - 只关闭「VideoStash」标签页再打开：后台仍在跑的下载保持实时运行状态，不失联。
  - 重启 VS Code 后：插件停用时自动暂停子进程保留进度，未完成任务恢复为「已暂停」，点击「开始下载」即可一键断点续传。
- **运行环境一键安装 / 升级全局组件**：在「运行环境」卡片底部可直接安装或升级本机全局工具（按钮按是否已安装动态显示「安装」或「升级」），全部更新到全局生效位置，完成后自动刷新检测，**无需 Reload Window**。
- **中英双语界面**：默认中文，右上角 **`中 / EN`** 一键切换中文或英文（面板文案、卡片状态、确认弹窗、VS Code 提示消息同步切换），选择自动持久化记忆，切换不会清空队列。
- **字号调节**：右上角 `A` 小/大按钮支持等比缩放，最小档锁定默认字号（1.0）防看不清。

## 前置环境依赖

可在「运行环境」卡片点击按钮自动安装/升级，也可手动安装（路径可在设置中指定）：

| 平台 | 必需组件 | 说明 |
|---|---|---|
| **B 站** | Go、Lux | 通过 `go install github.com/iawia002/lux@master` 构建；`go install` 源码构建的二进制 `--version` 恒为 `v0.0.0`，插件会改读 `go version -m` 的真实模块版本展示。 |
| **YouTube** | Python、yt-dlp | 升级 yt-dlp 统一使用官方 `yt-dlp[default]` 依赖组（自动精确对齐配套的 `yt-dlp-ejs` 版本，避免 EJS 脚本过旧导致解签失败）。 |
| **YouTube** | Node.js、FFmpeg | Node.js 用于 yt-dlp 的 JS 挑战解算（`--js-runtimes node`）；FFmpeg 用于合并 `bestvideo+bestaudio` 最高清分离流（未安装时自动回退单文件 `best` 格式）。 |

### 关于 YouTube 代理

Windows「系统代理」只对浏览器等遵守系统代理的程序生效，命令行的 `yt-dlp` 默认**不会自动读取 Windows 系统代理**（只有 TUN/虚拟网卡真全局接管才会直接覆盖它）。

- 插件在 YouTube 模式下，若代理输入框**留空**会自动读取并带出 Windows 系统代理（如 `http://127.0.0.1:7890`）。
- 也可在左侧「保存位置」卡片下方的**代理输入框**手动填端口号（如 `7890`，自动补全为 `http://127.0.0.1:7890`）或完整代理地址；填好后 `--proxy` 会同时传给探测、下载与在线 Cookie 校验。
- 若开启的是 TUN 模式且想直连，可清空代理输入框（清空状态下若系统代理仍开启会优先带出系统代理以保证可用）。

## 安装到本机 VS Code

要求 VS Code `^1.98.0`（支持 ESM 扩展）。在仓库根目录执行：

```bash
# 如尚未安装依赖（仅 ws 用于 CDP WebSocket 通信）
npm install

# 打包 vsix（自动使用 package.json 当前 version 命名）
npx --yes @vscode/vsce package --allow-missing-repository

# 安装生成的包（将 <version> 替换为 package.json 中的版本号）
code --install-extension "video-stash-<version>.vsix"
```

**安装后必做**：在 VS Code 中按 `Ctrl+Shift+P` 执行 **`Developer: Reload Window`**，然后关掉旧的 VideoStash 标签页重新打开（右上角显示 `v<版本号>` 即为新版；不重载会继续跑 Extension Host 内存中的旧代码）。项目目录下只保留最新一个 `.vsix` 包。

## 使用流程

### 入口
三种方式任选：
1. 左侧活动栏点击 **VideoStash** 图标；
2. 命令面板执行 **`VideoStash: 打开下载页`**；
3. 在编辑器内**右键菜单**末尾选择 `VideoStash: 打开下载页`（未绑定快捷键）。

### B 站下载
1. 在「Cookie 连接」卡片点「打开 / 复用受控 Chrome」，在打开的浏览器里扫码/登录 B 站，插件自动抓取并验证含 `SESSDATA` 的 Cookie（也可手动粘贴或导入文件）。
2. 选择保存目录，在链接框粘贴 BV / `b23.tv` 链接（每行一个，可批量粘贴）→ 点 **`+ 添加链接`**（或 `Ctrl+Enter`）→ 点 **`开始下载`**。

### YouTube 下载
1. 右上角平台 Tab 切到 **`YouTube`**（若提示锁定，先等任务完成或点「全部暂停」）。
2. 确认代理设置（代理框通常已自动带出系统代理端口）；点「打开 / 复用受控 Chrome」打开 `youtube.com`，登录 Google/YouTube 账号后插件自动抓取含 `SAPISID` 的 Cookie 并保存。
3. 选择保存目录，粘贴 YouTube 链接（支持 `youtube.com/watch?v=`、`youtu.be/...`、`/shorts/...`）→ 添加 → **`开始下载`**。
4. 下载时提示「Sign in to confirm you're not a bot」等多为代理未走通或节点 IP 风控，参考 `docs/FAQ.md` 排查。

## 配置项（VS Code Settings）

| 配置键 | 默认值 | 说明 |
|---|---|---|
| `videoStash.chromePath` | `""` | Chrome/Edge 可执行文件路径（留空自动探测） |
| `videoStash.cdpPort` | `9222` | 受控 Chrome 的 CDP 远程调试端口 |
| `videoStash.luxPath` | `""` | Lux 可执行文件路径（留空按配置、GOPATH、`~/go/bin`、PATH 探测） |
| `videoStash.pythonPath` | `""` | Python 可执行文件路径（留空探测 PATH、`py` 启动器及常见安装目录） |
| `videoStash.ytDlpPath` | `""` | yt-dlp 可执行文件路径（留空探测 PATH，其次回退 `python -m yt_dlp`） |
| `videoStash.ffmpegPath` | `""` | FFmpeg 可执行文件路径（留空探测插件托管目录与系统 PATH） |

## 架构与目录结构

- `extension.js`：薄入口，导出 `activate` / `deactivate` 并装配 `PanelController`。
- `src/extension/`
  - `download-runner.js`：平台无关的全局严格串行调度内核（`queueTail` 单链保证并发度恒为 1，支持取消/暂停/全部暂停/进程树终止）。
  - `adapters/lux-adapter.js` / `adapters/ytdlp-adapter.js`：平台适配器（环境判定、链接与参数规则、探测选最高清、命令构造、进度与错误解析、Cookie 存储与验证）。`lux-runner.js` 保留兼容包装。
  - `updater.js`：全局组件安装/升级流程（Lux `go install`、yt-dlp `pip install -U yt-dlp[default]`、FFmpeg 统一下载 ZIP 原地覆盖、Go/Python 统一 `winget install`）；纯 Node 实现，不依赖 `vscode` 模块可直接单测。
  - `cdp-login.js` / `cookie-store.js` / `env-check.js` / `panel-controller.js` / `html-template.js`：CDP 登录流程、SecretStorage 封装、环境检测、消息路由与 HTML 模板渲染。
- `cdp.js`：CDP 客户端工具（依赖 `ws`）。
- 前端：`src/panel.html`（纯静态骨架 + 占位符）、`webview.css`、`webview.js`（入口单一状态 + 同步 `render` + 消息路由表）、`src/webview/`（`dom.js` 声明式 `h()`/`s()`、`rules.js` 无 DOM 纯函数、`components.js` 幂等组件）。

## 测试与开发文档

提交代码前必须通过以下检查（详细项目约定见 `AGENTS.md`）：

```bash
# 1. 语法检查（所有后端/前端 .js 文件）
node --check extension.js
# 2. 纯函数规则单测
node tests/rules.test.js
# 3. 全局串行队列与暂停/取消真实子进程测试（含 yt-dlp 模拟）
node tests/serial-queue.test.js
# 4. 安装升级模块纯 Node 单测
node tests/updater.test.js
# 5. 本地 HTTP + 真实 Chrome 的 Webview 行为回归测试
node tests/webview.behavior.test.js
```

- **下载失败排查 FAQ**：见 [`docs/FAQ.md`](docs/FAQ.md)（含 YouTube 人机验证风控、代理、EJS 解签报错对照与一页排障 SOP）。
- **历史踩坑复盘**：见 [`docs/LESSONS.md`](docs/LESSONS.md)。
- **开发与提交规范**：见 [`AGENTS.md`](AGENTS.md)。

## 隐私与安全

- Cookie 只写入 VS Code `SecretStorage`；YouTube 传给 yt-dlp 时临时生成的 Netscape `cookies.txt` 在任务结束后自动删除。
- `.gitignore` 已拦截 `*cookie*.txt`、`*cookie*.json`、`*.log` 与 `*.vsix` 等敏感或产物文件，请勿强行提交 Cookie。
