'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class Element {
  constructor(tag = 'div', document) {
    this.tag = tag; this.ownerDocument = document; this.children = []; this.dataset = {}; this.attributes = new Map(); this.listeners = new Map();
    this.classList = {toggle() {}}; this._text = ''; this.value = ''; this.hidden = false; this.disabled = false; this.open = false;
    this.paused = 0; this.loads = 0; this.plays = 0; this.style = {}; this.offsetHeight = 30;
  }
  get isConnected() {return this.root === true || Boolean(this.parent?.isConnected);}
  set textContent(value) {this.replaceChildren(); this._text = String(value);}
  get textContent() {return this._text + this.children.map(child => child.textContent).join('');}
  set src(value) {this.setAttribute('src', value); this.ownerDocument?.requests.push(String(value));}
  get src() {return this.getAttribute('src') || '';}
  append(...children) {for (const child of children) {child.remove(); child.parent = this; this.children.push(child);}}
  replaceChildren(...children) {for (const child of this.children) child.parent = undefined; this._text = ''; this.children = []; this.append(...children);}
  remove() {if (this.parent) {this.parent.children = this.parent.children.filter(child => child !== this); this.parent = undefined;}}
  addEventListener(type, listener) {this.listeners.set(type, listener);}
  dispatch(type, event = {}) {event.preventDefault ||= () => {}; return this.listeners.get(type)?.({...event, target: this});}
  click() {if (!this.disabled && this.isConnected) return this.dispatch('click');}
  getBoundingClientRect() {
    if (this.id === 'app-header') return {top: 0, bottom: 40};
    const top = this.ownerDocument.titlePositions?.[this.dataset.noteId];
    const viewportTop = top === undefined ? 80 : top - this.ownerDocument.window.scrollY;
    return {top: viewportTop, bottom: viewportTop + 20};
  }
  setAttribute(key, value) {this.attributes.set(key, String(value));}
  getAttribute(key) {return this.attributes.get(key) ?? null;}
  removeAttribute(key) {this.attributes.delete(key);}
  querySelector(selector) {return this.querySelectorAll(selector)[0] || null;}
  querySelectorAll(selector) {
    const matches = node => selector[0] === '.' ? (node.className || '').split(/\s+/).includes(selector.slice(1))
      : selector === '[data-focus-key]' ? Boolean(node.dataset.focusKey) : node.tag === selector;
    return this.children.flatMap(child => [...(matches(child) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  contains(node) {return node === this || this.children.some(child => child.contains(node));}
  matches(selector) {return selector === ':focus-visible' && this.focusVisible === true;}
  focus() {
    if (!this.isConnected || this.ownerDocument.activeElement === this) return;
    this.ownerDocument.activeElement?.dispatch('blur');
    this.ownerDocument.activeElement = this;
    this.dispatch('focus');
  }
  play() {this.plays++; return this.ownerDocument.playResult?.() ?? Promise.resolve();}
  pause() {this.paused++;}
  load() {this.loads++;}
  close() {if (!this.open) return; this.open = false; this.lastFocus?.focus(); this.dispatch('close');}
  showModal() {this.lastFocus = this.ownerDocument.activeElement; this.open = true;}
}

function app({start = false, observe = false} = {}) {
  const nodes = new Map(); const created = []; const events = new Map(); const sent = []; const timers = new Map(); const observers = []; let timerId = 0;
  const document = {
    requests: [],
    createElement(tag) {const node = new Element(tag, document); created.push(node); return node;},
    getElementById(id) {return nodes.get(id) || created.find(node => node.id === id && node.isConnected) || null;},
    querySelectorAll(selector) {return document.body.querySelectorAll(selector);},
  };
  document.body = new Element('body', document); document.body.root = true; document.activeElement = document.body;
  // Build only the shipped body markup, so missing IDs and disconnected descendants are real failures.
  const markup = fs.readFileSync(path.join(__dirname, '../media/index.html'), 'utf8').split('<body>')[1].split('</body>')[0];
  const stack = [document.body];
  for (const token of markup.matchAll(/<\/?([a-z][\w-]*)\b[^>]*>/gi)) {
    const tag = token[1];
    if (token[0].startsWith('</')) {stack.pop(); continue;}
    const node = new Element(tag, document);
    for (const attribute of token[0].matchAll(/([\w-]+)="([^"]*)"/g)) {
      const [, key, value] = attribute; node.setAttribute(key, value);
      if (key === 'id') {node.id = value; nodes.set(value, node);}
      if (key === 'class') node.className = value;
    }
    node.hidden = /\shidden(?:\s|>)/.test(token[0]);
    stack.at(-1).append(node);
    if (!['input', 'br', 'img', 'meta'].includes(tag)) stack.push(node);
  }
  nodes.get('sort').value = 'general'; nodes.get('note-type').value = '0';
  const window = {scrollY: 0, innerHeight: 600, scrollTo(_x, y) {this.scrollY = Math.max(0, y);}, addEventListener(type, listener) {events.set(type, listener);}, dispatch(type, event = {}) {return events.get(type)?.(event);}};
  document.window = window;
  const context = {
    document, URL, Intl, console,
    setTimeout(fn, delay) {const id = ++timerId; timers.set(id, {fn, delay}); return id;}, clearTimeout(id) {timers.delete(id);},
    window,
    acquireVsCodeApi: () => ({postMessage: message => sent.push(message)}),
  };
  if (observe) {
    context.IntersectionObserver = window.IntersectionObserver = class {
      constructor(callback, options) {this.callback = callback; this.options = options; this.targets = []; this.disconnected = false; observers.push(this);}
      observe(target) {this.targets.push(target);}
      disconnect() {this.disconnected = true;}
      // A queued callback may still arrive after disconnect, so deliberately deliver it.
      fire(isIntersecting = true) {this.callback(this.targets.map(target => ({target, isIntersecting})), this);}
    };
  }
  vm.createContext(context);
  // Test-only lexical instrumentation, not exposed in the shipped Webview.
  const source = fs.readFileSync(path.join(__dirname, '../media/app.js'), 'utf8').replace('  void init();',
    `  globalThis.testApp = {state, setNote, renderList, renderComments, applySession, count, dateLabel, loadComments, loadReplies, loadList, showAuthor};\n${start ? '  void init();' : ''}`);
  vm.runInContext(source, context);
  return {
    ...context.testApp, document, window, created, sent, timers, observers,
    send: message => events.get('message')({data: message}),
    unload: () => events.get('beforeunload')(),
    runTimers(delay = 150) {for (const [id, timer] of [...timers]) if (timer.delay === delay) {timers.delete(id); timer.fn();}},
    tick: async () => {await Promise.resolve(); await Promise.resolve(); await Promise.resolve();},
  };
}
const note = {id: 'note123', title: 'TEST_TITLE', author: 'TEST_AUTHOR', commentCount: 123,
  desc: 'TEST_BODY', url: 'https://www.xiaohongshu.com/explore/note123', comments: [{id: 'root123', author: 'root author', content: 'COMMENT_CANARY', subCount: 1}], commentsHasMore: true};
const images = ['https://sns-img-bd.xhscdn.com/first.jpg', 'https://sns-img-bd.xhscdn.com/second.jpg'];
const videoUrl = 'https://sns-video-bd.xhscdn.com/test.mp4';
const get = (ui, id) => ui.document.getElementById(id);
const imageTrigger = (ui, label = '图片 1') => ui.created.find(node => node.isConnected && node.tag === 'button' && node.textContent === label);
const hover = trigger => trigger.parent.dispatch('mouseenter');
const leave = trigger => trigger.parent.dispatch('mouseleave');

function readyList(ui, view = 'feed') {
  ui.state.initialized = true; ui.state.hasCookie = true; ui.state.view = view;
  ui.state.query = {keyword: '阅读关键词', sort: 'time_descending', noteType: 2};
  get(ui, 'keyword').value = '阅读关键词'; get(ui, 'sort').value = 'time_descending'; get(ui, 'note-type').value = '2';
  if (view === 'author') {ui.state.author = {userId: 'author123', nickname: '作者甲'}; ui.state.previousView = 'search';}
  Object.assign(ui.state.list, {notes: [{...note, authorId: 'author123', cover: images[0]}], cursor: 'saved-cursor', page: 2, loaded: true});
  ui.renderList();
}

test('count preserves display strings while formatting finite numeric values', () => {
  const ui = app();
  assert.equal(ui.count('1.2万'), '1.2万'); assert.equal(ui.count('2亿+'), '2亿+');
  assert.equal(ui.count(12000), '1.2万'); assert.equal(ui.count('1,234'), '1,234');
  for (const value of [undefined, NaN, Infinity, -1, '<img src=x>']) assert.equal(ui.count(value), '0');
});

test('comment dates accept seconds and milliseconds and reject invalid values', () => {
  const ui = app();
  const seconds = 1793786400;
  assert.equal(ui.dateLabel(seconds), ui.dateLabel(seconds * 1000));
  assert.match(ui.dateLabel(seconds), /2026/);
  for (const value of [0, -1, undefined, Infinity, 1e30]) assert.equal(ui.dateLabel(value), '');
});

for (const hasCookie of [false, true]) {
  test(`session change (${hasCookie}) removes comment/reply DOM, metadata and account state`, () => {
    const ui = app(); ui.state.hasCookie = true; ui.state.initialized = true;
    ui.setNote(note);
    ui.state.replies.set('root123', {opened: true, items: [{content: 'REPLY_CANARY'}], pages: 1, hasMore: false});
    ui.renderComments();
    const list = ui.document.getElementById('comment-list');
    assert.match(list.textContent, /COMMENT_CANARY/); assert.match(list.textContent, /REPLY_CANARY/);
    ui.state.author = {userId: 'user123', nickname: 'OLD_AUTHOR'}; ui.state.view = 'author';
    ui.applySession(hasCookie);
    assert.equal(list.textContent, '');
    assert.equal(ui.document.getElementById('comments-heading').textContent, '评论');
    assert.equal(ui.document.getElementById('comments-section').hidden, true);
    assert.equal(ui.document.getElementById('detail-content').textContent.includes('TEST_BODY'), false);
    assert.equal(ui.state.detail, null); assert.equal(ui.state.replies.size, 0);
    assert.equal(ui.state.author, null); assert.equal(ui.state.view, 'feed');
  });
}

test('late comments and replies cannot repopulate DOM after session change', async () => {
  const ui = app(); ui.state.hasCookie = true; ui.setNote(note);
  const comments = ui.loadComments();
  ui.state.replies.set('root123', {opened: true, items: [], busy: false, pages: 0, hasMore: true, cursor: ''});
  const replies = ui.loadReplies('root123');
  const requests = ui.sent.slice();
  ui.applySession(false);
  for (const request of requests) ui.send({id: request.id, ok: true, result: {comments: [{id:'late123', content:'LATE_CANARY'}], hasMore:false}});
  await Promise.all([comments, replies]);
  assert.equal(ui.document.getElementById('comment-list').textContent, '');
  assert.equal(ui.state.comments.items.length, 0); assert.equal(ui.state.replies.size, 0);
});

test('late list response cannot restore old-account cards', async () => {
  const ui = app(); ui.state.hasCookie = true;
  const request = ui.loadList(); const id = ui.sent.at(-1).id;
  ui.applySession(false);
  ui.send({id, ok: true, result: {notes: [{id:'note123', title:'LATE_CANARY'}], cursor:'next'}});
  await request;
  assert.equal(ui.state.list.notes.length, 0);
  assert.equal(ui.document.getElementById('note-list').textContent, '');
});

test('session event supersedes stale init note before its acknowledgement', async () => {
  const ui = app({start: true}); const id = ui.sent[0].id;
  ui.send({event:'session', data:{hasCookie:false}});
  ui.send({id, ok:true, result:{mode:'note', hasCookie:true, note}});
  await ui.tick();
  assert.equal(ui.state.mode, 'note'); assert.equal(ui.state.hasCookie, false);
  assert.equal(ui.state.detail, null);
  assert.equal(ui.document.getElementById('comment-list').textContent, '');
});

test('untrusted note/comment markup is rendered as text and foreign media is ignored', () => {
  const ui = app(); ui.state.hasCookie = true;
  const markup = '<script>throw new Error("UNTRUSTED")</script>';
  ui.setNote({...note, title:markup, desc:markup, images:['javascript:alert(1)','https://xhscdn.com.evil.test/image'],
    videoUrl:'https://evil.test/video', comments:[{id:'root123', content:markup, author:markup}]});
  assert.ok(ui.document.getElementById('detail-content').textContent.includes(markup));
  assert.ok(ui.document.getElementById('comment-list').textContent.includes(markup));
  assert.equal(ui.created.some(node => ['script','img','video'].includes(node.tag)), false);
});

test('author badges use IDs, including initial comments, later pages and replies, never matching nicknames', async () => {
  const {normalizeComment} = require('../src/client');
  const owner = normalizeComment({id: 'root123', user_info: {nickname: 'TEST_AUTHOR', user_id: 'author123'}, sub_comment_count: 1});
  const sameName = normalizeComment({id: 'other123', user_info: {nickname: 'TEST_AUTHOR', user_id: 'other123'}});
  const missingId = normalizeComment({id: 'missing123', user_info: {nickname: 'TEST_AUTHOR'}});
  const ui = app(); readyList(ui); ui.setNote({...note, authorId: 'author123', comments: [owner, sameName, missingId]});
  const comments = get(ui, 'comment-list');
  assert.equal(comments.children[0].querySelector('.comment-author-badge').textContent, '作者');
  assert.equal(comments.children[1].querySelector('.comment-author-badge'), null);
  assert.equal(comments.children[2].querySelector('.comment-author-badge'), null);
  const page = ui.loadComments(); const request = ui.sent.at(-1);
  ui.send({id: request.id, ok: true, result: {comments: [{...owner, id: 'later123'}], hasMore: false}}); await page;
  assert.equal(comments.querySelectorAll('.comment-author-badge').length, 2);
  comments.children[0].querySelector('.reply-button').click();
  const replies = ui.sent.at(-1); assert.equal(replies.command, 'replies');
  ui.send({id: replies.id, ok: true, result: {comments: [{...owner, id: 'reply123'}, {...sameName, id: 'reply456'}], hasMore: false}}); await ui.tick();
  const nested = comments.querySelector('.replies');
  assert.equal(nested.children[0].querySelector('.comment-author-badge').textContent, '作者');
  assert.equal(nested.children[1].querySelector('.comment-author-badge'), null);
  ui.setNote({...note, comments: [missingId]});
  assert.equal(comments.querySelector('.comment-author-badge'), null);
});

test('comment and reply images remain text-only until hovered, focused or opened, including later pages', async () => {
  const {normalizeComment} = require('../src/client');
  const root = normalizeComment({id: 'root123', content: '<img src="https://evil.test/image">', sub_comment_count: 1,
    pictures: [images[0], images[0], 'https://foreign.test/image', 'http://sns-img-bd.xhscdn.com/second.jpg']});
  const ui = app(); readyList(ui); ui.setNote({...note, comments: [root]});
  const trigger = imageTrigger(ui, '评论图片 1');
  assert.ok(trigger); assert.ok(imageTrigger(ui, '评论图片 2')); assert.equal(imageTrigger(ui, '评论图片 3'), undefined);
  assert.equal(ui.document.requests.length, 0); assert.equal(ui.document.querySelectorAll('img').length, 0);
  assert.match(get(ui, 'comment-list').textContent, /<img src=/);
  hover(trigger); assert.equal(ui.document.requests.length, 0); ui.runTimers();
  const preview = ui.document.querySelectorAll('img')[0]; assert.equal(preview.src, images[0]);
  assert.equal(preview.referrerPolicy, 'no-referrer'); leave(trigger); assert.equal(preview.src, '');
  trigger.focus(); assert.equal(ui.document.querySelectorAll('img')[0].src, images[0]);
  trigger.click(); assert.equal(get(ui, 'image-dialog').open, true);
  get(ui, 'image-next').click(); assert.equal(get(ui, 'image-stage').children[0].src, images[1]);
  get(ui, 'image-close').click(); const requests = ui.document.requests.length;
  ui.renderComments();
  assert.equal(ui.document.activeElement, imageTrigger(ui, '评论图片 1'));
  assert.equal(ui.document.requests.length, requests); // Restored keyboard focus must not reload media.
  const page = ui.loadComments(); const request = ui.sent.at(-1);
  ui.send({id: request.id, ok: true, result: {comments: [normalizeComment({id: 'page123', pictures: [images[1]]})], hasMore: false}}); await page;
  assert.equal(get(ui, 'comment-list').querySelectorAll('.comment-images').length, 2);
  assert.equal(ui.document.requests.length, requests);
  get(ui, 'comment-list').children[0].querySelector('.reply-button').click();
  const reply = ui.sent.at(-1);
  ui.send({id: reply.id, ok: true, result: {comments: [normalizeComment({id: 'reply123', pictures: [{url_default: images[1]}]})], hasMore: false}}); await ui.tick();
  const replyTrigger = imageTrigger(ui, '回复图片 1'); assert.ok(replyTrigger);
  assert.equal(ui.document.requests.length, requests);
  replyTrigger.click(); assert.equal(get(ui, 'image-stage').children[0].src, images[1]);
  get(ui, 'image-close').click();
  hover(replyTrigger); const late = [...ui.timers.values()].find(timer => timer.delay === 150).fn;
  get(ui, 'comment-list').children[0].querySelector('.reply-button').click();
  const beforeLate = ui.document.requests.length; late(); replyTrigger.dispatch('focus'); replyTrigger.dispatch('click');
  assert.equal(ui.document.requests.length, beforeLate); assert.equal(imageTrigger(ui, '回复图片 1'), undefined);
  ui.setNote({...note, comments: [{id: 'unsafe123', images: ['data:image/png;base64,AA', 'https://user:pass@xhscdn.com/image', 'https://xhscdn.com.evil.test/image']}]});
  assert.equal(imageTrigger(ui, '评论图片 1'), undefined); assert.equal(ui.document.requests.length, beforeLate);
});

test('comment redraw cleans only comment media without disturbing body media', () => {
  const ui = app(); readyList(ui); ui.setNote({...note, images, comments: [{id: 'root123', images, subCount: 1}]});
  const root = imageTrigger(ui, '评论图片 1'); hover(root);
  const late = [...ui.timers.values()].find(timer => timer.delay === 150).fn;
  ui.renderComments(); late(); root.dispatch('click');
  assert.equal(ui.document.requests.length, 0);
  imageTrigger(ui, '评论图片 1').click(); const dialog = get(ui, 'image-stage').children[0];
  ui.renderComments(); dialog.dispatch('error'); dialog.dispatch('load');
  assert.equal(dialog.src, ''); assert.equal(get(ui, 'image-dialog').open, false);
  assert.equal(get(ui, 'image-stage').children.length, 0);
  imageTrigger(ui).focus(); const bodyPreview = ui.document.querySelectorAll('img')[0];
  ui.renderComments(); assert.equal(bodyPreview.src, images[0]); assert.equal(bodyPreview.isConnected, true);
  imageTrigger(ui).click(); const bodyImage = get(ui, 'image-stage').children[0];
  ui.renderComments(); assert.equal(bodyImage.src, images[0]); assert.equal(get(ui, 'image-dialog').open, true);
});

test('old QR cancellation and success events cannot disable or login a new attempt', () => {
  const ui=app();
  ui.document.getElementById('login-button').listeners.get('click')();
  const old=ui.sent.find(message=>message.command==='qrStart').args.attemptId;
  ui.document.getElementById('manual-tab').listeners.get('click')();
  ui.document.getElementById('qr-tab').listeners.get('click')();
  const current=ui.sent.filter(message=>message.command==='qrStart').at(-1).args.attemptId;
  assert.notEqual(old,current);
  ui.send({event:'login',data:{attemptId:old,status:'cancelled',message:'OLD_CANCEL'}});
  ui.send({event:'login',data:{attemptId:old,status:'success',message:'OLD_SUCCESS'}});
  assert.equal(ui.state.hasCookie,false);
  ui.send({event:'login',data:{attemptId:current,status:'waiting',message:'NEW_WAITING'}});
  assert.equal(ui.document.getElementById('qr-status').textContent,'NEW_WAITING');
  assert.equal(ui.document.getElementById('login-dialog').open,true);
});

test('explorer-style rows use theme colors and image previews stay viewport bounded without cropping', () => {
  const css = fs.readFileSync(path.join(__dirname, '../media/app.css'), 'utf8');
  const row = css.match(/\.note-row\s*\{([^}]+)\}/)[1];
  assert.match(row, /flex-direction:\s*column/);
  assert.doesNotMatch(row, /border/);
  assert.match(css, /\.note-row:hover\s*\{[^}]*--vscode-list-hoverBackground/);
  assert.match(css, /\.note-row:focus-within\s*\{[^}]*--vscode-list-focusBackground/);
  assert.match(css, /\.note-title-label\s*\{[^}]*-webkit-line-clamp:\s*2/);
  assert.match(css, /\.note-row-meta\s*\{[^}]*padding-inline-start:\s*var\(--note-label-inset\)/);
  const preview = css.match(/\.image-preview\s*\{([^}]+)\}/)[1];
  assert.match(preview, /width:\s*min\(320px, calc\(100vw - 28px\)\)/);
  assert.match(preview, /pointer-events:\s*none/);
  assert.match(css, /\.image-preview img\s*\{[^}]*height:\s*min\(320px, 55vh\)/);
  assert.match(css, /\.image-preview img\s*\{[^}]*object-fit:\s*contain/);
});

