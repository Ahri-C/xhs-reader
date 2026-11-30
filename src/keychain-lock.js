'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { ReaderError } = require('./errors');
const queues = new WeakMap();
const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

// SecretStorage has no compare-and-swap. Every extension window uses the same
// globalStorage directory to serialize writes AND QR cancellation rollback.
// Never steal an existing lock: a slow keychain operation is not proof of a crash.
function keychainLock(secrets, directory) {
  return async operation => {
    const previous = queues.get(secrets) ?? Promise.resolve();
    const result = previous.catch(() => {}).then(async () => {
      if (!directory) return operation(); // In-memory mocks; production supplies globalStorageUri.
      await fs.mkdir(directory, { recursive: true });
      const lock = path.join(directory, 'credential-write.lock');
      const deadline = Date.now() + 20000;
      for (;;) {
        try {
          await fs.mkdir(lock);
          break;
        } catch (error) {
          if (error.code !== 'EEXIST') throw error;
          if (Date.now() >= deadline) {
            throw new ReaderError('其他窗口正在保存登录信息，或上次操作未正常结束。请关闭所有运行此插件的窗口，并按扩展使用说明中的凭据锁恢复步骤处理。', 'cookie');
          }
          await wait(40);
        }
      }
      try {
        return await operation();
      } finally {
        await fs.rmdir(lock);
      }
    });
    const settled = result.catch(() => {});
    queues.set(secrets, settled);
    void settled.then(() => { if (queues.get(secrets) === settled) queues.delete(secrets); });
    return result;
  };
}

module.exports = { keychainLock };
