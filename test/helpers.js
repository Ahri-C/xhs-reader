'use strict';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function memorySecrets(initial = '') {
  const values = new Map(initial ? [['xhs-reader.cookie', initial]] : []);
  const listeners = new Set();
  return {
    values,
    listeners,
    get: async key => values.get(key),
    store: async (key, value) => {
      values.set(key, value);
      for (const listener of listeners) listener({ key });
    },
    delete: async key => {
      values.delete(key);
      for (const listener of listeners) listener({ key });
    },
    onDidChange: listener => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
  };
}

// Decode only locally generated synthetic signing metadata; never inspect real account headers.
function decodeSigningMetadata(value) {
  const { SIGN_CONFIG } = require('../src/vendor/sign');
  const base64 = [...value].map(char => {
    const index = SIGN_CONFIG.CUSTOM_BASE64_ALPHABET.indexOf(char);
    return index < 0 ? char : SIGN_CONFIG.STD_BASE64_ALPHABET[index];
  }).join('');
  return JSON.parse(Buffer.from(base64, 'base64').toString('utf8'));
}

module.exports = { deferred, memorySecrets, decodeSigningMetadata };
