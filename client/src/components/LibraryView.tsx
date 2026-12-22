import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  Activity,
  ArrowDownUp,
  Check,
  ChevronDown,
  Disc3,
  FileAudio,
  FolderOpen,
  Heart,
  Loader2,
  Play,
  Search,
  Upload,
  X,
} from 'lucide-react';
import { apiJson, getErrorMessage } from '../api/base';
import { useStore } from '../store';
import type { AlbumDetails, LibraryFilter, SavedAlbum, Track } from '../types';
import { catalogTrackInput, resolveCatalogQueue } from '../utils/catalog';
import { cx } from '../utils/format';
import { importLocalFiles } from '../utils/import';
import { savedAlbumToCatalogAlbum } from '../utils/savedAlbums';
import { Cover, EmptyState, SectionCard } from './common';
import { StatsModal } from './StatsModal';
import { TrackRow } from './TrackRow';

type SortKey = 'added' | 'title' | 'artist' | 'album' | 'duration';

const SORT_LABELS: Record<SortKey, string> = {
  added: 'Recently added',
  title: 'Title A-Z',
  artist: 'Artist A-Z',
  album: 'Album A-Z',
  duration: 'Duration',
};

function sortTracks(tracks: Track[], sort: SortKey): Track[] {
  const copy = [...tracks];
  switch (sort) {
    case 'title':
      return copy.sort((a, b) => a.title.localeCompare(b.title));
    case 'artist':
      return copy.sort((a, b) => a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title));
    case 'album':
      return copy.sort((a, b) => a.album.localeCompare(b.album) || a.title.localeCompare(b.title));
    case 'duration':
      return copy.sort((a, b) => a.duration - b.duration);
    case 'added':
    default:
      return copy.sort((a, b) => b.addedAt - a.addedAt);
  }
}

function SavedAlbumCard({
  album,
  onOpen,
  onPlay,
  onRemove,
  playing,
  className,
}: {
  album: SavedAlbum;
  onOpen: () => void;
  onPlay: () => void;
  onRemove: () => void;
  playing: boolean;
  className?: string;
}) {
  const trackCount = album.trackCount || album.tracks.length;
  return (
    <div className={cx('media-card group min-w-0 rounded-2xl border border-transparent p-1.5', className)}>
      <div className="relative aspect-square w-full overflow-hidden rounded-xl border border-[var(--border)] bg-black/30">
        <button
          type="button"
          onClick={onOpen}
          className="block h-full w-full"
          aria-label={`Open album ${album.title}`}
          title={`Open album ${album.title}`}
        >
          <Cover src={album.artwork} alt={album.title} className="h-full w-full" rounded="rounded-xl" />
        </button>
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onPlay();
          }}
          disabled={playing}
          aria-label={`Play ${album.title}`}
          title={`Play ${album.title}`}
          className="absolute bottom-2 right-2 flex h-10 w-10 items-center justify-center rounded-full bg-emerald-500 text-black opacity-100 shadow-xl transition-all duration-150 hover:scale-105 focus-visible:opacity-100 disabled:opacity-70 sm:opacity-0 sm:group-hover:opacity-100"
        >
          {playing ? (
            <Loader2 size={16} className="animate-spin" />
          ) : (
            <Play size={17} fill="currentColor" className="translate-x-[1px]" />
          )}
        </button>
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onRemove();
          }}
          aria-label={`Remove ${album.title} from library`}
          title="Remove saved album"
          className="absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-full bg-black/65 text-emerald-300 opacity-100 backdrop-blur transition-opacity hover:bg-black/85 focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
        >
          <Heart size={14} fill="currentColor" />
        </button>
      </div>
      <button
        type="button"
        onClick={onOpen}
        className="mt-2.5 block w-full truncate text-left text-[13px] font-semibold transition-colors hover:underline"
        title={album.title}
      >
        {album.title}
      </button>
      <button
        type="button"
        onClick={onOpen}
        className="block w-full truncate text-left text-xs text-[var(--text-muted)] transition-colors hover:text-[var(--text)] hover:underline"
        title={album.artist}
      >
        {album.artist}
      </button>
      <p className="mt-0.5 truncate text-[11px] text-[var(--text-faint)]">
        {trackCount} track{trackCount === 1 ? '' : 's'}
        {album.year ? ` \u00b7 ${album.year}` : ''}
      </p>
    </div>
  );
}

