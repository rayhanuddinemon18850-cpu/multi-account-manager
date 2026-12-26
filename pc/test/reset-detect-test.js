'use strict';

// Reset-time auto-detection from page text (plain Node, no Electron).
const assert = require('assert');
const { parseResetFromText } = require('../src/reset-detect');
const { Store } = require('../src/store');
const fs = require('fs');
const os = require('os');
const path = require('path');

const now = new Date(2026, 11, 26, 19, 30, 0); // local 7:30 PM
const local = (iso) => new Date(iso);

// Claude-style clock message, later today.
let d = local(parseResetFromText('Your limit will reset at 11:30 PM.', now));
assert.strictEqual(d.getHours(), 23); assert.strictEqual(d.getMinutes(), 30);
assert.strictEqual(d.getDate(), 26);

// Clock time already passed today -> tomorrow.
d = local(parseResetFromText('Usage limit reached. Try again at 1:15 AM.', now));
assert.strictEqual(d.getHours(), 1); assert.strictEqual(d.getMinutes(), 15);
assert.strictEqual(d.getDate(), 27);

// 24-hour form.
d = local(parseResetFromText('Your usage resets at 23:30.', now));
assert.strictEqual(d.getHours(), 23); assert.strictEqual(d.getMinutes(), 30);

// Duration forms.
assert.strictEqual(
  parseResetFromText('Your limit resets in 2 hours 15 minutes.', now),
  new Date(now.getTime() + (2 * 60 + 15) * 60000).toISOString());
assert.strictEqual(
  parseResetFromText('Please try again in 45 minutes.', now),
  new Date(now.getTime() + 45 * 60000).toISOString());
assert.strictEqual(
  parseResetFromText('Available again in 5 hours.', now),
  new Date(now.getTime() + 5 * 3600000).toISOString());

assert.strictEqual(parseResetFromText('Limit resets in 2h 15m.', now), new Date(now.getTime()+(2*60+15)*60000).toISOString());
assert.strictEqual(parseResetFromText('Try again after about 45 minutes.', now), new Date(now.getTime()+45*60000).toISOString());
d = local(parseResetFromText('Your limit will reset at 11 PM (Asia/Dhaka).', now)); assert.strictEqual(d.getHours(),23);
d = local(parseResetFromText('Available again tomorrow at 9:00 AM.', now)); assert.strictEqual(d.getDate(),27);
// No limit wording / unrelated clock -> nothing.
assert.strictEqual(parseResetFromText('Meeting at 11:30 PM tomorrow.', now), '');
assert.strictEqual(parseResetFromText('Hello, how can I help?', now), '');
assert.strictEqual(parseResetFromText('', now), '');

// Store.setResetAt persists + bumps updatedAt; '' clears.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mam-reset-'));
const store = new Store(dir);
const acct = store.addAccount({ name: 'Claude 1', service: 'claude', startUrl: 'https://claude.ai' });
const before = acct.updatedAt;
const iso = new Date(now.getTime() + 5 * 3600000).toISOString();
const updated = store.setResetAt(acct.id, iso);
assert.strictEqual(updated.resetAt, iso);
assert.ok(updated.updatedAt >= before);
assert.strictEqual(new Store(dir).getAccount(acct.id).resetAt, iso);
assert.strictEqual(store.setResetAt(acct.id, '').resetAt, '');
assert.throws(() => store.setResetAt('nope', iso), /not found/);
fs.rmSync(dir, { recursive: true, force: true });

console.log('reset-detect-test: PASS');
