/**
 * Small shared formatting helpers. Kept dependency-free and ES2020-safe.
 */

import type { SourceAdapterType } from '../types';

/** Class name merge utility (like clsx). */
export function cx(classes: string): string;
export function cx(...classes: (string | false | undefined)[]): string;
export function cx(...classes: any[]): any {
  return classes.filter(Boolean).join(' ');
}

/** Formats seconds as m:ss (or h:mm:ss for longer tracks). */
export function formatTime(seconds: number): string {
  if (seconds < 0) return '0:00';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return m > 0 ? `${m}:${s.toString().padStart(2, '0')}` : `${s}s`;
}

/** Safe search string: lowercases, trims, removes non-alphanumeric (except spaces). */
export function normalizeForSearch(s: string): string {
  return (s || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ');
}

/** Formats bytes into human-readable KB/MB/GB. */
export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) {
    return ((bytes / (1024 * 1024 * 1024)) * 100).toFixed(1) + ' GB';
  }
  if (bytes >= 1024 * 1024) {
    return ((bytes / (1024 * 1024)) * 100).toFixed(1) + ' MB';
  }
  if (bytes >= 1024) {
    return ((bytes / 1024) * 100).toFixed(1) + ' KB';
  }
  return bytes + ' bytes';
}

/** Generates a unique ID string. */
export function uid(): string {
  return Math.random().toString(36).substring(2, 12);
}

/** Gets a human-readable label for a source adapter type. */
export function sourceLabel(source: SourceAdapterType): string {
  switch (source) {
    case 'local-device': return 'Local';
    case 'soundcloud': return 'SoundCloud';
    case 'audiomack': return 'Audiomack';
    case 'youtube': return 'YouTube';
    case 'internet-archive': return 'Internet Archive';
    case 'subsonic': return 'Subsonic';
    case 'navidrome': return 'Navidrome';
    case 'external-module': return 'External Module';
    case 'external-js': return 'External JS';
    default: return source;
  }
}

/** Clamps a value between a minimum and maximum. */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Alias for normalizeForSearch - used for quick norm checks in UI. */
export const norm = normalizeForSearch;

/** Sanitizes a filename for safe use as a filesystem name. */
export function sanitizeFileName(filename: string): string {
  return filename
    .replace(/[^\x20-\x7E]/g, '')     // Remove non-ASCII
    .replace(/[<>:"\/\\|]/g, '')       // Remove invalid chars
    .replace(/\s+/g, '_')              // Replace spaces with underscores
    .replace(/\.+$/, '')                // Remove trailing dots
    .replace(/^\./, '')                // Remove leading dot
    .substring(0, 200);                // Limit length
}