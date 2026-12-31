# 项目踩坑复盘与经验教训

记录本插件开发过程中真实踩过的坑与根因，供后续开发与 AI 会话参考，避免重蹈覆辙。

## 1. 模板字符串吞反斜杠，导致整个 Webview `<script>` SyntaxError（最大坑）

- **现象**：加入链接校验正则后，面板出现「卡在检测中」「抓 Cookie 没反应」「选择目录没反应」「Tab 切不了」等看似不同的症状，但首屏 HTML（环境、Cookie 状态）显示完全正常。
- **根因**：内嵌 `<script>` 写在 `getHtml` 的反引号模板字符串里，正则 `/^\/video\/... \d+ .../` 中的反斜杠被外层模板字符串转义吃掉（`\/` 变 `/`、`\d` 变 `d`），最终 HTML 里正则未闭合产生 SyntaxError，浏览器拒绝执行整段 `<script>`。首屏 HTML 由后端渲染所以正常。
- **自查为何漏掉**：`node --check` 检查的是从 `extension.js` 源码抽出的**模板求值前**文本，反斜杠还没被吞；必须对 `getHtml()` 真实求值后的最终产物检查才能发现。
- **规避规则**：
  - 前端 JS 一律放在独立 `webview.js` 中通过 `<script src="...">`（`webview.asWebviewUri`）引入，不写进 HTML 模板字符串。
  - 后端给前端传初始数据用 `JSON.stringify` 序列化，注意 `<` 转义为 `\u003c` 防标签闭合。
  - 多行测试脚本用 `write` 工具写成 `.js` 文件再执行，不要在 bash `node -e "..."` 里嵌套正则（shell 会吞反斜杠）。

## 2. 排障先看故障范围，不被表面症状牵着走

- 一个面板若出现「首屏数据正常，但连排在最前面的 Tab 切换都点不动」，说明**前端脚本整体没执行**（SyntaxError 或 CSP nonce 拦截），应直接查脚本加载/CSP/控制台，而不是逐个怀疑后端按钮接口慢或弹窗被遮挡。
- `vm` mock DOM 跑通不等于真实浏览器能跑通（mock 输入可能与真实模板求值结果不同）。涉及前端交互的改动，用真实 Chrome（CDP）跑一遍点击冒烟测试，验证 Tab 切换、按钮禁用态等断言。

## 3. 安装新版 VSIX ≠ 运行中生效

- `code --install-extension` 只覆盖磁盘文件；正在运行的 VS Code Extension Host 不会重新 `require` 内存里已缓存的旧 `extension.js`。只关闭面板 Tab 再点开，走的仍是旧代码。
- 每次安装新版后，必须提示用户 **`Reload Window`（重载窗口）** 并重新打开面板。
- 可在面板显示版本号，方便通过截图快速确认用户当前运行的版本；定期清理 `%USERPROFILE%/.vscode/extensions/` 下堆积的旧版本目录。

## 4. 子进程与流式输出处理

- **`\r` 覆盖语义**：`lux` 用 `\r` 原地刷新进度条，不能简单 `.replace(/\r/g, '\n')`（会把每次刷新追加成新行并拼出乱码）。要模拟终端：按 `\r` 清空/覆盖当前行缓冲、按 `\n` 提交新行，并把 ASCII 进度条与正式日志分离，进度走可视化进度条。
- **错误白名单判定**：不要用排除部分错误码的方式判定成功（如只排 ENOENT 和数字 code 会漏掉 `UNKNOWN`/`ETIMEDOUT` 而误判成功）。正确做法是 `if (err) 失败`，只有退出码 0 且无 error 才算成功。
- **版本输出首行空行**：`lux --version` 输出以 `\n` 开头，`split('\n')[0]` 会取到空字符串；应先 `.split(/\r?\n/).map(s => s.trim()).filter(Boolean)` 取首个非空行。
- **环境探测不能只查 PATH**：Windows 安装 Go/Lux 后 VS Code 继承的 PATH 可能是旧的，lux 也常装在 `~/go/bin` 未进 PATH。除 `go` / `lux` 外补充常见绝对路径候选；多个候选探测用并行（`Promise.all`）提速。

