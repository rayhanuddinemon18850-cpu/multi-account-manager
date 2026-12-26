'use strict';

const $ = (id) => document.getElementById(id);

const ACCENT_COLORS = ['#7c5cff', '#2563eb', '#0ea5a4', '#16a34a', '#d97706', '#dc2626', '#db2777', '#64748b'];
const DEFAULT_SETTINGS = {
  theme: 'system', accent: ACCENT_COLORS[0], sort: 'pinned',
  density: 'comfortable', fontSize: 14, sidebarWidth: 300,
  showEmail: true, collapsedGroups: [], categories: [], hiddenServices: [],
  hiddenCategories: [], customPresets: [], metaUpdatedAt: '',
  accountOrder: [], updateUrl: '',
};

let state = {
  locked: true, hasPin: false, accounts: [], presets: [],
  activeAccountId: null, active: null,
  firebase: { configured: false, loggedIn: false, email: '', lastSyncAt: '', lastError: '', syncing: false },
  settings: { ...DEFAULT_SETTINGS },
};
let editingId = null;
let dialogColor = ''; // '' = service preset color
let dialogAvatar = ''; // '' | emoji | data:image
const AVATAR_EMOJIS = ['🤖','🦊','🐼','🦁','🐯','🚀','🎬','🎮','📚','💼','🌍','⭐','🔥','💎','🎯','🧠'];

function settings() {
  return { ...DEFAULT_SETTINGS, ...(state.settings || {}) };
}

function allPresets() {
  return [...state.presets, ...(settings().customPresets || [])];
}
function visiblePresets() {
  const hidden = new Set(settings().hiddenServices || []);
  return allPresets().filter((p) => !hidden.has(p.id));
}
function presetById(id) {
  return allPresets().find((p) => p.id === id) || { name: id, color: '#64748b', url: '' };
}
function allCategories() {
  const names = new Set(settings().categories || []);
  for (const a of state.accounts) if ((a.group || '').trim()) names.add(a.group.trim());
  return [...names].sort((a, b) => a.localeCompare(b));
}
async function saveMeta(partial) {
  await window.api.updateSettings({ ...partial, metaUpdatedAt: new Date().toISOString() });
}

function initials(name) {
  return name.trim().split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w[0]))
    .slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
}

// ---- appearance: theme / accent / density / font size / sidebar width ----
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');

function applyAppearance() {
  const s = settings();
  const dark = s.theme === 'dark' || (s.theme === 'system' && systemDark.matches);
  document.body.classList.toggle('light', !dark);
  document.body.classList.toggle('compact', s.density === 'compact');
  const root = document.documentElement.style;
  root.setProperty('--accent', s.accent);
  root.setProperty('--accent-2', s.accent);
  root.setProperty('--font-size', s.fontSize + 'px');
  root.setProperty('--sidebar-width', s.sidebarWidth + 'px');
}
systemDark.addEventListener('change', applyAppearance);

// ---- usage tracker helpers ----
function usageClass(percent) {
  if (percent >= 90) return 'high';
  if (percent >= 70) return 'warn';
  return 'ok';
}

