import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Rooms } from '../lib/rooms.js';

function setup({ capacity = 3, graceMs = 20 } = {}) {
  let clock = 1_000_000;
  const movies = {
    film1: { id: 'film1', title: 'First', source: { type: 'video', url: '/media/aaaaaaaaaaaaaaaaaaaaaaaa.mp4' }, subtitles: [] },
    film2: { id: 'film2', title: 'Second', source: { type: 'video', url: '/media/bbbbbbbbbbbbbbbbbbbbbbbb.mp4' }, subtitles: [] },
  };
  const store = { get: (id) => movies[id] ?? null };
  const rooms = new Rooms({ store, capacity, graceMs, now: () => clock });
  return { rooms, tick: (ms) => { clock += ms; }, now: () => clock };
}

const fakeStream = (clientId) => ({ vcClient: clientId, writes: [], write(text) { this.writes.push(text); } });

test('the first person in an empty room is its master and starts it', () => {
  const { rooms } = setup();
  const room = rooms.join(1, { clientId: 'alice-123', name: 'Alice', movieId: 'film1' });
  assert.equal(room.masterId, 'alice-123');
  assert.equal(room.movie.id, 'film1');
  assert.equal(room.members[0].master, true);
});

test('a later person joins the running film and is not the master', () => {
  const { rooms, tick } = setup();
  rooms.join(1, { clientId: 'alice-123', name: 'Alice', movieId: 'film1' });
  tick(5000);
  const second = rooms.join(1, { clientId: 'bobby-456', name: 'Bob', movieId: 'film2' });
  assert.equal(second.masterId, 'alice-123');
  assert.equal(second.movie.id, 'film1', 'joining never changes the film');
  assert.equal(second.members.length, 2);
});

test('only the master can choose films or control playback', () => {
  const { rooms } = setup();
  rooms.join(1, { clientId: 'alice-123', name: 'Alice', movieId: 'film1' });
  rooms.join(1, { clientId: 'bobby-456', name: 'Bob' });
  assert.throws(() => rooms.chooseFilm(1, 'bobby-456', 'film2'), (e) => e.status === 403);
  assert.throws(() => rooms.playback(1, 'bobby-456', 'pause'), (e) => e.status === 403);
  assert.equal(rooms.chooseFilm(1, 'alice-123', 'film2').movie.id, 'film2');
});

test('play, pause and seek move the shared clock', () => {
  const { rooms, tick } = setup();
  rooms.join(1, { clientId: 'alice-123', name: 'Alice', movieId: 'film1' });
  tick(10_000);
  const paused = rooms.playback(1, 'alice-123', 'pause');
  assert.equal(paused.playback.paused, true);
  assert.equal(Math.round(paused.playback.position), 10, 'pausing keeps the position');
  tick(30_000);
  const seeked = rooms.playback(1, 'alice-123', 'seek', 42);
  assert.equal(seeked.playback.position, 42);
  assert.equal(seeked.playback.paused, true, 'seeking keeps the paused state');
  const resumed = rooms.playback(1, 'alice-123', 'play');
  assert.equal(resumed.playback.paused, false);
  tick(5_000);
  assert.equal(Math.round(rooms.currentPosition(rooms.get(1))), 47, 'playing moves forward from 42 s');
  assert.throws(() => rooms.playback(1, 'alice-123', 'seek', -5), (e) => e.status === 400);
  assert.throws(() => rooms.playback(1, 'alice-123', 'fly'), (e) => e.status === 400);
});

test('playback commands need a film', () => {
  const { rooms } = setup();
  rooms.join(1, { clientId: 'alice-123', name: 'Alice' });
  assert.throws(() => rooms.playback(1, 'alice-123', 'play'), (e) => e.status === 409);
});

test('when the master leaves, the next person in the room becomes master', () => {
  const { rooms } = setup();
  rooms.join(1, { clientId: 'alice-123', name: 'Alice', movieId: 'film1' });
  rooms.join(1, { clientId: 'bobby-456', name: 'Bob' });
  rooms.join(1, { clientId: 'carol-789', name: 'Carol' });
  const after = rooms.leave(1, 'alice-123');
  assert.equal(after.masterId, 'bobby-456');
  assert.equal(after.movie.id, 'film1', 'the film keeps playing');
  assert.equal(rooms.chooseFilm(1, 'bobby-456', 'film2').movie.id, 'film2');
});

test('a full room refuses another person with a clear message', () => {
  const { rooms } = setup({ capacity: 2 });
  rooms.join(1, { clientId: 'alice-123', name: 'Alice', movieId: 'film1' });
  rooms.join(1, { clientId: 'bobby-456', name: 'Bob' });
  assert.throws(() => rooms.join(1, { clientId: 'carol-789', name: 'Carol' }), (e) => e.status === 409 && /Room full: 2 of 2/.test(e.message));
  const lobby = rooms.summary().find((r) => r.id === 1);
  assert.equal(lobby.full, true);
  assert.equal(lobby.masterName, 'Alice');
});

test('a member who is already inside can rejoin a full room', () => {
  const { rooms } = setup({ capacity: 1 });
  rooms.join(1, { clientId: 'alice-123', name: 'Alice', movieId: 'film1' });
  assert.doesNotThrow(() => rooms.join(1, { clientId: 'alice-123', name: 'Alicia' }));
});

test('seats are unique within a room', () => {
  const { rooms } = setup();
  rooms.join(1, { clientId: 'alice-123', name: 'Alice', movieId: 'film1' });
  rooms.join(1, { clientId: 'bobby-456', name: 'Bob' });
  rooms.pickSeat(1, 'alice-123', 'B3');
  assert.throws(() => rooms.pickSeat(1, 'bobby-456', 'B3'), (e) => e.status === 409);
  assert.equal(rooms.pickSeat(1, 'alice-123', 'B4').members[0].seat, 'B4');
  assert.throws(() => rooms.pickSeat(1, 'bobby-456', 'Z9'), (e) => e.status === 400);
});

