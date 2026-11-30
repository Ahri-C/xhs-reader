'use strict';

class ReaderError extends Error {
  constructor(message, kind = 'unknown') {
    super(message);
    this.name = 'ReaderError';
    this.kind = kind;
  }
}

function publicError(error) {
  if (error instanceof ReaderError) {
    return { message: error.message, kind: error.kind };
  }
  // Network errors and server payloads can contain credentials or URLs.
  return { message: '请求未能完成，请稍后重试。', kind: 'unknown' };
}

module.exports = { ReaderError, publicError };
