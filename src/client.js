'use strict';

const crypto = require('node:crypto');
const { ReaderError } = require('./errors');
const { request, parseJson, checkStatus, API_HOST, SITE, USER_AGENT, SIGN_PLATFORM } = require('./network');
const sign = require('./vendor/sign');

function text(value) {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

function mediaUrl(value) {
  if (typeof value !== 'string') return '';
  try {
    const address = value.trim();
    const url = new URL(address.startsWith('//') ? `https:${address}` : address);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) return '';
    if (!/^(?:[a-z0-9-]+\.)*(?:xhscdn|xiaohongshu)\.com$/i.test(url.hostname)) return '';
    url.protocol = 'https:';
    return url.href;
  } catch {
    return '';
  }
}

function imageUrlVariants(image) {
  return [image?.url_default, image?.urlDefault, image?.url_pre, image?.urlPre];
}

function imageUrl(image) {
  if (typeof image === 'string') return mediaUrl(image);
  if (!image || typeof image !== 'object') return '';
  const urls = list => Array.isArray(list)
    ? list.flatMap(item => typeof item === 'string' ? [item] : [item?.url, ...imageUrlVariants(item)])
    : [];
  const candidates = [
    ...urls(image.info_list), ...urls(image.infoList),
    ...imageUrlVariants(image), image.url,
    ...urls(image.url_list), ...urls(image.urlList),
  ];
  for (const candidate of candidates) {
    const url = mediaUrl(candidate);
    if (url) return url;
  }
  return '';
}

function noteCover(card) {
  const cover = imageUrl(card.cover);
  if (cover) return cover;
  for (const images of [card.image_list, card.imageList]) {
    for (const image of Array.isArray(images) ? images : []) {
      const url = imageUrl(image);
      if (url) return url;
    }
  }
  return '';
}

function noteUrl(id, token = '') {
  const url = new URL(`/explore/${encodeURIComponent(id)}`, SITE);
  if (token) {
    url.searchParams.set('xsec_token', token);
    url.searchParams.set('xsec_source', 'pc_feed');
  }
  return url.href;
}

function normalizeNote(item) {
  if (!item || typeof item !== 'object' || (item.model_type ?? item.modelType ?? 'note') !== 'note') return null;
  const card = item.note_card ?? item.noteCard ?? item;
  const id = text(item.id ?? item.note_id ?? card.note_id ?? card.noteId);
  if (!/^[a-zA-Z0-9_-]{6,64}$/.test(id)) return null;
  const stats = card.interact_info ?? card.interactInfo ?? {};
  const token = [item.xsec_token, item.xsecToken, card.xsec_token, card.xsecToken].map(text).find(Boolean) ?? '';
  return {
    id,
    type: card.type === 'video' ? 'video' : 'normal',
    title: [card.display_title, card.displayTitle, card.title].map(text).find(value => value.trim()) ?? '',
    author: text(card.user?.nickname),
    authorId: text(card.user?.user_id ?? card.user?.userId),
    cover: noteCover(card),
    likedCount: text(stats.liked_count ?? stats.likedCount),
    collectedCount: text(stats.collected_count ?? stats.collectedCount),
    commentCount: text(stats.comment_count ?? stats.commentCount),
    xsecToken: token,
    url: noteUrl(id, token),
  };
}

function normalizeComment(comment) {
  const user = comment.user_info ?? comment.userInfo ?? {};
  const pictures = comment.pictures ?? comment.image_list ?? comment.imageList ?? comment.images;
  return {
    id: text(comment.id), content: text(comment.content),
    author: text(user.nickname), authorId: text(user.user_id ?? user.userId),
    likeCount: text(comment.like_count ?? comment.likeCount),
    time: Number(comment.create_time ?? comment.createTime) || 0,
    subCount: Number(comment.sub_comment_count ?? comment.subCommentCount) || 0,
    ipLocation: text(comment.ip_location ?? comment.ipLocation),
    images: Array.isArray(pictures) ? [...new Set(pictures.map(imageUrl).filter(Boolean))].slice(0, 50) : [],
  };
}

function videoUrl(video) {
  const streams = [video?.media?.stream, video?.stream];
  for (const codec of ['h264', 'h265', 'av1']) {
    for (const stream of streams) {
      const entries = stream?.[codec];
      for (const item of Array.isArray(entries) ? entries : []) {
        const url = mediaUrl(item?.master_url) || mediaUrl(item?.masterUrl);
        if (url) return url;
      }
    }
  }
  return mediaUrl(video?.url);
}

function detailImages(card) {
  const images = Array.isArray(card.image_list) ? card.image_list : card.imageList;
  const result = [];
  for (const image of Array.isArray(images) ? images : []) {
    const url = imageUrl(image);
    const live = [image?.live_photo, image?.livePhoto].some(value => value === true || value === 1);
    // The image URL is a still; only the image's stream can supply its motion clip.
    const motionUrl = live ? videoUrl({ stream: image.stream }) : '';
    if (url || motionUrl) result.push(live ? { url, live, motionUrl } : { url });
    if (result.length === 50) break;
  }
  return result;
}

class XhsClient {
  constructor(cookie, fetchImpl = fetch, signal) {
    this.cookie = cookie;
    this.fetchImpl = fetchImpl;
    this.signal = signal;
  }

