'use strict';

// Plain-Node test for Firebase account sync (no Electron, no network):
//   node test/firebase-test.js
// A fake fetch stands in for Identity Toolkit + Firestore REST. Proves:
// register/login/logout, refresh-token persistence (never the password),
// users/{uid} document read/merge/write with updatedAt + tombstones,
// placeholder config = local-only, and friendly auth errors.

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { Store } = require('../src/store');
const { FirebaseSync, normalizeGmailAddress, isGmailAddress } = require('../src/firebase');
const { isFirebaseConfigured } = require('../src/firebase-config');
const { buildSyncPayload } = require('../src/sync');

function pass(msg) { console.log('PASS: ' + msg); }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mam-firebase-'));
const CONFIG = { apiKey: 'test-api-key', projectId: 'test-project', authDomain: 'test-project.firebaseapp.com' };

// --- placeholder config means not configured / local-only ---
assert.strictEqual(isFirebaseConfigured({apiKey:'TODO_X',projectId:'TODO_Y'}), false);
assert.strictEqual(isFirebaseConfigured(CONFIG), true);
pass('placeholder config is detected as not configured');

// --- fake Firebase REST backend ---
const backend = {
  users: new Map(), // email -> { password, uid }
  docs: new Map(), // uid -> document fields object
  calls: [],
};
function jsonResponse(status, body) {
  return { status, ok: status >= 200 && status < 300, json: async () => body };
}
async function fakeFetch(url, options = {}) {
  backend.calls.push({ url, method: options.method || 'GET', body: options.body || '' });
  if (url.includes('accounts:signUp')) {
    const { email, password } = JSON.parse(options.body);
    if (backend.users.has(email)) {
      return jsonResponse(400, { error: { message: 'EMAIL_EXISTS' } });
    }
    const uid = 'uid-' + backend.users.size;
    backend.users.set(email, { password, uid });
    return jsonResponse(200, {
      localId: uid, email, idToken: 'id-' + uid, refreshToken: 'refresh-' + uid, expiresIn: '3600',
    });
  }
  if (url.includes('accounts:signInWithPassword')) {
    const { email, password } = JSON.parse(options.body);
    const user = backend.users.get(email);
    if (!user) return jsonResponse(400, { error: { message: 'EMAIL_NOT_FOUND' } });
    if (user.password !== password) {
      return jsonResponse(400, { error: { message: 'INVALID_LOGIN_CREDENTIALS' } });
    }
    return jsonResponse(200, {
      localId: user.uid, email, idToken: 'id-' + user.uid,
      refreshToken: 'refresh-' + user.uid, expiresIn: '3600',
    });
  }
  if (url.includes('accounts:sendOobCode')) {
    const body = JSON.parse(options.body);
    backend.oob = backend.oob || [];
    backend.oob.push(body);
    if (body.requestType === 'PASSWORD_RESET' && !backend.users.has(body.email)) {
      return jsonResponse(400, { error: { message: 'EMAIL_NOT_FOUND' } });
    }
    return jsonResponse(200, { email: body.email || '' });
  }
  if (url.includes('accounts:lookup')) {
    const { idToken } = JSON.parse(options.body);
    const uid = String(idToken || '').replace('id-', '');
    const entry = [...backend.users.entries()].find(([, u]) => u.uid === uid);
    if (!entry) return jsonResponse(400, { error: { message: 'USER_NOT_FOUND' } });
    return jsonResponse(200, { users: [{ localId: uid, email: entry[0], emailVerified: Boolean(entry[1].verified) }] });
  }
  if (url.includes('securetoken.googleapis.com')) {
    const params = new URLSearchParams(options.body);
    const uid = String(params.get('refresh_token') || '').replace('refresh-', '');
    if (![...backend.users.values()].some((u) => u.uid === uid)) {
      return jsonResponse(400, { error: { message: 'INVALID_REFRESH_TOKEN' } });
    }
    return jsonResponse(200, {
      id_token: 'id-' + uid, refresh_token: 'refresh-' + uid, expires_in: '3600', user_id: uid,
    });
  }
  const docMatch = url.match(/\/documents\/users\/([^?]+)$/);
  if (docMatch) {
    const uid = decodeURIComponent(docMatch[1]);
    const auth = (options.headers || {}).Authorization || '';
    if (auth !== 'Bearer id-' + uid) {
      return jsonResponse(403, { error: { message: 'Missing or insufficient permissions.' } });
    }
    if ((options.method || 'GET') === 'GET') {
      if (!backend.docs.has(uid)) return jsonResponse(404, { error: { message: 'Document not found' } });
      return jsonResponse(200, { fields: backend.docs.get(uid) });
    }
    if (options.method === 'PATCH') {
      backend.docs.set(uid, JSON.parse(options.body).fields);
      return jsonResponse(200, { fields: backend.docs.get(uid) });
    }
  }
  return jsonResponse(404, { error: { message: 'unexpected url ' + url } });
}

