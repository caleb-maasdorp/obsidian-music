/**
 * Official metadata cleanup + Apple iTunes enrichment.
 *
 * Upload catalogs (YouTube, SoundCloud, Audiomack) leak platform names as
 * albums, channel handles as artists and promo noise such as "(Official
 * Video)" into titles. This module canonicalizes those fields locally first,
 * then upgrades them with Apple's free iTunes Search API (official studio
 * title, artist, album, year and 1000x1000 cover art) with an in-memory cache
 * and a small circuit breaker so flaky upstreams never stall responses.
 */

import { mapLimit, normalizeText, type ClientTrack } from './common.ts';
import { findBestItunesTrack, type ItunesTrack } from './itunes.ts';

export interface CanonicalTrackFields {
  title: string;
  artist: string;
  album: string;
}

export interface EnrichedTrackMetadata {
  officialTitle: string;
  officialArtist: string;
  officialAlbum: string;
  releaseDate?: string;
  year?: number;
  genre?: string;
  durationMillis?: number;
  trackNumber?: number;
  artworkUrl100?: string;
  artworkFull?: string;
  previewUrl?: string;
  shareUrl?: string;
  source: 'itunes';
}

const FALLBACK_ALBUM = 'Single';

const JUNK_ALBUM_NAMES = new Set([
  '',
  'youtube',
  'youtube music',
  'soundcloud',
  'soundcloud underground',
  'soundcloud singles',
  'audiomack',
  'unknown album',
  'unknown',
  'untitled',
  'vevo',
]);

const JUNK_ARTIST_NAMES = new Set([
  '',
  'unknown artist',
  'unknown',
  'youtube',
  'youtube music',
  'soundcloud',
  'soundcloud underground',
  'audiomack',
  'vevo',
  'topic',
]);

/** Phrases that are never part of a real song title. */
const NOISE_PHRASE = String.raw`(?:official\s*(?:music\s*)?video|official\s*audio|official\s*lyric\s*video|official\s*visuali[sz]er|lyric\s+video|lyrics?|visuali[sz]er|music\s+video|audio(?:\s+only)?|full\s+video|hd|hq|4k|8k|1080p|720p|explicit|clean(?:\s+version)?|topic|vevo|m\/v)`;
const BRACKET_GROUP = /[\[\(\{【]\s*([^\]\)\}】]*?)\s*[\]\)\}】]/g;
const BRACKET_NOISE = new RegExp(`^(?:${NOISE_PHRASE}|\\s|[\\-_|·•/])+$`, 'i');
const TRAILING_NOISE = new RegExp(`\\s*[-–—|]\\s*${NOISE_PHRASE}\\s*$`, 'i');
const STANDALONE_QUALITY = /\b(?:1080p|720p|4k|8k|hd|hq)\b/gi;

const TITLE_DESCRIPTOR =
  /^(?:live|remix|edit|version|mix|acoustic|instrumental|slowed|sped\s*up|extended|radio|bonus|reprise|interlude|intro|outro|demo|remaster(?:ed)?|mono|stereo|explicit|clean)\b/i;

/** True when an album value is a platform/source placeholder rather than a real album. */
export function isJunkAlbum(album: string | undefined | null): boolean {
  if (!album) return true;
  return JUNK_ALBUM_NAMES.has(normalizeText(album));
}

/** True when an artist value is a platform name, uploader handle or auto-generated channel. */
export function isChannelArtist(artist: string | undefined | null): boolean {
  const value = (artist ?? '').trim();
  if (!value) return true;
  const lower = normalizeText(value);
  if (JUNK_ARTIST_NAMES.has(lower)) return true;
  if (/\bvevo\b/i.test(value)) return true;
  if (/\s[-–—]\s*topic\s*$/i.test(value) || /^topic\s*[-–—]/i.test(value)) return true;
  if (/\bofficial(?:\s+(?:music|channel|video))?\s*$/i.test(value)) return true;
  if (/^(?:youtube|soundcloud|audiomack)\b/i.test(value)) return true;
  return false;
}

