/**
 * Tagged download helpers: fetch audio + cover art, embed ID3v2.3 metadata
 * (title, artist, album, year, genre, track number, cover JPEG/PNG, lyrics)
 * with node-id3, and build attachment headers.
 */

import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import NodeID3 from 'node-id3';
import { USER_AGENT } from './common.ts';

const moduleRequire = createRequire(import.meta.url);

type Id3Tags = Parameters<typeof NodeID3.write>[0];

export interface DownloadMetadata {
  title?: string;
  artist?: string;
  album?: string;
  genre?: string;
  year?: string;
  trackNumber?: string;
  coverUrl?: string;
  lyrics?: string;
}

export interface AudioPayload {
  buffer: Buffer;
  mime: string;
  ext: string;
  isMp3: boolean;
}

export interface PreparedDownload {
  buffer: Buffer;
  mime: string;
  ext: string;
  fileName: string;
  tagged: boolean;
  coverEmbedded: boolean;
  lyricsEmbedded: boolean;
}

export function sanitizeDownloadName(value: string): string {
  const cleaned = value
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .trim();
  return cleaned.slice(0, 120) || 'track';
}

export function contentDispositionAttachment(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** Detects the container/codec from MIME, URL and leading bytes. */
export function inferAudioFormat(buffer: Buffer, mimeHint = '', url = ''): { mime: string; ext: string; isMp3: boolean } {
  const mime = mimeHint.toLowerCase();
  const looksMp3 =
    buffer.subarray(0, 3).toString('latin1') === 'ID3' ||
    (buffer.length > 1 && buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0);
  const looksMp4 = buffer.length > 8 && buffer.subarray(4, 8).toString('latin1') === 'ftyp';
  const looksFlac = buffer.subarray(0, 4).toString('latin1') === 'fLaC';
  const looksOgg = buffer.subarray(0, 4).toString('latin1') === 'OggS';
  const looksWav = buffer.subarray(0, 4).toString('latin1') === 'RIFF' && buffer.length > 12;

  if (mime.includes('mpeg') || mime.includes('mp3') || looksMp3) {
    if (looksMp4 && !looksMp3) return { mime: 'audio/mp4', ext: 'm4a', isMp3: false };
    return { mime: 'audio/mpeg', ext: 'mp3', isMp3: true };
  }
  if (mime.includes('mp4') || mime.includes('m4a') || mime.includes('aac') || looksMp4) {
    return { mime: mime.includes('mpegurl') ? 'audio/mp4' : 'audio/mp4', ext: 'm4a', isMp3: false };
  }
  if (mime.includes('flac') || looksFlac) return { mime: 'audio/flac', ext: 'flac', isMp3: false };
  if (mime.includes('webm') || mime.includes('opus')) return { mime: 'audio/webm', ext: 'webm', isMp3: false };
  if (mime.includes('ogg') || looksOgg) return { mime: 'audio/ogg', ext: 'ogg', isMp3: false };
  if (mime.includes('wav') || looksWav) return { mime: 'audio/wav', ext: 'wav', isMp3: false };
  if (/\.mp3(?:$|\?)/i.test(url)) return { mime: 'audio/mpeg', ext: 'mp3', isMp3: true };
  if (/\.(?:m4a|mp4)(?:$|\?)/i.test(url)) return { mime: 'audio/mp4', ext: 'm4a', isMp3: false };
  return { mime: mime.startsWith('audio/') ? mime.split(';')[0] : 'audio/mpeg', ext: 'mp3', isMp3: true };
}

/** Downloads a remote audio file (used for direct URLs and tagged downloads). */
export async function fetchRemoteAudio(url: string): Promise<AudioPayload> {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    throw new Error('The audio URL is not valid.');
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new Error('Only http(s) audio URLs can be downloaded.');
  }
  const response = await fetch(target, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'audio/*,*/*;q=0.8', 'Accept-Encoding': 'identity' },
    redirect: 'follow',
    signal: AbortSignal.timeout(120000),
  });
  if (!response.ok) {
    throw new Error(`Audio source responded with HTTP ${response.status}.`);
  }
  const headerMime = (response.headers.get('content-type') || '').split(';')[0]?.trim() ?? '';
  if (headerMime.startsWith('text/') || headerMime.includes('json')) {
    throw new Error('The audio source returned a non-audio response.');
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length < 512) throw new Error('The audio source returned an empty file.');
  const format = inferAudioFormat(buffer, headerMime, target.toString());
  return { buffer, ...format };
}

