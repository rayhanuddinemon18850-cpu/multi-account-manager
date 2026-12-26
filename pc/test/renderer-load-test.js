'use strict';

// Regression test (v1.1.7 bug): account list empty + dead buttons.
// Cause: <script src="renderer.js"> sat BEFORE #promptDialog in
// index.html, so $('promptCancel') was null at load, the script threw
// mid-way, and onState/getState + most button listeners never ran.
//
// This test loads the REAL renderer.js in a minimal DOM stub that
// mimics HTML parsing order: getElementById only finds ids that appear
// BEFORE the script tag. Then it feeds a 10-account fixture shaped like
// a real user's data (fake emails only) and checks the list renders.
//
// Run: node test/renderer-load-test.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const rendererDir = path.join(__dirname, '..', 'src', 'renderer');
const html = fs.readFileSync(path.join(rendererDir, 'index.html'), 'utf8');
const rendererSrc = fs.readFileSync(path.join(rendererDir, 'renderer.js'), 'utf8');

const scriptIdx = html.indexOf('<script src="renderer.js">');
assert.ok(scriptIdx !== -1, 'renderer.js script tag not found');
const idsBeforeScript = new Set(
  [...html.slice(0, scriptIdx).matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));

class El {
  constructor(tag) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.children = [];
    this.listeners = {};
    this.dataset = {};
    this.style = { setProperty() {} };
    this._classes = new Set();
    this.classList = {
      add: (...c) => c.forEach((x) => this._classes.add(x)),
      remove: (...c) => c.forEach((x) => this._classes.delete(x)),
      toggle: (c, force) => {
        if (force === undefined) force = !this._classes.has(c);
        if (force) this._classes.add(c); else this._classes.delete(c);
        return force;
      },
      contains: (c) => this._classes.has(c),
    };
    this.value = '';
    this.textContent = '';
    this.title = '';
    this.checked = false;
    this.disabled = false;
  }
  set className(v) { this._classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get className() { return [...this._classes].join(' '); }
  set innerHTML(v) { if (v === '') this.children = []; this._html = v; }
  get innerHTML() { return this._html || ''; }
  get options() { return this.children.filter((c) => c.tagName === 'OPTION'); }
  appendChild(child) { this.children.push(child); return child; }
  append(...kids) { for (const k of kids) this.children.push(k); }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  setAttribute() {}
  focus() {}
  click() {}
}

const byId = {};
for (const id of idsBeforeScript) byId[id] = new El('div');
byId.search.value = '';

let onStateFn = null;
let getStateCalled = false;
const apiStub = new Proxy({}, {
  get(_t, prop) {
    if (prop === 'onState') return (fn) => { onStateFn = fn; };
    if (prop === 'onUpdate') return () => {};
    if (prop === 'getState') return () => { getStateCalled = true; };
    return async () => ({});
  },
});

const sandbox = {
  console,
  setInterval: () => 0,
  confirm: () => false,
  document: {
    getElementById: (id) => byId[id] || null, // parser-order reality
    createElement: (tag) => new El(tag),
    createTextNode: (text) => ({ textContent: text }),
    querySelectorAll: () => [],
    body: new El('body'),
    documentElement: new El('html'),
  },
  window: {
    api: apiStub,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
  },
};
sandbox.window.document = sandbox.document;
vm.createContext(sandbox);

// 1. The script must load without throwing.
vm.runInContext(rendererSrc, sandbox, { filename: 'renderer.js' });
console.log('PASS: renderer.js loads without throwing');

// 2. State wiring + key buttons must be registered.
assert.ok(onStateFn, 'window.api.onState handler was never registered');
assert.ok(getStateCalled, 'window.api.getState() was never called');
for (const id of ['addBtn', 'settingsBtn', 'addCategoryBtn', 'promptCancel', 'promptOk']) {
  assert.ok(byId[id] && (byId[id].listeners.click || []).length > 0,
    id + ' has no click listener (dead button)');
}
console.log('PASS: onState/getState wired, Add/Settings/Category buttons live');

// 3. Fixture shaped like the reported user's data (fake emails).
const mk = (i, group) => ({
  id: 'acct-' + i, name: 'Claude ' + i, service: 'claude',
  emailLabel: 'user' + i + '@example.com', startUrl: 'https://claude.ai',
  group, category: group, color: '', icon: '', avatar: '',
  pinned: false, working: false, usagePercent: null,
  resetAt: i === 1 ? '2026-12-26T18:20:00.000Z' : '',
  usageNote: '', extraUsagePercent: null, extraUsageNote: '',
  lastUsedAt: '', createdAt: '', updatedAt: '',
  totalUsageMs: 0, todayUsageMs: 0, usageDay: '',
});
const accounts = [
  mk(1, 'English Page'), mk(2, 'English Page'),
  mk(3, 'Geo Thinks'), mk(4, 'Geo Thinks'), mk(5, 'Geo Thinks'),
  mk(6, 'Geo Thinks'), mk(7, 'Geo Thinks'),
  mk(8, 'Personal Claude'), mk(9, 'Personal Claude'), mk(10, 'Personal Claude'),
];
onStateFn({
  locked: false, hasPin: false, accounts,
  presets: [{ id: 'claude', name: 'Claude', color: '#d97757', url: 'https://claude.ai' },
            { id: 'custom', name: 'Custom', color: '#64748b', url: '' }],
  activeAccountId: null, active: null, appVersion: '1.1.8',
  firebase: { configured: true, loggedIn: false, email: '', lastSyncAt: '', lastError: '', syncing: false },
  settings: {
    theme: 'system', accent: '#64748b', sort: 'pinned', density: 'comfortable',
    fontSize: 14, sidebarWidth: 300, showEmail: true,
    collapsedGroups: ['Personal Claude'], categories: [], hiddenServices: [],
    hiddenCategories: [], customPresets: [], metaUpdatedAt: '',
    readyFirst: true, accountOrder: [],
    updateUrl: 'https://api.github.com/repos/example/example/releases/latest',
  },
});

const listKids = byId.accountList.children;
const items = listKids.filter((c) => c._classes && c._classes.has('account-item'));
const headers = listKids.filter((c) => c._classes && c._classes.has('group-header'));
// Personal Claude is collapsed, so 7 of 10 cards show, under 3 headers.
assert.strictEqual(headers.length, 3, 'expected 3 group headers, got ' + headers.length);
assert.strictEqual(items.length, 7, 'expected 7 visible account cards, got ' + items.length);
console.log('PASS: 10-account fixture renders (3 groups, 7 cards, collapsed group hidden)');

console.log('ALL RENDERER LOAD TESTS PASSED');
