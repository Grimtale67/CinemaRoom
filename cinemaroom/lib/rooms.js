import { httpError } from './catalog.js';

/** The 15 premier seats, in the same order the cinema shows them. */
export const SEAT_IDS = ['A1', 'A2', 'A3', 'A4', 'A5', 'B1', 'B2', 'B3', 'B4', 'B5', 'C1', 'C2', 'C3', 'C4', 'C5'];
const COLORS = ['#ff7a59', '#ffd23f', '#5ee6a8', '#4cc9f0', '#b388ff', '#ff6fb5', '#f5a524', '#8ecae6'];
const CLIENT_ID = /^[A-Za-z0-9_-]{8,64}$/;
const MAX_MESSAGES = 60;
const CHAT_GAP_MS = 600;

function cleanText(value, max) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

export function cleanClientId(value) {
  const id = String(value ?? '');
  if (!CLIENT_ID.test(id)) throw httpError(400, 'Missing or invalid client id.');
  return id;
}

export function cleanName(value) {
  const name = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 16);
  return name || 'Guest';
}

/**
 * Party rooms. The first person in a room is its master: only the master picks
 * films and controls playback (play, pause, seek). If the master leaves, the next
 * person in the room becomes master.
 *
 * Playback is stored as { paused, position, updatedAt }: `position` is the film
 * time (seconds) at server time `updatedAt`. Everyone computes the same moment from it.
 */
export class Rooms {
  constructor({ store, capacity = 8, count = 3, graceMs = 15000, now = () => Date.now() }) {
    this.store = store;
    this.capacity = capacity;
    this.graceMs = graceMs;
    this.now = now;
    this.rooms = new Map();
    for (let n = 1; n <= count; n += 1) {
      this.rooms.set(n, {
        id: n,
        name: `Party Room ${n}`,
        movieId: null,
        ended: false,
        masterId: null,
        playback: { paused: true, position: 0, updatedAt: now() },
        members: new Map(), // clientId -> { id, name, color }, in join order
        seats: new Map(), // clientId -> seat id
        rev: 0, // goes up with every state change, so clients can ignore older answers
        messages: [], // chat, newest last
        listeners: new Set(), // open event streams
        leaveTimers: new Map(), // clientId -> timer (grace period after a dropped connection)
        nextColor: 0,
      });
    }
  }

  get(n) {
    const room = this.rooms.get(Number(n));
    if (!room) throw httpError(404, 'That room does not exist.');
    return room;
  }

  /** Lobby view: one line per room. */
  summary() {
    return [...this.rooms.values()].map((room) => {
      const movie = room.movieId ? this.store.get(room.movieId) : null;
      const master = room.members.get(room.masterId);
      return {
        id: room.id,
        name: room.name,
        capacity: this.capacity,
        count: room.members.size,
        full: room.members.size >= this.capacity,
        movieTitle: movie ? movie.title : null,
        masterName: master ? master.name : null,
      };
    });
  }

  currentPosition(room) {
    const pb = room.playback;
    if (pb.paused) return pb.position;
    return pb.position + (this.now() - pb.updatedAt) / 1000;
  }

  snapshot(room) {
    const movie = room.movieId ? this.store.get(room.movieId) : null;
    if (room.movieId && !movie) this.reset(room); // the film was deleted
    const current = room.movieId ? this.store.get(room.movieId) : null;
    return {
      id: room.id,
      name: room.name,
      capacity: this.capacity,
      movie: current
        ? {
            id: current.id,
            title: current.title,
            url: current.source.url,
            subtitles: (current.subtitles ?? []).map((s) => ({ id: s.id, label: s.label, lang: s.lang, url: s.url })),
          }
        : null,
      ended: room.ended,
      masterId: room.masterId,
      playback: { paused: room.playback.paused, position: room.playback.position, updatedAt: room.playback.updatedAt },
      rev: room.rev,
      messages: room.messages,
      members: [...room.members.values()].map((m) => ({
        id: m.id,
        name: m.name,
        color: m.color,
        seat: room.seats.get(m.id) ?? null,
        master: m.id === room.masterId,
        look: m.look ?? { yaw: 0, pitch: 0 },
      })),
    };
  }

