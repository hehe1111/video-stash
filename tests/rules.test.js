/**
 * rules.js 纯函数单元测试（无需浏览器）：node tests/rules.test.js
 */
const assert = require('assert');
const rules = require('../src/webview/rules');

// 1. B 站链接合法性
assert.strictEqual(rules.isValidBiliUrl('https://www.bilibili.com/video/BV19uW76YE7B'), true);
assert.strictEqual(rules.isValidBiliUrl('  https://bilibili.com/video/BV1xx411c7mD?p=2  '), true);
assert.strictEqual(rules.isValidBiliUrl('https://www.bilibili.com/video/av12345'), true);
assert.strictEqual(rules.isValidBiliUrl('https://www.bilibili.com/video/AV678'), true);
assert.strictEqual(rules.isValidBiliUrl('https://b23.tv/a1b2c3'), true);
assert.strictEqual(rules.isValidBiliUrl('https://example.com/video/BV19uW76YE7B'), false);
assert.strictEqual(rules.isValidBiliUrl(''), false);
assert.strictEqual(rules.isValidBiliUrl('not a url'), false);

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

// 未失焦不标红；失焦后标红并保持
const unblurredBad = rules.computeLinksView(
  [{ id: 'r1', value: 'bad-link', errorShown: false }],
  { blurredId: null, envOk: true, busy: false, locked: false }
);
assert.strictEqual(unblurredBad.views[0].errorText, '');
const blurredBad = rules.computeLinksView(
  [{ id: 'r1', value: 'bad-link', errorShown: false }],
  { blurredId: 'r1', envOk: true, busy: false, locked: false }
);
assert.strictEqual(blurredBad.views[0].errorText, '非法 B 站视频链接');
assert.strictEqual(blurredBad.views[0].errorShown, true);

// 重复链接只标后面的项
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

console.log('rules.test.js: all unit tests passed');