test('search uses a themed input with an inline submit and wraps filters as groups', () => {
  const css = fs.readFileSync(path.join(__dirname, '../media/app.css'), 'utf8');
  assert.match(css, /\.search-line\s*\{[^}]*--vscode-input-background/);
  assert.match(css, /\.search-line:focus-within\s*\{[^}]*--vscode-focusBorder/);
  assert.match(css, /\.search-filters\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(css, /\.search-filters label\s*\{[^}]*white-space:\s*nowrap/);
  const ui = app();
  const submit = get(ui, 'search-form').querySelector('.search-submit');
  assert.equal(submit.getAttribute('type'), 'submit');
  assert.equal(submit.getAttribute('aria-label'), '搜索笔记');
  assert.equal(submit.parent, get(ui, 'keyword').parent);
  for (const id of ['sort', 'note-type']) assert.equal(get(ui, id).tag, 'select');
});

test('header stays at viewport top with an opaque background while reading', () => {
  const css = fs.readFileSync(path.join(__dirname, '../media/app.css'), 'utf8');
  const header = css.match(/\.app-header\s*\{([^}]+)\}/)[1];
  assert.match(header, /position:\s*sticky/);
  assert.match(header, /top:\s*0/);
  assert.match(header, /background:\s*var\(--surface\)/);
  assert.match(header, /z-index:\s*[1-9]/);
  assert.match(css, /\.note-mode \.app-header\s*\{[^}]*flex-wrap:\s*wrap/);
  const ui = app(); readyList(ui); ui.setNote(note);
  ui.window.scrollTo(0, 2000);
  assert.equal(get(ui, 'note-back').hidden, false);
  assert.equal(get(ui, 'list-nav').hidden, true);
  get(ui, 'note-back').click();
  assert.equal(get(ui, 'list-nav').hidden, false);
});

test('logged-in header reveals logout only through the account disclosure', () => {
  const ui = app(); ui.renderList();
  assert.equal(get(ui, 'login-button').hidden, false);
  assert.equal(get(ui, 'account-menu').hidden, true);
  readyList(ui);
  assert.equal(get(ui, 'login-button').hidden, true);
  assert.equal(get(ui, 'account-menu').hidden, false);
  assert.equal(get(ui, 'account-menu').open, false);
  get(ui, 'account-menu').open = true;
  const sent = ui.sent.length;
  ui.window.dispatch('click', {target: get(ui, 'account-toggle')});
  assert.equal(get(ui, 'account-menu').open, true);
  assert.equal(ui.sent.length, sent);
  ui.window.dispatch('keydown', {key: 'Escape', preventDefault() {}});
  assert.equal(get(ui, 'account-menu').open, false);
  assert.equal(ui.document.activeElement, get(ui, 'account-toggle'));
  get(ui, 'account-menu').open = true;
  ui.window.dispatch('click', {target: ui.document.body});
  assert.equal(get(ui, 'account-menu').open, false);
  get(ui, 'account-menu').open = true; ui.setNote(note);
  assert.equal(get(ui, 'account-menu').open, false);
  assert.equal(get(ui, 'account-menu').hidden, true);
  assert.equal(get(ui, 'login-button').hidden, true);
  assert.equal(get(ui, 'note-nav').hidden, false);
  get(ui, 'note-back').click();
  assert.equal(get(ui, 'account-menu').open, false);
  assert.equal(get(ui, 'account-menu').hidden, false);
  assert.equal(get(ui, 'note-nav').hidden, true);
});

for (const ok of [true, false]) {
  test(`account menu logout (${ok ? 'success' : 'failure'}) closes menu and reconciles controls`, async () => {
    const ui = app(); readyList(ui); ui.setNote(note); get(ui, 'note-back').click();
    get(ui, 'account-menu').open = true;
    const pending = get(ui, 'session-button').click();
    const message = ui.sent.at(-1);
    assert.equal(message.command, 'logout');
    assert.equal(get(ui, 'account-menu').open, false);
    assert.equal(get(ui, 'session-button').disabled, true);
    ui.send({id: message.id, ok, result: {}, error: {kind: 'network', message: '测试失败'}});
    await pending;
    assert.equal(ui.state.hasCookie, !ok);
    assert.equal(get(ui, 'login-button').hidden, !ok);
    assert.equal(get(ui, 'account-menu').hidden, ok);
    assert.equal(get(ui, 'session-button').disabled, false);
    assert.equal(ui.state.detail, null);
    if (ok) assert.equal(ui.state.list.notes.length, 0);
    else assert.match(get(ui, 'note-list').textContent, /TEST_TITLE/);
  });
}

test('resting list and detail never request media and duplicate images share one control', async () => {
  const ui = app({start: true});
  ui.send({id: ui.sent[0].id, ok: true, result: {mode: 'feed', hasCookie: true}});
  await ui.tick();
  ui.send({id: ui.sent.at(-1).id, ok: true, result: {notes: [{...note, cover: images[0]}], cursor: 'next'}});
  await ui.tick();
  assert.ok(imageTrigger(ui, '查看封面'));
  ui.send({event: 'note', data: {...note, images: [...images, images[0]], videoUrl}});
  assert.ok(imageTrigger(ui, '图片 1')); assert.ok(imageTrigger(ui, '图片 2'));
  assert.equal(imageTrigger(ui, '图片 3'), undefined);
  assert.equal(ui.created.some(node => ['img', 'video'].includes(node.tag)), false);
  assert.deepEqual(ui.document.requests, []);
});

test('hover preview waits, leaving cancels even late callbacks, and only one preview is live', () => {
  const ui = app(); readyList(ui);
  const cover = imageTrigger(ui, '查看封面'); hover(cover);
  const late = [...ui.timers.values()].find(timer => timer.delay === 150).fn;
  assert.equal(ui.document.requests.length, 0);
  leave(cover); ui.runTimers(); late();
  assert.equal(ui.document.requests.length, 0);
  hover(cover); ui.runTimers();
  const first = ui.document.querySelectorAll('img')[0];
  assert.equal(first.src, images[0]); assert.equal(first.referrerPolicy, 'no-referrer');
  assert.equal(first.parent.parent, cover.parent);
  assert.ok(cover.getAttribute('aria-describedby'));
  leave(cover);
  assert.equal(first.src, ''); assert.equal(first.isConnected, false);
  first.dispatch('error');
  assert.equal(ui.document.querySelectorAll('img').length, 0);
  assert.equal(cover.getAttribute('aria-describedby'), null);

  ui.setNote({...note, images});
  const one = imageTrigger(ui); const two = imageTrigger(ui, '图片 2');
  one.focus();
  const previous = ui.document.querySelectorAll('img')[0];
  two.focus();
  assert.equal(previous.src, ''); assert.equal(previous.isConnected, false);
  assert.equal(ui.document.querySelectorAll('img').length, 1);
  assert.equal(ui.document.querySelectorAll('img')[0].src, images[1]);
  get(ui, 'note-back').focus();
  assert.equal(ui.document.querySelectorAll('img').length, 0);
});

test('enlarged stills and motion photos share a compact viewport-bounded dialog', () => {
  const css = fs.readFileSync(path.join(__dirname, '../media/app.css'), 'utf8');
  const dialog = css.match(/\.image-dialog\s*\{([^}]+)\}/)[1];
  assert.match(dialog, /width:\s*min\(520px, 88vw\)/);
  assert.match(dialog, /height:\s*min\(520px, 72vh\)/);
  assert.match(css, /\.dialog-image,\s*\.dialog-motion\s*\{[^}]*object-fit:\s*contain/);
});

