'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const { memorySecrets } = require('./helpers');

test('extension activates contributed commands/view and disposes secrets subscription', async () => {
  const commands = new Map(); const executed = []; const warnings = []; const notices = [];
  const manifest = require('../package.json');
  assert.equal(manifest.displayName, 'xhs reader');
  assert.equal(manifest.name, 'xhs-reader'); assert.equal(manifest.publisher, 'local-tools');
  assert.equal(manifest.contributes.viewsContainers.activitybar[0].title, 'xhs reader');
  assert.equal(manifest.contributes.views.xhsReader[0].name, 'xhs reader');
  for (const command of manifest.contributes.commands) assert.equal(command.category, 'xhs reader');
  assert.equal(require('../.vscode/launch.json').configurations[0].name, 'xhs reader');
  let registered; let status; let input; let choice;
  const vscode = {
    StatusBarAlignment: {Left: 1},
    commands: {
      registerCommand(name, callback) {commands.set(name, callback); return {dispose() {commands.delete(name);}};},
      async executeCommand(name) {executed.push(name);},
    },
    window: {
      registerWebviewViewProvider(id, provider, options) {registered = {id, provider, options}; return {dispose() {}};},
      createStatusBarItem() {status = {show() {this.visible = true;}, dispose() {}}; return status;},
      async showInputBox(options) {assert.equal(options.password, true); return input;},
      async showWarningMessage(message, ...args) {warnings.push(message); return args.length ? choice : undefined;},
      async showInformationMessage(message) {notices.push(message);},
    },
  };
  const load = Module._load;
  let activate;
  try {
    Module._load = function(name, ...args) {return name === 'vscode' ? vscode : load.call(this, name, ...args);};
    ({activate} = require('../src/extension'));
  } finally {
    Module._load = load;
  }
  const secrets = memorySecrets();
  const context = {secrets, subscriptions: [], extensionPath: path.resolve(__dirname, '..'), globalState: {get: () => false}};
  activate(context);
  assert.equal(registered.id, manifest.contributes.views.xhsReader[0].id);
  assert.equal(status.visible, true); assert.ok(commands.has(status.command));
  assert.equal(status.text, '$(book) xhs reader'); assert.equal(status.tooltip, '打开 xhs reader');
  for (const {command} of manifest.contributes.commands) assert.ok(commands.has(command));
  await commands.get('xhsReader.open')();
  assert.deepEqual(executed, ['workbench.view.extension.xhsReader', 'xhsReader.feed.focus']);
  const webview = {cspSource: 'test', postMessage: async () => true, onDidReceiveMessage: () => ({dispose() {}})};
  registered.provider.resolveWebviewView({webview, onDidDispose() {}});
  assert.ok(webview.html.includes('acquireVsCodeApi'));
  assert.ok(webview.html.includes('<title>xhs reader</title>'));
  assert.ok(webview.html.includes('id="note-back"'));
  assert.equal(webview.html.includes('class="brand"'), false);
  assert.equal(webview.html.includes('id="covers-toggle"'), false);
  assert.equal(/__NONCE__|__APP_JS__|__QR_JS__|__APP_CSS__/.test(webview.html), false);
  input = undefined;
  await commands.get('xhsReader.importCookie')();
  assert.equal(await registered.provider.session.getCookie(), '');
  input = 'a1=fakeDevice; web_session=fakeSession';
  await commands.get('xhsReader.importCookie')();
  assert.equal(await registered.provider.session.getCookie(), input);
  assert.equal(JSON.stringify([...warnings, ...notices]).includes('fakeSession'), false);
  choice = undefined;
  await commands.get('xhsReader.logout')();
  assert.notEqual(await registered.provider.session.getCookie(), '');
  choice = '退出登录';
  await commands.get('xhsReader.logout')();
  assert.equal(await registered.provider.session.getCookie(), '');
  for (const disposable of context.subscriptions) disposable.dispose();
  assert.equal(secrets.listeners.size, 0); assert.equal(commands.size, 0);
});

