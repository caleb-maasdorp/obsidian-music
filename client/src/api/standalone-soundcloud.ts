/**
 * On-device SoundCloud resolver.
 *
 * Uses the public SoundCloud web API (`api-v2.soundcloud.com`) with a client_id
 * read from Settings, discovered dynamically from the public web player
 * scripts, or the static public fallback id. All requests go through the
 * CORS-free standalone transport (CapacitorHttp on iOS, Electron net bridge,
 * or fetch on the web).
 *
 * Streams resolve to signed progressive MP3 URLs when available; HLS-only
 * tracks resolve to their signed `.m3u8` URL (natively playable on iOS) and
 * can be stitched into an fMP4 buffer for on-device downloads.
 */

import { parseTrackMetadata } from '../utils/metadata';
import { loadApiSettings } from '../utils/apiSettings';
import {
  clampInt,
  hashString,
  pickNumber,
  pickString,
  standaloneRequest,
  standaloneText,
  standaloneBuffer,
  type TrackPayload,
} from './standalone-core';

const SC_ORIGIN = 'https://soundcloud.com';
const SC_API = 'https://api-v2.soundcloud.com';
const FALLBACK_CLIENT_ID = 'wWpjnJprPZHR7iMxKjkXiVEcOEGPrC6t';
const CLIENT_ID_TTL = 6 * 60 * 60 * 1000;
const STREAM_CACHE_TTL = 8 * 60 * 1000;
const NOISE_TITLE_PATTERN = /\b(type\s*beat|free\s*beat|instrumental|slowed|reverb|sped\s*up)\b/i;

interface ScTranscoding {
  url?: string;
  preset?: string;
  duration?: number;
  snipped?: boolean;
  quality?: string;
  format?: { protocol?: string; mime_type?: string };
}

interface ScUser {
  id?: number;
  username?: string;
  full_name?: string;
  avatar_url?: string;
  permalink_url?: string;
  followers_count?: number;
  track_count?: number;
}

export interface ScTrack {
  id?: number;
  kind?: string;
  title?: string;
  permalink_url?: string;
  artwork_url?: string | null;
  duration?: number;
  full_duration?: number;
  genre?: string;
  tag_list?: string;
  license?: string;
  streamable?: boolean;
  track_authorization?: string;
  user?: ScUser;
  media?: { transcodings?: ScTranscoding[] };
  created_at?: string;
  playback_count?: number;
  description?: string;
}

interface ScSearchPayload {
  collection?: ScTrack[];
  total_results?: number;
  next_href?: string;
}

interface ScPlaylist {
  id?: number;
  title?: string;
  user?: ScUser;
  description?: string;
  track_count?: number;
  duration?: number;
  artwork_url?: string | null;
  genre?: string;
  permalink_url?: string;
}

let cachedClientId = '';
let cachedAt = 0;
let clientIdPromise: Promise<string> | null = null;

function scWebHeaders(): Record<string, string> {
  return {
    'User-Agent':
      'Mozilla/5.0 (iPhone; CPU iPhone OS 15_8 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.0 Mobile/15E148 Safari/604.1',
    Origin: SC_ORIGIN,
    Referer: `${SC_ORIGIN}/`,
    Accept: 'application/json',
  };
}

function scMediaHeaders(): Record<string, string> {
  return {
    'User-Agent': scWebHeaders()['User-Agent'],
    Referer: `${SC_ORIGIN}/`,
    Origin: SC_ORIGIN,
    Accept: '*/*',
  };
}

function configuredClientId(): string {
  try {
    return (loadApiSettings().soundcloudClientId || '').trim();
  } catch {
    return '';
  }
}

