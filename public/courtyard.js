// The night courtyard: a present-day stone courtyard drawn the way late PlayStation games drew
// their rooms (after the Vagrant Story pattern in patterns-garden):
//
//   - a low-resolution frame (240 lines), enlarged by whole pixels;
//   - vertices snapped to whole pixels (the wobble) and affine texture mapping (the warp);
//   - small 64×64 tiles with 16-colour palettes in 15-bit colour, sampled nearest-neighbour;
//   - light baked into vertex colours (pools under lamps, dark corners, blocky shadows);
//   - rigid low-poly people with painted faces, lit per vertex;
//   - depth fog, then 15-bit output with a 4×4 ordered dither.
//
// Everything is painted in code: no image assets to ship. The simulation (players, ball,
// camera) comes from World; this file only builds and draws the place.

import * as THREE from 'three';
import { World, OVERLAY_LAYER, canvasTexture, seeded, damp } from './world.js';
import { CharacterSchema, buildMesh, paint, textureRGBA } from './vagrant/character.js';

const LINES = 240; // vertical resolution of the console frame
const BG = new THREE.Color(8 / 255, 8 / 255, 12 / 255);
const FOG = [13 / 255, 12 / 255, 18 / 255];
const WALL_H = 9;

// Light, shared by the bake (static geometry) and the shader (people, ball).
const AMB_SKY = [0.15, 0.16, 0.22];
const AMB_GROUND = [0.09, 0.085, 0.085];
const MOON_DIR = new THREE.Vector3(0.32, 0.84, 0.44).normalize();
const MOON = [0.3, 0.36, 0.52];
const LAMPS = [[-6.8, 3.4], [6.6, -1.6]];
const LIGHTS = [
  ...LAMPS.map(([x, z]) => ({ pos: [x, 3.45, z], col: [1.0, 0.72, 0.44], i: 1.55, range: 10 })),
  { pos: [-4.4, 1.5, -5.9], col: [1.0, 0.8, 0.52], i: 1.0, range: 7 },   // shop window
  { pos: [7.55, 2.7, -6.6], col: [0.95, 0.86, 0.62], i: 1.0, range: 6 },  // lamp over the door
  { pos: [-9.2, 2.3, -2.6], col: [1.0, 0.78, 0.5], i: 0.6, range: 4.5 },  // lit transom, left
];

// ---------------------------------------------------------------------------
// Painter: 64×64 tiles, painted as lightness plus a ramp index per texel, then reduced to at
// most 15 colours (index 0 transparent) on the 15-bit lattice with an ordered dither.

const q5 = (v) => (Math.round((Math.max(0, Math.min(255, v)) / 255) * 31) * 255) / 31;
const BAYER = [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]].map((r) => r.map((b) => (b + 0.5) / 16 - 0.5));

function ramp(stops, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = (i / (n - 1)) * (stops.length - 1);
    const k = Math.min(Math.floor(t), stops.length - 2);
    const f = t - k;
    out.push(stops[k].map((c, j) => q5(c + (stops[k + 1][j] - c) * f)));
  }
  return out;
}

const CLEAR = 255;

class Tile {
  constructor(seed, n = 64) {
    this.n = n;
    this.rnd = seeded(seed * 7919 + 13);
    this.L = new Float32Array(n * n).fill(0.5);
    this.layer = new Uint8Array(n * n);
  }
  idx(x, y) {
    const n = this.n;
    return ((((y | 0) % n) + n) % n) * n + ((((x | 0) % n) + n) % n);
  }
  get(x, y) { return this.L[this.idx(x, y)]; }
  set(x, y, v, layer) {
    const i = this.idx(x, y);
    this.L[i] = v;
    if (layer !== undefined) this.layer[i] = layer;
  }
  add(x, y, dv) { this.L[this.idx(x, y)] += dv; }
  each(fn) {
    for (let y = 0; y < this.n; y++) for (let x = 0; x < this.n; x++) fn(x, y, y * this.n + x);
  }
  // Value noise that wraps on the tile, so every tile repeats without a seam.
  noise(period) {
    const p = period;
    const g = Array.from({ length: p * p }, () => this.rnd());
    const at = (i, j) => g[(((j % p) + p) % p) * p + (((i % p) + p) % p)];
    const n = this.n;
    return (x, y) => {
      const fx = (x / n) * p;
      const fy = (y / n) * p;
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      let tx = fx - x0;
      let ty = fy - y0;
      tx = tx * tx * (3 - 2 * tx);
      ty = ty * ty * (3 - 2 * ty);
      const a = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * tx;
      const b = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * tx;
      return a + (b - a) * ty;
    };
  }
  fbm(periods, gains) {
    const ns = periods.map((p) => this.noise(p));
    return (x, y) => ns.reduce((s, f, i) => s + (f(x, y) - 0.5) * gains[i], 0);
  }
  crack(dv = -0.22, len = 10 + this.rnd() * 14) {
    let x = this.rnd() * this.n;
    let y = this.rnd() * this.n;
    let a = this.rnd() * Math.PI * 2;
    for (let k = 0; k < len; k++) {
      this.add(x, y, dv);
      a += (this.rnd() - 0.5) * 1.2;
      x += Math.cos(a);
      y += Math.sin(a);
    }
  }
  drip(x, y, len, dv) {
    for (let k = 0; k < len; k++) {
      this.add(x, y + k, dv * (1 - k / len));
      if (this.rnd() < 0.12) x += this.rnd() < 0.5 ? -1 : 1;
    }
  }
  texture(ramps, repeat = true) {
    const n = this.n;
    const c = document.createElement('canvas');
    c.width = c.height = n;
    const g = c.getContext('2d');
    const img = g.createImageData(n, n);
    this.each((x, y, i) => {
      const o = i * 4;
      if (this.layer[i] === CLEAR) { img.data[o + 3] = 0; return; }
      const r = ramps[this.layer[i]] || ramps[0];
      const k = r.length;
      const v = Math.max(0, Math.min(1, this.L[i])) * (k - 1) + BAYER[y & 3][x & 3] * 0.85;
      const col = r[Math.max(0, Math.min(k - 1, Math.round(v)))];
      img.data[o] = col[0];
      img.data[o + 1] = col[1];
      img.data[o + 2] = col[2];
      img.data[o + 3] = 255;
    });
    g.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.NoColorSpace; // the shaders work in display values, as the console did
    tex.magFilter = tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    if (repeat) tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    return tex;
  }
}

// Joints drawn as a dark line with a lit edge after it, the way the console's textures read.
function blocks(t, bw, bh, offset, toneLo, toneHi, g) {
  for (let r = 0; r < t.n / bh; r++) {
    const shift = (r % 2) * offset;
    for (let b = 0; b < t.n / bw; b++) {
      const tone = toneLo + t.rnd() * (toneHi - toneLo);
      for (let ly = 0; ly < bh; ly++) {
        for (let lx = 0; lx < bw; lx++) {
          const x = b * bw + lx + shift;
          const y = r * bh + ly;
          let v = tone + g(x, y);
          if (lx === 0 || ly === 0) v = 0.06;
          else if (lx === 1 || ly === 1) v += 0.14;
          else if (lx === bw - 1 || ly === bh - 1) v -= 0.08;
          t.set(x, y, v);
        }
      }
    }
  }
}