test('image dialog navigates within sidebar, removes old sources, and closes without focus preview', () => {
  const ui = app(); ui.state.hasCookie = true; ui.setNote({...note, images});
  const trigger = imageTrigger(ui); trigger.focus();
  const preview = ui.document.querySelectorAll('img')[0]; trigger.click();
  assert.equal(preview.src, ''); assert.equal(preview.isConnected, false);
  assert.equal(get(ui, 'image-dialog').open, true);
  assert.equal(get(ui, 'image-prev').disabled, true);
  assert.equal(get(ui, 'image-next').disabled, false);
  const first = get(ui, 'image-stage').children[0];
  assert.equal(first.src, images[0]); assert.equal(first.referrerPolicy, 'no-referrer');
  get(ui, 'image-next').click();
  assert.equal(first.src, ''); assert.equal(first.isConnected, false);
  assert.equal(get(ui, 'image-stage').children[0].src, images[1]);
  assert.equal(get(ui, 'image-next').disabled, true);
  first.dispatch('load'); first.dispatch('error');
  assert.equal(get(ui, 'image-stage').children.length, 1);
  assert.equal(get(ui, 'image-title').textContent, '2 / 2');
  get(ui, 'image-dialog').dispatch('keydown', {key: 'ArrowLeft'});
  assert.equal(get(ui, 'image-stage').children[0].src, images[0]);
  const last = get(ui, 'image-stage').children[0];
  const requests = ui.document.requests.length;
  get(ui, 'image-close').click();
  assert.equal(last.src, ''); assert.equal(get(ui, 'image-dialog').open, false);
  assert.equal(ui.document.querySelectorAll('img').length, 0);
  assert.equal(ui.document.activeElement, trigger);
  assert.equal(ui.document.requests.length, requests);
  assert.equal(ui.sent.length, 0);
  last.dispatch('error'); last.dispatch('load');
  assert.equal(get(ui, 'image-stage').children.length, 0);
  assert.equal(get(ui, 'image-status').textContent, '');
  trigger.click();
  let prevented = false;
  get(ui, 'image-dialog').dispatch('cancel', {preventDefault() {prevented = true;}});
  assert.equal(prevented, true); assert.equal(get(ui, 'image-dialog').open, false);
  assert.equal(ui.document.querySelectorAll('img').length, 0);
});

test('native motion photos are marked, preview stills, and play the whole clip muted only in the dialog', () => {
  const ui = app(); readyList(ui);
  ui.setNote({...note, images: [{url: images[0]}, {url: images[0], live: true, motionUrl: videoUrl}, {url: images[1]}]});
  const trigger = imageTrigger(ui, '动态照片 2 · 放大后播放');
  assert.ok(trigger);
  assert.match(trigger.getAttribute('aria-label'), /静态封面.*放大后播放/);
  assert.deepEqual(ui.document.requests, []);
  hover(trigger); ui.runTimers();
  assert.deepEqual(ui.document.requests, [images[0]]);
  leave(trigger); trigger.focus();
  assert.deepEqual(ui.document.requests, [images[0], images[0]]);
  assert.equal(ui.document.querySelectorAll('video').length, 0);
  trigger.click();
  const video = get(ui, 'image-stage').children[0];
  assert.equal(get(ui, 'image-dialog').open, true);
  assert.equal(get(ui, 'image-title').textContent, '2 / 3 · 动态照片');
  assert.equal(video.src, videoUrl);
  assert.equal(video.getAttribute('poster'), images[0]);
  assert.equal(video.muted, true); assert.equal(video.defaultMuted, true);
  assert.equal(video.controls, true); assert.equal(video.plays, 1); assert.ok(!video.loop);
  video.dispatch('playing');
  video.currentTime = 8; video.dispatch('timeupdate');
  assert.equal(video.paused, 0); assert.equal(video.src, videoUrl);
  video.dispatch('ended'); assert.equal(video.isConnected, true); // Controls remain available to replay.
  get(ui, 'image-next').click();
  assert.equal(video.src, ''); assert.equal(video.getAttribute('poster'), null);
  assert.equal(video.paused, 1); assert.equal(video.loads, 1);
  assert.equal(get(ui, 'image-stage').children[0].src, images[1]);
  video.dispatch('error'); video.dispatch('playing');
  assert.equal(get(ui, 'image-stage').children[0].src, images[1]);
  get(ui, 'image-prev').click();
  const second = get(ui, 'image-stage').children[0];
  assert.equal(second.plays, 1); assert.equal(second.muted, true);
  get(ui, 'image-dialog').dispatch('cancel');
  assert.equal(second.src, ''); assert.equal(second.isConnected, false);
});

test('native motion photos retain their still when the clip is unavailable', async () => {
  const ui = app(); readyList(ui);
  ui.document.playResult = () => Promise.reject(new Error('autoplay blocked'));
  ui.setNote({...note, images: [
    {url: images[0], live: true, motionUrl: videoUrl},
    {url: images[1], live: true, motionUrl: 'https://foreign.test/invalid.mp4'},
  ]});
  imageTrigger(ui, '动态照片 1 · 放大后播放').click();
  const video = get(ui, 'image-stage').children[0];
  await ui.tick();
  assert.match(get(ui, 'image-status').textContent, /手动播放/);
  assert.equal(video.controls, true);
  video.dispatch('error');
  const still = get(ui, 'image-stage').children[0];
  assert.equal(video.src, ''); assert.equal(video.paused, 1);
  assert.equal(still.src, images[0]);
  still.dispatch('load');
  assert.match(get(ui, 'image-status').textContent, /播放失败/);
  get(ui, 'image-next').click();
  assert.equal(get(ui, 'image-stage').children[0].src, images[1]);
  assert.match(get(ui, 'image-status').textContent, /未获取到动态片段/);
  assert.equal(ui.document.requests.some(url => url.includes('foreign.test')), false);
});

for (const cleanup of ['detail-change', 'back', 'logout', 'account-switch', 'unload']) {
  test(`${cleanup} releases a motion clip and ignores a pending play rejection`, async () => {
    const ui = app(); readyList(ui);
    let rejectPlay;
    ui.document.playResult = () => new Promise((_resolve, reject) => {rejectPlay = reject;});
    ui.setNote({...note, images: [{url: images[0], live: true, motionUrl: videoUrl}]});
    imageTrigger(ui, '动态照片 1 · 放大后播放').click();
    const video = get(ui, 'image-stage').children[0];
    if (cleanup === 'detail-change') ui.setNote({...note, id: 'other-note'});
    else if (cleanup === 'back') get(ui, 'note-back').click();
    else if (cleanup === 'unload') ui.unload();
    else ui.applySession(cleanup === 'account-switch');
    rejectPlay(new Error('cancelled')); await ui.tick();
    video.dispatch('error'); video.dispatch('playing');
    assert.equal(video.src, ''); assert.equal(video.getAttribute('poster'), null);
    assert.equal(video.paused, 1); assert.equal(video.loads, 1);
    assert.equal(get(ui, 'image-stage').children.length, 0);
    assert.equal(get(ui, 'image-dialog').open, false);
    assert.equal(get(ui, 'image-status').textContent, '');
  });
}

test('missing video sources get an official webpage fallback without changing ordinary video playback', () => {
  const ui = app(); readyList(ui);
  const expected = /未获取到视频播放地址/;
  ui.setNote({...note, type: 'video'});
  assert.match(get(ui, 'detail-content').textContent, expected);
  assert.equal(imageTrigger(ui, '加载视频'), undefined);
  assert.equal(get(ui, 'open-source').hidden, false);
  get(ui, 'open-source').click();
  assert.equal(ui.sent.at(-1).command, 'openExternal');
  assert.equal(ui.sent.at(-1).args.url, note.url);
  ui.state.list.notes[0].type = 'video';
  ui.setNote({...note, type: 'normal'});
  assert.match(get(ui, 'detail-content').textContent, expected);
  ui.setNote({...note, id: 'unrelated', type: 'normal'});
  assert.doesNotMatch(get(ui, 'detail-content').textContent, expected);
  ui.setNote({...note, videoUrl});
  assert.doesNotMatch(get(ui, 'detail-content').textContent, expected);
  assert.deepEqual(ui.document.requests, []);
  imageTrigger(ui, '加载视频').click();
  const video = ui.document.querySelectorAll('video')[0];
  assert.equal(video.src, videoUrl); assert.equal(video.controls, true);
  assert.equal(video.plays, 0); assert.ok(!video.muted);
  imageTrigger(ui, '关闭视频').click();
  assert.equal(video.src, '');
});

test('unsafe image URLs produce no buttons or requests; allowed HTTP URLs are upgraded to HTTPS', () => {
  const unsafe = ['javascript:alert(1)', 'data:image/png;base64,AA', 'file:///tmp/image', 'ftp://xhscdn.com/image',
    'https://evil.test/image', 'https://xhscdn.com.evil.test/image', 'https://evilxhscdn.com/image',
    'https://user:password@xhscdn.com/image', 'https://xhscdn.com:8443/image', '//xhscdn.com/image'];
  const ui = app(); readyList(ui);
  ui.state.list.notes = unsafe.map((cover, index) => ({id: String(index), title: 'unsafe', cover})); ui.renderList();
  assert.equal(imageTrigger(ui, '查看封面'), undefined);
  ui.setNote({...note, images: unsafe, videoUrl: unsafe[4]});
  assert.equal(imageTrigger(ui), undefined);
  assert.equal(ui.document.requests.length, 0);
  ui.setNote({...note, images: ['http://sns-img-bd.xhscdn.com/first.jpg']});
  imageTrigger(ui).click();
  assert.equal(get(ui, 'image-stage').children[0].src, images[0]);
});

for (const cleanup of ['detail-change', 'back', 'logout', 'account-switch', 'unload']) {
  test(`${cleanup} clears preview timers, dialog images and video; late callbacks cannot restore media`, () => {
    const ui = app(); readyList(ui); ui.setNote({...note, images, videoUrl, comments: [{id: 'root123', images, subCount: 1}]});
    ui.state.replies.set('root123', {opened: true, items: [{id: 'reply123', images}], pages: 1, hasMore: false}); ui.renderComments();
    const trigger = imageTrigger(ui, '评论图片 1'); hover(trigger);
    const late = [...ui.timers.values()].find(timer => timer.delay === 150).fn;
    trigger.click(); const dialogImage = get(ui, 'image-stage').children[0];
    const videoToggle = ui.created.find(node => node.isConnected && node.textContent === '加载视频' && node.tag === 'button');
    videoToggle.click(); const video = ui.document.querySelectorAll('video')[0];
    const other = imageTrigger(ui, '回复图片 1'); hover(other);
    const cleanupNow = () => {
      if (cleanup === 'detail-change') ui.setNote({...note, id: 'other-note'});
      else if (cleanup === 'back') get(ui, 'note-back').click();
      else if (cleanup === 'unload') ui.unload();
      else ui.applySession(cleanup === 'account-switch');
    };
    cleanupNow();
    ui.runTimers(); late(); dialogImage.dispatch('error'); dialogImage.dispatch('load'); video.dispatch('error');
    assert.equal(dialogImage.src, ''); assert.equal(get(ui, 'image-stage').children.length, 0);
    assert.equal(get(ui, 'image-dialog').open, false); assert.equal(ui.document.querySelectorAll('img').length, 0);
    assert.equal(video.src, ''); assert.ok(video.paused > 0); assert.ok(video.loads > 0);
    assert.equal([...ui.timers.values()].some(timer => timer.delay === 150), false);
  });
}

test('list rerender cancels previews/dialogs and detached image buttons cannot fetch', () => {
  const ui = app(); readyList(ui);
  const cover = imageTrigger(ui, '查看封面'); hover(cover);
  const late = [...ui.timers.values()].find(timer => timer.delay === 150).fn;
  ui.renderList(); late(); cover.dispatch('focus'); cover.dispatch('click');
  assert.equal(ui.document.requests.length, 0);
  const current = imageTrigger(ui, '查看封面'); hover(current); ui.runTimers();
  const image = ui.document.querySelectorAll('img')[0]; ui.renderList(); image.dispatch('error');
  assert.equal(image.src, ''); assert.equal(ui.document.querySelectorAll('img').length, 0);
  imageTrigger(ui, '查看封面').click(); const dialogImage = get(ui, 'image-stage').children[0];
  ui.renderList(); assert.equal(dialogImage.src, ''); assert.equal(get(ui, 'image-dialog').open, false);
});

for (const view of ['feed', 'search', 'author']) {
  test(`note and back retain ${view} items, cursor, page, controls and scroll without refetching`, async () => {
    const ui = app(); readyList(ui, view); ui.window.scrollY = 438;
    const list = ui.state.list; const query = ui.state.query; const author = ui.state.author;
    const title = ui.created.find(node => node.isConnected && node.className === 'note-title');
    const open = title.click(); const request = ui.sent.at(-1);
    assert.equal(request.command, 'openNote');
    assert.equal(ui.state.mode, 'feed');
    ui.send({event: 'note', data: note});
    assert.equal(get(ui, 'note-back').hidden, false); assert.equal(ui.window.scrollY, 0);
    ui.send({id: request.id, ok: true, result: {}}); await open;
    get(ui, 'note-back').click();
    assert.equal(ui.state.mode, 'feed'); assert.equal(ui.state.detail, null);
    assert.equal(ui.state.list, list); assert.equal(ui.state.list.generation, list.generation);
    assert.equal(ui.state.view, view); assert.equal(ui.state.query, query); assert.equal(ui.state.author, author);
    assert.equal(ui.state.list.cursor, 'saved-cursor'); assert.equal(ui.state.list.page, 2);
    assert.equal(ui.state.list.notes.length, 1); assert.equal(ui.window.scrollY, 438);
    assert.equal(get(ui, 'keyword').value, '阅读关键词'); assert.equal(get(ui, 'sort').value, 'time_descending');
    assert.equal(get(ui, 'note-type').value, '2'); assert.equal(get(ui, 'note-back').hidden, true);
    assert.equal(ui.sent.filter(message => ['feed', 'search', 'userNotes'].includes(message.command)).length, 0);
    assert.equal(ui.sent.at(-1).command, 'closeNote'); assert.deepEqual(Object.keys(ui.sent.at(-1).args), []);
  });
}

