// Measures a person in a photograph, in the browser. A port of analyze.py from the
// vagrant-story-character pattern (jpka/patterns-garden#13): the same two MediaPipe models,
// the same regions and the same numbers, as a PhotoAnalysis that character.js's
// characterFromPhoto() turns into a character. The photo never leaves the phone.
//
// The MediaPipe runtime is served from node_modules by the server (/vendor/mediapipe/), and the
// two models from /models/, which the server downloads once from Google's model storage.

import { FilesetResolver, PoseLandmarker, ImageSegmenter } from '/vendor/mediapipe/vision_bundle.mjs';

const BG = 0, HAIR = 1, BODY_SKIN = 2, FACE_SKIN = 3, CLOTHES = 4, OTHER = 5;
const CLASS_NAMES = ['background', 'hair', 'bodySkin', 'faceSkin', 'clothes', 'other'];
const MAX_SIDE = 1600;

let tasks = null;

/** Loads the runtime and both models (about 25 MB the first time). */
export function loadModels() {
  tasks ??= (async () => {
    const fileset = await FilesetResolver.forVisionTasks('/vendor/mediapipe/wasm');
    const [pose, seg] = await Promise.all([
      PoseLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: '/models/pose_landmarker_full.task', delegate: 'CPU' },
        runningMode: 'IMAGE', numPoses: 6, minPoseDetectionConfidence: 0.4, outputSegmentationMasks: true,
      }),
      ImageSegmenter.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: '/models/selfie_multiclass_256x256.tflite', delegate: 'CPU' },
        runningMode: 'IMAGE', outputCategoryMask: true, outputConfidenceMasks: false,
      }),
    ]);
    return { pose, seg };
  })().catch((e) => { tasks = null; throw e; });
  return tasks;
}

/** A photo file as a canvas, upright (EXIF) and no larger than MAX_SIDE. */
export async function loadPhoto(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * k));
  c.height = Math.max(1, Math.round(bmp.height * k));
  c.getContext('2d', { willReadFrequently: true }).drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  return c;
}

// ---------------------------------------------------------------- small numeric helpers

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const mul = (a, k) => [a[0] * k, a[1] * k];
const len = (a) => Math.hypot(a[0], a[1]);
const round = (v, d = 3) => Math.round(v * 10 ** d) / 10 ** d;

/** numpy.percentile with linear interpolation. */
function percentile(values, q) {
  const s = Float64Array.from(values).sort();
  if (!s.length) return 0;
  const pos = (s.length - 1) * (q / 100);
  const lo = Math.floor(pos);
  const hi = Math.min(s.length - 1, lo + 1);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}
const median = (values) => percentile(values, 50);

/** Per-channel median of n RGB rows. */
function medianRgb(px, rows) {
  const ch = (c) => median(rows.map((r) => px[r * 3 + c]));
  return [ch(0), ch(1), ch(2)];
}

/** Dominant colours of n RGB pixels (Float32Array n×3): [{rgb, share}], largest first. */
function kmeansColours(px, k = 3, iters = 12) {
  let n = px.length / 3;
  if (!n) return [];
  let x = px;
  if (n > 6000) {
    x = new Float32Array(6000 * 3);
    for (let i = 0; i < 6000; i++) {
      const j = Math.floor((i * (n - 1)) / 5999);
      x[i * 3] = px[j * 3]; x[i * 3 + 1] = px[j * 3 + 1]; x[i * 3 + 2] = px[j * 3 + 2];
    }
    n = 6000;
  }
  k = Math.min(k, n);
  // Deterministic init: spread along luminance.
  const order = [...Array(n).keys()].sort((a, b) => (x[a * 3] + x[a * 3 + 1] + x[a * 3 + 2]) - (x[b * 3] + x[b * 3 + 1] + x[b * 3 + 2]));
  const c = [];
  for (let j = 0; j < k; j++) {
    const r = order[k === 1 ? 0 : Math.floor((j * (n - 1)) / (k - 1))];
    c.push([x[r * 3], x[r * 3 + 1], x[r * 3 + 2]]);
  }
  const assign = () => {
    const a = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      let best = 0, bd = Infinity;
      for (let j = 0; j < k; j++) {
        const d = (x[i * 3] - c[j][0]) ** 2 + (x[i * 3 + 1] - c[j][1]) ** 2 + (x[i * 3 + 2] - c[j][2]) ** 2;
        if (d < bd) { bd = d; best = j; }
      }
      a[i] = best;
    }
    return a;
  };
  for (let it = 0; it < iters; it++) {
    const a = assign();
    for (let j = 0; j < k; j++) {
      const rows = [];
      for (let i = 0; i < n; i++) if (a[i] === j) rows.push(i);
      if (rows.length) c[j] = medianRgb(x, rows);
    }
  }
  const a = assign();
  const out = [];
  for (let j = 0; j < k; j++) {
    let cnt = 0;
    for (let i = 0; i < n; i++) if (a[i] === j) cnt++;
    if (cnt) out.push({ rgb: c[j].map((v) => Math.round(v)), share: cnt / n });
  }
  // Merge near-duplicates (within ~18 RGB units).
  const merged = [];
  for (const o of out.sort((p, q) => q.share - p.share)) {
    const m = merged.find((m) => m.rgb.reduce((s, v, i) => s + (v - o.rgb[i]) ** 2, 0) < 18 ** 2);
    if (m) m.share += o.share;
    else merged.push(o);
  }
  return merged.sort((p, q) => q.share - p.share);
}

