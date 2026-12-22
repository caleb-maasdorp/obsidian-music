/**
 * Obsidian Music – Electron preload script.
 *
 * Bridges:
 *   • System tray commands (play/pause, next, quit) to the renderer.
 *   • A CORS‑free fetch for on‑device resolvers (SoundCloud, Audiomack,
 *     YouTube/Piped/Invidious, iTunes, LRCLIB).
 *
 * contextIsolation is enabled, so the renderer must use window.electronAPI
 * to interact with these capabilities.
 */

const { contextBridge, ipcRenderer } = require('electron');

// ---------------------------------------------------------------------------
// Renderer‑facing API (exposed as window.electronAPI)
// ---------------------------------------------------------------------------

const electronAPI = {
  /** Tray IPC channels. */
  onTrayPlayPause(cb: (payload: unknown) => void): void {
    ipcRenderer.on('tray:play-pause', (_event, payload) => cb(payload));
  },
  onTrayNext(cb: (payload: unknown) => void): void {
    ipcRenderer.on('tray:next', (_event, payload) => cb(payload));
  },
  onAudioPlayPause(cb: (payload: unknown) => void): void {
    ipcRenderer.on('audio:play-pause', (_event, payload) => cb(payload));
  },
  onAudioNext(cb: (payload: unknown) => void): void {
    ipcRenderer.on('audio:next', (_event, payload) => cb(payload));
  },

  /**
   * CORS‑free fetch – the main process handles the actual HTTP request,
   * bypassing browser CORS restrictions.
   *
   * @param url  The full URL to fetch (must be https).
   * @param init FetchInit (method, headers, body).
   * @returns {Promise<{ ok, status, headers, text, json, arrayBuffer }> }
   */
  async netFetch(
    url: string,
    init?: {
      method?: string;
      headers?: Record<string, string>;
      body?: string;
    }
  ): Promise<{
    ok: boolean;
    status: number;
    text: () => Promise<string>;
    json: () => Promise<unknown>;
    arrayBuffer: () => Promise<ArrayBuffer>;
  }> {
    return new Promise(async (resolve) => {
      try {
        const resp = await ipcRenderer.invoke('net:fetch', url, init);
        resolve(resp);
      } catch (err) {
        resolve({
          ok: false,
          status: 0,
          text: async () => String(err),
          json: async () => ({}),
          arrayBuffer: async () => new ArrayBuffer(0),
        });
      }
    });
  },
};

contextBridge.exposeInMainWorld('electronAPI', electronAPI);