function makeClient(dir) {
  return new FirebaseSync({
    dir, config: CONFIG, fetchImpl: fakeFetch,
    encrypt: (v) => 'enc:' + Buffer.from(v).toString('base64'),
    decrypt: (v) => Buffer.from(String(v).replace(/^enc:/, ''), 'base64').toString(),
  });
}

(async () => {
  // --- local-only when logged out / unconfigured ---
  const localStore = new Store(path.join(tmp, 'local'));
  const unconfigured = new FirebaseSync({ dir: path.join(tmp, 'local'), config: { apiKey: 'TODO_X', projectId: 'TODO_Y' }, fetchImpl: fakeFetch });
  assert.strictEqual(await unconfigured.syncNow(localStore), null);
  await assert.rejects(() => unconfigured.login('a@gmail.com', 'secret1'), /not set up yet/);
  pass('unconfigured / logged out = local-only, sync is a no-op');

  // --- register + first sync writes users/{uid} ---
  const pcDir = path.join(tmp, 'pc');
  const pcStore = new Store(pcDir);
  const added = pcStore.addAccount({
    name: 'Claude - Main', service: 'claude', emailLabel: 'a@example.com',
    startUrl: 'https://claude.ai', group: 'Geo',
  });
  const pc = makeClient(pcDir);
  await pc.register('a@gmail.com', 'secret1');
  assert.strictEqual(pc.state().loggedIn, true);
  assert.strictEqual(pc.state().email, 'a@gmail.com');
  assert.strictEqual(pc.state().emailVerified, false);
  assert.ok((backend.oob || []).some((o) => o.requestType === 'VERIFY_EMAIL'),
    'register sends a verification email');
  const first = await pc.syncNow(pcStore);
  assert.strictEqual(first.accountCount, 1);
  const doc = backend.docs.get('uid-0');
  assert.ok(doc && doc.payload.stringValue.includes('Claude - Main'));
  assert.ok(!/password|cookie|secret1/i.test(doc.payload.stringValue));
  pass('register + first sync creates users/{uid} with account list only');

  // Refresh token persisted encrypted; password nowhere on disk.
  const authText = fs.readFileSync(path.join(pcDir, 'firebase-auth.json'), 'utf8');
  assert.ok(authText.includes('refreshTokenEnc'));
  assert.ok(!authText.includes('refresh-uid-0') && !authText.includes('secret1'));
  const pcRestarted = makeClient(pcDir);
  assert.strictEqual(pcRestarted.state().loggedIn, true);
  assert.strictEqual(pcRestarted.state().email, 'a@gmail.com');
  pass('refresh token persisted encrypted; login survives restart; no password stored');

  // --- second device: login, pull list, edit, sync back ---
  const phoneDir = path.join(tmp, 'phone');
  const phoneStore = new Store(phoneDir);
  const phone = makeClient(phoneDir);
  await assert.rejects(() => phone.login('a@gmail.com', 'wrong-pass'), /Wrong email or password/);
  await assert.rejects(() => phone.register('a@gmail.com', 'secret1'), /already exists/);
  await phone.login('a@gmail.com', 'secret1');
  await phone.syncNow(phoneStore);
  assert.strictEqual(phoneStore.listAccounts().length, 1);
  assert.strictEqual(phoneStore.listAccounts()[0].id, added.id);
  pass('second device logs in and pulls the account list; auth errors are friendly');

  phoneStore.updateAccount(added.id, {
    ...phoneStore.getAccount(added.id), name: 'Claude - Renamed', group: 'Renamed',
  });
  await phone.syncNow(phoneStore);
  await pcRestarted.syncNow(pcStore); // refresh-token exchange path
  assert.strictEqual(pcStore.getAccount(added.id).name, 'Claude - Renamed');
  assert.ok(backend.calls.some((c) => c.url.includes('securetoken.googleapis.com')));
  pass('edit syncs back to PC; expired id token refreshes via refresh token');

  // --- tombstone delete propagates ---
  pcStore.deleteAccount(added.id);
  await pcRestarted.syncNow(pcStore);
  await phone.syncNow(phoneStore);
  assert.strictEqual(phoneStore.listAccounts().length, 0);
  pass('delete propagates via tombstone, does not resurrect');

  // --- remote-only account merges in (newer updatedAt wins) ---
  const remotePayload = buildSyncPayload([{
    id: 'remote-1', name: 'Muse - Remote', service: 'muse', emailLabel: '',
    startUrl: 'https://muse.ai', group: 'Main',
    updatedAt: new Date().toISOString(),
  }], []);
  backend.docs.set('uid-0', {
    payload: { stringValue: JSON.stringify(remotePayload) },
  });
  await phone.syncNow(phoneStore);
  assert.strictEqual(phoneStore.listAccounts()[0].name, 'Muse - Remote');
  pass('remote account merges into local list');

  // --- Gmail-only: non-Gmail / temp-mail rejected, googlemail normalized ---
  assert.strictEqual(normalizeGmailAddress(' User.Name+tag@GoogleMail.com '), 'username@gmail.com');
  assert.strictEqual(isGmailAddress('user@gmail.com'), true);
  assert.strictEqual(isGmailAddress('user@googlemail.com'), true);
  for (const bad of [
    'user@example.com', 'user@temp-mail.org', 'user@10minutemail.com',
    'user@mailinator.com', 'user@guerrillamail.com', 'user@notgmail.com',
    'user@gmail.com.evil.com', 'user@sub.gmail.com', 'user@gmail',
    '@gmail.com', 'user@@gmail.com', 'us er@gmail.com',
  ]) {
    assert.strictEqual(isGmailAddress(bad), false, bad);
  }
  const gmailClient = makeClient(path.join(tmp, 'gmail-only'));
  const callsBefore = backend.calls.length;
  await assert.rejects(() => gmailClient.register('user@temp-mail.org', 'secret1'),
    /^Error: Please use a Gmail address\.$/);
  await assert.rejects(() => gmailClient.login('user@example.com', 'secret1'),
    /^Error: Please use a Gmail address\.$/);
  assert.strictEqual(backend.calls.length, callsBefore); // rejected before network
  await gmailClient.register('Second.User+news@googlemail.com', 'secret1');
  assert.strictEqual(gmailClient.state().email, 'seconduser@gmail.com');
  gmailClient.logout();
  await gmailClient.login('seconduser@gmail.com', 'secret1');
  assert.strictEqual(gmailClient.state().loggedIn, true);
  pass('Gmail-only auth: temp/non-Gmail rejected, googlemail normalized to gmail');

  // --- logout clears saved login, local accounts stay ---
  phone.logout();
  assert.strictEqual(phone.state().loggedIn, false);
  assert.ok(!fs.existsSync(path.join(phoneDir, 'firebase-auth.json')));
  assert.strictEqual(phoneStore.listAccounts().length, 1);
  assert.strictEqual(await phone.syncNow(phoneStore), null);
  pass('logout clears refresh token; local accounts remain; sync stops');

  // --- password reset + email verification ---
  await assert.rejects(() => pc.sendPasswordReset('a@temp-mail.org'), /Please use a Gmail/);
  await assert.rejects(() => pc.sendPasswordReset('nobody@gmail.com'), /No account/);
  const reset = await pc.sendPasswordReset('A@googlemail.com');
  assert.strictEqual(reset.email, 'a@gmail.com');
  assert.ok(backend.oob.some((o) => o.requestType === 'PASSWORD_RESET' && o.email === 'a@gmail.com'));
  pass('password reset email: Gmail only, sent for existing account');
  await pc.login('a@gmail.com', 'secret1');
  assert.strictEqual(pc.state().emailVerified, false);
  await pc.sendEmailVerification(); // resend
  backend.users.get('a@gmail.com').verified = true; // user clicks the link
  await pc.refreshEmailVerified();
  assert.strictEqual(pc.state().emailVerified, true);
  assert.strictEqual(makeClient(pcDir).state().emailVerified, true); // persisted
  pass('email verification: resend, status check, verified flag persists');

  console.log('ALL FIREBASE TESTS PASSED');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
