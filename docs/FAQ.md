# VideoStash 排查 FAQ（YouTube / yt-dlp 与通用链路）

> 用途：记录实际发生过的下载失败根因、报错特征、对应代码位置与可复制验证命令。遇到用户报「下载失败」时，按本文第 4 节 SOP 顺序排查。
> 当前卡片在 `status === 'error'` 时会把 `itemStatus.errorText` 直接显示在红色文案处（`mapYtdlpErrorText` 生成友好提示，`title` 悬停可见全文）。

---

## 1. 典型案例复盘：YouTube Shorts 下载失败（0.18.0 → 修复于 0.18.1）

**案例链接**：`https://www.youtube.com/shorts/l8K3H081-pg`
**当时现象**：Cookie 卡片显示「Cookie 已连接 / 已登录 · 验证有效」，但点「开始下载」后卡片很快变红「下载失败」，无法下载。

当时其实**三个问题叠加**，只修一个都下不下来：

### 原因 A：Windows 系统代理开着，但 `yt-dlp` 根本没走代理（主因）
- **事实**：用户 Windows 系统代理已开启（`ProxyEnable = 1`，`ProxyServer = 127.0.0.1:7890`），但插件代理框当时留空，且代理框位于左侧「保存位置」卡片下半部（窗口较矮时首屏视野外，用户没填）。
- **机制**：
  - Windows「系统代理」只对遵守系统代理的程序（如 Chrome 浏览器）生效；**命令行子进程（`yt-dlp`）默认只读 `HTTP_PROXY` / `HTTPS_PROXY` 环境变量，不读 Windows 注册表系统代理**（只有显式传 `--proxy` 才走）。VS Code Extension Host 里 spawn 出来的进程通常也没有 `HTTP_PROXY`。
  - **TUN / 虚拟网卡模式**才是真全局接管（所有进程流量都被接管，留空也能通）；系统代理模式下直连 YouTube 会立刻被风控或连不上。
- **实测现象**：不带 `--proxy` 直连 → `ERROR: [youtube] l8K3H081-pg: Sign in to confirm you're not a bot.`；带 `--proxy http://127.0.0.1:7890` → 能连上 YouTube。
- **修复与规则**（`panel-controller.js` `getProxy()` + `ytdlp-adapter.js` `detectWindowsSystemProxy()`）：
  - 代理输入框留空时，通过 PowerShell 读取 `HKCU:/Software/Microsoft/Windows/CurrentVersion/Internet Settings` 的 `ProxyEnable` / `ProxyServer` 自动带出系统代理（如 `http://127.0.0.1:7890`）。
  - 用户填了具体端口/地址则优先用用户的值；纯数字端口（如 `7890`）由 `normalizeProxy` 自动补全为 `http://127.0.0.1:7890`。
  - `--proxy` 同时传给 **`-J` 探测**和**正式下载**（少传一个都会出现探测成功但下载失败或反之）。

### 原因 B：yt-dlp 2026+ 默认不启用 `node` 运行时 + 本机 EJS 解签脚本版本过旧
- **事实**：本机 yt-dlp 版本为 `2026.12.12`，本机装有 Node.js（`v25.9.0`）但**没有安装 `deno`**。
- **机制**：
  - 新版 yt-dlp 默认只启用 `deno` 作为 JS 运行时。没检测到 deno 时，`n` 参数签名挑战（`n challenge`）解不开，报 `n challenge solving failed` 警告，导致真实视频流 URL 缺失或回退到 `tv downgraded` / `tv samsung` 等客户端。
  - 回退客户端在 YouTube 侧更容易触发 `Sign in to confirm you're not a bot`，或返回 **「Only images are available for download」**（只剩 storyboard 缩略图流，不是视频）。
  - 即使启用了 `node`，本机 Python 包 / 缓存里的 EJS 脚本版本是 `0.4.0 / 0.8.0`，而当前 yt-dlp 要求 `0.9.0`，日志出现：
    `Challenge solver lib script version 0.4.0 is not supported ... supported version: 0.9.0`
- **修复参数（探测与下载都必须带）**：
  ```bash
  --js-runtimes node --remote-components ejs:github
  ```
  - `--js-runtimes node`：显式让 yt-dlp 用本机 PATH 中的 `node` 解 JS 挑战（日志可见 `[jsc:node] Solving JS challenges using node`）。注意在 VS Code 扩展宿主里 `process.execPath` 是 `Code.exe` 不是 `node`，**不能拿 `process.execPath` 去当 node 路径传**，直接传 `node` 让 yt-dlp 从 PATH 找即可。
  - `--remote-components ejs:github`：允许从 GitHub 拉取匹配版本的解签脚本（首次拉取 `0.9.0` 后 yt-dlp 会本地缓存）。国内若代理开启，`--proxy` 同样保证脚本能从 GitHub 拉下来。
- **代码位置**：`src/extension/adapters/ytdlp-adapter.js` 的 `YTDLP_EJS_ARGS`。

