# Coax crossplay protocol, version 1

The relay lets one person's devices see and control each other. It passes
small JSON messages between devices of the same Navidrome account. **It never
carries audio, titles or artwork**: only song ids, positions and commands. Each
device streams from Navidrome itself.

The reference implementation is `server/relay.js`. The message checks that both
ends share are in `ui/relay/protocol.js`.

## Connecting

Open a WebSocket to `/relay` on the Coax server (`wss://` anywhere but the same
machine). Messages are JSON text frames, each an object with a type in `t`.
Binary frames close the connection. Largest message: 512 KiB. Rate: bursts of 60,
then 30 per second.

Who you are is decided by the relay, one of two ways:

- **Browser:** the Coax session cookie is sent with the upgrade. Requests with
  an `Origin` that is not the relay's own host are refused.
- **Other apps (desktop, Android):** put your Navidrome login in `hello.auth`.
  The relay checks it against the server and never stores it. Failed logins are
  rate limited and are not retried by the relay.

  ```json
  {"server": "https://music.example.com", "username": "me", "token": "...", "salt": "..."}
  {"server": "https://music.example.com", "apiKey": "..."}
  ```

  `token` is `md5(password + salt)`, as in the Subsonic API. If the relay is
  locked to one server (`NAVIDROME_URL`), `server` is ignored.

A user is one account on one server. A device only ever sees, and can only
control, devices of its own account.

## Handshake

Client sends first (within 10 seconds):

```json
{"t": "hello", "v": 1, "device": {"id": "…", "name": "Kitchen", "type": "android", "canPlay": true}, "auth": {…}}
```

- `id`: stable per install, up to 64 characters. Connecting again with the same
  id replaces the old connection (close code 4001).
- `type`: `web`, `desktop`, `phone`, `android` or `other`.
- `canPlay`: false for a device that only controls.

Relay answers:

```json
{"t": "welcome", "v": 1, "deviceId": "…", "username": "me", "now": 1797317785345,
 "devices": [{"id": "…", "name": "…", "type": "web", "canPlay": true, "active": false}],
 "active": null}
```

`now` is the relay's clock in milliseconds. `active` is `null`, or
`{"deviceId", "online", "state", "at"}` for the device that is playing, with its
last reported state and the relay time it was reported.

Keep the connection alive with `{"t":"ping"}` every 25 seconds; the relay
answers `{"t":"pong","now":…}`. If no answer comes within 8 seconds, reconnect.
Reconnect with growing delays (1, 2, 4, … 30 seconds, with some randomness),
and straight away after the device wakes or the network returns. After a
reconnect, send `hello` again.

## State

```json
{"queue": ["id1", "id2"], "index": 0, "positionMs": 12000, "playing": true,
 "volume": 1, "muted": false, "repeat": "off", "shuffle": false}
```

`queue` is in play order, at most 5000 ids. `repeat` is `off`, `all` or `one`.
`volume` is 0 to 1.

Only one device is **active** (the player) at a time.

## Messages from a device

| `t` | Fields | Meaning |
|---|---|---|
| `claim` | `state` | This device is now the player. The previous player gets `yield`. Send when playback starts here. |
| `state` | `state` | The player reports a change. Ignored from any other device. Send within about 150 ms of a change. |
| `position` | `positionMs`, `playing` | The player reports its position. Send every 5 seconds while playing, and immediately after a seek. |
| `command` | `cmd`, `args`, `ref?`, `to?` | Ask the player to do something (below). `to` makes it fail if that device is no longer the player. |
| `ack` | `to`, `ref`, `ok`, `error?` | The player tells the sender of a command what happened. |
| `transfer` | `to`, `state?`, `play?`, `ref?` | Move playback to device `to`, which may be the sender. Without `state` the relay asks the current player where it is. With `state`, that is what starts. |
| `released` | `ref`, `state` | The reply to `release`. |
| `device` | `name` | Rename this device. |
| `ping` | | |

### Commands

`play`, `pause`, `toggle`, `next`, `previous`, `seek {positionMs}`,
`volume {value}`, `mute {muted}`, `shuffle {on}`, `repeat {mode}`,
`jump {index}`, `queue.set {ids, index, positionMs, play}`,
`queue.add {ids}`, `queue.next {ids}`, `queue.remove {index}`,
`queue.move {from, to}`, `queue.clear`.

The relay checks every command and drops unknown ones, with an `error` reply to
the sender.

## Messages to a device

| `t` | Fields | Meaning |
|---|---|---|
| `welcome` | see above | |
| `devices` | `devices` | The device list changed. |
| `active` | `deviceId`, `online` | Who is playing. `deviceId` is null when nobody is. `online` is false while the player is disconnected (it keeps its place for two minutes). |
| `state` | `from`, `state`, `at` | The player's state. Controllers show this. |
| `position` | `from`, `positionMs`, `playing`, `at` | |
| `command` | `from`, `ref?`, `cmd`, `args` | Sent to the player only. Do it, then `ack`. |
| `release` | `ref` | You are about to lose playback. Pause and answer with `released` and your state (taken before pausing, so `playing` is as it was). The relay waits 3 seconds. |
| `yield` | `by` | Another device is the player now. Stop. |
| `take` | `ref`, `state`, `play`, `from` | You are the player now. Load `state.queue`, go to `index` and `positionMs`, and play if `play`. Then report your state. |
| `ack` | `from`, `ref`, `ok`, `error?` | |
| `error` | `code`, `message`, `ref?` | See below. |
| `pong` | `now` | |

To show a position that keeps moving, use `positionMs + (relayNow - at)` while
`playing`. Work out `relayNow` from `welcome.now` or `pong.now`, using the
midpoint of the round trip.

### Error codes

`bad-message`, `unknown-message`, `bad-state`, `bad-command`,
`no-active-device`, `not-active`, `device-offline`, `cannot-play`,
`unauthorized`.

## Close codes

| Code | Meaning | Reconnect? |
|---|---|---|
| 4001 | The same device id connected again | No |
| 4003 | Not signed in, or the login was refused, or the session ended | No: ask the person |
| 4004 | Not a message the relay understands, wrong version, or no hello in time | No |
| 4008 | Too many messages | After 30 seconds |
| 4009 | Too many devices for this account (16), or the relay is full | Later |
| 4011 | Desktop backend could not reach the relay | Yes, with delays |
| 1009 | Message too large | No |

## Rules for a player

- When playback starts on this device, `claim`. When you get `yield`, stop.
- If you lose the connection, keep playing. On reconnect, if the `welcome` says
  another device is active, stop. If nobody is, and you are playing, `claim`.
- Streaming, transcoding settings and scrobbling are your own business. Use
  `reportPlayback` with `ignoreScrobble=true` where Navidrome has it, and
  `scrobble` for the play count, as Coax does.
- Browsers refuse to start sound without a tap. A web device that takes over
  while the page has not been touched will be the player but silent, and
  reports `playing: false`.

## Without the relay

If the relay is down, nothing here is needed to listen. For "resume where you
left off", Coax also saves the queue to Navidrome with `savePlayQueueByIndex`
(or `savePlayQueue` on older servers) and reads it back with
`getPlayQueueByIndex` / `getPlayQueue`.
