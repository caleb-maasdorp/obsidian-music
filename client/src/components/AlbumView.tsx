import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  Check,
  CircleAlert,
  Disc3,
  Download,
  ExternalLink,
  HardDriveDownload,
  Heart,
  ListMusic,
  ListPlus,
  ListStart,
  Loader2,
  MoreHorizontal,
  Play,
  Plus,
  Shuffle,
} from 'lucide-react';
import { apiJson, getErrorMessage } from '../api/base';
import { useStore } from '../store';
import type { AlbumDetails, CatalogAlbum, CatalogTrack, Track } from '../types';
import { catalogTrackInput, resolveCatalogTrack } from '../utils/catalog';
import { cacheTrackOffline, downloadPlaylistFiles } from '../utils/downloads';
import { cx, formatTime } from '../utils/format';
import { albumsMatch, savedAlbumToCatalogAlbum } from '../utils/savedAlbums';
import { Cover, IconButton, SectionCard } from './common';

function trackKey(track: CatalogTrack, index: number): string {
  return `${track.trackId ?? track.title}-${index}`;
}

function shuffleArray<T>(items: T[]): T[] {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    [copy[index], copy[swap]] = [copy[swap], copy[index]];
  }
  return copy;
}

function AlbumMenuItem({
  icon,
  label,
  disabled,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left text-[12px] text-zinc-200 transition-colors hover:bg-white/[0.08] disabled:cursor-not-allowed disabled:opacity-45"
    >
      <span className="shrink-0 text-zinc-400">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </button>
  );
}

/**
 * Full album page: hero actions (play, save to library, shuffle, tagged
 * download, more menu) and a right-clickable catalog tracklist.
 */
