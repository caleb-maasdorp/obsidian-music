import { useEffect, useState, type CSSProperties } from 'react';
import {
  ChevronDown,
  CloudDownload,
  Download,
  Disc3,
  Heart,
  ListMusic,
  Loader2,
  Mic2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume1,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useDownloadTrack, useOfflineCacheTrack, useTrackLyrics } from '../hooks';
import { useStore } from '../store';
import { cx, formatTime } from '../utils/format';
import { Cover, EqBars, IconButton } from './common';
import { LyricsSourceNote, LyricsView } from './LyricsView';
import { TrackRow } from './TrackRow';

type FsTab = 'artwork' | 'lyrics' | 'queue';

export function FullScreenPlayer() {
  const open = useStore((state) => state.player.showFullScreen);
  const player = useStore((state) => state.player);
  const likedIds = useStore((state) => state.likedIds);
  const setShowFullScreen = useStore((state) => state.setShowFullScreen);
  const setShowEqualizer = useStore((state) => state.setShowEqualizer);
  const togglePlay = useStore((state) => state.togglePlay);
  const next = useStore((state) => state.next);
  const previous = useStore((state) => state.previous);
  const seekTo = useStore((state) => state.seekTo);
  const setVolume = useStore((state) => state.setVolume);
  const toggleMute = useStore((state) => state.toggleMute);
  const toggleShuffle = useStore((state) => state.toggleShuffle);
  const cycleRepeat = useStore((state) => state.cycleRepeat);
  const toggleLike = useStore((state) => state.toggleLike);
  const removeFromQueue = useStore((state) => state.removeFromQueue);
  const jumpToQueueIndex = useStore((state) => state.jumpToQueueIndex);

  const [tab, setTab] = useState<FsTab>('artwork');
  const track = player.currentTrack;
  const { status, lyrics } = useTrackLyrics(open && track ? track : null);
  const { busyId: downloadBusyId, download } = useDownloadTrack();
  const { busyId: cacheBusyId, cache } = useOfflineCacheTrack();

  // Reset to artwork whenever the player opens for a different track.
  useEffect(() => {
    if (open) setTab('artwork');
  }, [open, track?.id]);

  // Escape closes the full-screen player (nice on desktop keyboards).
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setShowFullScreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, setShowFullScreen]);

  if (!open) return null;

  const duration = player.duration > 0 ? player.duration : track?.duration ?? 0;
  const progress = duration > 0 ? Math.min(100, Math.max(0, (player.currentTime / duration) * 100)) : 0;
  const liked = track ? likedIds.includes(track.id) : false;
  const offline = track ? track.source === 'local-device' || Boolean(track.offline) : false;
  const downloading = track ? downloadBusyId === track.id : false;
  const caching = track ? cacheBusyId === track.id : false;
  const volumePct = Math.round((player.muted ? 0 : player.volume) * 100);
  const RepeatIcon = player.repeat === 'one' ? Repeat1 : Repeat;
  const VolumeIcon = player.muted || player.volume === 0 ? VolumeX : player.volume < 0.5 ? Volume1 : Volume2;

  return (
    <section className="fullscreen-player" aria-label="Full-screen player" role="dialog" aria-modal="true">
      {/* Ambient background from artwork */}
      {track ? (
        <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
          <img
            src={track.coverArt}
            alt=""
            className="absolute left-1/2 top-[-12%] h-[62%] w-[130%] -translate-x-1/2 scale-110 object-cover opacity-25 blur-3xl saturate-150"
          />
          <div
            className="absolute inset-0"
            style={{ backgroundImage: 'linear-gradient(to bottom, transparent 0%, var(--bg) 78%, var(--bg) 100%)' }}
          />
        </div>
      ) : null}

      {/* Header */}
      <header className="relative z-10 flex flex-shrink-0 items-center gap-2 px-4 pb-2 pt-[max(14px,env(safe-area-inset-top))] sm:px-6">
        <IconButton label="Close full-screen player" onClick={() => setShowFullScreen(false)}>
          <ChevronDown size={24} />
        </IconButton>
        <div className="min-w-0 flex-1 text-center">
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[var(--text-faint)]">
            Now playing
          </p>
          <p className="truncate text-xs font-semibold text-[var(--text-muted)]">
            {track ? track.album || 'Obsidian Music' : 'Obsidian Music'}
          </p>
        </div>
        <IconButton
          label="Equalizer"
          active={player.showEqualizer}
          onClick={() => setShowEqualizer(!player.showEqualizer)}
        >
          <Disc3 size={20} />
        </IconButton>
      </header>

      {!track ? (
        <div className="relative z-10 flex flex-1 flex-col items-center justify-center gap-3 px-8 text-center">
          <span className="flex h-16 w-16 items-center justify-center rounded-3xl bg-[var(--surface-2)] text-[var(--text-faint)]">
            <Disc3 size={30} />
          </span>
          <p className="text-lg font-bold">Nothing playing</p>
          <p className="max-w-xs text-sm text-[var(--text-muted)]">
            Close this view and pick a track from your library or a catalog.
          </p>
          <button type="button" className="btn btn-primary mt-2" onClick={() => setShowFullScreen(false)}>
            Back to library
          </button>
        </div>
      ) : (
        <>
          {/* Artwork / Lyrics / Queue tabs */}
          <div className="relative z-10 flex flex-shrink-0 justify-center px-4">
            <div className="inline-flex rounded-2xl border border-[var(--border)] bg-[var(--surface-2)] p-1">
              {(
                [
                  ['artwork', 'Artwork', Disc3],
                  ['lyrics', 'Lyrics', Mic2],
                  ['queue', 'Queue', ListMusic],
                ] as Array<[FsTab, string, typeof Disc3]>
              ).map(([key, label, Icon]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setTab(key)}
                  aria-pressed={tab === key}
                  className={cx(
                    'inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold transition-colors',
                    tab === key
                      ? 'bg-[var(--accent)] text-[var(--accent-contrast)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text)]',
                  )}
                >
                  <Icon size={14} /> {label}
                </button>
              ))}
            </div>
          </div>

          {/* Tab content */}
          {tab === 'artwork' ? (
            <div className="scroll-area relative z-10 flex min-h-0 flex-1 flex-col items-center justify-center px-5 py-4">
              <div className="relative my-auto flex w-full max-w-md flex-col items-center">
                <div className="relative">
                  <div
                    className="absolute -inset-4 rounded-[36px] opacity-45 blur-2xl"
                    style={{
                      backgroundImage: `linear-gradient(135deg, var(--accent), transparent 70%)`,
                    }}
                    aria-hidden="true"
                  />
                  <div
                    className={cx(
                      'relative aspect-square w-[min(68vw,300px)] overflow-hidden rounded-[28px] border border-white/10 shadow-2xl',
                      player.isPlaying && 'fs-art-playing',
                    )}
                  >
                    <Cover
                      src={track.coverArt}
                      alt={track.album || track.title}
                      rounded="rounded-[28px]"
                      className="h-full w-full"
                    />
                  </div>
                </div>

                <div className="mt-6 flex w-full items-start gap-2">
                  <div className="min-w-0 flex-1 text-center">
                    <h2 className="break-words text-xl font-extrabold leading-tight tracking-tight sm:text-2xl">
                      {track.title}
                    </h2>
                    <p className="mt-1 truncate text-sm font-medium text-[var(--text-muted)]">
                      {track.artist}
                      {track.album && track.album !== 'Unknown Album' ? ` \u00b7 ${track.album}` : ''}
                    </p>
                  </div>
                </div>

                {/* Quick actions */}
                <div className="mt-3 flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => toggleLike(track.id)}
                    aria-pressed={liked}
                    className={cx('chip', liked && 'active')}
                    title={liked ? 'Remove from Liked' : 'Add to Liked'}
                  >
                    <Heart size={13} fill={liked ? 'currentColor' : 'none'} />
                    {liked ? 'Liked' : 'Like'}
                  </button>
                  <button
                    type="button"
                    className="chip"
                    disabled={downloading}
                    onClick={() => void download(track)}
                    title="Download tagged audio file"
                  >
                    {downloading ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
                    Download
                  </button>
                  {!offline ? (
                    <button
                      type="button"
                      className="chip"
                      disabled={caching}
                      onClick={() => void cache(track)}
                      title="Save for offline playback"
                    >
                      {caching ? (
                        <Loader2 size={13} className="animate-spin" />
                      ) : (
                        <CloudDownload size={13} />
                      )}
                      Offline
                    </button>
                  ) : (
                    <span className="chip chip-static">
                      <CloudDownload size={13} /> Saved offline
                    </span>
                  )}
                </div>

                {/* Seek */}
                <div className="mt-6 w-full">
                  <input
                    type="range"
                    className="range"
                    min={0}
                    max={Math.max(1, duration)}
                    step={0.1}
                    value={Math.min(player.currentTime, Math.max(1, duration))}
                    disabled={duration <= 0}
                    onChange={(event) => seekTo(Number(event.target.value))}
                    aria-label="Seek"
                    style={{ '--p': `${progress}%` } as CSSProperties}
                  />
                  <div className="tabular-nums mt-1.5 flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
                    <span>{formatTime(player.currentTime)}</span>
                    <span>{duration > 0 ? formatTime(duration) : '--:--'}</span>
                  </div>
                </div>

                {/* Transport */}
                <div className="mt-3 flex w-full items-center justify-center gap-3 sm:gap-5">
                  <IconButton
                    label={player.shuffle ? 'Shuffle on' : 'Shuffle off'}
                    active={player.shuffle}
                    onClick={toggleShuffle}
                  >
                    <Shuffle size={19} />
                  </IconButton>
                  <IconButton label="Previous track" onClick={previous}>
                    <SkipBack size={25} fill="currentColor" />
                  </IconButton>
                  <button
                    type="button"
                    onClick={togglePlay}
                    aria-label={player.isPlaying ? 'Pause' : 'Play'}
                    className="flex h-16 w-16 flex-shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] shadow-2xl transition-transform duration-150 hover:scale-105 active:scale-95"
                  >
                    {player.isPlaying ? (
                      <Pause size={28} fill="currentColor" />
                    ) : (
                      <Play size={28} fill="currentColor" className="translate-x-[2px]" />
                    )}
                  </button>
                  <IconButton label="Next track" onClick={() => next(false)}>
                    <SkipForward size={25} fill="currentColor" />
                  </IconButton>
                  <IconButton
                    label={`Repeat: ${player.repeat}`}
                    active={player.repeat !== 'off'}
                    onClick={cycleRepeat}
                    className="relative"
                  >
                    <RepeatIcon size={19} />
                    {player.isPlaying ? (
                      <span className="absolute -right-0.5 -top-0.5">
                        <EqBars />
                      </span>
                    ) : null}
                  </IconButton>
                </div>

                {/* Volume */}
                <div className="mt-4 flex w-full max-w-xs items-center gap-2.5">
                  <button
                    type="button"
                    onClick={toggleMute}
                    aria-label={player.muted ? 'Unmute' : 'Mute'}
                    className="icon-btn icon-btn-sm"
                  >
                    <VolumeIcon size={18} />
                  </button>
                  <input
                    type="range"
                    className="range range-sm"
                    min={0}
                    max={1}
                    step={0.01}
                    value={player.muted ? 0 : player.volume}
                    onChange={(event) => setVolume(Number(event.target.value))}
                    aria-label="Volume"
                    style={{ '--p': `${volumePct}%` } as CSSProperties}
                  />
                  <span className="tabular-nums w-8 text-right text-[11px] text-[var(--text-muted)]">
                    {volumePct}%
                  </span>
                </div>
              </div>
            </div>
          ) : tab === 'lyrics' ? (
            <div className="relative z-10 flex min-h-0 flex-1 flex-col px-3 pb-2">
              <div className="flex items-center justify-center gap-2 px-3 pb-1 pt-3">
                <LyricsSourceNote lyrics={status === 'ready' ? lyrics : null} />
                {status === 'loading' ? (
                  <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                    <Loader2 size={12} className="animate-spin text-[var(--accent)]" /> Searching LRCLIB...
                  </span>
                ) : null}
              </div>
              <div className="min-h-0 flex-1">
                {status === 'loading' ? (
                  <div className="flex h-full flex-col items-center justify-center gap-3 text-[var(--text-muted)]">
                    <Loader2 size={26} className="animate-spin text-[var(--accent)]" />
                    <p className="text-sm">Looking up lyrics for {track.title}...</p>
                  </div>
                ) : (
                  <LyricsView
                    lyrics={status === 'ready' ? lyrics : null}
                    currentTime={player.currentTime}
                    onSeek={lyrics?.type === 'lrc' ? seekTo : undefined}
                    size="full"
                  />
                )}
              </div>
            </div>
          ) : (
            <div className="scroll-area relative z-10 min-h-0 flex-1 px-3 pb-6 pt-3 sm:px-6">
              <div className="mx-auto max-w-2xl">
                <p className="px-2 pb-2 text-[10px] font-bold uppercase tracking-[0.18em] text-[var(--text-faint)]">
                  Playing &middot; {player.queue.length} in queue
                </p>
                <div className="flex flex-col gap-0.5">
                  {player.queue.map((item, index) => (
                    <TrackRow
                      key={`${item.id}-${index}`}
                      track={item}
                      index={index}
                      context={player.queue}
                      onRemove={
                        item.id === track.id && index === player.queueIndex
                          ? undefined
                          : () => removeFromQueue(index)
                      }
                      removeLabel="Remove from queue"
                      removeIcon="x"
                    />
                  ))}
                </div>
                {player.queue.length > 1 ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm mt-3"
                    onClick={() => jumpToQueueIndex(0)}
                  >
                    <Play size={13} /> Jump to start of queue
                  </button>
                ) : null}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
