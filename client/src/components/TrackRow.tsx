import { Check, Heart, Zap } from 'lucide-react';
import { useStore } from '../store';
import type { Track } from '../types';
import { cx, formatTime } from '../utils/format';
import { Cover } from './common';

interface TrackRowProps {
  track: Track;
  index?: number;
  onToggleSelect?: () => void;
  selected?: boolean;
  showAlbum?: boolean;
  onRemove?: () => void;
  removeLabel?: string;
  removeIcon?: 'trash' | 'x';
  context?: Track[];
}

export function TrackRow({
  track,
  index,
  onToggleSelect,
  selected,
  showAlbum,
}: TrackRowProps) {
  const currentTrack = useStore((state) => state.player.currentTrack);
  const isPlaying = useStore((state) => state.player.isPlaying);
  const likedIds = useStore((state) => state.likedIds);

  const isCurrent = currentTrack?.id === track.id;
  const playingThis = isCurrent && isPlaying;
  const liked = likedIds.includes(track.id);

  const safeIndex = index !== undefined ? index : 0;

  return (
    <div
      className={cx(
        'group relative w-full border-b border-white/5 last:border-none transition-colors',
        isCurrent ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--surface-2)]',
        selected && 'bg-[var(--accent-soft)]',
      )}
    >
      {onToggleSelect ? (
        <button
          type="button"
          onClick={onToggleSelect}
          aria-label={selected ? 'Remove from selection' : 'Include in selection'}
          aria-pressed={selected}
          className={cx(
            'flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-md border transition-colors',
            selected ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]' : 'border-[var(--border-strong)] text-transparent hover:border-[var(--accent)]',
          )}
        >
          <Check size={13} strokeWidth={3} />
        </button>
      ) : safeIndex !== undefined ? (
        <span className="tabular-nums w-5 flex-shrink-0 text-center text-xs text-[var(--text-faint)] sm:block">
          {safeIndex + 1}
        </span>
      ) : null}

      {/* Column 1: Track number */}
      <div className="w-8 flex flex-col items-center justify-start">
        <span className="tabular-nums text-center text-xs text-[var(--text-faint)]">
          {safeIndex + 1}
        </span>
      </div>

      {/* Column 2: Cover + Title + Artist (flex-1 on desktop) */}
      <div className="flex-1 min-w-0 flex flex-col gap-0.5">
        <Cover
          src={track.coverArt}
          alt={track.album || track.title}
          rounded="rounded-lg"
          className="w-10 h-10 object-cover rounded-lg"
        />
        <p className="text-white font-medium truncate line-clamp-1">{track.title}</p>
        <p className="text-xs text-zinc-400 hover:underline cursor-pointer truncate line-clamp-1">
          {track.artist}
        </p>
        {showAlbum && !playingThis ? (
          <p className="text-[10px] text-zinc-400 truncate line-clamp-1">
            {track.album} · Single
          </p>
        ) : null}
      </div>

      {/* Column 3: Album Name (desktop only, md:block) */}
      <div className="hidden md:block w-24 min-w-0 pr-2">
        <p className="text-sm text-zinc-400 hover:underline truncate line-clamp-1">
          {track.album}
        </p>
      </div>

      {/* Column 4: Heart, Duration, More */}
      <div className="flex items-center gap-3 shrink-0">
        {/* Heart Like button */}
        <Heart
          size={15}
          fill={liked ? 'currentColor' : 'none'}
        />

        {/* Duration */}
        <span className="text-xs text-zinc-500">
          {track.duration > 0 ? formatTime(track.duration) : '--:--'}
        </span>

        {/* More ••• button */}
        <div
          className="flex items-center gap-1.5 rounded-full bg-zinc-800 p-0.5 hover:bg-zinc-700 transition-colors"
        >
          <Zap size={13} className="text-zinc-400" />
        </div>
      </div>
    </div>
  );
}