async function discoverClientId(): Promise<string> {
  const home = await standaloneText(`${SC_ORIGIN}/`, {
    headers: { 'User-Agent': scWebHeaders()['User-Agent'], Accept: 'text/html,application/xhtml+xml' },
    timeoutMs: 9000,
  });
  const assets = Array.from(
    new Set(Array.from(home.matchAll(/https:\/\/a-v2\.sndcdn\.com\/assets\/[^"'\s<>]+\.js/g)).map((match) => match[0])),
  ).reverse();
  for (const asset of assets.slice(0, 16)) {
    try {
      const script = await standaloneText(asset, {
        headers: { 'User-Agent': scWebHeaders()['User-Agent'] },
        timeoutMs: 7000,
      });
      const match =
        script.match(/client_id\s*[:=]\s*"([a-zA-Z0-9]{32})"/) ??
        script.match(/"client_id"\s*:\s*"([a-zA-Z0-9]{32})"/);
      if (match?.[1]) return match[1];
    } catch {
      // Try the next web player script.
    }
  }
  return '';
}

async function getClientId(forceRefresh = false): Promise<string> {
  const manual = configuredClientId();
  if (manual) return manual;
  if (!forceRefresh && cachedClientId && Date.now() - cachedAt < CLIENT_ID_TTL) return cachedClientId;
  if (!forceRefresh && !cachedClientId && Date.now() - cachedAt < 60 * 1000) return FALLBACK_CLIENT_ID;
  if (clientIdPromise) return clientIdPromise;
  clientIdPromise = (async () => {
    try {
      const discovered = await discoverClientId();
      if (discovered) {
        cachedClientId = discovered;
        cachedAt = Date.now();
        return discovered;
      }
    } catch {
      // Fall through to the static public fallback.
    }
    cachedClientId = FALLBACK_CLIENT_ID;
    cachedAt = Date.now();
    return cachedClientId;
  })().finally(() => {
    clientIdPromise = null;
  });
  return clientIdPromise;
}

interface ScJsonResult<T> {
  data: T;
  clientId: string;
}

async function scGetJson<T>(
  pathname: string,
  params: Record<string, string | undefined> = {},
  absoluteUrl?: string,
  forceRefresh = false,
): Promise<ScJsonResult<T>> {
  const run = async (clientId: string) => {
    const url = new URL(absoluteUrl ?? `${SC_API}${pathname}`);
    if (!absoluteUrl) {
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== '') url.searchParams.set(key, value);
      }
    }
    url.searchParams.set('client_id', clientId);
    return standaloneRequest(url.toString(), { headers: scWebHeaders(), timeoutMs: 13000 });
  };

  let clientId = await getClientId(forceRefresh);
  let result = await run(clientId);
  if ((result.status === 401 || result.status === 403) && !configuredClientId()) {
    clientId = await getClientId(true);
    result = await run(clientId);
  }
  if (!result.ok) {
    const error = new Error(`SoundCloud API responded with HTTP ${result.status}`) as Error & { status?: number };
    error.status = result.status;
    throw error;
  }
  let data: T;
  try {
    data = JSON.parse(result.text) as T;
  } catch {
    throw new Error('SoundCloud API returned an unreadable response');
  }
  if (data == null) throw new Error('SoundCloud API returned an unreadable response');
  return { data, clientId };
}

export function upgradeArtwork(url: string | null | undefined): string {
  if (!url) return '';
  return url.replace(/-large(\.[a-zA-Z0-9]+)?$/, '-t500x500$1');
}

function usableTranscodings(track: ScTrack): ScTranscoding[] {
  const list = track.media?.transcodings;
  if (!Array.isArray(list)) return [];
  return list.filter((item) => {
    const protocol = item.format?.protocol;
    return Boolean(item.url) && !item.snipped && (protocol === 'progressive' || protocol === 'hls');
  });
}

function hasProgressive(track: ScTrack): boolean {
  return usableTranscodings(track).some(
    (item) => item.format?.protocol === 'progressive' && /mpeg|mp3/i.test(item.format?.mime_type ?? ''),
  );
}

function isPlayableTrack(track: ScTrack): boolean {
  if (!track || typeof track.id !== 'number') return false;
  if (track.kind && track.kind !== 'track') return false;
  if (track.streamable === false) return false;
  return usableTranscodings(track).length > 0;
}

function isNoiseTitle(title: string, query = ''): boolean {
  if (!NOISE_TITLE_PATTERN.test(title)) return false;
  return !NOISE_TITLE_PATTERN.test(query);
}

/** Converts a raw SoundCloud track into the payload shape expected by the client adapter. */
export function soundCloudTrackToPayload(track: ScTrack, addedAt = Date.now()): TrackPayload {
  const id = Number(track.id);
  const tags = (track.tag_list ?? '')
    .split(/\s*,\s*/)
    .map((tag) => tag.trim())
    .filter(Boolean);
  const genre = (track.genre ?? '').trim();
  const parsed = parseTrackMetadata({
    title: track.title?.trim() || 'Untitled',
    artist: track.user?.username?.trim() || track.user?.full_name?.trim() || '',
    album: genre || 'Single',
  });
  const durationMs = track.full_duration ?? track.duration ?? 0;
  const coverArt = upgradeArtwork(track.artwork_url) || upgradeArtwork(track.user?.avatar_url);
  const artistAvatar = upgradeArtwork(track.user?.avatar_url);
  const createdAt = track.created_at ? new Date(track.created_at) : null;
  const year = createdAt && Number.isFinite(createdAt.getTime()) ? createdAt.getFullYear() : undefined;
  return {
    id: `soundcloud:${id}`,
    sourceId: String(id),
    title: parsed.title,
    artist: parsed.artist,
    album: parsed.album,
    duration: Math.round(Number(durationMs) / 1000),
    coverArt,
    audioUrl: `/api/soundcloud/stream?id=${id}`,
    source: 'soundcloud',
    genre: tags[0] || genre || undefined,
    year,
    license: track.license,
    shareUrl: track.permalink_url,
    artistAvatar: artistAvatar || undefined,
    artworkUrl: coverArt,
    uploader: parsed.artist,
    tags,
    addedAt,
  };
}

export interface SoundCloudSearchPayload {
  tracks: TrackPayload[];
  total: number;
  page: number;
  limit: number;
  source: 'soundcloud';
  fallback: boolean;
}

const searchCache = new Map<string, { value: SoundCloudSearchPayload; at: number }>();
const SEARCH_CACHE_TTL = 2 * 60 * 1000;

export async function searchSoundCloudStandaloneRaw(
  query: string,
  page = 1,
  limit = 24,
): Promise<SoundCloudSearchPayload> {
  const safePage = clampInt(page, 1, 1, 100);
  const safeLimit = clampInt(limit, 24, 1, 50);
  const offset = (safePage - 1) * safeLimit;
  const q = query.trim() || 'underground indie';
  const cacheKey = `${q.toLowerCase()}|${safePage}|${safeLimit}`;
  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.at < SEARCH_CACHE_TTL) return cached.value;
  const requestedLimit = NOISE_TITLE_PATTERN.test(q) ? safeLimit : Math.min(50, safeLimit + 10);
  const { data } = await scGetJson<ScSearchPayload>('/search/tracks', {
    q,
    limit: String(requestedLimit),
    offset: String(offset),
    linked_partitioning: '1',
    access: 'playable,preview',
  });
  const collection = Array.isArray(data.collection)
    ? data.collection.filter((track) => isPlayableTrack(track) && !isNoiseTitle(track.title?.trim() || '', q))
    : [];
  const seen = new Set<number>();
  const unique = collection.filter((track) => {
    const id = Number(track.id);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  const ordered = [...unique].sort((a, b) => Number(hasProgressive(b)) - Number(hasProgressive(a)));
  const now = Date.now();
  const tracks = ordered.slice(0, safeLimit).map((track, index) => soundCloudTrackToPayload(track, now + index));
  const declaredTotal = Number(data.total_results);
  const inferredTotal = data.next_href ? offset + safeLimit + 1 : offset + tracks.length;
  const total =
    Number.isFinite(declaredTotal) && declaredTotal > 0 ? Math.max(declaredTotal, offset + tracks.length) : inferredTotal;
  const value: SoundCloudSearchPayload = {
    tracks,
    total,
    page: safePage,
    limit: safeLimit,
    source: 'soundcloud',
    fallback: false,
  };
  if (searchCache.size > 300) searchCache.clear();
  searchCache.set(cacheKey, { value, at: Date.now() });
  return value;
}

const PICKS_QUERIES = [
  'underground hip hop',
  'underground indie',
  'indie rock',
  'lo-fi beats',
  'underground rap',
  'indie pop',
  'dark wave',
  'phonk',
  'underground electronic',
  'alternative r&b',
];

const picksCache = new Map<string, { tracks: TrackPayload[]; at: number }>();

export async function soundCloudTrendingStandaloneRaw(
  limit = 12,
): Promise<{ tracks: TrackPayload[]; total: number }> {
  const safeLimit = clampInt(limit, 12, 1, 40);
  const dayKey = new Date().toISOString().slice(0, 10);
  const cacheKey = `${dayKey}|${safeLimit}`;
  const cached = picksCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) {
    return { tracks: cached.tracks, total: cached.tracks.length };
  }
  const queries = [...PICKS_QUERIES]
    .sort((a, b) => hashString(`${dayKey}:${a}`) - hashString(`${dayKey}:${b}`))
    .slice(0, 4);
  const batches = await Promise.all(
    queries.map(async (query) => {
      try {
        const result = await searchSoundCloudStandaloneRaw(query, 1, 8);
        return result.tracks;
      } catch {
        return [] as TrackPayload[];
      }
    }),
  );
  const seen = new Set<string>();
  const picked: TrackPayload[] = [];
  const maxLength = Math.max(0, ...batches.map((batch) => batch.length));
  for (let index = 0; index < maxLength && picked.length < safeLimit; index += 1) {
    for (const batch of batches) {
      const track = batch[index];
      if (!track || seen.has(track.id)) continue;
      seen.add(track.id);
      picked.push(track);
      if (picked.length >= safeLimit) break;
    }
  }
  if (picked.length === 0) {
    throw new Error('SoundCloud returned no playable picks');
  }
  if (picksCache.size > 20) picksCache.clear();
  picksCache.set(cacheKey, { tracks: picked, at: Date.now() });
  return { tracks: picked, total: picked.length };
}

// ===== Stream resolution =====

export interface SoundCloudStreamInfo {
  url: string;
  kind: 'progressive' | 'hls';
  mime: string;
  track: ScTrack;
}

const streamCache = new Map<string, { value: SoundCloudStreamInfo; at: number }>();

function pickTranscoding(transcodings: ScTranscoding[]): ScTranscoding | null {
  const isMpegUrl = (item: ScTranscoding): boolean => /mpegurl/i.test(item.format?.mime_type ?? '');
  const progressiveMp3 = transcodings.find(
    (item) =>
      item.format?.protocol === 'progressive' && /mpeg|mp3/i.test(item.format?.mime_type ?? '') && !isMpegUrl(item),
  );
  const progressiveAny = transcodings.find((item) => item.format?.protocol === 'progressive');
  const hlsMp4 = transcodings.find(
    (item) => item.format?.protocol === 'hls' && /mp4|aac/i.test(item.format?.mime_type ?? '') && !isMpegUrl(item),
  );
  const hlsAny = transcodings.find((item) => item.format?.protocol === 'hls' && !isMpegUrl(item));
  const hlsMpegUrl = transcodings.find((item) => item.format?.protocol === 'hls' && isMpegUrl(item));
  return progressiveMp3 ?? progressiveAny ?? hlsMp4 ?? hlsAny ?? hlsMpegUrl ?? null;
}

function normalizeMediaUrl(url: string): string {
  if (url.startsWith('//')) return `https:${url}`;
  return url;
}

export async function resolveSoundCloudRemote(trackId: string): Promise<SoundCloudStreamInfo> {
  const id = String(trackId).replace(/^soundcloud:/, '').replace(/[^0-9]/g, '');
  if (!id) throw new Error('A numeric SoundCloud track id is required');
  const cached = streamCache.get(id);
  if (cached && Date.now() - cached.at < STREAM_CACHE_TTL) return cached.value;

  const { data: track } = await scGetJson<ScTrack>(`/tracks/${encodeURIComponent(id)}`);
  if (!track || typeof track !== 'object' || track.streamable === false) {
    throw new Error('This SoundCloud track is not streamable');
  }
  const chosen = pickTranscoding(usableTranscodings(track));
  if (!chosen?.url) throw new Error('This SoundCloud track has no playable stream');

  const kind: 'progressive' | 'hls' = chosen.format?.protocol === 'progressive' ? 'progressive' : 'hls';
  const auth = track.track_authorization ?? '';
  const target = new URL(normalizeMediaUrl(chosen.url));
  if (auth) target.searchParams.set('track_authorization', auth);
  const { data: media } = await scGetJson<{ url?: string }>('', {}, target.toString());
  if (!media?.url) throw new Error('SoundCloud did not return a stream URL');
  const value: SoundCloudStreamInfo = {
    url: normalizeMediaUrl(media.url),
    kind,
    mime: chosen.format?.mime_type || (kind === 'progressive' ? 'audio/mpeg' : 'audio/mp4'),
    track,
  };
  streamCache.set(id, { value, at: Date.now() });
  if (streamCache.size > 200) streamCache.clear();
  return value;
}

/** Resolves a SoundCloud track URL into a stream. */
export async function resolveSoundCloudUrlStandalone(url: string): Promise<SoundCloudStreamInfo> {
  const { data } = await scGetJson<ScTrack>('/resolve', { url });
  if (!data || typeof data.id !== 'number') throw new Error('Could not resolve that SoundCloud URL to a track');
  return resolveSoundCloudRemote(String(data.id));
}

// ===== HLS stitching for downloads =====

function parseMediaPlaylist(
  text: string,
  baseUrl: string,
): { initUrl: string; segments: string[]; variantUrl: string } {
  let initUrl = '';
  let variantUrl = '';
  let expectingVariant = false;
  const segments: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#EXT-X-MAP:')) {
      const match = /URI="([^"]+)"/.exec(line) ?? /URI=([^,]+)/.exec(line);
      if (match?.[1]) initUrl = new URL(match[1], baseUrl).toString();
      continue;
    }
    if (line.startsWith('#EXT-X-STREAM-INF')) {
      expectingVariant = true;
      continue;
    }
    if (line.startsWith('#')) continue;
    const resolved = new URL(line, baseUrl).toString();
    if (expectingVariant && !variantUrl) {
      variantUrl = resolved;
      expectingVariant = false;
      continue;
    }
    expectingVariant = false;
    segments.push(resolved);
  }
  return { initUrl, segments, variantUrl };
}

