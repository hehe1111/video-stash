/**
 * rules.js 纯函数单元测试（ES Module）：node tests/rules.test.js
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as rules from '../src/webview/rules.js';
import { setLang, getLang, t, getDictKeyMap } from '../src/shared/i18n.js';
import { renderLauncherHtml } from '../src/extension/launcher-html.js';

// 1. B 站链接合法性
assert.strictEqual(rules.isValidBiliUrl('https://www.bilibili.com/video/BV19uW76YE7B'), true);
assert.strictEqual(rules.isValidBiliUrl('  https://bilibili.com/video/BV1xx411c7mD?p=2  '), true);
assert.strictEqual(rules.isValidBiliUrl('https://www.bilibili.com/video/av12345'), true);
assert.strictEqual(rules.isValidBiliUrl('https://www.bilibili.com/video/AV678'), true);
assert.strictEqual(rules.isValidBiliUrl('https://b23.tv/a1b2c3'), true);
assert.strictEqual(rules.isValidBiliUrl('https://example.com/video/BV19uW76YE7B'), false);
assert.strictEqual(rules.isValidBiliUrl(''), false);
assert.strictEqual(rules.isValidBiliUrl('not a url'), false);

// 同一行挤多个链接（空格分隔）判为非法
assert.strictEqual(rules.isValidBiliUrl('https://www.bilibili.com/video/BV19uW76YE7B https://www.bilibili.com/video/BV1LBkYzyEiL'), false);

// parseLinkInput 多行切分与空行忽略
assert.deepStrictEqual(
  rules.parseLinkInput('https://www.bilibili.com/video/BV19uW76YE7B\r\n\r\n  https://www.bilibili.com/video/BV1LBkYzyEiL  \n\nhttps://www.bilibili.com/video/BV1x1CgzeEjC'),
  [
    'https://www.bilibili.com/video/BV19uW76YE7B',
    'https://www.bilibili.com/video/BV1LBkYzyEiL',
    'https://www.bilibili.com/video/BV1x1CgzeEjC',
  ]
);
assert.deepStrictEqual(rules.parseLinkInput('\n\n  \n'), []);
assert.deepStrictEqual(rules.parseLinkInput('https://www.bilibili.com/video/BV19uW76YE7B https://www.bilibili.com/video/BV1LBkYzyEiL'), [
  'https://www.bilibili.com/video/BV19uW76YE7B https://www.bilibili.com/video/BV1LBkYzyEiL',
]);

// dedupeLinks：本次内部重复 + 与队列已有重复都去掉，规范化末尾斜杠
const d1 = rules.dedupeLinks(
  ['https://www.bilibili.com/video/BV19uW76YE7B', 'https://b23.tv/abc', 'https://b23.tv/abc/'],
  ['https://www.bilibili.com/video/BV19uW76YE7B/']
);
assert.deepStrictEqual(d1.toAdd, ['https://b23.tv/abc']);
assert.strictEqual(d1.hasDuplicate, true);

const d2 = rules.dedupeLinks(['https://b23.tv/xyz'], []);
assert.deepStrictEqual(d2.toAdd, ['https://b23.tv/xyz']);
assert.strictEqual(d2.hasDuplicate, false);

// 2. 粘贴 Cookie 门槛
assert.strictEqual(rules.isPasteCookieReady('SESSDATA=' + 'a'.repeat(20)), true);
assert.strictEqual(rules.isPasteCookieReady('short=1'), false);

// 3. 链接视图派生：空、合法、非法、重复
const emptyRes = rules.computeLinksView([], { envOk: true, busy: false, locked: false });
assert.strictEqual(emptyRes.canDownload, false);

const oneValid = rules.computeLinksView(
  [{ id: 'r1', value: 'https://www.bilibili.com/video/BV19uW76YE7B', errorShown: false }],
  { envOk: true, busy: false, locked: false }
);
assert.strictEqual(oneValid.canDownload, true);
assert.strictEqual(oneValid.views[0].errorText, '');

// 队列只读后：非法链接入队即标红（不依赖 blur）
const badItemRes = rules.computeLinksView(
  [{ id: 'r1', value: 'bad-link', errorShown: false }],
  { envOk: true, busy: false, locked: false }
);
assert.strictEqual(badItemRes.views[0].errorText, '非法 B 站视频链接');
assert.strictEqual(badItemRes.canDownload, false);

const dup = rules.computeLinksView(
  [
    { id: 'r1', value: 'https://b23.tv/abc', errorShown: false },
    { id: 'r2', value: 'https://b23.tv/abc/', errorShown: false },
  ],
  { envOk: true, busy: false, locked: false }
);
assert.strictEqual(dup.views[0].errorText, '');
assert.strictEqual(dup.views[1].errorText, '存在重复链接');
assert.strictEqual(dup.canDownload, false);

// 5. YouTube 链接合法性（watch / youtu.be / shorts）与平台隔离
assert.strictEqual(rules.isValidYoutubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), true);
assert.strictEqual(rules.isValidYoutubeUrl('https://youtu.be/dQw4w9WgXcQ'), true);
assert.strictEqual(rules.isValidYoutubeUrl('https://www.youtube.com/shorts/abc123XYZ_-'), true);
assert.strictEqual(rules.isValidYoutubeUrl('https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RDAMVM'), true);
assert.strictEqual(rules.isValidYoutubeUrl('https://www.bilibili.com/video/BV19uW76YE7B'), false);
assert.strictEqual(rules.isValidYoutubeUrl('https://www.youtube.com/playlist?list=PL123'), false);
assert.strictEqual(rules.isValidYoutubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ https://youtu.be/x'), false);
assert.strictEqual(rules.isValidYoutubeUrl(''), false);

assert.strictEqual(rules.isValidUrlForPlatform('https://youtu.be/dQw4w9WgXcQ', 'youtube'), true);
assert.strictEqual(rules.isValidUrlForPlatform('https://youtu.be/dQw4w9WgXcQ', 'bilibili'), false);

const ytView = rules.computeLinksView(
  [
    { id: 'y1', value: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
    { id: 'y2', value: 'https://www.bilibili.com/video/BV19uW76YE7B' },
  ],
  { platform: 'youtube', envOk: true, busy: false }
);
assert.strictEqual(ytView.views[0].errorText, '');
assert.strictEqual(ytView.views[1].errorText, '非法 YouTube 视频链接');
assert.strictEqual(ytView.canDownload, false);

// 6. YouTube 环境行格式化与验证文本
const ytEnv = { pythonInstalled: true, pythonVersion: 'Python 3.13.0', ytDlpInstalled: true, ytDlpVersion: '2026.12.12', ffmpegInstalled: true, ffmpegVersion: '2024-11-28' };
assert.strictEqual(rules.formatEnvOk('youtube', ytEnv), true);
assert.strictEqual(rules.formatEnvOk('youtube', { pythonInstalled: true, ytDlpInstalled: false }), false);
assert.deepStrictEqual(rules.formatEnvRow1('youtube', ytEnv), { text: 'Python 3.13.0', tone: 'ok' });
assert.deepStrictEqual(rules.formatEnvRow2('youtube', ytEnv), { text: '2026.12.12', tone: 'ok' });
assert.strictEqual(rules.formatEnvFfmpegLine(ytEnv).tone, 'ok');
assert.strictEqual(rules.formatEnvFfmpegLine({ ffmpegInstalled: false }).tone, 'err');
assert.strictEqual(rules.formatVerifyResultText({ data: { platform: 'youtube', ok: true, detail: 'LOGGED_IN=true' } }).tone, 'ok');

// 7. 国际化（中英双语，默认中文）键完整性与英文规则文案
const { zh: zhKeys, en: enKeys } = getDictKeyMap();
assert.deepStrictEqual([...zhKeys].sort(), [...enKeys].sort(), '中英文典键集合必须完全一致');

// 源码所有字面量 t('...') 键都必须在字典中注册（防漏键回退裸 key）
const srcFiles = ['webview.js', 'src/webview/rules.js', 'src/webview/components.js', 'src/webview/dom.js', 'src/extension/panel-controller.js', 'src/extension/cdp-login.js', 'src/extension/download-runner.js', 'src/extension/updater.js', 'src/extension/adapters/lux-adapter.js', 'src/extension/adapters/ytdlp-adapter.js'];
for (const rel of srcFiles) {
  const code = fs.readFileSync(path.resolve(rel), 'utf8');
  for (const m of code.matchAll(/\bt\(\s*['"]([A-Za-z0-9._]+)['"]/g)) {
    assert.ok(zhKeys.includes(m[1]), `缺少中文字典键 ${m[1]}（来自 ${rel}）`);
    assert.ok(enKeys.includes(m[1]), `缺少英文字典键 ${m[1]}（来自 ${rel}）`);
  }
}

setLang('en');
assert.strictEqual(getDictKeyMap().zh.length > 100, true);
assert.strictEqual(t('rule.invalidBili'), 'Invalid Bilibili video URL');
assert.strictEqual(t('ui.startDownload'), 'Start Download');
assert.strictEqual(t('ui.taskCount', { n: 3 }), '3 tasks');
assert.strictEqual(rules.computeLinksView([{ id: 'x', value: 'bad' }], { platform: 'bilibili', envOk: true, busy: false }).views[0].errorText, 'Invalid Bilibili video URL');
assert.deepStrictEqual(rules.formatVerifyLine({ tested: true, ok: true }), { text: 'Logged in · Verified', tone: 'ok' });
setLang('zh'); // 恢复默认中文，不影响其他测试
assert.strictEqual(rules.formatVerifyLine({ tested: true, ok: true }).text, '已登录 · 验证有效');

// 8. 左侧活动栏启动页：含打开按钮与双平台文案，不含 B 站专属标题，语言切换正确且不改变全局语言
const zhLaunch = renderLauncherHtml({ lang: 'zh', nonce: 't1' });
const enLaunch = renderLauncherHtml({ lang: 'en', nonce: 't2' });
assert.ok(zhLaunch.includes('id="openPanelBtn"') && zhLaunch.includes('打开 / 定位下载面板'));
assert.ok(zhLaunch.includes('B 站 + YouTube 双平台视频下载') && !zhLaunch.includes('B 站 Cookie'));
assert.ok(enLaunch.includes('Open / Focus Download Panel') && enLaunch.includes('Bilibili & YouTube Video Downloader'));
assert.strictEqual(getLang(), 'zh');

console.log('rules.test.js (ESM): all unit tests passed');
