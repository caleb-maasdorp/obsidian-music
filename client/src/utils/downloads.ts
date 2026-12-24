/**
 * Offline + download utilities.
 *
 * - `cacheTrackOffline`: stores remote audio in IndexedDB for offline playback
 * - `downloadTrackFile`: fetches the audio (local blob, cached blob, or proxied stream),
 *   embeds ID3v2.3 tags (title, artist, album, year, track, genre, cover JPEG/PNG, lyrics)
 *   with browser-id3-writer for MP3s, and triggers a browser download
 * - `downloadPlaylistFiles`: sequential batch export with a small delay between files
 */

import { ID3Writer } from 'browser-id3-writer';
import type { ImageType } from 'browser-id3-writer';
import type { Track } from '../types';
import { API_BASE, proxyUrl, resolveApiUrl } from '../api/base';
import { fetchTrackAudioStandalone, isStandaloneMode, saveTrackWithId3AndExport } from '../api/standalone';
import { isNativePlatform, standaloneRequest } from '../api/standalone-core';
import { apiSettingsHeaders } from './apiSettings';
import { sanitizeFileName } from './format';
import { getAudioBlob, saveAudioBlob } from './idb';

export interface ResolvedAudio {
  blob: Blob;
  mime: string;
  ext: string;
  fileName?: string;
}

// ID3v2.3 APIC picture type 3 = Cover (front).
const APIC_COVER_FRONT = 3 as unknown as ImageType;

function extFromMime(mime: string, fileName?: string): string {
  const nameExt = fileName?.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
  if (nameExt) return nameExt === 'mpeg' ? 'mp3' : nameExt;
  const lower = mime.toLowerCase();
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'mp3';
  if (lower.includes('mp4') || lower.includes('m4a') || lower.includes('aac')) return 'm4a';
  if (lower.includes('flac')) return 'flac';
  if (lower.includes('ogg') || lower.includes('opus')) return 'ogg';
  if (lower.includes('wav')) return 'wav';
  return 'mp3';
}

function isApiStreamSource(track: Track): boolean {
  return (
    track.source === 'subsonic' ||
    track.source === 'navidrome' ||
    track.source === 'soundcloud' ||
    track.source === 'audiomack'
  );
}

/**
 * Retrieves the raw audio bytes for a track from IndexedDB or the network.
 * Remote catalogs are fetched through the range-aware API proxy.
 */
export async function fetchTrackAudio(track: Track): Promise<ResolvedAudio> {
  if (track.source === 'local-device' || track.offline) {
    const stored = await getAudioBlob(track.id);
    if (stored) {
      const mime = stored.mime || track.mimeType || 'audio/mpeg';
      return {
        blob: stored.blob,
        mime,
        ext: extFromMime(mime, stored.fileName ?? track.fileName),
        fileName: stored.fileName ?? track.fileName,
      };
    }
    if (!track.audioUrl) {
      throw new Error('The audio for this track is not stored on this device.');
    }
  }

  if (isStandaloneMode()) {
    const remote = await fetchTrackAudioStandalone(track);
    const mime = remote.mime || 'audio/mpeg';
    return {
      blob: new Blob([remote.buffer], { type: mime }),
      mime,
      ext: extFromMime(mime, `track.${remote.ext}`),
      fileName: `${sanitizeFileName(track.title)}.${remote.ext}`,
    };
  }

  if (!track.audioUrl) {
    throw new Error('This track has no playable audio URL.');
  }

  const apiStream = isApiStreamSource(track);
  const primaryUrl = apiStream ? resolveApiUrl(track.audioUrl) : proxyUrl(track.audioUrl);

  let response: Response;
  try {
    response = await fetch(primaryUrl);
  } catch (error) {
    if (!apiStream) throw error;
    response = await fetch(proxyUrl(track.audioUrl));
  }
  if (!response.ok) {
    throw new Error(`Audio download failed (HTTP ${response.status}).`);
  }

  const blob = await response.blob();
  const headerMime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
  const mime = headerMime.startsWith('audio/') ? headerMime : track.mimeType || 'audio/mpeg';
  return { blob, mime, ext: extFromMime(mime, track.fileName), fileName: track.fileName };
}

async function fetchAsArrayBuffer(url: string): Promise<ArrayBuffer | null> {
  try {
    let response = await fetch(url);
    if (!response.ok) return null;
    const buffer = await response.arrayBuffer();
    return buffer.byteLength > 16 ? buffer : null;
  } catch {
    return null;
  }
}

async function resolveCoverData(coverArt: string | undefined): Promise<ArrayBuffer | null> {
  if (!coverArt) return null;
  // SVG placeholders are not valid APIC payloads (ID3 expects JPEG/PNG).
  if (coverArt.startsWith('data:image/svg') || coverArt.includes('svg+xml')) return null;

  if (coverArt.startsWith('data:')) {
    return fetchAsArrayBuffer(coverArt);
  }
  if (coverArt.startsWith('http://') || coverArt.startsWith('https://')) {
    if (isStandaloneMode()) {
      try {
        const httpsUrl = coverArt.replace(/^http:/i, 'https:');
        const result = await standaloneRequest(httpsUrl, {
          headers: { Accept: 'image/*,*/*' },
          responseType: 'arraybuffer',
          timeoutMs: 15000,
        });
        if (result.ok && result.buffer && result.buffer.byteLength > 16) return result.buffer;
      } catch {
        // Fall through to direct fetch.
      }
    }
    const direct = await fetchAsArrayBuffer(coverArt);
    if (direct) return direct;
    return fetchAsArrayBuffer(proxyUrl(coverArt));
  }
  return null;
}

