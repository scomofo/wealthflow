const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');

test.each(['win32', 'darwin'])('closes the database after final sync on %s', async platform => {
  const app = new EventEmitter();
  const database = { init: jest.fn(), close: jest.fn() };
  const release = {};
  const finalUpload = new Promise(resolve => { release.upload = resolve; });
  const coordinator = {
    start: async () => {},
    stop: jest.fn(async () => {
      expect(database.close).not.toHaveBeenCalled();
      await finalUpload;
    }),
  };
  const windowOpened = jest.fn();
  class BrowserWindow extends EventEmitter {
    constructor() { super(); windowOpened(); }
    loadFile() {}
    static getAllWindows() { return []; }
  }
  app.requestSingleInstanceLock = () => true;
  app.whenReady = () => Promise.resolve();
  app.getPath = () => '.';
  app.quit = () => app.emit('before-quit', { preventDefault() {} });
  const dependencies = {
    electron: { app, BrowserWindow, ipcMain: new EventEmitter() },
    path,
    './logger': { logger: { init() {}, info() {}, warn() {}, error() {} } },
    './database': { WealthFlowDatabase: function () { return database; } },
    './validated-database': { createValidatedDatabase: value => value },
    './ipc-handlers': { registerIpcHandlers() {} },
    './ai-service': { AiService: class { init() {} destroy() {} } },
    './sync-runtime': { createSyncRuntime: () => ({ coordinator, config: {} }) },
  };
  vm.runInNewContext(source, { require: name => dependencies[name], process: { platform }, __dirname });
  await new Promise(resolve => setImmediate(resolve));
  app.emit('window-all-closed');
  if (platform === 'darwin') {
    expect(coordinator.stop).not.toHaveBeenCalled();
    app.emit('activate');
    expect(windowOpened).toHaveBeenCalledTimes(2);
    app.quit();
  }
  expect(coordinator.stop).toHaveBeenCalledTimes(1);
  expect(database.close).not.toHaveBeenCalled();
  release.upload();
  await new Promise(resolve => setImmediate(resolve));
  expect(database.close).toHaveBeenCalledTimes(1);
});
