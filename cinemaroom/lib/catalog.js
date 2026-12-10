import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

const DATA_IMAGE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;

/** Films are uploaded through the admin page and stored as /media/<24 hex>.<ext>. */
export const MEDIA_PATH = /^\/media\/[a-f0-9]{24}\.(mp4|m4v|webm)$/;

function isHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Returns a clean film record, or throws a 400 error listing every problem. */
export function validateMovie(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw httpError(400, 'Send the film details as a JSON object.');
  }
  const problems = [];

  const title = String(body.title ?? '').trim();
  if (!title) problems.push('Title is required');
  else if (title.length > 120) problems.push('Title must be 120 characters or fewer');

  const year = Number(body.year);
  if (!Number.isInteger(year) || year < 1888 || year > 2100) {
    problems.push('Year must be between 1888 and 2100');
  }

  const durationValue = body.duration === '' || body.duration == null ? 0 : Number(body.duration);
  const duration = Number.isInteger(durationValue) && durationValue >= 0 && durationValue <= 1000 ? durationValue : null;
  if (duration === null) problems.push('Duration must be a whole number of minutes (0 to 1000)');

  const rating = String(body.rating ?? '').trim();
  if (rating.length > 12) problems.push('Rating must be 12 characters or fewer');

  const synopsis = String(body.synopsis ?? '').trim();
  if (synopsis.length > 1500) problems.push('Synopsis must be 1500 characters or fewer');

  const genreList = Array.isArray(body.genres) ? body.genres : String(body.genres ?? '').split(',');
  const genres = genreList.map((g) => String(g).trim()).filter(Boolean);
  if (genres.length > 6) problems.push('Use at most 6 genres');
  else if (genres.some((g) => g.length > 24)) problems.push('Each genre must be 24 characters or fewer');

  const poster = String(body.poster ?? '').trim();
  if (poster) {
    const okUrl = poster.length <= 2048 && isHttpUrl(poster);
    const okUpload = poster.length <= 400000 && DATA_IMAGE.test(poster);
    if (!okUrl && !okUpload) problems.push('Poster must be an image link (https://) or an uploaded image');
  }

  const url = String(body.source ?? '').trim();
  let source = null;
  if (body.sourceType !== 'video' || !MEDIA_PATH.test(url)) {
    problems.push('Upload an MP4 or WebM file for this film');
  } else {
    source = { type: 'video', url };
  }

  if (problems.length) throw httpError(400, `${problems.join('. ')}.`);
  return { title, year, duration, rating, genres, synopsis, poster, source };
}

function makeId(title) {
  const slug = String(title)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'film';
  return `${slug}-${crypto.randomBytes(3).toString('hex')}`;
}

/** Small JSON-file store. Writes are atomic (temp file, then rename). */
export class MovieStore {
  constructor(file) {
    this.file = file;
    this.movies = [];
    this.load();
  }

  load() {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.movies = Array.isArray(data.movies) ? data.movies : [];
    } catch (err) {
      if (err.code !== 'ENOENT') throw new Error(`Could not read ${this.file}: ${err.message}`);
      this.movies = [];
      this.save();
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ movies: this.movies }, null, 2));
    fs.renameSync(tmp, this.file);
  }

  list() {
    return this.movies.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  get(id) {
    return this.movies.find((m) => m.id === id) ?? null;
  }

  create(fields) {
    const now = new Date().toISOString();
    const movie = { id: makeId(fields.title), ...fields, createdAt: now, updatedAt: now };
    this.movies.push(movie);
    this.save();
    return movie;
  }

  update(id, fields) {
    const index = this.movies.findIndex((m) => m.id === id);
    if (index < 0) return null;
    const prev = this.movies[index];
    const next = {
      ...prev,
      ...fields,
      id: prev.id,
      createdAt: prev.createdAt,
      updatedAt: new Date().toISOString(),
    };
    this.movies[index] = next;
    this.save();
    return next;
  }

  remove(id) {
    const index = this.movies.findIndex((m) => m.id === id);
    if (index < 0) return false;
    this.movies.splice(index, 1);
    this.save();
    return true;
  }
}
