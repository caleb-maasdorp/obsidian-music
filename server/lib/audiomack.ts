/**
 * Audiomack public web catalog.
 *
 * Audiomack's public web app signs unauthenticated API requests with the
 * public web consumer key (HMAC-SHA1 OAuth 1.0a, no user token). This lets the
 * local API server search songs/playlists/albums/artists, read playlists and
 * resolve signed streaming URLs without any user-supplied API key.
 */

import crypto from 'node:crypto';
import { clampInt, mapLimit, normalizeText, USER_AGENT, type ClientTrack } from './common.ts';
import { inferAudioFormat } from './download.ts';
import { parseTrackMetadata } from './metadata.ts';

const AM_API = 'https://api.audiomack.com/v1';
const AM_CONSUMER_KEY = process.env.AUDIOMACK_CONSUMER_KEY || 'audiomack-web';
const AM_CONSUMER_SECRET = process.env.AUDIOMACK_CONSUMER_SECRET || 'bd8a07e9f23fbe9d808646b730f89b8e';
const AM_WEB = 'https://audiomack.com';

type Params = Record<string, string | number | undefined>;

function percentEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function pickString(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

function pickNumber(record: Record<string, unknown>, keys: string[]): number {
  for (const key of keys) {
    const value = record[key];
    const parsed = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 0;
}

async function audiomackSignedGet<T>(pathname: string, params: Params = {}): Promise<T> {
  const baseUrl = `${AM_API}${pathname}`;
  const oauth: Record<string, string> = {
    oauth_consumer_key: AM_CONSUMER_KEY,
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(Math.floor(Date.now() / 1000)),
    oauth_nonce: crypto.randomBytes(12).toString('hex'),
    oauth_version: '1.0',
  };
  const all: Record<string, string> = { ...oauth };
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && String(value) !== '') all[key] = String(value);
  }
  const normalized = Object.keys(all)
    .sort()
    .map((key) => `${percentEncode(key)}=${percentEncode(all[key])}`)
    .join('&');
  const baseString = `GET&${percentEncode(baseUrl)}&${percentEncode(normalized)}`;
  const signature = crypto
    .createHmac('sha1', `${percentEncode(AM_CONSUMER_SECRET)}&`)
    .update(baseString)
    .digest('base64');
  const query = `${normalized}&oauth_signature=${percentEncode(signature)}`;
  const response = await fetch(`${baseUrl}?${query}`, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`Audiomack API responded with HTTP ${response.status}`);
  const data = (await response.json()) as T;
  if (!data || typeof data !== 'object') throw new Error('Audiomack API returned an unreadable response');
  return data;
}

/** Converts an Audiomack song result into the client Track shape. */
export function audiomackSongToClient(item: Record<string, unknown>, index = 0): ClientTrack {
  const id = pickString(item, ['id', 'song_id']);
  const uploader = asRecord(item.uploader);
  const artistRecord = asRecord(item.artist);
  const rawTitle = pickString(item, ['title', 'name']) || 'Untitled';
  const rawArtist =
    (typeof item.artist === 'string' ? item.artist.trim() : '') ||
    pickString(artistRecord, ['name']) ||
    pickString(uploader, ['name']) ||
    '';
  const parsed = parseTrackMetadata({
    title: rawTitle,
    artist: rawArtist,
    album: pickString(item, ['album']) || 'Single',
  });
  const title = parsed.title;
  const artist = parsed.artist;
  const uploaderSlug = pickString(uploader, ['url_slug']) || pickString(item, ['uploader_slug', 'uploaderSlug']);
  const slug = pickString(item, ['url_slug', 'urlSlug']);
  const href = pickString(item, ['href', 'playerPageHref']);
  const shareUrl =
    href.startsWith('http') ? href : href ? `${AM_WEB}${href}` : uploaderSlug && slug ? `${AM_WEB}/${uploaderSlug}/song/${slug}` : slug ? `${AM_WEB}/song/${slug}` : '';
  const image = pickString(item, ['image', 'image_base', 'coverUrl', 'cover_art', 'image_url']);
  const genre = pickString(item, ['genre']);
  const released = pickNumber(item, ['original_release_date', 'released', 'uploaded']);
  const year = released > 0 ? new Date(released * 1000).getFullYear() : undefined;
  return {
    id: `audiomack:${id}`,
    title,
    artist,
    album: parsed.album,
    duration: pickNumber(item, ['duration']),
    coverArt: image,
    audioUrl: `/api/audiomack/stream?id=${encodeURIComponent(id)}`,
    source: 'audiomack',
    sourceId: id,
    genre: genre || undefined,
    year,
    uploader: artist,
    artworkUrl: image,
    shareUrl,
    addedAt: Date.now() + index,
  };
}

async function runAudiomackSearch(query: string, show: string): Promise<Record<string, unknown>[]> {
  const data = await audiomackSignedGet<{ results?: unknown[] }>('/search', { q: query, show });
  return Array.isArray(data.results) ? data.results.map(asRecord) : [];
}

