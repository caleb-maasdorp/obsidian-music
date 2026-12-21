import { Heart, Zap } from 'lucide-react';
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
  context?: Track[];
}

export function TrackRow({
  track,
  index,
  selected,
}: TrackRowProps) {
const liked = false;

  const safeIndex = index !== undefined ? index : 0;

  return (
    <div
      style={{ display: 'flex', alignItems: 'center' }}
      className={cx(
        'flex flex-row items-center gap-3 w-full px-3 py-2 rounded-lg hover:bg-white/[0.06] transition-colors duration-150',
        selected && 'bg-[var(--accent-soft)]',
      )}
    >
      {/* Single track index # - no duplicate */}
      <span
        className="w-6 text-center text-xs text-zinc-400 shrink-0 tabular-nums"
      >
        {safeIndex + 1}
      </span>

      {/* Cover art: 40x40 rounded-md */}
      <Cover
        src={track.coverArt}
        alt={track.album || track.title}
        rounded="rounded-md"
        className="w-10 h-10 rounded-md shrink-0"
      />

      {/* Title + clickable Artist (vertically stacked within column) */}
      <div className="flex flex-col flex-1 min-w-0 pr-3">
        <p className="text-white font-medium truncate line-clamp-1">{track.title}</p>
        <p className="text-xs text-zinc-400 hover:underline cursor-pointer truncate line-clamp-1">
          {track.artist}
        </p>
      </div>

      {/* Clickable Album column (md+ only) */}
      <div className="hidden md:block w-1/4 min-w-0 pr-4 text-sm text-zinc-400 hover:underline truncate">
        {track.album}
      </div>

      {/* Right cluster: Heart + Duration + ••• */}
      <div className="flex items-center gap-3 shrink-0 ml-auto">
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