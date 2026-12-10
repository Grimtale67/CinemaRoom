import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server.js';
import { validateMovie } from '../lib/catalog.js';

const KEY = 'correct-horse-battery';
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(400, 7)]);

async function start({ roomCapacity } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-test-'));
  const server = createServer({ adminKey: KEY, dataFile: path.join(dir, 'movies.json'), roomCapacity });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, dir, close: () => new Promise((resolve) => server.close(resolve)) };
}

async function signIn(base) {
  const res = await fetch(`${base}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: KEY }),
  });
  return (await res.json()).token;
}

async function uploadFilm(base, token, title = 'Test Film') {
  const up = await fetch(`${base}/api/admin/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'video/mp4' },
    body: MP4,
  });
  assert.equal(up.status, 201);
  const { url } = await up.json();
  const created = await fetch(`${base}/api/admin/movies`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, year: 2024, duration: 90, rating: '13+', genres: 'Drama', synopsis: 'A test film.', poster: '', sourceType: 'video', source: url }),
  });
  assert.equal(created.status, 201);
  return (await created.json()).movie;
}

test('films must be uploaded files, not links', () => {
  const base = { title: 'Film', year: 2024, duration: 1, rating: '', genres: 'A', synopsis: '', poster: '', sourceType: 'video' };
  assert.throws(() => validateMovie({ ...base, source: 'https://example.com/a.mp4' }), (e) => e.status === 400 && /Upload an MP4/.test(e.message));
  assert.throws(() => validateMovie({ ...base, sourceType: 'youtube', source: 'https://youtu.be/dQw4w9WgXcQ' }), (e) => e.status === 400);
  const ok = validateMovie({ ...base, source: '/media/0123456789abcdef01234567.mp4' });
  assert.deepEqual(ok.source, { type: 'video', url: '/media/0123456789abcdef01234567.mp4' });
});

test('the film library starts empty', async () => {
  const app = await start();
  try {
    const body = await (await fetch(`${app.base}/api/movies`)).json();
    assert.deepEqual(body.movies, []);
  } finally {
    await app.close();
  }
});

