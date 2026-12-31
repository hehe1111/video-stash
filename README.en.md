# VideoStash Video Downloader

[中文](README.md) | **English**

A VS Code extension that grabs login cookies automatically via CDP and downloads videos **strictly one at a time** using local download engines (**Go + Lux for Bilibili**, **Python + yt-dlp for YouTube**). Written in pure native ES Modules (ESM) with no frontend build step. The UI supports both Chinese and English (default Chinese)—switch with the **`中 / EN`** toggle in the top-right corner. Chinese button names in parentheses below refer to the Chinese UI labels.

The project uses a **platform adapter pattern**: a platform-agnostic serial download core (`DownloadRunner`) handles scheduling, while Bilibili and YouTube specifics are encapsulated in their respective adapters.

## Key Features

- **Dual-Platform Switching (top `B 站` / `YouTube` tabs)**
  - Switching is automatically disabled while tasks are downloading, queued, or fetching cookies. Switch freely once everything is finished or after clicking **Pause All** (`全部暂停`).
  - Queues, queue snapshots, cookies (stored separately in VS Code `SecretStorage` under `bilibili.cookie` and `youtube.cookie`), verification status, output directories, and proxy settings are **persisted independently per platform**. Switching back and forth never clears the other platform's queue.
- **Cookie Grab & Verification**: Built-in direct CDP connection to a controlled Chrome instance (default port `9222`, dedicated profile that remembers login state). Supports automatic cookie grabbing, login marker detection (`SESSDATA` / `SAPISID`), re-injecting cookies into the browser to restore sessions, and a 5-minute polling listener. Also supports manual paste (debounced auto-save & verify) and importing a cookie text file. Cookies are stored only in VS Code `SecretStorage`, and the UI only shows connection/verification status—never full credentials.
- **Strictly Serial Global Queue**: Batch downloads, single-item retries, and resume-after-pause all feed into one shared queue chain. **At most one download subprocess runs at any time**; `Queued` (`排队中`) and `Downloading` are shown separately.
- **Queue & Card Controls**:
  - Links are read-only (only added from the top input box; supports newline-separated batch paste, automatic deduplication with a 5-pulse blinking notice).
  - Each card has just **`Pause / Resume` (`暂停/继续`)** and **`Delete` (`删除`)**: Pausing kills the process tree while keeping partial files and lets subsequent queued items proceed. Clicking `Delete` on an active/queued row stops the background task first, then removes the card.
  - Header buttons: **`Pause All` (`全部暂停`)** (pause all active tasks at once) and **`Clear Queue` (`清空队列`)** (asks for confirmation when downloads are running, then stops background tasks and clears the list).
  - Clicking **`Start Download` (`开始下载`)** automatically skips items already marked as completed (green checkmark), avoiding a flash of loading state; unfinished items are queued in order.
- **Resumable Downloads**: Uses Lux `.download` partial files and yt-dlp `.part` files (`--continue`). Pause, retry after failure, and resume after restarting VS Code all reuse matching arguments and output directories.
- **Queue Snapshots & Restart Recovery**:
  - Close and reopen just the **VideoStash** editor tab: ongoing background downloads keep running and immediately reconnect to live status.
  - Restart VS Code: the extension pauses child processes on deactivation to preserve progress, restores unfinished items as `Paused` (`已暂停`), and clicking `Start Download` resumes them from where they left off.
- **One-Click Global Component Install / Upgrade**: Buttons at the bottom of the **Runtime Environment** (`运行环境`) card install or upgrade global tools on your machine (labels dynamically switch between `Install` `安装` and `Upgrade` `升级` based on detection). Updates apply to global locations and auto-refresh detection when done—**no Reload Window required**.
- **Bilingual UI (Chinese / English)**: Defaults to Chinese. Use the **`中 / EN`** toggle in the top-right to switch UI labels, card status text, confirmation modals, and VS Code messages between Chinese and English. Choice is persisted and switching never clears your queues.
- **Font Size Controls**: `A` small/large buttons in the top-right scale the UI proportionally, with a minimum floor of 1.0x (default size) to keep text legible.