export function AlbumView({ albumId, title, artist }: { albumId?: number; title: string; artist: string }) {
  const closeProfilePage = useStore((state) => state.closeProfilePage);
  const openArtistPage = useStore((state) => state.openArtistPage);
  const openTrackContextMenu = useStore((state) => state.openTrackContextMenu);
  const savedAlbums = useStore((state) => state.savedAlbums);
  const playlists = useStore((state) => state.playlists);
  const toggleSaveAlbum = useStore((state) => state.toggleSaveAlbum);
  const isAlbumSaved = useStore((state) => state.isAlbumSaved);
  const notify = useStore((state) => state.notify);

  const [details, setDetails] = useState<AlbumDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [downloadLabel, setDownloadLabel] = useState<string | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const [showPlaylistPicker, setShowPlaylistPicker] = useState(false);

  const resolvedTracksRef = useRef<Map<string, Track>>(new Map());
  const menuRef = useRef<HTMLDivElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let cancelled = false;
    resolvedTracksRef.current.clear();
    const saved = useStore
      .getState()
      .savedAlbums.find((item) => albumsMatch(item, { id: albumId, title, artist }));
    if (saved) {
      setDetails({ album: savedAlbumToCatalogAlbum(saved), tracks: saved.tracks });
      setLoading(false);
      setError(null);
    } else {
      setLoading(true);
      setError(null);
      setDetails(null);
    }

    const params = new URLSearchParams();
    if (albumId) params.set('id', String(albumId));
    if (artist) params.set('artist', artist);
    if (title) params.set('title', title);
    apiJson<AlbumDetails>(`/api/discover/album?${params.toString()}`, { timeoutMs: 35000 })
      .then((data) => {
        if (cancelled) return;
        if (data && data.album && Array.isArray(data.tracks)) {
          setDetails(data);
        } else if (!saved) {
          setError('The album details are unavailable right now.');
        }
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        if (saved) {
          setDetails({ album: savedAlbumToCatalogAlbum(saved), tracks: saved.tracks });
          setError(null);
        } else {
          setError(getErrorMessage(err));
        }
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [albumId, artist, title]);

  useEffect(() => {
    if (!moreOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMoreOpen(false);
    };
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (menuRef.current?.contains(target) || moreButtonRef.current?.contains(target)) return;
      setMoreOpen(false);
    };
    const closeOnViewportChange = () => setMoreOpen(false);
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('scroll', closeOnViewportChange, true);
    window.addEventListener('resize', closeOnViewportChange);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('scroll', closeOnViewportChange, true);
      window.removeEventListener('resize', closeOnViewportChange);
    };
  }, [moreOpen]);

  const isSaved = useMemo(() => {
    if (!details) return false;
    return (
      isAlbumSaved(details.album.id || details.album.title) ||
      savedAlbums.some((item) => albumsMatch(item, details.album))
    );
  }, [details, savedAlbums, isAlbumSaved]);

  const resolveAlbumTracks = useCallback(
    async (album: CatalogAlbum, tracks: CatalogTrack[], onProgress?: (done: number, total: number) => void) => {
      const inputs = tracks.map((track) => catalogTrackInput(track, album));
      const resolved: Track[] = [];
      for (let index = 0; index < inputs.length; index += 4) {
        const batch = inputs.slice(index, index + 4);
        const settled = await Promise.all(
          batch.map((input, offset) =>
            resolveCatalogTrack(input)
              .then((track) => {
                if (track) resolvedTracksRef.current.set(trackKey(tracks[index + offset], index + offset), track);
                return track;
              })
              .catch(() => null),
          ),
        );
        for (const track of settled) {
          if (track) resolved.push(track);
        }
        onProgress?.(Math.min(index + batch.length, tracks.length), tracks.length);
      }
      return resolved;
    },
    [],
  );

  const playAlbum = async (shuffle = false) => {
    if (!details || busyKey) return;
    setBusyKey(shuffle ? 'shuffle' : 'album');
    try {
      let playable = await resolveAlbumTracks(details.album, details.tracks);
      if (playable.length === 0) {
        notify(`No playable underground streams found for "${details.album.title}".`, 'info');
        return;
      }
      if (shuffle) playable = shuffleArray(playable);
      const state = useStore.getState();
      state.addTracks(playable);
      state.playQueue(playable, 0);
      notify(
        `${shuffle ? 'Shuffling' : 'Playing'} ${playable.length} track${playable.length === 1 ? '' : 's'} from "${details.album.title}".`,
        'success',
      );
    } catch (err) {
      notify(getErrorMessage(err), 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const playOne = async (track: CatalogTrack, index: number) => {
    if (!details || busyKey) return;
    const key = `track-${trackKey(track, index)}`;
    setBusyKey(key);
    try {
      const playable = await resolveCatalogTrack(catalogTrackInput(track, details.album));
      if (!playable) {
        notify(`No playable underground stream found for "${track.title}".`, 'info');
        return;
      }
      resolvedTracksRef.current.set(trackKey(track, index), playable);
      const state = useStore.getState();
      state.addTracks([playable]);
      state.playTrack(playable, [playable]);
    } catch (err) {
      notify(getErrorMessage(err), 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const downloadAlbum = async () => {
    if (!details || downloadLabel) return;
    const { album, tracks } = details;
    if (tracks.length === 0) {
      notify('This album has no tracks to download.', 'info');
      return;
    }
    setDownloadLabel(`Preparing ${tracks.length} tracks...`);
    try {
      const resolved = await resolveAlbumTracks(album, tracks, (done, total) => {
        setDownloadLabel(`Resolving streams ${done}/${total}...`);
      });
      if (resolved.length === 0) {
        notify(`No playable streams found to download "${album.title}".`, 'info');
        return;
      }
      const result = await downloadPlaylistFiles(resolved, (done, total) => {
        setDownloadLabel(`Downloading tagged files ${done}/${total}...`);
      });
      if (result.failed.length > 0) {
        notify(
          `Downloaded ${result.ok} of ${resolved.length} tagged track${resolved.length === 1 ? '' : 's'}. ${result.failed.length} failed.`,
          result.ok > 0 ? 'success' : 'error',
        );
      } else {
        notify(
          `Downloaded ${result.ok} tagged track${result.ok === 1 ? '' : 's'} from "${album.title}".`,
          'success',
        );
      }
    } catch (err) {
      notify(getErrorMessage(err), 'error');
    } finally {
      setDownloadLabel(null);
    }
  };

  const toggleSave = () => {
    if (!details) return;
    const nowSaved = toggleSaveAlbum({ album: details.album, tracks: details.tracks });
    notify(
      nowSaved
        ? `Saved "${details.album.title}" to your library.`
        : `Removed "${details.album.title}" from your library.`,
      nowSaved ? 'success' : 'info',
    );
  };

  const saveAllTracksOffline = async () => {
    if (!details || busyKey) return;
    setMoreOpen(false);
    setBusyKey('offline');
    try {
      const playable = await resolveAlbumTracks(details.album, details.tracks);
      if (playable.length === 0) {
        notify(`No playable streams found to save "${details.album.title}" offline.`, 'info');
        return;
      }
      const state = useStore.getState();
      state.addTracks(playable);
      let cached = 0;
      let skipped = 0;
      let failed = 0;
      for (let index = 0; index < playable.length; index += 1) {
        const track = playable[index];
        const current = useStore.getState().library.find((item) => item.id === track.id) ?? track;
        if (current.source === 'local-device' || current.offline) {
          skipped += 1;
          continue;
        }
        notify(`Saving offline ${index + 1}/${playable.length}: ${track.title}`, 'info');
        try {
          await cacheTrackOffline(current);
          useStore.getState().updateTrack(current.id, { offline: true });
          cached += 1;
        } catch {
          failed += 1;
        }
      }
      const parts = [`${cached} track${cached === 1 ? '' : 's'} cached`];
      if (skipped > 0) parts.push(`${skipped} already offline`);
      if (failed > 0) parts.push(`${failed} failed`);
      notify(`${details.album.title}: ${parts.join(', ')}.`, failed > 0 && cached === 0 ? 'error' : 'success');
    } catch (err) {
      notify(getErrorMessage(err), 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const addAlbumToQueue = async (mode: 'queue' | 'next') => {
    if (!details || busyKey) return;
    setMoreOpen(false);
    setBusyKey(mode);
    try {
      const playable = await resolveAlbumTracks(details.album, details.tracks);
      if (playable.length === 0) {
        notify(`No playable underground streams found for "${details.album.title}".`, 'info');
        return;
      }
      const state = useStore.getState();
      state.addTracks(playable);
      if (mode === 'queue') {
        state.addToQueue(playable);
        notify(
          `Added ${playable.length} track${playable.length === 1 ? '' : 's'} from "${details.album.title}" to the queue.`,
          'success',
        );
      } else {
        state.playNext(playable);
        notify(
          `"${details.album.title}" will play next (${playable.length} track${playable.length === 1 ? '' : 's'}).`,
          'success',
        );
      }
    } catch (err) {
      notify(getErrorMessage(err), 'error');
    } finally {
      setBusyKey(null);
      setShowPlaylistPicker(false);
    }
  };

  const addAllToPlaylist = async (playlistId: string | null) => {
    if (!details || busyKey) return;
    const album = details.album;
    const target = playlistId ? playlists.find((playlist) => playlist.id === playlistId) : null;
    if (playlistId && !target) return;
    setBusyKey('playlist');
    try {
      const playable = await resolveAlbumTracks(album, details.tracks);
      if (playable.length === 0) {
        notify(`No playable underground streams found for "${album.title}".`, 'info');
        return;
      }
      const state = useStore.getState();
      state.addTracks(playable);
      const trackIds = playable.map((track) => track.id);
      if (target) {
        const merged = Array.from(new Set([...target.trackIds, ...trackIds]));
        state.updatePlaylist(target.id, { trackIds: merged });
        notify(
          `Added ${trackIds.length} track${trackIds.length === 1 ? '' : 's'} from "${album.title}" to "${target.title}".`,
          'success',
        );
      } else {
        state.createPlaylist({
          title: album.title,
          description: `Album by ${album.artist}`,
          trackIds,
          coverArt: album.coverArt,
          source: 'manual',
        });
        notify(
          `Created playlist "${album.title}" with ${trackIds.length} track${trackIds.length === 1 ? '' : 's'}.`,
          'success',
        );
      }
      setMoreOpen(false);
      setShowPlaylistPicker(false);
    } catch (err) {
      notify(getErrorMessage(err), 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const toggleMoreMenu = () => {
    if (moreOpen) {
      setMoreOpen(false);
      return;
    }
    const rect = moreButtonRef.current?.getBoundingClientRect();
    if (rect) {
      const menuWidth = 256;
      const estimatedHeight = 330;
      const left = Math.max(8, Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 8));
      const top = Math.max(8, Math.min(rect.bottom + 8, window.innerHeight - estimatedHeight - 8));
      setMenuPos({ left, top });
    }
    setShowPlaylistPicker(false);
    setMoreOpen(true);
  };

  const openTrackMenu = async (track: CatalogTrack, index: number, x: number, y: number) => {
    if (!details) return;
    const { album } = details;
    const key = trackKey(track, index);
    let playable = resolvedTracksRef.current.get(key) ?? null;
    if (!playable) {
      playable = await resolveCatalogTrack(catalogTrackInput(track, album)).catch(() => null);
      if (playable) resolvedTracksRef.current.set(key, playable);
    }
    if (!playable) {
      playable = {
        id: `catalog:${track.trackId || key}`,
        title: track.title || 'Untitled',
        artist: track.artist || album.artist || 'Unknown Artist',
        album: album.title || 'Single',
        duration:
          track.trackTimeMillis && track.trackTimeMillis > 0
            ? Math.round(track.trackTimeMillis / 1000)
            : 0,
        trackNumber: track.trackNumber,
        year: track.year ?? album.year,
        genre: track.genre || album.genre || undefined,
        coverArt: track.artworkFull || track.artworkUrl100 || album.coverArt || '',
        source: 'external-module',
        addedAt: Date.now(),
      };
    }
    openTrackContextMenu(playable, x, y);
  };

  if (loading) {
    return (
      <div>
        <button type="button" className="btn btn-sm mb-4" onClick={closeProfilePage}>
          <ArrowLeft size={14} /> Back
        </button>
        <SectionCard>
          <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
            <Loader2 size={26} className="animate-spin text-[var(--accent)]" />
            <p className="text-sm text-[var(--text-muted)]">Loading album...</p>
          </div>
        </SectionCard>
      </div>
    );
  }

  if (error || !details) {
    return (
      <div>
        <button type="button" className="btn btn-sm mb-4" onClick={closeProfilePage}>
          <ArrowLeft size={14} /> Back
        </button>
        <SectionCard>
          <div className="flex flex-col items-center justify-center gap-3 py-12 text-center">
            <CircleAlert size={26} className="text-[var(--text-muted)]" />
            <p className="text-base font-bold">Could not load album</p>
            <p className="max-w-sm text-xs leading-relaxed text-[var(--text-muted)]">
              {error || 'The album details are unavailable right now.'}
            </p>
            <button type="button" className="btn btn-sm" onClick={closeProfilePage}>
              Back to browsing
            </button>
          </div>
        </SectionCard>
      </div>
    );
  }

  const { album, tracks } = details;
  const actionsDisabled = Boolean(busyKey) || Boolean(downloadLabel) || tracks.length === 0;

  const moreMenu = moreOpen
    ? createPortal(
        <div
          ref={menuRef}
          role="menu"
          className="fixed z-[85] w-64 rounded-2xl border border-white/10 bg-[#121216]/85 p-1.5 text-xs text-zinc-200 shadow-2xl backdrop-blur-xl"
          style={{ left: menuPos.left, top: menuPos.top }}
          onContextMenu={(event) => event.preventDefault()}
        >
          <div className="mb-1 border-b border-white/5 px-2 py-1.5">
            <p className="truncate text-[12px] font-semibold">{album.title}</p>
            <p className="truncate text-[10px] text-zinc-500">Album actions</p>
          </div>
          <AlbumMenuItem
            icon={<HardDriveDownload size={15} />}
            label={busyKey === 'offline' ? 'Saving tracks offline...' : 'Save All Tracks Offline'}
            disabled={actionsDisabled || busyKey === 'offline'}
            onClick={() => void saveAllTracksOffline()}
          />
          <AlbumMenuItem
            icon={<ListPlus size={15} />}
            label="Add Album to Queue"
            disabled={actionsDisabled}
            onClick={() => void addAlbumToQueue('queue')}
          />
          <AlbumMenuItem
            icon={<ListStart size={15} />}
            label="Play Album Next"
            disabled={actionsDisabled}
            onClick={() => void addAlbumToQueue('next')}
          />
          <div className="my-1.5 h-px bg-white/5" />
          <AlbumMenuItem
            icon={<ListMusic size={15} />}
            label="Add All to Playlist"
            disabled={actionsDisabled}
            onClick={() => setShowPlaylistPicker((value) => !value)}
          />
          {showPlaylistPicker ? (
            <div className="mt-1 rounded-xl border border-white/10 bg-white/[0.03] p-1">
              <div className="max-h-36 overflow-y-auto">
                {playlists.length === 0 ? (
                  <p className="px-2 py-1.5 text-[11px] text-zinc-500">No playlists yet</p>
                ) : (
                  playlists.map((playlist) => (
                    <button
                      key={playlist.id}
                      type="button"
                      disabled={busyKey === 'playlist'}
                      onClick={() => void addAllToPlaylist(playlist.id)}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-white/[0.07] disabled:opacity-50"
                    >
                      <ListMusic size={13} className="shrink-0 text-zinc-400" />
                      <span className="min-w-0 flex-1 truncate">{playlist.title}</span>
                      <span className="shrink-0 text-[10px] tabular-nums text-zinc-500">
                        {playlist.trackIds.length}
                      </span>
                    </button>
                  ))
                )}
              </div>
              <button
                type="button"
                disabled={busyKey === 'playlist'}
                onClick={() => void addAllToPlaylist(null)}
                className="mt-1 flex w-full items-center gap-2 rounded-lg border border-white/10 bg-white/[0.04] px-2 py-1.5 text-left text-zinc-200 transition-colors hover:bg-white/[0.09] disabled:opacity-50"
              >
                {busyKey === 'playlist' ? (
                  <Loader2 size={13} className="shrink-0 animate-spin" />
                ) : (
                  <Plus size={13} className="shrink-0" />
                )}
                <span className="min-w-0 flex-1 truncate">Create &ldquo;{album.title}&rdquo;</span>
              </button>
            </div>
          ) : null}
        </div>,
        document.body,
      )
    : null;

  return (
    <div>
      <button type="button" className="btn btn-sm mb-4" onClick={closeProfilePage}>
        <ArrowLeft size={14} /> Back
      </button>

      <section className="profile-hero mb-6 p-5 sm:p-7">
        <img src={album.coverArt} alt="" className="profile-hero-bg" aria-hidden="true" />
        <div className="profile-hero-scrim" aria-hidden="true" />
        <div className="relative z-10 flex flex-col items-center gap-6 text-center md:flex-row md:items-end md:text-left">
          <div className="relative w-full max-w-[270px] flex-shrink-0 md:w-64">
            <div
              className="absolute -inset-4 rounded-[38px] opacity-55 blur-3xl"
              style={{ background: 'linear-gradient(135deg, var(--accent-soft), transparent 72%)' }}
              aria-hidden="true"
            />
            <Cover
              src={album.coverArt}
              alt={album.title}
              className="relative aspect-square w-full shadow-2xl"
              rounded="rounded-3xl"
            />
          </div>
          <div className="min-w-0 flex-1">
            <p className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-black/30 px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.18em] text-[var(--text-muted)]">
              <Disc3 size={12} className="text-[var(--accent)]" /> Album
              {album.year ? <span className="text-[var(--text-faint)]">/ {album.year}</span> : null}
            </p>
            <h1 className="mt-2 break-words text-3xl font-extrabold tracking-tight sm:text-4xl">{album.title}</h1>
            <button
              type="button"
              onClick={() => openArtistPage({ name: album.artist })}
              className="mt-2 cursor-pointer text-sm font-semibold text-[var(--text-muted)] underline-offset-4 transition-colors hover:text-[var(--text)] hover:underline"
            >
              {album.artist}
            </button>
            <p className="mt-2 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-xs text-[var(--text-faint)] md:justify-start">
              <span>{tracks.length} track{tracks.length === 1 ? '' : 's'}</span>
              {album.genre ? (
                <>
                  <span aria-hidden="true">&middot;</span>
                  <span>{album.genre}</span>
                </>
              ) : null}
              {album.releaseDate ? (
                <>
                  <span aria-hidden="true">&middot;</span>
                  <span>{album.releaseDate.slice(0, 10)}</span>
                </>
              ) : null}
            </p>
            {album.copyright ? (
              <p className="mt-1 max-w-xl text-[11px] leading-relaxed text-[var(--text-faint)]">{album.copyright}</p>
            ) : null}

            <div className="mt-5 flex flex-wrap items-center justify-center gap-2 md:justify-start">
              <button
                type="button"
                className="btn btn-primary"
                disabled={actionsDisabled}
                onClick={() => void playAlbum(false)}
              >
                {busyKey === 'album' ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} fill="currentColor" />}
                Play Album
              </button>
              <button
                type="button"
                className={cx(
                  'btn transition-colors',
                  isSaved &&
                    'border-emerald-400/40 bg-emerald-500/15 text-emerald-300 hover:border-emerald-300/60 hover:bg-emerald-500/25',
                )}
                aria-pressed={isSaved}
                onClick={toggleSave}
              >
                {isSaved ? <Check size={15} /> : <Heart size={15} />}
                {isSaved ? 'Saved' : 'Save to Library'}
              </button>
              <button
                type="button"
                className="btn"
                disabled={actionsDisabled}
                onClick={() => void playAlbum(true)}
              >
                {busyKey === 'shuffle' ? <Loader2 size={15} className="animate-spin" /> : <Shuffle size={15} />}
                Shuffle Album
              </button>
              <button
                type="button"
                className="btn"
                disabled={Boolean(downloadLabel) || tracks.length === 0}
                onClick={() => void downloadAlbum()}
              >
                {downloadLabel ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />}
                Download Tagged Album
              </button>
              <button
                ref={moreButtonRef}
                type="button"
                className={cx('icon-btn', moreOpen && 'active')}
                onClick={toggleMoreMenu}
                aria-label="More album actions"
                aria-haspopup="menu"
                aria-expanded={moreOpen}
                title="More album actions"
              >
                <MoreHorizontal size={18} />
              </button>
              {album.shareUrl ? (
                <a
                  href={album.shareUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="icon-btn"
                  title="Open album in Apple Music"
                  aria-label="Open album in Apple Music"
                >
                  <ExternalLink size={16} />
                </a>
              ) : null}
            </div>
            {downloadLabel ? (
              <p className="mt-2 text-[11px] font-medium text-[var(--accent)]">{downloadLabel}</p>
            ) : null}
          </div>
        </div>
      </section>

      <SectionCard className="p-2 sm:p-3">
        <div className="flex items-center justify-between px-2 pb-1 pt-2 sm:px-3">
          <h2 className="text-base font-bold tracking-tight">Tracklist</h2>
          <span className="text-[11px] font-medium text-[var(--text-faint)]">
            1000x1000 artwork - right-click a track for actions
          </span>
        </div>
        {tracks.length === 0 ? (
          <p className="py-6 text-center text-xs text-[var(--text-muted)]">No tracks found for this album.</p>
        ) : (
          <div className="stagger-list flex flex-col gap-0.5">
            {tracks.map((track, index) => {
              const key = `track-${trackKey(track, index)}`;
              const busy = busyKey === key;
              return (
                <div
                  key={key}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    void openTrackMenu(track, index, event.clientX, event.clientY);
                  }}
                  className="group flex items-center gap-3 rounded-2xl px-2 py-2 transition-colors hover:bg-[var(--surface-2)] sm:px-3"
                >
                  <button
                    type="button"
                    disabled={Boolean(busyKey)}
                    onClick={() => void playOne(track, index)}
                    className="relative flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full text-xs font-semibold text-[var(--text-faint)] transition-colors hover:bg-[var(--surface-3)] hover:text-[var(--text)]"
                    aria-label={`Play ${track.title}`}
                    title={`Play ${track.title}`}
                  >
                    {busy ? (
                      <Loader2 size={15} className="animate-spin text-[var(--accent)]" />
                    ) : (
                      <>
                        <span className="tabular-nums group-hover:opacity-0">{track.trackNumber ?? index + 1}</span>
                        <Play
                          size={15}
                          fill="currentColor"
                          className="absolute opacity-0 transition-opacity group-hover:opacity-100"
                        />
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyKey)}
                    onClick={() => void playOne(track, index)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <span className="block truncate text-[13.5px] font-semibold">{track.title}</span>
                    <span className="block truncate text-xs text-[var(--text-muted)]">
                      {track.artist || album.artist}
                      {track.genre ? ` \u00b7 ${track.genre}` : ''}
                    </span>
                  </button>
                  <span className="tabular-nums hidden w-11 flex-shrink-0 text-right text-xs text-[var(--text-muted)] sm:block">
                    {track.trackTimeMillis && track.trackTimeMillis > 0
                      ? formatTime(Math.round(track.trackTimeMillis / 1000))
                      : '--:--'}
                  </span>
                  <IconButton
                    label={`More options for ${track.title}`}
                    small
                    onClick={(event) => {
                      const rect = event.currentTarget.getBoundingClientRect();
                      void openTrackMenu(track, index, rect.left, rect.bottom + 4);
                    }}
                  >
                    <MoreHorizontal size={15} />
                  </IconButton>
                  <IconButton
                    label={`Play ${track.title}`}
                    small
                    disabled={Boolean(busyKey)}
                    onClick={() => void playOne(track, index)}
                  >
                    {busy ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} />}
                  </IconButton>
                </div>
              );
            })}
          </div>
        )}
      </SectionCard>

      {moreMenu}
    </div>
  );
}
