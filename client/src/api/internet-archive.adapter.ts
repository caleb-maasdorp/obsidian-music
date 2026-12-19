/**
 * Internet Archive audio search adapter.
 * 1. advancedsearch.php -> identifiers matching the query
 * 2. metadata/{identifier} -> first playable audio file for each item
 * Both calls are routed through the Obsidian API server proxy (archive.org is JSON, CORS-friendly,
 * the proxy also lets the range-aware streaming endpoint serve the audio itself later).
 */

import type { SearchResults, Track } from '../types';
import { apiJson, proxyUrl } from './base';

interface IaSearchDoc {
  identifier: string;
  title?: string | string[];
  creator?: string | string[];
  year?: string | number;
  date?: string;
  genre?: string | string[];
}

interface IaSearchResponse {
  response?: {
    numFound?: number;
    docs?: IaSearchDoc[];
  };
}

interface IaMetadataFile {
  name?: string;
  format?: string;
  length?: string;
  title?: string;
  track?: string;
  artist?: string;
  album?: string;
}

interface IaMetadataResponse {
  metadata?: {
    title?: string | string[];
    creator?: string | string[];
    date?: string;
    year?: string | number;
    genre?: string | string[];
    licenseurl?: string;
  };
  files?: IaMetadataFile[];
}

function firstString(value: unknown): string {
  if (Array.isArray(value)) return firstString(value[0]);
  return typeof value === 'string' ? value.trim() : '';
}

function parseIaLength(length: string | undefined): number {
  if (!length) return 0;
  if (length.includes(':')) {
    return length.split(':').reduce((total, part) => total * 60 + (Number.parseFloat(part) || 0), 0);
  }
  const value = Number.parseFloat(length);
  return Number.isFinite(value) ? value : 0;
}

function parseYearFrom(value: unknown): number | undefined {
  const match = firstString(value).match(/\d{4}/);
  if (!match) return undefined;
  const year = Number(match[0]);
  return year >= 1800 && year <= 2200 ? year : undefined;
}

function pickAudioFile(files: IaMetadataFile[] | undefined): IaMetadataFile | null {
  if (!files || files.length === 0) return null;
  const withNames = files.filter((file) => typeof file.name === 'string' && file.name.length > 0);
  // Prefer MP3 (widest browser support + ID3 tagging), then other playable codecs.
  const mp3 = withNames.find((file) => /\.mp3$/i.test(file.name ?? ''));
  if (mp3) return mp3;
  return withNames.find((file) => /\.(m4a|ogg|oga|opus)$/i.test(file.name ?? '')) ?? null;
}

async function resolveDoc(doc: IaSearchDoc): Promise<Track | null> {
  let meta: IaMetadataResponse | null = null;
  try {
    const metadataUrl = `https://archive.org/metadata/${encodeURIComponent(doc.identifier)}`;
    meta = await apiJson<IaMetadataResponse>(`/api/proxy?url=${encodeURIComponent(metadataUrl)}`, {
      timeoutMs: 15000,
    });
  } catch {
    return null;
  }

  const file = pickAudioFile(meta?.files);
  if (!file || !file.name) return null;

  const metadata = meta?.metadata ?? {};
  const title = file.title?.trim() || firstString(metadata.title) || firstString(doc.title) || 'Untitled';
  const artist =
    file.artist?.trim() || firstString(metadata.creator) || firstString(doc.creator) || 'Internet Archive';
  const album = file.album?.trim() || firstString(metadata.title) || firstString(doc.title) || 'Internet Archive';
  const duration = parseIaLength(file.length) || parseIaLength(file.format?.match(/\d+/)?.[0]);
  const year = parseYearFrom(metadata.date) ?? parseYearFrom(metadata.year) ?? parseYearFrom(doc.year) ?? parseYearFrom(doc.date);
  const trackNumber = file.track ? Number.parseInt(file.track, 10) || undefined : undefined;
  const genre = firstString(doc.genre) || firstString(metadata.genre) || undefined;
  const encodedName = file.name.split('/').map(encodeURIComponent).join('/');

  return {
    id: `ia:${doc.identifier}:${file.name}`,
    title,
    artist,
    album,
    duration,
    trackNumber,
    year,
    genre,
    coverArt: `https://archive.org/services/img/${encodeURIComponent(doc.identifier)}`,
    audioUrl: `https://archive.org/download/${encodeURIComponent(doc.identifier)}/${encodedName}`,
    source: 'internet-archive',
    sourceId: `${doc.identifier}/${file.name}`,
    license: firstString(metadata.licenseurl) || undefined,
    shareUrl: `https://archive.org/details/${encodeURIComponent(doc.identifier)}`,
    addedAt: Date.now(),
  };
}

export async function searchInternetArchive(query: string, page = 1, limit = 10): Promise<SearchResults> {
  const trimmed = query.trim();
  const q = `${trimmed ? `(${trimmed}) AND ` : ''}mediatype:(audio)`;

  const params = new URLSearchParams();
  params.set('q', q);
  for (const field of ['identifier', 'title', 'creator', 'year', 'date', 'genre']) {
    params.append('fl[]', field);
  }
  params.set('rows', String(limit));
  params.set('page', String(page));
  params.set('output', 'json');
  params.append('sort[]', 'downloads desc');

  const searchUrl = `https://archive.org/advancedsearch.php?${params.toString()}`;
  const search = await apiJson<IaSearchResponse>(`/api/proxy?url=${encodeURIComponent(searchUrl)}`, {
    timeoutMs: 20000,
  });

  const docs = (search.response?.docs ?? []).filter((doc) => doc && doc.identifier);
  const settled = await Promise.allSettled(docs.map((doc) => resolveDoc(doc)));
  const tracks: Track[] = [];
  for (const result of settled) {
    if (result.status === 'fulfilled' && result.value) tracks.push(result.value);
  }

  const total = search.response?.numFound ?? tracks.length;
  return {
    tracks,
    total,
    page,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}

/** Public streaming URL helper (audio playback & offline caching go through /api/proxy). */
export function internetArchiveStreamUrl(track: Track): string | null {
  return track.audioUrl ? proxyUrl(track.audioUrl) : null;
}
