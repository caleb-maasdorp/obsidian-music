import { useCallback, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  ArrowDownUp,
  Check,
  Disc3,
  FileAudio,
  FolderOpen,
  Heart,
  Library,
  Loader2,
  Search,
  Upload,
  X,
} from 'lucide-react';
import { useStore } from '../store';
import type { Track } from '../types';
import { cx } from '../utils/format';
import { importLocalFiles } from '../utils/import';
import { EmptyState, PageHeader, SectionCard } from './common';
import { TrackRow } from './TrackRow';

type Filter = 'all' | 'liked' | 'offline';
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

export function LibraryView() {
  const library = useStore((state) => state.library);
  const likedIds = useStore((state) => state.likedIds);
  const addTracks = useStore((state) => state.addTracks);
  const removeTrack = useStore((state) => state.removeTrack);
  const notify = useStore((state) => state.notify);
  const setActiveView = useStore((state) => state.setActiveView);

  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useState<SortKey>('added');
  const [importing, setImporting] = useState<{ done: number; total: number; current: string } | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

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

  const counts: Record<Filter, number> = {
    all: library.length,
    liked: likedIds.filter((id) => library.some((track) => track.id === id)).length,
    offline: offlineCount,
  };

  const handleRemove = (track: Track) => {
    removeTrack(track.id);
    notify(`Removed "${track.title}" from your library.`, 'info');
  };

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
      <PageHeader
        title="Your Library"
        subtitle="Local files and saved catalog tracks, stored in IndexedDB so your music works offline."
        icon={<Library size={20} />}
        actions={
          <>
            <input
              ref={inputRef}
              type="file"
              accept="audio/*,.mp3,.m4a,.aac,.flac,.wav,.ogg,.oga,.opus,.webm"
              multiple
              className="hidden"
              onChange={(event) => {
                const files = event.target.files;
                if (files && files.length > 0) void importFiles(files);
                event.target.value = '';
              }}
            />
            <button
              type="button"
              className="btn btn-primary"
              disabled={Boolean(importing)}
              onClick={() => inputRef.current?.click()}
            >
              {importing ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />}
              {importing ? `Importing ${importing.done}/${importing.total}` : 'Import audio files'}
            </button>
          </>
        }
      />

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

      {library.length === 0 ? (
        <SectionCard>
          <EmptyState
            icon={<Disc3 size={30} />}
            title="Your library is empty"
            description="Import your own audio files or browse free, legal catalogs. Everything you add here is saved in this browser for instant, offline playback."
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
          <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              {(
                [
                  ['all', 'All'],
                  ['liked', 'Liked'],
                  ['offline', 'Offline'],
                ] as Array<[Filter, string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={cx('chip', filter === key && 'active')}
                  onClick={() => setFilter(key)}
                >
                  {key === 'liked' ? <Heart size={12} fill={filter === key ? 'currentColor' : 'none'} /> : null}
                  {key === 'offline' ? <Check size={12} /> : null}
                  {label}
                  <span className="tabular-nums opacity-60">{counts[key]}</span>
                </button>
              ))}
            </div>

            <div className="flex flex-col gap-2 sm:flex-row">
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
              <div className="flex items-center gap-2">
                <ArrowDownUp size={15} className="flex-shrink-0 text-[var(--text-faint)]" />
                <select
                  value={sort}
                  onChange={(event) => setSort(event.target.value as SortKey)}
                  className="input py-2.5"
                  aria-label="Sort library"
                >
                  {(Object.keys(SORT_LABELS) as SortKey[]).map((key) => (
                    <option key={key} value={key}>
                      {SORT_LABELS[key]}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {filtered.length === 0 ? (
            <SectionCard>
              <EmptyState
                icon={<Search size={26} />}
                title="No tracks match"
                description="Try a different filter or clear your search to see everything in your library."
                action={
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      setSearch('');
                      setFilter('all');
                    }}
                  >
                    Clear filters
                  </button>
                }
              />
            </SectionCard>
          ) : (
            <SectionCard className="p-2 sm:p-3">
              <div className="stagger-list flex flex-col gap-0.5">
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
