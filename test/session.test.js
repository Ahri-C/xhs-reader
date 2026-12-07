'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { SessionStore, COOKIE_KEY } = require('../src/session');
const { memorySecrets, deferred } = require('./helpers');
const cookieA = 'a1=deviceA; web_session=sessionA';
const cookieB = 'a1=deviceB; web_session=sessionB';

function setup(initial = '') {
  const values = new Map(initial ? [[COOKIE_KEY, initial]] : []);
  const events = [];
  let success;
  let disposed = false;
  const secrets = {
    get: async key => values.get(key),
    store: async (key, value) => { values.set(key, value); },
    delete: async key => { values.delete(key); },
  };
  const store = new SessionStore(secrets, data => events.push({ session: data }), data => events.push({ login: data }),
    (onEvent, onSuccess) => {
      success = onSuccess;
      return { start: async () => {}, dispose: () => { disposed = true; } };
    });
  return { store, values, secrets, events, success: header => success(header), disposed: () => disposed };
}

test('manual save and logout serialize keychain mutations', async () => {
  const state = setup();
  await Promise.all([state.store.save(cookieA), state.store.save(cookieB), state.store.logout()]);
  assert.equal(await state.store.getCookie(), '');
  assert.equal(state.events.filter(event => event.session).at(-1).session.hasCookie, false);
  assert.equal(state.store.generation, 3);
});

test('cancelling QR does not invalidate ordinary account requests', async () => {
  const state = setup(cookieA);
  const before = state.store.generation;
  await state.store.startQr();
  state.store.stopQr();
  assert.equal(state.store.generation, before);
  assert.equal(await state.store.getCookie(), cookieA);
});

test('stale QR success cannot overwrite a manual import', async () => {
  const state = setup();
  await state.store.startQr();
  await state.store.save(cookieA);
  await state.success(cookieB);
  assert.equal(await state.store.getCookie(), cookieA);
  assert.equal(state.disposed(), true);
});

test('logout during pending QR success leaves no saved account', async () => {
  const state = setup();
  await state.store.startQr();
  const pending = state.success(cookieA);
  await state.store.logout();
  await pending;
  assert.equal(await state.store.getCookie(), '');
});

test('QR success broadcasts only metadata, never the credential', async () => {
  const state = setup();
  await state.store.startQr();
  await state.success(cookieA);
  assert.equal(await state.store.getCookie(), cookieA);
  assert.equal(JSON.stringify(state.events).includes('sessionA'), false);
  assert.equal(state.events.filter(event => event.login).at(-1).login.status, 'success');
  state.store.dispose();
});

test('shared secrets invalidate other windows and broadcast the final account state', async () => {
  const secrets = memorySecrets(cookieA); const events = [];
  const first = new SessionStore(secrets, () => {}, () => {});
  const second = new SessionStore(secrets, data => events.push(data), () => {});
  await second.getCookie();
  await first.save(cookieB); await second.queue;
  assert.ok(second.generation > 0);
  assert.equal(await second.getCookie(), cookieB);
  assert.equal(events.at(-1).hasCookie, true);
  await first.logout(); await second.queue;
  assert.equal(events.at(-1).hasCookie, false);
  first.dispose(); second.dispose();
  assert.equal(secrets.listeners.size, 0);
});

test('own SecretStorage events do not cancel a successful QR login', async () => {
  const secrets = memorySecrets(cookieA); const events = []; let success;
  const store = new SessionStore(secrets, data => events.push({session: data}), data => events.push({login: data}),
    (event, completed) => {success = completed; return {start: async () => {}, dispose() {}};});
  await store.getCookie(); await store.startQr(); await success(cookieB); await store.queue;
  assert.equal(await store.getCookie(), cookieB);
  assert.equal(events.at(-1).login?.status, 'success');
  assert.equal(events.filter(event => event.session?.hasCookie).length, 1);
  assert.equal(events.at(-2).session?.hasCookie, true);
  store.dispose();
});

test('manual save publishes the committed state once before acknowledging success', async () => {
  const events = [];
  const store = new SessionStore(memorySecrets(), data => events.push(data), () => {});
  try {
    assert.equal((await store.save(cookieA)).hasCookie, true);
    assert.equal(events.at(-1).hasCookie, true);
    await store.queue;
    assert.equal(events.filter(event => event.hasCookie).length, 1);
    await store.save(cookieB);
    assert.equal(events.filter(event => event.hasCookie).length, 2);
  } finally {store.dispose();}
});

test('QR cancellation during keychain write restores the previous account and its visibility', async () => {
  const state = setup(cookieA); const gate = deferred(); const started = deferred();
  state.secrets.store = async (key, value) => {
    if (value === cookieB) {started.resolve(); await gate.promise;}
    state.values.set(key, value);
  };
  await state.store.startQr(); const pending = state.success(cookieB);
  await started.promise; state.store.stopQr(); gate.resolve(); await pending;
  assert.equal(state.events.some(event => event.login?.status === 'success'), false);
  assert.equal(state.events.filter(event => event.session).at(-1).session.hasCookie, true);
  assert.equal(await state.store.getCookie(), cookieA); state.store.dispose();
});

