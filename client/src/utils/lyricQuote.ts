/**
 * Lyric quote Share card rendered on an HTML5 <canvas>.
 * Supports 9:16 (1080x1920) and 1:1 (1080x1080) ratios and four background
 * styles. Intentionally unbranded: only the selected lyric lines, a small
 * album cover, the track title and the artist name are drawn.
 *
 * Design notes:
 * - The quote lives inside a frosted-glass rounded card with a hairline light
 *   border and soft drop shadow.
 * - Selected lines wrap freely (never truncated with an ellipsis); the type
 *   scales between 44px and 56px from the total character count.
 * - 80px horizontal padding keeps typography crisp and airy on every ratio.
 * - Footer row: 64x64 rounded-xl album cover + bold track title + artist.
 */

import { drawOrb, loadImage, roundRectPath } from './storyCard';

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
const CARD_INSET = 60;
const CARD_RADIUS = 56;
const CARD_PADDING_X = 80;
const COVER_SIZE = 64;
const COVER_RADIUS = 16;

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
  drawOrb(ctx, W * 0.12, H * 0.16, span * 0.55, colorA, 0.56);
  drawOrb(ctx, W * 0.92, H * 0.44, span * 0.5, colorB, 0.46);
  drawOrb(ctx, W * 0.2, H * 0.92, span * 0.5, colorC, 0.4);

  const veil = ctx.createLinearGradient(0, 0, 0, H);
  veil.addColorStop(0, 'rgba(9, 9, 11, 0.16)');
  veil.addColorStop(0.58, 'rgba(9, 9, 11, 0.28)');
  veil.addColorStop(1, 'rgba(9, 9, 11, 0.78)');
  ctx.fillStyle = veil;
  ctx.fillRect(0, 0, W, H);
}

function paintBlurredCover(
  ctx: CanvasRenderingContext2D,
  cover: HTMLImageElement,
  W: number,
  H: number,
  blur: number,
  brightness: number,
): void {
  ctx.save();
  try {
    ctx.filter = `blur(${blur}px) brightness(${brightness}) saturate(1.25)`;
  } catch {
    // Filter is best-effort; the dark veil below keeps text legible either way.
  }
  const scale = Math.max(W / cover.width, H / cover.height) * 1.3;
  const drawW = cover.width * scale;
  const drawH = cover.height * scale;
  ctx.drawImage(cover, (W - drawW) / 2, (H - drawH) / 2, drawW, drawH);
  ctx.restore();
}

/** Dynamic quote type size: always 44–56px based on total character count. */
function quoteFontSize(lineCount: number, totalChars: number): number {
  if (lineCount <= 1) {
    if (totalChars <= 24) return 56;
    if (totalChars <= 40) return 52;
    if (totalChars <= 64) return 48;
    return 44;
  }
  if (lineCount === 2) {
    if (totalChars <= 40) return 56;
    if (totalChars <= 64) return 52;
    if (totalChars <= 90) return 48;
    return 44;
  }
  if (totalChars <= 60) return 54;
  if (totalChars <= 90) return 50;
  if (totalChars <= 130) return 47;
  return 44;
}

/**
 * Word-wraps text to `maxWidth` with no line cap and zero ellipsis. Overlong
 * single words are broken by character so nothing ever overflows the card.
 */
function wrapQuoteLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = '';

  const pushWord = (word: string) => {
    if (ctx.measureText(word).width <= maxWidth) return word;
    let chunk = '';
    for (const char of word) {
      const candidate = chunk + char;
      if (ctx.measureText(candidate).width > maxWidth && chunk) {
        lines.push(chunk);
        chunk = char;
      } else {
        chunk = candidate;
      }
    }
    return chunk;
  };

  for (const rawWord of words) {
    const candidate = current ? `${current} ${rawWord}` : rawWord;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
      continue;
    }
    if (current) {
      lines.push(current);
      current = '';
    }
    current = pushWord(rawWord);
  }
  if (current) lines.push(current);
  return lines;
}

