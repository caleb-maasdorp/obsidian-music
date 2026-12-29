/**
 * Browser-local taste profile used by Home's Taste DNA Sync card and shelves.
 * Kept in localStorage so it survives reloads without touching the library store.
 */

import type { SpotifyEntry } from '../types';

export interface TasteProfile {
  soundcloudUsername: string;
  soundcloudName: string;
  soundcloudAvatar: string;
  soundcloudFollowers: number;
  soundcloudTrackCount: number;
  spotifyFileName: string;
  spotifyEntries: SpotifyEntry[];
  lastfmUsername: string;
  lastfmEntries: SpotifyEntry[];
  youtubePlaylistUrl: string;
  youtubePlaylistTitle: string;
  youtubeTrackCount: number;
  seeds: string[];
  followedArtists: string[];
  listeningHistory: Array<{ id: string; meta?: any; playedAt: number }>;
  lastSyncedAt: number | null;
}

const KEY = 'obsidian-taste-v1';

export const EMPTY_TASTE: TasteProfile = {
  soundcloudUsername: '',
  soundcloudName: '',
  soundcloudAvatar: '',
  soundcloudFollowers: 0,
  soundcloudTrackCount: 0,
  spotifyFileName: '',
  spotifyEntries: [],
  lastfmUsername: '',
  lastfmEntries: [],
  youtubePlaylistUrl: '',
  youtubePlaylistTitle: '',
  youtubeTrackCount: 0,
  seeds: [],
  followedArtists: [],
  listeningHistory: [],
  lastSyncedAt: null,
};

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function loadTaste(): TasteProfile {
  if (typeof window === 'undefined') return { ...EMPTY_TASTE };
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return { ...EMPTY_TASTE };
    const parsed = JSON.parse(raw) as Partial<Record<keyof TasteProfile, unknown>>;
    return {
      soundcloudUsername: asString(parsed.soundcloudUsername),
      soundcloudName: asString(parsed.soundcloudName),
      soundcloudAvatar: asString(parsed.soundcloudAvatar),
      soundcloudFollowers: Number(parsed.soundcloudFollowers) || 0,
      soundcloudTrackCount: Number(parsed.soundcloudTrackCount) || 0,
      spotifyFileName: asString(parsed.spotifyFileName),
      spotifyEntries: Array.isArray(parsed.spotifyEntries) ? (parsed.spotifyEntries as SpotifyEntry[]) : [],
      lastfmUsername: asString(parsed.lastfmUsername),
      lastfmEntries: Array.isArray(parsed.lastfmEntries) ? (parsed.lastfmEntries as SpotifyEntry[]) : [],
      youtubePlaylistUrl: asString(parsed.youtubePlaylistUrl),
      youtubePlaylistTitle: asString(parsed.youtubePlaylistTitle),
      youtubeTrackCount: Number(parsed.youtubeTrackCount) || 0,
      seeds: Array.isArray(parsed.seeds) ? parsed.seeds.filter((item): item is string => typeof item === 'string') : [],
      followedArtists: Array.isArray(parsed.followedArtists)
        ? parsed.followedArtists.filter((item): item is string => typeof item === 'string')
        : [],
      listeningHistory: Array.isArray(parsed.listeningHistory)
        ? parsed.listeningHistory.filter(
            (item): item is { id: string; meta?: any; playedAt: number } =>
              Boolean(item && typeof item === 'object') &&
              typeof item.id === 'string' &&
              typeof item.playedAt === 'number'
          )
        : [],
      lastSyncedAt: typeof parsed.lastSyncedAt === 'number' ? parsed.lastSyncedAt : null,
    };
  } catch {
    return { ...EMPTY_TASTE };
  }
}

export function saveTaste(profile: TasteProfile): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(profile));
  } catch {
    // localStorage can be unavailable in private modes; Home still works in memory.
  }
}

