// The tuxedo cat: a low-poly, rigidly segmented model with a hand-painted 16-colour texture
// (ported from the "Tuxedo Cat Model" artifact), plus a small state-machine AI that lets it
// wander the room, visit players, chase the beach ball, nap, and bolt when someone startles it.

import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Texture: one 128×128 sheet, one 16-colour palette, painted procedurally.

const TS = 128;
const PAL = ['#0b0a10', '#1b1a24', '#2d2c3c', '#4a495e', '#6e6878', '#a199a3', '#cdc3c0', '#ebe3d8',
  '#fff9ee', '#b46c76', '#e3a3a6', '#8f9c34', '#d4c95c', '#7d3f4c', '#55363a', '#c4a36a'];
const RGB = PAL.map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));
const BLK = [0, 1, 2, 3];
const WHT = [4, 5, 6, 7, 8];
const B4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

const hash = (x, y, s) => {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(s, 982451653) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
// Value noise that wraps horizontally (u is the angle around a limb).
const vnoise = (u, v, cu, cv, s) => {
  const x = u * cu, y = v * cv, xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy), m = (a) => ((a % cu) + cu) % cu;
  const a = hash(m(xi), yi, s), b = hash(m(xi + 1), yi, s), c = hash(m(xi), yi + 1, s), d = hash(m(xi + 1), yi + 1, s);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
};
const D = (u) => 2 * Math.min(u, 1 - u); // 0 on the top seam, 1 on the underside

// Where each body part lives on the sheet.
const R = {
  torso: { x: 0, y: 0, w: 64, h: 48 }, head: { x: 64, y: 0, w: 64, h: 48 },
  muz: { x: 64, y: 48, w: 32, h: 24 }, ear: { x: 96, y: 48, w: 32, h: 24 },
  legF: { x: 0, y: 48, w: 32, h: 32 }, legB: { x: 32, y: 48, w: 32, h: 32 }, tail: { x: 0, y: 80, w: 64, h: 32 },
};

// Fur pattern: w = white fur?, s = painted light (0..1). Markings follow the reference photo.
const paint = {
  torso(u, v) {
    const d = D(u), belly = d > 0.72, q = v + 0.035 * Math.sin(u * Math.PI * 6);
    let w;
    if (q > 0.9) w = d > 0.42;               // collar
    else if (q > 0.66) w = true;
    else if (q > 0.4) w = belly;             // black saddle
    else if (q > 0.18) w = d < 0.3 || belly; // white over the rump
    else w = belly;
    return { w, s: 1 - 0.55 * d };
  },
  head(u, v) {
    const d = D(u);
    const w = (d > 0.86 && v > 0.35) || v > 0.96 || (v > 0.66 && d > 0.64 - (v - 0.66) * 0.6) || (v > 0.86 && d < 0.07 + (v - 0.86) * 1.2);
    return { w, s: 1 - 0.45 * d };
  },
  muz: (u) => ({ w: true, s: 1 - 0.4 * D(u) }),
  legF: (u, v) => ({ w: true, s: 0.95 - 0.3 * v - 0.15 * D(u) }),
  legB: (u, v) => ({ w: v > 0.42 + 0.05 * Math.sin(u * 12.57), s: 0.95 - 0.3 * v - 0.15 * D(u) }),
  tail: (u) => ({ w: false, s: 1.05 - 0.45 * D(u) }),
  ear: (u, v) => ({ w: false, s: 1.1 - 0.4 * v }),
};

// Fixed details (eyes, nose, mouth, toes, inner ears): a palette index, or -1 for fur.
const toes = (u, v) => (v > 0.86 && D(u) < 0.45 && Math.abs((u * 10) % 1 - 0.5) < 0.09 ? 5 : -1);
const detail = {
  head(u, v) {
    for (const ue of [0.17, 0.83]) {
      const du = (u - ue) / 0.05, dv = (v - 0.835) / 0.065, r = du * du + dv * dv, hu = ue < 0.5 ? -du : du;
      if (r < 1) {
        if (hu > 0.25 && hu < 0.7 && dv > 0.15 && dv < 0.65) return 8; // glint
        if (Math.abs(dv) < 0.3 && Math.abs(du) < 0.85) return 0;       // slit pupil
        return r < 0.4 ? 12 : 11;                                      // yellow-green iris
      }
      if (r < 1.7) return 0;
    }
    return -1;
  },
  muz(u, v) {
    const d = D(u);
    if (v > 0.74 && d < 0.3) return v > 0.9 && d < 0.14 ? 13 : (d > 0.22 ? 13 : 10);
    if (v > 0.78 && d > 0.6 && d < 0.68) return 14;
    if (d > 0.32 && d < 0.56 && v > 0.4 && v < 0.75 && hash(Math.floor(u * 40), Math.floor(v * 20), 9) > 0.8) return 4;
    return -1;
  },
  legF: toes,
  legB: toes,
  ear(u, v) {
    if (u < 0.5) return -1;
    const x = (u - 0.5) * 2, c = Math.abs(x - 0.5) * 2;
    if (c > 1 - v * 0.9) return v < 0.5 ? 1 : 2;
    if (v > 0.55 && vnoise(x, v, 8, 3, 5) + v * 0.5 > 0.95) return v > 0.8 ? 8 : 7;
    return v < 0.3 ? 14 : (v < 0.6 ? 9 : 10);
  },
};