## 5. CSS 与 DOM 细节

- **逻辑禁用 ≠ 视觉禁用**：自定义 `button { background: ... }` 会覆盖浏览器原生 `disabled` 灰色样式，导致 `disabled=true` 时按钮依然亮蓝。必须写 `button:disabled { opacity: ...; cursor: not-allowed; }`。
- **CSS 动画被高频 innerHTML 重置**：若每次收到状态推送都 `col.innerHTML = ...` 重建 spinner，CSS animation 会不断重置回起点导致图标「只转一点就跳回」。状态未变化时不要重绘 DOM（记录 `dataset.status` 比对跳过）。
- `<textarea>` 加 `resize: vertical; max-width: 100%` 防横向拉宽盖住右栏；绝对定位图标需显式 `top: 50%; transform: translateY(-50%)` 垂直居中；行内控件统一固定高度 + `align-items: center`。
- `<fieldset disabled>` 适合做多级联禁用，但要单独处理 `:disabled` 透明度样式。

## 6. B 站 Cookie 与受控 Chrome 经验

- `document.cookie` 读不到 `HttpOnly` 的 `SESSDATA`（登录态核心），需通过 CDP `Storage.getCookies` 或主文档请求头拿全量 Cookie。
- 插件内直连 CDP 比依赖 Chrome DevTools MCP 中转更直接；MCP 适合验证阶段。Webview iframe 内嵌 B 站会被 X-Frame-Options 拦截。
- 复用受控 Chrome 进程/已有 B 站标签（避免重复新开），固定持久化 `user-data-dir` profile，配合本地 `SecretStorage` Cookie 自动 `Storage.setCookies` 回灌恢复登录态，减少扫码触发风控。

## 7. Git 与敏感信息纪律

- 每次代码改动完成后立即 `git commit`（提交前跑 `node --check extension.js` 和 `node --check webview.js`），避免堆积几十个版本不提交。
- 不要把 Cookie、token 写进代码、测试快照或提交进 Git（`.gitignore` 已拦截 `*cookie*.txt` / `*cookie*.json`）；完整 Cookie 存 `SecretStorage`，临时测试文件用后清理。
- Git Bash 会把 `/PID` 转换成路径导致 `taskkill /PID` 报错；Windows 系统命令优先用 `powershell -NoProfile -Command` 执行。

---

## 8. 第二轮复盘（提交 `edaebb2` 之后）：功能迭代与声明式重构

### 8.1 互斥状态散落修改，必然出现「加了锁忘了解锁」
- **真实 Bug**：新增「下载中禁用删除按钮」用了独立的 `applyLockState()` 直接写 DOM，但 `downloadEnd` 分支只调了旧的 `refreshDownloadState()`（只刷新下载按钮），导致下载结束后「删除」按钮仍然禁用。同类隐患还有 15 秒兜底 `setTimeout` 直接写 `btn.disabled = false` 覆盖了「下载中锁定」状态。
- **根因**：同一批 UI 属性被多个函数在不同分支散落修改，每加一个条件都要人肉记住去 N 个出口同步改，漏一个就是状态不对称。
- **规避规则**：互斥/派生状态收敛为**单一 `render()` 从统一 `state` 计算**（如 `locked = isDownloading || isTaskBusy` 在一处映射到所有受影响控件）。事件、消息回调和定时器只改 `state` 再触发 `render`，绝不直接写 DOM。

### 8.2 终止后台下载进程的正确姿势
- **杀进程树而不是只杀主进程**：Windows 下 `lux` 会拉起 `ffmpeg` 等子进程，只调 `child.kill()` 可能留下孤儿进程继续写文件；应用 `execFile('taskkill', ['/PID', String(pid), '/T', '/F'])` 杀整棵树（Node 直接数组传参不经过 Git Bash，无 `/PID` 路径转换坑）。
- **覆盖前置阶段**：下载前若有 `lux -i` 格式探测阶段（超时可达几十秒），探测子进程也要纳入可取消范围（用局部 `activeChild` 引用跟踪当前阶段的子进程，并用 `cancelled` 标志阻止探测完成后继续进入下载）。
- **取消与失败分态**：状态至少分 `done / error / cancelled` 三态，用户主动取消不要计入失败统计；终止后保留已下载分片方便重试续传。

