/**
 * On-device Apple iTunes Search API helpers: official studio metadata,
 * 1000x1000 artwork, and artist/album discovery for the home shelves,
 * search tabs, artist pages and album pages.
 */

import type {
  AlbumDetails,
  CatalogAlbum,
  CatalogArtist,
  CatalogTrack,
  EnrichedMetadata,
} from '../types';
import {
  asRecord,
  clampInt,
  hashString,
  normalizeText,
  pickNumber,
  pickString,
  standaloneJson,
} from './standalone-core';

const ITUNES_SEARCH = 'https://itunes.apple.com/search';
const ITUNES_LOOKUP = 'https://itunes.apple.com/lookup';

const APPLE_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (iPhone; CPU iPhone OS 15_8 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.0 Mobile/15E148 Safari/604.1',
  Accept: 'application/json',
  'Accept-Language': 'en-US,en;q=0.9',
  Origin: 'https://music.apple.com',
};

const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX = 400;
const responseCache = new Map<string, { at: number; rows: Record<string, unknown>[] }>();
const inFlight = new Map<string, Promise<Record<string, unknown>[]>>();

export interface ItunesTrack extends CatalogTrack {
  artworkUrl100: string;
  artworkFull: string;
}

export interface ItunesAlbum extends CatalogAlbum {
  genre: string;
  shareUrl: string;
}

function upgradeArtwork(url: string): { artworkUrl100: string; artworkFull: string } {
  const artworkUrl100 = (url || '').trim();
  const artworkFull = artworkUrl100 ? artworkUrl100.replace('100x100', '1000x1000') : '';
  return { artworkUrl100, artworkFull };
}

async function fetchItunesRows(url: string): Promise<Record<string, unknown>[]> {
  const data = await standaloneJson<{ results?: unknown[] }>(url, {
    headers: APPLE_HEADERS,
    timeoutMs: 12000,
  });
  const results = Array.isArray(data?.results) ? data.results : [];
  return results.map((item) => asRecord(item));
}

async function itunesFetch(url: string): Promise<Record<string, unknown>[]> {
  const now = Date.now();
  const cached = responseCache.get(url);
  if (cached) {
    if (now - cached.at < CACHE_TTL_MS) return cached.rows;
    responseCache.delete(url);
  }
  const pending = inFlight.get(url);
  if (pending) return pending;
  const request = fetchItunesRows(url)
    .then((rows) => {
      inFlight.delete(url);
      responseCache.set(url, { at: Date.now(), rows });
      while (responseCache.size > CACHE_MAX) {
        const oldest = responseCache.keys().next().value;
        if (oldest === undefined) break;
        responseCache.delete(oldest);
      }
      return rows;
    })
    .finally(() => {
      inFlight.delete(url);
    });
  inFlight.set(url, request);
  return request;
}

function normalizeTrack(row: Record<string, unknown>): ItunesTrack | null {
  if (row.wrapperType && row.wrapperType !== 'track') return null;
  const title = pickString(row, ['trackName', 'collectionName']);
  const artist = pickString(row, ['artistName']);
  if (!title || !artist) return null;
  const trackId = Math.round(pickNumber(row, ['trackId', 'collectionId']));
  const releaseDate = pickString(row, ['releaseDate']);
  const year = releaseDate ? Number.parseInt(releaseDate.slice(0, 4), 10) : undefined;
  const artwork = upgradeArtwork(pickString(row, ['artworkUrl100', 'artworkUrl60']));
  const trackTimeMillis = pickNumber(row, ['trackTimeMillis']);
  return {
    trackId,
    title,
    artist,
    album: pickString(row, ['collectionName']),
    releaseDate: releaseDate || undefined,
    year: year && Number.isFinite(year) ? year : undefined,
    trackTimeMillis: trackTimeMillis || undefined,
    genre: pickString(row, ['primaryGenreName']) || undefined,
    trackNumber: Math.round(pickNumber(row, ['trackNumber'])) || undefined,
    discNumber: Math.round(pickNumber(row, ['discNumber'])) || undefined,
    artworkUrl100: artwork.artworkUrl100,
    artworkFull: artwork.artworkFull,
    previewUrl: pickString(row, ['previewUrl']) || undefined,
    shareUrl: pickString(row, ['trackViewUrl', 'collectionViewUrl']) || undefined,
  };
}

