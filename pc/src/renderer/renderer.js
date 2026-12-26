'use strict';

const $ = (id) => document.getElementById(id);

let state = { locked: true, hasPin: false, accounts: [], presets: [], activeAccountId: null, active: null, sync: { folder: '', lastSyncAt: '', lastSyncError: '' } };
let editingId = null;

function presetById(id) {
  return state.presets.find((p) => p.id === id) || { name: id, color: '#64748b', url: '' };
}

function initials(name) {
  return name.trim().split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w[0]))
    .slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
}

function render() {
  $('lockScreen').classList.toggle('hidden', !state.locked);
  $('lockBtn').classList.toggle('hidden', !state.hasPin);

  // Service filter options (keep current selection).
  const filter = $('serviceFilter');
  const currentFilter = filter.value || 'all';
  filter.innerHTML = '';
  const allOpt = document.createElement('option');
  allOpt.value = 'all';
  allOpt.textContent = 'All services';
  filter.appendChild(allOpt);
  for (const preset of state.presets) {
    if (preset.id === 'custom') continue;
    const opt = document.createElement('option');
    opt.value = preset.id;
    opt.textContent = preset.name;
    filter.appendChild(opt);
  }
  filter.value = [...filter.options].some((o) => o.value === currentFilter) ? currentFilter : 'all';

  // Account list with search + filter.
  const query = $('search').value.trim().toLowerCase();
  const list = $('accountList');
  list.innerHTML = '';
  const visible = state.accounts.filter((a) => {
    if (filter.value !== 'all' && a.service !== filter.value) return false;
    if (!query) return true;
    return [a.name, a.emailLabel, a.group || '', presetById(a.service).name]
      .join(' ').toLowerCase().includes(query);
  });

  if (visible.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'list-empty';
    empty.textContent = state.accounts.length === 0
      ? 'No accounts yet. Add your first account below.'
      : 'No accounts match your search.';
    list.appendChild(empty);
  }

  const grouped = [...visible].sort((x, y) =>
    (x.group || '').localeCompare(y.group || '') || x.name.localeCompare(y.name));
  let lastGroup = null;
  for (const account of grouped) {
    const groupName = (account.group || '').trim();
    if (groupName && groupName !== lastGroup) {
      const header = document.createElement('div');
      header.className = 'group-header';
      header.textContent = groupName;
      list.appendChild(header);
    }
    lastGroup = groupName;
    const preset = presetById(account.service);
    const item = document.createElement('div');
    item.className = 'account-item' + (account.id === state.activeAccountId ? ' active' : '');
    item.title = 'Open ' + account.name;

    const dot = document.createElement('div');
    dot.className = 'account-dot';
    dot.style.background = preset.color;
    dot.textContent = initials(account.name);

    const meta = document.createElement('div');
    meta.className = 'account-meta';
    const nameEl = document.createElement('div');
    nameEl.className = 'account-name';
    nameEl.textContent = account.name;
    const subEl = document.createElement('div');
    subEl.className = 'account-sub';
    subEl.textContent = account.emailLabel ? preset.name + ' - ' + account.emailLabel : preset.name;
    meta.append(nameEl, subEl);

    const actions = document.createElement('div');
    actions.className = 'account-actions';
    const mkBtn = (label, title, handler) => {
      const btn = document.createElement('button');
      btn.textContent = label;
      btn.title = title;
      btn.addEventListener('click', (e) => { e.stopPropagation(); handler(); });
      return btn;
    };
    actions.append(
      mkBtn('✎', 'Edit account', () => openAccountDialog(account)),
      mkBtn('⎋', 'Clear session / log out this account only', async () => {
        if (confirm('Log out "' + account.name + '" and clear only this account\'s session data? Other accounts stay logged in.')) {
          await window.api.clearSession(account.id);
        }
      }),
      mkBtn('🗑', 'Delete account', async () => {
        if (confirm('Delete "' + account.name + '" and its saved session? This cannot be undone.')) {
          await window.api.deleteAccount(account.id);
        }
      })
    );

    item.append(dot, meta, actions);
    item.addEventListener('click', () => window.api.activateAccount(account.id));
    list.appendChild(item);
  }

  // Drive-folder sync status.
  const sync = state.sync || { folder: '', lastSyncAt: '', lastSyncError: '' };
  const syncStatus = $('syncStatus');
  syncStatus.classList.toggle('error', Boolean(sync.lastSyncError));
  syncStatus.textContent = sync.lastSyncError
    ? 'Sync error: ' + sync.lastSyncError
    : sync.folder
      ? sync.folder + (sync.lastSyncAt ? ' · last synced ' + new Date(sync.lastSyncAt).toLocaleString() : '')
      : 'No sync folder chosen. Account list only — passwords/sessions never sync.';
  $('syncFolderBtn').textContent = sync.folder ? 'Change folder' : 'Choose Drive folder';
  $('syncNowBtn').classList.toggle('hidden', !sync.folder);
  $('syncClearBtn').classList.toggle('hidden', !sync.folder);

  // Toolbar.
  const active = state.active;
  $('backBtn').disabled = !active || !active.canGoBack;
  $('forwardBtn').disabled = !active || !active.canGoForward;
  $('reloadBtn').disabled = !active;
  $('homeBtn').disabled = !active;
  $('externalBtn').disabled = !active;
  $('urlBox').textContent = active
    ? (active.loading ? 'Loading... ' : '') + (active.url || '')
    : 'Select an account';
  $('urlBox').title = active ? (active.title || active.url || '') : '';
  $('emptyState').classList.toggle('hidden', Boolean(active));
}

