// Dream Saver LAN server.
//
// Pure-JS dependencies only, so it runs unchanged on Termux (Android), macOS, Linux or Windows.
// It serves three pages and relays messages between them; the 3D world itself runs in the
// host page's browser, not here.
//
//   /host  the host phone: simulates and renders the room, streams it to every TV
//   /tv    a TV browser: shows the stream (WebRTC video, or JPEG frames as a fallback)
//   /join  a guest phone: name entry, then a joystick/jump/emote controller

import http from 'node:http';
import os from 'node:os';
import dgram from 'node:dgram';
import path from 'node:path';
import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import QRCode from 'qrcode';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const THREE_DIR = path.join(ROOT, 'node_modules', 'three', 'build');
const MEDIAPIPE_DIR = path.join(ROOT, 'node_modules', '@mediapipe', 'tasks-vision');
const MODELS_DIR = path.join(ROOT, '.cache', 'models');
const PORT = Number(process.env.PORT) || 8080;

// The two MediaPipe models the join page uses to read a photo. They're fetched once, on first
// use, and kept in .cache/models, so later sessions work without internet.
const MODELS = {
  'pose_landmarker_full.task': 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task',
  'selfie_multiclass_256x256.tflite': 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite',
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
  '.tflite': 'application/octet-stream',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
};

const PAGES = { '/': 'index.html', '/host': 'host.html', '/tv': 'tv.html', '/join': 'join.html' };

// ---------------------------------------------------------------------------
// LAN address discovery

function isPrivate(ip) {
  return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
}

// Asks the routing table which local address would reach the internet. No packet is sent.
// This is the path that works on Termux, where Android 10+ blocks interface enumeration.
function routeAddress() {
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    const done = (addr) => { try { sock.close(); } catch {} resolve(addr); };
    sock.on('error', () => done(null));
    try {
      sock.connect(53, '8.8.8.8', () => {
        try {
          const { address } = sock.address();
          done(address && address !== '0.0.0.0' ? address : null);
        } catch { done(null); }
      });
    } catch { done(null); }
  });
}

async function lanAddresses() {
  const found = new Set();
  if (process.env.HOST_IP) found.add(process.env.HOST_IP);
  const routed = await routeAddress();
  if (routed) found.add(routed);
  try {
    for (const list of Object.values(os.networkInterfaces())) {
      for (const a of list || []) {
        if ((a.family === 'IPv4' || a.family === 4) && !a.internal) found.add(a.address);
      }
    }
  } catch {
    // uv_interface_addresses fails with EACCES on Termux; the routed address covers it.
  }
  return [...found].sort((a, b) => Number(isPrivate(b)) - Number(isPrivate(a)));
}

function isLoopbackHost(hostHeader = '') {
  const h = hostHeader.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '::1' || h.startsWith('127.');
}

// The address other devices should use. If this request already came in over the LAN, reuse
// what the client typed; if it came from the host phone itself (localhost), find the LAN IP.
async function publicBase(req) {
  if (req.headers.host && !isLoopbackHost(req.headers.host)) return `http://${req.headers.host}`;
  const [ip] = await lanAddresses();
  return `http://${ip || 'localhost'}:${PORT}`;
}

// ---------------------------------------------------------------------------
// HTTP

async function sendFile(res, file) {
  try {
    const body = await readFile(file);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  }
}

function safeJoin(base, rel) {
  const full = path.normalize(path.join(base, rel));
  return full.startsWith(base + path.sep) ? full : null;
}

const modelDownloads = new Map();

function ensureModel(name) {
  if (!modelDownloads.has(name)) {
    const file = path.join(MODELS_DIR, name);
    const job = (async () => {
      try {
        await readFile(file);
        return file;
      } catch {}
      console.log(`  Downloading ${name} (once)…`);
      const r = await fetch(MODELS[name]);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      await mkdir(MODELS_DIR, { recursive: true });
      await writeFile(`${file}.part`, Buffer.from(await r.arrayBuffer()));
      await rename(`${file}.part`, file);
      return file;
    })();
    job.catch(() => modelDownloads.delete(name));
    modelDownloads.set(name, job);
  }
  return modelDownloads.get(name);
}

