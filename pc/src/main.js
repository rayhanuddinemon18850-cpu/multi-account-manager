'use strict';

// Multi Account Manager (PC) — a multi-login browser.
// Every account gets its own isolated, persistent Electron session
// partition (persist:acct-<id>) and its own WebContentsView, so each
// account stays logged in independently and switching accounts never
// logs another account out. No passwords are stored by the app.

const { app, BrowserWindow, WebContentsView, ipcMain, session, shell, dialog, nativeTheme } = require('electron');
const path = require('path');
const { Store } = require('./store');
const { PRESETS } = require('./presets');
const { syncWithFolder } = require('./sync');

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
    sync: store.getSyncState(),
    presets: PRESETS,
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
  const refreshNav = () => {
    entry.url = wc.getURL() || entry.url;
    entry.canGoBack = wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack();
    entry.canGoForward = wc.navigationHistory ? wc.navigationHistory.canGoForward() : wc.canGoForward();
    if (activeAccountId === account.id) sendState();
  };
  wc.on('did-navigate', refreshNav);
  wc.on('did-navigate-in-page', refreshNav);
  wc.on('did-start-loading', () => { entry.loading = true; refreshNav(); });
  wc.on('did-stop-loading', () => { entry.loading = false; refreshNav(); });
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

function destroyView(accountId) {
  const entry = accountViews.get(accountId);
  if (!entry) return;
  try { mainWindow.contentView.removeChildView(entry.view); } catch (_) {}
  try { entry.view.webContents.close(); } catch (_) {}
  accountViews.delete(accountId);
  if (activeAccountId === accountId) activeAccountId = null;
}

function requireUnlocked() {
  if (!unlocked) throw new Error('App is locked.');
}

// Drive-folder sync: account list only (see sync.js). Never throws into
// add/edit/delete — a missing/unmounted Drive folder records an error in
// the sidebar instead of blocking local work.
function autoSync() {
  const { folder } = store.getSyncState();
  if (!folder) return null;
  try {
    const result = syncWithFolder(store, folder);
    for (const id of result.removedIds) destroyView(id);
    if (activeAccountId && !store.getAccount(activeAccountId)) activeAccountId = null;
    store.setSyncResult({ lastSyncAt: result.syncedAt, lastSyncError: '' });
    layoutActiveView();
    return result;
  } catch (err) {
    store.setSyncResult({ lastSyncError: String(err.message || err) });
    return null;
  }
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
    autoSync();
    sendState();
    return account;
  });

  ipcMain.handle('app:lock', () => {
    if (store.hasPin()) {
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
    const account = store.getAccount(id);
    if (!account) throw new Error('Account not found.');
    ensureView(account);
    activeAccountId = id;
    store.touchAccount(id); // local last-used for "recent" sort; not synced
    layoutActiveView();
    sendState();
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
    layoutActiveView();
    sendState();
    return { ok: true };
  });

  // Pick the Google Drive synced folder (separate folder for this app).
  // No OAuth/client secret: Drive for Desktop does the actual syncing.
  ipcMain.handle('sync:chooseFolder', async () => {
    requireUnlocked();
    dialogOpen = true;
    layoutActiveView();
    try {
      const result = await dialog.showOpenDialog(mainWindow, {
        title: 'Choose Google Drive sync folder for Multi Account Manager',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (result.canceled || !result.filePaths.length) return { ok: false, canceled: true };
      store.setSyncFolder(result.filePaths[0]);
      const synced = autoSync();
      sendState();
      return { ok: Boolean(synced), folder: result.filePaths[0], sync: store.getSyncState() };
    } finally {
      dialogOpen = false;
      layoutActiveView();
    }
  });

  ipcMain.handle('sync:now', () => {
    requireUnlocked();
    const { folder } = store.getSyncState();
    if (!folder) throw new Error('Choose a Google Drive sync folder first.');
    const result = autoSync();
    sendState();
    if (!result) throw new Error(store.getSyncState().lastSyncError || 'Sync failed.');
    return { ok: true, ...result, sync: store.getSyncState() };
  });

  ipcMain.handle('sync:clearFolder', () => {
    requireUnlocked();
    store.setSyncFolder('');
    store.setSyncResult({ lastSyncError: '' });
    sendState();
    return { ok: true };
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
  mainWindow.on('closed', () => {
    mainWindow = null;
    accountViews.clear();
  });
}

app.whenReady().then(() => {
  store = new Store(app.getPath('userData'));
  nativeTheme.themeSource = store.getSettings().theme;
  unlocked = !store.hasPin();
  registerIpc();
  if (unlocked) autoSync();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
