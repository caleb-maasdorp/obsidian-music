import { useEffect, useRef, useState } from 'react';
import {
  Check,
  CloudDownload,
  Download,
  Heart,
  ListPlus,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { useDownloadTrack, useOfflineCacheTrack } from '../hooks/useTrackActions';
import { useStore } from '../store';
import type { Track } from '../types';
import { cx, formatTime } from '../utils/format';
import { Cover, EqBars, IconButton, SourceBadge } from './common';

interface TrackRowProps {
  track: Track;
  index?: number;
  /** Queue context used when the row is played. Defaults to the library. */
  context?: Track[];
  onRemove?: () => void;
  removeLabel?: string;
  removeIcon?: 'trash' | 'x';
  showAlbum?: boolean;
  /** Highlights the row even when it is not the current track (e.g. AI pick). */
  selected?: boolean;
  onToggleSelect?: () => void;
}

export function TrackRow({
  track,
  index,
  context,
  onRemove,
  removeLabel = 'Remove',
  removeIcon = 'trash',
  showAlbum = true,
  selected,
  onToggleSelect,
}: TrackRowProps) {
  const currentTrack = useStore((state) => state.player.currentTrack);
  const isPlaying = useStore((state) => state.player.isPlaying);
  const likedIds = useStore((state) => state.likedIds);
  const playlists = useStore((state) => state.playlists);
  const playTrack = useStore((state) => state.playTrack);
  const previewDrop = useStore((state) => state.previewDrop);
  const toggleLike = useStore((state) => state.toggleLike);
  const updatePlaylist = useStore((state) => state.updatePlaylist);
  const notify = useStore((state) => state.notify);
  const openArtistPage = useStore((state) => state.openArtistPage);
  const openAlbumPage = useStore((state) => state.openAlbumPage);
  const addToQueue = useStore((state) => state.addToQueue);
  const playNext = useStore((state) => state.playNext);
  const openTrackContextMenu = useStore((state) => state.openTrackContextMenu);

  const { busyId: downloadBusyId, download } = useDownloadTrack();
  const { busyId: cacheBusyId, cache } = useOfflineCacheTrack();

  const [menuOpen, setMenuOpen] = useState(false);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [mobilePlaylistOpen, setMobilePlaylistOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const mobileMoreRef = useRef<HTMLDivElement | null>(null);
  const mobileClusterRef = useRef<HTMLDivElement | null>(null);

  const isCurrent = currentTrack?.id === track.id;
  const playingThis = isCurrent && isPlaying;
  const liked = likedIds.includes(track.id);
  const downloading = downloadBusyId === track.id;
  const caching = cacheBusyId === track.id;
  const offline = track.source === 'local-device' || Boolean(track.offline);

  useEffect(() => {
    if (!menuOpen && !mobileMoreOpen) return;
    const handleClose = (event: PointerEvent) => {
      const target = event.target as Node;
      const inMenu = menuRef.current?.contains(target) ?? false;
      const inMobile =
        (mobileMoreRef.current?.contains(target) ?? false) || (mobileClusterRef.current?.contains(target) ?? false);
      if (!inMenu) setMenuOpen(false);
      if (!inMobile) setMobileMoreOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        setMobileMoreOpen(false);
      }
    };
    document.addEventListener('pointerdown', handleClose);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', handleClose);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen, mobileMoreOpen]);

  const addToPlaylist = (playlistId: string) => {
    const playlist = playlists.find((item) => item.id === playlistId);
    if (!playlist) return;
    if (playlist.trackIds.includes(track.id)) {
      notify(`Already in "${playlist.title}".`, 'info');
    } else {
      updatePlaylist(playlistId, { trackIds: [...playlist.trackIds, track.id] });
      notify(`Added "${track.title}" to "${playlist.title}".`, 'success');
    }
    setMenuOpen(false);
  };

  const RemoveIcon = removeIcon === 'x' ? X : Trash2;

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    openTrackContextMenu(track, e.clientX, e.clientY);
  };

  return (
    <div
      className={cx(
        'group relative flex items-center gap-3 rounded-2xl px-2 py-2 transition-colors sm:px-3',
        isCurrent ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--surface-2)]',
        selected && 'bg-[var(--accent-soft)]',
      )}
      onContextMenu={handleContextMenu}
    >
      {onToggleSelect ? (
        <button
          type="button"
          onClick={onToggleSelect}
          aria-label={selected ? `Remove ${track.title} from selection` : `Include ${track.title}`}
          aria-pressed={selected}
          className={cx(
            'flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-md border transition-colors',
            selected
              ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]'
              : 'border-[var(--border-strong)] text-transparent hover:border-[var(--accent)]',
          )}
        >
          <Check size={13} strokeWidth={3} />
        </button>
      ) : typeof index === 'number' ? (
        <span className="tabular-nums hidden w-5 flex-shrink-0 text-center text-xs text-[var(--text-faint)] sm:block">
          {index + 1}
        </span>
      ) : null}

      <button
        type="button"
        onClick={() => playTrack(track, context)}
        aria-label={playingThis ? `Pause ${track.title}` : `Play ${track.title}`}
        className="relative h-11 w-11 flex-shrink-0 overflow-hidden rounded-xl"
      >
        <Cover src={track.coverArt} alt={track.album || track.title} rounded="rounded-xl" className="h-11 w-11" />
        <span className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition-opacity group-hover:opacity-100">
          {playingThis ? (
            <Pause size={17} fill="currentColor" className="text-white" />
          ) : (
            <Play size={17} fill="currentColor" className="text-white" />
          )}
        </span>
        {playingThis ? (
          <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/35 group-hover:opacity-0">
            <EqBars />
          </span>
        ) : null}
      </button>

      <div className="min-w-0 flex-1 pl-2">
        <button
          type="button"
          onClick={() => playTrack(track, context)}
          aria-label={playingThis ? `Pause ${track.title}` : `Play ${track.title}`}
          className="hover:underline cursor-pointer transition-colors duration-150"
        >
          <span className="block truncate text-[13.5px] font-semibold leading-snug">
            {track.title}
          </span>
        </button>
        <button
          type="button"
          onClick={() => openArtistPage({ name: track.artist })}
          aria-label={`Open artist page for ${track.artist}`}
          className="hover:underline cursor-pointer transition-colors duration-150 mt-1"
        >
          <span className="block truncate text-[13.5px] font-semibold leading-snug">
            {track.artist}
          </span>
        </button>
        {showAlbum ? (
          <button
            type="button"
            onClick={() => openAlbumPage({ title: track.album, artist: track.artist })}
            aria-label={`Open album page for ${track.album}`}
            className="hover:underline cursor-pointer transition-colors duration-150 mt-0.5 text-xs text-[var(--text-muted)]"
          >
            <span>&middot;</span>
            <span className="truncate sm:inline">{track.album}</span>
          </button>
        ) : null}
      </div>

      <div className="hidden flex-shrink-0 items-center gap-2 lg:flex">
        {offline ? (
          <span
            title="Available offline"
            className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent)]"
          >
            <Check size={11} strokeWidth={3} /> Offline
          </span>
        ) : null}
        <SourceBadge source={track.source} />
      </div>

      <span className="tabular-nums hidden w-11 flex-shrink-0 text-right text-xs text-[var(--text-muted)] sm:block">
        {track.duration > 0 ? formatTime(track.duration) : '--:--'}
      </span>

      {/* Desktop / tablet actions (sm+): full inline cluster */}
      <div className="hidden flex-shrink-0 items-center gap-0.5 sm:flex">
        <IconButton
          label={liked ? 'Remove from Liked' : 'Add to Liked'}
          small
          active={liked}
          onClick={() => toggleLike(track.id)}
        >
          <Heart size={15} fill={liked ? 'currentColor' : 'none'} />
        </IconButton>

        <IconButton
          label="Preview Drop (15s from 30%)"
          small
          disabled={!track.audioUrl}
          onClick={() => previewDrop(track, context)}
        >
          <Zap size={15} />
        </IconButton>

        <IconButton
          label="Download audio file"
          small
          disabled={downloading}
          onClick={() => void download(track)}
          className="hidden md:inline-flex"
        >
          {downloading ? <CloudDownload size={15} className="animate-pulse" /> : <Download size={15} />}
        </IconButton>

        {!offline ? (
          <IconButton
            label="Save for offline playback"
            small
            disabled={caching}
            onClick={() => void cache(track)}
            className="hidden lg:inline-flex"
          >
            {caching ? <CloudDownload size={15} className="animate-pulse" /> : <CloudDownload size={15} />}
          </IconButton>
        ) : null}

        {playlists.length > 0 ? (
          <div className="relative" ref={menuRef}>
            <IconButton
              label="Add to playlist"
              small
              active={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
            >
              <ListPlus size={15} />
            </IconButton>
            {menuOpen ? (
              <div className="popover-surface absolute right-0 top-9 z-30 w-52 rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-solid)] p-1.5 shadow-2xl">
                <p className="px-2.5 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-faint)]">
                  Add to playlist
                </p>
                <div className="max-h-56 overflow-y-auto scroll-area">
                  {playlists.map((playlist) => {
                    const included = playlist.trackIds.includes(track.id);
                    return (
                      <button
                        key={playlist.id}
                        type="button"
                        onClick={() => addToPlaylist(playlist.id)}
                        className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface-3)]"
                      >
                        <span className="truncate">{playlist.title}</span>
                        {included ? (
                          <Check size={13} className="flex-shrink-0 text-[var(--accent)]" />
                        ) : (
                          <Plus size={13} className="flex-shrink-0 text-[var(--text-faint)]" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {onRemove ? (
          <IconButton label={removeLabel} small onClick={onRemove}>
            <RemoveIcon size={15} />
          </IconButton>
        ) : null}
      <IconButton
        label="Play Next"
        small
        onClick={() => playNext(track)}
        className="sm:inline-flex"
      >
        <Zap size={15} />
      </IconButton>
      <IconButton
        label="Add to Queue"
        small
        onClick={() => addToQueue(track)}
        className="sm:inline-flex"
      >
        <Plus size={15} />
      </IconButton>
    </div>

    {/* Mobile actions (< sm): heart + ••• only */}
      <div ref={mobileClusterRef} className="flex flex-shrink-0 items-center gap-0.5 sm:hidden">
        <IconButton
          label={liked ? 'Remove from Liked' : 'Add to Liked'}
          small
          active={liked}
          onClick={() => toggleLike(track.id)}
        >
          <Heart size={16} fill={liked ? 'currentColor' : 'none'} />
        </IconButton>
        <IconButton
          label="More actions"
          small
          active={mobileMoreOpen}
          onClick={() => {
            setMobileMoreOpen((open) => !open);
            setMobilePlaylistOpen(false);
          }}
        >
          <MoreHorizontal size={17} />
        </IconButton>
      </div>

      {/* Mobile bottom action sheet */}
      {mobileMoreOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-sm sm:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Track actions"
          onClick={() => setMobileMoreOpen(false)}
        >
          <div
            ref={mobileMoreRef}
            className="animate-fade-slide-up w-full max-w-lg rounded-t-3xl border border-white/10 bg-[#101013] p-3 pb-[max(env(safe-area-inset-bottom),16px)] shadow-[0_-24px_70px_rgba(0,0,0,0.7)]"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="mb-2 flex items-center gap-3 px-2 pt-1">
              <Cover src={track.coverArt} alt={track.album || track.title} rounded="rounded-lg" className="h-10 w-10" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-bold">{track.title}</p>
                <p className="truncate text-xs text-[var(--text-muted)]">{track.artist}</p>
              </div>
              <IconButton label="Close actions" small onClick={() => setMobileMoreOpen(false)}>
                <X size={16} />
              </IconButton>
            </div>

            <div className="flex flex-col gap-0.5">
              {!offline ? (
                <button
                  type="button"
                  disabled={caching}
                  onClick={() => {
                    void cache(track);
                  }}
                  className="flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-sm font-semibold text-[var(--text)] transition-colors hover:bg-white/5 disabled:opacity-40"
                >
                  <CloudDownload size={16} className={caching ? 'animate-pulse' : undefined} />
                  Save Offline
                </button>
              ) : (
                <span className="flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-semibold text-[var(--text-muted)]">
                  <Check size={16} /> Saved Offline
                </span>
              )}
              <button
                type="button"
                disabled={downloading}
                onClick={() => {
                  void download(track);
                }}
                className="flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-sm font-semibold text-[var(--text)] transition-colors hover:bg-white/5 disabled:opacity-40"
              >
                <Download size={16} className={downloading ? 'animate-pulse' : undefined} />
                Download MP3
              </button>
              {playlists.length > 0 ? (
                <>
                  <button
                    type="button"
                    aria-expanded={mobilePlaylistOpen}
                    onClick={() => setMobilePlaylistOpen((open) => !open)}
                    className="flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-sm font-semibold text-[var(--text)] transition-colors hover:bg-white/5"
                  >
                    <ListPlus size={16} />
                    Add to Playlist
                    <Plus
                      size={13}
                      className={cx(
                        'ml-auto text-[var(--text-faint)] transition-transform',
                        mobilePlaylistOpen && 'rotate-45',
                      )}
                    />
                  </button>
                  {mobilePlaylistOpen ? (
                    <div className="scroll-area ml-2 flex max-h-44 flex-col gap-0.5 overflow-y-auto rounded-xl border border-white/10 bg-black/25 p-1">
                      {playlists.map((playlist) => {
                        const included = playlist.trackIds.includes(track.id);
                        return (
                          <button
                            key={playlist.id}
                            type="button"
                            onClick={() => {
                              addToPlaylist(playlist.id);
                              setMobileMoreOpen(false);
                              setMobilePlaylistOpen(false);
                            }}
                            className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-[var(--text)] transition-colors hover:bg-white/5"
                          >
                            <span className="truncate">{playlist.title}</span>
                            {included ? (
                              <Check size={13} className="flex-shrink-0 text-[var(--accent)]" />
                            ) : (
                              <Plus size={13} className="flex-shrink-0 text-[var(--text-faint)]" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </>
              ) : null}
              {onRemove ? (
                <button
                  type="button"
                  onClick={() => {
                    setMobileMoreOpen(false);
                    onRemove();
                  }}
                  className="flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-sm font-semibold text-red-300 transition-colors hover:bg-red-500/10"
                >
                  <RemoveIcon size={16} />
                  {removeLabel}
                </button>
              ) : null}
            </div>

            <button
              type="button"
              onClick={() => setMobileMoreOpen(false)}
              className="mt-2 w-full rounded-xl border border-white/10 px-3 py-2.5 text-sm font-semibold text-[var(--text-muted)] transition-colors hover:bg-white/5"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}