function paintSheet() {
  const c = document.createElement('canvas');
  c.width = c.height = TS;
  const cx = c.getContext('2d');
  const img = cx.createImageData(TS, TS);
  for (let i = 0; i < TS * TS; i++) img.data.set([...RGB[0], 255], i * 4);
  for (const k in R) {
    const r = R[k];
    for (let py = 0; py < r.h; py++) {
      for (let px = 0; px < r.w; px++) {
        const u = (px + 0.5) / r.w, v = (py + 0.5) / r.h, X = r.x + px, Y = r.y + py;
        let c = detail[k] ? detail[k](u, v) : -1;
        if (c < 0) {
          const jx = (vnoise(u, v, 16, 6, 1) - 0.5) * 0.07, jy = (vnoise(u, v, 16, 6, 2) - 0.5) * 0.1;
          const p = paint[k](((u + jx) % 1 + 1) % 1, Math.min(1, Math.max(0, v + jy)));
          const strand = vnoise(u, v, 28, 5, 3) * 0.6 + vnoise(u, v, 56, 9, 4) * 0.4;
          const L = p.s * (0.5 + 0.75 * strand), ramp = p.w ? WHT : BLK;
          const t = L * ramp.length - 0.5 + (B4[(Y & 3) * 4 + (X & 3)] / 16 - 0.5) * 0.9;
          c = ramp[Math.max(0, Math.min(ramp.length - 1, Math.round(t)))];
        }
        img.data.set([...RGB[c], 255], (Y * TS + X) * 4);
      }
    }
  }
  cx.putImageData(img, 0, 0);
  return c;
}

// ---------------------------------------------------------------------------
// Geometry. Model space: metres, the cat faces +x, paws on y = 0, about 25 cm at the shoulder.

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const nrm = (a) => mul(a, 1 / (Math.hypot(...a) || 1));
const G = () => ({ p: [], n: [], u: [] });
const uvr = (r, u, v) => [(r.x + u * r.w) / TS, 1 - (r.y + v * r.h) / TS];
const tri = (g, ...vs) => { for (const q of vs) { g.p.push(...q.p); g.n.push(...q.n); g.u.push(...q.uv); } };

// Sweeps an N-sided elliptical ring along a path of [x, y, z, radiusUp, radiusSide] rings.
function loft(g, rings, N, r, o = {}) {
  const L = rings.length, v0 = o.v0 || 0, v1 = o.v1 ?? 1, spike = o.spike || 0;
  const fr = rings.map((q, i) => {
    const T = nrm(sub(rings[Math.min(i + 1, L - 1)], rings[Math.max(i - 1, 0)])), S = [0, 0, 1];
    return { c: q.slice(0, 3), ry: q[3], rz: q[4], T, Up: nrm(cross(S, T)), S };
  });
  const at = (i, k) => {
    const f = fr[i], th = (k / N) * Math.PI * 2, cs = Math.cos(th), sn = Math.sin(th);
    const m = i > 0 && i < L - 1 ? 1 + spike * (hash(i + (o.seed || 0), k % N, 3) - 0.3) : 1; // tufty fur
    return {
      p: add(f.c, add(mul(f.Up, cs * f.ry * m), mul(f.S, sn * f.rz * m))),
      n: nrm(add(mul(f.Up, cs / f.ry), mul(f.S, sn / f.rz))),
      uv: uvr(r, k / N, v0 + ((v1 - v0) * i) / (L - 1)),
    };
  };
  for (let i = 0; i < L - 1; i++) {
    for (let k = 0; k < N; k++) {
      const a = at(i, k), b = at(i, k + 1), c = at(i + 1, k + 1), d = at(i + 1, k);
      tri(g, a, c, b, a, d, c);
    }
  }
  const cap = (i, dir, len, vv) => {
    const f = fr[i], tip = { p: add(f.c, mul(f.T, dir * len)), n: mul(f.T, dir) };
    for (let k = 0; k < N; k++) {
      const a = at(i, k), b = at(i, k + 1);
      tip.uv = uvr(r, (k + 0.5) / N, vv);
      if (dir < 0) tri(g, tip, a, b); else tri(g, tip, b, a);
    }
  };
  if (o.capA) cap(0, -1, o.capA, v0);
  if (o.capB) cap(L - 1, 1, o.capB, v1);
}

