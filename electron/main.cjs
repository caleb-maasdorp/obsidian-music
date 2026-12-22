/**
 * Obsidian Music – Electron main process.
 *
 * Runs the compiled Express+ffmpeg server (server/dist/index.js)
 * silently on a free local port and loads the client/dist UI.
 *
 * - Dark window (#09090B), autoHideMenuBar.
 * - System Tray (Play/Pause, Next, Show, Quit).
 * - electron-updater GitHub Releases auto-update.
 */

const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  ipcMain,
  shell,
  net,
  nativeTheme,
} = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const os = require('os');
const { AutoUpdater } = require('electron-updater');

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const DARK_BG = '#09090B';
const APP_NAME = 'Obsidian Music';
const CLIENT_DIST = path.resolve(__dirname, '..', 'client', 'dist');

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let mainWindow = null;
let tray = null;
let serverProcess = null;
let serverPort = 0;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Find a free TCP port by binding a server to port 0. */
async function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close();
      resolve(port);
    });
    srv.on('error', reject);
  });
}

/** Start the compiled Express+ffmpeg server silently on the given port. */
async function startServer(): Promise<number> {
  const port = await findFreePort();

  // Set PORT and HOST so the compiled server binds to our chosen port.
  process.env.PORT = String(port);
  process.env.HOST = '127.0.0.1';
  // Point the server at the client dist so it can serve the SPA fallback.
  process.env.OBSIDIAN_STATIC_DIR = CLIENT_DIST;

  // The server is ESM; use dynamic import.
  const serverModule = await import(
    path.resolve(__dirname, '..', 'server', 'dist', 'index.js')
  );

  // server/index.ts exports an `App` function or sets up `express()` at
  // import time.  In the compiled ESM layout the module side‑effects run
  // on import, so after `await import` the server is already listening.
  // If the module exports a `startServer` function, call it explicitly.
  if (typeof serverModule.startServer === 'function') {
    await serverModule.startServer();
  }

  // Give the server a moment to finish binding.
  await new Promise((r) => setTimeout(r, 500));

  return port;
}

/** Build the system tray context menu. */
function buildTrayMenu(): Menu {
  return Menu.buildFromTemplate([
    { label: 'Play / Pause', click: () => ipcToRenderer('tray:play-pause') },
    { label: 'Next', click: () => ipcToRenderer('tray:next') },
    { label: 'Show Window', click: () => { if (mainWindow) mainWindow.show(); } },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => {
        app.quit();
      },
    },
  ]);
}

/** Send an IPC command to the main window (forwarded by preload.cjs). */
function ipcToRenderer(channel: string): void {
  mainWindow?.webContents.send(channel);
}

/** Create and show the main BrowserWindow. */
function createWindow(): void {
  nativeTheme.themeSource = 'dark';

  const display = app.getSystemMenu() ?? null; // keep TS happy

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 640,
    minHeight: 480,
    backgroundColor: DARK_BG,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // Load the client/dist index.html.
  const indexHtml = path.join(CLIENT_DIST, 'index.html');
  if (fs.existsSync(indexHtml)) {
    mainWindow.loadFile(indexHtml);
  } else {
    mainWindow.loadURL(`http://127.0.0.1:${serverPort}/`);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

/** Create the system tray icon. */
function createTray(): void {
  const icon = path.join(CLIENT_DIST, 'favicon.ico');
  tray = new Tray(icon);
  tray.setToolTip(APP_NAME);
  tray.setContextMenu(buildTrayMenu());
}

/** IPC handlers from the renderer (tray commands, etc.). */
function registerIpcHandlers(): void {
  ipcMain.on('tray:play-pause', () => {
    ipcToRenderer('audio:play-pause');
  });
  ipcMain.on('tray:next', () => {
    ipcToRenderer('audio:next');
  });
}

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------

app.whenReady().then(async () => {
  try {
    serverPort = await startServer();
  } catch (err) {
    console.error('[Obsidian Music] Failed to start server:', err);
  }

  registerIpcHandlers();
  createWindow();
  createTray();

  // Auto‑update: check for new versions on GitHub Releases.
  AutoUpdater.autoDownload = true;
  AutoUpdater.checkForUpdatesAndNotify();
});

app.on('window-all-closed', () => {
  // Keep running on tray (macOS behaviour).
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (mainWindow === null) createWindow();
});
