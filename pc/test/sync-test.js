'use strict';

// Plain-Node test for Drive-folder sync (no Electron needed):
//   node test/sync-test.js
// Proves: sync file contains only whitelisted account-list fields (no
// password/session data), merge by id + updatedAt (newer wins both ways),
// deletions propagate via tombstones, and two stores converge through a
// shared folder.

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { Store } = require('../src/store');
const { SYNC_FILENAME, buildSyncPayload, mergeAccounts, parseSyncPayload, syncWithFolder } = require('../src/sync');

function pass(msg) { console.log('PASS: ' + msg); }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mam-sync-'));
const driveFolder = path.join(tmp, 'Google Drive', 'Multi Account Manager');
fs.mkdirSync(driveFolder, { recursive: true });

// --- whitelist: no secrets ever enter the sync file ---
const payload = buildSyncPayload([{
  id: 'x1', name: 'Claude - A', service: 'claude', emailLabel: 'a@example.com',
  startUrl: 'https://claude.ai', group: 'Geo', category: 'Geo',
  color: '#DC2626', icon: 'ga', pinned: true, lastUsedAt: '2026-12-26T00:00:00.000Z',
  updatedAt: '2026-12-26T00:00:00.000Z',
  password: 'should-not-sync', cookies: 'should-not-sync', session: 'nope',
}], []);
const payloadText = JSON.stringify(payload);
assert.ok(!/password|cookie|session|should-not-sync|lastUsedAt/i.test(payloadText));
assert.deepStrictEqual(
  Object.keys(payload.accounts[0]).sort(),
  ['category', 'color', 'emailLabel', 'group', 'icon', 'id', 'name', 'pinned', 'service', 'updatedAt', 'url']);
assert.strictEqual(payload.accounts[0].url, 'https://claude.ai');
assert.strictEqual(payload.accounts[0].color, '#dc2626');
assert.strictEqual(payload.accounts[0].icon, 'GA');
assert.strictEqual(payload.accounts[0].pinned, true);
pass('sync payload is account-list only (+color/icon/pinned, no lastUsedAt/secrets)');

// --- merge: newer updatedAt wins, both directions ---
const older = { id: 'a', name: 'Old name', service: 'claude', emailLabel: '', startUrl: 'https://claude.ai', group: '', category: '', updatedAt: '2026-12-26T01:00:00.000Z' };
const newerRemote = parseSyncPayload({ accounts: [{ id: 'a', name: 'New name', service: 'claude', url: 'https://claude.ai', group: 'Geo', category: 'Geo', updatedAt: '2026-12-26T02:00:00.000Z' }] });
let merged = mergeAccounts([older], [], newerRemote);
assert.strictEqual(merged.accounts[0].name, 'New name');
assert.strictEqual(merged.accounts[0].group, 'Geo');
merged = mergeAccounts([{ ...older, name: 'Local newer', updatedAt: '2026-12-26T03:00:00.000Z' }], [], newerRemote);
assert.strictEqual(merged.accounts[0].name, 'Local newer');
pass('merge by id: newer updatedAt wins (remote and local)');

// --- tombstone: newer delete removes, older delete is ignored ---
merged = mergeAccounts([older], [], parseSyncPayload({
  accounts: [], tombstones: [{ id: 'a', deleted: true, updatedAt: '2026-12-26T04:00:00.000Z' }],
}));
assert.strictEqual(merged.accounts.length, 0);
assert.deepStrictEqual(merged.removedIds, ['a']);
merged = mergeAccounts([{ ...older, updatedAt: '2026-12-26T05:00:00.000Z' }], [], parseSyncPayload({
  accounts: [], tombstones: [{ id: 'a', deleted: true, updatedAt: '2026-12-26T04:00:00.000Z' }],
}));
assert.strictEqual(merged.accounts.length, 1);
assert.strictEqual(merged.tombstones.length, 0);
pass('tombstones propagate deletes; account newer than delete survives');

