/**
 * Listening statistics persistence + merge helpers.
 *
 * Stats are mirrored to localStorage (`obsidian-listening-stats`) so they
 * survive reloads independently of the IndexedDB zustand snapshot, and are
 * included in QR device sync so replay data follows the listener.
 */

import type { ArtistListeningStat, ListeningStats, TrackListeningStat } from '../types';

export const STATS_STORAGE_KEY = 'obsidian-listening-stats';

export const EMPTY_LISTENING_STATS: ListeningStats = {
  totalSeconds: 0,
  totalPlays: 0,
  tracks: {},
  artists: {},
  updatedAt: 0,
};

function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function sanitizeTrackStat(id: string, raw: unknown): TrackListeningStat | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const title = asString(record.title);
  const artist = asString(record.artist);
  if (!title && !artist) return null;
  return {
    trackId: id,
    title: title || 'Untitled',
    artist: artist || 'Unknown Artist',
    album: asString(record.album),
    coverArt: asString(record.coverArt),
    genre: asString(record.genre) || undefined,
    source:
      record.source === 'soundcloud' ||
      record.source === 'audiomack' ||
      record.source === 'youtube' ||
      record.source === 'subsonic' ||
      record.source === 'navidrome' ||
      record.source === 'internet-archive' ||
      record.source === 'external-module' ||
      record.source === 'external-js' ||
      record.source === 'local-device'
        ? (record.source as TrackListeningStat['source'])
        : 'external-module',
    plays: asNumber(record.plays),
    seconds: asNumber(record.seconds),
    lastPlayedAt: asNumber(record.lastPlayedAt),
  };
}

function sanitizeArtistStat(name: string, raw: unknown): ArtistListeningStat | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  return {
    name: asString(record.name, name) || name,
    plays: asNumber(record.plays),
    seconds: asNumber(record.seconds),
    coverArt: asString(record.coverArt) || undefined,
  };
}

/** Normalizes any untrusted stats payload (localStorage or QR sync). */
export function normalizeListeningStats(raw: unknown): ListeningStats {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_LISTENING_STATS, tracks: {}, artists: {} };
  const record = raw as Record<string, unknown>;
  const tracks: Record<string, TrackListeningStat> = {};
  const artists: Record<string, ArtistListeningStat> = {};

  const rawTracks = record.tracks && typeof record.tracks === 'object' ? (record.tracks as Record<string, unknown>) : {};
  for (const [id, value] of Object.entries(rawTracks)) {
    if (!id) continue;
    const stat = sanitizeTrackStat(id, value);
    if (stat) tracks[id] = stat;
  }

  const rawArtists = record.artists && typeof record.artists === 'object' ? (record.artists as Record<string, unknown>) : {};
  for (const [name, value] of Object.entries(rawArtists)) {
    if (!name) continue;
    const stat = sanitizeArtistStat(name, value);
    if (stat) artists[name] = stat;
  }

  return {
    totalSeconds: asNumber(record.totalSeconds),
    totalPlays: asNumber(record.totalPlays),
    tracks,
    artists,
    updatedAt: asNumber(record.updatedAt),
  };
}

export function loadListeningStats(): ListeningStats {
  if (typeof window === 'undefined') return { ...EMPTY_LISTENING_STATS, tracks: {}, artists: {} };
  try {
    const raw = window.localStorage.getItem(STATS_STORAGE_KEY);
    if (!raw) return { ...EMPTY_LISTENING_STATS, tracks: {}, artists: {} };
    return normalizeListeningStats(JSON.parse(raw));
  } catch {
    return { ...EMPTY_LISTENING_STATS, tracks: {}, artists: {} };
  }
}

export function persistListeningStats(stats: ListeningStats): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STATS_STORAGE_KEY, JSON.stringify(stats));
  } catch {
    // Quota / private mode: the IndexedDB snapshot still holds the stats.
  }
}

function maxStat<T extends { plays: number; seconds: number }>(a: T, b: T, keep: T): T {
  return {
    ...keep,
    plays: Math.max(a.plays || 0, b.plays || 0),
    seconds: Math.max(a.seconds || 0, b.seconds || 0),
  };
}

/** Merges two stats snapshots idempotently (max per field) for device sync. */
export function mergeListeningStats(base: ListeningStats, incoming: ListeningStats): ListeningStats {
  const tracks: Record<string, TrackListeningStat> = { ...base.tracks };
  for (const [id, stat] of Object.entries(incoming.tracks)) {
    const existing = tracks[id];
    tracks[id] = existing ? maxStat(existing, stat, existing) : { ...stat };
  }
  const artists: Record<string, ArtistListeningStat> = { ...base.artists };
  for (const [name, stat] of Object.entries(incoming.artists)) {
    const existing = artists[name];
    artists[name] = existing ? maxStat(existing, stat, existing) : { ...stat };
  }
  return {
    totalSeconds: Math.max(base.totalSeconds || 0, incoming.totalSeconds || 0),
    totalPlays: Math.max(base.totalPlays || 0, incoming.totalPlays || 0),
    tracks,
    artists,
    updatedAt: Math.max(base.updatedAt || 0, incoming.updatedAt || 0, Date.now()),
  };
}

/** Best available artwork for an artist, used for the Replay avatar row. */
export function coverForArtist(stats: ListeningStats, name: string): string | undefined {
  const direct = stats.artists[name]?.coverArt;
  if (direct) return direct;
  const lower = name.trim().toLowerCase();
  let best: TrackListeningStat | undefined;
  for (const stat of Object.values(stats.tracks)) {
    if ((stat.artist || '').trim().toLowerCase() !== lower || !stat.coverArt) continue;
    if (!best || stat.plays > best.plays) best = stat;
  }
  return best?.coverArt;
}

/** Top genres / sources inferred from track stats, for the Replay summary. */
export function topStatBreakdown(stats: ListeningStats): { topGenre: string; topSource: string } {
  const genres = new Map<string, number>();
  const sources = new Map<string, number>();
  for (const stat of Object.values(stats.tracks)) {
    const plays = stat.plays || 0;
    if (plays <= 0) continue;
    const genre = (stat.genre || '').trim();
    if (genre) genres.set(genre, (genres.get(genre) ?? 0) + plays);
    if (stat.source) sources.set(stat.source, (sources.get(stat.source) ?? 0) + plays);
  }
  const best = (map: Map<string, number>, fallback: string) => {
    let label = fallback;
    let count = -1;
    for (const [key, value] of map.entries()) {
      if (value > count) {
        label = key;
        count = value;
      }
    }
    return label;
  };
  return {
    topGenre: best(genres, 'Underground'),
    topSource: best(sources, 'SoundCloud'),
  };
}