### 原因 C：`yt-dlp -J` 探测默认按单文件 `b` 选格式，纯分离流视频探测直接报错
- **机制**：不带 `-f` 时 yt-dlp 默认格式选择器是 `b`（best，要求音画合一的单文件）。很多 YouTube / Shorts 视频只有分离的视频流 + 音频流（如 `400+251`），导致 `-J` 探测本身就退出非 0：
  `ERROR: [youtube] xxx: Requested format is not available. Use --list-formats for a list of available formats`
- **修复**：`probeYtdlp` 的 `-J` 参数必须同时带 **`-f bestvideo+bestaudio/best`**。
- **ffmpeg 配合**：有 ffmpeg 时正式下载 `-f bestvideo+bestaudio/best`（分离流 + 合并）；无 ffmpeg 时回退 `-f best` 单文件，避免合并失败。

---

## 2. 容易混淆的 yt-dlp 与 Cookie 机制点

| 误区 | 正确机制与插件做法 |
|---|---|
| 以为 `yt-dlp -c "..."` 是传 Cookie（Lux 是 `-c`） | **yt-dlp 的 `-c` 是 `--continue`（断点续传）**！Cookie 必须用 `--cookies <file>` 指定 **Netscape 格式**的 cookie 文件。插件在 `prepareCookies` 里把 Cookie 字符串写成临时文件（`%TEMP%/video-stash-yt-cookies-*.txt`），任务结束 `finally` 清理。 |
| 以为网页 Cookie 验证通过 = 视频一定能下 | `verifyCookie` 抓 `https://www.youtube.com/` 看 `LOGGED_IN:true`（在线校验请求需走同一 HTTP 代理 `CONNECT` 隧道，否则直连网络失败时按本地 `SAPISID` 字段兜底）。而 yt-dlp 下载走的是 innertube player API + 视频 CDN 域名，触发的是**播放风控 / IP 风控**。所以「已登录·验证有效」仍可能因直连 IP 或节点被风控而失败。 |
| 以为留空 Cookie 就一定能下 YouTube | 不登录 Cookie 在部分 IP / 节点下更容易触发「Sign in to confirm you're not a bot」。所以插件 YouTube 模式沿用 Cookie 门禁（抓到或粘贴 Cookie 保存后才解锁队列输入），Cookie 存独立 key `youtube.cookie`（不与 B 站 `bilibili.cookie` 互相覆盖）。 |
| 暂停后换格式导致续传失败 | yt-dlp 用 `.part` 文件续传（`--continue` 默认开启），前提是 **`-o` 输出模板、`-f` 选择器、`-o` 目录一致**。插件固定 `-o '<dir>/%(title).120B [%(id)s].%(ext)s'` 与 `-f bestvideo+bestaudio/best`（`.120B` 限制标题字节长度防 Windows 路径超长）。 |
| 高清下载进度条「走两遍 0→100%」 | 正常现象：`bestvideo+bestaudio` 先下视频流（0→100%）再下音频流（0→100%），最后 ffmpeg 合并。卡片通过 `stageText` 显示「正在合并音视频」。 |

---

## 3. 报错文案对照速查表

| 日志 / 报错关键字 | 真实含义 | 优先处理动作 |
|---|---|---|
| `Sign in to confirm you're not a bot` | 直连 IP 或当前代理出口 IP 被 YouTube 风控（最常见于没走代理直连或节点不干净） | ① 确认代理框有值或自动带出了系统代理；② 确认节点能通 YouTube；③ 重抓一次 Cookie 后重试 |
| `Only images are available for download` / `Requested format is not available` | 没解出真实视频流（`n` 签名失败回退劣质客户端），或 `-J`/下载漏了 `-f bestvideo+bestaudio/best` | 检查 `--js-runtimes node --remote-components ejs:github` 是否带上；确认 `node -v` 可用 |
| `Challenge solver ... version ... is not supported` | 本地缓存 / Python 包内 EJS 脚本版本低于当前 yt-dlp 要求 | 加 `--remote-components ejs:github`（并保持代理可访问 GitHub）；或升级 `pip install -U yt-dlp yt-dlp-ejs` |
| `HTTP Error 403: Forbidden`（视频 CDN 下载中） | 临时签名流地址过期或代理中途变更 / 节点更换出口 IP | 直接点行内重试（会重新 `-J` 解析新 URL 并 `.part` 续传）；暂停换节点后再继续 |
| `Connection refused` / `timed out` / `ProxyError` | 代理端口写错、代理软件没启动、或该走代理却留空直连超时 | 用下面命令确认本地监听端口；核对代理框端口 |
| 进度正常但退出码非 0 且日志含 `ffmpeg` | 音视频合并失败（罕见，如磁盘空间满或 ffmpeg 路径异常） | 检查输出盘剩余空间与 `ffmpeg -version`；无 ffmpeg 时适配器会自动回退 `best` 单文件 |

---

## 4. 一页排障 SOP 与可复制诊断命令

