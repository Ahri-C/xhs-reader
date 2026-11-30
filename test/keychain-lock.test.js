'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { keychainLock } = require('../src/keychain-lock');
const { deferred } = require('./helpers');

test('filesystem lock serializes independent secrets objects and releases after failure', async () => {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'xhs-reader-write-lock-'));
  const first=keychainLock({},directory);const second=keychainLock({},directory);
  const entered=deferred();const gate=deferred();let secondEntered=false;
  try {
    const a=first(async()=>{entered.resolve();await gate.promise;throw new Error('fake keychain error');});
    const rejected=assert.rejects(a,/fake keychain error/);
    await entered.promise;
    const b=second(async()=>{secondEntered=true;});
    await new Promise(resolve=>setTimeout(resolve,60));assert.equal(secondEntered,false);
    gate.resolve();await rejected;await b;
    assert.equal(secondEntered,true);assert.deepEqual(await fs.readdir(directory),[]);
  } finally {gate.resolve();await fs.rm(directory,{recursive:true,force:true});}
});

test('an existing lock is never stolen after its wait deadline', async t => {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'xhs-reader-existing-lock-'));
  const lock=path.join(directory,'credential-write.lock');await fs.mkdir(lock);
  const now=Date.now();let calls=0;
  t.mock.method(Date,'now',()=>calls++===0?now:now+21000);
  let ran=false;
  try {
    await assert.rejects(keychainLock({},directory)(async()=>{ran=true;}),error=>error.kind==='cookie');
    assert.equal(ran,false);assert.equal((await fs.stat(lock)).isDirectory(),true);
  } finally {await fs.rm(directory,{recursive:true,force:true});}
});
