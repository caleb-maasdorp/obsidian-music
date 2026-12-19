/**
 * Shared server helpers used by the catalog modules.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
/** Browser-like UA for public web catalog endpoints (SoundCloud, Jamendo CDN). */
export const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
/** Locates the server/data directory both when running .ts directly and from dist/. */
export function resolveDataDir() {
    const candidates = [
        process.env.OBSIDIAN_DATA_DIR || '',
        path.resolve(__dirname, '..', 'data'),
        path.resolve(__dirname, '..', '..', 'data'),
        path.resolve(process.cwd(), 'data'),
        path.resolve(process.cwd(), 'server', 'data'),
    ].filter(Boolean);
    for (const candidate of candidates) {
        try {
            if (fs.existsSync(path.join(candidate, 'jamendo-fallback.json')))
                return candidate;
        }
        catch {
            // Try the next candidate.
        }
    }
    return path.resolve(__dirname, '..', 'data');
}
export function queryString(value) {
    return typeof value === 'string' ? value.trim() : '';
}
export function clampInt(value, fallback, min, max) {
    const parsed = Number.parseInt(String(value ?? ''), 10);
    if (!Number.isFinite(parsed))
        return fallback;
    return Math.min(max, Math.max(min, parsed));
}
export async function readJson(response) {
    const text = await response.text();
    try {
        return JSON.parse(text);
    }
    catch {
        return null;
    }
}
export async function readJsonSafe(response) {
    return (await readJson(response));
}
export function normalizeText(value) {
    return value
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}
export function tokenize(value) {
    return normalizeText(value)
        .split(/[^a-z0-9]+/)
        .filter((token) => token.length > 1);
}
export function stripHtml(value) {
    return value
        .replace(/<[^>]*>/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#0?39;|&apos;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&nbsp;/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}
export function titleCase(value) {
    return value.replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}
/** Deterministic 32-bit string hash (FNV-1a). */
export function hashString(value) {
    let hash = 0x811c9dc5;
    for (let index = 0; index < value.length; index += 1) {
        hash ^= value.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193);
    }
    return hash >>> 0;
}
/** Runs an async mapper with bounded concurrency, preserving input order. */
export async function mapLimit(items, limit, mapper) {
    const results = new Array(items.length);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
        while (cursor < items.length) {
            const index = cursor;
            cursor += 1;
            results[index] = await mapper(items[index], index);
        }
    });
    await Promise.all(workers);
    return results;
}