/**
 * Embeds ID3v2.3 metadata into an MP3 blob. Non-MP3 audio is returned unchanged
 * (the ID3v2 format only applies to MPEG audio frames).
 */
export async function embedID3Tags(audio: ResolvedAudio, track: Track): Promise<Blob> {
  if (audio.ext !== 'mp3') return audio.blob;

  try {
    const buffer = await audio.blob.arrayBuffer();
    const writer = new ID3Writer(buffer);

    writer.setFrame('TIT2', track.title || 'Untitled');
    writer.setFrame('TPE1', [track.artist || 'Unknown Artist']);
    writer.setFrame('TALB', track.album || 'Unknown Album');
    if (track.year && Number.isFinite(track.year)) writer.setFrame('TYER', track.year);
    if (track.trackNumber && Number.isFinite(track.trackNumber)) writer.setFrame('TRCK', String(track.trackNumber));
    if (track.genre) writer.setFrame('TCON', [track.genre]);

    const cover = await resolveCoverData(track.coverArt);
    if (cover) {
      writer.setFrame('APIC', {
        type: APIC_COVER_FRONT,
        data: cover,
        description: 'Cover',
      });
    }

    const lyricsText = track.lyrics?.text?.trim();
    if (lyricsText) {
      writer.setFrame('USLT', {
        description: 'Obsidian Music',
        language: 'eng',
        lyrics: lyricsText.slice(0, 20000),
      });
    }

    const tagged = writer.addTag();
    return new Blob([tagged], { type: 'audio/mpeg' });
  } catch (error) {
    console.warn('[downloads] ID3 embedding failed; downloading untagged audio instead:', error);
    return audio.blob;
  }
}

export function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// ===== Server-tagged downloads (/api/download) =====

function isIOSDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /iPad|iPhone|iPod/.test(ua) || (ua.includes('Macintosh') && (navigator.maxTouchPoints ?? 0) > 1);
}

function parseDispositionFilename(header: string | null): string | null {
  if (!header) return null;
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (encoded?.[1]) {
    try {
      return decodeURIComponent(encoded[1].trim().replace(/^"|"$/g, ''));
    } catch {
      // Fall through to the ASCII filename.
    }
  }
  const plain = /filename="([^"]+)"/i.exec(header) ?? /filename=([^;]+)/i.exec(header);
  return plain?.[1] ? plain[1].trim().replace(/^"|"$/g, '') : null;
}

/**
 * Builds the Obsidian API tagged-download URL. The server streams the audio,
 * embeds ID3v2.3 tags (title, artist, album, year, genre, cover art, lyrics)
 * with node-id3 and responds with Content-Disposition: attachment.
 * Returns null for local/offline tracks that are tagged in the browser instead.
 */
