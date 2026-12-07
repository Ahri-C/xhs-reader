'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { XhsClient, mediaUrl, normalizeNote } = require('../src/client');
const sign = require('../src/vendor/sign');
const { USER_AGENT, SIGN_PLATFORM, platformIdentity } = require('../src/network');
const { decodeSigningMetadata } = require('./helpers');
const cookie = 'a1=device; web_session=session';

function reply(data, status = 200) {
  return new Response(JSON.stringify({ success: true, code: 0, data }), { status });
}

test('media URL boundary allows only known hosts over HTTPS', () => {
  assert.equal(mediaUrl('http://sns-img-bd.xhscdn.com/image'), 'https://sns-img-bd.xhscdn.com/image');
  for (const value of ['https://xhscdn.com.evil.test/x', 'data:text/html,x', 'https://user:pass@xhscdn.com/x', undefined]) {
    assert.equal(mediaUrl(value), '');
  }
});

test('note normalization preserves literal text and excludes non-note cards', () => {
  const note = normalizeNote({ id: 'abc123', xsec_token: 'token', note_card: {
    display_title: '<script>not markup</script>', user: { nickname: '作者', user_id: 'user123' },
    interact_info: { liked_count: 2 }, cover: { url_default: 'https://sns-img-bd.xhscdn.com/image' },
  } });
  assert.equal(note.title, '<script>not markup</script>');
  assert.equal(note.authorId, 'user123');
  assert.equal(note.likedCount, '2');
  assert.equal(normalizeNote({ model_type: 'hot_word', id: 'abc123' }), null);
  assert.equal(normalizeNote({ id: '../../x' }), null);
});

test('cover normalization accepts direct, protocol-relative and URL-list image formats', () => {
  const url = 'https://sns-webpic-qc.xhscdn.com/search-cover.webp';
  const relative = '//sns-webpic-qc.xhscdn.com/search-cover.webp';
  const formats = [
    url, `  ${relative}  `,
    {url_default: relative}, {urlDefault: relative},
    {url_default: '', url_pre: relative},
    {url_list: ['https://foreign.test/image', relative]},
    {urlList: [{url: relative}]},
    {info_list: [relative]}, {infoList: [{url: relative}]},
  ];
  for (const cover of formats) {
    const result = normalizeNote({id: 'abc123', note_card: {title: '搜索笔记', cover}});
    assert.equal(result.cover, url, JSON.stringify(cover));
  }
});

test('new cover formats retain the media URL allowlist and safe image-list fallback', () => {
  for (const url of ['//foreign.test/image', '//xhscdn.com.evil.test/image', '//user:pass@sns-webpic-qc.xhscdn.com/image', 'javascript:alert(1)', 'data:image/png;base64,AAAA']) {
    for (const cover of [url, {url_list: [url]}, {urlList: [{url}]}, {info_list: [url]}, {infoList: [{urlDefault: url}]}]) {
      assert.equal(normalizeNote({id: 'abc123', note_card: {cover}}).cover, '', JSON.stringify(cover));
    }
  }
  const url = 'https://sns-webpic-qc.xhscdn.com/fallback.webp';
  const result = normalizeNote({id: 'abc123', noteCard: {
    cover: {urlList: ['https://foreign.test/image']}, imageList: [{url: ''}, {urlDefault: url}],
  }});
  assert.equal(result.cover, url);
});

test('camelCase card access tokens survive normalization and official URLs', () => {
  const token = 'card&token=2,+中文';
  const note = normalizeNote({ noteCard: { noteId: 'abc123', xsecToken: token } });
  assert.equal(note.xsecToken, token);
  assert.equal(new URL(note.url).hostname, 'www.xiaohongshu.com');
  assert.equal(new URL(note.url).searchParams.get('xsec_token'), token);
  assert.equal(new URL(note.url).searchParams.get('xsec_source'), 'pc_feed');
  assert.equal(normalizeNote({ id: 'abc123', xsec_token: 'outer', noteCard: { xsecToken: token } }).xsecToken, 'outer');
});

