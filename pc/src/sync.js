'use strict';

// Google Drive *folder* sync (no OAuth, no client secrets).
//
// The user picks a folder that Google Drive for Desktop already syncs
// (PC) / the same Drive folder via Android's folder picker, and both apps
// read/write one small JSON file in it:
//
//   multi-account-manager-sync.json
//
// Only the account LIST is synced: id, name, service, url, group,
// category (plus emailLabel, which is just a display label, the display
// customization color/icon/pinned/working, the manual usage tracker
// usagePercent/resetAt/usageNote, the extra/referral-token tracker
// extraUsagePercent/extraUsageNote, and updatedAt for merging).
// Passwords, session cookies, browser storage and the local lastUsedAt
// are NEVER written to the sync file — each device signs in separately
// and keeps its own isolated sessions.
//
// Merge rule: per account id, the copy with the newer `updatedAt` wins.
// Deletions travel as tombstones ({id, deleted:true, updatedAt}) so a
// deleted account does not reappear from the other device; a tombstone
// older than the account itself is ignored (the account was re-created /
// edited after the delete).

const fs = require('fs');
const path = require('path');

const SYNC_FILENAME = 'multi-account-manager-sync.json';

function toMillis(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const parsed = Date.parse(String(value || ''));
  return Number.isNaN(parsed) ? 0 : parsed;
}

function toIso(value) {
  const ms = toMillis(value);
  return new Date(ms || Date.now()).toISOString();
}

// Usage tracker sanitizers (mirror store.js; kept local to avoid a cycle).
function sanitizeUsagePercent(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.min(100, Math.max(0, Math.round(n)));
}
function sanitizeResetAt(value) {
  if (!value) return '';
  const ms = toMillis(value);
  return ms ? new Date(ms).toISOString() : '';
}

// Whitelist the synced fields. Anything else on the account object
// (createdAt, or hypothetically a password/cookie if one ever existed)
// is deliberately left out of the sync file.
function toSyncAccount(account) {
  const group = String(account.group || account.category || '').trim();
  return {
    id: String(account.id),
    name: String(account.name || '').trim(),
    service: String(account.service || 'custom'),
    url: String(account.url || account.startUrl || '').trim(),
    emailLabel: String(account.emailLabel || '').trim(),
    group,
    category: group,
    color: /^#[0-9a-fA-F]{6}$/.test(String(account.color || '')) ? String(account.color).toLowerCase() : '',
    icon: String(account.icon || '').trim().slice(0, 2).toUpperCase(),
    pinned: Boolean(account.pinned),
    working: Boolean(account.working),
    usagePercent: sanitizeUsagePercent(account.usagePercent),
    resetAt: sanitizeResetAt(account.resetAt),
    usageNote: String(account.usageNote || '').trim().slice(0, 80),
    extraUsagePercent: sanitizeUsagePercent(account.extraUsagePercent),
    extraUsageNote: String(account.extraUsageNote || '').trim().slice(0, 80),
    updatedAt: toIso(account.updatedAt || account.createdAt),
  };
}

