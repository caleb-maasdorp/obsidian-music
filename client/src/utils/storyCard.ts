/**
 * 9:16 story Share Card rendered on an HTML5 <canvas> (1080x1920).
 * Uses the album cover, the palette extracted from the artwork, a glass
 * gradient backdrop and a subtle deterministic waveform. No external deps.
 */

import { proxyUrl } from '../api/base';

export interface StoryCardData {
  title: string;
  artist: string;
  album?: string;
  year?: number;
  coverArt?: string;
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

function loadImage(src: string | undefined): Promise<HTMLImageElement | null> {
  if (!src) return Promise.resolve(null);
  return new Promise((resolve) => {
    const image = new Image();
    let settled = false;
    const finish = (value: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    image.crossOrigin = 'anonymous';
    image.onload = () => finish(image);
    image.onerror = () => finish(null);
    try {
      image.src = /^https?:\/\//i.test(src) ? proxyUrl(src) : src;
    } catch {
      finish(null);
    }
    window.setTimeout(() => finish(null), 5000);
  });
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth || !line) {
      line = candidate;
    } else {
      lines.push(line);
      line = word;
      if (lines.length >= maxLines) break;
    }
  }
  if (lines.length < maxLines && line) lines.push(line);
  if (lines.length === maxLines) {
    let last = lines[maxLines - 1];
    const allText = words.join(' ');
    const displayed = lines.slice(0, maxLines).join(' ');
    if (displayed.length < allText.length) {
      while (last.length > 1 && ctx.measureText(`${last}...`).width > maxWidth) {
        last = last.slice(0, -1);
      }
      lines[maxLines - 1] = `${last.replace(/[\s.,-]+$/, '')}...`;
    }
  }
  return lines;
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let trimmed = text;
  while (trimmed.length > 1 && ctx.measureText(`${trimmed}...`).width > maxWidth) {
    trimmed = trimmed.slice(0, -1);
  }
  return `${trimmed.replace(/\s+$/, '')}...`;
}

function seededWave(seed: string, count: number): number[] {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  const bars: number[] = [];
  for (let index = 0; index < count; index += 1) {
    hash = (Math.imul(hash, 1664525) + 1013904223) >>> 0;
    const normalized = hash / 0xffffffff;
    const envelope = 1 - Math.abs((index / Math.max(1, count - 1)) * 2 - 1);
    bars.push(0.16 + normalized * (0.35 + envelope * 0.65));
  }
  return bars;
}

