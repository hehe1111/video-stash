import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { t } from '../shared/i18n.js';

export const LUX_MODULE = 'github.com/iawia002/lux';
export const FFMPEG_ZIP_URL = 'https://github.com/BtbN/FFmpeg-Builds/releases/latest/download/ffmpeg-master-latest-win64-gpl.zip';
export const MANAGED_FFMPEG_DIR = path.join(os.homedir(), '.video-stash', 'ffmpeg');

export function getManagedFfmpegExe() {
  return path.join(MANAGED_FFMPEG_DIR, 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
}

/** yt-dlp 升级命令：用官方 yt-dlp[default] 组（内含精确版本锁定的 yt-dlp-ejs），避免 pip 默认策略残留旧 ejs */
export function buildYtDlpUpgradeArgs(proxy = '') {
  const args = ['-m', 'pip', 'install', '--upgrade', '--no-warn-script-location', 'yt-dlp[default]'];
  if (proxy) args.push('--proxy', proxy);
  return args;
}

export function buildLuxInstallArgs() {
  return ['install', `${LUX_MODULE}@master`];
}

// 运行时安装/升级统一走 winget 官方包：不区分用户原安装来源，一个包 ID 对应一套命令
export const RUNTIME_PACKAGES = {
  go: { id: 'GoLang.Go', label: 'Go', downloadUrl: 'https://go.dev/dl/' },
  python: { id: 'Python.Python.3.13', label: 'Python 3.13', downloadUrl: 'https://www.python.org/downloads/' },
};

export function getWingetCommand() {
  const localAppData = process.env.LOCALAPPDATA || '';
  const candidate = localAppData ? path.join(localAppData, 'Microsoft', 'WindowsApps', 'winget.exe') : '';
  return candidate && fs.existsSync(candidate) ? candidate : 'winget';
}

export function buildWingetInstallArgs(pkgId, proxy = '') {
  const args = [
    'install', '--id', pkgId, '-e', '--source', 'winget',
    '--accept-package-agreements', '--accept-source-agreements',
    '--disable-interactivity', '--silent',
  ];
  if (proxy) args.push('--proxy', proxy);
  return args;
}

/** winget 退出码判断：0 成功；0x8A15002B 表示已是最新无需更新，同样视为达成目标 */
export function isWingetSuccessOrAlready(code, output = '') {
  if (code === 0 || (code >>> 0) === 0x8a15002b) return true;
  return /No available upgrade found|No newer package versions are available|already installed|已安装与输入条件匹配的现有程序包|找不到可用的升级/i.test(String(output));
}

/** winget 输出很多进度条字符（\r 刷新），只保留有阅读价值的阶段行用于卡片状态展示 */
export function isMeaningfulStepLine(line) {
  const s = String(line || '').trim();
  if (!s || /[█▒░]{3,}/.test(s)) return false;
  if (/^\d+(\.\d+)?\s*%/.test(s)) return false;
  return /winget|下载|安装|升级|验证|哈希|找到|正在|Downloading|Installing|Verifying|Found|Successfully|已完成|已成功/i.test(s);
}

/** winget 安装完新软件后，从注册表 Machine+User 重新拼装当前扩展进程的 PATH（无需重启 VS Code 即可被环境检测找到） */
export function refreshProcessPathFromRegistry() {
  if (process.platform !== 'win32') return;
  const out = execText('powershell', [
    '-NoProfile', '-Command',
    '[Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [Environment]::GetEnvironmentVariable("Path","User")',
  ], 15000);
  const p = String(out || '').trim();
  if (p) process.env.PATH = p;
}

/** Go / Python 统一安装+升级流程（同一 winget 流程，按未装或已装自动安装或请求升级） */
export async function installOrUpgradeRuntimeFlow({ runtime, proxy = '', onStage }) {
  const pkg = RUNTIME_PACKAGES[runtime];
  if (!pkg) throw new Error(t('updater.unknownRuntime', { type: runtime }));
  if (process.platform !== 'win32') {
    throw new Error(t('updater.nonWinMsg', { label: pkg.label, url: pkg.downloadUrl }));
  }

  const winget = getWingetCommand();
  onStage && onStage(t('updater.wingetStage', { label: pkg.label }));
  const r = await runCommandCapture(winget, buildWingetInstallArgs(pkg.id, proxy), {
    timeoutMs: 600000,
    onLine: (l) => {
      if (isMeaningfulStepLine(l) && onStage) onStage(`winget: ${l.replace(/^.*?(\(winget|msstore\)|：|:)\s*/i, '').slice(0, 80)}`);
    },
  });

  refreshProcessPathFromRegistry();
  if (!isWingetSuccessOrAlready(r.code, r.stdout + '\n' + r.stderr)) {
    throw new Error(t('updater.wingetFail', { label: pkg.label, code: r.code, msg: (r.tail || 'no output').slice(0, 200), url: pkg.downloadUrl }));
  }
  return { ok: true, label: pkg.label };
}

/** go install 源码编译出的 lux --version 恒为 v0.0.0，用 go version -m 读模块版本 */
export function parseLuxModuleVersionFromGoM(output) {
  const m = String(output || '').match(/\bmod\s+github\.com\/iawia002\/lux\s+(\S+)/);
  return m ? m[1] : '';
}

/** 把 Go 伪版本 v0.24.2-0.20251229055201-dd00f6d258d8 压缩成 v0.24.2-20251229 便于界面展示 */
export function shortenPseudoVersion(v) {
  const s = String(v || '').trim();
  if (!s) return '';
  const m = s.match(/^(v\d+(?:\.\d+)+)-0\.(\d{8})\d+-[0-9a-f]+$/);
  if (m) return `${m[1]}-${m[2]}`;
  return s.length > 22 ? s.slice(0, 22) : s;
}

export function formatFfmpegVersion(firstLine) {
  const raw = (String(firstLine || '').match(/ffmpeg version (\S+)/i) || [])[1] || '';
  return (raw.match(/^\d{4}-\d{2}-\d{2}|^N-\d+|^\d+(?:\.\d+)+/) || [])[0] || raw.slice(0, 14);
}

/**
 * 统一计算 FFmpeg 安装/升级目标目录（核心规则极简：有真实全局 ffmpeg 就原地覆盖其安装根目录；没有则装到插件托管目录并加 User PATH）
 * 返回 { targetDir, ffmpegExePath, needsPathRegister }
 */
export function resolveFfmpegTargetDir(currentFfmpegPath, homedir = os.homedir(), opts = {}) {
  const realpathSync = opts.realpathSync || fs.realpathSync;
  const statSync = opts.statSync || fs.statSync;
  const defaultExe = path.join(MANAGED_FFMPEG_DIR, 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');

  if (currentFfmpegPath) {
    try {
      const real = realpathSync(currentFfmpegPath);
      const size = statSync(real).size;
      const dir = path.dirname(real);
      // 真二进制通常几十 MB，排除 chocolatey/scoop 几十 KB 的 shim 壳；realpathSync 自动解开 winget symlink
      if (path.basename(dir).toLowerCase() === 'bin' && size > 5 * 1024 * 1024) {
        return {
          targetDir: path.dirname(dir),
          ffmpegExePath: real,
          needsPathRegister: false,
        };
      }
    } catch {}
  }
  return {
    targetDir: MANAGED_FFMPEG_DIR,
    ffmpegExePath: defaultExe,
    needsPathRegister: true,
  };
}

/** 在解压目录中定位含 bin/ffmpeg 的根目录 */
export function findExtractedZipRoot(extractDir) {
  const exeName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  if (fs.existsSync(path.join(extractDir, 'bin', exeName))) return extractDir;
  for (const entry of fs.readdirSync(extractDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const sub = path.join(extractDir, entry.name);
    if (fs.existsSync(path.join(sub, 'bin', exeName))) return sub;
  }
  throw new Error(t('updater.zipNoFfmpeg'));
}

/** 将解压出的内容合并覆盖到目标目录（不删除目录内其它无关文件；已有 bin 先备份到 backupDir 以便回滚） */
export function copyExtractedToTarget(srcRoot, targetDir, backupDir) {
  const targetBin = path.join(targetDir, 'bin');
  if (fs.existsSync(targetBin)) {
    fs.mkdirSync(backupDir, { recursive: true });
    fs.cpSync(targetBin, path.join(backupDir, 'bin'), { recursive: true, force: true });
  }
  fs.mkdirSync(targetDir, { recursive: true });
  fs.cpSync(srcRoot, targetDir, { recursive: true, force: true });
}

export function restoreTargetBinFromBackup(targetDir, backupDir) {
  const bakBin = path.join(backupDir, 'bin');
  if (fs.existsSync(bakBin)) {
    fs.cpSync(bakBin, path.join(targetDir, 'bin'), { recursive: true, force: true });
  }
}

/** 子进程执行并收集输出，按行回调进度；超时可杀进程树 */
export function runCommandCapture(cmd, args, opts = {}) {
  const { cwd, env, timeoutMs = 300000, onLine, spawnImpl = spawn } = opts;
  return new Promise((resolve) => {
    const child = spawnImpl(cmd, args, { cwd, windowsHide: true, env: env || process.env });
    let out = '';
    let err = '';
    let pending = '';
    let settled = false;

    const flushLine = (rawLine) => {
      const line = rawLine.trim();
      if (line && typeof onLine === 'function') onLine(line.slice(-160));
    };

    const feed = (chunk, isErr) => {
      const s = String(chunk).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
      if (isErr) err = (err + s).slice(-32000);
      else out = (out + s).slice(-64000);
      pending += s;
      const parts = pending.split(/(\r\n|\r|\n)/);
      pending = '';
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        if (p === '\r' || p === '\n' || p === '\r\n') flushLine(parts[i - 1] || '');
        else if (p) pending += p;
      }
    };

    const finish = (code, extraErr) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (extraErr) err += '\n' + extraErr;
      resolve({ code: code == null ? 1 : code, stdout: out, stderr: err, tail: (err || out).trim().split(/\r?\n/).slice(-4).join(' | ').slice(0, 400) });
    };

    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish(1, `执行超时（${Math.round(timeoutMs / 1000)}秒）`);
    }, timeoutMs);

    child.stdout?.on('data', (d) => feed(d, false));
    child.stderr?.on('data', (d) => feed(d, true));
    child.on('error', (e) => finish(1, e.message));
    child.on('close', (code) => finish(code));
  });
}