test('empty outer token fields do not suppress nonempty card tokens', () => {
  for (const field of ['xsec_token', 'xsecToken']) {
    const note = normalizeNote({ id: 'abc123', xsec_token: '', xsecToken: '', note_card: { [field]: 'detail-token' } });
    assert.equal(note.xsecToken, 'detail-token');
    assert.equal(new URL(note.url).searchParams.get('xsec_token'), 'detail-token');
  }
  assert.equal(normalizeNote({ id: 'abc123', xsec_token: '', xsecToken: 'outer', note_card: { xsec_token: 'card' } }).xsecToken, 'outer');
  assert.equal(normalizeNote({ id: 'abc123', note_card: { xsec_token: '', xsecToken: 'card' } }).xsecToken, 'card');
});

for (const field of ['xsec_token', 'xsecToken']) {
  test(`note detail retains its ${field} unless the caller supplies a nonempty token`, async () => {
    const client = new XhsClient(cookie, async () => reply({ items: [{ note_card: { [field]: 'detail-token' } }] }));
    for (const callerToken of [undefined, '', 'caller-token']) {
      const detail = await client.note('abc123', callerToken);
      const expected = callerToken || 'detail-token';
      assert.equal(detail.xsecToken, expected);
      assert.equal(new URL(detail.url).searchParams.get('xsec_token'), expected);
      assert.equal(detail.comments, undefined);
    }
  });
}

test('note detail finds a usable video without hiding other stream or URL fields', async () => {
  const preferred = 'https://sns-video-bd.xhscdn.com/h264.mp4';
  const secondary = 'https://sns-video-bd.xhscdn.com/h265.mp4';
  const unsafe = 'https://xhscdn.com.example.test/video.mp4';
  const cases = [
    [{media: {stream: {}}, stream: {h264: [null, {master_url: '', masterUrl: preferred}]}}, preferred],
    [{media: {stream: {h265: [{masterUrl: secondary}]}}, stream: {h264: [{master_url: unsafe, masterUrl: preferred}]}}, preferred],
    [{stream: {h264: [{master_url: unsafe}]}, url: secondary}, secondary],
    [{stream: {h264: [{master_url: unsafe}]}, url: unsafe}, ''],
  ];
  for (const [video, expected] of cases) {
    const client = new XhsClient(cookie, async () => reply({items: [{noteCard: {type: 'video', video}}]}));
    const detail = await client.note('abc123');
    assert.equal(detail.type, 'video');
    assert.equal(detail.videoUrl, expected);
  }
});

test('note detail pairs native motion clips with their stills without reordering images', async () => {
  const first = 'https://sns-img-bd.xhscdn.com/first.jpg';
  const still = 'https://sns-img-bd.xhscdn.com/still.jpg';
  const motion = 'https://sns-video-bd.xhscdn.com/motion.mp4';
  const other = 'https://sns-video-bd.xhscdn.com/other.mp4';
  const pictures = [
    {url_default: first, stream: {h264: [{master_url: other}]}},
    {url_default: still, live_photo: true, stream: {h264: [{master_url: motion}]}},
    {urlDefault: still, livePhoto: true, stream: {h264: [{masterUrl: 'https://foreign.test/clip.mp4'}]}},
    {urlDefault: 'https://foreign.test/still.jpg', livePhoto: 1, stream: {h264: [{masterUrl: other}]}},
    {livePhoto: false, stream: {h264: [{masterUrl: other}]}},
  ];
  for (const field of ['image_list', 'imageList']) {
    const client = new XhsClient(cookie, async () => reply({items: [{note_card: {[field]: pictures}}]}));
    const detail = await client.note('abc123');
    assert.equal(detail.type, 'normal');
    assert.equal(detail.videoUrl, '');
    assert.deepEqual(detail.images, [
      {url: first}, {url: still, live: true, motionUrl: motion}, {url: still, live: true, motionUrl: ''},
      {url: '', live: true, motionUrl: other},
    ]);
  }
});

