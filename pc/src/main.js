'use strict';

// Multi Account Manager (PC) — a multi-login browser.
// Every account gets its own isolated, persistent Electron session
// partition (persist:acct-<id>) and its own WebContentsView, so each
// account stays logged in independently and switching accounts never
// logs another account out. No passwords are stored by the app.

const { app, BrowserWindow, WebContentsView, ipcMain, session, shell, nativeTheme, safeStorage, Notification, dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const { Store } = require('./store');
const { PRESETS } = require('./presets');
const { checkForUpdate, downloadFile } = require('./update');
const { FirebaseSync } = require('./firebase');
const { parseResetFromText } = require('./reset-detect');
const { detectWorking } = require('./working-detect');
const { buildBackup, importBackup } = require('./backup');

const TOOLBAR_HEIGHT = 52;
// Sidebar width is a user setting (220-420); the renderer mirrors it in
// the --sidebar-width CSS variable from the same settings object.
function sidebarWidth() {
  return store ? store.getSettings().sidebarWidth : 300;
}

let mainWindow = null;
let store = null;
let unlocked = false;
let activeAccountId = null;
let dialogOpen = false;
let pendingUpdate = null; // { latestVersion, downloadUrl, fileName } when newer
let updateBusy = false;
let firebase = null; // FirebaseSync (account-list sync, optional login)
let firebaseTimer = null;
let activeSince = 0; // when the active account view started (usage time)
// id -> { view, url, title, canGoBack, canGoForward, loading }
const accountViews = new Map();

function partitionFor(accountId) {
  return 'persist:acct-' + accountId;
}

function accountSession(accountId) {
  const ses = session.fromPartition(partitionFor(accountId));
  // Deny device permissions (camera/mic/location/...) by default; this is a
  // login-switching browser, not a conferencing client.
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  return ses;
}

function layoutActiveView() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const entry = activeAccountId ? accountViews.get(activeAccountId) : null;
  const { width, height } = mainWindow.getContentBounds();
  for (const [id, e] of accountViews) {
    const isActive = id === activeAccountId && unlocked && !dialogOpen;
    e.view.setVisible(isActive);
    if (isActive) {
      e.view.setBounds({
        x: sidebarWidth(),
        y: TOOLBAR_HEIGHT,
        width: Math.max(0, width - sidebarWidth()),
        height: Math.max(0, height - TOOLBAR_HEIGHT),
      });
    }
  }
  if (!entry) return;
}

function sendState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const entry = activeAccountId ? accountViews.get(activeAccountId) : null;
  mainWindow.webContents.send('state', {
    locked: !unlocked,
    hasPin: store.hasPin(),
    accounts: store.listAccounts(),
    settings: store.getSettings(),
    firebase: firebase ? firebase.state() : { configured: false, loggedIn: false, email: '', lastSyncAt: '', lastError: '', syncing: false },
    presets: PRESETS,
    appVersion: app.getVersion(),
    activeAccountId,
    active: entry
      ? {
          url: entry.url,
          title: entry.title,
          canGoBack: entry.canGoBack,
          canGoForward: entry.canGoForward,
          loading: entry.loading,
        }
      : null,
  });
}

