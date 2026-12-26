'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getState: () => ipcRenderer.invoke('state:get'),
  onState: (callback) => ipcRenderer.on('state', (_e, state) => callback(state)),
  unlock: (pin) => ipcRenderer.invoke('pin:unlock', pin),
  setPin: (currentPin, newPin) => ipcRenderer.invoke('pin:set', { currentPin, newPin }),
  removePin: (currentPin) => ipcRenderer.invoke('pin:remove', { currentPin }),
  lock: () => ipcRenderer.invoke('app:lock'),
  setDialogOpen: (open) => ipcRenderer.invoke('ui:dialog', open),
  addAccount: (input) => ipcRenderer.invoke('accounts:add', input),
  updateAccount: (id, input) => ipcRenderer.invoke('accounts:update', { id, input }),
  deleteAccount: (id) => ipcRenderer.invoke('accounts:delete', id),
  togglePin: (id) => ipcRenderer.invoke('accounts:togglePin', id),
  toggleWorking: (id) => ipcRenderer.invoke('accounts:toggleWorking', id),
  updateSettings: (partial) => ipcRenderer.invoke('settings:update', partial),
  activateAccount: (id) => ipcRenderer.invoke('accounts:activate', id),
  clearSession: (id) => ipcRenderer.invoke('accounts:clearSession', id),
  chooseSyncFolder: () => ipcRenderer.invoke('sync:chooseFolder'),
  syncNow: () => ipcRenderer.invoke('sync:now'),
  clearSyncFolder: () => ipcRenderer.invoke('sync:clearFolder'),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdate: (callback) => ipcRenderer.on('update', (_e, info) => callback(info)),
  back: () => ipcRenderer.invoke('nav:back'),
  forward: () => ipcRenderer.invoke('nav:forward'),
  reload: () => ipcRenderer.invoke('nav:reload'),
  home: () => ipcRenderer.invoke('nav:home'),
  openExternal: () => ipcRenderer.invoke('nav:openExternal'),
});
