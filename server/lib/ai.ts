/**
 * Smart AI Playlist engine.
 *
 * - Built-in Smart Keyword & Mood Expansion Engine: turns any prompt into 15
 *   curated search queries, then resolves real playable tracks across the
 *   Jamendo Creative Commons catalog and SoundCloud Underground. Works with
 *   zero API keys and zero configuration.
 * - Optional OpenAI-compatible LLM (Groq / OpenRouter / custom base URL /
 *   env LLM_*) enriches the title, description and search queries. If the
 *   LLM fails or no key is configured, the built-in engine is used instead.
 */

import {
  clampInt,
  hashString,
  mapLimit,
  normalizeText,
  titleCase,
  tokenize,
  type ClientTrack,
} from './common.ts';
import {
  jamendoResultToClientTrack,
  MOOD_GENRES,
  searchJamendoCatalog,
  type JamendoTrackResult,
} from './jamendo.ts';
import { searchSoundCloud } from './soundcloud.ts';

export interface AiRuntimeConfig {
  soundcloudEnabled: boolean;
  soundcloudClientId?: string;
  aiProvider?: string;
  aiBaseUrl?: string;
  aiKey?: string;
  aiModel?: string;
  envLlm?: { endpoint: string; key: string; model: string };
}

export interface SmartPlan {
  title: string;
  description: string;
  queries: string[];
  provider: 'builtin' | 'llm';
  fallback: boolean;
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'some', 'make', 'create', 'playlist', 'songs', 'tracks',
  'music', 'like', 'about', 'into', 'from', 'have', 'give', 'want', 'need', 'more', 'very', 'just',
  'mix', 'mixes', 'please', 'best', 'good', 'great', 'song', 'track', 'that', 'are', 'you', 'your',
]);

const VIBE_EXPANSIONS: Record<string, string[]> = {
  underground: ['underground', 'underground hip hop', 'underground rap', 'underground indie', 'underground electronic', 'dark wave'],
  phonk: ['phonk', 'drift phonk', 'dark phonk', 'memphis phonk', 'aggressive phonk'],
  night: ['late night', 'night drive', 'midnight', 'after hours', 'dark ambient'],
  late: ['late night', 'midnight', 'after hours', 'late night jazz'],
  midnight: ['midnight', 'late night', 'after hours', 'dark ambient'],
  chill: ['chill', 'chillout', 'lo-fi beats', 'chillhop', 'downtempo'],
  chillout: ['chillout', 'chill', 'downtempo', 'ambient chill'],
  lofi: ['lo-fi', 'lo-fi beats', 'chillhop', 'jazzy beats'],
  indie: ['indie', 'indie rock', 'indie pop', 'bedroom pop', 'indie folk'],
  focus: ['focus', 'instrumental', 'ambient focus', 'study beats', 'minimal electronic'],
  study: ['study beats', 'lo-fi study', 'ambient', 'instrumental'],
  workout: ['workout', 'high energy', 'electronic workout', 'rock', 'house'],
  energy: ['high energy', 'upbeat', 'house', 'rock', 'electronic'],
  party: ['party', 'dance', 'house', 'funk', 'electronic'],
  happy: ['happy', 'upbeat', 'pop', 'summer'],
  sad: ['sad', 'emotional', 'melancholy', 'slow acoustic'],
  emotional: ['emotional', 'melancholy', 'cinematic', 'acoustic'],
  jazz: ['jazz', 'smooth jazz', 'nu jazz', 'late night jazz', 'bebop'],
  electronic: ['electronic', 'electronica', 'house', 'synthwave', 'ambient electronic'],
  house: ['house', 'deep house', 'tech house', 'dance', 'electronic'],
  techno: ['techno', 'dark techno', 'underground techno', 'electronic'],
  hiphop: ['hip hop', 'underground hip hop', 'rap', 'boom bap', 'lo-fi hip hop'],
  rap: ['rap', 'underground rap', 'hip hop', 'freestyle'],
  rock: ['rock', 'indie rock', 'alternative rock', 'garage rock'],
  metal: ['metal', 'heavy metal', 'metalcore', 'dark rock'],
  ambient: ['ambient', 'dark ambient', 'drone', 'atmospheric'],
  folk: ['folk', 'indie folk', 'acoustic', 'singer songwriter'],
  piano: ['piano', 'soft piano', 'neoclassical', 'instrumental'],
  classical: ['classical', 'piano', 'orchestral', 'neoclassical'],
  summer: ['summer', 'sunny', 'tropical', 'pop'],
  drive: ['night drive', 'synthwave', 'road trip', 'indie'],
  travel: ['road trip', 'indie', 'electronic', 'summer'],
  dark: ['dark', 'dark wave', 'dark ambient', 'industrial'],
  relaxing: ['relaxing', 'calm', 'soft', 'ambient'],
  relax: ['relaxing', 'calm', 'ambient', 'chillout'],
  sleep: ['sleep', 'ambient', 'soft piano', 'drone'],
  trap: ['trap', 'dark trap', 'phonk', 'underground trap'],
  drum: ['drum and bass', 'breakbeat', 'electronic'],
  bass: ['bass', 'dubstep', 'drum and bass', 'electronic'],
  soul: ['soul', 'rnb', 'funk', 'jazz'],
  funk: ['funk', 'disco', 'soul', 'party'],
  reggae: ['reggae', 'dub', 'summer', 'dancehall'],
  tropical: ['tropical', 'summer', 'dance', 'pop'],
  cinematic: ['cinematic', 'soundtrack', 'orchestral', 'ambient'],
  soundtrack: ['soundtrack', 'cinematic', 'epic', 'ambient'],
  morning: ['morning', 'acoustic', 'folk', 'happy'],
  rain: ['rainy', 'ambient', 'lo-fi', 'jazz'],
  rainy: ['rainy', 'ambient', 'lo-fi', 'jazz'],
  road: ['road trip', 'night drive', 'indie', 'rock'],
  gaming: ['gaming', 'electronic', 'synthwave', 'drum and bass'],
  synthwave: ['synthwave', 'retrowave', 'night drive', 'electronic'],
  garage: ['garage', 'indie rock', 'post punk', 'underground'],
  punk: ['punk', 'garage rock', 'indie rock', 'underground'],
  dreamy: ['dream pop', 'shoegaze', 'ambient', 'indie'],
  vocal: ['vocal', 'indie', 'soul', 'pop'],
  instrumental: ['instrumental', 'ambient', 'lo-fi', 'jazz'],
};

