'use strict';

const { ReaderError } = require('./errors');
const COOKIE_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

function isXhsDomain(domain) {
  return /^(?:[a-z0-9-]+\.)*xiaohongshu\.com$/i.test(domain.replace(/^\./, ''));
}

function parseCookieInput(input) {
  if (typeof input !== 'string' || !input.trim() || input.length > 65536) {
    throw new ReaderError('请输入有效的 Cookie，长度不能超过 64 KiB。', 'cookie');
  }
  const text = input.trim().replace(/^cookie\s*:\s*/i, '');
  let pairs;
  if (text.startsWith('[') || text.startsWith('{')) {
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      throw new ReaderError('Cookie JSON 格式不正确。', 'cookie');
    }
    const entries = Array.isArray(value) ? value : [value];
    pairs = entries.filter(entry => entry && typeof entry === 'object' &&
      (!entry.domain || (typeof entry.domain === 'string' && isXhsDomain(entry.domain))))
      .map(entry => [entry.name, entry.value]);
  } else {
    pairs = text.split(';').filter(part => part.trim()).map(part => {
      const eq = part.indexOf('=');
      return eq > 0 ? [part.slice(0, eq).trim(), part.slice(eq + 1).trim()] : ['', ''];
    });
  }
  const cookies = new Map();
  for (const [name, value] of pairs) {
    if (typeof name !== 'string' || !COOKIE_NAME.test(name) ||
        typeof value !== 'string' || /[\x00-\x20\x7f;,]/.test(value)) {
      throw new ReaderError('Cookie 包含无效名称或值，请重新复制请求头。', 'cookie');
    }
    cookies.set(name, value);
  }
  if (!cookies.get('web_session') || !cookies.get('a1')) {
    throw new ReaderError('登录需要完整 Cookie（包含 a1 和 web_session）。', 'cookie');
  }
  return {
    header: [...cookies].map(([name, value]) => `${name}=${value}`).join('; '),
    names: [...cookies.keys()],
  };
}

module.exports = { parseCookieInput, isXhsDomain };