function formatUsageTime(ms) {
  const totalMin = Math.floor((Number(ms) || 0) / 60000);
  if (totalMin < 1) return '';
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return 'Used ' + (h ? h + 'h ' : '') + m + 'm';
}
function todayUsageMs(a){const d=new Date();const k=d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');return a.usageDay===k?Math.max(0,Number(a.todayUsageMs)||0):0;}


const USAGE_SEGMENTS = 20;

// ---- sorting / grouping ----
function compareAccounts(a, b) {
  const sort = settings().sort;
  if (sort === 'manual') {
    const order = settings().accountOrder || [];
    const ai = order.indexOf(a.id); const bi = order.indexOf(b.id);
    if (ai !== -1 || bi !== -1) {
      return (ai === -1 ? 1e9 : ai) - (bi === -1 ? 1e9 : bi);
    }
    return a.name.localeCompare(b.name);
  }
  if (sort === 'usage') {
    const aHas = a.usagePercent != null;
    const bHas = b.usagePercent != null;
    if (aHas && bHas && a.usagePercent !== b.usagePercent) return a.usagePercent - b.usagePercent;
    if (aHas !== bHas) return aHas ? -1 : 1; // untracked goes last
    return a.name.localeCompare(b.name);
  }
  if (sort === 'recent') {
    const byRecent = String(b.lastUsedAt || '').localeCompare(String(a.lastUsedAt || ''));
    if (byRecent) return byRecent;
    return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
      || a.name.localeCompare(b.name);
  }
  // 'pinned' and 'name' both order by name inside a section; pinned
  // accounts are pulled into their own top section either way.
  return a.name.localeCompare(b.name);
}

function renderAccountItem(account) {
  const s = settings();
  const preset = presetById(account.service);
  const item = document.createElement('div');
  item.className = 'account-item' + (account.id === state.activeAccountId ? ' active' : '');
  item.title = 'Open ' + account.name;

  const dot = document.createElement('div');
  dot.className = 'account-dot avatar-clickable';
  dot.style.background = account.color || preset.color;
  dot.title = 'Change avatar / icon';
  if (account.avatar && account.avatar.startsWith('data:image/')) {
    const img = document.createElement('img');
    img.src = account.avatar; img.alt = ''; img.className = 'avatar-img';
    dot.appendChild(img);
  } else {
    dot.textContent = account.avatar || account.icon || initials(account.name);
  }
  dot.addEventListener('click', (e) => { e.stopPropagation(); openAccountDialog(account); });

  const meta = document.createElement('div');
  meta.className = 'account-meta';

  // Name row: name left, Ready badge + percent right (mockup style).
  const nameRow = document.createElement('div');
  nameRow.className = 'account-name-row';
  const nameEl = document.createElement('div');
  nameEl.className = 'account-name';
  nameEl.textContent = account.name;
  nameRow.appendChild(nameEl);
  const dualUsage = account.usagePercent != null && account.extraUsagePercent != null;
  if (account.usagePercent != null && !dualUsage) {
    const pctEl = document.createElement('span');
    pctEl.className = 'usage-percent ' + usageClass(account.usagePercent);
    pctEl.textContent = account.usagePercent + '%';
    nameRow.appendChild(pctEl);
  }
  meta.appendChild(nameRow);

  const subEl = document.createElement('div');
  subEl.className = 'account-sub';
  if (dualUsage) {
    // Compact dual tracker (mockup): one line, then two thin bars.
    subEl.classList.add('dual-usage-line');
    subEl.textContent = 'Free ' + account.usagePercent + '%'
      + '  |  Referral ' + account.extraUsagePercent + '%';
    subEl.title = [preset.name,
      s.showEmail ? account.emailLabel : '',
      account.usageNote, account.extraUsageNote].filter(Boolean).join(' · ');
  } else {
    // Sub line: service/email and note.
    const subParts = [s.showEmail && account.emailLabel
      ? preset.name + ' - ' + account.emailLabel
      : preset.name];
    const today = formatUsageTime(todayUsageMs(account));
    if (today) subParts.push('Today ' + today.replace(/^Used /, ''));
    if (account.usageNote) subParts.push(account.usageNote);
    subEl.textContent = subParts.join(' · ');
    subEl.title = subEl.textContent;
  }
  meta.appendChild(subEl);

  // Segmented usage bars: 20 ticks, filled ticks = percent (5% each).
  const buildBar = (percent, title, extra) => {
    const cls = usageClass(percent);
    const bar = document.createElement('div');
    bar.className = 'usage-segments' + (extra ? ' extra-segments' : '');
    bar.title = title;
    const filled = Math.round(USAGE_SEGMENTS * percent / 100);
    for (let i = 0; i < USAGE_SEGMENTS; i++) {
      const tick = document.createElement('span');
      tick.className = 'usage-tick' + (i < filled ? ' filled ' + cls : '');
      bar.appendChild(tick);
    }
    return bar;
  };
  const buildThinBar = (percent, title, referral) => {
    const bar = document.createElement('div');
    bar.className = 'thin-usage-bar';
    bar.title = title;
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    bar.setAttribute('aria-valuenow', String(percent));
    bar.setAttribute('aria-label', title);
    const fill = document.createElement('span');
    fill.className = 'thin-usage-fill ' + (referral ? 'referral' : usageClass(percent));
    fill.style.width = percent + '%';
    bar.appendChild(fill);
    return bar;
  };
  if (dualUsage) {
    const bars = document.createElement('div');
    bars.className = 'dual-usage-bars';
    bars.append(
      buildThinBar(account.usagePercent,
        'Free: ' + account.usagePercent + '% used'
        + (account.usageNote ? ' · ' + account.usageNote : ''), false),
      buildThinBar(account.extraUsagePercent,
        'Referral: ' + account.extraUsagePercent + '% used'
        + (account.extraUsageNote ? ' · ' + account.extraUsageNote : ''), true)
    );
    meta.appendChild(bars);
  } else if (account.usagePercent != null) {
    meta.appendChild(buildBar(account.usagePercent,
      account.usagePercent + '% used'
      + (account.usageNote ? ' · ' + account.usageNote : ''), false));
  }
  // Second tracker alone: extra / referral tokens, small bar labeled Extra.
  if (!dualUsage && (account.extraUsagePercent != null || account.extraUsageNote)) {
    const extraRow = document.createElement('div');
    extraRow.className = 'extra-usage-row';
    const extraLabel = document.createElement('span');
    extraLabel.className = 'extra-usage-label';
    extraLabel.textContent = 'Extra'
      + (account.extraUsagePercent != null ? ' ' + account.extraUsagePercent + '%' : '')
      + (account.extraUsageNote ? ' · ' + account.extraUsageNote : '');
    extraLabel.title = extraLabel.textContent;
    extraRow.appendChild(extraLabel);
    if (account.extraUsagePercent != null) {
      extraRow.appendChild(buildBar(account.extraUsagePercent,
        'Extra/referral tokens: ' + account.extraUsagePercent + '% used'
        + (account.extraUsageNote ? ' · ' + account.extraUsageNote : ''), true));
    }
    meta.appendChild(extraRow);
  }

  const actions = document.createElement('div');
  actions.className = 'account-actions';
  const mkBtn = (label, title, handler, cls) => {
    const btn = document.createElement('button');
    btn.textContent = label;
    btn.title = title;
    if (cls) btn.className = cls;
    btn.addEventListener('click', (e) => { e.stopPropagation(); handler(); });
    return btn;
  };
  actions.append(
    mkBtn(account.pinned ? '★' : '☆',
      account.pinned ? 'Unpin account' : 'Pin account to top',
      () => window.api.togglePin(account.id),
      account.pinned ? 'pinned' : ''),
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

  item.append(dot, meta);
  if (account.pinned) {
    const star = document.createElement('span');
    star.className = 'pin-star';
    star.textContent = '★';
    item.append(star);
  }
  item.append(actions);
  item.draggable = true;
  item.dataset.accountId = account.id;
  item.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData('text/plain', account.id);
    e.dataTransfer.effectAllowed = 'move';
  });
  item.addEventListener('dragover', (e) => { e.preventDefault(); item.classList.add('drag-over'); });
  item.addEventListener('dragleave', () => item.classList.remove('drag-over'));
  item.addEventListener('drop', async (e) => {
    e.preventDefault(); item.classList.remove('drag-over');
    const draggedId = e.dataTransfer.getData('text/plain');
    if (!draggedId || draggedId === account.id) return;
    const ids = state.accounts.map((a) => a.id);
    const order = [...(settings().accountOrder || []).filter((id) => ids.includes(id)),
      ...ids.filter((id) => !(settings().accountOrder || []).includes(id))];
    order.splice(order.indexOf(draggedId), 1);
    order.splice(order.indexOf(account.id), 0, draggedId);
    await window.api.updateSettings({ sort: 'manual' });
    await saveMeta({ accountOrder: order });
  });
  item.addEventListener('click', () => window.api.activateAccount(account.id));
  return item;
}

