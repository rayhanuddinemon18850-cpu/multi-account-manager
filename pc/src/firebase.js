'use strict';

// Firebase account system via plain REST (no SDK dependency):
//   - Auth: Identity Toolkit REST (email/password register + login),
//     Secure Token REST for refresh-token exchange.
//   - Data: Firestore REST, one document per user: users/{uid}.
//     The document holds the SAME whitelisted account-list payload the
//     account-list sync uses (see sync.js buildSyncPayload), stored as
//     a JSON string field. Passwords, session cookies and browser
//     storage NEVER leave the device; each device signs in to each
//     service separately. The Firebase password itself is only sent to
//     Google's auth endpoint and is never stored anywhere in the app.
//   - Merge: per sync.js mergeAccounts (per id, newer updatedAt
//     wins, deletions travel as tombstones) via sync.js mergeAccounts.
//
// Only the refresh token is persisted (firebase-auth.json in userData),
// encrypted with Electron safeStorage when available (main.js passes
// encrypt/decrypt callbacks); the file is written mode 0600. When not
// logged in, or when firebase-config.js still has TODO placeholders,
// everything works local-only exactly as before.

const fs = require('fs');
const path = require('path');
const { FIREBASE_CONFIG, isFirebaseConfigured } = require('./firebase-config');
const { buildSyncPayload, parseSyncPayload, mergeAccounts, mergeMeta } = require('./sync');

const AUTH_FILE = 'firebase-auth.json';
const GMAIL_ONLY_MESSAGE = 'Please use a Gmail address.';

// Only real Gmail addresses may register/log in; every other domain
// (including temp-mail domains) is rejected before any network call.
// googlemail.com is the same mailbox as gmail.com, and Gmail ignores
// dots and +tags in the local part, so canonicalize all of those to
// one address: the same person always lands on the same account.
function normalizeGmailAddress(email) {
  const clean = String(email || '').trim().toLowerCase();
  const match = /^([a-z0-9._%+-]+)@(gmail\.com|googlemail\.com)$/.exec(clean);
  if (!match) return null;
  const rawLocal = match[1].split('+')[0];
  if (!rawLocal || rawLocal.startsWith('.') || rawLocal.endsWith('.')
    || rawLocal.includes('..')) return null;
  const local = rawLocal.replace(/\./g, '');
  if (!local) return null;
  return local + '@gmail.com';
}

function isGmailAddress(email) {
  return normalizeGmailAddress(email) !== null;
}

const ERROR_MESSAGES = {
  EMAIL_EXISTS: 'An account with this email already exists. Log in instead.',
  EMAIL_NOT_FOUND: 'No account with this email. Register first.',
  INVALID_PASSWORD: 'Wrong password.',
  INVALID_LOGIN_CREDENTIALS: 'Wrong email or password.',
  INVALID_EMAIL: 'That email address is not valid.',
  WEAK_PASSWORD: 'Password is too weak (at least 6 characters).',
  MISSING_PASSWORD: 'Enter a password.',
  USER_DISABLED: 'This account has been disabled.',
  TOO_MANY_ATTEMPTS_TRY_LATER: 'Too many attempts. Wait a bit and try again.',
  TOKEN_EXPIRED: 'Your login expired. Log in again.',
  INVALID_REFRESH_TOKEN: 'Your login expired. Log in again.',
  USER_NOT_FOUND: 'Your login expired. Log in again.',
};

function friendlyError(code, fallback) {
  const key = String(code || '').split(' ')[0];
  return ERROR_MESSAGES[key] || fallback || ('Firebase error: ' + (code || 'unknown'));
}

class FirebaseSync {
  // options: { dir, config?, fetchImpl?, encrypt?, decrypt? }
  // encrypt/decrypt: (string) => string, e.g. Electron safeStorage.
  constructor(options) {
    this.dir = options.dir;
    this.config = options.config || FIREBASE_CONFIG;
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.encrypt = options.encrypt || null;
    this.decrypt = options.decrypt || null;
    this.auth = null; // { uid, email, refreshToken, emailVerified }
    this.idToken = null;
    this.idTokenExpiresAt = 0;
    this.lastSyncAt = '';
    this.lastError = '';
    this.syncing = false;
    this.loadAuth();
  }

  get configured() {
    return isFirebaseConfigured(this.config);
  }

  get loggedIn() {
    return Boolean(this.auth && this.auth.uid && this.auth.refreshToken);
  }

  state() {
    return {
      configured: this.configured,
      loggedIn: this.loggedIn,
      email: this.loggedIn ? this.auth.email : '',
      emailVerified: Boolean(this.loggedIn && this.auth.emailVerified),
      lastSyncAt: this.lastSyncAt,
      lastError: this.lastError,
      syncing: this.syncing,
    };
  }

  // ---- persisted refresh token (never the password) ----
  authFilePath() {
    return path.join(this.dir, AUTH_FILE);
  }

