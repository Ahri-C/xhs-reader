(() => {
  'use strict';

  const vscode = acquireVsCodeApi();
  const $ = (id) => document.getElementById(id);
  const pending = new Map();
  const PAGE_LIMIT = 20;
  const ITEM_LIMIT = 400;
  let requestId = 0;
  let noticeTimer;
  let sessionRevision = 0;
  let noteRevision = 0;
  let modalRevision = 0;
  let qrRevision = 0;
  let qrEventRevision = 0;
  let qrActive = false;
  let qrAttemptId;
  let loginTab = 'qr';
  let lastLoginFocus;
  let cookieBusy = false;
  let noteEventsAllowed = true;
  let noteOpening = null;
  let notePaging = null;
  let listObserver = null;
  let listObservation = 0;
  let imageControlId = 0;
  let imageViewRevision = 0;
  let activePreview = null;
  let activeImageDialog = null;
  let suppressPreviewFocus = false;
  const imageControls = new Set();

  function emptyList(generation = 0) {
    return { notes: [], cursor: '', page: 0, busy: false, generation, error: '', loaded: false, scroll: 0, autoPaused: false };
  }

  const state = {
    initialized: false,
    mode: 'feed',
    hasCookie: false,
    view: 'feed',
    author: null,
    previousView: 'feed',
    query: { keyword: '', sort: 'general', noteType: 0 },
    lists: { feed: emptyList(), search: emptyList(), author: emptyList() },
    get list() { return this.lists[this.view]; },
    detail: null,
    detailSource: null,
    detailGeneration: 0,
    get listScroll() { return this.list.scroll; },
    set listScroll(value) { this.list.scroll = value; },
    comments: { items: [], cursor: '', hasMore: true, busy: false, pages: 0, error: '', loaded: false },
    replies: new Map()
  };

  function rpc(command, args = {}) {
    return new Promise((resolve, reject) => {
      const id = `reader-${++requestId}`;
      const timer = setTimeout(() => {
        pending.delete(id);
        const error = new Error('请求超时，请稍后手动重试。');
        error.kind = 'timeout';
        reject(error);
      }, command === 'openNote' ? 65000 : 35000);
      pending.set(id, { resolve, reject, timer });
      try {
        vscode.postMessage({ id, command, args });
      } catch (_) {
        clearTimeout(timer);
        pending.delete(id);
        reject(new Error('无法连接扩展，请重新打开阅读器。'));
      }
    });
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = String(text ?? '');
    return node;
  }

  function button(text, className, action) {
    const node = element('button', className, text);
    node.type = 'button';
    node.addEventListener('click', action);
    return node;
  }

  function text(value, fallback = '') {
    return typeof value === 'string' || typeof value === 'number' ? String(value) : fallback;
  }

  function count(value) {
    const label = text(value).trim();
    if (/^\d+(?:\.\d+)?[万亿](?:\+)?$/.test(label)) return label;
    const parsed = Number(label.replace(/,/g, ''));
    const number = Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
    return number >= 10000 ? `${(number / 10000).toFixed(1).replace(/\.0$/, '')}万` : new Intl.NumberFormat('zh-CN').format(number);
  }

  function safeUrl(value, media = true) {
    try {
      const url = new URL(text(value));
      const domains = media ? ['xhscdn.com', 'xiaohongshu.com'] : ['xiaohongshu.com'];
      const allowed = domains.some((domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`));
      if (!allowed || url.username || url.password || url.port || !['https:', 'http:'].includes(url.protocol)) return '';
      url.protocol = 'https:';
      return url.href;
    } catch (_) {
      return '';
    }
  }

  function errorText(error) {
    return text(error && error.message, '请求失败，请稍后手动重试。').slice(0, 500);
  }

  function notify(message) {
    clearTimeout(noticeTimer);
    $('notice').textContent = message;
    $('notice').hidden = false;
    noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 6500);
  }

  function setStatus(id, message, isError = false) {
    $(id).textContent = message;
    $(id).classList.toggle('error', isError);
  }

  function hasCursor(cursor) {
    return cursor !== undefined && cursor !== null && cursor !== '' && cursor !== false;
  }

  function mergeUnique(current, incoming, limit = ITEM_LIMIT) {
    const key = (item) => text(item.id) || `${text(item.author)}\u0000${text(item.content || item.title)}\u0000${text(item.time)}`;
    const seen = new Set(current.map(key));
    const merged = current.slice();
    for (const item of Array.isArray(incoming) ? incoming : []) {
      if (!item || typeof item !== 'object' || seen.has(key(item))) continue;
      seen.add(key(item));
      if (merged.length >= limit) break;
      merged.push(item);
    }
    return merged;
  }

  function closeAccountMenu(returnFocus = false) {
    const menu = $('account-menu');
    const wasOpen = menu.open;
    menu.open = false;
    if (returnFocus && wasOpen && !menu.hidden) $('account-toggle').focus({ preventScroll: true });
  }

  function updateShell() {
    document.body.classList.toggle('note-mode', state.mode === 'note');
    $('list-nav').hidden = state.mode === 'note';
    $('feed-controls').hidden = state.mode === 'note';
    $('feed-view').hidden = state.mode === 'note';
    $('note-view').hidden = state.mode !== 'note';
    $('note-back').hidden = state.mode !== 'note';
    $('refresh').hidden = state.mode === 'note';
    $('refresh').disabled = !state.initialized || state.list.busy;
    $('login-button').hidden = state.hasCookie || state.mode === 'note';
    $('account-menu').hidden = !state.hasCookie || state.mode === 'note';
    if ($('account-menu').hidden) closeAccountMenu();
    $('note-nav').hidden = state.mode !== 'note';
    if (state.mode !== 'feed' || !state.hasCookie) stopListObserver();
    for (const [id, direction] of [['note-prev', -1], ['note-next', 1]]) {
      const target = adjacentNote(direction);
      const more = direction === 1 && canExtendNote();
      const pageBusy = direction === 1 && !target && Boolean(state.detailSource && state.detailSource.list.busy);
      $(id).disabled = Boolean(noteOpening || notePaging) || (!target && !more);
      $(id).title = target ? text(target.title) || '无标题笔记' : pageBusy ? '正在加载下一批笔记' : more ? '加载下一批并打开下一篇' : '没有更多笔记';
      $(id).textContent = direction === -1 ? '上一篇' : notePaging || pageBusy ? '加载中…' : more && state.detailSource.list.error ? '重试下一篇' : '下一篇';
    }
    $('note-nav').setAttribute('aria-busy', String(Boolean(noteOpening || notePaging)));
    $('search-form').hidden = state.view !== 'search';
    $('author-bar').hidden = state.view !== 'author';
    $('author-name').textContent = state.author ? `${state.author.nickname || '作者'}的笔记` : '';
    for (const view of ['feed', 'search']) {
      const tab = $(`${view}-tab`);
      const active = state.view === view;
      tab.classList.toggle('active', active);
      if (active) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
    }
    $('list-heading').textContent = state.view === 'author' ? '作者笔记' : state.view === 'search' ? '搜索结果' : '发现笔记';
    $('list-caption').textContent = state.view === 'search' && state.query.keyword ? `“${state.query.keyword}”` : '文字优先 · 图片按需';
  }

  function renderEmpty() {
    const empty = $('list-empty');
    const list = state.list;
    empty.hidden = list.notes.length > 0 || list.busy;
    const heading = empty.querySelector('h2');
    const description = empty.querySelector('p');
    $('empty-login').hidden = state.hasCookie;
    if (!state.hasCookie) {
      heading.textContent = '从一篇笔记开始';
      description.textContent = '登录后阅读发现、搜索与作者笔记。封面默认关闭，专注文字。';
    } else if (list.error) {
      heading.textContent = '这次没能读到笔记';
      description.textContent = '请使用顶部刷新或重新搜索。不会自动重试或连续请求。';
    } else if (state.view === 'search' && !state.query.keyword) {
      heading.textContent = '想读些什么？';
      description.textContent = '输入关键词，选择排序与笔记类型后搜索。';
    } else {
      heading.textContent = list.loaded ? '暂时没有笔记' : '准备阅读';
      description.textContent = list.loaded ? '试试其他关键词，或稍后手动刷新。' : state.initialized ? '点击顶部刷新读取笔记。' : '正在连接阅读器。';
    }
  }

  function metrics(note, { detail = false } = {}) {
    const row = element('div', detail ? 'note-metrics detail-metrics' : 'note-metrics');
    for (const [value, label] of [[note.likedCount, '赞'], [note.collectedCount, '收藏'], [note.commentCount, '评论']]) {
      const display = text(value).trim() ? count(value) : '—';
      row.append(element('span', '', `${display} ${label}`));
    }
    return row;
  }

  function adjacentNote(direction) {
    const source = state.detailSource;
    if (state.mode !== 'note' || !state.hasCookie || !state.detail || !source || state.lists[source.view] !== source.list) return null;
    const index = source.list.notes.findIndex((note) => text(note.id) === text(state.detail.id));
    const target = index >= 0 ? source.list.notes[index + direction] : null;
    return target && target.id ? target : null;
  }

  function listHasMore(list) {
    return list.loaded && hasCursor(list.cursor) && list.page < PAGE_LIMIT && list.notes.length < ITEM_LIMIT;
  }

  function canExtendNote() {
    const source = state.detailSource;
    if (state.mode !== 'note' || !state.hasCookie || !state.detail || !source || state.lists[source.view] !== source.list || source.list.busy) return false;
    const index = source.list.notes.findIndex((note) => text(note.id) === text(state.detail.id));
    return index >= 0 && index === source.list.notes.length - 1 && listHasMore(source.list);
  }

  async function openNote(note) {
    if (!state.hasCookie || !note || !note.id || noteOpening) return;
    if (state.mode !== 'note') state.listScroll = window.scrollY;
    const opening = {
      noteId: text(note.id), revision: ++noteRevision,
      source: { view: state.view, list: state.list, author: state.author, previousView: state.previousView }
    };
    noteOpening = opening;
    noteEventsAllowed = true;
    updateShell();
    try { await rpc('openNote', { noteId: opening.noteId, xsecToken: text(note.xsecToken) }); }
    catch (error) {
      if (noteOpening === opening && opening.revision === noteRevision) {
        noteEventsAllowed = false;
        notify(errorText(error));
      }
    } finally {
      if (noteOpening === opening) { noteOpening = null; updateShell(); }
    }
  }

  async function moveNote(direction) {
    if (noteOpening || notePaging) return;
    const target = adjacentNote(direction);
    if (target) return openNote(target);
    if (direction !== 1 || !canExtendNote()) return;
    const paging = {
      source: state.detailSource, note: state.detail,
      generation: state.detailGeneration, revision: sessionRevision,
    };
    notePaging = paging;
    updateShell();
    try {
      await loadList(false, paging.source.view, { fromNote: true });
      if (notePaging !== paging || state.mode !== 'note' || state.detail !== paging.note ||
          state.detailGeneration !== paging.generation || sessionRevision !== paging.revision ||
          state.detailSource !== paging.source || state.lists[paging.source.view] !== paging.source.list) return;
      const next = adjacentNote(1);
      if (next) await openNote(next);
      else notify(paging.source.list.error || (listHasMore(paging.source.list)
        ? '这一批没有新的笔记，可手动重试下一篇。' : '没有下一篇笔记了。'));
    } finally {
      if (notePaging === paging) { notePaging = null; updateShell(); }
    }
  }

  function createCard(note) {
    const card = element('article', 'note-card');
    const top = element('div', 'note-topline');
    const author = button(text(note.author).trim() || '未知作者', 'author-button', () => showAuthor(note.authorId, note.author));
    author.disabled = !note.authorId;
    author.title = '查看作者笔记';
    top.append(author, element('span', 'type-label', note.type === 'video' ? '视频' : '图文'));
    const title = button(text(note.title) || '无标题笔记', 'note-title', async () => {
      title.disabled = true;
      try { await openNote(note); }
      finally { if (title.isConnected) title.disabled = !note.id; }
    });
    title.disabled = !note.id;
    card.append(top, title);
    const coverUrl = safeUrl(note.cover);
    if (coverUrl) card.append(imageButton([coverUrl], 0, '查看封面', `${text(note.title, '笔记')}的封面`, 'list'));
    card.append(metrics(note));
    return card;
  }

  function renderList() {
    cleanupImages('list');
    updateShell();
    $('note-list').replaceChildren(...state.list.notes.map(createCard));
    renderEmpty();
    const list = state.list;
    const atLimit = list.page >= PAGE_LIMIT || list.notes.length >= ITEM_LIMIT;
    const message = list.error || (list.busy ? (list.notes.length ? '正在加载下一页…' : '正在读取笔记…') : atLimit ? '已到本次阅读上限，可刷新重新阅读。' : '');
    setStatus('list-status', message, Boolean(list.error));
    $('note-list').setAttribute('aria-busy', String(list.busy));
    const automatic = typeof IntersectionObserver === 'function';
    $('list-more').hidden = !state.hasCookie || !listHasMore(list) || (automatic && !list.error && !list.autoPaused);
    $('list-more').disabled = list.busy;
    $('list-more').textContent = list.busy ? '加载中…' : list.error ? '重试加载这一页' : '加载更多笔记';
    $('list-bottom').hidden = !state.hasCookie || !list.loaded || !list.notes.length;
    $('list-bottom').textContent = list.busy ? '正在加载下一批…' : list.error ? '下一批加载失败，请手动重试。'
      : atLimit ? '已到本次阅读上限，可刷新重新阅读。' : !hasCursor(list.cursor) ? '没有更多笔记了。'
      : list.autoPaused ? '自动加载已暂停，可手动继续。' : automatic ? '下滑加载更多' : '可加载更多笔记';
    watchListBottom();
  }

  function stopListObserver() {
    listObservation++;
    listObserver?.disconnect();
    listObserver = null;
  }

  function watchListBottom() {
    stopListObserver();
    const view = state.view;
    const list = state.list;
    const observation = listObservation;
    const canLoad = () => observation === listObservation && state.initialized && state.hasCookie &&
      state.mode === 'feed' && state.view === view && state.lists[view] === list &&
      listHasMore(list) && !list.busy && !list.error && !list.autoPaused;
    if (typeof IntersectionObserver !== 'function' || !canLoad()) return;
    listObserver = new IntersectionObserver((entries) => {
      if (canLoad() && entries.some((entry) => entry.target === $('list-bottom') && entry.isIntersecting)) {
        void loadList(false, view);
      }
    }, { root: null, rootMargin: '0px 0px 80px 0px', threshold: 0 });
    listObserver.observe($('list-bottom'));
  }

  function resetList(view = state.view) {
    state.lists[view] = emptyList(state.lists[view].generation + 1);
  }

  async function loadList(reset = false, view = state.view, { fromNote = false } = {}) {
    const noteSource = state.detailSource;
    const noteAllowed = fromNote && !reset && state.mode === 'note' && noteSource &&
      noteSource.view === view && state.lists[view] === noteSource.list;
    if (fromNote && !noteAllowed) return;
    if (!state.hasCookie || (state.mode !== 'feed' && !noteAllowed)) { if (!fromNote) renderList(); return; }
    if (reset) resetList(view);
    const list = state.lists[view];
    if (list.busy || list.page >= PAGE_LIMIT || list.notes.length >= ITEM_LIMIT || (list.loaded && !hasCursor(list.cursor))) return;
    if (view === 'search' && !state.query.keyword) { renderList(); return; }
    const generation = list.generation;
    const revision = sessionRevision;
    // A response belongs to its original tab, even after switching tabs or opening a note.
    // Identity rejects replaced queries/accounts; generation also invalidates unload.
    const isCurrent = () => state.lists[view] === list && list.generation === generation && revision === sessionRevision && state.hasCookie;
    const renderCurrent = () => { if (state.view === view) renderList(); };
    const nextPage = list.page + 1;
    const previousLength = list.notes.length;
    const previousCursor = list.cursor;
    const command = view === 'author' ? 'userNotes' : view === 'search' ? 'search' : 'feed';
    const args = command === 'search'
      ? { ...state.query, page: nextPage }
      : command === 'userNotes' ? { userId: state.author.userId, cursor: list.cursor } : { cursor: list.cursor };
    list.busy = true;
    list.error = '';
    renderCurrent();
    if (reset && state.view === view) window.scrollTo(0, 0);
    try {
      const result = await rpc(command, args);
      if (!isCurrent()) return;
      list.notes = mergeUnique(list.notes, result && result.notes);
      list.cursor = result && result.cursor;
      list.page = nextPage;
      list.loaded = true;
      // Stop automatic chaining if a page makes no progress; explicit retry remains available.
      list.autoPaused = list.notes.length === previousLength ||
        (view !== 'search' && hasCursor(list.cursor) && list.cursor === previousCursor);
    } catch (error) {
      if (!isCurrent()) return;
      list.error = errorText(error);
    } finally {
      if (isCurrent()) { list.busy = false; renderCurrent(); }
    }
  }

  function switchView(view) {
    closeAccountMenu();
    if (state.view === view) return;
    state.listScroll = window.scrollY;
    state.view = view;
    state.author = null;
    renderList();
    if (view === 'search') $('keyword').focus({ preventScroll: true });
    window.scrollTo(0, state.listScroll);
  }

  function submitSearch() {
    const keyword = $('keyword').value.trim();
    if (!keyword) { $('keyword').focus(); notify('请输入搜索关键词。'); return; }
    state.query = { keyword, sort: $('sort').value, noteType: Number($('note-type').value) };
    switchView('search');
    if (!state.hasCookie) { resetList(); renderList(); openLogin(); return; }
    void loadList(true);
  }

  function showAuthor(userId, nickname) {
    if (!userId) return;
    if (state.mode === 'note') backToList();
    state.listScroll = window.scrollY;
    if (state.view !== 'author') state.previousView = state.view;
    state.view = 'author';
    state.author = { userId: text(userId), nickname: text(nickname, '作者') };
    resetList();
    renderList();
    window.scrollTo(0, 0);
    if (state.hasCookie) void loadList();
  }

  function releaseVideo(video) {
    video.pause();
    video.removeAttribute('src');
    video.removeAttribute('poster');
    video.load();
  }

  function clearImage(node) {
    for (const video of node.querySelectorAll('video')) releaseVideo(video);
    for (const image of node.querySelectorAll('img')) image.removeAttribute('src');
    node.replaceChildren();
  }

  function imageEntry(value) {
    return typeof value === 'string' ? { url: value } : value;
  }

  function clearPreview() {
    for (const control of imageControls) {
      clearTimeout(control.timer);
      control.timer = null;
      control.previewRevision++;
    }
    if (!activePreview) return;
    const { control, node } = activePreview;
    activePreview = null;
    control.button.removeAttribute('aria-describedby');
    clearImage(node);
    node.remove();
  }

  function closeImageDialog(returnFocus = true) {
    const current = activeImageDialog;
    activeImageDialog = null;
    imageViewRevision++;
    clearImage($('image-stage'));
    $('image-status').textContent = '';
    // Native dialog close may restore focus itself; do not immediately fetch a preview.
    if (current) current.control.suppressFocus = true;
    suppressPreviewFocus = true;
    if ($('image-dialog').open) $('image-dialog').close();
    if (returnFocus && current && current.control.button.isConnected) current.control.button.focus({ preventScroll: true });
    suppressPreviewFocus = false;
  }

  function cleanupImages(scope) {
    if (!scope || (activePreview && activePreview.control.scope === scope)) clearPreview();
    if (!scope || (activeImageDialog && activeImageDialog.control.scope === scope)) closeImageDialog(false);
    for (const control of imageControls) {
      if (scope && control.scope !== scope) continue;
      clearTimeout(control.timer);
      control.disposed = true;
      imageControls.delete(control);
    }
  }

  function renderImageDialog() {
    const current = activeImageDialog;
    if (!current) return;
    const revision = ++imageViewRevision;
    const stage = $('image-stage');
    const status = $('image-status');
    const isCurrent = node => revision === imageViewRevision && node.isConnected;
    clearImage(stage);
    const { images, index, alt } = current;
    const { url, live, motionUrl } = imageEntry(images[index]);
    $('image-title').textContent = `${index + 1} / ${images.length}${live ? ' · 动态照片' : ''}`;
    $('image-prev').disabled = index === 0;
    $('image-next').disabled = index === images.length - 1;

    const showStill = (message = '') => {
      status.textContent = message || '正在加载图片…';
      if (!url) return;
      const image = element('img', 'dialog-image');
      image.alt = `${alt}，${live ? '动态照片的静态封面' : `图片 ${index + 1}`}`;
      image.referrerPolicy = 'no-referrer';
      image.addEventListener('load', () => {
        if (isCurrent(image)) status.textContent = message;
      }, { once: true });
      image.addEventListener('error', () => {
        if (!isCurrent(image)) return;
        clearImage(stage);
        status.textContent = live ? '动态片段和静态封面均不可用，可在浏览器查看。' : '图片加载失败，可关闭后手动重试。';
      }, { once: true });
      stage.append(image);
      image.src = url;
    };

    if (!motionUrl) {
      showStill(live ? '未获取到动态片段，可在浏览器查看。' : '');
      return;
    }
    const video = element('video', 'dialog-motion');
    video.controls = true;
    video.muted = true;
    video.defaultMuted = true;
    video.setAttribute('playsinline', '');
    video.setAttribute('controlsList', 'nodownload');
    video.setAttribute('aria-label', '动态照片，默认静音');
    if (url) video.setAttribute('poster', url);
    video.addEventListener('playing', () => { if (isCurrent(video)) status.textContent = ''; });
    video.addEventListener('error', () => {
      if (!isCurrent(video)) return;
      // Disconnect before resetting the source so old callbacks cannot replace the still.
      video.remove();
      releaseVideo(video);
      showStill('动态照片播放失败，可在浏览器查看。');
    }, { once: true });
    status.textContent = '正在加载动态照片…';
    stage.append(video);
    video.src = motionUrl;
    void video.play().catch(() => {
      if (isCurrent(video)) status.textContent = '未自动播放，可使用播放器控件手动播放。';
    });
  }

  function moveImage(direction) {
    if (!activeImageDialog) return;
    const next = activeImageDialog.index + direction;
    if (next < 0 || next >= activeImageDialog.images.length) return;
    activeImageDialog.index = next;
    renderImageDialog();
  }

  function imageButton(images, index, label, alt, scope) {
    const { url, live, motionUrl } = imageEntry(images[index]);
    const wrapper = element('span', 'image-button-wrap');
    const hint = live ? (motionUrl ? '放大后播放' : '动态片段不可用') : '';
    const trigger = button(hint ? `${label} · ${hint}` : label, 'quiet-button image-button', () => {
      if (control.disposed || !trigger.isConnected) return;
      clearPreview();
      closeImageDialog(false);
      activeImageDialog = { control, images, index, alt };
      $('image-dialog').showModal();
      renderImageDialog();
      $('image-close').focus();
    });
    const previewHint = url ? (live ? '悬停或聚焦预览静态封面，' : '悬停或聚焦预览，') : '';
    trigger.setAttribute('aria-label', `${label}：${previewHint}点击放大${hint ? `，${hint}` : ''}`);
    trigger.setAttribute('aria-haspopup', 'dialog');
    const control = { button: trigger, scope, timer: null, previewRevision: 0, disposed: false, suppressFocus: false };
    imageControls.add(control);
    const show = () => {
      if (!url || control.disposed || !trigger.isConnected || activeImageDialog || state.mode !== (scope === 'list' ? 'feed' : 'note')) return;
      clearPreview();
      const preview = element('span', 'image-preview');
      preview.id = `image-preview-${++imageControlId}`;
      preview.setAttribute('role', 'tooltip');
      const image = element('img');
      image.alt = alt;
      image.referrerPolicy = 'no-referrer';
      preview.append(image, element('span', 'image-preview-caption', motionUrl ? '动态照片 · 放大后播放' : '点击放大查看'));
      activePreview = { control, node: preview };
      trigger.setAttribute('aria-describedby', preview.id);
      image.addEventListener('error', () => {
        if (!activePreview || activePreview.node !== preview || control.disposed) return;
        clearImage(preview);
        preview.append(element('span', 'media-error', '预览加载失败，点击重试'));
      }, { once: true });
      wrapper.append(preview);
      image.src = url;
    };
    const leave = () => {
      clearTimeout(control.timer);
      control.timer = null;
      control.previewRevision++;
      control.suppressFocus = false;
      if (activePreview && activePreview.control === control) clearPreview();
    };
    wrapper.addEventListener('mouseenter', () => {
      control.suppressFocus = false;
      clearPreview();
      const revision = control.previewRevision;
      control.timer = setTimeout(() => { if (revision === control.previewRevision) show(); }, 150);
    });
    wrapper.addEventListener('mouseleave', leave);
    trigger.addEventListener('focus', () => { if (!suppressPreviewFocus && !control.suppressFocus) show(); });
    trigger.addEventListener('blur', leave);
    wrapper.append(trigger);
    return wrapper;
  }

  function stopMedia() {
    cleanupImages();
    for (const video of document.querySelectorAll('video')) releaseVideo(video);
  }

  function imageUrls(values) {
    return [...new Set((Array.isArray(values) ? values : []).map((url) => safeUrl(url)).filter(Boolean))].slice(0, 50);
  }

  function detailImageEntries(values) {
    const images = [];
    const seen = new Set();
    for (const value of Array.isArray(values) ? values : []) {
      const entry = imageEntry(value);
      const url = safeUrl(entry?.url);
      const live = entry?.live === true;
      const motionUrl = live ? safeUrl(entry.motionUrl) : '';
      if (!url && !motionUrl) continue;
      const key = JSON.stringify([url, live, motionUrl]);
      if (seen.has(key)) continue;
      seen.add(key);
      images.push({ url, live, motionUrl });
      if (images.length === 50) break;
    }
    return images;
  }

  function mediaSection(note, isVideo) {
    const images = detailImageEntries(note.images);
    const videoUrl = safeUrl(note.videoUrl);
    if (!images.length && !isVideo) return null;
    const section = element('section', 'media-section');
    section.setAttribute('aria-label', '笔记媒体，按需加载');
    const intro = element('div', 'media-intro');
    intro.append(element('p', '', images.length ? '图片悬停预览、点击放大。' : '视频按需加载。'));
    section.append(intro);
    if (images.length) {
      const gallery = element('div', 'image-buttons');
      images.forEach((image, index) => {
        const label = `${image.live ? '动态照片' : '图片'} ${index + 1}`;
        gallery.append(imageButton(images, index, label, text(note.title, '笔记'), 'detail'));
      });
      section.append(gallery);
    }
    if (videoUrl) {
      let video = null;
      const videoContainer = element('div');
      const toggle = button('加载视频', 'quiet-button', () => {
        if (video) {
          releaseVideo(video);
          videoContainer.replaceChildren();
          video = null;
          toggle.textContent = '加载视频';
          toggle.setAttribute('aria-expanded', 'false');
          return;
        }
        video = element('video', 'detail-video');
        video.controls = true;
        video.preload = 'none';
        video.setAttribute('playsinline', '');
        video.setAttribute('controlsList', 'nodownload');
        video.setAttribute('aria-label', '笔记视频');
        video.src = videoUrl;
        const currentVideo = video;
        video.addEventListener('error', () => {
          if (video === currentVideo && currentVideo.isConnected) videoContainer.replaceChildren(element('p', 'media-error', '视频加载失败，可关闭后手动重试或在浏览器阅读。'));
        }, { once: true });
        videoContainer.append(video);
        toggle.textContent = '关闭视频';
        toggle.setAttribute('aria-expanded', 'true');
      });
      toggle.setAttribute('aria-expanded', 'false');
      intro.append(toggle);
      section.append(videoContainer);
    } else if (isVideo) {
      section.append(element('p', 'media-error', '未获取到视频播放地址，可在浏览器打开原笔记。'));
    }
    return section;
  }

  function renderDetail() {
    updateShell();
    stopMedia();
    $('detail-content').replaceChildren();
    $('comments-section').hidden = !state.detail || !state.hasCookie;
    $('open-source').hidden = !state.detail || !safeUrl(state.detail.url, false);
    if (!state.detail || !state.hasCookie) {
      $('comment-list').replaceChildren();
      $('comments-heading').textContent = '评论';
      setStatus('comments-status', '');
      $('comment-list').setAttribute('aria-busy', 'false');
      $('comments-more').hidden = true;
      const empty = element('div', 'empty-state');
      empty.append(element('h2', '', state.hasCookie ? '等待一篇笔记' : '登录后继续阅读'), element('p', '', state.hasCookie ? '请返回列表重新打开笔记，以当前账号继续阅读。' : '登录信息已清除。请登录后重新打开笔记。'));
      if (!state.hasCookie) empty.append(button('登录小红书', 'primary-button', openLogin));
      $('detail-content').append(empty);
      return;
    }
    const note = state.detail;
    const listed = state.detailSource?.list.notes.find(item => text(item.id) === text(note.id));
    const isVideo = note.type === 'video' || listed?.type === 'video' || Boolean(safeUrl(note.videoUrl));
    const article = element('article', 'detail-article');
    article.append(element('h1', 'detail-title', text(note.title) || '无标题笔记'));
    const byline = element('div', 'detail-author-line');
    const author = button(text(note.author).trim() || '未知作者', 'author-button', () => showAuthor(note.authorId, note.author));
    author.disabled = !note.authorId;
    author.title = '在侧栏查看作者笔记';
    byline.append(author);
    if (note.ipLocation) byline.append(element('span', 'muted', `IP 属地：${text(note.ipLocation)}`));
    byline.append(element('span', 'type-label', isVideo ? '视频笔记' : '图文笔记'));
    article.append(byline, element('div', 'detail-description', text(note.desc) || '这篇笔记没有正文。'));
    const tags = Array.isArray(note.tags) ? note.tags : [];
    if (tags.length) {
      const tagList = element('div', 'detail-tags');
      for (const tag of tags) tagList.append(element('span', '', `#${text(tag).replace(/^#+/, '')}`));
      article.append(tagList);
    }
    const media = mediaSection(note, isVideo);
    if (media) article.append(media);
    article.append(metrics(note, { detail: true }));
    $('detail-content').append(article);
    $('comments-heading').textContent = `评论 · ${count(note.commentCount)}`;
    renderComments();
  }

  function backToList() {
    closeAccountMenu();
    noteOpening = null;
    notePaging = null;
    state.detailSource = null;
    const revision = ++noteRevision;
    noteEventsAllowed = false;
    state.detailGeneration++;
    stopMedia();
    state.mode = 'feed';
    state.detail = null;
    state.comments = { items: [], cursor: '', hasMore: true, busy: false, pages: 0, error: '', loaded: false };
    state.replies.clear();
    $('detail-content').replaceChildren();
    $('comment-list').replaceChildren();
    renderList();
    window.scrollTo(0, state.listScroll);
    void rpc('closeNote').catch((error) => { if (revision === noteRevision) notify(errorText(error)); });
  }

  function setNote(note) {
    closeAccountMenu();
    const source = noteOpening && noteOpening.noteId === text(note && note.id) ? noteOpening.source : null;
    const validSource = source && state.lists[source.view] === source.list;
    if (state.mode !== 'note' && (!validSource || state.view !== source.view)) state.listScroll = window.scrollY;
    if (validSource) {
      state.view = source.view;
      state.author = source.author;
      state.previousView = source.previousView;
    }
    state.detailSource = note && state.list.notes.some((item) => text(item.id) === text(note.id))
      ? { view: state.view, list: state.list } : null;
    state.mode = 'note';
    state.detailGeneration++;
    state.detail = note && typeof note === 'object' ? note : null;
    state.replies.clear();
    const hasInitial = Boolean(note && Array.isArray(note.comments));
    const initialError = text(note && note.commentsError);
    state.comments = {
      items: mergeUnique([], hasInitial ? note.comments : [], 300),
      cursor: text(note && note.commentsCursor),
      hasMore: Boolean(initialError) || (note && typeof note.commentsHasMore === 'boolean' ? note.commentsHasMore : !hasInitial || hasCursor(note && note.commentsCursor)),
      busy: false,
      pages: hasInitial && !initialError ? 1 : 0,
      error: initialError,
      loaded: hasInitial && !initialError
    };
    renderDetail();
    window.scrollTo(0, 0);
    if (state.hasCookie && state.detail && !hasInitial && !initialError) void loadComments();
  }

  function dateLabel(timestamp) {
    const value = Number(timestamp);
    const milliseconds = value < 1e12 ? value * 1000 : value;
    if (!Number.isFinite(milliseconds) || milliseconds <= 0) return '';
    const date = new Date(milliseconds);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', year: 'numeric' }).format(date);
  }

  function createComment(comment, isReply = false) {
    const article = element('article', 'comment');
    const header = element('div', 'comment-header');
    header.append(element('span', 'comment-author', text(comment.author).trim() || '未知用户'));
    const authorId = text(state.detail && state.detail.authorId);
    if (authorId && authorId === text(comment.authorId)) header.append(element('span', 'comment-author-badge', '作者'));
    const metadata = [dateLabel(comment.time), comment.ipLocation ? `IP ${text(comment.ipLocation)}` : ''].filter(Boolean).join(' · ');
    if (metadata) header.append(element('span', 'comment-meta', metadata));
    article.append(header, element('p', 'comment-content', text(comment.content)));
    const images = imageUrls(comment.images);
    if (images.length) {
      const gallery = element('div', 'image-buttons comment-images');
      gallery.setAttribute('aria-label', `${isReply ? '回复' : '评论'}图片，按需加载`);
      images.forEach((_, index) => {
        const label = `${isReply ? '回复' : '评论'}图片 ${index + 1}`;
        const control = imageButton(images, index, label, `${text(comment.author, '用户')}的${label}`, 'comments');
        if (comment.id) control.querySelector('button').dataset.focusKey = `comment-image-${text(comment.id)}-${index}`;
        gallery.append(control);
      });
      article.append(gallery);
    }
    const actions = element('div', 'comment-actions');
    actions.append(element('span', '', `${count(comment.likeCount)} 赞`));
    article.append(actions);
    if (!isReply && Number(comment.subCount) > 0 && comment.id) {
      const rootId = text(comment.id);
      const replyState = state.replies.get(rootId);
      const opened = Boolean(replyState && replyState.opened);
      const toggle = button(opened ? '收起回复' : `查看回复 · ${count(comment.subCount)}`, 'reply-button', () => {
        let replies = state.replies.get(rootId);
        if (!replies) {
          replies = { items: [], cursor: '', hasMore: true, busy: false, pages: 0, error: '', opened: true };
          state.replies.set(rootId, replies);
          void loadReplies(rootId);
        } else {
          replies.opened = !replies.opened;
          renderComments();
        }
      });
      toggle.dataset.focusKey = `replies-${rootId}`;
      toggle.setAttribute('aria-expanded', String(opened));
      actions.append(toggle);
      if (opened) {
        const container = element('div', 'replies');
        container.setAttribute('aria-label', `${text(comment.author, '此评论')}的回复`);
        container.setAttribute('aria-busy', String(replyState.busy));
        for (const reply of replyState.items) container.append(createComment(reply, true));
        if (replyState.busy || replyState.error || (!replyState.items.length && replyState.pages)) {
          const status = element('p', `status-message${replyState.error ? ' error' : ''}`, replyState.error || (replyState.busy ? '正在读取回复…' : '暂无回复。'));
          status.setAttribute('role', 'status');
          container.append(status);
        }
        const limited = replyState.pages >= 10 || replyState.items.length >= 120;
        if (limited) container.append(element('p', 'status-message', '已到回复阅读上限。'));
        else if (replyState.hasMore) {
          const more = button(replyState.busy ? '加载中…' : replyState.error ? '重试这一页回复' : replyState.pages ? '加载更多回复' : '加载回复', 'more-button', () => { void loadReplies(rootId); });
          more.disabled = replyState.busy;
          more.dataset.focusKey = `reply-more-${rootId}`;
          container.append(more);
        }
        article.append(container);
      }
    }
    return article;
  }

  function renderComments() {
    if (!state.detail || !state.hasCookie) return;
    const focused = document.activeElement;
    const focusKey = $('comment-list').contains(focused) && focused.dataset ? focused.dataset.focusKey : '';
    cleanupImages('comments');
    $('comment-list').replaceChildren(...state.comments.items.map((item) => createComment(item)));
    if (focusKey) {
      const target = [...$('comment-list').querySelectorAll('[data-focus-key]')].find((node) => node.dataset.focusKey === focusKey);
      if (target) {
        suppressPreviewFocus = true;
        try { target.focus({ preventScroll: true }); }
        finally { suppressPreviewFocus = false; }
      }
    }
    const comments = state.comments;
    const limited = comments.pages >= PAGE_LIMIT || comments.items.length >= 300;
    const message = comments.error || (comments.busy ? '正在读取评论…' : limited ? '已到本次评论阅读上限。' : comments.loaded && !comments.items.length ? '还没有评论。' : '');
    setStatus('comments-status', message, Boolean(comments.error));
    $('comment-list').setAttribute('aria-busy', String(comments.busy));
    $('comments-more').hidden = !comments.hasMore || limited;
    $('comments-more').disabled = comments.busy;
    $('comments-more').textContent = comments.busy ? '加载中…' : comments.error ? '重试加载这一页评论' : comments.loaded ? '加载更多评论' : '加载评论';
  }

  async function loadComments() {
    if (!state.detail || !state.hasCookie || state.comments.busy || !state.comments.hasMore) return;
    const comments = state.comments;
    if (comments.pages >= PAGE_LIMIT || comments.items.length >= 300) return;
    const generation = state.detailGeneration;
    const note = state.detail;
    comments.busy = true;
    comments.error = '';
    renderComments();
    try {
      const result = await rpc('comments', { noteId: text(note.id), xsecToken: text(note.xsecToken), cursor: comments.cursor });
      if (generation !== state.detailGeneration || !state.hasCookie) return;
      comments.items = mergeUnique(comments.items, result && result.comments, 300);
      comments.cursor = result && result.cursor;
      comments.hasMore = Boolean(result && result.hasMore);
      comments.pages++;
      comments.loaded = true;
    } catch (error) {
      if (generation !== state.detailGeneration) return;
      comments.error = errorText(error);
    } finally {
      if (generation === state.detailGeneration) { comments.busy = false; renderComments(); }
    }
  }

  async function loadReplies(rootId) {
    const replies = state.replies.get(rootId);
    if (!state.detail || !state.hasCookie || !replies || replies.busy || !replies.hasMore || replies.pages >= 10 || replies.items.length >= 120) return;
    const generation = state.detailGeneration;
    const note = state.detail;
    replies.busy = true;
    replies.error = '';
    renderComments();
    try {
      const result = await rpc('replies', { noteId: text(note.id), rootId, xsecToken: text(note.xsecToken), cursor: replies.cursor });
      if (generation !== state.detailGeneration || !state.hasCookie) return;
      replies.items = mergeUnique(replies.items, result && result.comments, 120);
      replies.cursor = result && result.cursor;
      replies.hasMore = Boolean(result && result.hasMore);
      replies.pages++;
    } catch (error) {
      if (generation !== state.detailGeneration) return;
      replies.error = errorText(error);
    } finally {
      if (generation === state.detailGeneration) { replies.busy = false; renderComments(); }
    }
  }

  function applySession(hasCookie) {
    closeAccountMenu();
    noteOpening = null;
    notePaging = null;
    noteEventsAllowed = false;
    state.detailSource = null;
    // A true-to-true session event can be an account switch. Never retain account-scoped content.
    state.hasCookie = Boolean(hasCookie);
    state.author = null;
    if (state.view === 'author') state.view = 'feed';
    clearTimeout(noticeTimer);
    $('notice').textContent = '';
    $('notice').hidden = true;
    for (const view of Object.keys(state.lists)) resetList(view);
    state.detailGeneration++;
    state.detail = null;
    state.listScroll = 0;
    state.comments = { items: [], cursor: '', hasMore: true, busy: false, pages: 0, error: '', loaded: false };
    state.replies.clear();
    stopMedia();
    renderList();
    if (state.mode === 'note') renderDetail();
    else if (state.hasCookie && state.initialized) void loadList(false, 'feed');
  }

  function stopQr() {
    qrActive = false;
    qrRevision++;
    $('qr-art').replaceChildren(element('span', 'muted', '二维码已清除'));
    if (qrAttemptId) void rpc('qrStop', { attemptId: qrAttemptId }).catch(() => {});
  }

  function closeLogin() {
    $('cookie-input').value = '';
    modalRevision++;
    if (!$('login-dialog').open) return;
    stopQr();
    $('login-dialog').close();
    if (lastLoginFocus && lastLoginFocus.isConnected) lastLoginFocus.focus({ preventScroll: true });
  }

  function chooseLoginTab(tab) {
    if (tab !== 'qr' && qrActive) stopQr();
    loginTab = tab;
    for (const name of ['qr', 'manual']) {
      const active = tab === name;
      $(`${name}-tab`).classList.toggle('active', active);
      $(`${name}-tab`).setAttribute('aria-selected', String(active));
      $(`${name}-tab`).tabIndex = active ? 0 : -1;
      $(`${name}-panel`).hidden = !active;
    }
    if (tab === 'qr' && !qrActive) void startQr();
    else { $('cookie-input').focus(); setStatus('cookie-status', ''); }
  }

  function openLogin() {
    if ($('login-dialog').open) return;
    lastLoginFocus = document.activeElement;
    modalRevision++;
    $('cookie-input').value = '';
    setStatus('cookie-status', '');
    $('login-dialog').showModal();
    chooseLoginTab('qr');
    $('qr-tab').focus();
  }

  async function startQr() {
    if (!$('login-dialog').open || loginTab !== 'qr') return;
    const generation = ++qrRevision;
    qrAttemptId = `qr-${generation}`;
    const eventRevision = qrEventRevision;
    qrActive = true;
    $('qr-art').replaceChildren(element('span', 'muted', '准备二维码…'));
    $('qr-restart').hidden = true;
    setStatus('qr-status', '正在获取二维码…');
    try {
      await rpc('qrStart', { attemptId: qrAttemptId });
      // Login events are authoritative: an early QR/success event must not be overwritten by this acknowledgement.
    } catch (error) {
      if (generation !== qrRevision || eventRevision !== qrEventRevision || !$('login-dialog').open || loginTab !== 'qr') return;
      qrActive = false;
      setStatus('qr-status', errorText(error), true);
      $('qr-restart').hidden = false;
      $('qr-art').replaceChildren(element('span', 'muted', '二维码暂不可用'));
    }
  }

  function onLoginEvent(data) {
    if (!data || data.attemptId !== qrAttemptId || !$('login-dialog').open || loginTab !== 'qr' || !qrActive) return;
    qrEventRevision++;
    const labels = { starting: '正在获取二维码…', waiting: '使用小红书 App 扫码，按手机提示确认。', scanned: '已扫码，请在手机上确认登录。', verify: '需要验证，请按手机或官方页面提示完成验证。', success: '登录成功。', error: '扫码登录失败，请手动重试。', cancelled: '扫码登录已取消。' };
    setStatus('qr-status', text(data.message) || labels[data.status] || '等待登录状态…', data.status === 'error');
    if (data.qr && ['starting', 'waiting', 'scanned', 'verify'].includes(data.status)) {
      try {
        const code = qrcode(0, 'M');
        code.addData(text(data.qr));
        code.make();
        const dataUrl = code.createDataURL(5, 2);
        if (!/^data:image\/(gif|png);base64,/i.test(dataUrl)) throw new Error('Invalid QR image');
        const image = element('img');
        image.alt = '小红书登录二维码，使用小红书 App 扫码';
        image.src = dataUrl;
        $('qr-art').replaceChildren(image);
      } catch (_) {
        $('qr-art').replaceChildren(element('span', 'muted', '无法生成二维码，请使用手动导入'));
        setStatus('qr-status', '二维码显示失败，可重新获取或手动导入。', true);
        $('qr-restart').hidden = false;
      }
    }
    if (data.status === 'success') {
      if (!state.hasCookie) { sessionRevision++; applySession(true); }
      closeLogin();
      notify('已登录，开始阅读。');
    } else if (data.status === 'error' || data.status === 'cancelled') {
      qrActive = false;
      $('qr-art').replaceChildren(element('span', 'muted', '二维码已失效'));
      $('qr-restart').hidden = false;
    }
  }

  async function saveCookie(event) {
    event.preventDefault();
    if (cookieBusy) return;
    const cookie = $('cookie-input').value.trim();
    $('cookie-input').value = '';
    if (!cookie) { setStatus('cookie-status', '请先粘贴 Cookie。', true); $('cookie-input').focus(); return; }
    const generation = modalRevision;
    const revision = sessionRevision;
    cookieBusy = true;
    $('cookie-save').disabled = true;
    setStatus('cookie-status', '正在交给本地扩展保存…');
    try {
      const result = await rpc('importCookie', { text: cookie });
      if (revision === sessionRevision && result && result.hasCookie) { sessionRevision++; applySession(true); }
      if (generation === modalRevision && $('login-dialog').open) { closeLogin(); notify('登录信息已保存。'); }
    } catch (_) {
      // Never echo an import error that might contain the submitted credential.
      if (generation === modalRevision && $('login-dialog').open) setStatus('cookie-status', '保存失败。请检查 Cookie 格式与有效性后重新粘贴。', true);
    } finally {
      cookieBusy = false;
      $('cookie-save').disabled = false;
    }
  }

  window.addEventListener('message', (event) => {
    const message = event.data;
    if (!message || typeof message !== 'object') return;
    if (typeof message.id === 'string' && pending.has(message.id)) {
      const request = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(request.timer);
      if (message.ok === true) request.resolve(message.result);
      else {
        const error = new Error(text(message.error && message.error.message, '请求失败，请稍后手动重试。'));
        error.kind = text(message.error && message.error.kind);
        request.reject(error);
      }
      return;
    }
    if (message.event === 'login') onLoginEvent(message.data);
    else if (message.event === 'session' && message.data && typeof message.data.hasCookie === 'boolean') {
      sessionRevision++;
      applySession(message.data.hasCookie);
    } else if (message.event === 'note' && message.data && noteEventsAllowed && (!noteOpening || noteOpening.noteId === text(message.data.id))) {
      noteRevision++;
      setNote(message.data);
    }
  });

  window.addEventListener('click', (event) => {
    if (!$('account-menu').contains(event.target)) closeAccountMenu();
  });
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && $('account-menu').open) {
      event.preventDefault();
      closeAccountMenu(true);
    }
  });
  $('login-button').addEventListener('click', openLogin);
  $('note-back').addEventListener('click', () => backToList());
  $('note-prev').addEventListener('click', () => moveNote(-1));
  $('note-next').addEventListener('click', () => moveNote(1));
  $('image-close').addEventListener('click', () => closeImageDialog());
  $('image-prev').addEventListener('click', () => moveImage(-1));
  $('image-next').addEventListener('click', () => moveImage(1));
  $('image-dialog').addEventListener('cancel', (event) => { event.preventDefault(); closeImageDialog(); });
  $('image-dialog').addEventListener('close', () => { if (activeImageDialog) closeImageDialog(); });
  $('image-dialog').addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    moveImage(event.key === 'ArrowLeft' ? -1 : 1);
  });
  $('feed-tab').addEventListener('click', () => switchView('feed'));
  $('search-tab').addEventListener('click', () => switchView('search'));
  $('author-back').addEventListener('click', () => switchView(state.previousView));
  $('search-form').addEventListener('submit', (event) => { event.preventDefault(); submitSearch(); });
  $('refresh').addEventListener('click', () => { if (!state.hasCookie) openLogin(); else void loadList(true); });
  $('list-more').addEventListener('click', () => { void loadList(); });
  $('comments-more').addEventListener('click', () => { void loadComments(); });
  $('empty-login').addEventListener('click', openLogin);
  $('login-close').addEventListener('click', closeLogin);
  $('login-dialog').addEventListener('cancel', (event) => { event.preventDefault(); closeLogin(); });
  $('login-dialog').addEventListener('close', () => { $('cookie-input').value = ''; if (qrActive) stopQr(); });
  $('qr-tab').addEventListener('click', () => { if (loginTab !== 'qr') chooseLoginTab('qr'); });
  $('manual-tab').addEventListener('click', () => chooseLoginTab('manual'));
  $('qr-restart').addEventListener('click', () => { void startQr(); });
  for (const id of ['qr-tab', 'manual-tab']) {
    $(id).addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const tab = event.key === 'Home' ? 'qr' : event.key === 'End' ? 'manual' : loginTab === 'qr' ? 'manual' : 'qr';
      chooseLoginTab(tab);
      $(`${tab}-tab`).focus();
    });
  }
  $('cookie-form').addEventListener('submit', saveCookie);
  $('open-source').addEventListener('click', () => {
    const url = state.detail && safeUrl(state.detail.url, false);
    if (url) void rpc('openExternal', { url }).catch((error) => notify(errorText(error)));
  });
  $('session-button').addEventListener('click', async () => {
    closeAccountMenu();
    if (!state.hasCookie) { openLogin(); return; }
    $('session-button').disabled = true;
    const revision = sessionRevision;
    try {
      await rpc('logout');
      if (revision === sessionRevision) { sessionRevision++; applySession(false); }
      closeLogin();
      notify('已退出登录，阅读内容与登录信息已清除。');
    } catch (error) { notify(errorText(error)); }
    finally { $('session-button').disabled = false; }
  });
  window.addEventListener('beforeunload', () => {
    noteOpening = null;
    notePaging = null;
    stopListObserver();
    noteRevision++;
    noteEventsAllowed = false;
    state.detailGeneration++;
    for (const list of Object.values(state.lists)) list.generation++;
    stopMedia();
    $('cookie-input').value = '';
    if ($('login-dialog').open) {
      qrActive = false;
      if (qrAttemptId) vscode.postMessage({ id: `reader-${++requestId}`, command: 'qrStop', args: { attemptId: qrAttemptId } });
    }
    for (const request of pending.values()) clearTimeout(request.timer);
    pending.clear();
    clearTimeout(noticeTimer);
  });

  async function init() {
    const initialSessionRevision = sessionRevision;
    const initialNoteRevision = noteRevision;
    renderList();
    setStatus('list-status', '正在连接阅读器…');
    try {
      const result = await rpc('init');
      if (!result || !['feed', 'note'].includes(result.mode)) throw new Error('阅读器初始化失败。');
      state.initialized = true;
      if (initialSessionRevision === sessionRevision) state.hasCookie = Boolean(result.hasCookie);
      if (initialNoteRevision === noteRevision) {
        state.mode = result.mode;
        if (result.mode === 'note') setNote(initialSessionRevision === sessionRevision ? result.note : null);
      }
      updateShell();
      if (state.mode === 'feed') {
        renderList();
        if (state.hasCookie && initialNoteRevision === noteRevision && !state.lists.feed.loaded && !state.lists.feed.busy) void loadList(false, 'feed');
      } else if (initialNoteRevision !== noteRevision) {
        renderDetail();
        if (state.hasCookie && state.detail && !state.comments.loaded && !state.comments.busy && !state.comments.error) void loadComments();
      }
    } catch (error) {
      setStatus('list-status', errorText(error), true);
      if (state.mode === 'note') notify(errorText(error));
      renderEmpty();
    }
  }

  void init();
})();
