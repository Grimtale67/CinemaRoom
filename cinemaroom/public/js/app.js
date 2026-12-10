import { $, esc, toast, api, hueOf, metaLine, posterMarkup, sourceLabel } from './util.js';
import { mountLobby, mountRoom } from './room.js';
import { mountAdmin } from './admin.js';

const app = $('#app');
let renderToken = 0;
let teardown = null;

const LOGO = `<svg class="brand-mark" viewBox="0 0 32 32" aria-hidden="true">
  <circle cx="16" cy="16" r="13.5" fill="none" stroke="#e8c17a" stroke-width="2"/>
  <circle cx="16" cy="16" r="3.6" fill="#e8c17a"/>
  <path d="M16 5.5v5M16 21.5v5M5.5 16h5M21.5 16h5" stroke="#e8c17a" stroke-width="2" stroke-linecap="round"/>
</svg>`;

function shell(content) {
  app.innerHTML = `
    <header class="topbar">
      <a class="brand" href="#/" aria-label="Cinemaroom home">${LOGO}<span>Cinema<b>room</b></span></a>
      <nav class="nav">
        <a href="#/">Films</a>
        <a href="#/rooms">Party rooms</a>
        <a class="btn btn-gold btn-sm" href="#/admin">+ Add film</a>
      </nav>
    </header>
    <main class="page" id="page">${content}</main>
    <footer class="footer">
      <span>Cinemaroom · watch together in a 3D screening room</span>
      <a href="#/admin">Admin</a>
    </footer>`;
  return $('#page');
}

function notice(title, text, actions = '') {
  return `<div class="loading"><div class="status-card" style="margin:0 auto">
    <p class="eyebrow">${esc(title)}</p>
    <p>${esc(text)}</p>
    <div class="actions">${actions}</div>
  </div></div>`;
}

const homeLink = '<a class="btn btn-glass" href="#/">Back to films</a>';

async function findMovie(id) {
  try {
    return (await api(`/api/movies/${id}`)).movie;
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}

function cardMarkup(movie) {
  return `<a class="card" href="#/movie/${esc(movie.id)}">
    ${posterMarkup(movie)}
    <span class="card-src">${esc(sourceLabel(movie))}</span>
    <div class="card-info"><h3>${esc(movie.title)}</h3><p>${esc(metaLine(movie))}</p></div>
  </a>`;
}

/* ---------- films ---------- */
async function renderHome() {
  const token = ++renderToken;
  const page = shell(`<div class="loading">Loading the film list…</div>`);
  let list;
  try {
    list = (await api('/api/movies')).movies;
  } catch (err) {
    if (token === renderToken) page.innerHTML = notice('Something went wrong', err.message, homeLink);
    return;
  }
  if (token !== renderToken) return;

  if (!list.length) {
    page.innerHTML = `<section class="detail" style="min-height:70vh">
      <div class="detail-grid" style="grid-template-columns:1fr">
        <div class="detail-copy">
          <p class="eyebrow">No films yet</p>
          <h1>Upload the first film</h1>
          <p class="lede">Ask the admin to upload an MP4 or WebM film. Then anyone can start a party room with it.</p>
          <div class="actions"><a class="btn btn-gold btn-lg" href="#/admin">Open admin</a></div>
        </div>
      </div>
    </section>`;
    return;
  }

  const featured = list[0];
  const genres = [...new Set(list.flatMap((m) => m.genres ?? []))].sort((a, b) => a.localeCompare(b));
  let activeGenre = 'All';
  let query = '';

  page.innerHTML = `
    <section class="hero" style="--h:${hueOf(featured.title)}">
      ${featured.poster ? `<img class="hero-bg" src="${esc(featured.poster)}" alt="">` : ''}
      <div class="hero-shade"></div>
      <div class="hero-screen" aria-hidden="true"></div>
      <div class="hero-copy">
        <p class="eyebrow">Now showing</p>
        <h1>${esc(featured.title)}</h1>
        <p class="meta">${esc(metaLine(featured))}</p>
        <p class="lede">${esc(featured.synopsis || 'Gather your friends and let the lights go down.')}</p>
        <div class="actions">
          <a class="btn btn-gold btn-lg" href="#/rooms?movie=${esc(featured.id)}">Watch in a party room</a>
          <a class="btn btn-glass btn-lg" href="#/movie/${esc(featured.id)}">Film details</a>
        </div>
      </div>
    </section>
    <section class="browse">
      <div class="section-head">
        <div><h2>Films</h2><p class="muted small" id="count"></p></div>
        <input class="search" id="q" type="search" placeholder="Search films" aria-label="Search films">
      </div>
      <div class="chips" id="chips" role="group" aria-label="Genres"></div>
      <div class="grid" id="grid"></div>
    </section>`;

  const chips = $('#chips', page);
  const grid = $('#grid', page);
  const count = $('#count', page);

  const drawChips = () => {
    chips.innerHTML = ['All', ...genres]
      .map((g) => `<button class="chip ${g === activeGenre ? 'on' : ''}" type="button" data-genre="${esc(g)}">${esc(g)}</button>`)
      .join('');
  };
  const drawGrid = () => {
    const q = query.trim().toLowerCase();
    const items = list.filter((m) => {
      const genreOk = activeGenre === 'All' || (m.genres ?? []).includes(activeGenre);
      const textOk = !q || m.title.toLowerCase().includes(q) || (m.genres ?? []).some((g) => g.toLowerCase().includes(q));
      return genreOk && textOk;
    });
    count.textContent = `${items.length} film${items.length === 1 ? '' : 's'}`;
    grid.innerHTML = items.length
      ? items.map(cardMarkup).join('')
      : '<div class="empty-inline">No films match. Try another search or genre.</div>';
  };

  chips.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-genre]');
    if (!btn) return;
    activeGenre = btn.dataset.genre;
    drawChips();
    drawGrid();
  });
  $('#q', page).addEventListener('input', (e) => {
    query = e.target.value;
    drawGrid();
  });
  drawChips();
  drawGrid();
}