function concatBuffers(parts: ArrayBuffer[]): ArrayBuffer {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(new Uint8Array(part), offset);
    offset += part.byteLength;
  }
  return out.buffer;
}

async function mapLimit<T, R>(items: T[], limit: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

async function stitchHls(m3u8Url: string): Promise<ArrayBuffer> {
  let playlistUrl = m3u8Url;
  let text = await standaloneText(playlistUrl, { headers: scMediaHeaders(), timeoutMs: 15000 });
  let parsed = parseMediaPlaylist(text, playlistUrl);
  if (parsed.segments.length === 0 && parsed.variantUrl) {
    playlistUrl = parsed.variantUrl;
    text = await standaloneText(playlistUrl, { headers: scMediaHeaders(), timeoutMs: 15000 });
    parsed = parseMediaPlaylist(text, playlistUrl);
  }
  if (parsed.segments.length === 0) throw new Error('SoundCloud HLS playlist contained no audio segments');
  const init = parsed.initUrl
    ? await standaloneBuffer(parsed.initUrl, { headers: scMediaHeaders(), timeoutMs: 20000 })
    : new ArrayBuffer(0);
  const segments = await mapLimit(parsed.segments, 4, async (segment) => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await standaloneBuffer(segment, { headers: scMediaHeaders(), timeoutMs: 20000 });
      } catch {
        if (attempt === 1) throw new Error('Could not download SoundCloud audio segment');
      }
    }
    throw new Error('Could not download SoundCloud audio segment');
  });
  return concatBuffers([init, ...segments]);
}

