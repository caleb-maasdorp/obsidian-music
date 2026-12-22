import {
  ListMusic,
  Menu,
  Settings,
  SlidersHorizontal,
  QrCode,
  Wifi,
  WifiOff,
  Search,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useStore } from '../store';
import type { ViewId } from '../types';
import { cx } from '../utils/format';
import { IconButton } from './common';
import { SyncModal } from './SyncModal';

const VIEW_TITLES: Record<ViewId, string> = {
  home: 'Home',
  search: 'Search',
  playlists: 'Playlists',
  library: 'Your Library',
  settings: 'Settings',
};

export function TopBar({ online }: { online: boolean }) {
  const activeView = useStore((state) => state.activeView);
  const setActiveView = useStore((state) => state.setActiveView);
  const setMobileOpen = useStore((state) => state.setMobileSidebarOpen);
  const showQueue = useStore((state) => state.player.showQueue);
  const setShowQueue = useStore((state) => state.setShowQueue);
  const showEqualizer = useStore((state) => state.player.showEqualizer);
  const setShowEqualizer = useStore((state) => state.setShowEqualizer);
  const hasTrack = useStore((state) => Boolean(state.player.currentTrack));
  const [syncModalOpen, setSyncModalOpen] = useState(false);

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // Don't interfere if user is typing in a form element
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;

      // Ctrl+K or Cmd+K focuses the search bar / navigates to Search view
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setActiveView('search');
      }

      // / key (when not in a search-like context) focuses the search bar
      if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        event.preventDefault();
        setActiveView('search');
      }

      // Ctrl+Shift+S navigates to Search tab
      if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 's') {
        event.preventDefault();
        setActiveView('search');
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [setActiveView]);

  return (
    <header className="topbar sticky top-0 z-30 border-b border-[var(--border)]">
      <div className="flex h-14 items-center gap-2 px-4 sm:px-6 lg:px-8">
        {/* Left: navigation + current view title */}
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <IconButton
            label="Open navigation"
            small
            className="lg:hidden"
            onClick={() => setMobileOpen(true)}
          >
            <Menu size={19} />
          </IconButton>

          <h2 className="min-w-0 truncate text-[15px] font-bold tracking-tight">
            {VIEW_TITLES[activeView]}
          </h2>
        </div>

        {/* Center: Spotify-style frosted search pill */}
        <button
          type="button"
          onClick={() => setActiveView('search')}
          aria-label="Search songs, artists, albums"
          className="hidden md:flex items-center justify-between gap-2 px-3.5 py-1.5 rounded-full bg-white/[0.06] hover:bg-white/[0.1] border border-white/10 text-xs text-zinc-400 w-56 sm:w-72 transition-colors"
        >
          <span className="flex min-w-0 items-center gap-2">
            <Search size={14} className="flex-shrink-0" />
            <span className="truncate">Search songs, artists, albums...</span>
          </span>
          <kbd className="flex-shrink-0 rounded-md border border-white/10 bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-semibold text-zinc-400">
            Ctrl K
          </kbd>
        </button>

        {/* Right: status + controls */}
        <div className="flex flex-1 items-center justify-end gap-2">
          <span
            className={cx(
              'inline-flex flex-shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold',
              online
                ? 'border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-muted)]'
                : 'border-amber-400/30 bg-amber-400/10 text-amber-200',
            )}
            title={online ? 'Online - catalogs and lyrics are reachable' : 'Offline - your library and cached tracks still play'}
          >
            {online ? <Wifi size={12} /> : <WifiOff size={12} />}
            <span className="hidden sm:inline">{online ? 'Online' : 'Offline'}</span>
          </span>

          <IconButton
            label="Search"
            small
            className="md:hidden"
            onClick={() => setActiveView('search')}
          >
            <Search size={17} />
          </IconButton>
          <IconButton
            label="Queue"
            small
            active={showQueue}
            disabled={!hasTrack}
            onClick={() => setShowQueue(!showQueue)}
            className="hidden lg:inline-flex"
          >
            <ListMusic size={17} />
          </IconButton>
          <IconButton
            label="Equalizer"
            small
            active={showEqualizer}
            onClick={() => setShowEqualizer(!showEqualizer)}
          >
            <SlidersHorizontal size={17} />
          </IconButton>
          <IconButton
            label="Settings"
            small
            active={activeView === 'settings'}
            className="lg:hidden"
            onClick={() => setActiveView('settings')}
          >
            <Settings size={17} />
          </IconButton>
          <IconButton
            label="Sync Devices"
            small
            onClick={() => setSyncModalOpen(true)}
            className="flex items-center gap-2 rounded-lg border border-[var(--border)] px-3 py-2 text-[11px] hover:bg-[var(--surface-3)]"
          >
            <QrCode size={17} /> Sync
          </IconButton>
        </div>
      </div>
      <SyncModal isOpen={syncModalOpen} setIsOpen={setSyncModalOpen} />
    </header>
  );
}
