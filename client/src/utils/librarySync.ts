/**
 * Keeps the local library up to date with connected Spotify / Last.fm accounts.
 *
 * Each sync:
 * 1. Fetches the account's listening data (liked/loved/recent/top tracks + playlists).
 * 2. Resolves new entries to playable SoundCloud / Audiomack / YouTube tracks through
 *    the same matcher used by Spotify export recovery (already-known tracks are reused
 *    without any network lookup).
 * 3. Adds new playable tracks to the library and refreshes a single managed playlist
 *    plus the taste profile used by Home and Search.
 */

import { matchSpotifyEntry } from '../api/ai';
import { useStore } from '../store';
import type { Playlist, SpotifyEntry, Track } from '../types';
import {
  fetchLastFmEntries,
  fetchSpotifyEntries,
  loadStreamingAccounts,
  saveStreamingAccounts,
  setSyncProgress,
  type StreamingProvider,
} from './streamingAccounts';
import { loadTaste, mergeTaste, notifyTasteChanged } from './taste';

export interface SyncResult {
  provider: StreamingProvider;
  entries: number;
  matched: number;
  added: number;
  pending: number;
  summary: string;
}

const PROVIDER_LABEL: Record<StreamingProvider, string> = {
  spotify: 'Spotify',
  lastfm: 'Last.fm',
};

const PROVIDER_PLAYLIST_TITLE: Record<StreamingProvider, string> = {
  spotify: 'Spotify Sync',
  lastfm: 'Last.fm Sync',
};

const UNMATCHED_RETRY_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SYNC_ENTRIES = 600;

function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function primaryArtist(value: string): string {
  const first = value
    .split(/\s*(?:,|&|\bfeat\.?\b|\bft\.?\b|\bwith\b)\s*/i)
    .map((part) => part.trim())
    .filter(Boolean)[0];
  return normalizeText(first || value);
}

function cleanTitle(value: string): string {
  return normalizeText(value)
    .replace(
      /\s*[([][^)\]]*(?:feat|ft|remaster|remastered|version|edit|mix|live|mono|stereo|deluxe|bonus|explicit)[^)\]]*[)\]]/gi,
      '',
    )
    .replace(/\s+-\s+.*$/, '')
    .trim();
}

/** All lookup keys for an entry, from strictest to loosest. */
function entryKeys(entry: { title: string; artist: string }): string[] {
  const keys = new Set<string>();
  const title = normalizeText(entry.title);
  const artist = normalizeText(entry.artist);
  const primary = primaryArtist(entry.artist);
  const clean = cleanTitle(entry.title);
  if (!title || !artist) return [];
  keys.add(`${title}|${artist}`);
  if (primary) {
    keys.add(`${title}|${primary}`);
    if (clean) keys.add(`${clean}|${primary}`);
  }
  if (clean) keys.add(`${clean}|${artist}`);
  return [...keys];
}

function primaryEntryKey(entry: { title: string; artist: string }): string {
  return entryKeys(entry)[0] ?? `${normalizeText(entry.title)}|${normalizeText(entry.artist)}`;
}

function dedupeEntries(entries: SpotifyEntry[]): SpotifyEntry[] {
  const seen = new Set<string>();
  const out: SpotifyEntry[] = [];
  for (const entry of entries) {
    const title = entry.title?.trim();
    const artist = entry.artist?.trim();
    if (!title || !artist) continue;
    const key = primaryEntryKey({ title, artist });
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ title, artist, album: entry.album?.trim() || undefined });
    if (out.length >= MAX_SYNC_ENTRIES) break;
  }
  return out;
}

function topArtistsFromEntries(entries: SpotifyEntry[], limit = 12): string[] {
  const counts = new Map<string, { name: string; count: number }>();
  for (const entry of entries) {
    entry.artist
      .split(/[,&]/)
      .map((part) => part.trim())
      .filter(Boolean)
      .forEach((name) => {
        const key = normalizeText(name);
        if (!key) return;
        const current = counts.get(key);
        if (current) current.count += 1;
        else counts.set(key, { name, count: 1 });
      });
  }
  return [...counts.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, limit)
    .map((item) => item.name);
}

