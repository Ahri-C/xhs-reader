'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const { deferred, memorySecrets } = require('./helpers');
const vscode = {
  commands: {async executeCommand() {}},
  window: {createWebviewPanel() {throw new Error('Reader must stay in the sidebar');}},
};
const load = Module._load;
let ReaderProvider;
try {
  Module._load = function(name, ...args) {return name === 'vscode' ? vscode : load.call(this, name, ...args);};
  ({ReaderProvider} = require('../src/provider'));
} finally {Module._load = load;}
const cookie = 'a1=device; web_session=session';
const note = {id: 'note123', title: 'mock note', comments: []};
function webview() {
  return {cspSource: 'test', messages: [], postMessage(message) {this.messages.push(message); return Promise.resolve(true);}, onDidReceiveMessage() {return {dispose() {}};}};
}
function setup(client) {
  const secrets = memorySecrets(cookie);
  const provider = new ReaderProvider({secrets, subscriptions: [], extensionPath: path.resolve(__dirname, '..')}, client);
  const sidebar = webview();
  let onDispose;
  provider.resolveWebviewView({webview: sidebar, onDidDispose(callback) {onDispose = callback;}});
  provider.documents.get(sidebar).ready = true;
  return {provider, secrets, sidebar, document: provider.documents.get(sidebar), disposeSidebar: () => onDispose()};
}
async function request(provider, source, id, command, args = {}) {
  await provider.receive(source, {id, command, args});
  const reply = source.messages.find(message => message.id === id);
  assert.equal(reply?.ok, true, `${command}: ${reply?.error?.message}`);
  return reply.result;
}

// Mocks deliberately return late responses even when aborted.
test('rejected fourth request cannot supersede an accepted sidebar note opening', async () => {
  const gate = deferred();
  const {provider, document} = setup(() => ({note: async () => {await gate.promise; return {...note};}, comments: async () => ({comments: []})}));
  const occupied = [provider.withClient(async () => gate.promise), provider.withClient(async () => gate.promise)];
  const accepted = provider.openNote({noteId: note.id});
  const generation = provider.noteGeneration;
  await assert.rejects(provider.openNote({noteId: 'note456'}), error => error.kind === 'rate');
  assert.equal(provider.noteGeneration, generation);
  gate.resolve(); await Promise.all([...occupied, accepted]);
  assert.equal(document.note.id, note.id); provider.dispose();
});

test('logout cancels in-flight note and never starts its comments request', async () => {
  const gate = deferred(); const started = deferred(); let signal; let comments = 0;
  const {provider, document} = setup((credential, cancellation) => {
    signal = cancellation;
    return {note: async () => {started.resolve(); await gate.promise; return {...note};}, comments: async () => {comments++; return {comments: []};}};
  });
  const pending = assert.rejects(provider.openNote({noteId: note.id}), error => error.kind === 'cookie');
  await started.promise; await provider.session.logout();
  assert.equal(signal.aborted, true);
  gate.resolve(); await pending;
  assert.equal(comments, 0); assert.equal(document.note, undefined);
  assert.equal(provider.activeRequests, 0); provider.dispose();
});

test('account change during credential read never starts a request', async () => {
  let created = 0; const {provider} = setup(() => {created++; return {};});
  const gate = deferred(); provider.session.getCookie = () => gate.promise;
  const pending = assert.rejects(provider.withClient(() => {}), error => error.kind === 'cookie');
  provider.session.invalidate(); gate.resolve(cookie); await pending;
  assert.equal(created, 0); provider.dispose();
});

test('returning to list cancels pending open and never restores late detail', async () => {
  let gate; let started; let signal;
  const {provider, sidebar, document} = setup((credential, cancellation) => {
    signal = cancellation;
    return {note: async () => {if (gate) {started.resolve(); await gate.promise;} return {...note};}, comments: async () => ({comments: []})};
  });
  await provider.openNote({noteId: note.id}); sidebar.messages.length = 0;
  gate = deferred(); started = deferred();
  const pending = assert.rejects(provider.openNote({noteId: 'note456'}), error => error.kind === 'cookie');
  await started.promise;
  await request(provider, sidebar, 'back-1', 'closeNote');
  assert.equal(signal.aborted, true); gate.resolve(); await pending;
  assert.equal(document.note, undefined);
  assert.equal(sidebar.messages.some(message => message.event === 'note'), false);
  provider.dispose();
});

