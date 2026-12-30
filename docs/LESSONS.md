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