test('GET signing and wire URL agree for Unicode and punctuation', () => {
  const payload = { keyword: '咖啡 & tea!', formats: ['jpg', 'webp'], empty: null };
  const content = sign.buildContentString('GET', '/api/test', payload);
  assert.equal(sign.buildSignedUrl('https://edith.xiaohongshu.com', '/api/test', payload),
    'https://edith.xiaohongshu.com' + content);
  assert.ok(content.includes('%26'));
  assert.ok(content.includes('jpg,webp'));
});

test('POST signing and request body agree byte-for-byte', () => {
  const payload = { keyword: '咖啡', page: 1 };
  assert.equal(sign.buildContentString('POST', '/api/test', payload), '/api/test' + sign.buildSignedBody(payload));
});

test('both signing formats are generated locally', () => {
  for (const format of ['xys', 'xyw']) {
    const headers = sign.signHeaders('POST', '/api/test', 'device', { page: 1 }, format);
    assert.ok(headers['x-s'].startsWith(format === 'xys' ? 'XYS_' : 'XYW_'));
    assert.match(headers['x-t'], /^\d+$/);
  }
});

test('both signing formats carry explicit OS metadata without mutating vendor defaults', () => {
  const templates = JSON.stringify([sign.SIGN_CONFIG.SIGNATURE_DATA_TEMPLATE, sign.SIGN_CONFIG.XSCOMMON_TEMPLATE]);
  for (const platform of ['darwin', 'linux', 'win32', 'darwin']) {
    const {signPlatform} = platformIdentity(platform);
    for (const format of ['xys', 'xyw']) {
      const headers = sign.signHeaders('POST', '/api/test', 'synthetic-device', {page: 1}, format, signPlatform);
      assert.equal(decodeSigningMetadata(headers['x-s-common']).x2, signPlatform);
      if (format === 'xys') assert.equal(decodeSigningMetadata(headers['x-s'].slice(4)).x2, signPlatform);
      else assert.ok(headers['x-s'].startsWith('XYW_'));
    }
  }
  assert.equal(JSON.stringify([sign.SIGN_CONFIG.SIGNATURE_DATA_TEMPLATE, sign.SIGN_CONFIG.XSCOMMON_TEMPLATE]), templates);
  assert.equal(decodeSigningMetadata(sign.signXsCommon('synthetic-device')).x2, sign.SIGN_CONFIG.XSCOMMON_TEMPLATE.x2);
});

test('feed adapter sends fixed host, cookie and cursor then normalizes results', async () => {
  const client = new XhsClient(cookie, async (url, options) => {
    assert.equal(new URL(url).origin, 'https://edith.xiaohongshu.com');
    assert.equal(options.headers.cookie, cookie);
    assert.equal(options.headers['user-agent'], USER_AGENT);
    assert.equal(decodeSigningMetadata(options.headers['x-s-common']).x2, SIGN_PLATFORM);
    assert.equal(decodeSigningMetadata(options.headers['x-s'].slice(4)).x2, SIGN_PLATFORM);
    assert.equal(options.redirect, 'error');
    assert.equal(JSON.parse(options.body).cursor_score, 'next');
    return reply({ items: [{ id: 'abc123', note_card: { title: '笔记' } }], cursor_score: 'later' });
  });
  const data = await client.feed('next');
  assert.equal(data.notes[0].title, '笔记');
  assert.equal(data.cursor, 'later');
});

