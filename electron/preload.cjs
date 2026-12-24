/**
 * Obsidian Music – Electron preload script.
 *
 * Bridges:
 *   - CORS-free HTTPS fetch from the main process (`netFetch`) for the
 *     on-device resolvers (SoundCloud, Audiomack, YouTube, iTunes, LRCLIB).
 *   - System tray commands forwarded to the renderer.
 *
 * contextIsolation is enabled, so the renderer uses window.electronAPI.
 */

const { contextBridge, ipcRenderer } = require('electron');

// Forward tray commands into the page via window.postMessage so the store
// can toggle playback without the UI needing direct tray wiring.
ipcRenderer.on('tray:play-pause', () => {
  window.postMessage({ source: 'obsidian-tray', action: 'play-pause' }, '*');
});
ipcRenderer.on('tray:next', () => {
  window.postMessage({ source: 'obsidian-tray', action: 'next' }, '*');
});

const electronAPI = {
  onTrayPlayPause(cb) {
    ipcRenderer.on('tray:play-pause', (_event, payload) => cb(payload));
  },
  onTrayNext(cb) {
    ipcRenderer.on('tray:next', (_event, payload) => cb(payload));
  },

  /**
   * CORS-free fetch executed in the Electron main process. HTTPS only.
   * Returns { ok, status, headers, text, dataBase64 }.
   */
  async netFetch(url, init) {
    try {
      return await ipcRenderer.invoke('net:fetch', url, init);
    } catch (error) {
      return {
        ok: false,
        status: 0,
        headers: {},
        text: error instanceof Error ? error.message : String(error),
      };
    }
  },
};

contextBridge.exposeInMainWorld('electronAPI', electronAPI);
