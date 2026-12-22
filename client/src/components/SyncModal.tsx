/**
 * Sync modal: QR pairing + manual 6-digit code entry for mobile/desktop sync.
 */
import { useCallback, useEffect, useState } from 'react';
import { Loader2, QrCode, RefreshCw, X } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { getErrorMessage } from '../api/base';
import {
  createSyncSession,
  isSyncCodeValid,
  pullSyncState,
  pushSyncState,
  collectClientState,
  type SyncSession,
  type SyncState,
} from '../api/sync';
import { useStore } from '../store';
import { savedAlbumToCatalogAlbum } from '../utils/savedAlbums';
import { normalizeListeningStats } from '../utils/stats';
import { loadTaste, mergeTaste } from '../utils/taste';

const MANUAL_MAX_ATTEMPTS = 3;

function applySyncToStore(state: SyncState): void {
  const store = useStore.getState();
  for (const id of state.likedSongs ?? []) {
    if (!store.likedIds.includes(id)) store.toggleLike(id);
  }
  for (const [id, playlist] of Object.entries(state.playlists ?? {})) {
    const existing = store.playlists.find((item) => item.id === id);
    if (existing) {
      const merged = Array.from(new Set([...existing.trackIds, ...playlist.trackIds]));
      store.updatePlaylist(id, { title: existing.title || playlist.title, trackIds: merged });
    } else {
      store.createPlaylist({
        title: playlist.title || 'Synced playlist',
        trackIds: playlist.trackIds ?? [],
        coverArt: undefined,
        source: 'manual',
      });
    }
  }
  if (state.followedArtists?.length) {
    mergeTaste(loadTaste(), { followedArtists: state.followedArtists });
  }
  for (const album of state.savedAlbums ?? []) {
    if (!album || typeof album.title !== 'string') continue;
    if (store.isAlbumSaved(album.id || album.title)) continue;
    store.toggleSaveAlbum({
      album: savedAlbumToCatalogAlbum(album),
      tracks: Array.isArray(album.tracks) ? album.tracks : [],
    });
  }
  if (state.stats) {
    store.mergeStats(normalizeListeningStats(state.stats));
  }
}

