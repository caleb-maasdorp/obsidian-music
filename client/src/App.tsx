import { useEffect } from 'react';
import { Equalizer } from './components/Equalizer';
import { FullScreenPlayer } from './components/FullScreenPlayer';
import { HomeView } from './components/HomeView';
import { LibraryView } from './components/LibraryView';
import { MobileDock } from './components/MobileDock';
import { PlayerBar } from './components/PlayerBar';
import { PlaylistsView } from './components/PlaylistsView';
import { ProfilePage } from './components/ProfilePages';
import { RightPanel } from './components/RightPanel';
import { SearchView } from './components/SearchView';
import { SettingsView } from './components/SettingsView';
import { Sidebar } from './components/Sidebar';
import { Toast } from './components/Toast';
import { TopBar } from './components/TopBar';
import { useAppHeight, useOnlineStatus } from './hooks';
import { useStore } from './store';
import { TrackContextMenu } from './components/TrackContextMenu';
import type { ViewId } from './types';

function ActiveView({ view }: { view: ViewId }) {
  switch (view) {
    case 'home':
      return <HomeView />;
    case 'search':
      return <SearchView />;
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
  const profilePage = useStore((state) => state.profilePage);
  const theme = useStore((state) => state.theme);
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
    <div className="flex flex-1 w-full min-w-0 h-full overflow-hidden">
      <Sidebar />

      <main className="flex-1 min-w-0 w-full h-full overflow-y-auto">
        <TopBar online={online} />
        <div
          key={
            profilePage
              ? `profile-${profilePage.type}-${profilePage.id ?? (profilePage.type === 'artist' ? profilePage.name : profilePage.title)}`
              : `view-${activeView}`
          }
          className="animate-page-enter w-full"
        >
          {profilePage ? <ProfilePage page={profilePage} /> : <ActiveView view={activeView} />}
        </div>
      </main>

      <RightPanel />
      <TrackContextMenu />

      <PlayerBar />
      <MobileDock />
      <FullScreenPlayer />
      <Equalizer />
      <Toast />
    </div>
  );
}