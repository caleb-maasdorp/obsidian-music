/**
 * Local file import pipeline: parse tags + duration, store the audio blob in IndexedDB.
 */

import type { Track } from '../types';
import { getErrorMessage } from '../api/base';
import { saveAudioBlob } from './idb';
import { parseLocalFile } from './tags';

export interface ImportProgress {
  done: number;
  total: number;
  current: string;
}

export interface ImportResult {
  imported: Track[];
  failed: Array<{ name: string; reason: string }>;
}

const IMPORTABLE_EXT = /\.(mp3|m4a|mp4|aac|flac|wav|ogg|oga|opus|webm)$/i;

export function isImportableAudioFile(file: File): boolean {
  return file.type.startsWith('audio/') || IMPORTABLE_EXT.test(file.name);
}

export async function importLocalFiles(
  files: File[],
  onProgress?: (progress: ImportProgress) => void,
): Promise<ImportResult> {
  const candidates = files.filter(isImportableAudioFile);
  const imported: Track[] = [];
  const failed: Array<{ name: string; reason: string }> = [];

  for (let index = 0; index < candidates.length; index += 1) {
    const file = candidates[index];
    onProgress?.({ done: index, total: candidates.length, current: file.name });
    try {
      const track = await parseLocalFile(file);
      await saveAudioBlob(track.id, file, track.mimeType || file.type || 'audio/mpeg', file.name);
      imported.push(track);
    } catch (error) {
      failed.push({ name: file.name, reason: getErrorMessage(error) });
    }
    onProgress?.({ done: index + 1, total: candidates.length, current: file.name });
  }

  return { imported, failed };
}

/** Releases local audio blobs (used when removing local tracks or resetting data). */
export async function persistLocalFile(trackId: string, file: File): Promise<void> {
  await saveAudioBlob(trackId, file, file.type || 'audio/mpeg', file.name);
}