function ensureView(account) {
  let entry = accountViews.get(account.id);
  if (entry) return entry;

  const view = new WebContentsView({
    webPreferences: {
      partition: partitionFor(account.id),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  entry = {
    view,
    url: account.startUrl,
    title: '',
    canGoBack: false,
    canGoForward: false,
    loading: false,
  };
  accountViews.set(account.id, entry);
  mainWindow.contentView.addChildView(view);
  view.setVisible(false);

  const wc = view.webContents;
  wc.on('before-input-event', (event, input) => {
    if (handleShortcut(input)) event.preventDefault();
  });
  const refreshNav = () => {
    entry.url = wc.getURL() || entry.url;
    entry.canGoBack = wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack();
    entry.canGoForward = wc.navigationHistory ? wc.navigationHistory.canGoForward() : wc.canGoForward();
    if (activeAccountId === account.id) sendState();
  };
  wc.on('did-navigate', refreshNav);
  wc.on('did-navigate-in-page', refreshNav);
  wc.on('did-start-loading', () => { entry.loading = true; refreshNav(); });
  wc.on('did-stop-loading', () => { entry.loading = false; refreshNav(); scanForResetTime(account.id); });
  wc.on('page-title-updated', (_e, title) => {
    entry.title = title;
    if (activeAccountId === account.id) sendState();
  });

  // OAuth / "Sign in with Google" popups must open in a real window that
  // shares THIS account's session partition, otherwise the login would land
  // in the wrong account (or fail).
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      const popup = new BrowserWindow({
        width: 560,
        height: 720,
        parent: mainWindow,
        autoHideMenuBar: true,
        webPreferences: {
          partition: partitionFor(account.id),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      popup.loadURL(url);
      popup.webContents.setWindowOpenHandler(({ url: nested }) => {
        if (/^https?:\/\//i.test(nested)) popup.loadURL(nested);
        return { action: 'deny' };
      });
    }
    return { action: 'deny' };
  });

  accountSession(account.id); // installs permission handler on the partition
  wc.loadURL(account.startUrl);
  return entry;
}

// Auto-detect a limit reset time on the account page (Claude shows
// "Your limit will reset at 11:30 PM" when the free limit is hit) and
// put it on the card automatically. Scans visible text only; a parsed
// time that differs from the saved one by >2 minutes wins.
let resetScanBusy = false;
async function scanForResetTime(accountId) {
  if (resetScanBusy || !unlocked) return;
  const entry = accountViews.get(accountId);
  if (!entry || entry.view.webContents.isDestroyed()) return;
  resetScanBusy = true;
  try {
    const text = await entry.view.webContents.executeJavaScript(
      'document.body ? (document.body.innerText.slice(0,5000)+" "+document.body.innerText.slice(-15000)) : ""', true);
    const iso = parseResetFromText(text);
    if (!iso) return;
    const account = store.getAccount(accountId);
    if (!account) return;
    const saved = Date.parse(account.resetAt || '');
    if (!Number.isNaN(saved) && Math.abs(saved - Date.parse(iso)) <= 120000) return;
    store.setResetAt(accountId, iso);
    autoSync();
    sendState();
  } catch (_) { /* page not ready / navigated away: ignore */ }
  finally { resetScanBusy = false; }
}
// Limit messages appear without a page load (in-page), so also rescan
// the active account once a minute.
setInterval(async () => { for (const id of accountViews.keys()) await scanForResetTime(id); }, 30000);

// Auto Working detection: every few seconds scan every OPEN account
// page (background ones included) for generating indicators — a Stop
// button or thinking/streaming text — and set working=true; clear it
// when generation ends or a limit message shows (2 idle scans in a
// row, to avoid flicker). A manual Work/Stop toggle overrides auto
// until the page's generating state actually flips.
const manualWorkingOverride = new Map(); // id -> { value, autoAtSet }
const lastAutoWorking = new Map(); // id -> bool
const idleScanCount = new Map(); // id -> consecutive idle scans
let workingScanBusy = false;
async function scanWorkingStates() {
  if (workingScanBusy || !unlocked || !store) return;
  workingScanBusy = true;
  try {
    for (const [id, entry] of accountViews) {
      const wc = entry.view.webContents;
      if (!wc || wc.isDestroyed()) continue;
      let snap;
      try {
        snap = await wc.executeJavaScript(`(() => {
          const labels = [];
          document.querySelectorAll('button,[role="button"]').forEach((b) => {
            const r = b.getBoundingClientRect();
            if (r.width && r.height) labels.push(
              b.getAttribute('aria-label') || b.title || b.innerText || '');
          });
          return { buttons: labels.slice(0, 80),
            text: document.body ? document.body.innerText.slice(-6000) : '' };
        })()`, true);
      } catch (_) { continue; }
      const { working: auto } = detectWorking(snap);
      const prevAuto = lastAutoWorking.get(id);
      lastAutoWorking.set(id, auto);
      const override = manualWorkingOverride.get(id);
      if (override) {
        if (auto === override.autoAtSet && override.value !== auto) continue;
        manualWorkingOverride.delete(id); // state flipped: auto resumes
      }
      if (auto) {
        idleScanCount.set(id, 0);
        if (store.setWorking(id, true)) { autoSync(); sendState(); }
      } else if (prevAuto || (store.getAccount(id) || {}).working) {
        const n = (idleScanCount.get(id) || 0) + 1;
        idleScanCount.set(id, n);
        if (n >= 2 && store.setWorking(id, false)) { autoSync(); sendState(); }
      }
    }
  } finally { workingScanBusy = false; }
}
setInterval(scanWorkingStates, 4000);

// Reset-done notification: once per account+resetAt when the time
// passes while the account is in the working set.
const resetNotified = new Set();
setInterval(() => {
  if (!unlocked || !store || !Notification.isSupported()) return;
  for (const a of store.listAccounts()) {
    if (!a.working || !a.resetAt) continue;
    const key = a.id + '|' + a.resetAt;
    if (Date.parse(a.resetAt) <= Date.now() && !resetNotified.has(key)) {
      resetNotified.add(key);
      new Notification({ title: 'Limit reset — ' + a.name,
        body: 'This account is ready to continue.' }).show();
      sendState();
    }
  }
}, 30000);

function destroyView(accountId) {
  if (activeAccountId === accountId) { flushUsageTime(); activeSince = 0; }
  const entry = accountViews.get(accountId);
  if (!entry) return;
  try { mainWindow.contentView.removeChildView(entry.view); } catch (_) {}
  try { entry.view.webContents.close(); } catch (_) {}
  accountViews.delete(accountId);
  if (activeAccountId === accountId) activeAccountId = null;
}

// Per-account usage time on this device (local only, never synced):
// accumulate whenever the active account changes, locks, or closes.
function flushUsageTime() {
  if (activeAccountId && activeSince) {
    store.addUsageTime(activeAccountId, Date.now() - activeSince);
  }
  activeSince = activeAccountId ? Date.now() : 0;
}

function activateAccount(id) {
  const account = store.getAccount(id);
  if (!account) throw new Error('Account not found.');
  if (activeAccountId !== id) flushUsageTime();
  ensureView(account);
  activeAccountId = id;
  activeSince = Date.now();
  store.touchAccount(id); // local last-used for "recent" sort; not synced
  layoutActiveView();
  sendState();
}

// Ctrl+1..9 jumps to the Nth account in list order, Ctrl+Tab /
// Ctrl+Shift+Tab cycles. Works in the sidebar and inside account pages
// (before-input-event on each account view).
function handleShortcut(input) {
  if (!unlocked || dialogOpen || input.type !== 'keyDown') return false;
  if (!input.control || input.alt || input.meta) return false;
  const accounts = store.listAccounts();
  if (!accounts.length) return false;
  let target = null;
  if (/^[1-9]$/.test(input.key)) {
    target = accounts[Number(input.key) - 1] || null;
  } else if (input.key === 'Tab') {
    const idx = accounts.findIndex((a) => a.id === activeAccountId);
    const step = input.shift ? -1 : 1;
    target = accounts[(idx + step + accounts.length) % accounts.length];
  }
  if (!target) return false;
  activateAccount(target.id);
  return true;
}

function requireUnlocked() {
  if (!unlocked) throw new Error('App is locked.');
}

// After any local change, schedule a Firebase sync (no-op logged out).
function autoSync() {
  scheduleFirebaseSync();
}


// ---- Firebase account sync (optional) ----------------------------------
// Email/password login; account LIST syncs to Firestore users/{uid}
// with the payload/merge in sync.js. Logged out / unconfigured /
// offline all mean local-only: failures land in the sidebar status,
// never block local work.
async function runFirebaseSync() {
  if (!firebase || !firebase.configured || !firebase.loggedIn || !unlocked) return null;
  try {
    const result = await firebase.syncNow(store);
    if (result) {
      for (const id of result.removedIds) destroyView(id);
      if (activeAccountId && !store.getAccount(activeAccountId)) activeAccountId = null;
      layoutActiveView();
    }
    sendState();
    return result;
  } catch (_) {
    sendState(); // error is in firebase.state().lastError
    return null;
  }
}

function scheduleFirebaseSync() {
  if (!firebase || !firebase.configured || !firebase.loggedIn) return;
  clearTimeout(firebaseTimer);
  firebaseTimer = setTimeout(() => { runFirebaseSync(); }, 800); // debounce bursts
}

// ---- auto-update -------------------------------------------------------
// Checks the (editable) update URL for a newer GitHub release. The
// releases repo is not public yet, so until the owner publishes it the
// startup check fails silently and a manual check reports it could not
// check. Installing downloads the Setup EXE and launches it, then quits
// so the installer can overwrite the app in place — accounts and logged-in
// sessions live in userData and are preserved (never uninstall first).
function sendUpdate(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('update', payload);
  }
}

async function runUpdateCheck(manual) {
  if (updateBusy) return { status: 'busy' };
  updateBusy = true;
  try {
    const result = await checkForUpdate(store.getSettings().updateUrl, app.getVersion());
    if (result.updateAvailable) {
      pendingUpdate = result;
      sendUpdate({
        status: 'available',
        version: result.latestVersion,
        currentVersion: result.currentVersion,
        canInstall: Boolean(result.downloadUrl),
      });
      return { status: 'available', version: result.latestVersion };
    }
    pendingUpdate = null;
    if (manual) sendUpdate({ status: 'uptodate', version: result.currentVersion });
    return { status: 'uptodate', version: result.currentVersion };
  } catch (err) {
    const message = String((err && err.message) || err);
    if (manual) sendUpdate({ status: 'error', message });
    return { status: 'error', message };
  } finally {
    updateBusy = false;
  }
}

function scheduleStartupUpdateCheck() {
  // Non-blocking, shortly after the window/unlock so startup stays fast.
  setTimeout(() => { if (unlocked) runUpdateCheck(false); }, 3000);
}

function registerIpc() {
  ipcMain.handle('state:get', () => {
    sendState();
    return true;
  });

  ipcMain.handle('pin:unlock', (_e, pin) => {
    if (!store.hasPin() || store.verifyPin(pin)) {
      unlocked = true;
      autoSync();
      scheduleStartupUpdateCheck();
      layoutActiveView();
      sendState();
      return { ok: true };
    }
    return { ok: false, error: 'Wrong PIN.' };
  });

  ipcMain.handle('pin:set', (_e, { currentPin, newPin }) => {
    requireUnlocked();
    if (store.hasPin() && !store.verifyPin(currentPin)) throw new Error('Current PIN is wrong.');
    store.setPin(newPin);
    sendState();
    return { ok: true };
  });

  ipcMain.handle('pin:remove', (_e, { currentPin }) => {
    requireUnlocked();
    if (store.hasPin() && !store.verifyPin(currentPin)) throw new Error('Current PIN is wrong.');
    store.removePin();
    sendState();
    return { ok: true };
  });

  // Renderer dialogs live in the main window's DOM, but the account
  // WebContentsView is a native overlay that would cover a centered
  // dialog. Hide the active view while any dialog is open.
  ipcMain.handle('ui:dialog', (_e, open) => {
    dialogOpen = !!open;
    layoutActiveView();
    return { ok: true };
  });

  ipcMain.handle('settings:update', (_e, partial) => {
    requireUnlocked();
    const settings = store.updateSettings(partial || {});
    nativeTheme.themeSource = settings.theme; // 'system' | 'dark' | 'light'
    layoutActiveView(); // sidebar width may have changed
    sendState();
    return settings;
  });

  ipcMain.handle('accounts:togglePin', (_e, id) => {
    requireUnlocked();
    const account = store.togglePin(id);
    autoSync();
    sendState();
    return account;
  });

  ipcMain.handle('accounts:toggleWorking', (_e, id) => {
    requireUnlocked();
    const account = store.toggleWorking(id);
    manualWorkingOverride.set(id,
      { value: account.working, autoAtSet: Boolean(lastAutoWorking.get(id)) });
    idleScanCount.set(id, 0);
    autoSync();
    sendState();
    return account;
  });

  ipcMain.handle('accounts:setResetAt', (_e, { id, resetAt }) => {
    requireUnlocked();
    const account = store.setResetAt(id, resetAt || '');
    autoSync();
    sendState();
    return account;
  });

  ipcMain.handle('categories:rename', (_e, { from, to }) => {
    requireUnlocked();
    const changed = store.renameCategory(from, to);
    autoSync(); sendState(); return changed;
  });
  ipcMain.handle('categories:delete', (_e, name) => {
    requireUnlocked();
    const changed = store.deleteCategory(name);
    autoSync(); sendState(); return changed;
  });
  ipcMain.handle('app:lock', () => {
    if (store.hasPin()) {
      flushUsageTime(); activeSince = 0;
      unlocked = false;
      layoutActiveView();
      sendState();
    }
    return { ok: true };
  });

  ipcMain.handle('accounts:add', (_e, input) => {
    requireUnlocked();
    const account = store.addAccount(input);
    autoSync();
    sendState();
    return account;
  });

  ipcMain.handle('accounts:update', (_e, { id, input }) => {
    requireUnlocked();
    const account = store.updateAccount(id, input);
    manualWorkingOverride.set(id,
      { value: account.working, autoAtSet: Boolean(lastAutoWorking.get(id)) });
    autoSync();
    sendState();
    return account;
  });

  ipcMain.handle('accounts:delete', async (_e, id) => {
    requireUnlocked();
    destroyView(id);
    store.deleteAccount(id);
    // Also wipe that account's logged-in session data.
    const ses = session.fromPartition(partitionFor(id));
    await ses.clearStorageData();
    await ses.clearCache();
    autoSync();
    layoutActiveView();
    sendState();
    return { ok: true };
  });

  ipcMain.handle('accounts:activate', (_e, id) => {
    requireUnlocked();
    activateAccount(id);
    return { ok: true };
  });

  ipcMain.handle('accounts:clearSession', async (_e, id) => {
    requireUnlocked();
    const account = store.getAccount(id);
    if (!account) throw new Error('Account not found.');
    destroyView(id);
    const ses = session.fromPartition(partitionFor(id));
    await ses.clearStorageData(); // cookies, localStorage, IndexedDB, ...
    await ses.clearCache();
    await ses.clearAuthCache();
    // Reopen fresh at the start URL so the user can log in again; other
    // accounts' partitions are untouched.
    ensureView(account);
    activeAccountId = id;
    activeSince = Date.now();
    layoutActiveView();
    sendState();
    return { ok: true };
  });

  ipcMain.handle('firebase:register', async (_e, { email, password }) => {
    requireUnlocked();
    const state = await firebase.register(email, password);
    await runFirebaseSync();
    sendState();
    return state;
  });

  ipcMain.handle('firebase:login', async (_e, { email, password }) => {
    requireUnlocked();
    const state = await firebase.login(email, password);
    await runFirebaseSync();
    sendState();
    return state;
  });

  ipcMain.handle('firebase:resetPassword', async (_e, email) => {
    requireUnlocked();
    return firebase.sendPasswordReset(email);
  });

  ipcMain.handle('firebase:resendVerification', async () => {
    requireUnlocked();
    const state = await firebase.sendEmailVerification();
    sendState();
    return state;
  });

  ipcMain.handle('firebase:checkVerification', async () => {
    requireUnlocked();
    const state = await firebase.refreshEmailVerified();
    sendState();
    return state;
  });

  ipcMain.handle('firebase:logout', () => {
    requireUnlocked();
    const state = firebase.logout();
    sendState();
    return state;
  });

  ipcMain.handle('firebase:syncNow', async () => {
    requireUnlocked();
    if (!firebase.configured) throw new Error('Firebase sync is not set up yet.');
    if (!firebase.loggedIn) throw new Error('Log in to sync with Firebase.');
    const result = await runFirebaseSync();
    if (!result) throw new Error(firebase.state().lastError || 'Firebase sync failed.');
    return { ok: true, ...result };
  });

  ipcMain.handle('backup:export', async () => {
    requireUnlocked();
    const stamp = new Date().toISOString().slice(0, 10);
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Export account list backup',
      defaultPath: 'multi-account-manager-backup-' + stamp + '.json',
      filters: [{ name: 'Backup JSON', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return { ok: false, canceled: true };
    const backup = buildBackup(store.listAccounts(), store.listTombstones(), store.getSettings());
    fs.writeFileSync(result.filePath, JSON.stringify(backup, null, 2), 'utf8');
    return { ok: true, path: result.filePath, count: backup.accounts.length };
  });
  ipcMain.handle('backup:import', async () => {
    requireUnlocked();
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Import account list backup',
      filters: [{ name: 'Backup JSON', extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (result.canceled || !result.filePaths[0]) return { ok: false, canceled: true };
    const raw = fs.readFileSync(result.filePaths[0], 'utf8');
    const summary = importBackup(store, raw);
    for (const id of summary.removedIds) destroyView(id);
    autoSync(); sendState();
    return { ok: true, ...summary };
  });

  ipcMain.handle('update:check', async () => {
    requireUnlocked();
    return runUpdateCheck(true);
  });

  ipcMain.handle('update:install', async () => {
    requireUnlocked();
    if (!pendingUpdate || !pendingUpdate.downloadUrl) {
      throw new Error('No update download is available. Check for updates first.');
    }
    if (updateBusy) throw new Error('An update is already in progress.');
    updateBusy = true;
    try {
      const safeName = path.basename(pendingUpdate.fileName || 'Multi-Account-Manager-Setup.exe')
        .replace(/[^A-Za-z0-9._-]/g, '_');
      const dest = path.join(app.getPath('temp'), 'MultiAccountManagerUpdate', safeName);
      let lastPercent = -1;
      await downloadFile(pendingUpdate.downloadUrl, dest, (received, total) => {
        const percent = total > 0 ? Math.floor((received / total) * 100) : -1;
        if (percent !== lastPercent) {
          lastPercent = percent;
          sendUpdate({ status: 'downloading', version: pendingUpdate.latestVersion, percent });
        }
      });
      sendUpdate({ status: 'installing', version: pendingUpdate.latestVersion });
      const openError = await shell.openPath(dest);
      if (openError) throw new Error('Could not start the installer: ' + openError);
      // Quit so the installer can overwrite the running app. Account data
      // and sessions are in userData and are kept by installing over.
      setTimeout(() => app.quit(), 800);
      return { ok: true };
    } catch (err) {
      sendUpdate({ status: 'error', message: String((err && err.message) || err) });
      throw err;
    } finally {
      updateBusy = false;
    }
  });

  const activeWebContents = () => {
    requireUnlocked();
    const entry = activeAccountId ? accountViews.get(activeAccountId) : null;
    return entry ? entry.view.webContents : null;
  };

  ipcMain.handle('nav:back', () => {
    const wc = activeWebContents();
    if (wc && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
  });
  ipcMain.handle('nav:forward', () => {
    const wc = activeWebContents();
    if (wc && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
  });
  ipcMain.handle('nav:reload', () => {
    const wc = activeWebContents();
    if (wc) wc.reload();
  });
  ipcMain.handle('nav:home', () => {
    const wc = activeWebContents();
    const account = activeAccountId ? store.getAccount(activeAccountId) : null;
    if (wc && account) wc.loadURL(account.startUrl);
  });
  ipcMain.handle('nav:openExternal', () => {
    const entry = activeAccountId ? accountViews.get(activeAccountId) : null;
    const url = entry ? entry.view.webContents.getURL() : '';
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 920,
    minHeight: 560,
    title: 'Multi Account Manager',
    autoHideMenuBar: true,
    backgroundColor: '#0f172a',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.on('resize', layoutActiveView);
  mainWindow.webContents.on('did-finish-load', sendState);
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (handleShortcut(input)) event.preventDefault();
  });
  mainWindow.on('closed', () => {
    flushUsageTime(); activeSince = 0;
    mainWindow = null;
    accountViews.clear();
  });
}

app.whenReady().then(() => {
  store = new Store(app.getPath('userData'));
  firebase = new FirebaseSync({
    dir: app.getPath('userData'),
    // Encrypt the stored refresh token with the OS keychain when possible.
    encrypt: safeStorage.isEncryptionAvailable()
      ? (value) => safeStorage.encryptString(value).toString('base64') : null,
    decrypt: safeStorage.isEncryptionAvailable()
      ? (value) => safeStorage.decryptString(Buffer.from(value, 'base64')) : null,
  });
  nativeTheme.themeSource = store.getSettings().theme;
  unlocked = !store.hasPin();
  registerIpc();
  if (unlocked) autoSync();
  createWindow();
  if (unlocked) scheduleStartupUpdateCheck();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
