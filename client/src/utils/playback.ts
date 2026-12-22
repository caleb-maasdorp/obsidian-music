/**
 * Playback preferences that live in localStorage so the audio engine can read
 * them synchronously (and before React hydrates).
 */

const CROSSFADE_KEY = 'obsidian-crossfade-seconds';
export const CROSSFADE_EVENT = 'obsidian-crossfade-change';
export const MAX_CROSSFADE_SECONDS = 12;

function clampCrossfade(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(MAX_CROSSFADE_SECONDS, Math.max(0, Math.round(value * 2) / 2));
}

export function getCrossfadeSeconds(): number {
  if (typeof window === 'undefined') return 0;
  try {
    const raw = window.localStorage.getItem(CROSSFADE_KEY);
    if (!raw) return 0;
    return clampCrossfade(Number(raw));
  } catch {
    return 0;
  }
}

export function setCrossfadeSeconds(value: number): number {
  const clamped = clampCrossfade(value);
  if (typeof window === 'undefined') return clamped;
  try {
    window.localStorage.setItem(CROSSFADE_KEY, String(clamped));
  } catch {
    // Private mode: the engine still uses the in-memory value for this session.
  }
  window.dispatchEvent(new CustomEvent(CROSSFADE_EVENT, { detail: clamped }));
  return clamped;
}