interface CoverPayload {
  buffer: Buffer;
  mime: string;
}

/**
 * Removes an existing (valid or broken) ID3v2 header so node-id3 starts
 * from clean audio. A header that claims a size past the end of the file
 * is repaired by locating the first plausible MP3 frame sync; if none is
 * found the buffer is returned unchanged and node-id3's own tag removal
 * gets another chance.
 */
export function stripId3Header(buffer: Buffer): Buffer {
  if (buffer.length < 14 || buffer.toString('latin1', 0, 3) !== 'ID3') return buffer;
  // Synchsafe 14-bit size in bytes 6..9.
  const size =
    ((buffer[6] & 0x7f) << 21) | ((buffer[7] & 0x7f) << 14) | ((buffer[8] & 0x7f) << 7) | (buffer[9] & 0x7f);
  const end = 10 + size;
  if (end > 0 && end < buffer.length) return Buffer.from(buffer.subarray(end));
  if (end === 10) return Buffer.from(buffer.subarray(10));
  // Broken size field: hunt for the first MP3 frame sync after the header.
  const scanLimit = Math.min(buffer.length, 10 + 65536);
  for (let i = 10; i + 1 < scanLimit; i += 1) {
    if (buffer[i] === 0xff && (buffer[i + 1] & 0xe0) === 0xe0) {
      return Buffer.from(buffer.subarray(i));
    }
  }
  return buffer;
}

async function fetchCover(coverUrl: string | undefined): Promise<CoverPayload | null> {
  if (!coverUrl) return null;
  const trimmed = coverUrl.trim();
  if (!trimmed || trimmed.startsWith('data:') || !/^https?:\/\//i.test(trimmed)) return null;
  try {
    const response = await fetch(trimmed, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'image/jpeg,image/png,image/*;q=0.8' },
      redirect: 'follow',
      signal: AbortSignal.timeout(9000),
    });
    if (!response.ok) return null;
    const declaredLength = Number(response.headers.get('content-length') || 0);
    if (declaredLength > 8 * 1024 * 1024) return null;
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length < 64 || buffer.length > 8 * 1024 * 1024) return null;

    const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8;
    const isPng = buffer[0] === 0x89 && buffer.subarray(1, 4).toString('latin1') === 'PNG';
    if (isJpeg) return { buffer, mime: 'image/jpeg' };
    if (isPng) return { buffer, mime: 'image/png' };
    return null;
  } catch {
    // Cover art is optional - downloads still succeed without it.
    return null;
  }
}

interface TimedLyric {
  text: string;
  timeStamp: number;
}

/**
 * Resolves the ffmpeg-static binary path (string on all platforms, empty or
 * null when the optional dependency could not be installed). Logs and
 * returns the resolved string so callers can validate before spawning.
 */
function resolveFfmpegPath(): string {
  let resolved: string | null = '';
  try {
    resolved = moduleRequire('ffmpeg-static');
  } catch (error) {
    console.error('[ffmpeg-transcode] ffmpeg-static could not be required:', error instanceof Error ? error.message : error);
    return '';
  }
  if (typeof resolved !== 'string' || !resolved) {
    console.error('[ffmpeg-transcode] ffmpeg-static resolved to a falsy/invalid path:', resolved);
    return '';
  }
  if (!fs.existsSync(resolved)) {
    console.error('[ffmpeg-transcode] ffmpeg binary not found at:', resolved);
    return '';
  }
  return resolved;
}

/**
 * Transcodes non-MP3 audio (m4a, mp4, aac, webm, opus) to 320kbps MP3
 * using ffmpeg-static. MP4/M4A/WebM containers are always routed through
 * seekable temp files in os.tmpdir() (stdin pipes can fail on MP4 `moov`
 * atoms). All spawn errors and ffmpeg stderr are logged clearly; on
 * failure the original buffer is returned so the download can still
 * complete (untagged, original container).
 */