async function renderMovie(id) {
  const token = ++renderToken;
  const page = shell(`<div class="loading">Loading film…</div>`);
  let movie;
  try {
    movie = await findMovie(id);
  } catch (err) {
    if (token === renderToken) page.innerHTML = notice('Something went wrong', err.message, homeLink);
    return;
  }
  if (token !== renderToken) return;
  if (!movie) {
    page.innerHTML = notice('Not found', 'This film is not in the list any more.', homeLink);
    return;
  }

  const tags = (movie.genres ?? []).map((g) => `<span class="tag">${esc(g)}</span>`).join('');
  page.innerHTML = `
    <section class="detail" style="--h:${hueOf(movie.title)}">
      ${movie.poster ? `<img class="hero-bg" src="${esc(movie.poster)}" alt="">` : ''}
      <div class="hero-shade"></div>
      <div class="detail-grid">
        <div class="detail-poster">${posterMarkup(movie)}</div>
        <div class="detail-copy">
          <a class="back" href="#/">← All films</a>
          <p class="eyebrow">Uploaded film</p>
          <h1>${esc(movie.title)}</h1>
          <p class="meta">${esc(metaLine(movie))}</p>
          ${tags ? `<div class="tags">${tags}</div>` : ''}
          <p class="lede">${esc(movie.synopsis || 'No synopsis yet.')}</p>
          <div class="actions"><a class="btn btn-gold btn-lg" href="#/rooms?movie=${esc(movie.id)}">Watch in a party room</a></div>
          <p class="fine">Pick a room. An empty room starts with this film, and everyone who joins sees the same moment.</p>
        </div>
      </div>
    </section>`;
}

/* ---------- router ---------- */
function runTeardown() {
  if (teardown) {
    try {
      teardown();
    } catch (err) {
      console.warn('Cleanup failed', err);
    }
    teardown = null;
  }
}

function route() {
  runTeardown();
  const hash = location.hash || '#/';
  const [path, query = ''] = hash.split('?');
  const params = new URLSearchParams(query);

  if (path === '#/rooms') {
    const page = shell('');
    teardown = mountLobby(page, params.get('movie'));
    return;
  }
  let match = /^#\/room\/(\d{1,2})$/.exec(path);
  if (match) {
    teardown = mountRoom(app, Number(match[1]), params.get('movie'));
    return;
  }
  match = /^#\/movie\/([a-z0-9-]{1,80})$/.exec(path);
  if (match) return renderMovie(match[1]);
  match = /^#\/watch\/([a-z0-9-]{1,80})$/.exec(path); // old single-screen links now open the party rooms
  if (match) {
    location.replace(`#/rooms?movie=${match[1]}`);
    return;
  }
  if (path === '#/admin') {
    const token = ++renderToken;
    const page = shell('');
    mountAdmin(page).catch((err) => {
      if (token === renderToken) page.innerHTML = notice('Admin is unavailable', err.message, homeLink);
    });
    return;
  }
  renderHome();
}

window.addEventListener('hashchange', route);
route();
