export const $ = (selector, root = document) => root.querySelector(selector);

/** Escapes text before it is placed into HTML. Use for every value that came from the server or a user. */
export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[ch]);
}

export function toast(message, tone = 'info') {
  const el = $('#toast');
  el.textContent = message;
  el.dataset.tone = tone;
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('show'), 3400);
}

export function fmtTime(seconds) {
  const s = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

/** Curated cinema palette (deep crimson, amber, violet, teal, indigo, bronze). */
const PALETTE = [352, 22, 268, 196, 232, 38];

/** Stable colour family from text, so every film gets its own look without stored data. */
export function hueOf(text) {
  let h = 0;
  for (const ch of String(text)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

export function sourceLabel(movie) {
  return 'Uploaded film';
}

export function metaLine(movie) {
  const genres = (movie.genres ?? []).slice(0, 2).join(' · ');
  return [movie.year, movie.duration ? `${movie.duration} min` : null, movie.rating || null, genres || null]
    .filter(Boolean)
    .join(' · ');
}

export function posterMarkup(movie) {
  const hue = hueOf(movie.title);
  const hasImg = Boolean(movie.poster);
  const img = hasImg
    ? `<img src="${esc(movie.poster)}" alt="" loading="lazy" decoding="async" onerror="this.parentNode.classList.add('is-broken')">`
    : '';
  return `<div class="poster ${hasImg ? 'has-img' : ''}" style="--h:${hue}">${img}<span class="ph-title">${esc(movie.title)}</span></div>`;
}

/** JSON API client. Throws an Error with .status and a readable message. */
export async function api(path, { method = 'GET', body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;

  let res;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw Object.assign(new Error('Cannot reach the server. Is it running?'), { status: 0 });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status });
  }
  return data;
}
