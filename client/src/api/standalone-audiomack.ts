/**
 * On-device Audiomack resolver.
 *
 * Audiomack's public API signs anonymous requests with OAuth 1.0a
 * (HMAC-SHA1, public web consumer key). WebCrypto is used when available,
 * with a compact pure-JS HMAC-SHA1 fallback for older WKWebView contexts.
 */

import { parseTrackMetadata } from '../utils/metadata';
import {
  asRecord,
  bytesToBase64,
  clampInt,
  pickNumber,
  pickString,
  standaloneJson,
  type TrackPayload,
} from './standalone-core';

const AM_API = 'https://api.audiomack.com/v1';
const AM_CONSUMER_KEY = 'audiomack-web';
const AM_CONSUMER_SECRET = 'bd8a07e9f23fbe9d808646b730f89b8e';
const AM_WEB = 'https://audiomack.com';
const NOISE_TITLE_PATTERN = /\b(type\s*beat|free\s*beat|instrumental|slowed|reverb|sped\s*up)\b/i;

const WEB_USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 15_8 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.0 Mobile/15E148 Safari/604.1';

type Params = Record<string, string | number | undefined>;

function percentEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

// ---------- HMAC-SHA1 (WebCrypto + pure JS fallback) ----------

function rotl(value: number, bits: number): number {
  return ((value << bits) | (value >>> (32 - bits))) >>> 0;
}