/** Let open views know that a background sync updated the taste profile. */
export function notifyTasteChanged(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new Event('obsidian-taste-changed'));
  } catch {
    // Ignore environments without Event support.
  }
}

/** Adds seeds/followed artists without duplicates and stamps lastSyncedAt. */
export function mergeTaste(profile: TasteProfile, patch: Partial<TasteProfile>): TasteProfile {
  const mergeUnique = (a: string[], b: string[] | undefined, max: number) => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const value of [...a, ...(b ?? [])]) {
      const trimmed = value.trim();
      const key = trimmed.toLowerCase();
      if (!trimmed || seen.has(key)) continue;
      seen.add(key);
      out.push(trimmed);
      if (out.length >= max) break;
    }
    return out;
  };
  const next: TasteProfile = {
    ...profile,
    ...patch,
    seeds: mergeUnique(profile.seeds, patch.seeds, 24),
    followedArtists: mergeUnique(profile.followedArtists, patch.followedArtists, 24),
    lastSyncedAt: patch.lastSyncedAt ?? Date.now(),
  };
  saveTaste(next);
  return next;
}

export function toggleFollowedArtist(profile: TasteProfile, artistName: string): TasteProfile {
  const name = artistName.trim();
  if (!name) return profile;
  const key = name.toLowerCase();
  const exists = profile.followedArtists.some((item) => item.toLowerCase() === key);
  const followedArtists = exists
    ? profile.followedArtists.filter((item) => item.toLowerCase() !== key)
    : [...profile.followedArtists, name];
  const next = { ...profile, followedArtists };
  saveTaste(next);
  return next;
}

/** One-shot search handoff from Home shelves to the Search view. */
const SEARCH_INTENT_KEY = 'obsidian-search-intent';

export function setSearchIntent(query: string, tab: 'tracks' | 'playlists' | 'artists' | 'albums' = 'tracks'): void {
  try {
    window.sessionStorage.setItem(SEARCH_INTENT_KEY, JSON.stringify({ query, tab }));
  } catch {
    // Ignore storage failures.
  }
}

export function takeSearchIntent(): { query: string; tab: 'tracks' | 'playlists' | 'artists' | 'albums' } | null {
  try {
    const raw = window.sessionStorage.getItem(SEARCH_INTENT_KEY);
    if (!raw) return null;
    window.sessionStorage.removeItem(SEARCH_INTENT_KEY);
    const parsed = JSON.parse(raw) as { query?: unknown; tab?: unknown };
    const query = typeof parsed.query === 'string' ? parsed.query : '';
    const tab =
      parsed.tab === 'tracks' || parsed.tab === 'playlists' || parsed.tab === 'artists' || parsed.tab === 'albums'
        ? parsed.tab
        : 'tracks';
    return { query, tab };
  } catch {
    return null;
  }
}

/** Load listening history from localStorage (shared with taste profile). */
export function loadListeningHistory(): Array<{ id: string; meta?: any; playedAt: number }> {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Partial<Record<keyof TasteProfile, unknown>>;
    return Array.isArray(parsed.listeningHistory)
      ? parsed.listeningHistory.filter(
          (item): item is { id: string; meta?: any; playedAt: number } =>
            Boolean(item && typeof item === 'object') &&
            typeof item.id === 'string' &&
            typeof item.playedAt === 'number'
        )
      : [];
  } catch {
    return [];
  }
}

/** Record a listen event (track id + timestamp) and persist to localStorage. */
export function recordListen(trackId: string, meta?: any): void {
  try {
    const existing = loadListeningHistory();
    const newEntry = { id: trackId, meta, playedAt: Date.now() };
    // Keep only the most recent 200 entries
    const merged = [newEntry, ...existing]
      .sort((a, b) => b.playedAt - a.playedAt)
      .slice(0, 200);
    const profile = loadTaste();
    profile.listeningHistory = merged;
    saveTaste(profile);
  } catch {
    // ignore storage failures
  }
}
