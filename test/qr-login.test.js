'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { QrLoginSession } = require('../src/qr-login');
const { USER_AGENT, SIGN_PLATFORM } = require('../src/network');
const { decodeSigningMetadata } = require('./helpers');

function response(data, options = {}) {
  return new Response(JSON.stringify({ code: 0, data }), options);
}

function legacyHeaders(cookies) {
  const headers = new Headers();
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  Object.defineProperty(headers, 'getSetCookie', { value: undefined });
  return headers;
}
const qr = { qr_id: 'qr123', code: 'code123', url: 'https://www.xiaohongshu.com/web-login/qrcode?code=code123' };

function session(fetchImpl, onSuccess = () => {}) {
  const events = [];
  const value = new QrLoginSession(event => events.push(event), onSuccess, { fetchImpl, pollMs: 1000000 });
  return { value, events };
}

async function start(value) {
  await value.start();
  clearTimeout(value.timer);
}

for (const legacy of [false, true]) {
  test(`QR login completes with ${legacy ? 'combined' : 'native'} Set-Cookie and retains only valid cookies`, async t => {
    let saved;
    const cookies = [
      'foreign=no; Domain=evil.test; Expires=Wed, 21 Oct 2099 07:28:00 GMT',
      'deleted=gone; Max-Age=0',
      'web_session=session; Domain=.xiaohongshu.com; Expires=Wed, 21 Oct 2099 07:28:00 GMT',
      'deviceId=device; Path=/; Secure',
    ];
    const { value, events } = session(async (url, options) => {
      assert.equal(options.headers['user-agent'], USER_AGENT);
      if (process.platform === 'darwin') assert.match(options.headers['user-agent'], /\(Macintosh; Intel Mac OS X 10_15_7\)/);
      assert.equal(decodeSigningMetadata(options.headers['x-s-common']).x2, SIGN_PLATFORM);
      assert.equal(decodeSigningMetadata(options.headers['x-s'].slice(4)).x2, SIGN_PLATFORM);
      if (url.includes('/create')) return response(qr, { headers: { 'set-cookie': 'deleted=before' } });
      const result = response({ code_status: 2 });
      const headers = legacy ? legacyHeaders(cookies) : new Headers();
      if (!legacy) for (const cookie of cookies) headers.append('set-cookie', cookie);
      Object.defineProperty(result, 'headers', { value: headers });
      return result;
    }, header => { saved = header; });
    t.after(() => value.dispose());
    await start(value);
    await value.tick();
    assert.match(saved, /web_session=session/);
    assert.match(saved, /a1=/);
    assert.match(saved, /deviceId=device/);
    assert.ok(!saved.includes('foreign='));
    assert.ok(!saved.includes('deleted='));
    assert.equal(events[0].status, 'waiting');
    assert.equal(events.at(-1).status, 'waiting');
    assert.equal(value.disposed, true);
    assert.equal(value.jar.size, 0);
  });
}

test('an empty replacement session cookie cannot authenticate using its stale value', async t => {
  let saved = false;
  const { value, events } = session(async url => {
    if (url.includes('/create')) return response(qr, { headers: { 'set-cookie': 'web_session=stale; Domain=.xiaohongshu.com' } });
    const result = response({ code_status: 2 });
    Object.defineProperty(result, 'headers', { value: legacyHeaders(['web_session=; Domain=.xiaohongshu.com']) });
    return result;
  }, () => { saved = true; });
  t.after(() => value.dispose());
  await start(value);
  await value.tick();
  assert.equal(saved, false);
  assert.equal(events.at(-1).status, 'error');
  assert.equal(value.disposed, true);
});

test('QR login with extra safety verification stops, without repeated polling', async () => {
  let calls = 0;
  const { value, events } = session(async url => {
    calls++;
    return url.includes('/create') ? response(qr) : new Response('', { status: 471 });
  });
  await start(value);
  await value.tick();
  await value.tick();
  assert.equal(calls, 2);
  assert.equal(events.at(-1).status, 'error');
  assert.ok(events.at(-1).message.includes('官方网页'));
});

test('QR payload cannot send the user to an unrelated host', async () => {
  const { value } = session(async () => response({ ...qr, url: 'https://evil.test/login' }));
  await assert.rejects(value.start(), error => error.kind === 'sign');
  value.dispose();
});

test('late QR creation after cancellation emits nothing', async () => {
  let resolve;
  const { value, events } = session(() => new Promise(done => { resolve = done; }));
  const pending = value.start();
  value.dispose();
  resolve(response(qr, { headers: { 'set-cookie': 'web_session=late; Domain=.xiaohongshu.com' } }));
  await assert.rejects(pending, error => error.message === '请求已取消。');
  assert.deepEqual(events, []);
  assert.equal(value.jar.size, 0);
});