// Convert a synced account back to the app's internal shape. If the sync
// file has no emailLabel (older/other writer), keep the local one.
function fromSyncAccount(synced, local) {
  const group = String(synced.group || synced.category || '').trim();
  return {
    id: String(synced.id),
    name: String(synced.name || '').trim(),
    service: String(synced.service || 'custom'),
    emailLabel: synced.emailLabel != null
      ? String(synced.emailLabel).trim()
      : String((local && local.emailLabel) || ''),
    startUrl: String(synced.url || synced.startUrl || '').trim(),
    group,
    category: group,
    // Display customization syncs; if an older sync file lacks a field,
    // keep the local value instead of wiping it.
    color: synced.color != null
      ? (/^#[0-9a-fA-F]{6}$/.test(String(synced.color)) ? String(synced.color).toLowerCase() : '')
      : String((local && local.color) || ''),
    icon: synced.icon != null
      ? String(synced.icon).trim().slice(0, 2).toUpperCase()
      : String((local && local.icon) || ''),
    pinned: synced.pinned != null ? Boolean(synced.pinned) : Boolean(local && local.pinned),
    working: synced.working != null ? Boolean(synced.working) : Boolean(local && local.working),
    // Usage tracker syncs; absent in an older sync file = keep local,
    // present as null/'' = cleared on the other device.
    usagePercent: 'usagePercent' in synced
      ? sanitizeUsagePercent(synced.usagePercent)
      : sanitizeUsagePercent(local && local.usagePercent),
    resetAt: 'resetAt' in synced
      ? sanitizeResetAt(synced.resetAt)
      : sanitizeResetAt(local && local.resetAt),
    usageNote: synced.usageNote != null
      ? String(synced.usageNote).trim().slice(0, 80)
      : String((local && local.usageNote) || ''),
    extraUsagePercent: 'extraUsagePercent' in synced
      ? sanitizeUsagePercent(synced.extraUsagePercent)
      : sanitizeUsagePercent(local && local.extraUsagePercent),
    extraUsageNote: synced.extraUsageNote != null
      ? String(synced.extraUsageNote).trim().slice(0, 80)
      : String((local && local.extraUsageNote) || ''),
    lastUsedAt: (local && local.lastUsedAt) || '',
    createdAt: (local && local.createdAt) || toIso(synced.updatedAt),
    updatedAt: toIso(synced.updatedAt),
  };
}

function buildSyncPayload(accounts, tombstones) {
  return {
    version: 1,
    app: 'multi-account-manager',
    updatedAt: new Date().toISOString(),
    accounts: (accounts || []).map(toSyncAccount),
    tombstones: (tombstones || []).map((t) => ({
      id: String(t.id),
      deleted: true,
      updatedAt: toIso(t.updatedAt),
    })),
  };
}

function parseSyncPayload(raw) {
  if (!raw) return { accounts: [], tombstones: [] };
  const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const accounts = Array.isArray(parsed)
    ? parsed
    : (Array.isArray(parsed.accounts) ? parsed.accounts : []);
  const tombstones = Array.isArray(parsed.tombstones) ? parsed.tombstones : [];
  // Tolerate tombstones embedded in the accounts array too.
  return {
    accounts: accounts.filter((a) => a && a.id && !a.deleted),
    tombstones: tombstones
      .concat(accounts.filter((a) => a && a.id && a.deleted))
      .map((t) => ({ id: String(t.id), deleted: true, updatedAt: toIso(t.updatedAt) })),
  };
}

// Pure merge. Inputs: local internal accounts + tombstones, and a parsed
// remote payload. Returns internal accounts + tombstones to store, and
// ids that disappeared locally (so the UI can close their views).
function mergeAccounts(localAccounts, localTombstones, remote) {
  const byId = new Map();
  for (const account of localAccounts || []) {
    byId.set(account.id, { account: { ...account }, ms: toMillis(account.updatedAt || account.createdAt) });
  }
  for (const synced of (remote && remote.accounts) || []) {
    if (!synced || !synced.id) continue;
    const ms = toMillis(synced.updatedAt);
    const existing = byId.get(synced.id);
    if (!existing || ms > existing.ms) {
      byId.set(synced.id, {
        account: fromSyncAccount(synced, existing && existing.account),
        ms,
      });
    }
  }

  const tombById = new Map();
  for (const t of [].concat(localTombstones || [], (remote && remote.tombstones) || [])) {
    if (!t || !t.id) continue;
    const ms = toMillis(t.updatedAt);
    const existing = tombById.get(t.id);
    if (!existing || ms > existing.ms) {
      tombById.set(t.id, { id: String(t.id), deleted: true, updatedAt: toIso(t.updatedAt), ms });
    }
  }

  const removedIds = [];
  for (const [id, tomb] of tombById) {
    const entry = byId.get(id);
    if (entry && tomb.ms >= entry.ms) {
      byId.delete(id);
      removedIds.push(id);
    } else if (entry) {
      tombById.delete(id); // account is newer than the delete: it lives
    }
  }

  const accounts = [...byId.values()]
    .map((e) => e.account)
    .filter((a) => a.name && /^https?:\/\//i.test(a.startUrl))
    .sort((x, y) => Number(Boolean(y.pinned)) - Number(Boolean(x.pinned))
      || String(x.group || '').localeCompare(String(y.group || ''))
      || x.name.localeCompare(y.name));
  const tombstones = [...tombById.values()]
    .map(({ id, deleted, updatedAt }) => ({ id, deleted, updatedAt }));

  return { accounts, tombstones, removedIds };
}

function syncFilePath(folder) {
  return path.join(folder, SYNC_FILENAME);
}

function readSyncFile(folder) {
  try {
    return parseSyncPayload(fs.readFileSync(syncFilePath(folder), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return { accounts: [], tombstones: [] };
    throw new Error('Could not read ' + SYNC_FILENAME + ' in the sync folder: ' + err.message);
  }
}

function writeSyncFile(folder, payload) {
  fs.mkdirSync(folder, { recursive: true });
  const file = syncFilePath(folder);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

// Read remote -> merge with local store -> save locally -> write merged
// result back, so both sides converge on the same list.
function syncWithFolder(store, folder) {
  if (!folder) throw new Error('No sync folder chosen.');
  const remote = readSyncFile(folder);
  const merged = mergeAccounts(store.listAccounts(), store.listTombstones(), remote);
  store.applySyncedAccounts(merged.accounts, merged.tombstones);
  writeSyncFile(folder, buildSyncPayload(merged.accounts, merged.tombstones));
  return {
    accountCount: merged.accounts.length,
    removedIds: merged.removedIds,
    syncedAt: new Date().toISOString(),
  };
}

module.exports = {
  SYNC_FILENAME,
  toSyncAccount,
  fromSyncAccount,
  buildSyncPayload,
  parseSyncPayload,
  mergeAccounts,
  readSyncFile,
  writeSyncFile,
  syncWithFolder,
};
