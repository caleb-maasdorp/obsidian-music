/**
 * Centralized Track Quality & AI Filter
 * 
 * Applied to every server track endpoint to exclude type‑beat, instrumental,
 * karaoke, loop, and fan‑uploaded content unless the user explicitly searches
 * for those terms.
 */

// Minimal track shape required by the filter – works for both ClientTrack
// and ItunesTrack (via FallbackCatalogTrack = ItunesTrack & StreamHintFields).
type TrackShape = {
  title: string;
  artist?: string;
  tags?: string[];
  uploader?: string;
  genre?: string;
};

/** Deterministic regex – always active unless query has an exempt word. */
const DETERMINISTIC_REGEX = /\b(type\s*beat|free\s*beat|\[beat\]|\(beat\)|prod\.?\s*by|instrumental|karaoke|acapella|slowed|reverb|sped\s*up|nightcore|8d\s*audio|loop\s*kit|drum\s*kit|snippet|unreleased\s*beat)\b/i;

/** Words that, if present in the query, disable the deterministic gate. */
const EXEMPT_WORDS: readonly string[] = ['beat', 'instrumental', 'karaoke', 'slowed', 'sped up'];

/**
 * Returns true if the track should be rejected by the deterministic gatekeeper.
 * The gate is ONLY disabled when the query explicitly contains one of the
 * EXEMPT_WORDS.
 */
export function shouldRejectDeterministic(track: TrackShape, query: string): boolean {
  const lowerQuery = query.toLowerCase();

  // If query contains an exempt word, the deterministic gate is disabled.
  if (EXEMPT_WORDS.some((w: string) => lowerQuery.includes(w))) {
    return false;
  }

  const titleMatch = !!DETERMINISTIC_REGEX.test(track.title);
  const artistMatch = !!DETERMINISTIC_REGEX.test(track.artist ?? '');
  const tagsMatch = track.tags ? !!track.tags.some((tag: string) => DETERMINISTIC_REGEX.test(tag)) : false;
  const uploaderMatch = track.uploader ? !!DETERMINISTIC_REGEX.test(track.uploader) : false;
  const genreMatch = track.genre ? !!DETERMINISTIC_REGEX.test(track.genre) : false;

  return titleMatch || artistMatch || tagsMatch || uploaderMatch || genreMatch;
}

/** Optional AI semantic reranker – runs with a 2.5 s timeout. */
export async function aiSemanticFilter<T extends TrackShape>(
  tracks: T[],
  query: string,
  llm: { endpoint: string; key: string; model: string } | null,
): Promise<T[]> {
  // If no LLM config, skip AI filtering.
  if (!llm) {
    return tracks;
  }

  // Quick deterministic pre‑filter so the LLM sees fewer candidates.
  const preFiltered = tracks.filter((t) => !shouldRejectDeterministic(t, query));

  if (preFiltered.length === 0) {
    return [];
  }

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2500);

    const systemPrompt = [
      'You are an expert music curator for an underground/indie streaming app.',
      `User query: "${query}"`,
      'Return ONLY a JSON object with an "indices" array containing the 0‑based positions',
      'of tracks that are real released/vocal‑artist songs. Exclude producer type beats,',
      'instrumentals, loops, karaoke, fan edits, and nightcore / 8d audio / drum kit snippets.',
      'Respond exactly: {"indices": [number, number, ...]}',
    ].join(' ');

    const response = await fetch(llm.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${llm.key}`,
      },
      body: JSON.stringify({
        model: llm.model,
        temperature: 0,
        messages: [
          { role: 'system', content: systemPrompt },
          {
            role: 'user',
            content: `Query: "${query}"\nTracks:\n${preFiltered
              .map(
                (t, i) =>
                  `${i}: "${t.title}" – ${t.artist || 'Unknown'}${
                    t.genre ? ` – genre: ${t.genre}` : ''
                  }${t.tags && t.tags.length > 0 ? ` – tags: ${t.tags.join(', ')}` : ''}`,
              )
              .join('\n')}`,
          },
        ],
      }),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      return tracks; // fallback – keep original batch
    }

    const text = await response.text();
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return tracks;

    const parsed = JSON.parse(match[0]);
    if (!Array.isArray(parsed.indices)) return tracks;

    const validIndices = new Set(
      parsed.indices.filter((i: unknown) => typeof i === 'number' && i >= 0 && i < preFiltered.length),
    );

    return preFiltered.filter((_track, i) => validIndices.has(i));
  } catch (error) {
    // Any error (no key, timeout, network issue) – fall back to deterministic only.
    console.warn('[trackFilter] AI semantic filter failed, falling back to deterministic gate:', error);
    return tracks;
  }
}

/**
 * Full pipeline: deterministic gate + optional AI rerank.
 * 
 * @param tracks   Tracks returned by a search/trending/ discovery endpoint.
 * @param query    The user's raw search query string (may be empty).
 * @param llm      Optional LLM config from request headers (endpoint/key/model).
 *                   If null or omitted, only the deterministic gate runs.
 * @returns        Filtered tracks with in‑authentic entries removed.
 */
export async function filterAuthenticTracks<T extends TrackShape>(
  tracks: T[],
  query: string,
  llm: { endpoint: string; key: string; model: string } | null,
): Promise<T[]> {
  // 1️⃣ Deterministic gatekeeper – always runs.
  let filtered = tracks.filter((t) => !shouldRejectDeterministic(t, query));

  // 2️⃣ AI semantic reranker – optional, graceful fallback.
  if (llm) {
    const aiResult = await aiSemanticFilter(filtered, query, llm);
    // AI may return fewer tracks; that's fine.
    filtered = aiResult;
  }

  return filtered;
}

/**
 * Taste-weighted reranking applied to search results.
 *
 * - Filters out tracks whose `id` is in `dismissedIds` or whose normalized
 *   artist is in `dismissedArtists`.
 * - Boosts tracks whose artist exactly matches the query (case-insensitive)
 *   so exact-artist matches rank above partial-title matches.
 * - Boosts tracks whose artist is in `followedArtists` (user's taste).
 *
 * Returns the filtered + re-sorted array.
 */
export function rerankSearchResults(
  tracks: TrackShape[],
  query: string,
  hints: { dismissedIds?: string[]; dismissedArtists?: string[]; followedArtists?: string[] },
): TrackShape[] {
  const dismissedIdSet = new Set(hints.dismissedIds ?? []);
  const dismissedArtistSet = new Set(
    (hints.dismissedArtists ?? []).map((a) => a.trim().toLowerCase()),
  );
  const followedSet = new Set(
    (hints.followedArtists ?? []).map((a) => a.trim().toLowerCase()),
  );

  const normQuery = query.trim().toLowerCase();

  // Filter out dismissed tracks / artists
  const filtered = tracks.filter((track) => {
    const trackId = (track as TrackShape & { id?: string }).id;
    if (trackId && dismissedIdSet.has(trackId)) return false;
    const normArtist = (track.artist || '').trim().toLowerCase();
    if (normArtist && dismissedArtistSet.has(normArtist)) return false;
    return true;
  });

  // Score each track
  const scored = filtered.map((track) => {
    let score = 0;
    const normArtist = (track.artist || '').trim().toLowerCase();
    // Exact artist match with query: strong boost
    if (normArtist === normQuery) {
      score += 100;
    }
    // Followed artist (taste signal): moderate boost
    if (normArtist && followedSet.has(normArtist)) {
      score += 50;
    }
    return { track, score };
  });

  // Stable sort: higher score first, preserving original order for ties
  scored.sort((a, b) => b.score - a.score);

  return scored.map((s) => s.track);
}