import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { MovieStore, validateMovie, httpError } from './lib/catalog.js';
import { Rooms, cleanClientId, cleanName } from './lib/rooms.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
// DATA_DIR lets a hosting service point the film library at a persistent disk.
const DATA_FILE = path.join(process.env.DATA_DIR || path.join(ROOT, 'data'), 'movies.json');
const ROOM_CAPACITY = Number(process.env.ROOM_CAPACITY) || 8;

const SESSION_MS = 8 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILS = 5;
const MAX_BODY_BYTES = 1.5 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024;
const MIN_KEY_LENGTH = 12;
const REQUEST_TIMEOUT_MS = 30 * 60 * 1000; // long enough for a slow upload of a large film

const PUBLIC_ONE = /^\/api\/movies\/([a-z0-9-]{1,80})$/;
const ADMIN_ONE = /^\/api\/admin\/movies\/([a-z0-9-]{1,80})$/;
const MEDIA_FILE = /^[a-f0-9]{24}\.(mp4|m4v|webm|vtt)$/;
const UPLOAD_TYPES = { 'video/mp4': 'mp4', 'video/x-m4v': 'm4v', 'video/webm': 'webm' };

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.vtt': 'text/vtt; charset=utf-8',
  '.ogv': 'video/ogg',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t',
};

const sha256 = (text) => crypto.createHash('sha256').update(text).digest();

/** Turns an .srt or .vtt subtitle file into WebVTT. Returns null when there are no timed captions. */
function toWebVtt(input) {
  const text = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!text.includes('-->')) return null;
  const body = text.startsWith('WEBVTT') ? text : `WEBVTT\n\n${text.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2')}`;
  return `${body}\n`;
}

/**
 * Builds the HTTP server. The admin key is compared on the server only;
 * it is never sent to the browser. Admin sessions are random tokens.
 */
