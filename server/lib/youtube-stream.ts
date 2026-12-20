/**
 * Progressive MP4 stream resolution for YouTube music videos.
 *
 * The native <video> player in the full-screen player prefers a directly
 * playable progressive MP4 (audio + video in one file) proxied by the API
 * server with Range support, and only falls back to the YouTube embed
 * iframe when no such format exists.
 */

import { Ytdl, type VideoFormat } from '@distube/ytdl-core';

export type { VideoFormat };

const ytdl = new Ytdl();

interface CachedFormat {
  format: VideoFormat;
  expiresAt: number;
}

const CACHE_TTL_MS = 3 * 60 * 1000;
const cache = new Map<string, CachedFormat>();
const audioCache = new Map<string, { result: YtAudioStream; expiresAt: number }>();

export interface YtAudioStream {
  format: VideoFormat;
  url: string;
  contentType: string;
  ext: string;
}

/**
 * Picks a directly playable progressive MP4 format (audio + video in one
 * file, with a resolved direct URL). Classic itag 22/18 win when present;
 * otherwise the highest-quality MP4 at or below 720p is used to keep
 * proxied bandwidth reasonable.
 */
export function pickProgressiveMp4(formats: readonly VideoFormat[]): VideoFormat | null {
  const candidates = formats.filter(
    (format) =>
      format.hasAudio &&
      format.hasVideo &&
      !format.isHLS &&
      !format.isDrc &&
      !format.isOtf &&
      !format.isDrm &&
      format.container === 'mp4' &&
      Boolean(format.url),
  );
  if (candidates.length === 0) return null;
  const classic = candidates.find((format) => format.itag === 22 || format.itag === 18);
  if (classic) return classic;
  const ranked = candidates
    .filter((format) => (format.height ?? 720) <= 720)
    .sort((a, b) => (b.height ?? 0) - (a.height ?? 0));
  return ranked[0] ?? null;
}

/** Resolves a progressive MP4 format for a video id, caching the choice for a few minutes. */
export async function resolveProgressiveMp4(videoId: string): Promise<VideoFormat | null> {
  const hit = cache.get(videoId);
  if (hit && hit.expiresAt > Date.now()) return hit.format;
  const info = await ytdl.getInfo(videoId);
  const format = pickProgressiveMp4(info.formats);
  if (format) {
    cache.set(videoId, { format, expiresAt: Date.now() + CACHE_TTL_MS });
    if (cache.size > 200) cache.clear();
  }
  return format;
}

/**
 * Picks the best audio-only format for the <audio> element. Most modern
 * videos no longer ship a progressive audio+video MP4, but audio-only
 * m4a/webm formats are (almost) always available, so they are the
 * reliable path for keyless YouTube audio streaming.
 */
export function pickAudioOnly(formats: readonly VideoFormat[]): VideoFormat | null {
  const candidates = formats.filter(
    (format) =>
      format.hasAudio &&
      !format.hasVideo &&
      !format.isHLS &&
      !format.isDrc &&
      !format.isOtf &&
      !format.isDrm &&
      Boolean(format.url),
  );
  if (candidates.length === 0) return null;
  const ranked = [...candidates].sort((a, b) => {
    const aMp4 = a.container === 'mp4' ? 0 : 1;
    const bMp4 = b.container === 'mp4' ? 0 : 1;
    if (aMp4 !== bMp4) return aMp4 - bMp4; // prefer m4a (audio/mp4) over webm/opus
    return (b.audioBitrate ?? 0) - (a.audioBitrate ?? 0);
  });
  return ranked[0] ?? null;
}

/** Resolves an audio-only stream (m4a preferred, webm fallback) with a short cache. */
export async function resolveAudioStream(videoId: string): Promise<YtAudioStream> {
  const hit = audioCache.get(videoId);
  if (hit && hit.expiresAt > Date.now()) return hit.result;
  const info = await ytdl.getInfo(videoId);
  const format = pickAudioOnly(info.formats);
  if (!format?.url) {
    throw new Error('No audio-only stream is available for this YouTube video');
  }
  const isWebm = format.container === 'webm';
  const result: YtAudioStream = {
    format,
    url: format.url,
    contentType: isWebm ? 'audio/webm' : 'audio/mp4',
    ext: isWebm ? 'webm' : 'm4a',
  };
  audioCache.set(videoId, { result, expiresAt: Date.now() + CACHE_TTL_MS });
  if (audioCache.size > 200) audioCache.clear();
  return result;
}