// ---- account dialog ----
function fillServiceOptions(selectedId) {
  const select = $('fService');
  select.innerHTML = '';
  for (const preset of state.presets) {
    const opt = document.createElement('option');
    opt.value = preset.id;
    opt.textContent = preset.name;
    select.appendChild(opt);
  }
  select.value = selectedId || 'Muse';
}

function openAccountDialog(account) {
  editingId = account ? account.id : null;
  $('dialogTitle').textContent = account ? 'Edit account' : 'Add account';
  $('dialogError').textContent = '';
  fillServiceOptions(account ? account.service : 'Muse');
  $('fName').value = account ? account.name : '';
  $('fEmail').value = account ? account.emailLabel : '';
  $('fGroup').value = account ? (account.group || '') : '';
  const groupOptions = $('groupOptions');
  groupOptions.innerHTML = '';
  for (const g of [...new Set(state.accounts.map((a) => (a.group || '').trim()).filter(Boolean))]) {
    const opt = document.createElement('option');
    opt.value = g;
    groupOptions.appendChild(opt);
  }
  $('fUrl').value = account ? account.startUrl : presetById($('fService').value).url;
  $('accountDialog').classList.remove('hidden');
  window.api.setDialogOpen(true);
  $('fName').focus();
}

function closeAccountDialog() {
  $('accountDialog').classList.add('hidden');
  window.api.setDialogOpen(false);
  editingId = null;
}

$('fService').addEventListener('change', () => {
  const preset = presetById($('fService').value);
  if (preset.url) $('fUrl').value = preset.url;
  if (!$('fName').value.trim() && preset.id !== 'custom') $('fName').value = preset.name + ' - ';
});

$('dialogCancel').addEventListener('click', closeAccountDialog);
$('dialogSave').addEventListener('click', async () => {
  const input = {
    name: $('fName').value,
    service: $('fService').value,
    emailLabel: $('fEmail').value,
    startUrl: $('fUrl').value,
    group: $('fGroup').value,
  };
  try {
    if (editingId) {
      await window.api.updateAccount(editingId, input);
    } else {
      const account = await window.api.addAccount(input);
      closeAccountDialog();
      await window.api.activateAccount(account.id);
      return;
    }
    closeAccountDialog();
  } catch (err) {
    $('dialogError').textContent = String(err.message || err).replace(/^Error invoking remote method '[^']+': Error: /, '');
  }
});

// ---- PIN dialog ----
function openPinDialog() {
  $('pinError').textContent = '';
  $('fCurrentPin').value = '';
  $('fNewPin').value = '';
  $('currentPinRow').classList.toggle('hidden', !state.hasPin);
  $('pinRemove').classList.toggle('hidden', !state.hasPin);
  $('pinDialog').classList.remove('hidden');
  window.api.setDialogOpen(true);
}
function closePinDialog() {
  $('pinDialog').classList.add('hidden');
  window.api.setDialogOpen(false);
}
$('pinBtn').addEventListener('click', openPinDialog);
$('pinCancel').addEventListener('click', closePinDialog);
$('pinSave').addEventListener('click', async () => {
  try {
    await window.api.setPin($('fCurrentPin').value, $('fNewPin').value);
    closePinDialog();
  } catch (err) {
    $('pinError').textContent = String(err.message || err).replace(/^Error invoking remote method '[^']+': Error: /, '');
  }
});
$('pinRemove').addEventListener('click', async () => {
  try {
    await window.api.removePin($('fCurrentPin').value);
    closePinDialog();
  } catch (err) {
    $('pinError').textContent = String(err.message || err).replace(/^Error invoking remote method '[^']+': Error: /, '');
  }
});

// ---- lock screen ----
async function tryUnlock() {
  const result = await window.api.unlock($('lockPin').value);
  if (result.ok) {
    $('lockPin').value = '';
    $('lockError').textContent = '';
  } else {
    $('lockError').textContent = result.error || 'Wrong PIN.';
  }
}
$('unlockBtn').addEventListener('click', tryUnlock);
$('lockPin').addEventListener('keydown', (e) => { if (e.key === 'Enter') tryUnlock(); });
$('lockBtn').addEventListener('click', () => window.api.lock());

// ---- toolbar + sidebar ----
$('addBtn').addEventListener('click', () => openAccountDialog(null));
$('syncFolderBtn').addEventListener('click', async () => {
  await window.api.setDialogOpen(true); // hide native account view behind picker
  try { await window.api.chooseSyncFolder(); }
  finally { await window.api.setDialogOpen(false); }
});
$('syncNowBtn').addEventListener('click', async () => {
  $('syncStatus').textContent = 'Syncing...';
  try { await window.api.syncNow(); } catch (_) { /* error shown via state */ }
});
$('syncClearBtn').addEventListener('click', () => window.api.clearSyncFolder());
$('search').addEventListener('input', render);
$('serviceFilter').addEventListener('change', render);
$('backBtn').addEventListener('click', () => window.api.back());
$('forwardBtn').addEventListener('click', () => window.api.forward());
$('reloadBtn').addEventListener('click', () => window.api.reload());
$('homeBtn').addEventListener('click', () => window.api.home());
$('externalBtn').addEventListener('click', () => window.api.openExternal());

window.api.onState((next) => {
  state = next;
  render();
});
window.api.getState();