/** Downloads complete audio bytes for a SoundCloud track on-device. */
export async function fetchSoundCloudAudioStandalone(
  trackId: string,
): Promise<{ buffer: ArrayBuffer; mime: string; ext: string }> {
  const remote = await resolveSoundCloudRemote(trackId);
  if (remote.kind === 'progressive') {
    const buffer = await standaloneBuffer(remote.url, {
      headers: { ...scMediaHeaders(), Range: 'bytes=0-' },
      timeoutMs: 120000,
    });
    if (buffer.byteLength < 512) throw new Error('SoundCloud stream was empty');
    const ext = /mp4|m4a|aac/i.test(remote.mime) ? 'm4a' : 'mp3';
    return { buffer, mime: remote.mime || (ext === 'mp3' ? 'audio/mpeg' : 'audio/mp4'), ext };
  }
  const buffer = await stitchHls(remote.url);
  if (buffer.byteLength < 1024) throw new Error('SoundCloud HLS stream was empty');
  return { buffer, mime: 'audio/mp4', ext: 'm4a' };
}

// ===== Playlists + profile sync =====

export interface CommunityPlaylistPayload {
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

export async function searchSoundCloudPlaylistsStandalone(
  query: string,
  limit = 12,
): Promise<CommunityPlaylistPayload[]> {
  const safeLimit = clampInt(limit, 12, 1, 30);
  const { data } = await scGetJson<{ collection?: ScPlaylist[] }>('/search/playlists', {
    q: query,
    limit: String(safeLimit),
    linked_partitioning: '1',
  });
  const collection = Array.isArray(data.collection) ? data.collection : [];
  const playlists: CommunityPlaylistPayload[] = [];
  for (const raw of collection) {
    const id = pickString(raw as unknown as Record<string, unknown>, ['id']);
    if (!id) continue;
    playlists.push({
      id: `soundcloud:${id}`,
      source: 'soundcloud',
      title: (raw.title || 'Untitled Playlist').trim(),
      creator: (raw.user?.username || 'SoundCloud').trim(),
      description: (raw.description || '').replace(/\s+/g, ' ').trim().slice(0, 240),
      trackCount: Number(raw.track_count) || 0,
      duration: Math.round((Number(raw.duration) || 0) / 1000),
      coverArt: upgradeArtwork(raw.artwork_url),
      genre: (raw.genre || '').trim(),
      shareUrl: raw.permalink_url || '',
    });
    if (playlists.length >= safeLimit) break;
  }
  return playlists;
}

export async function getSoundCloudPlaylistTracksStandalone(playlistId: string): Promise<TrackPayload[]> {
  const id = playlistId.replace(/^soundcloud:/, '').replace(/[^0-9]/g, '');
  if (!id) throw new Error('A numeric SoundCloud playlist id is required');
  const { data } = await scGetJson<{ tracks?: ScTrack[] }>(`/playlists/${id}`);
  const rawTracks = Array.isArray(data.tracks) ? data.tracks : [];
  const now = Date.now();
  const tracks: TrackPayload[] = [];
  const seen = new Set<string>();
  rawTracks.forEach((raw, index) => {
    if (!isPlayableTrack(raw)) return;
    const mapped = soundCloudTrackToPayload(raw, now + index);
    if (seen.has(mapped.id)) return;
    seen.add(mapped.id);
    tracks.push(mapped);
  });
  return tracks;
}

export interface SoundCloudProfileSync {
  profile: { username: string; name: string; avatarUrl: string; followers: number; trackCount: number };
  tracks: TrackPayload[];
  seeds: string[];
}

export async function syncSoundCloudProfileStandalone(username: string, limit = 20): Promise<SoundCloudProfileSync> {
  const raw = username.trim();
  const slug = raw
    .replace(/^https?:\/\/(?:www\.|m\.)?soundcloud\.com\//i, '')
    .split(/[?#/]/)[0]
    .replace(/[^a-zA-Z0-9_-]/g, '');
  if (!slug) throw new Error('Enter a SoundCloud profile URL or username.');
  const { data: user } = await scGetJson<ScUser>('/resolve', { url: `${SC_ORIGIN}/${slug}` });
  if (!user || typeof user.id !== 'number') throw new Error('Could not find that SoundCloud profile');
  const safeLimit = clampInt(limit, 20, 1, 50);
  const { data: tracksData } = await scGetJson<{ collection?: ScTrack[] }>(`/users/${user.id}/tracks`, {
    limit: String(safeLimit),
    linked_partitioning: '1',
    access: 'playable,preview',
  });
  const now = Date.now();
  const tracks = (Array.isArray(tracksData.collection) ? tracksData.collection : [])
    .filter((track) => isPlayableTrack(track))
    .slice(0, safeLimit)
    .map((track, index) => soundCloudTrackToPayload(track, now + index));
  const name = user.username || slug;
  return {
    profile: {
      username: name,
      name: user.full_name || name,
      avatarUrl: upgradeArtwork(user.avatar_url),
      followers: pickNumber(user as unknown as Record<string, unknown>, ['followers_count']),
      trackCount: pickNumber(user as unknown as Record<string, unknown>, ['track_count']) || tracks.length,
    },
    tracks,
    seeds: [name],
  };
}
