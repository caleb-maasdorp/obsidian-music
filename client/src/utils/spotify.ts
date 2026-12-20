/**
 * Spotify library recovery.
 *
 * It requests nothing from Spotify: it accepts a user-supplied export of their own
 * library - an Exportify CSV (https://exportify.net) or a generic JSON export - and
 * turns it into a set of "wanted" entries. Entries are then matched against
 * SoundCloud, Audiomack and YouTube (with iTunes metadata enrichment) so the
 * playlist can be rebuilt.
 */

import type { SpotifyEntry } from '../types';

function stripBom(text: string): string {
  return text.replace(/^\uFEFF/, '');
}

/** RFC 4180-style CSV parser (quoted fields, escaped quotes, CRLF/LF). */
export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  const input = stripBom(text);
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && input[i + 1] === '\n') i += 1;
      row.push(field);
      field = '';
      if (row.some((cell) => cell.trim() !== '')) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }

  if (field !== '' || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.trim() !== '')) rows.push(row);
  }
  return rows;
}

function asText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return String(value);
  return '';
}

function artistFromJson(raw: Record<string, unknown>): string {
  const direct = asText(raw['Artist Name(s)']) || asText(raw['Artist Name']) || asText(raw.artist) || asText(raw.artists);
  if (direct) return direct;
  const list = raw.artists;
  if (Array.isArray(list)) {
    return list
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') return asText((item as Record<string, unknown>).name);
        return '';
      })
      .filter(Boolean)
      .join(', ');
  }
  return '';
}

function albumFromJson(raw: Record<string, unknown>): string {
  const album = raw.album;
  if (album && typeof album === 'object') return asText((album as Record<string, unknown>).name);
  return asText(album) || asText(raw['Album Name']) || asText(raw.albumName);
}

function parseJsonExport(text: string): SpotifyEntry[] {
  let data: unknown;
  try {
    data = JSON.parse(text) as unknown;
  } catch {
    throw new Error('The file is not valid JSON.');
  }

  let list: unknown[] | null = null;
  if (Array.isArray(data)) {
    list = data;
  } else if (data && typeof data === 'object') {
    const record = data as Record<string, unknown>;
    const candidates = [record.tracks, record.items, record.songs, record.entries];
    for (const candidate of candidates) {
      if (Array.isArray(candidate)) {
        list = candidate;
        break;
      }
    }
    if (!list && record.playlist && typeof record.playlist === 'object') {
      const nested = (record.playlist as Record<string, unknown>).tracks;
      if (Array.isArray(nested)) list = nested;
    }
  }
  if (!list) {
    throw new Error('No track list found in the JSON file. Expected an array or a "tracks" property.');
  }

  const entries: SpotifyEntry[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const outer = item as Record<string, unknown>;
    const raw = outer.track && typeof outer.track === 'object' ? (outer.track as Record<string, unknown>) : outer;
    const title =
      asText(raw['Track Name']) || asText(raw.title) || asText(raw.name) || asText(raw.trackName) || asText(raw.song);
    const artist = artistFromJson(raw);
    if (!title || !artist) continue;
    const key = `${title.toLowerCase()}|${artist.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ title, artist, album: albumFromJson(raw) || undefined });
  }
  return entries;
}

function findColumn(headers: string[], candidates: string[]): number {
  const normalized = headers.map((header) => header.trim().toLowerCase());
  for (const candidate of candidates) {
    const exact = normalized.indexOf(candidate);
    if (exact >= 0) return exact;
  }
  for (const candidate of candidates) {
    const partial = normalized.findIndex((header) => header.includes(candidate));
    if (partial >= 0) return partial;
  }
  return -1;
}

function parseCsvExport(text: string): SpotifyEntry[] {
  const rows = parseCsvRows(text);
  if (rows.length === 0) throw new Error('The CSV file is empty.');
  const headers = rows[0];

  const titleIndex = findColumn(headers, ['track name', 'title', 'name', 'song', 'track']);
  const artistIndex = findColumn(headers, ['artist name(s)', 'artist name', 'artists', 'artist(s)', 'artist']);
  const albumIndex = findColumn(headers, ['album name', 'album']);

  if (titleIndex < 0 || artistIndex < 0) {
    throw new Error(
      'Could not find the "Track Name" and "Artist Name(s)" columns. Export your playlist from Exportify (exportify.net) and upload that CSV.',
    );
  }

  const entries: SpotifyEntry[] = [];
  const seen = new Set<string>();
  for (let rowIndex = 1; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex];
    const title = (row[titleIndex] ?? '').trim();
    const artist = (row[artistIndex] ?? '').trim();
    if (!title || !artist) continue;
    const key = `${title.toLowerCase()}|${artist.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const album = albumIndex >= 0 ? (row[albumIndex] ?? '').trim() : '';
    entries.push({ title, artist, album: album || undefined });
  }
  return entries;
}

/**
 * Parses an Exportify CSV or generic JSON export into deduplicated Spotify entries.
 * Throws an Error with a user-facing message when the file cannot be understood.
 */
export function parseSpotifyExport(text: string, fileName = ''): SpotifyEntry[] {
  const content = stripBom(text).trim();
  if (!content) throw new Error('The file is empty.');

  const looksLikeJson = content.startsWith('[') || content.startsWith('{') || /\.json$/i.test(fileName);
  const entries = looksLikeJson ? parseJsonExport(content) : parseCsvExport(content);
  if (entries.length === 0) {
    throw new Error('No tracks with both a title and an artist were found in the file.');
  }
  return entries;
}
