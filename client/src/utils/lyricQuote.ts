/**
 * Lyric quote Share card rendered on an HTML5 <canvas>.
 * Supports 9:16 (1080x1920) and 1:1 (1080x1080) ratios and four background
 * styles. Intentionally unbranded: only the selected lyric lines, a small
 * album cover, the track title and the artist name are drawn.
 */

import { drawOrb, fitText, loadImage, roundRectPath, wrapLines } from './storyCard';

export type LyricQuoteBackground = 'gradient' | 'cover' | 'obsidian' | 'glass';
export type LyricQuoteRatio = '9:16' | '1:1';

export interface LyricQuoteData {
  lines: string[];
  title: string;
  artist: string;
  coverArt?: string;
}

export interface LyricQuoteOptions {
  background: LyricQuoteBackground;
  ratio: LyricQuoteRatio;
}

const FONT = 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

function paintAlbumGradient(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  colorA: string,
  colorB: string,
  colorC: string,
): void {
  ctx.fillStyle = '#0a0a0d';
  ctx.fillRect(0, 0, W, H);

  const wash = ctx.createLinearGradient(0, 0, W, H);
  wash.addColorStop(0, colorA);
  wash.addColorStop(0.55, colorB);
  wash.addColorStop(1, '#09090b');
  ctx.save();
  ctx.globalAlpha = 0.5;
  ctx.fillStyle = wash;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();

  const span = Math.max(W, H);
  drawOrb(ctx, W * 0.12, H * 0.16, span * 0.55, colorA, 0.52);
  drawOrb(ctx, W * 0.92, H * 0.44, span * 0.5, colorB, 0.42);
  drawOrb(ctx, W * 0.2, H * 0.92, span * 0.5, colorC, 0.36);

  const veil = ctx.createLinearGradient(0, 0, 0, H);
  veil.addColorStop(0, 'rgba(9, 9, 11, 0.18)');
  veil.addColorStop(0.58, 'rgba(9, 9, 11, 0.3)');
  veil.addColorStop(1, 'rgba(9, 9, 11, 0.78)');
  ctx.fillStyle = veil;
  ctx.fillRect(0, 0, W, H);
}