## Prerequisites

You can install or upgrade these with the buttons in the **Runtime Environment** card, or install them manually (custom paths can be set in VS Code Settings):

| Platform | Required Components | Notes |
|---|---|---|
| **Bilibili** | Go, Lux | Built via `go install github.com/iawia002/lux@master`. Source-built `lux` binaries report `v0.0.0` for `--version`; the extension reads the real module version via `go version -m` instead. |
| **YouTube** | Python, yt-dlp | Upgrades use the official `yt-dlp[default]` dependency group so pip automatically aligns `yt-dlp-ejs` to the exact required version (preventing outdated EJS solver failures). |
| **YouTube** | Node.js, FFmpeg | Node.js solves YouTube's JS challenges (`--js-runtimes node`); FFmpeg merges `bestvideo+bestaudio` top-quality separate streams (falls back to single-file `best` automatically if FFmpeg is absent). |

### Proxy for YouTube

Windows "System Proxy" only applies to apps that respect it (like browsers). CLI tools like `yt-dlp` **do not read the Windows system proxy automatically** (only TUN / virtual network adapter mode captures all traffic transparently).

- In YouTube mode, if the proxy input is **left empty**, the extension automatically reads and fills in the Windows system proxy (e.g., `http://127.0.0.1:7890`).
- You can also enter a port number manually (e.g., `7890`, auto-completed to `http://127.0.0.1:7890`) or a full proxy URL in the **Proxy** (`代理`) input under the left **Save Location** (`保存位置`) card. Once set, `--proxy` is passed to format probing, downloading, and online cookie verification alike.

## Install to Your Local VS Code

Requires VS Code `^1.98.0` (ESM extension support). Run in the repository root:

```bash
# Install dependencies if you haven't yet (only ws, used for CDP WebSocket communication)
npm install

# Package the .vsix (named automatically from package.json version)
npx --yes @vscode/vsce package --allow-missing-repository

# Install the generated package (replace <version> with package.json's version)
code --install-extension "video-stash-<version>.vsix"
```

**Important after installing**: Press `Ctrl+Shift+P` in VS Code and run **`Developer: Reload Window`**, then close and reopen the VideoStash tab (the version tag in the top-right should show `v<version>`). Without reloading, VS Code keeps running the old code in memory. Keep only the latest `.vsix` file in the project folder.

## Usage

### How to Open
Any of these three ways:
1. Click the **VideoStash** icon in the left Activity Bar;
2. Run **`VideoStash: 打开下载页`** from the Command Palette (`Ctrl+Shift+P`);
3. Right-click inside an editor and pick **`VideoStash: 打开下载页`** at the bottom of the context menu (no keybinding assigned).

### Bilibili Downloads
1. In the **Cookie Connection** (`Cookie 连接`) card, click **`Open / Reuse Controlled Chrome` (`打开 / 复用受控 Chrome`)**. Log in to Bilibili in that browser window; the extension grabs and verifies the `SESSDATA` cookie automatically (manual paste and file import are also available).
2. Pick an output folder, paste BV / `b23.tv` links into the link input (one per line, batch paste supported) → click **`+ 添加链接`** (or `Ctrl+Enter`) → click **`开始下载` (Start Download)**.

### YouTube Downloads
1. Switch the top-right platform tab to **`YouTube`** (if locked, wait for tasks to finish or click `全部暂停`).
2. Confirm proxy settings (the proxy box usually auto-fills your system proxy port). Click `打开 / 复用受控 Chrome` to open `youtube.com` and log into your Google/YouTube account; the extension grabs and saves the `SAPISID` cookie automatically.
3. Pick an output folder, paste YouTube links (`youtube.com/watch?v=`, `youtu.be/...`, `/shorts/...`) → `+ 添加链接` → **`开始下载`**.
4. If a download fails with `"Sign in to confirm you're not a bot"`, it is usually an unreachable proxy or a flagged exit IP—see [`docs/FAQ.md`](docs/FAQ.md) (in Chinese) for troubleshooting steps.