export function execText(cmd, args, timeoutMs = 15000) {
  try {
    const out = execFileSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'] });
    return String(out || '');
  } catch {
    return '';
  }
}

/** 将目录加入 User PATH 最前（注册表原样读写保留未展开的 %USERPROFILE% 与 ExpandString 类型），并立即同步到当前进程 PATH */
export function prependUserPath(binDir) {
  if (process.platform !== 'win32') {
    if (!String(process.env.PATH || '').split(path.delimiter).includes(binDir)) {
      process.env.PATH = binDir + path.delimiter + (process.env.PATH || '');
    }
    return;
  }
  const escaped = binDir.replace(/'/g, "''");
  const ps = [
    `$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)`,
    `$kind = $key.GetValueKind('Path')`,
    `$raw = $key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)`,
    `$bin = '${escaped}'`,
    `$hit = ($raw -split ';') | Where-Object { $_.TrimEnd('\\') -ieq $bin.TrimEnd('\\') }`,
    `if (-not $hit) { $key.SetValue('Path', ($bin + ';' + $raw), [Microsoft.Win32.RegistryValueKind]::ExpandString) }`,
    `$key.Close()`,
  ].join('; ');
  const b64 = Buffer.from(ps, 'utf16le').toString('base64');
  execFileSync('powershell', ['-NoProfile', '-EncodedCommand', b64], { windowsHide: true, timeout: 20000, stdio: 'ignore' });
  if (!String(process.env.PATH || '').split(path.delimiter).some((p) => p.trim().toLowerCase() === binDir.toLowerCase())) {
    process.env.PATH = binDir + path.delimiter + (process.env.PATH || '');
  }
}

export function getWindowsCurlExe() {
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const p = path.join(sysRoot, 'System32', 'curl.exe');
  return fs.existsSync(p) ? p : 'curl.exe';
}

export function getWindowsTarExe() {
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const p = path.join(sysRoot, 'System32', 'tar.exe');
  return fs.existsSync(p) ? p : 'tar';
}

/** 通用 FFmpeg 安装/升级：无论本机是否装过，统一走「下载 ZIP → 解压 → 合并覆盖目标目录 → 校验与回滚」同一流程 */
export async function upgradeFfmpegFlow({ currentFfmpegPath, proxy = '', onStage }) {
  const plan = resolveFfmpegTargetDir(currentFfmpegPath);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'video-stash-ffmpeg-up-'));
  const zipPath = path.join(tmpRoot, 'ffmpeg.zip');
  const extractDir = path.join(tmpRoot, 'extract');
  const backupDir = path.join(tmpRoot, 'backup');
  fs.mkdirSync(extractDir, { recursive: true });

  try {
    onStage && onStage(t('updater.dlFfStage'));
    const curlArgs = ['-L', '--fail', '--retry', '2', '--connect-timeout', '15', '--max-time', '360', '-sS', '-o', zipPath];
    if (proxy) curlArgs.push('--proxy', proxy);
    curlArgs.push(FFMPEG_ZIP_URL);
    const dl = await runCommandCapture(getWindowsCurlExe(), curlArgs, { timeoutMs: 380000 });
    if (dl.code !== 0 || !fs.existsSync(zipPath) || fs.statSync(zipPath).size < 1024 * 1024) {
      throw new Error(t('updater.dlFfFail', { msg: dl.tail || `exit=${dl.code}` }));
    }

    onStage && onStage(t('updater.extractingStage'));
    const ex = await runCommandCapture(getWindowsTarExe(), ['-xf', zipPath, '-C', extractDir], { timeoutMs: 120000 });
    if (ex.code !== 0) throw new Error(t('updater.extractFail', { msg: ex.tail || `exit=${ex.code}` }));

    const srcRoot = findExtractedZipRoot(extractDir);
    onStage && onStage(t('updater.writingFfStage', { dir: plan.targetDir }));
    copyExtractedToTarget(srcRoot, plan.targetDir, backupDir);

    onStage && onStage(t('updater.verifyFfStage'));
    const ver = await runCommandCapture(plan.ffmpegExePath, ['-version'], { timeoutMs: 15000 });
    if (ver.code !== 0) {
      restoreTargetBinFromBackup(plan.targetDir, backupDir);
      throw new Error(t('updater.rollbackFail', { msg: ver.tail || '' }));
    }

    if (plan.needsPathRegister) {
      onStage && onStage(t('updater.pathStage'));
      prependUserPath(path.join(plan.targetDir, 'bin'));
    }

    const versionLine = (ver.stdout || '').split(/\r?\n/)[0] || '';
    const cleanVer = formatFfmpegVersion(versionLine);
    return {
      ok: true,
      version: cleanVer,
      message: t('updater.ffDoneMsg', { ver: cleanVer, path: plan.ffmpegExePath }),
      plan,
    };
  } finally {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  }
}

