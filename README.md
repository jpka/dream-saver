# Dream Saver

A shared 3D room for everyone on the same wifi. There are no native apps: one small Node server
plus three web pages.

- **Host phone** runs the server (in Termux) and opens `/host` in its browser. That page simulates
  and renders the room with Three.js.
- **TVs** open `/tv` in their web browser. They only receive the picture: live WebRTC video, or
  JPEG frames if the TV's browser can't do WebRTC.
- **Players** scan the QR code shown on the TV, then use their phone as a controller (joystick,
  jump and emotes) in the browser.

```
 guest phones ──input──▶  server (Termux)  ──input──▶  host page (renders the room)
                                │                            │
                                └──── signaling ─────────────┤
 TVs  ◀═══════════ WebRTC video (or JPEG frames via server) ═╝
```

## Run it on an Android phone (Termux)

1. Install [Termux](https://f-droid.org/packages/com.termux/) from F-Droid. The Play Store build
   is outdated.
2. In Termux:
   ```sh
   pkg update && pkg install nodejs git
   git clone <this repo> dream-saver    # or copy the folder over
   cd dream-saver
   npm install
   termux-wake-lock                     # stops Android from killing the server in the background
   npm start
   ```
3. The server prints three addresses. On the **same phone**, open Chrome at
   `http://localhost:8080/host`. Using `localhost` here lets the page keep the screen awake.
4. On each **TV**, open the printed TV address (for example `http://192.168.1.23:8080/tv`) in the
   TV's browser. Press any key or click once to go fullscreen.
5. **Players** scan the QR code in the corner of the TV picture.

The server also runs on a laptop with Node 18 or later (`npm install && npm start`), which is
handy for development.

If the server can't detect the wifi address, start it with `HOST_IP=192.168.x.y npm start`. Use
`PORT=9000 npm start` to change the port.

## Getting it onto a TV

| TV                                 | How                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------ |
| Smart TV (Samsung, LG, Android TV) | Open the TV address in its built-in browser                                    |
| Fire TV / Google TV                | Install a browser app (Silk, TV Bro), then open the TV address                 |
| Chromecast                         | Tap **Cast this phone's screen** on the host page (below), or open the TV address in Chrome on a laptop and cast the tab |
| Any TV with an HDMI laptop         | Open the TV address and go fullscreen                                          |
| Just one TV                        | Tap **Cast this phone's screen** on the host page (below)                      |

Any number of TVs can watch at once. Each TV first tries WebRTC video, which starts at full
resolution. When the wifi gets busy (a phone mirroring its screen on the same network, say), the
host's **When the wifi is busy** setting picks what gives: **Keep it sharp** (the default) drops
frames, **Keep it smooth** shrinks the picture. If no picture arrives
within about 9 seconds, it switches to the JPEG picture stream automatically. To force the JPEG
stream, use `/tv?mode=mjpeg`. The host page lists every TV and which mode it is using.

**Cast this phone's screen** (on the host page, or the cast icon on the picture) mirrors the host
phone itself to one TV, with no laptop. The page shows the room alone, fullscreen and sideways,
and says where the phone keeps its mirroring switch: Screen cast or Smart View in Android's Quick
Settings, or Screen Mirroring in an iPhone's Control Center. A web page can't start the mirroring
itself, so that one tap is yours. The buttons stay out of the picture; tap it to get the exit
button back. The host screen has to stay on while it's mirrored.

A one-tap Cast button that sends the room's own video stream (so several TVs and no mirroring)
needs a registered Google Cast receiver app, which is a later step.

## Your look from a photo

When joining, a player can choose a photo of themselves (optional). The phone reads it and the
player walks around the night courtyard as a PlayStation-style figure dressed like them: the cut
and colour of their clothes, their hair, skin and build. It uses the `vagrant-story-character`
pattern from patterns-garden ([jpka/patterns-garden#13](https://github.com/jpka/patterns-garden/pull/13)):

- `public/vagrant/analyze.js` measures the person in the browser with the same two MediaPipe
  models as the pattern's `analyze.py` (pose landmarks and body-part segmentation).
- The pattern's photo reader turns the measurements into a character, and its modeller and
  painter build the rigid low-poly pieces and the 16-colour texture page. The join page shows the
  figure turning before you join.
- Only the character description (a few KB of JSON) goes to the room. **The photo never leaves the
  phone.** The look is remembered on that phone for next time; "Remove" clears it.

Works best with one person, head to toe, facing the camera. Anything the photo doesn't show
(feet out of frame, say) is guessed, and the join page says what was guessed. The cozy room keeps
its round avatars.

The first photo needs the server to have internet once: it downloads the two models (about 25 MB)
into `.cache/models`. The phone then loads the MediaPipe runtime (about 15 MB) from the server.

`public/vagrant/character.js` is built from the pattern's sources with
`npm run build:vagrant -- <path to patterns-garden> <git ref>`; it's committed, so running the
room needs no build step. On Termux, `npm install --omit=dev` skips the build tools.

## Scenes

Pick the scene in the host page's settings. The choice is remembered on the host, and
`/host?scene=cozy` or `/host?scene=courtyard` picks one from the address. Switching keeps every
player where they were.

- **Night courtyard** (default): a present-day stone courtyard at night, drawn the way late
  PlayStation games drew their rooms, after the Vagrant Story pattern in patterns-garden. It renders
  at 240 lines and enlarges by whole pixels, with vertices snapped to the pixel grid, affine
  (warping) textures, 64×64 tiles in 16 colours, light baked into the vertex colours, depth fog, and
  15-bit colour with an ordered dither. People are rigid low-poly pieces with painted faces. Names
  and emotes are drawn on top at full resolution, so they stay readable on a TV.
- **Cozy room**: the original smooth, shadowed living room.

To add a scene, extend `World` and override the `build*`, avatar and `render` methods (see
`public/courtyard.js`), then add it to `SCENES` in `public/host.js`.

## Notes and limits

- **Keep the host page in front.** The room is rendered there, and browsers pause hidden tabs. The
  page asks for a screen wake lock, but don't switch apps on the host phone during a session.
- If a player's phone drops off wifi briefly, they keep their avatar for about 6 seconds while
  it reconnects.
- To see the room fullscreen on the host, tap the button in the corner of the view, double-click
  it, or press F. This changes only how the picture is shown, so the TVs aren't affected. On
  Android the phone also switches to landscape.
- On the host page you can lower the resolution or, in the cozy room, turn off shadows if the phone
  gets hot. The courtyard has no real-time shadows and is the lighter of the two. A
  mid-range phone handles 720p at 30 fps.
- A tuxedo cat lives in every scene. It wanders, naps, swats the ball, and comes
  over to sit with players. Send it a ❤️ or 👋 emote and it walks over. Run at it or jump next to
  it and it bolts.
- The controller also works from a laptop keyboard: WASD or the arrow keys to move, Space to jump,
  1–6 for emotes.

## Files

- `server.js`: static files, the `/info` and `/qr.svg` endpoints, and the WebSocket hub that
  relays input and WebRTC signaling
- `public/world.js`: the simulation (avatars, physics, ball, camera) and the cozy room
- `public/courtyard.js`: the night courtyard: painted tiles, baked light and the console-style renderer
- `public/cat.js`: the tuxedo cat NPC that lives in every scene: its low-poly model and painted
  texture, built in code, and its AI
- `public/host.js`: render loop, HUD overlay, WebRTC/JPEG streaming to TVs
- `public/tv.js`: receiver. It's written in older JavaScript on purpose, for old smart-TV
  browsers.
- `public/join.js`: phone controller, and the optional look from a photo
- `public/vagrant/analyze.js`: measures a person in a photo with MediaPipe, in the browser
- `public/vagrant/character.js`: the vagrant-story-character pattern (photo reader, modeller,
  painter, renderer), bundled by `scripts/build-vagrant.mjs`. Generated; don't edit.