  async api(method, path, payload) {
    const a1 = sign.extractA1(this.cookie);
    if (!a1) throw new ReaderError('Cookie 缺少 a1，请重新登录。', 'cookie');
    for (const format of ['xys', 'xyw']) {
      const url = method === 'GET' ? sign.buildSignedUrl(API_HOST, path, payload) : API_HOST + path;
      const { response, text: body } = await request(url, {
        method, signal: this.signal,
        headers: {
          ...sign.signHeaders(method, path, a1, payload, format, SIGN_PLATFORM),
          'user-agent': USER_AGENT, origin: SITE, referer: SITE + '/',
          cookie: this.cookie, accept: 'application/json',
          ...(method === 'POST' ? { 'content-type': 'application/json;charset=UTF-8' } : {}),
        },
        ...(method === 'POST' ? { body: sign.buildSignedBody(payload) } : {}),
      }, this.fetchImpl);
      if (response.status === 406) continue;
      checkStatus(response.status);
      const json = parseJson(body);
      if (json?.code === -101 || json?.code === -102) {
        throw new ReaderError('登录已失效，请重新登录。', 'cookie');
      }
      if (!json?.success || !json.data || typeof json.data !== 'object') {
        throw new ReaderError('接口暂不可用或签名已变化，请用官方网页查看。', 'sign');
      }
      return json.data;
    }
    throw new ReaderError('小红书请求签名已变化（406），请用官方网页查看。', 'sign');
  }

  async feed(cursor = '') {
    const data = await this.api('POST', '/api/sns/web/v1/homefeed', {
      cursor_score: cursor, num: 20, refresh_type: cursor ? 3 : 1, note_index: 0,
      unread_begin_note_id: '', unread_end_note_id: '', unread_note_count: 0,
      category: 'homefeed_recommend', search_key: '', need_num: 20,
      image_scenes: ['FD_PRV_WEBP', 'FD_WM_WEBP'],
    });
    return { notes: this.notes(data.items), cursor: text(data.cursor_score) };
  }

  async search(keyword, { page = 1, sort = 'general', noteType = 0 } = {}) {
    const data = await this.api('POST', '/api/sns/web/v1/search/notes', {
      keyword, page, page_size: 20,
      search_id: ((BigInt(Date.now()) << 64n) + BigInt(crypto.randomInt(0, 2147483646))).toString(36).toUpperCase(),
      sort, note_type: noteType,
    });
    return { notes: this.notes(data.items), cursor: data.has_more ? String(page + 1) : '' };
  }

  async note(id, token = '') {
    const data = await this.api('POST', '/api/sns/web/v1/feed', {
      source_note_id: id, image_formats: ['jpg', 'webp', 'avif'],
      extra: { need_body_topic: 1 }, xsec_source: 'pc_feed', xsec_token: token,
    });
    const item = data.items?.[0];
    const card = item?.note_card ?? item?.noteCard;
    if (!card) throw new ReaderError('笔记不存在或当前账号无权查看，请用官方网页确认。', 'empty');
    const note = normalizeNote({ id, note_card: card, xsec_token: token });
    if (!note) throw new ReaderError('笔记数据格式已变化。', 'sign');
    const video = videoUrl(card.video);
    return {
      ...note, type: video ? 'video' : note.type, desc: text(card.desc),
      tags: Array.isArray(card.tag_list) ? card.tag_list.map(tag => text(tag?.name)).filter(Boolean) : [],
      images: detailImages(card),
      videoUrl: video, ipLocation: text(card.ip_location ?? card.ipLocation),
      comments: [], commentsCursor: '', commentsHasMore: false,
    };
  }

  async comments(noteId, token = '', cursor = '') {
    const data = await this.api('GET', '/api/sns/web/v2/comment/page', {
      note_id: noteId, cursor, top_comment_id: '', image_formats: 'jpg,webp,avif', xsec_token: token,
    });
    return this.commentPage(data);
  }

  async replies(noteId, rootId, token = '', cursor = '') {
    const data = await this.api('GET', '/api/sns/web/v2/comment/sub/page', {
      note_id: noteId, root_comment_id: rootId, num: '10', cursor,
      image_formats: 'jpg,webp,avif', xsec_token: token,
    });
    return this.commentPage(data);
  }

  async userNotes(userId, cursor = '') {
    const data = await this.api('GET', '/api/sns/web/v1/user_posted', {
      num: 30, cursor, user_id: userId, image_formats: 'jpg,webp,avif',
      xsec_token: '', xsec_source: 'pc_feed',
    });
    return { notes: this.notes(data.notes), cursor: data.has_more ? text(data.cursor) : '' };
  }

  notes(items) {
    if (!Array.isArray(items)) throw new ReaderError('列表数据格式已变化。', 'sign');
    return items.map(normalizeNote).filter(Boolean);
  }

  commentPage(data) {
    if (!Array.isArray(data.comments)) throw new ReaderError('评论接口暂不可用，请用官方网页查看。', 'sign');
    return {
      comments: data.comments.filter(item => item && typeof item === 'object').map(normalizeComment),
      cursor: text(data.cursor), hasMore: Boolean(data.has_more),
    };
  }
}

module.exports = { XhsClient, normalizeNote, normalizeComment, mediaUrl, noteUrl };
