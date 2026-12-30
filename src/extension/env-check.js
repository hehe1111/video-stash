import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import * as vscode from 'vscode';

export const EMPTY_ENV = { checked: false, goInstalled: false, goVersion: '', luxInstalled: false, luxVersion: '', luxBin: '' };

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
  const configuredLux = vscode.workspace.getConfiguration('luxBilibili').get('luxPath', '');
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
  for (const bin of getGoCandidates()) {
    const r = tryExecSync(bin, ['version']);
    if (r.ok && /go\d+\.\d+/.test(r.output)) {
      goInstalled = true;
      goVersion = formatGoVersion(r.output);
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
      luxBin = bin;
      luxVersion = formatLuxVersion(r.output);
      break;
    }
  }

  cachedEnv = { checked: true, goInstalled, goVersion, luxInstalled, luxVersion, luxBin };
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
    goInstalled: Boolean(goHit),
    goVersion: goHit ? formatGoVersion(goHit.r.output) : '',
    luxInstalled: Boolean(luxHit),
    luxVersion: luxHit ? formatLuxVersion(luxHit.r.output) : '',
    luxBin: luxHit ? luxHit.bin : '',
  };
  return cachedEnv;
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