test('sidebar detail and back preserve browsing and allow repeated same/different note reopen', async () => {
  const credentials = [];
  const page = {notes: [{...note}], cursor: 'next-page'};
  const {provider, secrets, sidebar, document} = setup(credential => {
    credentials.push(credential);
    return {note: async id => ({...note, id}), comments: async () => ({comments: []}), feed: async () => page, search: async () => page};
  });
  try {
    assert.equal((await request(provider, sidebar, 'init-sidebar', 'init')).hasCookie, true);
    const sessionGeneration = provider.session.generation;
    for (const [index, id] of ['note123', 'note123', 'note456'].entries()) {
      await request(provider, sidebar, `open-${index}`, 'openNote', {noteId: id});
      assert.equal(document.note.id, id);
      assert.equal(sidebar.messages.filter(message => message.event === 'note').at(-1).data.id, id);
      const initialized = await request(provider, sidebar, `init-detail-${index}`, 'init');
      assert.equal(initialized.mode, 'note'); assert.equal(initialized.note.id, id);
      await request(provider, sidebar, `back-${index}`, 'closeNote');
      assert.equal(document.note, undefined); assert.equal(provider.noteController, undefined);
      assert.equal(provider.documents.size, 1);
      assert.equal(provider.documents.get(sidebar), document);
      assert.equal(provider.session.generation, sessionGeneration);
      assert.equal(await secrets.get('xhs-reader.cookie'), cookie);
      assert.equal(provider.activeRequests, 0); assert.equal(provider.requestControllers.size, 0);
      assert.equal(document.detailControllers.size, 0);
      assert.equal((await request(provider, sidebar, `refresh-${index}`, 'feed')).notes[0].id, note.id);
      await request(provider, sidebar, `page-${index}`, 'feed', {cursor: page.cursor});
      await request(provider, sidebar, `search-${index}`, 'search', {keyword: 'mock', page: 1});
      assert.equal((await request(provider, sidebar, `init-list-${index}`, 'init')).mode, 'feed');
    }
    assert.ok(credentials.every(value => value === cookie));
    assert.equal(sidebar.messages.some(message => message.event === 'session'), false);
    await provider.session.publishSession(); assert.equal(sidebar.messages.at(-1).data.hasCookie, true);
  } finally {provider.dispose();}
});

test('disposing sidebar does not access its disposed webview and supports resolving a new one', () => {
  const {provider, sidebar} = setup(() => ({}));
  let disposed = false; let onDispose;
  const view = {get webview() {if (disposed) throw new Error('Webview is disposed'); return sidebar;}, onDidDispose(callback) {onDispose = callback;}};
  provider.resolveWebviewView(view); disposed = true;
  try {
    assert.doesNotThrow(() => onDispose());
    assert.equal(provider.view, undefined); assert.equal(provider.documents.has(sidebar), false);
    const replacement = {webview: webview(), onDidDispose() {}};
    provider.resolveWebviewView(replacement);
    assert.equal(provider.view, replacement); assert.equal(provider.documents.size, 1);
  } finally {provider.dispose();}
});

test('disposing sidebar cancels its pending note without publishing to its replacement', async () => {
  const gate = deferred(); const started = deferred(); let signal;
  const {provider, disposeSidebar} = setup((credential, cancellation) => {
    signal = cancellation;
    return {note: async () => {started.resolve(); await gate.promise; return {...note};}, comments: async () => ({comments: []})};
  });
  const pending = assert.rejects(provider.openNote({noteId: note.id}), error => error.kind === 'cookie');
  await started.promise; disposeSidebar(); assert.equal(signal.aborted, true);
  const replacement = webview(); provider.resolveWebviewView({webview: replacement, onDidDispose() {}});
  gate.resolve(); await pending;
  assert.equal(provider.documents.get(replacement).note, undefined); assert.deepEqual(replacement.messages, []);
  provider.dispose();
});