const searchCache = new Map<string, { at: number; tracks: ClientTrack[] }>();
const SEARCH_CACHE_TTL = 90 * 1000;
const NOISE_TITLE_PATTERN = /\b(type\s*beat|free\s*beat|instrumental|slowed|reverb|sped\s*up)\b/i;

export interface AudiomackSearchResult {
  tracks: ClientTrack[];
  total: number;
  page: number;
  limit: number;
  source: 'audiomack';
}

/** Search Audiomack songs. Later pages return empty because the web API exposes one result page. */
export async function searchAudiomack(query: string, page = 1, limit = 24): Promise<AudiomackSearchResult> {
  const q = query.trim();
  const safePage = clampInt(page, 1, 1, 100);
  const safeLimit = clampInt(limit, 24, 1, 50);
  if (!q) return { tracks: [], total: 0, page: safePage, limit: 0, source: 'audiomack' };
  if (safePage > 1) return { tracks: [], total: 0, page: safePage, limit: safeLimit, source: 'audiomack' };

  const cacheKey = q.toLowerCase();
  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.at < SEARCH_CACHE_TTL) {
    const tracks = cached.tracks.slice(0, safeLimit);
    return { tracks, total: cached.tracks.length, page: 1, limit: safeLimit, source: 'audiomack' };
  }

  const results = await runAudiomackSearch(q, 'songs');
  const asksNoise = NOISE_TITLE_PATTERN.test(q);
  const seen = new Set<string>();
  const tracks: ClientTrack[] = [];
  for (const item of results) {
    if (String(item.type || 'song') !== 'song') continue;
    const track = audiomackSongToClient(item, tracks.length);
    if (!track.sourceId || seen.has(track.sourceId)) continue;
    if (!asksNoise && NOISE_TITLE_PATTERN.test(track.title)) continue;
    seen.add(track.sourceId);
    tracks.push(track);
  }
  if (searchCache.size > 150) searchCache.clear();
  searchCache.set(cacheKey, { at: Date.now(), tracks });
  const sliced = tracks.slice(0, safeLimit);
  return { tracks: sliced, total: tracks.length, page: 1, limit: safeLimit, source: 'audiomack' };
}

/** Trending songs from Audiomack. */
export async function audiomackTrending(limit = 24): Promise<ClientTrack[]> {
  const safeLimit = clampInt(limit, 12, 1, 50);
  const data = await audiomackSignedGet<{ results?: unknown[] }>('/music/trending');
  const results = Array.isArray(data.results) ? data.results.map(asRecord) : [];
  const seen = new Set<string>();
  const tracks: ClientTrack[] = [];
  for (const item of results) {
    if (item.type && String(item.type) !== 'song') continue;
    const track = audiomackSongToClient(item, tracks.length);
    if (!track.sourceId || seen.has(track.sourceId)) continue;
    if (NOISE_TITLE_PATTERN.test(track.title)) continue;
    seen.add(track.sourceId);
    tracks.push(track);
    if (tracks.length >= safeLimit) break;
  }
  return tracks;
}

export interface AudiomackStreamInfo {
  url: string;
}

/** Resolves a signed streaming URL for an Audiomack song id. */
export async function resolveAudiomackStream(trackId: string): Promise<AudiomackStreamInfo> {
  const id = String(trackId).replace(/^audiomack:/, '').replace(/[^0-9]/g, '');
  if (!id) throw new Error('A numeric Audiomack song id is required');
  const data = await audiomackSignedGet<{ signedUrl?: string }>(`/music/play/${id}`);
  if (!data.signedUrl) throw new Error('Audiomack did not return a signed stream URL');
  return { url: data.signedUrl };
}