### 8.3 重构时的三个隐蔽陷阱（基线测试救了场）
- **「数据状态」与「渲染缓存状态」混用**：把 `rowState.taskStatus = s` 提前更新后，`renderStatusCol(s)` 里又判断 `if (rowState.taskStatus === taskStatus) return`，导致永远认为已渲染、永不更新 DOM。二者必须分开：Model 数据状态归 Model，「上次渲染成了什么样」的缓存变量只由渲染函数自己维护。
- **变量改名残留**：`statusState` 改 `rowState` 漏改一处（还有无用占位字段残留）。改完状态变量名后先 `grep` 旧名字确认零残留，再跑语法和测试。
- **统一 render 冲掉本地瞬态状态**：按钮点击后立即禁用的「防连点」状态，会被统一 `render()` 按 `taskStatus === 'running'` 重算回可用。把这类瞬态标志纳入状态计算（如 `cancelPending`），并靠基线测试里的断言（「点击终止后按钮必须为 disabled」）验证——这次正是基线测试兜住了这类回归。

### 8.4 Safe Refactor 行为基线方法论（正面经验，值得固化）
- **先写基线再动结构**：在未改代码上跑通覆盖全场景的测试（`tests/webview.behavior.test.js`，112 项断言）并用 `--out` 存 JSON 快照；重构后用**同一套断言**跑并做**逐字段深比较**（不仅比布尔，还比较文本和样式字符串值），做到 100% identical 再交付。
- **断言锚定公共契约，不锚定内部实现**：断言 `textContent`、`disabled`、`style`、发出的消息结构等对外可观测结果，不断言内部 DOM dataset 细节，这样测试能跨「面条命令式」和「声明式组件化」两套实现复用。
- **测试夹具适配与断言分离**：重构后 `getHtml` 资源引用方式变了（CSS/多 JS 外链），只改测试里「怎么把脚本/CSS 喂进测试页」的夹具适配代码，保持断言代码一行不改。
- **双层测试网**：抽离纯逻辑到无 DOM 的 `rules.js` 后，可直接 Node `require` 写毫秒级单测（`tests/rules.test.js`）；浏览器层只保留交互/渲染集成测试。

### 8.5 测试脚本自身的坑
- **断言表达式笔误**：写出 `x && !x`（恒假）或 `!disabled === false`（双重否定绕弯）造成假失败/误报。断言直接用 `assert.strictEqual(actual, expected)` 或独立预期值比较；测试失败先审查断言本身，同时用其他独立断言交叉验证真伪。
- **多轮浏览器测试端口/实例污染**：第一轮测试浏览器未关闭（代码里误只在第二轮才关），第二轮复用同端口时连到了旧浏览器实例，出现「目标 URL 肉眼看着一样，`includes` 却返回 false」的假象——实际旧实例标签页 URL 里是旧端口号。规则：每轮测试独立使用新端口 + 新 profile，结束必关 WS 并 `Browser.close` 等待退出，避免把环境串扰误判为代码不匹配。
- 打包正式插件时通过 `.vscodeignore` 排除 `tests/**`、`docs/**`、`AGENTS.md`，让仓库保留测试但发布包干净。

---

## 9. 第三轮复盘（区间 `bb85805..86694f5`：ESM 全量迁移、队列规则演化与视觉打磨）

> 本节对应「第三个回顾点」落盘前的区间起点提交 `bb85805`，方便下次复盘从本节点继续定位。

### 9.1 全量迁移 ESM 的关键边界（VS Code 后端 vs Webview 前端）
- **分运行环境判断**：VS Code Extension Host 支持 ESM 需 `engines.vscode >= 1.98` 并配合 `"type": "module"`；Webview 前端在 Chromium 跑 ESM，直接用 `<script type="module" src="...js">` 加载 `.js` 文件即可，不必改 `.mjs`（避开 MIME 不确定性）。CJS 依赖（如 `ws`）用 default `import` 互操作即可。
- **ESM 测试不能用 `file://` 加载外部模块**（浏览器 CORS 拦截相对 import）：测试应起一个本地 `http.createServer` 托管 HTML 与 `/assets/*.js`（`.js` 必须返回 `text/javascript` MIME），让真实 `<script type="module">` 和内部 `import` 链在浏览器里真实执行。
- **测试夹具直接调用生产模板函数**：不要再用「正则从源码抠 `getHtml` 函数体 + `new Function`」的脆弱 hack；把 `renderPanelHtml` 做成独立纯模块导出，测试直接 import 调用，只替换测试环境需要的 CSP/stub 部分。

