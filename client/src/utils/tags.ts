/**
 * Tag reading for local audio files.
 *
 * `jsmediatags` is loaded as a classic script from /vendor/jsmediatags.min.js
 * (see index.html) which exposes `window.jsmediatags`. This avoids bundler/ESM
 * interop issues with the package's missing browser build, and works on iOS 15.8.
 *
 * Duration is measured with a throwaway HTMLAudioElement, since jsmediatags
 * only reads tags.
 */

import type { Track } from '../types';
import { uid } from './format';
import { PLACEHOLDER_COVER } from './placeholder';

interface JsMediaTagPicture {
  format: string;
  data: number[] | Uint8Array;
}

interface JsMediaTag {
  title?: string;
  artist?: string;
  album?: string;
  year?: string | number;
  genre?: string;
  track?: string | number;
  lyrics?: string;
  picture?: JsMediaTagPicture;
}

interface JsMediaTagsCallbacks {
  onSuccess: (data: { tags: JsMediaTag }) => void;
  onError: (error: { type?: string; info?: string }) => void;
}

interface JsMediaTagsGlobal {
  read(source: Blob | ArrayBuffer | string, callbacks: JsMediaTagsCallbacks): void;
}

declare global {
  interface Window {
    jsmediatags?: JsMediaTagsGlobal;
  }
}

const AUDIO_MIME_BY_EXT: Record<string, string> = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  mp4: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  webm: 'audio/webm',
};

export function guessMimeType(file: File): string {
  if (file.type) return file.type;
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  return AUDIO_MIME_BY_EXT[ext] ?? 'audio/mpeg';
}

function readTags(file: Blob): Promise<JsMediaTag | null> {
  const reader = typeof window !== 'undefined' ? window.jsmediatags : undefined;
  if (!reader) return Promise.resolve(null);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (tags: JsMediaTag | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(tags);
    };
    // Some malformed files never call back; never block an import for more than 8s.
    const timer = window.setTimeout(() => finish(null), 8000);
    try {
      reader.read(file, {
        onSuccess: (data) => finish(data && data.tags ? data.tags : null),
        onError: () => finish(null),
      });
    } catch {
      finish(null);
    }
  });
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode.apply(null, Array.from(chunk));
  }
  return btoa(binary);
}

function pictureToDataUrl(picture: JsMediaTagPicture | undefined): string | null {
  if (!picture || !picture.data) return null;
  try {
    const bytes = picture.data instanceof Uint8Array ? picture.data : new Uint8Array(picture.data);
    if (bytes.length === 0) return null;
    const rawFormat = (picture.format || 'image/jpeg').toLowerCase();
    const mime = rawFormat.includes('/') ? rawFormat : `image/${rawFormat === 'jpg' ? 'jpeg' : rawFormat}`;
    return `data:${mime};base64,${bytesToBase64(bytes)}`;
  } catch {
    return null;
  }
}

function readDuration(file: Blob, fallbackMs = 7000): Promise<number> {
  return new Promise((resolve) => {
    let settled = false;
    const url = URL.createObjectURL(file);
    const audio = new Audio();
    const finish = (duration: number) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      audio.removeAttribute('src');
      try {
        audio.load();
      } catch {
        // Ignore.
      }
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(duration) && duration > 0 ? duration : 0);
    };
    const timer = window.setTimeout(() => finish(0), fallbackMs);
    audio.preload = 'metadata';
    audio.addEventListener('loadedmetadata', () => finish(audio.duration), { once: true });
    audio.addEventListener('error', () => finish(0), { once: true });
    audio.src = url;
  });
}

function parseYear(value: string | number | undefined): number | undefined {
  if (value === undefined || value === null) return undefined;
  const match = String(value).match(/\d{4}/);
  if (!match) return undefined;
  const year = Number(match[0]);
  return year >= 1800 && year <= 2200 ? year : undefined;
}

function parseTrackNumber(value: string | number | undefined): number | undefined {
  if (value === undefined || value === null) return undefined;
  const parsed = Number.parseInt(String(value), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Parses a local audio file into a Track object.
 * The audio bytes themselves are NOT copied here - callers store the original
 * File in IndexedDB via `saveAudioBlob(track.id, file, ...)`.
 */
export async function parseLocalFile(file: File): Promise<Track> {
  const tags = await readTags(file);
  const baseName = file.name.replace(/\.[^.]+$/, '');
  const mimeType = guessMimeType(file);

  let title = tags?.title?.trim() || '';
  let artist = tags?.artist?.trim() || '';

  // Fall back to a "Artist - Title" filename convention when tags are missing.
  if (!title && baseName.includes(' - ')) {
    const [maybeArtist, ...rest] = baseName.split(' - ');
    const maybeTitle = rest.join(' - ').trim();
    if (maybeArtist.trim() && maybeTitle) {
      if (!artist) artist = maybeArtist.trim();
      title = maybeTitle;
    }
  }
  if (!title) title = baseName || file.name;
  if (!artist) artist = 'Unknown Artist';

  const duration = await readDuration(file);
  const picture = pictureToDataUrl(tags?.picture);
  const embeddedLyrics = typeof tags?.lyrics === 'string' ? tags.lyrics.trim() : '';

  const track: Track = {
    id: uid(),
    title,
    artist,
    album: tags?.album?.trim() || 'Unknown Album',
    duration,
    trackNumber: parseTrackNumber(tags?.track),
    year: parseYear(tags?.year),
    genre: tags?.genre?.trim() || undefined,
    coverArt: picture || PLACEHOLDER_COVER,
    fileName: file.name,
    mimeType,
    source: 'local-device',
    offline: true,
    addedAt: Date.now(),
  };

  if (embeddedLyrics) {
    track.lyrics = {
      type: 'plain',
      text: embeddedLyrics,
      lastUpdated: Date.now(),
      source: 'embedded',
    };
  }

  return track;
}
