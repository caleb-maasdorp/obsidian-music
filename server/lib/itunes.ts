/**
 * Apple iTunes Search API helpers: official studio metadata + 1000x1000 cover
 * art, plus artist/album discovery for the Home shelves.
 */

import { USER_AGENT, normalizeText } from './common.ts';

const ITUNES_SEARCH = 'https://itunes.apple.com/search';
const ITUNES_LOOKUP = 'https://itunes.apple.com/lookup';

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
  shareUrl: string;
}

export interface ItunesAlbum {
  id: number;
  title: string;
  artist: string;
  genre: string;
  year?: number;
  trackCount: number;
  coverArt: string;
  shareUrl: string;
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
    artworkUrl100: artwork.artworkUrl100,
    artworkFull: artwork.artworkFull,
    previewUrl: asString(item.previewUrl) || undefined,
    shareUrl: asString(item.trackViewUrl) || asString(item.collectionViewUrl) || undefined,
  };
}

async function itunesFetch(url: string): Promise<Record<string, unknown>[]> {
  const response = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error(`iTunes API responded with HTTP ${response.status}`);
  const data = (await response.json()) as { results?: unknown[] };
  return Array.isArray(data.results) ? data.results.map((item) => (item && typeof item === 'object' ? (item as Record<string, unknown>) : {})) : [];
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
    const id = asNumber(row.artistId);
    const name = asString(row.artistName);
    if (!id || !name) continue;
    artists.push({
      id,
      name,
      genre: asString(row.primaryGenreName),
      coverArt: asString(row.artworkUrl100) ? upgradeArtwork(asString(row.artworkUrl100)).artworkFull : '',
      shareUrl: asString(row.artistLinkUrl),
    });
  }
  return artists;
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
