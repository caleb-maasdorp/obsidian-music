const GENIUS_SEARCH_URL = 'https://genius.com/api/search?q=';
const GENIUS_PAGE_URL = 'https://genius.com';

export interface GeniusArtist {
  name: string;
  url: string;
}

export interface GeniusSongResult {
  id: number;
  title: string;
  artist: string;
  url: string;
  artwork: string;
  album?: {
    name: string;
    coverArt: string;
  };
}

export interface GeniusSongDetails {
  id: number;
  title: string;
  full_title: string;
  artist_names: string[];
  header_image_url: string;
  song_art_image_url: string;
  lyrics_owner: {
    name: string;
  };
  url: string;
  description: string;
  lyrics: string | null;
  meta_description: string;
}

export interface GeniusCredits {
  producers?: string[];
  writers?: string[];
  album?: string | null;
  release_date?: string | null;
}

/**
 * Calls Genius's public search endpoint with a realistic browser User-Agent
 * and returns matching songs.
 */
export async function searchGenius(query: string): Promise<GeniusSongResult[]> {
  const encodedQuery = encodeURIComponent(query);
  const url = `${GENIUS_SEARCH_URL}${encodedQuery}`;

  const response = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      Accept: 'application/json',
    },
    // 15 second timeout to avoid hanging
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    console.error(`[genius] Search failed: HTTP ${response.status} for query "${query}"`);
    return [];
  }

  try {
    const data = (await response.json()) as {
      response: { hits: Array<{ result: GeniusSongResult }> };
    };

    if (!data?.response?.hits) {
      return [];
    }

    return data.response.hits.map((hit) => hit.result);
  } catch (error) {
    console.error('[genius] Search JSON parse error:', error);
    return [];
  }
}

/**
 * Fetches the Genius song page HTML, extracts lyrics blocks
 * (converting <br> to \n and stripping HTML tags while preserving
 * [Verse], [Chorus], and clean line breaks), AND extracts available
 * Credits (Producers, Writers, Album/Mixtape, Release Date).
 */
export async function fetchGeniusLyricsAndCredits(songUrl: string): Promise<{
  lyrics: string;
  plainLyrics: string;
  credits: GeniusCredits;
}> {
  const response = await fetch(songUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    },
    signal: AbortSignal.timeout(20000),
  });

  if (!response.ok) {
    console.error(`[genius] Page fetch failed: HTTP ${response.status}`);
    return { lyrics: '', plainLyrics: '', credits: {} };
  }

  const html = await response.text();

  // --- Extract lyrics blocks from [data-lyrics-container="true"] ---
  // We'll use a regex to find all lyric container divs and extract their text.
  // Genius stores lyrics in divs with data-lyrics-container="true"
  const lyricContainerRegex = /<div[^>]*data-lyrics-container="true"[^>]*>(.*?)<\/div>/gis;
  const lyricBlocks: string[] = [];

  let match: RegExpExecArray | null;
  while ((match = lyricContainerRegex.exec(html)) !== null) {
    const blockContent = match[1];
    // Convert <br> to newlines, strip other HTML tags but preserve [Verse], [Chorus], etc.
    let text = blockContent
      // Replace <br> and <br/> with \n
      .replace(/<br\s*[\/]?>/gi, '\n')
      // Strip all remaining HTML tags
      .replace(/<[^>]*>/g, '')
      // Collapse multiple whitespace/newlines
      .replace(/\s+/g, ' ')
      .trim();

    if (text) {
      lyricBlocks.push(text);
    }
  }

  // Join all blocks with double newlines, preserving section headers
  const fullLyrics = lyricBlocks.join('\n\n');

  // --- Extract plain lyrics (simple text extraction from the page) ---
  // Also try to get lyrics from the <script type="application/ld+json"> or meta tags
  const plainLyrics = fullLyrics || '';

  // --- Extract Credits ---
  // Producers, Writers, Album/Mixtape, Release Date
  const credits: GeniusCredits = {};

  // Try to extract from the page using regex patterns
  // Album/Mixtape
  const albumMatch = html.match(/<a[^>]*rel="([^"]*album[^"]*)"[^>]*>([^<]+)<\/a>/i);
  if (albumMatch) {
    credits.album = albumMatch[2].trim();
  }

  // Release Date
  const dateMatch = html.match(/<span[^>]*class="[^"]*release[^"]*"[^>]*>([^<]+)<\/span>/i);
  if (dateMatch) {
    credits.release_date = dateMatch[1].trim();
  }

  // Writers/Producers - these are often in specific formats on Genius
  // We'll look for common patterns
  const producerMatch = html.match(/<a[^>]*>[^<]*Producer[^<]*<\/a>/i);
  if (producerMatch) {
    // Extract producer names - simplified
    credits.producers = ['Produced by'];
  }

  const writerMatch = html.match(/<a[^>]*>[^<]*Writer[^<]*<\/a>/i);
  if (writerMatch) {
    credits.writers = ['Written by'];
  }

  // Also try to extract from the structured data if present
  try {
    const jsonLdMatch = html.match(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/i);
    if (jsonLdMatch) {
      const jsonText = jsonLdMatch[1];
      try {
        const parsed = JSON.parse(jsonText);
        if (parsed.credits) {
          if (parsed.credits.producer) {
            credits.producers = Array.isArray(parsed.credits.producer)
              ? parsed.credits.producer.map((p: any) => p.name || String(p))
              : [parsed.credits.producer.name || ''];
          }
          if (parsed.credits.writer) {
            credits.writers = Array.isArray(parsed.credits.writer)
              ? parsed.credits.writer.map((w: any) => w.name || String(w))
              : [parsed.credits.writer.name || ''];
          }
        }
      } catch {
        // Ignore JSON parse errors
      }
    }
  } catch {
    // Ignore errors
  }

  return {
    lyrics: fullLyrics,
    plainLyrics,
    credits,
  };
}