for (const view of ['feed', 'search', 'author']) {
  test(`previous/next traverse cached ${view} notes directly and return without refreshing or losing scroll`, async () => {
    const ui = app(); readyList(ui, view); ui.window.scrollY = 438;
    const list = ui.state.list; const query = ui.state.query; const author = ui.state.author;
    const sequence = [note, {...note, id: 'second123', title: 'SECOND', xsecToken: 'second-token'}, {...note, id: 'third123', title: 'THIRD', xsecToken: 'third-token'}];
    list.notes = sequence; ui.renderList();
    const opening = get(ui, 'note-list').children[0].querySelector('.note-title').click();
    const initial = ui.sent.at(-1);
    ui.send({event: 'note', data: sequence[0]}); ui.send({id: initial.id, ok: true, result: {}}); await opening;
    assert.equal(get(ui, 'note-nav').hidden, false); assert.equal(get(ui, 'account-menu').hidden, true);
    assert.equal(get(ui, 'note-prev').disabled, true); assert.equal(get(ui, 'note-next').disabled, false);
    for (const [control, index] of [['note-next', 1], ['note-next', 2], ['note-prev', 1], ['note-prev', 0]]) {
      ui.window.scrollY = 1600;
      const pending = get(ui, control).click(); const request = ui.sent.at(-1);
      assert.equal(request.command, 'openNote'); assert.equal(request.args.noteId, sequence[index].id);
      assert.equal(request.args.xsecToken, sequence[index].xsecToken || '');
      assert.equal(get(ui, 'note-prev').disabled, true); assert.equal(get(ui, 'note-next').disabled, true);
      get(ui, 'note-next').click(); get(ui, 'note-prev').dispatch('click');
      assert.equal(ui.sent.at(-1), request); // Guard duplicate/programmatic navigation during a request.
      ui.send({event: 'note', data: sequence[index]});
      assert.equal(get(ui, 'note-next').disabled, true);
      ui.send({id: request.id, ok: true, result: {}}); await pending;
      assert.equal(ui.state.detail.id, sequence[index].id); assert.equal(ui.window.scrollY, 0);
      assert.equal(get(ui, 'note-prev').disabled, index === 0);
      assert.equal(get(ui, 'note-next').disabled, false); // The final cached note can still page using saved-cursor.
    }
    get(ui, 'note-back').click();
    assert.equal(ui.state.list, list); assert.equal(ui.state.query, query); assert.equal(ui.state.author, author);
    assert.equal(ui.state.view, view); assert.equal(ui.window.scrollY, 438);
    assert.equal(list.cursor, 'saved-cursor'); assert.equal(list.page, 2);
    assert.equal(get(ui, 'account-menu').hidden, false); assert.equal(get(ui, 'note-nav').hidden, true);
    assert.equal(ui.sent.filter(message => ['feed', 'search', 'userNotes'].includes(message.command)).length, 0);
  });
}

test('failed note navigation keeps current detail and allows a manual retry', async () => {
  const ui = app(); readyList(ui); const next = {...note, id: 'next123'};
  ui.state.list.notes.push(next); ui.setNote({...note, images}); ui.window.scrollY = 1600;
  const opening = get(ui, 'note-next').click(); const request = ui.sent.at(-1);
  ui.send({id: request.id, ok: false, error: {message: 'NAV_ERROR'}}); await opening;
  assert.equal(ui.state.detail.id, note.id); assert.equal(ui.window.scrollY, 1600);
  assert.match(get(ui, 'notice').textContent, /NAV_ERROR/);
  assert.equal(get(ui, 'note-next').disabled, false);
  ui.send({event: 'note', data: {...next, desc: 'LATE_DETAIL'}});
  assert.equal(ui.state.detail.id, note.id); assert.doesNotMatch(get(ui, 'detail-content').textContent, /LATE_DETAIL/);
  imageTrigger(ui).click(); assert.equal(get(ui, 'image-dialog').open, true);
  get(ui, 'image-close').click();
  const retry = get(ui, 'note-next').click(); const fresh = ui.sent.at(-1);
  ui.send({event: 'note', data: next}); ui.send({id: fresh.id, ok: true, result: {}}); await retry;
  assert.equal(ui.state.detail.id, next.id);
});

for (const cleanup of ['back', 'account-switch', 'unload']) {
  test(`${cleanup} invalidates a pending note navigation and its late event/error`, async () => {
    const ui = app(); readyList(ui); ui.state.list.notes.push({...note, id: 'next123'}); ui.setNote(note);
    const opening = get(ui, 'note-next').click(); const request = ui.sent.at(-1);
    if (cleanup === 'back') get(ui, 'note-back').click();
    else if (cleanup === 'account-switch') ui.send({event: 'session', data: {hasCookie: true}});
    else ui.unload();
    ui.send({event: 'note', data: {...note, id: 'next123', desc: 'STALE_NAV_BODY'}});
    ui.send({id: request.id, ok: false, error: {message: 'STALE_NAV_ERROR'}});
    if (cleanup !== 'unload') await opening; // Unload deliberately discards all pending RPC promises.
    assert.doesNotMatch(get(ui, 'detail-content').textContent, /STALE_NAV_BODY/);
    assert.doesNotMatch(get(ui, 'notice').textContent, /STALE_NAV_ERROR/);
    if (cleanup === 'back') {
      const fresh = get(ui, 'note-list').children[0].querySelector('.note-title').click(); const message = ui.sent.at(-1);
      ui.send({event: 'note', data: note}); ui.send({id: message.id, ok: true, result: {}}); await fresh;
      assert.equal(get(ui, 'note-next').disabled, false);
    } else if (cleanup === 'account-switch') {
      assert.equal(ui.state.detail, null); assert.equal(get(ui, 'note-next').disabled, true);
    }
  });
}

test('navigation keeps the opening list as its source even when tabs change while loading', async () => {
  const ui = app(); readyList(ui); ui.state.list.notes.push({...note, id: 'next123'}); ui.window.scrollY = 280;
  const opening = get(ui, 'note-list').children[0].querySelector('.note-title').click(); const request = ui.sent.at(-1);
  get(ui, 'search-tab').click(); ui.window.scrollY = 65;
  ui.send({event: 'note', data: note}); ui.send({id: request.id, ok: true, result: {}}); await opening;
  assert.equal(ui.state.view, 'feed'); assert.equal(get(ui, 'note-next').disabled, false);
  get(ui, 'note-back').click(); assert.equal(ui.window.scrollY, 280);
  get(ui, 'search-tab').click(); assert.equal(ui.window.scrollY, 65);
  assert.equal(ui.sent.some(message => ['feed', 'search'].includes(message.command)), false);
});

test('missing or replaced source lists disable both note directions without fetching', () => {
  const ui = app(); readyList(ui); ui.setNote({...note, id: 'not-in-list'});
  assert.equal(get(ui, 'note-prev').disabled, true); assert.equal(get(ui, 'note-next').disabled, true);
  ui.state.list.notes.push({...note, id: 'next123'}); ui.setNote(note);
  assert.equal(get(ui, 'note-next').disabled, false);
  ui.state.lists.feed = {...ui.state.list}; ui.renderList();
  assert.equal(get(ui, 'note-prev').disabled, true); assert.equal(get(ui, 'note-next').disabled, true);
  get(ui, 'note-next').dispatch('click'); assert.equal(ui.sent.length, 0);
});

for (const beforeBack of [false, true]) {
  test(`pending list response ${beforeBack ? 'before' : 'after'} back stays usable with saved pagination`, async () => {
    const ui = app(); readyList(ui, 'search');
    const list = ui.state.list; const generation = list.generation;
    const loading = ui.loadList(); const request = ui.sent.at(-1);
    assert.equal(request.command, 'search'); assert.equal(request.args.page, 3);
    ui.send({event: 'note', data: {...note, images}});
    imageTrigger(ui).click();
    assert.equal(ui.state.list.generation, generation);
    if (!beforeBack) get(ui, 'note-back').click();
    ui.send({id: request.id, ok: true, result: {notes: [{id: 'next-note', title: 'NEXT_PAGE'}], cursor: 'next-cursor'}});
    await loading;
    assert.equal(ui.state.list, list); assert.equal(list.busy, false);
    assert.equal(list.page, 3); assert.equal(list.cursor, 'next-cursor'); assert.equal(list.notes.length, 2);
    if (beforeBack) {
      assert.equal(get(ui, 'note-next').disabled, false); // Already-pending list pagination extends the navigation source.
      assert.equal(ui.state.mode, 'note'); assert.equal(get(ui, 'image-dialog').open, true);
      assert.equal(get(ui, 'image-stage').children[0].src, images[0]);
      get(ui, 'note-back').click();
    }
    assert.equal(get(ui, 'list-more').disabled, false); assert.equal(get(ui, 'list-more').hidden, false);
    assert.match(get(ui, 'note-list').textContent, /NEXT_PAGE/);
    get(ui, 'list-more').click();
    const next = ui.sent.at(-1); assert.equal(next.command, 'search'); assert.equal(next.args.page, 4);
    ui.send({id: next.id, ok: true, result: {notes: [], cursor: ''}}); await ui.tick();
    assert.equal(list.busy, false);
  });
}

test('pending feed pagination error in detail clears busy and can be retried after back', async () => {
  const ui = app(); readyList(ui);
  const loading = ui.loadList(); const request = ui.sent.at(-1);
  assert.equal(request.args.cursor, 'saved-cursor');
  ui.setNote(note);
  ui.send({id: request.id, ok: false, error: {message: 'PAGE_ERROR'}}); await loading;
  assert.equal(ui.state.list.busy, false); assert.equal(ui.state.list.cursor, 'saved-cursor');
  get(ui, 'note-back').click();
  assert.equal(get(ui, 'list-more').disabled, false); assert.match(get(ui, 'list-more').textContent, /重试/);
  get(ui, 'list-more').click(); assert.equal(ui.sent.at(-1).args.cursor, 'saved-cursor');
});

test('back supersedes old init and late note events; fresh open remains accepted', async () => {
  const ui = app({start: true}); const initId = ui.sent[0].id; readyList(ui, 'search');
  ui.send({event: 'note', data: note}); get(ui, 'note-back').click();
  ui.send({event: 'note', data: {...note, desc: 'LATE_NOTE'}});
  ui.send({id: initId, ok: true, result: {mode: 'note', hasCookie: true, note}}); await ui.tick();
  assert.equal(ui.state.mode, 'feed'); assert.equal(ui.state.detail, null);
  assert.equal(ui.state.view, 'search'); assert.equal(ui.state.list.cursor, 'saved-cursor');
  assert.equal(ui.sent.filter(message => ['feed', 'search'].includes(message.command)).length, 0);
  const title = ui.created.find(node => node.isConnected && node.className === 'note-title'); title.click();
  ui.send({event: 'note', data: {...note, desc: 'FRESH_NOTE'}});
  assert.equal(ui.state.mode, 'note'); assert.match(get(ui, 'detail-content').textContent, /FRESH_NOTE/);
});

test('back during pending open ignores its delayed event/error and sends cancellation immediately', async () => {
  const ui = app(); readyList(ui);
  const title = ui.created.find(node => node.isConnected && node.className === 'note-title');
  const opening = title.click(); const request = ui.sent.at(-1);
  get(ui, 'note-back').dispatch('click');
  assert.equal(ui.sent.at(-1).command, 'closeNote');
  ui.send({event: 'note', data: note});
  ui.send({id: request.id, ok: false, error: {message: 'STALE_OPEN_ERROR'}}); await opening;
  assert.equal(ui.state.mode, 'feed'); assert.equal(ui.state.detail, null);
  assert.doesNotMatch(get(ui, 'notice').textContent, /STALE_OPEN_ERROR/);
  assert.equal(get(ui, 'note-list').children[0].querySelector('button').disabled, false);
});

test('back invalidates pending comment and reply results without changing list generation', async () => {
  const ui = app(); readyList(ui); const generation = ui.state.list.generation; ui.setNote(note);
  const comments = ui.loadComments();
  ui.state.replies.set('root123', {opened: true, items: [], busy: false, pages: 0, hasMore: true, cursor: ''});
  const replies = ui.loadReplies('root123'); const requests = ui.sent.slice();
  get(ui, 'note-back').click();
  for (const request of requests) ui.send({id: request.id, ok: true, result: {comments: [{id: 'late', content: 'LATE_CONTENT'}], hasMore: true}});
  await Promise.all([comments, replies]);
  assert.equal(ui.state.list.generation, generation); assert.equal(ui.state.replies.size, 0);
  assert.equal(ui.state.comments.items.length, 0); assert.equal(get(ui, 'comment-list').textContent, '');
});

test('detail author click clears the note and navigates directly in the sidebar', () => {
  const ui = app(); readyList(ui, 'search'); ui.setNote({...note, authorId: 'new-author'});
  const author = get(ui, 'detail-content').querySelector('.author-button'); author.click();
  assert.equal(ui.state.mode, 'feed'); assert.equal(ui.state.view, 'author'); assert.equal(ui.state.previousView, 'search');
  assert.equal(ui.state.author.userId, 'new-author');
  assert.equal(ui.sent[0].command, 'closeNote'); assert.equal(ui.sent[1].command, 'userNotes');
});

test('sidebar init may restore current note without requesting list or resting images', async () => {
  const ui = app({start: true});
  ui.send({id: ui.sent[0].id, ok: true, result: {mode: 'note', hasCookie: true, note: {...note, images}}});
  await ui.tick();
  assert.equal(ui.state.mode, 'note'); assert.equal(ui.state.detail.title, note.title);
  assert.equal(get(ui, 'note-back').hidden, false); assert.match(get(ui, 'detail-content').textContent, /TEST_BODY/);
  assert.equal(ui.sent.length, 1); assert.equal(ui.document.requests.length, 0);
  assert.equal(get(ui, 'note-nav').hidden, false);
  assert.equal(get(ui, 'note-prev').disabled, true); assert.equal(get(ui, 'note-next').disabled, true);
  get(ui, 'note-back').click();
  assert.equal(ui.state.mode, 'feed'); assert.equal(ui.sent.at(-1).command, 'closeNote');
  assert.equal(ui.sent.some(message => message.command === 'feed'), false);
});

