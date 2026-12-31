import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import * as vscode from 'vscode';
import { shortenPseudoVersion, parseLuxModuleVersionFromGoM, getManagedFfmpegExe, formatFfmpegVersion as formatFfmpegVersionStr } from './updater.js';

export const EMPTY_ENV = { checked: false, platform: 'bilibili', goInstalled: false, goVersion: '', luxInstalled: false, luxVersion: '', luxBin: '' };

let cachedEnv = { ...EMPTY_ENV };

export function getCachedEnv() {
  return cachedEnv;
}

function getGoCandidates() {
  return [
    'go',
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Go', 'bin', 'go.exe'),
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Go', 'bin', 'go.exe') : null,
  ].filter(Boolean);
}

/** Lux 候选路径（跨机器通用，无用户名硬编码）：配置 > GOPATH 各路径 > 默认 ~/go/bin > PATH */
function getLuxCandidates() {
  const configuredLux = vscode.workspace.getConfiguration('videoStash').get('luxPath', '');
  const luxExeName = process.platform === 'win32' ? 'lux.exe' : 'lux';
  const gopathEntries = (process.env.GOPATH || '')
    .split(path.delimiter)
    .map((s) => s.trim())
    .filter(Boolean);

  const candidates = [
    configuredLux,
    ...gopathEntries.map((dir) => path.join(dir, 'bin', luxExeName)),
    path.join(os.homedir(), 'go', 'bin', luxExeName),
    'lux', // 交给系统 PATH 查找
  ].filter(Boolean);

  // 去重（例如 GOPATH 与默认 ~/go 相同时不重复检测）
  return [...new Set(candidates)];
}

function formatGoVersion(output) {
  return (output.match(/go\d+(?:\.\d+)+/) || [])[0] || output.slice(0, 30);
}

function formatLuxVersion(output) {
  return output.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0]?.slice(0, 40) || 'lux';
}

/** go install 编译的 lux --version 常显示 v0.0.0，补充读取 go version -m 的真实模块版本（如 v0.24.2-20251229） */
function enrichLuxVersion(goBin, luxBin, rawVersion) {
  if (!goBin || !luxBin) return rawVersion;
  const out = tryExecSync(goBin, ['version', '-m', luxBin], 2000).output;
  const modVer = shortenPseudoVersion(parseLuxModuleVersionFromGoM(out));
  return modVer || rawVersion;
}

function tryExecSync(cmd, args, timeoutMs = 2000) {
  try {
    const out = execFileSync(cmd, args, { timeout: timeoutMs, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true, output: String(out || '').trim() };
  } catch {
    return { ok: false, output: '' };
  }
}

function tryExecAsync(cmd, args, timeoutMs = 2000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      if (err) return resolve({ ok: false, output: '' });
      resolve({ ok: true, output: String(stdout || '').trim() });
    });
  });
}

/** 同步快速检测本机 Go 与 Lux（顺序取首个可用候选，用于首屏直接出结果） */
export function checkLocalEnvSync() {
  let goInstalled = false;
  let goVersion = '';
  let goBinUsed = '';
  for (const bin of getGoCandidates()) {
    const r = tryExecSync(bin, ['version']);
    if (r.ok && /go\d+\.\d+/.test(r.output)) {
      goInstalled = true;
      goVersion = formatGoVersion(r.output);
      goBinUsed = bin;
      break;
    }
  }

  let luxInstalled = false;
  let luxVersion = '';
  let luxBin = '';
  for (const bin of getLuxCandidates()) {
    const r = tryExecSync(bin, ['--version']);
    if (r.ok) {
      luxInstalled = true;
      luxBin = resolveBinAbsPath(bin);
      luxVersion = enrichLuxVersion(goBinUsed, bin, formatLuxVersion(r.output));
      break;
    }
  }

  cachedEnv = { checked: true, platform: 'bilibili', goInstalled, goVersion, luxInstalled, luxVersion, luxBin };
  return cachedEnv;
}

/** 异步并行检测本机 Go 与 Lux（用于「重新检测」后台刷新） */
export async function checkLocalEnvAsync() {
  const goResults = await Promise.all(getGoCandidates().map(async (bin) => ({ bin, r: await tryExecAsync(bin, ['version']) })));
  const goHit = goResults.find((x) => x.r.ok && /go\d+\.\d+/.test(x.r.output));

  const luxResults = await Promise.all(getLuxCandidates().map(async (bin) => ({ bin, r: await tryExecAsync(bin, ['--version']) })));
  const luxHit = luxResults.find((x) => x.r.ok);

  cachedEnv = {
    checked: true,
    platform: 'bilibili',
    goInstalled: Boolean(goHit),
    goVersion: goHit ? formatGoVersion(goHit.r.output) : '',
    luxInstalled: Boolean(luxHit),
    luxVersion: luxHit ? enrichLuxVersion(goHit ? goHit.bin : '', luxHit.bin, formatLuxVersion(luxHit.r.output)) : '',
    luxBin: luxHit ? resolveBinAbsPath(luxHit.bin) : '',
  };
  return cachedEnv;
}