test('admin API refuses requests without a valid session', async () => {
  const app = await start();
  try {
    const noToken = await fetch(`${app.base}/api/admin/movies`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(noToken.status, 401);
    const fake = await fetch(`${app.base}/api/admin/session`, { headers: { Authorization: `Bearer ${'x'.repeat(43)}` } });
    assert.equal(fake.status, 401);
  } finally {
    await app.close();
  }
});

test('wrong keys are refused and five failures lock sign-in for 15 minutes', async () => {
  const app = await start();
  try {
    const attempt = (key) => fetch(`${app.base}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) });
    for (let i = 0; i < 5; i += 1) assert.equal((await attempt('wrong-key-value')).status, 401);
    assert.equal((await attempt(KEY)).status, 429);
  } finally {
    await app.close();
  }
});

test('uploads need an admin session and a real MP4 or WebM file', async () => {
  const app = await start();
  try {
    const noAuth = await fetch(`${app.base}/api/admin/upload`, { method: 'POST', headers: { 'Content-Type': 'video/mp4' }, body: MP4 });
    assert.equal(noAuth.status, 401);
    const token = await signIn(app.base);
    const auth = { Authorization: `Bearer ${token}` };
    const wrongType = await fetch(`${app.base}/api/admin/upload`, { method: 'POST', headers: { ...auth, 'Content-Type': 'text/plain' }, body: MP4 });
    assert.equal(wrongType.status, 415);
    const fake = await fetch(`${app.base}/api/admin/upload`, { method: 'POST', headers: { ...auth, 'Content-Type': 'video/mp4' }, body: Buffer.alloc(300, 1) });
    assert.equal(fake.status, 400);
  } finally {
    await app.close();
  }
});

test('full admin flow: upload, rename, delete (the file is removed too)', async () => {
  const app = await start();
  try {
    const token = await signIn(app.base);
    const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const movie = await uploadFilm(app.base, token);
    const file = path.join(app.dir, 'uploads', movie.source.url.slice('/media/'.length));
    assert.ok(fs.existsSync(file));

    const edited = await fetch(`${app.base}/api/admin/movies/${movie.id}`, {
      method: 'PUT',
      headers: auth,
      body: JSON.stringify({ title: 'Renamed', year: 2024, duration: 90, rating: '', genres: 'Drama', synopsis: '', poster: '', sourceType: 'video', source: movie.source.url }),
    });
    assert.equal(edited.status, 200);
    assert.equal((await edited.json()).movie.title, 'Renamed');

    const removed = await fetch(`${app.base}/api/admin/movies/${movie.id}`, { method: 'DELETE', headers: auth });
    assert.equal(removed.status, 200);
    assert.equal(fs.existsSync(file), false);
  } finally {
    await app.close();
  }
});

test('uploaded films stream with range support and the right MIME types', async () => {
  const app = await start();
  try {
    const token = await signIn(app.base);
    const movie = await uploadFilm(app.base, token);
    const served = await fetch(`${app.base}${movie.source.url}`);
    assert.equal(served.status, 200);
    assert.equal(served.headers.get('content-type'), 'video/mp4');
    const part = await fetch(`${app.base}${movie.source.url}`, { headers: { Range: 'bytes=4-7' } });
    assert.equal(part.status, 206);
    assert.equal(Buffer.from(await part.arrayBuffer()).toString(), 'ftyp');
    assert.equal((await fetch(`${app.base}/media/not-a-real-file.mp4`)).status, 404);
  } finally {
    await app.close();
  }
});

test('static files are served and unsafe paths are refused', async () => {
  const app = await start();
  try {
    const index = await fetch(`${app.base}/`);
    assert.equal(index.status, 200);
    assert.match(index.headers.get('content-type'), /text\/html/);
    assert.equal((await fetch(`${app.base}/vendor/three/three.module.js`)).status, 200);
    assert.equal((await fetch(`${app.base}/missing.txt`)).status, 404);
    assert.equal((await fetch(`${app.base}/%E0%A4%A`)).status, 400);
    assert.notEqual((await fetch(`${app.base}/..%2F..%2Fserver.js`)).status, 200);
  } finally {
    await app.close();
  }
});

test('byte-range requests return 206 and 416 correctly', async () => {
  const app = await start();
  try {
    const size = (await (await fetch(`${app.base}/vendor/three/three.module.js`)).arrayBuffer()).byteLength;
    const part = await fetch(`${app.base}/vendor/three/three.module.js`, { headers: { Range: 'bytes=0-99' } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), `bytes 0-99/${size}`);
    assert.equal((await fetch(`${app.base}/vendor/three/three.module.js`, { headers: { Range: `bytes=${size + 10}-` } })).status, 416);
  } finally {
    await app.close();
  }
});

test('party rooms: join, share the seat state, and refuse a full room', async () => {
  const app = await start({ roomCapacity: 2 });
  try {
    const token = await signIn(app.base);
    const movie = await uploadFilm(app.base, token, 'Room Film');
    const post = (path, body) => fetch(`${app.base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

    const rooms = await (await fetch(`${app.base}/api/rooms`)).json();
    assert.equal(rooms.rooms.length, 3);
    assert.ok(rooms.rooms.every((r) => r.count === 0 && !r.full));

    const empty = await post('/api/rooms/1/join', { client: 'alice-123', name: 'Alice' });
    assert.equal(empty.status, 200);
    assert.equal((await empty.json()).room.movie, null, 'an empty room waits for a film');
    assert.equal((await post('/api/rooms/1/choose', { client: 'alice-123', movie: movie.id })).status, 200);

    const second = await post('/api/rooms/1/join', { client: 'bobby-456', name: 'Bob', movie: movie.id });
    assert.equal(second.status, 200);
    assert.equal((await post('/api/rooms/1/seat', { client: 'bobby-456', seat: 'C5' })).status, 200);
    assert.equal((await post('/api/rooms/1/seat', { client: 'alice-123', seat: 'C5' })).status, 409, 'seat already taken');

    const third = await post('/api/rooms/1/join', { client: 'carol-789', name: 'Carol' });
    assert.equal(third.status, 409);
    assert.match((await third.json()).error, /Room full/);

    const lobby = (await (await fetch(`${app.base}/api/rooms`)).json()).rooms[0];
    assert.equal(lobby.full, true);
    assert.equal(lobby.movieTitle, 'Room Film');
  } finally {
    await app.close();
  }
});

test('the room event stream sends the current state, then every change', async () => {
  const app = await start();
  try {
    const token = await signIn(app.base);
    const movie = await uploadFilm(app.base, token, 'Streamed Film');
    const controller = new AbortController();
    const stream = await fetch(`${app.base}/api/rooms/2/events?client=viewer-0001`, { signal: controller.signal });
    assert.equal(stream.headers.get('content-type'), 'text/event-stream; charset=utf-8');
    const reader = stream.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const readUntil = async (pattern) => {
      while (!pattern.test(text)) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value);
      }
      return text;
    };
    await readUntil(/"members":\[\]/);
    await fetch(`${app.base}/api/rooms/2/join`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client: 'viewer-0001', name: 'Viewer', movie: movie.id }) });
    await readUntil(/"name":"Viewer"/);
    assert.match(text, /"title":"Streamed Film"/);
    controller.abort();
  } finally {
    await app.close();
  }
});