function render() {
  applyAppearance();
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
  for (const preset of visiblePresets()) {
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
    return [a.name, a.emailLabel, a.group || '', a.usageNote || '', a.extraUsageNote || '', a.extraUsagePercent != null ? 'extra referral' : '', presetById(a.service).name]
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

  // Sections: pinned first, then one collapsible section per group
  // (ungrouped last). Searching shows all expanded.
  const s = settings();
  const collapsed = new Set(s.collapsedGroups || []);
  const sections = [];
  const pinned = visible.filter((a) => a.pinned).sort(compareAccounts);
  if (pinned.length) sections.push({ key: '__pinned', title: '★ Pinned', accounts: pinned });
  const byGroup = new Map();
  for (const account of visible) {
    if (account.pinned) continue;
    const group = (account.group || '').trim();
    if (!byGroup.has(group)) byGroup.set(group, []);
    byGroup.get(group).push(account);
  }
  if (!query) {
    const hiddenCats = new Set(s.hiddenCategories || []);
    for (const cat of allCategories()) {
      if (!byGroup.has(cat) && !hiddenCats.has(cat)) byGroup.set(cat, []);
    }
    for (const cat of hiddenCats) byGroup.delete(cat);
  }
  const groupNames = [...byGroup.keys()].sort((x, y) =>
    (x === '' ? 1 : 0) - (y === '' ? 1 : 0) || x.localeCompare(y));
  for (const group of groupNames) {
    sections.push({
      key: group,
      title: group || 'Ungrouped',
      accounts: byGroup.get(group).sort(compareAccounts),
    });
  }

  for (const section of sections) {
    const isCollapsed = !query && collapsed.has(section.key);
    const header = document.createElement('button');
    header.className = 'group-header';
    header.title = isCollapsed ? 'Expand group' : 'Collapse group';
    const arrow = document.createElement('span');
    arrow.textContent = isCollapsed ? '▸' : '▾';
    const title = document.createElement('span');
    title.textContent = section.title;
    const count = document.createElement('span');
    count.className = 'group-count';
    count.textContent = '(' + section.accounts.length + ')';
    header.append(arrow, title, count);
    if (section.key && !section.key.startsWith('__')) {
      const mk = (label, titleText, fn) => {
        const b = document.createElement('span');
        b.className = 'group-action'; b.textContent = label; b.title = titleText;
        b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
        header.appendChild(b);
      };
      mk('✎', 'Rename category', async () => {
        const name = await promptText('Rename category', 'New name', section.key);
        if (name && name !== section.key) await window.api.renameCategory(section.key, name);
      });
      mk('👁', 'Hide category', async () => {
        await saveMeta({ hiddenCategories: [...new Set([...(settings().hiddenCategories || []), section.key])] });
      });
      mk('🗑', 'Delete category (accounts stay, ungrouped)', async () => {
        if (await promptText('Delete category?', 'Type DELETE to confirm — accounts stay', '') === 'DELETE') {
          await window.api.deleteCategory(section.key);
        }
      });
    }
    header.addEventListener('click', () => {
      const next = new Set(settings().collapsedGroups || []);
      if (next.has(section.key)) next.delete(section.key); else next.add(section.key);
      window.api.updateSettings({ collapsedGroups: [...next] });
    });
    list.appendChild(header);
    if (!isCollapsed) {
      for (const account of section.accounts) {
        list.appendChild(renderAccountItem(account, section.kind || ''));
      }
    }
  }

  // Firebase account-sync status.
  const fb = state.firebase || { configured: false, loggedIn: false, email: '', lastSyncAt: '', lastError: '', syncing: false };
  const fbStatus = $('firebaseStatus');
  fbStatus.classList.toggle('error', Boolean(fb.lastError));
  fbStatus.textContent = !fb.configured
    ? 'Local only'
    : fb.lastError
      ? 'Sync error'
      : fb.loggedIn
        ? fb.email + (fb.emailVerified ? ' ✓' : ' · not verified')
          + (fb.syncing ? ' · syncing...'
          : fb.lastSyncAt ? ' · ' + new Date(fb.lastSyncAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
          : '')
        : 'Not synced';
  fbStatus.title = !fb.configured
    ? 'Firebase sync is not set up yet. The app works local-only.'
    : fb.lastError
      ? 'Sync error: ' + fb.lastError
      : fb.loggedIn
        ? fb.email + (fb.emailVerified ? ' · Verified ✓' : ' · Email not verified')
          + (fb.lastSyncAt ? ' · last synced ' + new Date(fb.lastSyncAt).toLocaleString() : '')
        : 'Log in to sync your account list to your other devices. Passwords/sessions never sync.';
  $('firebaseLoginBtn').classList.toggle('hidden', !fb.configured || fb.loggedIn);
  $('firebaseSyncBtn').classList.toggle('hidden', !fb.loggedIn);
  $('firebaseLogoutBtn').classList.toggle('hidden', !fb.loggedIn);
  $('firebaseVerifyBtn').classList.toggle('hidden', !fb.loggedIn || fb.emailVerified);
  $('spamHint').classList.toggle('hidden', !fb.loggedIn || fb.emailVerified);
  $('firebaseCheckVerifyBtn').classList.toggle('hidden', !fb.loggedIn || fb.emailVerified);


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

// ---- color swatches (shared by settings accent + account icon color) ----
function renderSwatches(rowId, colors, selected, includeDefault, onPick) {
  const row = $(rowId);
  row.innerHTML = '';
  if (includeDefault) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'swatch default-swatch' + (selected === '' ? ' selected' : '');
    btn.textContent = 'Auto';
    btn.title = 'Service color';
    btn.addEventListener('click', () => onPick(''));
    row.appendChild(btn);
  }
  for (const color of colors) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'swatch' + (selected === color ? ' selected' : '');
    btn.style.background = color;
    btn.title = color;
    btn.addEventListener('click', () => onPick(color));
    row.appendChild(btn);
  }
}

// ---- account dialog ----
function fillServiceOptions(selectedId) {
  const select = $('fService');
  select.innerHTML = '';
  const list = visiblePresets();
  if (selectedId && !list.some((x) => x.id === selectedId)) list.push(presetById(selectedId));
  for (const preset of list) {
    const opt = document.createElement('option');
    opt.value = preset.id;
    opt.textContent = preset.name;
    select.appendChild(opt);
  }
  select.value = selectedId || 'Muse';
}

function renderDialogColor() {
  renderSwatches('fColorRow', ACCENT_COLORS, dialogColor, true, (color) => {
    dialogColor = color;
    renderDialogColor();
  });
}

function openAccountDialog(account) {
  editingId = account ? account.id : null;
  $('dialogTitle').textContent = account ? 'Edit account' : 'Add account';
  $('dialogError').textContent = '';
  fillServiceOptions(account ? account.service : 'Muse');
  $('fName').value = account ? account.name : '';
  $('fEmail').value = account ? account.emailLabel : '';
  fillCategoryOptions(account ? (account.group || '') : '');
  dialogAvatar = account ? (account.avatar || '') : '';
  renderAvatarPicker();
  dialogColor = account ? (account.color || '') : '';
  renderDialogColor();
  $('fIcon').value = account ? (account.icon || '') : '';
  $('fPinned').checked = Boolean(account && account.pinned);
  $('fUsagePercent').value = account && account.usagePercent != null ? account.usagePercent : '';
  $('fUsageNote').value = account ? (account.usageNote || '') : '';
  $('fExtraUsagePercent').value = account && account.extraUsagePercent != null ? account.extraUsagePercent : '';
  $('fExtraUsageNote').value = account ? (account.extraUsageNote || '') : '';

  $('fUrl').value = account ? account.startUrl : presetById($('fService').value).url;
  $('accountDialog').classList.remove('hidden');
  window.api.setDialogOpen(true);
  $('fName').focus();
}

// ISO string -> value for <input type="datetime-local"> (local time).
function toLocalInputValue(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
    + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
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
    group: $('fGroupSelect').value === '__new' ? $('fGroup').value.trim() : $('fGroupSelect').value,
    color: dialogColor,
    icon: $('fIcon').value,
    avatar: dialogAvatar,
    pinned: $('fPinned').checked,
    // working/resetAt kept in data for sync compatibility; no UI (v1.1.11).
    working: Boolean(editingId && (state.accounts.find((a) => a.id === editingId) || {}).working),
    usagePercent: $('fUsagePercent').value === '' ? null : Number($('fUsagePercent').value),
    resetAt: editingId ? ((state.accounts.find((a) => a.id === editingId) || {}).resetAt || '') : '',
    usageNote: $('fUsageNote').value,
    extraUsagePercent: $('fExtraUsagePercent').value === '' ? null : Number($('fExtraUsagePercent').value),
    extraUsageNote: $('fExtraUsageNote').value,
  };
  try {
    if (input.group && !allCategories().includes(input.group)) {
      await saveMeta({ categories: [...allCategories(), input.group],
        hiddenCategories: (settings().hiddenCategories || []).filter((c) => c !== input.group) });
    }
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


// ---- category select + avatar picker + prompt ----
function fillCategoryOptions(selected) {
  const select = $('fGroupSelect');
  select.innerHTML = '';
  const add = (value, label) => {
    const o = document.createElement('option'); o.value = value; o.textContent = label;
    select.appendChild(o);
  };
  add('', 'No category');
  for (const cat of allCategories()) add(cat, cat);
  add('__new', '+ New category…');
  select.value = selected && allCategories().includes(selected) ? selected : '';
  $('fGroup').value = '';
  $('fGroupNewRow').classList.add('hidden');
}
$('fGroupSelect').addEventListener('change', () => {
  const isNew = $('fGroupSelect').value === '__new';
  $('fGroupNewRow').classList.toggle('hidden', !isNew);
  if (isNew) $('fGroup').focus();
});
function renderAvatarPicker() {
  const preview = $('fAvatarPreview');
  preview.style.background = dialogColor || '#64748b';
  preview.innerHTML = '';
  if (dialogAvatar.startsWith('data:image/')) {
    const img = document.createElement('img');
    img.src = dialogAvatar; img.className = 'avatar-img'; preview.appendChild(img);
  } else {
    preview.textContent = dialogAvatar || ($('fIcon').value || initials($('fName').value || '?'));
  }
  const row = $('fEmojiRow');
  row.innerHTML = '';
  for (const emoji of AVATAR_EMOJIS) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'emoji-btn' + (dialogAvatar === emoji ? ' selected' : '');
    b.textContent = emoji; b.title = 'Use ' + emoji + ' avatar';
    b.addEventListener('click', () => { dialogAvatar = emoji; renderAvatarPicker(); });
    row.appendChild(b);
  }
}
$('fAvatarClear').addEventListener('click', () => { dialogAvatar = ''; renderAvatarPicker(); });
$('fAvatarUpload').addEventListener('click', () => $('fAvatarFile').click());
$('fAvatarFile').addEventListener('change', () => {
  const file = $('fAvatarFile').files[0];
  if (!file) return;
  const img = new Image();
  img.onload = () => {
    // Resize to 96x96 center-crop JPEG so the avatar stays small to sync.
    const canvas = document.createElement('canvas');
    canvas.width = 96; canvas.height = 96;
    const side = Math.min(img.width, img.height);
    canvas.getContext('2d').drawImage(img,
      (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 96, 96);
    dialogAvatar = canvas.toDataURL('image/jpeg', 0.82);
    URL.revokeObjectURL(img.src);
    renderAvatarPicker();
  };
  img.src = URL.createObjectURL(file);
  $('fAvatarFile').value = '';
});
let promptResolve = null;
function promptText(title, label, initial) {
  $('promptTitle').textContent = title;
  $('promptLabel').textContent = label;
  $('promptInput').value = initial || '';
  $('promptDialog').classList.remove('hidden');
  window.api.setDialogOpen(true);
  $('promptInput').focus();
  return new Promise((resolve) => { promptResolve = resolve; });
}
function closePrompt(value) {
  $('promptDialog').classList.add('hidden');
  // The prompt can open on top of Settings (add custom preset); only
  // restore the native account view when no other dialog is open,
  // otherwise it would cover Settings.
  if ($('settingsDialog').classList.contains('hidden')) {
    window.api.setDialogOpen(false);
  }
  if (promptResolve) promptResolve(value);
  promptResolve = null;
}
$('promptCancel').addEventListener('click', () => closePrompt(null));
$('promptOk').addEventListener('click', () => closePrompt($('promptInput').value.trim()));
$('promptInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') closePrompt($('promptInput').value.trim());
  else if (e.key === 'Escape') closePrompt(null);
});
$('addCategoryBtn').addEventListener('click', async () => {
  const name = await promptText('Add category', 'Category name', '');
  if (!name) return;
  await saveMeta({ categories: [...new Set([...allCategories(), name])],
    hiddenCategories: (settings().hiddenCategories || []).filter((c) => c !== name) });
});