export async function transcodeToMp3(buffer: Buffer, extHint?: string): Promise<Buffer> {
  const ffmpegPath = resolveFfmpegPath();
  if (!ffmpegPath) {
    // No usable ffmpeg binary - fall back to the original audio.
    return buffer;
  }

  const stamp = Date.now();
  const inputPath = path.join(os.tmpdir(), `obsidian-ffmpeg-in-${stamp}-${process.pid}${getExtensionFromMime(buffer, extHint)}`);
  const outputPath = path.join(os.tmpdir(), `obsidian-ffmpeg-out-${stamp}-${process.pid}.mp3`);

  const cleanup = (silent = false) => {
    for (const file of [inputPath, outputPath]) {
      try {
        if (fs.existsSync(file)) fs.unlinkSync(file);
      } catch (err) {
        if (!silent) console.error('[ffmpeg-transcode] failed to remove temp file', file, err);
      }
    }
  };

  return new Promise((resolve) => {
    // Write input buffer to a seekable temp file (MP4 moov atoms need seeking).
    fs.writeFile(inputPath, buffer, (writeErr) => {
      if (writeErr) {
        console.error('[ffmpeg-transcode] failed to write input temp file:', writeErr);
        cleanup();
        resolve(buffer);
        return;
      }

      let stderr = '';
      let settled = false;
      const finish = (mp3: Buffer) => {
        if (settled) return;
        settled = true;
        cleanup(true);
        resolve(mp3);
      };

      // -vn: drop any video track. Seekable temp files in/out (stdin pipes
      // fail on MP4/M4A `moov` atoms). libmp3lame @ 320kbps.
      let ffmpeg: ReturnType<typeof spawn>;
      try {
        ffmpeg = spawn(
          ffmpegPath,
          ['-y', '-i', inputPath, '-vn', '-acodec', 'libmp3lame', '-b:a', '320k', '-f', 'mp3', outputPath],
          { stdio: ['ignore', 'ignore', 'pipe'] },
        );
      } catch (err) {
        console.error('[ffmpeg-transcode] spawn error:', err);
        cleanup();
        finish(buffer);
        return;
      }

      ffmpeg.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
        if (stderr.length > 8000) stderr = stderr.slice(-8000);
      });

      ffmpeg.on('error', (err) => {
        console.error('[ffmpeg-transcode] spawn error:', err);
        if (stderr.trim()) console.error('[ffmpeg-transcode] stderr:', stderr.trim());
        finish(buffer);
      });

      ffmpeg.on('close', (code) => {
        if (code === 0 && fs.existsSync(outputPath)) {
          try {
            const mp3 = fs.readFileSync(outputPath);
            const isMp3 = mp3.subarray(0, 3).toString('latin1') === 'ID3' ||
              (mp3.length > 1 && mp3[0] === 0xff && (mp3[1] & 0xe0) === 0xe0);
            if (isMp3) {
              finish(mp3);
              return;
            }
            console.error('[ffmpeg-transcode] output is not a valid MP3 stream; serving original audio.');
          } catch (err) {
            console.error('[ffmpeg-transcode] failed to read transcoded file:', err);
          }
        } else if (code !== 0) {
          console.error(`[ffmpeg-transcode] ffmpeg exited with code ${code}:\n${stderr.trim()}`);
        }
        finish(buffer);
      });
    });
  });
}

/** Infers file extension from container magic bytes (or ext hint) for the temp input file. */
function getExtensionFromMime(buffer: Buffer, extHint?: string): string {
  if (extHint && extHint !== 'mp3') return `.${extHint}`;
  const fmt = inferAudioFormat(buffer);
  if (fmt.ext === 'm4a') return '.m4a';
  if (fmt.ext === 'webm') return '.webm';
  if (fmt.ext === 'ogg') return '.ogg';
  if (fmt.ext === 'flac') return '.flac';
  if (fmt.ext === 'wav') return '.wav';
  return '.bin';
}