test('an empty room resets, so the next group starts with a new master', () => {
  const { rooms, tick } = setup();
  rooms.join(1, { clientId: 'alice-123', name: 'Alice', movieId: 'film1' });
  tick(60000);
  const after = rooms.leave(1, 'alice-123');
  assert.equal(after.movie, null);
  assert.equal(after.masterId, null);
  const again = rooms.join(1, { clientId: 'bobby-456', name: 'Bob', movieId: 'film2' });
  assert.equal(again.masterId, 'bobby-456');
  assert.equal(again.movie.id, 'film2');
});

test('when the film finishes the room is cleared, and the master picks the next one', () => {
  const { rooms } = setup();
  rooms.join(1, { clientId: 'alice-123', name: 'Alice', movieId: 'film1' });
  const done = rooms.finished(1, 'alice-123', 'film1');
  assert.equal(done.movie, null);
  assert.equal(done.ended, true);
  assert.equal(rooms.finished(1, 'alice-123', 'film1').ended, true, 'a second report is harmless');
  assert.equal(rooms.chooseFilm(1, 'alice-123', 'film2').movie.id, 'film2');
});

test('a member who loses the connection is removed only after the grace period', async () => {
  const { rooms } = setup({ graceMs: 30 });
  rooms.join(1, { clientId: 'alice-123', name: 'Alice', movieId: 'film1' });
  const stream = fakeStream('alice-123');
  rooms.subscribe(1, 'alice-123', stream);
  rooms.unsubscribe(1, stream);
  assert.equal(rooms.get(1).members.size, 1, 'still there right after disconnecting');
  const back = fakeStream('alice-123');
  rooms.subscribe(1, 'alice-123', back);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(rooms.get(1).members.size, 1, 'reconnecting cancels the removal');
  rooms.unsubscribe(1, back);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(rooms.get(1).members.size, 0, 'removed after the grace period');
});

test('every change is pushed to the open streams of that room', () => {
  const { rooms } = setup();
  const stream = fakeStream('alice-123');
  rooms.subscribe(1, 'alice-123', stream);
  rooms.join(1, { clientId: 'alice-123', name: 'Alice', movieId: 'film1' });
  assert.equal(stream.writes.length, 2, 'initial state, then the join');
  assert.match(stream.writes[1], /^event: state\ndata: \{"serverNow":\d+,"room":\{"id":1/);
});

test('every state change gets a higher revision, so older answers can be ignored', () => {
  const { rooms } = setup();
  const first = rooms.join(1, { clientId: 'alice-123', name: 'Alice', movieId: 'film1' });
  const second = rooms.playback(1, 'alice-123', 'pause');
  assert.ok(second.rev > first.rev);
});

test('only the master can rename the room', () => {
  const { rooms } = setup();
  rooms.join(1, { clientId: 'alice-123', name: 'Alice', movieId: 'film1' });
  rooms.join(1, { clientId: 'bobby-456', name: 'Bob' });
  assert.throws(() => rooms.rename(1, 'bobby-456', 'Mine'), (e) => e.status === 403);
  assert.equal(rooms.rename(1, 'alice-123', '  Friday Night  ').name, 'Friday Night');
  assert.equal(rooms.summary()[0].name, 'Friday Night');
  assert.throws(() => rooms.rename(1, 'alice-123', '   '), (e) => e.status === 400);
});

test('chat messages reach the room, with a short gap between messages', () => {
  const { rooms, tick } = setup();
  rooms.join(1, { clientId: 'alice-123', name: 'Alice', movieId: 'film1' });
  rooms.join(1, { clientId: 'bobby-456', name: 'Bob' });
  const first = rooms.chat(1, 'bobby-456', 'Hello <b>there</b>\n');
  assert.equal(first.messages.length, 1);
  assert.equal(first.messages[0].text, 'Hello <b>there</b>', 'control characters are removed, markup is kept as text');
  assert.throws(() => rooms.chat(1, 'bobby-456', 'too soon'), (e) => e.status === 429);
  tick(700);
  assert.equal(rooms.chat(1, 'bobby-456', 'second').messages.length, 2);
  assert.throws(() => rooms.chat(1, 'stranger-1', 'hi'), (e) => e.status === 403);
});

test('a look direction is sent to the room as a small event, not as a new room state', () => {
  const { rooms } = setup();
  rooms.join(1, { clientId: 'alice-123', name: 'Alice', movieId: 'film1' });
  rooms.join(1, { clientId: 'bobby-456', name: 'Bob' });
  const stream = fakeStream('bobby-456');
  rooms.subscribe(1, 'bobby-456', stream);
  const before = rooms.get(1).rev;
  rooms.look(1, 'alice-123', 0.5, -0.2);
  assert.equal(rooms.get(1).rev, before, 'no room state change');
  const states = stream.writes.filter((w) => w.startsWith('event: state'));
  const looks = stream.writes.filter((w) => w.startsWith('event: look'));
  assert.equal(states.length, 1, 'no new room state was sent');
  assert.equal(looks.length, 1, 'the look went out as a small event');
  const seen = rooms.snapshot(rooms.get(1)).members.find((m) => m.id === 'alice-123');
  assert.deepEqual(seen.look, { yaw: 0.5, pitch: -0.2 });
  rooms.look(1, 'alice-123', 99, 99);
  assert.deepEqual(rooms.snapshot(rooms.get(1)).members.find((m) => m.id === 'alice-123').look, { yaw: 2.6, pitch: 0.9 });
});