## Configuration (VS Code Settings)

| Setting Key | Default | Description |
|---|---|---|
| `videoStash.chromePath` | `""` | Chrome/Edge executable path (auto-detected when empty) |
| `videoStash.cdpPort` | `9222` | Remote debugging port for controlled Chrome |
| `videoStash.luxPath` | `""` | Lux executable path (probes config, GOPATH, `~/go/bin`, and `PATH` when empty) |
| `videoStash.pythonPath` | `""` | Python executable path (probes `PATH`, `py` launcher, and standard install dirs when empty) |
| `videoStash.ytDlpPath` | `""` | yt-dlp executable path (probes `PATH`, then falls back to `python -m yt_dlp` when empty) |
| `videoStash.ffmpegPath` | `""` | FFmpeg executable path (probes managed folder and system `PATH` when empty) |

## Architecture & Directory Layout

- `extension.js`: Thin entry point exporting `activate` / `deactivate` and wiring up `PanelController`.
- `src/extension/`
  - `download-runner.js`: Platform-agnostic strict serial scheduler core (a single `queueTail` promise chain guarantees concurrency = 1; supports cancel, pause, pause-all, and process-tree kill).
  - `adapters/lux-adapter.js` / `adapters/ytdlp-adapter.js`: Platform adapters (environment checks, URL/arg rules, format probing & best-quality selection, command construction, progress/error parsing, cookie storage & verification). `lux-runner.js` keeps a compatibility wrapper.
  - `updater.js`: Global component install/upgrade flows (Lux `go install`, yt-dlp `pip install -U yt-dlp[default]`, FFmpeg unified ZIP download & in-place overwrite, Go/Python unified `winget install`). Pure Node implementation with no `vscode` dependency, unit-testable directly.
  - `cdp-login.js` / `cookie-store.js` / `env-check.js` / `panel-controller.js` / `html-template.js`: CDP login flow, `SecretStorage` wrapper, environment detection, message routing, and HTML template rendering.
- `cdp.js`: CDP client helpers (depends on `ws`).
- Frontend: `src/panel.html` (static skeleton + placeholders), `webview.css`, `webview.js` (entry: single state tree + synchronous `render` + message handler map), and `src/webview/` (`dom.js` declarative `h()`/`s()`, `rules.js` pure functions without DOM, `components.js` idempotent components).

## Tests & Developer Docs

Run these checks before committing (see `AGENTS.md` for full project conventions):

```bash
# 1. Syntax check (backend/frontend .js files)
node --check extension.js
# 2. Pure rule unit tests
node tests/rules.test.js
# 3. Global serial queue & pause/cancel tests with real child processes (incl. mock yt-dlp)
node tests/serial-queue.test.js
# 4. Installer/updater pure Node unit tests
node tests/updater.test.js
# 5. Webview behavior regression tests in real Chrome served via local HTTP
node tests/webview.behavior.test.js
```

- **Troubleshooting FAQ**: [`docs/FAQ.md`](docs/FAQ.md) (in Chinese; covers YouTube bot-check, proxy issues, EJS solver errors, and a step-by-step SOP).
- **Retrospective Lessons**: [`docs/LESSONS.md`](docs/LESSONS.md) (in Chinese).
- **Contribution & Commit Conventions**: [`AGENTS.md`](AGENTS.md) (in Chinese).

## Privacy & Security

- Cookies are written only to VS Code `SecretStorage`. Temporary Netscape `cookies.txt` files generated for yt-dlp on YouTube downloads are deleted automatically when each task finishes.
- `.gitignore` blocks `*cookie*.txt`, `*cookie*.json`, `*.log`, and `*.vsix`. Never commit real cookies to the repository.
