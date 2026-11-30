'use strict';

const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { XhsClient } = require('./client');
const { ReaderError, publicError } = require('./errors');
const { SessionStore } = require('./session');
const { validateMessage } = require('./protocol');

class ReaderProvider {
  constructor(context, clientFactory = (cookie, signal) => new XhsClient(cookie, fetch, signal)) {
    this.context = context;
    this.clientFactory = clientFactory;
    this.requestControllers = new Set();
    this.documents = new Map();
    this.noteGeneration = 0;
    this.activeRequests = 0;
    this.disposed = false;
    this.session = new SessionStore(context.secrets, data => {
      this.noteGeneration++;
      for (const document of this.documents.values()) {
        document.note = undefined;
        // Queued account content must not survive an account change.
        document.events = document.events.filter(event => !['note', 'session'].includes(event.event));
      }
      this.broadcast('session', data);
    }, data => this.postLogin(data), undefined, () => {
      for (const controller of this.requestControllers) controller.abort();
    }, context.globalStorageUri?.fsPath);
  }

  resolveWebviewView(view) {
    this.view = view;
    // Capture while alive: VS Code's Webview getter can throw after disposal.
    const webview = view.webview;
    this.attach(webview, 'feed');
    view.onDidDispose(() => {
      this.closeNote(webview);
      this.documents.delete(webview);
      if (this.view === view) {
        this.view = undefined;
        this.session.stopQr();
      }
    });
  }

  html(webview) {
    const read = name => fs.readFileSync(path.join(this.context.extensionPath, 'media', name), 'utf8');
    const replacements = {
      '__CSP_SOURCE__': webview.cspSource,
      '__NONCE__': crypto.randomBytes(18).toString('base64'),
      '__APP_CSS__': read('app.css'), '__QR_JS__': read('vendor/qrcode.js'), '__APP_JS__': read('app.js'),
    };
    return read('index.html').replace(/__CSP_SOURCE__|__NONCE__|__APP_CSS__|__QR_JS__|__APP_JS__/g,
      placeholder => replacements[placeholder]);
  }

  attach(webview, mode, note) {
    webview.options = { enableScripts: true, localResourceRoots: [] };
    this.documents.set(webview, { mode, note, ready: false, events: [], detailControllers: new Set() });
    this.context.subscriptions.push(webview.onDidReceiveMessage(message => void this.receive(webview, message)));
    webview.html = this.html(webview);
  }

  post(webview, event, data) {
    const document = this.documents.get(webview);
    if (!document || this.disposed) return;
    const message = { event, data };
    if (document.ready) void webview.postMessage(message);
    else document.events.push(message);
  }

  broadcast(event, data) {
    for (const webview of this.documents.keys()) this.post(webview, event, data);
  }

  postLogin(data) {
    if (this.view) this.post(this.view.webview, 'login', data);
  }

  async receive(webview, raw) {
    let message;
    try {
      message = validateMessage(raw);
      if (!this.documents.has(webview) || this.disposed) return;
      const generation = this.session.generation;
      const noteGeneration = this.noteGeneration;
      const sourceDocument = this.documents.get(webview);
      let result = await this.dispatch(webview, message.command, message.args);
      if (this.documents.get(webview) === sourceDocument && !this.disposed) {
        if (generation !== this.session.generation) {
          if (message.command === 'init') {
            result = { mode: sourceDocument.mode, hasCookie: false };
          } else if (['feed', 'search', 'userNotes', 'comments', 'replies', 'openNote'].includes(message.command)) {
            throw new ReaderError('登录状态已变化，请重新加载。', 'cookie');
          }
        }
        if (noteGeneration !== this.noteGeneration) {
          if (['comments', 'replies'].includes(message.command)) {
            throw new ReaderError('笔记已切换，请重新操作。', 'network');
          }
          if (message.command === 'init') result = {...result, mode: sourceDocument.mode, note: undefined};
        }
        // Last synchronous guard immediately before crossing the Webview boundary.
        await webview.postMessage({ id: message.id, ok: true, result });
        if (message.command === 'init') {
          const document = this.documents.get(webview);
          if (!document) return;
          document.ready = true;
          for (const event of document.events.splice(0)) void webview.postMessage(event);
        }
      }
    } catch (error) {
      const id = message?.id ?? raw?.id;
      if (typeof id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(id) && this.documents.has(webview)) {
        void webview.postMessage({ id, ok: false, error: publicError(error) });
      }
    }
  }