### 9.2 HTML 独立模板与首屏数据传递的安全做法
- **占位符替换用 `split(token).join(value)`**：不用 `replace(str, value)`，避免数据里含 `$&`、`$'` 被当成特殊替换模式意外展开。
- **不在 HTML 标签属性里拼转义字符串**：模板只放纯静态结构与占位注释/标记；首屏环境、Cookie 摘要、目录、缩放档位统一放进一段 `window.__INIT_STATE__ = <JSON>`（JSON 中 `<` 转 `\u003c` 防闭合标签），由前端已有 `render()` 首帧一次性渲染。比往 HTML 标签里写 `.replace(/&/g, ...)` 干净且无闪烁（前提是脚本为外部独立文件无 SyntaxError）。

### 9.3 测试与工具链反复踩的三类坑（高价值纪律）
- **绝不写死调试端口（已重犯多次）**：写死 23456 / 24567 等调试端口时，之前失败残留的 headless Chrome 仍占着端口，后续脚本连到**残留旧进程里的旧页面**，出现「明明改了代码截图却还是旧样式」的假象。规则：调试端口永远随机选空闲端口；连接后校验目标页面 URL 符合本次预期；结束用 CDP `Browser.close` 关闭整个浏览器（只杀启动器父进程会留孤儿）。
- **禁止用 `node -e` 改代码或写含正则/反引号的测试片段**：bash 会吞 `\`、展开 `$()`（甚至把测试文件改成语法错误），`&& tail` 又会因测试非零退出而不打印日志。一律用 `edit`/`write` 工具改文件；跑测试命令用 `; tail` 保证必看日志。
- **警惕「通过 0，失败 0」的假绿**：测试脚本内模板字符串里的 `'\n'` 会被外层模板转成真实换行导致 SyntaxError，结果 0 条断言显示「失败 0」。检查测试统计时**确认通过总数等于预期总数且 > 0**；测试页脚本用 `try/catch` 捕获并把中间已产生的断言与 `__error` 返回，便于一眼定位失败步骤与区分「测试预期写错/时序不符合真实事件流」还是「生产 bug」。

### 9.4 下载队列与取消语义的正确模型
- **全局串行队列收敛到唯一入口**：所有任务（批量逐条 + 单条重试）都调同一个 `enqueueOne` 进同一条 Promise 链（`queueTail`），保证任何时刻最多 1 个 lux 子进程在跑（批量中点重试也不会并发）。每行维护独立任务对象 `{ id, cancelled, started, activeChild }` 存于 `activeTasks` Set，**不要用父子 token 级联取消**（会导致取消单行连带取消整批）。
- **区分 `queued` 与 `running` 状态**：入队时发 `queued`（前端显示时钟图标 +「排队中」文字，不转 loading 不显示 0%），轮到真正执行时才发 `running`；`runningIds` 必须在 Promise resolve 前清理，保证下一个串行任务启动时前一个已彻底退出。
- **放开「下载中清空队列」必须连同后台一起清**：只清前端 DOM 会让后台排队任务继续偷跑下载。做法：前端按钮只发 `requestClearQueue`，由后端检查 `isDownloadingNow()` 决定是否弹原生确认框；确认后 `cancelAll()`（标记所有排队任务 cancelled 跳过 + `taskkill` 杀运行进程树）并回 `queueCleared` 消息，**前端收到回执后才清空卡片**（取消确认时绝不误清）。`cancelAll` 后正在被杀的进程来不及写正常 END，测试完成统计时应断言「启动过的进程列表」，而不是断言完整区间数。

### 9.5 加载状态与防连点的生命周期闭环
- **异步操作必须 `try/finally` 发完成回执**：如「立即抓 Cookie」点击先清本地 Cookie 再进入 loading，若抓取失败直接 `return` 而不发完成消息，前端会永久卡在 loading。后端 `try/finally` 统一发 `fetchCookieDone` 关闭 loading；中间过程发来的普通状态推送（如 `summary`）走合并式 `setState` 不会误关 `cookieFetching` 标志。
- **防连点瞬态状态随生命周期退出重置**：行级 `cancelPending` 仅在状态离开 running/queued 时重置；自动化测试模拟中途状态切换时也必须遵循真实事件序列（如 `queued → cancel → cancelled → running`），否则测试自己会把防连点状态留在 true。

### 9.6 视觉防抖与滚动布局的可验证经验
- **抖动常常来自 1px 级高度变化或按钮状态闪烁**：点击「重新检测」抖动根因是长 loading 文案折行、按钮宽度微变、h3 内 spinner/文字切换引起 1px 高度差（实测 138→137px），以及把 `envOk` 置 false 让下载按钮闪禁用。对策：固定行高与标题 `h3` 高度、loading 文案短且不换行、按钮设 `min-width`、加载中不清空业务可用标志。**测试若没过先打印精确像素值，不要急着用容差掩盖**；最终用「点击前/加载中/完成后高度严格相等 + 按钮状态不变」做自动化断言。
- **去重/临时提示防顶动布局**：放在标题栏空白处用 `position: absolute`（相对标题文字容器右边缘偏移定位），不占文档流，显示/闪烁/消失均不改变下方输入框位置。
- **多行 Grid 行轨道被长列表拉高会撑开左卡间距**：左列多张卡放进独立纵向 flex 容器固定 `gap`，间距不受右列高度影响。若用 `display: contents` 的 `<fieldset disabled>` 做逻辑分组，不要依赖它在 flex/grid 里的盒子布局，具体控件 `disabled` 统一在 `render()` 里显式计算。
- **「队列内滚」与「窗口调小能滚」兼顾**：外层用 `min-height` 自适应不锁 `overflow: hidden`，队列列表同时设 `max-height`（限内滚）和 `min-height`（保底撑出外层滚动）；用 CDP `Emulation.setDeviceMetricsOverride` 分别测「正常高度内滚、小窗口外层可滚、放大字体小窗口可滚」三种场景。
- **图标字形要统一来源**：emoji `✅`、SVG 折线勾、字体字符 `✓` 视觉粗细弧度不同，要求风格一致时统一用同一个字符字形（如字符 `✓`）。看测试截图发现异常（如全部标红）先核对模拟输入数据本身是否合法，不要误判为产品 bug。

### 9.7 品牌更名与扩展 ID 变更的实际影响
- **改插件 `name` 等于换扩展身份**：`local.lux-bilibili` → `local.video-stash` 后，旧扩展若不卸载会与新扩展**并存激活**。配套处理：安装新扩展后卸载旧 ID；受控 Chrome 登录态位于 `globalStorage/<publisher.name>` 目录，可整体复制到新扩展目录保留免扫码；`SecretStorage` 按扩展 ID 隔离需重抓一次；检查用户 `settings.json` 是否有旧配置前缀残留。
- **VS Code 右键菜单排序**：`editor/context` 里 `group: "navigation@..."` 会固定排在顶部导航区；要放到底部扩展区末尾改用字母序靠后的自定义组名（如 `zzz...@1`）。菜单项右侧显示快捷键是因为有 `keybindings` 声明，去掉 `keybindings` 即不显示并释放系统快捷键。

### 9.8 设计稿方案选择：HTML/CSS 原型截图优于 AI 生图
- AI 生图服务故障（404）且画中文 UI 易出现乱码与错位。改用 **HTML/CSS 写高保真原型 + Chrome 渲染 PNG**：中文 100% 清晰、像素精准，且选定后 CSS 与布局可直接复用进插件实现（设计与落地同源）。截图用 CDP `Page.captureScreenshot` 取 base64 由 Node 同步写文件，比 CLI `--screenshot` flag 的异步延迟写盘可靠得多。