test('feed and search normalize snake/camel case cards into the same reader fields', async () => {
  const feedItem = {id: 'abc123', xsec_token: 'token', note_card: {
    display_title: '一致的笔记', type: 'video', user: {nickname: '作者', user_id: 'author123'},
    interact_info: {liked_count: '1.2万', collected_count: 3, comment_count: 0},
    cover: {url_default: 'https://sns-img-bd.xhscdn.com/image'},
  }};
  const searchItem = {id: 'abc123', modelType: 'note', xsecToken: 'token', noteCard: {
    displayTitle: '一致的笔记', type: 'video', user: {nickname: '作者', userId: 'author123'},
    interactInfo: {likedCount: '1.2万', collectedCount: 3, commentCount: 0},
    cover: {urlDefault: 'https://sns-img-bd.xhscdn.com/image'},
  }};
  const client = new XhsClient(cookie, async url => new URL(url).pathname.endsWith('/homefeed')
    ? reply({items: [feedItem], cursor_score: 'next'})
    : reply({items: [{id: 'ignore123', model_type: 'hot_word'}, searchItem], has_more: true}));
  const feed = await client.feed(); const search = await client.search('笔记');
  assert.deepEqual(search.notes, feed.notes);
  assert.equal(search.notes[0].commentCount, '0'); assert.equal(search.notes[0].likedCount, '1.2万');
});

test('empty display titles fall back to a nonempty title for all list sources', () => {
  for (const field of ['display_title', 'displayTitle']) {
    for (const value of ['', '  ', null, undefined]) {
      const result = normalizeNote({id: 'abc123', note_card: {[field]: value, title: '实际标题'}});
      assert.equal(result.title, '实际标题');
    }
  }
  assert.equal(normalizeNote({id: 'abc123', noteCard: {displayTitle: '展示标题', title: '原始标题'}}).title, '展示标题');
});

test('client session signal cancels response consumption', async () => {
  const controller = new AbortController();
  let ready;
  const started = new Promise(resolve => { ready = resolve; });
  let cancelled = false;
  let signal;
  const client = new XhsClient(cookie, async (url, options) => {
    signal = options.signal;
    return new Response(new ReadableStream({
      pull() { ready(); },
      cancel() { cancelled = true; },
    }, { highWaterMark: 0 }));
  }, controller.signal);
  const pending = client.feed();
  await started;
  controller.abort();
  await assert.rejects(pending, error => error.message === '请求已取消。');
  assert.equal(signal.aborted, true);
  assert.equal(cancelled, true);
});

test('repeated 406 stops after one alternate signing attempt', async () => {
  const formats = [];
  const client = new XhsClient(cookie, async (url, options) => {
    formats.push(options.headers['x-s'].slice(0, 4));
    return new Response('', { status: 406 });
  });
  await assert.rejects(client.feed(), error => error.kind === 'sign');
  assert.deepEqual(formats, ['XYS_', 'XYW_']);
});

test('aborting a 406 response prevents the alternate signed request', async () => {
  const controller = new AbortController();
  let calls = 0;
  let cancelled = false;
  const client = new XhsClient(cookie, async () => {
    calls++;
    return new Response(new ReadableStream({
      pull() { assert.fail('406 bodies must not be read'); },
      cancel() { cancelled = true; controller.abort(); },
    }, { highWaterMark: 0 }), { status: 406 });
  }, controller.signal);
  await assert.rejects(client.feed(), error => error.message === '请求已取消。');
  assert.equal(calls, 1);
  assert.equal(cancelled, true);
});

for (const [status, kind] of [[471, 'rate'], [403, 'cookie']]) {
  test(`HTTP ${status} stops immediately without retry`, async () => {
    let calls = 0;
    const client = new XhsClient(cookie, async () => { calls++; return new Response('', { status }); });
    await assert.rejects(client.feed(), error => error.kind === kind);
    assert.equal(calls, 1);
  });
}

for (const status of [401, 429, 406]) {
  for (const oversized of [false, true]) {
    test(`HTTP ${status} with ${oversized ? 'oversized' : 'stalled'} body retains classification or signed retry`, async () => {
      let calls = 0;
      let reads = 0;
      let cancelled = false;
      const client = new XhsClient(cookie, async () => {
        if (++calls > 1) return reply({ items: [], cursor_score: '' });
        return new Response(new ReadableStream({
          pull() { reads++; return new Promise(() => {}); },
          cancel() { cancelled = true; return new Promise(() => {}); },
        }, { highWaterMark: 0 }), { status, headers: oversized ? { 'content-length': String(9 * 1024 * 1024) } : {} });
      });
      if (status === 406) assert.deepEqual((await client.feed()).notes, []);
      else await assert.rejects(client.feed(), error => error.kind === (status === 401 ? 'cookie' : 'rate'));
      assert.equal(calls, status === 406 ? 2 : 1);
      assert.equal(cancelled, true);
      assert.equal(reads, 0);
    });
  }
}