async function sendModel(res, name) {
  try {
    const file = await ensureModel(name);
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'max-age=604800' });
    res.end(body);
  } catch (e) {
    console.log(`  Could not get ${name}: ${e.message}. Photo looks need internet the first time.`);
    res.writeHead(503, { 'Content-Type': 'text/plain' });
    res.end('The photo reader model is not available: the server needs internet once to download it.');
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://local');
  const p = url.pathname;

  if (PAGES[p]) return sendFile(res, path.join(PUBLIC_DIR, PAGES[p]));

  if (p === '/info') {
    const base = await publicBase(req);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({
      base,
      joinUrl: `${base}/join`,
      tvUrl: `${base}/tv`,
      addresses: await lanAddresses(),
      port: PORT,
      players: players.size,
      tvs: tvs.size,
      hostOnline: !!host,
    }));
  }

  if (p === '/qr.svg') {
    const base = await publicBase(req);
    const target = url.searchParams.get('u') === 'tv' ? `${base}/tv` : `${base}/join`;
    const svg = await QRCode.toString(target, { type: 'svg', margin: 1, width: 512, errorCorrectionLevel: 'M' });
    res.writeHead(200, { 'Content-Type': MIME['.svg'], 'Cache-Control': 'no-store' });
    return res.end(svg);
  }

  if (p.startsWith('/vendor/three/')) {
    const file = safeJoin(THREE_DIR, p.slice('/vendor/three/'.length));
    if (file) return sendFile(res, file);
  } else if (p.startsWith('/vendor/mediapipe/')) {
    const file = safeJoin(MEDIAPIPE_DIR, p.slice('/vendor/mediapipe/'.length));
    if (file) return sendFile(res, file);
  } else if (p.startsWith('/models/')) {
    const name = p.slice('/models/'.length);
    if (Object.hasOwn(MODELS, name)) return sendModel(res, name);
  } else {
    const file = safeJoin(PUBLIC_DIR, p.slice(1));
    if (file) return sendFile(res, file);
  }
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
});

// ---------------------------------------------------------------------------
// WebSocket hub: one host, any number of TVs and players

const COLORS = ['#ff6b6b', '#4dabf7', '#ffd43b', '#69db7c', '#da77f2', '#ff922b', '#38d9a9', '#f783ac', '#a9e34b', '#748ffc'];
const EMOTE_COUNT = 6;
const RECONNECT_GRACE_MS = 6000;

let host = null;
let nextId = 1;
const tvs = new Map();      // id -> { ws, mjpeg }
const players = new Map();  // id -> { ws, key, name, color, leaveTimer }

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 8 * 1024 * 1024 });

function send(ws, msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}
const toHost = (msg) => send(host, msg);

function parse(data) {
  try {
    const msg = JSON.parse(data.toString());
    return msg && typeof msg === 'object' ? msg : null;
  } catch { return null; }
}

const clamp1 = (n) => (Number.isFinite(n) ? Math.max(-1, Math.min(1, n)) : 0);

function cleanName(raw) {
  const name = String(raw || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 16);
  return name || `Guest ${nextId}`;
}

function pickColor() {
  const used = new Set([...players.values()].map((p) => p.color));
  return COLORS.find((c) => !used.has(c)) || COLORS[players.size % COLORS.length];
}

function playerInfo(id, p) {
  return { id, name: p.name, color: p.color, look: p.look };
}

// A look is a character description read from a photo on the player's phone (never the photo).
// The host validates it against the pattern's schema; here it only has to be a small object.
const MAX_LOOK_BYTES = 16 * 1024;
function cleanLook(raw) {
  if (raw === null) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  return JSON.stringify(raw).length <= MAX_LOOK_BYTES ? raw : undefined;
}

function broadcastHostStatus() {
  const msg = { type: 'host', online: !!host };
  for (const t of tvs.values()) send(t.ws, msg);
  for (const p of players.values()) send(p.ws, msg);
}

function attachHost(ws) {
  if (host) {
    send(host, { type: 'replaced' });
    host.close(4000, 'replaced by a newer host');
  }
  host = ws;
  send(ws, {
    type: 'welcome',
    players: [...players].map(([id, p]) => playerInfo(id, p)),
    tvs: [...tvs].map(([id, t]) => ({ id, mjpeg: t.mjpeg })),
  });
  broadcastHostStatus();

  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      // A JPEG frame for TVs that could not set up WebRTC. Drop frames for slow TVs.
      for (const t of tvs.values()) {
        if (t.mjpeg && t.ws.readyState === 1 && t.ws.bufferedAmount < 1_500_000) t.ws.send(data, { binary: true });
      }
      return;
    }
    const msg = parse(data);
    if (!msg || !msg.to) return;
    const target = tvs.get(msg.to) || players.get(msg.to);
    if (target) send(target.ws, { ...msg, to: undefined, from: 'host' });
  });

  ws.on('close', () => {
    if (host === ws) {
      host = null;
      broadcastHostStatus();
    }
  });
}