const PAINT = {
  flagstones(seed) {
    const t = new Tile(seed);
    const g = t.fbm([4, 8, 16], [0.12, 0.08, 0.05]);
    for (let r = 0; r < 4; r++) {
      const xs = [0];
      while (64 - xs[xs.length - 1] > 30) xs.push(xs[xs.length - 1] + 12 + Math.floor(t.rnd() * 14));
      const off = Math.floor(t.rnd() * 64);
      xs.forEach((x0, s) => {
        const x1 = s + 1 < xs.length ? xs[s + 1] : 64;
        const tone = 0.36 + t.rnd() * 0.2;
        for (let y = r * 16; y < r * 16 + 16; y++) {
          for (let x = x0; x < x1; x++) {
            const lx = x - x0;
            const ly = y - r * 16;
            let v = tone + g(x + off, y);
            if (lx === 0 || ly === 0) v = 0.05;
            else if (lx === 1 || ly === 1) v += 0.12;
            else if (lx === x1 - x0 - 1 || ly === 15) v -= 0.07;
            t.set(x + off, y, v);
          }
        }
      });
    }
    for (let i = 0; i < 4; i++) t.crack(-0.18);
    for (let i = 0; i < 70; i++) {
      const x = Math.floor(t.rnd() * 64);
      const y = Math.floor(t.rnd() * 64);
      if (t.get(x, y) < 0.12 || t.get(x + 1, y) < 0.12) for (const [dx, dy] of [[0, 0], [1, 0], [0, 1]]) t.set(x + dx, y + dy, 0.3 + t.rnd() * 0.6, 1);
    }
    const grime = t.fbm([2, 4], [0.25, 0.12]);
    t.each((x, y, i) => { t.L[i] += grime(x, y); });
    return t.texture([ramp([[26, 24, 22], [70, 64, 57], [124, 114, 100], [162, 150, 130]], 12), ramp([[30, 36, 24], [66, 74, 44]], 3)]);
  },

  gravel(seed) {
    const t = new Tile(seed);
    const g = t.fbm([4, 8], [0.2, 0.1]);
    for (let y = 0; y < 64; y += 2) {
      for (let x = 0; x < 64; x += 2) {
        const v = 0.3 + t.rnd() * 0.5 + g(x, y);
        const ox = t.rnd() < 0.5 ? 1 : 0;
        t.set(x + ox, y, v + 0.1);
        t.set(x + ox + 1, y, v);
        t.set(x + ox, y + 1, v - 0.05);
        t.set(x + ox + 1, y + 1, v - 0.18);
      }
    }
    return t.texture([ramp([[28, 25, 22], [74, 66, 56], [124, 114, 98], [156, 146, 126]], 14)]);
  },

  plaster(seed) {
    const t = new Tile(seed);
    const g = t.fbm([4, 8, 16, 32], [0.12, 0.08, 0.05, 0.04]);
    t.each((x, y, i) => { t.L[i] = 0.58 + g(x, y); });
    for (let i = 0; i < 7; i++) t.drip(Math.floor(t.rnd() * 64), Math.floor(t.rnd() * 20), 18 + t.rnd() * 30, -0.16);
    for (let i = 0; i < 3; i++) t.crack(-0.2);
    // Broad damp stains, soft-edged.
    const stain = t.noise(4);
    t.each((x, y, i) => { const d = stain(x, y); if (d > 0.62) t.L[i] -= (d - 0.62) * 0.9; });
    return t.texture([ramp([[42, 37, 33], [96, 86, 73], [146, 133, 112], [180, 168, 145]], 15)]);
  },

  ashlar(seed) {
    const t = new Tile(seed);
    blocks(t, 32, 16, 16, 0.38, 0.58, t.fbm([8, 16, 32], [0.1, 0.07, 0.05]));
    for (let i = 0; i < 40; i++) {
      const x = t.rnd() * 64;
      const y = t.rnd() * 64;
      if (t.get(x, y) < 0.1) t.add(x + 1, y + 1, -0.18);
    }
    for (let i = 0; i < 3; i++) t.crack(-0.16);
    for (let i = 0; i < 4; i++) t.drip(Math.floor(t.rnd() * 64), 0, 30 + t.rnd() * 30, -0.1);
    return t.texture([ramp([[30, 28, 26], [76, 70, 62], [120, 112, 98], [156, 148, 130]], 13), ramp([[34, 40, 28], [62, 70, 46]], 2)]);
  },

  brick(seed) {
    const t = new Tile(seed);
    const g = t.fbm([8, 16, 32], [0.1, 0.06, 0.06]);
    for (let r = 0; r < 8; r++) {
      for (let b = 0; b < 4; b++) {
        const tone = 0.3 + t.rnd() * 0.35;
        for (let ly = 0; ly < 8; ly++) {
          for (let lx = 0; lx < 16; lx++) {
            const x = b * 16 + lx + (r % 2) * 8;
            const y = r * 8 + ly;
            if (lx === 0 || ly === 0) t.set(x, y, 0.35 + t.rnd() * 0.3, 1);
            else t.set(x, y, tone + g(x, y) + (ly === 1 ? 0.15 : ly === 7 ? -0.12 : 0), 0);
          }
        }
      }
    }
    const grime = t.fbm([2, 4], [0.22, 0.12]);
    t.each((x, y, i) => { t.L[i] += grime(x, y); });
    for (let i = 0; i < 5; i++) t.drip(Math.floor(t.rnd() * 64), Math.floor(t.rnd() * 30), 20 + t.rnd() * 30, -0.14);
    return t.texture([ramp([[34, 23, 19], [76, 50, 40], [110, 78, 62], [136, 104, 86]], 11), ramp([[54, 50, 46], [106, 98, 88]], 4)]);
  },

  planks(seed, horizontal = false, stops = [[24, 16, 11], [62, 41, 27], [104, 72, 48], [134, 100, 68]]) {
    const t = new Tile(seed);
    const g = t.fbm([4, 16], [0.08, 0.06]);
    const wobble = t.noise(4);
    t.each((x, y, i) => {
      const [a, b] = horizontal ? [y, x] : [x, y];
      const plank = Math.floor(a / 8);
      const la = a % 8;
      let v = 0.45 + ((plank * 37) % 7) * 0.025 + Math.sin(b * 0.45 + wobble(x, y) * 9 + plank * 2) * 0.07 + g(x, y);
      if (la === 0) v = 0.04;
      else if (la === 1) v += 0.1;
      t.L[i] = v;
    });
    for (let i = 0; i < 6; i++) {
      const a = Math.floor(t.rnd() * 8) * 8 + 4;
      const b = Math.floor(t.rnd() * 64);
      if (horizontal) t.set(b, a, 0.05); else t.set(a, b, 0.05);
    }
    for (let i = 0; i < 3; i++) t.drip(Math.floor(t.rnd() * 64), Math.floor(t.rnd() * 64), 20, -0.12);
    return t.texture([ramp(stops, 15)]);
  },

  garage(seed) {
    const t = new Tile(seed);
    const g = t.fbm([8, 32], [0.1, 0.05]);
    t.each((x, y, i) => {
      const r = y % 4;
      t.L[i] = (r === 0 ? 0.12 : r === 1 ? 0.7 : 0.5) + g(x, y);
    });
    for (let i = 0; i < 6; i++) {
      let x = Math.floor(t.rnd() * 64);
      const y0 = Math.floor(t.rnd() * 40);
      const len = 10 + t.rnd() * 20;
      for (let k = 0; k < len; k++) {
        t.set(x, y0 + k, 0.3 + t.rnd() * 0.6 * (1 - k / len), 1);
        if (t.rnd() < 0.1) x += 1;
      }
    }
    return t.texture([ramp([[28, 32, 32], [72, 80, 77], [118, 124, 114], [146, 152, 140]], 12), ramp([[64, 36, 22], [112, 66, 38], [140, 96, 60]], 3)]);
  },

  // A whole window (the quad maps the tile once): frame, mullions, glass, maybe a curtain.
  window(seed, lit) {
    const t = new Tile(seed);
    const g = t.fbm([4, 8], [0.1, 0.06]);
    const curtain = t.rnd() < 0.6;
    const curtainSide = t.rnd() < 0.5;
    t.each((x, y, i) => {
      const frame = x < 4 || x > 59 || y < 4 || y > 59 || (x >= 30 && x <= 33) || (y >= 26 && y <= 28);
      if (frame) {
        t.L[i] = 0.45 + g(x, y) + (x === 4 || y === 4 ? 0.2 : 0);
        t.layer[i] = 1;
        return;
      }
      let v;
      if (lit) {
        v = 0.55 + (y / 64) * 0.3 + g(x, y);
        const cx = curtainSide ? x : 63 - x;
        if (curtain && cx < 14) v = 0.3 + Math.sin(cx * 1.4) * 0.12 + g(x, y);
      } else {
        v = 0.28 + g(x, y) * 1.5;
        const d = x - y * 0.8;
        if (d > 6 && d < 14) v += 0.3;
        if (d > 18 && d < 20) v += 0.2;
      }
      t.L[i] = v;
    });
    const glass = lit
      ? ramp([[96, 62, 30], [190, 140, 74], [242, 204, 136], [255, 236, 188]], 11)
      : ramp([[10, 12, 18], [32, 38, 50], [66, 76, 90], [104, 114, 124]], 11);
    return t.texture([glass, ramp([[22, 19, 17], [64, 56, 48], [98, 88, 74]], 4)], false);
  },

  // A lit shop window: shelves of goods seen through the glass.
  shop(seed) {
    const t = new Tile(seed);
    const g = t.fbm([4, 8], [0.08, 0.05]);
    t.each((x, y, i) => {
      if (x < 3 || x > 60 || y < 3 || y > 60 || x === 31 || x === 32) {
        t.L[i] = 0.5 + g(x, y);
        t.layer[i] = 1;
      } else {
        t.L[i] = 0.6 + (y / 64) * 0.25 + g(x, y);
        if (y % 18 === 0) t.L[i] = 0.25;
      }
    });
    for (const shelf of [18, 36, 54]) {
      let x = 5;
      while (x < 58) {
        const w = 2 + Math.floor(t.rnd() * 5);
        const h = 4 + Math.floor(t.rnd() * 9);
        const tone = 0.2 + t.rnd() * 0.7;
        if (t.rnd() < 0.8) {
          for (let yy = shelf - h; yy < shelf; yy++) for (let xx = x; xx < Math.min(x + w, 59); xx++) t.set(xx, yy, tone + (xx === x ? 0.15 : 0), 2);
        }
        x += w + 1;
      }
    }
    return t.texture([
      ramp([[120, 82, 40], [214, 170, 100], [250, 224, 160]], 8),
      ramp([[22, 22, 22], [64, 60, 54]], 3),
      ramp([[62, 40, 36], [120, 84, 60], [104, 112, 86], [150, 132, 100]], 4),
    ], false);
  },

  // A foliage card: clusters of leaves with ragged transparent edges.
  leaves(seed) {
    const t = new Tile(seed);
    t.layer.fill(CLEAR);
    for (let k = 0; k < 150; k++) {
      const a = t.rnd() * Math.PI * 2;
      const rr = Math.sqrt(t.rnd()) * 26;
      const cx = 32 + Math.cos(a) * rr;
      const cy = 34 + Math.sin(a) * rr * 0.85;
      const r = 2 + t.rnd() * 2.5;
      const autumn = t.rnd() < 0.3 ? 1 : 0;
      const tone = 0.3 + t.rnd() * 0.35 + (1 - cy / 64) * 0.3;
      for (let y = Math.floor(cy - r); y <= cy + r; y++) {
        for (let x = Math.floor(cx - r); x <= cx + r; x++) {
          if (x < 1 || x > 62 || y < 1 || y > 62) continue;
          if (Math.hypot(x - cx, y - cy) > r) continue;
          t.set(x, y, tone + (y < cy ? 0.12 : -0.1) + (t.rnd() - 0.5) * 0.15, autumn);
        }
      }
    }
    return t.texture([ramp([[20, 24, 13], [46, 54, 26], [86, 90, 44], [122, 118, 66]], 11), ramp([[76, 44, 20], [136, 92, 42], [172, 134, 68]], 4)], false);
  },

  bark(seed) {
    const t = new Tile(seed);
    const cols = t.noise(16);
    const g = t.fbm([8, 32], [0.1, 0.08]);
    t.each((x, y, i) => {
      t.L[i] = 0.45 + (cols(x, y * 0.15) - 0.5) * 0.7 + g(x, y);
      if ((x + Math.floor(y / 9)) % 7 === 0) t.L[i] -= 0.25;
    });
    return t.texture([ramp([[18, 14, 11], [52, 41, 31], [92, 77, 60]], 12)]);
  },

  metal(seed, stops = [[13, 14, 15], [40, 42, 42], [78, 80, 76], [116, 116, 108]]) {
    const t = new Tile(seed);
    const g = t.fbm([8, 32], [0.1, 0.06]);
    t.each((x, y, i) => { t.L[i] = 0.42 + g(x, y); });
    for (let i = 0; i < 10; i++) {
      const x = t.rnd() * 64;
      const y = t.rnd() * 64;
      const len = 2 + t.rnd() * 6;
      for (let k = 0; k < len; k++) t.add(x + k, y + k * 0.3, 0.3);
    }
    for (let i = 0; i < 4; i++) t.drip(Math.floor(t.rnd() * 64), Math.floor(t.rnd() * 64), 14, -0.15);
    return t.texture([ramp(stops, 14)]);
  },

  plastic(seed) {
    const t = new Tile(seed);
    const g = t.fbm([8, 16], [0.08, 0.06]);
    t.each((x, y, i) => {
      t.L[i] = 0.45 + g(x, y) + (x % 16 === 0 ? -0.2 : x % 16 === 1 ? 0.12 : 0) - (y > 54 ? 0.15 : 0);
    });
    for (let i = 0; i < 4; i++) t.drip(Math.floor(t.rnd() * 64), Math.floor(t.rnd() * 20), 30, -0.15);
    return t.texture([ramp([[14, 26, 19], [30, 56, 40], [60, 90, 68], [92, 114, 92]], 13)]);
  },

  concrete(seed) {
    const t = new Tile(seed);
    const g = t.fbm([4, 8, 16, 32], [0.1, 0.07, 0.05, 0.04]);
    t.each((x, y, i) => { t.L[i] = 0.5 + g(x, y) + (y % 32 === 0 ? -0.12 : 0); });
    for (let i = 0; i < 60; i++) t.add(t.rnd() * 64, t.rnd() * 64, -0.25);
    for (let i = 0; i < 2; i++) t.crack(-0.18);
    for (let i = 0; i < 5; i++) t.drip(Math.floor(t.rnd() * 64), Math.floor(t.rnd() * 20), 24, -0.12);
    return t.texture([ramp([[36, 34, 32], [82, 78, 72], [126, 120, 110], [154, 148, 136]], 14)]);
  },

  manhole(seed) {
    const t = new Tile(seed);
    t.each((x, y, i) => {
      const d = Math.hypot(x - 31.5, y - 31.5);
      if (d > 30.5) { t.layer[i] = CLEAR; return; }
      let v = 0.45;
      if (d > 27) v = d > 29.5 ? 0.1 : 0.6;
      else if ((x % 6 === 0) || (y % 6 === 0)) v = 0.62;
      else v = 0.3;
      t.L[i] = v + (t.rnd() - 0.5) * 0.1;
    });
    for (let i = 0; i < 5; i++) {
      let x = 10 + t.rnd() * 44;
      let y = 10 + t.rnd() * 44;
      for (let k = 0; k < 12; k++) { t.set(x, y, 0.3 + t.rnd() * 0.6, 1); x += t.rnd() - 0.3; y += 1; }
    }
    return t.texture([ramp([[16, 16, 16], [46, 45, 42], [88, 84, 76]], 11), ramp([[62, 34, 20], [108, 64, 36], [132, 90, 56]], 3)], false);
  },

  lampGlass() {
    const t = new Tile(1);
    t.each((x, y, i) => { t.L[i] = 0.75 + 0.25 * (1 - Math.hypot(x - 32, y - 32) / 45) - ((x % 21 === 0 || y % 21 === 0) ? 0.35 : 0); });
    return t.texture([ramp([[150, 110, 56], [238, 196, 118], [255, 244, 212]], 10)]);
  },

  awning(seed) {
    const t = new Tile(seed);
    const g = t.fbm([8, 16], [0.1, 0.06]);
    t.each((x, y, i) => {
      t.layer[i] = Math.floor(x / 8) % 2;
      t.L[i] = 0.55 + g(x, y) + (x % 8 === 0 ? -0.2 : 0) + (y > 58 ? -0.25 : 0);
    });
    for (let i = 0; i < 6; i++) t.drip(Math.floor(t.rnd() * 64), Math.floor(t.rnd() * 30), 20, -0.15);
    return t.texture([ramp([[56, 20, 18], [110, 42, 34], [146, 68, 54]], 7), ramp([[90, 82, 66], [160, 148, 120], [192, 182, 152]], 7)]);
  },

  // People ------------------------------------------------------------------

  cloth(seed, base, { collar = false, zip = false } = {}) {
    const t = new Tile(seed);
    const g = t.fbm([4, 16], [0.1, 0.05]);
    const folds = t.noise(8);
    t.each((x, y, i) => {
      let v = 0.5 + ((x + y) & 1 ? 0.035 : -0.035) + g(x, y) + (folds(x, y * 0.2) - 0.5) * 0.35;
      if (y > 59) v -= 0.18;
      if (collar && y < 4) v = y < 2 ? 0.15 : 0.7;
      t.L[i] = v;
    });
    if (zip) for (let y = 0; y < 64; y++) { t.set(0, y, y % 2 ? 0.8 : 0.3, 1); t.set(63, y, 0.1); }
    return t.texture([ramp(shades(base), 12), ramp([[40, 40, 40], [140, 136, 126], [190, 186, 176]], 3)]);
  },

  trousers(seed, base) {
    const t = new Tile(seed);
    const g = t.fbm([4, 16], [0.08, 0.05]);
    const folds = t.noise(8);
    t.each((x, y, i) => {
      let v = 0.5 + ((x * 3 + y) % 4 < 2 ? 0.03 : -0.03) + g(x, y) + (folds(x * 0.5, y * 0.25) - 0.5) * 0.4;
      if (x === 16 || x === 48) v += y % 3 ? 0.2 : -0.1;
      t.L[i] = v;
    });
    return t.texture([ramp(shades(base), 15)]);
  },

  skin(seed, tone) {
    const t = new Tile(seed);
    const g = t.fbm([4, 8], [0.08, 0.04]);
    t.each((x, y, i) => { t.L[i] = 0.55 + g(x, y); });
    return t.texture([ramp(skinStops(tone), 15)]);
  },

  face(seed, tone, hair, look) {
    const t = new Tile(seed);
    const g = t.fbm([4, 8], [0.06, 0.03]);
    t.each((x, y, i) => {
      const side = Math.abs(x - 31.5) / 32;
      let v = 0.62 + g(x, y) - side * side * 0.35 - (y > 54 ? 0.15 : 0);
      if (y < look.hairline) { t.layer[i] = 1; v = 0.45 + g(x, y) * 2 + ((x * 7) % 5) * 0.03; }
      t.L[i] = v;
    });
    const brow = (x0) => { for (let x = x0; x < x0 + 9; x++) { t.set(x, 22, 0.1, 1); t.set(x, 23, 0.25, 1); } };
    brow(16);
    brow(39);
    for (const ex of [18, 41]) {
      for (let x = ex; x < ex + 6; x++) { t.set(x, 28, 0.12); t.set(x, 29, 0.2); }
      t.set(ex + 2, 28, 0.02);
      t.set(ex + 3, 28, 0.02);
      t.set(ex + 4, 29, 0.85);
    }
    for (let y = 27; y < 41; y++) t.add(29, y, -0.12);
    t.set(29, 40, 0.25); t.set(34, 40, 0.25);
    for (let y = 31; y < 40; y++) t.add(33, y, 0.08);
    for (let x = 25; x < 39; x++) { t.set(x, 47, 0.2); t.set(x, 48, 0.45); }
    if (look.beard) t.each((x, y, i) => { if (y > 44 && (x + y) % 2 === 0 && t.L[i] > 0.3) { t.L[i] = 0.3; t.layer[i] = 1; } });
    return t.texture([ramp(skinStops(tone), 11), ramp(hairStops(hair), 4)]);
  },

  headSide(seed, tone, hair, look) {
    const t = new Tile(seed);
    const g = t.fbm([4, 8], [0.06, 0.03]);
    t.each((x, y, i) => {
      let v = 0.55 + g(x, y);
      if (y < look.sideHair || (look.long && x > 26)) { t.layer[i] = 1; v = 0.45 + g(x, y) * 2 + ((x * 3 + y) % 5) * 0.03; }
      else if (x > 30 && x < 42 && y > 24 && y < 42) v = (x === 31 || y === 25) ? 0.25 : 0.5;
      t.L[i] = v;
    });
    return t.texture([ramp(skinStops(tone), 11), ramp(hairStops(hair), 4)]);
  },

  hair(seed, hair, napeAt = 64) {
    const t = new Tile(seed);
    const strands = t.noise(16);
    const g = t.fbm([8], [0.1]);
    t.each((x, y, i) => {
      t.L[i] = 0.45 + (strands(x, y * 0.2) - 0.5) * 0.6 + g(x, y);
      if (y >= napeAt) { t.layer[i] = 1; t.L[i] = 0.5; }
    });
    return t.texture([ramp(hairStops(hair), 11), ramp(skinStops([170, 130, 100]), 4)]);
  },

  shoe(seed, base) {
    const t = new Tile(seed);
    const g = t.fbm([8], [0.1]);
    t.each((x, y, i) => {
      if (y > 44) { t.layer[i] = 1; t.L[i] = y === 45 ? 0.3 : 0.7 + g(x, y); }
      else t.L[i] = 0.45 + g(x, y) + (y % 10 === 0 && x > 20 && x < 44 ? 0.3 : 0);
    });
    return t.texture([ramp(shades(base), 10), ramp([[60, 58, 54], [160, 156, 146], [200, 196, 186]], 5)]);
  },

  ball(seed) {
    const t = new Tile(seed);
    const g = t.fbm([8, 16], [0.1, 0.05]);
    t.each((x, y, i) => {
      const cx = (Math.floor(y / 8) % 2) * 4;
      const dx = (((x + cx) % 8) + 8) % 8 - 4;
      const dy = (y % 8) - 4;
      const spot = Math.hypot(dx, dy) < 2.2 && Math.floor(y / 8) % 2 === Math.floor((x + cx) / 8) % 2;
      t.layer[i] = spot ? 1 : 0;
      t.L[i] = (spot ? 0.4 : 0.7) + g(x, y) + (x % 8 === 0 || y % 8 === 0 ? -0.18 : 0);
    });
    for (let i = 0; i < 4; i++) t.crack(-0.2, 6);
    return t.texture([ramp([[80, 78, 70], [168, 162, 148], [212, 206, 190]], 11), ramp([[18, 18, 20], [52, 52, 56]], 4)]);
  },
};

