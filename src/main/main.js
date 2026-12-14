const { app, BrowserWindow, dialog, ipcMain } = require('electron');
const path = require('path');
const { logger } = require('./logger');

let mainWindow;
let database;
let aiService;
let syncCoordinator;
let syncShuttingDown = false;
let shutdownComplete = false;

// Two instances writing to the same sql.js-backed wealthflow.db would silently
// clobber each other (last save wins), so only one instance may run at a time.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#0b0c11',
      symbolColor: '#76757a',
      height: 36,
    },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    backgroundColor: '#08090d',
    show: true,
  });

  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  // app.quit() above does not synchronously prevent whenReady() from
  // resolving, so this guard is what actually stops a second instance
  // from initializing its own database/window before it exits.
  if (!gotSingleInstanceLock) return;

  logger.init('info');
  logger.info('WealthFlow starting');

  const { WealthFlowDatabase } = require('./database');
  const { createValidatedDatabase } = require('./validated-database');
  const { registerIpcHandlers } = require('./ipc-handlers');
  const { AiService } = require('./ai-service');

  try {
    database = new WealthFlowDatabase();
    await database.init();
    logger.info('Database initialized');
  } catch (err) {
    logger.error('Database initialization failed', { error: err.message, stack: err.stack });
    dialog.showErrorBox(
      'WealthFlow - Database Error',
      `Failed to initialize the database:\n\n${err.message}\n\nThe application will now close.`
    );
    app.quit();
    return;
  }

  aiService = new AiService();
  aiService.init();
  logger.info('AI service initialized');

  // Renderer logging IPC
  ipcMain.on('log:renderer', (_, level, message, data, source) => {
    const prefix = source ? `[renderer:${source}]` : '[renderer]';
    logger[level] ? logger[level](`${prefix} ${message}`, data) : logger.info(`${prefix} ${message}`, data);
  });

  // All database calls reachable through IPC go through a validation proxy.
  // The original database instance remains owned here for lifecycle/close.
  registerIpcHandlers(createValidatedDatabase(database), aiService);
  createWindow();
  try {
    const { createSyncRuntime } = require('./sync-runtime');
    const runtime = createSyncRuntime({
      database,
      userDataPath: app.getPath('userData'),
      onState: (state) => logger.info('Cloud sync state', { state: state.state, action: state.action, reason: state.reason }),
    });
    if (runtime) {
      syncCoordinator = runtime.coordinator;
      void syncCoordinator.start().catch((error) => logger.warn('Startup cloud sync failed', { error: error.message }));
      logger.info('Cloud sync configured', runtime.config);
    }
  } catch (error) {
    logger.error('Cloud sync configuration failed', { error: error.message });
  }
  logger.info('Application ready');

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', (event) => {
  if (shutdownComplete || !database) return;
  event.preventDefault();
  if (syncShuttingDown) return;
  syncShuttingDown = true;
  void (async () => {
    try {
      await syncCoordinator?.stop();
    } catch (error) {
      logger.warn('Shutdown cloud sync failed', { error: error.message });
    }
    try {
      aiService?.destroy();
    } catch (error) {
      logger.warn('Could not stop the AI service', { error: error.message });
    }
    try {
      database.close();
    } catch (error) {
      logger.error('Could not close the database', { error: error.message });
    }
    shutdownComplete = true;
    logger.info('WealthFlow shutting down');
    app.quit();
  })();
});