// ---------------- YouTube 链路：Python + yt-dlp + ffmpeg 环境检测 ----------------

const EMPTY_YT_ENV = {
  checked: false,
  platform: 'youtube',
  pythonInstalled: false,
  pythonVersion: '',
  pythonBin: '',
  pythonPrefix: [],
  ytDlpInstalled: false,
  ytDlpVersion: '',
  ytDlpBin: '',
  ytDlpPrefix: [],
  ffmpegInstalled: false,
  ffmpegVersion: '',
  ffmpegBin: '',
};

let cachedYtEnv = { ...EMPTY_YT_ENV };

export function getCachedYoutubeEnv() {
  return cachedYtEnv;
}

/** 扫描 winget 默认按用户安装的 Python 目录（%LOCALAPPDATA%\Programs\Python\Python3xx），装完无需重启 VS Code 也能找到 */
function getLocalPythonDirs() {
  const base = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Python') : '';
  if (!base || !fs.existsSync(base)) return [];
  try {
    return fs.readdirSync(base, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^Python3\d+/i.test(d.name))
      .map((d) => d.name)
      .sort()
      .reverse()
      .map((name) => path.join(base, name));
  } catch {
    return [];
  }
}

function getPythonCandidates() {
  const cfg = vscode.workspace.getConfiguration('videoStash').get('pythonPath', '');
  return [
    cfg ? { bin: cfg, prefix: [] } : null,
    ...getLocalPythonDirs().map((dir) => ({ bin: path.join(dir, 'python.exe'), prefix: [] })),
    { bin: 'python', prefix: [] },
    { bin: 'py', prefix: ['-3'] },
  ].filter(Boolean);
}

