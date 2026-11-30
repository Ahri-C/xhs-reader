'use strict';

const vscode = require('vscode');
const { ReaderProvider } = require('./provider');
const { publicError } = require('./errors');

function activate(context) {
  const provider = new ReaderProvider(context);
  context.subscriptions.push(provider,
    vscode.window.registerWebviewViewProvider('xhsReader.feed', provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }));
  const command = (name, action) => vscode.commands.registerCommand(name, async () => {
    try { await action(); } catch (error) { void vscode.window.showWarningMessage(publicError(error).message); }
  });
  context.subscriptions.push(
    command('xhsReader.open', () => provider.open()),
    command('xhsReader.importCookie', async () => {
      const input = await vscode.window.showInputBox({
        title: 'xhs reader · 导入 Cookie',
        prompt: '粘贴你自己账号的完整 Cookie（包含 a1 和 web_session），仅保存于 VS Code 密钥库。',
        password: true, ignoreFocusOut: true,
      });
      if (input === undefined) return;
      await provider.session.save(input);
      await provider.open();
      void vscode.window.showInformationMessage('xhs reader：Cookie 已安全保存。');
    }),
    command('xhsReader.logout', async () => {
      const choice = await vscode.window.showWarningMessage('退出 xhs reader 登录并删除保存的 Cookie？', { modal: true }, '退出登录');
      if (choice === '退出登录') await provider.session.logout();
    }),
  );
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 10);
  status.text = '$(book) xhs reader';
  status.tooltip = '打开 xhs reader';
  status.command = 'xhsReader.open';
  status.show();
  context.subscriptions.push(status);
}

module.exports = { activate };