  payload(room) {
    return JSON.stringify({ serverNow: this.now(), room: this.snapshot(room) });
  }

  broadcast(room) {
    room.rev += 1;
    const message = `event: state\ndata: ${this.payload(room)}\n\n`;
    for (const res of room.listeners) res.write(message);
  }

  reset(room) {
    room.movieId = null;
    room.ended = false;
    room.masterId = null;
    room.playback = { paused: true, position: 0, updatedAt: this.now() };
    room.seats.clear();
  }

  startFilm(room, movieId) {
    room.movieId = movieId;
    room.ended = false;
    room.playback = { paused: false, position: 0, updatedAt: this.now() };
  }

  /** Attaches an event stream. Sends the current state straight away. */
  subscribe(n, clientId, res) {
    const room = this.get(n);
    res.vcClient = clientId;
    room.listeners.add(res);
    this.cancelLeave(room, clientId);
    res.write(`event: state\ndata: ${this.payload(room)}\n\n`);
  }

  /** Called when an event stream closes. A member who stays away for the grace period is removed. */
  unsubscribe(n, res) {
    const room = this.rooms.get(Number(n));
    if (!room) return;
    room.listeners.delete(res);
    const id = res.vcClient;
    if (!id || !room.members.has(id)) return;
    const stillConnected = [...room.listeners].some((l) => l.vcClient === id);
    if (stillConnected || room.leaveTimers.has(id)) return;
    const timer = setTimeout(() => {
      room.leaveTimers.delete(id);
      this.leave(room.id, id);
    }, this.graceMs);
    timer.unref?.();
    room.leaveTimers.set(id, timer);
  }

  cancelLeave(room, clientId) {
    const timer = room.leaveTimers.get(clientId);
    if (timer) {
      clearTimeout(timer);
      room.leaveTimers.delete(clientId);
    }
  }

  requireMember(room, clientId) {
    if (!room.members.has(clientId)) throw httpError(403, 'Join the room first.');
  }

  requireMaster(room, clientId) {
    this.requireMember(room, clientId);
    if (room.masterId !== clientId) throw httpError(403, 'Only the room master can do that.');
  }

  join(n, { clientId, name, movieId }) {
    const room = this.get(n);
    if (!room.members.has(clientId) && room.members.size >= this.capacity) {
      throw httpError(409, `Room full: ${room.members.size} of ${this.capacity} people. Try another room.`);
    }
    if (!room.members.has(clientId)) {
      const color = COLORS[room.nextColor % COLORS.length];
      room.nextColor += 1;
      room.members.set(clientId, { id: clientId, name: cleanName(name), color });
    } else {
      room.members.get(clientId).name = cleanName(name);
    }
    if (!room.masterId) {
      room.masterId = clientId; // the first person in an empty room starts it
      const movie = typeof movieId === 'string' ? this.store.get(movieId) : null;
      if (movie) this.startFilm(room, movie.id);
    }
    this.cancelLeave(room, clientId);
    this.broadcast(room);
    return this.snapshot(room);
  }

  leave(n, clientId) {
    const room = this.get(n);
    if (!room.members.delete(clientId)) return this.snapshot(room);
    room.seats.delete(clientId);
    this.cancelLeave(room, clientId);
    if (room.members.size === 0) {
      this.reset(room);
    } else if (room.masterId === clientId) {
      room.masterId = room.members.keys().next().value; // the next person in the room takes over
    }
    this.broadcast(room);
    return this.snapshot(room);
  }

  pickSeat(n, clientId, seat) {
    const room = this.get(n);
    this.requireMember(room, clientId);
    if (!SEAT_IDS.includes(seat)) throw httpError(400, 'Unknown seat.');
    for (const [who, taken] of room.seats) {
      if (taken === seat && who !== clientId) throw httpError(409, 'That seat is taken. Choose another seat.');
    }
    room.seats.set(clientId, seat);
    this.broadcast(room);
    return this.snapshot(room);
  }