  loadAuth() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.authFilePath(), 'utf8'));
      if (!parsed || !parsed.uid) return;
      let refreshToken = '';
      if (parsed.refreshTokenEnc && this.decrypt) {
        refreshToken = this.decrypt(parsed.refreshTokenEnc);
      } else if (parsed.refreshToken) {
        refreshToken = parsed.refreshToken;
      }
      if (refreshToken) {
        this.auth = { uid: String(parsed.uid), email: String(parsed.email || ''), refreshToken, emailVerified: Boolean(parsed.emailVerified) };
      }
    } catch (_) {
      // No saved login (or unreadable): start logged out, local-only.
      this.auth = null;
    }
  }

  saveAuth() {
    fs.mkdirSync(this.dir, { recursive: true });
    const data = { uid: this.auth.uid, email: this.auth.email, emailVerified: Boolean(this.auth.emailVerified) };
    if (this.encrypt) data.refreshTokenEnc = this.encrypt(this.auth.refreshToken);
    else data.refreshToken = this.auth.refreshToken;
    const tmp = this.authFilePath() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, this.authFilePath());
    try { fs.chmodSync(this.authFilePath(), 0o600); } catch (_) {}
  }

  clearAuth() {
    this.auth = null;
    this.idToken = null;
    this.idTokenExpiresAt = 0;
    try { fs.unlinkSync(this.authFilePath()); } catch (_) {}
  }

  // ---- REST helpers ----
  async requestJson(url, options) {
    if (typeof this.fetchImpl !== 'function') throw new Error('No network support in this runtime.');
    let response;
    try {
      response = await this.fetchImpl(url, options);
    } catch (err) {
      throw new Error('Could not reach Firebase (offline?). ' + String(err.message || err));
    }
    let body = null;
    try { body = await response.json(); } catch (_) {}
    return { status: response.status, ok: response.ok, body };
  }

  authUrl(action) {
    return 'https://identitytoolkit.googleapis.com/v1/accounts:' + action
      + '?key=' + encodeURIComponent(this.config.apiKey);
  }

  documentUrl() {
    return 'https://firestore.googleapis.com/v1/projects/'
      + encodeURIComponent(this.config.projectId)
      + '/databases/(default)/documents/users/'
      + encodeURIComponent(this.auth.uid);
  }

  requireConfigured() {
    if (!this.configured) {
      throw new Error('Firebase sync is not set up yet (config placeholders not filled in).');
    }
  }

  async register(email, password) {
    return this.authenticate('signUp', email, password);
  }

  async login(email, password) {
    return this.authenticate('signInWithPassword', email, password);
  }

  async authenticate(action, email, password) {
    this.requireConfigured();
    if (!String(email || '').trim()) throw new Error('Enter your email.');
    const cleanEmail = normalizeGmailAddress(email);
    if (!cleanEmail) throw new Error(GMAIL_ONLY_MESSAGE);
    if (!password) throw new Error('Enter a password.');
    const { ok, body } = await this.requestJson(this.authUrl(action), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: cleanEmail, password: String(password), returnSecureToken: true }),
    });
    if (!ok || !body || !body.localId) {
      const code = body && body.error && body.error.message;
      throw new Error(friendlyError(code, 'Could not ' + (action === 'signUp' ? 'register' : 'log in') + '.'));
    }
    this.auth = {
      uid: String(body.localId),
      email: String(body.email || cleanEmail),
      refreshToken: String(body.refreshToken || ''),
      emailVerified: false,
    };
    this.idToken = String(body.idToken || '');
    this.idTokenExpiresAt = Date.now() + (Number(body.expiresIn) || 3600) * 1000;
    this.lastError = '';
    this.saveAuth();
    // Best effort: new accounts get a verification email right away;
    // logins refresh the verified flag. Neither blocks login/sync.
    try {
      if (action === 'signUp') await this.sendEmailVerification();
      else await this.refreshEmailVerified();
    } catch (_) { /* status/resend stays available in the UI */ }
    return this.state();
  }

  // Password reset email (Gmail only, same rule as register/login).
  async sendPasswordReset(email) {
    this.requireConfigured();
    const cleanEmail = normalizeGmailAddress(email);
    if (!cleanEmail) throw new Error(GMAIL_ONLY_MESSAGE);
    const { ok, body } = await this.requestJson(this.authUrl('sendOobCode'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestType: 'PASSWORD_RESET', email: cleanEmail }),
    });
    if (!ok) {
      const code = body && body.error && body.error.message;
      throw new Error(friendlyError(code, 'Could not send the password reset email.'));
    }
    return { ok: true, email: cleanEmail };
  }

  // (Re)send the verification email to the logged-in Gmail address.
  async sendEmailVerification() {
    this.requireConfigured();
    if (!this.loggedIn) throw new Error('Log in first.');
    const token = await this.freshIdToken();
    const { ok, body } = await this.requestJson(this.authUrl('sendOobCode'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestType: 'VERIFY_EMAIL', idToken: token }),
    });
    if (!ok) {
      const code = body && body.error && body.error.message;
      throw new Error(friendlyError(code, 'Could not send the verification email.'));
    }
    return this.state();
  }

  // Ask Firebase whether the logged-in email is verified yet.
  async refreshEmailVerified() {
    this.requireConfigured();
    if (!this.loggedIn) throw new Error('Log in first.');
    const token = await this.freshIdToken();
    const { ok, body } = await this.requestJson(this.authUrl('lookup'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: token }),
    });
    if (!ok) {
      const code = body && body.error && body.error.message;
      throw new Error(friendlyError(code, 'Could not check verification status.'));
    }
    const user = body && Array.isArray(body.users) ? body.users[0] : null;
    this.auth.emailVerified = Boolean(user && user.emailVerified);
    this.saveAuth();
    return this.state();
  }

  logout() {
    this.clearAuth();
    this.lastError = '';
    this.lastSyncAt = '';
    return this.state();
  }

  async freshIdToken() {
    if (!this.loggedIn) throw new Error('Not logged in.');
    if (this.idToken && Date.now() < this.idTokenExpiresAt - 60000) return this.idToken;
    const { ok, body } = await this.requestJson(
      'https://securetoken.googleapis.com/v1/token?key=' + encodeURIComponent(this.config.apiKey),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(this.auth.refreshToken),
      },
    );
    if (!ok || !body || !body.id_token) {
      const code = body && body.error && body.error.message;
      if (['TOKEN_EXPIRED', 'INVALID_REFRESH_TOKEN', 'USER_NOT_FOUND', 'USER_DISABLED']
        .includes(String(code || '').split(' ')[0])) {
        this.clearAuth(); // dead refresh token: back to local-only
      }
      throw new Error(friendlyError(code, 'Your login expired. Log in again.'));
    }
    this.idToken = String(body.id_token);
    this.idTokenExpiresAt = Date.now() + (Number(body.expires_in) || 3600) * 1000;
    if (body.refresh_token && body.refresh_token !== this.auth.refreshToken) {
      this.auth.refreshToken = String(body.refresh_token);
      this.saveAuth();
    }
    return this.idToken;
  }

  // Firestore document <-> sync payload. The payload JSON (account list
  // only, whitelisted in sync.js) rides in one string field so PC and
  // Android share the exact same payload format.
  documentFields(payload) {
    return {
      fields: {
        version: { integerValue: '1' },
        app: { stringValue: 'multi-account-manager' },
        payload: { stringValue: JSON.stringify(payload) },
        updatedAt: { timestampValue: new Date().toISOString() },
      },
    };
  }

  payloadFromDocument(doc) {
    const raw = doc && doc.fields && doc.fields.payload && doc.fields.payload.stringValue;
    if (!raw) return { accounts: [], tombstones: [] };
    return parseSyncPayload(raw);
  }

  // Read users/{uid} -> merge with local store (updatedAt/tombstones)
  // -> save locally -> write merged result back, so devices converge.
  // Returns null when logged out / not configured (local-only mode).
  async syncNow(store) {
    if (!this.configured || !this.loggedIn) return null;
    if (this.syncing) return null;
    this.syncing = true;
    try {
      const token = await this.freshIdToken();
      const headers = { Authorization: 'Bearer ' + token };
      const got = await this.requestJson(this.documentUrl(), { headers });
      let remote;
      if (got.status === 404) {
        remote = { accounts: [], tombstones: [] }; // first sync for this user
      } else if (!got.ok) {
        const code = got.body && got.body.error && got.body.error.message;
        throw new Error('Firestore read failed: ' + (code || ('HTTP ' + got.status)));
      } else {
        remote = this.payloadFromDocument(got.body);
      }
      const merged = mergeAccounts(store.listAccounts(), store.listTombstones(), remote);
      store.applySyncedAccounts(merged.accounts, merged.tombstones);
      const s = store.getSettings();
      const meta = mergeMeta(
        { categories: s.categories, hiddenServices: s.hiddenServices,
          hiddenCategories: s.hiddenCategories, customPresets: s.customPresets,
          accountOrder: s.accountOrder,
          updatedAt: s.metaUpdatedAt }, remote.meta);
      store.updateSettings({ categories: meta.categories,
        hiddenServices: meta.hiddenServices, hiddenCategories: meta.hiddenCategories,
        customPresets: meta.customPresets, accountOrder: meta.accountOrder,
        metaUpdatedAt: meta.updatedAt });
      const payload = buildSyncPayload(merged.accounts, merged.tombstones, meta);
      const patched = await this.requestJson(this.documentUrl(), {
        method: 'PATCH',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(this.documentFields(payload)),
      });
      if (!patched.ok) {
        const code = patched.body && patched.body.error && patched.body.error.message;
        throw new Error('Firestore write failed: ' + (code || ('HTTP ' + patched.status)));
      }
      this.lastSyncAt = new Date().toISOString();
      this.lastError = '';
      return {
        accountCount: merged.accounts.length,
        removedIds: merged.removedIds,
        syncedAt: this.lastSyncAt,
      };
    } catch (err) {
      this.lastError = String(err.message || err);
      throw err;
    } finally {
      this.syncing = false;
    }
  }
}

module.exports = { FirebaseSync, friendlyError, AUTH_FILE, normalizeGmailAddress, isGmailAddress, GMAIL_ONLY_MESSAGE };
