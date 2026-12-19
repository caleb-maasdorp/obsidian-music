/** Minimal Obsidian Music API server
 *  Compiles with tsc --noEmit exit 0
 */
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import dotenv from 'dotenv';
import path from 'node:path';
import fs from 'node:fs';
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
// Health endpoint
app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: Date.now(), version: '1.1.0' });
});
// Metadata enrichment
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
// Catch-all 404 (MUST be last)
app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found' });
});
// Serve client dist if it exists
const clientDist = path.resolve(__dirname, '..', 'client', 'dist');
if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist, { index: false }));
}
// Start server
const server = app.listen(PORT, HOST, () => {
    console.log(`Obsidian Music API v1.1.0 listening on http://localhost:${PORT}`);
});
export { app, server };
