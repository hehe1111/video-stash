/**
 * 全局组件升级模块纯函数与文件覆盖/回滚单测（纯 Node，无 VS Code 依赖）
 * 运行：node tests/updater.test.js
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {
  buildYtDlpUpgradeArgs,
  buildLuxInstallArgs,
  parseLuxModuleVersionFromGoM,
  shortenPseudoVersion,
  formatFfmpegVersion,
  resolveFfmpegTargetDir,
  findExtractedZipRoot,
  copyExtractedToTarget,
  restoreTargetBinFromBackup,
  buildWingetInstallArgs,
  isWingetSuccessOrAlready,
  isMeaningfulStepLine,
} from '../src/extension/updater.js';

// 1. yt-dlp 使用官方 default 依赖组（锁定匹配的 yt-dlp-ejs）与代理参数
const yArgs = buildYtDlpUpgradeArgs('http://127.0.0.1:7890');
assert.ok(yArgs.includes('yt-dlp[default]'), '应使用 yt-dlp[default] 自动对齐 EJS 版本');
assert.deepStrictEqual(yArgs.slice(-2), ['--proxy', 'http://127.0.0.1:7890']);
assert.ok(!buildYtDlpUpgradeArgs('').includes('--proxy'));
assert.deepStrictEqual(buildLuxInstallArgs(), ['install', 'github.com/iawia002/lux@master']);

// 2. Lux go version -m 解析与伪版本压缩
const goM = 'C:\\Users\\test\\go\\bin\\lux.exe: go1.23.1\n\tpath\tgithub.com/iawia002/lux\n\tmod\tgithub.com/iawia002/lux\tv0.24.2-0.20251229055201-dd00f6d258d8\th1:abc=\n';
assert.strictEqual(parseLuxModuleVersionFromGoM(goM), 'v0.24.2-0.20251229055201-dd00f6d258d8');
assert.strictEqual(shortenPseudoVersion(parseLuxModuleVersionFromGoM(goM)), 'v0.24.2-20251229');
assert.strictEqual(shortenPseudoVersion('v0.24.1'), 'v0.24.1');
assert.strictEqual(parseLuxModuleVersionFromGoM('no mod info'), '');

// 3. FFmpeg 版本号清洗兼容日期型、semver 型与 BtbN N- 型构建号
assert.strictEqual(formatFfmpegVersion('ffmpeg version 2024-11-28-git-bc991ca048-full_build-www.gyan.dev Copyright (c)'), '2024-11-28');
assert.strictEqual(formatFfmpegVersion('ffmpeg version 7.1.1 Copyright (c)'), '7.1.1');
assert.strictEqual(formatFfmpegVersion('ffmpeg version N-119500-gabc12345 Copyright (c)'), 'N-119500');

// 4. FFmpeg 目标目录决策：已有真实大体积 bin/ffmpeg -> 原地覆盖根目录；shim/未安装 -> 托管目录 + 注册 PATH
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-updater-test-'));
try {
  const realRoot = path.join(tmp, 'my-ffmpeg');
  const realBinDir = path.join(realRoot, 'bin');
  fs.mkdirSync(realBinDir, { recursive: true });
  const realExe = path.join(realBinDir, 'ffmpeg.exe');
  // 写 >5MB 模拟真实二进制体积
  fs.writeFileSync(realExe, Buffer.alloc(6 * 1024 * 1024, 1));
  const planExisting = resolveFfmpegTargetDir(realExe, tmp);
  assert.strictEqual(planExisting.targetDir, realRoot, '真实 ffmpeg 应定位到其安装根目录原地升级');
  assert.strictEqual(planExisting.needsPathRegister, false);

  const shimDir = path.join(tmp, 'shims', 'bin');
  fs.mkdirSync(shimDir, { recursive: true });
  const shimExe = path.join(shimDir, 'ffmpeg.exe');
  fs.writeFileSync(shimExe, 'tiny shim');
  const planShim = resolveFfmpegTargetDir(shimExe, tmp);
  assert.strictEqual(planShim.needsPathRegister, true, 'shim 包装器不应原地覆盖，应使用托管目录');
  assert.strictEqual(resolveFfmpegTargetDir('', tmp).needsPathRegister, true, '未安装时应安装到托管目录并注册 PATH');

  // 5. 解压根定位 + 合并覆盖保留无关文件 + 备份回滚
  const extractDir = path.join(tmp, 'extract');
  const srcRoot = path.join(extractDir, 'ffmpeg-master-latest-win64-gpl');
  fs.mkdirSync(path.join(srcRoot, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(srcRoot, 'bin', 'ffmpeg.exe'), 'NEW_FFMPEG_BINARY');
  fs.mkdirSync(path.join(srcRoot, 'presets'), { recursive: true });
  fs.writeFileSync(path.join(srcRoot, 'presets', 'preset.txt'), 'new preset');
  assert.strictEqual(findExtractedZipRoot(extractDir), srcRoot, '应正确定位 zip 内嵌套一层目录的根');

  fs.writeFileSync(path.join(realRoot, 'user-keep.txt'), 'keep me');
  const backupDir = path.join(tmp, 'backup');
  copyExtractedToTarget(srcRoot, planExisting.targetDir, backupDir);
  assert.strictEqual(fs.readFileSync(realExe, 'utf8'), 'NEW_FFMPEG_BINARY', '原 ffmpeg.exe 应被新版覆盖');
  assert.strictEqual(fs.readFileSync(path.join(realRoot, 'user-keep.txt'), 'utf8'), 'keep me', '目录内用户其它文件不应被删除');
  assert.strictEqual(fs.existsSync(path.join(realRoot, 'presets', 'preset.txt')), true);

  restoreTargetBinFromBackup(planExisting.targetDir, backupDir);
  assert.strictEqual(fs.readFileSync(realExe, 'utf8').length, 6 * 1024 * 1024, '回滚后应还原为覆盖前的原文件');
  // 回滚备份内容是原 6MB 大文件（copyExtractedToTarget 备份在覆盖前）
  const bakStat = fs.statSync(path.join(backupDir, 'bin', 'ffmpeg.exe'));
  assert.ok(bakStat.size === 6 * 1024 * 1024, '备份应保留覆盖前原文件体积');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

// 6. Go / Python 统一 winget 安装升级参数与成功码判定
const wgArgs = buildWingetInstallArgs('GoLang.Go', 'http://127.0.0.1:7890');
assert.ok(wgArgs.includes('install') && wgArgs.includes('GoLang.Go') && wgArgs.includes('-e') && wgArgs.includes('--silent'));
assert.deepStrictEqual(wgArgs.slice(-2), ['--proxy', 'http://127.0.0.1:7890']);
assert.ok(!buildWingetInstallArgs('Python.Python.3.13', '').includes('--proxy'));

assert.strictEqual(isWingetSuccessOrAlready(0, ''), true);
assert.strictEqual(isWingetSuccessOrAlready(-1978335189, ''), true, '0x8A15002B 已是最新无需更新应视为成功');
assert.strictEqual(isWingetSuccessOrAlready(1, 'No available upgrade found.'), true, '文本提示无可用升级也应视为已达目标');
assert.strictEqual(isWingetSuccessOrAlready(1, 'Downloading installer failed'), false);

assert.strictEqual(isMeaningfulStepLine('██████████ 45%'), false, '进度条行不应刷到状态文案上');
assert.strictEqual(isMeaningfulStepLine(''), false);
assert.strictEqual(isMeaningfulStepLine('正在下载 GoLang.Go 1.24.0'), true);

console.log('updater.test.js: all unit tests passed');
