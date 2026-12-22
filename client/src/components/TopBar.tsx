import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  Check,
  ListMusic,
  Loader2,
  Menu,
  Plus,
  QrCode,
  Search,
  Settings,
  SlidersHorizontal,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { apiJson } from '../api/base';
import { searchSoundCloud } from '../api/soundcloud.adapter';
import { useStore } from '../store';
import type { CatalogArtist, Track, ViewId } from '../types';
import { cx } from '../utils/format';
import { filterDeterministicTracks } from '../utils/trackFilter';
import { loadTaste, setSearchIntent, toggleFollowedArtist } from '../utils/taste';
import type { TasteProfile } from '../utils/taste';
import { Cover, IconButton } from './common';
import { SyncModal } from './SyncModal';

const VIEW_TITLES: Record<ViewId, string> = {
  home: 'Home',
  search: 'Search',
  playlists: 'Playlists',
  library: 'Your Library',
  settings: 'Settings',
};

/** Flattened keyboard-navigation list for the autocomplete dropdown. */
type NavItem =
  | { kind: 'suggest'; key: string; label: string }
  | { kind: 'artist'; key: string; artist: CatalogArtist }
  | { kind: 'track'; key: string; track: Track };

export function TopBar({ online }: { online: boolean }) {
  const activeView = useStore((state) => state.activeView);
  const setActiveView = useStore((state) => state.setActiveView);
  const setMobileOpen = useStore((state) => state.setMobileSidebarOpen);
  const showQueue = useStore((state) => state.player.showQueue);
  const setShowQueue = useStore((state) => state.setShowQueue);
  const showEqualizer = useStore((state) => state.player.showEqualizer);
  const setShowEqualizer = useStore((state) => state.setShowEqualizer);
  const hasTrack = useStore((state) => Boolean(state.player.currentTrack));
  const openArtistPage = useStore((state) => state.openArtistPage);
  const playTrack = useStore((state) => state.playTrack);
  const addTracks = useStore((state) => state.addTracks);
  const library = useStore((state) => state.library);
  const notify = useStore((state) => state.notify);

  const [syncModalOpen, setSyncModalOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(-1);
  const [artist, setArtist] = useState<CatalogArtist | null>(null);
  const [matches, setMatches] = useState<Track[]>([]);
  const [searching, setSearching] = useState(false);
  const [taste, setTaste] = useState<TasteProfile>(loadTaste);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const requestRef = useRef(0);

  const trimmed = query.trim();
  const dropdownOpen = focused && trimmed.length >= 2;

  const suggestions = useMemo(() => {
    if (trimmed.length < 2) return [] as string[];
    return [trimmed, `${trimmed} unreleased`, `${trimmed} album`, `${trimmed} live`];
  }, [trimmed]);

  const navItems = useMemo<NavItem[]>(() => {
    const items: NavItem[] = suggestions.map((label) => ({ kind: 'suggest', key: `s-${label}`, label }));
    if (artist) items.push({ kind: 'artist', key: `a-${artist.id}`, artist });
    for (const track of matches) items.push({ kind: 'track', key: `t-${track.id}`, track });
    return items;
  }, [suggestions, artist, matches]);

  const artistIndex = suggestions.length;
  const trackIndexBase = artist ? suggestions.length + 1 : suggestions.length;

  // ===== Global keyboard shortcuts =====
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // Ctrl/Cmd+K focuses the search input from anywhere in the app.
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        inputRef.current?.focus();
        return;
      }

      // Don't intercept plain typing in other form fields.
      const target = event.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        ((target as HTMLElement | null)?.isContentEditable ?? false)
      ) {
        return;
      }

      // / (when not typing) focuses the search input.
      if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        event.preventDefault();
        inputRef.current?.focus();
      }

      // Ctrl+Shift+S navigates to Search tab.
      if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 's') {
        event.preventDefault();
        setActiveView('search');
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [setActiveView]);

  // ===== Debounced (250ms) instant matches: top artist + top 3 tracks =====
  useEffect(() => {
    const q = trimmed;
    if (q.length < 2) {
      setArtist(null);
      setMatches([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    const requestId = ++requestRef.current;
    const timer = window.setTimeout(() => {
      void (async () => {
        const [artistSettled, tracksSettled] = await Promise.allSettled([
          apiJson<{ artist: CatalogArtist; topSongs: unknown[] }>(
            `/api/discover/artist?name=${encodeURIComponent(q)}`,
            { timeoutMs: 12000 },
          ),
          searchSoundCloud(q, 1, 3),
        ]);
        if (requestRef.current !== requestId) return;
        if (artistSettled.status === 'fulfilled') {
          const data = artistSettled.value;
          const hasContent = (data.topSongs?.length ?? 0) > 0 || Boolean(data.artist?.avatarUrl || data.artist?.coverArt);
          setArtist(hasContent ? data.artist : null);
        } else {
          setArtist(null);
        }
        setMatches(
          tracksSettled.status === 'fulfilled'
            ? filterDeterministicTracks(tracksSettled.value.tracks.slice(0, 3), q)
            : [],
        );
        setSearching(false);
      })();
    }, 250);
    return () => window.clearTimeout(timer);
  }, [trimmed]);

  // Reset keyboard selection whenever the result set changes.
  useEffect(() => {
    setActive(-1);
  }, [trimmed, artist, matches]);

  const openArtist = (item: CatalogArtist) => {
    openArtistPage({ id: item.id, name: item.name });
    setFocused(false);
  };

  const playMatch = (track: Track) => {
    playTrack(track);
    setFocused(false);
  };

  const isFollowing = (name: string) => taste.followedArtists.some((item) => item.toLowerCase() === name.toLowerCase());

  const toggleFollow = (name: string) => {
    const following = isFollowing(name);
    setTaste((prev) => toggleFollowedArtist(prev, name));
    notify(following ? `Unfollowed ${name}.` : `Following ${name} - new drops will surface on Home.`, 'success');
  };

  const addToLibrary = (track: Track) => {
    const exists = library.some((item) => item.id === track.id);
    addTracks([track]);
    notify(exists ? `"${track.title}" is already in your library.` : `Added "${track.title}" to your library.`, exists ? 'info' : 'success');
  };

  /** Hands the query off to the full Search view (or applies it live if already open). */
  const runFullSearch = (rawQuery: string) => {
    const q = rawQuery.trim();
    if (!q) return;
    if (activeView === 'search') {
      window.dispatchEvent(new CustomEvent('obsidian:topbar-search', { detail: { query: q, tab: 'tracks' } }));
    } else {
      setSearchIntent(q, 'tracks');
      setActiveView('search');
    }
    setFocused(false);
  };

  const selectItem = (item: NavItem) => {
    if (item.kind === 'suggest') {
      runFullSearch(item.label);
    } else if (item.kind === 'artist') {
      openArtist(item.artist);
    } else {
      playMatch(item.track);
    }
  };

  const handleInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!dropdownOpen || navItems.length === 0) return;
      event.preventDefault();
      setActive((prev) => {
        if (event.key === 'ArrowDown') return prev + 1 >= navItems.length ? 0 : prev + 1;
        return prev - 1 < 0 ? navItems.length - 1 : prev - 1;
      });
    } else if (event.key === 'Enter') {
      if (dropdownOpen && active >= 0 && navItems[active]) {
        event.preventDefault();
        selectItem(navItems[active]);
      } else {
        runFullSearch(query);
      }
    } else if (event.key === 'Escape') {
      setFocused(false);
    }
  };

  const handleBlur = (event: ReactFocusEvent<HTMLInputElement>) => {
    const next = event.relatedTarget;
    // Clicks inside the dropdown are prevented from stealing focus, so only
    // close when focus genuinely left the pill + popover wrapper.
    if (next instanceof Node && wrapperRef.current?.contains(next)) return;
    setFocused(false);
  };

  const handleFollowClick = (event: ReactMouseEvent, name: string) => {
    event.stopPropagation();
    toggleFollow(name);
  };

  const handleAddClick = (event: ReactMouseEvent, track: Track) => {
    event.stopPropagation();
    addToLibrary(track);
  };

  const openSuggestion = (label: string) => {
    runFullSearch(label);
  };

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

        {/* Center: Spotify-style live autocomplete search pill */}
        <div className="relative hidden md:block" ref={wrapperRef}>
          <div
            className="flex w-64 sm:w-80 lg:w-96 cursor-text items-center gap-2 rounded-full border border-white/10 bg-white/[0.07] px-3.5 py-1.5 transition-colors focus-within:border-white/30 hover:bg-white/[0.09]"
            onClick={() => inputRef.current?.focus()}
          >
            <Search size={14} className="flex-shrink-0 text-zinc-400" />
            <input
              ref={inputRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onFocus={() => setFocused(true)}
              onBlur={handleBlur}
              onKeyDown={handleInputKeyDown}
              placeholder="What do you want to play?"
              aria-label="Search songs, artists, albums"
              autoComplete="off"
              spellCheck={false}
              className="min-w-0 flex-1 bg-transparent text-xs text-zinc-100 outline-none placeholder:text-zinc-500"
            />
            {query ? (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => {
                  setQuery('');
                  inputRef.current?.focus();
                }}
                className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-full bg-white/10 text-zinc-300 transition-colors hover:bg-white/20 hover:text-white"
              >
                <X size={11} strokeWidth={2.5} />
              </button>
            ) : (
              <kbd className="flex-shrink-0 rounded-md border border-white/10 bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-semibold text-zinc-400">
                Ctrl K
              </kbd>
            )}
          </div>

          {/* Floating Spotify-style autocomplete popover */}
          {dropdownOpen ? (
            <div
              className="absolute left-0 top-full z-50 mt-2 w-[360px] sm:w-[440px] rounded-2xl border border-white/10 bg-zinc-900/95 p-2 shadow-2xl backdrop-blur-2xl"
              role="listbox"
              aria-label="Search suggestions"
              onMouseDown={(event) => event.preventDefault()}
            >
              {/* Instant query suggestions */}
              <p className="px-1.5 pb-1 pt-0.5 text-[10px] font-bold uppercase tracking-widest text-zinc-500">
                Quick searches
              </p>
              {suggestions.map((label, index) => (
                <button
                  key={label}
                  type="button"
                  role="option"
                  aria-selected={active === index}
                  onClick={() => openSuggestion(label)}
                  className={cx(
                    'flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs transition-colors',
                    active === index ? 'bg-white/10 text-white' : 'text-zinc-300 hover:bg-white/5',
                  )}
                >
                  <Search size={13} className="flex-shrink-0 text-zinc-500" />
                  <span className="truncate">{label}</span>
                </button>
              ))}

              {/* Instant artist + track matches */}
              {(artist || matches.length > 0 || searching) ? (
                <>
                  <p className="px-1.5 pb-1 pt-2 text-[10px] font-bold uppercase tracking-widest text-zinc-500">
                    Instant matches
                  </p>

                  {artist ? (
                    <div
                      role="option"
                      aria-selected={active === artistIndex}
                      onClick={() => openArtist(artist)}
                      className={cx(
                        'flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 transition-colors',
                        active === artistIndex ? 'bg-white/10' : 'hover:bg-white/5',
                      )}
                    >
                      <button
                        type="button"
                        aria-label={`Open artist ${artist.name}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          openArtist(artist);
                        }}
                        className="h-9 w-9 flex-shrink-0"
                      >
                        <Cover
                          src={artist.avatarUrl || artist.coverArt}
                          alt={artist.name}
                          rounded="rounded-full"
                          className="h-9 w-9"
                        />
                      </button>
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          openArtist(artist);
                        }}
                        className="min-w-0 flex-1 text-left"
                      >
                        <span className="block truncate text-xs font-semibold text-white">{artist.name}</span>
                        <span className="block text-[11px] text-zinc-500">Artist</span>
                      </button>
                      <button
                        type="button"
                        aria-pressed={isFollowing(artist.name)}
                        aria-label={isFollowing(artist.name) ? `Unfollow ${artist.name}` : `Follow ${artist.name}`}
                        onClick={(event) => handleFollowClick(event, artist.name)}
                        className={cx(
                          'flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full border text-[10px] font-bold transition-colors',
                          isFollowing(artist.name)
                            ? 'border-white/25 bg-white/15 text-white'
                            : 'border-white/10 bg-white/[0.04] text-zinc-300 hover:border-white/25 hover:text-white',
                        )}
                      >
                        {isFollowing(artist.name) ? <Check size={12} strokeWidth={3} /> : <Plus size={12} strokeWidth={3} />}
                      </button>
                    </div>
                  ) : null}

                  {matches.map((track, index) => {
                    const inLibrary = library.some((item) => item.id === track.id);
                    return (
                      <div
                        key={track.id}
                        role="option"
                        aria-selected={active === trackIndexBase + index}
                        onClick={() => playMatch(track)}
                        className={cx(
                          'flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 transition-colors',
                          active === trackIndexBase + index ? 'bg-white/10' : 'hover:bg-white/5',
                        )}
                      >
                        <button
                          type="button"
                          aria-label={`Play ${track.title} by ${track.artist}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            playMatch(track);
                          }}
                          className="h-9 w-9 flex-shrink-0"
                        >
                          <Cover src={track.coverArt} alt={track.title} rounded="rounded-lg" className="h-9 w-9" />
                        </button>
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            playMatch(track);
                          }}
                          className="min-w-0 flex-1 text-left"
                        >
                          <span className="block truncate text-xs font-semibold text-white">{track.title}</span>
                          <span className="block truncate text-[11px] text-zinc-500">
                            {track.artist}
                            {track.album && track.album.trim().toLowerCase() !== 'single' ? ` · ${track.album}` : ' · Single'}
                          </span>
                        </button>
                        <button
                          type="button"
                          aria-pressed={inLibrary}
                          aria-label={inLibrary ? `"${track.title}" is in your library` : `Add ${track.title} to library`}
                          onClick={(event) => handleAddClick(event, track)}
                          className={cx(
                            'flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full border transition-colors',
                            inLibrary
                              ? 'border-emerald-400/40 bg-emerald-400/10 text-emerald-300'
                              : 'border-white/10 bg-white/[0.04] text-zinc-300 hover:border-white/25 hover:text-white',
                          )}
                        >
                          {inLibrary ? <Check size={12} strokeWidth={3} /> : <Plus size={12} strokeWidth={3} />}
                        </button>
                      </div>
                    );
                  })}

                  {searching && !artist && matches.length === 0 ? (
                    <div className="flex items-center gap-2.5 px-2.5 py-2 text-xs text-zinc-500">
                      <Loader2 size={13} className="animate-spin" /> Searching for "{trimmed}"...
                    </div>
                  ) : null}

                  {!searching && !artist && matches.length === 0 ? (
                    <p className="px-2.5 py-2 text-xs text-zinc-500">
                      No instant matches. Press Enter for the full search.
                    </p>
                  ) : null}
                </>
              ) : null}

              {/* Keyboard hints footer */}
              <div className="mt-1.5 flex items-center gap-3 border-t border-white/[0.06] px-2 pt-2 text-[10px] text-zinc-500">
                <span className="flex items-center gap-1">
                  <kbd className="rounded border border-white/10 bg-white/[0.06] px-1 py-px font-semibold">↑</kbd>
                  <kbd className="rounded border border-white/10 bg-white/[0.06] px-1 py-px font-semibold">↓</kbd>
                  Navigate
                </span>
                <span className="flex items-center gap-1">
                  <kbd className="rounded border border-white/10 bg-white/[0.06] px-1 py-px font-semibold">↵</kbd>
                  Search
                </span>
                <span className="ml-auto flex items-center gap-1">
                  <kbd className="rounded border border-white/10 bg-white/[0.06] px-1 py-px font-semibold">Esc</kbd>
                  Close
                </span>
              </div>
            </div>
          ) : null}
        </div>

        {/* Right: status + controls */}
        <div className="flex flex-1 items-center justify-end gap-2">
          <span
            className={cx(
              'inline-flex flex-shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold',
              'hidden md:inline-flex',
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
            className="hidden md:inline-flex lg:flex"
          >
            <ListMusic size={17} />
          </IconButton>
          <IconButton
            label="Equalizer"
            small
            active={showEqualizer}
            onClick={() => setShowEqualizer(!showEqualizer)}
            className="hidden md:inline-flex"
          >
            <SlidersHorizontal size={17} />
          </IconButton>
          <IconButton
            label="Settings"
            small
            active={activeView === 'settings'}
            className="hidden md:inline-flex"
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
            <QrCode size={17} /> <span className="hidden sm:inline">Sync</span>
          </IconButton>
        </div>
      </div>
      <SyncModal isOpen={syncModalOpen} setIsOpen={setSyncModalOpen} />
    </header>
  );
}
