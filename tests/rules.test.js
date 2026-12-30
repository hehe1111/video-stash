/**
 * rules.js 纯函数单元测试（ES Module）：node tests/rules.test.js
 */
import assert from 'node:assert/strict';
import * as rules from '../src/webview/rules.js';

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

console.log('rules.test.js (ESM): all unit tests passed');
