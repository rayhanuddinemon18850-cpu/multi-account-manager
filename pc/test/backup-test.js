'use strict';
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { Store } = require('../src/store');
const { buildBackup, parseBackup, importBackup } = require('../src/backup');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mam-backup-'));
const store = new Store(dir);
const a = store.addAccount({ name: 'Claude 1', service: 'claude', startUrl: 'https://claude.ai', group: 'Work' });
store.addUsageTime(a.id, 3600000);
const backup = buildBackup(store.listAccounts(), store.listTombstones(), store.getSettings());
const raw = JSON.stringify(backup);
assert.ok(!/password|cookie|totalUsageMs|todayUsageMs/.test(raw), 'no secrets/local usage in backup');
assert.strictEqual(parseBackup(raw).accounts.length, 1);
assert.throws(() => parseBackup('{"x":1}'), /not a Multi/);
assert.throws(() => parseBackup('nope'), /not a valid/);

// Import into a fresh store, then re-import (merge, no duplicates).
const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'mam-backup2-'));
const store2 = new Store(dir2);
let r = importBackup(store2, raw);
assert.strictEqual(r.after, 1);
r = importBackup(store2, raw);
assert.strictEqual(r.after, 1, 're-import merges, no duplicate');
assert.strictEqual(store2.listAccounts()[0].name, 'Claude 1');

// Today usage: session crossing midnight splits, today = after-midnight part.
const before = new Date(); before.setHours(23, 30, 0, 0);
const end = before.getTime() + 3600000; // 00:30 next day
store.addUsageTime(a.id, 3600000, end);
const acct = store.getAccount(a.id);
assert.strictEqual(acct.todayUsageMs, 1800000, 'today bucket = 30m after midnight');
assert.ok(acct.totalUsageMs >= 7200000);
console.log('backup-test PASS');