test('back cancels comment/reply requests but leaves pending list pagination intact', async () => {
  const gate = deferred(); const started = deferred(); const signals = []; let count = 0;
  const {provider, sidebar} = setup((credential, signal) => {
    signals.push(signal);
    const pending = async () => {if (++count === 3) started.resolve(); await gate.promise; return {comments: [], notes: [], cursor: 'next'};};
    return {note: async () => ({...note}), comments: pending, replies: pending, feed: pending};
  });
  // Mark current note ownership without issuing the initial comments fetch.
  provider.documents.get(sidebar).note = {...note}; provider.noteOwner = provider.documents.get(sidebar);
  const comments = provider.receive(sidebar, {id: 'comments-1', command: 'comments', args: {noteId: note.id}});
  const replies = provider.receive(sidebar, {id: 'replies-1', command: 'replies', args: {noteId: note.id, rootId: 'root123'}});
  const feed = provider.receive(sidebar, {id: 'feed-1', command: 'feed', args: {cursor: 'page-1'}});
  await started.promise; await request(provider, sidebar, 'back-1', 'closeNote');
  assert.deepEqual(signals.map(signal => signal.aborted), [true, true, false]);
  gate.resolve(); await Promise.all([comments, replies, feed]);
  assert.equal(sidebar.messages.find(message => message.id === 'comments-1').ok, false);
  assert.equal(sidebar.messages.find(message => message.id === 'replies-1').ok, false);
  assert.equal(sidebar.messages.find(message => message.id === 'feed-1').ok, true);
  assert.equal(provider.activeRequests, 0); provider.dispose();
});

test('a newly accepted note aborts old detail pagination', async () => {
  const gate = deferred(); const started = deferred(); let oldSignal; let initial = true;
  const {provider, sidebar, document} = setup((credential, signal) => ({
    note: async id => ({...note, id}),
    comments: async () => {
      if (initial) return {comments: []};
      oldSignal = signal; started.resolve(); await gate.promise; return {comments: []};
    },
  }));
  await provider.openNote({noteId: note.id}); initial = false;
  const pending = provider.receive(sidebar, {id: 'comments-1', command: 'comments', args: {noteId: note.id}});
  await started.promise; initial = true;
  await provider.openNote({noteId: 'note456'});
  assert.equal(oldSignal.aborted, true); gate.resolve(); await pending;
  assert.equal(document.note.id, 'note456');
  assert.equal(sidebar.messages.find(message => message.id === 'comments-1').ok, false);
  provider.dispose();
});

test('back after comment client final check blocks old data at RPC publication', async () => {
  const gate = deferred(); const started = deferred();
  const {provider, sidebar, document} = setup(() => ({comments: async () => {started.resolve(); return gate.promise;}}));
  document.note = {...note}; provider.noteOwner = document;
  const pending = provider.receive(sidebar, {id: 'comments-1', command: 'comments', args: {noteId: note.id}});
  await started.promise; gate.resolve({comments: [{id: 'root123', content: 'OLD_COMMENT_CANARY'}]});
  while (provider.activeRequests) await Promise.resolve();
  provider.closeNote(sidebar); await pending;
  assert.equal(JSON.stringify(sidebar.messages).includes('OLD_COMMENT_CANARY'), false);
  assert.equal(sidebar.messages.find(message => message.id === 'comments-1').ok, false);
  provider.dispose();
});

test('latest accepted note wins even when cancelled requests respond late', async () => {
  const gates = [deferred(), deferred()]; let index = 0;
  const {provider, document} = setup(() => {const i = index++; return {note: async () => {await gates[i].promise; return {...note, title: String(i)};}, comments: async () => ({comments: []})};});
  const first = provider.openNote({noteId: note.id}); await new Promise(resolve => setImmediate(resolve));
  const rejected = assert.rejects(first, error => error.kind === 'cookie');
  const second = provider.openNote({noteId: 'note456'});
  gates[1].resolve(); await second; gates[0].resolve(); await rejected;
  assert.equal(document.note.title, '1'); provider.dispose();
});

test('queued old-account note events are purged before initialization', async () => {
  const {provider, sidebar, document} = setup(() => ({})); document.ready = false; document.note = {...note};
  provider.post(sidebar, 'note', {...note, desc: 'OLD_ACCOUNT_CANARY'});
  await provider.session.logout(); await request(provider, sidebar, 'init-1', 'init');
  assert.equal(JSON.stringify(sidebar.messages).includes('OLD_ACCOUNT_CANARY'), false);
  assert.equal(document.note, undefined); provider.dispose();
});

test('returning before initialization purges queued note events', async () => {
  const {provider, sidebar, document} = setup(() => ({note: async () => ({...note}), comments: async () => ({comments: []})}));
  document.ready = false; await provider.openNote({noteId: note.id});
  await request(provider, sidebar, 'back-1', 'closeNote');
  assert.equal((await request(provider, sidebar, 'init-1', 'init')).mode, 'feed');
  assert.equal(sidebar.messages.some(message => message.event === 'note'), false);
  provider.dispose();
});

