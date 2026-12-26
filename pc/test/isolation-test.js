'use strict';

// Headless smoke + isolation test. Run with:
//   xvfb-run -a npx electron --no-sandbox test/isolation-test.js
// Proves: (1) two account session partitions hold different cookies for the
// same domain independently, (2) clearing one partition does not touch the
// other, (3) account CRUD persists to disk, (4) PIN hash set/verify works.

const { app, session } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { Store } = require('../src/store');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mam-test-'));
app.setPath('userData', tmpDir);

function pass(msg) { console.log('PASS: ' + msg); }

async function cookieValue(ses, name) {
  const cookies = await ses.cookies.get({ url: 'https://example.com/', name });
  return cookies.length ? cookies[0].value : null;
}

app.whenReady().then(async () => {
  try {
    // --- session partition isolation (same scheme as main.js) ---
    const sesA = session.fromPartition('persist:acct-test-a');
    const sesB = session.fromPartition('persist:acct-test-b');
    await sesA.cookies.set({ url: 'https://example.com/', name: 'who', value: 'account-A' });
    await sesB.cookies.set({ url: 'https://example.com/', name: 'who', value: 'account-B' });

    assert.strictEqual(await cookieValue(sesA, 'who'), 'account-A');
    assert.strictEqual(await cookieValue(sesB, 'who'), 'account-B');
    pass('two partitions hold different cookies for the same domain independently');

    await sesA.clearStorageData();
    assert.strictEqual(await cookieValue(sesA, 'who'), null);
    assert.strictEqual(await cookieValue(sesB, 'who'), 'account-B');
    pass('clearing account A session leaves account B logged in (cookie intact)');

    // --- account CRUD persistence ---
    const storeDir = path.join(tmpDir, 'store');
    const store = new Store(storeDir);
    assert.deepStrictEqual(store.listAccounts(), []);
    const a1 = store.addAccount({ name: 'Claude - Test', service: 'claude', emailLabel: 'a@example.com', startUrl: 'https://claude.ai' });
    const a2 = store.addAccount({ name: 'Muse - Test', service: 'muse', emailLabel: '', startUrl: 'https://muse.ai' });
    store.updateAccount(a2.id, { name: 'Muse - Renamed', service: 'muse', emailLabel: 'b@example.com', startUrl: 'https://muse.ai' });

    const reloaded = new Store(storeDir);
    assert.strictEqual(reloaded.listAccounts().length, 2);
    assert.strictEqual(reloaded.getAccount(a1.id).name, 'Claude - Test');
    assert.strictEqual(reloaded.getAccount(a2.id).name, 'Muse - Renamed');
    pass('account add/update persists to disk and reloads');

    reloaded.deleteAccount(a1.id);
    assert.strictEqual(new Store(storeDir).listAccounts().length, 1);
    pass('account delete persists');

    // No password field is ever accepted/stored.
    const onDisk = fs.readFileSync(path.join(storeDir, 'accounts.json'), 'utf8');
    assert.ok(!/password/i.test(onDisk), 'accounts.json must not contain a password field');
    pass('accounts.json contains no password field');

    // --- PIN hash ---
    const pinStore = new Store(storeDir);
    assert.strictEqual(pinStore.hasPin(), false);
    pinStore.setPin('2468');
    assert.strictEqual(new Store(storeDir).verifyPin('2468'), true);
    assert.strictEqual(new Store(storeDir).verifyPin('0000'), false);
    const pinOnDisk = JSON.parse(fs.readFileSync(path.join(storeDir, 'accounts.json'), 'utf8')).pin;
    assert.ok(pinOnDisk.salt && pinOnDisk.hash && pinOnDisk.hash.length === 128 && pinOnDisk.hash !== '2468');
    pinStore.removePin();
    assert.strictEqual(new Store(storeDir).hasPin(), false);
    pass('PIN stored only as salted scrypt hash; verify accept/reject works');

    console.log('ALL TESTS PASSED');
    app.exit(0);
  } catch (err) {
    console.error('TEST FAILED:', err);
    app.exit(1);
  }
});
