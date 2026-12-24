/**
 * Obsidian Music – Electron main process.
 *
 * Runs the compiled Express+ffmpeg server (server/dist/index.js)
 * silently on a free local port and loads the client UI from it over HTTP.
 * All network access from the renderer can also go through the main process
 * via the `net:fetch` IPC bridge (no CORS, HTTPS-only).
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
  nativeImage,
} = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const { pathToFileURL } = require('url');
const LOG_FILE = path.join(os.tmpdir(), 'obsidian-main.log');
function writeLog(message) {
  try {
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${message}\n`);
  } catch {
    // Logging is best-effort.
  }
}
process.on('uncaughtException', (error) => {
  writeLog(`uncaughtException: ${error && error.stack ? error.stack : error}`);
});
process.on('unhandledRejection', (error) => {
  writeLog(`unhandledRejection: ${error && error.stack ? error.stack : error}`);
});
let autoUpdater;
try {
  ({ autoUpdater } = require('electron-updater'));
} catch (error) {
  writeLog(`require electron-updater failed: ${error && error.stack ? error.stack : error}`);
  throw error;
}

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const DARK_BG = '#09090B';
const APP_NAME = 'Obsidian Music';
const IS_DEV = !app.isPackaged;

// In packaged builds the server (with its node_modules and native ffmpeg
// binary) and the static UI live beside app.asar in process.resourcesPath.
const RESOURCE_ROOT = IS_DEV ? path.resolve(__dirname, '..') : process.resourcesPath;
const CLIENT_DIST = path.join(RESOURCE_ROOT, 'client', 'dist');
const SERVER_ENTRY = path.join(RESOURCE_ROOT, 'server', 'dist', 'index.js');
const LOCAL_HOST = '127.0.0.1';

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let mainWindow = null;
let tray = null;
let serverPort = 0;
let isQuitting = false;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Find a free TCP port on the loopback interface. */
function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.once('error', reject);
    srv.listen(0, LOCAL_HOST, () => {
      const address = srv.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      srv.close(() => (port ? resolve(port) : reject(new Error('Could not allocate a local port'))));
    });
  });
}

/** Poll /api/health until the compiled server is listening. */
function waitForServer(port, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const req = http.get(
        { host: LOCAL_HOST, port, path: '/api/health', timeout: 1500 },
        (res) => {
          res.resume();
          if (res.statusCode && res.statusCode < 500) {
            resolve();
            return;
          }
          retry();
        },
      );
      req.on('timeout', () => req.destroy());
      req.on('error', retry);
    };
    const retry = () => {
      if (Date.now() > deadline) {
        reject(new Error('The embedded Obsidian server did not start in time.'));
        return;
      }
      setTimeout(attempt, 150);
    };
    attempt();
  });
}

/** Start the compiled Express+ffmpeg server silently on a free local port. */
async function startServer() {
  const port = await findFreePort();
  const dataDir = app.getPath('userData');

  try {
    fs.mkdirSync(dataDir, { recursive: true });
  } catch {
    // Best effort – the server will also create its data directory lazily.
  }

  // Set PORT and HOST so the compiled server binds to our chosen port.
  process.env.PORT = String(port);
  process.env.HOST = LOCAL_HOST;
  // Point the server at the bundled client dist so it can serve the SPA.
  process.env.OBSIDIAN_STATIC_DIR = CLIENT_DIST;
  // Keep mutable server state (sync sessions, caches) in the user data dir.
  process.env.OBSIDIAN_DATA_DIR = dataDir;

  if (!fs.existsSync(SERVER_ENTRY)) {
    throw new Error(`Compiled server not found at ${SERVER_ENTRY}`);
  }

  // The server is ESM; import it via a file URL (required on Windows).
  writeLog(`starting server: ${SERVER_ENTRY} port=${port}`);
  await import(pathToFileURL(SERVER_ENTRY).href);
  await waitForServer(port);
  writeLog(`server ready on port ${port}`);
  return port;
}

