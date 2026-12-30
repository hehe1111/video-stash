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

function getLuxCandidates() {
  const configuredLux = vscode.workspace.getConfiguration('luxBilibili').get('luxPath', '');
  return [
    configuredLux,
    path.join(os.homedir(), 'go', 'bin', 'lux.exe'),
    process.env.GOPATH ? path.join(process.env.GOPATH.split(path.delimiter)[0], 'bin', 'lux.exe') : null,
    'lux',
  ].filter(Boolean);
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
  if (cachedEnv.luxBin) return cachedEnv.luxBin;
  const configured = vscode.workspace.getConfiguration('luxBilibili').get('luxPath', '');
  if (configured) return configured;
  const defaultBin = 'C:\\Users\\cdm\\go\\bin\\lux.exe';
  if (fs.existsSync(defaultBin)) return defaultBin;
  return 'lux';
}