function trackKeys(track: Track): string[] {
  return entryKeys(track);
}

function findManagedPlaylist(playlists: Playlist[], playlistId: string | undefined, title: string): Playlist | undefined {
  if (playlistId) {
    const byId = playlists.find((playlist) => playlist.id === playlistId);
    if (byId) return byId;
  }
  return playlists.find(
    (playlist) => playlist.source === 'imported' && playlist.title === title && Array.isArray(playlist.entries),
  );
}

function pruneUnmatched(unmatchedAt: Record<string, number> | undefined, now: number): Record<string, number> | undefined {
  if (!unmatchedAt) return undefined;
  const out: Record<string, number> = {};
  for (const [key, at] of Object.entries(unmatchedAt)) {
    if (now - at < UNMATCHED_RETRY_MS) out[key] = at;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

const inFlight = new Map<StreamingProvider, Promise<SyncResult>>();
const lastAutoErrorNotice = new Map<StreamingProvider, { message: string; at: number }>();

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  return 'Sync failed.';
}

export function syncProvider(
  provider: StreamingProvider,
  options: { manual?: boolean } = {},
): Promise<SyncResult> {
  const running = inFlight.get(provider);
  if (running) return running;
  const task = runProviderSync(provider, options).finally(() => {
    inFlight.delete(provider);
  });
  inFlight.set(provider, task);
  return task;
}

async function runProviderSync(
  provider: StreamingProvider,
  options: { manual?: boolean },
): Promise<SyncResult> {
  const label = PROVIDER_LABEL[provider];
  const notify = useStore.getState().notify;

  try {
    const accounts = loadStreamingAccounts();
    const connection = provider === 'spotify' ? accounts.spotify : accounts.lastfm;
    if (!connection) throw new Error(`${label} is not connected.`);

    setSyncProgress(provider, { phase: 'fetching', done: 0, total: 0, current: `Fetching ${label} listening data...`, error: undefined });
    const rawEntries = provider === 'spotify' ? await fetchSpotifyEntries() : await fetchLastFmEntries();
    const entries = dedupeEntries(rawEntries);
    if (entries.length === 0) {
      throw new Error(`${label} returned no tracks for ${connection.accountName}.`);
    }

    const store = useStore.getState();
    const title = PROVIDER_PLAYLIST_TITLE[provider];
    const existingPlaylist = findManagedPlaylist(store.playlists, connection.playlistId, title);

    const libraryMap = new Map<string, string>();
    for (const track of store.library) {
      for (const key of trackKeys(track)) {
        if (key && !libraryMap.has(key)) libraryMap.set(key, track.id);
      }
    }

    const existingMap = new Map<string, string>();
    if (existingPlaylist && Array.isArray(existingPlaylist.entries) && Array.isArray(existingPlaylist.matchedIds)) {
      const libraryIds = new Set(store.library.map((track) => track.id));
      existingPlaylist.entries.forEach((entry, index) => {
        const matchedId = existingPlaylist.matchedIds?.[index];
        if (!entry || !matchedId || !libraryIds.has(matchedId)) return;
        for (const key of entryKeys(entry)) {
          if (!existingMap.has(key)) existingMap.set(key, matchedId);
        }
      });
    }

    const unmatchedAt: Record<string, number> = { ...(connection.unmatchedAt ?? {}) };
    const limit = Math.max(1, accounts.maxNewMatchesPerSync);
    const matchedIds: Array<string | null> = [];
    const orderedTrackIds: string[] = [];
    const seenTrackIds = new Set<string>();
    const tracksToAdd: Track[] = [];
    const addedTrackIds = new Set<string>();
    let newMatchesAttempted = 0;
    let pending = 0;

    setSyncProgress(provider, {
      phase: 'matching',
      done: 0,
      total: entries.length,
      current: `Matching playable tracks (${label})...`,
      error: undefined,
    });

    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      const keys = entryKeys(entry);
      const key = primaryEntryKey(entry);
      const now = Date.now();

      let matchedId: string | null = null;
      for (const candidate of keys) {
        matchedId = libraryMap.get(candidate) ?? existingMap.get(candidate) ?? null;
        if (matchedId) break;
      }

      if (!matchedId) {
        const recentlyFailed = typeof unmatchedAt[key] === 'number' && now - unmatchedAt[key] < UNMATCHED_RETRY_MS;
        if (recentlyFailed) {
          matchedId = null;
        } else if (newMatchesAttempted >= limit) {
          pending += 1;
          matchedId = null;
        } else {
          newMatchesAttempted += 1;
          setSyncProgress(provider, {
            phase: 'matching',
            done: index,
            total: entries.length,
            current: `${entry.title} — ${entry.artist}`,
          });
          try {
            const result = await matchSpotifyEntry(entry, 'auto');
            if (result.match) {
              const track = result.match;
              matchedId = track.id;
              for (const candidate of [...keys, ...trackKeys(track)]) {
                if (candidate) libraryMap.set(candidate, track.id);
              }
              delete unmatchedAt[key];
              if (!addedTrackIds.has(track.id)) {
                addedTrackIds.add(track.id);
                if (!store.library.some((item) => item.id === track.id)) tracksToAdd.push(track);
              }
            } else {
              unmatchedAt[key] = Date.now();
            }
          } catch {
            // A single lookup failure should not abort the entire sync.
            unmatchedAt[key] = Date.now();
          }
          if (newMatchesAttempted < limit) await wait(80);
        }
      }

      matchedIds.push(matchedId);
      if (matchedId && !seenTrackIds.has(matchedId)) {
        seenTrackIds.add(matchedId);
        orderedTrackIds.push(matchedId);
      }
      if (index % 5 === 0 || index === entries.length - 1) {
        setSyncProgress(provider, { phase: 'matching', done: index + 1, total: entries.length });
      }
    }

    setSyncProgress(provider, { phase: 'saving', done: entries.length, total: entries.length, current: 'Updating library...' });

    if (tracksToAdd.length > 0) {
      store.addTracks(tracksToAdd);
    }

    const firstMatchedTrack = orderedTrackIds
      .map((id) => tracksToAdd.find((track) => track.id === id) ?? store.library.find((track) => track.id === id))
      .find((track): track is Track => Boolean(track));
    const matchedCount = matchedIds.filter(Boolean).length;
    const now = Date.now();
    const summaryParts = [
      `Added ${tracksToAdd.length} new track${tracksToAdd.length === 1 ? '' : 's'}`,
      `${matchedCount} of ${entries.length} matched`,
    ];
    if (pending > 0) summaryParts.push(`${pending} queued for next sync`);
    const summary = summaryParts.join(' · ');
    const description = `Auto-synced from ${label} (@${connection.accountName}). ${summary}. Updates automatically while ${label} sync is enabled.`;

    let playlistId = existingPlaylist?.id;
    if (existingPlaylist) {
      store.updatePlaylist(existingPlaylist.id, {
        title,
        description,
        trackIds: orderedTrackIds,
        coverArt: firstMatchedTrack?.coverArt ?? existingPlaylist.coverArt,
        entries,
        matchedIds,
      });
    } else {
      playlistId = store.createPlaylist({
        title,
        description,
        trackIds: orderedTrackIds,
        coverArt: firstMatchedTrack?.coverArt,
        source: 'imported',
        entries,
        matchedIds,
      });
    }

    const latest = loadStreamingAccounts();
    if (provider === 'spotify' && latest.spotify) {
      latest.spotify = {
        ...latest.spotify,
        lastSyncedAt: now,
        lastSyncSummary: summary,
        playlistId,
        unmatchedAt: pruneUnmatched(unmatchedAt, now),
      };
      saveStreamingAccounts(latest);
    } else if (provider === 'lastfm' && latest.lastfm) {
      latest.lastfm = {
        ...latest.lastfm,
        lastSyncedAt: now,
        lastSyncSummary: summary,
        playlistId,
        unmatchedAt: pruneUnmatched(unmatchedAt, now),
      };
      saveStreamingAccounts(latest);
    }

    const topArtists = topArtistsFromEntries(entries, 12);
    if (provider === 'spotify') {
      mergeTaste(loadTaste(), {
        spotifyEntries: entries,
        spotifyFileName: `Spotify (@${connection.accountName})`,
        seeds: topArtists,
        lastSyncedAt: now,
      });
    } else {
      mergeTaste(loadTaste(), {
        lastfmEntries: entries,
        lastfmUsername: connection.accountName,
        seeds: topArtists,
        lastSyncedAt: now,
      });
    }
    notifyTasteChanged();

    resetIdleProgress(provider);

    const message = `${label} sync: ${summary}.`;
    if (options.manual) {
      notify(message, 'success');
    } else if (tracksToAdd.length > 0) {
      notify(`${label} auto-sync added ${tracksToAdd.length} new track${tracksToAdd.length === 1 ? '' : 's'} to your library.`, 'success');
    }
    lastAutoErrorNotice.delete(provider);

    return {
      provider,
      entries: entries.length,
      matched: matchedCount,
      added: tracksToAdd.length,
      pending,
      summary,
    };
  } catch (error) {
    const message = errorText(error);
    setSyncProgress(provider, { phase: 'error', current: '', error: message });
    if (options.manual) {
      notify(`${label} sync failed: ${message}`, 'error');
    } else {
      const now = Date.now();
      const previous = lastAutoErrorNotice.get(provider);
      if (!previous || previous.message !== message || now - previous.at > 6 * 60 * 60 * 1000) {
        lastAutoErrorNotice.set(provider, { message, at: now });
        notify(`${label} auto-sync failed: ${message}`, 'error');
      }
    }
    throw error instanceof Error ? error : new Error(message);
  }
}

