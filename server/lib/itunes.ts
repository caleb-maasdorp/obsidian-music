/**
 * Apple iTunes Search API helpers: official studio metadata + 1000x1000 cover
 * art, plus artist/album discovery for the Home shelves.
 */

import { normalizeText } from './common.ts';

const ITUNES_SEARCH = 'https://itunes.apple.com/search';
const ITUNES_LOOKUP = 'https://itunes.apple.com/lookup';

/** Standard browser headers so Apple's edge does not reject requests with HTTP 403. */
const APPLE_BROWSER_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json',
  'Accept-Language': 'en-US,en;q=0.9',
};

/** In-memory TTL cache for Apple Music / iTunes lookup + search responses (30 minutes). */
const ITUNES_CACHE_TTL_MS = 30 * 60 * 1000;
const ITUNES_CACHE_MAX_ENTRIES = 600;
const itunesResponseCache = new Map<string, { at: number; rows: Record<string, unknown>[] }>();
const itunesInFlight = new Map<string, Promise<Record<string, unknown>[]>>();

function pruneItunesCache(): void {
  if (itunesResponseCache.size <= ITUNES_CACHE_MAX_ENTRIES) return;
  const oldest = itunesResponseCache.keys().next().value;
  if (oldest !== undefined) itunesResponseCache.delete(oldest);
}

export interface ItunesTrack {
  trackId: number;
  title: string;
  artist: string;
  album: string;
  releaseDate?: string;
  year?: number;
  trackTimeMillis?: number;
  genre?: string;
  trackNumber?: number;
  discNumber?: number;
  artworkUrl100: string;
  artworkFull: string;
  previewUrl?: string;
  shareUrl?: string;
}

export interface ItunesArtist {
  id: number;
  name: string;
  genre: string;
  coverArt: string;
  /** Resolved artist portrait (SoundCloud avatar or top iTunes album cover). */
  avatarUrl?: string;
  shareUrl: string;
}

export interface ItunesAlbum {
  id: number;
  title: string;
  artist: string;
  genre: string;
  year?: number;
  releaseDate?: string;
  copyright?: string;
  trackCount: number;
  coverArt: string;
  shareUrl: string;
}

export interface ItunesAlbumDetails {
  album: ItunesAlbum;
  tracks: ItunesTrack[];
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asNumber(value: unknown): number | undefined {
  const parsed = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''));
  return Number.isFinite(parsed) ? parsed : undefined;
}

function upgradeArtwork(url: string): { artworkUrl100: string; artworkFull: string } {
  const artworkUrl100 = asString(url);
  const artworkFull = artworkUrl100 ? artworkUrl100.replace('100x100', '1000x1000') : '';
  return { artworkUrl100, artworkFull };
}

function normalizeTrack(raw: unknown): ItunesTrack | null {
  const item = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  if (item.wrapperType && item.wrapperType !== 'track') return null;
  const title = asString(item.trackName) || asString(item.collectionName);
  const artist = asString(item.artistName);
  if (!title || !artist) return null;
  const trackId = asNumber(item.trackId) ?? asNumber(item.collectionId) ?? 0;
  const releaseDate = asString(item.releaseDate);
  const year = releaseDate ? Number.parseInt(releaseDate.slice(0, 4), 10) : undefined;
  const artwork = upgradeArtwork(asString(item.artworkUrl100) || asString(item.artworkUrl60));
  return {
    trackId,
    title,
    artist,
    album: asString(item.collectionName),
    releaseDate: releaseDate || undefined,
    year: year && Number.isFinite(year) ? year : undefined,
    trackTimeMillis: asNumber(item.trackTimeMillis),
    genre: asString(item.primaryGenreName) || undefined,
    trackNumber: asNumber(item.trackNumber),
    discNumber: asNumber(item.discNumber),
    artworkUrl100: artwork.artworkUrl100,
    artworkFull: artwork.artworkFull,
    previewUrl: asString(item.previewUrl) || undefined,
    shareUrl: asString(item.trackViewUrl) || asString(item.collectionViewUrl) || undefined,
  };
}

