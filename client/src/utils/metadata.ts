/**
 * Client-side metadata hygiene: strips upload promo noise ("Official Video",
 * "[Lyrics]", "HD", "4K"), rejects platform names as albums/artists, splits
 * "Artist - Track" uploads, and resolves official Apple iTunes studio fields
 * (title, artist, album, year, 1000x1000 cover art) when needed.
 */

import { apiJson } from '../api/base';
import type { EnrichedMetadata, Track } from '../types';
import { PLACEHOLDER_COVER } from './placeholder';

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

const NOISE_PHRASE = String.raw`(?:official\s*(?:music\s*)?video|official\s*audio|official\s*lyric\s*video|official\s*visuali[sz]er|lyric\s+video|lyrics?|visuali[sz]er|music\s+video|audio(?:\s+only)?|full\s+video|hd|hq|4k|8k|1080p|720p|explicit|clean(?:\s+version)?|topic|vevo|m\/v)`;
const BRACKET_GROUP = /[\[\(\{【]\s*([^\]\)\}】]*?)\s*[\]\)\}】]/g;
const BRACKET_NOISE = new RegExp(`^(?:${NOISE_PHRASE}|\\s|[\\-_|·•/])+$`, 'i');
const TRAILING_NOISE = new RegExp(`\\s*[-–—|]\\s*${NOISE_PHRASE}\\s*$`, 'i');
const STANDALONE_QUALITY = /\b(?:1080p|720p|4k|8k|hd|hq)\b/gi;
const TITLE_DESCRIPTOR =
  /^(?:live|remix|edit|version|mix|acoustic|instrumental|slowed|sped\s*up|extended|radio|bonus|reprise|interlude|intro|outro|demo|remaster(?:ed)?|mono|stereo|explicit|clean)\b/i;

