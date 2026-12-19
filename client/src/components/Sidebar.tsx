import {
  ChevronLeft,
  ChevronRight,
  CloudDownload,
  Home,
  Library,
  ListMusic,
  Music2,
  PanelLeftClose,
  Settings,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useStore } from '../store';
import type { ViewId } from '../types';
import { cx } from '../utils/format';

interface NavItem {
  id: ViewId;
  label: string;
  icon: LucideIcon;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'library', label: 'Library', icon: Library },
  { id: 'soundcloud', label: 'SoundCloud', icon: CloudDownload },
  { id: 'playlists', label: 'Playlists', icon: ListMusic },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export function Sidebar() {
  const activeView = useStore((state) => state.activeView);
  const setActiveView = useStore((state) => state.setActiveView);
  const playlists = useStore((state) => state.playlists);
  const sidebarCollapsed = useStore((state) => state.sidebarCollapsed);
  const toggleSidebar = useStore((state) => state.toggleSidebar);
  const mobileOpen = useStore((state) => state.mobileSidebarOpen);
  const setMobileOpen = useStore((state) => state.setMobileSidebarOpen);
  const libraryCount = useStore((state) => state.library.length);
  const soundcloudEnabled = useStore((state) => state.apiSettings.soundcloudEnabled);
  const navItems = NAV_ITEMS.filter((item) => item.id !== 'soundcloud' || soundcloudEnabled);

  const go = (view: ViewId) => {
    setActiveView(view);
    setMobileOpen(false);
  };

  return (
    <>
      {mobileOpen ? (
        <button
          type="button"
          aria-label="Close navigation"
          className="fixed inset-0 z-[70] bg-black/60 lg:hidden"
          onClick={() => setMobileOpen(false)}
        />
      ) : null}

      <aside
        className={cx(
          'app-sidebar glass',
          mobileOpen && 'mobile-open',
          sidebarCollapsed && 'sb-mini',
        )}
        aria-label="Primary navigation"
      >
        <div className="sb-row flex items-center gap-2.5 px-4 pb-3 pt-5">
          <span className="brand-grad flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-2xl text-[var(--accent-contrast)] shadow-lg">
            <Music2 size={20} strokeWidth={2.6} />
          </span>
          <div className="sb-label min-w-0 flex-1">
            <p className="truncate text-[15px] font-extrabold leading-tight tracking-tight">
              Obsidian <span className="text-grad">Music</span>
            </p>
            <p className="truncate text-[10px] font-medium uppercase tracking-[0.18em] text-[var(--text-faint)]">
              Free &amp; legal
            </p>
          </div>
          <button
            type="button"
            className="icon-btn icon-btn-sm lg:hidden"
            aria-label="Close navigation"
            onClick={() => setMobileOpen(false)}
          >
            <X size={17} />
          </button>
        </div>

        <nav className="scroll-area flex-1 px-3 pb-3">
          <p className="sb-label mb-1.5 px-2.5 pt-2 text-[10px] font-bold uppercase tracking-[0.16em] text-[var(--text-faint)]">
            Discover
          </p>
          <div className="flex flex-col gap-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeView === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  title={item.label}
                  onClick={() => go(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className={cx(
                    'nav-item sb-row',
                    active && 'active',
                    sidebarCollapsed && 'lg:justify-center lg:px-0',
                  )}
                >
                  <Icon size={18} className="flex-shrink-0" />
                  <span className="sb-label flex-1 truncate">{item.label}</span>
                  {item.id === 'library' && libraryCount > 0 ? (
                    <span className="sb-label tabular-nums rounded-full bg-[var(--surface-3)] px-2 py-0.5 text-[10.5px] font-bold text-[var(--text-muted)]">
                      {libraryCount}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          <p className="sb-label mb-1.5 mt-5 px-2.5 text-[10px] font-bold uppercase tracking-[0.16em] text-[var(--text-faint)]">
            Your playlists
          </p>
          <div className="flex flex-col gap-0.5">
            {playlists.length === 0 ? (
              <p className="sb-label px-2.5 py-1 text-xs leading-relaxed text-[var(--text-faint)]">
                No playlists yet. Create one with AI or from the Playlists page.
              </p>
            ) : (
              playlists.slice(0, 8).map((playlist) => (
                <button
                  key={playlist.id}
                  type="button"
                  title={playlist.title}
                  onClick={() => go('playlists')}
                  className={cx(
                    'flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[13px] font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-3)] hover:text-[var(--text)]',
                    sidebarCollapsed && 'lg:justify-center lg:px-0',
                  )}
                >
                  <ListMusic size={15} className="flex-shrink-0 text-[var(--text-faint)]" />
                  <span className="sb-label min-w-0 flex-1 truncate">{playlist.title}</span>
                  <span className="sb-label tabular-nums text-[10.5px] text-[var(--text-faint)]">
                    {playlist.trackIds.length}
                  </span>
                </button>
              ))
            )}
          </div>
        </nav>

        <div className="border-t border-[var(--border)] px-3 py-3">
          <button
            type="button"
            title="Settings"
            onClick={() => go('settings')}
            aria-current={activeView === 'settings' ? 'page' : undefined}
            className={cx(
              'nav-item sb-row',
              activeView === 'settings' && 'active',
              sidebarCollapsed && 'lg:justify-center lg:px-0',
            )}
          >
            <Settings size={18} className="flex-shrink-0" />
            <span className="sb-label flex-1 truncate">Settings</span>
          </button>

          <button
            type="button"
            onClick={toggleSidebar}
            title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className={cx(
              'mt-1 hidden w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs font-medium text-[var(--text-faint)] transition-colors hover:bg-[var(--surface-3)] hover:text-[var(--text)] lg:flex',
              sidebarCollapsed && 'justify-center px-0',
            )}
          >
            {sidebarCollapsed ? <ChevronRight size={15} /> : <ChevronLeft size={15} />}
            <span className="sb-label">Collapse</span>
          </button>
          <p className="sb-label mt-2 flex items-center gap-1.5 px-2.5 text-[10.5px] text-[var(--text-faint)]">
            <PanelLeftClose size={12} /> No ads. No tracking.
          </p>
        </div>
      </aside>
    </>
  );
}
