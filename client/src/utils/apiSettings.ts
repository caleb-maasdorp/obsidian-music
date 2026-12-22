/**
 * Browser-local API module settings (Settings -> Modules & APIs).
 *
 * Saved in localStorage so the fetch wrapper can attach them synchronously to
 * every API request, even before the async IndexedDB store has hydrated.
 */

import type { AiProvider, ApiSettings } from '../types';

const STORAGE_KEY = 'obsidian-api-settings-v1';

export const DEFAULT_API_SETTINGS: ApiSettings = {
  soundcloudEnabled: true,
  soundcloudClientId: '',
  aiProvider: 'builtin',
  aiBaseUrl: '',
  aiKey: '',
  aiModel: '',
  youtubeApiKey: '',
};

const PROVIDERS: AiProvider[] = ['builtin', 'openai', 'gemini', 'groq', 'openrouter', 'custom'];

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function loadApiSettings(): ApiSettings {
  if (typeof window === 'undefined') return { ...DEFAULT_API_SETTINGS };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_API_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<Record<keyof ApiSettings, unknown>>;
    const provider = asString(parsed.aiProvider) as AiProvider;
    return {
      soundcloudEnabled: parsed.soundcloudEnabled !== false,
      soundcloudClientId: asString(parsed.soundcloudClientId).trim(),
      aiProvider: PROVIDERS.includes(provider) ? provider : 'builtin',
      aiBaseUrl: asString(parsed.aiBaseUrl).trim(),
      aiKey: asString(parsed.aiKey).trim(),
      aiModel: asString(parsed.aiModel).trim(),
      youtubeApiKey: asString(parsed.youtubeApiKey).trim(),
    };
  } catch {
    return { ...DEFAULT_API_SETTINGS };
  }
}

export function saveApiSettings(settings: ApiSettings): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // localStorage can be unavailable in some private modes; settings still live in the store.
  }
}

/** Headers attached to every API request. Empty values are omitted. */
export function apiSettingsHeaders(settings: ApiSettings = loadApiSettings()): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Soundcloud-Enabled': settings.soundcloudEnabled ? 'true' : 'false',
    'X-Soundcloud-Client-Id': settings.soundcloudClientId.trim(),
    'X-AI-Provider': settings.aiProvider,
    'X-AI-Base-Url': settings.aiBaseUrl.trim(),
    'X-AI-Key': settings.aiKey.trim(),
    'X-AI-Model': settings.aiModel.trim(),
    'X-YouTube-Api-Key': settings.youtubeApiKey.trim(),
  };
  return Object.fromEntries(Object.entries(headers).filter(([, value]) => Boolean(value)));
}
