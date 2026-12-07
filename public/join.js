// Guest controller: a joystick, a jump button and emotes. Players watch the TV; the only thing
// drawn here is the preview of a look read from a photo, before joining.

const EMOTES = ['👋', '❤️', '😂', '🎉', '😮', '💤'];
const STICK_RADIUS = 60;
const SEND_INTERVAL_MS = 50;
const $ = (id) => document.getElementById(id);

// A per-tab key lets the server keep this avatar if the connection drops for a moment.
const key = sessionStorage.getItem('ds-key') || Math.random().toString(36).slice(2) + Date.now().toString(36);
sessionStorage.setItem('ds-key', key);

let ws = null;
let name = localStorage.getItem('ds-name') || '';
const input = { x: 0, y: 0 };
let sentInput = { x: 0, y: 0 };
let lastSent = 0;

$('name').value = name;

$('setup').addEventListener('submit', (e) => {
  e.preventDefault();
  name = $('name').value.trim().slice(0, 16);
  if (!name) return;
  localStorage.setItem('ds-name', name);
  $('setup').hidden = true;
  $('pad').hidden = false;
  stopPreview();
  goFullscreen();
  connect();
});

// ---------------------------------------------------------------------------
// Look from a photo (optional). The photo is measured here with MediaPipe and turned into a
// character description by the vagrant-story-character pattern; only that description (a few KB
// of JSON) goes to the room. The code loads only when someone picks a photo.

let look = null;
try { look = JSON.parse(localStorage.getItem('ds-look')); } catch {}
let lookBusy = false;
let previewTimer = null;
const loadCharacter = () => import('/vagrant/character.js');

function setLookStatus(text) {
  $('look-status').textContent = text;
}

function saveLook(next) {
  look = next;
  if (look) localStorage.setItem('ds-look', JSON.stringify(look));
  else localStorage.removeItem('ds-look');
  $('look-clear').hidden = !look;
  $('look-pick').textContent = look ? 'Another photo…' : 'Choose a photo…';
  send({ type: 'look', look });
}

async function showLook() {
  stopPreview();
  if (!look) {
    $('look-preview').hidden = true;
    return;
  }
  const V = await loadCharacter();
  const c = V.CharacterSchema.parse(look);
  const mesh = V.buildMesh(c);
  const model = V.toRenderModel(mesh, V.paint(c, mesh));
  const canvas = $('look-preview');
  const g = canvas.getContext('2d');
  canvas.hidden = false;
  const t0 = performance.now();
  const draw = () => {
    const t = (performance.now() - t0) / 1000;
    const { pose } = V.animate(t, 'idle');
    const frame = V.render(model, { yaw: Math.sin(t * 0.6) * 0.9, pose });
    g.putImageData(new ImageData(frame.data, frame.width, frame.height), 0, 0);
  };
  draw();
  previewTimer = setInterval(draw, 1000 / 12);
  const assumed = c.source?.assumed?.length ? ` Not in the photo, so guessed: ${c.source.assumed.join(', ')}.` : '';
  setLookStatus(`Read as: ${V.describeCharacter(c)}.${assumed} You'll look like this in the night courtyard.`);
}

function stopPreview() {
  clearInterval(previewTimer);
  previewTimer = null;
}

$('photo').addEventListener('change', async () => {
  const file = $('photo').files[0];
  $('photo').value = '';
  if (!file || lookBusy) return;
  lookBusy = true;
  $('setup').classList.add('look-busy');
  let reading = false;
  try {
    setLookStatus('Loading the photo reader (the first time takes a moment)…');
    const [A, V] = await Promise.all([import('/vagrant/analyze.js'), loadCharacter()]);
    const [canvas] = await Promise.all([A.loadPhoto(file), A.loadModels()]);
    reading = true;
    setLookStatus('Reading the photo…');
    await new Promise((r) => setTimeout(r, 30)); // let the status paint before the busy work
    const analysis = await A.analyse(canvas);
    const who = $('name').value.trim().slice(0, 16) || 'Me';
    const { character } = V.characterFromPhoto(analysis, { name: who, seed: (Math.random() * 2 ** 31) | 0 });
    saveLook(V.CharacterSchema.parse(character));
    await showLook();
  } catch (e) {
    console.error(e);
    setLookStatus(reading
      ? `${e?.message || 'Could not read that photo.'} Try a photo where your whole body is in view.`
      : `The photo reader didn't load (${e?.message || e}). If the server was just updated, restart it and reload this page.`);
  } finally {
    lookBusy = false;
    $('setup').classList.remove('look-busy');
  }
});

$('look-clear').addEventListener('click', () => {
  saveLook(null);
  showLook();
  setLookStatus('No look chosen: you\'ll get a figure picked from your name.');
});

if (look) {
  $('look-clear').hidden = false;
  $('look-pick').textContent = 'Another photo…';
  showLook().catch((e) => { console.error(e); saveLook(null); });
}

// ---------------------------------------------------------------------------
// Connection

function send(msg) {
  if (ws?.readyState === 1) ws.send(JSON.stringify(msg));
}

function setStatus(text) {
  $('status').textContent = text;
}