test('failed store/delete republishes the credential that actually remains', async () => {
  for (const method of ['store', 'delete']) {
    const state = setup(cookieA); const failure = new Error('keychain unavailable');
    state.secrets[method] = async () => {throw failure;};
    await assert.rejects(method === 'store' ? state.store.save(cookieB) : state.store.logout(), error => error === failure);
    assert.equal(await state.store.getCookie(), cookieA);
    assert.equal(state.events.filter(event => event.session).at(-1).session.hasCookie, true);
    state.store.dispose();
  }
});

test('another window logout is serialized after a pending QR write', async () => {
  const secrets = memorySecrets(cookieA); const gate = deferred(); const started = deferred(); let success;
  const write = secrets.store;
  secrets.store = async (key, value) => {if (value === cookieB) {started.resolve(); await gate.promise;} return write(key,value);};
  const first = new SessionStore(secrets, () => {}, () => {}, (event, done) => {success=done; return {start:async()=>{},dispose(){}};});
  const second = new SessionStore(secrets, () => {}, () => {});
  await first.startQr('attempt-1'); const qr = success(cookieB); await started.promise;
  let loggedOut = false; const logout = second.logout().then(() => {loggedOut=true;});
  await new Promise(resolve => setImmediate(resolve)); assert.equal(loggedOut,false);
  gate.resolve(); await Promise.all([qr,logout]);
  assert.equal(await second.getCookie(),'');
  first.dispose(); second.dispose();
});

test('external credential change cancels a QR attempt before its commit', async () => {
  const secrets = memorySecrets(cookieA); const events = []; let success;
  const store = new SessionStore(secrets, ()=>{}, event=>events.push(event), (event, done)=>{success=done;return {start:async()=>{},dispose(){}};});
  await store.startQr('attempt-1');
  await secrets.delete(COOKIE_KEY);
  await success(cookieB);
  assert.equal(await store.getCookie(),'');
  assert.equal(events.some(event=>event.status==='success'),false);
  store.dispose();
});

test('shared disk lock serializes rollback with a different window account write', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'xhs-reader-lock-test-'));
  const shared = memorySecrets(cookieA); const gate = deferred(); const restoring = deferred(); let success;
  const write = shared.store;
  const firstSecrets = {...shared};
  const events=[];
  const first = new SessionStore(firstSecrets,()=>{},event=>events.push(event),(event,done)=>{success=done; return {start:async()=>{},dispose(){}};},undefined,directory);
  const second = new SessionStore({...shared},()=>{},()=>{},undefined,undefined,directory);
  // Cancel immediately after B's actual write, forcing restoration under lock.
  firstSecrets.store = async (key,value) => {
    if(value===cookieB) {await write(key,value); first.stopQr(); return;}
    if(value===cookieA) {restoring.resolve(); await gate.promise;}
    return write(key,value);
  };
  try {
    await first.startQr('attempt-1'); const pending = success(cookieB); await restoring.promise;
    let completed=false; const save=second.save('a1=deviceC; web_session=sessionC').then(()=>{completed=true;});
    await new Promise(resolve=>setTimeout(resolve,60)); assert.equal(completed,false);
    gate.resolve(); await Promise.all([pending,save]);
    assert.equal(await second.getCookie(),'a1=deviceC; web_session=sessionC');
    assert.equal(events.some(event=>event.status==='success'),false);
    assert.deepEqual(await fs.readdir(directory),[]);
  } finally {
    gate.resolve(); first.dispose(); second.dispose(); await fs.rm(directory,{recursive:true,force:true});
  }
});

test('readers and publications never observe a cancelled QR temporary account', async () => {
  const shared=memorySecrets(cookieA);const rollback=deferred();const gate=deferred();let success;
  const write=shared.store;let cancel;
  shared.store=async(key,value)=>{
    if(value===cookieB){await write(key,value);cancel();return;}
    if(value===cookieA){rollback.resolve();await gate.promise;}
    return write(key,value);
  };
  const first=new SessionStore(shared,()=>{},()=>{},(event,done)=>{success=done;return {start:async()=>{},dispose(){}};});
  const events=[];const second=new SessionStore(shared,event=>events.push(event),()=>{});
  cancel=()=>first.stopQr();
  try{
    await second.getCookie();await first.startQr('attempt-1');const commit=success(cookieB);await rollback.promise;
    let readFinished=false;const read=second.getCookie().then(value=>{readFinished=true;return value;});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(readFinished,false);
    assert.equal(events.some(event=>event.hasCookie),false);
    gate.resolve();await commit;
    assert.equal(await read,cookieA);
    await second.queue;assert.equal(events.at(-1).hasCookie,true);
  }finally{gate.resolve();first.dispose();second.dispose();}
});

test('delayed own-write notifications do not cancel a newer QR attempt', async () => {
  const shared=memorySecrets(cookieA);const delayed=[];const events=[];let disposed=0;
  shared.store=async(key,value)=>{shared.values.set(key,value);for(const listener of shared.listeners)delayed.push(()=>listener({key}));};
  const store=new SessionStore(shared,()=>{},event=>events.push(event),()=>({start:async()=>{},dispose(){disposed++;}}));
  await store.save(cookieB);await store.startQr('fresh-qr');
  const before=disposed;
  for(const notify of delayed)notify();await store.queue;
  assert.equal(disposed,before);
  assert.equal(events.some(event=>event.status==='cancelled'&&event.attemptId==='fresh-qr'),false);
  store.dispose();
});