function resetIdleProgress(provider: StreamingProvider): void {
  setSyncProgress(provider, { phase: 'idle', done: 0, total: 0, current: '', error: undefined });
}

export async function syncAllConnected(options: { manual?: boolean } = {}): Promise<SyncResult[]> {
  const accounts = loadStreamingAccounts();
  const providers: StreamingProvider[] = [];
  if (accounts.spotify) providers.push('spotify');
  if (accounts.lastfm) providers.push('lastfm');
  if (providers.length === 0) return [];

  const results: SyncResult[] = [];
  let firstError: unknown = null;
  for (const provider of providers) {
    try {
      results.push(await syncProvider(provider, options));
    } catch (error) {
      if (!firstError) firstError = error;
    }
  }
  if (results.length === 0 && firstError) throw firstError;
  return results;
}

let autoRunning = false;

/** Runs any connected provider whose last sync is older than the configured interval. */
export async function maybeAutoSync(): Promise<void> {
  if (autoRunning) return;
  const accounts = loadStreamingAccounts();
  if (!accounts.autoSync) return;
  const intervalMs = Math.max(1, accounts.intervalHours) * 60 * 60 * 1000;
  const now = Date.now();
  const due: StreamingProvider[] = [];
  if (accounts.spotify && now - (accounts.spotify.lastSyncedAt ?? 0) >= intervalMs) due.push('spotify');
  if (accounts.lastfm && now - (accounts.lastfm.lastSyncedAt ?? 0) >= intervalMs) due.push('lastfm');
  if (due.length === 0) return;

  autoRunning = true;
  try {
    for (const provider of due) {
      try {
        await syncProvider(provider, { manual: false });
      } catch {
        // Errors are reported once by syncProvider; the scheduler keeps running.
      }
    }
  } finally {
    autoRunning = false;
  }
}

/** Starts background checks on app launch, on reconnect, and when returning to the app. */
export function startAutoSyncScheduler(): () => void {
  let stopped = false;
  const run = () => {
    if (stopped) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    void maybeAutoSync();
  };
  const startupTimer = window.setTimeout(run, 3000);
  const intervalTimer = window.setInterval(run, 5 * 60 * 1000);
  const onOnline = () => run();
  const onVisibility = () => {
    if (document.visibilityState === 'visible') run();
  };
  window.addEventListener('online', onOnline);
  document.addEventListener('visibilitychange', onVisibility);
  return () => {
    stopped = true;
    window.clearTimeout(startupTimer);
    window.clearInterval(intervalTimer);
    window.removeEventListener('online', onOnline);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}