function shades([r, g, b]) {
  return [
    [r * 0.22 + 4, g * 0.22 + 3, b * 0.22 + 3],
    [r * 0.6, g * 0.6, b * 0.6],
    [r, g, b],
    [Math.min(255, r * 1.3 + 12), Math.min(255, g * 1.3 + 10), Math.min(255, b * 1.3 + 6)],
  ];
}
const skinStops = ([r, g, b]) => [[r * 0.3, g * 0.24, b * 0.22], [r * 0.7, g * 0.62, b * 0.58], [r, g, b], [Math.min(255, r * 1.15), Math.min(255, g * 1.15), Math.min(255, b * 1.12)]];
const hairStops = ([r, g, b]) => [[r * 0.3, g * 0.3, b * 0.3], [r * 0.7, g * 0.7, b * 0.7], [r * 1.1, g * 1.1, b * 1.1]];

// Present-day player colours graded toward the muted palette, keeping the hue recognisable.
function muted(css, light = 0.4) {
  const c = new THREE.Color(css);
  const hsl = {};
  c.getHSL(hsl);
  c.setHSL(hsl.h, Math.min(hsl.s, 0.75) * 0.62, light);
  return [c.r * 255, c.g * 255, c.b * 255];
}

// ---------------------------------------------------------------------------
// Shaders

// uWobble is the size of the snapping grid in frame pixels: 1 is the console's own whole
// pixels, larger is a coarser grid (more wobble), 0 turns the snapping off.
const SNAP = /* glsl */ `
uniform vec2 uRes;
uniform float uWobble;
vec4 snapToPixel(vec4 clip) {
  if (clip.w <= 0.0 || uWobble <= 0.0) return clip;
  vec2 g = uRes / uWobble;
  vec2 s = floor((clip.xy / clip.w * 0.5 + 0.5) * g + 0.5);
  clip.xy = (s / g * 2.0 - 1.0) * clip.w;
  return clip;
}`;