function parseLrc(text: string): TimedLyric[] {
  const lines: TimedLyric[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const stamps = Array.from(rawLine.matchAll(/\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g));
    if (stamps.length === 0) continue;
    const lyric = rawLine.replace(/\[[^\]]*\]/g, '').trim();
    if (!lyric) continue;
    for (const stamp of stamps) {
      const minutes = Number.parseInt(stamp[1], 10) || 0;
      const seconds = Number.parseInt(stamp[2], 10) || 0;
      const fractionRaw = stamp[3] ?? '';
      const fraction = fractionRaw ? Number.parseInt(fractionRaw.padEnd(3, '0').slice(0, 3), 10) : 0;
      const timeStamp = minutes * 60000 + seconds * 1000 + fraction;
      lines.push({ text: lyric.slice(0, 240), timeStamp });
    }
  }
  return lines.sort((a, b) => a.timeStamp - b.timeStamp);
}

/**
 * Embeds ID3v2.3 tags into MP3 audio. Non-MP3 containers are transcoded
 * to 320kbps MP3 via ffmpeg-static before tagging. Tagging failures degrade
 * to returning the raw audio instead of failing the download.
 */
export async function prepareTaggedDownload(audio: AudioPayload, meta: DownloadMetadata): Promise<PreparedDownload> {
  const title = (meta.title || 'Untitled').trim().slice(0, 200);
  const artist = (meta.artist || 'Unknown Artist').trim().slice(0, 200);
  const album = (meta.album || 'Unknown Album').trim().slice(0, 200);

  let buffer = audio.buffer;
  let ext = audio.ext;
  let mime = audio.mime;
  let tagged = false;
  let coverEmbedded = false;
  let lyricsEmbedded = false;

  // Transcode non-MP3 formats to 320kbps MP3 for ID3 tagging
  if (!audio.isMp3 && ext !== 'mp3') {
    buffer = await transcodeToMp3(buffer, ext);
    // After transcoding, treat as MP3
    ext = 'mp3';
    mime = 'audio/mpeg';
  }

  try {
    buffer = stripId3Header(buffer);
    const tags: Id3Tags = {
      title,
      artist,
      album,
      // TPE2 (album artist): the album name when meaningful, else the performer.
      performerInfo: album !== 'Unknown Album' && album !== artist ? album : artist,
    };
    if (meta.genre?.trim()) tags.genre = meta.genre.trim().slice(0, 120);
    if (meta.year && /^\d{4}$/.test(meta.year.trim())) tags.year = meta.year.trim();
    if (meta.trackNumber?.trim()) tags.trackNumber = meta.trackNumber.trim().slice(0, 12);
    tags.comment = { language: 'eng', text: 'Downloaded via Obsidian Music' };

    const cover = await fetchCover(meta.coverUrl);
    if (cover) {
      tags.image = {
        mime: cover.mime,
        type: { id: 3, name: 'Cover (front)' },
        description: 'Cover Art',
        imageBuffer: cover.buffer,
      };
      coverEmbedded = true;
    }

    const lyricsText = (meta.lyrics || '').trim();
    if (lyricsText) {
      const clipped = lyricsText.slice(0, 30000);
      tags.unsynchronisedLyrics = { language: 'eng', text: clipped };
      lyricsEmbedded = true;
      const timed = parseLrc(lyricsText);
      if (timed.length >= 1) {
        tags.synchronisedLyrics = [
          {
            language: 'eng',
            timeStampFormat: 2, // milliseconds
            contentType: 1, // lyrics
            shortText: 'Lyrics',
            synchronisedText: timed.slice(0, 600).map((line) => ({ text: line.text, timeStamp: line.timeStamp })),
          },
        ];
      }
    }

    const result = NodeID3.write(tags, buffer);
    if (!Buffer.isBuffer(result) || result.length < 128) {
      throw new Error('node-id3 did not return a tagged buffer');
    }
    if (result.subarray(0, 3).toString('latin1') !== 'ID3') {
      throw new Error('Tagged file is missing an ID3v2 header');
    }
    buffer = result;
    tagged = true;
  } catch (error) {
    console.warn('[download] ID3 tagging failed; serving untagged audio:', error instanceof Error ? error.message : error);
    tagged = false;
    coverEmbedded = false;
    lyricsEmbedded = false;
  }

  return {
    buffer,
    mime: 'audio/mpeg',
    ext: 'mp3',
    fileName: `${sanitizeDownloadName(`${title} - ${artist}`)}.mp3`,
    tagged,
    coverEmbedded,
    lyricsEmbedded,
  };
}