/** Downloads complete Audiomack audio bytes for tagged file downloads. */
export async function fetchAudiomackAudio(
  trackId: string,
): Promise<{ buffer: Buffer; mime: string; ext: string; isMp3: boolean }> {
  const stream = await resolveAudiomackStream(trackId);
  const response = await fetch(stream.url, {
    headers: { 'User-Agent': USER_AGENT, Referer: `${AM_WEB}/`, Accept: '*/*' },
    signal: AbortSignal.timeout(120000),
  });
  if (!response.ok) throw new Error(`Audiomack stream responded with HTTP ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length < 512) throw new Error('Audiomack stream was empty');
  const mime = (response.headers.get('content-type') || '').split(';')[0]?.trim() || 'audio/mp4';
  return { buffer, ...inferAudioFormat(buffer, mime, stream.url) };
}

export interface CommunityPlaylist {
  id: string;
  source: 'soundcloud' | 'audiomack';
  title: string;
  creator: string;
  description: string;
  trackCount: number;
  duration: number;
  coverArt: string;
  genre: string;
  shareUrl: string;
}

/** Search Audiomack community playlists. */
export async function searchAudiomackPlaylists(query: string, limit = 12): Promise<CommunityPlaylist[]> {
  const q = query.trim();
  if (!q) return [];
  const safeLimit = clampInt(limit, 12, 1, 30);
  const results = await runAudiomackSearch(q, 'playlists');
  const playlists: CommunityPlaylist[] = [];
  for (const item of results) {
    if (item.type && String(item.type) !== 'playlist') continue;
    const id = pickString(item, ['id']);
    if (!id) continue;
    const artist = asRecord(item.artist);
    const image = pickString(item, ['image', 'image_base', 'image_base', 'coverUrl']);
    const slug = pickString(item, ['url_slug']);
    playlists.push({
      id: `audiomack:${id}`,
      source: 'audiomack',
      title: pickString(item, ['title', 'name']) || 'Untitled Playlist',
      creator: pickString(artist, ['name']) || pickString(item, ['uploader_name']) || 'Audiomack',
      description: pickString(item, ['description']).slice(0, 240),
      trackCount: pickNumber(item, ['track_count']),
      duration: pickNumber(item, ['tracks_total_seconds']),
      coverArt: image,
      genre: pickString(item, ['genre']),
      shareUrl: slug ? `${AM_WEB}/playlist/${slug}` : `${AM_WEB}/playlist/${id}`,
    });
    if (playlists.length >= safeLimit) break;
  }
  return playlists;
}

/** Search Audiomack community albums (returned as community collection shape). */
export async function searchAudiomackAlbums(query: string, limit = 12): Promise<CommunityPlaylist[]> {
  const q = query.trim();
  if (!q) return [];
  const safeLimit = clampInt(limit, 12, 1, 30);
  const results = await runAudiomackSearch(q, 'albums');
  const albums: CommunityPlaylist[] = [];
  for (const item of results) {
    if (item.type && String(item.type) !== 'album') continue;
    const id = pickString(item, ['id']);
    if (!id) continue;
    const artist = asRecord(item.artist);
    const image = pickString(item, ['image', 'image_base', 'coverUrl']);
    const slug = pickString(item, ['url_slug']);
    albums.push({
      id: `audiomack:${id}`,
      source: 'audiomack',
      title: pickString(item, ['title', 'name']) || 'Untitled Album',
      creator: pickString(artist, ['name']) || pickString(item, ['uploader_name']) || 'Audiomack',
      description: pickString(item, ['description']).slice(0, 240),
      trackCount: pickNumber(item, ['track_count']),
      duration: pickNumber(item, ['tracks_total_seconds']),
      coverArt: image,
      genre: pickString(item, ['genre']),
      shareUrl: slug ? `${AM_WEB}/album/${slug}` : `${AM_WEB}/album/${id}`,
    });
    if (albums.length >= safeLimit) break;
  }
  return albums;
}

/** Fetches and maps the tracks of an Audiomack playlist. */
export async function getAudiomackPlaylistTracks(playlistId: string): Promise<ClientTrack[]> {
  const id = String(playlistId).replace(/^audiomack:/, '').replace(/[^0-9]/g, '');
  if (!id) throw new Error('A numeric Audiomack playlist id is required');
  const data = await audiomackSignedGet<{ results?: { tracks?: unknown[] } }>(`/playlist/${id}`);
  const rawTracks = Array.isArray(data.results?.tracks) ? data.results.tracks.map(asRecord) : [];
  const seen = new Set<string>();
  const tracks: ClientTrack[] = [];
  rawTracks.forEach((item, index) => {
    const songId = pickString(item, ['id', 'song_id']);
    if (!songId || seen.has(songId)) return;
    seen.add(songId);
    const track = audiomackSongToClient(item, tracks.length + index);
    track.sourceId = songId;
    track.id = `audiomack:${songId}`;
    track.audioUrl = `/api/audiomack/stream?id=${encodeURIComponent(songId)}`;
    tracks.push(track);
  });
  return tracks;
}

/**
 * Best-effort Spotify recovery matcher across Audiomack + SoundCloud + YouTube
 * lives in the API server; this helper scores normalized names + durations.
 */
export function scoreTrackMatch(
  wanted: { title: string; artist: string; durationMs?: number },
  candidate: { title: string; artist: string; duration?: number },
): number {
  const wantedTitle = normalizeText(wanted.title);
  const wantedArtist = normalizeText(wanted.artist);
  const title = normalizeText(candidate.title);
  const artist = normalizeText(candidate.artist);
  let score = 0;
  if (title && wantedTitle) {
    if (title === wantedTitle) score += 6;
    else if (title.includes(wantedTitle) || wantedTitle.includes(title)) score += 3;
  }
  if (artist && wantedArtist) {
    if (artist === wantedArtist) score += 5;
    else if (artist.includes(wantedArtist) || wantedArtist.includes(artist)) score += 2;
    else if (wantedArtist.split(/[,&]/).some((part) => part.trim().length > 2 && artist.includes(part.trim()))) score += 1;
  }
  if (wanted.durationMs && candidate.duration) {
    const delta = Math.abs(wanted.durationMs / 1000 - candidate.duration);
    if (delta <= 2) score += 4;
    else if (delta <= 6) score += 2;
    else if (delta > 25) score -= 2;
  }
  return score;
}

/** Runs a bounded parallel map (exported for convenience by the server). */
export { mapLimit };
