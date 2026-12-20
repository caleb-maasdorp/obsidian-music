import { useCallback, useEffect, useState } from 'react';
import { getErrorMessage } from '../api/base';
import { useStore } from '../store';
import type { Track } from '../types';
import { cacheTrackOffline, downloadTrackFile } from '../utils/downloads';

/** Downloads a single track with embedded ID3 tags and reports progress via toast. */
export function useDownloadTrack() {
  const [busyId, setBusyId] = useState<string | null>(null);
  const notify = useStore((state) => state.notify);

  const download = useCallback(
    async (track: Track) => {
      setBusyId(track.id);
      try {
        const fileName = await downloadTrackFile(track);
        notify(`Downloaded ${fileName}`, 'success');
      } catch (error) {
        notify(getErrorMessage(error), 'error');
      } finally {
        setBusyId(null);
      }
    },
    [notify],
  );

  return { busyId, download };
}

/** Caches a remote track's audio in IndexedDB for offline playback. */
export function useOfflineCacheTrack() {
  const [busyId, setBusyId] = useState<string | null>(null);
  const notify = useStore((state) => state.notify);

  const cache = useCallback(
    async (track: Track) => {
      if (track.source === 'local-device' || track.offline) {
        notify('This track is already available offline.', 'info');
        return;
      }
      setBusyId(track.id);
      try {
        await cacheTrackOffline(track);
        useStore.getState().updateTrack(track.id, { offline: true });
        notify(`"${track.title}" is now available offline.`, 'success');
      } catch (error) {
        notify(getErrorMessage(error), 'error');
      } finally {
        setBusyId(null);
      }
    },
    [notify],
  );

  return { busyId, cache };
}

/**
 * Keeps the `--app-height` CSS variable in sync with the real visible viewport.
 * iOS 15.8 Safari does not support `dvh` units, and 100vh includes the collapsing toolbar.
 */
export function useAppHeight(): void {
  useEffect(() => {
    const update = () => {
      const height = window.visualViewport ? window.visualViewport.height : window.innerHeight;
      document.documentElement.style.setProperty('--app-height', `${Math.round(height)}px`);
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    // iOS Safari fires `scroll` on the visual viewport (not `resize`) when the
    // URL bar shows/hides; without this the cached height goes stale and the
    // full-screen player clips the header or overflows the bottom controls.
    window.visualViewport?.addEventListener('resize', update);
    window.visualViewport?.addEventListener('scroll', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
      window.visualViewport?.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('scroll', update);
    };
  }, []);
}

/** Tracks online/offline status for the top bar indicator. */
export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  useEffect(() => {
    const goOnline = () => setOnline(true);
    const goOffline = () => setOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);
  return online;
}
