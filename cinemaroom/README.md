# Cinemaroom

Watch uploaded films together in a 3D cinema. Three **party rooms** let people join each other over the internet. Everyone in a room sees the same moment, and the film keeps playing until it ends.

## Run it on your computer

You need **Node.js 20 or newer**. There is nothing else to install.

1. Unzip the project and open a terminal inside the `cinemaroom` folder.
2. Start the site:

   ```bash
   npm start
   ```

   If no admin key is set, the terminal prints a temporary one. Copy it, because you need it to upload films. Press `Ctrl+C` to stop.

3. Open `http://localhost:4173`.

To keep the same admin key after restarts:

```bash
# Mac / Linux
ADMIN_KEY="a-long-secret-key" npm start

# Windows PowerShell
$env:ADMIN_KEY="a-long-secret-key"; npm start
```

The key must be at least 12 characters.

## Put it online (so friends can join over the internet)

Any Node.js host works, as long as it provides:

- **A persistent disk.** Uploaded films are stored on disk, and a film can be up to 2 GB. Without a persistent disk, the films disappear when the host restarts.
- **HTTPS.** Most hosts provide it automatically. Motion (gyroscope) controls on phones require HTTPS.

Settings to use on the host:

| Setting | Value |
| --- | --- |
| Start command | `npm start` |
| `ADMIN_KEY` | your secret key (at least 12 characters) |
| `DATA_DIR` | the path where the persistent disk is mounted, for example `/var/data` |
| `ROOM_CAPACITY` | people per room (optional, default 8) |

The host sets `PORT` automatically, and the server listens on all network interfaces when it does. Share the site's address with your friends.

Rooms live in the server's memory. If the server restarts, the rooms empty, but the films stay.

## Using it

- **Upload films (admin):** go to `/#/admin`, enter the admin key, fill in the title, choose an MP4 or WebM file, and save. MP4 with H.264 video and AAC sound plays best. Edit a film to add subtitles (`.srt` or `.vtt`, one file per language).
- **Start a room:** open a film and press **Watch in a party room**. The first person into an empty room becomes its **room master**.
- **Room master:** picks the film, plays and pauses, skips 10 seconds back or forward, and seeks with the bar. Everyone else follows the master's moment. If the master leaves, the next person in the room becomes master.
- **Participants:** the **people** button at the top opens a panel on the right that lists everyone, marks the master, and shows seats. Press it again to hide the panel.
- **Rename:** the room master can rename the room from the panel.
- **Chat:** the **Chat** tab in the panel sends short text messages to everyone in the room.
- **Looking around:** other people see your head turn when you look around in your seat.
- **Subtitles:** each viewer chooses their own language from the **Subtitles** menu. Nobody else sees it.
- **Seats:** each person picks one of the 15 premier seats. Taken seats are greyed out. Other people appear as cartoon characters.
- **Full rooms:** a room holds 8 people by default. When it is full, the lobby shows "Room full: capacity exceeded".
- **Lights:** the room goes dark while a film plays. A white screen lights the seats near it, but not the whole room. The Lights control switches between auto, on and off.
- **Sound:** *headphones* gives 3D sound that follows your seat. *speakers* gives simpler stereo panning. The **Equalizer** has five bands and presets.

## Project structure

```text
server.js            HTTP server: static files, film API, admin API, room API and live event streams
lib/catalog.js       Film validation and the JSON film library (films are uploaded files only)
lib/rooms.js         Party rooms: capacity, the shared film clock, seats, grace period
data/                Created on first run (or DATA_DIR): films and uploads
public/js/app.js     Router, film list, film details
public/js/room.js    Lobby and the live room: sync, seats, people, lights, sound, equalizer
public/js/cinema.js  Three.js auditorium: seats, curved screen, lights, cartoon avatars
public/js/player.js  Film playback, virtual 5.1 sound from the stereo track, equalizer
public/js/admin.js   Admin sign-in and film upload
public/vendor/three  Three.js r170 (MIT licence)
tests/               Node test suite: API, validation, uploads, rooms and the live event stream
```

## Tests

```bash
npm test
```

## Limits to know

- **Sound:** the surround is simulated from the stereo track. Real Dolby needs Dolby hardware, which a web page can't use. Headphones give the most convincing result.
- **Avatars** are simple cartoon figures, not a full character system.
- **Rooms** are in memory and hold 3 rooms of up to 8 people. People who disconnect have 15 seconds to come back before they leave the room.
- **Subtitles** are shown in HTML over the picture, so they are not drawn on the 3D screen.
- **Playback sync** uses a revision number on every room update, so an old answer that arrives late is ignored.
- **Security:** rooms have no passwords, so anyone with the address can join a free room. The admin key protects only the film library.
- **Files:** only upload films you have the right to show.