  async withClient(operation, onAccepted = () => {}, owner) {
    if (this.disposed) throw new ReaderError('阅读器已关闭。', 'network');
    if (this.activeRequests >= 3) throw new ReaderError('当前请求较多，请等待完成后再操作。', 'rate');
    this.activeRequests++;
    const controller = new AbortController();
    this.requestControllers.add(controller);
    owner?.detailControllers.add(controller);
    const generation = this.session.generation;
    const assertCurrent = () => {
      if (this.disposed || controller.signal.aborted || generation !== this.session.generation) {
        throw new ReaderError('登录状态已变化或阅读已取消，请重新加载。', 'cookie');
      }
    };
    try {
      onAccepted(controller);
      const cookie = await this.session.getCookie();
      assertCurrent();
      if (!cookie) throw new ReaderError('请先扫码登录或导入 Cookie。', 'cookie');
      const client = this.clientFactory(cookie, controller.signal);
      const result = await operation(client, assertCurrent);
      assertCurrent();
      return result;
    } finally {
      this.requestControllers.delete(controller);
      owner?.detailControllers.delete(controller);
      this.activeRequests--;
    }
  }

  closeNote(webview) {
    const document = this.documents.get(webview);
    if (!document) return {};
    document.note = undefined;
    document.events = document.events.filter(event => event.event !== 'note');
    for (const controller of document.detailControllers) controller.abort();
    if (this.noteOwner === document) {
      this.noteGeneration++;
      this.noteController?.abort();
      this.noteController = undefined;
      this.noteOwner = undefined;
    }
    return {};
  }

  async openNote(args, webview = this.view?.webview) {
    const document = this.documents.get(webview);
    if (!document || this.disposed) throw new ReaderError('请重新打开侧栏阅读器。', 'network');
    let generation;
    const detail = await this.withClient(async (client, assertCurrent) => {
      const note = await client.note(args.noteId, args.xsecToken);
      assertCurrent();
      if (generation !== this.noteGeneration) return note;
      try {
        const page = await client.comments(args.noteId, note.xsecToken || args.xsecToken);
        note.comments = page.comments;
        note.commentsCursor = page.cursor;
        note.commentsHasMore = page.hasMore;
      } catch (error) {
        note.commentsError = publicError(error).message;
      }
      return note;
    }, controller => {
      generation = ++this.noteGeneration;
      this.noteController?.abort();
      for (const pending of document.detailControllers) {
        if (pending !== controller) pending.abort();
      }
      this.noteController = controller;
      this.noteOwner = document;
    }, document);
    if (generation !== this.noteGeneration || this.documents.get(webview) !== document) return {};
    document.note = detail;
    this.post(webview, 'note', detail);
    return {};
  }

  async dispatch(webview, command, args) {
    const document = this.documents.get(webview);
    if (command === 'init') {
      const cookie = await this.session.getCookie();
      return {
        mode: document.note ? 'note' : document.mode, hasCookie: Boolean(cookie),
        note: document.note,
      };
    }
    if (['qrStart', 'qrStop', 'importCookie'].includes(command) && document.mode !== 'feed') {
      throw new ReaderError('请从侧边栏登录。', 'input');
    }
    switch (command) {
      case 'feed': return this.withClient(client => client.feed(args.cursor));
      case 'search': return this.withClient(client => client.search(args.keyword, args));
      case 'userNotes': return this.withClient(client => client.userNotes(args.userId, args.cursor));
      case 'comments': return this.withClient(client => client.comments(args.noteId, args.xsecToken, args.cursor), undefined, document);
      case 'replies': return this.withClient(client => client.replies(args.noteId, args.rootId, args.xsecToken, args.cursor), undefined, document);
      case 'openNote': return this.openNote(args, webview);
      case 'closeNote': return this.closeNote(webview);
      case 'openExternal':
        if (!await vscode.env.openExternal(vscode.Uri.parse(args.url))) throw new ReaderError('未能打开浏览器。');
        return {};
      case 'importCookie': return this.session.save(args.text);
      case 'logout': return this.session.logout();
      case 'qrStart': return this.session.startQr(args.attemptId);
      case 'qrStop':
        this.session.cancelQr('扫码已取消。', args.attemptId);
        return {};
      default: throw new ReaderError('不支持的操作。', 'input');
    }
  }

  async open() {
    await vscode.commands.executeCommand('workbench.view.extension.xhsReader');
    await vscode.commands.executeCommand('xhsReader.feed.focus');
  }

  dispose() {
    this.disposed = true;
    this.session.dispose();
    this.noteController = undefined;
    this.noteOwner = undefined;
    this.documents.clear();
  }
}

module.exports = { ReaderProvider };
