'use strict';

// Account metadata + optional PIN lock, persisted as JSON in the app's
// userData directory. Passwords are NEVER stored here (or anywhere in the
// app): logins live only in each account's isolated browser session.
// The PIN is stored only as a salted scrypt hash.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function emptyData() {
  return { version: 1, accounts: [], pin: null };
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
        this.data = { version: 1, accounts: parsed.accounts, pin: parsed.pin || null };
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

  addAccount({ name, service, emailLabel, startUrl, group }) {
    const account = {
      id: crypto.randomUUID(),
      name: String(name || '').trim(),
      service: String(service || 'custom'),
      emailLabel: String(emailLabel || '').trim(),
      startUrl: String(startUrl || '').trim(),
      group: String(group || '').trim(),
      createdAt: new Date().toISOString(),
    };
    if (!account.name) throw new Error('Account name is required.');
    if (!/^https?:\/\//i.test(account.startUrl)) throw new Error('Start URL must begin with http:// or https://');
    this.data.accounts.push(account);
    this.save();
    return { ...account };
  }

  updateAccount(id, { name, service, emailLabel, startUrl, group }) {
    const account = this.data.accounts.find((a) => a.id === id);
    if (!account) throw new Error('Account not found.');
    const next = {
      name: String(name || '').trim(),
      service: String(service || 'custom'),
      emailLabel: String(emailLabel || '').trim(),
      startUrl: String(startUrl || '').trim(),
      group: String(group || '').trim(),
    };
    if (!next.name) throw new Error('Account name is required.');
    if (!/^https?:\/\//i.test(next.startUrl)) throw new Error('Start URL must begin with http:// or https://');
    Object.assign(account, next);
    this.save();
    return { ...account };
  }

  deleteAccount(id) {
    const before = this.data.accounts.length;
    this.data.accounts = this.data.accounts.filter((a) => a.id !== id);
    if (this.data.accounts.length === before) throw new Error('Account not found.');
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

module.exports = { Store };
