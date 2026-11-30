'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseCookieInput } = require('../src/cookies');
const { publicError, ReaderError } = require('../src/errors');

test('raw cookies support prefixes, equals in values and last-value deduplication', () => {
  const result = parseCookieInput('Cookie: a1=old; a1=device; web_session=session=tail');
  assert.equal(result.header, 'a1=device; web_session=session=tail');
  assert.deepEqual(result.names, ['a1', 'web_session']);
});

test('JSON cookie import excludes unrelated domains', () => {
  const result = parseCookieInput(JSON.stringify([
    { name: 'a1', value: 'device', domain: '.xiaohongshu.com' },
    { name: 'web_session', value: 'session', domain: 'www.xiaohongshu.com' },
    { name: 'unrelated', value: 'no', domain: 'evilxiaohongshu.com' },
  ]));
  assert.equal(result.header, 'a1=device; web_session=session');
});

for (const input of ['', 'a1=device', 'web_session=session', 'a1=device; web_session=',
  'a1=device\r\nOther: value; web_session=session', 'a1=device; web_session=session; bad name=x',
  '[broken', '{"name":"a1","value":"device"}', 'a1=device; web_session=session; extra=x,y']) {
  test(`reject invalid cookie ${JSON.stringify(input)}`, () => {
    assert.throws(() => parseCookieInput(input), ReaderError);
  });
}

test('internal exceptions are not exposed to the webview', () => {
  assert.equal(publicError(new Error('a1=device; web_session=session')).message.includes('session'), false);
  assert.deepEqual(publicError(new ReaderError('登录失效', 'cookie')), { message: '登录失效', kind: 'cookie' });
});
