/**
 * 验证 LuxRunner 全局严格串行（零并发重叠）与排队取消语义
 * 用真实 Node 子进程模拟 lux 下载，记录每个下载进程的开始/结束时间戳并检查区间互不重叠。
 * 运行：node tests/serial-queue.test.js
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn as nodeSpawn } from 'node:child_process';
import { LuxRunner } from '../src/extension/lux-runner.js';
import { DownloadRunner } from '../src/extension/download-runner.js';
import { createLuxAdapter } from '../src/extension/adapters/lux-adapter.js';
import { createYtdlpAdapter, normalizeProxy, writeNetscapeCookieFile, mapYtdlpErrorText, detectWindowsSystemProxy } from '../src/extension/adapters/ytdlp-adapter.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lux-serial-test-'));
const timelineFile = path.join(tmp, 'timeline.log');
const fakeLuxFile = path.join(tmp, 'fake-lux.mjs');
const outDir = path.join(tmp, 'out');

fs.writeFileSync(fakeLuxFile, [
  "import fs from 'node:fs';",
  `const log = ${JSON.stringify(timelineFile)};`,
  "const args = process.argv.slice(2);",
  "const url = args[args.length - 1];",
  "const tag = url.split('/').pop();",
  "if (args.includes('-i')) {",
  "  console.log(' Site: test\\n Title: Video ' + tag + '\\n     [80-7]  ----- \\n     Quality: 高清 1080P avc1\\n');",
  "  process.exit(0);",
  "}",
  "fs.appendFileSync(log, 'START ' + tag + ' ' + Date.now() + '\\n');",
  "setTimeout(() => {",
  "  fs.appendFileSync(log, 'END ' + tag + ' ' + Date.now() + '\\n');",
  "  process.exit(0);",
  "}, 300);",
].join('\n'));

// 注入 spawnImpl：用 Node 运行模拟 lux 脚本并透传参数
const customSpawn = (cmd, args, opts) => nodeSpawn(process.execPath, [fakeLuxFile, ...args], opts);

function readIntervals() {
  if (!fs.existsSync(timelineFile)) return [];
  const lines = fs.readFileSync(timelineFile, 'utf8').trim().split('\n').filter(Boolean);
  const open = new Map();
  const intervals = [];
  for (const line of lines) {
    const [kind, tag, tsStr] = line.split(' ');
    const ts = Number(tsStr);
    if (kind === 'START') open.set(tag, ts);
    else if (kind === 'END' && open.has(tag)) {
      intervals.push({ tag, start: open.get(tag), end: ts });
      open.delete(tag);
    }
  }
  return intervals;
}

async function main() {
  const posts = [];
  const runner = new LuxRunner({ post: (m) => posts.push(m), getLuxBin: () => 'fake-lux', spawnImpl: customSpawn });

  // 1. 批量 3 个 + 同时发起 2 个重试（共 5 个任务并发提交，必须全部串行无重叠）
  const batchPromise = runner.runBatch(
    [
      { id: 'b1', url: 'https://www.bilibili.com/video/BVbatch1' },
      { id: 'b2', url: 'https://www.bilibili.com/video/BVbatch2' },
      { id: 'b3', url: 'https://www.bilibili.com/video/BVbatch3' },
    ],
    outDir,
    'cookie'
  );
  const retry1 = runner.runRetry('r1', 'https://www.bilibili.com/video/BVretry1', outDir, 'cookie');
  const retry2 = runner.runRetry('r2', 'https://www.bilibili.com/video/BVretry2', outDir, 'cookie');

  const [batchRes, r1Res, r2Res] = await Promise.all([batchPromise, retry1, retry2]);
  const intervals = readIntervals();

  assert.strictEqual(batchRes.okCount, 3, '批量 3 条应全部成功');
  assert.strictEqual(r1Res, 'done' );
  assert.strictEqual(r2Res, 'done');
  assert.strictEqual(intervals.length, 5, '应共运行 5 个下载进程');

  // 两两区间检查不重叠（严格串行）
  for (let i = 0; i < intervals.length; i++) {
    for (let j = i + 1; j < intervals.length; j++) {
      const a = intervals[i], b = intervals[j];
      const overlap = a.start < b.end && b.start < a.end;
      assert.ok(!overlap, `进程重叠运行（并行违规）: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
    }
  }

  // 2. 排队中的任务被取消后绝不能偷跑下载
  fs.writeFileSync(timelineFile, '');
  const batch2 = runner.runBatch(
    [
      { id: 'c1', url: 'https://www.bilibili.com/video/BVkeep1' },
      { id: 'c2', url: 'https://www.bilibili.com/video/BVcancel2' },
    ],
    outDir,
    'cookie'
  );
  // 在第一个刚排上、第二个还在排队时取消第二个
  const cancelled = runner.cancel('c2');
  assert.strictEqual(cancelled, true, '排队中的任务应能被取消命中');
  const res2 = await batch2;
  const intervals2 = readIntervals();
  const tagsRun = intervals2.map((x) => x.tag);

  assert.ok(tagsRun.includes('BVkeep1'), '未取消的任务正常执行');
  assert.ok(!tagsRun.includes('BVcancel2'), '排队被取消的任务绝不能启动子进程');
  assert.strictEqual(res2.cancelCount, 1, '取消行应计入 cancelCount 而非 failCount');
  assert.strictEqual(runner.isBusy(), false, '全部结束后不应再处于 busy 状态');

  // 3. cancelAll：清空队列时把所有正在下载与排队的任务一并终止，后续不再有进程启动
  fs.writeFileSync(timelineFile, '');
  const b3 = runner.runBatch(
    [
      { id: 'z1', url: 'https://www.bilibili.com/video/BVz1' },
      { id: 'z2', url: 'https://www.bilibili.com/video/BVz2' },
      { id: 'z3', url: 'https://www.bilibili.com/video/BVz3' },
    ],
    outDir,
    'cookie'
  );
  await new Promise((r) => setTimeout(r, 150)); // 等第 1 个任务已进入下载阶段
  assert.strictEqual(runner.isDownloadingNow(), true, '此时应有正在下载任务触发二次确认');
  runner.cancelAll();
  const res3 = await b3;
  await new Promise((r) => setTimeout(r, 500));
  const rawLines3 = fs.readFileSync(timelineFile, 'utf8').trim().split('\n').filter(Boolean);
  const startedTags = rawLines3.filter((l) => l.startsWith('START ')).map((l) => l.split(' ')[1]);
  assert.deepStrictEqual(startedTags, ['BVz1'], 'cancelAll 后只启动过第一个任务，其余两个排队任务均未启动');
  assert.strictEqual(res3.failCount, 0, '取消的任务不计为失败');
  assert.strictEqual(res3.cancelCount, 3, '3 个任务全部计入取消');
  assert.strictEqual(runner.isBusy(), false, 'cancelAll 后队列最终空闲');

  // 4. 暂停与继续（运行中暂停不卡后续队列，恢复可继续；排队中暂停不启动子进程）
  const slowTimeline = path.join(tmp, 'slow-timeline.log');
  const slowLuxFile = path.join(tmp, 'slow-lux.mjs');
  fs.writeFileSync(slowLuxFile, [
    "import fs from 'node:fs';",
    `const log = ${JSON.stringify(slowTimeline)};`,
    "const args = process.argv.slice(2);",
    "const url = args[args.length - 1];",
    "const tag = url.split('/').pop();",
    "if (args.includes('-i')) { console.log(' Site: test\\n     [80-7] ---\\n     Quality: 高清 1080P avc1\\n'); process.exit(0); }",
    "fs.appendFileSync(log, 'START ' + tag + ' ' + Date.now() + '\\n');",
    "setTimeout(() => { fs.appendFileSync(log, 'END ' + tag + ' ' + Date.now() + '\\n'); process.exit(0); }, 600);",
  ].join('\n'));
  const slowSpawn = (cmd, args, opts) => nodeSpawn(process.execPath, [slowLuxFile, ...args], opts);

  const posts4 = [];
  const pRunner = new LuxRunner({ post: (m) => posts4.push(m), getLuxBin: () => 'slow-lux', spawnImpl: slowSpawn });

  // 场景 A：任务 A 运行中暂停，后续任务 B 继续下载完成
  const batchP = pRunner.runBatch(
    [
      { id: 'pA', url: 'https://www.bilibili.com/video/BVpa' },
      { id: 'pB', url: 'https://www.bilibili.com/video/BVpb' },
    ],
    outDir,
    'cookie'
  );
  await new Promise((r) => setTimeout(r, 180)); // 等 A 已开始下载
  assert.strictEqual(pRunner.pause('pA'), true, '运行中的任务应可暂停');
  const resP = await batchP;
  assert.strictEqual(resP.pausedCount, 1, 'A 应计入已暂停');
  assert.strictEqual(resP.okCount, 1, 'A 暂停后后续任务 B 应继续下载完成而不被卡住');
  assert.ok(posts4.some((m) => m.type === 'itemStatus' && m.id === 'pA' && m.status === 'paused'), '应推送 paused 状态给前端');

  // 点「继续」恢复 A，应重新入串行队列跑完
  const resumeRes = await pRunner.runRetry('pA', 'https://www.bilibili.com/video/BVpa', outDir, 'cookie');
  assert.strictEqual(resumeRes, 'done', '暂停后的任务继续应能完整跑完');

  // 场景 B：排队中暂停不启动子进程
  const blocker = pRunner.runRetry('blocker', 'https://www.bilibili.com/video/BVblock', outDir, 'cookie');
  await new Promise((r) => setTimeout(r, 80));
  const waitingP = pRunner.runRetry('pWait', 'https://www.bilibili.com/video/BVpwait', outDir, 'cookie');
  assert.strictEqual(pRunner.pause('pWait'), true, '排队中的任务应可暂停');
  const [blockRes, waitRes] = await Promise.all([blocker, waitingP]);
  assert.strictEqual(blockRes, 'done');
  assert.strictEqual(waitRes, 'paused', '排队中暂停的任务 Promise 应返回 paused');
  const slowLogs = fs.readFileSync(slowTimeline, 'utf8').trim().split('\n');
  assert.ok(!slowLogs.some((l) => l.startsWith('START BVpwait')), '排队被暂停的任务绝不能启动子进程');

  // 5. pauseAll（模拟关闭 VS Code 停用插件）：正在运行与排队的任务全部转暂停并杀进程树
  fs.writeFileSync(slowTimeline, '');
  const posts5 = [];
  const sRunner = new LuxRunner({ post: (m) => posts5.push(m), getLuxBin: () => 'slow-lux', spawnImpl: slowSpawn });
  const sb = sRunner.runBatch(
    [
      { id: 's1', url: 'https://www.bilibili.com/video/BVs1' },
      { id: 's2', url: 'https://www.bilibili.com/video/BVs2' },
    ],
    outDir,
    'cookie'
  );
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(sRunner.isDownloadingNow(), '关闭前应有任务正在下载');
  sRunner.pauseAll();
  const res5 = await sb;
  await new Promise((r) => setTimeout(r, 500));
  const sTags = fs.readFileSync(slowTimeline, 'utf8').trim().split('\n').filter((l) => l.startsWith('START ')).map((l) => l.split(' ')[1]);
  assert.deepStrictEqual(sTags, ['BVs1'], 'pauseAll 后第二个任务不应再启动');
  assert.strictEqual(res5.pausedCount, 2, '两个任务都应标记为已暂停');
  assert.deepStrictEqual(sRunner.getActiveTaskStates(), {}, '结束后 activeTasks 已清空');
  assert.strictEqual(sRunner.isBusy(), false);

  // 6. YouTube 适配器（yt-dlp）：代理规范化、Netscape Cookie 临时文件生成与清理、串行、暂停续传
  assert.strictEqual(normalizeProxy(''), '');
  assert.strictEqual(normalizeProxy('  '), '');
  assert.strictEqual(normalizeProxy('7890'), 'http://127.0.0.1:7890');
  assert.strictEqual(normalizeProxy('http://127.0.0.1:10809'), 'http://127.0.0.1:10809');
  assert.strictEqual(normalizeProxy('socks5://127.0.0.1:1080'), 'socks5://127.0.0.1:1080');
  assert.strictEqual(normalizeProxy('127.0.0.1:7890'), 'http://127.0.0.1:7890');
  assert.ok(typeof detectWindowsSystemProxy() === 'string', '读取 Windows 系统代理应为字符串不抛错');
  assert.ok(mapYtdlpErrorText('ERROR: [youtube] xxx: Sign in to confirm you’re not a bot.').includes('人机验证风控'));
  assert.ok(mapYtdlpErrorText('Requested format is not available. Use --list-formats').includes('未解析到可下载视频流'));
  assert.ok(mapYtdlpErrorText('ERROR: [youtube] xxx: HTTP Error 403: Forbidden').includes('HTTP 403'));

  const standaloneCookieFile = writeNetscapeCookieFile('SAPISID=yt-secret; SID=abc123');
  assert.ok(fs.existsSync(standaloneCookieFile) && fs.readFileSync(standaloneCookieFile, 'utf8').includes('SAPISID\t'), '应生成含 SAPISID 的 Netscape cookie 文件');
  fs.unlinkSync(standaloneCookieFile);

  const ytLog = path.join(tmp, 'yt-timeline.log');
  const fakeYtFile = path.join(tmp, 'fake-yt-dlp.mjs');
  fs.writeFileSync(fakeYtFile, [
    "import fs from 'node:fs';",
    `const log = ${JSON.stringify(ytLog)};`,
    "const args = process.argv.slice(2);",
    "const getOpt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };",
    "const url = args[args.length - 1];",
    "const tag = (url.split('v=')[1] || url.split('/').pop()).slice(0, 20);",
    "const proxy = getOpt('--proxy') || 'none';",
    "const cookieFile = getOpt('--cookies');",
    "if (!cookieFile || !fs.existsSync(cookieFile)) { fs.appendFileSync(log, 'BAD_COOKIE_FILE ' + tag + '\\n'); process.exit(3); }",
    "const content = fs.readFileSync(cookieFile, 'utf8');",
    "if (!content.includes('SAPISID') || !content.includes('.youtube.com')) { fs.appendFileSync(log, 'BAD_COOKIE_CONTENT ' + tag + '\\n'); process.exit(4); }",
    "if (args.includes('-J')) {",
    "  fs.appendFileSync(log, 'PROBE ' + tag + ' PROXY=' + proxy + '\\n');",
    "  console.log(JSON.stringify({ title: 'YT Video ' + tag, formats: [{ format_id: '137', height: 1080, vcodec: 'avc1', ext: 'mp4' }, { format_id: '140', height: 0, vcodec: 'none', acodec: 'mp4a', ext: 'm4a' }] }));",
    "  process.exit(0);",
    "}",
    "fs.appendFileSync(log, 'START ' + tag + ' PROXY=' + proxy + ' ARGS=' + args.join(' ') + ' CFILE=' + cookieFile + '\\n');",
    "console.log('[download]  50.0% of 100.00MiB at    5.00MiB/s ETA 00:10');",
    "setTimeout(() => { fs.appendFileSync(log, 'END ' + tag + '\\n'); process.exit(0); }, 450);",
  ].join('\n'));

  const ytAdapter = createYtdlpAdapter({
    getBinSpec: () => ({ bin: process.execPath, prefixArgs: [fakeYtFile] }),
    getEnvInfo: () => ({ ffmpegInstalled: true }),
  });
  const postsYt = [];
  const ytRunner = new DownloadRunner({
    post: (m) => postsYt.push(m),
    getAdapter: () => ytAdapter,
  });

  const ytRes = await ytRunner.runBatch(
    [
      { id: 'yt1', url: 'https://www.youtube.com/watch?v=vid00000001' },
      { id: 'yt2', url: 'https://www.youtube.com/watch?v=vid00000002' },
    ],
    outDir,
    'SAPISID=yt-secret; SID=abc123',
    { platform: 'youtube', proxy: normalizeProxy('7890') }
  );
  assert.strictEqual(ytRes.okCount, 2, '两个 YouTube 任务应全部成功下载');

  const ytRawLines = fs.readFileSync(ytLog, 'utf8').trim().split('\n').filter(Boolean);
  assert.ok(!ytRawLines.some((l) => l.startsWith('BAD_COOKIE')), 'yt-dlp 运行时必须能读到有效的 cookies.txt 文件');
  const ytStarts = ytRawLines.filter((l) => l.startsWith('START '));
  assert.strictEqual(ytStarts.length, 2, '两个 YouTube 下载子进程各启动一次');
  for (const line of ytStarts) {
    assert.ok(line.includes('PROXY=http://127.0.0.1:7890'), '下载命令必须带上规范化后的 --proxy 参数');
    assert.ok(line.includes('-f bestvideo+bestaudio/best'), '有 ffmpeg 时应选最佳音视频合并格式');
    assert.ok(line.includes('--continue'), '必须带 --continue 支持 .part 断点续传');
    assert.ok(line.includes('--js-runtimes node'), '下载必须显式启用 node JS 运行时解 n 签名');
  }
  const ytProbes = ytRawLines.filter((l) => l.startsWith('PROBE '));
  assert.strictEqual(ytProbes.length, 2);
  assert.ok(ytProbes.every((l) => l.includes('PROXY=http://127.0.0.1:7890')), '格式探测也必须走同一代理');

  // 临时 cookies.txt 在任务完成后已被自动清理
  const usedCookieFiles = ytStarts.map((l) => (l.match(/CFILE=(.+)$/) || [])[1]);
  assert.ok(usedCookieFiles.length === 2 && usedCookieFiles.every((f) => f && !fs.existsSync(f)), '临时 Cookie 文件应在任务结束后删除');

  // YouTube 任务严格串行（第二个 START 行序在第一个 END 之后）
  const ytStartIdx = ytRawLines.map((l, i) => (l.startsWith('START ') ? i : -1)).filter((i) => i >= 0);
  const ytEndIdx = ytRawLines.map((l, i) => (l.startsWith('END ') ? i : -1)).filter((i) => i >= 0);
  assert.strictEqual(ytEndIdx.length, 2);
  assert.ok(ytStartIdx[1] > ytEndIdx[0], '第二个 YouTube 任务必须在第一个结束后才开始（行序验证严格串行）');

  // YouTube 暂停与继续（走同一串行内核）
  const pYt = ytRunner.runRetry('ytp', 'https://www.youtube.com/watch?v=viddQw4w9WgXcQ', outDir, 'SAPISID=yt-secret', { platform: 'youtube', proxy: '' });
  await new Promise((r) => setTimeout(r, 220)); // 等 -J 探测完成并进入下载
  ytRunner.pause('ytp');
  assert.strictEqual(await pYt, 'paused', '运行中的 YouTube 任务暂停应返回 paused');
  const resYtAgain = await ytRunner.runRetry('ytp', 'https://www.youtube.com/watch?v=viddQw4w9WgXcQ', outDir, 'SAPISID=yt-secret', { platform: 'youtube', proxy: '' });
  assert.strictEqual(resYtAgain, 'done', '继续 YouTube 任务应能重新入队并下载完成');
  assert.ok(postsYt.some((m) => m.type === 'itemStatus' && m.platform === 'youtube' && m.status === 'paused'));

  console.log(`serial-queue.test.js: all passed（串行并发=1，取消/清空/暂停续传/关机 pauseAll，YouTube yt-dlp 代理/Cookie/串行/暂停全部验证通过）`);
}

main().catch((e) => { console.error(e); process.exit(1); });