export function SyncModal({
  isOpen,
  setIsOpen,
  initialMode = 'show',
}: {
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
  initialMode?: 'show' | 'enter';
}) {
  const notify = useStore((state) => state.notify);

  const [session, setSession] = useState<SyncSession | null>(null);
  const [creating, setCreating] = useState(false);
  const [manualCode, setManualCode] = useState('');
  const [manualAttempts, setManualAttempts] = useState(0);
  const [pairingConfirmed, setPairingConfirmed] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [mode, setMode] = useState<'show' | 'enter'>('show');
  const [error, setError] = useState<string | null>(null);

  const currentClientState = useCallback((): SyncState => {
    const store = useStore.getState();
    const playlists: Record<string, { title: string; trackIds: string[] }> = {};
    for (const playlist of store.playlists) {
      playlists[playlist.id] = { title: playlist.title, trackIds: playlist.trackIds };
    }
    const taste = loadTaste();
    return collectClientState({
      likedTrackIds: store.likedIds,
      playlists,
      followedArtists: taste.followedArtists,
      listeningHistory: taste.listeningHistory,
      tasteDNA: {},
      savedAlbums: store.savedAlbums,
      stats: store.stats,
    });
  }, []);

  const startSession = useCallback(async () => {
    setCreating(true);
    setError(null);
    try {
      const created = await createSyncSession(currentClientState());
      setSession(created);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setCreating(false);
    }
  }, [currentClientState]);

  // Create a fresh pairing session whenever the modal opens (QR mode only -
  // "enter a code" needs no server session).
  useEffect(() => {
    if (!isOpen) return;
    setManualCode('');
    setManualAttempts(0);
    setPairingConfirmed(false);
    setError(null);
    setMode(initialMode);
    if (initialMode === 'show') void startSession();
  }, [isOpen, initialMode, startSession]);

  // Read ?pair=CODE from URL on mount (mobile deep link).
  useEffect(() => {
    const search = new URLSearchParams(window.location.search);
    const pair = search.get('pair');
    if (pair && /^\d{6}$/.test(pair)) {
      setManualCode(pair);
      setMode('enter');
    }
  }, []);

  const attemptPairing = useCallback(
    async (rawCode: string) => {
      const code = rawCode.trim();
      if (!/^\d{6}$/.test(code)) {
        setError('Invalid pairing code. Please use a 6-digit code.');
        return;
      }
      setSyncing(true);
      setError(null);
      try {
        const result = await pullSyncState(code);
        applySyncToStore(result.state);
        setManualCode(code);
        setPairingConfirmed(true);
        notify('Paired successfully! Sync is now active.', 'success');
        window.setTimeout(() => setIsOpen(false), 1500);
      } catch (err) {
        const nextAttempts = Math.min(manualAttempts + 1, MANUAL_MAX_ATTEMPTS);
        setManualAttempts(nextAttempts);
        setError(getErrorMessage(err) || 'Pairing failed. Check the code and try again.');
      } finally {
        setSyncing(false);
      }
    },
    [manualAttempts, notify, setIsOpen],
  );

  // Auto-pair when a full 6-digit code is typed.
  useEffect(() => {
    if (!isOpen || mode !== 'enter') return;
    const value = manualCode.trim();
    if (/^\d{6}$/.test(value) && !syncing && !pairingConfirmed) {
      void attemptPairing(value);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manualCode, mode, isOpen]);

  const handlePush = async () => {
    if (!session) return;
    setSyncing(true);
    setError(null);
    try {
      const result = await pushSyncState(session.code, session.token, currentClientState());
      applySyncToStore(result.state);
      notify('Sync state pushed to the paired device.', 'success');
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setSyncing(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="relative w-full max-w-sm rounded-2xl border border-white/10 bg-[#111114] p-6 text-[var(--text)] shadow-2xl">
        <button
          type="button"
          onClick={() => setIsOpen(false)}
          className="absolute right-3 top-3 rounded-lg p-1.5 text-[var(--text-muted)] transition-colors hover:bg-white/10 hover:text-white"
          aria-label="Close sync dialog"
        >
          <X size={16} />
        </button>

        {pairingConfirmed ? (
          <>
            <h2 className="mb-3 text-xl font-bold">Synced!</h2>
            <p className="mb-6 text-sm text-[var(--text-muted)]">
              Your devices are now in sync. Library, playlists and history have been merged.
            </p>
            <button type="button" onClick={() => setIsOpen(false)} className="btn btn-primary w-full">
              Close
            </button>
          </>
        ) : (
          <>
            <h2 className="mb-1 flex items-center gap-2 text-lg font-bold">
              <QrCode size={18} className="text-emerald-400" /> Sync Desktop with Mobile
            </h2>
            <p className="mb-4 text-xs text-[var(--text-muted)]">
              Scan the QR code or enter the 6-digit code on your other device.
            </p>

            <div className="mb-4 grid grid-cols-2 gap-1 rounded-xl bg-white/[0.04] p-1 text-xs font-semibold">
              <button
                type="button"
                onClick={() => setMode('show')}
                className={`rounded-lg px-2 py-2 transition-colors ${
                  mode === 'show' ? 'bg-white text-black' : 'text-zinc-400 hover:text-white'
                }`}
              >
                Share this device
              </button>
              <button
                type="button"
                onClick={() => setMode('enter')}
                className={`rounded-lg px-2 py-2 transition-colors ${
                  mode === 'enter' ? 'bg-white text-black' : 'text-zinc-400 hover:text-white'
                }`}
              >
                Enter a code
              </button>
            </div>

            {error ? (
              <p className="mb-3 rounded-xl border border-red-400/25 bg-red-400/10 px-3 py-2 text-xs text-red-200">
                {error}
              </p>
            ) : null}

            {mode === 'show' ? (
              <div className="flex flex-col items-center gap-3">
                <div className="flex min-h-[180px] w-full items-center justify-center rounded-2xl bg-white p-4">
                  {creating || !session ? (
                    <Loader2 size={22} className="animate-spin text-zinc-600" />
                  ) : (
                    <QRCodeSVG
                      value={`${window.location.origin}/?pair=${session.code}`}
                      size={160}
                      bgColor="#ffffff"
                      fgColor="#000000"
                    />
                  )}
                </div>
                {session ? (
                  <>
                    <p className="font-mono text-3xl font-bold tracking-[0.35em] text-white">
                      {session.code}
                    </p>
                    <p className="text-[11px] text-[var(--text-muted)]">
                      Code expires in 15 minutes. Keep this dialog open to push updates.
                    </p>
                    <div className="flex w-full gap-2">
                      <button
                        type="button"
                        onClick={() => void startSession()}
                        disabled={creating || syncing}
                        className="btn btn-sm flex-1"
                      >
                        <RefreshCw size={13} /> New code
                      </button>
                      <button
                        type="button"
                        onClick={handlePush}
                        disabled={syncing}
                        className="btn btn-primary btn-sm flex-1"
                      >
                        {syncing ? <Loader2 size={13} className="animate-spin" /> : null}
                        Push state
                      </button>
                    </div>
                  </>
                ) : null}
              </div>
            ) : (
              <div>
                <input
                  value={manualCode}
                  onChange={(event) => {
                    const next = event.target.value.replace(/\D/g, '').slice(0, 6);
                    setManualCode(next);
                    setError(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void attemptPairing(manualCode);
                    }
                  }}
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  autoFocus
                  className="block w-full rounded-xl border border-white/10 bg-white/[0.04] px-4 py-3 text-center font-mono text-3xl tracking-[0.35em] text-white focus:border-white/30 focus:outline-none"
                  placeholder="000000"
                  aria-label="6-digit pairing code"
                />
                <p className="mt-3 text-center text-xs text-[var(--text-muted)]">
                  {isSyncCodeValid(manualCode)
                    ? 'Code is valid and ready for sync.'
                    : 'Enter the 6-digit code from your other device.'}
                </p>
                <button
                  type="button"
                  onClick={() => void attemptPairing(manualCode)}
                  disabled={syncing || manualCode.length !== 6}
                  className="btn btn-primary mt-4 w-full"
                >
                  {syncing ? <Loader2 size={14} className="animate-spin" /> : null}
                  Pair device
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={() => setIsOpen(false)}
              disabled={syncing}
              className="btn btn-ghost mt-3 w-full"
            >
              Cancel
            </button>
          </>
        )}
      </div>
    </div>
  );
}