function normalizeArtist(row: Record<string, unknown>): CatalogArtist | null {
  const id = Math.round(pickNumber(row, ['artistId', 'collectionId']));
  const name = pickString(row, ['artistName']);
  if (!id || !name) return null;
  const artwork = upgradeArtwork(pickString(row, ['artworkUrl100']));
  return {
    id,
    name,
    genre: pickString(row, ['primaryGenreName']),
    coverArt: artwork.artworkFull,
    avatarUrl: '',
    shareUrl: pickString(row, ['artistLinkUrl']),
  };
}

function normalizeAlbum(row: Record<string, unknown>): ItunesAlbum | null {
  if (row.wrapperType && row.wrapperType !== 'collection') return null;
  const id = Math.round(pickNumber(row, ['collectionId']));
  const title = pickString(row, ['collectionName']);
  const artist = pickString(row, ['artistName']);
  if (!id || !title || !artist) return null;
  const releaseDate = pickString(row, ['releaseDate']);
  const year = releaseDate ? Number.parseInt(releaseDate.slice(0, 4), 10) : undefined;
  return {
    id,
    title,
    artist,
    genre: pickString(row, ['primaryGenreName']),
    year: year && Number.isFinite(year) ? year : undefined,
    releaseDate: releaseDate || undefined,
    copyright: pickString(row, ['copyright']) || undefined,
    trackCount: Math.round(pickNumber(row, ['trackCount'])),
    coverArt: upgradeArtwork(pickString(row, ['artworkUrl100', 'artworkUrl60'])).artworkFull,
    shareUrl: pickString(row, ['collectionViewUrl']),
  };
}

export async function itunesSearchTracksStandalone(term: string, limit = 10): Promise<ItunesTrack[]> {
  const q = term.trim();
  if (!q) return [];
  const safeLimit = clampInt(limit, 10, 1, 50);
  const rows = await itunesFetch(
    `${ITUNES_SEARCH}?term=${encodeURIComponent(q)}&limit=${safeLimit}&entity=musicTrack`,
  );
  return rows.map(normalizeTrack).filter((track): track is ItunesTrack => Boolean(track));
}

export async function itunesSearchArtistsStandalone(term: string, limit = 6): Promise<CatalogArtist[]> {
  const q = term.trim();
  if (!q) return [];
  const safeLimit = clampInt(limit, 6, 1, 25);
  const rows = await itunesFetch(
    `${ITUNES_SEARCH}?term=${encodeURIComponent(q)}&limit=${safeLimit}&entity=musicArtist`,
  );
  return rows.map(normalizeArtist).filter((artist): artist is CatalogArtist => Boolean(artist));
}

export async function itunesSearchAlbumsStandalone(term: string, limit = 6): Promise<ItunesAlbum[]> {
  const q = term.trim();
  if (!q) return [];
  const safeLimit = clampInt(limit, 6, 1, 50);
  const rows = await itunesFetch(`${ITUNES_SEARCH}?term=${encodeURIComponent(q)}&limit=${safeLimit}&entity=album`);
  return rows.map(normalizeAlbum).filter((album): album is ItunesAlbum => Boolean(album));
}

export async function itunesArtistByIdStandalone(artistId: number): Promise<CatalogArtist | null> {
  if (!Number.isFinite(artistId) || !artistId) return null;
  const rows = await itunesFetch(
    `${ITUNES_LOOKUP}?id=${encodeURIComponent(String(artistId))}&entity=musicArtist`,
  );
  const artists = rows.map(normalizeArtist).filter((artist): artist is CatalogArtist => Boolean(artist));
  return artists.find((artist) => artist.id === artistId) ?? artists[0] ?? null;
}