function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const q = new URLSearchParams({ role: 'player', name, key });
  ws = new WebSocket(`${proto}://${location.host}/ws?${q}`);
  setStatus('connecting…');
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === 'welcome') {
      $('me-name').textContent = msg.name;
      $('me-dot').style.background = msg.color;
      document.body.style.setProperty('--player', msg.color);
      setStatus(msg.hostOnline ? 'look at the TV' : 'waiting for host');
      sentInput = { x: NaN, y: NaN };
      if (look || msg.look) send({ type: 'look', look });
    } else if (msg.type === 'host') {
      setStatus(msg.online ? 'look at the TV' : 'waiting for host');
    }
  };
  ws.onclose = (e) => {
    if (e.code === 4001) return setStatus('opened in another tab');
    setStatus('reconnecting…');
    setTimeout(connect, 1500);
  };
}

// Joystick updates are throttled; releasing the stick is sent immediately.
function flushInput(force) {
  const now = performance.now();
  const changed = Math.abs(input.x - sentInput.x) > 0.02 || Math.abs(input.y - sentInput.y) > 0.02 || Number.isNaN(sentInput.x);
  if (!changed) return;
  if (!force && now - lastSent < SEND_INTERVAL_MS) return;
  send({ type: 'input', x: +input.x.toFixed(3), y: +input.y.toFixed(3) });
  sentInput = { ...input };
  lastSent = now;
}
setInterval(() => flushInput(false), SEND_INTERVAL_MS);

// ---------------------------------------------------------------------------
// Joystick: it appears wherever the thumb lands

const zone = $('zone');
const base = $('base');
const knob = $('knob');
let stickPointer = null;
let origin = null;

function placeBase(x, y) {
  base.style.left = `${x}px`;
  base.style.top = `${y}px`;
}

function resetStick() {
  stickPointer = null;
  input.x = 0;
  input.y = 0;
  knob.style.transform = '';
  base.style.left = '';
  base.style.top = '';
  flushInput(true);
}

zone.addEventListener('pointerdown', (e) => {
  if (stickPointer !== null) return;
  stickPointer = e.pointerId;
  zone.setPointerCapture(e.pointerId);
  const r = zone.getBoundingClientRect();
  origin = { x: e.clientX, y: e.clientY };
  placeBase(e.clientX - r.left, e.clientY - r.top);
});

zone.addEventListener('pointermove', (e) => {
  if (e.pointerId !== stickPointer) return;
  let dx = e.clientX - origin.x;
  let dy = e.clientY - origin.y;
  const d = Math.hypot(dx, dy);
  if (d > STICK_RADIUS) {
    dx = (dx / d) * STICK_RADIUS;
    dy = (dy / d) * STICK_RADIUS;
  }
  knob.style.transform = `translate(${dx}px, ${dy}px)`;
  input.x = dx / STICK_RADIUS;
  input.y = dy / STICK_RADIUS;
  flushInput(false);
});

for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  zone.addEventListener(type, (e) => {
    if (e.pointerId === stickPointer) resetStick();
  });
}

// ---------------------------------------------------------------------------
// Buttons

function buzz(ms) {
  navigator.vibrate?.(ms);
}

function jump() {
  send({ type: 'jump' });
  buzz(15);
}

$('jump').addEventListener('pointerdown', (e) => {
  e.preventDefault();
  jump();
});

for (const [i, emoji] of EMOTES.entries()) {
  const b = document.createElement('button');
  b.textContent = emoji;
  b.setAttribute('aria-label', `Emote ${emoji}`);
  b.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    send({ type: 'emote', e: i });
    buzz(10);
  });
  $('emotes').append(b);
}

// Keyboard play for laptops: WASD or arrows, space to jump, 1-6 for emotes.
const keys = new Set();
const KEYMAP = { KeyW: [0, -1], ArrowUp: [0, -1], KeyS: [0, 1], ArrowDown: [0, 1], KeyA: [-1, 0], ArrowLeft: [-1, 0], KeyD: [1, 0], ArrowRight: [1, 0] };

function keyInput() {
  if (stickPointer !== null) return;
  let x = 0;
  let y = 0;
  for (const k of keys) {
    x += KEYMAP[k][0];
    y += KEYMAP[k][1];
  }
  const d = Math.hypot(x, y) || 1;
  input.x = x / d;
  input.y = y / d;
  flushInput(true);
}

addEventListener('keydown', (e) => {
  if ($('pad').hidden || e.repeat) return;
  if (KEYMAP[e.code]) { keys.add(e.code); keyInput(); e.preventDefault(); }
  else if (e.code === 'Space') { jump(); $('jump').classList.add('down'); e.preventDefault(); }
  else if (/^Digit[1-6]$/.test(e.code)) send({ type: 'emote', e: Number(e.code.slice(5)) - 1 });
});
addEventListener('keyup', (e) => {
  if (KEYMAP[e.code]) { keys.delete(e.code); keyInput(); }
  if (e.code === 'Space') $('jump').classList.remove('down');
});

function goFullscreen() {
  const el = document.documentElement;
  if (el.requestFullscreen && !document.fullscreenElement) el.requestFullscreen().catch(() => {});
}

// Coming back to the tab after the phone slept: make sure the socket is alive.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && !$('pad').hidden && ws && ws.readyState > 1) connect();
});
