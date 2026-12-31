# 项目踩坑与经验教训（按重要性从高到低排列）

> **复盘定位记录**：已复盘整合至代码提交 `1f3ea9c`（不含后续文档整理）。下次复盘用 `git log --oneline 1f3ea9c..HEAD` 查看新增区间，提炼后合并到对应主题并重排重要性，不按轮次分节。

---

## 1. 最严重隐患：内嵌 JS 被模板字符串转义破坏，导致整段前端脚本不执行

- **现象与根因**：业务 JS 和正则写进 HTML 模板反引号里，`\/` 变 `/`、`\d` 变 `d`，最终正则未闭合产生 SyntaxError，整段 `<script>` 不执行。特征是首屏 HTML（后端直填文字）正常，但连首行 Tab 切换、所有按钮全失灵或卡在初始占位文字。对未求值模板源码跑 `node --check` 查不出。
- **规避**：业务 JS 一律放独立外部文件用 `<script>`（ESM 用 `<script type="module">`）引入，绝不写进模板字符串；HTML 用纯静态模板文件 `src/panel.html`，后端只做固定占位符替换，用 `split(token).join(value)` 不用 `replace`（防 `$&` 被当特殊替换符展开）；首屏数据用 JSON 注入（`<` 转 `\u003c` 防闭合标签）由前端 `render()` 首帧统一填，不在 HTML 标签属性里手写转义拼接。
- **排障纪律**：出现「首屏正常但整页事件全失灵」，直接查 `<script>` 加载执行（SyntaxError / CSP nonce / module MIME），不要逐个怀疑后端接口慢或系统弹窗被遮挡。

## 2. 测试假绿、工具链转义与并行执行顺序（假阳性/假阴性）

- **警惕「通过 0，失败 0」假绿**：测试代码放在反引号模板里时，`'\n'` 会被外层模板转成真实换行导致测试脚本自身 SyntaxError，0 断言却显示「失败 0」。必须核对通过总数等于预期且 > 0；测试页脚本用 `try/catch` 包住并返回中间结果与错误堆栈，便于区分「测试脚本/时序写错」还是「生产 bug」。
- **禁用 `node -e` 改代码或拼正则**：bash 会吞反斜杠、展开 `$()` 或 `${}` 把文件改坏；命令连接用 `;` 而非只用 `&&`（防测试非零退出短路掉 `tail` 日志）。改文件一律用 `edit` / `write` 工具。
- **有依赖的工具调用绝不并行**：把「改文件」与「跑测试/截图」、「生成文件」与「read 图片」放同一批并行会导致读到旧文件或 File not found；必须前一步返回后再发起下一步，只有完全无依赖的操作才并行。
- **断言直白且先查数值**：避免 `x && !x`（恒假）或 `!disabled === false`（绕弯双否定）造成假失败；测试失败先审断言但用独立断言交叉验证。比较布局先打印精确数值，不要急着加容差掩盖问题（如 138px→137px 的 1px 抖动）。

## 3. 测试实例污染与截图：绝不写死调试端口

- **坑（多次重犯）**：写死调试端口时，之前失败残留的 headless Chrome 仍占用端口，脚本会连到**残留旧进程里的旧页面**，出现「改了代码截图还是旧样式」的假象。
- **规避**：调试端口永远随机选空闲端口（启动前探测未占用）；连接后校验目标 URL 属本次页面；结束用 CDP `Browser.close` 关闭整个浏览器（只杀启动器父进程会留孤儿 Chrome）。
- **截图方式**：不用 CLI `--screenshot`（退出码 0 但异步延迟写盘甚至不写，多轮覆盖）；改用 CDP `Page.captureScreenshot` 取 base64 由 Node 同步写文件。

## 4. VS Code 更新与更名机制：别被「以为生效实则旧代码」骗了

