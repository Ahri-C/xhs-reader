'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateMessage, externalUrl } = require('../src/protocol');
const { ReaderError } = require('../src/errors');

test('search validates and strips unexpected parameters', () => {
  assert.deepEqual(validateMessage({ id: '1', command: 'search', args: { keyword: ' 咖啡 ', extra: 'x' } }),
    { id: '1', command: 'search', args: { cursor: '', keyword: '咖啡', page: 1, sort: 'general', noteType: 0 } });
});

for (const args of [{ keyword: '' }, { keyword: 'x', page: -1 }, { keyword: 'x', page: 1.5 },
  { keyword: 'x', sort: 'invalid' }, { keyword: 'x', noteType: '2' }]) {
  test(`reject invalid search options ${JSON.stringify(args)}`, () => {
    assert.throws(() => validateMessage({ id: '1', command: 'search', args }), ReaderError);
  });
}

test('message boundary rejects malformed messages and unknown commands', () => {
  for (const value of [null, [], { id: '1', command: 'unknown' }, { id: '<bad>', command: 'init' },
    { id: '1', command: 'openNote', args: { noteId: '../../secret' } }]) {
    assert.throws(() => validateMessage(value), ReaderError);
  }
});

for (const url of ['https://www.xiaohongshu.com.evil.test', 'https://evil.test',
  'javascript:alert(1)', 'file:///tmp/x', 'https://user:secret@www.xiaohongshu.com',
  'http://www.xiaohongshu.com', 'https://www.xiaohongshu.com:8080']) {
  test(`reject external URL ${url}`, () => assert.throws(() => externalUrl(url), ReaderError));
}

test('official note URLs are accepted', () => {
  assert.equal(externalUrl('https://www.xiaohongshu.com/explore/abc123'), 'https://www.xiaohongshu.com/explore/abc123');
});

test('return-to-list RPC accepts no account or note data', () => {
  assert.deepEqual(validateMessage({id: 'back-1', command: 'closeNote', args: {noteId: 'ignored', cookie: 'ignored'}}),
    {id: 'back-1', command: 'closeNote', args: {}});
});

test('QR commands require a bounded attempt identity', () => {
  for (const command of ['qrStart','qrStop']) {
    assert.equal(validateMessage({id:'1',command,args:{attemptId:'qr-12'}}).args.attemptId,'qr-12');
    for(const attemptId of [undefined,'','x'.repeat(101),'<bad>']) {
      assert.throws(()=>validateMessage({id:'1',command,args:{attemptId}}),ReaderError);
    }
  }
});
