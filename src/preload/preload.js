'use strict';
// The only bridge between the window and the rest of the app.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const invoke = (ch) => (...args) => ipcRenderer.invoke(ch, ...args);

contextBridge.exposeInMainWorld('pdfbot', {
  pick: invoke('files:pick'),
  openPaths: invoke('files:openPaths'),
  openRecent: invoke('files:openRecent'),
  pending: invoke('files:pending'),
  save: invoke('files:save'),
  saveAs: invoke('files:saveAs'),
  exportFile: invoke('files:export'),
  saveMany: invoke('files:saveMany'),
  showInFolder: invoke('files:showInFolder'),
  showDir: invoke('files:showDir'),
  recent: invoke('recent:list'),
  updateRecent: invoke('recent:update'),
  setFav: invoke('recent:setFav'),
  setThumb: invoke('recent:thumb'),
  removeRecent: invoke('recent:remove'),
  clearRecent: invoke('recent:clear'),
  fonts: invoke('fonts:list'),
  font: invoke('fonts:get'),
  signatures: invoke('signatures:list'),
  addSignature: invoke('signatures:add'),
  removeSignature: invoke('signatures:remove'),
  getSettings: invoke('settings:get'),
  setSettings: invoke('settings:set'),
  getKey: invoke('key:get'),
  setKey: invoke('key:set'),
  linkedKey: invoke('key:linked'),
  plus: invoke('plus:get'),
  info: invoke('app:info'),
  openDataDir: invoke('app:openDataDir'),
  openUrl: invoke('app:openUrl'),
  openDocLink: invoke('app:openDocLink'),
  log: invoke('app:log'),
  setDirty: invoke('app:setDirty'),
  recoveryPut: invoke('recovery:put'),
  recoveryDrop: invoke('recovery:drop'),
  recoveryList: invoke('recovery:list'),
  recoveryLoad: invoke('recovery:load'),
  recoveryClear: invoke('recovery:clear'),
  print: invoke('print:pages'),
  pathForFile: (file) => webUtils.getPathForFile(file),
  on: (channel, fn) => {
    if (!['open:files', 'key:linked'].includes(channel)) return () => {};
    const listener = (_e, payload) => fn(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
});