/** yt-dlp 全局升级：python -m pip install -U yt-dlp[default]（自动对齐安装匹配的 yt-dlp-ejs） */
export async function upgradeYtDlpFlow({ pythonBin, pythonPrefix = [], proxy = '', onStage }) {
  onStage && onStage(t('updater.ytStage'));
  const args = [...(pythonPrefix || []), ...buildYtDlpUpgradeArgs(proxy)];
  const r = await runCommandCapture(pythonBin || 'python', args, { timeoutMs: 300000 });
  if (r.code !== 0) {
    throw new Error(t('updater.pipFail', { msg: r.tail || `exit=${r.code}` }));
  }
  const text = r.stdout || '';
  const okLine = (text.split(/\r?\n/).filter((l) => l.includes('Successfully installed') || l.includes('Requirement already satisfied')).slice(-1)[0] || 'Done').trim();
  const isNewInstall = text.includes('Successfully installed');
  return {
    ok: true,
    message: isNewInstall ? t('updater.ytNewMsg', { detail: okLine.slice(0, 90) }) : t('updater.ytAlreadyMsg'),
    detail: okLine,
  };
}

/** Lux 全局升级：go install ...@master 直接重编译覆盖全局 GOPATH/bin/lux.exe，并读取真实模块版本 */
export async function upgradeLuxFlow({ goBin = 'go', luxBinPath, proxy = '', onStage }) {
  const tryOnce = async (goproxy, useProxyEnv) => {
    const env = { ...process.env, GOPROXY: goproxy };
    if (useProxyEnv && proxy) {
      env.HTTPS_PROXY = proxy;
      env.HTTP_PROXY = proxy;
    }
    return runCommandCapture(goBin, buildLuxInstallArgs(), { env, timeoutMs: 300000, onLine: (l) => onStage && onStage(t('updater.luxCompiling', { msg: l.slice(0, 80) })) });
  };

  onStage && onStage(t('updater.luxStage1'));
  let r = await tryOnce('https://goproxy.cn,direct', false);
  if (r.code !== 0) {
    onStage && onStage(t('updater.luxRetryProxy'));
    r = await tryOnce('https://proxy.golang.org,direct', true);
  }
  if (r.code !== 0) {
    throw new Error(t('updater.luxFail', { msg: r.tail || `exit=${r.code}` }));
  }

  let version = '';
  if (luxBinPath && fs.existsSync(luxBinPath)) {
    const goM = execText(goBin, ['version', '-m', luxBinPath], 15000);
    version = shortenPseudoVersion(parseLuxModuleVersionFromGoM(goM));
  }
  const shortTag = version || t('updater.luxFallbackBuild');
  return {
    ok: true,
    version: shortTag,
    message: t('updater.luxDoneMsg', { path: luxBinPath || 'GOPATH/bin/lux.exe', ver: shortTag }),
  };
}
