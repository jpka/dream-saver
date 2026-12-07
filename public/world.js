// The shared 3D room. Runs only on the host page: it owns the simulation and the rendering,
// and every TV just receives the resulting picture.

import * as THREE from 'three';
import { Cat, CAT_R } from './cat.js';

export const EMOTES = ['👋', '❤️', '😂', '🎉', '😮', '💤'];

// Name labels and emotes live on their own layer, so a scene that renders at a low resolution
// can still draw them crisply on top.
export const OVERLAY_LAYER = 1;

const ROOM = { minX: -10, maxX: 10, minZ: -7, maxZ: 7 };
const PLAYER_R = 0.4;
const BALL_R = 0.45;
const SPEED = 4.8;
const GRAVITY = -20;
const JUMP_V = 7.2;
const UP = new THREE.Vector3(0, 1, 0);

// ---------------------------------------------------------------------------
// Procedural textures (no image assets to ship)

export function canvasTexture(w, h, draw, repeat) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d'), w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  if (repeat) {
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeat[0], repeat[1]);
  }
  return tex;
}

export function seeded(seed) {
  return () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
}

const floorTexture = () => canvasTexture(512, 512, (g, w, h) => {
  const rnd = seeded(7);
  const rows = 8;
  const rh = h / rows;
  for (let r = 0; r < rows; r++) {
    let x = -rnd() * 200;
    while (x < w) {
      const len = 160 + rnd() * 200;
      const l = 30 + rnd() * 10;
      g.fillStyle = `hsl(${24 + rnd() * 8}, ${38 + rnd() * 12}%, ${l}%)`;
      g.fillRect(x, r * rh, len, rh);
      g.fillStyle = 'rgba(0,0,0,0.35)';
      g.fillRect(x, r * rh, 2, rh);
      x += len;
    }
    g.fillStyle = 'rgba(0,0,0,0.4)';
    g.fillRect(0, r * rh, w, 2);
  }
  g.globalAlpha = 0.06;
  for (let i = 0; i < 1400; i++) {
    g.fillStyle = rnd() > 0.5 ? '#000' : '#fff';
    g.fillRect(rnd() * w, rnd() * h, 30 + rnd() * 60, 1);
  }
}, [3, 2]);

const rugTexture = () => canvasTexture(512, 512, (g, w) => {
  const colors = ['#2b8a8a', '#e8c07a', '#2b8a8a', '#c4566d', '#2b8a8a', '#e8c07a', '#1f6b6b'];
  colors.forEach((c, i) => {
    g.fillStyle = c;
    g.beginPath();
    g.arc(w / 2, w / 2, (w / 2) * (1 - i / colors.length), 0, Math.PI * 2);
    g.fill();
  });
});

const skyTexture = () => canvasTexture(512, 320, (g, w, h) => {
  const grad = g.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, '#0b1040');
  grad.addColorStop(0.7, '#3a2a6e');
  grad.addColorStop(1, '#a3597a');
  g.fillStyle = grad;
  g.fillRect(0, 0, w, h);
  const rnd = seeded(3);
  for (let i = 0; i < 120; i++) {
    g.fillStyle = `rgba(255,255,255,${0.3 + rnd() * 0.7})`;
    g.fillRect(rnd() * w, rnd() * h * 0.75, 1.5, 1.5);
  }
  g.fillStyle = '#fff6d8';
  g.shadowColor = '#fff6d8';
  g.shadowBlur = 30;
  g.beginPath();
  g.arc(w * 0.72, h * 0.3, 34, 0, Math.PI * 2);
  g.fill();
});

const ballTexture = () => canvasTexture(256, 128, (g, w, h) => {
  const stripes = ['#ff6b6b', '#ffffff', '#4dabf7', '#ffffff', '#ffd43b', '#ffffff'];
  stripes.forEach((c, i) => {
    g.fillStyle = c;
    g.fillRect((i * w) / stripes.length, 0, w / stripes.length + 1, h);
  });
});

const glowTexture = () => canvasTexture(64, 64, (g, w) => {
  const grad = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.3, 'rgba(255,240,190,0.6)');
  grad.addColorStop(1, 'rgba(255,240,190,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, w, w);
});