function sha1(message: Uint8Array): Uint8Array {
  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  const length = message.length;
  const padded = new Uint8Array((((length + 8) >> 6) + 1) << 6);
  padded.set(message);
  padded[length] = 0x80;
  const view = new DataView(padded.buffer);
  const bitLength = length * 8;
  view.setUint32(padded.length - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(padded.length - 4, bitLength >>> 0) /* low 32 bits */;
  const words = new Uint32Array(80);
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let index = 0; index < 16; index += 1) {
      words[index] = view.getUint32(offset + index * 4);
    }
    for (let index = 16; index < 80; index += 1) {
      words[index] = rotl(words[index - 3] ^ words[index - 8] ^ words[index - 14] ^ words[index - 16], 1);
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    for (let index = 0; index < 80; index += 1) {
      let f: number;
      let k: number;
      if (index < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (index < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (index < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = (rotl(a, 5) + f + e + k + words[index]) >>> 0;
      e = d;
      d = c;
      c = rotl(b, 30);
      b = a;
      a = temp;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }
  const out = new Uint8Array(20);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0);
  outView.setUint32(4, h1);
  outView.setUint32(8, h2);
  outView.setUint32(12, h3);
  outView.setUint32(16, h4);
  return out;
}

function hmacSha1Fallback(key: Uint8Array, message: Uint8Array): Uint8Array {
  const blockSize = 64;
  const keyBlock = new Uint8Array(blockSize);
  keyBlock.set(key.length > blockSize ? sha1(key) : key);
  const inner = new Uint8Array(blockSize + message.length);
  for (let index = 0; index < blockSize; index += 1) inner[index] = keyBlock[index] ^ 0x36;
  inner.set(message, blockSize);
  const innerHash = sha1(inner);
  const outer = new Uint8Array(blockSize + innerHash.length);
  for (let index = 0; index < blockSize; index += 1) outer[index] = keyBlock[index] ^ 0x5c;
  outer.set(innerHash, blockSize);
  return sha1(outer);
}

async function hmacSha1Base64(key: string, message: string): Promise<string> {
  const encoder = new TextEncoder();
  const subtle = typeof crypto !== 'undefined' ? crypto.subtle : undefined;
  if (subtle) {
    try {
      const cryptoKey = await subtle.importKey(
        'raw',
        encoder.encode(key),
        { name: 'HMAC', hash: { name: 'SHA-1' } },
        false,
        ['sign'],
      );
      const signature = await subtle.sign('HMAC', cryptoKey, encoder.encode(message));
      return bytesToBase64(new Uint8Array(signature));
    } catch {
      // Fall through to the pure-JS implementation.
    }
  }
  return bytesToBase64(hmacSha1Fallback(encoder.encode(key), encoder.encode(message)));
}

function randomNonce(): string {
  try {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return Math.random().toString(16).slice(2) + Math.random().toString(16).slice(2);
  }
}

async function audiomackSignedGet<T>(pathname: string, params: Params = {}): Promise<T> {
  const baseUrl = `${AM_API}${pathname}`;
  const oauth: Record<string, string> = {
    oauth_consumer_key: AM_CONSUMER_KEY,
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(Math.floor(Date.now() / 1000)),
    oauth_nonce: randomNonce(),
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
  const signature = await hmacSha1Base64(`${percentEncode(AM_CONSUMER_SECRET)}&`, baseString);
  const query = `${normalized}&oauth_signature=${percentEncode(signature)}`;
  const data = await standaloneJson<T>(`${baseUrl}?${query}`, {
    headers: {
      'User-Agent': WEB_USER_AGENT,
      Accept: 'application/json',
      Origin: AM_WEB,
      Referer: `${AM_WEB}/`,
    },
    timeoutMs: 15000,
  });
  if (!data || typeof data !== 'object') throw new Error('Audiomack API returned an unreadable response');
  return data;
}

/** Converts an Audiomack song result into the client payload shape. */
export function audiomackSongToPayload(item: Record<string, unknown>, index = 0): TrackPayload {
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
  const uploaderSlug = pickString(uploader, ['url_slug']) || pickString(item, ['uploader_slug', 'uploaderSlug']);
  const slug = pickString(item, ['url_slug', 'urlSlug']);
  const href = pickString(item, ['href', 'playerPageHref']);
  const shareUrl = href.startsWith('http')
    ? href
    : href
      ? `${AM_WEB}${href}`
      : uploaderSlug && slug
        ? `${AM_WEB}/${uploaderSlug}/song/${slug}`
        : slug
          ? `${AM_WEB}/song/${slug}`
          : '';
  const image = pickString(item, ['image', 'image_base', 'coverUrl', 'cover_art', 'image_url']);
  const genre = pickString(item, ['genre']);
  const released = pickNumber(item, ['original_release_date', 'released', 'uploaded']);
  const year = released > 0 ? new Date(released * 1000).getFullYear() : undefined;
  return {
    id: `audiomack:${id}`,
    title: parsed.title,
    artist: parsed.artist,
    album: parsed.album,
    duration: pickNumber(item, ['duration']),
    coverArt: image,
    audioUrl: `/api/audiomack/stream?id=${encodeURIComponent(id)}`,
    source: 'audiomack',
    sourceId: id,
    genre: genre || undefined,
    year,
    uploader: parsed.artist,
    artworkUrl: image,
    shareUrl,
    addedAt: Date.now() + index,
  };
}

async function runAudiomackSearch(query: string, show: string): Promise<Record<string, unknown>[]> {
  const data = await audiomackSignedGet<{ results?: unknown[] }>('/search', { q: query, show });
  return Array.isArray(data.results) ? data.results.map(asRecord) : [];
}

const searchCache = new Map<string, { at: number; tracks: TrackPayload[] }>();
const SEARCH_CACHE_TTL = 90 * 1000;

export interface AudiomackSearchPayload {
  tracks: TrackPayload[];
  total: number;
  page: number;
  limit: number;
  source: 'audiomack';
}

export async function searchAudiomackStandaloneRaw(
  query: string,
  page = 1,
  limit = 24,
): Promise<AudiomackSearchPayload> {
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
  const tracks: TrackPayload[] = [];
  for (const item of results) {
    if (String(item.type || 'song') !== 'song') continue;
    const track = audiomackSongToPayload(item, tracks.length);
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

export async function audiomackTrendingStandaloneRaw(limit = 12): Promise<TrackPayload[]> {
  const safeLimit = clampInt(limit, 12, 1, 50);
  const data = await audiomackSignedGet<{ results?: unknown[] }>('/music/trending');
  const results = Array.isArray(data.results) ? data.results.map(asRecord) : [];
  const seen = new Set<string>();
  const tracks: TrackPayload[] = [];
  for (const item of results) {
    if (item.type && String(item.type) !== 'song') continue;
    const track = audiomackSongToPayload(item, tracks.length);
    if (!track.sourceId || seen.has(track.sourceId)) continue;
    if (NOISE_TITLE_PATTERN.test(track.title)) continue;
    seen.add(track.sourceId);
    tracks.push(track);
    if (tracks.length >= safeLimit) break;
  }
  return tracks;
}

// ===== Stream resolution =====

const streamCache = new Map<string, { url: string; at: number }>();
const STREAM_CACHE_TTL = 2 * 60 * 1000;

export async function resolveAudiomackStreamStandalone(trackId: string): Promise<string> {
  const id = String(trackId).replace(/^audiomack:/, '').replace(/[^0-9]/g, '');
  if (!id) throw new Error('A numeric Audiomack song id is required');
  const cached = streamCache.get(id);
  if (cached && Date.now() - cached.at < STREAM_CACHE_TTL) return cached.url;
  const data = await audiomackSignedGet<{ signedUrl?: string }>(`/music/play/${id}`);
  if (!data.signedUrl) throw new Error('Audiomack did not return a signed stream URL');
  streamCache.set(id, { url: data.signedUrl, at: Date.now() });
  if (streamCache.size > 100) streamCache.clear();
  return data.signedUrl;
}

// ===== Community playlists / albums =====

export interface AudiomackPlaylistPayload {
  id: string;
  source: 'audiomack';
  title: string;
  creator: string;
  description: string;
  trackCount: number;
  duration: number;
  coverArt: string;
  genre: string;
  shareUrl: string;
}

export async function searchAudiomackPlaylistsStandalone(
  query: string,
  limit = 12,
): Promise<AudiomackPlaylistPayload[]> {
  const q = query.trim();
  if (!q) return [];
  const safeLimit = clampInt(limit, 12, 1, 30);
  const results = await runAudiomackSearch(q, 'playlists');
  const playlists: AudiomackPlaylistPayload[] = [];
  for (const item of results) {
    if (item.type && String(item.type) !== 'playlist') continue;
    const id = pickString(item, ['id']);
    if (!id) continue;
    const artist = asRecord(item.artist);
    const image = pickString(item, ['image', 'image_base', 'coverUrl']);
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

export async function searchAudiomackAlbumsStandalone(
  query: string,
  limit = 12,
): Promise<AudiomackPlaylistPayload[]> {
  const q = query.trim();
  if (!q) return [];
  const safeLimit = clampInt(limit, 12, 1, 30);
  const results = await runAudiomackSearch(q, 'albums');
  const albums: AudiomackPlaylistPayload[] = [];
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

export async function getAudiomackPlaylistTracksStandalone(playlistId: string): Promise<TrackPayload[]> {
  const id = String(playlistId).replace(/^audiomack:/, '').replace(/[^0-9]/g, '');
  if (!id) throw new Error('A numeric Audiomack playlist id is required');
  const data = await audiomackSignedGet<{ results?: { tracks?: unknown[] } }>(`/playlist/${id}`);
  const rawTracks = Array.isArray(data.results?.tracks) ? data.results.tracks.map(asRecord) : [];
  const seen = new Set<string>();
  const tracks: TrackPayload[] = [];
  rawTracks.forEach((item, index) => {
    const songId = pickString(item, ['id', 'song_id']);
    if (!songId || seen.has(songId)) return;
    seen.add(songId);
    const track = audiomackSongToPayload(item, tracks.length + index);
    track.sourceId = songId;
    track.id = `audiomack:${songId}`;
    tracks.push(track);
  });
  return tracks;
}
