'use strict';

const { ReaderError } = require('./errors');
const { request, parseJson, checkStatus, API_HOST, SITE, USER_AGENT, SIGN_PLATFORM } = require('./network');
const { parseCookieInput, isXhsDomain } = require('./cookies');
const sign = require('./vendor/sign');
const API_HOSTNAME = new URL(API_HOST).hostname;

function cookieDomainMatchesApi(domain) {
  const normalized = domain.replace(/^\./, '').toLowerCase();
  return isXhsDomain(domain) && (API_HOSTNAME === normalized || API_HOSTNAME.endsWith('.' + normalized));
}

function splitSetCookie(header) {
  if (typeof header !== 'string') return [];
  const cookies = [];
  let start = 0;
  let quoted = false;
  for (let i = 0; i < header.length; i++) {
    if (quoted && header[i] === '\\') { i++; continue; }
    if (header[i] === '"') quoted = !quoted;
    // A comma is a boundary only when followed by a new cookie pair,
    // not the weekday/date comma in an Expires attribute.
    if (!quoted && header[i] === ',' && /^\s*[!#$%&'*+.^_`|~0-9A-Za-z-]+\s*=/.test(header.slice(i + 1))) {
      cookies.push(header.slice(start, i));
      start = i + 1;
    }
  }
  cookies.push(header.slice(start));
  return cookies;
}

class QrLoginSession {
  constructor(onEvent, onSuccess, { fetchImpl = fetch, pollMs = 2000, now = Date.now } = {}) {
    this.onEvent = onEvent;
    this.onSuccess = onSuccess;
    this.fetchImpl = fetchImpl;
    this.pollMs = pollMs;
    this.now = now;
    this.controller = new AbortController();
    this.jar = new Map();
    this.timer = undefined;
    this.disposed = false;
  }

  async start() {
    const a1 = sign.generateA1();
    this.jar.set('a1', a1);
    this.jar.set('webId', sign.md5hex(a1));
    this.deadline = this.now() + 5 * 60 * 1000;
    await this.createQr();
    if (!this.disposed) this.schedule();
  }

  emit(data) {
    if (!this.disposed) this.onEvent(data);
  }

  cookieHeader() {
    return [...this.jar].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  harvest(headers) {
    const native = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
    const cookies = native.length ? native.flatMap(splitSetCookie) : splitSetCookie(headers.get?.('set-cookie'));
    for (const cookie of cookies) {
      const [pair, ...attributes] = cookie.split(';');
      const parsed = attributes.map(attribute => {
        const eq = attribute.indexOf('=');
        return [attribute.slice(0, eq < 0 ? undefined : eq).trim().toLowerCase(),
          eq < 0 ? '' : attribute.slice(eq + 1).trim()];
      });
      if (parsed.some(([name, value]) => name === 'domain' && !cookieDomainMatchesApi(value))) continue;
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!/^[A-Za-z0-9_-]+$/.test(name) || /[\x00-\x20\x7f;,]/.test(value)) continue;
      const maxAge = parsed.filter(([name, value]) => name === 'max-age' && /^-?\d+$/.test(value)).at(-1)?.[1];
      const expires = parsed.filter(([name, value]) => name === 'expires' && Number.isFinite(Date.parse(value))).at(-1)?.[1];
      const deleted = maxAge !== undefined ? Number(maxAge) <= 0
        : expires !== undefined && Date.parse(expires) <= this.now();
      if (deleted) this.jar.delete(name);
      else this.jar.set(name, value);
    }
  }

  async api(method, path, payload) {
    const { response, text } = await request(
      method === 'GET' ? sign.buildSignedUrl(API_HOST, path, payload) : API_HOST + path,
      {
        method, signal: this.controller.signal,
        headers: {
          ...sign.signHeaders(method, path, this.jar.get('a1'), payload, 'xys', SIGN_PLATFORM),
          'user-agent': USER_AGENT, origin: SITE, referer: SITE + '/',
          cookie: this.cookieHeader(),
          ...(method === 'POST' ? { 'content-type': 'application/json;charset=UTF-8' } : {}),
        },
        ...(method === 'POST' ? { body: sign.buildSignedBody(payload) } : {}),
      }, this.fetchImpl,
    );
    if (response.status === 406) throw new ReaderError('扫码签名已变化，请改用官方网页登录并手动导入 Cookie。', 'sign');
    if (response.status === 471) throw new ReaderError('账号需要额外安全验证，请在官方网页完成登录后手动导入 Cookie。', 'rate');
    checkStatus(response.status);
    if (this.disposed) throw new ReaderError('扫码已取消。', 'network');
    this.harvest(response.headers);
    const json = parseJson(text);
    if (json?.code !== 0 || !json.data) throw new ReaderError('扫码接口暂不可用，请重新获取二维码或改用手动登录。', 'sign');
    return json.data;
  }

  async createQr() {
    const qr = await this.api('POST', '/api/sns/web/v1/login/qrcode/create', { qr_type: 1 });
    if (this.disposed) return;
    if (typeof qr.qr_id !== 'string' || typeof qr.code !== 'string' || typeof qr.url !== 'string') {
      throw new ReaderError('扫码响应格式已变化，请改用手动登录。', 'sign');
    }
    let url;
    try { url = new URL(qr.url); } catch { throw new ReaderError('二维码链接无效。', 'sign'); }
    if (url.protocol !== 'https:' || !isXhsDomain(url.hostname) || url.username || url.password || url.href.length > 4096) {
      throw new ReaderError('已阻止非小红书登录二维码。', 'sign');
    }
    this.qr = qr;
    this.createdAt = this.now();
    this.scanned = false;
    this.emit({ status: 'waiting', qr: url.href, message: '请用小红书 App 扫码，并在手机上确认。' });
  }

  schedule() {
    if (!this.disposed) this.timer = setTimeout(() => void this.tick(), this.pollMs);
  }

  async tick() {
    if (this.disposed) return;
    try {
      if (this.now() >= this.deadline) throw new ReaderError('扫码等待超时，请重新获取二维码。', 'network');
      if (this.now() - this.createdAt > 90000) {
        await this.createQr();
      } else {
        const data = await this.api('GET', '/api/sns/web/v1/login/qrcode/status', {
          qr_id: this.qr.qr_id, code: this.qr.code,
        });
        if (this.disposed) return;
        const status = Number(data.code_status);
        if (status === 1 && !this.scanned) {
          this.scanned = true;
          this.emit({ status: 'scanned', message: '已扫码，请在手机上确认登录。' });
        }
        if (status === 2) {
          const { header } = parseCookieInput(this.cookieHeader());
          await this.onSuccess(header);
          this.dispose();
          return;
        }
      }
      this.schedule();
    } catch (error) {
      if (!this.disposed) {
        this.emit({ status: 'error', message: error instanceof ReaderError ? error.message : '扫码未能完成，请重试。' });
        this.dispose();
      }
    }
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.timer);
    this.controller.abort();
    this.jar.clear();
  }
}

module.exports = { QrLoginSession };
