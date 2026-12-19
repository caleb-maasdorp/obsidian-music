import {
  ArrowLeft,
  Check,
  CircleAlert,
  Download,
  FileAudio,
  Heart,
  Link2,
  ListMusic,
  ListPlus,
  Loader2,
  Play,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { useState, useRef, useMemo, type FormEvent } from 'react';
import { generateAiPlaylist } from '../api/ai';
import { getErrorMessage } from '../api/base';
import { searchSoundCloud } from '../api/soundcloud.adapter';
import { searchAudiomack } from '../api/audiomack.adapter';
import { useStore } from '../store';
import type { SpotifyEntry, Track } from '../types';
import { downloadPlaylistFiles } from '../utils/downloads';
import { cx, normalizeForSearch } from '../utils/format';
import { parseSpotifyExport } from '../utils/spotify';
import { Cover, EmptyState, PageHeader, SectionCard } from './common';
import { TrackRow } from './TrackRow';

interface MatchProgress {
  done: number;
  total: number;
  current: string;
}

function matchScore(entry: SpotifyEntry, candidate: { title: string; artist: string }): number {
  const wantedTitle = normalizeForSearch(entry.title);
  const wantedArtist = normalizeForSearch(entry.artist);
  const title = normalizeForSearch(candidate.title);
  const artist = normalizeForSearch(candidate.artist);
  let score = 0;
  if (title === wantedTitle) score += 5;
  else if (title.includes(wantedTitle) || wantedTitle.includes(title)) score += 3;
  if (artist && wantedArtist) {
    if (artist === wantedArtist) score += 4;
    else if (artist.includes(wantedArtist) || wantedArtist.includes(artist)) score += 2;
    else if (wantedArtist.split(/[,&]/).some((part) => part.trim() && artist.includes(part.trim()))) score += 1;
  }
  return score;
}

export function PlaylistsView() {
  const library = useStore((state) => state.library);
  const playlists = useStore((state) => state.playlists);
  const addTracks = useStore((state) => state.addTracks);
  const createPlaylist = useStore((state) => state.createPlaylist);
  const updatePlaylist = useStore((state) => state.updatePlaylist);
  const deletePlaylist = useStore((state) => state.deletePlaylist);
  const playPlaylist = useStore((state) => state.playPlaylist);
  const notify = useStore((state) => state.notify);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [panel, setPanel] = useState<'none' | 'ai' | 'recover' | 'manual'>('none');

  // AI generator state
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiCount, setAiCount] = useState(12);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  // Spotify recovery state
  const [recoverTitle, setRecoverTitle] = useState('');
  const [recoverEntries, setRecoverEntries] = useState<SpotifyEntry[]>([]);
  const [recoverFile, setRecoverFile] = useState<string>('');
  const [recoverError, setRecoverError] = useState<string | null>(null);
  const [matchProgress, setMatchProgress] = useState<MatchProgress | null>(null);
  const recoverInputRef = useRef<HTMLInputElement | null>(null);

  // Manual playlist state
  const [manualTitle, setManualTitle] = useState('');
  const [manualDescription, setManualDescription] = useState('');
  const [manualSelection, setManualSelection] = useState<Set<string>>(() => new Set());
  const [manualSearch, setManualSearch] = useState('');

  // Export progress
  const [exportProgress, setExportProgress] = useState<{ done: number; total: number } | null>(null);

  const libraryById = useMemo(() => new Map(library.map((track) => [track.id, track] as const)), [library]);
  const playlist = selectedId ? playlists.find((item) => item.id === selectedId) : undefined;

  const playlistTracks = useMemo(() => {
    if (!playlist) return [];
    return playlist.trackIds
      .map((id) => libraryById.get(id))
      .filter((track): track is NonNullable<typeof track> => Boolean(track));
  }, [playlist, libraryById]);

  const unmatchedEntries = useMemo(() => {
    if (!playlist?.entries || !playlist.matchedIds) return [];
    return playlist.entries.filter((_, index) => !playlist.matchedIds?.[index]);
  }, [playlist]);

  const manualPreview = useMemo(() => {
    const query = normalizeForSearch(manualSearch.trim());
    return library.filter((track) => {
      if (!query) return true;
      return (
        normalizeForSearch(track.title).includes(query) ||
        normalizeForSearch(track.artist).includes(query) ||
        normalizeForSearch(track.album).includes(query)
      );
    });
  }, [library, manualSearch]);

  // ===== AI playlist =====

  const handleGenerateAi = async (event: FormEvent) => {
    event.preventDefault();
    const prompt = aiPrompt.trim();
    if (!prompt) {
      setAiError('Describe the playlist you want, for example "underground late night phonk" or "chill indie focus".');
      return;
    }
    setAiBusy(true);
    setAiError(null);
    try {
      const generated = await generateAiPlaylist(prompt, library, aiCount);
      // The generator resolves real remote tracks; add them to the library
      // first so the playlist and playback can resolve every track id.
      addTracks(generated.tracks);
      const coverArt = generated.tracks[0]?.coverArt;
      const id = createPlaylist({
        title: generated.title || `AI Mix: ${prompt.slice(0, 40)}`,
        description: generated.reason,
        trackIds: generated.tracks.map((track) => track.id),
        source: 'ai',
        coverArt,
      });
      const soundcloudCount = generated.tracks.filter((track) => track.source === 'soundcloud').length;
      notify(
        generated.fallback
          ? `Created "${generated.title}" with ${generated.tracks.length} real tracks (${soundcloudCount} SoundCloud) using the built-in Smart Keyword & Mood Engine.`
          : `Your AI playlist "${generated.title}" is ready with ${generated.tracks.length} real tracks.`,
        'success',
      );
      setAiPrompt('');
      setPanel('none');
      setSelectedId(id);
    } catch (error) {
      setAiError(getErrorMessage(error));
    } finally {
      setAiBusy(false);
    }
  };

  // ===== Spotify recovery =====

  const handleRecoverFile = async (file: File) => {
    setRecoverError(null);
    setRecoverEntries([]);
    try {
      const text = await file.text();
      const entries = parseSpotifyExport(text, file.name);
      setRecoverEntries(entries);
      setRecoverFile(file.name);
      if (!recoverTitle.trim()) {
        setRecoverTitle(file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').slice(0, 60));
      }
      notify(`Found ${entries.length} track${entries.length === 1 ? '' : 's'} in ${file.name}.`, 'success');
    } catch (error) {
      setRecoverError(getErrorMessage(error));
      setRecoverFile('');
    }
  };

  const handleRecoverImport = async () => {
    if (recoverEntries.length === 0) return;
    const limit = Math.min(recoverEntries.length, 40);
    const entries = recoverEntries.slice(0, limit);
    const matchedTracks: Array<{ entryIndex: number; track: Track }> = [];
    setMatchProgress({ done: 0, total: entries.length, current: entries[0].title });
    setRecoverError(null);
    let source: string | null = null;

    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      setMatchProgress({ done: index, total: entries.length, current: `${entry.title} - ${entry.artist}` });
      let best: Track | null = null;
      let bestScore = 0;

      // 1. Try SoundCloud first
      try {
        const result = await searchSoundCloud(`${entry.title} ${entry.artist}`, 1, 8);
        for (const candidate of result.tracks) {
          // Exclude type beat and instrumental
          if (/\\btype beat\\b/i.test(candidate.title) || /\\binstrumental\\b/i.test(candidate.title)) continue;
          const score = matchScore(entry, candidate);
          if (score > bestScore) {
            best = candidate;
            source = 'soundcloud';
            bestScore = score;
          }
        }
      } catch {
        // SoundCloud search failed; fall through to Audiomack
      }

      // 2. Try Audiomack if SoundCloud didn't find a match
      if (!best) {
        try {
          const result = await searchAudiomack(`${entry.title} ${entry.artist}`, 1, 8);
          for (const candidate of result.tracks) {
            // Exclude type beat and instrumental
            if (/\\btype beat\\b/i.test(candidate.title) || /\\binstrumental\\b/i.test(candidate.title)) continue;
            const score = matchScore(entry, candidate);
            if (score > bestScore) {
              best = candidate;
              source = 'audiomack';
              bestScore = score;
            }
          }
        } catch {
          // Audiomack search failed; fall through to YouTube
        }
      }

      // 3. Fall back to YouTube if no SoundCloud or Audiomack match
      if (!best) {
        try {
          const { searchYouTube } = await import('../api/audiomack.adapter');
          const result = await searchYouTube(`${entry.title} ${entry.artist}`, 1, 8);
          for (const candidate of result.tracks) {
            // Exclude type beat and instrumental
            if (/\\btype beat\\b/i.test(candidate.title) || /\\binstrumental\\b/i.test(candidate.title)) continue;
            const score = matchScore(entry, candidate);
            if (score > bestScore) {
              best = candidate;
              source = 'youtube';
              bestScore = score;
            }
          }
        } catch {
          // YouTube search failed (or API key not configured); keep best as null
        }
      }

      if (best && bestScore >= 3) matchedTracks.push({ entryIndex: index, track: best });
      // Be gentle with the APIs.
      if (index < entries.length - 1) await new Promise((resolve) => window.setTimeout(resolve, 180));
    }

    setMatchProgress({ done: entries.length, total: entries.length, current: 'Saving playlist' });
    const matchedIds: Array<string | null> = entries.map(() => null);
    const tracksToAdd: Track[] = [];
    const seenTrackIds = new Set<string>();
    for (const match of matchedTracks) {
      matchedIds[match.entryIndex] = match.track.id;
      if (!seenTrackIds.has(match.track.id)) {
        seenTrackIds.add(match.track.id);
        tracksToAdd.push(match.track);
      }
    }

    if (tracksToAdd.length > 0) addTracks(tracksToAdd);

    const keptEntries = recoverEntries.slice(limit);
    const fullMatchedIds: Array<string | null> = [...matchedIds, ...keptEntries.map(() => null)];

    const title = recoverTitle.trim() || 'Recovered playlist';
    const id = createPlaylist({
      title,
      description: `Recovered from ${recoverFile || 'a Spotify export'} - ${matchedTracks.length} of ${recoverEntries.length} tracks matched across SoundCloud & Audiomack${source ? ` (${source})` : ''}.`,
      trackIds: tracksToAdd.map((track) => track.id),
      source: 'imported',
      coverArt: tracksToAdd[0]?.coverArt,
      entries: recoverEntries,
      matchedIds: fullMatchedIds,
    });

    setMatchProgress(null);
    setRecoverEntries([]);
    setRecoverFile('');
    setRecoverTitle('');
    setPanel('none');
    setSelectedId(id);
    notify(
      `Recovered ${matchedTracks.length} of ${recoverEntries.length} tracks into "${title}".`,
      matchedTracks.length > 0 ? 'success' : 'info',
    );
  };

  // ===== Manual playlist =====

  const handleCreateManual = (event: FormEvent) => {
    event.preventDefault();
    const title = manualTitle.trim();
    if (!title) return;
    const trackIds = library.filter((track) => manualSelection.has(track.id)).map((track) => track.id);
    const id = createPlaylist({
      title,
      description: manualDescription.trim(),
      trackIds,
      source: 'manual',
      coverArt: library.find((track) => manualSelection.has(track.id))?.coverArt,
    });
    setManualTitle('');
    setManualDescription('');
    setManualSelection(new Set());
    setManualSearch('');
    setPanel('none');
    setSelectedId(id);
    notify(`Created "${title}" with ${trackIds.length} track${trackIds.length === 1 ? '' : 's'}.`, 'success');
  };

  // ===== Playlist actions =====

  const handleExport = async () => {
    if (!playlist || playlistTracks.length === 0 || exportProgress) return;
    setExportProgress({ done: 0, total: playlistTracks.length });
    notify(`Preparing ${playlistTracks.length} tagged files. Allow multiple downloads when prompted.`, 'info');
    try {
      const result = await downloadPlaylistFiles(playlistTracks, (done, total) => {
        setExportProgress({ done, total });
      });
      if (result.failed.length === 0) {
        notify(`Exported all ${result.ok} tracks from "${playlist.title}".`, 'success');
      } else {
        notify(
          `Exported ${result.ok} of ${playlistTracks.length} tracks. ${result.failed.length} failed (${result.failed[0].title}: ${result.failed[0].reason}).`,
          'error',
        );
      }
    } catch (error) {
      notify(getErrorMessage(error), 'error');
    } finally {
      setExportProgress(null);
    }
  };

  const handleDelete = () => {
    if (!playlist) return;
    const title = playlist.title;
    deletePlaylist(playlist.id);
    setSelectedId(null);
    notify(`Deleted playlist "${title}".`, 'info');
  };

  const handleRemoveTrack = (trackId: string) => {
    if (!playlist) return;
    updatePlaylist(playlist.id, { trackIds: playlist.trackIds.filter((id) => id !== trackId) });
  };

  const toggleManual = (trackId: string) => {
    setManualSelection((prev) => {
      const next = new Set(prev);
      if (next.has(trackId)) next.delete(trackId);
      else next.add(trackId);
      return next;
    });
  };

  // ===== Detail view =====

  if (playlist) {
    const totalDuration = playlistTracks.reduce((sum, track) => sum + (track.duration || 0), 0);
    const minutes = Math.round(totalDuration / 60);
    return (
      <div>
        <button
          type="button"
          className="btn btn-ghost btn-sm mb-4 -ml-2"
          onClick={() => setSelectedId(null)}
        >
          <ArrowLeft size={15} /> All playlists
        </button>

        <div className="card mb-5 flex flex-col gap-5 p-5 sm:flex-col sm:p-6">
          <div className="relative h-36 w-36 flex-shrink-0 overflow-hidden rounded-2xl bg-[var(--surface-2)] shadow-xl">
            {playlistTracks[0] ? (
              <Cover
                src={playlist.coverArt || playlistTracks[0].coverArt}
                alt={playlist.title}
                rounded="rounded-2xl"
                className="h-36 w-36"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-[var(--text-faint)]">
                <ListMusic size={42} />
              </div>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[10.5px] font-bold uppercase tracking-[0.16em] text-[var(--accent)]">
              {playlist.source === 'ai'
                ? 'AI-generated playlist'
                : playlist.source === 'imported'
                  ? 'Recovered Spotify playlist'
                  : 'Playlist'}
            </p>
            <h1 className="mt-1 break-words text-2xl font-extrabold tracking-tight sm:text-3xl">
              {playlist.title}
            </h1>
            {playlist.description ? (
              <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[var(--text-muted)]">
                {playlist.description}
              </p>
            ) : null}
            <p className="mt-2 text-xs text-[var(--text-muted)]">
              {playlistTracks.length} track{playlistTracks.length === 1 ? '' : 's'}
              {minutes > 0 ? ` \u00b7 about ${minutes} min` : ''}
            </p>

            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                className="btn btn-primary"
                disabled={playlistTracks.length === 0}
                onClick={() => playPlaylist(playlist.id)}
              >
                <Play size={16} fill="currentColor" /> Play
              </button>
              <button
                type="button"
                className="btn"
                disabled={playlistTracks.length === 0 || Boolean(exportProgress)}
                onClick={() => void handleExport()}
              >
                {exportProgress ? (
                  <>
                    <Loader2 size={15} className="animate-spin" />
                    Exporting {exportProgress.done}/{exportProgress.total}
                  </>
                ) : (
                  <>
                    <Download size={15} /> Export tagged files
                  </>
                )}
              </button>
              <button type="button" className="btn btn-danger" onClick={handleDelete}>
                <Trash2 size={15} /> Delete
              </button>
            </div>
          </div>
        </div>

        {exportProgress ? (
          <div className="mb-4 h-1.5 overflow-hidden rounded-full bg-[var(--surface-3)]">
            <div
              className="progress-shimmer h-full rounded-full transition-[width] duration-300"
              style={{ width: `${Math.max(6, Math.round((exportProgress.done / Math.max(1, exportProgress.total)) * 100))}%` }}
            />
          </div>
        ) : null}

        <SectionCard className="p-2 sm:p-3">
          {playlistTracks.length === 0 ? (
            <EmptyState
              icon={<ListPlus size={26} />}
              title={playlist.source === 'imported' ? 'No tracks matched yet' : 'This playlist is empty'}
              description={
                playlist.source === 'imported'
                  ? 'None of the exported Spotify tracks matched a free version on Jamendo. You can still add tracks from your library using the + button on any track row.'
                  : 'Add tracks from your library using the + (add to playlist) button on any track row, or generate a new playlist with AI.'
              }
            />
          ) : (
            <div className="flex flex-col gap-0.5">
              {playlistTracks.map((track, index) => (
                <TrackRow
                  key={track.id}
                  track={track}
                  index={index}
                  context={playlistTracks}
                  onRemove={() => handleRemoveTrack(track.id)}
                  removeLabel="Remove from playlist"
                  removeIcon="x"
                />
              ))}
            </div>
          )}
        </SectionCard>

        {unmatchedEntries.length > 0 ? (
          <SectionCard className="mt-5">
            <h2 className="text-sm font-bold">
              Not found on SoundCloud & Audiomack <span className="text-[var(--text-faint)]">({unmatchedEntries.length})</span>
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
              These titles from your Spotify export had no free match. They are kept here for reference so you
              know what else to look for.
            </p>
            <ul className="mt-3 divide-y divide-[var(--border)]">
              {unmatchedEntries.slice(0, 40).map((entry, index) => (
                <li key={`${entry.title}-${entry.artist}-${index}`} className="flex items-center gap-3 py-2">
                  <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-[var(--surface-2)] text-[var(--text-faint)]">
                    <FileAudio size={15} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium">{entry.title}</p>
                    <p className="truncate text-xs text-[var(--text-muted)]">{entry.artist}</p>
                  </div>
                </li>
              ))}
            </ul>
          </SectionCard>
        ) : null}
      </div>
    );
  }

  // ===== List view =====

  return (
    <div>
      <PageHeader
        title="Playlists"
        subtitle="Build playlists by hand, generate them with real Jamendo and SoundCloud tracks using the built-in AI Smart Engine, or recover a Spotify library by matching it against free, legal catalogs."
        icon={<ListMusic size={20} />}
        actions={
          <>
            <button
              type="button"
              className={cx('btn', panel === 'ai' && 'btn-primary')}
              onClick={() => setPanel(panel === 'ai' ? 'none' : 'ai')}
            >
              <Sparkles size={15} /> AI playlist
            </button>
            <button
              type="button"
              className={cx('btn', panel === 'recover' && 'btn-primary')}
              onClick={() => setPanel(panel === 'recover' ? 'none' : 'recover')}
            >
              <Link2 size={15} /> Recover Spotify library
            </button>
            <button
              type="button"
              className={cx('btn', panel === 'manual' && 'btn-primary')}
              onClick={() => setPanel(panel === 'manual' ? 'none' : 'manual')}
            >
              <Plus size={15} /> New playlist
            </button>
          </>
        }
      />

      {/* ===== AI generator panel ===== */}
      {panel === 'ai' ? (
        <SectionCard className="mb-5">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
              <Sparkles size={19} />
            </span>
            <div>
              <h2 className="text-base font-bold">Generate a playlist with AI</h2>
              <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
                Describe a mood, activity, era or genre. The Obsidian server expands your prompt into 15
                curated search queries and resolves real playable tracks across SoundCloud Underground
                using the free built-in Smart Keyword & Mood Engine. No API keys are needed.
              </p>
            </div>
          </div>
          <form onSubmit={handleGenerateAi} className="mt-4 flex flex-col gap-3">
            <textarea
              className="input"
              value={aiPrompt}
              onChange={(event) => setAiPrompt(event.target.value)}
              placeholder='For example: "underground late night phonk", "chill indie focus" or "rainy evening jazz and ambient instrumentals"'
              maxLength={400}
              disabled={aiBusy}
            />
            <div className="flex flex-wrap items-center gap-2">
              {[8, 12, 20].map((count) => (
                <button
                  key={count}
                  type="button"
                  className={cx('chip', aiCount === count && 'active')}
                  disabled={aiBusy}
                  onClick={() => setAiCount(count)}
                >
                  {count} tracks
                </button>
              ))}
              <span className="flex-1" />
              <button type="submit" className="btn btn-primary" disabled={aiBusy}>
                {aiBusy ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />}
                {aiBusy ? 'Curating...' : 'Create playlist'}
              </button>
            </div>
            {aiBusy ? (
              <p className="text-xs leading-relaxed text-[var(--text-muted)]">
                Expanding your prompt into curated queries and resolving real playable tracks from
                SoundCloud Underground. SoundCloud HLS-only tracks may take a few seconds to
                prepare...
              </p>
            ) : null}
            {aiError ? (
              <p className="flex items-start gap-2 rounded-xl border border-red-400/25 bg-red-400/10 px-3 py-2 text-xs text-red-200">
                <CircleAlert size={14} className="mt-0.5 flex-shrink-0" /> {aiError}
              </p>
            ) : null}
          </form>
        </SectionCard>
      ) : null}

      {/* ===== Spotify recovery panel ===== */}
      {panel === 'recover' ? (
        <SectionCard className="mb-5">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
              <Link2 size={19} />
            </span>
            <div>
              <h2 className="text-base font-bold">Recover your Spotify library</h2>
              <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
                Export your own playlist from{' '}
                <a
                  href="https://exportify.net"
                  target="_blank"
                  rel="noreferrer"
                  className="font-semibold text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-2"
                >
                  Exportify
                </a>{' '}
                as CSV (or use any Spotify JSON export) and upload it here. Each entry is matched to a free,
                legal track on SoundCloud and Audiomack, and the matched tracks become a new playlist in your library. No
                Spotify account or stream is ever touched by Obsidian.
              </p>
            </div>
          </div>

          <div className="mt-4 flex flex-col gap-3">
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="file"
                ref={recoverInputRef}
                accept=".csv,.json,text/csv,application/json"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void handleRecoverFile(file);
                  event.target.value = '';
                }}
              />
              <button
                type="button"
                className="btn"
                disabled={Boolean(matchProgress)}
                onClick={() => recoverInputRef.current?.click()}
              >
                <Upload size={15} /> Choose export file
              </button>
              <input
                className="input flex-1"
                value={recoverTitle}
                onChange={(event) => setRecoverTitle(event.target.value)}
                placeholder="Playlist name (optional)"
                disabled={Boolean(matchProgress)}
                aria-label="Recovered playlist title"
              />
            </div>

            {recoverFile ? (
              <p className="text-xs text-[var(--text-muted)]">
                <span className="font-semibold text-[var(--text)]">{recoverFile}</span> &middot;{' '}
                {recoverEntries.length} track{recoverEntries.length === 1 ? '' : 's'} found. The first 40 are
                matched automatically; the rest are kept as a reference list.
              </p>
            ) : null}

            {recoverEntries.length > 0 ? (
              <div className="flex flex-wrap max-h-28 gap-1.5 overflow-y-auto scroll-area rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-2.5">
                {recoverEntries.slice(0, 24).map((entry, index) => (
                  <span
                    key={`${entry.title}-${index}`}
                    className="max-w-full truncate rounded-full bg-[var(--surface-3)] px-2.5 py-1 text-[11px] text-[var(--text-muted)]"
                  >
                    {entry.title} <span className="text-[var(--text-faint)]">- {entry.artist}</span>
                  </span>
                ))}
                {recoverEntries.length > 24 ? (
                  <span className="px-2 py-1 text-[11px] text-[var(--text-faint)]">
                    +{recoverEntries.length - 24} more
                  </span>
                ) : null}
              </div>
            ) : null}

            {matchProgress ? (
              <div>
                <div className="mb-2 flex items-center gap-2 text-xs text-[var(--text-muted)]">
                  <Loader2 size={14} className="animate-spin text-[var(--accent)]" />
                  <span className="truncate">
                    Matching {matchProgress.done + 1 > matchProgress.total ? matchProgress.total : matchProgress.done + 1} of{' '}
                    {matchProgress.total}: {matchProgress.current}
                  </span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-[var(--surface-3)]">
                  <div
                    className="progress-shimmer h-full rounded-full transition-[width] duration-300"
                    style={{
                      width: `${Math.max(5, Math.round((matchProgress.done / Math.max(1, matchProgress.total)) * 100))}%`,
                    }}
                  />
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={recoverEntries.length === 0}
                  onClick={() => void handleRecoverImport()}
                >
                  <Search size={15} /> Match on SoundCloud &amp; Audiomack
                </button>
                {recoverEntries.length > 0 ? (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => {
                      setRecoverEntries([]);
                      setRecoverFile('');
                      setRecoverError(null);
                    }}
                  >
                    Clear file
                  </button>
                ) : null}
              </div>
            )}

            {recoverError ? (
              <p className="flex items-start gap-2 rounded-xl border border-red-400/25 bg-red-400/10 px-3 py-2 text-xs text-red-200">
                <CircleAlert size={14} className="mt-0.5 flex-shrink-0" /> {recoverError}
              </p>
            ) : null}
          </div>
        </SectionCard>
      ) : null}

      {/* ===== Manual playlist panel ===== */}
      {panel === 'manual' ? (
        <SectionCard className="mb-5">
          <h2 className="text-base font-bold">Create a playlist</h2>
          <form onSubmit={handleCreateManual} className="mt-4 flex flex-col gap-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="manual-title">
                  Name
                </label>
                <input
                  id="manual-title"
                  className="input"
                  value={manualTitle}
                  onChange={(event) => setManualTitle(event.target.value)}
                  placeholder="Sunday morning"
                  maxLength={80}
                  required
                />
              </div>
              <div>
                <label className="label" htmlFor="manual-description">
                  Description (optional)
                </label>
                <input
                  id="manual-description"
                  className="input"
                  value={manualDescription}
                  onChange={(event) => setManualDescription(event.target.value)}
                  placeholder="What is this mix for?"
                  maxLength={200}
                />
              </div>
            </div>
            <div>
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="label mb-0">
                  Add tracks ({manualSelection.size} selected)
                </span>
                {library.length > 6 ? (
                  <div className="relative w-48">
                    <Search
                      size={13}
                      className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-faint)]"
                    />
                    <input
                      className="input py-1.5 pl-8 text-xs"
                      value={manualSearch}
                      onChange={(event) => setManualSearch(event.target.value)}
                      placeholder="Filter library"
                      aria-label="Filter library tracks"
                    />
                  </div>
                ) : null}
              </div>
              {library.length === 0 ? (
                <p className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3 py-3 text-xs text-[var(--text-muted)]">
                  Your library is empty. You can still create the playlist now and add tracks later.
                </p>
              ) : (
                <div className="scroll-area max-h-56 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-1.5">
                  {manualPreview.length === 0 ? (
                    <p className="px-3 py-3 text-xs text-[var(--text-muted)]">No library tracks match.</p>
                  ) : (
                    manualPreview.map((track) => {
                      const checked = manualSelection.has(track.id);
                      return (
                        <button
                          key={track.id}
                          type="button"
                          onClick={() => toggleManual(track.id)}
                          aria-pressed={checked}
                          className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors:hover:bg-[var(--surface-3)]"
                        >
                          <span
                            className={cx(
                              'flex h-[18px] w-[18px] flex-shrink-0 items-center justify-center rounded-md border',
                              checked
                                ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]'
                                : 'border-[var(--border-strong)]',
                            )}
                          >
                            {checked ? <Check size={12} strokeWidth={3} /> : null}
                          </span>
                          <Cover src={track.coverArt} alt={track.album} className="h-8 w-8" rounded="rounded-lg" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[13px] font-medium">{track.title}</span>
                            <span className="block truncate text-[11px] text-[var(--text-muted)]">
                              {track.artist}
                            </span>
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn btn-ghost" onClick={() => setPanel('none')}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={!manualTitle.trim()}>
                <ListPlus size={15} /> Create playlist
              </button>
            </div>
          </form>
        </SectionCard>
      ) : null}

      {playlists.length === 0 ? (
        <SectionCard>
          <EmptyState
            icon={<ListMusic size={30} />}
            title="No playlists yet"
            description="Create a playlist by hand, let AI curate one from real SoundCloud tracks, or recover a Spotify playlist by matching it to free music."
            action={
              <div className="flex flex-wrap justify-center gap-2">
                <button type="button" className="btn btn-primary" onClick={() => setPanel('ai')}>
                  <Sparkles size={15} /> Generate with AI
                </button>
                <button type="button" className="btn" onClick={() => setPanel('recover')}>
                  <Link2 size={15} /> Recover Spotify library
                </button>
                <button type="button" className="btn" onClick={() => setPanel('manual')}>
                  <Plus size={15} /> New playlist
                </button>
              </div>
            }
          />
        </SectionCard>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {playlists.map((item) => {
            const tracks = item.trackIds
              .map((id) => libraryById.get(id))
              .filter((track): track is NonNullable<typeof track> => Boolean(track));
            return (
              <div key={item.id} className="card group flex gap-4 p-4">
                <button
                  type="button"
                  onClick={() => setSelectedId(item.id)}
                  className="relative h-20 w-20 flex-shrink-0 overflow-hidden rounded-2xl"
                  aria-label={`Open playlist ${item.title}`}
                >
                  {tracks[0] ? (
                    <Cover src={item.coverArt || tracks[0].coverArt} alt={item.title} rounded="rounded-2xl" className="h-20 w-20" />
                  ) : (
                    <span className="flex h-full w-full items-center justify-center bg-[var(--surface-2)] text-[var(--text-faint)]">
                      <ListMusic size={26} />
                    </span>
                  )}
                  <span className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition-opacity group-hover:opacity-100">
                    <Play size={20} fill="currentColor" className="text-white" />
                  </span>
                </button>
                <div className="flex min-w-0 flex-1 flex-col">
                  <button type="button" onClick={() => setSelectedId(item.id)} className="min-w-0 text-left">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--accent)]">
                      {item.source === 'ai' ? 'AI Mix' : item.source === 'imported' ? 'Recovered' : 'Playlist'}
                    </p>
                    <p className="truncate text-[15px] font-bold leading-snug">{item.title}</p>
                    <p className="mt-0.5 truncate text-xs text-[var(--text-muted)]">
                      {tracks.length} track{tracks.length === 1 ? '' : 's'}
                      {item.entries ? ` \u00b7 ${item.entries.length} in original export` : ''}
                    </p>
                  </button>
                  <div className="mt-auto flex items-center gap-1 pt-2">
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={tracks.length === 0}
                      onClick={() => playPlaylist(item.id)}
                    >
                      <Play size={13} fill="currentColor" /> Play
                    </button>
                    <button
                      type="button"
                      className="icon-btn icon-btn-sm"
                      title={`Delete ${item.title}`}
                      aria-label={`Delete playlist ${item.title}`}
                      onClick={() => {
                        deletePlaylist(item.id);
                        notify(`Deleted playlist "${item.title}".`, 'info');
                      }}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {library.length > 0 && playlists.length > 0 ? (
        <p className="mt-5 flex items-center gap-1.5 text-xs text-[var(--text-faint)]">
          <Heart size={12} /> Tip: use the list button on any track row to add it to a playlist.
        </p>
      ) : null}
    </div>
  );
}