import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { CircleAlert, CloudDownload, Download, Loader2, Plus, Search } from 'lucide-react';
import { useDownloadTrack, useOfflineCacheTrack } from '../hooks/useTrackActions';
import { useStore } from '../store';
import type { SearchResults, Track } from '../types';
import { cx, formatTime } from '../utils/format';
import { Cover, IconButton, PageHeader, SectionCard, SourceBadge } from './common';

interface RemoteSearchViewProps {
  title: string;
  subtitle: string;
  icon: ReactNode;
  searchPlaceholder: string;
  /** Whether the user can trigger search with an empty query (browse). */
  allowEmptyQuery?: boolean;
  /** Initial query to auto-run on mount (e.g. from a deep link or sample search). */
  initialQuery?: string;
  /** Example queries shown as quick chips before the first search. */
  suggestions?: string[];
  onSearch: (query: string, page: number) => Promise<SearchResults>;
  /** Optional banner rendered above the search box (e.g. Subsonic config warning). */
  banner?: ReactNode;
  /** Optional content rendered instead of the search UI. */
  disabled?: boolean;
}

export function RemoteSearchView({
  title,
  subtitle,
  icon,
  searchPlaceholder,
  allowEmptyQuery = false,
  initialQuery = '',
  suggestions = [],
  onSearch,
  banner,
  disabled = false,
}: RemoteSearchViewProps) {
  const [query, setQuery] = useState(initialQuery);
  const [submitted, setSubmitted] = useState(initialQuery);
  const [page, setPage] = useState(1);
  const [results, setResults] = useState<SearchResults | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [addedIds, setAddedIds] = useState<Set<string>>(() => new Set());

  const addTracks = useStore((state) => state.addTracks);
  const notify = useStore((state) => state.notify);
  const { busyId: downloadBusyId, download } = useDownloadTrack();
  const { busyId: cacheBusyId, cache } = useOfflineCacheTrack();

  const requestRef = useRef(0);

  const runSearch = async (nextQuery: string, nextPage: number) => {
    const trimmed = nextQuery.trim();
    if (!trimmed && !allowEmptyQuery) return;
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    setLoading(true);
    setError(null);
    try {
      const data = await onSearch(trimmed, nextPage);
      if (requestRef.current !== requestId) return;
      setResults(data);
      setPage(data.page || nextPage);
    } catch (err) {
      if (requestRef.current !== requestId) return;
      setError(err instanceof Error ? err.message : 'Search failed. Please try again.');
      setResults(null);
    } finally {
      if (requestRef.current === requestId) setLoading(false);
    }
  };

  useEffect(() => {
    if (disabled) return;
    if (initialQuery.trim() || allowEmptyQuery) {
      setSubmitted(initialQuery);
      void runSearch(initialQuery, 1);
    }
    // Only run once on mount / when the source becomes enabled.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabled]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!query.trim() && !allowEmptyQuery) return;
    setSubmitted(query);
    setPage(1);
    void runSearch(query, 1);
  };

  const goToPage = (nextPage: number) => {
    setPage(nextPage);
    void runSearch(submitted, nextPage);
  };

  const handleAdd = (track: Track) => {
    addTracks([track]);
    setAddedIds((prev) => {
      const next = new Set(prev);
      next.add(track.id);
      return next;
    });
    notify(`Added "${track.title}" to your library.`, 'success');
  };

  const handleAddAll = () => {
    if (!results) return;
    const fresh = results.tracks.filter((track) => !addedIds.has(track.id));
    if (fresh.length === 0) {
      notify('All results are already in your library.', 'info');
      return;
    }
    addTracks(fresh);
    setAddedIds((prev) => {
      const next = new Set(prev);
      fresh.forEach((track) => next.add(track.id));
      return next;
    });
    notify(`Added ${fresh.length} track${fresh.length === 1 ? '' : 's'} to your library.`, 'success');
  };

  const handleSuggestion = (value: string) => {
    setQuery(value);
    setSubmitted(value);
    setPage(1);
    void runSearch(value, 1);
  };

  return (
    <div>
      <PageHeader title={title} subtitle={subtitle} icon={icon} />

      {banner}

      <form onSubmit={handleSubmit} className="mb-4 flex flex-col gap-2 sm:flex-row">
        <div className="relative flex-1">
          <Search
            size={17}
            className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--text-faint)]"
          />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={searchPlaceholder}
            disabled={disabled}
            className="input"
            style={{ paddingLeft: '2.75rem' }}
            aria-label={searchPlaceholder}
            enterKeyHint="search"
          />
        </div>
        <button type="submit" className="btn btn-primary" disabled={disabled || loading}>
          {loading ? <Loader2 size={16} className="animate-spin" /> : <Search size={16} />}
          Search
        </button>
      </form>

      {!results && !loading && !error && suggestions.length > 0 ? (
        <div className="mb-5 flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-[var(--text-faint)]">Try:</span>
          {suggestions.map((suggestion) => (
            <button
              key={suggestion}
              type="button"
              className="chip"
              disabled={disabled}
              onClick={() => handleSuggestion(suggestion)}
            >
              {suggestion}
            </button>
          ))}
        </div>
      ) : null}

      {error ? (
        <div className="mb-4 flex items-start gap-3 rounded-2xl border border-red-400/25 bg-red-400/10 px-4 py-3 text-sm text-red-200">
          <CircleAlert size={18} className="mt-0.5 flex-shrink-0" />
          <div>
            <p className="font-semibold">Search failed</p>
            <p className="mt-0.5 text-red-200/80">{error}</p>
          </div>
        </div>
      ) : null}

      {loading && !results ? (
        <SectionCard>
          <div className="flex flex-col items-center justify-center gap-3 py-10 text-center">
            <Loader2 size={26} className="animate-spin text-[var(--accent)]" />
            <p className="text-sm text-[var(--text-muted)]">Searching the catalog...</p>
          </div>
        </SectionCard>
      ) : null}

      {results ? (
        <>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-[var(--text-muted)]">
              {results.tracks.length > 0
                ? `Showing ${results.tracks.length} of ${results.total.toLocaleString()} result${results.total === 1 ? '' : 's'}`
                : 'No playable results found'}
              {results.totalPages > 1 ? ` \u00b7 Page ${results.page} of ${results.totalPages}` : ''}
            </p>
            {results.tracks.length > 0 ? (
              <button type="button" className="btn btn-sm" onClick={handleAddAll}>
                <Plus size={14} /> Add all on page
              </button>
            ) : null}
          </div>

          {results.tracks.length === 0 ? (
            <SectionCard>
              <div className="flex flex-col items-center gap-2 py-8 text-center">
                <p className="text-sm font-semibold text-[var(--text)]">Nothing matched that search</p>
                <p className="max-w-sm text-xs leading-relaxed text-[var(--text-muted)]">
                  Try a different spelling, a shorter phrase, or one of the suggestions. Catalogs only include
                  tracks that are free to stream.
                </p>
              </div>
            </SectionCard>
          ) : (
            <SectionCard className="p-2 sm:p-3">
              <div className={cx('flex flex-col gap-0.5', loading && 'opacity-60')}>
                {results.tracks.map((track) => {
                  const added = addedIds.has(track.id);
                  const downloading = downloadBusyId === track.id;
                  const caching = cacheBusyId === track.id;
                  return (
                    <div
                      key={track.id}
                      className="group flex items-center gap-3 rounded-2xl px-2 py-2 transition-colors hover:bg-[var(--surface-2)] sm:px-3"
                    >
                      <Cover
                        src={track.coverArt}
                        alt={track.album || track.title}
                        className="h-11 w-11"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13.5px] font-semibold">{track.title}</p>
                        <p className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-[var(--text-muted)]">
                          <span className="truncate">{track.artist}</span>
                          <span className="text-[var(--text-faint)]">&middot;</span>
                          <span className="hidden truncate sm:inline">{track.album}</span>
                        </p>
                      </div>
                      <SourceBadge source={track.source} className="hidden lg:inline-flex" />
                      <span className="tabular-nums hidden w-11 flex-shrink-0 text-right text-xs text-[var(--text-muted)] sm:block">
                        {track.duration > 0 ? formatTime(track.duration) : '--:--'}
                      </span>

                      <IconButton
                        label="Download audio file"
                        small
                        disabled={downloading}
                        onClick={() => void download(track)}
                        className="hidden md:inline-flex"
                      >
                        {downloading ? (
                          <Loader2 size={15} className="animate-spin" />
                        ) : (
                          <Download size={15} />
                        )}
                      </IconButton>
                      <IconButton
                        label="Save for offline playback"
                        small
                        disabled={caching}
                        onClick={() => void cache(track)}
                        className="hidden sm:inline-flex"
                      >
                        {caching ? (
                          <Loader2 size={15} className="animate-spin" />
                        ) : (
                          <CloudDownload size={15} />
                        )}
                      </IconButton>

                      <button
                        type="button"
                        className={cx('btn btn-sm', added ? 'btn-ghost' : 'btn-primary')}
                        disabled={added}
                        onClick={() => handleAdd(track)}
                      >
                        {added ? (
                          <>
                            Added
                          </>
                        ) : (
                          <>
                            <Plus size={14} /> Add
                          </>
                        )}
                      </button>
                    </div>
                  );
                })}
              </div>
            </SectionCard>
          )}

          {results.totalPages > 1 ? (
            <div className="mt-4 flex items-center justify-center gap-3">
              <button
                type="button"
                className="btn btn-sm"
                disabled={page <= 1 || loading}
                onClick={() => goToPage(page - 1)}
              >
                Previous
              </button>
              <span className="tabular-nums text-xs text-[var(--text-muted)]">
                Page {page} / {results.totalPages}
              </span>
              <button
                type="button"
                className="btn btn-sm"
                disabled={page >= results.totalPages || loading}
                onClick={() => goToPage(page + 1)}
              >
                Next
              </button>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