/** Draws text shrunk just enough to fit `maxWidth`, without adding an ellipsis. */
function fillFittedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  weight: number,
  startSize: number,
  minSize: number,
): void {
  let size = startSize;
  ctx.font = `${weight} ${size}px ${FONT}`;
  while (size > minSize && ctx.measureText(text).width > maxWidth) {
    size -= 1;
    ctx.font = `${weight} ${size}px ${FONT}`;
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y - size * 1.4, maxWidth, size * 2.2);
  ctx.clip();
  ctx.fillText(text, x, y);
  ctx.restore();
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
      paintBlurredCover(ctx, cover, W, H, 64, 0.58);
    } else {
      paintAlbumGradient(ctx, W, H, colorA, colorB, colorC);
    }
    const veil = ctx.createLinearGradient(0, 0, 0, H);
    veil.addColorStop(0, 'rgba(9, 9, 11, 0.34)');
    veil.addColorStop(0.5, 'rgba(9, 9, 11, 0.26)');
    veil.addColorStop(1, 'rgba(9, 9, 11, 0.8)');
    ctx.fillStyle = veil;
    ctx.fillRect(0, 0, W, H);
  } else if (options.background === 'obsidian') {
    ctx.fillStyle = '#09090b';
    ctx.fillRect(0, 0, W, H);
    const glow = ctx.createRadialGradient(W / 2, H * 0.36, 0, W / 2, H * 0.36, Math.max(W, H) * 0.72);
    glow.addColorStop(0, 'rgba(255, 255, 255, 0.09)');
    glow.addColorStop(0.55, 'rgba(255, 255, 255, 0.03)');
    glow.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);
  } else if (options.background === 'glass') {
    if (cover) paintBlurredCover(ctx, cover, W, H, 72, 0.62);
    else paintAlbumGradient(ctx, W, H, colorA, colorB, colorC);
    const frost = ctx.createLinearGradient(0, 0, W, H);
    frost.addColorStop(0, 'rgba(255, 255, 255, 0.2)');
    frost.addColorStop(0.48, 'rgba(255, 255, 255, 0.07)');
    frost.addColorStop(1, 'rgba(255, 255, 255, 0.12)');
    ctx.fillStyle = frost;
    ctx.fillRect(0, 0, W, H);
  } else {
    paintAlbumGradient(ctx, W, H, colorA, colorB, colorC);
  }

  // ===== Frosted glass card container =====
  const cardX = CARD_INSET;
  const cardY = CARD_INSET;
  const cardW = W - CARD_INSET * 2;
  const cardH = H - CARD_INSET * 2;

  // Soft drop shadow + translucent body.
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.5)';
  ctx.shadowBlur = 64;
  ctx.shadowOffsetY = 26;
  roundRectPath(ctx, cardX, cardY, cardW, cardH, CARD_RADIUS);
  ctx.fillStyle = 'rgba(8, 8, 12, 0.3)';
  ctx.fill();
  ctx.restore();

  const cardFill = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + cardH);
  cardFill.addColorStop(0, 'rgba(255, 255, 255, 0.15)');
  cardFill.addColorStop(0.45, 'rgba(255, 255, 255, 0.075)');
  cardFill.addColorStop(1, 'rgba(255, 255, 255, 0.045)');
  roundRectPath(ctx, cardX, cardY, cardW, cardH, CARD_RADIUS);
  ctx.fillStyle = cardFill;
  ctx.fill();

  // Subtle top sheen for the frosted-glass depth.
  const sheen = ctx.createLinearGradient(cardX, cardY, cardX, cardY + cardH * 0.45);
  sheen.addColorStop(0, 'rgba(255, 255, 255, 0.14)');
  sheen.addColorStop(1, 'rgba(255, 255, 255, 0)');
  roundRectPath(ctx, cardX, cardY, cardW, cardH, CARD_RADIUS);
  ctx.fillStyle = sheen;
  ctx.fill();

  roundRectPath(ctx, cardX, cardY, cardW, cardH, CARD_RADIUS);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.stroke();

  // ===== Quote content geometry =====
  const maxWidth = cardW - CARD_PADDING_X * 2;
  const lines = data.lines
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 3);
  const totalChars = lines.join(' ').length;
  const fontSize = quoteFontSize(lines.length, totalChars);
  const lineHeight = Math.round(fontSize * 1.32);
  const quoteGap = Math.round(fontSize * 0.5);

  ctx.font = `800 ${fontSize}px ${FONT}`;
  const wrapped = lines.map((line) => wrapQuoteLines(ctx, line, maxWidth));
  const totalHeight = wrapped.reduce(
    (sum, sub, index) => sum + sub.length * lineHeight + (index < wrapped.length - 1 ? quoteGap : 0),
    0,
  );

  const footerY = cardY + cardH - 64 - COVER_SIZE;
  const contentTop = cardY + 96;
  const contentBottom = footerY - 52;
  const centerY = contentTop + (contentBottom - contentTop) / 2;

  let cursorY = centerY - totalHeight / 2 + (lineHeight - fontSize) / 2;
  const centerX = cardX + cardW / 2;
  ctx.save();
  ctx.beginPath();
  ctx.rect(cardX + CARD_PADDING_X, contentTop, maxWidth, contentBottom - contentTop);
  ctx.clip();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
  ctx.shadowBlur = 28;
  ctx.shadowOffsetY = 6;
  ctx.font = `800 ${fontSize}px ${FONT}`;
  for (const subLines of wrapped) {
    for (const text of subLines) {
      ctx.fillText(text, centerX, cursorY);
      cursorY += lineHeight;
    }
    cursorY += quoteGap;
  }
  ctx.restore();

  // ===== Footer: 64x64 cover + bold track title + artist (no branding) =====
  const coverX = cardX + CARD_PADDING_X;
  const coverY = footerY;

  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.4)';
  ctx.shadowBlur = 20;
  ctx.shadowOffsetY = 8;
  roundRectPath(ctx, coverX, coverY, COVER_SIZE, COVER_SIZE, COVER_RADIUS);
  if (cover) {
    ctx.save();
    ctx.clip();
    ctx.drawImage(cover, coverX, coverY, COVER_SIZE, COVER_SIZE);
    ctx.restore();
  } else {
    const gradient = ctx.createLinearGradient(coverX, coverY, coverX + COVER_SIZE, coverY + COVER_SIZE);
    gradient.addColorStop(0, colorA);
    gradient.addColorStop(1, colorB);
    ctx.fillStyle = gradient;
    ctx.fill();
  }
  ctx.restore();

  roundRectPath(ctx, coverX, coverY, COVER_SIZE, COVER_SIZE, COVER_RADIUS);
  ctx.lineWidth = 1.25;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.26)';
  ctx.stroke();

  const textX = coverX + COVER_SIZE + 20;
  const footerMaxWidth = cardX + cardW - CARD_PADDING_X - textX;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';

  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.4)';
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 3;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.97)';
  fillFittedText(ctx, data.title || 'Untitled', textX, coverY + 27, footerMaxWidth, 800, 28, 20);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.68)';
  fillFittedText(ctx, data.artist || 'Unknown Artist', textX, coverY + 54, footerMaxWidth, 600, 22, 17);
  ctx.restore();
}