const FRAG = /* glsl */ `
uniform sampler2D map;
uniform vec3 uFogColor;
uniform vec2 uFogRange;
varying vec3 vUvw;
varying vec3 vLight;
varying float vDepth;
void main() {
  vec4 t = texture2D(map, vUvw.xy / vUvw.z);   // affine: undo the perspective-correct interpolation
  if (t.a < 0.5) discard;
  vec3 c = t.rgb * vLight;
  float f = clamp((vDepth - uFogRange.x) / (uFogRange.y - uFogRange.x), 0.0, 1.0);
  gl_FragColor = vec4(mix(c, uFogColor, f * f), 1.0);
}`;

const BAKED_VERT = /* glsl */ `
${SNAP}
attribute vec3 bake;
varying vec3 vUvw;
varying vec3 vLight;
varying float vDepth;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vec4 clip = snapToPixel(projectionMatrix * mv);
  gl_Position = clip;
  vUvw = vec3(uv * clip.w, clip.w);
  vLight = bake;
  vDepth = -mv.z;
}`;

const LIT_VERT = /* glsl */ `
${SNAP}
uniform vec3 uAmbSky;
uniform vec3 uAmbGround;
uniform vec3 uMoonDir;
uniform vec3 uMoon;
uniform vec3 uLightPos[NL];
uniform vec4 uLightCol[NL];
varying vec3 vUvw;
varying vec3 vLight;
varying float vDepth;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec3 n = normalize(mat3(modelMatrix) * normal);
  vec3 c = mix(uAmbGround, uAmbSky, n.y * 0.5 + 0.5) + uMoon * max(dot(n, uMoonDir), 0.0);
  for (int i = 0; i < NL; i++) {
    vec3 d = uLightPos[i] - wp.xyz;
    float dist = length(d);
    float a = clamp(1.0 - dist / uLightCol[i].w, 0.0, 1.0);
    c += uLightCol[i].rgb * a * a * (max(dot(n, d / dist), 0.0) * 0.8 + 0.2);
  }
  vLight = min(c * 1.5 + 0.16, vec3(2.0));
  vec4 mv = viewMatrix * wp;
  vec4 clip = snapToPixel(projectionMatrix * mv);
  gl_Position = clip;
  vUvw = vec3(uv * clip.w, clip.w);
  vDepth = -mv.z;
}`;