  /** Only the room master picks a film. Choosing a new one replaces the current film. */
  chooseFilm(n, clientId, movieId) {
    const room = this.get(n);
    this.requireMaster(room, clientId);
    const movie = typeof movieId === 'string' ? this.store.get(movieId) : null;
    if (!movie) throw httpError(400, 'Choose a film first.');
    this.startFilm(room, movie.id);
    this.broadcast(room);
    return this.snapshot(room);
  }

  /** Only the room master controls playback: play, pause, or seek to a position (seconds). */
  /** Only the room master can rename the room. */
  rename(n, clientId, name) {
    const room = this.get(n);
    this.requireMaster(room, clientId);
    const cleaned = cleanText(name, 24);
    if (!cleaned) throw httpError(400, 'Give the room a name.');
    room.name = cleaned;
    this.broadcast(room);
    return this.snapshot(room);
  }

  /** Text chat for the people in the room. A short pause between messages keeps it readable. */
  chat(n, clientId, text) {
    const room = this.get(n);
    this.requireMember(room, clientId);
    const member = room.members.get(clientId);
    const now = this.now();
    if (member.lastChat && now - member.lastChat < CHAT_GAP_MS) throw httpError(429, 'Slow down a little.');
    const body = cleanText(text, 200);
    if (!body) throw httpError(400, 'Write a message first.');
    room.nextMessage = (room.nextMessage ?? 0) + 1;
    room.messages.push({ id: room.nextMessage, name: member.name, color: member.color, text: body, at: now });
    if (room.messages.length > MAX_MESSAGES) room.messages.splice(0, room.messages.length - MAX_MESSAGES);
    member.lastChat = now;
    this.broadcast(room);
    return this.snapshot(room);
  }

  /**
   * Where someone is looking, sent a few times a second. Other people see the head turn.
   * This is a small separate event, so it does not resend the whole room state.
   */
  look(n, clientId, yaw, pitch) {
    const room = this.get(n);
    this.requireMember(room, clientId);
    const y = Math.max(-2.6, Math.min(2.6, Number.isFinite(yaw) ? yaw : 0));
    const p = Math.max(-0.9, Math.min(0.9, Number.isFinite(pitch) ? pitch : 0));
    room.members.get(clientId).look = { yaw: y, pitch: p };
    const message = `event: look\ndata: ${JSON.stringify({ id: clientId, yaw: y, pitch: p })}\n\n`;
    for (const res of room.listeners) res.write(message);
  }

  playback(n, clientId, action, position) {
    const room = this.get(n);
    this.requireMaster(room, clientId);
    if (!room.movieId) throw httpError(409, 'No film is playing.');
    const now = this.now();
    const current = this.currentPosition(room);
    if (action === 'play') {
      if (room.playback.paused) room.playback = { paused: false, position: current, updatedAt: now };
    } else if (action === 'pause') {
      if (!room.playback.paused) room.playback = { paused: true, position: current, updatedAt: now };
    } else if (action === 'seek') {
      const target = Number(position);
      if (!Number.isFinite(target) || target < 0) throw httpError(400, 'Seek to a time of 0 or more.');
      room.playback = { paused: room.playback.paused, position: target, updatedAt: now };
    } else {
      throw httpError(400, 'Unknown playback action.');
    }
    this.broadcast(room);
    return this.snapshot(room);
  }

  /** Reported by a member's player when the film reaches its end. Only the first report counts. */
  finished(n, clientId, movieId) {
    const room = this.get(n);
    this.requireMember(room, clientId);
    if (!room.movieId || room.movieId !== movieId) return this.snapshot(room);
    room.movieId = null;
    room.ended = true;
    room.playback = { paused: true, position: 0, updatedAt: this.now() };
    this.broadcast(room);
    return this.snapshot(room);
  }
}
