import { Heart, MoreHorizontal, Play, Trash2 } from 'lucide-react';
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
  context?: Track[];
}

export function TrackRow({
  track,
  index,
  selected,
  showAlbum = true,
  onRemove,
  removeLabel = 'Remove',
  context,
}: TrackRowProps) {
  const playedTrackId = useStore((state) => state.player.currentTrack?.id);
  const isPlaying = useStore((state) => state.player.isPlaying);
  const likedIds = useStore((state) => state.likedIds);
  const toggleLike = useStore((state) => state.toggleLike);
  const playTrack = useStore((state) => state.playTrack);
  const openTrackContextMenu = useStore((state) => state.openTrackContextMenu);
  const openArtistPage = useStore((state) => state.openArtistPage);
  const openAlbumPage = useStore((state) => state.openAlbumPage);

  const liked = likedIds.includes(track.id);
  const isCurrent = playedTrackId === track.id;
  const safeIndex = index !== undefined ? index : 0;

  const handlePlay = () => {
    playTrack(track, context && context.length > 0 ? context : [track]);
  };

  const handleContextMenu = (x: number, y: number) => {
    openTrackContextMenu(track, x, y);
  };

  return (
    <div
      role="row"
      onDoubleClick={handlePlay}
      onContextMenu={(event) => {
        event.preventDefault();
        handleContextMenu(event.clientX, event.clientY);
      }}
      className={cx(
        'group flex w-full min-w-0 flex-row items-center gap-3 rounded-lg px-3 py-2 transition-colors duration-150 hover:bg-white/[0.06]',
        selected && 'bg-white/[0.08]',
      )}
    >
      {/* 1. Index / play indicator */}
      <button
        type="button"
        onClick={handlePlay}
        aria-label={`Play ${track.title}`}
        title={`Play ${track.title}`}
        className="relative hidden h-6 w-6 shrink-0 items-center justify-center rounded-md text-xs tabular-nums text-zinc-400 transition-colors hover:text-white sm:flex"
      >
        <span className={cx('group-hover:opacity-0', isCurrent && 'text-emerald-400 opacity-0')}>
          {safeIndex + 1}
        </span>
        <Play
          size={13}
          fill="currentColor"
          className="absolute opacity-0 transition-opacity group-hover:opacity-100"
        />
        {isCurrent && isPlaying ? (
          <span className="absolute bottom-0 right-0 h-1.5 w-1.5 rounded-full bg-emerald-400" />
        ) : null}
      </button>

      {/* 2. 40x40 cover + title over clickable artist */}
      <div className="flex min-w-0 flex-1 items-center gap-3 pr-2">
        <button
          type="button"
          onClick={handlePlay}
          aria-label={`Play ${track.title}`}
          className="h-10 w-10 shrink-0 overflow-hidden rounded-md"
        >
          <Cover
            src={track.coverArt}
            alt={track.album || track.title}
            rounded="rounded-md"
            className="h-10 w-10"
          />
        </button>
        <div className="flex min-w-0 flex-1 flex-col">
          <button
            type="button"
            onClick={handlePlay}
            className={cx(
              'truncate text-left text-[13.5px] font-medium transition-colors hover:underline',
              isCurrent ? 'text-emerald-400' : 'text-white',
            )}
            title={track.title}
          >
            {track.title}
          </button>
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              openArtistPage({ name: track.artist });
            }}
            className="w-fit max-w-full truncate text-left text-xs text-zinc-400 transition-colors hover:text-white hover:underline"
            title={track.artist}
          >
            {track.artist}
          </button>
        </div>
      </div>

      {/* 3. Clickable album (md+) */}
      {showAlbum ? (
        <div className="hidden min-w-0 md:block md:w-1/4 md:shrink-0 md:pr-4">
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              openAlbumPage({ title: track.album || 'Single', artist: track.artist });
            }}
            className="block w-full truncate text-left text-sm text-zinc-400 transition-colors hover:text-white hover:underline"
            title={track.album || 'Single'}
          >
            {track.album || 'Single'}
          </button>
        </div>
      ) : null}

      {/* 4. Heart + duration + more */}
      <div className="ml-auto flex shrink-0 items-center gap-2 sm:gap-3">
        {onRemove ? (
          <button
            type="button"
            title={removeLabel}
            aria-label={removeLabel}
            onClick={(event) => {
              event.stopPropagation();
              onRemove();
            }}
            className="rounded-md p-1 text-zinc-500 opacity-0 transition-colors hover:bg-white/10 hover:text-red-300 group-hover:opacity-100"
          >
            <Trash2 size={14} />
          </button>
        ) : null}
        <button
          type="button"
          aria-label={liked ? 'Unlike' : 'Like'}
          title={liked ? 'Remove from Liked Songs' : 'Save to Liked Songs'}
          onClick={(event) => {
            event.stopPropagation();
            toggleLike(track.id);
          }}
          className={cx(
            'rounded-md p-1 transition-colors',
            liked ? 'text-emerald-400' : 'text-zinc-400 hover:text-white',
          )}
        >
          <Heart size={15} fill={liked ? 'currentColor' : 'none'} />
        </button>

        <span className="hidden w-9 text-right text-xs tabular-nums text-zinc-500 sm:inline">
          {track.duration > 0 ? formatTime(track.duration) : '--:--'}
        </span>

        <button
          type="button"
          aria-label="More options"
          title="More options"
          onClick={(event) => {
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            handleContextMenu(rect.left, rect.bottom + 4);
          }}
          className="rounded-md p-1 text-zinc-400 transition-colors hover:bg-white/10 hover:text-white"
        >
          <MoreHorizontal size={16} />
        </button>
      </div>
    </div>
  );
}