function flat(g, r, pts, uvs) {
  const n = nrm(cross(sub(pts[1], pts[0]), sub(pts[2], pts[0])));
  tri(g, ...pts.map((p, i) => ({ p, n, uv: uvr(r, ...uvs[i]) })));
}

const NECK = [0.25, 0.37, 0];
const HEAD_C = [0.345, 0.43, 0];
const TORSO_C = [0, 0.25, 0];
const HIP = [-0.17, 0.2, 0]; // the body pitches around here when the cat sits
const TAIL_PTS = [[-0.27, 0.29, 0, 0.04], [-0.35, 0.33, 0, 0.052], [-0.42, 0.4, 0, 0.06], [-0.46, 0.49, 0, 0.058], [-0.47, 0.58, 0, 0.045], [-0.45, 0.65, 0, 0.022]];

function buildParts() {
  const torso = G();
  loft(torso, [[-0.31, 0.27, 0, 0.06, 0.05], [-0.26, 0.26, 0, 0.105, 0.095], [-0.17, 0.25, 0, 0.125, 0.11], [-0.05, 0.245, 0, 0.12, 0.105],
    [0.07, 0.25, 0, 0.12, 0.105], [0.16, 0.27, 0, 0.12, 0.105], [0.22, 0.31, 0, 0.1, 0.09], [0.26, 0.36, 0, 0.075, 0.07]],
  8, R.torso, { capA: 0.03, capB: 0.03, spike: 0.12 });

  // Each leg is its own rigid part, pivoting at the top of the limb, so the cat can walk.
  const legs = [];
  for (const s of [1, -1]) {
    const z = s * 0.065, f = G();
    loft(f, [[0.15, 0.24, z, 0.056, 0.048], [0.155, 0.13, z, 0.041, 0.038], [0.16, 0.05, z, 0.033, 0.032], [0.172, 0.02, z, 0.038, 0.036]],
      6, R.legF, { capA: 0.02, capB: 0.018 });
    legs.push({ g: f, piv: [0.15, 0.24, z], front: true, side: s });
    const zb = s * 0.07, b = G();
    loft(b, [[-0.17, 0.28, zb, 0.085, 0.058], [-0.15, 0.15, zb, 0.058, 0.046], [-0.19, 0.07, zb, 0.03, 0.03], [-0.178, 0.03, zb, 0.03, 0.03], [-0.16, 0.016, zb, 0.038, 0.036]],
      6, R.legB, { capA: 0.02, capB: 0.016, spike: 0.1, seed: s > 0 ? 5 : 9 });
    legs.push({ g: b, piv: [-0.17, 0.28, zb], front: false, side: s });
  }

  const head = G();
  loft(head, [-0.8, -0.4, 0.05, 0.45, 0.75].map((t, i) => {
    const k = [0.6, 0.93, 1, 0.9, 0.66][i];
    return [HEAD_C[0] + t * 0.1, HEAD_C[1] + (t > 0.4 ? -0.008 : 0), 0, 0.095 * k, 0.108 * k];
  }), 8, R.head, { capA: 0.025, capB: 0.022 });
  loft(head, [[HEAD_C[0] + 0.05, HEAD_C[1] - 0.035, 0, 0.05, 0.056], [HEAD_C[0] + 0.09, HEAD_C[1] - 0.04, 0, 0.042, 0.05],
    [HEAD_C[0] + 0.114, HEAD_C[1] - 0.038, 0, 0.03, 0.035]], 8, R.muz, { capB: 0.012 });

  const ears = [1, -1].map((s) => {
    const g = G();
    const F = [HEAD_C[0] + 0.025, HEAD_C[1] + 0.07, s * 0.04], B = [HEAD_C[0] - 0.045, HEAD_C[1] + 0.07, s * 0.035];
    const O = [HEAD_C[0] - 0.01, HEAD_C[1] + 0.045, s * 0.098], A = [HEAD_C[0] - 0.018, HEAD_C[1] + 0.17, s * 0.082];
    const w = s > 0 ? (p) => p : (p) => [p[0], p[2], p[1]];
    flat(g, R.ear, w([F, O, A]), w([[0.55, 0.98], [0.97, 0.98], [0.76, 0.04]]));
    flat(g, R.ear, w([O, B, A]), w([[0.03, 0.98], [0.45, 0.98], [0.24, 0.04]]));
    flat(g, R.ear, w([B, F, A]), w([[0.03, 0.98], [0.45, 0.98], [0.24, 0.04]]));
    return { g, piv: mul(add(add(F, B), O), 1 / 3) };
  });

  const tail = TAIL_PTS.slice(0, -1).map((a, i) => {
    const b = TAIL_PTS[i + 1], m = mul(add(a, b), 0.5), g = G(), rr = Math.max(a[3], b[3]) * 1.18;
    const back = add(a, mul(sub(a, b), 0.35));
    loft(g, [[...back, a[3] * 0.9, a[3] * 0.9], [...a.slice(0, 3), a[3] * 1.12, a[3] * 1.12], [m[0], m[1], 0, rr, rr], [...b.slice(0, 3), b[3], b[3]]],
      6, R.tail, { v0: i / 5, v1: (i + 1) / 5 - 0.01, spike: 0.35, seed: i * 3, capB: i === 4 ? 0.03 : 0 });
    return g;
  });

  return { torso, legs, head, ears, tail };
}