function normalize(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isJunkAlbum(album: string | undefined | null): boolean {
  if (!album) return true;
  return JUNK_ALBUM_NAMES.has(normalize(album));
}

export function isChannelArtist(artist: string | undefined | null): boolean {
  const value = (artist ?? '').trim();
  if (!value) return true;
  if (JUNK_ARTIST_NAMES.has(normalize(value))) return true;
  if (/\bvevo\b/i.test(value)) return true;
  if (/\s[-–—]\s*topic\s*$/i.test(value) || /^topic\s*[-–—]/i.test(value)) return true;
  if (/\bofficial(?:\s+(?:music|channel|video))?\s*$/i.test(value)) return true;
  if (/^(?:youtube|soundcloud|audiomack)\b/i.test(value)) return true;
  return false;
}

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
  const withoutQuality = value.replace(STANDALONE_QUALITY, ' ').replace(/\s+/g, ' ').trim();
  if (withoutQuality) value = withoutQuality;

  value = value
    .replace(/\s*[-–—|]\s*$/g, '')
    .replace(/^\s*[-–—|]\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return value || original;
}

function artistFromChannel(raw: string): string {
  return raw
    .trim()
    .replace(/\s*[-–—]\s*topic\s*$/i, '')
    .replace(/\s*(?:vevo|official(?:\s+(?:music|channel|video))?)\s*$/i, '')
    .replace(/^(?:youtube|soundcloud|audiomack)\s*[-–—:|]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface ParsedTrackMetadata {
  title: string;
  artist: string;
  album: string;
}

export function parseTrackMetadata(raw: {
  title?: string | null;
  artist?: string | null;
  album?: string | null;
}): ParsedTrackMetadata {
  const rawTitle = (raw.title ?? '').trim();
  const rawArtist = (raw.artist ?? '').trim();
  const rawAlbum = (raw.album ?? '').trim();

  const titleWithoutNoise = cleanTitleText(rawTitle);
  let title = titleWithoutNoise;
  let artist = '';

  const split = /^(.+?)\s+[-–—]\s+(.+)$/.exec(titleWithoutNoise);
  if (split) {
    const left = cleanTitleText(split[1]);
    const right = cleanTitleText(split[2]);
    const leftLooksLikeArtist = Boolean(left) && !isChannelArtist(left);
    const rightIsDescriptor = TITLE_DESCRIPTOR.test(right);
    if (leftLooksLikeArtist && right && !rightIsDescriptor) {
      artist = left;
      title = right;
    }
  }

  if (!artist) {
    const channelDerived = artistFromChannel(rawArtist);
    if (!isChannelArtist(rawArtist)) artist = channelDerived || rawArtist;
    else if (!isChannelArtist(channelDerived)) artist = channelDerived;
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

/** True when a stored track still carries upload noise / placeholder platform metadata. */
export function hasDirtyMetadata(track: Track): boolean {
  if (!track) return false;
  if (isJunkAlbum(track.album)) return true;
  if (isChannelArtist(track.artist) || track.artist === 'Unknown Artist') return true;
  if (track.title && cleanTitleText(track.title) !== track.title.trim()) return true;
  return false;
}

/** Synchronously cleans a Track object (no network). */
export function sanitizeTrack(track: Track): Track {
  const isLocal = track.source === 'local-device';
  const parsed = parseTrackMetadata({ title: track.title, artist: track.artist, album: track.album });
  const keepUnknownAlbum = isLocal && /^unknown album$/i.test((track.album || '').trim());
  const album = keepUnknownAlbum ? track.album.trim() : parsed.album;
  const coverArt = track.coverArt || PLACEHOLDER_COVER;
  if (
    parsed.title === track.title &&
    parsed.artist === track.artist &&
    album === track.album &&
    coverArt === track.coverArt
  ) {
    return track;
  }
  return { ...track, title: parsed.title, artist: parsed.artist, album, coverArt };
}

/**
 * Resolves official iTunes studio metadata for a Track and returns an updated
 * copy, or null when nothing changed / the track is not eligible.
 */
export async function enrichTrackMetadataClient(
  track: Track,
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<Track | null> {
  if (!track) return null;
  if (track.source === 'local-device') return null;
  const cleaned = sanitizeTrack(track);
  const artist = (cleaned.artist || '').trim();
  const title = (cleaned.title || '').trim();
  if (!title || title === 'Untitled' || !artist || artist === 'Unknown Artist') return null;

  const params = new URLSearchParams({ artist, title });
  const album = (cleaned.album || '').trim();
  if (album && !isJunkAlbum(album) && album !== FALLBACK_ALBUM) params.set('album', album);

  if (options.signal?.aborted) return null;
  let data: EnrichedMetadata;
  try {
    data = await apiJson<EnrichedMetadata>(`/api/metadata/enrich?${params.toString()}`, {
      timeoutMs: options.timeoutMs ?? 15000,
    });
  } catch {
    return null;
  }
  if (!data || !data.enriched) return null;

  const patch: Partial<Track> = {};
  if (data.officialTitle && data.officialTitle.trim() && data.officialTitle !== cleaned.title) {
    patch.title = data.officialTitle.trim();
  }
  if (data.officialArtist && data.officialArtist.trim() && data.officialArtist !== cleaned.artist) {
    patch.artist = data.officialArtist.trim();
  }
  if (data.officialAlbum && data.officialAlbum.trim() && !isJunkAlbum(data.officialAlbum) && data.officialAlbum !== cleaned.album) {
    patch.album = data.officialAlbum.trim();
  }
  if (data.year && data.year !== cleaned.year) patch.year = data.year;
  if (data.artworkFull && data.artworkFull !== cleaned.coverArt) patch.coverArt = data.artworkFull;
  if (data.genre && !cleaned.genre) patch.genre = data.genre;
  if (data.durationMillis && data.durationMillis > 0 && !cleaned.duration) {
    patch.duration = Math.round(data.durationMillis / 1000);
  }

  if (Object.keys(patch).length === 0) return null;
  return { ...cleaned, ...patch };
}