function attachTv(ws, id, params) {
  const tv = { ws, mjpeg: params.get('mode') === 'mjpeg' };
  tvs.set(id, tv);
  send(ws, { type: 'welcome', id, hostOnline: !!host });
  toHost({ type: 'tv-join', id, mjpeg: tv.mjpeg });

  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    const msg = parse(data);
    if (!msg) return;
    if (msg.type === 'signal') toHost({ type: 'signal', from: id, data: msg.data });
    else if (msg.type === 'mjpeg') {
      tv.mjpeg = true;
      toHost({ type: 'tv-mjpeg', id });
    } else if (msg.type === 'retry') toHost({ type: 'tv-join', id, mjpeg: tv.mjpeg });
  });

  ws.on('close', () => {
    tvs.delete(id);
    toHost({ type: 'tv-leave', id });
  });
}

function attachPlayer(ws, params) {
  const key = String(params.get('key') || '').slice(0, 64);
  let id = key && [...players].find(([, p]) => p.key === key)?.[0];
  let p = id && players.get(id);

  if (p) {
    // The same phone reconnecting (wifi blip, screen lock): keep its avatar.
    clearTimeout(p.leaveTimer);
    if (p.ws !== ws && p.ws.readyState === 1) p.ws.close(4001, 'reconnected elsewhere');
    p.ws = ws;
  } else {
    id = String(nextId++);
    p = { ws, key, name: cleanName(params.get('name')), color: pickColor(), look: null, leaveTimer: null };
    players.set(id, p);
    toHost({ type: 'player-join', ...playerInfo(id, p) });
  }
  send(ws, { type: 'welcome', ...playerInfo(id, p), hostOnline: !!host });

  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    const msg = parse(data);
    if (!msg) return;
    if (msg.type === 'input') toHost({ type: 'input', id, x: clamp1(msg.x), y: clamp1(msg.y) });
    else if (msg.type === 'jump') toHost({ type: 'jump', id });
    else if (msg.type === 'emote') {
      const e = Math.trunc(msg.e);
      if (e >= 0 && e < EMOTE_COUNT) toHost({ type: 'emote', id, e });
    } else if (msg.type === 'look') {
      const look = cleanLook(msg.look);
      if (look === undefined || JSON.stringify(look) === JSON.stringify(p.look)) return;
      p.look = look;
      toHost({ type: 'look', id, look });
    }
  });

  ws.on('close', () => {
    if (p.ws !== ws) return;
    toHost({ type: 'input', id, x: 0, y: 0 });
    p.leaveTimer = setTimeout(() => {
      players.delete(id);
      toHost({ type: 'player-leave', id });
    }, RECONNECT_GRACE_MS);
  });
}

wss.on('connection', (ws, req) => {
  const params = new URL(req.url, 'http://local').searchParams;
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('error', () => {});

  const role = params.get('role');
  if (role === 'host') attachHost(ws);
  else if (role === 'tv') attachTv(ws, String(nextId++), params);
  else if (role === 'player') attachPlayer(ws, params);
  else ws.close(4002, 'unknown role');
});

// Drop connections from devices that vanished without closing (phone left the wifi, etc.).
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 15000);

// ---------------------------------------------------------------------------

server.listen(PORT, '0.0.0.0', async () => {
  const ips = await lanAddresses();
  const lan = ips[0] ? `http://${ips[0]}:${PORT}` : null;
  console.log('\n  Dream Saver is running\n');
  console.log(`  Host (open on this phone):  http://localhost:${PORT}/host`);
  if (lan) {
    console.log(`  TV (open in a TV browser):  ${lan}/tv`);
    console.log(`  Players join at:            ${lan}/join`);
  } else {
    console.log('  Could not find a LAN address. Set HOST_IP=<this device\'s wifi IP> and restart.');
  }
  if (ips.length > 1) console.log(`  Other addresses: ${ips.slice(1).join(', ')}`);
  console.log('');
});