// ---------------------------------------------------------------- the measurement

/**
 * Measures the largest person in the photo (a canvas from loadPhoto). Returns a PhotoAnalysis,
 * or throws with a message fit to show the person.
 */
export async function analyse(canvas) {
  const { pose, seg } = await loadModels();
  const W = canvas.width, H = canvas.height;
  const N = W * H;
  const g = canvas.getContext('2d', { willReadFrequently: true });
  const rgba = g.getImageData(0, 0, W, H).data;

  const res = pose.detect(canvas);
  if (!res.landmarks?.length) { res.close?.(); throw new Error('No person found in the photo.'); }

  // Pick the person whose mask is largest.
  const masks = res.segmentationMasks.map((m) => {
    const f = m.getAsFloat32Array();
    const out = new Uint8Array(m.width * m.height);
    let area = 0;
    for (let i = 0; i < out.length; i++) if (f[i] > 0.5) { out[i] = 1; area++; }
    return { out, area, w: m.width, h: m.height };
  });
  let idx = 0;
  masks.forEach((m, i) => { if (m.area > masks[idx].area) idx = i; });
  const lm = res.landmarks[idx];
  const wl = res.worldLandmarks[idx];
  const people = res.landmarks.length;
  const person = resample(masks[idx].out, masks[idx].w, masks[idx].h, W, H);
  res.close?.();

  const P = lm.map((l) => [l.x * W, l.y * H]);
  const vis = lm.map((l) => Math.min(l.visibility ?? 0, l.presence ?? 1));

  let x0 = W, x1 = -1, y0 = H, y1 = -1, count = 0;
  for (let i = 0; i < N; i++) {
    if (!person[i]) continue;
    const x = i % W, y = (i / W) | 0;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    count++;
  }
  if (count < 200) throw new Error('The person is too small in the photo to measure.');

  // Segment a padded crop around the person so the 256×256 model sees them large.
  const pad = Math.trunc(0.12 * Math.max(x1 - x0, y1 - y0)) + 4;
  const cx0 = Math.max(0, x0 - pad), cy0 = Math.max(0, y0 - pad), cx1 = Math.min(W, x1 + pad + 1), cy1 = Math.min(H, y1 + pad + 1);
  const crop = document.createElement('canvas');
  crop.width = cx1 - cx0;
  crop.height = cy1 - cy0;
  crop.getContext('2d').drawImage(canvas, cx0, cy0, crop.width, crop.height, 0, 0, crop.width, crop.height);
  const sres = seg.segment(crop);
  const cmMask = sres.categoryMask;
  const cm = resample(cmMask.getAsUint8Array(), cmMask.width, cmMask.height, crop.width, crop.height);
  sres.close?.();
  const cls = new Uint8Array(N);
  for (let y = cy0; y < cy1; y++) {
    for (let x = cx0; x < cx1; x++) {
      const i = y * W + x;
      // Only this person's pixels count; the segmenter may also see bystanders.
      cls[i] = person[i] ? cm[(y - cy0) * crop.width + (x - cx0)] : BG;
    }
  }

  // Masks are lists of pixel indices.
  const capsule = (a, b, r) => {
    const out = [];
    const bx0 = Math.trunc(Math.max(0, Math.min(a[0], b[0]) - r)), bx1 = Math.trunc(Math.min(W, Math.max(a[0], b[0]) + r + 1));
    const by0 = Math.trunc(Math.max(0, Math.min(a[1], b[1]) - r)), by1 = Math.trunc(Math.min(H, Math.max(a[1], b[1]) + r + 1));
    const d = sub(b, a);
    const L = d[0] * d[0] + d[1] * d[1] || 1;
    for (let y = by0; y < by1; y++) {
      for (let x = bx0; x < bx1; x++) {
        const t = Math.max(0, Math.min(1, ((x - a[0]) * d[0] + (y - a[1]) * d[1]) / L));
        if (Math.hypot(x - (a[0] + t * d[0]), y - (a[1] + t * d[1])) <= r) out.push(y * W + x);
      }
    }
    return out;
  };
  const circle = (c, r) => capsule(c, c, r);
  const polygon = (pts) => {
    const out = [];
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const bx0 = Math.max(0, Math.floor(Math.min(...xs))), bx1 = Math.min(W - 1, Math.ceil(Math.max(...xs)));
    const by0 = Math.max(0, Math.floor(Math.min(...ys))), by1 = Math.min(H - 1, Math.ceil(Math.max(...ys)));
    for (let y = by0; y <= by1; y++) {
      for (let x = bx0; x <= bx1; x++) {
        let inside = false;
        for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
          const [xi, yi] = pts[i], [xj, yj] = pts[j];
          if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
        }
        if (inside) out.push(y * W + x);
      }
    }
    return out;
  };
  const inPerson = (m) => m.filter((i) => person[i]);
  const union = (...ms) => [...new Set(ms.flat())];
  const frac = (m) => {
    const counts = [0, 0, 0, 0, 0, 0];
    for (const i of m) counts[cls[i]]++;
    const f = {};
    CLASS_NAMES.forEach((name, k) => { f[name] = m.length ? counts[k] / m.length : 0; });
    return [m.length, f];
  };
  const pixels = (m, classes) => {
    const sel = classes ? m.filter((i) => classes.includes(cls[i])) : m;
    const px = new Float32Array(sel.length * 3);
    sel.forEach((i, k) => { px[k * 3] = rgba[i * 4]; px[k * 3 + 1] = rgba[i * 4 + 1]; px[k * 3 + 2] = rgba[i * 4 + 2]; });
    return px;
  };
  const coloursOf = (m, classes = [CLOTHES], k = 3) => kmeansColours(pixels(m, classes), k);
  // The lit middle of a region: median colour of its 35th–80th luminance percentile.
  const midOf = (m, classes = [CLOTHES]) => {
    const px = pixels(m, classes);
    const n = px.length / 3;
    if (n < 8) return null;
    const l = new Float32Array(n);
    for (let i = 0; i < n; i++) l[i] = px[i * 3] * 0.299 + px[i * 3 + 1] * 0.587 + px[i * 3 + 2] * 0.114;
    const lo = percentile(l, 35), hi = percentile(l, 80);
    let rows = [];
    for (let i = 0; i < n; i++) if (l[i] >= lo && l[i] <= hi) rows.push(i);
    if (!rows.length) rows = [...Array(n).keys()];
    return medianRgb(px, rows).map((v) => Math.round(v));
  };
  const roundFrac = (f) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, round(v)]));

  const shoulderW = len(sub(P[11], P[12])) || 1;
  const hipW = len(sub(P[23], P[24])) || 1;
  const midSh = mul(add(P[11], P[12]), 0.5);
  const midHip = mul(add(P[23], P[24]), 0.5);
  const torsoLen = len(sub(midSh, midHip)) || 1;
  const unit = Math.max(shoulderW, 0.6 * torsoLen);

  const profile = (chain, r, bins = 12) => {
    const out = [];
    const segs = chain.slice(0, -1).map((a, i) => [a, chain[i + 1]]);
    const per = Math.floor(bins / segs.length);
    for (const [ai, bi] of segs) {
      const a = P[ai], b = P[bi];
      for (let k = 0; k < per; k++) {
        const pa = add(a, mul(sub(b, a), k / per));
        const pb = add(a, mul(sub(b, a), (k + 1) / per));
        const [n, f] = frac(inPerson(capsule(pa, pb, r)));
        out.push({ n, ...roundFrac(f) });
      }
    }
    return out;
  };
  const widthAt = (y, xa, xb) => {
    const row = Math.trunc(Math.max(0, Math.min(H - 1, y)));
    let w = 0;
    for (let x = Math.trunc(Math.max(0, xa)); x < Math.trunc(Math.min(W, xb)); x++) w += person[row * W + x];
    return w;
  };

  const regions = {};
  const torsoPoly = [
    add(P[11], mul(sub(P[11], P[12]), 0.08)), add(P[12], mul(sub(P[12], P[11]), 0.08)),
    add(P[24], mul(sub(P[24], P[23]), 0.15)), add(P[23], mul(sub(P[23], P[24]), 0.15)),
  ];
  const torso = inPerson(polygon(torsoPoly));
  {
    const [n, f] = frac(torso);
    regions.torso = { n, frac: f, colours: coloursOf(torso), mid: midOf(torso) };
  }

  // Torso grid: 3 columns × 4 rows, for open jackets, two-tone tops and belts.
  const torsoGrid = [];
  for (let row = 0; row < 4; row++) {
    const cells = [];
    for (let col = 0; col < 3; col++) {
      const t0 = row / 4, t1 = (row + 1) / 4, u0 = col / 3, u1 = (col + 1) / 3;
      const L0 = add(torsoPoly[1], mul(sub(torsoPoly[2], torsoPoly[1]), t0));
      const L1 = add(torsoPoly[1], mul(sub(torsoPoly[2], torsoPoly[1]), t1));
      const R0 = add(torsoPoly[0], mul(sub(torsoPoly[3], torsoPoly[0]), t0));
      const R1 = add(torsoPoly[0], mul(sub(torsoPoly[3], torsoPoly[0]), t1));
      const q = [add(L0, mul(sub(R0, L0), u0)), add(L0, mul(sub(R0, L0), u1)), add(L1, mul(sub(R1, L1), u1)), add(L1, mul(sub(R1, L1), u0))];
      const m = inPerson(polygon(q));
      const [n, f] = frac(m);
      cells.push({ n, frac: roundFrac(f), colours: coloursOf(m, [CLOTHES], 2), mid: midOf(m) });
    }
    torsoGrid.push(cells);
  }

  const limbR = { arm: 0.16 * unit, leg: 0.2 * unit };
  const profiles = {
    armL: profile([11, 13, 15], limbR.arm),
    armR: profile([12, 14, 16], limbR.arm),
    legL: profile([23, 25, 27], limbR.leg),
    legR: profile([24, 26, 28], limbR.leg),
  };
  // Between the legs: cloth here means a skirt or a dress.
  const kneeMid = mul(add(P[25], P[26]), 0.5);
  const ankleMid = mul(add(P[27], P[28]), 0.5);
  const legGap = [];
  for (let k = 0; k < 10; k++) {
    const pa = add(midHip, mul(sub(ankleMid, midHip), k / 10));
    const pb = add(midHip, mul(sub(ankleMid, midHip), (k + 1) / 10));
    const m = capsule(pa, pb, 0.06 * unit);
    let cl = 0, bg = 0, sk = 0;
    for (const i of m) { const c = cls[i]; if (c === CLOTHES || c === OTHER) cl++; if (c === BG) bg++; if (c === BODY_SKIN) sk++; }
    const n = Math.max(1, m.length);
    legGap.push({ n: m.length, clothes: round(cl / n), background: round(bg / n), skin: round(sk / n) });
  }

  for (const [name, chain] of [['upperArms', [[11, 13], [12, 14]]], ['forearms', [[13, 15], [14, 16]]], ['thighs', [[23, 25], [24, 26]]], ['shins', [[25, 27], [26, 28]]]]) {
    const r = /arm/i.test(name) ? limbR.arm : limbR.leg;
    const m = inPerson(union(...chain.map(([a, b]) => capsule(P[a], P[b], r))));
    const [n, f] = frac(m);
    regions[name] = { n, frac: f, colours: coloursOf(m), mid: midOf(m) };
  }

  const feet = inPerson(union(...[[27, 31], [29, 31], [28, 32], [30, 32]].map(([a, b]) => capsule(P[a], P[b], 0.12 * unit))));
  {
    const [n, f] = frac(feet);
    regions.feet = { n, frac: f, colours: coloursOf(feet, [CLOTHES, OTHER], 2), mid: midOf(feet, [CLOTHES, OTHER]) };
  }

  // Head: around the face landmarks, generous enough to include hair.
  const headC = mul(P.slice(0, 11).reduce(add, [0, 0]), 1 / 11);
  const earW = len(sub(P[7], P[8]));
  const headR = Math.max(earW * 0.9, 0.35 * shoulderW, 4);
  const head = inPerson(circle(headC, headR * 1.6));
  {
    const [n, f] = frac(head);
    regions.head = { n, frac: f, colours: coloursOf(head, [OTHER], 2), mid: midOf(head, [OTHER]) };
  }

  const hairNear = circle(headC, headR * 4).filter((i) => cls[i] === HAIR);
  const faceHead = head.filter((i) => cls[i] === FACE_SKIN);
  const bodySkin = [];
  for (let i = 0; i < N; i++) if (cls[i] === BODY_SKIN) bodySkin.push(i);
  const hair = { n: hairNear.length, faceN: faceHead.length };
  if (hairNear.length) {
    const hy = hairNear.map((i) => (i / W) | 0), hx = hairNear.map((i) => i % W);
    const lo = (a) => a.reduce((m, v) => (v < m ? v : m), Infinity);
    const hi = (a) => a.reduce((m, v) => (v > m ? v : m), -Infinity);
    Object.assign(hair, {
      colours: kmeansColours(pixels(hairNear), 2),
      mid: midOf(hairNear, [HAIR]),
      // In units of the head radius, relative to the head centre (y down).
      top: (lo(hy) - headC[1]) / headR,
      bottom: (percentile(hy, 97) - headC[1]) / headR,
      left: (lo(hx) - headC[0]) / headR,
      right: (hi(hx) - headC[0]) / headR,
      shoulderY: (midSh[1] - headC[1]) / headR,
    });
  }
  const skin = {
    face: kmeansColours(pixels(faceHead), 1),
    body: kmeansColours(pixels(bodySkin), 1),
    faceMid: midOf(faceHead, [FACE_SKIN]),
    bodyMid: midOf(bodySkin, [BODY_SKIN]),
    faceN: faceHead.length,
    bodyN: bodySkin.length,
  };

  // Eyes: a face seen from the front has dark marks (eyes, brows, frames) where the eye
  // landmarks are; the back of a head is hair or plain skin.
  const lum = (i) => rgba[i * 4] * 0.299 + rgba[i * 4 + 1] * 0.587 + rgba[i * 4 + 2] * 0.114;
  const eyeR = Math.max(2, 0.22 * earW);
  const eyeBand = capsule(P[3], P[6], eyeR * 1.2);
  const faceLum = faceHead.length ? median(faceHead.map(lum)) : 0;
  const eyeDark = [];
  let eyeHair = 0;
  for (const e of [2, 5]) {
    const m = circle(P[e], eyeR);
    if (!m.length) continue;
    eyeDark.push((faceLum - percentile(m.map(lum), 10)) / Math.max(1, faceLum));
    eyeHair += m.filter((i) => cls[i] === HAIR).length / m.length / 2;
  }
  const eyes = {
    contrast: round(eyeDark.length ? Math.min(...eyeDark) : 0),
    hair: round(eyeHair),
    radius: round(eyeR, 1),
    // Glasses: the segmenter's "others" class across the eye band.
    glasses: round(eyeBand.length ? eyeBand.filter((i) => cls[i] === OTHER).length / eyeBand.length : 0),
  };

  let facing = 'front';
  if (eyes.hair > 0.5 || (eyeR >= 5 && eyes.contrast < 0.12 && faceLum > 0)) facing = 'back';
  else if (Math.abs(P[11][0] - P[12][0]) < 0.35 * torsoLen) facing = 'side';

  const widths = {
    shoulders: shoulderW, hips: hipW, torsoLength: torsoLen, headRadius: headR,
    chest: widthAt(midSh[1] + 0.25 * torsoLen, midSh[0] - 1.5 * unit, midSh[0] + 1.5 * unit),
    waist: widthAt(midSh[1] + 0.7 * torsoLen, midSh[0] - 1.5 * unit, midSh[0] + 1.5 * unit),
    hipLine: widthAt(midHip[1] + 0.05 * torsoLen, midHip[0] - 1.5 * unit, midHip[0] + 1.5 * unit),
    knees: widthAt(kneeMid[1], kneeMid[0] - 1.5 * unit, kneeMid[0] + 1.5 * unit),
  };

  return {
    version: 1,
    image: { width: W, height: H },
    people,
    personIndex: idx,
    bbox: [x0, y0, x1, y1],
    facing,
    // x, y in pixels; visibility 0..1 (0 when outside the frame).
    landmarks: P.map((p, i) => [round(p[0], 1), round(p[1], 1), p[0] >= 0 && p[0] < W && p[1] >= 0 && p[1] < H ? round(vis[i]) : 0]),
    world: wl.map((l) => [round(l.x, 4), round(l.y, 4), round(l.z, 4)]),
    regions,
    torsoGrid,
    profiles,
    legGap,
    hair,
    eyes,
    skin,
    widths: Object.fromEntries(Object.entries(widths).map(([k, v]) => [k, round(v, 1)])),
  };
}

/** Nearest-neighbour resample of a w×h byte mask to W×H (a no-op when the sizes match). */
function resample(src, w, h, W, H) {
  if (w === W && h === H) return src;
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const sy = Math.min(h - 1, Math.floor(((y + 0.5) * h) / H));
    for (let x = 0; x < W; x++) out[y * W + x] = src[sy * w + Math.min(w - 1, Math.floor(((x + 0.5) * w) / W))];
  }
  return out;
}