test('a hidden-list rerender preserves a detail keyboard preview and its pending hover', async () => {
  const ui = app(); readyList(ui); const loading = ui.loadList(); const request = ui.sent.at(-1);
  ui.setNote({...note, images});
  const trigger = imageTrigger(ui); trigger.focus(); const preview = ui.document.querySelectorAll('img')[0];
  ui.send({id: request.id, ok: true, result: {notes: [], cursor: 'next'}}); await loading;
  assert.equal(preview.isConnected, true); assert.equal(preview.src, images[0]);
  leave(trigger); hover(trigger);
  ui.renderList(); ui.runTimers();
  assert.equal(ui.document.querySelectorAll('img').length, 1);
  assert.equal(ui.document.querySelectorAll('img')[0].src, images[0]);
});

test('preview and dialog errors clear image sources and can be manually retried', () => {
  const ui = app(); ui.state.hasCookie = true; ui.setNote({...note, images});
  const trigger = imageTrigger(ui); trigger.focus();
  const preview = ui.document.querySelectorAll('img')[0]; preview.dispatch('error');
  assert.equal(preview.src, ''); assert.match(trigger.parent.textContent, /预览加载失败/);
  trigger.click(); const image = get(ui, 'image-stage').children[0]; image.dispatch('error');
  assert.equal(image.src, ''); assert.equal(get(ui, 'image-stage').children.length, 0);
  assert.match(get(ui, 'image-status').textContent, /加载失败/);
  get(ui, 'image-close').click(); trigger.click();
  assert.equal(get(ui, 'image-stage').children[0].src, images[0]);
});

test('login opens locally in sidebar detail instead of routing through another webview', () => {
  const ui = app(); ui.setNote(note);
  get(ui, 'login-button').click();
  assert.equal(get(ui, 'login-dialog').open, true);
  assert.equal(ui.sent.at(-1).command, 'qrStart');
});

function search(ui, keyword = '测试搜索') {
  get(ui, 'keyword').value = keyword;
  get(ui, 'search-form').dispatch('submit');
  return ui.sent.at(-1);
}

function listReply(ui, request, title, cursor = 'next') {
  ui.send({id: request.id, ok: true, result: {notes: [{...note, id: `${request.command}123`, title, authorId: 'author123', cover: images[0]}], cursor}});
}

test('tab switches including repeated active clicks preserve both lists, filters and independent scroll without requests', async () => {
  const ui = app(); readyList(ui); const feed = ui.state.list;
  ui.window.scrollY = 480;
  get(ui, 'search-tab').click();
  assert.equal(ui.sent.length, 0); assert.equal(ui.state.list.loaded, false);
  assert.equal(ui.window.scrollY, 0); assert.equal(get(ui, 'search-form').hidden, false);
  const request = search(ui, '搜索甲');
  assert.equal(request.command, 'search');
  listReply(ui, request, 'SEARCH_CARD'); await ui.tick();
  const resultList = ui.state.list; const query = ui.state.query;
  ui.window.scrollY = 290;
  // Preserve even an unsubmitted draft; switching is not another search submission.
  get(ui, 'keyword').value = '未提交草稿'; get(ui, 'sort').value = 'general';
  const sent = ui.sent.length;
  for (let i = 0; i < 2; i++) {
    get(ui, 'feed-tab').click();
    assert.equal(ui.state.list, feed); assert.equal(ui.window.scrollY, 480);
    assert.match(get(ui, 'note-list').textContent, /TEST_TITLE/);
    assert.doesNotMatch(get(ui, 'note-list').textContent, /SEARCH_CARD/);
    get(ui, 'feed-tab').click(); assert.equal(ui.window.scrollY, 480);
    get(ui, 'search-tab').click();
    assert.equal(ui.state.list, resultList); assert.equal(ui.window.scrollY, 290);
    assert.equal(resultList.cursor, 'next'); assert.equal(resultList.page, 1);
    assert.equal(ui.state.query, query); assert.equal(query.keyword, '搜索甲');
    assert.equal(get(ui, 'keyword').value, '未提交草稿'); assert.equal(get(ui, 'sort').value, 'general');
    assert.match(get(ui, 'note-list').textContent, /SEARCH_CARD/);
    get(ui, 'search-tab').click(); assert.equal(ui.window.scrollY, 290);
  }
  assert.equal(ui.sent.length, sent); assert.equal(ui.document.requests.length, 0);
});

test('first search visit stays idle with a saved keyword and has no decorative glyph', () => {
  const ui = app(); readyList(ui);
  get(ui, 'search-tab').click();
  assert.equal(ui.sent.length, 0); assert.equal(ui.state.list.busy, false);
  assert.equal(ui.state.list.notes.length, 0); assert.equal(get(ui, 'list-more').hidden, true);
  assert.match(get(ui, 'list-empty').textContent, /刷新/);
  assert.equal(ui.document.querySelectorAll('.empty-glyph').length, 0);
  get(ui, 'feed-tab').click(); assert.equal(ui.sent.length, 0);
});

test('switching to search before init only loads initial discover in background, never submits the draft', async () => {
  const ui = app({start: true}); const init = ui.sent[0];
  get(ui, 'keyword').value = '草稿'; get(ui, 'search-tab').click();
  assert.equal(ui.sent.length, 1);
  ui.send({id: init.id, ok: true, result: {mode: 'feed', hasCookie: true}}); await ui.tick();
  const request = ui.sent.at(-1); assert.equal(request.command, 'feed');
  listReply(ui, request, 'INITIAL_FEED'); await ui.tick();
  assert.equal(ui.state.view, 'search'); assert.equal(ui.state.list.loaded, false);
  assert.doesNotMatch(get(ui, 'note-list').textContent, /INITIAL_FEED/);
  get(ui, 'feed-tab').click(); assert.match(get(ui, 'note-list').textContent, /INITIAL_FEED/);
  assert.equal(ui.sent.length, 2); assert.equal(ui.sent.some(message => message.command === 'search'), false);
});

for (const view of ['feed', 'search']) {
  for (const ok of [true, false]) {
    test(`inactive ${view} pagination ${ok ? 'response' : 'error'} settles its own cache without replacing the active list`, async () => {
      const ui = app(); readyList(ui, view); const owner = ui.state.list;
      const loading = ui.loadList(); const request = ui.sent.at(-1);
      const other = view === 'feed' ? 'search' : 'feed';
      get(ui, `${other}-tab`).click();
      const active = ui.state.list;
      // The inactive completion must not rerender, disconnect, or close active media.
      Object.assign(active, {notes: [{...note, title: 'ACTIVE_CARD', cover: images[0]}], loaded: true, cursor: 'active-cursor'});
      ui.renderList(); const card = get(ui, 'note-list').children[0];
      const cover = imageTrigger(ui, '查看封面'); cover.click();
      const image = get(ui, 'image-stage').children[0];
      if (ok) listReply(ui, request, 'INACTIVE_CARD', 'owner-next');
      else ui.send({id: request.id, ok: false, error: {message: 'INACTIVE_ERROR'}});
      await loading;
      assert.equal(owner.busy, false); assert.equal(ui.state.list, active);
      assert.equal(get(ui, 'note-list').children[0], card);
      assert.equal(get(ui, 'image-dialog').open, true); assert.equal(image.src, images[0]);
      assert.doesNotMatch(get(ui, 'note-list').textContent, /INACTIVE_CARD/);
      assert.doesNotMatch(get(ui, 'list-bottom').textContent, /INACTIVE_ERROR/);
      get(ui, 'image-close').click();
      const sent = ui.sent.length; get(ui, `${view}-tab`).click(); assert.equal(ui.sent.length, sent);
      assert.equal(ui.state.list, owner); assert.equal(owner.page, ok ? 3 : 2);
      assert.equal(owner.cursor, ok ? 'owner-next' : 'saved-cursor');
      if (ok) assert.match(get(ui, 'note-list').textContent, /INACTIVE_CARD/);
      else assert.match(get(ui, 'list-bottom').textContent, /INACTIVE_ERROR/);
      get(ui, 'list-more').click();
      const next = ui.sent.at(-1); assert.equal(next.command, view);
      if (view === 'search') assert.equal(next.args.page, ok ? 4 : 3);
      else assert.equal(next.args.cursor, ok ? 'owner-next' : 'saved-cursor');
      ui.send({id: next.id, ok: true, result: {notes: [], cursor: ''}}); await ui.tick();
      assert.equal(owner.busy, false);
    });
  }
}

test('search explains what to do before a query and after an empty result', async () => {
  const ui = app(); readyList(ui);
  ui.state.query.keyword = '';
  get(ui, 'search-tab').click();
  assert.match(get(ui, 'list-empty').textContent, /输入关键词后按 Enter/);
  const request = search(ui, '没有结果');
  assert.equal(get(ui, 'list-empty').hidden, true);
  assert.equal(get(ui, 'list-status').textContent, '正在搜索…');
  pageReply(ui, request, [], ''); await ui.tick();
  assert.equal(get(ui, 'list-status').textContent, '');
  assert.equal(get(ui, 'list-empty').hidden, false);
  assert.match(get(ui, 'list-empty').textContent, /未找到匹配的笔记/);
});

test('explicit refresh and new search reset only the owning tab and reject late replaced queries', async () => {
  const ui = app(); readyList(ui); const feed = ui.state.list;
  get(ui, 'search-tab').click(); const old = search(ui, '旧查询'); const oldList = ui.state.list;
  const current = search(ui, '新查询'); const resultList = ui.state.list;
  assert.notEqual(resultList, oldList); assert.equal(current.args.page, 1);
  listReply(ui, current, 'CURRENT_RESULT'); await ui.tick();
  listReply(ui, old, 'STALE_RESULT'); await ui.tick();
  assert.match(get(ui, 'note-list').textContent, /CURRENT_RESULT/);
  assert.doesNotMatch(get(ui, 'note-list').textContent, /STALE_RESULT/);
  assert.equal(ui.state.lists.feed, feed); assert.equal(feed.cursor, 'saved-cursor');
  ui.window.scrollY = 240; get(ui, 'refresh').click(); const refresh = ui.sent.at(-1);
  assert.equal(refresh.command, 'search'); assert.equal(refresh.args.keyword, '新查询'); assert.equal(refresh.args.page, 1);
  assert.equal(ui.window.scrollY, 240); assert.equal(ui.state.lists.feed, feed);
  assert.equal(ui.state.list, resultList); assert.match(get(ui, 'note-list').textContent, /CURRENT_RESULT/);
  listReply(ui, refresh, 'REFRESHED_SEARCH'); await ui.tick();
  assert.equal(ui.window.scrollY, 0);
  const refreshedSearch = ui.state.list;
  get(ui, 'feed-tab').click(); get(ui, 'refresh').click(); const feedRefresh = ui.sent.at(-1);
  assert.equal(feedRefresh.command, 'feed'); assert.equal(feedRefresh.args.cursor, '');
  assert.equal(ui.state.lists.search, refreshedSearch);
  listReply(ui, feedRefresh, 'REFRESHED_FEED'); await ui.tick();
  get(ui, 'search-tab').click(); assert.match(get(ui, 'note-list').textContent, /REFRESHED_SEARCH/);
});

for (const hasCookie of [false, true]) {
  test(`${hasCookie ? 'account switch' : 'logout'} clears every tab and ignores pending inactive old-account results`, async () => {
    const ui = app(); readyList(ui); const feed = ui.state.list;
    const loading = ui.loadList(); const request = ui.sent.at(-1);
    get(ui, 'search-tab').click(); Object.assign(ui.state.list, {notes: [{...note, title: 'OLD_SEARCH'}], loaded: true, cursor: 'old-search'});
    Object.assign(ui.state.lists.author, {notes: [{...note, title: 'OLD_AUTHOR'}], loaded: true});
    ui.renderList(); ui.applySession(hasCookie);
    for (const view of ['feed', 'search', 'author']) {
      assert.equal(ui.state.lists[view].notes.length, 0); assert.equal(ui.state.lists[view].scroll, 0);
      assert.equal(ui.state.lists[view].cursor, ''); assert.equal(ui.state.lists[view].loaded, false);
    }
    assert.notEqual(ui.state.lists.feed, feed);
    assert.equal(ui.state.view, 'search'); assert.equal(ui.state.list.busy, false);
    if (hasCookie) {
      const initial = ui.sent.at(-1); assert.equal(initial.command, 'feed'); assert.notEqual(initial.id, request.id);
      listReply(ui, initial, 'NEW_ACCOUNT'); await ui.tick();
    }
    listReply(ui, request, 'OLD_ACCOUNT_LATE'); await loading;
    const sent = ui.sent.length; get(ui, 'feed-tab').click(); assert.equal(ui.sent.length, sent);
    assert.doesNotMatch(get(ui, 'note-list').textContent, /OLD_/);
    get(ui, 'search-tab').click(); assert.equal(ui.state.list.notes.length, 0);
    assert.doesNotMatch(get(ui, 'note-list').textContent, /OLD_|NEW_ACCOUNT/);
  });
}

for (const view of ['feed', 'search']) {
  test(`author and note round trips restore originating ${view} cache and scroll with no list refetch`, async () => {
    const ui = app(); readyList(ui, view); const origin = ui.state.list; ui.window.scrollY = 380;
    ui.setNote({...note, authorId: 'other-author'});
    get(ui, 'detail-content').querySelector('.author-button').click();
    assert.equal(ui.state.view, 'author'); assert.equal(ui.state.previousView, view);
    const request = ui.sent.at(-1); listReply(ui, request, 'AUTHOR_CARD'); await ui.tick();
    const author = ui.state.list; ui.window.scrollY = 190; ui.setNote(note); get(ui, 'note-back').click();
    assert.equal(ui.state.list, author); assert.equal(ui.window.scrollY, 190);
    const sent = ui.sent.length; get(ui, 'author-back').click();
    assert.equal(ui.state.list, origin); assert.equal(ui.window.scrollY, 380);
    assert.equal(ui.sent.length, sent); assert.match(get(ui, 'note-list').textContent, /TEST_TITLE/);
    assert.doesNotMatch(get(ui, 'note-list').textContent, /AUTHOR_CARD/);
  });
}

test('unload invalidates pending operations on inactive as well as active tabs', async () => {
  const ui = app(); readyList(ui); const feed = ui.state.list; const loading = ui.loadList(); const request = ui.sent.at(-1);
  get(ui, 'search-tab').click(); const generation = feed.generation;
  const lateTimeout = [...ui.timers.values()].find(timer => timer.delay === 35000).fn;
  ui.unload(); assert.equal(feed.generation, generation + 1);
  // Simulate a timeout already queued when the Webview unloads, followed by a late reply.
  lateTimeout(); listReply(ui, request, 'AFTER_UNLOAD'); await loading;
  assert.equal(feed.notes.length, 1); assert.equal(feed.error, '');
  assert.doesNotMatch(get(ui, 'note-list').textContent, /AFTER_UNLOAD/);
  assert.equal(ui.timers.size, 0);
});