/** Strips "(Official Video)", "[Lyrics]", "HD/4K" and similar promo noise from a title. */
export function cleanTitleText(title: string): string {
  let value = (title ?? '').trim();
  if (!value) return '';
  const original = value;

  let previous = '';
  while (value !== previous) {
    previous = value;
    value = value.replace(BRACKET_GROUP, (whole, inner: string) => (BRACKET_NOISE.test(inner.trim()) ? ' ' : whole));
    value = value.replace(TRAILING_NOISE, ' ');
  }
  // Remove standalone quality tags (HD, 4K, ...) as long as something remains.
  const withoutQuality = value.replace(STANDALONE_QUALITY, ' ').replace(/\s+/g, ' ').trim();
  if (withoutQuality) value = withoutQuality;

  value = value
    .replace(/\s*[-–—|]\s*$/g, '')
    .replace(/^\s*[-–—|]\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return value || original;
}

/** Recovers a real artist name from uploader/channel handles like "AdeleVEVO" or "Drake - Topic". */
function artistFromChannel(raw: string): string {
  return raw
    .trim()
    .replace(/\s*[-–—]\s*topic\s*$/i, '')
    .replace(/\s*(?:vevo|official(?:\s+(?:music|channel|video))?)\s*$/i, '')
    .replace(/^(?:youtube|soundcloud|audiomack)\s*[-–—:|]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitArtistTitleDash(value: string): { left: string; right: string } | null {
  const match = /^(.+?)\s+[-–—]\s+(.+)$/.exec(value);
  if (!match) return null;
  const left = match[1].trim();
  const right = match[2].trim();
  if (!left || !right) return null;
  return { left, right };
}

/**
 * Splits "Artist - Track Title" uploads, strips promo noise and rejects
 * channel names as artists. Synchronous and safe to call at every boundary.
 */
export function parseTrackMetadata(raw: {
  title?: string | null;
  artist?: string | null;
  album?: string | null;
}): CanonicalTrackFields {
  const rawTitle = (raw.title ?? '').trim();
  const rawArtist = (raw.artist ?? '').trim();
  const rawAlbum = (raw.album ?? '').trim();

  const titleWithoutNoise = cleanTitleText(rawTitle);
  let title = titleWithoutNoise;
  let artist = '';

  const split = splitArtistTitleDash(titleWithoutNoise);
  if (split) {
    const left = cleanTitleText(split.left);
    const right = cleanTitleText(split.right);
    const leftLooksLikeArtist = Boolean(left) && !isChannelArtist(left);
    const rightIsDescriptor = TITLE_DESCRIPTOR.test(right);
    if (leftLooksLikeArtist && right && !rightIsDescriptor) {
      artist = left;
      title = right;
    }
  }

  if (!artist) {
    const channelDerived = artistFromChannel(rawArtist);
    if (!isChannelArtist(rawArtist)) {
      artist = channelDerived || rawArtist;
    } else if (!isChannelArtist(channelDerived)) {
      artist = channelDerived;
    }
  }

  if (!artist || isChannelArtist(artist)) artist = 'Unknown Artist';
  if (!title) title = titleWithoutNoise || rawTitle || 'Untitled';

  let album = '';
  if (!isJunkAlbum(rawAlbum)) {
    const cleanedAlbum = cleanTitleText(rawAlbum);
    album = cleanedAlbum && !isJunkAlbum(cleanedAlbum) ? cleanedAlbum : '';
  }

  return { title, artist, album: album || FALLBACK_ALBUM };
}

function trackToEnrichment(match: ItunesTrack): EnrichedTrackMetadata {
  return {
    officialTitle: match.title,
    officialArtist: match.artist,
    officialAlbum: match.album || FALLBACK_ALBUM,
    releaseDate: match.releaseDate,
    year: match.year,
    genre: match.genre,
    durationMillis: match.trackTimeMillis,
    trackNumber: match.trackNumber,
    artworkUrl100: match.artworkUrl100,
    artworkFull: match.artworkFull,
    previewUrl: match.previewUrl,
    shareUrl: match.shareUrl,
    source: 'itunes',
  };
}

const metadataCache = new Map<string, { value: EnrichedTrackMetadata | null; at: number }>();
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const NEGATIVE_CACHE_TTL_MS = 10 * 60 * 1000;
const LOOKUP_TIMEOUT_MS = 4000;

let consecutiveFailures = 0;
let skipUntil = 0;

async function lookupItunes(artist: string, title: string, album: string): Promise<ItunesTrack | null> {
  if (Date.now() < skipUntil) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), LOOKUP_TIMEOUT_MS);
    });
    const result = await Promise.race([
      findBestItunesTrack(artist, title, album).catch(() => null),
      timeout,
    ]);
    if (result === 'timeout') {
      consecutiveFailures += 1;
      if (consecutiveFailures >= 3) skipUntil = Date.now() + 60_000;
      return null;
    }
    consecutiveFailures = 0;
    return result;
  } catch {
    consecutiveFailures += 1;
    if (consecutiveFailures >= 3) skipUntil = Date.now() + 60_000;
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Resolves official Apple Music metadata for a track with a 6h in-memory
 * cache (including negative matches). Returns null when no confident match
 * exists or the upstream lookup fails.
 */
export async function enrichTrackMetadata(
  artist: string,
  title: string,
  album = '',
): Promise<EnrichedTrackMetadata | null> {
  const parsed = parseTrackMetadata({ artist, title, album });
  if (!parsed.title || parsed.title === 'Untitled' || parsed.artist === 'Unknown Artist') return null;

  const key = `${normalizeText(parsed.artist)}|${normalizeText(parsed.title)}`;
  const cached = metadataCache.get(key);
  if (cached) {
    const ttl = cached.value ? CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS;
    if (Date.now() - cached.at < ttl) return cached.value;
  }

  const wantedAlbum = isJunkAlbum(album) || album === FALLBACK_ALBUM ? '' : album;
  const match = await lookupItunes(parsed.artist, parsed.title, wantedAlbum || (parsed.album === FALLBACK_ALBUM ? '' : parsed.album));
  const value = match ? trackToEnrichment(match) : null;
  if (metadataCache.size > 800) metadataCache.clear();
  metadataCache.set(key, { value, at: Date.now() });
  return value;
}

/** Canonicalizes a ClientTrack synchronously (no network). */
export function cleanClientTrack(track: ClientTrack): ClientTrack {
  const parsed = parseTrackMetadata(track);
  const coverArt = track.coverArt || track.artworkUrl || '';
  return {
    ...track,
    title: parsed.title,
    artist: parsed.artist,
    album: parsed.album,
    coverArt,
  };
}

/** Applies iTunes official fields to a ClientTrack. */
export function applyMetadataToClientTrack(track: ClientTrack, meta: EnrichedTrackMetadata): ClientTrack {
  const artwork = meta.artworkFull || track.coverArt;
  const duration =
    track.duration && track.duration > 0
      ? track.duration
      : meta.durationMillis && meta.durationMillis > 0
        ? Math.round(meta.durationMillis / 1000)
        : track.duration;
  return {
    ...track,
    title: meta.officialTitle || track.title,
    artist: meta.officialArtist || track.artist,
    album: meta.officialAlbum || track.album,
    duration,
    year: meta.year ?? track.year,
    coverArt: artwork,
    artworkUrl: artwork || track.artworkUrl || track.coverArt,
    genre: track.genre || meta.genre,
  };
}

/**
 * Cleans a track and upgrades dirty upload metadata with official iTunes
 * fields (title, artist, album, year, 1000x1000 cover art).
 */
export async function enrichClientTrack(track: ClientTrack): Promise<ClientTrack> {
  const cleaned = cleanClientTrack(track);
  if (!cleaned.title || cleaned.title === 'Untitled' || cleaned.artist === 'Unknown Artist') return cleaned;
  const album = cleaned.album === FALLBACK_ALBUM ? '' : cleaned.album;
  const meta = await enrichTrackMetadata(cleaned.artist, cleaned.title, album);
  return meta ? applyMetadataToClientTrack(cleaned, meta) : cleaned;
}

/** Enriches a batch of tracks with bounded concurrency, preserving order. */
export async function enrichClientTracks(tracks: ClientTrack[], concurrency = 6): Promise<ClientTrack[]> {
  if (tracks.length === 0) return tracks;
  return mapLimit(tracks, concurrency, (track) => enrichClientTrack(track));
}

export { FALLBACK_ALBUM as CLEAN_FALLBACK_ALBUM };
