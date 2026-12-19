/**
 * Jamendo Creative Commons catalog.
 *
 * - If a Jamendo API client id is available (env or the X-Jamendo-Client-Id
 *   header from Settings), the official API is tried first.
 * - If no key is configured, or the key is rejected/suspended, the server
 *   falls back to a bundled catalog of real Jamendo tracks (collected from
 *   public genre pages) with real Jamendo CDN streams and cover art.
 */

import fs from 'node:fs';
import path from 'node:path';
import { clampInt, hashString, normalizeText, readJson, resolveDataDir, titleCase, tokenize, USER_AGENT } from './common.ts';

/** A track in the official Jamendo API field shape (what the client adapter consumes). */
export interface JamendoTrackResult {
  id: number;
  name: string;
  duration: number;
  artist_name: string;
  album_name: string;
  album_image: string;
  image: string;
  audio: string;
  license_ccurl: string;
  shareurl: string;
  releasedate?: string;
  musicinfo: { tags: { genres: string[] } };
  source?: string;
}

interface SeedTrack {
  id: number;
  title: string;
  artist: string;
  albumId: number | null;
  genres: string[];
}

interface DurationInfo {
  duration: number;
  bitrate?: number;
  sampleRate?: number;
}

let seedCache: SeedTrack[] | null = null;
let durationCache: Record<string, DurationInfo> | null = null;

