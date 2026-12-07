// Guest controller: a joystick, a jump button and emotes. Nothing is rendered here;
// players watch the TV.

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
  goFullscreen();
  connect();
});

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