test('JSON session expiry is classified as a cookie failure', async () => {
  const client = new XhsClient(cookie, async () => new Response(JSON.stringify({ code: -101, msg: cookie })));
  await assert.rejects(client.feed(), error => error.kind === 'cookie' && !error.message.includes('session'));
});

test('comments and replies retain author identity and normalize safe pictures across field styles', async () => {
  const image = 'https://sns-img-bd.xhscdn.com/comment.jpg';
  const raw = [
    {id: 'root123', content: '<b>literal</b>', user_info: {nickname: '作者', user_id: 'author123'},
      like_count: '1.2万', create_time: 1700000000, sub_comment_count: 2, ip_location: '测试',
      pictures: [{url_default: image}, {url_list: ['https://foreign.test/image', image]}, 'http://sns-img-bd.xhscdn.com/second.jpg']},
    {id: 'reply123', content: '回复', userInfo: {nickname: '同名用户', userId: 'other123'},
      likeCount: 0, createTime: 1700000000000, subCommentCount: 0, ipLocation: '测试',
      imageList: [{infoList: [{url: '//sns-img-bd.xhscdn.com/comment.jpg'}]}]},
    {id: 'unsafe123', pictures: ['data:image/png;base64,AA', 'https://xhscdn.com.evil.test/image', 'https://user:pass@xhscdn.com/x', null]},
    {id: 'empty123', pictures: {}},
  ];
  const urls = [];
  const client = new XhsClient(cookie, async url => {urls.push(new URL(url)); return reply({comments: raw, cursor: 'next', has_more: true});});
  for (const page of [await client.comments('note123'), await client.replies('note123', 'root123')]) {
    assert.equal(page.cursor, 'next'); assert.equal(page.hasMore, true);
    assert.deepEqual(page.comments[0], {
      id: 'root123', content: '<b>literal</b>', author: '作者', authorId: 'author123', likeCount: '1.2万',
      time: 1700000000, subCount: 2, ipLocation: '测试', images: [image, 'https://sns-img-bd.xhscdn.com/second.jpg'],
    });
    assert.equal(page.comments[1].authorId, 'other123'); assert.equal(page.comments[1].time, 1700000000000);
    assert.equal(page.comments[1].likeCount, '0'); assert.deepEqual(page.comments[1].images, [image]);
    assert.equal(page.comments[2].authorId, ''); assert.deepEqual(page.comments[2].images, []);
    assert.deepEqual(page.comments[3].images, []);
  }
  assert.match(urls[0].pathname, /comment\/page$/); assert.match(urls[1].pathname, /comment\/sub\/page$/);
  assert.equal(urls[1].searchParams.get('root_comment_id'), 'root123');
  const {normalizeComment} = require('../src/client');
  assert.equal(normalizeComment({pictures: Array.from({length: 60}, (_, i) => `${image}?i=${i}`)}).images.length, 50);
});

test('malformed comment data does not become a silent empty page', async () => {
  const client = new XhsClient(cookie, async () => reply({ cursor: '' }));
  await assert.rejects(client.comments('abc123'), error => error.kind === 'sign');
});

test('search forwards numeric filters and next page', async () => {
  const client = new XhsClient(cookie, async (url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(body.note_type, 2);
    assert.equal(body.sort, 'time_descending');
    assert.equal(body.page, 2);
    return reply({ items: [], has_more: true });
  });
  assert.equal((await client.search('咖啡', { page: 2, noteType: 2, sort: 'time_descending' })).cursor, '3');
});