// --- two devices converge through the shared folder ---
const pc = new Store(path.join(tmp, 'pc'));
const phone = new Store(path.join(tmp, 'phone'));
const added = pc.addAccount({ name: 'Muse - Main', service: 'muse', emailLabel: '', startUrl: 'https://muse.ai', group: 'Main' });
syncWithFolder(pc, driveFolder);
assert.ok(fs.existsSync(path.join(driveFolder, SYNC_FILENAME)));
syncWithFolder(phone, driveFolder);
assert.strictEqual(phone.listAccounts().length, 1);
assert.strictEqual(phone.listAccounts()[0].id, added.id);
assert.strictEqual(phone.listAccounts()[0].group, 'Main');
pass('account added on PC appears on second device via sync folder');

// Edit on phone, sync back to PC.
phone.updateAccount(added.id, { name: 'Muse - Renamed', service: 'muse', emailLabel: '', startUrl: 'https://muse.ai', group: 'Renamed group' });
syncWithFolder(phone, driveFolder);
syncWithFolder(pc, driveFolder);
assert.strictEqual(pc.getAccount(added.id).name, 'Muse - Renamed');
assert.strictEqual(pc.getAccount(added.id).group, 'Renamed group');
pass('edit + group change sync back to PC');

// Delete on PC, must not resurrect from phone.
pc.deleteAccount(added.id);
syncWithFolder(pc, driveFolder);
syncWithFolder(phone, driveFolder);
assert.strictEqual(phone.listAccounts().length, 0);
syncWithFolder(pc, driveFolder);
assert.strictEqual(pc.listAccounts().length, 0);
pass('delete propagates and does not resurrect');

// --- customization syncs; settings + lastUsedAt stay local ---
const custom = pc.addAccount({
  name: 'Claude - Custom', service: 'claude', emailLabel: 'c@example.com',
  startUrl: 'https://claude.ai', group: 'Geo', color: '#16A34A', icon: 'geo', pinned: true,
});
assert.strictEqual(custom.color, '#16a34a');
assert.strictEqual(custom.icon, 'GE'); // capped at 2 letters
pc.touchAccount(custom.id);
const updatedBefore = pc.getAccount(custom.id).updatedAt;
pc.touchAccount(custom.id);
assert.strictEqual(pc.getAccount(custom.id).updatedAt, updatedBefore); // touch never bumps updatedAt
syncWithFolder(pc, driveFolder);
syncWithFolder(phone, driveFolder);
const onPhone = phone.getAccount(custom.id);
assert.strictEqual(onPhone.color, '#16a34a');
assert.strictEqual(onPhone.icon, 'GE');
assert.strictEqual(onPhone.pinned, true);
assert.strictEqual(onPhone.lastUsedAt, ''); // last-used is per-device
phone.togglePin(custom.id);
syncWithFolder(phone, driveFolder);
syncWithFolder(pc, driveFolder);
assert.strictEqual(pc.getAccount(custom.id).pinned, false);
assert.ok(pc.getAccount(custom.id).lastUsedAt); // local last-used survived merge
pass('color/icon/pinned sync both ways; lastUsedAt stays local');

const settingsStore = new Store(path.join(tmp, 'settings'));
assert.strictEqual(settingsStore.getSettings().theme, 'system');
settingsStore.updateSettings({ theme: 'light', accent: '#2563EB', sort: 'recent', density: 'compact', fontSize: 99, sidebarWidth: 100, showEmail: false, collapsedGroups: ['Geo', 'Geo'], bogus: 1 });
const reloaded = new Store(path.join(tmp, 'settings')).getSettings();
assert.strictEqual(reloaded.theme, 'light');
assert.strictEqual(reloaded.accent, '#2563eb');
assert.strictEqual(reloaded.sort, 'recent');
assert.strictEqual(reloaded.density, 'compact');
assert.strictEqual(reloaded.fontSize, 18); // clamped
assert.strictEqual(reloaded.sidebarWidth, 220); // clamped
assert.strictEqual(reloaded.showEmail, false);
assert.deepStrictEqual(reloaded.collapsedGroups, ['Geo']);
assert.strictEqual(reloaded.bogus, undefined);
settingsStore.updateSettings({ theme: 'neon' }); // invalid ignored
assert.strictEqual(settingsStore.getSettings().theme, 'light');
pass('settings persist locally with validation/clamping');

const fileText = fs.readFileSync(path.join(driveFolder, SYNC_FILENAME), 'utf8');
assert.ok(!/password|cookie/i.test(fileText));
pass('sync file on disk contains no password/cookie data');

console.log('ALL SYNC TESTS PASSED');
