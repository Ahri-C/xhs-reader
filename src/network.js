'use strict';

const { ReaderError } = require('./errors');
const MAX_BODY = 8 * 1024 * 1024;
const API_HOST = 'https://edith.xiaohongshu.com';
const SITE = 'https://www.xiaohongshu.com';
function platformIdentity(platform = process.platform) {
  const profiles = {
    darwin: ['Mac OS X', 'Macintosh; Intel Mac OS X 10_15_7'],
    win32: ['Windows', 'Windows NT 10.0'],
    linux: ['Linux', 'X11; Linux'],
  };
  const [signPlatform, osToken] = Object.hasOwn(profiles, platform) ? profiles[platform] : ['Unknown', 'Unknown'];
  // Select the host OS family. Chromium's fixed macOS compatibility token also
  // applies to Apple Silicon; its Intel/10_15_7 portions are not hardware/version probes.
  // https://www.chromium.org/updates/ua-reduction/
  // Keep the existing browser compatibility tokens; this is not a browser version probe.
  return {
    signPlatform,
    userAgent: `Mozilla/5.0 (${osToken}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36`,
  };
}
const { userAgent: USER_AGENT, signPlatform: SIGN_PLATFORM } = platformIdentity();

function cancelStream(stream) {
  // Cancellation is best-effort: a failing or stalled source must not hide
  // the original error or keep a cancelled request pending.
  try { stream?.cancel()?.catch(() => {}); } catch {}
}

// Bound the wait even when an injected fetch/stream ignores abort or cancel.
async function withAbort(pending, signal) {
  let abort;
  const cancelled = new Promise((resolve, reject) => {
    abort = () => reject(new Error('aborted'));
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
  try {
    return await Promise.race([pending, cancelled]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

async function readBody(response, signal) {
  let reader;
  let complete = false;
  let cancelled = false;
  const cancel = () => {
    if (cancelled || !response.body) return;
    cancelled = true;
    cancelStream(reader ?? response.body);
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    if (signal.aborted) throw new Error('aborted');
    if (Number(response.headers.get('content-length')) > MAX_BODY) {
      throw new ReaderError('响应内容过大，已停止读取。', 'network');
    }
    if (!response.body) {
      complete = true;
      return '';
    }
    reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await withAbort(reader.read(), signal);
      if (signal.aborted) throw new Error('aborted');
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) {
        throw new ReaderError('响应内容过大，已停止读取。', 'network');
      }
      chunks.push(Buffer.from(value));
    }
    complete = true;
    return Buffer.concat(chunks).toString('utf8');
  } finally {
    if (!complete) cancel();
    signal.removeEventListener('abort', cancel);
    reader?.releaseLock();
  }
}

async function request(url, options = {}, fetchImpl = fetch) {
  const target = new URL(url);
  if (![API_HOST, SITE].includes(target.origin) || target.username || target.password) {
    throw new ReaderError('已阻止非小红书站点的请求。', 'input');
  }
  const controller = new AbortController();
  const upstream = options.signal;
  let abortKind;
  const abort = kind => {
    if (!controller.signal.aborted) {
      abortKind = kind;
      controller.abort();
    }
  };
  const abortUpstream = () => abort('cancel');
  if (upstream?.aborted) abortUpstream();
  upstream?.addEventListener('abort', abortUpstream, { once: true });
  const timer = setTimeout(() => abort('timeout'), 15000);
  try {
    if (controller.signal.aborted) throw new Error('aborted');
    const pending = Promise.resolve(fetchImpl(target.href, {
      ...options,
      redirect: 'error',
      signal: controller.signal,
    })).then(response => {
      if (controller.signal.aborted) {
        cancelStream(response.body);
        throw new Error('aborted');
      }
      return response;
    });
    const response = await withAbort(pending, controller.signal);
    if (response.status >= 400) {
      // Callers classify or retry these statuses without using their bodies.
      cancelStream(response.body);
      if (controller.signal.aborted) throw new Error('aborted');
      controller.abort();
      return { response, text: '' };
    }
    const text = await readBody(response, controller.signal);
    return { response, text };
  } catch (error) {
    const aborted = controller.signal.aborted;
    controller.abort();
    if (error instanceof ReaderError) throw error;
    if (aborted) {
      throw new ReaderError(abortKind === 'cancel' ? '请求已取消。' : '请求超时，请稍后重试。', 'network');
    }
    throw new ReaderError('网络请求失败，请检查网络连接。', 'network');
  } finally {
    clearTimeout(timer);
    upstream?.removeEventListener('abort', abortUpstream);
  }
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new ReaderError('接口响应格式已变化，请用浏览器查看。', 'sign');
  }
}

function checkStatus(status) {
  if (status === 429 || status === 471) {
    throw new ReaderError('小红书要求限流或安全验证，请暂停并在官方网页处理。', 'rate');
  }
  if (status === 401 || status === 403) {
    throw new ReaderError('登录已失效，请重新登录。', 'cookie');
  }
  if (status >= 400) throw new ReaderError(`请求失败（HTTP ${status}）。`, 'network');
}

module.exports = { request, parseJson, checkStatus, API_HOST, SITE, USER_AGENT, SIGN_PLATFORM, platformIdentity };
