import { $, esc, toast, api, fmtTime } from './util.js';
import { Cinema, SEATS, seatById, seatDistance } from './cinema.js';
import { Player, EQ_BANDS } from './player.js';

const ICON_BACK = '<svg viewBox="0 0 24 24"><path d="M15 18l-6-6 6-6"/></svg>';
const ICON_VOL = '<svg viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9H4zm10.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4z"/></svg>';
const ICON_MUTE = '<svg viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9H4zm12.6 3 2.3-2.3-1.4-1.4-2.3 2.3-2.3-2.3-1.4 1.4 2.3 2.3-2.3 2.3 1.4 1.4 2.3-2.3 2.3 2.3 1.4-1.4z"/></svg>';
const ICON_PLAY = '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 24 24"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>';
const EQ_PRESETS = {
  Flat: [0, 0, 0, 0, 0],
  Cinema: [3, -1, 0, 1, 2],
  Bass: [6, 3, 0, -1, -2],
  Voice: [-2, 1, 4, 3, 0],
  Bright: [0, 0, 1, 3, 4],
};

/** A stable id for this browser, so a reload keeps the same seat and place in the room. */
export function clientId() {
  let id = localStorage.getItem('vc.client');
  if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
    const random = (globalThis.crypto?.randomUUID?.() ?? `${Math.random()}${Date.now()}`).replace(/[^A-Za-z0-9]/g, '');
    id = random.slice(0, 40).padEnd(8, '0');
    localStorage.setItem('vc.client', id);
  }
  return id;
}

const myName = () => (localStorage.getItem('vc.name') || 'Guest').slice(0, 16);

function createAudio() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  try {
    return new Ctx();
  } catch {
    return null;
  }
}