test('search cover variants survive API normalization and expose hover/click controls without eager media requests', async () => {
  const {XhsClient} = require('../src/client');
  const relative = '//sns-img-bd.xhscdn.com/first.jpg';
  const cards = [
    {cover: images[0]},
    {cover: {url_default: relative}},
    {cover: {url_list: ['https://foreign.test/image', relative]}},
    {cover: {urlList: [null, {url: 'https://foreign.test/image', urlDefault: relative}]}},
    {cover: {infoList: [{url_pre: relative}]}},
    {image_list: [{url_default: relative}]},
    {cover: {}, image_list: [], imageList: [{urlDefault: relative}]},
    {image_list: [{url: 'https://foreign.test/image'}], imageList: [{urlDefault: relative}]},
  ];
  for (const fields of cards) {
    const ui = app(); readyList(ui); get(ui, 'search-tab').click();
    const request = search(ui, '封面回归'); let calls = 0;
    const client = new XhsClient('a1=fakeDevice; web_session=fakeSession', async url => {
      calls++; assert.equal(new URL(url).pathname, '/api/sns/web/v1/search/notes');
      return new Response(JSON.stringify({success: true, code: 0, data: {
        items: [{id: 'search123', note_card: {display_title: '搜索封面', user: {nickname: '作者'}, ...fields}}], has_more: false,
      }}));
    });
    const result = await client.search(request.args.keyword, request.args);
    ui.send({id: request.id, ok: true, result}); await ui.tick();
    assert.equal(ui.state.list.notes[0].cover, images[0]);
    assert.equal(ui.document.requests.length, 0); assert.equal(calls, 1);
    const cover = imageTrigger(ui, '查看封面'); assert.ok(cover, JSON.stringify(fields));
    hover(cover); ui.runTimers();
    assert.equal(ui.document.querySelectorAll('img')[0].src, images[0]);
    leave(cover); assert.equal(ui.document.querySelectorAll('img').length, 0);
    cover.click(); assert.equal(get(ui, 'image-dialog').open, true);
    assert.equal(get(ui, 'image-stage').children[0].src, images[0]);
    get(ui, 'image-close').click(); assert.equal(ui.document.querySelectorAll('img').length, 0);
    const sent = ui.sent.length; get(ui, 'feed-tab').click(); get(ui, 'search-tab').click();
    assert.ok(imageTrigger(ui, '查看封面')); assert.equal(ui.sent.length, sent); assert.equal(calls, 1);
  }
});

test('search keeps sparsely populated metrics truthful and does not invent missing covers', async () => {
  const { XhsClient } = require('../src/client');
  const ui = app(); readyList(ui); get(ui, 'search-tab').click();
  const request = search(ui, '统计回归');
  const client = new XhsClient('a1=fakeDevice; web_session=fakeSession', async () => new Response(JSON.stringify({
    success: true, data: {items: [
      {id: 'onlylikes', note_card: {interact_info: {liked_count: '12'}}},
      {id: 'allcounts', noteCard: {interactInfo: {likedCount: 8, collectedCount: 0, commentCount: 5}}},
    ]},
  })));
  const result = await client.search(request.args.keyword, request.args);
  ui.send({id: request.id, ok: true, result}); await ui.tick();
  const [sparse, complete] = get(ui, 'note-list').children;
  assert.equal(sparse.querySelector('.note-metrics').textContent, '12 赞');
  assert.equal(complete.querySelector('.note-metrics').textContent, '8 赞0 收藏5 评论');
  assert.equal(imageTrigger(ui, '查看封面'), undefined);
  assert.deepEqual(ui.document.requests, []);
});

test('discover keeps the title separate from the author, optional likes and on-demand cover', () => {
  const ui = app(); readyList(ui);
  const fixture = {...note, type: 'video', title: '完整视频标题', author: '作者甲', authorId: 'author123', cover: images[0], likedCount: '1.2万', collectedCount: 7, commentCount: 0};
  ui.state.list.notes = [fixture]; ui.renderList();
  const row = get(ui, 'note-list').children[0];
  assert.equal(row.className, 'note-row');
  assert.deepEqual(row.children.map(node => node.className), ['note-title', 'note-row-meta']);
  assert.deepEqual(row.children[1].children.map(node => node.className), ['author-button', 'note-metrics', 'image-button-wrap']);
  const title = row.querySelector('.note-title');
  assert.equal(title.title, undefined);
  assert.equal(title.getAttribute('aria-label'), '完整视频标题（视频）');
  assert.ok(title.querySelector('.video-kind'));
  assert.equal(row.querySelector('.author-button').textContent, '作者甲');
  assert.equal(row.querySelector('.note-metrics').textContent, '1.2万 赞');
  assert.ok(imageTrigger(ui, '查看封面').querySelector('.cover-icon'));
  assert.deepEqual(ui.document.requests, []);
  ui.state.list.notes = [{...fixture, author: '', authorId: '', cover: '', title: '', likedCount: ''}]; ui.renderList();
  const fallback = get(ui, 'note-list').children[0];
  assert.match(fallback.textContent, /无标题笔记.*未知作者/);
  assert.equal(fallback.querySelector('.author-button').tag, 'span');
  assert.equal(fallback.querySelector('.note-metrics'), null);
  assert.equal(imageTrigger(ui, '查看封面'), undefined);
  ui.setNote(fixture);
  assert.equal(get(ui, 'detail-content').querySelector('.detail-metrics').textContent, '1.2万 赞7 收藏0 评论');
});

test('truncated titles show their complete text immediately on hover or keyboard focus', () => {
  const ui = app(); readyList(ui);
  const title = get(ui, 'note-list').querySelector('.note-title');
  const label = title.querySelector('.note-title-label');
  const hint = get(ui, 'note-title-hint');
  label.clientHeight = 36; label.scrollHeight = 36;
  title.dispatch('mouseenter'); assert.equal(hint.hidden, true);
  label.scrollHeight = 54;
  title.dispatch('mouseenter');
  assert.equal(hint.hidden, false); assert.equal(hint.textContent, note.title);
  assert.equal(hint.style.top, '104px');
  title.dispatch('mouseleave'); assert.equal(hint.hidden, true);
  label.getBoundingClientRect = () => ({top: 564, bottom: 600});
  title.focusVisible = true; title.focus();
  assert.equal(hint.hidden, false); assert.equal(hint.style.top, '530px');
  ui.window.dispatch('keydown', {key: 'Escape'}); assert.equal(hint.hidden, true);
  title.dispatch('mouseenter'); ui.window.dispatch('scroll'); assert.equal(hint.hidden, true);
  title.dispatch('mouseenter'); ui.renderList();
  assert.equal(hint.hidden, true); assert.equal(hint.textContent, '');
  title.dispatch('mouseenter'); assert.equal(hint.hidden, true);
});

test('open-original icon lives in the sticky header and hides outside a note with an official URL', () => {
  const ui = app(); readyList(ui);
  const source = get(ui, 'open-source');
  assert.equal(source.getAttribute('aria-label'), '在浏览器打开原文');
  assert.ok(source.querySelector('svg'));
  assert.ok(get(ui, 'app-header').contains(source));
  assert.equal(get(ui, 'note-view').contains(source), false);
  assert.equal(source.hidden, true);
  ui.setNote({...note, url: 'https://edith.xiaohongshu.com/explore/note123'});
  assert.equal(source.hidden, true);
  source.click(); assert.equal(ui.sent.length, 0);
  ui.setNote(note); assert.equal(source.hidden, false);
  source.click(); assert.equal(ui.sent.at(-1).command, 'openExternal');
  get(ui, 'note-back').click(); assert.equal(source.hidden, true);
});

const origins = ['feed', 'search', 'author'];
const ids = list => Array.from(list.notes, item => item.id);
const latestObserver = ui => {const observer = ui.observers.at(-1); assert.ok(observer, 'eligible list observes its bottom sentinel'); return observer;};
function assertPageRequest(request, view, page = 3, cursor = 'saved-cursor') {
  assert.equal(request.command, view === 'author' ? 'userNotes' : view);
  if (view === 'search') assert.deepEqual({...request.args}, {keyword: '阅读关键词', sort: 'time_descending', noteType: 2, page});
  else {
    assert.equal(request.args.cursor, cursor);
    if (view === 'author') assert.equal(request.args.userId, 'author123');
  }
}
function pageReply(ui, request, notes, cursor = 'next-cursor') {
  ui.send({id: request.id, ok: true, result: {notes, cursor}});
}

for (const view of origins) {
  test(`intersection appends/dedupes ${view} pages and guards duplicate and disconnected deliveries`, async () => {
    const ui = app({observe: true}); readyList(ui, view); ui.window.scrollY = 438;
    const list = ui.state.list; const observer = latestObserver(ui);
    assert.deepEqual(observer.targets, [get(ui, 'list-bottom')]);
    observer.fire(false); assert.equal(ui.sent.length, 0);
    observer.fire(); const request = ui.sent.at(-1); assertPageRequest(request, view);
    assert.equal(list.busy, true); assert.equal(get(ui, 'list-more').disabled, true);
    observer.fire(); latestObserver(ui).fire(); assert.equal(ui.sent.length, 1);
    pageReply(ui, request, [{...note, title: 'DUPLICATE'}, {...note, id: 'second123', title: 'SECOND'}, {...note, id: 'second123'}]); await ui.tick();
    assert.deepEqual(ids(list), [note.id, 'second123']); assert.equal(list.notes[0].title, note.title);
    assert.equal(list.page, 3); assert.equal(list.cursor, 'next-cursor'); assert.equal(list.busy, false);
    assert.equal(ui.window.scrollY, 438); assert.equal(get(ui, 'list-bottom').hidden, false);
    assert.equal(observer.disconnected, true); assert.notEqual(latestObserver(ui), observer);
    observer.fire(); assert.equal(ui.sent.length, 1);
    latestObserver(ui).fire(); const next = ui.sent.at(-1); assertPageRequest(next, view, 4, 'next-cursor');
    pageReply(ui, next, [{...note, id: 'third123'}], ''); await ui.tick();
    for (const queued of ui.observers) queued.fire();
    assert.equal(ui.sent.length, 2); assert.equal(get(ui, 'list-more').hidden, true);
  });

  test(`without IntersectionObserver ${view} retains the manual pagination fallback`, async () => {
    const ui = app(); readyList(ui, view);
    assert.equal(ui.observers.length, 0); assert.equal(get(ui, 'list-more').hidden, false);
    const loading = get(ui, 'list-more').click(); const request = ui.sent.at(-1); assertPageRequest(request, view);
    pageReply(ui, request, [{...note, id: 'manual123'}], ''); await loading;
    assert.deepEqual(ids(ui.state.list), [note.id, 'manual123']);
  });

  if (view === 'feed') for (const reason of ['uninitialized', 'logged-out', 'not-loaded', 'no-cursor', 'busy', 'error', 'paused', 'page-limit', 'item-limit']) {
    test(`${view} intersection refuses ${reason} pagination`, () => {
      const ui = app({observe: true}); readyList(ui, view); const observer = latestObserver(ui); const list = ui.state.list;
      if (reason === 'uninitialized') ui.state.initialized = false;
      else if (reason === 'logged-out') ui.state.hasCookie = false;
      else if (reason === 'not-loaded') list.loaded = false;
      else if (reason === 'no-cursor') list.cursor = '';
      else if (reason === 'busy') list.busy = true;
      else if (reason === 'error') list.error = 'PAGE_ERROR';
      else if (reason === 'paused') list.autoPaused = true;
      else if (reason === 'page-limit') list.page = 20;
      else list.notes = Array.from({length: 400}, (_, index) => ({...note, id: `limit${index}`}));
      observer.fire(); ui.renderList(); for (const queued of ui.observers) queued.fire();
      assert.equal(ui.sent.length, 0);
    });
  }

  for (const progress of ['empty', 'duplicates', 'repeated-cursor']) {
    test(`${view} automatic ${progress} page stops loops without removing manual continuation`, async () => {
      const ui = app({observe: true}); readyList(ui, view); const observer = latestObserver(ui);
      observer.fire(); const request = ui.sent.at(-1);
      const incoming = progress === 'empty' ? [] : progress === 'duplicates' ? [{...note}] : [{...note, id: 'second123'}];
      pageReply(ui, request, incoming, progress === 'repeated-cursor' ? 'saved-cursor' : 'next-cursor'); await ui.tick();
      const shouldPause = progress !== 'repeated-cursor' || view !== 'search';
      assert.equal(ui.state.list.autoPaused, shouldPause); assert.equal(ui.state.list.page, 3);
      if (shouldPause) assert.equal(get(ui, 'list-more').hidden, false);
      assert.equal(get(ui, 'list-more').disabled, false);
      if (shouldPause) {
        for (const queued of ui.observers) queued.fire(); assert.equal(ui.sent.length, 1);
        const loading = get(ui, 'list-more').click(); const manual = ui.sent.at(-1);
        assertPageRequest(manual, view, 4, ui.state.list.cursor); assert.equal(ui.sent.length, 2);
        pageReply(ui, manual, [{...note, id: 'manual123'}], ''); await loading;
      } else {
        latestObserver(ui).fire(); assertPageRequest(ui.sent.at(-1), view, 4);
        pageReply(ui, ui.sent.at(-1), [], ''); await ui.tick();
      }
    });
  }

  test(`${view} observer errors preserve explicit retry and never automatically retry`, async () => {
    const ui = app({observe: true}); readyList(ui, view); latestObserver(ui).fire(); const request = ui.sent.at(-1);
    ui.send({id: request.id, ok: false, error: {message: 'AUTO_PAGE_ERROR'}}); await ui.tick();
    const list = ui.state.list;
    assert.equal(list.busy, false); assert.equal(list.page, 2); assert.equal(list.cursor, 'saved-cursor');
    assert.equal(get(ui, 'list-status').textContent, '');
    assert.match(get(ui, 'list-bottom').textContent, /加载失败：AUTO_PAGE_ERROR/);
    assert.match(get(ui, 'list-more').textContent, /重试/); assert.equal(get(ui, 'list-more').disabled, false);
    for (const queued of ui.observers) queued.fire(); ui.runTimers(); await ui.tick(); assert.equal(ui.sent.length, 1);
    const retry = get(ui, 'list-more').click(); const fresh = ui.sent.at(-1); assertPageRequest(fresh, view);
    pageReply(ui, fresh, [{...note, id: 'retry123'}], ''); await retry;
    assert.equal(list.error, ''); assert.equal(list.page, 3); assert.deepEqual(ids(list), [note.id, 'retry123']);
  });

  if (view === 'feed') for (const end of ['cursor', 'page-limit', 'item-limit']) {
    test(`${view} automatic success respects ${end} end/budget`, async () => {
      const ui = app({observe: true}); readyList(ui, view); const list = ui.state.list;
      if (end === 'page-limit') list.page = 19;
      if (end === 'item-limit') list.notes = Array.from({length: 399}, (_, index) => ({...note, id: `limit${index}`}));
      ui.renderList(); latestObserver(ui).fire(); const request = ui.sent.at(-1);
      pageReply(ui, request, [{...note, id: 'last123'}, {...note, id: 'overflow123'}], end === 'cursor' ? '' : 'end-cursor'); await ui.tick();
      if (end === 'page-limit') assert.equal(list.page, 20);
      if (end === 'item-limit') {assert.equal(list.notes.length, 400); assert.equal(ids(list).includes('overflow123'), false);}
      for (const queued of ui.observers) queued.fire(); assert.equal(ui.sent.length, 1);
      assert.equal(get(ui, 'list-more').hidden, true);
    });
  }
}