const FALLBACK_GENRES = [
  'ambient', 'chillout', 'electronic', 'hiphop', 'house', 'indie', 'jazz', 'dark',
  'relaxing', 'party', 'rock', 'folk', 'soundtrack', 'dance', 'rnb',
];

function cleanQuery(value: string): string {
  return value.replace(/\s+/g, ' ').replace(/^[\s"']+|[\s"']+$/g, '').trim().slice(0, 48);
}

/** Expands a free-form prompt into 15 curated, short search queries. */
export function buildSmartQueries(prompt: string): string[] {
  const normalized = normalizeText(prompt);
  const tokens = tokenize(prompt).filter((token) => !STOP_WORDS.has(token));
  const core = cleanQuery(tokens.slice(0, 4).join(' '));
  const queries: string[] = [];
  const seen = new Set<string>();
  const add = (value: string) => {
    const query = cleanQuery(value);
    const key = normalizeText(query);
    if (!query || seen.has(key) || queries.length >= 15) return;
    seen.add(key);
    queries.push(query);
  };

  if (core) add(core);

  // Quote author-like prompts: keep the whole prompt as one query.
  if (prompt.trim().length <= 48) add(prompt.trim());

  const matchedVibes: string[] = [];
  for (const [keyword, expansions] of Object.entries(VIBE_EXPANSIONS)) {
    if (normalized.includes(keyword)) matchedVibes.push(keyword);
  }
  // Prefer long, specific vibe keywords first ("phonk", "underground", "synthwave").
  matchedVibes.sort((a, b) => b.length - a.length);

  // Combine the core prompt with expansion terms, then add plain expansions.
  for (const keyword of matchedVibes) {
    const expansions = VIBE_EXPANSIONS[keyword] ?? [];
    for (const expansion of expansions.slice(0, 3)) {
      if (core && !normalizeText(core).includes(normalizeText(expansion)) && expansion.split(' ').length <= 2) {
        add(`${core} ${expansion}`.split(' ').slice(0, 5).join(' '));
      }
      add(expansion);
    }
  }

  for (const keyword of matchedVibes) {
    const moods = MOOD_GENRES[keyword] ?? [];
    for (const genre of moods) add(`${genre} ${keyword}`);
  }

  // Deterministic genre rotation fills the rest to exactly 15 queries.
  const seed = hashString(normalized || 'obsidian');
  const rotated = [...FALLBACK_GENRES].sort(
    (a, b) => hashString(`${seed}:${a}`) - hashString(`${seed}:${b}`),
  );
  for (const genre of rotated) add(genre);
  for (let index = 0; queries.length < 15; index += 1) add(`underground ${index % 2 === 0 ? 'indie' : 'electronic'}`);
  return queries.slice(0, 15);
}

export function buildSmartTitle(prompt: string): string {
  const cleaned = cleanQuery(prompt) || 'Smart Discovery';
  const titled = titleCase(cleaned);
  const lower = titled.toLowerCase();
  if (lower.includes('mix') || lower.includes('playlist')) return titled.slice(0, 60);
  return `${titled.slice(0, 50).trim()} Mix`;
}

export function buildSmartPlan(prompt: string): SmartPlan {
  const normalized = normalizeText(prompt);
  const matched = Object.keys(VIBE_EXPANSIONS).filter((keyword) => normalized.includes(keyword));
  const queries = buildSmartQueries(prompt);
  const description = matched.length > 0
    ? `Smart Mood Engine matched ${matched.slice(0, 5).join(', ')} and expanded your prompt into 15 curated search queries across Jamendo Creative Commons and SoundCloud Underground.`
    : 'Smart Keyword & Mood Engine expanded your prompt into 15 curated search queries across Jamendo Creative Commons and SoundCloud Underground.';
  return {
    title: buildSmartTitle(prompt),
    description,
    queries,
    provider: 'builtin',
    fallback: true,
  };
}

// ===== Optional OpenAI-compatible LLM =====

interface LlmConfig {
  endpoint: string;
  key: string;
  model: string;
  provider: string;
}

function normalizeChatEndpoint(base: string): string {
  const trimmed = base.trim().replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(trimmed)) return trimmed;
  return `${trimmed}/chat/completions`;
}

export function resolveLlmConfig(cfg: AiRuntimeConfig): LlmConfig | null {
  const provider = (cfg.aiProvider ?? '').trim().toLowerCase();
  const base = (cfg.aiBaseUrl ?? '').trim();
  const key = (cfg.aiKey ?? '').trim();
  const model = (cfg.aiModel ?? '').trim();
  const env = cfg.envLlm;

  if (provider === 'builtin') return null;
  if (provider === 'groq') {
    if (!key) return null;
    return { endpoint: 'https://api.groq.com/openai/v1/chat/completions', key, model: model || 'llama-3.3-70b-versatile', provider };
  }
  if (provider === 'openrouter') {
    if (!key) return null;
    return { endpoint: 'https://openrouter.ai/api/v1/chat/completions', key, model: model || 'openrouter/auto', provider };
  }
  if (provider === 'custom' || provider === 'openai' || provider === 'ollama') {
    if (!base) return null;
    return {
      endpoint: normalizeChatEndpoint(base),
      key,
      model: model || (provider === 'ollama' ? 'llama3.2' : 'gpt-4o-mini'),
      provider,
    };
  }
  if (!provider) {
    if (base && key) {
      return { endpoint: normalizeChatEndpoint(base), key, model: model || 'gpt-4o-mini', provider: 'custom' };
    }
    if (env?.endpoint && env.key) {
      return { endpoint: env.endpoint, key: env.key, model: model || env.model || 'gpt-4o-mini', provider: 'env' };
    }
  }
  return null;
}

async function requestLlmPlan(prompt: string, count: number, llm: LlmConfig): Promise<{ title: string; description: string; queries: string[] } | null> {
  const systemPrompt = [
    'You are an expert music curator for an underground and indie streaming app.',
    'The app can search Jamendo (Creative Commons music) and SoundCloud (underground, indie and alternative tracks).',
    'Respond with ONLY a JSON object, no markdown, using this exact shape:',
    '{"title":"short playlist title","description":"one sentence describing the vibe","queries":["..."]}',
    'queries must contain exactly 15 varied, short (2-5 words) search phrases that will surface real playable tracks matching the request.',
    'Mix genre, mood, era, scene and production-style keywords. Avoid artist names unless the user explicitly asked for them.',
    `The playlist should contain about ${count} tracks.`,
  ].join(' ');

  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (llm.key) headers.Authorization = `Bearer ${llm.key}`;

  const response = await fetch(llm.endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: llm.model,
      temperature: 0.75,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: `Playlist request: ${prompt}` },
      ],
    }),
    signal: AbortSignal.timeout(9000),
  });
  if (!response.ok) {
    throw new Error(`LLM endpoint responded with HTTP ${response.status}`);
  }
  const data = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const content = data.choices?.[0]?.message?.content ?? '';
  const match = content.match(/\{[\s\S]*\}/);
  if (!match) return null;
  const parsed = JSON.parse(match[0]) as { title?: unknown; description?: unknown; queries?: unknown };
  const rawQueries = Array.isArray(parsed.queries)
    ? parsed.queries.filter((item): item is string => typeof item === 'string').map(cleanQuery).filter(Boolean)
    : [];
  if (rawQueries.length === 0) return null;
  const title = typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim().slice(0, 70) : '';
  const description = typeof parsed.description === 'string' && parsed.description.trim() ? parsed.description.trim().slice(0, 260) : '';
  return { title, description, queries: rawQueries.slice(0, 15) };
}

