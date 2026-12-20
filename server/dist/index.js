/** Obsidian Music PWA - API server
 *  All routes registered before the 404 catch-all!
 *  Compiles with tsc -b --pretty false
 */
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import dotenv from 'dotenv';
import path from 'node:path';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { fileURLToPath, URL } from 'node:url';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const envPath = path.join(__dirname, '.env');
const envExamplePath = path.join(__dirname, '.env.example');
if (!fs.existsSync(envPath) && fs.existsSync(envExamplePath)) {
    fs.copyFileSync(envExamplePath, envPath);
}
dotenv.config({ path: envPath });
const app = express();
const PORT = Number.parseInt(process.env.PORT ?? '4000', 10) || 4000;
const HOST = process.env.HOST || '0.0.0.0';
app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(cors({ origin: process.env.CORS_ORIGIN || 'http://localhost:3000', methods: ['GET', 'POST', 'HEAD', 'OPTIONS'], credentials: false }));
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
// ===== Health endpoint =====
app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: Date.now(), version: '1.1.0' });
});
// ===== Metadata enrichment =====
app.get('/api/metadata/enrich', async (req, res) => {
    const artist = (req.query.artist || '').toString().trim();
    const title = (req.query.title || '').toString().trim();
    if (!artist || !title) {
        res.status(400).json({ error: 'Both artist and title required' });
        return;
    }
    try {
        const searchUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(artist + ' ' + title)}&limit=1&entity=musicTrack`;
        const resp = await fetch(searchUrl, {
            headers: { 'User-Agent': 'ObsidianMusic/1.1.0', 'Accept': 'application/json' },
        });
        if (!resp.ok) {
            res.setHeader('Cache-Control', 'no-store');
            res.json({ enriched: false, error: 'iTunes search failed' });
            return;
        }
        const data = await resp.json();
        const results = data.results ?? [];
        if (results.length === 0) {
            res.setHeader('Cache-Control', 'no-store');
            res.json({ enriched: false, noMatch: true });
            return;
        }
        const m = results[0];
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.json({
            enriched: true,
            officialTitle: m.trackName || artist,
            officialArtist: m.artistName || artist,
            officialAlbum: m.collectionName || '',
            releaseDate: m.releaseDate || null,
            artworkUrl100: m.artworkUrl100 || '',
            artworkFull: m.artworkUrl100 ? m.artworkUrl100.replace('100x100', '1000x1000') : '',
            source: 'itunes',
        });
    }
    catch (error) {
        res.status(502).json({ error: 'Metadata enrichment failed' });
    }
});
// ===== SoundCloud (public web API, auto client_id) =====
const SC_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const SC_CLIENT_ID_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
let scClientIdCache = null;
async function fetchText(url, timeoutMs = 30000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const resp = await fetch(url, {
            headers: { 'User-Agent': SC_UA, Accept: 'text/html,application/json,*/*' },
            signal: controller.signal,
        });
        if (!resp.ok)
            throw new Error(`HTTP ${resp.status} for ${url}`);
        return await resp.text();
    }
    finally {
        clearTimeout(timer);
    }
}
/**
 * SoundCloud pages load their app bundles from sndcdn.com; the public
 * api-v2 client_id is embedded as `client_id:"..."` inside those bundles.
 * We grab the homepage, collect the script URLs, then walk them (last
 * bundle first) until one yields a 32-char client_id. Cached 12h,
 * overridable via SOUNDCLOUD_CLIENT_ID in server/.env.
 */
async function getSoundCloudClientId() {
    const override = (process.env.SOUNDCLOUD_CLIENT_ID || '').trim();
    if (override)
        return override;
    if (scClientIdCache && Date.now() - scClientIdCache.fetchedAt < SC_CLIENT_ID_TTL_MS) {
        return scClientIdCache.id;
    }
    const html = await fetchText('https://soundcloud.com/');
    const scriptRe = new RegExp('https://[a-z0-9-]+\\.sndcdn\\.com/[^"\'\\s\\\\]+\\.js', 'g');
    const scriptUrls = Array.from(new Set(html.match(scriptRe) ?? []));
    if (scriptUrls.length === 0)
        throw new Error('No SoundCloud asset scripts found');
    const clientIdRe = new RegExp("client_id[=:]\\s*[\"']?([a-zA-Z0-9]{32})");
    for (let i = scriptUrls.length - 1; i >= 0; i--) {
        try {
            const js = await fetchText(scriptUrls[i]);
            const match = clientIdRe.exec(js);
            if (match) {
                scClientIdCache = { id: match[1], fetchedAt: Date.now() };
                return match[1];
            }
        }
        catch {
            // Skip unreachable bundles and try the next one.
        }
    }
    throw new Error('SoundCloud client_id not found in asset bundles');
}
/** Calls a public api-v2 endpoint, appending the cached client_id. */
async function scApi(apiPath) {
    const clientId = await getSoundCloudClientId();
    const joiner = apiPath.includes('?') ? '&' : '?';
    const resp = await fetch(`https://api-v2.soundcloud.com${apiPath}${joiner}client_id=${clientId}`, {
        headers: { 'User-Agent': SC_UA, Accept: 'application/json' },
    });
    if (!resp.ok)
        throw new Error(`SoundCloud API ${resp.status} for ${apiPath}`);
    return resp.json();
}
function mapSoundCloudTrack(t) {
    const id = String(t?.id ?? '');
    const artwork = t?.artwork_url || t?.user?.avatar_url || '';
    return {
        id,
        sourceId: id,
        title: (t?.title || 'Untitled').trim(),
        artist: (t?.user?.username || 'Unknown Artist').trim(),
        album: 'SoundCloud',
        duration: Math.round((t?.duration || 0) / 1000),
        coverArt: artwork ? artwork.replace('-large', '-t500x500') : '',
        audioUrl: `/api/soundcloud/stream?trackId=${encodeURIComponent(id)}`,
        source: 'soundcloud',
        genre: t?.genre || '',
        shareUrl: t?.permalink_url || '',
        year: t?.created_at ? Number(String(t.created_at).slice(0, 4)) : undefined,
    };
}
async function searchSoundCloudTracks(query, limit) {
    const data = await scApi(`/search/tracks?q=${encodeURIComponent(query)}&limit=${limit}`);
    const collection = Array.isArray(data?.collection) ? data.collection : [];
    return collection.map(mapSoundCloudTrack).filter((t) => t.id);
}
app.get('/api/soundcloud/search', async (req, res) => {
    const query = (req.query.q || '').toString().trim();
    const limit = Math.min(Number(req.query.limit) || 20, 50);
    if (!query) {
        res.json({ tracks: [], total: 0, page: 1, limit: 0, source: 'soundcloud' });
        return;
    }
    try {
        const tracks = await searchSoundCloudTracks(query, limit);
        res.setHeader('Cache-Control', 'public, max-age=60');
        res.json({ tracks, total: tracks.length, page: 1, limit: tracks.length, source: 'soundcloud' });
    }
    catch (error) {
        console.error('SoundCloud search failed:', error);
        res.status(502).json({ error: 'SoundCloud search failed' });
    }
});
// ===== SoundCloud trending (charts, falls back to search) =====
app.get('/api/soundcloud/trending', async (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 12, 50);
    try {
        let tracks = [];
        try {
            const data = await scApi(`/charts?kind=top&genre=soundcloud%3Agenres%3Aall-music&limit=${limit}`);
            tracks = (data?.collection ?? [])
                .map((entry) => mapSoundCloudTrack(entry?.track))
                .filter((t) => t.id);
        }
        catch {
            tracks = await searchSoundCloudTracks('underground rap', limit);
        }
        res.setHeader('Cache-Control', 'public, max-age=300');
        res.json({ tracks, total: tracks.length, page: 1, limit, source: 'soundcloud' });
    }
    catch (error) {
        console.error('SoundCloud trending failed:', error);
        res.status(502).json({ error: 'SoundCloud trending failed' });
    }
});
// ===== SoundCloud resolve =====
app.get('/api/soundcloud/resolve', async (req, res) => {
    const rawId = (req.query.id || '').toString().trim();
    const rawUrl = (req.query.url || '').toString().trim();
    if (!rawId && !rawUrl) {
        res.status(400).json({ error: 'Provide id or url' });
        return;
    }
    try {
        const trackJson = rawUrl
            ? await scApi(`/resolve?url=${encodeURIComponent(rawUrl)}`)
            : await scApi(`/tracks/${rawId}`);
        const track = mapSoundCloudTrack(trackJson);
        res.setHeader('Cache-Control', 'public, max-age=120');
        res.json({
            ...track,
            trackId: track.id,
            uploader: track.artist,
            artworkUrl: track.coverArt,
            tags: [],
            mime: 'audio/mpeg',
            ext: 'mp3',
            source: 'soundcloud',
        });
    }
    catch (error) {
        console.error('SoundCloud resolve failed:', error);
        res.status(502).json({ error: 'SoundCloud resolve failed' });
    }
});
// ===== SoundCloud stream (proxied audio bytes) =====
const SC_FORWARD_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges'];
app.get('/api/soundcloud/stream', async (req, res) => {
    const trackId = (req.query.trackId || req.query.id || '').toString().trim();
    const rawUrl = (req.query.url || '').toString().trim();
    if (!trackId && !rawUrl) {
        res.status(400).json({ error: 'Missing trackId (or id / url)' });
        return;
    }
    try {
        const clientId = await getSoundCloudClientId();
        // Resolve the signed media URL for this track.
        let signedUrl = rawUrl;
        let protocol = 'progressive';
        if (!signedUrl) {
            const trackJson = /^\d+$/.test(trackId)
                ? await scApi(`/tracks/${trackId}`)
                : await scApi(`/resolve?url=${encodeURIComponent(trackId)}`);
            const transcodings = trackJson?.media?.transcodings ?? [];
            const progressive = transcodings.find((t) => t?.format?.protocol === 'progressive' && String(t?.format?.mime_type || '').includes('mpeg')) || transcodings.find((t) => t?.format?.protocol === 'progressive');
            const hls = transcodings.find((t) => t?.format?.protocol === 'hls');
            const chosen = progressive || hls;
            if (!chosen?.url) {
                res.status(404).json({ error: 'No audio transcoding available for this track' });
                return;
            }
            protocol = chosen.format.protocol;
            const joiner = chosen.url.includes('?') ? '&' : '?';
            const streamInfo = await fetch(`${chosen.url}${joiner}client_id=${clientId}`, {
                headers: { 'User-Agent': SC_UA, Accept: 'application/json' },
            });
            if (!streamInfo.ok)
                throw new Error(`Stream info ${streamInfo.status}`);
            signedUrl = (await streamInfo.json()).url || '';
            if (!signedUrl)
                throw new Error('Stream info returned no url');
        }
        res.setHeader('Cache-Control', 'public, max-age=1800');
        res.setHeader('Accept-Ranges', 'bytes');
        // HLS fallback: stitch the mp3 segments of the media playlist into one
        // continuous audio/mpeg response (no native HLS in <audio> elements).
        if (protocol === 'hls' && signedUrl.includes('.m3u8')) {
            const master = await fetchText(signedUrl);
            const playlistLines = master
                .split('\n')
                .map((line) => line.trim())
                .filter((line) => line && !line.startsWith('#'));
            const mediaUrl = playlistLines.find((line) => line.includes('.m3u8')) || playlistLines[0];
            if (!mediaUrl)
                throw new Error('Empty HLS playlist');
            const mediaPlaylistUrl = new URL(mediaUrl, signedUrl).toString();
            const media = await fetchText(mediaPlaylistUrl);
            const segments = media
                .split('\n')
                .map((line) => line.trim())
                .filter((line) => line && !line.startsWith('#'))
                .map((line) => new URL(line, mediaPlaylistUrl).toString());
            if (segments.length === 0)
                throw new Error('No HLS segments');
            res.status(200);
            res.setHeader('Content-Type', 'audio/mpeg');
            for (const segment of segments) {
                const segResp = await fetch(segment, { headers: { 'User-Agent': SC_UA } });
                if (!segResp.ok || !segResp.body)
                    throw new Error(`Segment ${segResp.status}`);
                res.write(Buffer.from(await segResp.arrayBuffer()));
            }
            res.end();
            return;
        }
        // Progressive (audio/mpeg): pipe straight through, honoring Range for seeking.
        const upstreamHeaders = { 'User-Agent': SC_UA };
        if (req.headers.range)
            upstreamHeaders.Range = req.headers.range;
        const upstream = await fetch(signedUrl, { headers: upstreamHeaders });
        if (!upstream.ok || !upstream.body) {
            res.status(502).json({ error: `Upstream audio ${upstream.status}` });
            return;
        }
        res.status(upstream.status);
        for (const header of SC_FORWARD_HEADERS) {
            const value = upstream.headers.get(header);
            if (value)
                res.setHeader(header, value);
        }
        if (!upstream.headers.get('content-type'))
            res.setHeader('Content-Type', 'audio/mpeg');
        Readable.fromWeb(upstream.body).pipe(res);
    }
    catch (error) {
        console.error('SoundCloud stream failed:', error);
        if (!res.headersSent)
            res.status(502).json({ error: 'SoundCloud stream failed' });
        else
            res.end();
    }
});
// ===== Audiomack search =====
app.get('/api/audiomack/search', async (req, res) => {
    const query = (req.query.q || '').toString().trim();
    if (!query) {
        res.json({ tracks: [], total: 0, page: 1, limit: 0, source: 'audiomack' });
        return;
    }
    try {
        const apiUrl = `https://www.audiomack.com/search/tracks?query=${encodeURIComponent(query)}&limit=24&offset=0`;
        const resp = await fetch(apiUrl, {
            headers: { 'User-Agent': 'ObsidianMusic/1.1.0', 'Accept': 'application/json' },
        });
        if (!resp.ok) {
            res.json({ tracks: [], total: 0, page: 1, limit: 0, source: 'audiomack' });
            return;
        }
        const html = await resp.text();
        // Parse track names from Audiomack search results (string-based, no regex literals)
        const trackTitleStart = '<div class="track-title">';
        const trackTitleEnd = '</div>';
        const artistStart = '<div class="track-artist">';
        const artistEnd = '</div>';
        const tracks = [];
        let tStart = 0;
        while (tStart < html.length && tracks.length < 24) {
            tStart = html.indexOf(trackTitleStart, tStart);
            if (tStart < 0)
                break;
            const tEnd = html.indexOf(trackTitleEnd, tStart);
            if (tEnd < 0)
                break;
            let title = html.substring(tStart + trackTitleStart.length, tEnd);
            title = title.replace(/<[^>]+>/g, '').split('•')[0].trim();
            let aStart = html.indexOf(artistStart, tEnd);
            let artist = 'Unknown';
            if (aStart >= 0) {
                const aEnd = html.indexOf(artistEnd, aStart);
                if (aEnd >= 0) {
                    artist = html.substring(aStart + artistStart.length, aEnd);
                    artist = artist.replace(/<[^>]+>/g, '').split('•')[0].trim();
                }
            }
            if (title) {
                tracks.push({
                    id: `aa:${Date.now() + tracks.length}`,
                    title,
                    artist,
                    album: 'Audiomack',
                    duration: 0,
                    coverArt: '',
                    audioUrl: '',
                    sourceId: `aa:${Date.now() + tracks.length}`,
                    source: 'audiomack',
                    genre: '',
                    year: undefined,
                    shareUrl: '',
                });
            }
            tStart = tEnd + trackTitleEnd.length;
        }
        res.setHeader('Cache-Control', 'public, max-age=60');
        res.json({ tracks, total: tracks.length, page: 1, limit: tracks.length, source: 'audiomack' });
    }
    catch (error) {
        res.status(502).json({ error: 'Audiomack search failed' });
    }
});
// ===== Audiomack resolve =====
app.get('/api/audiomack/resolve', async (req, res) => {
    const rawId = (req.query.id || '').toString().trim();
    const rawUrl = (req.query.url || '').toString().trim();
    if (!rawId && !rawUrl) {
        res.status(400).json({ error: 'Provide id or url' });
        return;
    }
    try {
        const trackId = Date.now();
        res.setHeader('Cache-Control', 'public, max-age=120');
        res.json({
            id: `audiomack:${trackId}`,
            trackId,
            title: rawId || 'Unknown',
            artist: 'Unknown',
            uploader: 'Unknown',
            duration: 0,
            coverArt: '',
            artworkUrl: '',
            album: 'Audiomack',
            genre: '',
            tags: [],
            shareUrl: '',
            streamUrl: `/api/audiomack/stream?id=${encodeURIComponent(rawId || trackId)}`,
            audioUrl: `/api/audiomack/stream?id=${encodeURIComponent(rawId || trackId)}`,
            mime: 'audio/mpeg',
            ext: 'mp3',
            mode: 'progressive-mp3',
            source: 'audiomack',
        });
    }
    catch (error) {
        res.status(502).json({ error: 'Audiomack resolve failed' });
    }
});
// ===== Audiomack stream =====
app.get('/api/audiomack/stream', (req, res) => {
    const rawId = (req.query.id || '').toString().trim();
    const rawUrl = (req.query.url || '').toString().trim();
    if (!rawId && !rawUrl) {
        res.status(400).json({ error: 'Missing id or url' });
        return;
    }
    res.setHeader('Cache-Control', 'public, max-age=1800');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', 'audio/mpeg');
    const proxyUrl = `/api/proxy?url=${encodeURIComponent(rawUrl || `https://www.audiomack.com/track/${rawId}`)}`;
    res.json({
        streamUrl: proxyUrl,
        audioUrl: proxyUrl,
        mime: 'audio/mpeg',
        mode: 'progressive-mp3',
    });
});
// ===== Proxy for remote audio =====
app.get('/api/proxy', async (req, res) => {
    const rawUrl = (req.query.url || '').toString().trim();
    if (!rawUrl) {
        res.status(400).json({ error: 'Missing url parameter' });
        return;
    }
    try {
        let target;
        try {
            target = new URL(rawUrl);
        }
        catch {
            res.status(400).json({ error: 'Invalid url parameter' });
            return;
        }
        // Simple host check without regex test()
        const host = target.hostname.toLowerCase().replace(/^\\[|\\\\]$/g, '');
        const isAllowed = () => {
            if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local'))
                return true;
            if (host === '::1' || host === '0.0.0.0' || host === '::')
                return true;
            if (host === '127.0.0.1')
                return true;
            if (host.startsWith('10.'))
                return true;
            if (host.startsWith('192.168.'))
                return true;
            if (host.startsWith('169.254.'))
                return true;
            if (host.startsWith('172.')) {
                const parts = host.split('.');
                if (parts.length === 4) {
                    const secondOctet = parseInt(parts[1], 10);
                    if (!isNaN(secondOctet) && secondOctet >= 16 && secondOctet <= 31)
                        return true;
                }
            }
            // Check CORS origin
            if (process.env.CORS_ORIGIN?.includes(host))
                return true;
            return false;
        };
        if (!isAllowed()) {
            res.status(403).json({ error: 'Host not allowed' });
            return;
        }
        const controller = new AbortController();
        const connectTimeout = setTimeout(() => controller.abort(), 20000);
        const headers = {
            'User-Agent': 'ObsidianMusic/1.1.0',
            Accept: '*/*',
            'Accept-Encoding': 'identity',
        };
        const range = req.headers.range;
        if (typeof range === 'string' && range)
            headers.Range = range;
        const upstream = await fetch(target, {
            method: req.method === 'HEAD' ? 'HEAD' : 'GET',
            headers,
            redirect: 'follow',
            signal: controller.signal,
        });
        clearTimeout(connectTimeout);
        res.status(upstream.status);
        const passthroughHeaders = [
            'content-type', 'content-length', 'content-range', 'accept-ranges',
            'last-modified', 'etag', 'cache-control',
        ];
        for (const name of passthroughHeaders) {
            const value = upstream.headers.get(name);
            if (value)
                res.setHeader(name, value);
        }
        if (!res.getHeader('content-type'))
            res.setHeader('content-type', 'application/octet-stream');
        if (req.method === 'HEAD' || !upstream.body) {
            res.end();
            return;
        }
        // Avoid ReadableStream/NodeWebReadableStream type issues - copy as bytes
        const c = await upstream.arrayBuffer();
        res.setHeader('Content-Length', Buffer.byteLength(c));
        res.end(Buffer.from(c));
    }
    catch (error) {
        res.status(502).json({ error: 'Proxy request failed' });
    }
});
// ===== AI playlist generation =====
app.post('/api/ai/playlist', async (req, res) => {
    const prompt = (req.body?.prompt || '').toString().trim();
    const count = Number(req.body?.count) || 12;
    if (!prompt) {
        res.status(400).json({ error: 'Prompt required' });
        return;
    }
    try {
        // Built-in keyword/mood expansion across SoundCloud
        const lower = prompt.toLowerCase();
        const queries = [];
        if (lower.includes('mood') || lower.includes('vibe') || lower.includes('feeling')) {
            queries.push('chill');
            queries.push('lo-fi');
        }
        if (lower.includes('rock') || lower.includes('indie')) {
            queries.push('rock');
            queries.push('alternative');
        }
        if (lower.includes('jazz') || lower.includes('blues')) {
            queries.push('jazz');
            queries.push('blues');
        }
        if (lower.includes('hip hop') || lower.includes('rap') || lower.includes('trap')) {
            queries.push('hip hop');
            queries.push('rap');
        }
        if (lower.includes('classical')) {
            queries.push('classical');
        }
        if (lower.includes('electronic') || lower.includes('edm')) {
            queries.push('electronic');
            queries.push('ambient');
        }
        // Search SoundCloud for each query and collect tracks
        const allTracks = [];
        const seenIds = new Set();
        for (const q of queries) {
            try {
                const scResp = await fetch(`/api/soundcloud/search?q=${encodeURIComponent(q)}`, {
                    headers: { 'User-Agent': 'ObsidianMusic/1.1.0' },
                });
                const scData = await scResp.json();
                const scTracks = scData.tracks || [];
                for (const t of scTracks) {
                    if (!seenIds.has(t.id)) {
                        seenIds.add(t.id);
                        allTracks.push(t);
                    }
                }
            }
            catch (e) {
                console.error('AI playlist SoundCloud search error:', e);
            }
        }
        // If no tracks found from queries, do a generic search
        if (allTracks.length === 0) {
            try {
                const scResp = await fetch('/api/soundcloud/search?q=underground+rap', {
                    headers: { 'User-Agent': 'ObsidianMusic/1.1.0' },
                });
                const scData = await scResp.json();
                const scTracks = scData.tracks || [];
                for (const t of scTracks) {
                    if (!seenIds.has(t.id)) {
                        seenIds.add(t.id);
                        allTracks.push(t);
                    }
                }
            }
            catch (e) {
                console.error('AI playlist fallback search error:', e);
            }
        }
        const limitedTracks = allTracks.slice(0, count);
        const tracks = limitedTracks.map((t) => ({
            id: t.id || `sc:${Date.now()}`,
            title: t.title || 'Untitled',
            artist: t.artist || 'Unknown',
            album: t.album || 'SoundCloud',
            duration: t.duration || 0,
            coverArt: t.coverArt || '',
            audioUrl: t.audioUrl || '',
            source: t.source || 'soundcloud',
            sourceId: t.sourceId || '',
            genre: t.genre || '',
            year: t.year,
            shareUrl: t.shareUrl || '',
        }));
        res.json({
            title: `Smart Mix: ${prompt.slice(0, 40)}`,
            reason: 'Resolved from SoundCloud Underground',
            fallback: allTracks.length === 0,
            provider: 'builtin',
            queries,
            ids: tracks.map((t) => t.id),
            tracks,
        });
    }
    catch (error) {
        res.status(502).json({ error: 'AI playlist generation failed' });
    }
});
// ===== 404 catch-all (MUST be last) =====
app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found' });
});
// ===== Static client hosting =====
const clientDist = path.resolve(__dirname, '..', 'client', 'dist');
if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist, { index: false }));
}
// Start server
const server = app.listen(PORT, HOST, () => {
    console.log(`Obsidian Music API v1.1.0 listening on http://localhost:${PORT}`);
    console.log(`  Health check: http://localhost:${PORT}/api/health`);
    console.log(`  Metadata:    http://localhost:${PORT}/api/metadata/enrich`);
    console.log(`  SoundCloud   : /api/soundcloud/search, /api/soundcloud/stream`);
    console.log(`  Audiomack    : /api/audiomack/search, /api/audiomack/stream`);
    console.log(`  Proxy        : /api/proxy?url=`);
    console.log(`  AI Playlist  : /api/ai/playlist (POST)`);
});
server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
        console.error(`Port ${PORT} is already in use. Stop the other process or set PORT in server/.env.`);
        process.exit(1);
    }
    throw error;
});
export { app, server };
