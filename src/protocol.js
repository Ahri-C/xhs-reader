'use strict';

const { ReaderError } = require('./errors');
const COMMANDS = new Set([
  'init', 'feed', 'search', 'userNotes', 'openNote', 'closeNote', 'comments', 'replies',
  'openExternal', 'importCookie', 'logout', 'qrStart', 'qrStop',
]);

function string(value, max, required = false) {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string' || value.length > max || /[\x00-\x1f\x7f]/.test(value) || (required && !value.trim())) {
    throw new ReaderError('请求参数无效。', 'input');
  }
  return value;
}

function identifier(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{6,64}$/.test(value)) {
    throw new ReaderError('内容 ID 无效。', 'input');
  }
  return value;
}

function externalUrl(value) {
  let url;
  try { url = new URL(string(value, 8192, true)); } catch { throw new ReaderError('链接无效。', 'input'); }
  if (url.protocol !== 'https:' || url.hostname !== 'www.xiaohongshu.com' || url.port || url.username || url.password) {
    throw new ReaderError('只能打开小红书官方网页链接。', 'input');
  }
  return url.href;
}

function validateMessage(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message) ||
      typeof message.id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(message.id) ||
      !COMMANDS.has(message.command)) throw new ReaderError('消息格式无效。', 'input');
  const args = message.args ?? {};
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new ReaderError('参数格式无效。', 'input');
  const out = {};
  const command = message.command;
  if (['feed', 'search', 'userNotes', 'comments', 'replies'].includes(command)) out.cursor = string(args.cursor, 2048);
  if (['openNote', 'comments', 'replies'].includes(command)) {
    out.noteId = identifier(args.noteId);
    out.xsecToken = string(args.xsecToken, 4096);
  }
  if (command === 'replies') out.rootId = identifier(args.rootId);
  if (command === 'userNotes') out.userId = identifier(args.userId);
  if (command === 'search') {
    out.keyword = string(args.keyword, 200, true).trim();
    out.page = args.page ?? 1;
    out.sort = args.sort ?? 'general';
    out.noteType = args.noteType ?? 0;
    if (!Number.isInteger(out.page) || out.page < 1 || out.page > 10000 ||
        !['general', 'popularity_descending', 'time_descending'].includes(out.sort) ||
        ![0, 1, 2].includes(out.noteType)) throw new ReaderError('搜索条件无效。', 'input');
  }
  if (command === 'openExternal') out.url = externalUrl(args.url);
  if (command === 'qrStart' || command === 'qrStop') {
    out.attemptId = string(args.attemptId, 100, true);
    if (!/^[A-Za-z0-9_-]+$/.test(out.attemptId)) throw new ReaderError('扫码请求无效。', 'input');
  }
  if (command === 'importCookie') {
    if (typeof args.text !== 'string' || args.text.length > 65536) throw new ReaderError('Cookie 输入无效。', 'cookie');
    out.text = args.text;
  }
  return { id: message.id, command, args: out };
}

module.exports = { validateMessage, externalUrl };
