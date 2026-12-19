/**
 * Inline SVG placeholder cover art (data URI), so empty artwork never triggers an extra network request.
 */
const COVER_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 300">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#24242B"/>
      <stop offset="0.55" stop-color="#131318"/>
      <stop offset="1" stop-color="#0B2B22"/>
    </linearGradient>
  </defs>
  <rect width="300" height="300" fill="url(#g)"/>
  <circle cx="150" cy="150" r="98" fill="none" stroke="rgba(255,255,255,0.07)" stroke-width="22"/>
  <circle cx="150" cy="150" r="66" fill="none" stroke="rgba(255,255,255,0.06)" stroke-width="12"/>
  <circle cx="150" cy="150" r="40" fill="#10B981"/>
  <path d="M139 130v40l32-20z" fill="#04140E"/>
</svg>`;

export const PLACEHOLDER_COVER = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(COVER_SVG.trim())}`;