function getYtDlpCandidates(pythonSpec) {
  const cfg = vscode.workspace.getConfiguration('videoStash').get('ytDlpPath', '');
  const list = [];
  if (cfg) list.push({ bin: cfg, prefix: [] });
  for (const dir of getLocalPythonDirs()) list.push({ bin: path.join(dir, 'Scripts', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp'), prefix: [] });
  list.push({ bin: 'yt-dlp', prefix: [] });
  if (pythonSpec) list.push({ bin: pythonSpec.bin, prefix: [...pythonSpec.prefix, '-m', 'yt_dlp'] });
  else list.push({ bin: 'python', prefix: ['-m', 'yt_dlp'] });
  return list;
}

function getFfmpegCandidates() {
  const cfg = vscode.workspace.getConfiguration('videoStash').get('ffmpegPath', '');
  const managed = getManagedFfmpegExe();
  return [cfg, fs.existsSync(managed) ? managed : null, 'ffmpeg'].filter(Boolean);
}

/** 将 PATH 命中的裸命令名（如 'ffmpeg'、'lux'）解析成绝对可执行路径，供原地升级定位使用 */
function resolveBinAbsPath(cmd) {
  if (!cmd || cmd.includes('\\') || cmd.includes('/')) return cmd;
  try {
    const out = execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', [cmd], { encoding: 'utf8', windowsHide: true, timeout: 2000 });
    const first = out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).find((p) => fs.existsSync(p));
    return first || cmd;
  } catch {
    return cmd;
  }
}

function formatPythonVersion(out) {
  return out.split(/\r?\n/)[0].trim().slice(0, 30) || 'Python';
}

/** 供升级流程使用的 Python 运行规格（bin + 前缀参数，兼容 py -3 启动器） */
export function getPythonRunSpec() {
  if (!cachedYtEnv.pythonBin) checkYoutubeEnvSync();
  return { bin: cachedYtEnv.pythonBin || 'python', prefixArgs: cachedYtEnv.pythonPrefix || [] };
}

export function getGoBin() {
  for (const bin of getGoCandidates()) {
    const r = tryExecSync(bin, ['version'], 2000);
    if (r.ok && /go\d+\.\d+/.test(r.output)) return bin;
  }
  return 'go';
}

export function checkYoutubeEnvSync() {
  let pythonInstalled = false;
  let pythonVersion = '';
  let pythonSpec = null;
  for (const cand of getPythonCandidates()) {
    const r = tryExecSync(cand.bin, [...cand.prefix, '--version'], 2500);
    if (r.ok && /Python\s+\d+\./i.test(r.output)) {
      pythonInstalled = true;
      pythonVersion = formatPythonVersion(r.output);
      pythonSpec = cand;
      break;
    }
  }

  let ytDlpInstalled = false;
  let ytDlpVersion = '';
  let ytDlpBin = 'yt-dlp';
  let ytDlpPrefix = [];
  for (const cand of getYtDlpCandidates(pythonSpec)) {
    const r = tryExecSync(cand.bin, [...cand.prefix, '--version'], 3000);
    if (r.ok && /^\d{4}\.\d+\.\d+/.test(r.output.trim())) {
      ytDlpInstalled = true;
      ytDlpVersion = r.output.trim().split(/\r?\n/)[0].slice(0, 30);
      ytDlpBin = cand.bin;
      ytDlpPrefix = cand.prefix;
      break;
    }
  }

  let ffmpegInstalled = false;
  let ffmpegVersion = '';
  let ffmpegBin = '';
  for (const bin of getFfmpegCandidates()) {
    const r = tryExecSync(bin, ['-version'], 2500);
    if (r.ok) {
      ffmpegInstalled = true;
      ffmpegBin = resolveBinAbsPath(bin);
      ffmpegVersion = formatFfmpegVersion(r.output.split(/\r?\n/)[0]);
      break;
    }
  }

  cachedYtEnv = {
    checked: true,
    platform: 'youtube',
    pythonInstalled,
    pythonVersion,
    pythonBin: pythonSpec ? pythonSpec.bin : '',
    pythonPrefix: pythonSpec ? pythonSpec.prefix : [],
    ytDlpInstalled,
    ytDlpVersion,
    ytDlpBin,
    ytDlpPrefix,
    ffmpegInstalled,
    ffmpegVersion,
    ffmpegBin,
  };
  return cachedYtEnv;
}

export async function checkYoutubeEnvAsync() {
  const pyResults = await Promise.all(getPythonCandidates().map(async (c) => ({ c, r: await tryExecAsync(c.bin, [...c.prefix, '--version'], 3000) })));
  const pyHit = pyResults.find((x) => x.r.ok && /Python\s+\d+\./i.test(x.r.output));
  const pythonSpec = pyHit ? pyHit.c : null;

  const ytdlpResults = await Promise.all(getYtDlpCandidates(pythonSpec).map(async (c) => ({ c, r: await tryExecAsync(c.bin, [...c.prefix, '--version'], 3500) })));
  const ytHit = ytdlpResults.find((x) => x.r.ok && /^\d{4}\.\d+\.\d+/.test(x.r.output.trim()));

  const ffResults = await Promise.all(getFfmpegCandidates().map(async (bin) => ({ bin, r: await tryExecAsync(bin, ['-version'], 3000) })));
  const ffHit = ffResults.find((x) => x.r.ok);

  cachedYtEnv = {
    checked: true,
    platform: 'youtube',
    pythonInstalled: Boolean(pyHit),
    pythonVersion: pyHit ? formatPythonVersion(pyHit.r.output) : '',
    pythonBin: pythonSpec ? pythonSpec.bin : '',
    pythonPrefix: pythonSpec ? pythonSpec.prefix : [],
    ytDlpInstalled: Boolean(ytHit),
    ytDlpVersion: ytHit ? ytHit.r.output.trim().split(/\r?\n/)[0].slice(0, 30) : '',
    ytDlpBin: ytHit ? ytHit.c.bin : 'yt-dlp',
    ytDlpPrefix: ytHit ? ytHit.c.prefix : [],
    ffmpegInstalled: Boolean(ffHit),
    ffmpegVersion: ffHit ? formatFfmpegVersion(ffHit.r.output.split(/\r?\n/)[0]) : '',
    ffmpegBin: ffHit ? resolveBinAbsPath(ffHit.bin) : '',
  };
  return cachedYtEnv;
}

export function getYtDlpRunSpec() {
  if (!cachedYtEnv.ytDlpInstalled) checkYoutubeEnvSync();
  return { bin: cachedYtEnv.ytDlpBin || 'yt-dlp', prefixArgs: cachedYtEnv.ytDlpPrefix || [] };
}

function formatFfmpegVersion(firstLine) {
  return formatFfmpegVersionStr(firstLine);
}

export function getLuxBin() {
  // 优先使用已通过 --version 验证过的检测结果
  if (cachedEnv.luxBin) return cachedEnv.luxBin;
  // 其次找候选列表中第一个本地存在的可执行文件
  for (const bin of getLuxCandidates()) {
    if (bin !== 'lux' && fs.existsSync(bin)) return bin;
  }
  // 最后兜底交给系统 PATH
  return 'lux';
}
