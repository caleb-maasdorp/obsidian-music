/**
 * SoundCloud Underground & Indie catalog.
 *
 * Uses the public SoundCloud web API:
 * - A client_id is read from SOUNDCLOUD_CLIENT_ID / the X-Soundcloud-Client-Id
 *   header when present, otherwise discovered dynamically from the public
 *   soundcloud.com web player scripts (with a static public fallback id).
 * - Progressive MP3 transcodings are proxied with Range support.
 * - HLS-only tracks are stitched (init segment + all media segments) into a
 *   cached fMP4 (.m4a) file which Chrome and Safari can play and seek.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  clampInt,
  hashString,
  mapLimit,
  readJson,
  resolveDataDir,
  USER_AGENT,
  type ClientTrack,
} from './common.ts';
import { parseTrackMetadata } from './metadata.ts';

const SC_ORIGIN = 'https://soundcloud.com';
const SC_API = 'https://api-v2.soundcloud.com';
const FALLBACK_CLIENT_ID = 'wWpjnJprPZHR7iMxKjkXiVEcOEGPrC6t';
const CLIENT_ID_TTL = 6 * 60 * 60 * 1000;
const STREAM_CACHE_TTL = 8 * 60 * 1000;
const CACHE_MAX_BYTES = 500 * 1024 * 1024;

export interface ScTranscoding {
  url?: string;
  preset?: string;
  duration?: number;
  snipped?: boolean;
  quality?: string;
  format?: { protocol?: string; mime_type?: string };
}

export interface ScUser {
  username?: string;
  full_name?: string;
  avatar_url?: string;
  permalink_url?: string;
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

let cachedClientId = '';
let cachedAt = 0;
let clientIdPromise: Promise<string> | null = null;

function scWebHeaders(): Record<string, string> {
  return {
    'User-Agent': USER_AGENT,
    Origin: SC_ORIGIN,
    Referer: `${SC_ORIGIN}/`,
    Accept: 'application/json',
  };
}

async function discoverClientId(): Promise<string> {
  const homeResponse = await fetch(`${SC_ORIGIN}/`, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
    signal: AbortSignal.timeout(9000),
  });
  if (!homeResponse.ok) return '';
  const html = await homeResponse.text();
  const assets = Array.from(
    new Set(
      Array.from(html.matchAll(/https:\/\/a-v2\.sndcdn\.com\/assets\/[^"'\s<>]+\.js/g)).map((match) => match[0]),
    ),
  ).reverse();
  for (const asset of assets.slice(0, 16)) {
    try {
      const response = await fetch(asset, {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(7000),
      });
      if (!response.ok) continue;
      const script = await response.text();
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

/** Returns the configured key, a cached dynamic key, or discovers a fresh public key. */
export async function getSoundCloudClientId(override = '', forceRefresh = false): Promise<string> {
  const manual = override.trim();
  if (manual) return manual;
  if (!forceRefresh && cachedClientId && Date.now() - cachedAt < CLIENT_ID_TTL) return cachedClientId;
  if (clientIdPromise) return clientIdPromise;
  clientIdPromise = (async () => {
    try {
      const discovered = await discoverClientId();
      if (discovered) {
        cachedClientId = discovered;
        cachedAt = Date.now();
        return discovered;
      }
    } catch (error) {
      console.warn('[soundcloud] Client id discovery failed:', error instanceof Error ? error.message : error);
    }
    if (!forceRefresh && cachedClientId) return cachedClientId;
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

/**
 * Calls api-v2.soundcloud.com. If a configured/override key is rejected, retries
 * once with a dynamically discovered public web client id.
 */
async function scGetJson<T>(
  pathname: string,
  params: Record<string, string | undefined>,
  override = '',
  absoluteUrl?: string,
): Promise<ScJsonResult<T>> {
  const run = async (clientId: string): Promise<Response> => {
    const url = new URL(absoluteUrl ?? `${SC_API}${pathname}`);
    if (!absoluteUrl) {
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== '') url.searchParams.set(key, value);
      }
    }
    url.searchParams.set('client_id', clientId);
    return fetch(url, { headers: scWebHeaders(), signal: AbortSignal.timeout(13000) });
  };

  let clientId = await getSoundCloudClientId(override);
  let response = await run(clientId);
  if ((response.status === 401 || response.status === 403) && override.trim()) {
    // Configured key was rejected - fall back to the public web client id.
    clientId = await getSoundCloudClientId('', true);
    response = await run(clientId);
  } else if (response.status === 401 || response.status === 403) {
    clientId = await getSoundCloudClientId('', true);
    response = await run(clientId);
  }
  if (!response.ok) {
    throw new Error(`SoundCloud API responded with HTTP ${response.status}`);
  }
  const data = (await readJson(response)) as T | null;
  if (data === null) throw new Error('SoundCloud API returned an unreadable response');
  return { data, clientId };
}

/** Calls a public api-v2 endpoint and returns its parsed JSON body. */
export async function soundCloudApiGet<T>(
  pathname: string,
  params: Record<string, string | undefined> = {},
  override = '',
): Promise<T> {
  const { data } = await scGetJson<T>(pathname, params, override);
  return data;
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

export function upgradeArtwork(url: string | null | undefined): string {
  if (!url) return '';
  return url.replace(/-large(\.[a-zA-Z0-9]+)?$/, '-t500x500$1');
}

export function soundCloudTrackToClient(track: ScTrack, addedAt = Date.now()): ClientTrack {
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
  const artist = parsed.artist;
  const title = parsed.title;
  const durationMs = track.full_duration ?? track.duration ?? 0;
  const coverArt = upgradeArtwork(track.artwork_url) || upgradeArtwork(track.user?.avatar_url);
  const artistAvatar = upgradeArtwork(track.user?.avatar_url);
  return {
    id: `soundcloud:${id}`,
    title,
    artist,
    album: parsed.album,
    duration: Math.round(Number(durationMs) / 1000),
    coverArt,
    audioUrl: `/api/soundcloud/stream?id=${id}`,
    source: 'soundcloud',
    sourceId: String(id),
    genre: tags[0] || genre || undefined,
    tags,
    uploader: artist,
    artistAvatar: artistAvatar || undefined,
    artworkUrl: coverArt,
    permalinkUrl: track.permalink_url,
    license: track.license,
    shareUrl: track.permalink_url,
    addedAt,
  };
}

export interface SoundCloudSearchResult {
  tracks: ClientTrack[];
  total: number;
  page: number;
  limit: number;
  source: 'soundcloud';
  fallback: boolean;
}

const NOISE_TITLE_PATTERN = /\b(type\s*beat|free\s*beat|instrumental|slowed|reverb|sped\s*up)\b/i;

/** True when a title looks like a generic beat/instrumental edit that was not explicitly requested. */
export function isNoiseTitle(title: string, query = ''): boolean {
  if (!NOISE_TITLE_PATTERN.test(title)) return false;
  return !NOISE_TITLE_PATTERN.test(query);
}

const searchCache = new Map<string, { value: SoundCloudSearchResult; at: number }>();
const SEARCH_CACHE_TTL = 2 * 60 * 1000;

export async function searchSoundCloud(
  query: string,
  page = 1,
  limit = 24,
  override = '',
): Promise<SoundCloudSearchResult> {
  const safePage = clampInt(page, 1, 1, 100);
  const safeLimit = clampInt(limit, 24, 1, 50);
  const offset = (safePage - 1) * safeLimit;
  const q = query.trim() || 'underground indie';
  const cacheKey = `${q.toLowerCase()}|${safePage}|${safeLimit}|${override}`;
  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.at < SEARCH_CACHE_TTL) return cached.value;
  const requestedLimit = NOISE_TITLE_PATTERN.test(q) ? safeLimit : Math.min(50, safeLimit + 10);
  const { data } = await scGetJson<ScSearchPayload>(
    '/search/tracks',
    {
      q,
      limit: String(requestedLimit),
      offset: String(offset),
      linked_partitioning: '1',
      access: 'playable,preview',
    },
    override,
  );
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
  // Stable sort: progressive-MP3 tracks first (instant playback, ID3 downloads).
  const ordered = [...unique].sort((a, b) => Number(hasProgressive(b)) - Number(hasProgressive(a)));
  const now = Date.now();
  const tracks = ordered
    .slice(0, safeLimit)
    .map((track, index) => soundCloudTrackToClient(track, now + index));
  const declaredTotal = Number(data.total_results);
  const inferredTotal = data.next_href ? offset + safeLimit + 1 : offset + tracks.length;
  const total = Number.isFinite(declaredTotal) && declaredTotal > 0 ? Math.max(declaredTotal, offset + tracks.length) : inferredTotal;
  const result: SoundCloudSearchResult = { tracks, total, page: safePage, limit: safeLimit, source: 'soundcloud', fallback: false };
  if (searchCache.size > 300) searchCache.clear();
  searchCache.set(cacheKey, { value: result, at: Date.now() });
  return result;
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

/** Mixed underground/indie picks (deterministic per day) for the Home screen. */
export async function soundCloudPicks(
  limit = 12,
  override = '',
): Promise<{ tracks: ClientTrack[]; total: number }> {
  const safeLimit = clampInt(limit, 12, 1, 40);
  const dayKey = new Date().toISOString().slice(0, 10);
  const queries = [...PICKS_QUERIES]
    .sort((a, b) => hashString(`${dayKey}:${a}`) - hashString(`${dayKey}:${b}`))
    .slice(0, 6);
  let lastError: unknown = null;
  const batches = await Promise.all(
    queries.map(async (query) => {
      try {
        const result = await searchSoundCloud(query, 1, 10, override);
        return result.tracks;
      } catch (error) {
        lastError = error;
        return [] as ClientTrack[];
      }
    }),
  );
  const seen = new Set<string>();
  const picked: ClientTrack[] = [];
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
    throw lastError instanceof Error ? lastError : new Error('SoundCloud returned no playable picks');
  }
  return { tracks: picked, total: picked.length };
}

// ===== Stream resolution =====

interface ScTranscodingPayload {
  url?: string;
}

interface ResolvedRemote {
  kind: 'progressive' | 'hls';
  url: string;
  mime: string;
  track: ScTrack;
}

const resolvedRemoteCache = new Map<string, { value: ResolvedRemote; at: number }>();

function pickTranscoding(transcodings: ScTranscoding[]): ScTranscoding | null {
  const isMpegUrl = (item: ScTranscoding): boolean => /mpegurl/i.test(item.format?.mime_type ?? '');
  const progressiveMp3 = transcodings.find(
    (item) => item.format?.protocol === 'progressive' && /mpeg|mp3/i.test(item.format?.mime_type ?? '') && !isMpegUrl(item),
  );
  const progressiveAny = transcodings.find((item) => item.format?.protocol === 'progressive');
  // Prefer actual AAC/MP4 HLS renditions. SoundCloud also lists an
  // \`audio/mpegurl\` HLS entry on many tracks whose media endpoint 404s, so
  // only use it as a last resort when no MP4 HLS transcoding exists.
  const hlsMp4 = transcodings.find(
    (item) => item.format?.protocol === 'hls' && /mp4|aac/i.test(item.format?.mime_type ?? '') && !isMpegUrl(item),
  );
  const hlsAny = transcodings.find((item) => item.format?.protocol === 'hls' && !isMpegUrl(item));
  const hlsMpegUrl = transcodings.find((item) => item.format?.protocol === 'hls' && isMpegUrl(item));
  return progressiveMp3 ?? progressiveAny ?? hlsMp4 ?? hlsAny ?? hlsMpegUrl ?? null;
}

async function resolveRemote(trackId: string, override = ''): Promise<ResolvedRemote> {
  const cached = resolvedRemoteCache.get(trackId);
  if (cached && Date.now() - cached.at < STREAM_CACHE_TTL) return cached.value;

  const { data: track } = await scGetJson<ScTrack>(`/tracks/${encodeURIComponent(trackId)}`, {}, override);
  if (!track || typeof track !== 'object' || track.streamable === false) {
    throw new Error('This SoundCloud track is not streamable');
  }
  const chosen = pickTranscoding(usableTranscodings(track));
  if (!chosen?.url) throw new Error('This SoundCloud track has no playable stream');

  const protocol = chosen.format?.protocol === 'progressive' ? 'progressive' : 'hls';
  const auth = track.track_authorization ?? '';
  const target = new URL(chosen.url);
  if (auth) target.searchParams.set('track_authorization', auth);
  const { data: media } = await scGetJson<ScTranscodingPayload>(target.pathname, {}, override, target.toString());
  if (!media?.url) throw new Error('SoundCloud did not return a stream URL');
  const value: ResolvedRemote = {
    kind: protocol,
    url: media.url,
    mime: chosen.format?.mime_type || (protocol === 'progressive' ? 'audio/mpeg' : 'audio/mp4'),
    track,
  };
  resolvedRemoteCache.set(trackId, { value, at: Date.now() });
  return value;
}

export function invalidateSoundCloudTrack(trackId: string): void {
  resolvedRemoteCache.delete(trackId);
}

// ===== HLS stitching =====

let cacheDirPromise: Promise<string> | null = null;
const pendingStitches = new Map<string, Promise<string>>();

async function scCacheDir(): Promise<string> {
  if (!cacheDirPromise) {
    cacheDirPromise = (async () => {
      const dir = path.join(resolveDataDir(), 'sc-cache');
      await fs.promises.mkdir(dir, { recursive: true });
      return dir;
    })();
  }
  return cacheDirPromise;
}

function scMediaHeaders(): Record<string, string> {
  return { 'User-Agent': USER_AGENT, Referer: `${SC_ORIGIN}/`, Origin: SC_ORIGIN };
}

async function fetchPlaylistText(url: string): Promise<string> {
  const response = await fetch(url, { headers: scMediaHeaders(), signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`SoundCloud playlist responded with HTTP ${response.status}`);
  return response.text();
}

function parseMediaPlaylist(text: string, baseUrl: string): { initUrl: string; segments: string[]; variantUrl: string } {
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

async function fetchSegmentBytes(url: string): Promise<Buffer> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetch(url, { headers: scMediaHeaders(), signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Could not download SoundCloud segment');
}

async function pruneScCache(keepFile: string): Promise<void> {
  try {
    const dir = await scCacheDir();
    const names = await fs.promises.readdir(dir);
    const entries = await Promise.all(
      names
        .filter((name) => name.endsWith('.m4a'))
        .map(async (name) => {
          const file = path.join(dir, name);
          const stat = await fs.promises.stat(file).catch(() => null);
          return stat ? { file, size: stat.size, mtime: stat.mtimeMs } : null;
        }),
    );
    const files = entries.filter((entry): entry is { file: string; size: number; mtime: number } => Boolean(entry));
    let total = files.reduce((sum, entry) => sum + entry.size, 0);
    if (total <= CACHE_MAX_BYTES) return;
    files.sort((a, b) => a.mtime - b.mtime);
    for (const entry of files) {
      if (total <= CACHE_MAX_BYTES * 0.8) break;
      if (entry.file === keepFile) continue;
      await fs.promises.unlink(entry.file).catch(() => undefined);
      total -= entry.size;
    }
  } catch {
    // Cache pruning is best-effort.
  }
}

async function stitchHlsIntoCache(trackId: string, m3u8Url: string): Promise<string> {
  const dir = await scCacheDir();
  const file = path.join(dir, `${trackId.replace(/[^a-zA-Z0-9_-]/g, '_')}.m4a`);
  const existing = await fs.promises.stat(file).catch(() => null);
  if (existing && existing.size > 1024) {
    const now = new Date();
    await fs.promises.utimes(file, now, now).catch(() => undefined);
    return file;
  }

  let playlistUrl = m3u8Url;
  let playlistText = await fetchPlaylistText(playlistUrl);
  let parsed = parseMediaPlaylist(playlistText, playlistUrl);
  if (parsed.segments.length === 0 && parsed.variantUrl) {
    playlistUrl = parsed.variantUrl;
    playlistText = await fetchPlaylistText(playlistUrl);
    parsed = parseMediaPlaylist(playlistText, playlistUrl);
  }
  if (parsed.segments.length === 0) throw new Error('SoundCloud HLS playlist contained no audio segments');

  const initBytes = parsed.initUrl ? await fetchSegmentBytes(parsed.initUrl) : Buffer.alloc(0);
  const segmentBytes = await mapLimit(parsed.segments, 6, (segment) => fetchSegmentBytes(segment));
  const stitched = Buffer.concat([initBytes, ...segmentBytes]);
  if (stitched.length < 1024) throw new Error('SoundCloud HLS stream was empty');

  const tempFile = `${file}.${process.pid}.${Date.now()}.part`;
  await fs.promises.writeFile(tempFile, stitched);
  await fs.promises.rename(tempFile, file);
  void pruneScCache(file);
  return file;
}

export interface SoundCloudStream {
  type: 'remote' | 'file';
  trackId: string;
  url?: string;
  filePath?: string;
  mime: string;
  ext: string;
  title: string;
  artist: string;
  duration?: number;
  coverArt?: string;
  album?: string;
  genre?: string;
  tags?: string[];
  shareUrl?: string;
}

/** Resolves a track id into a playable progressive URL or a stitched cache file. */
export async function resolveSoundCloudStream(trackId: string, override = ''): Promise<SoundCloudStream> {
  const id = String(trackId).replace(/^soundcloud:/, '').replace(/[^0-9]/g, '');
  if (!id) throw new Error('A numeric SoundCloud track id is required');
  const remote = await resolveRemote(id, override);
  const parsedMeta = parseTrackMetadata({
    title: remote.track.title?.trim() || 'SoundCloud Track',
    artist: remote.track.user?.username?.trim() || '',
    album: remote.track.genre?.trim() || 'Single',
  });
  const title = parsedMeta.title;
  const artist = parsedMeta.artist;
  const duration = Math.round(Number(remote.track.full_duration ?? remote.track.duration ?? 0) / 1000);
  const tags = (remote.track.tag_list ?? '')
    .split(/\s*,\s*/)
    .map((tag) => tag.trim())
    .filter(Boolean);
  const coverArt = upgradeArtwork(remote.track.artwork_url) || upgradeArtwork(remote.track.user?.avatar_url);
  const extra = {
    coverArt,
    album: parsedMeta.album,
    genre: tags[0] || remote.track.genre?.trim() || undefined,
    tags,
    shareUrl: remote.track.permalink_url,
  };

  if (remote.kind === 'progressive') {
    return { type: 'remote', trackId: id, url: remote.url, mime: remote.mime || 'audio/mpeg', ext: 'mp3', title, artist, duration, ...extra };
  }

  let pending = pendingStitches.get(id);
  if (!pending) {
    pending = stitchHlsIntoCache(id, remote.url).finally(() => {
      pendingStitches.delete(id);
    });
    pendingStitches.set(id, pending);
  }
  const filePath = await pending;
  return { type: 'file', trackId: id, filePath, mime: 'audio/mp4', ext: 'm4a', title, artist, duration, ...extra };
}

/**
 * Fast liveness probe for a SoundCloud track id: confirms the track still has
 * a resolvable media URL (progressive MP3/M4A or an HLS playlist) without
 * triggering the expensive HLS stitch. Used by the multi-source fallback
 * resolver to fall through to Audiomack / YouTube when a candidate's stream
 * is dead or preview-only.
 */
export async function probeSoundCloudStream(trackId: string, override = ''): Promise<boolean> {
  const id = String(trackId).replace(/^soundcloud:/, '').replace(/[^0-9]/g, '');
  if (!id) return false;
  try {
    const remote = await resolveRemote(id, override);
    if (remote.kind === 'progressive') {
      const response = await fetch(remote.url, {
        headers: { ...scMediaHeaders(), Accept: '*/*', Range: 'bytes=0-65535' },
        redirect: 'follow',
        signal: AbortSignal.timeout(15000),
      });
      return (response.ok || response.status === 206) && /audio\//i.test(response.headers.get('content-type') ?? 'audio');
    }
    const response = await fetch(remote.url, {
      headers: scMediaHeaders(),
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** Resolves a public soundcloud.com track URL into a playable stream. */
export async function resolveSoundCloudUrl(url: string, override = ''): Promise<SoundCloudStream> {
  const { data: track } = await scGetJson<ScTrack>('/resolve', { url }, override);
  if (!track || typeof track !== 'object' || typeof track.id !== 'number') {
    throw new Error('Could not resolve that SoundCloud URL to a track');
  }
  return resolveSoundCloudStream(String(track.id), override);
}

/** Downloads the complete audio for a SoundCloud track (used for ID3-tagged attachments). */
export async function fetchSoundCloudAudio(
  trackId: string,
  override = '',
): Promise<{ buffer: Buffer; mime: string; ext: string; title: string; artist: string; duration?: number }> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const stream = await resolveSoundCloudStream(trackId, override);
    if (stream.type === 'file' && stream.filePath) {
      const buffer = await fs.promises.readFile(stream.filePath);
      return { buffer, mime: stream.mime, ext: stream.ext, title: stream.title, artist: stream.artist, duration: stream.duration };
    }
    if (stream.url) {
      try {
        const response = await fetch(stream.url, {
          headers: { ...scMediaHeaders(), Accept: '*/*' },
          signal: AbortSignal.timeout(120000),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const buffer = Buffer.from(await response.arrayBuffer());
        if (buffer.length < 512) throw new Error('SoundCloud stream was empty');
        return { buffer, mime: stream.mime, ext: stream.ext, title: stream.title, artist: stream.artist, duration: stream.duration };
      } catch (error) {
        // Signed progressive URL may have expired - refresh once.
        invalidateSoundCloudTrack(String(trackId));
        if (attempt === 1) throw error;
      }
    }
  }
  throw new Error('Could not download the SoundCloud stream');
}