// The painted sheet and the vertex data are plain data, so they're made once and shared. GPU
// objects are not: each scene builds its own, because switching scenes disposes the old one's.
let shared = null;

// Builds the cat's scene graph. Facing +z like the player avatars, so root.rotation.y = heading.
// The scene supplies the material, so the cat matches however that scene is drawn.
function createCatModel(scale, makeMaterial) {
  if (!shared) shared = { parts: buildParts(), sheet: paintSheet() };
  const { parts } = shared;
  const mat = makeMaterial(shared.sheet);
  const mesh = (g, piv = [0, 0, 0]) => {
    const p = g.p.map((x, i) => x - piv[i % 3]);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(g.n, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(g.u, 2));
    geo.computeBoundingSphere();
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = true;
    m.receiveShadow = true;
    return m;
  };
  const at = (parent, pos) => { const gp = new THREE.Group(); gp.position.set(...pos); parent.add(gp); return gp; };

  const root = new THREE.Group();
  const model = at(root, [0, 0, 0]);
  model.rotation.y = -Math.PI / 2; // model faces +x, the room's avatars face +z
  model.scale.setScalar(scale);
  const hip = at(model, HIP);
  const body = at(hip, mul(HIP, -1));

  const torso = at(body, TORSO_C);
  torso.add(mesh(parts.torso, TORSO_C));
  const legs = parts.legs.map((l) => {
    const gp = at(body, l.piv);
    gp.add(mesh(l.g, l.piv));
    gp.userData = { front: l.front, side: l.side };
    return gp;
  });
  const head = at(body, NECK);
  head.scale.setScalar(1.14);
  head.add(mesh(parts.head, NECK));
  const ears = parts.ears.map((e) => {
    const gp = at(head, sub(e.piv, NECK));
    gp.add(mesh(e.g, e.piv));
    return gp;
  });
  const tail = [];
  let parent = body, prev = [0, 0, 0];
  parts.tail.forEach((g, i) => {
    const p = TAIL_PTS[i].slice(0, 3);
    const gp = at(parent, sub(p, prev));
    gp.add(mesh(g, p));
    tail.push(gp);
    parent = gp;
    prev = p;
  });
  return { root, hip, torso, legs, head, ears, tail };
}

// ---------------------------------------------------------------------------
// AI

export const CAT_R = 0.3;     // collision radius on the floor
const WALK = 1.2;
const TROT = 2.6;
const RUN = 4.4;              // a little slower than a player, so a determined player can catch up
const GRAVITY = -20;

const damp = (rate, dt) => 1 - Math.exp(-rate * dt);
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const rand = (a, b) => a + Math.random() * (b - a);
const pick = (weights) => {
  let r = Math.random() * weights.reduce((s, [, w]) => s + w, 0);
  for (const [k, w] of weights) if ((r -= w) <= 0) return k;
  return weights[0][0];
};