export async function renderLyricQuote(
  canvas: HTMLCanvasElement,
  data: LyricQuoteData,
  palette: string[],
  options: LyricQuoteOptions,
): Promise<void> {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas rendering is unavailable in this browser.');

  const story = options.ratio === '9:16';
  const W = 1080;
  const H = story ? 1920 : 1080;
  canvas.width = W;
  canvas.height = H;

  const colors = palette.length > 0 ? palette : ['rgb(16, 185, 129)', 'rgb(59, 130, 246)', 'rgb(168, 85, 247)'];
  const colorA = colors[0];
  const colorB = colors[1] ?? colorA;
  const colorC = colors[2] ?? colorB;

  const cover = await loadImage(data.coverArt);

  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#09090b';
  ctx.fillRect(0, 0, W, H);

  // ===== Background style =====
  if (options.background === 'cover') {
    if (cover) {
      ctx.save();
      try {
        ctx.filter = 'blur(64px) brightness(0.58) saturate(1.25)';
      } catch {
        // Filter is best-effort; the dark veil below keeps text legible either way.
      }
      const scale = Math.max(W / cover.width, H / cover.height) * 1.3;
      const drawW = cover.width * scale;
      const drawH = cover.height * scale;
      ctx.drawImage(cover, (W - drawW) / 2, (H - drawH) / 2, drawW, drawH);
      ctx.restore();
    } else {
      paintAlbumGradient(ctx, W, H, colorA, colorB, colorC);
    }
    const veil = ctx.createLinearGradient(0, 0, 0, H);
    veil.addColorStop(0, 'rgba(9, 9, 11, 0.38)');
    veil.addColorStop(0.5, 'rgba(9, 9, 11, 0.28)');
    veil.addColorStop(1, 'rgba(9, 9, 11, 0.82)');
    ctx.fillStyle = veil;
    ctx.fillRect(0, 0, W, H);
  } else if (options.background === 'obsidian') {
    ctx.fillStyle = '#09090b';
    ctx.fillRect(0, 0, W, H);
    const glow = ctx.createRadialGradient(W / 2, H * 0.36, 0, W / 2, H * 0.36, Math.max(W, H) * 0.72);
    glow.addColorStop(0, 'rgba(255, 255, 255, 0.08)');
    glow.addColorStop(0.55, 'rgba(255, 255, 255, 0.025)');
    glow.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);
  } else if (options.background === 'glass') {
    paintAlbumGradient(ctx, W, H, colorA, colorB, colorC);
    const frost = ctx.createLinearGradient(0, 0, W, H);
    frost.addColorStop(0, 'rgba(255, 255, 255, 0.22)');
    frost.addColorStop(0.48, 'rgba(255, 255, 255, 0.07)');
    frost.addColorStop(1, 'rgba(255, 255, 255, 0.13)');
    ctx.fillStyle = frost;
    ctx.fillRect(0, 0, W, H);
    ctx.save();
    roundRectPath(ctx, 36, 36, W - 72, H - 72, 56);
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.stroke();
    ctx.restore();
  } else {
    paintAlbumGradient(ctx, W, H, colorA, colorB, colorC);
  }

  // ===== Selected lyric lines (1–3) =====
  const lines = data.lines
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 3);
  const maxWidth = W - 220;
  const baseSize =
    lines.length <= 1 ? (story ? 96 : 88) : lines.length === 2 ? (story ? 84 : 76) : story ? 70 : 64;
  ctx.font = `800 ${baseSize}px ${FONT}`;
  const wrapped = lines.map((line) => wrapLines(ctx, line, maxWidth, 2));
  const lineHeight = Math.round(baseSize * 1.18);
  const gap = Math.round(baseSize * 0.52);
  const totalHeight = wrapped.reduce(
    (sum, sub, index) => sum + sub.length * lineHeight + (index < wrapped.length - 1 ? gap : 0),
    0,
  );

  const centerY = story ? H * 0.42 : H * 0.4;
  let cursorY = centerY - totalHeight / 2;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.98)';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
  ctx.shadowBlur = 26;
  ctx.shadowOffsetY = 6;
  for (const subLines of wrapped) {
    for (const text of subLines) {
      ctx.fillText(text, W / 2, cursorY);
      cursorY += lineHeight;
    }
    cursorY += gap;
  }
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;

  // ===== Small album cover + title + artist (no branding) =====
  const coverSize = story ? 128 : 112;
  const coverX = (W - coverSize) / 2;
  const coverY = story ? H - 340 : H - 276;
  if (cover) {
    ctx.save();
    roundRectPath(ctx, coverX, coverY, coverSize, coverSize, 26);
    ctx.clip();
    ctx.drawImage(cover, coverX, coverY, coverSize, coverSize);
    ctx.restore();
  } else {
    const gradient = ctx.createLinearGradient(coverX, coverY, coverX + coverSize, coverY + coverSize);
    gradient.addColorStop(0, colorA);
    gradient.addColorStop(1, colorB);
    ctx.save();
    roundRectPath(ctx, coverX, coverY, coverSize, coverSize, 26);
    ctx.clip();
    ctx.fillStyle = gradient;
    ctx.fillRect(coverX, coverY, coverSize, coverSize);
    ctx.restore();
  }
  ctx.save();
  roundRectPath(ctx, coverX, coverY, coverSize, coverSize, 26);
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
  ctx.stroke();
  ctx.restore();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.font = `800 ${story ? 40 : 36}px ${FONT}`;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
  ctx.fillText(fitText(ctx, data.title || 'Untitled', maxWidth), W / 2, coverY + coverSize + (story ? 62 : 54));

  ctx.font = `600 ${story ? 30 : 27}px ${FONT}`;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.62)';
  ctx.fillText(fitText(ctx, data.artist || 'Unknown Artist', maxWidth), W / 2, coverY + coverSize + (story ? 108 : 96));
}