for (const change of ['tab-round-trip', 'detail-round-trip', 'author-replacement', 'list-replacement', 'rerender', 'logout', 'account-switch', 'unload']) {
  test(`stale list observer cannot paginate after ${change}`, async () => {
    const ui = app({observe: true}); readyList(ui, change === 'author-replacement' ? 'author' : 'feed'); const observer = latestObserver(ui);
    if (change === 'tab-round-trip') {get(ui, 'search-tab').click(); observer.fire(); assert.equal(ui.sent.length, 0); get(ui, 'feed-tab').click();}
    else if (change === 'detail-round-trip') {ui.setNote(note); observer.fire(); assert.equal(ui.sent.length, 0); get(ui, 'note-back').click();}
    else if (change === 'author-replacement') ui.showAuthor('replacement123', '另一作者');
    else if (change === 'list-replacement') {ui.state.lists.feed = {...ui.state.list, generation: ui.state.list.generation + 1}; ui.renderList();}
    else if (change === 'rerender') ui.renderList();
    else if (change === 'logout' || change === 'account-switch') ui.applySession(change === 'account-switch');
    else ui.unload();
    const sent = ui.sent.length; observer.fire(); await ui.tick();
    assert.equal(observer.disconnected, true); assert.equal(ui.sent.length, sent);
  });
}

for (const view of origins) {
  test(`${view} boundary next pages once, opens the first new adjacent token, and preserves source order/scroll`, async () => {
    const ui = app({observe: true}); readyList(ui, view); const list = ui.state.list;
    const current = {...note, id: 'current123', title: 'CURRENT'};
    list.notes.push(current); ui.renderList(); const observer = latestObserver(ui);
    ui.window.scrollY = 438; ui.setNote(current); ui.window.scrollY = 1600;
    const detailGeneration = ui.state.detailGeneration; const listGeneration = list.generation;
    assert.equal(get(ui, 'note-prev').disabled, false); assert.equal(get(ui, 'note-next').disabled, false);
    const navigation = get(ui, 'note-next').click(); const page = ui.sent.at(-1); assertPageRequest(page, view);
    assert.equal(get(ui, 'note-prev').disabled, true); assert.equal(get(ui, 'note-next').disabled, true);
    assert.equal(get(ui, 'note-next').textContent, '加载中…'); assert.equal(ui.state.detail.id, current.id);
    assert.equal(ui.window.scrollY, 1600);
    get(ui, 'note-next').click(); get(ui, 'note-prev').dispatch('click'); observer.fire(); assert.equal(ui.sent.length, 1);
    const first = {...note, id: 'first-new123', xsecToken: 'first-page-token'};
    const second = {...note, id: 'second-new123', xsecToken: 'second-page-token'};
    pageReply(ui, page, [current, first, {...first}, second]); await ui.tick();
    const opening = ui.sent.at(-1);
    assert.equal(ui.sent.length, 2); assert.equal(opening.command, 'openNote');
    assert.deepEqual({...opening.args}, {noteId: first.id, xsecToken: first.xsecToken});
    assert.deepEqual(ids(list), [note.id, current.id, first.id, second.id]);
    assert.equal(list.generation, listGeneration); assert.equal(ui.state.detailGeneration, detailGeneration);
    assert.equal(ui.state.detail.id, current.id); assert.equal(ui.window.scrollY, 1600);
    assert.equal(get(ui, 'note-prev').disabled, true); assert.equal(get(ui, 'note-next').disabled, true);
    ui.send({event: 'note', data: first}); ui.send({id: opening.id, ok: true, result: {}}); await navigation;
    assert.equal(ui.state.detail.id, first.id); assert.equal(ui.window.scrollY, 0);
    assert.equal(get(ui, 'note-prev').disabled, false); assert.equal(get(ui, 'note-next').disabled, false);
    const cached = get(ui, 'note-next').click(); const direct = ui.sent.at(-1);
    assert.equal(direct.command, 'openNote'); assert.equal(direct.args.noteId, second.id); assert.equal(direct.args.xsecToken, second.xsecToken);
    ui.send({event: 'note', data: second}); ui.send({id: direct.id, ok: true, result: {}}); await cached;
    get(ui, 'note-back').click(); assert.equal(ui.state.list, list); assert.equal(ui.state.view, view);
    assert.equal(list.page, 3); assert.equal(list.cursor, 'next-cursor'); assert.equal(ui.window.scrollY, 438);
    assert.equal(ui.sent.filter(message => ['feed', 'search', 'userNotes'].includes(message.command)).length, 1);
  });

  if (view === 'feed') for (const progress of ['empty', 'duplicates']) {
    test(`${view} boundary ${progress} page preserves detail and never drains a second page`, async () => {
      const ui = app({observe: true}); readyList(ui, view); ui.setNote(note); ui.window.scrollY = 1600;
      const navigation = get(ui, 'note-next').click(); const page = ui.sent.at(-1); assertPageRequest(page, view);
      pageReply(ui, page, progress === 'empty' ? [] : [{...note}], 'still-more'); await navigation; await ui.tick();
      assert.equal(ui.sent.length, 1); assert.equal(ui.state.detail.id, note.id); assert.equal(ui.window.scrollY, 1600);
      assert.deepEqual(ids(ui.state.list), [note.id]); assert.equal(ui.state.list.page, 3); assert.equal(ui.state.list.autoPaused, true);
      assert.equal(get(ui, 'note-next').disabled, false); assert.notEqual(get(ui, 'note-next').textContent, '加载中…');
      for (const queued of ui.observers) queued.fire(); assert.equal(ui.sent.length, 1);
      const retry = get(ui, 'note-next').click(); const next = ui.sent.at(-1); assertPageRequest(next, view, 4, 'still-more');
      assert.equal(ui.sent.length, 2); pageReply(ui, next, [], ''); await retry;
      assert.equal(get(ui, 'note-next').disabled, true); assert.equal(ui.sent.length, 2);
    });
  }

  test(`${view} failed boundary paging keeps detail/media/scroll and allows only explicit retry`, async () => {
    const ui = app({observe: true}); readyList(ui, view); ui.setNote({...note, images}); ui.window.scrollY = 1600;
    imageTrigger(ui).click(); const image = get(ui, 'image-stage').children[0];
    const navigation = get(ui, 'note-next').click(); const page = ui.sent.at(-1); assertPageRequest(page, view);
    ui.send({id: page.id, ok: false, error: {message: 'BOUNDARY_PAGE_ERROR'}}); await navigation;
    assert.equal(ui.state.detail.id, note.id); assert.equal(ui.window.scrollY, 1600);
    assert.equal(ui.state.list.busy, false); assert.equal(ui.state.list.page, 2); assert.equal(ui.state.list.cursor, 'saved-cursor');
    assert.equal(get(ui, 'image-dialog').open, true); assert.equal(image.src, images[0]);
    assert.equal(get(ui, 'note-next').disabled, false); assert.notEqual(get(ui, 'note-next').textContent, '加载中…');
    assert.match(get(ui, 'notice').textContent, /BOUNDARY_PAGE_ERROR/);
    for (const queued of ui.observers) queued.fire(); ui.runTimers(); await ui.tick(); assert.equal(ui.sent.length, 1);
    get(ui, 'image-close').click(); const retry = get(ui, 'note-next').click(); const fresh = ui.sent.at(-1); assertPageRequest(fresh, view);
    const next = {...note, id: 'retry-next123', xsecToken: 'retry-token'};
    pageReply(ui, fresh, [next], ''); await ui.tick(); const opening = ui.sent.at(-1);
    assert.equal(opening.command, 'openNote'); assert.equal(opening.args.xsecToken, 'retry-token');
    ui.send({event: 'note', data: next}); ui.send({id: opening.id, ok: true, result: {}}); await retry;
    assert.equal(ui.state.detail.id, next.id); assert.equal(get(ui, 'note-next').disabled, true);
  });
}

for (const cleanup of ['back', 'logout', 'account-switch', 'unload', 'source-replacement', 'detail-change', 'author-change']) {
  test(`${cleanup} cancels boundary navigation before its list page can open a note`, async () => {
    const ui = app(); readyList(ui); const list = ui.state.list; ui.setNote(note);
    const navigation = get(ui, 'note-next').click(); const page = ui.sent.at(-1); assertPageRequest(page, 'feed');
    if (cleanup === 'back') get(ui, 'note-back').click();
    else if (cleanup === 'logout' || cleanup === 'account-switch') ui.applySession(cleanup === 'account-switch');
    else if (cleanup === 'unload') ui.unload();
    else if (cleanup === 'source-replacement') {ui.state.lists.feed = {...list}; ui.renderList();}
    else if (cleanup === 'detail-change') ui.setNote({...note, id: 'different123'});
    else ui.showAuthor('other123', '另一作者');
    const sent = ui.sent.length;
    pageReply(ui, page, [{...note, id: 'cancelled-next123'}]);
    if (cleanup !== 'unload') await navigation;
    await ui.tick(); assert.equal(ui.sent.length, sent); assert.equal(ui.sent.some(message => message.command === 'openNote'), false);
    if (['back', 'detail-change', 'author-change'].includes(cleanup)) {
      assert.deepEqual(ids(list), [note.id, 'cancelled-next123']); assert.equal(list.page, 3); assert.equal(list.busy, false);
    }
    if (cleanup === 'detail-change') assert.equal(ui.state.detail.id, 'different123');
    if (cleanup === 'back') assert.equal(ui.state.detail, null);
  });
}

for (const cleanup of ['back', 'detail-change', 'account-switch']) {
  test(`${cleanup} suppresses a canceled boundary page error`, async () => {
    const ui = app(); readyList(ui); ui.setNote(note); const navigation = get(ui, 'note-next').click(); const page = ui.sent.at(-1);
    if (cleanup === 'back') get(ui, 'note-back').click();
    else if (cleanup === 'detail-change') ui.setNote({...note, id: 'different123'});
    else ui.applySession(true);
    ui.send({id: page.id, ok: false, error: {message: 'STALE_BOUNDARY_ERROR'}}); await navigation;
    assert.doesNotMatch(get(ui, 'notice').textContent, /STALE_BOUNDARY_ERROR/);
    assert.equal(ui.sent.some(message => message.command === 'openNote'), false);
  });
}

test('failed open after boundary pagination keeps the page cached and retries without another list request', async () => {
  const ui = app(); readyList(ui); ui.setNote(note); ui.window.scrollY = 1600;
  const navigation = get(ui, 'note-next').click(); const page = ui.sent.at(-1);
  const next = {...note, id: 'next123', xsecToken: 'next-token'};
  pageReply(ui, page, [next]); await ui.tick(); const opening = ui.sent.at(-1);
  assert.equal(opening.command, 'openNote');
  ui.send({id: opening.id, ok: false, error: {message: 'BOUNDARY_OPEN_ERROR'}}); await navigation;
  assert.equal(ui.state.detail.id, note.id); assert.equal(ui.window.scrollY, 1600);
  assert.deepEqual(ids(ui.state.list), [note.id, next.id]); assert.equal(ui.state.list.page, 3);
  assert.match(get(ui, 'notice').textContent, /BOUNDARY_OPEN_ERROR/); assert.equal(get(ui, 'note-next').disabled, false);
  const retry = get(ui, 'note-next').click(); const fresh = ui.sent.at(-1);
  assert.equal(fresh.command, 'openNote'); assert.equal(fresh.args.xsecToken, 'next-token');
  assert.equal(ui.sent.filter(message => message.command === 'feed').length, 1);
  ui.send({event: 'note', data: next}); ui.send({id: fresh.id, ok: true, result: {}}); await retry;
  assert.equal(ui.state.detail.id, next.id);
});

for (const ok of [true, false]) {
  test(`existing source list load disables boundary Next until ${ok ? 'success' : 'failure'}, without adding another page request`, async () => {
    const ui = app(); readyList(ui); const current = {...note, id: 'current123'}; ui.state.list.notes.push(current);
    const loading = ui.loadList(); const page = ui.sent.at(-1); ui.setNote(current);
    assert.equal(get(ui, 'note-prev').disabled, false); assert.equal(get(ui, 'note-next').disabled, true);
    assert.equal(get(ui, 'note-next').textContent, '加载中…');
    get(ui, 'note-next').dispatch('click'); assert.equal(ui.sent.length, 1);
    if (ok) pageReply(ui, page, [{...note, id: 'page123'}]);
    else ui.send({id: page.id, ok: false, error: {message: 'EXISTING_PAGE_ERROR'}});
    await loading;
    assert.equal(ui.state.detail.id, current.id); assert.equal(get(ui, 'note-next').disabled, false);
    assert.notEqual(get(ui, 'note-next').textContent, '加载中…'); assert.equal(ui.sent.length, 1);
    const cached = get(ui, 'note-prev').click(); const opening = ui.sent.at(-1);
    assert.equal(opening.command, 'openNote'); assert.equal(opening.args.noteId, note.id);
    ui.send({event: 'note', data: note}); ui.send({id: opening.id, ok: true, result: {}}); await cached;
  });
}

