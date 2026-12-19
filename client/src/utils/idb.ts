/**
 * IndexedDB persistence layer (via `idb`).
 *
 * Stores:
 * - `kv`     : zustand persist snapshot (library metadata, playlists, settings)
 * - `audio`  : audio blobs keyed by track id (local files + offline-cached remote tracks)
 * - `lyrics` : cached LRCLIB lyrics keyed by artist|title|duration
 *
 * Every helper degrades gracefully when IndexedDB is unavailable (e.g. some
 * private-browsing modes), so the app still works for the current session.
 */

import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { StateStorage } from 'zustand/middleware';
import type { LyricsData } from '../types';

export interface StoredAudio {
  blob: Blob;
  mime: string;
  fileName?: string;
}

interface ObsidianDB extends DBSchema {
  kv: { key: string; value: string };
  audio: { key: string; value: StoredAudio };
  lyrics: { key: string; value: LyricsData };
}

const DB_NAME = 'obsidian-music-db';
const DB_VERSION = 1;

let dbPromise: Promise<IDBPDatabase<ObsidianDB>> | null = null;

function getDb(): Promise<IDBPDatabase<ObsidianDB>> {
  if (!dbPromise) {
    dbPromise = openDB<ObsidianDB>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        if (!db.objectStoreNames.contains('audio')) db.createObjectStore('audio');
        if (!db.objectStoreNames.contains('lyrics')) db.createObjectStore('lyrics');
      },
    });
  }
  return dbPromise;
}

// ===== Audio blobs =====

export async function saveAudioBlob(
  id: string,
  blob: Blob,
  mime: string,
  fileName?: string,
): Promise<void> {
  const db = await getDb();
  await db.put('audio', { blob, mime, fileName }, id);
}

export async function getAudioBlob(id: string): Promise<StoredAudio | undefined> {
  try {
    const db = await getDb();
    return await db.get('audio', id);
  } catch {
    return undefined;
  }
}

export async function deleteAudioBlob(id: string): Promise<void> {
  try {
    const db = await getDb();
    await db.delete('audio', id);
  } catch {
    // Storage unavailable - nothing to delete.
  }
}

export async function getAudioKeys(): Promise<string[]> {
  try {
    const db = await getDb();
    const keys = await db.getAllKeys('audio');
    return keys.map((key) => String(key));
  } catch {
    return [];
  }
}

export async function getAudioStats(): Promise<{ count: number; bytes: number }> {
  try {
    const db = await getDb();
    let count = 0;
    let bytes = 0;
    let cursor = await db.transaction('audio').store.openCursor();
    while (cursor) {
      count += 1;
      bytes += cursor.value.blob.size;
      cursor = await cursor.continue();
    }
    return { count, bytes };
  } catch {
    return { count: 0, bytes: 0 };
  }
}

export async function clearAudioStore(): Promise<void> {
  try {
    const db = await getDb();
    await db.clear('audio');
  } catch {
    // Storage unavailable - nothing to clear.
  }
}

// ===== Lyrics cache =====

export async function getCachedLyrics(key: string): Promise<LyricsData | undefined> {
  try {
    const db = await getDb();
    return await db.get('lyrics', key);
  } catch {
    return undefined;
  }
}

export async function setCachedLyrics(key: string, lyrics: LyricsData): Promise<void> {
  try {
    const db = await getDb();
    await db.put('lyrics', lyrics, key);
  } catch {
    // Caching is best-effort.
  }
}

// ===== zustand persist storage adapter =====

export const idbStorage: StateStorage = {
  getItem: async (name: string): Promise<string | null> => {
    try {
      const db = await getDb();
      return (await db.get('kv', name)) ?? null;
    } catch {
      return null;
    }
  },
  setItem: async (name: string, value: string): Promise<void> => {
    try {
      const db = await getDb();
      await db.put('kv', value, name);
    } catch (error) {
      console.warn('[idb] Could not persist app state:', error);
    }
  },
  removeItem: async (name: string): Promise<void> => {
    try {
      const db = await getDb();
      await db.delete('kv', name);
    } catch {
      // Ignore.
    }
  },
};
