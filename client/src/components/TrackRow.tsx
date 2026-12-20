import { useEffect, useRef, useState } from 'react';
import {
  Check,
  CloudDownload,
  Download,
  Heart,
  ListPlus,
  MoreVertical,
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

  const { busyId: downloadBusyId, download } = useDownloadTrack();
  const { busyId: cacheBusyId, cache } = useOfflineCacheTrack();

  const [menuOpen, setMenuOpen] = useState(false);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const mobileMoreRef = useRef<HTMLDivElement | null>(null);

  const isCurrent = currentTrack?.id === track.id;
  const playingThis = isCurrent && isPlaying;
  const liked = likedIds.includes(track.id);
  const downloading = downloadBusyId === track.id;
  const caching = cacheBusyId === track.id;
  const offline = track.source === 'local-device' || Boolean(track.offline);

  useEffect(() => {
    if (!menuOpen && !mobileMoreOpen) return;
    const handleClose = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        if (mobileMoreRef.current && !mobileMoreRef.current.contains(event.target as Node)) {
          setMenuOpen(false);
          setMobileMoreOpen(false);
        } else {
          setMenuOpen(false);
        }
      } else if (mobileMoreRef.current && !mobileMoreRef.current.contains(event.target as Node)) {
        setMobileMoreOpen(false);
      }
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

  return (
    <div
      className={cx(
        'group relative flex items-center gap-3 rounded-2xl px-2 py-2 transition-colors sm:px-3',
        isCurrent ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--surface-2)]',
        selected && 'bg-[var(--accent-soft)]',
      )}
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

      <button
        type="button"
        onClick={() => playTrack(track, context)}
        className="relative min-w-0 flex-1 text-left"
      >
        <span
          className={cx(
            'block truncate text-[13.5px] font-semibold leading-snug',
            isCurrent ? 'text-[var(--accent)]' : 'text-[var(--text)]',
          )}
        >
          {track.title}
        </span>
        <span className="mt-0.5 flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
          <span className="truncate">{track.artist}</span>
          {showAlbum ? (
            <>
              <span aria-hidden="true" className="text-[var(--text-faint)]">
                &middot;
              </span>
              <span className="hidden truncate sm:inline">{track.album}</span>
            </>
          ) : null}
        </span>
      </button>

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

      <div className="flex flex-shrink-0 items-center gap-0.5">
        <IconButton
          label={liked ? 'Remove from Liked' : 'Add to Liked'}
          small
          active={liked}
          onClick={() => toggleLike(track.id)}
          className="hidden sm:inline-flex"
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
              <div className="absolute right-0 top-9 z-30 w-52 rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-solid)] p-1.5 shadow-2xl">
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

        <IconButton
          label={liked ? 'Remove from Liked' : 'Add to Liked'}
          small
          active={liked}
          onClick={() => toggleLike(track.id)}
          className="sm:hidden"
        >
          <Heart size={15} fill={liked ? 'currentColor' : 'none'} />
        </IconButton>

        {/* Mobile: More Actions button (⋮) - opens popover menu */}
        <div className="relative sm:hidden" ref={mobileMoreRef}>
          <IconButton
            label="More actions"
            small
            active={mobileMoreOpen}
            onClick={() => setMobileMoreOpen((open) => !open)}
          >
            <MoreVertical size={15} />
          </IconButton>
          {mobileMoreOpen ? (
            <div className="absolute right-0 top-9 z-30 w-48 rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-solid)] p-1.5 shadow-2xl">
              <p className="px-2.5 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-faint)]">
                More actions
              </p>
              <div className="flex flex-col gap-1">
                {!offline ? (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMoreOpen(false);
                      void cache(track);
                    }}
                    className="flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface-3)]"
                  >
                    {caching ? (
                      <CloudDownload size={14} className="animate-pulse" />
                    ) : (
                      <CloudDownload size={14} />
                    )}
                    Save for offline
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => {
                    setMobileMoreOpen(false);
                    void download(track);
                  }}
                  disabled={downloading}
                  className="flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface-3)]"
                >
                  {downloading ? (
                    <Download size={14} className="animate-pulse" />
                  ) : (
                    <Download size={14} />
                  )}
                  Download MP3
                </button>
                {playlists.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMoreOpen(false);
                      // Reuse the desktop playlist menu on mobile too by opening it
                      setMenuOpen(true);
                    }}
                    className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface-3)]"
                  >
                    <ListPlus size={14} />
                    Add to playlist
                  </button>
                ) : null}
                {onRemove ? (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMoreOpen(false);
                      onRemove();
                    }}
                    className="flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface-3)]"
                  >
                    <Trash2 size={14} />
                    Remove
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>

        {onRemove ? (
          <IconButton label={removeLabel} small onClick={onRemove}>
            <RemoveIcon size={15} />
          </IconButton>
        ) : null}
      </div>
    </div>
  );
}