### SOP（按 1→5 顺序，命中即停）
1. **确认运行的是新代码**：面板右上角版本号是否与最新安装版本一致；不一致先 `Reload Window` 并重开面板（VS Code 不重载会继续跑 Extension Host 内存里的旧代码）。
2. **看卡片红字 `errorText`**（0.18.1 起直接显示失败摘要），再按第 3 节对照表定位大类。
3. **查代理链路**：系统代理是否开启、本地代理端口是否在监听、`yt-dlp` 实际有没有拿到 `--proxy`。
4. **查 yt-dlp / Node / EJS 环境**：`yt-dlp --version`、`node --version`、手动跑一条带完整参数的 `-J` 探测看真实报错。
5. **换干净节点 / 重抓 Cookie**：YouTube 风控有时只针对单个代理出口 IP，换一个节点重试最快验证。

### 常用诊断命令（Windows PowerShell / Git Bash 注意项）
> ⚠️ Git Bash 下 `reg query HKCU\Software\...` 的反斜杠可能被 bash / MSYS 路径转换吞掉导致「语法无效」，读系统代理统一用下面的 PowerShell 写法；写临时 Node 脚本也别在 `node -e "..."` 双引号里堆反斜杠。

```bash
# 1. 查 Windows 系统代理开关与地址
powershell -NoProfile -Command "(Get-ItemProperty 'HKCU:/Software/Microsoft/Windows/CurrentVersion/Internet Settings').ProxyEnable; (Get-ItemProperty 'HKCU:/Software/Microsoft/Windows/CurrentVersion/Internet Settings').ProxyServer"

# 2. 查常见本地代理端口是否在监听（Clash 常见 7890）
netstat -ano -p tcp | grep LISTENING | grep -E ":(7890|7897|10809|10808|1080)\s"

# 3. 查 yt-dlp / Python / Node 版本与 node 位置
yt-dlp --version; python --version; node --version; where yt-dlp; where node

# 4. 不用 Cookie、走指定代理实测某条 YouTube 链接能否解析（最快区分「Cookie 问题」还是「代理/风控问题」）
yt-dlp --proxy http://127.0.0.1:7890 --no-playlist --simulate -f "bestvideo+bestaudio/best" "https://www.youtube.com/watch?v=VIDEO_ID"

# 5. 用插件同款完整参数做 -J 探测（把 cookies.txt 换成真实 Netscape 文件路径）
yt-dlp --proxy http://127.0.0.1:7890 --cookies "C:/path/to/cookies.txt" --no-playlist -f "bestvideo+bestaudio/best" --js-runtimes node --remote-components ejs:github -J "https://www.youtube.com/watch?v=VIDEO_ID"
```

### Windows 常见环境排障参考
- **非默认路径安装的 Python**：如果 Python 装在 `C:\applications\Python313` 或 `%LOCALAPPDATA%\Programs\Python\Python313` 这类目录，pip 包装在对应解释器的 `Lib\site-packages`，`yt-dlp.exe` 在同级 `Scripts` 目录；可用 `where yt-dlp` 和 `where python` 确认命令行实际命中哪一份，避免「pip 装到了 A 环境、命令行跑的是 B 环境」。
- **随 Python 包安装的 EJS 版本滞后**：若本机通过 pip 装过 `yt-dlp-ejs` 且版本低于当前 yt-dlp 要求，执行 `python -m pip install -U "yt-dlp[default]"` 可让两者对齐到官方锁定版本（插件「升级 yt-dlp」按钮即采用此方式）。
- **本地代理常见端口**：Clash 常见 `7890`，v2rayN 常见 `10809`；不确定时先用本节前文的 `netstat` 命令确认本机实际监听端口。

---

## 5. 开发与测试侧相关排障约束（本次改造踩坑记录）

- **适配器 / 串行内核绝不能静态 `import` `env-check.js`**：`env-check.js` 顶部 `import * as vscode from 'vscode'`，纯 Node 跑 `tests/serial-queue.test.js` 时会直接抛 `ERR_MODULE_NOT_FOUND: Cannot find package 'vscode'`。环境可执行文件路径、ffmpeg 检测结果一律由 `panel-controller.js` 通过 `deps.getBinSpec` / `deps.getEnvInfo` 注入适配器。
- **平台切换必须前后端双重 busy 保护**：前端禁用 Tab 只是第一道；后端 `switchPlatform` 还要查 `luxRunner.isBusy()`（点「全部暂停」后 `taskkill` 进程退出有毫秒级延迟，若后端仍忙会回 `platformSwitchRejected`）。两边队列快照存 `workspaceState.queueSnapshots` 按平台 key 隔离，持久化消息必须带 `platform`，避免切平台瞬间旧节流定时器把空 DOM 快照写进新平台。
- **临时 Cookie 文件必须清理**：手动在终端测试生成 `%TEMP%/video-stash-yt-cookies-*.txt` 后记得删除（里面含真实登录态 Cookie）；提交代码前确认无 `*cookie*.txt` 入库。
