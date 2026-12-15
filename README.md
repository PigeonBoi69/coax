# Coax

A music player for [Navidrome](https://www.navidrome.org/). It runs as a web app in one Docker container, and can be installed on a phone from the browser. Each person signs in with their own Navidrome account and sees only their own things.

Coax can:

- browse albums, artists, tracks, genres and favourites, and rate or favourite things
- play with a queue you can reorder, shuffle, repeat, save as a playlist, and carry on with similar songs when the queue ends
- create and edit playlists, pin them to the sidebar in folders, and import or export them as M3U
- search artists, albums, tracks and playlists
- convert with Navidrome to Opus or MP3, with separate settings at home and away
- play gaplessly, crossfade, even out loudness with ReplayGain, and shape the sound with a ten-band equaliser
- show synced lyrics, start a radio from any song, play internet radio stations from Navidrome, and stop with a sleep timer
- hand playback from one device to another, like Spotify Connect (see Crossplay)
- let friends on your network add songs from their phones (see Party mode)
- change theme, colours, layout and keyboard shortcuts, and search everything with a command palette
- on the desktop: download music, play offline, a mini player, a tray or menu bar icon and track notifications

## What you need

- Docker with Compose
- A Navidrome server. Coax is developed against 0.65.0.
- For use from any other device: a hostname with an HTTPS certificate, and a reverse proxy such as nginx

## Run it

```bash
git clone <your repository URL> coax
cd coax
cp .env.example .env
```

Open `.env` and set `NAVIDROME_URL` to your server. The address has to work **from inside the container**, where `localhost` means the container itself:

| Where Navidrome runs | What to use |
| --- | --- |
| Another machine on your network | `http://192.168.1.10:4533` |
| The same machine as Coax | `http://host.docker.internal:4533` |
| Somewhere public | `https://music.example.com` |

Then start it:

```bash
docker compose up -d --build
```

Open <http://localhost:8787> on the same machine and sign in with your Navidrome username and password, or an API key.

The image builds for amd64 and arm64. To build both at once:

```bash
docker buildx build --platform linux/amd64,linux/arm64 -t coax .
```

## Settings

Set these in `.env`. All are optional.

| Variable | Default | What it does |
| --- | --- | --- |
| `NAVIDROME_URL` | empty | Locks Coax to one server and hides the address field at sign-in. |
| `ALLOWED_SERVERS` | empty | Without `NAVIDROME_URL`: the servers people may sign in to, separated by commas. |
| `SECRET_KEY` | generated | Encrypts saved sign-ins. At least 32 characters: `openssl rand -base64 32`. |
| `TRUST_PROXY` | off | Set to `1` behind one reverse proxy, so Coax knows the visitor used HTTPS and where they are. |
| `SESSION_DAYS` | `90` | How long a sign-in lasts without being used. |
| `PUBLIC_URL` | empty | The address people use to reach Coax, such as `https://music.example.com`. Party mode builds its guest link from it, so it is needed if you open Coax as `localhost` but want phones to join. |
| `COAX_PORT` | `8787` | Port on the Docker host. |
| `COAX_BIND` | `127.0.0.1` | Address on the Docker host to listen on. |

### Which servers people can sign in to

Coax makes requests on behalf of whoever is signing in, so it limits where they can point it:

- With `NAVIDROME_URL`, only that server.
- With `ALLOWED_SERVERS`, only those listed.
- With neither, any server with a public address. Addresses on your own network are refused, so that the sign-in form cannot be used to look around it.

## HTTPS and nginx

Coax refuses plain HTTP unless you are on `localhost`, because passwords and sign-in cookies would cross the network unprotected.

Put this in your nginx configuration, with your own hostname and certificate. It assumes nginx runs on the same machine as Coax.

```nginx
# Passes WebSocket upgrades through, and closes other connections normally.
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 80;
    server_name music.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    server_name music.example.com;

    ssl_certificate     /etc/letsencrypt/live/music.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/music.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;

        proxy_set_header Host              $host;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade           $http_upgrade;
        proxy_set_header Connection        $connection_upgrade;

        # Send audio on as it arrives, and allow long, quiet connections.
        proxy_buffering off;
        proxy_read_timeout 1h;
    }
}
```

Then add `TRUST_PROXY=1` to `.env` and run `docker compose up -d`.

If nginx runs on a **different** machine, also set `COAX_BIND` to the Docker host's address on your network, and use that address in `proxy_pass`. Keep that port closed to the internet: with `TRUST_PROXY` on, Coax believes whatever the proxy tells it.

Serve Coax at the root of its own hostname. A subpath such as `example.com/coax/` has not been tested.

## On a phone

Open your HTTPS address, then:

- **iPhone or iPad:** in Safari, tap Share, then Add to Home Screen.
- **Android:** in Chrome, open the menu, then Install app.

## Desktop app

The desktop app runs the same server and interface inside its own window, on your computer. Nothing is shared with anyone: it signs in to your Navidrome directly, and it may reach servers on your home network, which the Docker image refuses unless the operator allows them.

```bash
npm install
npm run desktop
```

- Saved logins are encrypted with a key that the system keeps (macOS Keychain, Windows DPAPI) through Electron's safeStorage. The key file in the app's data folder can't be opened on another computer or by another account.
- The window listens on `127.0.0.1` only, on port 47321 or the next free one, and keeps the address between launches so your settings stay put.
- The Playback menu and the operating system's media keys control the player. Media keys and Now Playing go through the browser's Media Session, with Chromium's hardware media key handling switched on.
- Your data lives in `~/Library/Application Support/Coax` on a Mac and `%APPDATA%\Coax` on Windows.

Electron can't run from a network share, because the volume is mounted so that programs on it can't start. If your checkout lives on one, install Electron on a local disk and point at it: install `electron` in any local folder, then run `<that folder>/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron /path/to/coax`.

**Mini player.** Playback menu, Mini Player (Cmd or Ctrl+Shift+M), or the tray menu. A small window that stays above other windows, with the track, a progress line and the main controls.

**Tray or menu bar icon.** Shows what is playing and has Play, Next, Previous, Mini Player and Quit. On Windows a click on the icon brings the window back.

**Track notifications.** Off by default. Settings, Playback, Track notifications. They only appear when Coax is in the background, and they are silent.

## Installers

Both installers are built with [electron-builder](https://www.electron.build/), which is a development dependency: `npm install --save-dev electron-builder`. The settings are in the `build` part of `package.json`, and the output goes to `dist/`.

| Target | Command | Where to build it |
| --- | --- | --- |
| macOS, Apple silicon | `npm run dist:mac` | On a Mac. A disk image cannot be made anywhere else. |
| Windows 10 and 11, x64 | `npm run dist:win` | On Windows. From a Mac or Linux it works only with Wine, and without it add `-c.win.signAndEditExecutable=false`; the app then shows Electron's icon in Explorer. |

Build from a local folder, not a network share: programs on a share often can't run, and the packaging tools are programs.

### Opening an app that isn't signed

Signing needs a paid Apple Developer ID or a Windows code signing certificate. For your own use you don't need either.

**macOS.** The build ad-hoc signs the app (`build/ad-hoc-sign.cjs`), which is enough to run on the Mac that built it. A copy that came through a download carries a quarantine flag, and Gatekeeper will say the app is damaged or from an unidentified developer. Either right-click the app in Applications, choose Open, then Open again, or remove the flag once:

```bash
xattr -dr com.apple.quarantine /Applications/Coax.app
```

Signing with your own Developer ID later needs no code change: set `mac.identity` in `package.json` to its name, and turn `hardenedRuntime` on.

**Windows.** The installer is unsigned, so SmartScreen says "Windows protected your PC". Choose More info, then Run anyway. A signed installer needs a certificate; electron-builder reads it from `CSC_LINK` and `CSC_KEY_PASSWORD`.

The apps do not update themselves. To update, build and install the new version over the old one. Your settings and logins stay.

## Downloads and offline

**In a browser** the Download item on a song, album, artist or playlist saves a file to your own device through the browser: a song as the original file, the rest as a zip made by Navidrome. Nothing is kept on the server, and there is no offline mode.

**In the desktop app** the same item adds music to a queue and keeps it in a folder you choose (Settings, Downloads; `~/Music/Coax` to begin with).

- Pick the format (the original file, or Opus or MP3 at a bitrate), a storage limit, and whether pinned playlists are kept downloaded and up to date. They refresh about every half hour while Coax is open.
- The Downloads page shows the queue with progress. Pause and Resume apply to the whole queue. A download that stops is tried again twice by itself, and Retry is there if it still fails. Resuming carries on from the bytes already saved for original files; a converted download starts that track again, because the server cannot continue a conversion from the middle.
- Music is saved as `Account @ server/Artist/Album/01 Title.ext`, so other players can use the files. The tags come from Navidrome. Changing the folder later does not move what is already downloaded.
- Removing an album, artist or playlist deletes only the files nothing else still wants.
- **Offline mode** is a switch on the Downloads page. The app also switches itself on if your server cannot be reached when it opens, and offers to go back when the server returns. Offline, Home, Albums, Artists, Tracks, Genres, search and playlists show what is downloaded, and playback uses the saved files. Things that need the server (favourites, ratings, editing playlists, lyrics, similar songs) are unavailable.
- Plays made offline are kept with the time you actually played them and sent to Navidrome when it can be reached again, so your history stays right.
- If your Navidrome has downloads turned off (`ND_ENABLEDOWNLOADS=false`), Coax says so instead of trying. Someone who runs the server has to turn them on.

## Crossplay

Like Spotify Connect. Every signed-in Coax (browser tab, phone, desktop app) is a device. The button next to the volume, "Play on another device", lists your devices. Pick one to move playback there at the same position, or just use the controls while another device plays: they act on that device. The device in use shows as "On Kitchen" beside the volume.

- **The relay is part of the container.** It listens at `/relay` on the same port as the web app, so there is nothing more to run or open. Your nginx config above already passes WebSocket upgrades. Without them the device list says it cannot connect and everything else keeps working.
- **Only your own devices.** A device is one account on one server, and it only sees and controls the others signed in as that account. Only ids and positions pass through the relay. Each device streams from Navidrome itself.
- **Crossplay needs HTTPS** away from the machine Coax runs on, like logging in does.
- **Desktop app:** in Settings, Devices, enter the address of your Coax web app (for example `https://music.example.com`). Use the same Navidrome address you use in the browser, or lock the container to one server with `NAVIDROME_URL`, otherwise the desktop and browser count as different accounts. The app's own backend signs in to the relay with the login it already holds.
- **Sleep and bad networks:** devices reconnect by themselves. The playing device keeps its place for two minutes if it drops out, and keeps playing to itself meanwhile. If another device took over in that time, it stops when it comes back.
- **A browser may refuse to start sound** on a device nobody has tapped since the page opened. It becomes the player but stays paused until you tap Play.
- **Resume where you left off.** Separately from the relay, Coax saves the queue and position to Navidrome as you listen. A device that has nothing newer of its own shows it, paused, when it opens. This works when the relay is down.
- Transferring a shuffled queue keeps the order it was in, but the other device shows shuffle as off.

Other apps can join the relay: see [PROTOCOL.md](PROTOCOL.md).

## Playback

All of these are in Settings, Playback and Equaliser.

- **Gapless** is on by default. Coax readies the next track while this one plays and starts it about 60 milliseconds before the end. That is as close as a web page can get, so a join can differ from a desktop player by a few milliseconds. Converted streams, whose exact length the browser cannot know, start the next track the moment the last one ends. An MP3 can keep a tiny gap that is part of the file.
- **Crossfade** is off by default, up to 12 seconds. It never lasts longer than half of either track.
- **ReplayGain** uses the volume tags Navidrome reports. Tracks without tags play as they are, and the volume never goes high enough to clip a tagged peak.
- **Equaliser:** ten bands, plus presets. Raising a band lowers the overall volume a little, so it cannot distort.

Crossfade, ReplayGain and the equaliser use Web Audio, which Coax only switches on once you turn one of them on. Some phones pause Web Audio when the screen locks, so on a phone, leave them off if you want music to carry on with the screen off. (Not tested on a phone yet.)

## Lyrics, radio and the sleep timer

- **Lyrics.** In the full-screen player the lyrics button swaps the cover for the words. If the server has them in time with the music, the current line is highlighted and follows the song, and clicking a line jumps there. It needs a server that reports the `songLyrics` extension, and tells you plainly when it doesn't have them.
- **Start radio** is in the menu of any song, album or artist, and in the command palette. It plays that song, then songs like it from Navidrome.
- **Radio** in the sidebar lists the internet radio stations set up in Navidrome. Coax fetches the stream for you, and only for a station on your own server's list, never for an address from the page. It refuses stations on private addresses unless the server allows that.
- **Sleep timer** is the moon in the full-screen player: 15 to 90 minutes, or the end of this track. The volume fades over ten seconds before it pauses.
- **Listening** in the sidebar shows your plays by day and hour, and your top artists, albums and songs. It is built from what this device has played and kept in this browser (or the desktop app), up to the last 5,000 plays. It is not your Navidrome history, and it is cleared when you log out of all devices.
- **Visualiser.** Off by default. Settings, Playback. Bars behind the full-screen player. It makes Coax use Web Audio, like the equaliser does.

## Command palette and shortcuts

Ctrl+K (Cmd+K on a Mac) opens a box where you type what you want: a page, a playback action, a sleep timer, or any search. Settings, Shortcuts lets you change every key: click one, then press the new combination. If it was already used, the other action loses it. Reset puts back the default.

## Party mode

Party, in the sidebar, gives you a QR code and link. Anyone who opens it gets a page where they can search your library and add songs to your queue. They need no account, and they can't see your playlists, settings, devices, history or anything else. The link is the only thing they hold. It stops working when you end the party, when it runs out (1 to 12 hours), or if you start another party.

- Guests can search, see small cover art and add songs. Every song is looked up on your server first, and nothing a guest types is queued as it is. Adding is limited per person, and the waiting list is capped.
- **Only people on my network** is on by default. A guest whose address is public is turned away. Behind a reverse proxy this relies on `TRUST_PROXY` being right, or every visitor looks like the proxy.
- **Docker.** The guest link uses `PUBLIC_URL` if set, otherwise the address you opened Coax at, and so it needs HTTPS like the rest of Coax. Open Coax by the address you want guests to use, or Party tells you it can't build a link.
- **Desktop.** While a party runs the desktop app opens a second port on your network that serves only the guest page, over plain HTTP. Windows and macOS may ask if Coax may accept connections. It closes when you end the party or quit. Parties live in memory, so they end if Coax restarts.
- Your own app collects the requests every couple of seconds and adds them to the end of the queue; if nothing is playing, the first one starts.

## Playlists

- Right-click a track, album or artist (press and hold on a phone) to add it to a playlist.
- In your own playlists, drag tracks to reorder them, or use Alt with the up and down arrows. Delete removes the selected track.
- Smart playlists and other people's public playlists can be played but not changed.
- **Pins:** right-click a playlist and choose Pin to sidebar. Drag pins to reorder them or drop them into a folder. Pins are saved on the Coax server for your account, so they follow you between devices. Phones show them at the top of the Playlists screen.
- The sidebar can be widened by dragging its right edge; double-click the edge to reset it.
- **M3U import** looks for each track in your library by its path, then by artist and title, then by file name. It lists whatever it could not find.

Settings, Your settings, Export saves your preferences and pins to a file. It contains no passwords.

## Not tested

Plainly, so you know where to look first:

- **macOS 27.** The development Mac runs it, and the desktop app starts there; the mini player was driven and looked at. The tray icon is created without errors but was not looked at. Media keys and the Now Playing widget go through Chromium's Media Session and were not checked end to end on a keyboard.
- **Windows.** Nothing has been run on Windows: not the desktop app, the installer, the tray, the mini player, or media keys. Everything for it was written to documented behaviour of Electron and electron-builder.
- **The installers.** Both were built on an Apple-silicon Mac (`Coax-0.1.0-arm64.dmg`, `Coax-Setup-0.1.0-x64.exe`, unsigned, the Windows one without Wine so without its Explorer icon). The Mac app passes `codesign --verify`, and the unpacked app was launched: the sign-in screen renders and the mini player works. The disk image itself was not opened and dragged to Applications, and the Windows installer was never run. On first launch the Mac app asks Keychain for access to its stored-login key.
- **Phones.** The PWA and the layout were checked in a desktop browser at phone widths. Nothing was run on an iPhone or Android. Whether Web Audio features keep playing with the screen off is unknown.
- **Navidrome 0.61.2.** The server in the development setup is 0.65.0. Coax was tried against a real 0.61.2 server for sign-in, browsing and playback, but not for downloads, crossplay or party mode.
- **Crossplay over a real network** between a desktop app and a remote relay. The bridge is covered by tests against the real relay, not by two machines.
- **Party mode on the desktop** from a real phone. The QR code was verified with the system's QR detector, and the guest routes with tests.
- **Lyrics** with a server that has synced lyrics, beyond what the tests cover.

## Updating

```bash
git pull
docker compose up -d --build
```

Your sign-ins and settings live in the `coax_data` volume and are kept.

## Backup and restore

The volume holds the database and, unless you set `SECRET_KEY`, the key that decrypts it. Keep backups private. If you do set `SECRET_KEY`, keep a copy of `.env` too: without the key, everyone has to sign in again.

Back up:

```bash
docker compose stop
docker compose run --rm -T coax tar czf - -C /data . > coax-backup.tar.gz
docker compose up -d
```

Restore:

```bash
docker compose stop
docker compose run --rm -T coax sh -c 'rm -f /data/coax.db*; tar xzf - -C /data' < coax-backup.tar.gz
docker compose up -d
```

Your music and playlists are in Navidrome, so back that up separately.

## What Coax stores

- Passwords are not stored. Coax keeps the salted token Navidrome's API accepts, or your API key, encrypted with AES-256-GCM. When your last sign-in ends, it deletes it.
- The browser gets only a session cookie that scripts cannot read. Every request to Navidrome, audio and artwork included, goes through Coax.
- Repeated failed sign-ins are slowed down, and a credential Navidrome has refused is not tried again.

## When something is wrong

**"Could not connect to the server."** Check the address from inside the container: `localhost` there is not your computer.

**"That address is on a private network."** Set `NAVIDROME_URL`, or list the server in `ALLOWED_SERVERS`.

**"Coax needs HTTPS…"** You opened it from another device over plain HTTP. Set up the proxy above, and check that `TRUST_PROXY=1` is set.

**Everyone is treated as being at home.** `TRUST_PROXY` is not set, so Coax only sees the proxy's address.

Logs: `docker compose logs -f coax`

## Development

Needs Node 24 and Docker.

```bash
npm ci
node dev/make-test-library.mjs            # invented artists and short synthetic tracks
docker compose -f dev/compose.yml up -d   # a throwaway Navidrome on this machine
node dev/make-test-playlists.mjs          # sample playlists, including read-only ones
node dev/serve.mjs                        # then open http://localhost:8787
npm test
```

The test login is in `dev/compose.yml`.

`server/` is the backend, `core/` is the Navidrome client, `ui/` is plain HTML, CSS and JavaScript modules with no build step.

## Licence

MIT. See [LICENSE](LICENSE). The fonts in `ui/fonts` keep their own licences, which sit beside them.
