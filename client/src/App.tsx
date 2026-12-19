import { useEffect } from 'react';
import { Equalizer } from './components/Equalizer';
import { FullScreenPlayer } from './components/FullScreenPlayer';
import { InternetArchiveView } from './components/InternetArchiveView';
import { HomeView } from './components/HomeView';

import { LibraryView } from './components/LibraryView';
import { MobileDock } from './components/MobileDock';
import { PlayerBar } from './components/PlayerBar';
import { PlaylistsView } from './components/PlaylistsView';
import { RightPanel } from './components/RightPanel';
import { SettingsView } from './components/SettingsView';
import { Sidebar } from './components/Sidebar';
import { SoundCloudView } from './components/SoundCloudView';
import { SubsonicView } from './components/SubsonicView';
import { Toast } from './components/Toast';
import { TopBar } from './components/TopBar';
import { useAppHeight, useOnlineStatus } from './hooks';
import { useStore } from './store';
import type { ViewId } from './types';
import { cx } from './utils/format';

function ActiveView({ view }: { view: ViewId }) {
  switch (view) {
    case 'home':
      return <HomeView />;
    case 'soundcloud':
      return <SoundCloudView />;
    case 'internet-archive':
      return <InternetArchiveView />;
    case 'subsonic':
      return <SubsonicView />;
    case 'playlists':
      return <PlaylistsView />;
    case 'settings':
      return <SettingsView />;
    case 'library':
    default:
      return <LibraryView />;
  }
}

export function App() {
  const activeView = useStore((state) => state.activeView);
  const theme = useStore((state) => state.theme);
  const sidebarCollapsed = useStore((state) => state.sidebarCollapsed);
  const fullScreenOpen = useStore((state) => state.player.showFullScreen);

  const online = useOnlineStatus();
  useAppHeight();

  // Apply theme tokens to <html> so the body background and portals inherit them.
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  // Lock background scrolling while the full-screen player is open (iOS-friendly).
  useEffect(() => {
    if (!fullScreenOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [fullScreenOpen]);

  return (
    <div className={cx('app-shell', sidebarCollapsed && 'sb-collapsed')}>
      <Sidebar />

      <div className="app-main">
        <TopBar online={online} />
        <main className="app-content mx-auto w-full max-w-[1440px] px-4 pt-6 sm:px-6 lg:px-8">
          <ActiveView view={activeView} />
        </main>
      </div>

      <PlayerBar />
      <RightPanel />
      <MobileDock />

      <FullScreenPlayer />
      <Equalizer />
      <Toast />
    </div>
  );
}
