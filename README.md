# Coax

A music player for [Navidrome](https://www.navidrome.org/). It runs as a web app in one Docker container, and can be installed on a phone from the browser. Each person signs in with their own Navidrome account and sees only their own things.

Coax is still being built. Today the web app can:

- browse albums, artists, tracks, genres and favourites, and rate or favourite things
- play with a queue you can reorder, shuffle, repeat, and carry on with similar songs when the queue ends
- convert with Navidrome to Opus or MP3, with separate settings at home and away
- change theme, colours and layout

Playlists, search, desktop apps, offline downloads, lyrics and controlling one device from another are not there yet.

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
node dev/serve.mjs                        # then open http://localhost:8787
npm test
```

The test login is in `dev/compose.yml`.

`server/` is the backend, `core/` is the Navidrome client, `ui/` is plain HTML, CSS and JavaScript modules with no build step.