export function createServer({ adminKey, dataFile = DATA_FILE, publicDir = PUBLIC_DIR, roomCapacity = ROOM_CAPACITY } = {}) {
  if (typeof adminKey !== 'string' || adminKey.length < MIN_KEY_LENGTH) {
    throw new Error(`The admin key must be at least ${MIN_KEY_LENGTH} characters long.`);
  }

  const store = new MovieStore(dataFile);
  const rooms = new Rooms({ store, capacity: roomCapacity, now: () => Date.now() });
  const uploadDir = path.join(path.dirname(dataFile), 'uploads');
  const keyDigest = sha256(adminKey);
  const sessions = new Map(); // token -> expiry timestamp
  const failures = new Map(); // client address -> { count, since }

  const sendJson = (res, status, body) => {
    const text = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(text),
      'Cache-Control': 'no-store',
    });
    res.end(text);
  };

  const readText = (req, max) => new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let failed = false;
    req.on('data', (chunk) => {
      if (failed) return;
      size += chunk.length;
      if (size > max) {
        failed = true;
        reject(httpError(413, 'That file is too large.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!failed) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });

  const readJson = (req) => new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let rejected = false;
    req.on('data', (chunk) => {
      if (rejected) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        rejected = true;
        reject(httpError(413, 'That request is too large.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (rejected) return;
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(httpError(400, 'The request body must be valid JSON.'));
      }
    });
    req.on('error', reject);
  });

  const bearer = (req) => {
    const match = /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(req.headers.authorization ?? '');
    return match ? match[1] : null;
  };

  const requireAdmin = (req) => {
    const token = bearer(req);
    const expires = token ? sessions.get(token) : undefined;
    if (!expires || expires < Date.now()) {
      if (token) sessions.delete(token);
      throw httpError(401, 'Sign in with the admin key to continue.');
    }
  };

  const keyMatches = (key) => {
    if (typeof key !== 'string' || key.length === 0 || key.length > 256) return false;
    return crypto.timingSafeEqual(sha256(key), keyDigest);
  };

  const loginBlocked = (ip) => {
    const entry = failures.get(ip);
    if (!entry) return false;
    if (Date.now() - entry.since > LOGIN_WINDOW_MS) {
      failures.delete(ip);
      return false;
    }
    return entry.count >= LOGIN_MAX_FAILS;
  };

  const recordFailure = (ip) => {
    const entry = failures.get(ip);
    if (!entry || Date.now() - entry.since > LOGIN_WINDOW_MS) {
      failures.set(ip, { count: 1, since: Date.now() });
    } else {
      entry.count += 1;
    }
  };

  /** Deletes an uploaded film file. Links to outside websites are never touched. */
  const removeMediaFile = (url) => {
    if (!url || !url.startsWith('/media/')) return;
    const name = url.slice('/media/'.length);
    if (MEDIA_FILE.test(name)) {
      try {
        fs.rmSync(path.join(uploadDir, name), { force: true });
      } catch {
        /* already removed or locked; nothing else to do */
      }
    }
  };

  /** Streams a video file from the admin into data/uploads, checking it is really MP4 or WebM. */
  async function handleUpload(req, res) {
    requireAdmin(req);
    const type = UPLOAD_TYPES[String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()];
    if (!type) throw httpError(415, 'Upload an MP4 or WebM video file.');
    if (Number(req.headers['content-length'] ?? 0) > MAX_UPLOAD_BYTES) {
      throw httpError(413, 'That file is larger than 2 GB.');
    }

    fs.mkdirSync(uploadDir, { recursive: true });
    const name = `${crypto.randomBytes(12).toString('hex')}.${type}`;
    const file = path.join(uploadDir, name);
    let total = 0;
    let head = Buffer.alloc(0);

    try {
      await new Promise((resolve, reject) => {
        const out = fs.createWriteStream(file);
        let settled = false;
        const fail = (err) => {
          if (settled) return;
          settled = true;
          req.unpipe(out);
          out.destroy();
          reject(err);
        };
        req.on('data', (chunk) => {
          total += chunk.length;
          if (head.length < 16) head = Buffer.concat([head, chunk]).subarray(0, 16);
          if (total > MAX_UPLOAD_BYTES) fail(httpError(413, 'That file is larger than 2 GB.'));
        });
        req.on('error', () => fail(httpError(400, 'The upload was interrupted. Try again.')));
        req.on('aborted', () => fail(httpError(400, 'The upload was interrupted. Try again.')));
        out.on('error', () => fail(httpError(500, 'The server could not save the file.')));
        out.on('finish', () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        });
        req.pipe(out);
      });
    } catch (err) {
      fs.rm(file, { force: true }, () => {});
      throw err;
    }

    const isMp4 = head.subarray(4, 8).toString('latin1') === 'ftyp';
    const isWebm = head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
    if (!(type === 'webm' ? isWebm : isMp4)) {
      fs.rm(file, { force: true }, () => {});
      throw httpError(400, 'That file does not look like a valid MP4 or WebM video.');
    }
    return sendJson(res, 201, { url: `/media/${name}`, bytes: total });
  }

  /** Opens a live event stream for one room. The server pushes every change to all members. */
  function openRoomEvents(req, res, n, clientId) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    rooms.subscribe(n, clientId, res);
    const ping = setInterval(() => res.write(': ping\n\n'), 20000);
    ping.unref?.();
    req.on('close', () => {
      clearInterval(ping);
      rooms.unsubscribe(n, res);
    });
  }

  async function handleRooms(req, res, url) {
    const { pathname } = url;
    const { method } = req;

    if (pathname === '/api/rooms' && method === 'GET') {
      return sendJson(res, 200, { rooms: rooms.summary() });
    }
    const match = /^\/api\/rooms\/(\d{1,2})(?:\/([a-z]+))?$/.exec(pathname);
    if (!match) throw httpError(404, 'Not found.');
    const n = Number(match[1]);
    const action = match[2];

    if (!action && method === 'GET') {
      return sendJson(res, 200, { serverNow: Date.now(), room: rooms.snapshot(rooms.get(n)) });
    }
    if (action === 'events' && method === 'GET') {
      rooms.get(n);
      cleanClientId(url.searchParams.get('client'));
      return openRoomEvents(req, res, n, url.searchParams.get('client'));
    }
    if (method !== 'POST') throw httpError(405, 'Method not allowed.');

    const body = await readJson(req);
    const data = body && typeof body === 'object' ? body : {};
    const clientId = cleanClientId(data.client);
    if (action === 'look') {
      rooms.look(n, clientId, Number(data.yaw), Number(data.pitch));
      return sendJson(res, 200, { ok: true });
    }
    let room;
    switch (action) {
      case 'join':
        room = rooms.join(n, { clientId, name: cleanName(data.name), movieId: data.movie });
        break;
      case 'leave':
        room = rooms.leave(n, clientId);
        break;
      case 'seat':
        room = rooms.pickSeat(n, clientId, data.seat);
        break;
      case 'choose':
        room = rooms.chooseFilm(n, clientId, data.movie);
        break;
      case 'playback':
        room = rooms.playback(n, clientId, data.action, data.position);
        break;
      case 'rename':
        room = rooms.rename(n, clientId, data.name);
        break;
      case 'chat':
        room = rooms.chat(n, clientId, data.text);
        break;
      case 'finished':
        room = rooms.finished(n, clientId, data.movie);
        break;
      default:
        throw httpError(404, 'Not found.');
    }
    return sendJson(res, 200, { serverNow: Date.now(), room });
  }

  async function handleApi(req, res, url) {
    const { pathname } = url;
    const { method } = req;

    if (pathname.startsWith('/api/rooms')) return handleRooms(req, res, url);

    if (pathname === '/api/movies' && method === 'GET') {
      return sendJson(res, 200, { movies: store.list() });
    }

    let match = PUBLIC_ONE.exec(pathname);
    if (match && method === 'GET') {
      const movie = store.get(match[1]);
      if (!movie) throw httpError(404, 'Film not found.');
      return sendJson(res, 200, { movie });
    }

    if (pathname === '/api/admin/login' && method === 'POST') {
      const ip = req.socket.remoteAddress || 'unknown';
      if (loginBlocked(ip)) {
        throw httpError(429, 'Too many wrong attempts. Wait 15 minutes and try again.');
      }
      const body = await readJson(req);
      const key = body && typeof body === 'object' ? body.key : undefined;
      if (!keyMatches(key)) {
        recordFailure(ip);
        throw httpError(401, 'That admin key is not correct.');
      }
      failures.delete(ip);
      const token = crypto.randomBytes(32).toString('base64url');
      const expiresAt = Date.now() + SESSION_MS;
      sessions.set(token, expiresAt);
      return sendJson(res, 200, { token, expiresAt });
    }

    if (pathname === '/api/admin/logout' && method === 'POST') {
      const token = bearer(req);
      if (token) sessions.delete(token);
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/admin/session' && method === 'GET') {
      requireAdmin(req);
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/admin/upload' && method === 'POST') {
      return handleUpload(req, res);
    }

    if (pathname === '/api/admin/subtitles' && method === 'POST') {
      requireAdmin(req);
      const movie = store.get(url.searchParams.get('movie') ?? '');
      if (!movie) throw httpError(404, 'Film not found.');
      const label = String(url.searchParams.get('label') ?? '').trim().slice(0, 40) || 'Subtitles';
      const lang = String(url.searchParams.get('lang') ?? '').trim().toLowerCase().replace(/[^a-z-]/g, '').slice(0, 10) || 'en';
      const vtt = toWebVtt(await readText(req, 2 * 1024 * 1024));
      if (!vtt) throw httpError(400, 'That subtitle file has no timed captions. Use an .srt or .vtt file.');
      fs.mkdirSync(uploadDir, { recursive: true });
      const name = `${crypto.randomBytes(12).toString('hex')}.vtt`;
      fs.writeFileSync(path.join(uploadDir, name), vtt);
      const entry = { id: crypto.randomBytes(6).toString('hex'), label, lang, url: `/media/${name}` };
      const updated = store.update(movie.id, { subtitles: [...(movie.subtitles ?? []), entry] });
      return sendJson(res, 201, { movie: updated });
    }

    const subtitleMatch = /^\/api\/admin\/subtitles\/([a-z0-9-]{1,80})\/([a-f0-9]{12})$/.exec(pathname);
    if (subtitleMatch && method === 'DELETE') {
      requireAdmin(req);
      const movie = store.get(subtitleMatch[1]);
      const sub = movie?.subtitles?.find((item) => item.id === subtitleMatch[2]);
      if (!sub) throw httpError(404, 'Subtitle not found.');
      removeMediaFile(sub.url);
      const updated = store.update(movie.id, { subtitles: movie.subtitles.filter((item) => item.id !== sub.id) });
      return sendJson(res, 200, { movie: updated });
    }

    if (pathname === '/api/admin/movies' && method === 'POST') {
      requireAdmin(req);
      const movie = store.create(validateMovie(await readJson(req)));
      return sendJson(res, 201, { movie });
    }

    match = ADMIN_ONE.exec(pathname);
    if (match && method === 'PUT') {
      requireAdmin(req);
      const before = store.get(match[1]);
      const movie = store.update(match[1], validateMovie(await readJson(req)));
      if (!movie) throw httpError(404, 'Film not found.');
      if (before?.source?.type === 'video' && before.source.url !== movie.source.url) {
        removeMediaFile(before.source.url);
      }
      return sendJson(res, 200, { movie });
    }
    if (match && method === 'DELETE') {
      requireAdmin(req);
      const before = store.get(match[1]);
      if (!store.remove(match[1])) throw httpError(404, 'Film not found.');
      if (before?.source?.type === 'video') removeMediaFile(before.source.url);
      for (const sub of before?.subtitles ?? []) removeMediaFile(sub.url);
      return sendJson(res, 200, { ok: true });
    }

    throw httpError(404, 'Not found.');
  }

  /** Serves a file with HTTP range support, so browsers can seek inside videos. */
  function sendFile(req, res, file, extraHeaders = {}) {
    fs.stat(file, (err, stat) => {
      if (err || !stat.isFile()) {
        sendJson(res, 404, { error: 'Not found.' });
        return;
      }
      const headers = {
        'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
        'Accept-Ranges': 'bytes',
        ...extraHeaders,
      };

      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
      if (range && (range[1] !== '' || range[2] !== '')) {
        let start;
        let end;
        if (range[1] === '') {
          start = Math.max(0, stat.size - Number(range[2]));
          end = stat.size - 1;
        } else {
          start = Number(range[1]);
          end = range[2] === '' ? stat.size - 1 : Math.min(Number(range[2]), stat.size - 1);
        }
        if (start > end || start >= stat.size) {
          res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
          res.end();
          return;
        }
        res.writeHead(206, {
          ...headers,
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Content-Length': end - start + 1,
        });
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        fs.createReadStream(file, { start, end }).pipe(res);
        return;
      }

      res.writeHead(200, { ...headers, 'Content-Length': stat.size });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(file).pipe(res);
    });
  }

  function serveStatic(req, res, pathname) {
    let relative;
    try {
      relative = decodeURIComponent(pathname);
    } catch {
      throw httpError(400, 'Bad request path.');
    }
    if (relative.includes('\0')) throw httpError(400, 'Bad request path.');
    if (relative.endsWith('/')) relative += 'index.html';

    const file = path.resolve(publicDir, `.${relative}`);
    if (file !== publicDir && !file.startsWith(publicDir + path.sep)) {
      throw httpError(403, 'Forbidden.');
    }
    sendFile(req, res, file, {
      'Cache-Control': relative.startsWith('/vendor/') ? 'public, max-age=86400' : 'no-cache',
    });
  }

  function serveMedia(req, res, pathname) {
    const name = pathname.slice('/media/'.length);
    if (!MEDIA_FILE.test(name)) throw httpError(404, 'Not found.');
    sendFile(req, res, path.join(uploadDir, name), { 'Cache-Control': 'public, max-age=3600' });
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url);
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        throw httpError(405, 'Method not allowed.');
      }
      if (url.pathname.startsWith('/media/')) {
        serveMedia(req, res, url.pathname);
        return;
      }
      serveStatic(req, res, url.pathname);
    } catch (err) {
      const status = Number.isInteger(err.status) ? err.status : 500;
      if (status >= 500) console.error(err);
      if (res.headersSent) {
        res.end();
        return;
      }
      // Do not keep the connection open if we refused before reading a large body.
      if (!req.complete) res.setHeader('Connection', 'close');
      sendJson(res, status, {
        error: status >= 500 ? 'Something went wrong on the server.' : err.message,
      });
    }
  });
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  return server;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const port = Number(process.env.PORT) || 4173;
  // Hosting services set PORT and need the server to listen on all interfaces.
  const host = process.env.HOST || (process.env.PORT ? '0.0.0.0' : '127.0.0.1');
  let adminKey = process.env.ADMIN_KEY || '';

  if (!adminKey) {
    adminKey = crypto.randomBytes(12).toString('base64url');
    console.warn(
      `\nADMIN_KEY is not set. A temporary admin key was created for this run:\n\n  ${adminKey}\n\n` +
        'Set ADMIN_KEY (at least 12 characters) to keep the same key after a restart.\n',
    );
  }

  let server;
  try {
    server = createServer({ adminKey });
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }

  server.listen(port, host, () => {
    const shown = host === '0.0.0.0' ? 'localhost' : host;
    console.log(`Cinemaroom is running at http://${shown}:${port}`);
  });
}