test('external SecretStorage change cancels provider requests and clears sidebar detail', async () => {
  const gate = deferred(); const started = deferred(); let signal;
  const {provider, secrets, document} = setup((credential, cancellation) => {signal = cancellation; return {note: async () => ({...note}), comments: async () => ({comments: []})};});
  await provider.openNote({noteId: note.id});
  const pending = assert.rejects(provider.withClient(async () => {started.resolve(); await gate.promise;}), error => error.kind === 'cookie');
  await started.promise; await secrets.store('xhs-reader.cookie', 'a1=newDevice; web_session=newAccount');
  assert.equal(signal.aborted, true); assert.equal(document.note, undefined);
  gate.resolve(); await pending; provider.dispose();
});

test('logout after client final check blocks data at actual RPC publication', async () => {
  const gate = deferred(); const started = deferred();
  const {provider, sidebar} = setup(() => ({feed: async () => {started.resolve(); return gate.promise;}}));
  const pending = provider.receive(sidebar, {id: 'feed-1', command: 'feed', args: {}});
  await started.promise; gate.resolve({notes: [{id: 'note123', title: 'ACCOUNT_A_CANARY'}]});
  while (provider.activeRequests) await Promise.resolve();
  await provider.session.logout(); await pending;
  assert.equal(JSON.stringify(sidebar.messages).includes('ACCOUNT_A_CANARY'), false);
  assert.equal(sidebar.messages.find(message => message.id === 'feed-1').ok, false); provider.dispose();
});

test('stale init payload is redacted at the publication boundary', async () => {
  const {provider, sidebar, document} = setup(() => ({})); document.note = {...note};
  const dispatch = provider.dispatch.bind(provider);
  provider.dispatch = async (...args) => {const result = await dispatch(...args); provider.session.invalidate(); return {...result, note: {...note, desc: 'INIT_CANARY'}};};
  await provider.receive(sidebar, {id: 'init-1', command: 'init', args: {}});
  assert.equal(JSON.stringify(sidebar.messages).includes('INIT_CANARY'), false);
  assert.equal(sidebar.messages.find(message => message.id === 'init-1').result.hasCookie, false); provider.dispose();
});

test('back after init data is read redacts the old note before publication', async () => {
  const {provider, sidebar} = setup(() => ({note: async () => ({...note}), comments: async () => ({comments: []})}));
  await provider.openNote({noteId: note.id}); sidebar.messages.length = 0;
  const dispatch = provider.dispatch.bind(provider);
  provider.dispatch = async (...args) => {
    const result = await dispatch(...args);
    if (args[1] === 'init') provider.closeNote(sidebar);
    return result;
  };
  const result = await request(provider, sidebar, 'init-1', 'init');
  assert.equal(result.mode, 'feed'); assert.equal(result.note, undefined);
  assert.equal(result.hasCookie, true); provider.dispose();
});

test('stop for an older QR attempt cannot cancel a newer attempt', async () => {
  const {provider, sidebar} = setup(() => ({})); let cancelled = 0;
  provider.session.qrFactory = () => ({start: async () => {}, dispose() {cancelled++;}});
  await provider.dispatch(sidebar, 'qrStart', {attemptId: 'old-1'});
  await provider.dispatch(sidebar, 'qrStart', {attemptId: 'new-2'});
  const before = cancelled; await provider.dispatch(sidebar, 'qrStop', {attemptId: 'old-1'});
  assert.equal(cancelled, before); assert.equal(provider.session.qrAttemptId, 'new-2'); provider.dispose();
});

test('detail publishes without starting comments and supplies the token for the separate request', async () => {
  for (const detailToken of ['fresh-token', '']) {
    let received;
    const {provider, sidebar} = setup(() => ({
      note: async () => ({id: note.id, title: note.title, xsecToken: detailToken}),
      comments: async (id, token) => {received = {id, token}; return {comments: []};},
    }));
    try {
      await request(provider, sidebar, 'open-1', 'openNote', {noteId: note.id, xsecToken: 'opening-token'});
      const detail = sidebar.messages.find(message => message.event === 'note').data;
      assert.equal(detail.title, note.title);
      assert.equal(detail.xsecToken, detailToken || 'opening-token');
      assert.equal(detail.comments, undefined);
      assert.equal(received, undefined);
      await request(provider, sidebar, 'comments-1', 'comments', {noteId: detail.id, xsecToken: detail.xsecToken});
      assert.deepEqual(received, {id: note.id, token: detailToken || 'opening-token'});
    } finally {provider.dispose();}
  }
});
