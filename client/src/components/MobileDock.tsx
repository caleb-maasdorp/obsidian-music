import {
  Home,
  Library,
  ListMusic,
  Pause,
  Play,
  Search,
  SkipForward,
  Settings,
} from 'lucide-react';
import { useStore } from '../store';
import type { ViewId } from '../types';
import { cx, formatTime } from '../utils/format';
import { Cover } from './common';

const TABS: Array<{ id: ViewId; label: string; icon: typeof Library }> = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'search', label: 'Search', icon: Search },
  { id: 'library', label: 'Library', icon: Library },
  { id: 'playlists', label: 'Playlists', icon: ListMusic },
  { id: 'settings', label: 'Settings', icon: Settings },
];

/** Compact now-playing bar + bottom tab bar, shown on phones (below md). */
export function MobileDock() {
  const player = useStore((state) => state.player);
  const activeView = useStore((state) => state.activeView);
  const setActiveView = useStore((state) => state.setActiveView);
  const togglePlay = useStore((state) => state.togglePlay);
  const next = useStore((state) => state.next);
  const setShowFullScreen = useStore((state) => state.setShowFullScreen);

  const track = player.currentTrack;
  const duration = player.duration > 0 ? player.duration : track?.duration ?? 0;
  const progress = duration > 0 ? Math.min(100, Math.max(0, (player.currentTime / duration) * 100)) : 0;

  return (
    <div className="mobile-dock glass md:hidden">
      {track ? (
        <div className="relative flex items-center gap-3 border-b border-[var(--border)] px-3 py-2.5">
          <div className="absolute left-0 right-0 top-0 h-[2px] bg-[var(--surface-3)]">
            <div
              className="h-full bg-[var(--accent)] transition-[width] duration-200"
              style={{ width: `${progress}%` }}
            />
          </div>
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
            onClick={() => setShowFullScreen(true)}
            aria-label={`Open full-screen player for ${track.title}`}
          >
            <Cover src={track.coverArt} alt={track.album || track.title} className="h-10 w-10" rounded="rounded-lg" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-semibold leading-snug">{track.title}</span>
              <span className="block truncate text-[11px] text-[var(--text-muted)]">
                {track.artist}
                {duration > 0 ? ` \u00b7 ${formatTime(player.currentTime)} / ${formatTime(duration)}` : ''}
              </span>
            </span>
          </button>
          <button
            type="button"
            onClick={togglePlay}
            aria-label={player.isPlaying ? 'Pause' : 'Play'}
            className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] hover:bg-white/[0.06] transition-colors duration-150"
          >
            {player.isPlaying ? (
              <Pause size={17} fill="currentColor" />
            ) : (
              <Play size={17} fill="currentColor" className="translate-x-[1px]" />
            )}
          </button>
          <button
            type="button"
            onClick={() => next(false)}
            aria-label="Next track"
            className="icon-btn icon-btn-sm flex-shrink-0"
          >
            <SkipForward size={17} fill="currentColor" />
          </button>
        </div>
      ) : null}

      <nav className="grid grid-cols-5 px-1 pb-1 pt-1" aria-label="Mobile navigation">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const active = activeView === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveView(tab.id)}
              aria-current={active ? 'page' : undefined}
              className={cx(
                'flex flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[10px] font-semibold transition-colors',
                active ? 'text-[var(--accent)]' : 'text-[var(--text-faint)]',
              )}
            >
              <Icon size={19} />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