function labelTexture(name, color) {
  return canvasTexture(320, 80, (g, w, h) => {
    g.font = 'bold 40px system-ui, sans-serif';
    const tw = Math.min(w - 20, g.measureText(name).width + 36);
    const x = (w - tw) / 2;
    g.fillStyle = 'rgba(15,10,30,0.72)';
    g.beginPath();
    g.roundRect(x, 10, tw, h - 20, 26);
    g.fill();
    g.lineWidth = 5;
    g.strokeStyle = color;
    g.stroke();
    g.fillStyle = '#fff';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(name, w / 2, h / 2 + 2, tw - 24);
  });
}

// ---------------------------------------------------------------------------

const shared = {};
function sharedGeometry() {
  if (shared.body) return shared;
  shared.body = new THREE.CapsuleGeometry(0.36, 0.45, 6, 16);
  shared.head = new THREE.SphereGeometry(0.3, 20, 16);
  shared.eye = new THREE.SphereGeometry(0.085, 12, 10);
  shared.pupil = new THREE.SphereGeometry(0.045, 10, 8);
  shared.eyeMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3 });
  shared.pupilMat = new THREE.MeshBasicMaterial({ color: 0x111111 });
  return shared;
}

const angleLerp = (a, b, t) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;
export const damp = (rate, dt) => 1 - Math.exp(-rate * dt);

// The cozy room. Other scenes extend this class: the simulation (players, ball, camera) is
// shared, and a scene replaces the build*, avatar, texture and render methods.
export class World {
  static id = 'cozy';
  static label = 'Cozy room';

  constructor(renderer) {
    this.renderer = renderer;
    this.room = ROOM;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(48, 16 / 9, 0.1, 100);
    this.camera.layers.enable(OVERLAY_LAYER);
    this.camera.position.set(0, 10, 17);
    this.camLook = new THREE.Vector3(0, 0.5, -1);
    this.camera.lookAt(this.camLook);

    this.time = 0;
    this.camTime = 0; // clock of the idle camera's slow drift; held at 0 (centered) while rotation is off
    this.camRotate = true;
    this.players = new Map();
    this.colliders = [];
    this.effects = [];
    this.emoteTextures = new Map();

    this.setupRenderer();
    this.buildRoom();
    this.buildLights();
    this.buildBall();
    this.buildFireflies();
    this.cat = new Cat(this);
  }

  setupRenderer() {
    const r = this.renderer;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.15;
    this.scene.background = new THREE.Color(0x15102a);
    this.scene.fog = new THREE.Fog(0x15102a, 24, 48);
  }

  // Takes over the players, ball and camera of the scene being switched away from.
  adopt(old) {
    for (const p of old.players.values()) {
      if (p.leaving) continue;
      this.addPlayer(p);
      const q = this.players.get(p.id);
      q.pos.copy(p.pos);
      q.pos.y = 0;
      this.resolve(q.pos, PLAYER_R);
      q.root.position.copy(q.pos);
      q.input = { ...p.input };
      q.facing = p.facing;
    }
    this.ball.pos.copy(old.ball.pos);
    this.ball.vel.copy(old.ball.vel);
    this.resolve(this.ball.pos, BALL_R);
    this.cat.adopt(old.cat);
    this.camera.position.copy(old.camera.position);
    this.camLook.copy(old.camLook);
    this.camera.lookAt(this.camLook);
    this.time = old.time;
    this.camTime = old.camTime;
  }

  dispose() {
    const seen = new Set();
    const free = (x) => { if (x && !seen.has(x)) { seen.add(x); x.dispose(); } };
    this.scene.traverse((o) => {
      free(o.geometry);
      for (const m of [].concat(o.material || [])) {
        for (const v of Object.values(m)) if (v?.isTexture) free(v);
        for (const u of Object.values(m.uniforms || {})) if (u.value?.isTexture) free(u.value);
        free(m);
      }
    });
    for (const t of this.emoteTextures.values()) free(t);
    for (const k of Object.keys(shared)) delete shared[k];
  }

  // -------------------------------------------------------------------------
  // Scene construction