// ===== Playlist builder =====

export interface AiPlaylistBuildResult {
  title: string;
  description: string;
  reason: string;
  fallback: boolean;
  provider: 'builtin' | 'llm';
  queries: string[];
  ids: string[];
  tracks: ClientTrack[];
  stats: { jamendo: number; soundcloud: number; soundcloudEnabled: boolean; llmError?: string };
}

export async function buildAiPlaylist(
  prompt: string,
  requestedCount: number,
  cfg: AiRuntimeConfig,
): Promise<AiPlaylistBuildResult> {
  const count = clampInt(requestedCount, 12, 1, 30);
  let plan = buildSmartPlan(prompt);
  let llmError: string | undefined;

  const llm = resolveLlmConfig(cfg);
  if (llm) {
    try {
      const enriched = await requestLlmPlan(prompt, count, llm);
      if (enriched) {
        const merged = [...enriched.queries];
        for (const query of plan.queries) {
          if (merged.length >= 15) break;
          if (!merged.some((item) => normalizeText(item) === normalizeText(query))) merged.push(query);
        }
        plan = {
          title: enriched.title || plan.title,
          description: enriched.description || plan.description,
          queries: merged.slice(0, 15),
          provider: 'llm',
          fallback: false,
        };
      }
    } catch (error) {
      llmError = error instanceof Error ? error.message : 'LLM request failed';
      console.warn('[ai] LLM playlist planning failed, using built-in Smart Engine:', llmError);
    }
  }

  const queries = plan.queries;
  const jamendoPools: JamendoTrackResult[][] = queries.map((query) => searchJamendoCatalog(query, 1, 10).tracks);

  let soundcloudError: string | undefined;
  let soundcloudPools: ClientTrack[][] = queries.map(() => []);
  if (cfg.soundcloudEnabled) {
    let errorSeen = false;
    soundcloudPools = await mapLimit(queries, 6, async (query) => {
      try {
        const result = await searchSoundCloud(query, 1, 6, cfg.soundcloudClientId ?? '');
        return result.tracks;
      } catch (error) {
        if (!errorSeen) {
          errorSeen = true;
          soundcloudError = error instanceof Error ? error.message : 'SoundCloud search failed';
        }
        return [] as ClientTrack[];
      }
    });
  }

  const picked: ClientTrack[] = [];
  const usedIds = new Set<string>();
  const usedNames = new Set<string>();
  let jamendoCount = 0;
  let soundcloudCount = 0;

  const take = (track: ClientTrack): boolean => {
    if (picked.length >= count) return true;
    if (usedIds.has(track.id)) return false;
    const nameKey = `${normalizeText(track.title)}|${normalizeText(track.artist)}`;
    if (usedNames.has(nameKey)) return false;
    usedIds.add(track.id);
    usedNames.add(nameKey);
    picked.push(track);
    if (track.source === 'soundcloud') soundcloudCount += 1;
    else jamendoCount += 1;
    return true;
  };

  // Round-robin across the 15 queries, alternating SoundCloud and Jamendo so
  // the playlist feels curated rather than dominated by one catalog.
  const maxPool = Math.max(0, ...soundcloudPools.map((pool) => pool.length), ...jamendoPools.map((pool) => pool.length));
  const now = Date.now();
  for (let index = 0; index < maxPool && picked.length < count; index += 1) {
    for (let q = 0; q < queries.length && picked.length < count; q += 1) {
      const scTrack = soundcloudPools[q]?.[index];
      if (scTrack) {
        take({ ...scTrack, addedAt: now + picked.length });
        if (picked.length >= count) break;
      }
      const jamResult = jamendoPools[q]?.[index];
      if (jamResult) {
        const track = jamendoResultToClientTrack(jamResult, picked.length);
        track.addedAt = now + picked.length;
        take(track);
      }
    }
  }

  // Last-resort fill from the Jamendo catalog (works even if SoundCloud is down).
  if (picked.length < count) {
    const extra = searchJamendoCatalog(prompt, 1, 50).tracks;
    for (const item of extra) {
      if (picked.length >= count) break;
      take(jamendoResultToClientTrack(item, picked.length));
    }
  }

  if (picked.length === 0) {
    throw new Error(soundcloudError || 'No playable tracks could be resolved for this prompt.');
  }

  const stats: AiPlaylistBuildResult['stats'] = {
    jamendo: jamendoCount,
    soundcloud: soundcloudCount,
    soundcloudEnabled: cfg.soundcloudEnabled,
  };
  if (llmError) stats.llmError = llmError;

  return {
    title: plan.title,
    description: plan.description,
    reason: plan.description,
    fallback: plan.provider === 'builtin',
    provider: plan.provider,
    queries,
    ids: picked.map((track) => track.id),
    tracks: picked,
    stats,
  };
}
