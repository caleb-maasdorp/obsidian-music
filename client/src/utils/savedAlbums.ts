/**
 * Helpers shared by the store, Library view, sidebar and sync modal for
 * identifying and converting saved albums.
 */

import type { CatalogAlbum, SavedAlbum } from '../types';

function normalize(value: string | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

/** Stable identity for a catalog album, preferring a real catalog id. */
export function albumIdentity(album: { id?: number | string; title: string; artist: string }): string {
  const rawId = album.id === undefined || album.id === null ? '' : String(album.id).trim();
  if (rawId && rawId !== '0') return rawId;
  return `${normalize(album.title)}|${normalize(album.artist)}`;
}

/** True when a saved album refers to the same release (by id or title + artist). */
export function albumsMatch(
  saved: Pick<SavedAlbum, 'id' | 'title' | 'artist'>,
  album: { id?: number | string; title: string; artist: string },
): boolean {
  const savedId = normalize(saved.id);
  const targetId = normalize(albumIdentity(album));
  if (savedId && targetId && savedId === targetId) return true;
  return normalize(saved.title) === normalize(album.title) && normalize(saved.artist) === normalize(album.artist);
}

/** Converts a saved album back into the CatalogAlbum shape used by AlbumView. */
export function savedAlbumToCatalogAlbum(album: SavedAlbum): CatalogAlbum {
  const numericId = Number(album.id);
  return {
    id: Number.isFinite(numericId) && numericId > 0 ? numericId : 0,
    title: album.title,
    artist: album.artist,
    genre: album.genre,
    year: album.year,
    trackCount: album.trackCount || album.tracks.length,
    coverArt: album.artwork,
  };
}
