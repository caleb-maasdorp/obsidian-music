/**
 * Tagged download helpers: fetch audio + cover art, embed ID3v2.3 metadata
 * (title, artist, album, year, genre, track number, cover JPEG/PNG, lyrics)
 * with node-id3, and build attachment headers.
 */

import NodeID3 from 'node-id3';
import { USER_AGENT } from './common.ts';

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
  if (mime.includes('ogg') || mime.includes('opus') || looksOgg) return { mime: 'audio/ogg', ext: 'ogg', isMp3: false };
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
 * Transcodes non-MP3 audio (m4a, mp4, aac, webm, opus) to 320kbps MP3
 * using ffmpeg-static. Returns a Buffer containing the MP3 audio.
 * Falls back to returning the original buffer if transcoding fails.
 */
export async function transcodeToMp3(buffer: Buffer): Promise<Buffer> {
  const ffmpegPath = require('ffmpeg-static');
  const { spawn } = require('child_process');
  const { tmpdir } = require('os');
  const path = require('path');
  const fs = require('fs');

  const inputPath = path.join(tmpdir(), `obsidian-input-${Date.now()}${getExtensionFromMime(buffer)}.bin`);
  const outputPath = path.join(tmpdir(), `obsidian-output-${Date.now()}.mp3`);

  return new Promise((resolve, reject) => {
    // Write input buffer to temp file
    fs.writeFile(inputPath, buffer, (writeErr: any) => {
      if (writeErr) {
        // Fall back to original buffer
        resolve(buffer);
        return;
      }

      // Spawn ffmpeg process
      const ffmpeg = spawn(ffmpegPath, [
        '-y',           // Overwrite output file
        '-i', inputPath,
        '-vn',          // No video
        '-acodec', 'libmp3lame',
        '-b:a', '320k',
        '-f', 'mp3',
        outputPath,
      ], { stdio: ['ignore', 'ignore', 'pipe'] });

      ffmpeg.on('error', (err: any) => {
        // Clean up temp files and fall back
        fs.unlinkSync(inputPath);
        resolve(buffer);
      });

      ffmpeg.on('close', (code: any) => {
        try {
          // Clean up input file
          fs.unlinkSync(inputPath);

          if (code === 0 && fs.existsSync(outputPath)) {
            const mp3Buffer = fs.readFileSync(outputPath);
            fs.unlinkSync(outputPath);
            resolve(mp3Buffer);
          } else {
            // Fall back to original buffer
            resolve(buffer);
          }
        } catch {
          resolve(buffer);
        }
      });
    });
  });
}

/** Infers file extension from MIME type for temp file creation. */
function getExtensionFromMime(buffer: Buffer): string {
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
    buffer = await transcodeToMp3(buffer);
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
    mime: tagged ? 'audio/mpeg' : mime,
    ext: tagged ? 'mp3' : ext,
    fileName: tagged ? `${sanitizeDownloadName(`${title} - ${artist}`)}.mp3` : `${sanitizeDownloadName(`${title} - ${artist}`)}.${ext}`,
    tagged,
    coverEmbedded,
    lyricsEmbedded,
  };
}