const POST_VERT = /* glsl */ `
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const POST_FRAG = /* glsl */ `
uniform sampler2D tFrame;
uniform vec2 uRes;
uniform float uScale;
const float D[16] = float[16](-4.0, 0.0, -3.0, 1.0, 2.0, -2.0, 3.0, -1.0, -3.0, 1.0, -4.0, 0.0, 3.0, -1.0, 2.0, -2.0);
void main() {
  vec2 px = floor(gl_FragCoord.xy / uScale);
  vec3 c = texture2D(tFrame, (px + 0.5) / uRes).rgb * 255.0;
  int i = int(mod(px.y, 4.0)) * 4 + int(mod(px.x, 4.0));
  c = floor(clamp(c + D[i], 0.0, 255.0) / 8.0) * 8.0 / 248.0;   // 15-bit colour, ordered dither
  gl_FragColor = vec4(min(c, 1.0), 1.0);
}`;

// ---------------------------------------------------------------------------
// Static geometry: everything is gathered per tile, then the light is baked into it.

const _v = new THREE.Vector3();
const _n = new THREE.Vector3();
const _m3 = new THREE.Matrix3();

class Builder {
  constructor() {
    this.batches = new Map();
    this.occluders = [];
  }

  // uv 'metric' maps the tile by world position (tile = metres per repeat); 'face' keeps the
  // geometry's own 0..1 coordinates. fixed: a constant vertex colour instead of baked light.
  add(key, geom, matrix, { uv = 'metric', tile = 2, fixed = null, flat = false, ao = true } = {}) {
    if (!this.batches.has(key)) this.batches.set(key, { pos: [], nrm: [], uv: [], idx: [], fixed: [], flat: [], ao: [] });
    const b = this.batches.get(key);
    const base = b.pos.length / 3;
    const P = geom.attributes.position;
    const N = geom.attributes.normal;
    const U = geom.attributes.uv;
    _m3.getNormalMatrix(matrix);
    for (let i = 0; i < P.count; i++) {
      _v.fromBufferAttribute(P, i).applyMatrix4(matrix);
      _n.fromBufferAttribute(N, i).applyMatrix3(_m3).normalize();
      b.pos.push(_v.x, _v.y, _v.z);
      b.nrm.push(_n.x, _n.y, _n.z);
      if (uv === 'face') b.uv.push(U.getX(i), U.getY(i));
      else {
        const ax = Math.abs(_n.x);
        const ay = Math.abs(_n.y);
        const az = Math.abs(_n.z);
        if (ay >= ax && ay >= az) b.uv.push(_v.x / tile, -_v.z / tile);
        else if (ax >= az) b.uv.push(_v.z / tile, _v.y / tile);
        else b.uv.push(_v.x / tile, _v.y / tile);
      }
      b.fixed.push(fixed);
      b.flat.push(flat);
      b.ao.push(ao);
    }
    if (geom.index) for (const k of geom.index.array) b.idx.push(base + k);
    else for (let i = 0; i < P.count; i++) b.idx.push(base + i);
    geom.dispose();
  }

  box(key, w, h, d, x, y, z, opts = {}) {
    const cell = opts.cell ?? 1;
    const g = new THREE.BoxGeometry(w, h, d, Math.max(1, Math.ceil(w / cell)), Math.max(1, Math.ceil(h / cell)), Math.max(1, Math.ceil(d / cell)));
    const m = new THREE.Matrix4().makeTranslation(x, y, z);
    if (opts.rotY) m.multiply(new THREE.Matrix4().makeRotationY(opts.rotY));
    if (opts.rotX) m.multiply(new THREE.Matrix4().makeRotationX(opts.rotX));
    if (opts.rotZ) m.multiply(new THREE.Matrix4().makeRotationZ(opts.rotZ));
    this.add(key, g, m, opts);
    if (opts.occlude) this.occlude(x - w / 2, y - h / 2, z - d / 2, x + w / 2, y + h / 2, z + d / 2);
  }

  // A gridded plane. Faces +z before the matrix is applied.
  plane(key, w, h, matrix, opts = {}) {
    const cell = opts.cell ?? 1;
    this.add(key, new THREE.PlaneGeometry(w, h, Math.max(1, Math.ceil(w / cell)), Math.max(1, Math.ceil(h / cell))), matrix, opts);
  }

  cylinder(key, rTop, rBot, h, seg, x, y, z, opts = {}) {
    const g = new THREE.CylinderGeometry(rTop, rBot, h, seg, Math.max(1, Math.ceil(h / 1.2)), !!opts.open);
    const m = new THREE.Matrix4().makeTranslation(x, y, z);
    if (opts.matrix) m.multiply(opts.matrix);
    this.add(key, g, m, opts);
  }

  occlude(x0, y0, z0, x1, y1, z1) {
    this.occluders.push({ min: [x0, y0, z0], max: [x1, y1, z1] });
  }

  shadowed(o, d, tmax) {
    for (const b of this.occluders) {
      let t0 = 1e-4;
      let t1 = tmax;
      let miss = false;
      for (let a = 0; a < 3; a++) {
        const inv = 1 / (d[a] || 1e-9);
        let tn = (b.min[a] - o[a]) * inv;
        let tf = (b.max[a] - o[a]) * inv;
        if (tn > tf) [tn, tf] = [tf, tn];
        t0 = Math.max(t0, tn);
        t1 = Math.min(t1, tf);
        if (t0 > t1) { miss = true; break; }
      }
      if (!miss) return true;
    }
    return false;
  }

  // Ambient by facing, moonlight, point lights with falloff and box shadows, and darkening in
  // the corners and at the foot of the walls. 1.0 means "as painted"; up to 2.0 brightens.
  bakeVertex(p, n, flat, ao, room) {
    const ndl = (d) => (flat ? 0.7 : Math.max(0, n[0] * d[0] + n[1] * d[1] + n[2] * d[2]));
    const sky = flat ? 0.75 : n[1] * 0.5 + 0.5;
    const c = AMB_GROUND.map((g, k) => g + (AMB_SKY[k] - g) * sky);
    const o = [p[0] + n[0] * 0.06, p[1] + n[1] * 0.06, p[2] + n[2] * 0.06];
    const blocked = (d, tmax) => !flat && this.shadowed(o, d, tmax);
    const md = [MOON_DIR.x, MOON_DIR.y, MOON_DIR.z];
    const mk = ndl(md);
    if (mk > 0 && !blocked(md, 60)) for (let k = 0; k < 3; k++) c[k] += MOON[k] * mk;
    for (const L of LIGHTS) {
      const d = [L.pos[0] - p[0], L.pos[1] - p[1], L.pos[2] - p[2]];
      const dist = Math.hypot(d[0], d[1], d[2]);
      if (dist >= L.range) continue;
      const u = d.map((v) => v / dist);
      const k = ndl(u);
      if (k <= 0) continue;
      const a = (1 - dist / L.range) ** 2 * (k * 0.85 + 0.15) * L.i;
      if (blocked(d, 1)) continue;
      for (let j = 0; j < 3; j++) c[j] += L.col[j] * a;
    }
    let f = 1;
    if (ao) {
      // Ground and the three facades: darken toward each, except the one this surface lies along.
      const planes = [[p[1], n[1]], [p[0] - room.minX, n[0]], [room.maxX - p[0], -n[0]], [p[2] - room.minZ, n[2]]];
      for (const [dist, facing] of planes) if (facing < 0.7 && dist >= 0) f *= 0.55 + 0.45 * Math.min(1, dist / 1.6) ** 0.7;
    }
    return c.map((v) => Math.min(2, v * f * 1.15));
  }

  finish(world) {
    for (const [key, b] of this.batches) {
      const count = b.pos.length / 3;
      const bake = new Float32Array(count * 3);
      const jitter = seeded(count + 7);
      for (let i = 0; i < count; i++) {
        let c = b.fixed[i];
        if (!c) {
          const p = [b.pos[i * 3], b.pos[i * 3 + 1], b.pos[i * 3 + 2]];
          const n = [b.nrm[i * 3], b.nrm[i * 3 + 1], b.nrm[i * 3 + 2]];
          const e = 0.94 + jitter() * 0.12; // uneven, as if painted
          c = this.bakeVertex(p, n, b.flat[i], b.ao[i], world.room).map((v) => v * e);
        }
        bake.set(c, i * 3);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(b.nrm, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
      geo.setAttribute('bake', new THREE.BufferAttribute(bake, 3));
      geo.setIndex(b.idx);
      const mesh = new THREE.Mesh(geo, world.material(key, 'baked', { side: key.startsWith('leaves') ? THREE.DoubleSide : THREE.FrontSide }));
      mesh.matrixAutoUpdate = false;
      world.scene.add(mesh);
    }
    this.batches.clear();
  }
}

// ---------------------------------------------------------------------------
// People: rigid low-poly pieces, each painted with its own 16-colour tile.

function limbGeometry(rTop, rBot, len, sx = 1, sz = 1) {
  const g = new THREE.CylinderGeometry(rTop, rBot, len, 6, 1);
  g.rotateY(Math.PI / 6);
  g.translate(0, -len / 2, 0);
  g.scale(sx, 1, sz);
  return g;
}

function hashString(s) {
  let h = 2166136261;
  for (const ch of String(s)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

const SKIN = [[226, 186, 152], [208, 160, 124], [184, 132, 96], [150, 104, 72], [118, 80, 56], [92, 62, 46]];
const HAIR = [[30, 24, 20], [58, 40, 28], [96, 66, 40], [140, 104, 62], [120, 112, 100], [74, 34, 24]];
const TROUSERS = [[56, 70, 96], [44, 52, 72], [118, 104, 78], [38, 38, 40], [86, 84, 80], [70, 78, 58]];
const SHOES = [[40, 40, 44], [120, 116, 108], [70, 40, 30], [44, 58, 90]];

// ---------------------------------------------------------------------------

export class CourtyardWorld extends World {
  static id = 'courtyard';
  static label = 'Night courtyard (Vagrant Story style)';

  get supportsShadows() { return false; }
  setShadows() {}
  get supportsWobble() { return true; }
  setWobble(v) { this.u.uWobble.value = v; }

  setupRenderer() {
    const r = this.renderer;
    r.shadowMap.enabled = false;
    r.toneMapping = THREE.NoToneMapping;
    this.scene.background = null;
    this.scene.fog = null;
    this.camera.near = 0.3;
    this.camera.far = 80;
    this.camera.updateProjectionMatrix();

    this.u = {
      uRes: { value: new THREE.Vector2(427, LINES) },
      uWobble: { value: 1 },
      uFogColor: { value: new THREE.Vector3(...FOG) },
      uFogRange: { value: new THREE.Vector2(17, 46) },
      uAmbSky: { value: new THREE.Vector3(...AMB_SKY) },
      uAmbGround: { value: new THREE.Vector3(...AMB_GROUND) },
      uMoonDir: { value: MOON_DIR.clone() },
      uMoon: { value: new THREE.Vector3(...MOON) },
      uLightPos: { value: LIGHTS.map((l) => new THREE.Vector3(...l.pos)) },
      uLightCol: { value: LIGHTS.map((l) => new THREE.Vector4(l.col[0] * l.i, l.col[1] * l.i, l.col[2] * l.i, l.range)) },
    };
    this.textures = new Map();
    this.materials = new Map();

    this.target = new THREE.WebGLRenderTarget(427, LINES, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      generateMipmaps: false,
      depthBuffer: true,
    });
    this.post = {
      scene: new THREE.Scene(),
      camera: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1),
      uniforms: { tFrame: { value: this.target.texture }, uRes: { value: new THREE.Vector2(427, LINES) }, uScale: { value: 3 } },
    };
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      uniforms: this.post.uniforms,
      vertexShader: POST_VERT,
      fragmentShader: POST_FRAG,
      depthTest: false,
      depthWrite: false,
    }));
    quad.frustumCulled = false;
    this.post.scene.add(quad);
    this.size = new THREE.Vector2();
  }

  // ---- textures and materials

  tex(key, make) {
    if (!this.textures.has(key)) this.textures.set(key, make());
    return this.textures.get(key);
  }

  material(key, kind, opts = {}) {
    const id = `${kind}:${key}`;
    if (this.materials.has(id)) return this.materials.get(id);
    const m = this.makeMaterial(this.textures.get(key), kind, opts);
    this.materials.set(id, m);
    return m;
  }

  makeMaterial(map, kind, { side = THREE.FrontSide } = {}) {
    return new THREE.ShaderMaterial({
      uniforms: { map: { value: map }, ...this.u },
      vertexShader: kind === 'baked' ? BAKED_VERT : LIT_VERT,
      fragmentShader: FRAG,
      defines: { NL: LIGHTS.length },
      side,
    });
  }

  // ---- the cat: drawn with the console shader, life-size next to these people, with a blob shadow

  catScale() { return 1.25; }
  catNapSpots() { return []; }
  catMaterial(sheet) {
    const map = new THREE.CanvasTexture(sheet);
    map.colorSpace = THREE.NoColorSpace;
    map.magFilter = map.minFilter = THREE.NearestFilter;
    map.generateMipmaps = false;
    this.textures.set('cat', map);
    return this.makeMaterial(map, 'lit', { side: THREE.DoubleSide });
  }
  groundShadow(size) { return this.blob(size); }

  // ---- the place

  buildRoom() {
    const R = this.room;
    const W = R.maxX - R.minX;
    const D = R.maxZ - R.minZ;
    const b = new Builder();
    this.builder = b;

    const T = this.textures;
    T.set('flag', PAINT.flagstones(3));
    T.set('gravel', PAINT.gravel(5));
    T.set('plaster', PAINT.plaster(7));
    T.set('plaster2', PAINT.plaster(19));
    T.set('ashlar', PAINT.ashlar(11));
    T.set('brick', PAINT.brick(13));
    T.set('door', PAINT.planks(17));
    T.set('slats', PAINT.planks(23, true, [[30, 20, 14], [80, 56, 36], [124, 92, 62], [150, 118, 84]]));
    T.set('crate', PAINT.planks(29, true, [[40, 32, 22], [96, 80, 56], [140, 122, 90], [166, 150, 116]]));
    T.set('garage', PAINT.garage(31));
    T.set('metal', PAINT.metal(37));
    T.set('rubber', PAINT.metal(41, [[6, 6, 6], [22, 22, 22], [44, 43, 40], [60, 58, 54]]));
    T.set('bin', PAINT.plastic(43));
    T.set('concrete', PAINT.concrete(47));
    T.set('bark', PAINT.bark(53));
    T.set('leaves', PAINT.leaves(59));
    T.set('leaves2', PAINT.leaves(61));
    T.set('manhole', PAINT.manhole(67));
    T.set('lamp', PAINT.lampGlass());
    T.set('awning', PAINT.awning(71));
    T.set('shop', PAINT.shop(73));
    const winRnd = seeded(77);
    for (let i = 0; i < 6; i++) {
      T.set(`winLit${i}`, PAINT.window(80 + i, true));
      T.set(`winDark${i}`, PAINT.window(90 + i, false));
    }
    const LIT = [1.05, 1.0, 0.95];

    // Ground: gridded flagstones, and the cut section along the open front edge.
    const ground = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
    b.plane('flag', W, D, ground, { cell: 0.75 });
    b.plane('ashlar', W, 0.6, new THREE.Matrix4().makeTranslation(0, -0.3, R.maxZ), { cell: 1, ao: false });

    // Three facades, single-sided and facing in: the open fourth side is the cutaway.
    const walls = [
      { key: 'plaster', w: W, m: new THREE.Matrix4().makeTranslation(0, 0, R.minZ), axis: 'x' },
      { key: 'brick', w: D, m: new THREE.Matrix4().makeTranslation(R.minX, 0, 0).multiply(new THREE.Matrix4().makeRotationY(Math.PI / 2)), axis: 'z' },
      { key: 'plaster2', w: D, m: new THREE.Matrix4().makeTranslation(R.maxX, 0, 0).multiply(new THREE.Matrix4().makeRotationY(-Math.PI / 2)), axis: 'z' },
    ];
    // Local frame of a wall: u along the wall, v up, n out of the wall into the courtyard.
    const at = (wall, u, v, n = 0) => new THREE.Vector3(u, v, n).applyMatrix4(wall.m);
    const onWall = (wall, u, v, n) => {
      const p = at(wall, u, v, n);
      const m = new THREE.Matrix4().makeTranslation(p.x, p.y, p.z);
      m.multiply(new THREE.Matrix4().extractRotation(wall.m));
      return m;
    };
    for (const wall of walls) {
      b.plane(wall.key, wall.w, WALL_H - 0.9, onWall(wall, 0, 0.9 + (WALL_H - 0.9) / 2, 0), { cell: 1, tile: wall.key === 'brick' ? 1 : 2 });
    }
    // Plinths, string courses and cornices, as boxes in each wall's frame.
    const band = (wall, key, v, h, depth) => {
      const g = new THREE.BoxGeometry(wall.w + (wall.axis === 'x' ? 0 : -0.02), h, depth, Math.ceil(wall.w), 1, 1);
      this.builder.add(key, g, onWall(wall, 0, v, depth / 2), { tile: 2 });
    };
    for (const wall of walls) {
      band(wall, 'ashlar', 0.45, 0.9, 0.14);
      band(wall, 'ashlar', 3.3, 0.2, 0.1);
      band(wall, 'ashlar', 8.75, 0.35, 0.28);
    }
    // Cutaway ends of the side walls, where the open front slices through them.
    for (const x of [R.minX - 0.2, R.maxX + 0.2]) b.box('ashlar', 0.4, WALL_H + 0.6, 0.02, x, WALL_H / 2 - 0.3, R.maxZ + 0.01, { ao: false });

    // Openings: a quad on the wall, with a stone sill and lintel standing proud of it.
    const opening = (wall, key, u, v0, w, h, { lit = false, sill = true, depth = 0.04 } = {}) => {
      b.plane(key, w, h, onWall(wall, u, v0 + h / 2, depth), { uv: 'face', cell: 2, fixed: lit ? LIT : null, ao: !lit });
      if (sill) b.add('ashlar', new THREE.BoxGeometry(w + 0.3, 0.1, 0.2), onWall(wall, u, v0 - 0.05, 0.1), { tile: 2 });
      b.add('ashlar', new THREE.BoxGeometry(w + 0.2, 0.18, 0.12), onWall(wall, u, v0 + h + 0.09, 0.06), { tile: 2 });
    };
    const upperWindows = (wall, us) => {
      for (const v0 of [4.1, 6.7]) {
        for (const u of us) {
          const lit = winRnd() < 0.38;
          const k = Math.floor(winRnd() * 6);
          opening(wall, lit ? `winLit${k}` : `winDark${k}`, u, v0, 1.1, 1.45, { lit });
        }
      }
    };
    const [back, left, right] = walls;

    // Back: a corner shop with an awning, a garage, a front door under a lamp.
    opening(back, 'shop', -4.6, 0.55, 2.8, 2.0, { lit: true, sill: false });
    opening(back, 'winLit2', -2.65, 0.0, 0.85, 2.3, { lit: true, sill: false });
    b.add('metal', new THREE.BoxGeometry(4.3, 0.12, 0.1), onWall(back, -4.15, 2.62, 0.05), { tile: 2 });
    b.add('awning', new THREE.BoxGeometry(4.6, 0.06, 1.15, 5, 1, 2), onWall(back, -4.15, 2.95, 0.55).multiply(new THREE.Matrix4().makeRotationX(0.32)), { tile: 1 });
    opening(back, 'garage', 3.0, 0.0, 3.0, 2.4, { sill: false });
    opening(back, 'door', 7.55, 0.0, 1.05, 2.2, { sill: false });
    b.add('metal', new THREE.BoxGeometry(0.16, 0.22, 0.22), onWall(back, 7.55, 2.7, 0.14), { tile: 1 });
    b.add('lamp', new THREE.BoxGeometry(0.12, 0.14, 0.04), onWall(back, 7.55, 2.66, 0.255), { uv: 'face', fixed: LIT });
    b.occlude(-6.4, 2.6, R.minZ, -1.9, 3.4, R.minZ + 1.2); // the awning
    upperWindows(back, [-8.2, -5.0, -1.8, 1.4, 4.6, 7.8]);

    // Left (brick): a door with a lit transom, a barred window.
    opening(left, 'door', 2.6, 0.0, 1.0, 2.15, { sill: false });
    opening(left, 'winLit4', 2.6, 2.3, 1.0, 0.4, { lit: true, sill: false });
    opening(left, 'winDark1', -3.6, 1.0, 1.1, 1.35);
    for (let i = 0; i < 5; i++) b.add('metal', new THREE.BoxGeometry(0.03, 1.35, 0.03), onWall(left, -4.05 + i * 0.22, 1.67, 0.12), { tile: 1 });
    upperWindows(left, [-4.8, -1.6, 1.6, 4.8]);

    // Right (plaster): double doors, a drainpipe, windows.
    opening(right, 'door', -3.8, 0.0, 1.7, 2.3, { sill: false });
    b.add('metal', new THREE.BoxGeometry(0.03, 2.3, 0.02), onWall(right, -3.8, 1.15, 0.05), { tile: 1 });
    b.add('metal', new THREE.CylinderGeometry(0.06, 0.06, WALL_H - 0.3, 6, 6), onWall(right, 6.5, (WALL_H - 0.3) / 2, 0.12), { tile: 1 });
    opening(right, 'winDark3', 2.0, 1.0, 1.1, 1.35);
    upperWindows(right, [-5.0, -1.8, 1.4, 4.6]);

    // Facades as shadow casters, for the moon.
    b.occlude(R.minX - 0.4, 0, R.minZ - 0.4, R.minX, WALL_H, R.maxZ);
    b.occlude(R.maxX, 0, R.minZ - 0.4, R.maxX + 0.4, WALL_H, R.maxZ);
    b.occlude(R.minX - 0.4, 0, R.minZ - 0.4, R.maxX + 0.4, WALL_H, R.minZ);

    this.buildProps(b);
    b.finish(this);
    this.builder = null;
  }

  buildProps(b) {
    const R = this.room;

    // A tree in a gravel bed, with a kerb.
    const [tx, tz] = [-3.8, -2.6];
    b.plane('gravel', 2.2, 2.2, new THREE.Matrix4().makeTranslation(tx, 0.12, tz).multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2)), { cell: 0.75 });
    for (const [dx, dz, w, d] of [[0, -1.2, 2.6, 0.2], [0, 1.2, 2.6, 0.2], [-1.2, 0, 0.2, 2.2], [1.2, 0, 0.2, 2.2]]) {
      b.box('concrete', w, 0.28, d, tx + dx, 0.14, tz + dz, { tile: 1 });
    }
    b.cylinder('bark', 0.12, 0.19, 3.4, 6, tx, 1.7, tz, { tile: 1 });
    for (const [a, tilt] of [[0.6, 0.6], [2.8, 0.55], [4.6, 0.7]]) {
      const m = new THREE.Matrix4().makeRotationY(a).multiply(new THREE.Matrix4().makeRotationZ(tilt));
      b.cylinder('bark', 0.05, 0.09, 1.4, 5, tx + Math.cos(a) * 0.3, 2.9, tz - Math.sin(a) * 0.3, { tile: 1, matrix: m });
    }
    const cards = [[0, 3.4, 4.2, 3.0], [Math.PI / 3, 3.2, 4.4, 2.6], [(2 * Math.PI) / 3, 3.6, 4.0, 2.8], [Math.PI / 6, 2.6, 5.2, 2.0], [Math.PI / 2 + 0.3, 2.8, 3.4, 2.2]];
    cards.forEach(([a, w, y, h], i) => {
      const m = new THREE.Matrix4().makeTranslation(tx, y, tz).multiply(new THREE.Matrix4().makeRotationY(a));
      b.plane(i % 2 ? 'leaves2' : 'leaves', w, h, m, { uv: 'face', cell: 1, flat: true, ao: false });
    });
    b.occlude(tx - 1.0, 3.3, tz - 1.0, tx + 1.0, 5.2, tz + 1.0);
    b.occlude(tx - 0.12, 0, tz - 0.12, tx + 0.12, 3.3, tz + 0.12);
    this.addCircleCollider(tx, tz, 1.4);
    this.treeTop = [tx, 5.2, tz];

    // A bench in front of the tree.
    const [bx, bz] = [tx, -0.45];
    for (let i = 0; i < 3; i++) b.box('slats', 1.9, 0.04, 0.13, bx, 0.46, bz - 0.17 + i * 0.16, { tile: 1 });
    for (let i = 0; i < 2; i++) b.box('slats', 1.9, 0.12, 0.04, bx, 0.66 + i * 0.17, bz - 0.27, { tile: 1, rotX: -0.12 });
    for (const dx of [-0.8, 0.8]) {
      b.box('metal', 0.06, 0.46, 0.5, bx + dx, 0.23, bz, { tile: 1 });
      b.box('metal', 0.05, 0.45, 0.05, bx + dx, 0.68, bz - 0.29, { tile: 1 });
    }
    b.occlude(bx - 0.95, 0.44, bz - 0.25, bx + 0.95, 0.48, bz + 0.25);
    this.addBoxCollider(bx - 1.0, bx + 1.0, bz - 0.32, bz + 0.3);

    // Street lamps.
    for (const [x, z] of LAMPS) {
      b.box('metal', 0.32, 0.3, 0.32, x, 0.15, z, { tile: 1 });
      b.cylinder('metal', 0.055, 0.075, 3.3, 6, x, 1.95, z, { tile: 1 });
      b.box('metal', 0.36, 0.08, 0.36, x, 3.84, z, { tile: 1 });
      b.box('metal', 0.22, 0.12, 0.22, x, 3.95, z, { tile: 1 });
      b.box('lamp', 0.28, 0.3, 0.28, x, 3.65, z, { uv: 'face', fixed: [1.15, 1.1, 1.0] });
      this.addCircleCollider(x, z, 0.28);
    }

    // A bicycle leaning on the back wall.
    const by = R.minZ + 0.28;
    for (const wx of [-0.35, 0.68]) {
      const m = new THREE.Matrix4().makeRotationX(Math.PI / 2);
      b.cylinder('rubber', 0.34, 0.34, 0.05, 10, wx, 0.34, by, { tile: 0.5, matrix: m });
    }
    b.box('metal', 1.0, 0.04, 0.04, 0.16, 0.62, by, { tile: 1, rotZ: 0.05 });
    b.box('metal', 0.04, 0.5, 0.04, -0.05, 0.47, by, { tile: 1, rotZ: 0.35 });
    b.box('metal', 0.04, 0.55, 0.04, 0.5, 0.48, by, { tile: 1, rotZ: -0.4 });
    b.box('metal', 0.04, 0.4, 0.04, -0.32, 0.55, by, { tile: 1, rotZ: -0.3 });
    b.box('rubber', 0.22, 0.05, 0.1, -0.08, 0.84, by, { tile: 1 });
    b.box('metal', 0.04, 0.35, 0.04, 0.62, 0.85, by, { tile: 1 });
    b.box('rubber', 0.04, 0.04, 0.5, 0.62, 1.03, by, { tile: 1 });
    this.addBoxCollider(-0.75, 1.05, R.minZ, R.minZ + 0.5);

    // Two wheelie bins by the garage.
    for (const x of [5.2, 5.95]) {
      b.box('bin', 0.62, 1.0, 0.68, x, 0.5, R.minZ + 0.42, { tile: 1, occlude: true });
      b.box('bin', 0.66, 0.06, 0.74, x, 1.03, R.minZ + 0.43, { tile: 1, rotX: -0.05 });
    }
    this.addBoxCollider(4.85, 6.3, R.minZ, R.minZ + 0.8);

    // A café table and two chairs outside the shop.
    const [cx, cz] = [-4.6, -5.5];
    b.cylinder('metal', 0.38, 0.38, 0.04, 8, cx, 0.74, cz, { tile: 1 });
    b.cylinder('metal', 0.04, 0.04, 0.72, 5, cx, 0.36, cz, { tile: 1 });
    b.cylinder('metal', 0.2, 0.22, 0.03, 6, cx, 0.015, cz, { tile: 1 });
    for (const dx of [-0.65, 0.65]) {
      b.box('slats', 0.42, 0.04, 0.42, cx + dx, 0.45, cz, { tile: 1 });
      b.box('slats', 0.04, 0.4, 0.42, cx + dx * 1.3, 0.67, cz, { tile: 1 });
      for (const [lx, lz] of [[-0.18, -0.18], [0.18, -0.18], [-0.18, 0.18], [0.18, 0.18]]) b.box('metal', 0.03, 0.44, 0.03, cx + dx + lx, 0.22, cz + lz, { tile: 1 });
    }
    b.occlude(cx - 0.4, 0.72, cz - 0.4, cx + 0.4, 0.76, cz + 0.4);
    this.addCircleCollider(cx, cz, 0.95);

    // Planters with shrubs, and a stack of crates in the corner.
    for (const [x, z] of [[8.6, 5.4], [-8.6, 5.6]]) {
      b.box('concrete', 1.1, 0.6, 1.1, x, 0.3, z, { tile: 1, occlude: true });
      for (const a of [0, Math.PI / 2]) {
        b.plane('leaves2', 1.4, 1.2, new THREE.Matrix4().makeTranslation(x, 1.05, z).multiply(new THREE.Matrix4().makeRotationY(a + 0.4)), { uv: 'face', flat: true, ao: false });
      }
      this.addBoxCollider(x - 0.6, x + 0.6, z - 0.6, z + 0.6);
    }
    b.box('crate', 0.7, 0.55, 0.7, 9.4, 0.275, -6.4, { tile: 1, occlude: true });
    b.box('crate', 0.7, 0.55, 0.7, 9.4, 0.275, -5.6, { tile: 1, occlude: true });
    b.box('crate', 0.7, 0.55, 0.7, 9.35, 0.825, -6.0, { tile: 1, rotY: 0.15, occlude: true });
    this.addBoxCollider(8.95, R.maxX, -6.8, -5.2);

    // A manhole cover and a drain.
    b.plane('manhole', 0.75, 0.75, new THREE.Matrix4().makeTranslation(2.2, 0.012, 1.8).multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2)), { uv: 'face' });
    b.plane('metal', 0.6, 0.25, new THREE.Matrix4().makeTranslation(-0.8, 0.012, R.minZ + 0.9).multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2)), { tile: 0.25 });
  }

  buildLights() {
    // Static light is baked into the place; people and the ball are lit per vertex in the shader.
  }

  buildBall() {
    this.tex('ball', () => PAINT.ball(97));
    const mesh = new THREE.Mesh(new THREE.IcosahedronGeometry(0.45, 1), this.material('ball', 'lit'));
    this.scene.add(mesh);
    this.ball = { mesh, pos: new THREE.Vector3(3, 0.45, 0.5), vel: new THREE.Vector3() };
    this.ballBlob = this.blob(1.0);
  }

  blob(size) {
    if (!this.blobMat) {
      const tex = canvasTexture(16, 16, (g) => {
        for (let y = 0; y < 16; y++) {
          for (let x = 0; x < 16; x++) {
            const d = Math.hypot(x - 7.5, y - 7.5) / 8;
            if (d < 1) {
              g.fillStyle = `rgba(0,0,0,${d < 0.6 ? 0.55 : d < 0.85 ? 0.35 : 0.18})`;
              g.fillRect(x, y, 1, 1);
            }
          }
        }
      });
      tex.magFilter = tex.minFilter = THREE.NearestFilter;
      tex.generateMipmaps = false;
      this.blobMat = new THREE.ShaderMaterial({
        uniforms: { map: { value: tex }, uRes: this.u.uRes, uWobble: this.u.uWobble },
        vertexShader: `${SNAP}\nvarying vec2 vUv;\nvoid main(){ vUv = uv; gl_Position = snapToPixel(projectionMatrix * modelViewMatrix * vec4(position, 1.0)); }`,
        fragmentShader: 'uniform sampler2D map; varying vec2 vUv; void main(){ vec4 t = texture2D(map, vUv); if (t.a < 0.05) discard; gl_FragColor = vec4(0.0, 0.0, 0.0, t.a); }',
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
      this.blobGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    }
    const m = new THREE.Mesh(this.blobGeo, this.blobMat);
    m.scale.setScalar(size);
    m.renderOrder = 1;
    this.scene.add(m);
    return m;
  }

  updateBall(dt, players) {
    super.updateBall(dt, players);
    const p = this.ball.pos;
    this.ballBlob.position.set(p.x, 0.02, p.z);
    this.ballBlob.scale.setScalar(Math.max(0.4, 1.0 - (p.y - 0.45) * 0.25));
  }

  // Leaves drifting down from the tree, as two-pixel points.
  buildFireflies() {
    const count = 26;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    const cols = new Float32Array(count * 3);
    const rnd = seeded(9);
    this.leafSeeds = Array.from({ length: count }, (_, i) => {
      const c = rnd() < 0.5 ? [0.42, 0.28, 0.12] : [0.3, 0.3, 0.15];
      cols.set(c, i * 3);
      return { phase: rnd() * 20, speed: 0.25 + rnd() * 0.25, r: 0.4 + rnd() * 1.6, a: rnd() * Math.PI * 2, sway: 0.5 + rnd() };
    });
    geo.setAttribute('tint', new THREE.BufferAttribute(cols, 3));
    this.leafPoints = new THREE.Points(geo, new THREE.ShaderMaterial({
      uniforms: { uRes: this.u.uRes, uWobble: this.u.uWobble, uFogColor: this.u.uFogColor, uFogRange: this.u.uFogRange },
      vertexShader: `${SNAP}\nattribute vec3 tint; varying vec3 vTint; varying float vDepth;\nvoid main(){ vTint = tint; vec4 mv = modelViewMatrix * vec4(position, 1.0); vDepth = -mv.z; gl_Position = snapToPixel(projectionMatrix * mv); gl_PointSize = 2.0; }`,
      fragmentShader: 'uniform vec3 uFogColor; uniform vec2 uFogRange; varying vec3 vTint; varying float vDepth; void main(){ float f = clamp((vDepth - uFogRange.x) / (uFogRange.y - uFogRange.x), 0.0, 1.0); gl_FragColor = vec4(mix(vTint, uFogColor, f * f), 1.0); }',
    }));
    this.leafPoints.frustumCulled = false;
    this.scene.add(this.leafPoints);
  }

  updateFireflies() {
    const pos = this.leafPoints.geometry.attributes.position;
    const [tx, ty, tz] = this.treeTop;
    const t = this.time;
    this.leafSeeds.forEach((s, i) => {
      const life = ((t * s.speed + s.phase) % 6) / 6; // 0 at the canopy, 1 on the ground
      const y = (ty - 0.8) * (1 - life) + 0.02;
      const drift = life * 2.5;
      pos.setXYZ(
        i,
        tx + Math.cos(s.a) * (s.r + drift) + Math.sin(t * 2 * s.sway + s.phase) * 0.35,
        y,
        tz + Math.sin(s.a) * (s.r + drift) + Math.cos(t * 1.7 * s.sway + s.phase) * 0.25,
      );
    });
    pos.needsUpdate = true;
  }

  // ---- people

  makeLabelTexture(name, color) {
    const tex = canvasTexture(128, 32, (g, w, h) => {
      g.font = 'bold 15px Georgia, "Times New Roman", serif';
      const tw = Math.min(w - 4, g.measureText(name).width + 20);
      const x = Math.round((w - tw) / 2);
      const grad = g.createLinearGradient(0, 4, 0, h - 4);
      grad.addColorStop(0, '#2a3a78');
      grad.addColorStop(1, '#0c1234');
      g.fillStyle = grad;
      g.fillRect(x, 4, tw, h - 8);
      g.fillStyle = '#c8d2f0';
      g.fillRect(x, 4, tw, 1);
      g.fillRect(x, h - 5, tw, 1);
      g.fillRect(x, 4, 1, h - 8);
      g.fillRect(x + tw - 1, 4, 1, h - 8);
      g.fillStyle = color;
      g.fillRect(x + 3, 9, 3, h - 18);
      g.fillStyle = '#f2eee0';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(name, w / 2 + 3, h / 2 + 1, tw - 14);
    });
    tex.magFilter = tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    return tex;
  }

  makeEmoteTexture(emoji) {
    const tex = canvasTexture(28, 28, (g) => {
      g.font = '22px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(emoji, 14, 16);
    });
    tex.magFilter = tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    return tex;
  }

  buildAvatar({ id, name, color, look: photoLook }) {
    if (photoLook) {
      try {
        return this.buildLookAvatar(photoLook);
      } catch (e) {
        console.warn(`Could not build ${name}'s look from their photo; using the default`, e);
      }
    }
    const h = hashString(`${id}:${name}`);
    const pick = (list, salt) => list[(h >>> salt) % list.length];
    const skin = pick(SKIN, 1);
    const hair = pick(HAIR, 5);
    const hairStyle = pick(['short', 'cap', 'long', 'short', 'bun'], 9);
    const top = pick(['tee', 'jacket', 'hoodie'], 13);
    const look = {
      hairline: hairStyle === 'cap' ? 6 : 12,
      sideHair: hairStyle === 'cap' ? 14 : 22,
      long: hairStyle === 'long',
      beard: ((h >>> 17) % 5) === 0,
    };
    const seed = h % 100000;
    const owned = [];
    const mat = (paint) => {
      const m = this.makeMaterial(paint, 'lit');
      owned.push(m, paint);
      return m;
    };
    const shirt = muted(color, top === 'jacket' ? 0.3 : 0.42);
    const M = {
      top: mat(PAINT.cloth(seed + 1, shirt, { collar: top !== 'hoodie', zip: top === 'jacket' })),
      legs: mat(PAINT.trousers(seed + 2, pick(TROUSERS, 19))),
      skin: mat(PAINT.skin(seed + 3, skin)),
      face: mat(PAINT.face(seed + 4, skin, hair, look)),
      side: mat(PAINT.headSide(seed + 5, skin, hair, look)),
      hairTop: mat(PAINT.hair(seed + 6, hair)),
      hairBack: mat(PAINT.hair(seed + 7, hair, look.long || hairStyle === 'bun' ? 64 : 44)),
      shoe: mat(PAINT.shoe(seed + 8, pick(SHOES, 23))),
      cap: mat(PAINT.cloth(seed + 9, muted(color, 0.25))),
    };
    const mesh = (geo, m, parent, x = 0, y = 0, z = 0) => {
      const o = new THREE.Mesh(geo, m);
      o.position.set(x, y, z);
      owned.push(geo);
      parent.add(o);
      return o;
    };
    const group = (parent, x = 0, y = 0, z = 0) => {
      const g = new THREE.Group();
      g.position.set(x, y, z);
      parent.add(g);
      return g;
    };

    const root = new THREE.Group();
    const body = group(root);
    const rig = group(body);
    rig.scale.setScalar(0.95);

    const hips = group(rig, 0, 0.94, 0);
    const pelvis = new THREE.CylinderGeometry(0.165, 0.15, 0.2, 6).rotateY(Math.PI / 6).scale(1, 1, 0.62).translate(0, 0.06, 0);
    mesh(pelvis, M.legs, hips);
    const torso = group(hips, 0, 0.14, 0);
    mesh(new THREE.CylinderGeometry(0.205, 0.165, 0.42, 6).rotateY(Math.PI / 6).scale(1, 1, 0.58).translate(0, 0.21, 0), M.top, torso);
    mesh(new THREE.CylinderGeometry(0.05, 0.055, 0.09, 5).translate(0, 0.46, 0), M.skin, torso);
    if (top === 'hoodie') mesh(new THREE.BoxGeometry(0.26, 0.12, 0.09), M.top, torso, 0, 0.43, -0.12);
    const head = group(torso, 0, 0.5, 0);
    // Box faces: +x, -x, +y, -y, +z (the face), -z.
    mesh(new THREE.BoxGeometry(0.2, 0.25, 0.23).translate(0, 0.125, 0.005), [M.side, M.side, M.hairTop, M.skin, M.face, M.hairBack], head);
    if (hairStyle === 'cap') {
      mesh(new THREE.BoxGeometry(0.22, 0.07, 0.24), M.cap, head, 0, 0.25, 0);
      mesh(new THREE.BoxGeometry(0.19, 0.015, 0.11), M.cap, head, 0, 0.22, 0.16);
    } else if (hairStyle === 'long') {
      mesh(new THREE.BoxGeometry(0.22, 0.32, 0.06), M.hairBack, head, 0, 0.1, -0.11);
      mesh(new THREE.BoxGeometry(0.22, 0.04, 0.24), M.hairTop, head, 0, 0.26, 0);
    } else if (hairStyle === 'bun') {
      mesh(new THREE.BoxGeometry(0.1, 0.09, 0.08), M.hairTop, head, 0, 0.24, -0.12);
      mesh(new THREE.BoxGeometry(0.21, 0.03, 0.235), M.hairTop, head, 0, 0.255, 0.005);
    } else {
      mesh(new THREE.BoxGeometry(0.21, 0.04, 0.235), M.hairTop, head, 0, 0.26, 0.005);
    }

    const arms = [];
    for (const side of [-1, 1]) {
      const shoulder = group(torso, side * 0.215, 0.38, 0);
      mesh(limbGeometry(0.058, 0.046, 0.29), M.top, shoulder);
      const elbow = group(shoulder, 0, -0.29, 0);
      mesh(limbGeometry(0.046, 0.038, 0.26), top === 'tee' ? M.skin : M.top, elbow);
      mesh(new THREE.BoxGeometry(0.05, 0.1, 0.08), M.skin, elbow, 0, -0.31, 0.01);
      arms.push({ shoulder, elbow, side });
    }
    const legs = [];
    for (const side of [-1, 1]) {
      const hip = group(hips, side * 0.09, 0, 0);
      mesh(limbGeometry(0.088, 0.064, 0.43, 1, 0.95), M.legs, hip);
      const knee = group(hip, 0, -0.43, 0);
      mesh(limbGeometry(0.064, 0.05, 0.43), M.legs, knee);
      const ankle = group(knee, 0, -0.43, 0);
      mesh(new THREE.BoxGeometry(0.11, 0.09, 0.26), M.shoe, ankle, 0, -0.035, 0.05);
      legs.push({ hip, knee, ankle, side });
    }

    const blob = this.blob(0.85);
    this.scene.remove(blob);
    root.add(blob);

    root.userData.rig = { hips, torso, head, arms, legs, blob, owned, air: 0, gesture: null };
    return { root, body };
  }

  // A person read from a photo: the vagrant-story-character pattern's own modeller and painter
  // (jpka/patterns-garden#13) build the rigid pieces and the 16-colour texture page, and each bone
  // becomes a group here, so the courtyard's walk, jump and emote poses move it like anyone else.
  buildLookAvatar(look) {
    const c = CharacterSchema.parse(look);
    const mesh = buildMesh(c);
    const tex = paint(c, mesh);
    const owned = [];

    const map = new THREE.DataTexture(textureRGBA(tex, mesh), tex.w, tex.h, THREE.RGBAFormat);
    map.colorSpace = THREE.NoColorSpace;
    map.magFilter = map.minFilter = THREE.NearestFilter;
    map.generateMipmaps = false;
    map.needsUpdate = true;
    const mat = this.makeMaterial(map, 'lit');
    // Layers that lie on what they cover (a jacket's hem, hair over the head) were sorted forward
    // by the console's ordering table; with a depth buffer they are pulled forward instead.
    const over = this.makeMaterial(map, 'lit');
    over.polygonOffset = true;
    over.polygonOffsetFactor = -1;
    over.polygonOffsetUnits = -4;
    owned.push(map, mat, over);

    const islands = new Map(mesh.islands.map((i) => [i.id, i]));
    const pivots = new Map(mesh.bones.map((b) => [b.name, b.pivot]));
    const tris = new Map(); // `${bone}:${layer}` -> { pos: [], uv: [] }
    for (const f of mesh.faces) {
      const isl = islands.get(f.island);
      const bone = mesh.vertices[f.v[0]].bone;
      const pv = pivots.get(bone);
      const key = `${bone}:${f.bias ? 1 : 0}`;
      if (!tris.has(key)) tris.set(key, { pos: [], uv: [] });
      const t = tris.get(key);
      const corner = (k) => {
        const p = mesh.vertices[f.v[k]].p;
        t.pos.push(p[0] - pv[0], p[1] - pv[1], p[2] - pv[2]);
        t.uv.push((isl.x + f.uv[k][0]) / tex.w, (isl.y + f.uv[k][1]) / tex.h);
      };
      for (let k = 1; k + 1 < f.v.length; k++) {
        corner(0); corner(k); corner(k + 1);
        if (f.doubleSided) { corner(0); corner(k + 1); corner(k); }
      }
    }

    const root = new THREE.Group();
    const body = new THREE.Group();
    root.add(body);
    const groups = {};
    for (const b of mesh.bones) {
      const g = new THREE.Group();
      const parentPivot = b.parent ? pivots.get(b.parent) : [0, 0, 0];
      g.position.set(b.pivot[0] - parentPivot[0], b.pivot[1] - parentPivot[1], b.pivot[2] - parentPivot[2]);
      (b.parent ? groups[b.parent] : body).add(g);
      groups[b.name] = g;
      for (const layer of [0, 1]) {
        const t = tris.get(`${b.name}:${layer}`);
        if (!t) continue;
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(t.pos, 3));
        geo.setAttribute('uv', new THREE.Float32BufferAttribute(t.uv, 2));
        geo.computeVertexNormals();
        owned.push(geo);
        g.add(new THREE.Mesh(geo, layer ? over : mat));
      }
    }

    // The pattern names sides from the character's point of view: their left is +x.
    const arms = [['R', -1], ['L', 1]].map(([s, side]) => ({ shoulder: groups[`upperArm${s}`], elbow: groups[`forearm${s}`], side }));
    const legs = [['R', -1], ['L', 1]].map(([s, side]) => ({ hip: groups[`thigh${s}`], knee: groups[`shin${s}`], ankle: groups[`foot${s}`], side }));

    const blob = this.blob(0.85);
    this.scene.remove(blob);
    root.add(blob);

    root.userData.rig = { hips: groups.pelvis, torso: groups.chest, head: groups.head, arms, legs, blob, owned, air: 0, gesture: null };
    return { root, body };
  }

  disposeAvatar(p) {
    super.disposeAvatar(p);
    for (const o of p.root.userData.rig.owned) o.dispose();
  }

  emote(id, index) {
    super.emote(id, index);
    const p = this.players.get(id);
    if (p) p.root.userData.rig.gesture = { index, t: 0 };
  }

  poseAvatar(p, s, dt) {
    const r = p.root.userData.rig;
    const w = p.walk;
    const t = this.time;
    r.air += ((p.grounded ? 0 : 1) - r.air) * damp(12, dt);
    const air = r.air;
    const sw = Math.sin(w) * s * (1 - air);

    p.body.position.y = Math.abs(Math.sin(w)) * 0.05 * s * (1 - air);
    p.body.rotation.z = 0;
    p.body.scale.setScalar(1);
    r.torso.rotation.x = 0.1 * s + Math.sin(t * 1.7) * 0.015;
    r.torso.rotation.y = -sw * 0.12;
    r.head.rotation.x = -0.08 * s;
    r.head.rotation.z = 0;

    for (const L of r.legs) {
      const phase = L.side < 0 ? 1 : -1;
      L.hip.rotation.x = -sw * 0.65 * phase - air * 0.55;
      L.knee.rotation.x = (s * 1.1 * Math.max(0, Math.cos(w) * phase) + 0.04) * (1 - air) + air * 1.0;
      L.ankle.rotation.x = -0.1 * s * (1 - air) - air * 0.3;
    }
    for (const A of r.arms) {
      const phase = A.side < 0 ? -1 : 1;
      A.shoulder.rotation.x = -sw * 0.55 * phase - air * 0.6;
      A.shoulder.rotation.z = A.side * (0.07 + air * 0.5);
      A.elbow.rotation.x = -(0.2 + 0.45 * s) * (1 - air) - air * 0.9;
    }

    // Gestures for some emotes: a wave, both arms up, a laugh, a nod off.
    const g = r.gesture;
    if (g) {
      g.t += dt;
      const k = Math.min(1, g.t * 6, (1.8 - g.t) * 4);
      if (k <= 0) r.gesture = null;
      else if (g.index === 0) {
        const a = r.arms[1];
        a.shoulder.rotation.z = a.shoulder.rotation.z * (1 - k) + 2.6 * k;
        a.shoulder.rotation.x *= 1 - k;
        a.elbow.rotation.x = a.elbow.rotation.x * (1 - k);
        a.elbow.rotation.z = Math.sin(g.t * 14) * 0.5 * k;
      } else if (g.index === 3) {
        for (const a of r.arms) {
          a.shoulder.rotation.z = a.shoulder.rotation.z * (1 - k) + a.side * 2.7 * k;
          a.elbow.rotation.z = -a.side * 0.3 * k;
        }
      } else if (g.index === 2) {
        r.torso.rotation.x += Math.sin(g.t * 22) * 0.08 * k - 0.15 * k;
        r.head.rotation.x -= 0.3 * k;
      } else if (g.index === 5) {
        r.head.rotation.z = 0.45 * k;
        r.head.rotation.x += 0.3 * k;
      } else if (g.index === 1) {
        for (const a of r.arms) {
          a.shoulder.rotation.x = a.shoulder.rotation.x * (1 - k) - 1.1 * k;
          a.shoulder.rotation.z = a.shoulder.rotation.z * (1 - k) - a.side * 0.5 * k;
          a.elbow.rotation.x = a.elbow.rotation.x * (1 - k) - 1.3 * k;
        }
      }
      if (!r.gesture) for (const a of r.arms) a.elbow.rotation.z = 0;
    }

    r.blob.position.y = 0.02 - p.pos.y;
    r.blob.scale.setScalar(0.85 * Math.max(0.45, 1 - p.pos.y * 0.3));
  }

  // ---- drawing

  render() {
    const r = this.renderer;
    r.getDrawingBufferSize(this.size);
    const scale = Math.max(1, Math.floor(this.size.y / LINES));
    const w = Math.ceil(this.size.x / scale);
    const h = Math.ceil(this.size.y / scale);
    if (this.target.width !== w || this.target.height !== h) {
      this.target.setSize(w, h);
      this.u.uRes.value.set(w, h);
      this.post.uniforms.uRes.value.set(w, h);
    }
    this.post.uniforms.uScale.value = scale;

    const clear = r.getClearColor(new THREE.Color());
    const alpha = r.getClearAlpha();
    r.setRenderTarget(this.target);
    r.setClearColor(BG, 1);
    r.clear();
    this.camera.layers.set(0);
    r.render(this.scene, this.camera);
    r.setRenderTarget(null);
    r.setClearColor(clear, alpha);
    r.render(this.post.scene, this.post.camera);

    // Names and emotes on top, at the full resolution so they stay readable on a TV.
    r.clearDepth();
    this.camera.layers.set(OVERLAY_LAYER);
    r.render(this.scene, this.camera);
    this.camera.layers.enable(0);
  }

  dispose() {
    super.dispose();
    for (const t of this.textures.values()) t.dispose();
    this.target.dispose();
    this.post.scene.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
  }
}