/* ---------- lobby: the three party rooms ---------- */
export function mountLobby(page, movieId) {
  page.innerHTML = `
    <section class="lobby">
      <div class="lobby-head">
        <div>
          <p class="eyebrow">Online</p>
          <h1>Party rooms</h1>
          <p class="lede">The first person in a room is its master. The master picks the film and controls playback. Everyone else watches along.</p>
        </div>
        <label class="field name-field"><span>Your name</span>
          <input id="myName" maxlength="16" value="${esc(localStorage.getItem('vc.name') || '')}" placeholder="Guest">
        </label>
      </div>
      <div class="chosen" id="chosenFilm" hidden></div>
      <div class="room-grid" id="roomGrid"><p class="muted">Loading rooms…</p></div>
    </section>`;

  const nameInput = $('#myName', page);
  nameInput.addEventListener('change', () => localStorage.setItem('vc.name', nameInput.value.trim().slice(0, 16) || 'Guest'));

  const movieQuery = movieId ? `?movie=${encodeURIComponent(movieId)}` : '';
  if (movieId) {
    api(`/api/movies/${encodeURIComponent(movieId)}`)
      .then((data) => {
        const box = $('#chosenFilm', page);
        box.hidden = false;
        box.innerHTML = `<span>Your film: <strong>${esc(data.movie.title)}</strong></span><span class="muted">If you start an empty room with it, you become its master.</span>`;
      })
      .catch(() => {});
  }

  const grid = $('#roomGrid', page);
  grid.addEventListener('click', (e) => {
    const card = e.target.closest('[data-room]');
    if (!card) return;
    if (card.dataset.full === '1') {
      toast('That room is full. Try another room.', 'warn');
      return;
    }
    location.hash = `#/room/${card.dataset.room}${movieQuery}`;
  });

  let stopped = false;
  let lastHtml = '';
  async function refresh() {
    try {
      const { rooms } = await api('/api/rooms');
      if (stopped) return;
      const html = rooms.map((r) => `
        <article class="room-card ${r.full ? 'is-full' : ''}" data-room="${r.id}" data-full="${r.full ? 1 : 0}">
          <div class="room-top"><span class="room-dot ${r.count ? 'live' : ''}"></span><h2>${esc(r.name)}</h2></div>
          <p class="room-film">${r.movieTitle ? `Now showing: ${esc(r.movieTitle)}` : 'Empty. The first person picks a film.'}</p>
          <p class="room-count">${r.count} of ${r.capacity} people${r.masterName ? ` · master: ${esc(r.masterName)}` : ''}</p>
          ${r.full ? `<div class="full-sign">Room full: capacity exceeded (${r.count}/${r.capacity}). Try another room.</div>` : ''}
          <button class="btn ${r.full ? 'btn-glass' : 'btn-gold'} btn-block" type="button">${r.full ? 'Room full' : 'Join room'}</button>
        </article>`).join('');
      if (html !== lastHtml) {
        // only redraw when something changed, so a click on a card is never lost
        grid.innerHTML = html;
        lastHtml = html;
      }
    } catch (err) {
      if (!stopped) grid.innerHTML = `<p class="muted">${esc(err.message)}</p>`;
    }
  }
  const timer = setInterval(refresh, 3000);
  refresh();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

/* ---------- a party room with the 3D cinema ---------- */
export function mountRoom(app, n, movieId) {
  app.innerHTML = `
  <div class="watch" id="watch" data-state="choosing">
    <div class="stage" id="stage"></div>
    <div class="css-layer" id="cssLayer"></div>
    <div class="mini-spin" aria-hidden="true"></div>

    <header class="w-top">
      <a class="home-btn" href="#/rooms">${ICON_BACK}<span>Party rooms</span></a>
      <div class="w-title">
        <strong id="roomName">Party Room ${n}</strong>
        <span class="seat-chip" id="seatChip">Choose a seat</span>
      </div>
      <button class="pill" id="btnPeople" type="button" aria-expanded="false" aria-controls="drawer">0 / 8 people</button>
      <button class="pill" id="btnSeat" type="button" hidden>Change seat</button>
    </header>

    <aside class="drawer" id="drawer" aria-label="Room panel">
      <div class="drawer-head">
        <div class="drawer-title">
          <p class="eyebrow">In the room</p>
          <h2 id="drawerTitle">Participants</h2>
        </div>
        <div class="drawer-actions">
          <button class="hud-text" id="btnRename" type="button" hidden>Rename</button>
          <button class="hud-icon" id="btnCloseDrawer" type="button" aria-label="Close panel">✕</button>
        </div>
      </div>
      <form class="rename-form" id="renameForm" hidden>
        <input id="renameInput" maxlength="24" aria-label="New room name">
        <button class="btn btn-gold btn-sm" type="submit">Save</button>
      </form>
      <div class="tabs" id="drawerTabs" role="tablist">
        <button class="tab on" type="button" data-tab="people" role="tab" aria-selected="true">People</button>
        <button class="tab" type="button" data-tab="chat" role="tab" aria-selected="false">Chat <span class="tab-count" id="chatCount" hidden></span></button>
      </div>
      <div class="pane" id="panePeople">
        <ul class="people-list" id="peopleList"></ul>
        <p class="muted small" id="drawerNote"></p>
      </div>
      <div class="pane" id="paneChat" hidden>
        <ol class="chat-log" id="chatLog"></ol>
        <form class="chat-form" id="chatForm">
          <input id="chatInput" maxlength="200" placeholder="Write a message" aria-label="Message">
          <button class="btn btn-gold btn-sm" type="submit">Send</button>
        </form>
      </div>
    </aside>

    <div class="status" id="status" hidden></div>
    <button class="tap-start" id="tapStart" type="button" hidden>Tap to start the film</button>
    <div class="captions" id="captions" hidden></div>

    <section class="seat-sheet" id="sheet" aria-label="Choose your seat">
      <div class="sheet-head">
        <p class="eyebrow">Premier · 15 seats</p>
        <h2>Choose your seat</h2>
        <p class="muted small" id="seatInfo">Tap a free seat to preview the view</p>
      </div>
      <div class="screen-arc"><span>SCREEN</span></div>
      <div class="seat-map" id="seatMap"></div>
      <div class="legend"><span><i class="dot sel"></i>Your seat</span><span><i class="dot"></i>Free</span><span><i class="dot taken"></i>Taken</span></div>
      <button class="btn btn-gold btn-lg btn-block" id="btnConfirm" type="button">Confirm seat</button>
    </section>

    <section class="chooser glass" id="chooser" hidden>
      <p class="eyebrow" id="chooserEyebrow">Choose the film</p>
      <h2 id="chooserTitle">Pick a film for this room</h2>
      <div class="chooser-list" id="chooserList"></div>
    </section>

    <section class="eq-panel glass" id="eqPanel" hidden>
      <div class="eq-head"><strong>Equalizer</strong>
        <div class="presets" id="presets"></div>
      </div>
      <div class="eq-bands" id="eqBands"></div>
    </section>

    <footer class="hud" id="hud">
      <div class="hud-bar">
        <div class="hud-now">
          <span class="timecode" id="time">00:00 / 00:00</span>
          <span class="film-title" id="filmTitle"></span>
          <span class="master-badge" id="masterBadge" hidden>You are the room master</span>
        </div>
        <div class="hud-actions">
          <button class="hud-text hud-leave" id="btnLeave" type="button">Leave room</button>
        </div>
      </div>
      <div class="transport" id="transport">
        <button class="hud-text" id="btnBack" type="button" aria-label="Back 10 seconds">−10 s</button>
        <button class="hud-icon hud-play" id="btnPlayPause" type="button" aria-label="Pause">${ICON_PAUSE}</button>
        <button class="hud-text" id="btnFwd" type="button" aria-label="Forward 10 seconds">+10 s</button>
        <input class="hud-seek" id="seek" type="range" min="0" max="1000" value="0" aria-label="Seek">
        <span class="hud-hint" id="transportHint"></span>
      </div>
      <div class="hud-controls">
        <div class="hud-volume">
          <button class="hud-icon" id="btnMute" type="button" aria-label="Mute">${ICON_VOL}</button>
          <input class="hud-range" id="vol" type="range" min="0" max="100" value="100" aria-label="Volume">
        </div>
        <div class="hud-group">
          <span class="hud-label">Lights</span>
          <div class="seg" id="segLights" role="group" aria-label="Lights">
            <button type="button" data-value="auto">Auto</button>
            <button type="button" data-value="on">On</button>
            <button type="button" data-value="off">Off</button>
          </div>
        </div>
        <div class="hud-group">
          <span class="hud-label">Sound</span>
          <div class="seg" id="segSound" role="group" aria-label="Sound">
            <button type="button" data-value="headphones">Headphones</button>
            <button type="button" data-value="speakers">Speakers</button>
          </div>
        </div>
        <label class="hud-group">
          <span class="hud-label">Subtitles</span>
          <select class="hud-select" id="subSelect" aria-label="Your subtitles"></select>
        </label>
        <div class="hud-actions">
          <button class="hud-text" id="btnEq" type="button" aria-expanded="false">Equalizer</button>
          <button class="hud-text" id="btnRecenter" type="button">Recenter</button>
          <button class="hud-text" id="btnMotion" type="button">Motion</button>
          <button class="hud-text" id="btnFull" type="button">Full screen</button>
        </div>
      </div>
    </footer>
  </div>`;

  const root = $('#watch');
  const stage = $('#stage');
  const statusEl = $('#status');
  const seatBtn = $('#btnSeat');
  const me = clientId();
  const base = `/api/rooms/${n}`;

  let room = null;
  let closed = false; // set when the room is left, so late events do nothing
  let serverOffset = 0;
  let chosenSeat = null;
  let confirmed = false;
  let filmReady = false;
  let currentMovie = null;
  let audio = null;
  let joined = false;
  let left = false;
  let es = null;
  let hudTimer = null;
  let syncTimer = null;
  let glowTimer = null;
  let lookTimer = null;
  let lastLook = null;
  let lastLookSent = 0;
  let lastSeenMessage = 0;
  let finishedReported = false;
  let scrubbing = false;
  let lightsMode = 'auto';
  let soundMode = localStorage.getItem('vc.sound') === 'speakers' ? 'speakers' : 'headphones';
  let eqGains = JSON.parse(localStorage.getItem('vc.eq') || 'null') || EQ_BANDS.map(() => 0);
  let motionOn = false;
  let hudVisible = false;

  const cinema = new Cinema({
    stage,
    cssLayer: $('#cssLayer'),
    quality: window.innerWidth < 760 || (navigator.hardwareConcurrency ?? 8) <= 4 ? 'balanced' : 'high',
    onTap: () => toggleHud(),
    onFrame: (pose) => player.updateListener(pose),
  });

  const player = new Player({
    host: cinema.overlayRoot,
    callbacks: {
      onTime: () => {
        if (!closed) updateTransport();
      },
      onState: (state) => {
        if (closed) return;
        root.classList.toggle('buffering', state === 'buffering');
        if (state === 'ended') reportFinished();
        applyLights();
        updateTransport();
      },
      onError: (message) => showStatus(message, true),
      onHint: () => {
        $('#tapStart').hidden = false;
      },
    },
  });
  player.setEq(eqGains);
  player.setSoundMode(soundMode);

  /* ---- shared clock ---- */
  const isMaster = () => room?.masterId === me;

  /** The film time the room is at right now, computed from the server's playback record. */
  function targetPosition() {
    const pb = room?.playback;
    if (!pb || !room.movie) return 0;
    if (pb.paused) return pb.position;
    return pb.position + (Date.now() + serverOffset - pb.updatedAt) / 1000;
  }

  /* ---- helpers ---- */
  function showStatus(message, isError = false) {
    statusEl.hidden = false;
    statusEl.innerHTML = isError
      ? `<div class="status-card"><p class="eyebrow">Can't play this film</p><p>${esc(message)}</p>
          <div class="actions"><a class="btn btn-glass" href="#/rooms">Party rooms</a></div></div>`
      : `<div class="spinner"></div><p>${esc(message)}</p>`;
  }
  const hideStatus = () => {
    statusEl.hidden = true;
  };

  const isPlaying = () => filmReady && confirmed && room?.playback && !room.playback.paused && !player.video.paused && !player.video.ended;

  function setSeg(selector, value) {
    document.querySelectorAll(`${selector} [data-value]`).forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.value === value));
    });
  }

  function applyLights() {
    const target = lightsMode === 'auto' ? (isPlaying() ? 0 : 1) : lightsMode === 'on' ? 1 : 0;
    cinema.setLights(target);
    setSeg('#segLights', lightsMode);
  }

  function setHud(on) {
    hudVisible = on;
    root.classList.toggle('hud-on', on);
  }
  function showHud() {
    setHud(true);
    clearTimeout(hudTimer);
    if (isPlaying()) hudTimer = setTimeout(() => setHud(false), 3600);
  }
  function toggleHud() {
    if (hudVisible) {
      clearTimeout(hudTimer);
      setHud(false);
    } else {
      showHud();
    }
  }

  /* ---- seat picker ---- */
  function takenSeats() {
    const taken = new Map();
    for (const m of room?.members ?? []) if (m.seat && m.id !== me) taken.set(m.seat, m.name);
    return taken;
  }

  function renderSeatMap() {
    const taken = takenSeats();
    $('#seatMap').innerHTML = ['A', 'B', 'C'].map((letter, r) => {
      const seats = SEATS.filter((s) => s.row === r).map((s) => {
        const who = taken.get(s.id);
        const classes = ['seat', who ? 'is-taken' : '', s.id === chosenSeat ? 'is-on' : ''].join(' ');
        return `<button class="${classes}" type="button" data-seat="${s.id}" ${who ? `disabled title="${esc(who)}"` : ''} aria-label="Seat ${s.id}">${s.col + 1}</button>`;
      }).join('');
      return `<div class="seat-row"><span class="row-label">${letter}</span>${seats}</div>`;
    }).join('');
  }

  function chooseSeat(id) {
    chosenSeat = id;
    const seat = seatById(id);
    cinema.setSeat(id);
    player.setDistance(Math.min(1, 16 / Math.max(seatDistance(seat), 1)));
    $('#seatInfo').textContent = `Row ${'ABC'[seat.row]} · seat ${seat.col + 1} · ${seatDistance(seat).toFixed(0)} m from the screen`;
    renderSeatMap();
  }

  function firstFreeSeat() {
    const taken = takenSeats();
    return SEATS.find((s) => !taken.has(s.id))?.id ?? null;
  }

  /* ---- people: count, drawer, master badge ---- */
  function renderPeople() {
    const members = room?.members ?? [];
    const cap = room?.capacity ?? 8;
    $('#btnPeople').textContent = `${members.length} / ${cap} people`;
    $('#drawerTitle').textContent = `Participants · ${members.length}`;
    $('#peopleList').innerHTML = members.map((m) => `
      <li class="person ${m.master ? 'is-master' : ''}">
        <span class="swatch" style="background:${esc(m.color)}"></span>
        <span class="person-name">${esc(m.name)}${m.id === me ? ' <span class="muted">(you)</span>' : ''}</span>
        ${m.master ? '<span class="role">Master</span>' : ''}
        <span class="person-seat">${m.seat ? esc(m.seat) : '—'}</span>
      </li>`).join('');
    const master = members.find((m) => m.master);
    $('#drawerNote').textContent = master
      ? (isMaster() ? 'You are the master: you pick films and control playback.' : `${master.name} is the master and controls playback.`)
      : 'No master yet.';
    $('#masterBadge').hidden = !isMaster();
    $('#btnRename').hidden = !isMaster();
  }

  /* ---- film choice (room master) ---- */
  async function showChooser(eyebrow, title) {
    if (closed) return;
    const box = $('#chooser');
    box.hidden = false;
    $('#chooserEyebrow').textContent = eyebrow;
    $('#chooserTitle').textContent = title;
    if (!isMaster()) {
      $('#chooserList').innerHTML = '<p class="muted">Waiting for the room master to choose a film.</p>';
      return;
    }
    try {
      const { movies } = await api('/api/movies');
      $('#chooserList').innerHTML = movies.length
        ? movies.map((m) => `<button class="btn btn-glass btn-block" type="button" data-movie="${esc(m.id)}">${esc(m.title)}${m.year ? ` · ${esc(m.year)}` : ''}</button>`).join('')
        : '<p class="muted">No films yet. Ask the admin to upload one.</p>';
    } catch (err) {
      $('#chooserList').innerHTML = `<p class="muted">${esc(err.message)}</p>`;
    }
  }

  $('#chooserList').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-movie]');
    if (!btn) return;
    try {
      const data = await api(`${base}/choose`, { method: 'POST', body: { client: me, movie: btn.dataset.movie } });
      applyState({ serverNow: data.serverNow, room: data.room });
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  /* ---- subtitles: each viewer's own choice ---- */
  function renderSubtitleOptions(movie) {
    const select = $('#subSelect');
    const subs = movie?.subtitles ?? [];
    select.innerHTML = `<option value="">Off</option>${subs.map((s) => `<option value="${esc(s.id)}">${esc(s.label)}</option>`).join('')}`;
    select.disabled = subs.length === 0;
    const saved = movie ? localStorage.getItem(`vc.sub.${movie.id}`) : null;
    const pick = subs.some((s) => s.id === saved) ? saved : '';
    select.value = pick;
    player.setSubtitle(pick);
  }

  $('#subSelect').addEventListener('change', (e) => {
    if (!currentMovie) return;
    localStorage.setItem(`vc.sub.${currentMovie.id}`, e.target.value);
    player.setSubtitle(e.target.value);
  });

  /* ---- the room's state from the server ---- */
  function applyState(payload) {
    if (closed) return;
    if (room && payload.room.rev < room.rev) return; // an older answer arrived late
    serverOffset = payload.serverNow - Date.now();
    room = payload.room;
    $('#roomName').textContent = room.name;
    renderPeople();
    renderChat(room.messages ?? []);
    renderSeatMap();
    cinema.setAvatars(room.members.filter((m) => m.id !== me));

    const mine = room.members.find((m) => m.id === me);
    if (joined && !mine && !left) {
      // the server forgot us (for example after a restart): join again
      join(currentMovie?.id ?? null);
      return;
    }
    if (mine?.seat && !chosenSeat) chosenSeat = mine.seat;
    if (!chosenSeat) chooseSeat(firstFreeSeat() ?? 'B3');

    if (!room.movie) {
      if (currentMovie) {
        currentMovie = null;
        filmReady = false;
        player.unload();
        cinema.setScreen({ mode: 'idle' });
      }
      $('#filmTitle').textContent = '';
      renderSubtitleOptions(null);
      if (room.ended) showChooser('The film has finished', isMaster() ? 'Pick the next film for this room' : 'The room master picks the next film');
      else showChooser('This room has no film', isMaster() ? 'Choose the film for this room' : 'The room master picks the film');
      updateTransport();
      return;
    }
    $('#chooser').hidden = true;
    if (!currentMovie || currentMovie.id !== room.movie.id) loadFilm(room.movie);
    $('#filmTitle').textContent = room.movie.title;
    updateTransport();
  }

  async function loadFilm(movie) {
    currentMovie = movie;
    filmReady = false;
    finishedReported = false;
    renderSubtitleOptions(movie);
    showStatus(`Loading ${movie.title}…`);
    try {
      const info = await player.load(movie.url);
      if (currentMovie?.id !== movie.id) return;
      player.setSubtitles(movie.subtitles);
      renderSubtitleOptions(movie);
      cinema.setScreen({ mode: 'texture', video: player.video, aspect: info.aspect });
      player.setAnchors(cinema.getScreenAnchors());
      filmReady = true;
      hideStatus();
      if (confirmed) startPlayback();
    } catch (err) {
      if (currentMovie?.id === movie.id) showStatus(err.message, true);
    }
  }

  /** Tells the server the film is over, so the master can choose the next one (sent once per film). */
  function reportFinished() {
    if (finishedReported || !currentMovie || left) return;
    finishedReported = true;
    api(`${base}/finished`, { method: 'POST', body: { client: me, movie: currentMovie.id } }).catch(() => {});
  }

  function startPlayback() {
    if (!filmReady || !currentMovie) return;
    if (audio && !player.spatial) player.enableSpatial(audio, cinema.getScreenAnchors());
    player.seek(Math.max(0, targetPosition()));
    if (!room.playback.paused) player.play();
    applyLights();
  }

  /* keep everyone on the same moment, several times a second */
  function syncPlayback() {
    if (closed) return;
    if (!filmReady || !currentMovie || !room?.playback) return;
    const v = player.video;
    const target = targetPosition();
    const pb = room.playback;
    if (pb.paused) {
      if (!v.paused) v.pause();
      if (Math.abs(v.currentTime - target) > 0.2) player.seek(target);
    } else {
      if (confirmed && v.paused && !v.ended) player.play();
      if (Math.abs(v.currentTime - target) > 1.0 && target < player.duration) player.seek(target);
      if (player.duration && target >= player.duration - 0.25) reportFinished();
    }
    const caption = player.caption();
    const captionsEl = $('#captions');
    captionsEl.textContent = caption;
    captionsEl.hidden = !caption;
    updateTransport();
  }

  /** Shows the time and the transport. Only the room master gets working controls. */
  function updateTransport() {
    if (closed) return;
    const d = player.duration || 0;
    const t = room?.movie ? Math.min(targetPosition(), d || Infinity) : 0;
    $('#time').textContent = `${fmtTime(t)} / ${fmtTime(d)}`;
    const paused = room?.playback?.paused ?? true;
    const playBtn = $('#btnPlayPause');
    playBtn.innerHTML = paused ? ICON_PLAY : ICON_PAUSE;
    playBtn.setAttribute('aria-label', paused ? 'Play' : 'Pause');
    const master = isMaster();
    for (const id of ['#btnPlayPause', '#btnBack', '#btnFwd', '#seek']) $(id).disabled = !master || !room?.movie;
    if (!scrubbing && d > 0) {
      const seek = $('#seek');
      seek.value = Math.round((t / d) * 1000);
      seek.style.setProperty('--p', `${seek.value / 10}%`);
    }
    $('#transportHint').textContent = !room?.movie
      ? ''
      : master ? 'You control playback' : 'The room master controls playback';
  }

  /* ---- joining and the live connection ---- */
  function renderChat(messages) {
    const log = $('#chatLog');
    const nearBottom = log.scrollTop + log.clientHeight >= log.scrollHeight - 40;
    log.innerHTML = messages.length
      ? messages.map((m) => `<li class="chat-msg">
          <span class="swatch" style="background:${esc(m.color)}"></span>
          <div><p class="chat-head"><strong>${esc(m.name)}</strong> <span class="chat-time">${new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span></p>
          <p class="chat-text">${esc(m.text)}</p></div></li>`).join('')
      : '<li class="muted small">No messages yet.</li>';
    if (nearBottom) log.scrollTop = log.scrollHeight;
    const newest = messages.at(-1)?.id ?? 0;
    if (!$('#paneChat').hidden) lastSeenMessage = newest;
    const unread = messages.filter((m) => m.id > lastSeenMessage).length;
    const badge = $('#chatCount');
    badge.hidden = unread === 0;
    badge.textContent = unread > 9 ? '9+' : String(unread);
  }

  function setTab(name) {
    $('#panePeople').hidden = name !== 'people';
    $('#paneChat').hidden = name !== 'chat';
    document.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.classList.toggle('on', btn.dataset.tab === name);
      btn.setAttribute('aria-selected', String(btn.dataset.tab === name));
    });
    if (name === 'chat') {
      lastSeenMessage = room?.messages?.at(-1)?.id ?? lastSeenMessage;
      $('#chatCount').hidden = true;
      $('#chatLog').scrollTop = $('#chatLog').scrollHeight;
    }
  }
  $('#drawerTabs').addEventListener('click', (e) => {
    const tab = e.target.closest('[data-tab]');
    if (tab) setTab(tab.dataset.tab);
  });

  $('#chatForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('#chatInput');
    const text = input.value.trim();
    if (!text) return;
    try {
      const data = await api(`${base}/chat`, { method: 'POST', body: { client: me, text } });
      input.value = '';
      applyState({ serverNow: data.serverNow, room: data.room });
    } catch (err) {
      toast(err.message, 'warn');
    }
  });

  $('#btnRename').addEventListener('click', () => {
    const form = $('#renameForm');
    form.hidden = !form.hidden;
    if (!form.hidden) {
      $('#renameInput').value = room?.name ?? '';
      $('#renameInput').focus();
    }
  });
  $('#renameForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('#renameInput').value.trim();
    try {
      const data = await api(`${base}/rename`, { method: 'POST', body: { client: me, name } });
      $('#renameForm').hidden = true;
      applyState({ serverNow: data.serverNow, room: data.room });
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  function sendLook() {
    if (closed || !confirmed) return;
    const { yaw, pitch } = cinema.lookAngles();
    if (lastLook && Math.hypot(yaw - lastLook.yaw, pitch - lastLook.pitch) < 0.04) return;
    if (Date.now() - lastLookSent < 250) return;
    lastLook = { yaw, pitch };
    lastLookSent = Date.now();
    api(`${base}/look`, { method: 'POST', body: { client: me, yaw, pitch } }).catch(() => {});
  }

  async function join(movie) {
    try {
      const data = await api(`${base}/join`, { method: 'POST', body: { client: me, name: myName(), movie } });
      joined = true;
      if (movie && data.room.movie && data.room.movie.id !== movie) {
        toast(`This room is showing ${data.room.movie.title}. You joined that film.`, 'info');
      }
      applyState(data);
      connect();
    } catch (err) {
      if (err.status === 409) {
        statusEl.hidden = false;
        statusEl.innerHTML = `<div class="status-card"><p class="eyebrow">Room full</p>
          <div class="full-sign">${esc(err.message)}</div>
          <div class="actions"><a class="btn btn-gold" href="#/rooms">Choose another room</a></div></div>`;
        return;
      }
      toast(err.message, 'error');
      location.hash = '#/rooms';
    }
  }

  function connect() {
    if (es) return;
    es = new EventSource(`${base}/events?client=${encodeURIComponent(me)}`);
    es.addEventListener('state', (e) => {
      if (!left) applyState(JSON.parse(e.data));
    });
    es.addEventListener('look', (e) => {
      if (left) return;
      const d = JSON.parse(e.data);
      if (d.id !== me) cinema.setLook(d.id, d.yaw, d.pitch);
    });
  }

  async function leaveRoom() {
    if (left) return;
    left = true;
    es?.close();
    es = null;
    try {
      await api(`${base}/leave`, { method: 'POST', body: { client: me } });
    } catch {
      /* the server removes us after a short grace period anyway */
    }
  }

  /* ---- room master controls ---- */
  async function playbackCommand(action, position) {
    try {
      const data = await api(`${base}/playback`, { method: 'POST', body: { client: me, action, position } });
      applyState({ serverNow: data.serverNow, room: data.room });
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  // The video reacts at once, inside the click (browsers allow playback there), and the room is told afterwards.
  $('#btnPlayPause').addEventListener('click', () => {
    if (!isMaster() || !room?.movie) return;
    const pause = !room.playback.paused;
    if (pause) player.pause();
    else player.play();
    playbackCommand(pause ? 'pause' : 'play');
  });
  $('#btnBack').addEventListener('click', () => {
    if (!isMaster() || !room?.movie) return;
    const target = Math.max(0, targetPosition() - 10);
    player.seek(target);
    playbackCommand('seek', target);
  });
  $('#btnFwd').addEventListener('click', () => {
    if (!isMaster() || !room?.movie) return;
    const target = Math.min(player.duration || Infinity, targetPosition() + 10);
    player.seek(target);
    playbackCommand('seek', target);
  });
  const seek = $('#seek');
  seek.addEventListener('input', () => {
    scrubbing = true;
    if (player.duration) $('#time').textContent = `${fmtTime((Number(seek.value) / 1000) * player.duration)} / ${fmtTime(player.duration)}`;
  });
  seek.addEventListener('change', () => {
    scrubbing = false;
    if (isMaster() && player.duration) {
      const target = (Number(seek.value) / 1000) * player.duration;
      player.seek(target);
      playbackCommand('seek', target);
    }
  });

  /* ---- seat and sound ---- */
  $('#btnConfirm').addEventListener('click', async () => {
    if (!chosenSeat) return;
    try {
      const data = await api(`${base}/seat`, { method: 'POST', body: { client: me, seat: chosenSeat } });
      applyState({ serverNow: data.serverNow, room: data.room });
    } catch (err) {
      toast(err.message, 'error');
      return;
    }
    if (!audio) audio = createAudio();
    confirmed = true;
    root.dataset.state = 'watching';
    seatBtn.hidden = false;
    $('#seatChip').textContent = `Seat ${chosenSeat}`;
    if (audio?.state === 'suspended') audio.resume().catch(() => {});
    startPlayback();
    applyLights();
    showHud();
  });

  seatBtn.addEventListener('click', () => {
    root.dataset.state = 'choosing';
    seatBtn.hidden = true;
    setHud(false);
    renderSeatMap();
  });
  $('#seatMap').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-seat]');
    if (btn && !btn.disabled) chooseSeat(btn.dataset.seat);
  });

  $('#tapStart').addEventListener('click', () => {
    $('#tapStart').hidden = true;
    if (!audio) audio = createAudio();
    if (audio?.state === 'suspended') audio.resume().catch(() => {});
    if (filmReady) {
      if (!player.spatial) player.enableSpatial(audio, cinema.getScreenAnchors());
      player.seek(Math.max(0, targetPosition()));
      player.play();
    }
  });

  /* ---- participants drawer ---- */
  const drawer = $('#drawer');
  const setDrawer = (open) => {
    drawer.classList.toggle('open', open);
    cinema.setNameTags(open);
    $('#btnPeople').setAttribute('aria-expanded', String(open));
  };
  $('#btnPeople').addEventListener('click', () => setDrawer(!drawer.classList.contains('open')));
  $('#btnCloseDrawer').addEventListener('click', () => setDrawer(false));

  const vol = $('#vol');
  vol.addEventListener('input', () => {
    const v = Number(vol.value) / 100;
    player.setVolume(v);
    player.setMuted(v === 0);
    vol.style.setProperty('--p', `${vol.value}%`);
  });
  let muted = false;
  $('#btnMute').addEventListener('click', () => {
    muted = !muted;
    player.setMuted(muted);
    $('#btnMute').innerHTML = muted ? ICON_MUTE : ICON_VOL;
    showHud();
  });

  $('#segLights').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-value]');
    if (!btn) return;
    lightsMode = btn.dataset.value;
    applyLights();
    showHud();
  });

  $('#segSound').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-value]');
    if (!btn) return;
    soundMode = btn.dataset.value;
    localStorage.setItem('vc.sound', soundMode);
    player.setSoundMode(soundMode);
    setSeg('#segSound', soundMode);
  });
  setSeg('#segSound', soundMode);

  /* equaliser */
  $('#presets').innerHTML = Object.keys(EQ_PRESETS).map((name) => `<button class="chip-btn" type="button" data-preset="${name}">${name}</button>`).join('');
  $('#eqBands').innerHTML = EQ_BANDS.map((band, i) => `
    <label class="eq-band"><span>${esc(band.label)}</span>
      <input type="range" min="-12" max="12" step="1" value="${eqGains[i]}" data-band="${i}" aria-label="${esc(band.label)}">
      <output>${eqGains[i]} dB</output>
    </label>`).join('');
  const applyEq = () => {
    player.setEq(eqGains);
    localStorage.setItem('vc.eq', JSON.stringify(eqGains));
  };
  $('#presets').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-preset]');
    if (!btn) return;
    eqGains = [...EQ_PRESETS[btn.dataset.preset]];
    document.querySelectorAll('[data-band]').forEach((input, i) => {
      input.value = eqGains[i];
      input.nextElementSibling.textContent = `${eqGains[i]} dB`;
    });
    applyEq();
  });
  $('#eqBands').addEventListener('input', (e) => {
    const input = e.target.closest('[data-band]');
    if (!input) return;
    eqGains[Number(input.dataset.band)] = Number(input.value);
    input.nextElementSibling.textContent = `${input.value} dB`;
    applyEq();
  });
  $('#btnEq').addEventListener('click', () => {
    const panel = $('#eqPanel');
    panel.hidden = !panel.hidden;
    $('#btnEq').setAttribute('aria-expanded', String(!panel.hidden));
  });

  $('#btnRecenter').addEventListener('click', () => cinema.recenter());
  const motionBtn = $('#btnMotion');
  motionBtn.addEventListener('click', async () => {
    if (motionOn) {
      cinema.disableMotion();
      motionOn = false;
    } else {
      motionOn = await cinema.enableMotion();
      if (!motionOn) toast('Motion sensors are unavailable here. On a phone, use HTTPS and allow motion.', 'warn');
    }
    motionBtn.classList.toggle('on', motionOn);
    motionBtn.textContent = motionOn ? 'Motion on' : 'Motion';
  });
  const fullBtn = $('#btnFull');
  if (!document.documentElement.requestFullscreen) fullBtn.hidden = true;
  fullBtn.addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else document.documentElement.requestFullscreen().catch(() => {});
  });

  $('#btnLeave').addEventListener('click', async () => {
    await leaveRoom();
    location.hash = '#/rooms';
  });

  function setHudVisibleOnTap() {
    showHud();
  }
  $('#hud').addEventListener('pointerdown', setHudVisibleOnTap);

  /* ---- start ---- */
  renderSeatMap();
  applyLights();
  updateTransport();
  showChooser('Joining', 'Connecting to the room…');
  syncTimer = setInterval(syncPlayback, 250);
  lookTimer = setInterval(sendLook, 200);
  glowTimer = setInterval(() => {
    // the screen's light is the film's average colour; no picture (or a paused one) means no light
    cinema.setGlow(player.sampleColor() ?? { r: 0, g: 0, b: 0 });
  }, 200);
  join(movieId || null);

  return function teardown() {
    closed = true;
    clearInterval(syncTimer);
    clearInterval(glowTimer);
    clearInterval(lookTimer);
    clearTimeout(hudTimer);
    leaveRoom();
    player.dispose();
    cinema.dispose();
    if (audio) audio.close().catch(() => {});
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  };
}
