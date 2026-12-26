'use strict';
// Account-list backup file: same whitelisted payload as Firebase sync
// (names/groups/colors/tracker/meta). Passwords, cookies and logged-in
// sessions are never in the backup — sign in again on the new device.
const { buildSyncPayload, parseSyncPayload, mergeAccounts, mergeMeta } = require('./sync');

function buildBackup(accounts, tombstones, settings) {
  const payload = buildSyncPayload(accounts, tombstones, {
    categories: settings && settings.categories,
    hiddenServices: settings && settings.hiddenServices,
    hiddenCategories: settings && settings.hiddenCategories,
    accountOrder: settings && settings.accountOrder,
    customPresets: settings && settings.customPresets,
    metaUpdatedAt: settings && settings.metaUpdatedAt,
  });
  return { ...payload, kind: 'multi-account-manager-backup', backupVersion: 1 };
}

function parseBackup(raw) {
  let parsed;
  try { parsed = typeof raw === 'string' ? JSON.parse(raw) : raw; }
  catch (_) { throw new Error('That file is not a valid backup.'); }
  if (!parsed || !Array.isArray(parsed.accounts)) {
    throw new Error('That file is not a Multi Account Manager backup.');
  }
  return parseSyncPayload(parsed);
}

// Merge (never replace): newer updatedAt wins per account, tombstones
// apply, local today/total usage survives via mergeAccounts.
function importBackup(store, raw) {
  const remote = parseBackup(raw);
  const before = store.listAccounts().length;
  const merged = mergeAccounts(store.listAccounts(), store.listTombstones(), remote);
  store.applySyncedAccounts(merged.accounts, merged.tombstones);
  const settings = store.getSettings();
  const meta = mergeMeta({
    categories: settings.categories, hiddenServices: settings.hiddenServices,
    hiddenCategories: settings.hiddenCategories, accountOrder: settings.accountOrder,
    customPresets: settings.customPresets, metaUpdatedAt: settings.metaUpdatedAt,
  }, remote.meta);
  store.updateSettings({ ...meta, metaUpdatedAt: meta.updatedAt });
  return { before, after: merged.accounts.length, imported: remote.accounts.length,
    removedIds: merged.removedIds };
}
module.exports = { buildBackup, parseBackup, importBackup };