function normalizeArtist(row: Record<string, unknown>): ItunesArtist | null {
  const id = asNumber(row.artistId) ?? asNumber(row.collectionId);
  const name = asString(row.artistName);
  if (!id || !name) return null;
  return {
    id,
    name,
    genre: asString(row.primaryGenreName),
    coverArt: asString(row.artworkUrl100) ? upgradeArtwork(asString(row.artworkUrl100)).artworkFull : '',
    avatarUrl: '',
    shareUrl: asString(row.artistLinkUrl),
  };
}

async function fetchItunesRows(url: string): Promise<Record<string, unknown>[]> {
  const response = await fetch(url, {
    headers: APPLE_BROWSER_HEADERS,
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error(`iTunes API responded with HTTP ${response.status}`);
  const data = (await response.json()) as { results?: unknown[] };
  return Array.isArray(data.results)
    ? data.results.map((item) => (item && typeof item === 'object' ? (item as Record<string, unknown>) : {}))
    : [];
}

/** Cached Apple request: reuses responses for 30 minutes and dedupes concurrent calls. */
async function itunesFetch(url: string): Promise<Record<string, unknown>[]> {
  const now = Date.now();
  const cached = itunesResponseCache.get(url);
  if (cached) {
    if (now - cached.at < ITUNES_CACHE_TTL_MS) return cached.rows;
    itunesResponseCache.delete(url);
  }
  const pending = itunesInFlight.get(url);
  if (pending) return pending;
  const request = fetchItunesRows(url)
    .then((rows) => {
      itunesResponseCache.delete(url);
      itunesResponseCache.set(url, { at: Date.now(), rows });
      pruneItunesCache();
      return rows;
    })
    .finally(() => {
      itunesInFlight.delete(url);
    });
  itunesInFlight.set(url, request);
  return request;
}

/** Clears the in-memory Apple response cache (exposed for tests / manual resets). */
export function clearItunesCache(): void {
  itunesResponseCache.clear();
  itunesInFlight.clear();
}

export async function itunesSearchTracks(term: string, limit = 10): Promise<ItunesTrack[]> {
  const safeLimit = Math.min(50, Math.max(1, Math.floor(limit) || 10));
  const url = `${ITUNES_SEARCH}?term=${encodeURIComponent(term)}&limit=${safeLimit}&entity=musicTrack`;
  const rows = await itunesFetch(url);
  return rows.map(normalizeTrack).filter((track): track is ItunesTrack => Boolean(track));
}

/** Picks the most likely official studio match for an artist + title. */
export async function findBestItunesTrack(
  artist: string,
  title: string,
  album = '',
): Promise<ItunesTrack | null> {
  const term = `${artist} ${title}`.trim();
  if (!term) return null;
  let tracks: ItunesTrack[];
  try {
    tracks = await itunesSearchTracks(term, 8);
  } catch {
    return null;
  }
  if (tracks.length === 0) return null;
  const wantedTitle = normalizeText(title);
  const wantedArtist = normalizeText(artist);
  const wantedAlbum = normalizeText(album);
  const scored = tracks
    .map((track) => {
      const candidateTitle = normalizeText(track.title);
      const candidateArtist = normalizeText(track.artist);
      const titleMatches =
        Boolean(wantedTitle) && (candidateTitle === wantedTitle || candidateTitle.includes(wantedTitle) || wantedTitle.includes(candidateTitle));
      const artistMatches =
        Boolean(wantedArtist) && (candidateArtist === wantedArtist || candidateArtist.includes(wantedArtist) || wantedArtist.includes(candidateArtist));
      let score = 0;
      if (candidateTitle === wantedTitle) score += 8;
      else if (titleMatches) score += 4;
      if (candidateArtist === wantedArtist) score += 6;
      else if (artistMatches) score += 3;
      if (wantedAlbum && normalizeText(track.album).includes(wantedAlbum)) score += 2;
      return { track, score, titleMatches, artistMatches };
    })
    // Reject unrelated filler results that Apple returns when the exact song is absent.
    .filter((item) => item.titleMatches && item.artistMatches);
  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.score >= 7 ? scored[0].track : null;
}

export async function itunesSearchArtists(term: string, limit = 6): Promise<ItunesArtist[]> {
  const safeLimit = Math.min(25, Math.max(1, Math.floor(limit) || 6));
  const rows = await itunesFetch(`${ITUNES_SEARCH}?term=${encodeURIComponent(term)}&limit=${safeLimit}&entity=musicArtist`);
  const artists: ItunesArtist[] = [];
  for (const row of rows) {
    const artist = normalizeArtist(row);
    if (artist) artists.push(artist);
  }
  return artists;
}

/** Looks up an artist row by Apple Music artist id. */
export async function itunesArtistById(artistId: number): Promise<ItunesArtist | null> {
  if (!Number.isFinite(artistId) && !artistId) return null;
  const rows = await itunesFetch(`${ITUNES_LOOKUP}?id=${encodeURIComponent(String(artistId))}&entity=musicArtist`);
  for (const row of rows) {
    const artist = normalizeArtist(row);
    if (artist && artist.id === artistId) return artist;
  }
  const first = rows.map(normalizeArtist).find((artist): artist is ItunesArtist => Boolean(artist));
  return first ?? null;
}

function normalizeAlbum(row: Record<string, unknown>): ItunesAlbum | null {
  if (row.wrapperType && row.wrapperType !== 'collection') return null;
  const id = asNumber(row.collectionId);
  const title = asString(row.collectionName);
  const artist = asString(row.artistName);
  if (!id || !title || !artist) return null;
  const releaseDate = asString(row.releaseDate);
  const year = releaseDate ? Number.parseInt(releaseDate.slice(0, 4), 10) : undefined;
  return {
    id,
    title,
    artist,
    genre: asString(row.primaryGenreName),
    year: year && Number.isFinite(year) ? year : undefined,
    releaseDate: releaseDate || undefined,
    copyright: asString(row.copyright) || undefined,
    trackCount: asNumber(row.trackCount) ?? 0,
    coverArt: upgradeArtwork(asString(row.artworkUrl100) || asString(row.artworkUrl60)).artworkFull,
    shareUrl: asString(row.collectionViewUrl),
  };
}

export async function itunesSearchAlbums(term: string, limit = 6): Promise<ItunesAlbum[]> {
  const safeLimit = Math.min(50, Math.max(1, Math.floor(limit) || 6));
  const rows = await itunesFetch(`${ITUNES_SEARCH}?term=${encodeURIComponent(term)}&limit=${safeLimit}&entity=album`);
  return rows.map(normalizeAlbum).filter((album): album is ItunesAlbum => Boolean(album));
}

/** Looks up an artist's albums and returns the most recent releases first. */
export async function itunesArtistAlbums(artistName: string, limit = 12): Promise<ItunesAlbum[]> {
  const artists = await itunesSearchArtists(artistName, 1);
  const artist = artists[0];
  if (!artist) return [];
  const rows = await itunesFetch(`${ITUNES_LOOKUP}?id=${artist.id}&entity=album&limit=50`);
  const albums = rows.map(normalizeAlbum).filter((album): album is ItunesAlbum => Boolean(album));
  albums.sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
  return albums.slice(0, limit);
}

/** Home discovery: new releases from followed artists (iTunes lookup). */
export async function newReleasesForArtists(artists: string[], limit = 12): Promise<ItunesAlbum[]> {
  const seeds = Array.from(new Set(artists.map((name) => name.trim()).filter(Boolean))).slice(0, 5);
  if (seeds.length === 0) return [];
  const batches = await Promise.all(
    seeds.map(async (name) => {
      try {
        const albums = await itunesArtistAlbums(name, 6);
        return albums.filter((album) => (album.year ?? 0) >= new Date().getFullYear() - 1);
      } catch {
        return [] as ItunesAlbum[];
      }
    }),
  );
  const seen = new Set<number>();
  const merged: ItunesAlbum[] = [];
  const maxLen = Math.max(0, ...batches.map((batch) => batch.length));
  for (let index = 0; index < maxLen && merged.length < limit; index += 1) {
    for (const batch of batches) {
      const album = batch[index];
      if (!album || seen.has(album.id)) continue;
      seen.add(album.id);
      merged.push(album);
      if (merged.length >= limit) break;
    }
  }
  return merged;
}

/** Home discovery: recommends artists + albums matching taste seeds. */
export async function recommendationsForSeeds(
  seeds: string[],
  excludeArtists: string[] = [],
): Promise<{ artists: ItunesArtist[]; albums: ItunesAlbum[] }> {
  const cleanSeeds = Array.from(new Set(seeds.map((seed) => seed.trim()).filter(Boolean))).slice(0, 4);
  const fallbackSeeds = ['underground rap', 'indie', 'alternative r&b'];
  const activeSeeds = cleanSeeds.length > 0 ? cleanSeeds : fallbackSeeds;
  const excluded = new Set(excludeArtists.map((name) => normalizeText(name)));
  const artistBatches = await Promise.all(
    activeSeeds.map((seed) => itunesSearchArtists(seed, 8).catch(() => [] as ItunesArtist[])),
  );
  const albumBatches = await Promise.all(
    activeSeeds.map((seed) => itunesSearchAlbums(seed, 8).catch(() => [] as ItunesAlbum[])),
  );
  const seenArtists = new Set<number>();
  const artists: ItunesArtist[] = [];
  const maxArtistLen = Math.max(0, ...artistBatches.map((batch) => batch.length));
  for (let index = 0; index < maxArtistLen && artists.length < 8; index += 1) {
    for (const batch of artistBatches) {
      const artist = batch[index];
      if (!artist || seenArtists.has(artist.id) || excluded.has(normalizeText(artist.name))) continue;
      seenArtists.add(artist.id);
      artists.push(artist);
      if (artists.length >= 8) break;
    }
  }
  const seenAlbums = new Set<number>();
  const albums: ItunesAlbum[] = [];
  const maxAlbumLen = Math.max(0, ...albumBatches.map((batch) => batch.length));
  for (let index = 0; index < maxAlbumLen && albums.length < 8; index += 1) {
    for (const batch of albumBatches) {
      const album = batch[index];
      if (!album || seenAlbums.has(album.id) || excluded.has(normalizeText(album.artist))) continue;
      if (album.year && album.year < new Date().getFullYear() - 4) continue;
      seenAlbums.add(album.id);
      albums.push(album);
      if (albums.length >= 8) break;
    }
  }
  return { artists, albums };
}

/** Looks up an artist's catalog albums by Apple Music artist id. */
export async function itunesArtistAlbumsById(artistId: number, limit = 12): Promise<ItunesAlbum[]> {
  if (!Number.isFinite(artistId) && !artistId) return [];
  const rows = await itunesFetch(`${ITUNES_LOOKUP}?id=${encodeURIComponent(String(artistId))}&entity=album&limit=50`);
  const albums = rows.map(normalizeAlbum).filter((album): album is ItunesAlbum => Boolean(album));
  albums.sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
  return albums.slice(0, Math.max(1, Math.min(30, limit)));
}

/** Resolves an artist's top songs (lookup by id, falling back to search). */
export async function itunesArtistTopTracks(artistId: number | undefined, artistName: string, limit = 10): Promise<ItunesTrack[]> {
  const safeLimit = Math.max(1, Math.min(20, limit));
  let tracks: ItunesTrack[] = [];
  if (artistId) {
    try {
      const rows = await itunesFetch(`${ITUNES_LOOKUP}?id=${encodeURIComponent(String(artistId))}&entity=song&limit=50`);
      tracks = rows.map(normalizeTrack).filter((track): track is ItunesTrack => Boolean(track));
    } catch {
      tracks = [];
    }
  }
  if (tracks.length === 0 && artistName.trim()) {
    try {
      tracks = await itunesSearchTracks(artistName, 30);
    } catch {
      tracks = [];
    }
  }
  const wantedArtist = normalizeText(artistName);
  const matches = wantedArtist
    ? tracks.filter((track) => {
        const candidate = normalizeText(track.artist);
        return candidate === wantedArtist || candidate.includes(wantedArtist) || wantedArtist.includes(candidate);
      })
    : tracks;
  const pool = matches.length >= 3 ? matches : tracks;
  const seen = new Set<string>();
  const top: ItunesTrack[] = [];
  for (const track of pool) {
    const key = normalizeText(track.title);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    top.push(track);
    if (top.length >= safeLimit) break;
  }
  return top;
}

/** Related catalog artists seeded from the artist's genre. */
export async function itunesRelatedArtists(artistName: string, genre: string, limit = 6): Promise<ItunesArtist[]> {
  const wanted = normalizeText(artistName);
  const seeds = [genre.trim(), 'underground hip hop', 'indie alternative'].filter(Boolean);
  const batches = await Promise.all(
    seeds.slice(0, 2).map((seed) => itunesSearchArtists(seed, 20).catch(() => [] as ItunesArtist[])),
  );
  const seen = new Set<string>();
  const related: ItunesArtist[] = [];
  const maxLen = Math.max(0, ...batches.map((batch) => batch.length));
  for (let index = 0; index < maxLen && related.length < limit; index += 1) {
    for (const batch of batches) {
      const artist = batch[index];
      if (!artist) continue;
      const key = normalizeText(artist.name);
      if (!key || seen.has(key) || key === wanted || (wanted && (key.includes(wanted) || wanted.includes(key)))) continue;
      seen.add(key);
      related.push(artist);
      if (related.length >= limit) break;
    }
  }
  return related;
}

/** Full Apple Music album lookup: 1000x1000 cover + ordered full tracklist. */
export async function itunesAlbumDetails(
  albumId: number,
  fallbackArtist = '',
  fallbackTitle = '',
): Promise<ItunesAlbumDetails | null> {
  if (!Number.isFinite(albumId) && !albumId) return null;
  const rows = await itunesFetch(`${ITUNES_LOOKUP}?id=${encodeURIComponent(String(albumId))}&entity=song&limit=80`);
  const tracks = rows
    .map(normalizeTrack)
    .filter((track): track is ItunesTrack => Boolean(track))
    .sort((a, b) => (a.discNumber ?? 1) - (b.discNumber ?? 1) || (a.trackNumber ?? 0) - (b.trackNumber ?? 0));
  if (tracks.length === 0) return null;
  const metaRow =
    rows.find((row) => asNumber(row.collectionId) === albumId) ?? rows.find((row) => row.wrapperType === 'track') ?? rows[0] ?? {};
  const releaseDate = asString(metaRow.releaseDate);
  const year = releaseDate ? Number.parseInt(releaseDate.slice(0, 4), 10) : undefined;
  const album: ItunesAlbum = {
    id: albumId,
    title: asString(metaRow.collectionName) || fallbackTitle || 'Unknown Album',
    artist: asString(metaRow.artistName) || fallbackArtist || 'Unknown Artist',
    genre: asString(metaRow.primaryGenreName),
    year: year && Number.isFinite(year) ? year : undefined,
    releaseDate: releaseDate || undefined,
    copyright: asString(metaRow.copyright) || undefined,
    trackCount: tracks.length,
    coverArt: upgradeArtwork(asString(metaRow.artworkUrl100) || asString(metaRow.artworkUrl60)).artworkFull,
    shareUrl: asString(metaRow.collectionViewUrl),
  };
  return { album, tracks };
}

/** Resolves an album id or search phrase into album details. */
export async function findItunesAlbumDetails(
  albumId: number | undefined,
  artist: string,
  title: string,
): Promise<ItunesAlbumDetails | null> {
  if (albumId) {
    const direct = await itunesAlbumDetails(albumId, artist, title);
    if (direct) return direct;
  }
  const term = `${artist} ${title}`.trim();
  if (!term) return null;
  const albums = await itunesSearchAlbums(term, 8);
  const wantedArtist = normalizeText(artist);
  const wantedTitle = normalizeText(title);
  const match =
    albums.find((album) => {
      const titleKey = normalizeText(album.title);
      const artistKey = normalizeText(album.artist);
      const titleOk = wantedTitle ? titleKey === wantedTitle || titleKey.includes(wantedTitle) || wantedTitle.includes(titleKey) : true;
      const artistOk = wantedArtist
        ? artistKey === wantedArtist || artistKey.includes(wantedArtist) || wantedArtist.includes(artistKey)
        : true;
      return titleOk && artistOk;
    }) ?? albums[0];
  if (!match) return null;
  return itunesAlbumDetails(match.id, match.artist, match.title);
}
