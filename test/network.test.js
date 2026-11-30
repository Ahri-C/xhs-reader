'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { getEventListeners } = require('node:events');
const { request, platformIdentity, USER_AGENT, SIGN_PLATFORM } = require('../src/network');
const HOST = 'https://edith.xiaohongshu.com';
const MAX_BODY = 8 * 1024 * 1024;

function requestTimers(t) {
  const pending = new Map();
  let next = 0;
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    assert.equal(delay, 15000);
    const id = ++next;
    pending.set(id, callback);
    return id;
  });
  t.mock.method(globalThis, 'clearTimeout', id => pending.delete(id));
  return {
    pending,
    advance() {
      for (const [id, callback] of [...pending]) { pending.delete(id); callback(); }
    },
  };
}

test('request identity selects the host OS family and preserves recognizable browser compatibility tokens', () => {
  for (const [platform, signPlatform, token] of [
    ['darwin', 'Mac OS X', 'Macintosh; Intel Mac OS X 10_15_7'],
    ['win32', 'Windows', 'Windows NT 10.0'],
    ['linux', 'Linux', 'X11; Linux'],
    ['unsupported', 'Unknown', 'Unknown'],
  ]) {
    const identity = platformIdentity(platform);
    assert.equal(identity.signPlatform, signPlatform);
    assert.ok(identity.userAgent.includes(`(${token})`));
    if (platform !== 'win32') assert.equal(identity.userAgent.includes('Windows'), false);
    if (platform === 'darwin') assert.match(identity.userAgent, /^Mozilla\/5\.0 \(Macintosh; Intel Mac OS X 10_15_7\) AppleWebKit\/537\.36 \(KHTML, like Gecko\) Chrome\/\d+\.0\.0\.0 Safari\/537\.36$/);
    else assert.doesNotMatch(identity.userAgent, /Macintosh|Intel Mac OS X/);
  }
  assert.equal(USER_AGENT, platformIdentity(process.platform).userAgent);
  assert.equal(SIGN_PLATFORM, platformIdentity(process.platform).signPlatform);
});

test('foreign hosts are blocked before fetch sees credentials', async () => {
  let called = false;
  await assert.rejects(request('https://evil.test', { headers: { cookie: 'fake' } }, async () => { called = true; }),
    error => error.kind === 'input');
  assert.equal(called, false);
});

test('redirects are not followed and response body is decoded', async () => {
  const result = await request('https://www.xiaohongshu.com/explore', {}, async (url, options) => {
    assert.equal(options.redirect, 'error');
    return new Response('中文正文');
  });
  assert.equal(result.text, '中文正文');
});

for (const status of [401, 429, 406]) {
  for (const oversized of [false, true]) {
    test(`HTTP ${status} returns without reading its ${oversized ? 'oversized' : 'stalled'} body`, async t => {
      const timers = requestTimers(t);
      const controller = new AbortController();
      let cancelled = false;
      let reads = 0;
      let signal;
      const response = new Response(new ReadableStream({
        pull() { reads++; return new Promise(() => {}); },
        cancel() { cancelled = true; return new Promise(() => {}); },
      }, { highWaterMark: 0 }), { status, headers: oversized ? { 'content-length': String(MAX_BODY + 1) } : {} });
      const result = await request(HOST, { signal: controller.signal }, async (url, options) => {
        signal = options.signal;
        return response;
      });
      assert.equal(result.response, response);
      assert.equal(result.text, '');
      assert.equal(reads, 0);
      assert.equal(cancelled, true);
      assert.equal(response.body.locked, false);
      assert.equal(signal.aborted, true);
      assert.equal(timers.pending.size, 0);
      assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
      assert.equal(getEventListeners(signal, 'abort').length, 0);
    });
  }
}

for (const reason of ['cancel', 'timeout']) {
  test(`HTTP error cleanup preserves an upstream ${reason} during body cancellation`, async t => {
    const timers = requestTimers(t);
    const controller = new AbortController();
    const response = new Response(new ReadableStream({
      cancel() {
        if (reason === 'cancel') controller.abort();
        else timers.advance();
      },
    }, { highWaterMark: 0 }), { status: 429 });
    await assert.rejects(request(HOST, { signal: controller.signal }, async () => response),
      error => error.message === (reason === 'cancel' ? '请求已取消。' : '请求超时，请稍后重试。'));
    assert.equal(timers.pending.size, 0);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  });
}

