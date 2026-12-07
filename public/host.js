// Host page: runs the world, renders it, and streams the picture to every TV.

import * as THREE from 'three';
import { World } from './world.js';
import { CourtyardWorld } from './courtyard.js';

// The first scene is the default.
const SCENES = [CourtyardWorld, World];
const SCENE_KEY = 'dream-saver-scene';
const RESOLUTIONS = { 540: [960, 540], 720: [1280, 720], 1080: [1920, 1080] };
const MJPEG_INTERVAL_MS = 90;
const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------------------
// Rendering

const canvas = $('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(1);
renderer.autoClear = false;
let world = null;

function setScene(id) {
  const Scene = SCENES.find((S) => S.id === id) || SCENES[0];
  if (world?.constructor === Scene) return;
  const old = world;
  world = new Scene(renderer);
  if (old) {
    world.adopt(old);
    old.dispose();
  }
  $('scene').value = Scene.id;
  $('shadows').disabled = !world.supportsShadows;
  world.setShadows($('shadows').checked);
  $('wobble').disabled = !world.supportsWobble;
  world.setWobble(Number($('wobble').value));
  world.setCameraRotation($('rotate').checked);
  try { localStorage.setItem(SCENE_KEY, Scene.id); } catch {}
  hud.dirty = true;
}

// HUD drawn into the picture itself, since the TV only ever sees the stream.
const hud = {
  canvas: document.createElement('canvas'),
  show: true,
  dirty: true,
  qr: null,
  joinUrl: '',
};
hud.texture = new THREE.CanvasTexture(hud.canvas);
hud.texture.colorSpace = THREE.SRGBColorSpace;
hud.scene = new THREE.Scene();
hud.scene.add(new THREE.Mesh(
  new THREE.PlaneGeometry(2, 2),
  new THREE.MeshBasicMaterial({ map: hud.texture, transparent: true, depthTest: false, depthWrite: false, toneMapped: false }),
));
hud.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

function drawHud() {
  const c = hud.canvas;
  const g = c.getContext('2d');
  const s = c.height / 720;
  g.clearRect(0, 0, c.width, c.height);

  g.font = `600 ${22 * s}px system-ui, sans-serif`;
  g.fillStyle = 'rgba(255,255,255,0.75)';
  g.textBaseline = 'top';
  const count = [...world.players.values()].filter((p) => !p.leaving).length;
  g.fillText(`Dream Saver  ·  ${count} ${count === 1 ? 'player' : 'players'}`, 28 * s, 24 * s);

  if (!hud.show || !hud.qr) return;
  const qr = 150 * s;
  const pad = 16 * s;
  const w = qr + pad * 2;
  const x = c.width - w - 28 * s;
  const y = c.height - (qr + pad * 2 + 62 * s) - 28 * s;
  g.fillStyle = 'rgba(21,16,42,0.82)';
  g.beginPath();
  g.roundRect(x, y, w, qr + pad * 2 + 62 * s, 20 * s);
  g.fill();
  g.fillStyle = '#fff';
  g.fillRect(x + pad, y + pad, qr, qr);
  g.drawImage(hud.qr, x + pad + 4 * s, y + pad + 4 * s, qr - 8 * s, qr - 8 * s);
  g.textAlign = 'center';
  g.font = `700 ${21 * s}px system-ui, sans-serif`;
  g.fillText('Scan to join', x + w / 2, y + qr + pad + 12 * s);
  g.font = `500 ${14 * s}px system-ui, sans-serif`;
  g.fillStyle = 'rgba(255,255,255,0.7)';
  g.fillText(hud.joinUrl.replace(/^https?:\/\//, ''), x + w / 2, y + qr + pad + 40 * s, w - 12 * s);
  g.textAlign = 'left';
}

function setResolution(key) {
  const [w, h] = RESOLUTIONS[key] || RESOLUTIONS[720];
  renderer.setSize(w, h, false);
  hud.canvas.width = w;
  hud.canvas.height = h;
  hud.dirty = true;
}

// ---------------------------------------------------------------------------
// Frame loop

let frameInterval = 1000 / 30;
let lastFrame = 0;
let lastJpeg = 0;
let jpegBusy = false;
let fpsCount = 0;
let fpsStamp = performance.now();

function frame(now) {
  requestAnimationFrame(frame);
  if (now - lastFrame < frameInterval - 2) return;
  const dt = Math.min((now - (lastFrame || now)) / 1000, 0.05);
  lastFrame = now;

  world.update(dt);
  if (hud.dirty) {
    drawHud();
    hud.texture.needsUpdate = true;
    hud.dirty = false;
  }
  renderer.clear();
  world.render();
  renderer.clearDepth();
  renderer.render(hud.scene, hud.camera);

  // TVs without WebRTC get JPEG snapshots, taken now while the frame is still in the buffer.
  if (mjpegCount() > 0 && !jpegBusy && now - lastJpeg > MJPEG_INTERVAL_MS && ws?.readyState === 1 && ws.bufferedAmount < 600_000) {
    jpegBusy = true;
    lastJpeg = now;
    canvas.toBlob((blob) => {
      jpegBusy = false;
      if (blob && ws?.readyState === 1) ws.send(blob);
    }, 'image/jpeg', 0.7);
  }

  fpsCount++;
  if (now - fpsStamp > 1000) {
    $('perf').textContent = `${Math.round((fpsCount * 1000) / (now - fpsStamp))} fps · ${canvas.width}×${canvas.height}`;
    fpsCount = 0;
    fpsStamp = now;
  }
}

// ---------------------------------------------------------------------------
// TVs

const stream = canvas.captureStream(30);
for (const track of stream.getVideoTracks()) {
  if ('contentHint' in track) track.contentHint = 'motion';
}
const tvs = new Map(); // id -> { pc, mjpeg, state }

// When the wifi is busy, drop frames ('maintain-resolution', the default) or shrink the picture
// ('maintain-framerate'). A shrunken frame scaled back up on the TV looks blurry, worst on the
// courtyard's pixel art; dropped frames look like a stutter.
let degradation = 'maintain-resolution';

const mjpegCount = () => [...tvs.values()].filter((t) => t.mjpeg).length;

function closePeer(tv) {
  if (tv?.pc) {
    tv.pc.close();
    tv.pc = null;
  }
}

async function connectTv(id) {
  const tv = tvs.get(id) || { mjpeg: false, state: 'connecting' };
  tvs.set(id, tv);
  closePeer(tv);
  tv.mjpeg = false;
  tv.state = 'connecting';

  // LAN only: no STUN/TURN needed, host candidates are enough.
  const pc = new RTCPeerConnection({ iceServers: [] });
  tv.pc = pc;
  const senders = stream.getVideoTracks().map((track) => pc.addTrack(track, stream));
  pc.onicecandidate = (e) => {
    if (e.candidate) send({ to: id, type: 'signal', data: { candidate: e.candidate } });
  };
  pc.onconnectionstatechange = () => {
    if (tv.pc !== pc) return;
    tv.state = pc.connectionState;
    renderTvList();
  };
  tv.applyBitrate = async () => {
    for (const sender of senders) {
      const params = sender.getParameters();
      if (!params.encodings?.length) params.encodings = [{}];
      params.encodings[0].maxBitrate = 8_000_000;
      params.encodings[0].maxFramerate = 60;
      params.encodings[0].scaleResolutionDownBy = 1;
      // What gives when bandwidth looks short (a phone mirroring its screen on the same wifi,
      // say): the host's "When the wifi is busy" setting.
      params.degradationPreference = degradation;
      await sender.setParameters(params).catch(() => {});
    }
  };

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  send({ to: id, type: 'signal', data: { sdp: pc.localDescription } });
  renderTvList();
}

// Chrome's encoder starts near 300 kbps and takes about 15 seconds to climb, sending a blurry
// quarter-size picture meanwhile, and falls back there when the wifi gets busy. A home network has
// room from the first frame, so the TV's answer is given a high starting rate and a floor (these
// are Chrome's own SDP hints; other browsers ignore them).
const START_KBPS = 5000;
const MIN_KBPS = 1500;
const MAX_KBPS = 8000;

function withBitrateHints(sdp) {
  const hints = `x-google-start-bitrate=${START_KBPS};x-google-min-bitrate=${MIN_KBPS};x-google-max-bitrate=${MAX_KBPS}`;
  const lines = sdp.split(/\r?\n/);
  let video = false;
  const codecs = new Set();
  for (const line of lines) {
    if (line.startsWith('m=')) video = line.startsWith('m=video');
    const m = video && line.match(/^a=rtpmap:(\d+) (VP8|VP9|H264|H265|AV1)\//i);
    if (m) codecs.add(m[1]);
  }
  const withFmtp = new Set();
  const out = lines.map((line) => {
    const m = line.match(/^a=fmtp:(\d+) /);
    if (!m || !codecs.has(m[1]) || line.includes('x-google-')) return line;
    withFmtp.add(m[1]);
    return `${line};${hints}`;
  });
  return out.flatMap((line) => {
    const m = line.match(/^a=rtpmap:(\d+) /);
    return m && codecs.has(m[1]) && !withFmtp.has(m[1]) ? [line, `a=fmtp:${m[1]} ${hints}`] : [line];
  }).join('\r\n');
}

async function onSignal(id, data) {
  const tv = tvs.get(id);
  if (!tv?.pc || !data) return;
  try {
    if (data.sdp) {
      await tv.pc.setRemoteDescription({ type: data.sdp.type, sdp: withBitrateHints(data.sdp.sdp) });
      await tv.applyBitrate();
    } else if (data.candidate) {
      await tv.pc.addIceCandidate(data.candidate);
    }
  } catch (err) {
    console.warn('signal from TV', id, err);
  }
}

function useMjpeg(id) {
  const tv = tvs.get(id) || {};
  closePeer(tv);
  tv.mjpeg = true;
  tv.state = 'jpeg';
  tvs.set(id, tv);
  renderTvList();
}

function removeTv(id) {
  closePeer(tvs.get(id));
  tvs.delete(id);
  renderTvList();
}

function renderTvList() {
  const ul = $('tv-list');
  ul.replaceChildren();
  if (!tvs.size) {
    ul.innerHTML = '<li class="muted">No TVs connected yet</li>';
    return;
  }
  let n = 1;
  for (const tv of tvs.values()) {
    const li = document.createElement('li');
    const label = tv.mjpeg ? 'picture stream (fallback)' : tv.state === 'connected' ? 'live video' : tv.state;
    const good = tv.mjpeg || tv.state === 'connected';
    li.innerHTML = `<span class="dot ${good ? 'ok' : 'wait'}"></span>`;
    li.append(`TV ${n++} · ${label}`);
    ul.append(li);
  }
}

// ---------------------------------------------------------------------------
// Players

function renderPlayerList() {
  hud.dirty = true;
  const ul = $('player-list');
  ul.replaceChildren();
  const list = [...world.players.values()].filter((p) => !p.leaving);
  if (!list.length) {
    ul.innerHTML = '<li class="muted">Nobody has joined yet</li>';
    return;
  }
  for (const p of list) {
    const li = document.createElement('li');
    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.style.background = p.color;
    li.append(dot, p.name);
    ul.append(li);
  }
}

// ---------------------------------------------------------------------------
// Server connection

let ws = null;
let replaced = false;

function send(msg) {
  if (ws?.readyState === 1) ws.send(JSON.stringify(msg));
}

function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws?role=host`);

  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    switch (msg.type) {
      case 'welcome': {
        const ids = new Set(msg.players.map((p) => p.id));
        for (const id of world.players.keys()) if (!ids.has(id)) world.removePlayer(id);
        for (const p of msg.players) {
          world.addPlayer(p);
          world.setLook(p.id, p.look);
        }
        for (const tv of tvs.values()) closePeer(tv);
        tvs.clear();
        for (const tv of msg.tvs) tv.mjpeg ? useMjpeg(tv.id) : connectTv(tv.id);
        renderPlayerList();
        renderTvList();
        setNote('');
        break;
      }
      case 'player-join': world.addPlayer(msg); renderPlayerList(); break;
      case 'look': world.setLook(msg.id, msg.look); break;
      case 'player-leave': world.removePlayer(msg.id); renderPlayerList(); break;
      case 'input': world.setInput(msg.id, msg.x, msg.y); break;
      case 'jump': world.jump(msg.id); break;
      case 'emote': world.emote(msg.id, msg.e); break;
      case 'tv-join': msg.mjpeg ? useMjpeg(msg.id) : connectTv(msg.id); break;
      case 'tv-mjpeg': useMjpeg(msg.id); break;
      case 'tv-leave': removeTv(msg.id); break;
      case 'signal': onSignal(msg.from, msg.data); break;
      case 'replaced':
        replaced = true;
        setNote('This room is now being hosted from another tab or device.');
        break;
    }
  };
  ws.onclose = () => {
    if (replaced) return;
    setNote('Lost the connection to the server. Reconnecting…');
    setTimeout(connect, 1500);
  };
}

function setNote(text) {
  const el = $('stage-note');
  el.textContent = text;
  el.hidden = !text;
}

async function loadInfo() {
  try {
    const info = await (await fetch('/info')).json();
    $('tv-url').textContent = info.tvUrl;
    $('join-url').textContent = info.joinUrl;
    hud.joinUrl = info.joinUrl;
    $('join-qr').src = '/qr.svg';
    const img = new Image();
    img.onload = () => { hud.qr = img; hud.dirty = true; };
    img.src = '/qr.svg';
    if (/localhost|127\.0\.0\.1/.test(info.base)) {
      setNote('No wifi address found. Connect this device to wifi, or restart the server with HOST_IP set.');
    }
  } catch {
    setTimeout(loadInfo, 2000);
  }
}

// ---------------------------------------------------------------------------
// Keep the host screen awake (needs a secure context: works at http://localhost)

let wakeLock = null;
async function keepAwake() {
  if (!('wakeLock' in navigator) || document.visibilityState !== 'visible' || wakeLock) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch {}
}
document.addEventListener('visibilitychange', keepAwake);
document.addEventListener('pointerdown', keepAwake);

// ---------------------------------------------------------------------------
// Fullscreen viewport

const stage = canvas.parentElement;
const fsButton = $('fullscreen');
const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement;
const isFullscreen = () => fsElement() === stage || stage.classList.contains('expanded');

function setExpanded(on) {
  stage.classList.toggle('expanded', on);
  document.body.classList.toggle('no-scroll', on);
  syncFullscreenButton();
}

function syncFullscreenButton() {
  const on = isFullscreen();
  if (!on) stopCastView();
  fsButton.setAttribute('aria-label', on ? 'Exit fullscreen' : 'Fullscreen');
  fsButton.title = on ? 'Exit fullscreen (F or Esc)' : 'Fullscreen (F)';
}

async function enterFullscreen() {
  const request = stage.requestFullscreen || stage.webkitRequestFullscreen;
  if (request) {
    try {
      await request.call(stage, { navigationUI: 'hide' });
      // Phones: turn sideways to fill the screen. Only allowed while fullscreen, and not everywhere.
      screen.orientation?.lock?.('landscape').catch(() => {});
      return;
    } catch {}
  }
  setExpanded(true); // no element fullscreen (iPhone): cover the page instead
}

function exitFullscreen() {
  if (fsElement()) {
    screen.orientation?.unlock?.();
    (document.exitFullscreen || document.webkitExitFullscreen).call(document);
  }
  setExpanded(false);
}

const toggleFullscreen = () => (isFullscreen() ? exitFullscreen() : enterFullscreen());

fsButton.onclick = toggleFullscreen;

// ---------------------------------------------------------------------------
// Cast view: mirroring the host's own screen with the phone's screen cast (or AirPlay). A web
// page can't start the mirroring itself, so this shows the picture alone, fullscreen and
// sideways, says where the phone keeps its cast switch, and keeps the buttons out of the picture.

const castHint = $('cast-hint');
let castControlsTimer = 0;

function castSteps() {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) {
    return [
      'Swipe down from the top of the screen twice to open Quick Settings.',
      "Tap <b>Screen cast</b>, or <b>Smart View</b> on Samsung, or <b>Cast</b> on some phones. Swipe sideways if you can't see it.",
      'Pick your TV.',
    ];
  }
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) {
    return [
      'Turn the phone sideways.',
      'Open Control Center and tap <b>Screen Mirroring</b>.',
      'Pick your Apple TV or AirPlay TV.',
    ];
  }
  return [
    "In Chrome's menu, choose <b>Cast, save and share → Cast…</b>, or use your computer's own screen mirroring.",
    'Pick your TV.',
  ];
}

function showCastControls() {
  document.body.classList.add('cast-controls');
  clearTimeout(castControlsTimer);
  castControlsTimer = setTimeout(() => document.body.classList.remove('cast-controls'), 3000);
}

async function startCastView() {
  $('cast-steps').innerHTML = castSteps().map((s) => `<li>${s}</li>`).join('');
  castHint.hidden = false;
  document.body.classList.add('casting');
  if (!isFullscreen()) await enterFullscreen();
  showCastControls();
  $('cast-ok').focus();
}

function stopCastView() {
  if (!document.body.classList.contains('casting')) return;
  document.body.classList.remove('casting', 'cast-controls');
  clearTimeout(castControlsTimer);
  castHint.hidden = true;
}

$('cast').onclick = startCastView;
$('cast-start').onclick = startCastView;
$('cast-ok').onclick = (e) => {
  e.stopPropagation();
  castHint.hidden = true;
};
stage.addEventListener('pointerdown', (e) => {
  if (document.body.classList.contains('casting') && !castHint.contains(e.target)) showCastControls();
});
canvas.addEventListener('dblclick', toggleFullscreen);
document.addEventListener('fullscreenchange', syncFullscreenButton);
document.addEventListener('webkitfullscreenchange', syncFullscreenButton);
document.addEventListener('keydown', (e) => {
  if (e.target.closest?.('input, select, textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'f' || e.key === 'F') toggleFullscreen();
  else if (e.key === 'Escape' && stage.classList.contains('expanded')) setExpanded(false);
});

// ---------------------------------------------------------------------------
// Settings

$('res').onchange = (e) => setResolution(e.target.value);
$('fps').onchange = (e) => { frameInterval = 1000 / Number(e.target.value); };
$('shadows').onchange = (e) => world.setShadows(e.target.checked);
function showWobble() {
  const v = Number($('wobble').value);
  $('wobble-value').textContent = v === 0 ? 'off' : `${v}×`;
}
$('wobble').oninput = (e) => { world.setWobble(Number(e.target.value)); showWobble(); };
$('rotate').onchange = (e) => world.setCameraRotation(e.target.checked);
$('scene').onchange = (e) => setScene(e.target.value);
$('degrade').onchange = (e) => {
  degradation = e.target.value;
  for (const tv of tvs.values()) if (tv.pc) tv.applyBitrate();
};
$('hud').onchange = (e) => { hud.show = e.target.checked; hud.dirty = true; };

if (!window.isSecureContext) {
  setNote('Tip: on the host phone open http://localhost:8080/host instead, so the screen can be kept awake.');
}

for (const S of SCENES) $('scene').append(new Option(S.label, S.id));
let savedScene = null;
try { savedScene = localStorage.getItem(SCENE_KEY); } catch {}
showWobble();
setScene(new URLSearchParams(location.search).get('scene') || savedScene || SCENES[0].id);
setResolution($('res').value);
loadInfo();
connect();
keepAwake();
requestAnimationFrame(frame);