  box(w, h, d, color, x, y, z, opts = {}) {
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(w, h, d),
      new THREE.MeshStandardMaterial({ color, roughness: opts.roughness ?? 0.8, ...opts.mat }),
    );
    mesh.position.set(x, y, z);
    mesh.castShadow = opts.cast ?? true;
    mesh.receiveShadow = true;
    (opts.parent || this.scene).add(mesh);
    return mesh;
  }

  addBoxCollider(minX, maxX, minZ, maxZ) {
    this.colliders.push({ kind: 'box', minX, maxX, minZ, maxZ });
  }

  addCircleCollider(x, z, r) {
    this.colliders.push({ kind: 'circle', x, z, r });
  }

  buildRoom() {
    const s = this.scene;
    const ROOM = this.room;
    const W = ROOM.maxX - ROOM.minX;
    const D = ROOM.maxZ - ROOM.minZ;

    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(W, D),
      new THREE.MeshStandardMaterial({ map: floorTexture(), roughness: 0.75 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    s.add(floor);

    // A lip along the open front edge so the room reads as a stage.
    this.box(W + 0.6, 0.3, 0.3, 0x3b2a4a, 0, -0.1, ROOM.maxZ + 0.15, { cast: false });

    const wallColor = 0x5e4f8a;
    this.box(W + 0.6, 4.6, 0.3, wallColor, 0, 2.3, ROOM.minZ - 0.15, { cast: false });
    this.box(0.3, 4.6, D, wallColor, ROOM.minX - 0.15, 2.3, 0, { cast: false });
    this.box(0.3, 4.6, D, wallColor, ROOM.maxX + 0.15, 2.3, 0, { cast: false });
    const trim = 0xd8c8f0;
    this.box(W, 0.22, 0.06, trim, 0, 0.11, ROOM.minZ + 0.03, { cast: false });
    this.box(0.06, 0.22, D, trim, ROOM.minX + 0.03, 0.11, 0, { cast: false });
    this.box(0.06, 0.22, D, trim, ROOM.maxX - 0.03, 0.11, 0, { cast: false });

    // Window with a night sky.
    const sky = new THREE.Mesh(new THREE.PlaneGeometry(3.8, 2.3), new THREE.MeshBasicMaterial({ map: skyTexture(), toneMapped: false }));
    sky.position.set(5.2, 2.6, ROOM.minZ + 0.02);
    s.add(sky);
    const frame = 0xefe6ff;
    this.box(4.1, 0.14, 0.12, frame, 5.2, 3.8, ROOM.minZ + 0.06, { cast: false });
    this.box(4.1, 0.14, 0.12, frame, 5.2, 1.4, ROOM.minZ + 0.06, { cast: false });
    this.box(0.14, 2.5, 0.12, frame, 3.1, 2.6, ROOM.minZ + 0.06, { cast: false });
    this.box(0.14, 2.5, 0.12, frame, 7.3, 2.6, ROOM.minZ + 0.06, { cast: false });
    this.box(0.08, 2.4, 0.08, frame, 5.2, 2.6, ROOM.minZ + 0.06, { cast: false });
    this.box(4.4, 0.12, 0.35, frame, 5.2, 1.32, ROOM.minZ + 0.2, { cast: false });

    // Rug.
    const rug = new THREE.Mesh(
      new THREE.CylinderGeometry(3.3, 3.3, 0.03, 64),
      new THREE.MeshStandardMaterial({ map: rugTexture(), roughness: 1 }),
    );
    rug.position.set(0, 0.015, -2.6);
    rug.receiveShadow = true;
    s.add(rug);

    // Sofa against the back wall.
    const sofa = 0x2f7f8f;
    this.box(5, 0.6, 1.4, sofa, -2, 0.45, -6.1);
    this.box(5, 1.1, 0.35, sofa, -2, 1.05, -6.65);
    this.box(0.4, 0.9, 1.4, 0x286d7b, -4.3, 0.6, -6.1);
    this.box(0.4, 0.9, 1.4, 0x286d7b, 0.3, 0.6, -6.1);
    this.box(0.9, 0.5, 0.25, 0xffd43b, -3.4, 0.95, -6.3);
    this.box(0.9, 0.5, 0.25, 0xf783ac, -0.6, 0.95, -6.3);
    this.addBoxCollider(-4.5, 0.5, -6.85, -5.4);

    // Coffee table.
    const wood = 0x8a5a3c;
    this.box(2.4, 0.12, 1.2, wood, -2, 0.52, -3.4);
    for (const [dx, dz] of [[-1.05, -0.5], [1.05, -0.5], [-1.05, 0.5], [1.05, 0.5]]) {
      this.box(0.1, 0.46, 0.1, 0x5c3a26, -2 + dx, 0.23, -3.4 + dz);
    }
    const mug = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.09, 0.2, 16), new THREE.MeshStandardMaterial({ color: 0xff922b }));
    mug.position.set(-1.6, 0.68, -3.3);
    mug.castShadow = true;
    s.add(mug);
    this.addBoxCollider(-3.2, -0.8, -4.0, -2.8);

    // Bookshelf on the left wall.
    this.box(0.8, 3.2, 3.2, 0x4a2f22, ROOM.minX + 0.4, 1.6, -1);
    const bookColors = [0xff6b6b, 0x4dabf7, 0xffd43b, 0x69db7c, 0xda77f2, 0xff922b, 0xe9ecef];
    const rnd = seeded(11);
    for (let shelf = 0; shelf < 4; shelf++) {
      const y = 0.35 + shelf * 0.78;
      this.box(0.7, 0.05, 3.0, 0x6b4430, ROOM.minX + 0.45, y - 0.03, -1, { cast: false });
      let z = -2.4;
      while (z < 0.4) {
        const t = 0.1 + rnd() * 0.12;
        const h = 0.45 + rnd() * 0.22;
        this.box(0.5, h, t, bookColors[Math.floor(rnd() * bookColors.length)], ROOM.minX + 0.5, y + h / 2, z + t / 2, { cast: false });
        z += t + 0.02;
      }
    }
    this.addBoxCollider(ROOM.minX, ROOM.minX + 0.85, -2.65, 0.65);

    // Plants.
    const plant = (x, z) => {
      const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.32, 0.7, 20), new THREE.MeshStandardMaterial({ color: 0xc4566d, roughness: 0.7 }));
      pot.position.set(x, 0.35, z);
      pot.castShadow = true;
      s.add(pot);
      const leafMat = new THREE.MeshStandardMaterial({ color: 0x3f9b5a, roughness: 0.9, flatShading: true });
      for (const [dx, dy, dz, r] of [[0, 1.2, 0, 0.55], [0.3, 1.6, 0.1, 0.4], [-0.25, 1.55, -0.15, 0.42], [0.05, 1.95, 0, 0.3]]) {
        const leaf = new THREE.Mesh(new THREE.IcosahedronGeometry(r, 0), leafMat);
        leaf.position.set(x + dx, dy, z + dz);
        leaf.castShadow = true;
        s.add(leaf);
      }
      this.addCircleCollider(x, z, 0.5);
    };
    plant(ROOM.maxX - 0.8, ROOM.minZ + 0.8);
    plant(ROOM.minX + 0.8, ROOM.maxZ - 1.2);

    // Floor lamp with a warm light.
    const lx = ROOM.minX + 2.2;
    const lz = ROOM.minZ + 0.9;
    this.box(0.5, 0.06, 0.5, 0x222222, lx, 0.03, lz);
    this.box(0.06, 2.3, 0.06, 0x222222, lx, 1.15, lz);
    const shade = new THREE.Mesh(
      new THREE.CylinderGeometry(0.25, 0.42, 0.5, 20, 1, true),
      new THREE.MeshStandardMaterial({ color: 0xfff0d0, emissive: 0xffb36b, emissiveIntensity: 1.4, side: THREE.DoubleSide }),
    );
    shade.position.set(lx, 2.4, lz);
    s.add(shade);
    const lamp = new THREE.PointLight(0xffb36b, 22, 14, 2);
    lamp.position.set(lx, 2.3, lz);
    s.add(lamp);
    this.addCircleCollider(lx, lz, 0.35);

    // Bean bags.
    const beanbag = (x, z, color) => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.75, 24, 16), new THREE.MeshStandardMaterial({ color, roughness: 0.95 }));
      m.scale.set(1, 0.6, 1);
      m.position.set(x, 0.42, z);
      m.castShadow = true;
      m.receiveShadow = true;
      s.add(m);
      this.addCircleCollider(x, z, 0.72);
    };
    beanbag(6.6, 2.4, 0xff922b);
    beanbag(8.2, 3.9, 0xda77f2);
  }

  buildLights() {
    this.scene.add(new THREE.HemisphereLight(0xc9d6ff, 0x3a2a48, 1.1));
    const sun = new THREE.DirectionalLight(0xfff0dd, 1.9);
    sun.position.set(7, 14, 9);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    Object.assign(sun.shadow.camera, { left: -14, right: 14, top: 12, bottom: -12, near: 1, far: 40 });
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.03;
    this.scene.add(sun);
    this.sun = sun;
  }

  buildBall() {
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(BALL_R, 24, 16),
      new THREE.MeshStandardMaterial({ map: ballTexture(), roughness: 0.4 }),
    );
    mesh.castShadow = true;
    this.scene.add(mesh);
    this.ball = { mesh, pos: new THREE.Vector3(3, BALL_R, 0.5), vel: new THREE.Vector3() };
  }

  buildFireflies() {
    const count = 70;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    const rnd = seeded(5);
    this.fireflySeeds = Array.from({ length: count }, () => [rnd() * 20 - 10, rnd() * 14 - 7, 0.6 + rnd() * 3.4, rnd() * 10, 0.2 + rnd() * 0.4]);
    this.fireflies = new THREE.Points(geo, new THREE.PointsMaterial({
      size: 0.22,
      map: glowTexture(),
      color: 0xffe9a8,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    }));
    this.fireflies.frustumCulled = false;
    this.scene.add(this.fireflies);
  }

  get supportsShadows() { return true; }
  get supportsWobble() { return false; }
  setWobble() {}

  // The camera's slow idle swing around the room; off settles it on the centered view.
  setCameraRotation(on) { this.camRotate = on; }

  setShadows(on) {
    this.renderer.shadowMap.enabled = on;
    this.sun.castShadow = on;
    this.scene.traverse((o) => {
      if (o.material) o.material.needsUpdate = true;
    });
  }

  // The cat. A scene can override these to fit the cat to its look.
  catScale() { return 1.6; }

  // Places in this scene where the cat likes to nap, as [x, z]. Empty means anywhere.
  catNapSpots() { return [[0, -2.6], [5.2, -6.1], [-7.8, -5.6], [7.4, 3.1], [-2, 1.5]]; }

  catMaterial(sheet) {
    const map = new THREE.CanvasTexture(sheet);
    map.colorSpace = THREE.SRGBColorSpace;
    map.magFilter = map.minFilter = THREE.NearestFilter;
    map.generateMipmaps = false;
    // A little self-light keeps the white fur white under the room's purple fill.
    return new THREE.MeshStandardMaterial({ map, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.12, roughness: 0.9, side: THREE.DoubleSide });
  }

  // A soft shadow mesh that follows something along the floor, for scenes without shadow maps.
  groundShadow() { return null; }

  // -------------------------------------------------------------------------
  // Players

  makeLabelTexture(name, color) {
    return labelTexture(name, color);
  }

  makeEmoteTexture(emoji) {
    return canvasTexture(128, 128, (g) => {
      g.font = '96px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(emoji, 64, 72);
    });
  }

  // Returns { root, body }: root follows the player, body turns and bobs.
  buildAvatar({ color }) {
    const g = sharedGeometry();
    const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.5 });

    const root = new THREE.Group();
    const body = new THREE.Group();
    root.add(body);
    const torso = new THREE.Mesh(g.body, mat);
    torso.position.y = 0.585;
    const head = new THREE.Mesh(g.head, mat);
    head.position.y = 1.36;
    for (const m of [torso, head]) {
      m.castShadow = true;
      body.add(m);
    }
    for (const side of [-1, 1]) {
      const eye = new THREE.Mesh(g.eye, g.eyeMat);
      eye.position.set(side * 0.11, 1.42, 0.24);
      const pupil = new THREE.Mesh(g.pupil, g.pupilMat);
      pupil.position.set(side * 0.11, 1.42, 0.31);
      body.add(eye, pupil);
    }
    return { root, body };
  }

  // Animates the avatar for this frame. speed01 is 0 standing still, 1 at full run.
  poseAvatar(p, speed01) {
    const bob = p.grounded ? Math.abs(Math.sin(p.walk)) * speed01 * 0.12 : 0;
    p.body.rotation.z = p.grounded ? Math.sin(p.walk) * 0.08 * speed01 : 0;
    p.body.position.y = bob;
    p.body.scale.set(1 - p.squash * 0.5, 1 + p.squash, 1 - p.squash * 0.5);
  }

  // look: an optional character read from the player's photo (see public/vagrant/). Scenes that
  // can draw it do so in buildAvatar; the rest ignore it.
  addPlayer({ id, name, color, look = null }) {
    if (this.players.has(id)) return;
    const { root, body } = this.buildAvatar({ id, name, color, look });

    const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.makeLabelTexture(name, color), depthTest: false, transparent: true }));
    label.scale.set(2.0, 0.5, 1);
    label.position.y = 2.15;
    label.renderOrder = 10;
    label.layers.set(OVERLAY_LAYER);
    root.add(label);

    const spawn = this.findSpawn();
    root.position.copy(spawn);
    root.scale.setScalar(0.01);
    this.scene.add(root);

    this.players.set(id, {
      id, name, color, look, root, body, label,
      pos: spawn, vel: new THREE.Vector3(), vy: 0, grounded: true,
      input: { x: 0, y: 0 }, jumpBuffer: 0,
      facing: Math.PI, walk: 0, squash: 0, appear: 0, leaving: false,
    });
  }

  // A player chose (or cleared) a look from a photo: rebuild their avatar where they stand.
  setLook(id, look = null) {
    const p = this.players.get(id);
    if (!p || p.leaving || JSON.stringify(p.look ?? null) === JSON.stringify(look ?? null)) return;
    p.look = look;
    const { root, body } = this.buildAvatar(p);
    p.root.remove(p.label);
    this.scene.remove(p.root);
    this.disposeAvatar(p);
    root.add(p.label);
    root.position.copy(p.root.position);
    root.scale.copy(p.root.scale);
    this.scene.add(root);
    p.root = root;
    p.body = body;
  }

  disposeAvatar(p) {
    p.root.traverse((o) => { if (o.isSprite) { o.material.map.dispose(); o.material.dispose(); } });
  }

  removePlayer(id) {
    const p = this.players.get(id);
    if (p) p.leaving = true;
  }

  hasPlayer(id) {
    const p = this.players.get(id);
    return !!p && !p.leaving;
  }

  setInput(id, x, y) {
    const p = this.players.get(id);
    if (p) { p.input.x = x; p.input.y = y; }
  }

  jump(id) {
    const p = this.players.get(id);
    if (p) p.jumpBuffer = 0.18;
  }

  emote(id, index) {
    const p = this.players.get(id);
    const emoji = EMOTES[index];
    if (!p || !emoji) return;
    this.spawnEmote({ get root() { return p.root; }, alive: () => this.players.has(p.id) }, emoji, 2.7);
    if (index === 0 || index === 3) p.squash = -0.25;
    this.cat.onPlayerEmote(p, emoji);
  }

  // Floats an emoji above anything with a root Object3D (a player or the cat).
  spawnEmote(anchor, emoji, height) {
    if (!this.emoteTextures.has(emoji)) this.emoteTextures.set(emoji, this.makeEmoteTexture(emoji));
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.emoteTextures.get(emoji), depthTest: false, transparent: true }));
    sprite.renderOrder = 11;
    sprite.layers.set(OVERLAY_LAYER);
    this.scene.add(sprite);
    this.effects.push({ sprite, anchor, height, age: 0 });
  }

  findSpawn() {
    for (let i = 0; i < 40; i++) {
      const pos = new THREE.Vector3((Math.random() - 0.5) * 10, 0, Math.random() * 6 - 1);
      const clear = [...this.players.values()].every((p) => p.pos.distanceTo(pos) > 1.2)
        && this.cat.pos.distanceTo(pos) > 1.2
        && this.colliders.every((c) => !this.overlaps(c, pos, PLAYER_R + 0.2));
      if (clear) return pos;
    }
    return new THREE.Vector3(0, 0, 3);
  }

  overlaps(c, pos, r) {
    if (c.kind === 'circle') return Math.hypot(pos.x - c.x, pos.z - c.z) < c.r + r;
    const cx = Math.max(c.minX, Math.min(pos.x, c.maxX));
    const cz = Math.max(c.minZ, Math.min(pos.z, c.maxZ));
    return Math.hypot(pos.x - cx, pos.z - cz) < r;
  }

  // Pushes a circle out of walls and furniture. Returns the last contact normal (x, z) or null.
  resolve(pos, r) {
    const ROOM = this.room;
    let normal = null;
    if (pos.x < ROOM.minX + r) { pos.x = ROOM.minX + r; normal = [1, 0]; }
    if (pos.x > ROOM.maxX - r) { pos.x = ROOM.maxX - r; normal = [-1, 0]; }
    if (pos.z < ROOM.minZ + r) { pos.z = ROOM.minZ + r; normal = [0, 1]; }
    if (pos.z > ROOM.maxZ - r) { pos.z = ROOM.maxZ - r; normal = [0, -1]; }
    for (const c of this.colliders) {
      let dx, dz, reach;
      if (c.kind === 'circle') {
        dx = pos.x - c.x; dz = pos.z - c.z; reach = c.r + r;
      } else {
        const inside = pos.x > c.minX && pos.x < c.maxX && pos.z > c.minZ && pos.z < c.maxZ;
        if (inside) {
          // Center is inside the box: leave by the nearest face.
          const exits = [[pos.x - c.minX, -1, 0], [c.maxX - pos.x, 1, 0], [pos.z - c.minZ, 0, -1], [c.maxZ - pos.z, 0, 1]];
          const [d, nx, nz] = exits.sort((a, b) => a[0] - b[0])[0];
          pos.x += nx * (d + r);
          pos.z += nz * (d + r);
          normal = [nx, nz];
          continue;
        }
        dx = pos.x - Math.max(c.minX, Math.min(pos.x, c.maxX));
        dz = pos.z - Math.max(c.minZ, Math.min(pos.z, c.maxZ));
        reach = r;
      }
      const d = Math.hypot(dx, dz);
      if (d < reach && d > 1e-6) {
        pos.x += (dx / d) * (reach - d);
        pos.z += (dz / d) * (reach - d);
        normal = [dx / d, dz / d];
      }
    }
    return normal;
  }

  // -------------------------------------------------------------------------
  // Simulation

  update(dt) {
    this.time += dt;

    // Joystick "up" always means "away from the TV", whatever the camera is doing.
    const fwd = new THREE.Vector3();
    this.camera.getWorldDirection(fwd);
    fwd.y = 0;
    fwd.normalize();
    const right = new THREE.Vector3().crossVectors(fwd, UP);

    for (const [id, p] of this.players) {
      if (p.leaving) {
        p.appear -= dt * 4;
        if (p.appear <= 0) {
          this.scene.remove(p.root);
          this.disposeAvatar(p);
          this.players.delete(id);
          continue;
        }
      } else {
        p.appear = Math.min(1, p.appear + dt * 3);
      }

      const want = new THREE.Vector3()
        .addScaledVector(right, p.input.x)
        .addScaledVector(fwd, -p.input.y);
      if (want.lengthSq() > 1) want.normalize();
      want.multiplyScalar(SPEED);
      p.vel.lerp(want, damp(12, dt));
      p.pos.x += p.vel.x * dt;
      p.pos.z += p.vel.z * dt;

      p.jumpBuffer -= dt;
      if (p.jumpBuffer > 0 && p.grounded) {
        p.vy = JUMP_V;
        p.grounded = false;
        p.jumpBuffer = 0;
        p.squash = 0.2;
        this.cat.onPlayerJump(p);
      }
      p.vy += GRAVITY * dt;
      p.pos.y += p.vy * dt;
      if (p.pos.y <= 0) {
        if (!p.grounded && p.vy < -5) p.squash = -0.3;
        p.pos.y = 0;
        p.vy = 0;
        p.grounded = true;
      }
      this.resolve(p.pos, PLAYER_R);
    }

    // Players nudge each other apart.
    const list = [...this.players.values()].filter((p) => !p.leaving);
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i].pos;
        const b = list[j].pos;
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const d = Math.hypot(dx, dz);
        if (d < PLAYER_R * 2 && d > 1e-6 && Math.abs(a.y - b.y) < 1.2) {
          const push = (PLAYER_R * 2 - d) / 2;
          a.x -= (dx / d) * push; a.z -= (dz / d) * push;
          b.x += (dx / d) * push; b.z += (dz / d) * push;
        }
      }
    }

    this.cat.update(dt, list);
    this.updateBall(dt, [
      ...list.map((p) => ({ pos: p.pos, vel: p.vel, r: PLAYER_R, tall: 0.9 })),
      { pos: this.cat.pos, vel: this.cat.vel, r: CAT_R, tall: 0.5 },
    ]);

    for (const p of this.players.values()) {
      const speed = Math.hypot(p.vel.x, p.vel.z);
      if (speed > 0.3) p.facing = angleLerp(p.facing, Math.atan2(p.vel.x, p.vel.z), damp(14, dt));
      p.walk += speed * dt * 3.2;
      p.squash += (0 - p.squash) * damp(10, dt);
      p.root.position.set(p.pos.x, p.pos.y, p.pos.z);
      p.root.scale.setScalar(Math.max(0.001, easeOutBack(p.appear)));
      p.body.rotation.y = p.facing;
      this.poseAvatar(p, Math.min(speed / SPEED, 1), dt);
    }

    for (let i = this.effects.length - 1; i >= 0; i--) {
      const fx = this.effects[i];
      fx.age += dt;
      const t = fx.age / 1.8;
      const pp = fx.anchor.root.position;
      fx.sprite.position.set(pp.x, pp.y + fx.height + t * 1.0, pp.z);
      fx.sprite.scale.setScalar(0.9 * Math.min(1, easeOutBack(Math.min(1, fx.age * 4))));
      fx.sprite.material.opacity = t < 0.7 ? 1 : Math.max(0, 1 - (t - 0.7) / 0.3);
      if (t >= 1 || !fx.anchor.alive()) {
        this.scene.remove(fx.sprite);
        fx.sprite.material.dispose();
        this.effects.splice(i, 1);
      }
    }

    this.updateFireflies();
    this.updateCamera(dt, list);
  }

  // bodies: anything that can push the ball, as { pos, vel, r, tall }.
  updateBall(dt, bodies) {
    const b = this.ball;
    for (const p of bodies) {
      if (p.pos.y > p.tall) continue;
      const dx = b.pos.x - p.pos.x;
      const dz = b.pos.z - p.pos.z;
      const d = Math.hypot(dx, dz);
      if (d < BALL_R + p.r && d > 1e-6) {
        const nx = dx / d;
        const nz = dz / d;
        b.pos.x = p.pos.x + nx * (BALL_R + p.r);
        b.pos.z = p.pos.z + nz * (BALL_R + p.r);
        const rel = (b.vel.x - p.vel.x) * nx + (b.vel.z - p.vel.z) * nz;
        if (rel < 0) {
          b.vel.x -= 1.6 * rel * nx;
          b.vel.z -= 1.6 * rel * nz;
          b.vel.x += nx * 1.5;
          b.vel.z += nz * 1.5;
          if (-rel > 3 && b.pos.y <= BALL_R + 0.01) b.vel.y = 3.5;
        }
      }
    }
    b.vel.y += GRAVITY * 0.6 * dt;
    b.pos.addScaledVector(b.vel, dt);
    if (b.pos.y < BALL_R) {
      b.pos.y = BALL_R;
      b.vel.y = Math.abs(b.vel.y) > 1 ? -b.vel.y * 0.55 : 0;
      const f = Math.exp(-dt * 0.9);
      b.vel.x *= f;
      b.vel.z *= f;
    }
    const n = this.resolve(b.pos, BALL_R);
    if (n) {
      const vn = b.vel.x * n[0] + b.vel.z * n[1];
      if (vn < 0) {
        b.vel.x -= 1.8 * vn * n[0];
        b.vel.z -= 1.8 * vn * n[1];
      }
    }
    const speed = Math.hypot(b.vel.x, b.vel.z);
    if (speed > 0.01) {
      const axis = new THREE.Vector3(b.vel.z, 0, -b.vel.x).normalize();
      b.mesh.rotateOnWorldAxis(axis, (speed * dt) / BALL_R);
    }
    b.mesh.position.copy(b.pos);
  }

  updateFireflies() {
    const pos = this.fireflies.geometry.attributes.position;
    const t = this.time;
    this.fireflySeeds.forEach(([x, z, y, ph, sp], i) => {
      pos.setXYZ(
        i,
        x + Math.sin(t * sp + ph) * 1.2,
        y + Math.sin(t * sp * 1.7 + ph * 2) * 0.4,
        z + Math.cos(t * sp * 0.8 + ph) * 1.2,
      );
    });
    pos.needsUpdate = true;
  }

  // Keeps everyone in frame: the camera drifts toward the group and pulls back as it spreads.
  updateCamera(dt, players) {
    let target;
    let spread;
    let pos;
    this.camTime = this.camRotate ? this.camTime + dt : 0;
    if (players.length === 0) {
      const t = this.camTime;
      target = new THREE.Vector3(Math.sin(t * 0.11) * 1.5, 0.6, -1.5);
      pos = new THREE.Vector3(Math.sin(t * 0.07) * 5, 8.5 + Math.sin(t * 0.05), 15.5);
    } else {
      const c = new THREE.Vector3();
      for (const p of players) c.add(p.pos);
      c.divideScalar(players.length);
      spread = 2.5;
      for (const p of players) spread = Math.max(spread, Math.hypot(p.pos.x - c.x, p.pos.z - c.z));
      target = new THREE.Vector3(c.x * 0.6, 0.8, -1 + (c.z + 1) * 0.6);
      pos = new THREE.Vector3(target.x * 0.5, 6 + spread * 0.65, target.z + 8 + spread * 0.95);
    }
    const k = damp(1.8, dt);
    this.camLook.lerp(target, k);
    this.camera.position.lerp(pos, k);
    this.camera.lookAt(this.camLook);
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }
}

function easeOutBack(t) {
  const c1 = 1.4;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}