// ---- settings dialog (changes apply + save immediately) ----
function fillSettingsDialog() {
  const s = settings();
  $('sTheme').value = s.theme;
  $('sSort').value = s.sort;
  $('sDensity').value = s.density;
  $('sFontSize').value = s.fontSize;
  $('sFontSizeVal').textContent = s.fontSize;
  $('sSidebarWidth').value = s.sidebarWidth;
  $('sSidebarVal').textContent = s.sidebarWidth;
  $('sShowEmail').checked = s.showEmail;
  $('sUpdateUrl').value = s.updateUrl || '';
  $('sAppVersion').textContent = state.appVersion || '';
  renderSwatches('sAccentRow', ACCENT_COLORS, s.accent, false, async (color) => {
    await window.api.updateSettings({ accent: color });
    fillSettingsDialog();
  });
  renderPresetList();
}
// Built-in presets are never deleted, only hidden/shown; custom
// presets can be deleted. Hidden list + custom presets sync (meta).
function renderPresetList() {
  const list = $('sPresetList');
  list.innerHTML = '';
  const hidden = new Set(settings().hiddenServices || []);
  const customIds = new Set((settings().customPresets || []).map((x) => x.id));
  for (const preset of allPresets()) {
    const row = document.createElement('div');
    row.className = 'preset-row';
    const name = document.createElement('span');
    name.textContent = preset.name + (customIds.has(preset.id) ? ' (custom)' : '');
    name.className = 'preset-name' + (hidden.has(preset.id) ? ' preset-hidden' : '');
    row.appendChild(name);
    const toggle = document.createElement('button');
    toggle.type = 'button'; toggle.className = 'ghost';
    toggle.textContent = hidden.has(preset.id) ? 'Show' : 'Hide';
    toggle.addEventListener('click', async () => {
      const next = new Set(settings().hiddenServices || []);
      if (next.has(preset.id)) next.delete(preset.id); else next.add(preset.id);
      await saveMeta({ hiddenServices: [...next] });
      renderPresetList();
    });
    row.appendChild(toggle);
    if (customIds.has(preset.id)) {
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'ghost'; del.textContent = 'Delete';
      del.addEventListener('click', async () => {
        await saveMeta({
          customPresets: (settings().customPresets || []).filter((x) => x.id !== preset.id),
          hiddenServices: (settings().hiddenServices || []).filter((x) => x !== preset.id),
        });
        renderPresetList();
      });
      row.appendChild(del);
    }
    list.appendChild(row);
  }
  // Hidden categories can be shown again here too.
  for (const cat of settings().hiddenCategories || []) {
    const row = document.createElement('div');
    row.className = 'preset-row';
    const name = document.createElement('span');
    name.textContent = 'Category: ' + cat;
    name.className = 'preset-name preset-hidden';
    const show = document.createElement('button');
    show.type = 'button'; show.className = 'ghost'; show.textContent = 'Show';
    show.addEventListener('click', async () => {
      await saveMeta({ hiddenCategories:
        (settings().hiddenCategories || []).filter((c) => c !== cat) });
      renderPresetList();
    });
    row.append(name, show);
    list.appendChild(row);
  }
}
$('sAddPresetBtn').addEventListener('click', async () => {
  const name = await promptText('Add custom preset', 'Preset name (e.g. ChatGPT)', '');
  if (!name) return;
  const url = await promptText('Add custom preset', 'Start URL (https://…)', 'https://');
  if (!url || !/^https?:\/\//i.test(url)) return;
  const preset = { id: 'custom-' + Date.now().toString(36), name, url, color: '#64748b' };
  await saveMeta({ customPresets: [...(settings().customPresets || []), preset] });
  renderPresetList();
});
function openSettingsDialog() {
  fillSettingsDialog();
  $('settingsDialog').classList.remove('hidden');
  window.api.setDialogOpen(true);
}
function closeSettingsDialog() {
  $('settingsDialog').classList.add('hidden');
  window.api.setDialogOpen(false);
}
$('settingsBtn').addEventListener('click', openSettingsDialog);
$('settingsClose').addEventListener('click', closeSettingsDialog);
$('sTheme').addEventListener('change', () => window.api.updateSettings({ theme: $('sTheme').value }));
$('sSort').addEventListener('change', () => window.api.updateSettings({ sort: $('sSort').value }));
$('sDensity').addEventListener('change', () => window.api.updateSettings({ density: $('sDensity').value }));
$('sShowEmail').addEventListener('change', () => window.api.updateSettings({ showEmail: $('sShowEmail').checked }));
$('sUpdateUrl').addEventListener('change', async () => {
  await window.api.updateSettings({ updateUrl: $('sUpdateUrl').value });
  fillSettingsDialog(); // show the saved (or reset-to-default) link
});
$('sFontSize').addEventListener('input', () => {
  $('sFontSizeVal').textContent = $('sFontSize').value;
  window.api.updateSettings({ fontSize: Number($('sFontSize').value) });
});
$('sSidebarWidth').addEventListener('input', () => {
  $('sSidebarVal').textContent = $('sSidebarWidth').value;
  window.api.updateSettings({ sidebarWidth: Number($('sSidebarWidth').value) });
});

// ---- Firebase login / register dialog ----
let firebaseMode = 'login'; // 'login' | 'register'
function renderFirebaseMode() {
  const register = firebaseMode === 'register';
  $('firebaseDialogTitle').textContent = register ? 'Create account' : 'Log in';
  $('firebaseSubmit').textContent = register ? 'Register' : 'Log in';
  $('firebaseModeBtn').textContent = register
    ? 'Already have an account? Log in' : 'Need an account? Register';
  $('fbPassword').autocomplete = register ? 'new-password' : 'current-password';
}
function openFirebaseDialog() {
  firebaseMode = 'login';
  $('firebaseError').textContent = '';
  $('fbPassword').value = '';
  renderFirebaseMode();
  $('firebaseDialog').classList.remove('hidden');
  window.api.setDialogOpen(true);
  $('fbEmail').focus();
}
function closeFirebaseDialog() {
  $('firebaseDialog').classList.add('hidden');
  $('fbPassword').value = '';
  window.api.setDialogOpen(false);
}
$('firebaseLoginBtn').addEventListener('click', openFirebaseDialog);
$('firebaseCancel').addEventListener('click', closeFirebaseDialog);
$('firebaseModeBtn').addEventListener('click', () => {
  firebaseMode = firebaseMode === 'login' ? 'register' : 'login';
  $('firebaseError').textContent = '';
  renderFirebaseMode();
});
function isGmailAddress(value) {
  return /^[a-z0-9._%+-]+@(gmail\.com|googlemail\.com)$/i.test(String(value || '').trim());
}
async function submitFirebase() {
  if (!isGmailAddress($('fbEmail').value)) {
    $('firebaseError').textContent = 'Please use a Gmail address.';
    $('fbEmail').focus();
    return;
  }
  $('firebaseSubmit').disabled = true;
  $('firebaseError').textContent = firebaseMode === 'register' ? 'Creating account...' : 'Logging in...';
  try {
    if (firebaseMode === 'register') {
      await window.api.firebaseRegister($('fbEmail').value, $('fbPassword').value);
    } else {
      await window.api.firebaseLogin($('fbEmail').value, $('fbPassword').value);
    }
    closeFirebaseDialog();
  } catch (err) {
    $('firebaseError').textContent = String(err.message || err)
      .replace(/^Error invoking remote method '[^']+': Error: /, '');
  } finally {
    $('firebaseSubmit').disabled = false;
  }
}
$('firebaseSubmit').addEventListener('click', submitFirebase);
$('fbPassword').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitFirebase(); });
$('firebaseSyncBtn').addEventListener('click', async () => {
  $('firebaseStatus').textContent = 'Syncing...';
  try { await window.api.firebaseSyncNow(); } catch (_) { /* error shown via state */ }
});
$('firebaseLogoutBtn').addEventListener('click', async () => {
  if (confirm('Log out of Firebase sync? Your accounts stay on this PC; they just stop syncing.')) {
    await window.api.firebaseLogout();
  }
});

