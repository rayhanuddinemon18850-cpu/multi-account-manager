'use strict';
const assert = require('assert');
const { detectWorking } = require('../src/working-detect');

assert.deepStrictEqual(detectWorking({ buttons: ['Stop generating'], text: '' }),
  { working: true, reason: 'stop-button' });
assert.strictEqual(detectWorking({ buttons: ['Stop'], text: 'hi' }).working, true);
assert.strictEqual(detectWorking({ buttons: ['Send'], text: 'Claude is thinking' }).working, true);
assert.strictEqual(detectWorking({ buttons: ['Send'], text: 'Your limit will reset at 11:30 PM' }).working, false);
assert.strictEqual(detectWorking({ buttons: ['Send', 'Stopwatch'], text: 'hello' }).working, false);
// Thinking wording buried in old history (not in last 2000 chars) is ignored.
assert.strictEqual(detectWorking({ buttons: [], text: 'thinking... ' + 'x'.repeat(3000) }).working, false);
assert.strictEqual(detectWorking(null).working, false);
console.log('working-detect-test PASS');
