'use strict';

const { parseCookieInput } = require('./cookies');
const { QrLoginSession } = require('./qr-login');
const { publicError } = require('./errors');
const { keychainLock } = require('./keychain-lock');
const COOKIE_KEY = 'xhs-reader.cookie';

class SessionStore {
  constructor(secrets, onSession, onLogin, qrFactory = (...args) => new QrLoginSession(...args), onInvalidate = () => {}, lockDirectory) {
    this.secrets = secrets;
    this.onSession = onSession;
    this.onLogin = onLogin;
    this.qrFactory = qrFactory;
    this.onInvalidate = onInvalidate;
    this.generation = 0;
    this.qrGeneration = 0;
    this.queue = Promise.resolve();
    this.disposed = false;
    this.lock = keychainLock(secrets, lockDirectory);
    this.secretSubscription = secrets.onDidChange?.(event => {
      if (event.key !== COOKIE_KEY || this.disposed) return;
      // Invalidate synchronously, before a pending read/HTTP response can be accepted.
      this.invalidate();
      void this.enqueue(() => this.lock(async () => {
        this.publishState(Boolean(await this.readCommitted()));
      })).catch(() => {});
    });
  }

  publishState(hasCookie) {
    if (this.disposed) return;
    // Both the mutation and SecretStorage notification can publish this commit.
    // A new generation still invalidates account data even if the flag is unchanged.
    const previous = this.publishedSession;
    if (previous?.generation === this.generation && previous.hasCookie === hasCookie) return;
    this.publishedSession = { generation: this.generation, hasCookie };
    this.onSession({ hasCookie });
  }

  invalidate() {
    this.generation++;
    this.onInvalidate();
    this.publishState(false);
  }

  enqueue(operation) {
    const result = this.queue.then(operation);
    this.queue = result.catch(() => {});
    return result;
  }

  // Only call while holding the shared lock; never expose a QR rollback's
  // temporary credential to another window's reader or session publication.
  async readCommitted() {
    const cookie = (await this.secrets.get(COOKIE_KEY)) ?? '';
    if (this.knownCookie !== undefined && cookie !== this.knownCookie) {
      this.cancelQr('登录状态已在其他窗口变化。');
    }
    this.knownCookie = cookie;
    return cookie;
  }

  async getCookie() {
    await this.queue;
    return this.lock(() => this.readCommitted());
  }

  stopQr() {
    this.qrGeneration++;
    this.qr?.dispose();
    this.qr = undefined;
  }

  cancelQr(message = '扫码已取消。', attemptId = this.qrAttemptId) {
    if (attemptId && attemptId !== this.qrAttemptId) return;
    this.stopQr();
    if (!this.disposed) this.onLogin({ status: 'cancelled', message, attemptId });
  }

  async mutate(operation) {
    return this.enqueue(() => this.lock(async () => {
      try { return await operation(); }
      finally {
        try { this.knownCookie = (await this.secrets.get(COOKIE_KEY)) ?? ''; } catch {}
      }
    }));
  }

  async publishSession() {
    await this.queue;
    return this.lock(async () => {
      const cookie = await this.readCommitted();
      this.publishState(Boolean(cookie));
    });
  }

  async save(input) {
    const parsed = parseCookieInput(input);
    this.stopQr();
    this.invalidate();
    try {
      await this.mutate(() => this.secrets.store(COOKIE_KEY, parsed.header));
    } finally {
      await this.publishSession().catch(() => {});
    }
    return { hasCookie: Boolean(await this.getCookie()), names: parsed.names };
  }

  async logout() {
    this.stopQr();
    this.invalidate();
    try {
      await this.mutate(() => this.secrets.delete(COOKIE_KEY));
    } finally {
      await this.publishSession().catch(() => {});
    }
    if (!this.disposed) this.onLogin({ status: 'cancelled', message: '已退出登录。', attemptId: this.qrAttemptId });
    return {};
  }

  async startQr(attemptId) {
    this.stopQr();
    this.qrAttemptId = attemptId;
    const generation = this.qrGeneration;
    const current = () => !this.disposed && generation === this.qrGeneration;
    await this.getCookie();
    if (!current()) return {};
    const emit = data => { if (current()) this.onLogin({ ...data, attemptId }); };
    emit({ status: 'starting', message: '正在获取登录二维码…' });
    const session = this.qrFactory(
      emit,
      async header => {
        let committed = false;
        try {
          committed = await this.mutate(async () => {
            if (!current()) return false;
            const parsed = parseCookieInput(header);
            const previous = await this.readCommitted();
            if (!current()) return false;
            this.invalidate();
            await this.secrets.store(COOKIE_KEY, parsed.header);
            // The shared write lock remains held through rollback. Another
            // window's save/logout cannot be overwritten by the restoration.
            if (!current()) {
              if (previous) await this.secrets.store(COOKIE_KEY, previous);
              else await this.secrets.delete(COOKIE_KEY);
              return false;
            }
            this.qr = undefined;
            return true;
          });
        } finally {
          // Publish the committed account before the Webview resumes reading.
          await this.publishSession().catch(() => {});
        }
        if (committed) emit({ status: 'success', message: '登录成功。' });
      },
    );
    this.qr = session;
    try {
      await session.start();
    } catch (error) {
      session.dispose();
      if (!this.disposed && generation === this.qrGeneration) {
        this.qr = undefined;
        this.onLogin({ status: 'error', message: publicError(error).message, attemptId });
      }
    }
    return {};
  }

  dispose() {
    this.disposed = true;
    this.secretSubscription?.dispose();
    this.stopQr();
    this.onInvalidate();
  }
}

module.exports = { SessionStore, COOKIE_KEY };