export function LibraryView() {
  const library = useStore((state) => state.library);
  const likedIds = useStore((state) => state.likedIds);
  const savedAlbums = useStore((state) => state.savedAlbums);
  const filter = useStore((state) => state.libraryFilter);
  const setFilter = useStore((state) => state.setLibraryFilter);
  const addTracks = useStore((state) => state.addTracks);
  const removeTrack = useStore((state) => state.removeTrack);
  const toggleSaveAlbum = useStore((state) => state.toggleSaveAlbum);
  const openAlbumPage = useStore((state) => state.openAlbumPage);
  const notify = useStore((state) => state.notify);
  const setActiveView = useStore((state) => state.setActiveView);

  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<SortKey>('added');
  const [showStats, setShowStats] = useState(false);
  const [importing, setImporting] = useState<{ done: number; total: number; current: string } | null>(null);
  const [playingAlbumId, setPlayingAlbumId] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  const dragDepth = useRef(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const sortDropdownRef = useRef<HTMLDivElement | null>(null);

  // Close the sort dropdown when clicking outside of it
  useEffect(() => {
    if (!sortOpen) return;
    const handler = (event: MouseEvent) => {
      if (sortDropdownRef.current && !sortDropdownRef.current.contains(event.target as Node)) {
        setSortOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [sortOpen]);

  const offlineCount = useMemo(
    () => library.filter((track) => track.source === 'local-device' || track.offline).length,
    [library],
  );

  const importFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;
      setImporting({ done: 0, total: files.length, current: files[0].name });
      try {
        const result = await importLocalFiles(files, (progress) => {
          setImporting({ done: progress.done, total: progress.total, current: progress.current });
        });
        if (result.imported.length > 0) {
          addTracks(result.imported);
          notify(
            `Imported ${result.imported.length} track${result.imported.length === 1 ? '' : 's'} to your library.`,
            'success',
          );
        }
        if (result.failed.length > 0) {
          notify(
            `${result.failed.length} file${result.failed.length === 1 ? '' : 's'} could not be imported: ${result.failed[0].reason}`,
            'error',
          );
        }
      } catch (error) {
        notify(error instanceof Error ? error.message : 'Import failed.', 'error');
      } finally {
        setImporting(null);
      }
    },
    [addTracks, notify],
  );

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    if (event.dataTransfer.files.length > 0) {
      void importFiles(event.dataTransfer.files);
    }
  };

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return sortTracks(
      library.filter((track) => {
        if (filter === 'albums') return false;
        if (filter === 'liked' && !likedIds.includes(track.id)) return false;
        if (filter === 'offline' && !(track.source === 'local-device' || track.offline)) return false;
        if (!query) return true;
        return (
          track.title.toLowerCase().includes(query) ||
          track.artist.toLowerCase().includes(query) ||
          track.album.toLowerCase().includes(query) ||
          (track.genre ?? '').toLowerCase().includes(query)
        );
      }),
      sort,
    );
  }, [library, likedIds, filter, sort, search]);

  const filteredAlbums = useMemo(() => {
    const query = search.trim().toLowerCase();
    return [...savedAlbums]
      .filter((album) => {
        if (!query) return true;
        return (
          album.title.toLowerCase().includes(query) ||
          album.artist.toLowerCase().includes(query) ||
          (album.genre ?? '').toLowerCase().includes(query) ||
          String(album.year ?? '').includes(query)
        );
      })
      .sort((a, b) => b.savedAt - a.savedAt);
  }, [savedAlbums, search]);

  const counts: Record<LibraryFilter, number> = {
    all: library.length,
    albums: savedAlbums.length,
    liked: likedIds.filter((id) => library.some((track) => track.id === id)).length,
    offline: offlineCount,
  };

  const handleRemove = (track: Track) => {
    removeTrack(track.id);
    notify(`Removed "${track.title}" from your library.`, 'info');
  };

  const openSavedAlbum = (album: SavedAlbum) => {
    const catalog = savedAlbumToCatalogAlbum(album);
    openAlbumPage({ id: catalog.id || undefined, title: album.title, artist: album.artist });
  };

  const removeSavedAlbum = (album: SavedAlbum) => {
    toggleSaveAlbum({ album: savedAlbumToCatalogAlbum(album), tracks: album.tracks });
    notify(`Removed "${album.title}" from your library.`, 'info');
  };

  const playSavedAlbum = async (album: SavedAlbum) => {
    if (playingAlbumId) return;
    setPlayingAlbumId(album.id);
    try {
      let catalog = savedAlbumToCatalogAlbum(album);
      let tracks = album.tracks ?? [];
      if (tracks.length === 0) {
        const params = new URLSearchParams();
        if (catalog.id) params.set('id', String(catalog.id));
        if (album.artist) params.set('artist', album.artist);
        if (album.title) params.set('title', album.title);
        const data = await apiJson<AlbumDetails>(`/api/discover/album?${params.toString()}`, {
          timeoutMs: 35000,
        });
        tracks = data.tracks ?? [];
        catalog = data.album ?? catalog;
      }
      const inputs = tracks.map((track) => catalogTrackInput(track, catalog));
      const playable = await resolveCatalogQueue(inputs);
      if (playable.length === 0) {
        notify(`No playable underground streams found for "${album.title}".`, 'info');
        return;
      }
      const state = useStore.getState();
      state.addTracks(playable);
      state.playQueue(playable, 0);
      notify(
        `Playing ${playable.length} track${playable.length === 1 ? '' : 's'} from "${album.title}".`,
        'success',
      );
    } catch (err) {
      notify(getErrorMessage(err), 'error');
    } finally {
      setPlayingAlbumId(null);
    }
  };

  const renderAlbumGrid = (albums: SavedAlbum[]) => (
    <div className="stagger-list grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
      {albums.map((album) => (
        <SavedAlbumCard
          key={album.id}
          album={album}
          playing={playingAlbumId === album.id}
          onOpen={() => openSavedAlbum(album)}
          onPlay={() => void playSavedAlbum(album)}
          onRemove={() => removeSavedAlbum(album)}
        />
      ))}
    </div>
  );

  const showEmptyLibrary = library.length === 0 && savedAlbums.length === 0;

  return (
    <div
      onDragEnter={(event) => {
        if (event.dataTransfer.types.includes('Files')) {
          dragDepth.current += 1;
          setDragging(true);
        }
      }}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) event.preventDefault();
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDrop={handleDrop}
      className="relative"
    >
      {/* === Gradient Hero Banner === */}
      <div className="-mx-4 -mt-4 mb-6 flex flex-col items-start gap-5 bg-gradient-to-b from-indigo-700/60 via-purple-950/30 to-transparent px-4 pb-6 pt-8 sm:-mx-6 sm:-mt-4 sm:flex-row sm:items-end sm:px-6">
        <div className="shrink-0">
          <div className="w-28 h-28 sm:w-36 sm:h-36 rounded-xl shadow-2xl bg-indigo-500/20 border border-indigo-500/50 flex items-center justify-center">
            <Heart size={34} className="text-indigo-300" />
          </div>
          <h1 className="mt-1 text-3xl font-extrabold tracking-tight sm:text-4xl">Your Library</h1>
        </div>
        <p className="mt-0 sm:mt-0 text-[var(--text-muted)]">
          {library.length} track{library.length === 1 ? '' : 's'} &middot; {savedAlbums.length} saved album
          {savedAlbums.length === 1 ? '' : 's'} &middot; {offlineCount} saved offline
        </p>
        <button
          type="button"
          className="btn btn-secondary btn-sm sm:ml-auto"
          onClick={() => setShowStats(true)}
        >
          <Activity size={14} /> Replay &amp; Stats
        </button>
      </div>

      <StatsModal open={showStats} onClose={() => setShowStats(false)} />

      {importing ? (
        <SectionCard className="mb-4">
          <div className="flex items-center gap-3">
            <Loader2 size={18} className="flex-shrink-0 animate-spin text-[var(--accent)]" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">Reading tags: {importing.current}</p>
              <p className="text-xs text-[var(--text-muted)]">
                {importing.done} of {importing.total} processed. Large libraries take a moment.
              </p>
            </div>
          </div>
          <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-[var(--surface-3)]">
            <div
              className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-200"
              style={{ width: `${Math.max(4, Math.round((importing.done / Math.max(1, importing.total)) * 100))}%` }}
            />
          </div>
        </SectionCard>
      ) : null}

      {showEmptyLibrary ? (
        <SectionCard>
          <EmptyState
            icon={<Disc3 size={30} />}
            title="Your library is empty"
            description="Import your own audio files or browse free, legal catalogs. Save albums to keep them here, and everything you add stays in this browser for instant, offline playback."
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button type="button" className="btn btn-primary" onClick={() => inputRef.current?.click()}>
                  <FolderOpen size={16} /> Import audio files
                </button>
                <button type="button" className="btn" onClick={() => setActiveView('search')}>
                  Search SoundCloud, Audiomack &amp; YouTube
                </button>
                <button type="button" className="btn" onClick={() => setActiveView('playlists')}>
                  Create a playlist
                </button>
              </div>
            }
          />
          <p className="mt-6 text-center text-xs text-[var(--text-faint)]">
            <FileAudio size={13} className="mr-1 inline-block align-[-2px]" />
            MP3, M4A/AAC, FLAC, WAV, OGG and Opus are supported. You can also drag and drop files anywhere on
            this page.
          </p>
        </SectionCard>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {(
                [
                  ['all', 'All'],
                  ['albums', 'Albums'],
                  ['liked', 'Liked'],
                  ['offline', 'Offline'],
                ] as Array<[LibraryFilter, string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={cx('chip', filter === key && 'active')}
                  onClick={() => setFilter(key)}
                >
                  {key === 'albums' ? <Disc3 size={12} /> : null}
                  {key === 'liked' ? <Heart size={12} fill={filter === key ? 'currentColor' : 'none'} /> : null}
                  {key === 'offline' ? <Check size={12} /> : null}
                  {label}
                  <span className="tabular-nums opacity-60">{counts[key]}</span>
                </button>
              ))}
            </div>

            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <div className="relative sm:w-64">
                <Search
                  size={16}
                  className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--text-faint)]"
                />
                <input
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Filter library"
                  className="input pl-10"
                  style={{ paddingLeft: '2.75rem' }}
                  aria-label="Filter library"
                />
                {search ? (
                  <button
                    type="button"
                    aria-label="Clear filter"
                    onClick={() => setSearch('')}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--text-faint)] hover:text-[var(--text)]"
                  >
                    <X size={15} />
                  </button>
                ) : null}
              </div>
              {filter !== 'albums' ? (
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <div className="relative" ref={sortDropdownRef}>
                    <button
                      type="button"
                      onClick={() => setSortOpen((open) => !open)}
                      className="input py-2.5 flex items-center gap-1.5 text-xs font-semibold text-[var(--text)] cursor-pointer"
                      aria-label="Sort library"
                    >
                      <ArrowDownUp size={15} className="flex-shrink-0 text-[var(--text-faint)]" />
                      {SORT_LABELS[sort]}
                      <ChevronDown size={14} className={cx('transition-transform', sortOpen && 'rotate-180')} />
                    </button>
                    {sortOpen ? (
                      <div className="absolute right-0 top-full mt-1 z-50 min-w-[10rem] bg-zinc-900/95 backdrop-blur-2xl border border-white/10 rounded-xl shadow-2xl p-1.5">
                        {(Object.keys(SORT_LABELS) as SortKey[]).map((key) => (
                          <button
                            key={key}
                            type="button"
                            className={cx(
                              'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold transition-colors',
                              sort === key
                                ? 'bg-white/10 text-white'
                                : 'text-[var(--text)] hover:bg-white/5',
                            )}
                            onClick={() => {
                              setSort(key);
                              setSortOpen(false);
                            }}
                          >
                            {sort === key ? (
                              <Check size={14} className="flex-shrink-0 text-[var(--accent)]" />
                            ) : (
                              <span className="w-3.5 flex-shrink-0" />
                            )}
                            {SORT_LABELS[key]}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>
          </div>

          {filter === 'albums' ? (
            filteredAlbums.length === 0 ? (
              <SectionCard>
                <EmptyState
                  icon={<Disc3 size={28} />}
                  title={savedAlbums.length === 0 ? 'No saved albums yet' : 'No albums match'}
                  description={
                    savedAlbums.length === 0
                      ? 'Open any album and press Save to Library to keep it here for one-click playback.'
                      : 'Try a different search, or clear the filter to see every saved album.'
                  }
                  action={
                    savedAlbums.length === 0 ? (
                      <button type="button" className="btn btn-primary btn-sm" onClick={() => setActiveView('search')}>
                        <Search size={14} /> Find an album
                      </button>
                    ) : (
                      <button type="button" className="btn btn-sm" onClick={() => setSearch('')}>
                        Clear search
                      </button>
                    )
                  }
                />
              </SectionCard>
            ) : (
              renderAlbumGrid(filteredAlbums)
            )
          ) : (
            <>
              {filter === 'all' && filteredAlbums.length > 0 ? (
                <section className="mb-6">
                  <div className="mb-3 flex items-end justify-between gap-3">
                    <div>
                      <h2 className="text-base font-bold tracking-tight">Saved Albums</h2>
                      <p className="text-xs text-[var(--text-muted)]">Albums saved to your library.</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setFilter('albums')}
                      className="text-xs font-medium text-[var(--text-muted)] underline-offset-4 transition-colors hover:text-[var(--text)] hover:underline"
                    >
                      See all
                    </button>
                  </div>
                  <div className="scroll-area -mx-1 flex gap-4 overflow-x-auto px-1 pb-2">
                    {filteredAlbums.map((album) => (
                      <SavedAlbumCard
                        key={album.id}
                        album={album}
                        playing={playingAlbumId === album.id}
                        onOpen={() => openSavedAlbum(album)}
                        onPlay={() => void playSavedAlbum(album)}
                        onRemove={() => removeSavedAlbum(album)}
                        className="w-40 shrink-0 sm:w-44"
                      />
                    ))}
                  </div>
                </section>
              ) : null}

              {filtered.length === 0 ? (
                <SectionCard>
                  <EmptyState
                    icon={<Search size={26} />}
                    title={library.length === 0 ? 'No tracks in your library yet' : 'No tracks match'}
                    description={
                      library.length === 0
                        ? 'Your saved albums live above. Import audio files or play an album to add tracks here.'
                        : 'Try a different filter or clear your search to see everything in your library.'
                    }
                    action={
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          setSearch('');
                          setFilter('all');
                        }}
                      >
                        {library.length === 0 ? 'Show all' : 'Clear filters'}
                      </button>
                    }
                  />
                </SectionCard>
              ) : (
                <SectionCard className="p-2 sm:p-3">
                  <div className="stagger-list flex flex-col gap-1 w-full">
                    {filtered.map((track, index) => (
                      <TrackRow
                        key={track.id}
                        track={track}
                        index={index}
                        context={filtered}
                        onRemove={() => handleRemove(track)}
                        removeLabel="Remove from library"
                      />
                    ))}
                  </div>
                </SectionCard>
              )}
            </>
          )}
        </>
      )}

      {dragging ? (
        <div className="pointer-events-none fixed inset-0 z-[95] flex items-center justify-center bg-black/70 p-6">
          <div className="flex flex-col items-center gap-3 rounded-3xl border-2 border-dashed border-[var(--accent)] bg-[var(--surface-solid)] px-10 py-12 text-center">
            <Upload size={34} className="text-[var(--accent)]" />
            <p className="text-lg font-bold">Drop audio files to import</p>
            <p className="text-sm text-[var(--text-muted)]">
              Tags, cover art and embedded lyrics are read automatically.
            </p>
          </div>
        </div>
      ) : null}
    </div>
  );
}