for (const legacy of [false, true]) {
  test(`${legacy ? 'combined' : 'native'} Set-Cookie preserves domain and deletion boundaries`, t => {
    const { value } = session(async () => response(qr));
    t.after(() => value.dispose());
    value.now = () => Date.UTC(2026, 10, 4);
    for (const name of ['deleted', 'negative', 'expired', 'protected', 'session', 'emptied']) value.jar.set(name, 'before');
    const cookies = [
      'deleted=gone; Max-Age=0; Domain=.xiaohongshu.com',
      'negative=gone; Max-Age=-1',
      'expired=gone; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
      'future=kept; Expires=Wed, 21 Oct 2099 07:28:00 GMT',
      'session=current; Domain = .xiaohongshu.com; HttpOnly',
      'protected=gone; Domain=evil.test; Max-Age=0',
      'foreign=no; Domain=xiaohongshu.com.evil.test',
      'emptyDomain=no; Domain=',
      'duplicateDomain=no; Domain=.xiaohongshu.com; Domain=evil.test',
      'suffix=no; Domain=notxiaohongshu.com',
      'precedence=kept; Max-Age=60; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
      'invalidAge=gone; Max-Age=nonsense; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
      'invalidDate=kept; Expires=nonsense',
      'equals=a=b=c; Domain=.xiaohongshu.com',
      'hostOnly=kept; Secure',
      'emptied=; Domain=.xiaohongshu.com',
      'expiredEmpty=; Max-Age=0',
    ];
    const headers = legacy ? legacyHeaders(cookies) : { getSetCookie: () => cookies };
    value.harvest(headers);
    for (const name of ['deleted', 'negative', 'expired', 'foreign', 'emptyDomain', 'duplicateDomain', 'suffix', 'invalidAge', 'expiredEmpty']) {
      assert.equal(value.jar.has(name), false, name);
    }
    assert.equal(value.jar.get('protected'), 'before');
    assert.equal(value.jar.get('session'), 'current');
    for (const name of ['future', 'precedence', 'invalidDate', 'hostOnly']) assert.equal(value.jar.get(name), 'kept', name);
    assert.equal(value.jar.get('equals'), 'a=b=c');
    assert.equal(value.jar.get('emptied'), '');
  });
}

for (const legacy of [false, true]) {
  test(`${legacy ? 'combined' : 'native'} cookie domains must match the API response host before overwrite or deletion`, t => {
    const { value } = session(async () => response(qr));
    t.after(() => value.dispose());
    const cookies = [];
    for (const [index, domain] of ['www.xiaohongshu.com', 'child.edith.xiaohongshu.com', '.WWW.XIAOHONGSHU.COM', 'notedith.xiaohongshu.com'].entries()) {
      for (const deletion of [false, true]) {
        const name = `protected_${index}_${deletion}`;
        value.jar.set(name, 'before');
        cookies.push(`${name}=changed; Domain=${domain}${deletion ? '; Max-Age=0' : ''}`);
      }
    }
    cookies.push('duplicate=changed; Domain=.xiaohongshu.com; Domain=www.xiaohongshu.com; Max-Age=0');
    value.jar.set('duplicate', 'before');
    for (const [index, domain] of ['.xiaohongshu.com', 'edith.xiaohongshu.com', '.EDITH.XIAOHONGSHU.COM'].entries()) {
      value.jar.set(`deleted_${index}`, 'before');
      cookies.push(`accepted_${index}=kept; Domain=${domain}`);
      cookies.push(`deleted_${index}=gone; Domain=${domain}; Max-Age=0`);
    }
    value.harvest(legacy ? legacyHeaders(cookies) : { getSetCookie: () => cookies });
    for (const [name, content] of value.jar) {
      if (name.startsWith('protected_') || name === 'duplicate') assert.equal(content, 'before', name);
    }
    for (let i = 0; i < 3; i++) {
      assert.equal(value.jar.get(`accepted_${i}`), 'kept');
      assert.equal(value.jar.has(`deleted_${i}`), false);
    }
  });
}

test('combined Set-Cookie handles adjacent pairs, Expires commas and duplicate names in order', t => {
  const { value } = session(async () => response(qr));
  t.after(() => value.dispose());
  value.harvest({ get: () => 'first=one,second=two; Expires=Wed, 21 Oct 2099 07:28:00 GMT, ' +
    'session=old; Domain=.xiaohongshu.com,session=gone; Max-Age=0,session=new; Domain=.xiaohongshu.com' });
  assert.equal(value.jar.get('first'), 'one');
  assert.equal(value.jar.get('second'), 'two');
  assert.equal(value.jar.get('session'), 'new');
});

test('combined Set-Cookie does not harvest pairs inside a quoted value', t => {
  const { value } = session(async () => response(qr));
  t.after(() => value.dispose());
  value.harvest(legacyHeaders([
    'quoted="not-a-cookie, injected=bad"; Domain=evil.test',
    'escaped="quoted\\"value, injected2=bad"; Domain=evil.test',
    'valid=kept; Domain=.xiaohongshu.com',
  ]));
  assert.equal(value.jar.has('quoted'), false);
  assert.equal(value.jar.has('injected'), false);
  assert.equal(value.jar.has('injected2'), false);
  assert.equal(value.jar.get('valid'), 'kept');
});

test('empty native cookie list falls back to combined Set-Cookie', t => {
  const { value } = session(async () => response(qr));
  t.after(() => value.dispose());
  value.harvest({ getSetCookie: () => [], get: () => 'session=kept; Domain=.xiaohongshu.com' });
  assert.equal(value.jar.get('session'), 'kept');
});

test('mixed native and combined cookie entries preserve cookie boundaries', t => {
  const { value } = session(async () => response(qr));
  t.after(() => value.dispose());
  value.jar.set('protected', 'before');
  value.harvest({ getSetCookie: () => [
    'first=kept; Domain=.xiaohongshu.com',
    'protected=gone; Domain=evil.test; Max-Age=0, second=kept; Domain=.xiaohongshu.com; Expires=Wed, 21 Oct 2099 07:28:00 GMT',
  ] });
  assert.equal(value.jar.get('first'), 'kept');
  assert.equal(value.jar.get('second'), 'kept');
  assert.equal(value.jar.get('protected'), 'before');
});

test('missing Set-Cookie is a no-op on older runtimes', t => {
  const { value } = session(async () => response(qr));
  t.after(() => value.dispose());
  value.jar.set('existing', 'kept');
  value.harvest(legacyHeaders([]));
  assert.equal(value.cookieHeader(), 'existing=kept');
});

