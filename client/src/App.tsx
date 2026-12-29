import { useEffect, useState } from 'react';
import { Equalizer } from './components/Equalizer';
import { PrivacyLockOverlay } from './components/PrivacyLockOverlay';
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
import { cx } from './utils/format';
import { startAutoSyncScheduler, syncProvider } from './utils/librarySync';
import { isPrivacyLockEnabled, PRIVACY_LOCK_EVENT } from './utils/privacyLock';
import { completePendingAuth } from './utils/streamingAccounts';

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
  const sidebarCollapsed = useStore((state) => state.sidebarCollapsed);
  const fullScreenOpen = useStore((state) => state.player.showFullScreen);

  const online = useOnlineStatus();
  useAppHeight();
  const [locked, setLocked] = useState(() => isPrivacyLockEnabled());

  // Apply theme tokens to <html> so the body background and portals inherit them.
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  // Finish Spotify / Last.fm OAuth redirects and keep connected accounts syncing.
  useEffect(() => {
    void completePendingAuth().then((result) => {
      if (!result) return;
      const notify = useStore.getState().notify;
      notify(result.message, result.ok ? 'success' : 'error');
      if (result.ok && result.provider) {
        void syncProvider(result.provider, { manual: true }).catch(() => {
          // syncProvider already reports failures through a toast.
        });
      }
    });
    return startAutoSyncScheduler();
  }, []);

  // Optional passcode lock: re-lock when returning from background or on demand.
  useEffect(() => {
    const handleLockNow = () => setLocked(true);
    let hiddenAt = 0;
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        return;
      }
      if (hiddenAt > 0 && isPrivacyLockEnabled()) setLocked(true);
      hiddenAt = 0;
    };
    window.addEventListener(PRIVACY_LOCK_EVENT, handleLockNow);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener(PRIVACY_LOCK_EVENT, handleLockNow);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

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
    <>
      <div
        aria-hidden={locked ? true : undefined}
        inert={locked}
        className={cx(
          'app-shell flex h-full w-full min-w-0 gap-2 overflow-hidden bg-black p-2',
          sidebarCollapsed && 'sb-collapsed',
        )}
      >
        <Sidebar />

        <main className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-white/[0.06] bg-[#0e0e11]">
          <div className="scroll-area flex-1 min-h-0 overflow-y-auto">
            <TopBar online={online} />
            <div
              key={
                profilePage
                  ? `profile-${profilePage.type}-${profilePage.id ?? (profilePage.type === 'artist' ? profilePage.name : profilePage.title)}`
                  : `view-${activeView}`
              }
              className="animate-page-enter app-content mx-auto w-full max-w-[1440px] px-4 pt-4 pb-40 sm:px-6 md:pb-28 lg:px-8"
            >
              {profilePage ? <ProfilePage page={profilePage} /> : <ActiveView view={activeView} />}
            </div>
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
      {locked ? <PrivacyLockOverlay onUnlock={() => setLocked(false)} /> : null}
    </>
  );
}