test('subtitles: SRT is converted to WebVTT, served, and removed with the film', async () => {
  const app = await start();
  try {
    const token = await signIn(app.base);
    const auth = { Authorization: `Bearer ${token}` };
    const movie = await uploadFilm(app.base, token, 'Subtitled');
    const srt = '1\n00:00:01,000 --> 00:00:03,500\nHello there\n\n2\n00:00:04,000 --> 00:00:05,000\nSecond line\n';
    const up = await fetch(`${app.base}/api/admin/subtitles?movie=${movie.id}&label=English&lang=en`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'text/plain' },
      body: srt,
    });
    assert.equal(up.status, 201);
    const { movie: withSub } = await up.json();
    const sub = withSub.subtitles[0];
    assert.equal(sub.label, 'English');
    const vtt = await (await fetch(`${app.base}${sub.url}`)).text();
    assert.match(vtt, /^WEBVTT\n/);
    assert.match(vtt, /00:00:01\.000 --> 00:00:03\.500/, 'commas became dots');
    assert.equal((await fetch(`${app.base}${sub.url}`)).headers.get('content-type'), 'text/vtt; charset=utf-8');

    const bad = await fetch(`${app.base}/api/admin/subtitles?movie=${movie.id}`, { method: 'POST', headers: { ...auth, 'Content-Type': 'text/plain' }, body: 'no timings here' });
    assert.equal(bad.status, 400);

    const file = path.join(app.dir, 'uploads', sub.url.slice('/media/'.length));
    assert.ok(fs.existsSync(file));
    const del = await fetch(`${app.base}/api/admin/subtitles/${movie.id}/${sub.id}`, { method: 'DELETE', headers: auth });
    assert.equal(del.status, 200);
    assert.equal(fs.existsSync(file), false);
  } finally {
    await app.close();
  }
});

test('the room master alone can control playback', async () => {
  const app = await start();
  try {
    const token = await signIn(app.base);
    const movie = await uploadFilm(app.base, token, 'Shared');
    const post = (p, body) => fetch(`${app.base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await post('/api/rooms/1/join', { client: 'master-0001', name: 'Mia', movie: movie.id })).status, 200);
    assert.equal((await post('/api/rooms/1/join', { client: 'guest-0002', name: 'Gus' })).status, 200);
    assert.equal((await post('/api/rooms/1/playback', { client: 'guest-0002', action: 'pause' })).status, 403);
    const paused = await post('/api/rooms/1/playback', { client: 'master-0001', action: 'pause' });
    assert.equal(paused.status, 200);
    assert.equal((await paused.json()).room.playback.paused, true);
    assert.equal((await post('/api/rooms/1/playback', { client: 'master-0001', action: 'seek', position: 30 })).status, 200);
    const lobby = (await (await fetch(`${app.base}/api/rooms`)).json()).rooms[0];
    assert.equal(lobby.masterName, 'Mia');
  } finally {
    await app.close();
  }
});
