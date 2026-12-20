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