function showMainWindow() {
  if (!mainWindow) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function sendTrayCommand(action) {
  if (!mainWindow) return;
  mainWindow.webContents.send(`tray:${action}`);
}

/** Build the system tray context menu. */
function buildTrayMenu() {
  return Menu.buildFromTemplate([
    { label: 'Play / Pause', click: () => sendTrayCommand('play-pause') },
    { label: 'Next', click: () => sendTrayCommand('next') },
    { type: 'separator' },
    { label: 'Show Window', click: () => showMainWindow() },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
}

/** Create the system tray icon. */
function createTray() {
  const candidates = ['icons/icon-512.png', 'icons/icon-192.png', 'icons/apple-touch-icon.png'];
  let image = nativeImage.createEmpty();
  for (const rel of candidates) {
    const candidate = path.join(CLIENT_DIST, rel);
    if (!fs.existsSync(candidate)) continue;
    const loaded = nativeImage.createFromPath(candidate);
    if (!loaded.isEmpty()) {
      image = loaded.resize({ width: 16, height: 16 });
      break;
    }
  }
  try {
    tray = new Tray(image);
  } catch (error) {
    console.warn('[Obsidian Music] Could not create tray icon:', error);
    return;
  }
  tray.setToolTip(APP_NAME);
  tray.setContextMenu(buildTrayMenu());
  tray.on('click', () => showMainWindow());
  tray.on('double-click', () => showMainWindow());
}

function errorPageHtml(message) {
  const escaped = String(message || 'Unknown error')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${APP_NAME}</title></head><body style="margin:0;background:${DARK_BG};color:#e4e4e7;font-family:Segoe UI,system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh"><div style="max-width:560px;padding:32px;text-align:center"><h1 style="font-size:20px;margin:0 0 12px">${APP_NAME} could not start</h1><p style="color:#a1a1aa;font-size:14px;line-height:1.6;margin:0">${escaped}</p></div></body></html>`;
}

/** Create and show the main BrowserWindow. */
function createWindow() {
  nativeTheme.themeSource = 'dark';

  const iconPath = path.join(CLIENT_DIST, 'icons', 'icon-512.png');
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 640,
    minHeight: 480,
    backgroundColor: DARK_BG,
    autoHideMenuBar: true,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // Load the UI from the embedded HTTP server so relative /api routes,
  // service worker registration and range requests work normally.
  if (serverPort > 0) {
    void mainWindow.loadURL(`http://${LOCAL_HOST}:${serverPort}/`);
  } else {
    void mainWindow.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(errorPageHtml('The embedded API server failed to start.'))}`,
    );
  }

  // Open external links in the system browser instead of inside the app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  // Closing the window keeps the app (and music) running in the system tray.
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

/** IPC handlers (CORS-free HTTPS fetch used by the on-device resolvers). */
function registerIpcHandlers() {
  ipcMain.handle('net:fetch', async (_event, rawUrl, rawInit) => {
    const init = rawInit && typeof rawInit === 'object' ? rawInit : {};
    try {
      const parsed = new URL(String(rawUrl));
      if (parsed.protocol !== 'https:') {
        return { ok: false, status: 0, headers: {}, text: 'Only HTTPS requests are allowed' };
      }
      const method = String(init.method || 'GET').toUpperCase();
      const headers = init.headers && typeof init.headers === 'object' ? init.headers : {};
      const options = { method, headers, redirect: 'follow' };
      if (method !== 'GET' && method !== 'HEAD' && init.body != null) {
        options.body = typeof init.body === 'string' ? init.body : JSON.stringify(init.body);
      }
      const response = await net.fetch(parsed.toString(), options);
      const responseHeaders = {};
      response.headers.forEach((value, key) => {
        responseHeaders[key.toLowerCase()] = value;
      });
      if (init.responseType === 'base64') {
        const buffer = Buffer.from(await response.arrayBuffer());
        return {
          ok: response.ok,
          status: response.status,
          headers: responseHeaders,
          text: '',
          dataBase64: buffer.toString('base64'),
        };
      }
      const text = await response.text();
      return { ok: response.ok, status: response.status, headers: responseHeaders, text };
    } catch (error) {
      return {
        ok: false,
        status: 0,
        headers: {},
        text: error instanceof Error ? error.message : String(error),
      };
    }
  });
}

function setupAutoUpdater() {
  if (!app.isPackaged) return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('error', (error) => {
    console.warn('[Obsidian Music] Auto-update check failed:', error instanceof Error ? error.message : error);
  });
  // Allow pointing at a GitHub repo without rebuilding (owner/repo).
  const repo = (process.env.OBSIDIAN_UPDATE_REPO || '').trim();
  if (/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    const [owner, name] = repo.split('/');
    autoUpdater.setFeedURL({ provider: 'github', owner, repo: name });
  }
  setTimeout(() => {
    autoUpdater.checkForUpdatesAndNotify().catch(() => {
      // Offline or no publish config: ignore silently.
    });
  }, 4000);
}

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });

  app.whenReady().then(async () => {
    writeLog(`app ready packaged=${app.isPackaged} resources=${process.resourcesPath}`);
    registerIpcHandlers();

    try {
      serverPort = await startServer();
    } catch (error) {
      writeLog(`server start failed: ${error && error.stack ? error.stack : error}`);
      console.error('[Obsidian Music] Failed to start embedded server:', error);
      serverPort = 0;
    }

    createWindow();
    createTray();
    setupAutoUpdater();

    app.on('activate', () => {
      showMainWindow();
    });
  }).catch((error) => {
    writeLog(`whenReady failed: ${error && error.stack ? error.stack : error}`);
  });
}

app.on('before-quit', () => {
  isQuitting = true;
});

app.on('window-all-closed', () => {
  // Stay resident in the system tray until the user explicitly quits.
  if (isQuitting) app.quit();
});
