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
| Chromecast                         | Open the TV address in Chrome on a laptop and cast the tab                     |
| Any TV with an HDMI laptop         | Open the TV address and go fullscreen                                          |
| Just one TV                        | Android "Cast screen" or AirPlay mirroring of the host phone itself also works |

Any number of TVs can watch at once. Each TV first tries WebRTC video. If no picture arrives
within about 9 seconds, it switches to the JPEG picture stream automatically. To force the JPEG
stream, use `/tv?mode=mjpeg`. The host page lists every TV and which mode it is using.

Direct Cast support (a "Cast" button with no laptop) needs a registered Google Cast receiver app,
which is a later step.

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
- `public/join.js`: phone controller