export function buildServerDownloadUrl(track: Track): string | null {
  if (isStandaloneMode()) return null;
  if (track.source === 'local-device' || track.offline) return null;
  const params = new URLSearchParams();
  params.set('title', track.title || 'Untitled');
  params.set('artist', track.artist || 'Unknown Artist');
  params.set('album', track.album || 'Unknown Album');
  if (track.genre) params.set('genre', track.genre);
  if (track.year && Number.isFinite(track.year)) params.set('year', String(track.year));
  if (track.trackNumber && Number.isFinite(track.trackNumber)) params.set('trackNumber', String(track.trackNumber));
  if (track.coverArt && /^https?:\/\//i.test(track.coverArt)) params.set('cover', track.coverArt);
  const lyricsText = track.lyrics?.text?.trim();
  if (lyricsText) params.set('lyrics', lyricsText.slice(0, 30000));

  if (track.source === 'soundcloud') {
    const id = (track.sourceId || track.id.replace(/^soundcloud:/, '')).replace(/[^0-9]/g, '');
    if (!id) return null;
    params.set('source', 'soundcloud');
    params.set('id', id);
  } else if (track.source === 'audiomack') {
    const id = (track.sourceId || track.id.replace(/^audiomack:/, '')).replace(/[^0-9]/g, '');
    if (!id) return null;
    params.set('source', 'audiomack');
    params.set('id', id);
  } else if (track.source === 'youtube') {
    const id = (track.sourceId || track.id.replace(/^youtube:/, '')).replace(/[^A-Za-z0-9_-]/g, '');
    if (!id) return null;
    params.set('source', 'youtube');
    params.set('id', id);
  } else {
    if (!track.audioUrl) return null;
    const url = resolveApiUrl(track.audioUrl);
    if (!/^https?:\/\//i.test(url) && !/^\/api\//.test(url)) return null;
    params.set('url', url);
  }
  return `${API_BASE}/api/download?${params.toString()}`;
}

async function fetchServerDownload(url: string): Promise<{ blob: Blob; fileName: string }> {
  const response = await fetch(url, { headers: apiSettingsHeaders() });
  if (!response.ok) {
    let message = `Tagged download failed (HTTP ${response.status}).`;
    try {
      const payload = (await response.json()) as { error?: unknown };
      if (typeof payload.error === 'string' && payload.error.trim()) message = payload.error;
    } catch {
      // Keep the generic HTTP message.
    }
    throw new Error(message);
  }
  const blob = await response.blob();
  const ext = response.headers.get('x-obsidian-ext') || 'mp3';
  const fileName =
    parseDispositionFilename(response.headers.get('content-disposition')) ||
    `track.${ext}`;
  return { blob, fileName };
}

/** Direct navigation download (best on iOS 15.8: Files app download manager). */
function triggerDirectDownload(url: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

/** Downloads a single track with embedded ID3 tags. Returns the final filename. */
export async function downloadTrackFile(track: Track): Promise<string> {
  const serverUrl = buildServerDownloadUrl(track);
  const fallbackBase = `${sanitizeFileName(track.title)} - ${sanitizeFileName(track.artist)}`;

  if (serverUrl) {
    if (isIOSDevice()) {
      triggerDirectDownload(serverUrl);
      return `${fallbackBase} (server-tagged)`;
    }
    try {
      const { blob, fileName } = await fetchServerDownload(serverUrl);
      triggerBlobDownload(blob, fileName);
      return fileName;
    } catch (error) {
      console.warn('[downloads] Server-tagged download failed; using on-device tagging:', error);
    }
  }

  const audio = await fetchTrackAudio(track);
  const blob = await embedID3Tags(audio, track);
  if (isStandaloneMode()) {
    const fileName = `${fallbackBase}.${audio.ext}`;
    if (isNativePlatform()) {
      // Save into the app's Documents/Obsidian Music folder (iOS Files app).
      await saveTrackWithId3AndExport(track, blob, undefined, fileName);
    } else {
      triggerBlobDownload(blob, fileName);
    }
    return fileName;
  }
  const fileName = `${fallbackBase}.mp3`;
  triggerBlobDownload(blob, fileName);
  return fileName;
}

export interface PlaylistExportResult {
  ok: number;
  failed: Array<{ title: string; reason: string }>;
}

/** Exports every track as a tagged file, sequentially, to avoid browser download throttling. */
export async function downloadPlaylistFiles(
  tracks: Track[],
  onProgress?: (done: number, total: number) => void,
): Promise<PlaylistExportResult> {
  const result: PlaylistExportResult = { ok: 0, failed: [] };
  for (let index = 0; index < tracks.length; index += 1) {
    const track = tracks[index];
    try {
      const prefix = String(index + 1).padStart(2, '0');
      const serverUrl = buildServerDownloadUrl(track);
      if (serverUrl) {
        if (isIOSDevice()) {
          triggerDirectDownload(serverUrl);
          result.ok += 1;
          onProgress?.(index + 1, tracks.length);
          if (index < tracks.length - 1) await new Promise((resolve) => window.setTimeout(resolve, 450));
          continue;
        }
        try {
          const { blob, fileName } = await fetchServerDownload(serverUrl);
          const safeName = fileName.replace(/^(\d+\s*-\s*)?/, '');
          triggerBlobDownload(blob, `${prefix} - ${safeName}`);
          result.ok += 1;
          onProgress?.(index + 1, tracks.length);
          if (index < tracks.length - 1) await new Promise((resolve) => window.setTimeout(resolve, 450));
          continue;
        } catch (serverError) {
          console.warn('[downloads] Server export failed for one track; using on-device tagging:', serverError);
        }
      }
      // Local/offline tracks, or fallback when the server path fails.
      const audio = await fetchTrackAudio(track);
      const blob = await embedID3Tags(audio, track);
      const fileName = `${prefix} - ${sanitizeFileName(track.title)} - ${sanitizeFileName(track.artist)}.${audio.ext}`;
      if (isStandaloneMode() && isNativePlatform()) {
        await saveTrackWithId3AndExport(track, blob, undefined, fileName);
      } else {
        triggerBlobDownload(blob, fileName);
      }
      result.ok += 1;
    } catch (error) {
      result.failed.push({ title: track.title, reason: error instanceof Error ? error.message : 'Download failed' });
    }
    onProgress?.(index + 1, tracks.length);
    if (index < tracks.length - 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 450));
    }
  }
  return result;
}

/** Downloads audio for a remote track into IndexedDB so it plays without a network connection. */
export async function cacheTrackOffline(track: Track): Promise<void> {
  if (track.source === 'local-device') return;
  const audio = await fetchTrackAudio(track);
  await saveAudioBlob(
    track.id,
    audio.blob,
    audio.mime,
    audio.fileName ?? `${sanitizeFileName(track.title)}.${audio.ext}`,
  );
}