function drawOrb(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  color: string,
  alpha: number,
): void {
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
  gradient.addColorStop(0, color);
  gradient.addColorStop(0.55, color);
  gradient.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

export async function renderStoryCard(
  canvas: HTMLCanvasElement,
  data: StoryCardData,
  palette: string[],
): Promise<void> {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas rendering is unavailable in this browser.');

  const W = 1080;
  const H = 1920;
  canvas.width = W;
  canvas.height = H;

  const colors = palette.length > 0 ? palette : ['rgb(16, 185, 129)', 'rgb(59, 130, 246)', 'rgb(168, 85, 247)'];
  const colorA = colors[0];
  const colorB = colors[1] ?? colorA;
  const colorC = colors[2] ?? colorB;

  // Deep obsidian base + dynamic album color wash.
  ctx.fillStyle = '#09090b';
  ctx.fillRect(0, 0, W, H);
  const background = ctx.createLinearGradient(0, 0, W, H);
  background.addColorStop(0, '#17171d');
  background.addColorStop(0.5, '#0c0c10');
  background.addColorStop(1, '#09090b');
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, W, H);

  drawOrb(ctx, 150, 260, 620, colorA, 0.62);
  drawOrb(ctx, 980, 620, 560, colorB, 0.5);
  drawOrb(ctx, 240, 1500, 560, colorC, 0.42);

  // Darkening veil for legibility.
  const veil = ctx.createLinearGradient(0, 0, 0, H);
  veil.addColorStop(0, 'rgba(9, 9, 11, 0.08)');
  veil.addColorStop(0.55, 'rgba(9, 9, 11, 0.2)');
  veil.addColorStop(1, 'rgba(9, 9, 11, 0.78)');
  ctx.fillStyle = veil;
  ctx.fillRect(0, 0, W, H);

  // Frosted glass story frame.
  ctx.save();
  roundRectPath(ctx, 48, 48, W - 96, H - 96, 76);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.stroke();
  ctx.restore();

  // Top brand row.
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(245, 245, 247, 0.92)';
  ctx.font = '800 32px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText('8SPINE', 108, 142);
  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(245, 245, 247, 0.5)';
  ctx.font = '700 22px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText('OBSIDIAN MUSIC', W - 108, 142);

  // Cover artwork with color-matched glow.
  const coverSize = 744;
  const coverX = (W - coverSize) / 2;
  const coverY = 256;
  const cover = await loadImage(data.coverArt);

  ctx.save();
  roundRectPath(ctx, coverX, coverY, coverSize, coverSize, 60);
  ctx.shadowColor = colorA;
  ctx.shadowBlur = 130;
  ctx.shadowOffsetY = 34;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
  ctx.fill();
  ctx.restore();

  ctx.save();
  roundRectPath(ctx, coverX, coverY, coverSize, coverSize, 60);
  ctx.clip();
  if (cover) {
    ctx.drawImage(cover, coverX, coverY, coverSize, coverSize);
  } else {
    const coverGradient = ctx.createLinearGradient(coverX, coverY, coverX + coverSize, coverY + coverSize);
    coverGradient.addColorStop(0, colorA);
    coverGradient.addColorStop(0.55, colorB);
    coverGradient.addColorStop(1, colorC);
    ctx.fillStyle = coverGradient;
    ctx.fillRect(coverX, coverY, coverSize, coverSize);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.textAlign = 'center';
    ctx.font = '800 64px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText('8SPINE', W / 2, coverY + coverSize / 2);
  }
  ctx.restore();

  ctx.save();
  roundRectPath(ctx, coverX, coverY, coverSize, coverSize, 60);
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.stroke();
  ctx.restore();

  // Title + artist.
  const textWidth = W - 220;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.font = '800 66px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  const titleLines = wrapLines(ctx, data.title || 'Untitled', textWidth, 2);
  let cursorY = 1234;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.97)';
  for (const line of titleLines) {
    ctx.fillText(line, W / 2, cursorY);
    cursorY += 78;
  }

  ctx.font = '600 36px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillStyle = 'rgba(245, 245, 247, 0.72)';
  ctx.fillText(fitText(ctx, data.artist || 'Unknown Artist', textWidth), W / 2, cursorY + 10);

  const albumLine = [data.album, data.year ? String(data.year) : ''].filter(Boolean).join(' - ');
  if (albumLine) {
    ctx.font = '500 26px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillStyle = 'rgba(245, 245, 247, 0.42)';
    ctx.fillText(fitText(ctx, albumLine, textWidth), W / 2, cursorY + 62);
  }

  // Subtle waveform across the lower card.
  const bars = seededWave(`${data.artist}|${data.title}`, 44);
  const barWidth = 9;
  const gap = 9;
  const totalWidth = bars.length * barWidth + (bars.length - 1) * gap;
  const startX = (W - totalWidth) / 2;
  const centerY = 1640;
  const maxBarHeight = 132;
  const waveGradient = ctx.createLinearGradient(startX, 0, startX + totalWidth, 0);
  waveGradient.addColorStop(0, colorA);
  waveGradient.addColorStop(0.5, colorB);
  waveGradient.addColorStop(1, colorC);
  ctx.save();
  ctx.globalAlpha = 0.8;
  ctx.fillStyle = waveGradient;
  bars.forEach((value, index) => {
    const height = Math.max(10, value * maxBarHeight);
    const x = startX + index * (barWidth + gap);
    roundRectPath(ctx, x, centerY - height / 2, barWidth, height, barWidth / 2);
    ctx.fill();
  });
  ctx.restore();

  // Footer.
  ctx.textAlign = 'left';
  ctx.font = '700 23px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillStyle = 'rgba(245, 245, 247, 0.48)';
  ctx.fillText('NOW PLAYING', 108, 1790);
  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(245, 245, 247, 0.68)';
  ctx.fillText('8SPINE', W - 108, 1790);
}