$('firebaseForgotBtn').addEventListener('click', async () => {
  if (!isGmailAddress($('fbEmail').value)) {
    $('firebaseError').textContent = 'Enter your Gmail address first, then tap Forgot password.';
    $('fbEmail').focus();
    return;
  }
  $('firebaseError').textContent = 'Sending password reset email...';
  try {
    await window.api.firebaseResetPassword($('fbEmail').value);
    $('firebaseError').textContent = 'Password reset email sent. Check your Gmail inbox.';
  } catch (err) {
    $('firebaseError').textContent = String(err.message || err)
      .replace(/^Error invoking remote method '[^']+': Error: /, '');
  }
});
$('firebaseVerifyBtn').addEventListener('click', async () => {
  $('firebaseStatus').textContent = 'Sending verification email...';
  try {
    await window.api.firebaseResendVerification();
    $('firebaseStatus').textContent = 'Verification email sent. Open it, then tap Check verification.';
  } catch (_) { /* error shown via state */ }
});
$('firebaseCheckVerifyBtn').addEventListener('click', async () => {
  try { await window.api.firebaseCheckVerification(); } catch (_) { /* shown via state */ }
});

// ---- Status overview ----
$('statusBtn').addEventListener('click', async () => {
  const lines = state.accounts.map((a) => {
    return a.name
      + (a.usagePercent != null ? ' · ' + a.usagePercent + '%' : '')
      + (formatUsageTime(todayUsageMs(a)) ? ' · Today ' + formatUsageTime(todayUsageMs(a)).replace(/^Used /,'') : '')
      + ((a.group || '') ? ' · ' + a.group : '');
  });
  await promptText('Status overview (' + state.accounts.length + ' accounts)',
    lines.join('\n') || 'No accounts yet', '');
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
$('search').addEventListener('input', render);
$('serviceFilter').addEventListener('change', render);
$('backBtn').addEventListener('click', () => window.api.back());
$('forwardBtn').addEventListener('click', () => window.api.forward());
$('reloadBtn').addEventListener('click', () => window.api.reload());
$('homeBtn').addEventListener('click', () => window.api.home());
$('externalBtn').addEventListener('click', () => window.api.openExternal());

// ---- auto-update banner / check button ----
function showUpdateBanner(text, canInstall) {
  $('updateText').textContent = text;
  $('updateInstallBtn').classList.toggle('hidden', !canInstall);
  $('updateInstallBtn').disabled = false;
  $('updateBanner').classList.remove('hidden');
}
window.api.onUpdate((info) => {
  if (!info) return;
  if (info.status === 'available') {
    $('updateStatus').textContent = '';
    showUpdateBanner(
      'Update available: v' + info.version + ' (you have v' + info.currentVersion +
      '). Installing keeps your accounts and logins.',
      info.canInstall !== false);
    if (info.canInstall === false) {
      $('updateText').textContent += ' No installer was attached to that release.';
    }
  } else if (info.status === 'downloading') {
    showUpdateBanner(
      'Downloading update v' + info.version +
      (info.percent >= 0 ? '... ' + info.percent + '%' : '...'), false);
  } else if (info.status === 'installing') {
    showUpdateBanner('Starting the installer. The app will close so it can update.', false);
  } else if (info.status === 'uptodate') {
    $('updateStatus').textContent = "You're up to date (v" + info.version + ').';
  } else if (info.status === 'error') {
    $('updateStatus').textContent = 'Could not check for updates. ' + (info.message || '');
  }
});
$('updateDismissBtn').addEventListener('click', () => {
  $('updateBanner').classList.add('hidden');
});
$('updateInstallBtn').addEventListener('click', async () => {
  $('updateInstallBtn').disabled = true;
  try { await window.api.installUpdate(); }
  catch (_) { $('updateInstallBtn').disabled = false; /* message via onUpdate */ }
});
$('exportBackupBtn').addEventListener('click', async () => {
  try { const r = await window.api.exportBackup();
    $('backupStatus').textContent = r.ok ? 'Backup saved: ' + r.count + ' accounts.' : ''; }
  catch (e) { $('backupStatus').textContent = 'Export failed: ' + e.message; }
});
$('importBackupBtn').addEventListener('click', async () => {
  try { const r = await window.api.importBackup();
    $('backupStatus').textContent = r.ok ? 'Imported: ' + r.after + ' accounts now (merge, nothing replaced). Sign in again on this device.' : ''; }
  catch (e) { $('backupStatus').textContent = 'Import failed: ' + e.message; }
});
$('updateCheckBtn').addEventListener('click', async () => {
  $('updateCheckBtn').disabled = true;
  $('updateStatus').textContent = 'Checking for updates...';
  try {
    const result = await window.api.checkForUpdates();
    if (result && result.status === 'busy') {
      $('updateStatus').textContent = 'An update check is already running.';
    }
    // available / up to date / error are shown by onUpdate above.
  } catch (err) {
    $('updateStatus').textContent = 'Could not check for updates.';
  } finally {
    $('updateCheckBtn').disabled = false;
  }
});

window.api.onState((next) => {
  state = next;
  render();
});
window.api.getState();
