import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { initAudioEngine } from './audio/engine';
import { useStore } from './store';
import './index.css';

const container = document.getElementById('root');
if (!container) {
  throw new Error('Root element #root was not found in index.html');
}

// The engine is a singleton that subscribes to the store; it loads any persisted
// current track (paused) so the player is ready before React renders.
initAudioEngine();

// Electron system-tray commands forwarded by the preload script.
window.addEventListener('message', (event: MessageEvent) => {
  const data = event.data as { source?: unknown; action?: unknown } | null;
  if (!data || data.source !== 'obsidian-tray') return;
  if (data.action === 'play-pause') useStore.getState().togglePlay();
  else if (data.action === 'next') useStore.getState().next();
});

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Register the hand-written service worker for offline app-shell support (production builds only,
// so `npm run dev` never serves stale cached modules).
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((error: unknown) => {
      console.warn('[pwa] Service worker registration failed:', error);
    });
  });
}
