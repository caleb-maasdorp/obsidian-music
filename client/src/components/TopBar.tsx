import {
  ListMusic,
  Menu,
  Mic2,
  Settings,
  SlidersHorizontal,
  QrCode,
  Wifi,
  WifiOff,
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
  const showLyrics = useStore((state) => state.player.showLyrics);
  const showEqualizer = useStore((state) => state.player.showEqualizer);
  const setShowQueue = useStore((state) => state.setShowQueue);
  const setShowLyrics = useStore((state) => state.setShowLyrics);
  const setShowEqualizer = useStore((state) => state.setShowEqualizer);
  const hasTrack = useStore((state) => Boolean(state.player.currentTrack));
  const [syncModalOpen, setSyncModalOpenLocal] = useState(false);

  useEffect(() => {
    setSyncModalOpenLocal(syncModalOpen);
  }, [syncModalOpen]);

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

        <IconButton
          label="Lyrics"
          small
          active={showLyrics}
          disabled={!hasTrack}
          onClick={() => setShowLyrics(!showLyrics)}
          className="hidden lg:inline-flex"
        >
          <Mic2 size={17} />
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
          label="Sync via QR"
          small
          className="lg:hidden"
          onClick={() => setSyncModalOpenLocal(true)}
        >
          <QrCode size={17} />
        </IconButton>
      </div>
      <SyncModal isOpen={syncModalOpen} setIsOpen={setSyncModalOpenLocal} />
    </header>
  );
}