test('cached Next remains direct during an unrelated pending source list page', async () => {
  const ui = app(); readyList(ui); const cached = {...note, id: 'cached123'}; ui.state.list.notes.push(cached);
  const loading = ui.loadList(); const page = ui.sent.at(-1); ui.setNote(note);
  assert.equal(get(ui, 'note-next').disabled, false);
  const navigation = get(ui, 'note-next').click(); const opening = ui.sent.at(-1);
  assert.equal(opening.command, 'openNote'); assert.equal(opening.args.noteId, cached.id);
  ui.send({event: 'note', data: cached}); ui.send({id: opening.id, ok: true, result: {}}); await navigation;
  assert.equal(get(ui, 'note-prev').disabled, false); assert.equal(get(ui, 'note-next').disabled, true);
  pageReply(ui, page, [{...note, id: 'page123'}]); await loading;
  assert.equal(ui.state.detail.id, cached.id); assert.equal(get(ui, 'note-next').disabled, false);
  assert.equal(ui.sent.filter(message => message.command === 'feed').length, 1);
});

for (const end of ['no-cursor', 'page-limit', 'item-limit']) {
  test(`detail boundary disables next at ${end} but cached previous remains available`, () => {
    const ui = app(); readyList(ui); const last = {...note, id: 'last123'};
    if (end === 'item-limit') ui.state.list.notes = Array.from({length: 399}, (_, index) => ({...note, id: `limit${index}`}));
    ui.state.list.notes.push(last);
    if (end === 'no-cursor') ui.state.list.cursor = '';
    if (end === 'page-limit') ui.state.list.page = 20;
    ui.setNote(last);
    assert.equal(get(ui, 'note-prev').disabled, false); assert.equal(get(ui, 'note-next').disabled, true);
    get(ui, 'note-next').dispatch('click'); assert.equal(ui.sent.length, 0);
  });
}

test('body renders before first comments and remains visible after a local retry or late comment response', async () => {
  const ui = app(); readyList(ui);
  const {comments, commentsHasMore, ...detail} = note;
  ui.setNote({...detail, xsecToken: 'detail-token'});
  const article = get(ui, 'detail-content').children[0];
  assert.match(article.textContent, /TEST_BODY/);
  assert.match(get(ui, 'comments-status').textContent, /正在读取评论/);
  const first = ui.sent.at(-1);
  assert.equal(first.command, 'comments');
  assert.deepEqual({...first.args}, {noteId: note.id, xsecToken: 'detail-token', cursor: ''});
  ui.send({id: first.id, ok: false, error: {message: 'COMMENT_FAILED'}}); await ui.tick();
  assert.equal(get(ui, 'detail-content').children[0], article);
  assert.match(get(ui, 'comments-status').textContent, /COMMENT_FAILED/);
  get(ui, 'comments-more').click(); const retry = ui.sent.at(-1);
  assert.equal(retry.command, 'comments'); assert.deepEqual({...retry.args}, {...first.args});
  ui.setNote({...detail, id: 'next123', desc: 'NEXT_BODY'});
  const current = ui.sent.at(-1);
  ui.send({id: retry.id, ok: true, result: {comments}}); await ui.tick();
  assert.doesNotMatch(get(ui, 'comment-list').textContent, /COMMENT_CANARY/);
  assert.match(get(ui, 'detail-content').textContent, /NEXT_BODY/);
  ui.send({id: current.id, ok: true, result: {comments: [{id: 'new-comment', content: 'CURRENT_COMMENT'}]}}); await ui.tick();
  assert.match(get(ui, 'comment-list').textContent, /CURRENT_COMMENT/);
});

test('manual refresh shows toolbar progress immediately and clears a brief confirmation', async () => {
  const ui = app(); readyList(ui);
  const refresh = get(ui, 'refresh'); const status = get(ui, 'refresh-status');
  ui.window.scrollY = 340; refresh.focus(); refresh.click();
  const request = ui.sent.at(-1);
  assert.equal(status.textContent, '正在刷新…');
  assert.equal(refresh.dataset.refreshState, 'pending');
  assert.equal(refresh.getAttribute('aria-disabled'), 'true');
  assert.equal(ui.document.activeElement, refresh);
  assert.equal(get(ui, 'list-status').textContent, ''); assert.equal(ui.window.scrollY, 340);
  refresh.click(); assert.equal(ui.sent.length, 1);
  pageReply(ui, request, [{...note}], ''); await ui.tick();
  assert.equal(status.textContent, '已刷新');
  assert.equal(refresh.dataset.refreshState, '');
  assert.equal(refresh.getAttribute('aria-disabled'), 'false');
  ui.runTimers(1800); assert.equal(status.textContent, '');
});

test('refresh feedback follows its list and makes no announcement on an inactive tab', async () => {
  const ui = app(); readyList(ui);
  const refresh = get(ui, 'refresh'); const status = get(ui, 'refresh-status');
  refresh.click(); const request = ui.sent.at(-1);
  get(ui, 'search-tab').click(); assert.equal(status.textContent, '');
  get(ui, 'feed-tab').click(); assert.equal(status.textContent, '正在刷新…');
  get(ui, 'search-tab').click();
  pageReply(ui, request, [{...note}], ''); await ui.tick();
  assert.equal(status.textContent, '');
  get(ui, 'feed-tab').click(); assert.equal(status.textContent, '');
});

test('refresh in search before a query guides the user to the form without sending a request', () => {
  const ui = app(); readyList(ui, 'search');
  ui.state.query.keyword = '';
  get(ui, 'refresh').click();
  assert.equal(ui.sent.length, 0);
  assert.equal(ui.document.activeElement, get(ui, 'keyword'));
  assert.match(get(ui, 'notice').textContent, /提交搜索/);
});

for (const view of origins) {
  test(`failed ${view} refresh retains cards, scroll and pagination`, async () => {
    const ui = app({observe: true}); readyList(ui, view);
    const list = ui.state.list;
    const card = get(ui, 'note-list').children[0];
    const observer = latestObserver(ui);
    ui.window.scrollY = 340;
    get(ui, 'refresh').click(); const request = ui.sent.at(-1);
    assertPageRequest(request, view, 1, '');
    assert.equal(ui.window.scrollY, 340);
    assert.equal(get(ui, 'note-list').children[0], card);
    ui.send({id: request.id, ok: false, error: {message: 'REFRESH_ERROR'}}); await ui.tick();
    assert.equal(ui.state.list, list);
    assert.equal(ui.window.scrollY, 340);
    assert.equal(get(ui, 'note-list').children[0], card);
    assert.equal(list.page, 2); assert.equal(list.cursor, 'saved-cursor');
    assert.match(get(ui, 'notice').textContent, /已保留原列表.*REFRESH_ERROR/);
    assert.equal(get(ui, 'refresh-status').textContent, '');
    assert.equal(get(ui, 'refresh').getAttribute('aria-label'), '重试刷新当前列表');
    assert.equal(get(ui, 'refresh').getAttribute('aria-disabled'), 'false');
    observer.fire(); assert.equal(ui.sent.length, 1);
    get(ui, 'list-more').click(); const more = ui.sent.at(-1);
    assertPageRequest(more, view);
    pageReply(ui, more, [{...note, id: 'more123'}], ''); await ui.tick();
    assert.deepEqual(ids(list), [note.id, 'more123']);
  });
}

test('failed new search clears old results and retries the submitted filters, not the current draft', async () => {
  const ui = app(); readyList(ui, 'search');
  const request = search(ui, '新查询');
  assert.doesNotMatch(get(ui, 'note-list').textContent, /TEST_TITLE/);
  ui.send({id: request.id, ok: false, error: {message: 'SEARCH_FAILED'}}); await ui.tick();
  assert.equal(get(ui, 'list-more').hidden, false);
  assert.equal(get(ui, 'list-more').textContent, '重试搜索');
  assert.match(get(ui, 'list-status').textContent, /SEARCH_FAILED/);
  get(ui, 'keyword').value = '草稿'; get(ui, 'sort').value = 'general'; get(ui, 'note-type').value = '1';
  get(ui, 'list-more').click(); const retry = ui.sent.at(-1);
  assert.equal(retry.command, 'search');
  assert.deepEqual({...retry.args}, {keyword: '新查询', sort: 'time_descending', noteType: 2, page: 1});
  listReply(ui, retry, 'RETRIED_RESULT'); await ui.tick();
  assert.match(get(ui, 'note-list').textContent, /RETRIED_RESULT/);
});

for (const login of ['qr', 'manual']) {
  for (const cancel of [false, true]) {
    test(`${login} login ${cancel ? 'cancellation skips' : 'success resumes'} the submitted search once`, async () => {
      const ui = app(); ui.state.initialized = true; ui.renderList();
      get(ui, 'sort').value = 'time_descending'; get(ui, 'note-type').value = '2';
      const qr = search(ui, '待登录搜索');
      assert.equal(qr.command, 'qrStart'); assert.equal(get(ui, 'login-dialog').open, true);
      get(ui, 'keyword').value = '未提交草稿'; get(ui, 'sort').value = 'general';
      let save;
      if (login === 'manual') {
        get(ui, 'manual-tab').click(); get(ui, 'cookie-input').value = 'test credential';
        save = get(ui, 'cookie-form').dispatch('submit');
      }
      const loginRequest = ui.sent.at(-1);
      if (cancel) get(ui, 'login-dialog').dispatch('cancel');
      ui.send({event: 'session', data: {hasCookie: false}});
      ui.send({event: 'session', data: {hasCookie: true}});
      const searches = () => ui.sent.filter(message => message.command === 'search');
      assert.equal(searches().length, 0);
      if (login === 'qr') {
        for (let i = 0; i < 2; i++) ui.send({event: 'login', data: {...qr.args, status: 'success'}});
      } else {
        assert.equal(loginRequest.command, 'importCookie');
        ui.send({id: loginRequest.id, ok: true, result: {hasCookie: true}}); await save;
      }
      assert.equal(get(ui, 'login-dialog').open, false);
      assert.equal(searches().length, cancel ? 0 : 1);
      if (!cancel) {
        const resumed = searches()[0];
        assert.deepEqual({...resumed.args}, {keyword: '待登录搜索', sort: 'time_descending', noteType: 2, page: 1});
        listReply(ui, resumed, 'RESUMED'); await ui.tick();
        assert.match(get(ui, 'note-list').textContent, /RESUMED/);
        ui.send({event: 'session', data: {hasCookie: true}}); // A real account change still clears these results.
        assert.doesNotMatch(get(ui, 'note-list').textContent, /RESUMED/);
        assert.equal(searches().length, 1);
      }
    });
  }
}

test('return locates the last displayed note, not a pending next note, and avoids a jump when visible', async () => {
  for (const [targetTop, expected] of [[660, 438], [465, 417], [1400, 1352]]) {
    const ui = app(); readyList(ui);
    ui.document.titlePositions = {[note.id]: 500, 'viewed123': targetTop, 'pending123': 2600};
    ui.state.list.notes.push({...note, id: 'viewed123'}, {...note, id: 'pending123'});
    ui.window.scrollY = 438; ui.setNote(note);
    const opening = get(ui, 'note-next').click(); const first = ui.sent.at(-1);
    ui.send({event: 'note', data: {...note, id: 'viewed123'}});
    ui.send({id: first.id, ok: true, result: {}}); await opening;
    const pending = get(ui, 'note-next').click(); const second = ui.sent.at(-1);
    assert.equal(second.args.noteId, 'pending123');
    get(ui, 'note-back').click();
    ui.send({event: 'note', data: {...note, id: 'pending123'}});
    ui.send({id: second.id, ok: true, result: {}}); await pending;
    assert.equal(ui.window.scrollY, expected);
    assert.equal(ui.document.activeElement.dataset.noteId, 'viewed123');
  }
});

test('return from the first note on the next page locates the newly appended card', async () => {
  const ui = app(); readyList(ui);
  ui.document.titlePositions = {'appended123': 1400};
  ui.window.scrollY = 320; ui.setNote(note);
  const navigation = get(ui, 'note-next').click(); const page = ui.sent.at(-1);
  const appended = {...note, id: 'appended123'};
  pageReply(ui, page, [appended], ''); await ui.tick();
  const opening = ui.sent.at(-1);
  ui.send({event: 'note', data: appended}); ui.send({id: opening.id, ok: true, result: {}}); await navigation;
  get(ui, 'note-back').click();
  assert.equal(ui.window.scrollY, 1352);
  assert.equal(ui.document.activeElement.dataset.noteId, appended.id);
});

test('a refresh that completes during detail leaves the detail scroll and falls back to the saved list position', async () => {
  const ui = app(); readyList(ui);
  ui.document.titlePositions = {[note.id]: 1400};
  ui.window.scrollY = 438;
  const prior = ui.state.list;
  get(ui, 'refresh').click(); const refresh = ui.sent.at(-1);
  ui.setNote(note); ui.window.scrollY = 1600;
  pageReply(ui, refresh, [{...note, title: 'REFRESHED'}], ''); await ui.tick();
  assert.notEqual(ui.state.list, prior);
  assert.equal(ui.window.scrollY, 1600);
  get(ui, 'note-back').click();
  assert.equal(ui.window.scrollY, 438);
  assert.match(get(ui, 'note-list').textContent, /REFRESHED/);
  assert.equal(ui.document.activeElement.dataset.noteId, undefined);
});

test('fromNote list paging is restricted to the matching, unreplaced detail source and cannot reset', async () => {
  const ui = app(); readyList(ui); const list = ui.state.list;
  const noSource = ui.loadList(false, 'feed', {fromNote: true}); const reset = ui.loadList(true, 'feed', {fromNote: true});
  assert.equal(ui.sent.length, 0); assert.equal(ui.state.list, list); await Promise.all([noSource, reset]);
  ui.setNote(note);
  const normal = ui.loadList(); const detailReset = ui.loadList(true, 'feed', {fromNote: true}); const wrongView = ui.loadList(false, 'search', {fromNote: true});
  assert.equal(ui.sent.length, 0); assert.equal(ui.state.list, list); await Promise.all([normal, detailReset, wrongView]);
  ui.state.lists.feed = {...list}; ui.renderList(); const replaced = ui.loadList(false, 'feed', {fromNote: true});
  assert.equal(ui.sent.length, 0); await replaced;
});