for (const advertised of [true, false]) {
  test(`${advertised ? 'advertised' : 'streaming'} oversized body is cancelled, unlocked and aborted`, async () => {
    let cancelled = 0;
    let reads = 0;
    let signal;
    const response = new Response(new ReadableStream({
      pull(controller) {
        reads++;
        controller.enqueue(Buffer.alloc(MAX_BODY + 1));
      },
      cancel() { cancelled++; },
    }, { highWaterMark: 0 }), advertised ? { headers: { 'content-length': String(MAX_BODY + 1) } } : {});
    await assert.rejects(request(HOST, {}, async (url, options) => {
      signal = options.signal;
      return response;
    }), error => error.kind === 'network' && error.message.includes('过大'));
    assert.equal(cancelled, 1);
    assert.equal(reads, advertised ? 0 : 1);
    assert.equal(response.body.locked, false);
    assert.equal(signal.aborted, true);
  });
}

for (const cancellation of ['rejects', 'stalls', 'throws']) {
  test(`body cleanup that ${cancellation} does not mask or delay the size error`, async () => {
    let cancelled = false;
    const body = {
      cancel() {
        cancelled = true;
        if (cancellation === 'throws') throw new Error('web_session=secret');
        return cancellation === 'rejects' ? Promise.reject(new Error('secret')) : new Promise(() => {});
      },
    };
    await assert.rejects(request(HOST, {}, async () => ({
      headers: new Headers({ 'content-length': String(MAX_BODY + 1) }), body,
    })), error => error.kind === 'network' && error.message.includes('过大'));
    assert.equal(cancelled, true);
  });
}

test('a read failure still attempts cancellation and releases the reader', async () => {
  let cancelled = false;
  let released = false;
  let signal;
  const reader = {
    async read() { throw new Error('web_session=secret'); },
    cancel() { cancelled = true; return Promise.reject(new Error('cleanup failed')); },
    releaseLock() { released = true; },
  };
  await assert.rejects(request(HOST, {}, async (url, options) => {
    signal = options.signal;
    return { headers: new Headers(), body: { getReader: () => reader } };
  }), error => error.kind === 'network' && !error.message.includes('secret'));
  assert.equal(cancelled, true);
  assert.equal(released, true);
  assert.equal(signal.aborted, true);
});

test('failure while inspecting response headers cancels an unread body', async () => {
  let cancelled = false;
  const body = new ReadableStream({ cancel() { cancelled = true; } }, { highWaterMark: 0 });
  await assert.rejects(request(HOST, {}, async () => ({
    headers: { get() { throw new Error('invalid headers'); } }, body,
  })), error => error.kind === 'network');
  assert.equal(cancelled, true);
  assert.equal(body.locked, false);
});

test('body at the exact size limit completes without cancellation or abort', async () => {
  let cancelled = false;
  let signal;
  let sent = false;
  const response = new Response(new ReadableStream({
    pull(controller) {
      if (!sent) { sent = true; controller.enqueue(Buffer.alloc(MAX_BODY, 97)); }
      else controller.close();
    },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 }), { headers: { 'content-length': String(MAX_BODY) } });
  const { text } = await request(HOST, {}, async (url, options) => {
    signal = options.signal;
    return response;
  });
  assert.equal(text.length, MAX_BODY);
  assert.equal(cancelled, false);
  assert.equal(signal.aborted, false);
  assert.equal(response.body.locked, false);
});

test('cancellation propagates to the active fetch', async () => {
  const controller = new AbortController();
  const pending = request('https://edith.xiaohongshu.com', { signal: controller.signal }, async (url, options) => {
    return new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
  });
  controller.abort();
  await assert.rejects(pending, error => error.message === '请求已取消。');
});

