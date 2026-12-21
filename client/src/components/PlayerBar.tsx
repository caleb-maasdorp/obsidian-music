import type { CSSProperties } from 'react';
import {
  Heart,
  ListMusic,
  Maximize2,
  Mic2,
  Music2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Volume1,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useStore } from '../store';
import { formatTime } from '../utils/format';
import { Cover, IconButton } from './common';

export function PlayerBar() {
  const player = useStore((state) => state.player);
  const likedIds = useStore((state) => state.likedIds);
  const togglePlay = useStore((state) => state.togglePlay);
  const next = useStore((state) => state.next);
  const previous = useStore((state) => state.previous);
  const seekTo = useStore((state) => state.seekTo);
  const setVolume = useStore((state) => state.setVolume);
  const toggleMute = useStore((state) => state.toggleMute);
  const toggleShuffle = useStore((state) => state.toggleShuffle);
  const cycleRepeat = useStore((state) => state.cycleRepeat);
  const toggleLike = useStore((state) => state.toggleLike);
  const setShowLyrics = useStore((state) => state.setShowLyrics);
  const setShowQueue = useStore((state) => state.setShowQueue);
  const setShowEqualizer = useStore((state) => state.setShowEqualizer);
  const setShowFullScreen = useStore((state) => state.setShowFullScreen);

  const track = player.currentTrack;
  const duration = track ? (player.duration > 0 ? player.duration : track.duration) : 0;
  const progress = duration > 0 ? Math.min(100, Math.max(0, (player.currentTime / duration) * 100)) : 0;
  const volumePct = Math.round((player.muted ? 0 : player.volume) * 100);
  const liked = track ? likedIds.includes(track.id) : false;
  const disabled = !track;

  const VolumeIcon = player.muted || player.volume === 0 ? VolumeX : player.volume < 0.5 ? Volume1 : Volume2;
  const RepeatIcon = player.repeat === 'one' ? Repeat1 : Repeat;

  return (
    <footer className="player-bar glass hidden items-center gap-4 px-4 md:flex lg:px-6" aria-label="Player">
      {/* Left: track info */}
      <div className="flex w-[26%] min-w-[190px] items-center gap-3">
        {track ? (
          <>
            <button
              type="button"
              onClick={() => setShowFullScreen(true)}
              aria-label="Open full-screen player"
              className="relative h-14 w-14 flex-shrink-0 overflow-hidden rounded-xl border border-[var(--border)] shadow-lg transition-all duration-200 hover:-translate-y-0.5 hover:border-[var(--border-strong)] hover:shadow-xl active:scale-95"
              title="Open full-screen player"
            >
              <Cover src={track.coverArt} alt={track.album || track.title} className="h-14 w-14" />
            </button>
            <button
              type="button"
              onClick={() => setShowFullScreen(true)}
              className="min-w-0 flex-1 text-left"
              title={track.title}
            >
              <p className="truncate text-[13.5px] font-semibold leading-snug text-[var(--text)]">
                {track.title}
              </p>
              <p className="truncate text-xs text-[var(--text-muted)]">{track.artist}</p>
            </button>
            <IconButton
              label={liked ? 'Remove from Liked' : 'Add to Liked'}
              small
              active={liked}
              onClick={() => toggleLike(track.id)}
            >
              <Heart size={16} fill={liked ? 'currentColor' : 'none'} />
            </IconButton>
          </>
        ) : (
          <>
            <span className="flex h-14 w-14 flex-shrink-0 items-center justify-center rounded-xl bg-[var(--surface-2)] text-[var(--text-faint)]">
              <Music2 size={22} />
            </span>
            <div className="min-w-0">
              <p className="truncate text-[13.5px] font-semibold text-[var(--text-muted)]">Nothing playing</p>
              <p className="truncate text-xs text-[var(--text-faint)]">Pick a track from your library</p>
            </div>
          </>
        )}
      </div>

      {/* Center: transport + seek */}
      <div className="flex min-w-0 flex-1 flex-col items-center gap-1.5">
        <div className="flex items-center gap-1.5">
          <IconButton
            label={player.shuffle ? 'Shuffle on' : 'Shuffle off'}
            small
            active={player.shuffle}
            disabled={disabled}
            onClick={toggleShuffle}
          >
            <Shuffle size={16} />
          </IconButton>
          <IconButton label="Previous track" disabled={disabled} onClick={previous}>
            <SkipBack size={19} fill="currentColor" />
          </IconButton>
          <button
            type="button"
            onClick={togglePlay}
            disabled={disabled}
            aria-label={player.isPlaying ? 'Pause' : 'Play'}
            title={player.isPlaying ? 'Pause' : 'Play'}
            className="mx-1 flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] shadow-lg transition-transform duration-150 hover:scale-105 active:scale-[0.97] disabled:opacity-40 disabled:hover:scale-100"
          >
            {player.isPlaying ? (
              <Pause size={19} fill="currentColor" />
            ) : (
              <Play size={19} fill="currentColor" className="translate-x-[1px]" />
            )}
          </button>
          <IconButton label="Next track" disabled={disabled} onClick={() => next(false)}>
            <SkipForward size={19} fill="currentColor" />
          </IconButton>
          <IconButton
            label={`Repeat: ${player.repeat}`}
            small
            active={player.repeat !== 'off'}
            disabled={disabled}
            onClick={cycleRepeat}
          >
            <RepeatIcon size={16} />
          </IconButton>
        </div>

        <div className="flex w-full max-w-xl items-center gap-2">
          <span className="tabular-nums w-10 flex-shrink-0 text-right text-[11px] text-[var(--text-muted)]">
            {formatTime(player.currentTime)}
          </span>
          <input
            type="range"
            className="range"
            min={0}
            max={Math.max(1, duration)}
            step={0.1}
            value={Math.min(player.currentTime, Math.max(1, duration))}
            disabled={disabled || duration <= 0}
            onChange={(event) => seekTo(Number(event.target.value))}
            aria-label="Seek"
            style={{ '--p': `${progress}%` } as CSSProperties}
          />
          <span className="tabular-nums w-10 flex-shrink-0 text-[11px] text-[var(--text-muted)]">
            {duration > 0 ? formatTime(duration) : '--:--'}
          </span>
        </div>
      </div>

      {/* Right: views + volume + fullscreen */}
      <div className="flex w-[24%] min-w-[220px] items-center justify-end gap-0.5">
        <IconButton
          label="Lyrics"
          small
          active={player.showLyrics}
          disabled={disabled}
          onClick={() => setShowLyrics(!player.showLyrics)}
        >
          <Mic2 size={17} />
        </IconButton>
        <IconButton
          label="Queue"
          small
          active={player.showQueue}
          disabled={disabled}
          onClick={() => setShowQueue(!player.showQueue)}
        >
          <ListMusic size={17} />
        </IconButton>
        <IconButton
          label="Equalizer"
          small
          active={player.showEqualizer}
          onClick={() => setShowEqualizer(!player.showEqualizer)}
        >
          <SlidersHorizontal size={17} />
        </IconButton>
        <span className="mx-1.5 h-6 w-px bg-[var(--border)]" aria-hidden="true" />
        <IconButton
          label={player.muted ? 'Unmute' : 'Mute'}
          small
          onClick={toggleMute}
          disabled={!track}
        >
          <VolumeIcon size={18} />
        </IconButton>
        <input
          type="range"
          className="range range-sm w-24"
          min={0}
          max={1}
          step={0.01}
          value={player.muted ? 0 : player.volume}
          disabled={!track}
          onChange={(event) => setVolume(Number(event.target.value))}
          aria-label="Volume"
          style={{ '--p': `${volumePct}%` } as CSSProperties}
        />
        <IconButton
          label="Full-screen player"
          small
          disabled={disabled}
          onClick={() => setShowFullScreen(true)}
        >
          <Maximize2 size={16} />
        </IconButton>
      </div>
    </footer>
  );
}