function loadSeeds(): SeedTrack[] {
  if (seedCache) return seedCache;
  try {
    const raw = fs.readFileSync(path.join(resolveDataDir(), 'jamendo-fallback.json'), 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    seedCache = Array.isArray(parsed)
      ? parsed.filter(
          (item): item is SeedTrack =>
            Boolean(item) &&
            typeof item === 'object' &&
            typeof (item as SeedTrack).id === 'number' &&
            typeof (item as SeedTrack).title === 'string' &&
            typeof (item as SeedTrack).artist === 'string' &&
            Array.isArray((item as SeedTrack).genres),
        )
      : [];
  } catch (error) {
    console.error('[jamendo] Could not load built-in catalog:', error);
    seedCache = [];
  }
  return seedCache;
}

function loadDurations(): Record<string, DurationInfo> {
  if (durationCache) return durationCache;
  try {
    const raw = fs.readFileSync(path.join(resolveDataDir(), 'jamendo-durations.json'), 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    durationCache = parsed && typeof parsed === 'object' ? (parsed as Record<string, DurationInfo>) : {};
  } catch {
    durationCache = {};
  }
  return durationCache;
}

export function jamendoAudioUrl(id: number | string): string {
  return `https://prod-1.storage.jamendo.com/?trackid=${encodeURIComponent(String(id))}&format=mp32&from=app-1`;
}

export function jamendoCoverUrl(albumId: number | null, trackId: number, width = 500): string {
  if (albumId) {
    return `https://usercontent.jamendo.com?type=album&id=${albumId}&width=${width}&trackid=${trackId}`;
  }
  return `https://usercontent.jamendo.com?type=artist&id=${trackId}&width=${width}`;
}

/**
 * Mood / activity expansion used by the built-in keyword engine. Keys are
 * prompt keywords; values are Jamendo catalog genres or vibe terms.
 */
export const MOOD_GENRES: Record<string, string[]> = {
  chill: ['ambient', 'chillout', 'relaxing', 'folk', 'indie', 'jazz'],
  relax: ['ambient', 'chillout', 'relaxing', 'jazz', 'folk'],
  focus: ['ambient', 'electronic', 'classical', 'soundtrack', 'relaxing'],
  study: ['ambient', 'classical', 'electronic', 'relaxing', 'soundtrack'],
  sleep: ['ambient', 'relaxing', 'classical'],
  workout: ['electronic', 'rock', 'dance', 'house', 'metal'],
  energy: ['electronic', 'rock', 'dance', 'house', 'metal'],
  party: ['party', 'dance', 'house', 'pop', 'electronic'],
  happy: ['happy', 'pop', 'summer', 'dance', 'reggae'],
  sad: ['emotional', 'folk', 'ambient', 'soundtrack'],
  emotional: ['emotional', 'soundtrack', 'ambient', 'folk'],
  romantic: ['jazz', 'rnb', 'emotional', 'pop'],
  night: ['dark', 'chillout', 'electronic', 'ambient', 'jazz'],
  dark: ['dark', 'electronic', 'metal', 'soundtrack', 'ambient'],
  summer: ['summer', 'pop', 'happy', 'reggae', 'dance'],
  travel: ['electronic', 'indie', 'pop', 'folk', 'summer'],
  drive: ['rock', 'electronic', 'indie', 'pop', 'house'],
  morning: ['folk', 'acoustic', 'happy', 'jazz', 'pop'],
  rain: ['ambient', 'jazz', 'chillout', 'folk', 'relaxing'],
  underground: ['electronic', 'hiphop', 'house', 'dark', 'indie'],
  phonk: ['hiphop', 'dark', 'electronic'],
  lofi: ['chillout', 'ambient', 'jazz', 'hiphop', 'relaxing'],
  indie: ['indie', 'rock', 'folk', 'pop'],
  rock: ['rock', 'metal', 'indie'],
  electronic: ['electronic', 'house', 'dance', 'ambient'],
  jazz: ['jazz', 'rnb', 'emotional'],
  classical: ['classical', 'soundtrack', 'emotional'],
  hiphop: ['hiphop', 'rnb', 'dark'],
  rap: ['hiphop', 'dark'],
  house: ['house', 'dance', 'electronic', 'party'],
};

function seedToResult(seed: SeedTrack): JamendoTrackResult {
  const primaryGenre = seed.genres[0] ?? 'music';
  const duration = loadDurations()[String(seed.id)]?.duration ?? 0;
  const cover = jamendoCoverUrl(seed.albumId, seed.id, 500);
  return {
    id: seed.id,
    name: seed.title,
    duration,
    artist_name: seed.artist,
    album_name: `${titleCase(primaryGenre)} · Jamendo`,
    album_image: cover,
    image: cover,
    audio: jamendoAudioUrl(seed.id),
    // Licenses vary per track; link to the public track page so it can be verified.
    license_ccurl: '',
    shareurl: `https://www.jamendo.com/track/${seed.id}`,
    musicinfo: { tags: { genres: seed.genres } },
    source: 'jamendo-catalog',
  };
}

function expandTerms(query: string): { tokens: string[]; genres: Set<string> } {
  const tokens = tokenize(query);
  const genres = new Set<string>();
  const normalized = normalizeText(query);
  for (const token of tokens) {
    if (MOOD_GENRES[token]) {
      for (const genre of MOOD_GENRES[token]) genres.add(genre);
    }
  }
  for (const [keyword, values] of Object.entries(MOOD_GENRES)) {
    if (keyword.length > 4 && normalized.includes(keyword)) {
      for (const genre of values) genres.add(genre);
    }
  }
  return { tokens, genres };
}

function scoreSeed(seed: SeedTrack, tokens: string[], expandedGenres: Set<string>): number {
  if (tokens.length === 0 && expandedGenres.size === 0) return 0;
  const title = normalizeText(seed.title);
  const artist = normalizeText(seed.artist);
  const genres = seed.genres.map(normalizeText);
  let score = 0;

  for (const token of tokens) {
    const stem = token.length > 4 && token.endsWith('s') ? token.slice(0, -1) : token;
    if (title.includes(token) || title.includes(stem)) score += 6;
    if (artist.includes(token) || artist.includes(stem)) score += 6;
    for (const genre of genres) {
      if (genre.includes(token) || token.includes(genre) || (stem.length >= 3 && genre.startsWith(stem))) score += 5;
    }
  }
  for (const genre of expandedGenres) {
    if (genres.includes(genre)) score += 3.5;
    else if (genres.some((value) => value.includes(genre) || genre.includes(value))) score += 1.5;
  }
  return score;
}

/** Searches the bundled catalog. Always returns playable results for any query. */
export function searchJamendoCatalog(query: string, page = 1, limit = 24): { tracks: JamendoTrackResult[]; total: number } {
  const seeds = loadSeeds();
  const safeLimit = clampInt(limit, 24, 1, 50);
  const safePage = clampInt(page, 1, 1, 500);
  const { tokens, genres } = expandTerms(query);
  const queryKey = normalizeText(query);

  const scored = seeds.map((seed) => ({
    seed,
    score: scoreSeed(seed, tokens, genres),
    tie: hashString(`${queryKey}:${seed.id}`) / 0xffffffff,
  }));
  const matched = scored.filter((item) => item.score > 0).sort((a, b) => b.score - a.score || a.tie - b.tie);
  const rest = scored.filter((item) => item.score <= 0).sort((a, b) => a.tie - b.tie);
  // If keyword matching found few tracks, keep browsing useful by appending a
  // deterministic shuffle of the rest of the catalog.
  const ordered = matched.length >= safeLimit ? matched : [...matched, ...rest];
  const total = ordered.length;
  const start = (safePage - 1) * safeLimit;
  return {
    tracks: ordered.slice(start, start + safeLimit).map((item) => seedToResult(item.seed)),
    total,
  };
}

/** Deterministic daily shuffle of the built-in catalog for the Home screen. */
export function trendingJamendoCatalog(limit = 12, page = 1): { tracks: JamendoTrackResult[]; total: number } {
  const seeds = loadSeeds();
  const safeLimit = clampInt(limit, 12, 1, 50);
  const safePage = clampInt(page, 1, 1, 100);
  const dayKey = new Date().toISOString().slice(0, 10);
  const ordered = seeds
    .map((seed) => ({ seed, rank: hashString(`${dayKey}:${seed.id}:${seed.genres[0] ?? ''}`) }))
    .sort((a, b) => a.rank - b.rank);
  const start = (safePage - 1) * safeLimit;
  return {
    tracks: ordered.slice(start, start + safeLimit).map((item) => seedToResult(item.seed)),
    total: ordered.length,
  };
}

function normalizeApiResult(item: Record<string, unknown>): JamendoTrackResult | null {
  const id = Number(item.id);
  if (!Number.isFinite(id)) return null;
  const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : '';
  if (!name) return null;
  const musicinfo = (item.musicinfo && typeof item.musicinfo === 'object' ? item.musicinfo : {}) as {
    tags?: { genres?: unknown };
  };
  const genres = Array.isArray(musicinfo.tags?.genres)
    ? (musicinfo.tags?.genres as unknown[]).filter((value): value is string => typeof value === 'string')
    : [];
  const albumImage = typeof item.album_image === 'string' ? item.album_image : '';
  const image = typeof item.image === 'string' ? item.image : albumImage;
  const audio = typeof item.audio === 'string' && item.audio ? item.audio : jamendoAudioUrl(id);
  return {
    id,
    name,
    duration: Number(item.duration) || 0,
    artist_name: typeof item.artist_name === 'string' && item.artist_name.trim() ? item.artist_name.trim() : 'Unknown Artist',
    album_name: typeof item.album_name === 'string' && item.album_name.trim() ? item.album_name.trim() : 'Jamendo',
    album_image: albumImage || image,
    image: image || albumImage,
    audio,
    license_ccurl: typeof item.license_ccurl === 'string' ? item.license_ccurl : '',
    shareurl: typeof item.shareurl === 'string' ? item.shareurl : `https://www.jamendo.com/track/${id}`,
    releasedate: typeof item.releasedate === 'string' ? item.releasedate : undefined,
    musicinfo: { tags: { genres } },
    source: 'jamendo-api',
  };
}

async function requestJamendoApi(
  clientId: string,
  params: Record<string, string>,
): Promise<{ tracks: JamendoTrackResult[]; total: number } | null> {
  const searchParams = new URLSearchParams({
    client_id: clientId,
    format: 'json',
    include: 'musicinfo',
    audioformat: 'mp32',
    imagesize: '500',
    ...params,
  });
  try {
    const response = await fetch(`https://api.jamendo.com/v3.0/tracks/?${searchParams.toString()}`, {
      headers: { 'User-Agent': 'ObsidianMusic/1.1.0 (self-hosted PWA music player)', Accept: 'application/json' },
      signal: AbortSignal.timeout(9000),
    });
    if (!response.ok) return null;
    const data = (await readJson(response)) as {
      headers?: { status?: string; code?: number; error_message?: string; results_count?: number };
      results?: unknown[];
    } | null;
    if (!data || data.headers?.status !== 'success' || !Array.isArray(data.results)) {
      if (data?.headers?.error_message) {
        console.warn(`[jamendo] API fallback: ${data.headers.error_message}`);
      }
      return null;
    }
    const tracks = data.results
      .map((item) => (item && typeof item === 'object' ? normalizeApiResult(item as Record<string, unknown>) : null))
      .filter((item): item is JamendoTrackResult => Boolean(item));
    return { tracks, total: Number(data.headers?.results_count) || tracks.length };
  } catch (error) {
    console.warn('[jamendo] API request failed, using built-in catalog:', error instanceof Error ? error.message : error);
    return null;
  }
}

export interface JamendoSearchResponse {
  results: JamendoTrackResult[];
  total: number;
  page: number;
  limit: number;
  source: 'api' | 'catalog';
  fallback: boolean;
}

/** Official API first (when a key exists), bundled real catalog otherwise. */
export async function searchJamendo(
  clientId: string,
  query: string,
  page = 1,
  limit = 24,
): Promise<JamendoSearchResponse> {
  const safePage = clampInt(page, 1, 1, 500);
  const safeLimit = clampInt(limit, 24, 1, 50);
  if (clientId) {
    const params: Record<string, string> = {
      limit: String(safeLimit),
      offset: String((safePage - 1) * safeLimit),
    };
    if (query) params.search = query;
    const api = await requestJamendoApi(clientId, params);
    if (api && (api.tracks.length > 0 || query.length === 0)) {
      return { results: api.tracks, total: api.total, page: safePage, limit: safeLimit, source: 'api', fallback: false };
    }
  }
  const catalog = searchJamendoCatalog(query, safePage, safeLimit);
  return {
    results: catalog.tracks,
    total: catalog.total,
    page: safePage,
    limit: safeLimit,
    source: 'catalog',
    fallback: true,
  };
}

export async function trendingJamendo(
  clientId: string,
  limit = 12,
  page = 1,
): Promise<JamendoSearchResponse> {
  const safePage = clampInt(page, 1, 1, 100);
  const safeLimit = clampInt(limit, 12, 1, 50);
  if (clientId) {
    const api = await requestJamendoApi(clientId, {
      limit: String(safeLimit),
      offset: String((safePage - 1) * safeLimit),
      order: 'popularity_month',
    });
    if (api && api.tracks.length > 0) {
      return { results: api.tracks, total: api.total, page: safePage, limit: safeLimit, source: 'api', fallback: false };
    }
  }
  const catalog = trendingJamendoCatalog(safeLimit, safePage);
  return {
    results: catalog.tracks,
    total: catalog.total,
    page: safePage,
    limit: safeLimit,
    source: 'catalog',
    fallback: true,
  };
}

/** Converts a Jamendo API-shaped result into the client Track shape. */
export function jamendoResultToClientTrack(item: JamendoTrackResult, index = 0): import('./common.ts').ClientTrack {
  const genre = item.musicinfo?.tags?.genres?.[0];
  const yearMatch = item.releasedate ? /^(\d{4})/.exec(item.releasedate) : null;
  return {
    id: `jamendo:${item.id}`,
    title: item.name || 'Untitled',
    artist: item.artist_name || 'Unknown Artist',
    album: item.album_name || 'Jamendo',
    duration: Number(item.duration) || 0,
    coverArt: item.album_image || item.image || '',
    audioUrl: item.audio,
    source: 'jamendo',
    sourceId: String(item.id),
    genre,
    year: yearMatch ? Number(yearMatch[1]) : undefined,
    license: item.license_ccurl || undefined,
    shareUrl: item.shareurl,
    addedAt: Date.now() + index,
  };
}
