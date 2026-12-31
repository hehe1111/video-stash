export const SECRET_KEY = 'bilibili.cookie';
export const BILI_URL = 'https://www.bilibili.com/';

/** 返回 Cookie 关键字段摘要（不泄露完整值） */
export function summarizeCookie(raw) {
  if (!raw) return { saved: false };
  const jar = {};
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    jar[k] = v;
  }
  const pick = (k) => (jar[k] ? `${jar[k].slice(0, 6)}…(${jar[k].length}字符)` : '❌ 缺失');
  return {
    saved: true,
    length: raw.length,
    SESSDATA: pick('SESSDATA'),
    bili_jct: pick('bili_jct'),
    DedeUserID: jar.DedeUserID || '❌ 缺失',
    hasSessdata: Boolean(jar.SESSDATA),
  };
}

export async function verifyCookie(cookie) {
  const res = await fetch('https://api.bilibili.com/x/web-interface/nav', {
    headers: {
      Cookie: cookie,
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Referer: 'https://www.bilibili.com/',
    },
  });
  return res.json();
}

/** 封装 VS Code SecretStorage 读写（支持按平台传入不同 secret key，互不覆盖） */
export function createCookieStore(secrets, secretKey = SECRET_KEY) {
  return {
    async getRaw() {
      return secrets.get(secretKey);
    },
    async saveRaw(cookie) {
      await secrets.store(secretKey, cookie.trim());
    },
    async clear() {
      await secrets.delete(secretKey);
    },
  };
}