- **装新包 ≠ 运行生效**：`code --install-extension` 只换磁盘文件，正在运行的 Extension Host 不重新加载已加载模块；不重载时重开面板仍跑旧代码。安装后必须提醒 `Reload Window` 并重开面板（右上角显示版本号供截图核对）。
- **改 `package.json` 的 `name` 等于换扩展身份**：如 `local.lux-bilibili` → `local.video-stash`，不卸载旧扩展会并存激活。配套：装新版后卸载旧 ID；受控 Chrome 登录 profile 在 `globalStorage/<publisher.name>/`，复制到新目录可保留免扫码；`SecretStorage` 按扩展 ID 隔离需重抓 Cookie；检查 `settings.json` 是否有旧配置前缀残留。
- **ESM 与互操作**：后端 Extension Host 用 ESM 需 `engines.vscode >= 1.98` 且 `"type": "module"`；前端 Webview 用 `<script type="module" src="...js">` 加载 `.js` 即可（不必 `.mjs` 以免 MIME 问题）。ESM 测试外部模块不能用 `file://`（CORS 拦截），要用本地 HTTP 服务返回 `text/javascript` MIME。CJS 依赖（`ws`）在 ESM 用 default `import`。
- **改 ID / 变量名后先搜残留**：命令 ID、视图 ID、配置前缀在 `package.json` 与后端同步改全，并 grep 旧名确认零残留（变量改名漏一处即 ReferenceError）。

## 5. 敏感凭据（Cookie）与命名安全

- **HttpOnly 限制**：`document.cookie` 读不到 `HttpOnly` 的 `SESSDATA`（登录核心）；用 CDP `Storage.getCookies` 或主文档请求头拿全量 Cookie，用 `Storage.setCookies` + 刷新页面回灌浏览器。
- **凭据保密**：完整 Cookie 不贴对话、不硬编码、绝不提交 Git（`.gitignore` 已拦 `*cookie*.txt` / `*cookie*.json`）；只存 `SecretStorage`；UI 只显示是否连接/登录有效，不露昵称、DedeUserID 或完整 Cookie；临时 cookie 文件用完即清。
- **命名与商标**：品牌名避开 `Bilibili` 与 `Lux`（防误认官方或绑定上游品牌）；底层 `lux` 可执行文件调用、参数与 `bilibili.com` 域名属功能实现保留；内部存储键 `bilibili.cookie` 不随品牌改名（防读不到已存数据）。

## 6. 重构行为基线（Safe Refactor）

- 大改前先写测试在未改代码上跑通并存 JSON 基线快照，重构后跑同一套断言做逐字段深比较（文本、样式、布尔全比）。
- **断言锚定公共契约**（`textContent`、`disabled`、样式、`postMessage` 结构），不绑内部 dataset；测试加载器适配新资源路径时只改夹具不改断言。
- 纯逻辑抽成无 DOM 纯函数（如 `rules.js`）供 Node 直接 `import` 毫秒级单测；消息通信用路由表替代长 `if-else`/`switch`；禁 `innerHTML` 拼 HTML/SVG，用 `h()`/`s()` 节点工厂防 XSS。

## 7. 样式修改必须做像素级验证（防「改 A 误伤 B」未察觉）

- **痛点**：改 A 处样式时很容易通过选择器穿透、优先级或布局联动误改 B 处，逻辑测试全过但视觉已坏，最后靠用户截图才发现。真实案例：
  - **选择器穿透**：为防抖动给 `.kv-line span:last-child` 设 `min-width: 112px`，因空格是后代选择器且文本节点不计 `:last-child`，把内部小绿勾 `<span class="env-badge">` 也套上 `112px` 撑成了长绿条。
  - **同名规则覆盖**：新增 `.queue-title-wrap { display: inline-flex }` 没删文件下方的旧规则 `display: inline-block`，旧规则排在后面把它覆盖回去，以为改了实际没生效。
  - **内联样式压制**：只改 CSS 类没删元素上的内联 `style="flex:0 0 88px"`，外部规则优先级低于内联样式不生效。
- **可执行规则**：
  - **写关键元素像素断言防外溢**：样式改动后用真实浏览器断言关键组件的 `getBoundingClientRect()`——如图标宽度上限（`badge.width <= 20`）、相邻卡片间距恒定（`next.top - prev.bottom === 14`）、互不重叠、操作前后容器高度严格相等。几何断言能抓住逻辑测试完全感知不到的样式外溢。
  - **选择器收窄作用域**：只作用于外层容器时用直接子选择器 `>`（如 `.kv-line > span:last-child`），不用过宽后代选择器把尺寸约束（`min-width`/`width`/`padding`）传给内部图标子节点。
  - **改完自验再交付**：CSS 改动 grep 检查是否有同名重复规则或内联样式冲突并清理旧规则；用真实数据/极端数据（长队列、窄窗口、大字体）渲染截图亲自查看一遍再安装给用户。

## 8. 子进程、串行队列与取消/清空一致性