export async function itunesArtistAlbumsByIdStandalone(artistId: number, limit = 12): Promise<ItunesAlbum[]> {
  if (!Number.isFinite(artistId) || !artistId) return [];
  const rows = await itunesFetch(
    `${ITUNES_LOOKUP}?id=${encodeURIComponent(String(artistId))}&entity=album&limit=50`,
  );
  const albums = rows.map(normalizeAlbum).filter((album): album is ItunesAlbum => Boolean(album));
  albums.sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
  return albums.slice(0, clampInt(limit, 12, 1, 30));
}

export async function itunesArtistAlbumsStandalone(artistName: string, limit = 12): Promise<ItunesAlbum[]> {
  const artists = await itunesSearchArtistsStandalone(artistName, 1);
  const artist = artists[0];
  if (!artist) return [];
  return itunesArtistAlbumsByIdStandalone(artist.id, limit);
}

export async function itunesArtistTopTracksStandalone(
  artistId: number | undefined,
  artistName: string,
  limit = 10,
): Promise<ItunesTrack[]> {
  const safeLimit = clampInt(limit, 10, 1, 20);
  let tracks: ItunesTrack[] = [];
  if (artistId) {
    try {
      const rows = await itunesFetch(
        `${ITUNES_LOOKUP}?id=${encodeURIComponent(String(artistId))}&entity=song&limit=50`,
      );
      tracks = rows.map(normalizeTrack).filter((track): track is ItunesTrack => Boolean(track));
    } catch {
      tracks = [];
    }
  }
  if (tracks.length === 0 && artistName.trim()) {
    try {
      tracks = await itunesSearchTracksStandalone(artistName, 30);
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

export async function itunesRelatedArtistsStandalone(
  artistName: string,
  genre: string,
  limit = 6,
): Promise<CatalogArtist[]> {
  const wanted = normalizeText(artistName);
  const seeds = [genre.trim(), 'underground hip hop', 'indie alternative'].filter(Boolean);
  const batches = await Promise.all(
    seeds.slice(0, 2).map((seed) => itunesSearchArtistsStandalone(seed, 20).catch(() => [] as CatalogArtist[])),
  );
  const seen = new Set<string>();
  const related: CatalogArtist[] = [];
  const maxLen = Math.max(0, ...batches.map((batch) => batch.length));
  for (let index = 0; index < maxLen && related.length < limit; index += 1) {
    for (const batch of batches) {
      const artist = batch[index];
      if (!artist) continue;
      const key = normalizeText(artist.name);
      if (!key || seen.has(key) || key === wanted || (wanted && (key.includes(wanted) || wanted.includes(key)))) continue;
      seen.add(key);
      related.push({ ...artist, avatarUrl: artist.coverArt });
      if (related.length >= limit) break;
    }
  }
  return related;
}

export async function itunesAlbumDetailsStandalone(
  albumId: number,
  fallbackArtist = '',
  fallbackTitle = '',
): Promise<AlbumDetails | null> {
  if (!Number.isFinite(albumId) || !albumId) return null;
  const rows = await itunesFetch(
    `${ITUNES_LOOKUP}?id=${encodeURIComponent(String(albumId))}&entity=song&limit=80`,
  );
  const tracks = rows
    .map(normalizeTrack)
    .filter((track): track is ItunesTrack => Boolean(track))
    .sort(
      (a, b) =>
        (a.discNumber ?? 1) - (b.discNumber ?? 1) || (a.trackNumber ?? 0) - (b.trackNumber ?? 0),
    );
  if (tracks.length === 0) return null;
  const metaRow =
    rows.find((row) => Math.round(pickNumber(row, ['collectionId'])) === albumId) ??
    rows.find((row) => row.wrapperType === 'track') ??
    rows[0] ??
    {};
  const releaseDate = pickString(metaRow, ['releaseDate']);
  const year = releaseDate ? Number.parseInt(releaseDate.slice(0, 4), 10) : undefined;
  const album: ItunesAlbum = {
    id: albumId,
    title: pickString(metaRow, ['collectionName']) || fallbackTitle || 'Unknown Album',
    artist: pickString(metaRow, ['artistName']) || fallbackArtist || 'Unknown Artist',
    genre: pickString(metaRow, ['primaryGenreName']),
    year: year && Number.isFinite(year) ? year : undefined,
    releaseDate: releaseDate || undefined,
    copyright: pickString(metaRow, ['copyright']) || undefined,
    trackCount: tracks.length,
    coverArt: upgradeArtwork(pickString(metaRow, ['artworkUrl100', 'artworkUrl60'])).artworkFull,
    shareUrl: pickString(metaRow, ['collectionViewUrl']),
  };
  return { album, tracks };
}

export async function findItunesAlbumDetailsStandalone(
  albumId: number | undefined,
  artist: string,
  title: string,
): Promise<AlbumDetails | null> {
  if (albumId && Number.isFinite(albumId)) {
    const direct = await itunesAlbumDetailsStandalone(albumId, artist, title).catch(() => null);
    if (direct) return direct;
  }
  const term = `${artist} ${title}`.trim();
  if (!term) return null;
  const albums = await itunesSearchAlbumsStandalone(term, 8);
  const wantedArtist = normalizeText(artist);
  const wantedTitle = normalizeText(title);
  const match =
    albums.find((album) => {
      const titleKey = normalizeText(album.title);
      const artistKey = normalizeText(album.artist);
      const titleOk = wantedTitle
        ? titleKey === wantedTitle || titleKey.includes(wantedTitle) || wantedTitle.includes(titleKey)
        : true;
      const artistOk = wantedArtist
        ? artistKey === wantedArtist || artistKey.includes(wantedArtist) || wantedArtist.includes(artistKey)
        : true;
      return titleOk && artistOk;
    }) ?? albums[0];
  if (!match) return null;
  return itunesAlbumDetailsStandalone(match.id, match.artist, match.title);
}

function releaseKind(trackCount: number): 'Single' | 'EP' | 'Album' {
  if (trackCount > 0 && trackCount <= 2) return 'Single';
  if (trackCount > 2 && trackCount <= 5) return 'EP';
  return 'Album';
}

export async function newReleasesForArtistsStandalone(artists: string[], limit = 12): Promise<CatalogAlbum[]> {
  const seeds = Array.from(new Set(artists.map((name) => name.trim()).filter(Boolean))).slice(0, 5);
  if (seeds.length === 0) return [];
  const batches = await Promise.all(
    seeds.map(async (name) => {
      try {
        const albums = await itunesArtistAlbumsStandalone(name, 6);
        return albums.filter((album) => (album.year ?? 0) >= new Date().getFullYear() - 1);
      } catch {
        return [] as ItunesAlbum[];
      }
    }),
  );
  const seen = new Set<number>();
  const merged: CatalogAlbum[] = [];
  const safeLimit = clampInt(limit, 12, 1, 30);
  const maxLen = Math.max(0, ...batches.map((batch) => batch.length));
  for (let index = 0; index < maxLen && merged.length < safeLimit; index += 1) {
    for (const batch of batches) {
      const album = batch[index];
      if (!album || seen.has(album.id)) continue;
      seen.add(album.id);
      merged.push({ ...album, kind: releaseKind(album.trackCount ?? 0) });
      if (merged.length >= safeLimit) break;
    }
  }
  return merged;
}

export async function recommendationsForSeedsStandalone(
  seeds: string[],
  excludeArtists: string[] = [],
): Promise<{ artists: CatalogArtist[]; albums: CatalogAlbum[] }> {
  const cleanSeeds = Array.from(new Set(seeds.map((seed) => seed.trim()).filter(Boolean))).slice(0, 4);
  const fallbackSeeds = ['underground rap', 'indie', 'alternative r&b'];
  const activeSeeds = cleanSeeds.length > 0 ? cleanSeeds : fallbackSeeds;
  const excluded = new Set(excludeArtists.map((name) => normalizeText(name)));
  const [artistBatches, albumBatches] = await Promise.all([
    Promise.all(activeSeeds.map((seed) => itunesSearchArtistsStandalone(seed, 8).catch(() => [] as CatalogArtist[]))),
    Promise.all(activeSeeds.map((seed) => itunesSearchAlbumsStandalone(seed, 8).catch(() => [] as ItunesAlbum[]))),
  ]);
  const seenArtists = new Set<number>();
  const artists: CatalogArtist[] = [];
  const maxArtistLen = Math.max(0, ...artistBatches.map((batch) => batch.length));
  for (let index = 0; index < maxArtistLen && artists.length < 8; index += 1) {
    for (const batch of artistBatches) {
      const artist = batch[index];
      if (!artist || seenArtists.has(artist.id) || excluded.has(normalizeText(artist.name))) continue;
      seenArtists.add(artist.id);
      artists.push({ ...artist, avatarUrl: artist.avatarUrl || artist.coverArt });
      if (artists.length >= 8) break;
    }
  }
  const seenAlbums = new Set<number>();
  const albums: CatalogAlbum[] = [];
  const maxAlbumLen = Math.max(0, ...albumBatches.map((batch) => batch.length));
  for (let index = 0; index < maxAlbumLen && albums.length < 8; index += 1) {
    for (const batch of albumBatches) {
      const album = batch[index];
      if (!album || seenAlbums.has(album.id) || excluded.has(normalizeText(album.artist))) continue;
      if (album.year && album.year < new Date().getFullYear() - 4) continue;
      seenAlbums.add(album.id);
      albums.push({ ...album, kind: releaseKind(album.trackCount ?? 0) });
      if (albums.length >= 8) break;
    }
  }
  return { artists, albums };
}

/** Picks the most likely official studio track for artist + title + optional album. */
export async function findBestItunesTrackStandalone(
  artist: string,
  title: string,
  album = '',
): Promise<ItunesTrack | null> {
  const term = `${artist} ${title}`.trim();
  if (!term) return null;
  let tracks: ItunesTrack[];
  try {
    tracks = await itunesSearchTracksStandalone(term, 8);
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
        Boolean(wantedTitle) &&
        (candidateTitle === wantedTitle ||
          candidateTitle.includes(wantedTitle) ||
          wantedTitle.includes(candidateTitle));
      const artistMatches =
        Boolean(wantedArtist) &&
        (candidateArtist === wantedArtist ||
          candidateArtist.includes(wantedArtist) ||
          wantedArtist.includes(candidateArtist));
      let score = 0;
      if (candidateTitle === wantedTitle) score += 8;
      else if (titleMatches) score += 4;
      if (candidateArtist === wantedArtist) score += 6;
      else if (artistMatches) score += 3;
      if (wantedAlbum && normalizeText(track.album).includes(wantedAlbum)) score += 2;
      return { track, score, titleMatches, artistMatches };
    })
    .filter((item) => item.titleMatches && item.artistMatches);
  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.score >= 7 ? scored[0].track : null;
}

/** Builds the `/api/metadata/enrich` payload from iTunes. */
export async function enrichMetadataStandalone(
  artist: string,
  title: string,
  album = '',
  streamUrl = '',
): Promise<EnrichedMetadata> {
  const meta = await findBestItunesTrackStandalone(artist, title, album);
  if (!meta) return { enriched: false, noMatch: true, streamUrl: streamUrl || undefined };
  return {
    enriched: true,
    officialTitle: meta.title || title,
    officialArtist: meta.artist || artist,
    officialAlbum: meta.album || '',
    releaseDate: meta.releaseDate ?? null,
    year: meta.year,
    genre: meta.genre,
    durationMillis: meta.trackTimeMillis,
    trackNumber: meta.trackNumber,
    artworkUrl100: meta.artworkUrl100,
    artworkFull: meta.artworkFull,
    artistAvatar: meta.artworkFull,
    previewUrl: meta.previewUrl,
    shareUrl: meta.shareUrl,
    source: 'itunes',
    streamUrl: streamUrl || undefined,
  };
}

/** Seeds derived from an artist name (used for an artist profile's stats). */
export function artistStatsSeed(name: string, albumCount: number, trackCount: number) {
  const seedHash = hashString(normalizeText(name) || name);
  return {
    monthlyListeners: 18000 + (seedHash % 880000),
    followers: 4200 + ((seedHash >>> 3) % 430000),
    albumCount,
    trackCount: Math.max(trackCount, albumCount),
  };
}
