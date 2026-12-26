'use strict';

// Account metadata + optional PIN lock, persisted as JSON in the app's
// userData directory. Passwords are NEVER stored here (or anywhere in the
// app): logins live only in each account's isolated browser session.
// The PIN is stored only as a salted scrypt hash.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DEFAULT_UPDATE_URL, migrateUpdateUrl } = require('./update');

const ACCENT_COLORS = ['#7c5cff', '#2563eb', '#0ea5a4', '#16a34a', '#d97706', '#dc2626', '#db2777', '#64748b'];

function defaultSettings() {
  return {
    theme: 'system', // 'system' | 'dark' | 'light'
    accent: ACCENT_COLORS[0],
    sort: 'pinned', // 'pinned' | 'name' | 'recent' | 'reset' | 'usage'
    density: 'comfortable', // 'comfortable' | 'compact'
    fontSize: 14, // px, 12-18
    sidebarWidth: 300, // px, 220-420
    showEmail: true,
    collapsedGroups: [],
    // Auto-update check link (local only, editable in Settings).
    updateUrl: DEFAULT_UPDATE_URL,
  };
}

// Validate/clamp a (partial) settings object; unknown keys are dropped.
function sanitizeSettings(input, base) {
  const out = { ...defaultSettings(), ...(base || {}) };
  const src = input || {};
  if (['system', 'dark', 'light'].includes(src.theme)) out.theme = src.theme;
  if (/^#[0-9a-fA-F]{6}$/.test(String(src.accent || ''))) out.accent = String(src.accent).toLowerCase();
  if (['pinned', 'name', 'recent', 'reset', 'usage'].includes(src.sort)) out.sort = src.sort;
  if (['comfortable', 'compact'].includes(src.density)) out.density = src.density;
  if (Number.isFinite(Number(src.fontSize))) {
    out.fontSize = Math.min(18, Math.max(12, Math.round(Number(src.fontSize))));
  }
  if (Number.isFinite(Number(src.sidebarWidth))) {
    out.sidebarWidth = Math.min(420, Math.max(220, Math.round(Number(src.sidebarWidth))));
  }
  if (typeof src.showEmail === 'boolean') out.showEmail = src.showEmail;
  if (Array.isArray(src.collapsedGroups)) {
    out.collapsedGroups = [...new Set(src.collapsedGroups.map((g) => String(g)))];
  }
  if (typeof src.updateUrl === 'string') {
    const url = src.updateUrl.trim().slice(0, 500);
    // Empty resets to the default link; only http(s) links are kept.
    // The pre-1.0.1 default (a repository that never existed, HTTP 404)
    // migrates to the real public repository; custom links are kept.
    out.updateUrl = url === '' ? DEFAULT_UPDATE_URL
      : (/^https?:\/\//i.test(url) ? migrateUpdateUrl(url) : out.updateUrl);
  }
  // Also migrate a legacy default carried in via the base settings.
  out.updateUrl = migrateUpdateUrl(out.updateUrl);
  return out;
}

// Account display customization. color: '' = service preset color.
// icon: '' = initials from name, else 1-2 custom letters.
function sanitizeColor(value) {
  const v = String(value || '').trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(v) ? v : '';
}
function sanitizeIcon(value) {
  return String(value || '').trim().slice(0, 2).toUpperCase();
}

// Usage tracker (manual, per account): usagePercent is an integer 0-100
// or null when not tracked; resetAt is an ISO date/time string or ''
// when unset; usageNote is a short free-text status. A second tracker
// (extraUsagePercent/extraUsageNote) covers extra/referral tokens.
// All of these sync
// with the account list (see sync.js) — they are not secrets.
function sanitizeUsagePercent(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.min(100, Math.max(0, Math.round(n)));
}
function sanitizeResetAt(value) {
  if (!value) return '';
  const ms = Date.parse(String(value));
  return Number.isNaN(ms) ? '' : new Date(ms).toISOString();
}
function sanitizeUsageNote(value) {
  return String(value || '').trim().slice(0, 80);
}

function emptyData() {
  return { version: 1, accounts: [], pin: null, tombstones: [], settings: defaultSettings() };
}

class Store {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'accounts.json');
    this.data = emptyData();
    this.load();
  }

  load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.accounts)) {
        this.data = {
          version: 1,
          accounts: parsed.accounts.map((a) => ({
            ...a,
            group: a.group || a.category || '',
            category: a.category || a.group || '',
            color: sanitizeColor(a.color),
            icon: sanitizeIcon(a.icon),
            pinned: Boolean(a.pinned),
            working: Boolean(a.working),
            usagePercent: sanitizeUsagePercent(a.usagePercent),
            resetAt: sanitizeResetAt(a.resetAt),
            usageNote: sanitizeUsageNote(a.usageNote),
            extraUsagePercent: sanitizeUsagePercent(a.extraUsagePercent),
            extraUsageNote: sanitizeUsageNote(a.extraUsageNote),
            lastUsedAt: a.lastUsedAt || '',
            totalUsageMs: Math.max(0, Number(a.totalUsageMs) || 0), // local only, never synced
            updatedAt: a.updatedAt || a.createdAt || new Date(0).toISOString(),
          })),
          pin: parsed.pin || null,
          tombstones: Array.isArray(parsed.tombstones) ? parsed.tombstones : [],
          // Legacy Drive-folder sync state (parsed.sync) is ignored:
          // removed in 1.1.1, Firebase login sync replaces it.
          settings: sanitizeSettings(parsed.settings),
        };
        return;
      }
    } catch (err) {
      if (err.code !== 'ENOENT') {
        // Corrupt file: keep a backup instead of silently losing accounts.
        try { fs.renameSync(this.file, this.file + '.corrupt-' + Date.now()); } catch (_) {}
      }
    }
    this.data = emptyData();
  }

  save() {
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
  }

  listAccounts() {
    return this.data.accounts.map((a) => ({ ...a }));
  }

  getAccount(id) {
    const found = this.data.accounts.find((a) => a.id === id);
    return found ? { ...found } : null;
  }

  addAccount({ name, service, emailLabel, startUrl, group, color, icon, pinned, working, usagePercent, resetAt, usageNote, extraUsagePercent, extraUsageNote }) {
    const now = new Date().toISOString();
    const account = {
      id: crypto.randomUUID(),
      name: String(name || '').trim(),
      service: String(service || 'custom'),
      emailLabel: String(emailLabel || '').trim(),
      startUrl: String(startUrl || '').trim(),
      group: String(group || '').trim(),
      category: String(group || '').trim(),
      color: sanitizeColor(color),
      icon: sanitizeIcon(icon),
      pinned: Boolean(pinned),
      working: Boolean(working),
      usagePercent: sanitizeUsagePercent(usagePercent),
      resetAt: sanitizeResetAt(resetAt),
      usageNote: sanitizeUsageNote(usageNote),
      extraUsagePercent: sanitizeUsagePercent(extraUsagePercent),
      extraUsageNote: sanitizeUsageNote(extraUsageNote),
      lastUsedAt: '',
      totalUsageMs: 0,
      createdAt: now,
      updatedAt: now,
    };
    if (!account.name) throw new Error('Account name is required.');
    if (!/^https?:\/\//i.test(account.startUrl)) throw new Error('Start URL must begin with http:// or https://');
    this.data.accounts.push(account);
    this.save();
    return { ...account };
  }

  updateAccount(id, { name, service, emailLabel, startUrl, group, color, icon, pinned, working, usagePercent, resetAt, usageNote, extraUsagePercent, extraUsageNote }) {
    const account = this.data.accounts.find((a) => a.id === id);
    if (!account) throw new Error('Account not found.');
    const next = {
      name: String(name || '').trim(),
      service: String(service || 'custom'),
      emailLabel: String(emailLabel || '').trim(),
      startUrl: String(startUrl || '').trim(),
      group: String(group || '').trim(),
      category: String(group || '').trim(),
      color: sanitizeColor(color),
      icon: sanitizeIcon(icon),
      pinned: Boolean(pinned),
      working: Boolean(working),
      usagePercent: sanitizeUsagePercent(usagePercent),
      resetAt: sanitizeResetAt(resetAt),
      usageNote: sanitizeUsageNote(usageNote),
      extraUsagePercent: sanitizeUsagePercent(extraUsagePercent),
      extraUsageNote: sanitizeUsageNote(extraUsageNote),
      updatedAt: new Date().toISOString(),
    };
    if (!next.name) throw new Error('Account name is required.');
    if (!/^https?:\/\//i.test(next.startUrl)) throw new Error('Start URL must begin with http:// or https://');
    Object.assign(account, next);
    this.save();
    return { ...account };
  }

  // Pin/favorite toggle. Bumps updatedAt so the change syncs.
  togglePin(id) {
    const account = this.data.accounts.find((a) => a.id === id);
    if (!account) throw new Error('Account not found.');
    account.pinned = !account.pinned;
    account.updatedAt = new Date().toISOString();
    this.save();
    return { ...account };
  }

  // Working-set toggle: accounts in use now. Only working accounts can
  // enter Ready to continue; bumps updatedAt so the change syncs.
  toggleWorking(id) {
    const account = this.data.accounts.find((a) => a.id === id);
    if (!account) throw new Error('Account not found.');
    account.working = !account.working;
    account.updatedAt = new Date().toISOString();
    this.save();
    return { ...account };
  }

  // Set/clear only the reset time (quick clock button + auto-detection
  // from the account page). Bumps updatedAt so the change syncs.
  setResetAt(id, resetAt) {
    const account = this.data.accounts.find((a) => a.id === id);
    if (!account) throw new Error('Account not found.');
    account.resetAt = sanitizeResetAt(resetAt);
    account.updatedAt = new Date().toISOString();
    this.save();
    return { ...account };
  }

  // Record local last-used time for "recently used" sorting. Deliberately
  // does NOT bump updatedAt and is NOT synced, so merely opening an
  // account never overwrites a newer edit from the other device.
  touchAccount(id) {
    const account = this.data.accounts.find((a) => a.id === id);
    if (!account) return;
    account.lastUsedAt = new Date().toISOString();
    this.save();
  }

  // Accumulate time this account was the active view on THIS device.
  // Local only: never synced, never bumps updatedAt.
  addUsageTime(id, ms) {
    const account = this.data.accounts.find((a) => a.id === id);
    const add = Math.round(Number(ms) || 0);
    if (!account || add <= 0) return;
    account.totalUsageMs = Math.max(0, Number(account.totalUsageMs) || 0) + add;
    this.save();
  }

  // ---- appearance / list settings (local to this device, never synced) ----
  getSettings() {
    return sanitizeSettings(this.data.settings);
  }

  updateSettings(partial) {
    this.data.settings = sanitizeSettings(partial, this.getSettings());
    this.save();
    return this.getSettings();
  }

  deleteAccount(id) {
    const before = this.data.accounts.length;
    this.data.accounts = this.data.accounts.filter((a) => a.id !== id);
    if (this.data.accounts.length === before) throw new Error('Account not found.');
    // Tombstone so Firebase sync propagates the deletion instead of
    // the other device resurrecting the account.
    this.data.tombstones = (this.data.tombstones || [])
      .filter((t) => t.id !== id)
      .concat([{ id, deleted: true, updatedAt: new Date().toISOString() }]);
    this.save();
  }

  // ---- synced account list (Firebase, see sync.js) ----
  listTombstones() {
    return (this.data.tombstones || []).map((t) => ({ ...t }));
  }

  applySyncedAccounts(accounts, tombstones) {
    this.data.accounts = accounts.map((a) => ({ ...a }));
    this.data.tombstones = (tombstones || []).map((t) => ({ ...t }));
    this.save();
  }

  // ---- PIN lock (salted scrypt hash only) ----
  hasPin() {
    return Boolean(this.data.pin && this.data.pin.salt && this.data.pin.hash);
  }

  setPin(pin) {
    if (!/^\d{4,12}$/.test(String(pin || ''))) throw new Error('PIN must be 4-12 digits.');
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(String(pin), salt, 64).toString('hex');
    this.data.pin = { salt, hash };
    this.save();
  }

  verifyPin(pin) {
    if (!this.hasPin()) return true;
    const candidate = crypto.scryptSync(String(pin || ''), this.data.pin.salt, 64);
    const expected = Buffer.from(this.data.pin.hash, 'hex');
    return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
  }

  removePin() {
    this.data.pin = null;
    this.save();
  }
}

module.exports = { Store, ACCENT_COLORS, defaultSettings, sanitizeSettings, sanitizeColor, sanitizeIcon, sanitizeUsagePercent, sanitizeResetAt, sanitizeUsageNote };