export class Cat {
  constructor(world) {
    this.world = world;
    this.room = world.room;
    this.m = createCatModel(world.catScale(), (sheet) => world.catMaterial(sheet));
    world.scene.add(this.m.root);
    this.shadow = world.groundShadow(0.75);

    const start = this.randomSpot({ x: 1.5, z: -1.2 }, 0.3);
    this.pos = new THREE.Vector3(start.x, 0, start.z);
    this.vel = new THREE.Vector3();
    this.vy = 0;
    this.facing = -0.6;
    this.grounded = true;

    this.state = 'sit';
    this.timer = 2;
    this.target = null;       // {x, z} to walk to
    this.speed = 0;           // cruise speed for the current state
    this.focus = null;        // player the cat is paying attention to
    this.lookAt = null;       // world point the head turns toward
    this.cooldown = 0;        // keeps it from visiting players right after a scare
    this.progress = { best: Infinity, t: 0 };
    this.batCooldown = 0;
    this.lastStartle = -99;
    this.pending = [];        // delayed reactions: [{t, fn}]

    // Animation state
    this.sit = 1;
    this.lie = 0;
    this.gait = 0;
    this.bat = 0;
    this.twitch = 0;
    this.annoyed = 0;
    this.t = Math.random() * 10;
    this.glance = { yaw: 0, t: 0 };
    this.zz = 0;
  }

  // Carries on from the cat of the scene being switched away from.
  adopt(old) {
    this.pos.copy(old.pos);
    this.pos.y = 0;
    this.world.resolve(this.pos, CAT_R);
    this.facing = old.facing;
    this.setState('sit', rand(1, 3));
  }

  // --- reactions the world reports ---------------------------------------

  onPlayerJump(p) {
    const d = this.distTo(p.pos);
    if (d < 2.2 && this.state !== 'flee') this.startle(p.pos);
  }

  onPlayerEmote(p, emoji) {
    if (this.state === 'flee' || this.distTo(p.pos) > 5) return;
    if (emoji === '❤️' || emoji === '👋') {
      this.later(0.5, () => {
        if (this.state === 'flee' || !this.alive(p)) return;
        if (emoji === '❤️') this.world.spawnEmote(this.anchor(), '❤️', 1.3);
        this.cooldown = 0;
        this.approach(p);
      });
    } else {
      this.lookAt = p.pos;
    }
  }

  // --- helpers ------------------------------------------------------------

  anchor() {
    return { root: this.m.root, alive: () => true };
  }

  alive(p) {
    return this.world.players.get(p.id) === p && !p.leaving;
  }

  distTo(v) {
    return Math.hypot(v.x - this.pos.x, v.z - this.pos.z);
  }

  later(t, fn) {
    this.pending.push({ t, fn });
  }

  setState(state, timer, target = null, speed = 0) {
    this.state = state;
    this.timer = timer;
    this.target = target;
    this.speed = speed;
    this.progress = { best: Infinity, t: 0 };
  }

  // A random spot on the floor that isn't inside furniture.
  randomSpot(near, radius) {
    const { minX, maxX, minZ, maxZ } = this.room;
    for (let i = 0; i < 30; i++) {
      const x = near ? near.x + rand(-radius, radius) : rand(minX + 0.8, maxX - 0.8);
      const z = near ? near.z + rand(-radius, radius) : rand(minZ + 0.8, maxZ - 0.8);
      const p = { x: Math.max(minX + 0.6, Math.min(maxX - 0.6, x)), z: Math.max(minZ + 0.6, Math.min(maxZ - 0.6, z)) };
      if (this.world.colliders.every((c) => !this.world.overlaps(c, p, CAT_R + 0.25))) return p;
    }
    return near ? this.randomSpot() : { x: 0, z: 1 };
  }

  // --- behaviours ----------------------------------------------------------

  // Picks what to do next once the current behaviour runs out.
  decide(players) {
    const ball = this.world.ball;
    const ballNear = this.distTo(ball.pos) < 7;
    const options = [['wander', 3], ['sit', 1.5], ['nap', players.length ? 0.8 : 1.6]];
    if (ballNear) options.push(['play', 1.4]);
    if (players.length && this.cooldown <= 0) options.push(['approach', 3]);
    switch (pick(options)) {
      case 'wander':
        this.setState('wander', 12, this.randomSpot(Math.random() < 0.6 ? this.pos : null, 4.5), Math.random() < 0.2 ? TROT : WALK);
        break;
      case 'sit':
        this.setState('sit', rand(2, 5));
        break;
      case 'nap': {
        const spots = this.world.catNapSpots();
        const spot = spots.length ? spots[Math.floor(Math.random() * spots.length)] : null;
        this.setState('to-nap', 15, spot ? this.randomSpot({ x: spot[0], z: spot[1] }, 0.5) : this.randomSpot(), WALK);
        break;
      }
      case 'play':
        this.setState('play', rand(6, 11), null, TROT);
        break;
      case 'approach':
        this.approach(players[Math.floor(Math.random() * players.length)]);
        break;
    }
  }