test('already cancelled requests do not invoke fetch', async () => {
  const controller = new AbortController();
  controller.abort();
  let called = false;
  await assert.rejects(request(HOST, { signal: controller.signal }, async () => {
    called = true;
    return new Response('late');
  }), error => error.message === '请求已取消。');
  assert.equal(called, false);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

for (const failure of [false, true]) {
  test(`request ${failure ? 'failure redacts errors and' : 'success'} clears timeout and abort listeners`, async t => {
    const timers = requestTimers(t);
    const controller = new AbortController();
    let signal;
    const pending = request(HOST, { signal: controller.signal }, async (url, options) => {
      signal = options.signal;
      assert.equal(getEventListeners(controller.signal, 'abort').length, 1);
      if (failure) throw new Error('web_session=do-not-display');
      return new Response('ok');
    });
    if (failure) await assert.rejects(pending, error => error.kind === 'network' && !error.message.includes('web_session'));
    else assert.equal((await pending).text, 'ok');
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    assert.equal(getEventListeners(signal, 'abort').length, 0);
    assert.equal(timers.pending.size, 0);
    timers.advance();
    assert.equal(signal.aborted, failure);
    controller.abort();
    assert.equal(signal.aborted, failure);
  });
}

for (const reason of ['cancel', 'timeout']) {
  test(`${reason} stops a stalled response body and cleans up resources`, async t => {
    const timers = requestTimers(t);
    const controller = new AbortController();
    let ready;
    const started = new Promise(resolve => { ready = resolve; });
    let cancelled = false;
    let signal;
    const response = new Response(new ReadableStream({
      pull() { ready(); },
      cancel() { cancelled = true; return new Promise(() => {}); },
    }, { highWaterMark: 0 }));
    const pending = request(HOST, { signal: controller.signal }, async (url, options) => {
      signal = options.signal;
      return response;
    });
    await started;
    if (reason === 'timeout') timers.advance();
    else controller.abort();
    await assert.rejects(pending, error => error.message === (reason === 'timeout' ? '请求超时，请稍后重试。' : '请求已取消。'));
    assert.equal(cancelled, true);
    assert.equal(signal.aborted, true);
    assert.equal(response.body.locked, false);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    assert.equal(getEventListeners(signal, 'abort').length, 0);
    assert.equal(timers.pending.size, 0);
  });
}

for (const reason of ['cancel', 'timeout']) {
  test(`${reason} discards and cancels a response returned after fetch ignored abort`, async t => {
    const timers = requestTimers(t);
    const controller = new AbortController();
    let resolve;
    let cancelled = false;
    const options = reason === 'cancel' ? { signal: controller.signal } : {};
    const pending = request(HOST, options, () => new Promise(done => { resolve = done; }));
    if (reason === 'timeout') timers.advance();
    else controller.abort();
    await assert.rejects(pending, error => error.message === (reason === 'timeout' ? '请求超时，请稍后重试。' : '请求已取消。'));
    const response = new Response(new ReadableStream({ cancel() { cancelled = true; } }, { highWaterMark: 0 }));
    resolve(response);
    await new Promise(done => setImmediate(done));
    assert.equal(cancelled, true);
    assert.equal(response.body.locked, false);
    assert.equal(timers.pending.size, 0);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  });
}

for (const reason of ['cancel', 'timeout']) {
  test(`${reason} bounds an uncooperative fetch and retains the first abort reason`, async t => {
    const timers = requestTimers(t);
    const controller = new AbortController();
    let signal;
    const pending = request(HOST, { signal: controller.signal }, (url, options) => {
      signal = options.signal;
      return new Promise(() => {});
    });
    if (reason === 'timeout') timers.advance();
    controller.abort();
    await assert.rejects(pending, error => error.message === (reason === 'timeout' ? '请求超时，请稍后重试。' : '请求已取消。'));
    assert.equal(signal.aborted, true);
    assert.equal(timers.pending.size, 0);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    assert.equal(getEventListeners(signal, 'abort').length, 0);
  });
}

test('cancellation bounds an uncooperative reader and releases its lock', async () => {
  const controller = new AbortController();
  let ready;
  const started = new Promise(resolve => { ready = resolve; });
  let cancelled = false;
  let released = false;
  const reader = {
    read() { ready(); return new Promise(() => {}); },
    cancel() { cancelled = true; return new Promise(() => {}); },
    releaseLock() { released = true; },
  };
  const pending = request(HOST, { signal: controller.signal }, async () => ({
    headers: new Headers(), body: { getReader: () => reader },
  }));
  await started;
  controller.abort();
  await assert.rejects(pending, error => error.message === '请求已取消。');
  assert.equal(cancelled, true);
  assert.equal(released, true);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