- **串行唯一入口**：所有任务（批量逐条 + 重试）进同一 Promise 链队列（`enqueueOne`），保证任意时刻最多 1 个下载子进程（防批量中点重试并发跑两个）；`runningIds` 在 Promise resolve 前清理，确保下一任务启动时前一个彻底退出。
- **五态区分**：`queued` / `running` / `done` / `error` / `cancelled`；入队未轮到是 `queued`（静态时钟 +「排队中」，不转 loading 不显示 0%），真正执行才 `running`。
- **取消语义独立**：不用父子 token 级联取消（会取消单行连带整批）；每任务独立 `cancelled` 标志。取消运行进程用 `taskkill /PID <pid> /T /F` 杀整棵树（含 `ffmpeg` 子进程防孤儿写文件）；前置探测阶段子进程也纳入可取消范围；取消计入 `cancelCount` 而非 `failCount`。
- **下载中清空须前后端一致**：前端只发请求，后端检查 `isDownloadingNow()` 决定是否弹原生确认框；确认后 `cancelAll()`（排队全跳过 + 运行杀树）并回 `queueCleared`，**前端收到回执才清卡片**（取消确认绝不误清，后台绝不偷跑）。行删除按钮按行独立（已完成行在他人下载时可删，仅自身 running/queued 禁删）。
- **测试统计被杀进程**：被 `kill` 的进程来不及输出正常结束标记，断言「实际启动过的任务集合」，别只数完整开始+结束配对区间。

## 9. 异步 loading 与锁定状态闭环

- **必须 `try/finally` 发完成回执**：如抓 Cookie 先清本地 Cookie 再进 loading，失败分支若直接 return 不发完成消息会让前端永久卡 loading。`try/finally` 保证发完成回执；中间消息合并 `setState` 不覆盖 loading 标志。
- **锁定收敛到单一 `render()`**：禁止在多个分支/定时器里散落写同一批按钮 `disabled`（曾导致下载结束未解锁、15s 定时器误解锁）。事件与定时器只改 state 由统一 `render` 算 `disabled`；非关键加载中不清空业务可用标志（防闪禁用）。
- **防连点状态随生命周期重置**：`cancelPending` 在离开 running/queued 时重置。测试模拟必须按真实事件序列（点取消后先收 `cancelled` 再回 `running`），否则测试自己把防连点锁死。
- **动画不被重绘重置**：spinner 在状态未变时不重建 DOM（只在状态切换时更新），否则每次进度推送都会让 CSS 动画跳回起点。

## 10. 子进程输出流与执行判定

- **`\r` 覆盖语义**：`lux` 用 `\r` 原地刷进度，替换成 `\n` 会刷出满屏残缺残片并拼接乱码。用终端状态机（遇 `\r` 覆盖行缓冲、遇 `\n` 提交新行），进度条与正式日志分离，进度走组件展示。
- **chunk 截断与 ANSI**：stdout/stderr chunk 会任意切分一行/一次刷新且带 ANSI 码，须先缓冲拼接、去 ANSI 码再解析。
- **白名单判定成败**：`if (err)` 即失败，退出码 0 无错误才算成功（只排 ENOENT 会漏 `UNKNOWN`/`ETIMEDOUT` 误判成功）。版本解析先过滤空行（`lux --version` 首行可能为空，不能 `split('\n')[0]`）。
- **多行输入规则**：统一 `\r\n` 为 `\n` 按行切并忽略空行；链接合法性先拒内部含 `\s`（防一行挤两链接被 URL 解析误判合法路径）。

## 11. UI 逻辑状态与视觉反馈同步

- **`disabled` ≠ 视觉禁用**：自定义按钮背景色会覆盖原生禁用灰，须写 `button:disabled` 置灰和 `cursor: not-allowed`。
- **图标字形统一来源**：emoji `✅`、直线 SVG 折线勾、字体字符 `✓` 风格不同；统一用同一字形（如圆角底块配字符 `✓`），异常用同风格 `✕`。
- **信息去重与只读交互**：同一信息不在卡片/标题栏/状态行重复展示。列表只读时由上方唯一入口添加，队列渲染只读文本（可选中复制、无 input 与清空按钮），非法入队即标红引导删除重加；添加即去重后删掉旧「队列内重复标红」逻辑与测试。

## 12. 布局稳定、防抖与滚动兼容