  approach(p) {
    this.focus = p;
    this.setState('approach', 10, null, WALK);
  }

  startle(from) {
    const away = new THREE.Vector3(this.pos.x - from.x, 0, this.pos.z - from.z);
    if (away.lengthSq() < 1e-4) away.set(Math.random() - 0.5, 0, Math.random() - 0.5);
    away.normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), rand(-0.5, 0.5));
    const { minX, maxX, minZ, maxZ } = this.room;
    const target = {
      x: Math.max(minX + 0.6, Math.min(maxX - 0.6, this.pos.x + away.x * 4)),
      z: Math.max(minZ + 0.6, Math.min(maxZ - 0.6, this.pos.z + away.z * 4)),
    };
    this.setState('flee', rand(1.2, 1.8), target, RUN);
    this.focus = null;
    this.cooldown = 7;
    this.annoyed = 1;
    if (this.grounded) { this.vy = 4; this.grounded = false; }
    this.vel.addScaledVector(away, 2.5);
    if (this.t - this.lastStartle > 5 && Math.random() < 0.7) this.world.spawnEmote(this.anchor(), '😮', 1.3);
    this.lastStartle = this.t;
  }

  update(dt, players) {
    this.t += dt;
    this.timer -= dt;
    this.cooldown -= dt;
    this.batCooldown -= dt;
    for (let i = this.pending.length - 1; i >= 0; i--) {
      if ((this.pending[i].t -= dt) <= 0) this.pending.splice(i, 1)[0].fn();
    }
    if (this.focus && !this.alive(this.focus)) this.focus = null;

    // Startled by anyone rushing at it.
    if (this.state !== 'flee') {
      for (const p of players) {
        const dx = this.pos.x - p.pos.x, dz = this.pos.z - p.pos.z, d = Math.hypot(dx, dz);
        const closing = d > 1e-3 ? (p.vel.x * dx + p.vel.z * dz) / d : 0;
        if (d < 1.6 && closing > 3.2) { this.startle(p.pos); break; }
      }
    }

    this.think(dt, players);
    this.move(dt, players);
    this.animate(dt);
  }

  think(dt, players) {
    const ball = this.world.ball;
    switch (this.state) {
      case 'sit':
      case 'groom':
        if (this.timer <= 0) this.decide(players);
        break;

      case 'wander':
      case 'to-nap':
      case 'flee':
        if (this.target && this.distTo(this.target) < 0.25) {
          if (this.state === 'to-nap') {
            this.setState('nap', rand(12, 22));
            this.zz = 1.5;
          } else {
            this.setState('sit', this.state === 'flee' ? rand(2, 3.5) : rand(1.5, 4));
          }
        } else if (this.timer <= 0 || this.stuck(dt)) {
          this.setState('sit', rand(1, 2.5));
        }
        break;

      case 'approach': {
        const p = this.focus;
        if (!p || this.timer <= 0) { this.setState('sit', 2); break; }
        const d = this.distTo(p.pos);
        // Aim for a spot just in front of them, on the side the cat is coming from.
        const k = d > 1e-3 ? 1.05 / d : 0;
        this.target = { x: p.pos.x + (this.pos.x - p.pos.x) * k, z: p.pos.z + (this.pos.z - p.pos.z) * k };
        this.speed = d > 5 ? TROT : WALK;
        this.lookAt = p.pos;
        if (d < 1.35) {
          this.setState('sit', rand(4, 7));
          this.lookAt = p.pos;
          if (Math.random() < 0.6) this.world.spawnEmote(this.anchor(), '❤️', 1.3);
          this.cooldown = rand(8, 14);
        } else if (this.stuck(dt)) {
          this.setState('sit', 1.5);
        }
        break;
      }

      case 'play': {
        const d = this.distTo(ball.pos);
        this.lookAt = ball.pos;
        if (this.timer <= 0 || d > 12) { this.setState('sit', rand(2, 4)); this.lookAt = ball.pos; break; }
        // Stalk slowly when the ball is still, pounce when it rolls.
        const rolling = Math.hypot(ball.vel.x, ball.vel.z) > 0.8;
        this.target = { x: ball.pos.x, z: ball.pos.z };
        this.speed = rolling ? RUN * 0.85 : (d > 2 ? TROT : WALK * 0.8);
        const reach = CAT_R + 0.45 + 0.2;
        if (d < reach && this.batCooldown <= 0 && ball.pos.y < 1) {
          // Swat it with a front paw.
          const dir = new THREE.Vector3(ball.pos.x - this.pos.x, 0, ball.pos.z - this.pos.z).normalize()
            .applyAxisAngle(new THREE.Vector3(0, 1, 0), rand(-0.6, 0.6));
          ball.vel.addScaledVector(dir, rand(3.5, 6));
          ball.vel.y += rand(1, 3);
          this.batCooldown = rand(0.7, 1.4);
          this.bat = 1;
          this.facing = Math.atan2(dir.x, dir.z);
        }
        break;
      }

      case 'nap':
        this.zz -= dt;
        if (this.zz <= 0) { this.world.spawnEmote(this.anchor(), '💤', 0.9); this.zz = rand(3, 4.5); }
        if (this.timer <= 0) { this.setState('groom', rand(2, 3.5)); break; }
        for (const p of players) {
          if (this.distTo(p.pos) < 1.1) { this.setState('sit', rand(2, 4)); this.lookAt = p.pos; break; }
        }
        break;
    }

    // Idle head: track whoever it's interested in, otherwise glance around.
    if (this.state === 'sit' && !this.lookAt) {
      let near = null, best = 5;
      for (const p of players) { const d = this.distTo(p.pos); if (d < best) { best = d; near = p; } }
      if (near) this.lookAt = near.pos;
    }
  }

  stuck(dt) {
    if (!this.target) return false;
    const d = this.distTo(this.target);
    if (d < this.progress.best - 0.1) { this.progress.best = d; this.progress.t = 0; return false; }
    this.progress.t += dt;
    return this.progress.t > 1.2;
  }

  move(dt, players) {
    const moving = this.target && ['wander', 'to-nap', 'flee', 'approach', 'play'].includes(this.state);
    const want = new THREE.Vector3();
    if (moving) {
      const dx = this.target.x - this.pos.x, dz = this.target.z - this.pos.z, d = Math.hypot(dx, dz);
      if (d > 0.05) want.set(dx / d, 0, dz / d).multiplyScalar(this.speed * Math.min(1, d / 0.7));
      // Cats don't strafe: turn first, then go.
      const heading = Math.atan2(dx, dz);
      const off = Math.abs(wrapAngle(heading - this.facing));
      want.multiplyScalar(Math.max(0, 1 - off / 1.6));
      this.facing += wrapAngle(heading - this.facing) * damp(this.state === 'flee' ? 14 : 7, dt);
    }
    const accel = this.state === 'flee' ? 10 : 5;
    this.vel.lerp(want, damp(accel, dt));
    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.z * dt;

    this.vy += GRAVITY * dt;
    this.pos.y += this.vy * dt;
    if (this.pos.y <= 0) { this.pos.y = 0; this.vy = 0; this.grounded = true; }

    // Players shove the cat aside rather than the other way round.
    for (const p of players) {
      if (Math.abs(p.pos.y - this.pos.y) > 0.9) continue;
      const dx = this.pos.x - p.pos.x, dz = this.pos.z - p.pos.z, d = Math.hypot(dx, dz), reach = CAT_R + 0.4;
      if (d < reach && d > 1e-6) {
        this.pos.x += (dx / d) * (reach - d);
        this.pos.z += (dz / d) * (reach - d);
      }
    }
    this.world.resolve(this.pos, CAT_R);

    // Turn the whole body toward something interesting only when it's well behind the head.
    if (!moving && this.lookAt && this.state !== 'nap') {
      const yaw = Math.atan2(this.lookAt.x - this.pos.x, this.lookAt.z - this.pos.z);
      const off = wrapAngle(yaw - this.facing);
      if (Math.abs(off) > 1.1) this.facing += off * damp(2.5, dt);
    }
  }

  animate(dt) {
    const m = this.m;
    const t = this.t;
    const speed = Math.hypot(this.vel.x, this.vel.z);
    const stride = Math.min(1, speed / WALK);

    // Pose blends: sitting, lying down (nap), standing.
    const sitting = ['sit', 'groom'].includes(this.state) && speed < 0.3;
    const lying = this.state === 'nap';
    this.sit += ((sitting ? 1 : 0) - this.sit) * damp(5, dt);
    this.lie += ((lying ? 1 : 0) - this.lie) * damp(3, dt);
    const stand = Math.max(0, 1 - this.sit - this.lie);
    const sit = this.sit * (1 - this.lie);
    const lie = this.lie;

    // Gait: a diagonal walk, switching to a bounding run at speed.
    this.gait += speed * dt * 7.5;
    const run = Math.min(1, Math.max(0, (speed - TROT) / (RUN - TROT)));
    const amp = (0.45 + 0.25 * run) * stride * stand;
    const bob = Math.abs(Math.sin(this.gait)) * 0.012 * stride * stand + run * Math.abs(Math.sin(this.gait)) * 0.02;

    m.hip.position.y = HIP[1] - 0.05 * sit - 0.14 * lie + bob;
    m.hip.rotation.z = 0.32 * sit + run * 0.08 * Math.sin(this.gait);
    m.root.position.set(this.pos.x, this.pos.y, this.pos.z);
    m.root.rotation.y = this.facing;
    if (this.shadow) {
      this.shadow.position.set(this.pos.x, 0.02, this.pos.z);
      this.shadow.scale.setScalar(0.75 * Math.max(0.5, 1 - this.pos.y * 0.6));
    }

    this.bat = Math.max(0, this.bat - dt * 3);
    for (const leg of m.legs) {
      const { front, side } = leg.userData;
      const walkPh = (front ? 0 : Math.PI) + (side > 0 ? 0 : Math.PI);
      const runPh = (front ? 0 : Math.PI) + (side > 0 ? 0 : 0.35);
      const ph = walkPh * (1 - run) + runPh * run;
      let rz = Math.sin(this.gait + ph) * amp;
      if (front) rz += -0.32 * sit + 1.45 * lie;
      else rz += 1.25 * sit + 1.4 * lie;
      if (front && side < 0 && this.bat > 0) rz += Math.sin(this.bat * Math.PI) * 1.3;
      if (front && side > 0 && this.state === 'groom') rz += 0.9 + 0.25 * Math.sin(t * 9);
      leg.rotation.z = rz;
    }

    // Head: turn toward lookAt, else idle glances.
    let yaw = 0;
    if (this.lookAt) {
      const want = Math.atan2(this.lookAt.x - this.pos.x, this.lookAt.z - this.pos.z);
      yaw = Math.max(-1.0, Math.min(1.0, wrapAngle(want - this.facing)));
      if (Math.abs(wrapAngle(want - this.facing)) > 2.4 && this.state !== 'sit') this.lookAt = null;
    } else {
      this.glance.t -= dt;
      if (this.glance.t <= 0) { this.glance.yaw = Math.random() < 0.4 ? 0 : rand(-0.8, 0.8); this.glance.t = rand(1.2, 3.5); }
      yaw = this.glance.yaw * (1 - stand * stride);
    }
    if (!sitting && this.state !== 'play' && this.state !== 'approach') this.lookAt = null;
    // The model faces +x, so turning the head left/right is rotation about the model's y.
    m.head.rotation.y += (yaw * (1 - lie) - m.head.rotation.y) * damp(6, dt);
    const groom = this.state === 'groom' ? 0.5 + 0.15 * Math.sin(t * 9) : 0;
    m.head.rotation.z = -0.25 * sit - 0.35 * lie * (0.9 + 0.1 * Math.sin(t * 1.3)) - groom + 0.05 * Math.sin(t * 0.53) * stand;
    m.head.rotation.x = 0.06 * Math.sin(t * 0.53) * (1 - lie);

    // Breathing.
    const br = lie ? 1.3 : 2.4;
    m.torso.scale.set(1, 1 + 0.015 * Math.sin(t * br), 1 + 0.012 * Math.sin(t * br));

    // Tail: up when walking, down and around when sitting, curled when napping, lashing when annoyed.
    this.annoyed = Math.max(0, this.annoyed - dt * 0.25);
    const lash = this.annoyed * 0.35;
    m.tail.forEach((g, i) => {
      const k = i / (m.tail.length - 1);
      const sway = (0.22 + lash) * Math.sin(t * (1.25 + this.annoyed * 4) - i * 0.6) * (1 - lie * 0.8);
      g.rotation.y = sway + (0.35 * sit + 0.55 * lie) * (0.4 + k);
      g.rotation.z = (i === 0 ? -0.35 * stand * stride + 1.1 * sit + 1.35 * lie : 0.12 * stand * stride * k - 0.1 * lie)
        + 0.06 * Math.sin(t * 0.8 - i * 0.5);
    });

    // Ears: occasional twitch, pinned back while fleeing.
    this.twitch = Math.max(0, this.twitch - dt * 4);
    if (Math.random() < dt * 0.25) this.twitch = 1;
    const pin = this.state === 'flee' ? 0.6 : 0;
    m.ears[0].rotation.x = 0.3 * Math.sin(this.twitch * Math.PI) + pin;
    m.ears[1].rotation.x = -0.15 * Math.sin(this.twitch * Math.PI) - pin;
  }
}
