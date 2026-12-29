/**
 * Shared server helpers used by the catalog modules.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Browser-like UA for public web catalog endpoints (SoundCloud, Audiomack, YouTube, LRCLIB). */
export const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** Locates a writable data directory (serverless platforms only allow writes to tmp). */
export function resolveDataDir(): string {
  const configured = (process.env.OBSIDIAN_DATA_DIR || '').trim();
  if (configured) return configured;

  const serverless = Boolean(
    process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.NETLIFY,
  );
  if (serverless) return path.join(os.tmpdir(), 'obsidian-music-data');

  const candidates = [
    path.resolve(__dirname, '..', 'data'),
    path.resolve(__dirname, '..', '..', 'data'),
    path.resolve(process.cwd(), 'data'),
    path.resolve(process.cwd(), 'server', 'data'),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // Try the next candidate.
    }
  }
  return path.resolve(__dirname, '..', 'data');
}

export function queryString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export async function readJson(response: globalThis.Response): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export async function readJsonSafe<T>(response: globalThis.Response): Promise<T | null> {
  return (await readJson(response)) as T | null;
}

export function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenize(value: string): string[] {
  return normalizeText(value)
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 1);
}

export function stripHtml(value: string): string {
  return value
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function titleCase(value: string): string {
  return value.replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

/** Deterministic 32-bit string hash (FNV-1a). */
export function hashString(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Runs an async mapper with bounded concurrency, preserving input order. */
export async function mapLimit<T, R>(items: T[], limit: number, mapper: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await mapper(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * Track shape consumed by the Obsidian client. Returned by SoundCloud,
 * Audiomack, YouTube and AI playlist endpoints.
 */
export interface ClientTrack {
  id: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  coverArt: string;
  audioUrl: string;
  /** Playable stream path (used by the YouTube audio-stream proxy). */
  streamUrl?: string;
  source: 'soundcloud' | 'audiomack' | 'youtube' | 'internet-archive' | 'subsonic' | 'navidrome' | 'local-device';
  sourceId?: string;
  genre?: string;
  /** Full SoundCloud tag list (SoundCloud tracks only). */
  tags?: string[];
  /** Original uploader / artist display name. */
  uploader?: string;
  /** Resolved artist avatar URL (SoundCloud user avatar), when available. */
  artistAvatar?: string;
  /** 500x500 artwork URL. */
  artworkUrl?: string;
  /** Public track page URL. */
  permalinkUrl?: string;
  year?: number;
  license?: string;
  shareUrl?: string;
  addedAt: number;
}