- **临时提示不占文档流**：优先内联放在标题文字后并用固定高度标题行（`height: 30px`）保证显示/闪烁/消失零高度变化、且不会跟右侧按钮重叠；若用 `position: absolute` 悬浮须确认窄屏/大字号下不与邻近按钮重叠。
- **消除 loading 抖动（含 1px）**：固定行高与卡片标题 `h3` 高度、loading 文案短且 `white-space: nowrap`、按钮设 `min-width`、加载中不清 `envOk` 闪禁用；用自动化断言验证「操作前/加载中/完成后高度严格相等」。
- **左卡间距不被长列表拉开**：左列多卡放独立纵向 flex 容器固定 `gap`，不放与长列表共享的 Grid 多行轨道里。`<fieldset disabled>` 跨元素分组时用 `display: contents` 无盒子并在 `render` 里显式设各控件 `disabled` 兜底。
- **内滚与外层滚兼容**：外层用 `min-height` 自适应不锁 `overflow: hidden`（防矮窗口截断左卡滚不动），队列列表同时设 `max-height`（正常内滚）与 `min-height`（矮窗口撑出外层滚动）。用 CDP `Emulation.setDeviceMetricsOverride` 测正常/小窗/放大字体三场景。
- **输入框防拉宽与提示防遮挡**：`<textarea>` 加 `resize: vertical; max-width: 100%`；长操作说明放输入框上方常显提示行（窄屏折行完整可见且常显不抖动），框内 placeholder 保持极短防折行被裁。批量多行输入框自适应高度（超出最大高度再开内部滚动），普通回车留换行，按钮或 Ctrl+Enter 添加。

## 13. 跨机器路径、缩放与 VS Code 细节

- **路径禁硬编码用户名**：按「用户配置 > `GOPATH` 全部分隔条目（`path.delimiter`）> `os.homedir()` 默认路径（如 `~/go/bin`）> `PATH`」候选并去重；`ProgramFiles` 用环境变量；优先用已验证缓存的可执行路径。`lux` 参数：`-c` Cookie、`-o` 输出目录、`-f` 流 id、`-i` 只探测不下载。
- **字体缩放与下限**：用 `zoom` 等比缩放（文字按钮协调不挤破卡片）并按 `min-height: (100/scale)vh` 补偿高度（不写死 `height` 锁滚动）；最小档锁默认 `1.0` 防字太小，默认档禁用小 `A`；大小按钮外框统一尺寸仅内部字号不同。
- **VS Code 菜单与图标**：`editor/context` 的 `navigation` 组固定排顶部，排到末尾扩展区用字母序靠后自定义组（如 `zzz...@1`）；去掉 `keybindings` 才不显示快捷键并释放系统键。Tab 图标用 `panel.iconPath` 配品牌彩色 SVG，活动栏用线条风 SVG。
- **查重带控制组**：查 npm（404 判未注册）和 Marketplace API 时顺手搜确定存在的词（如 `python`）验证接口有效，防参数错导致假阴性；Marketplace 唯一身份是 `publisher.name`。

## 14. Git 纪律与测试卫生

- 每次改代码后必须 git commit，提交前跑 `node --check` 与全部测试。只改文档不升版本；代码改动升 `version` 打包后清理旧 `.vsix` 只留最新。
- 测试截图异常先核对模拟输入本身是否合法（如 BV 号多拼一位触发标红属正常）。
- 清理残留测试 Chrome 只匹配测试专用 profile（如 `Temp\lux-`）绝不误杀用户受控 Chrome；PowerShell 匹配含反斜杠路径用 `.Contains(...)` 不用正则，避免转义报错。

## 15. YouTube / 外部 CLI 集成排障要点（详见 `docs/FAQ.md`）

- **命令行下载器不读 Windows 系统代理**：浏览器能打开 YouTube 不代表 yt-dlp 走了代理（系统代理 vs TUN 全局接管要分清）；直连极易触发 `Sign in to confirm you're not a bot` 风控。留空代理时插件自动读取系统代理端口传给 `--proxy`，且探测与下载都要传。
- **新版 yt-dlp 签名解签依赖外部运行时与脚本版本**：2026+ 默认只开 deno，纯 Node 环境要显式 `--js-runtimes node`；本机缓存 EJS 脚本版本低于 yt-dlp 要求时需 `--remote-components ejs:github` 拉取匹配版本；`-J` 探测也必须带 `-f bestvideo+bestaudio/best`（默认 `b` 对纯分离流视频直接报格式不可用）。
- **参数语义别跨工具照搬**：`lux -c` 是 Cookie，而 `yt-dlp -c` 是 `--continue`；yt-dlp 的 Cookie 需转 Netscape `cookies.txt` 临时文件用 `--cookies` 传入并用完即删。失败时把真实原因摘要回传前端卡片（`errorText`），别只给一句「下载失败」。
