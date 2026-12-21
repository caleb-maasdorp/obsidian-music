import {
  ListMusic,
  Menu,
  // @ts-ignore - Mic2 is used in JSX but flagged erroneously
  Mic2,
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
  const [searchVisible, setSearchVisible] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [syncModalOpen, setSyncModalOpen] = useState(false);

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // Don't interfere if user is typing in a form element
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;

      // Ctrl+K or Cmd+K focuses the search bar
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearchVisible(true);
        setTimeout(() => {
          // TODO: focus the input via a ref
        }, 10);
      }

      // / key (when not in a search-like context) focuses the search bar
      if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        event.preventDefault();
        setSearchVisible(true);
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
        <IconButton
          label="Open navigation"
          small
          className="lg:hidden"
          onClick={() => setMobileOpen(true)}
        >
          <Menu size={19} />
        </IconButton>

        <h2 className="min-w-0 flex-1 truncate text-[15px] font-bold tracking-tight">
          {VIEW_TITLES[activeView]}
        </h2>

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

        {/* Global search bar - visible when search is focused/open */}
        {searchVisible ? (
          <div className="flex items-center gap-2">
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setSearchVisible(false);
                  setSearchQuery('');
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  setActiveView('search');
                  setSearchQuery('');
                }
              }}
              className="input rounded-lg border border-[var(--border)] px-3 py-2 text-[13px] font-medium placeholder-[Search tracks, artists, albums, or playlists.] focus:outline-none focus:ring-2 focus:ring-[var(--accent)] focus:border-[var(--accent)]"
              placeholder="Search tracks, artists, albums, or playlists... (Ctrl+K or /)"
            />
            <button
              type="button"
              onClick={() => {
                setSearchVisible(false);
                setSearchQuery('');
              }}
              className="rounded-lg border border-[var(--border)] px-3 py-2 text-[11px] hover:bg-[var(--surface-3)]"
            >
              Cancel
            </button>
          </div>
        ) : (
          // Search button that opens the search bar
          <IconButton
            label="Search"
            small
            onClick={() => setSearchVisible(true)}
            className="flex items-center gap-2 rounded-lg border border-[var(--border)] px-3 py-2 text-[11px] hover:bg-[var(--surface-3)]"
          >
            <Search size={17} /> Search
          </IconButton>
        )}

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
        {/* Sync Devices button - visible on desktop (sm+) next to Online badge */}
        <IconButton
          label="Sync Devices"
          small
          onClick={() => setSyncModalOpen(true)}
          className="flex items-center gap-2 rounded-lg border border-[var(--border)] px-3 py-2 text-[11px] hover:bg-[var(--surface-3)]"
        >
          <QrCode size={17} /> Sync
        </IconButton>
      </div>
      <SyncModal isOpen={syncModalOpen} setIsOpen={setSyncModalOpen} />
    </header>
  );
}