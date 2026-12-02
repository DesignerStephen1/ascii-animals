/**
 * Jellyfish in 3D, for rave mode (Undertone). After the Clay project's 3D birds: a real scene with a
 * camera, everything projected through it, so perspective, foreshortening and parallax are true.
 *
 * You're in the water with them, and they all swim the same way: out of the distance, toward you.
 * Far ones are small and lost in the haze near the middle of the view; as they come they grow and
 * spread outward, and pass you on every side. Every bell is tipped the same way, crown toward you
 * and up, so you always see it from the front and a little above, never from underneath.
 *
 *   bell       ray-traced, cell by cell: a dome (half an ellipsoid) that squeezes on each pulse.
 *              Translucent like the real thing: clear where it faces you, glowing where the surface
 *              turns away (the rim of the silhouette); the inside of the bell shows through the
 *              opening, darker. On it, in body coordinates, so they turn with it: radial canals,
 *              four horseshoe gonads, a dusting of dots on the crown, a bright scalloped margin
 *   tentacles  chains of points in the world that the bell drags along: they stream out behind it
 *              when it pulses forward and drift back to hanging when it coasts
 *   oral arms  four frilly ribbons from the middle, the same way, shorter and thicker
 *   snow       marine snow at every depth, drifting up, with parallax
 *
 * World units: X right, Y up, Z away from the camera. A jelly's own frame: z out of the top of the bell.
 */
import { SHARED_TUNING, type Animal, type Creature, type Flock } from "../flock";
import { INK_GLASS, INK_GLOW, INK_LIT, ink, type RGB } from "../ink";
import { clamp, frac, hash3, lerp, rand, smoothstep, TAU } from "../math";
import type { Pen } from "../renderer";

const NT = 10; // tentacles
const NP = 16; // points per tentacle
const NA = 4; // oral arms
const NAP = 12; // points per arm
/** Where the bell's margin is, on the unit dome (z of the cut): a little below the equator. */
const CUT = -0.12;
const NEAR = 0.9;
const FAR = 13;

export interface Jelly3D extends Creature {
  X: number;
  Y: number;
  Z: number;
  VX: number;
  VY: number;
  VZ: number;
  /** The way the top of the bell points (unit). */
  ax: number;
  ay: number;
  az: number;
  /** Turn about its own axis, and how fast. */
  spin: number;
  spinRate: number;
  /** Bell radius, world units. */
  radius: number;
  /** Its lane: where it passes you, across (X) and up (Y), world units from the camera. */
  laneX: number;
  laneY: number;
  seed: number;
  phase: number;
  squeeze: number;
  beatAt: number;
  punch: number;
  /** When it appeared (it fades in out of the haze). */
  born: number;
  /** Camera depth this frame. */
  zc: number;
  tent: Float32Array;
  arms: Float32Array;
}

const DEFAULTS = {
  ...SHARED_TUNING,
  detail: 1.45,
  speed: 1,
  sway: 0.12,
  fog: 0.7,
  trail: 0.8,
  trailFade: 0.6,
  sparkle: 0.08,
  pulseRate: 1,
  pulsePower: 1,
  pulseGlow: 1,
  tentacles: 1,
  /** Pulse on the music's beats instead of each on its own clock. */
  beatSync: false,
  /**
   * Waves: nobody is there until releaseWave() sends some out; each swims past you once and is
   * gone. Off: the water is always populated, and whoever passes you comes round again.
   */
  waves: false,
};
type K = typeof DEFAULTS;

const CROWN: RGB = [255, 176, 232];
const BODY: RGB = [226, 60, 182];
const RIM: RGB = [255, 206, 242];
/** The margin, canals and gonads: saturated, so the lit cells glow pink instead of going grey. */
const MARGIN: RGB = [255, 96, 206];
const CANAL: RGB = [236, 84, 196];
const GONAD: RGB = [255, 150, 226];
/** Light from the upper left, a little toward you; and the highlight it makes. */
const LIGHT = (() => {
  const v = [-0.45, 0.8, -0.4];
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
})();
const INNER: RGB = [150, 40, 130];
const TENTACLE: RGB = [236, 110, 208];
const FRILL: RGB = [255, 210, 240];
const CORE: RGB = [204, 60, 172];
const SNOW: RGB = [255, 176, 228];

// ── camera ──────────────────────────────────────────────────────────

export const cam = { x: 0, y: 0, z: 0, cx: 0, cy: 0, f: 1 };
/** The last projected point: screen x, y and camera depth. */
const S = [0, 0, 0];

/** Frame the camera for this screen; it drifts slowly so near and far slide past each other. */
function setCamera(flock: Flock<any>) {
  const t = flock.time;
  cam.cx = flock.width / 2;
  cam.cy = flock.height / 2;
  cam.f = Math.max(flock.width, flock.height * 1.4) * 0.62;
  cam.x = 0.45 * Math.sin(t * 0.061);
  cam.y = 0.22 * Math.sin(t * 0.047 + 1.3);
  cam.z = 0;
}

function project(x: number, y: number, z: number) {
  const zc = Math.max(0.05, z - cam.z);
  S[0] = cam.cx + (cam.f * (x - cam.x)) / zc;
  S[1] = cam.cy - (cam.f * (y - cam.y)) / zc;
  S[2] = zc;
}

/** Aerial perspective: crisp up close, lost in the haze far off. */
function haze(zc: number, fog: number) {
  return Math.min(0.93, fog * 1.25 * clamp((zc - 2) / (FAR - 2), 0, 1) ** 0.75);
}

// ── a jelly's frame ─────────────────────────────────────────────────

/** Its axes in the world: ex, ey across the bell (turned by spin), ez out of the top. */
const EX = [0, 0, 0];
const EY = [0, 0, 0];
const EZ = [0, 0, 0];

function frame(j: Jelly3D) {
  EZ[0] = j.ax;
  EZ[1] = j.ay;
  EZ[2] = j.az;
  // Any vector not along the axis, crossed with it, gives a first sideways axis.
  let rx = 0, ry = 0, rz = 1;
  if (Math.abs(j.az) > 0.9) [rx, ry, rz] = [1, 0, 0];
  let x0 = ry * j.az - rz * j.ay;
  let y0 = rz * j.ax - rx * j.az;
  let z0 = rx * j.ay - ry * j.ax;
  const l = Math.hypot(x0, y0, z0) || 1;
  x0 /= l;
  y0 /= l;
  z0 /= l;
  const x1 = j.ay * z0 - j.az * y0;
  const y1 = j.az * x0 - j.ax * z0;
  const z1 = j.ax * y0 - j.ay * x0;
  const c = Math.cos(j.spin);
  const s = Math.sin(j.spin);
  EX[0] = x0 * c + x1 * s;
  EX[1] = y0 * c + y1 * s;
  EX[2] = z0 * c + z1 * s;
  EY[0] = x1 * c - x0 * s;
  EY[1] = y1 * c - y0 * s;
  EY[2] = z1 * c - z0 * s;
}

/** Bell radii this moment: across (a) and up (b), squeezing narrower and taller on each pulse. */
function radii(j: Jelly3D, k: K) {
  const a = j.radius * k.size * (1 - 0.16 * j.squeeze);
  const b = j.radius * k.size * 0.78 * (1 + 0.22 * j.squeeze);
  return [a, b];
}

/** A point in the jelly's frame (world units) → world, into W. */
const W = [0, 0, 0];
function toWorld(j: Jelly3D, lx: number, ly: number, lz: number) {
  W[0] = j.X + EX[0] * lx + EY[0] * ly + EZ[0] * lz;
  W[1] = j.Y + EX[1] * lx + EY[1] * ly + EZ[1] * lz;
  W[2] = j.Z + EX[2] * lx + EY[2] * ly + EZ[2] * lz;
}

// ── placing, swimming ───────────────────────────────────────────────

/**
 * The way every bell points: toward you and up, about 50° above the line to the camera. From there you
 * look onto the crown and the near side of the dome, with the tentacles trailing away behind and
 * below. (The camera stays on the crown side of every bell on screen, so no underside.)
 */
const TILT = 0.88;
const AXIS = [0, Math.sin(TILT), -Math.cos(TILT)];

/** The wave being released: where on screen it comes out of, and how many are still to come. */
const pending = { x: 0, y: 0, left: 0, sent: 0 };
/** Most jellyfish in the water at once. */
const MOST = 48;

/**
 * Send a wave of n jellyfish out of the screen point `from` (say, the DJ's hand): they appear there
 * one after another, small and far away, surge out, and spread into their lanes as they come at you.
 * Needs the flock's population pinned (count) and the `waves` knob on. Returns how many were sent.
 */
export function releaseWave(flock: Flock<Jelly3D>, n: number, from: { x: number; y: number }) {
  const room = Math.max(0, MOST - flock.creatures.length - pending.left);
  n = Math.min(n, room);
  if (n <= 0) return 0;
  pending.x = from.x;
  pending.y = from.y;
  pending.left += n;
  pending.sent = 0;
  flock.count = flock.creatures.length + pending.left;
  return n;
}

/** Start a jelly of the pending wave: at the wave's source on screen, far off, surging toward you. */
function launch(j: Jelly3D, flock: Flock<any>) {
  place(j, flock, false);
  j.Z = rand(FAR * 0.74, FAR * 0.95);
  // Where that screen point is at this distance; its lane then draws it outward as it comes.
  j.X = cam.x + ((pending.x - cam.cx) * j.Z) / cam.f + rand(-0.5, 0.5);
  j.Y = cam.y - ((pending.y - cam.cy) * j.Z) / cam.f + rand(-0.4, 0.4);
  j.VZ = -rand(2.5, 5);
  // One after another, a stream out of the hand rather than a pop.
  j.born = flock.time + pending.sent * 0.055;
  j.punch = 1;
  pending.sent++;
  pending.left--;
  resetChains(j);
}

/** Put a jelly in a lane: far off in the haze, or (anywhere) at any distance along it. */
function place(j: Jelly3D, flock: Flock<any>, anywhere: boolean) {
  setCamera(flock);
  // Lanes ring the camera, wider than tall, clear of the very middle so nothing swims through your face.
  const phi = rand(0, TAU);
  const r = rand(0.75, 4.4);
  j.laneX = Math.cos(phi) * r * 1.45;
  j.laneY = Math.sin(phi) * r * 0.7 - 0.25;
  // The nearest it can be and still be on screen in that lane.
  const nearest = Math.max(1.6, Math.abs(j.laneX) / ((flock.width / 2 / cam.f) * 0.95), Math.abs(j.laneY) / ((flock.height / 2 / cam.f) * 0.95));
  j.Z = anywhere && nearest < FAR * 0.9 ? rand(nearest, FAR * 0.95) : rand(FAR * 0.82, FAR * 0.97);
  j.X = j.laneX;
  j.Y = j.laneY;
  j.VX = j.VY = j.VZ = 0;
  j.ax = AXIS[0];
  j.ay = AXIS[1];
  j.az = AXIS[2];
  if (!anywhere) j.born = flock.time;
  resetChains(j);
}

/** Tentacles and arms hanging straight down from the bell. */
function resetChains(j: Jelly3D) {
  frame(j);
  for (let i = 0; i < NT; i++) {
    for (let n = 0; n < NP; n++) {
      const o = (i * NP + n) * 3;
      j.tent[o] = j.X - EZ[0] * j.radius * (0.1 + n * 0.15);
      j.tent[o + 1] = j.Y - EZ[1] * j.radius * (0.1 + n * 0.15);
      j.tent[o + 2] = j.Z - EZ[2] * j.radius * (0.1 + n * 0.15);
    }
  }
  for (let i = 0; i < NA; i++) {
    for (let n = 0; n < NAP; n++) {
      const o = (i * NAP + n) * 3;
      j.arms[o] = j.X - EZ[0] * j.radius * (0.1 + n * 0.12);
      j.arms[o + 1] = j.Y - EZ[1] * j.radius * (0.1 + n * 0.12);
      j.arms[o + 2] = j.Z - EZ[2] * j.radius * (0.1 + n * 0.12);
    }
  }
}

/**
 * One chain: the root is pinned to the bell, every other point keeps where it was (so the chain
 * trails behind as the bell moves), sinks gently back toward hanging, wavers, and is pulled to
 * its segment length.
 */
function chain(pts: Float32Array, base: number, n: number, seg: number, rx: number, ry: number, rz: number, j: Jelly3D, t: number, dt: number, wave: number, fall: number) {
  pts[base] = rx;
  pts[base + 1] = ry;
  pts[base + 2] = rz;
  const sink = j.radius * 0.5 * dt;
  for (let i = 1; i < n; i++) {
    const o = base + i * 3;
    const w = Math.sin(t * 1.7 - i * 0.55 + wave) * j.radius * 0.35 * dt * (i / n);
    pts[o] += -EZ[0] * sink + EX[0] * w;
    // They hang as well as trail: without the fall they'd stream straight back, hidden behind the bell.
    pts[o + 1] += -EZ[1] * sink + EX[1] * w - fall * dt;
    pts[o + 2] += -EZ[2] * sink + EY[2] * w;
    const dx = pts[o] - pts[o - 3];
    const dy = pts[o + 1] - pts[o - 2];
    const dz = pts[o + 2] - pts[o - 1];
    const d = Math.hypot(dx, dy, dz) || 1;
    pts[o] = pts[o - 3] + (dx / d) * seg;
    pts[o + 1] = pts[o - 2] + (dy / d) * seg;
    pts[o + 2] = pts[o - 1] + (dz / d) * seg;
  }
}

export const jellyfish3d: Animal<Jelly3D> = {
  key: "jellyfish3d",
  label: "Jellyfish",
  swatch: [226, 60, 182],
  defaults: DEFAULTS,
  controls: [],
  area: 84000,
  max: 46,
  scale: 1,
  speed: 55,
  trail: { light: [200, 80, 170], dark: [255, 130, 214] },

  create(c, flock) {
    const j: Jelly3D = {
      ...c,
      X: 0, Y: 0, Z: 5, VX: 0, VY: 0, VZ: 0,
      ax: 0, ay: 1, az: 0,
      spin: rand(0, TAU),
      spinRate: rand(0.12, 0.3) * (Math.random() < 0.5 ? -1 : 1),
      radius: rand(0.34, 0.5),
      laneX: 0, laneY: 0,
      seed: rand(0, 100),
      phase: rand(0, TAU),
      squeeze: 0,
      beatAt: 0,
      punch: 0,
      // The first ones are already there; later ones fade in out of the haze.
      born: flock.time < 0.5 ? -10 : flock.time,
      zc: 5,
      tent: new Float32Array(NT * NP * 3),
      arms: new Float32Array(NA * NAP * 3),
    };
    if (pending.left > 0) launch(j, flock);
    else place(j, flock, true);
    return j;
  },

  update(j, flock, dt) {
    const k = flock.tuning as K;
    const t = flock.time;
    setCamera(flock);

    // In a wave, each waits its turn at the source (unseen) and then comes out.
    if (t < j.born) {
      project(j.X, j.Y, j.Z);
      j.x = S[0];
      j.y = S[1];
      j.zc = S[2];
      return;
    }

    // Pulse: a quick squeeze, then a slow relax. On the beat, if the music drives it.
    if (k.beatSync) {
      if (j.beatAt > 0 && t >= j.beatAt) {
        const cycles = j.phase / TAU;
        j.phase = (frac(cycles) > 0.4 ? Math.ceil(cycles) : Math.floor(cycles)) * TAU;
        j.beatAt = 0;
      }
      j.phase += dt * TAU * 0.6 * k.pulseRate;
      j.punch *= Math.exp(-dt * 2.5);
    } else {
      j.phase += dt * TAU * 0.6 * k.pulseRate * (0.9 + 0.2 * j.roll);
    }
    const p = frac(j.phase / TAU);
    j.squeeze = p < 0.22 ? smoothstep(0, 0.22, p) : 1 - smoothstep(0.22, 1, p);

    // Everyone holds the same heading, with a small wobble of its own (more when the music is
    // restless: the Sway knob).
    const wobble = 0.05 + 0.55 * k.sway;
    let wx = AXIS[0] + wobble * Math.sin(t * 0.43 + j.seed);
    let wy = AXIS[1] + wobble * 0.6 * Math.sin(t * 0.31 + j.seed * 1.9);
    let wz = AXIS[2];
    const wl = Math.hypot(wx, wy, wz);
    wx /= wl;
    wy /= wl;
    wz /= wl;
    const turn = Math.min(1, dt * 0.9 * k.grip);
    j.ax += (wx - j.ax) * turn;
    j.ay += (wy - j.ay) * turn;
    j.az += (wz - j.az) * turn;
    const al = Math.hypot(j.ax, j.ay, j.az) || 1;
    j.ax /= al;
    j.ay /= al;
    j.az /= al;
    j.spin += j.spinRate * dt;

    // Thrust along the axis while squeezing; drag the rest of the time, so it coasts. Between
    // pulses it sinks (as jellies do), which cancels the climb: it bobs along its lane toward you.
    const cruise = 0.9 * k.speed * (0.85 + 0.3 * j.roll);
    const thrust = p < 0.22 ? 6.2 * cruise * k.pulsePower : 0;
    const sink = 6.2 * cruise * k.pulsePower * 0.22 * AXIS[1];
    j.VX += (j.ax * thrust - j.VX * 1.4 + (j.laneX - j.X) * 0.5) * dt;
    j.VY += (j.ay * thrust - sink - j.VY * 1.4 + (j.laneY - j.Y) * 0.5) * dt;
    j.VZ += (j.az * thrust - j.VZ * 1.4) * dt;
    j.X += j.VX * dt;
    j.Y += j.VY * dt;
    j.Z += j.VZ * dt;

    // Tentacles from the margin, arms from the middle.
    frame(j);
    const [a, b] = radii(j, k);
    const rr = a * Math.sqrt(1 - CUT * CUT) * 0.92;
    const len = k.tentacles;
    const fall = j.radius * (0.5 + 1.7 * k.speed);
    for (let i = 0; i < NT; i++) {
      const phi = (i / NT) * TAU;
      toWorld(j, Math.cos(phi) * rr, Math.sin(phi) * rr, CUT * b);
      chain(j.tent, i * NP * 3, NP, (j.radius * 3.1 * len) / NP, W[0], W[1], W[2], j, t, dt, i * 1.3 + j.seed, fall);
    }
    for (let i = 0; i < NA; i++) {
      const phi = (i / NA) * TAU + 0.6;
      toWorld(j, Math.cos(phi) * a * 0.12, Math.sin(phi) * a * 0.12, CUT * b);
      chain(j.arms, i * NAP * 3, NAP, (j.radius * 1.9 * len) / NAP, W[0], W[1], W[2], j, t * 0.8, dt, i * 2.1 + j.seed, fall);
    }

    // On screen: where, how big, how far.
    project(j.X, j.Y, j.Z);
    j.x = S[0];
    j.y = S[1];
    j.zc = S[2];
    j.span = (cam.f * a) / S[2];
    j.depth = clamp(1.12 - S[2] / FAR, 0.2, 1);
    // Past you (off any edge, with room for the tentacles trailing behind): back to the far end.
    const off = j.x < -j.span * 2.5 || j.x > flock.width + j.span * 2.5 || j.y < -j.span * 2.5 || j.y > flock.height + j.span * 2;
    if (j.zc < NEAR || j.zc > FAR || off) {
      // In a wave it has swum past you and is gone; otherwise it comes round again.
      if (k.waves) j.gone = true;
      else place(j, flock, false);
    }
  },

  beat(flock, strength, from) {
    // The beat rolls out from `from` like a pressure wave: the farthest answer ~0.15s later.
    const reach = Math.hypot(flock.width, flock.height) || 1;
    for (const j of flock.creatures) {
      j.beatAt = flock.time + 0.15 * (Math.hypot(j.x - from.x, j.y - from.y) / reach) + 1e-4;
      j.punch = Math.max(j.punch, strength);
    }
  },

  startle(j, dx, dy, strength, flock) {
    // A hard pulse now, and a shove away from it: out across the screen and toward you.
    j.phase = Math.ceil(j.phase / TAU) * TAU;
    const push = 1.6 * strength;
    j.VX += dx * push;
    j.VY -= dy * push;
    j.VZ -= push * rand(0.3, 0.9);
    j.punch = Math.max(j.punch, strength);
    j.startledUntil = flock.time + 0.8;
  },

  drawAll(flock, pen) {
    const k = flock.tuning as K;
    setCamera(flock);
    drawSnow(flock, pen);
    // Farthest first, so near ones cover far ones.
    const order = [...flock.creatures].sort((p, q) => q.zc - p.zc);
    for (const j of order) drawJelly(j, pen, flock, k);
  },
};

// ── drawing ─────────────────────────────────────────────────────────

/** The glyph for a curve through a cell at height fy (0 top → 1 bottom), heading (dx, dy) in cells. */
function glyphFor(dx: number, dy: number, fy: number) {
  const a = Math.atan2(Math.abs(dy), Math.abs(dx));
  if (a < 0.22) return fy < 0.3 ? "¯" : fy < 0.66 ? "-" : "_";
  if (a < 0.48) return fy < 0.36 ? "'" : fy < 0.64 ? "-" : ".";
  if (a < 1.12) return dx * dy < 0 ? "/" : "\\";
  return "|";
}

const scr = new Float32Array(NP * 2);
const scrZ = new Float32Array(NP);

/** Project a chain into scr; returns how many points. */
function projectChain(pts: Float32Array, base: number, n: number) {
  for (let i = 0; i < n; i++) {
    const o = base + i * 3;
    project(pts[o], pts[o + 1], pts[o + 2]);
    scr[i * 2] = S[0];
    scr[i * 2 + 1] = S[1];
    scrZ[i] = S[2];
  }
  return n;
}

function drawJelly(j: Jelly3D, pen: Pen, flock: Flock<Jelly3D>, k: K) {
  const t = pen.t;
  const age = flock.time - j.born;
  const fadeIn = clamp(1 - age / 0.5, 0, 1);
  const base = Math.min(0.95, haze(j.zc, k.fog) + fadeIn * (1 - haze(j.zc, k.fog)));
  if (base > 0.94) return;
  const pg = frac(j.phase / TAU);
  const pulse = pg < 0.16 ? smoothstep(0, 0.16, pg) : Math.exp(-(pg - 0.16) * 4.5);
  const flash = pulse * k.pulseGlow * (k.beatSync ? 0.45 + j.punch : 1);
  const cw = pen.cw;
  const ch = pen.ch;

  frame(j);
  const [a, b] = radii(j, k);

  // A faint halo where the glow spills into the water, wider while the pulse glows.
  const halo = 1.35 + 0.25 * flash;
  const out = pen.ink;
  const haloFog = clamp(base + 0.58 - 0.3 * flash, 0, 0.96);
  if (haloFog < 0.9) {
    pen.shape({ x: j.x, y: j.y, heading: 0, span: j.span, depth: j.depth, id: j.id }, 1.4 * halo, (_u, _v, px, py) => {
      return cast(j, px, py, a * halo, b * halo) > 0 && ink(out, ...RIM, INK_GLOW, ".");
    }, { fog: haloFog });
  }

  // Tentacles: hair-thin threads, fading along their length.
  for (let i = 0; i < NT; i++) {
    projectChain(j.tent, i * NP * 3, NP);
    let last = -1;
    for (let n = 0; n < NP - 1; n++) {
      const x0 = scr[n * 2], y0 = scr[n * 2 + 1], x1 = scr[n * 2 + 2], y1 = scr[n * 2 + 3];
      const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / (Math.min(cw, ch) * 0.4)));
      const dx = (x1 - x0) / cw;
      const dy = (y1 - y0) / ch;
      const fog = Math.min(0.96, base + 0.38 + 0.4 * (n / NP));
      for (let s = 0; s < steps; s++) {
        const x = x0 + ((x1 - x0) * s) / steps;
        const y = y0 + ((y1 - y0) * s) / steps;
        const cell = pen.cellIndex(x, y);
        if (cell < 0 || cell === last) continue;
        last = cell;
        pen.dot(x, y, glyphFor(dx, dy, y / ch - Math.floor(y / ch)), TENTACLE, j.depth, fog);
      }
    }
  }

  // Oral arms: frilly ribbons, bright ruffled edges around a dim core, twisting as they trail.
  for (let i = 0; i < NA; i++) {
    projectChain(j.arms, i * NAP * 3, NAP);
    for (let n = 1; n < NAP; n++) {
      const x = scr[n * 2], y = scr[n * 2 + 1];
      const px = scr[n * 2 - 2], py = scr[n * 2 - 1];
      const dl = Math.hypot(x - px, y - py) || 1;
      const f = n / NAP;
      const w = (cam.f * a * 0.16 * (1 - 0.5 * f) * Math.cos(f * 8 + i * 1.3 + t * 0.7)) / scrZ[n];
      const fog = Math.min(0.95, base + 0.12 + 0.3 * f);
      pen.dot(x, y, n % 3 ? ":" : "|", CORE, j.depth, Math.min(0.96, fog + 0.15));
      for (const side of [-1, 1]) {
        pen.dot(x + (-(y - py) / dl) * w * side, y + ((x - px) / dl) * w * side, "{}~§"[(n + i + (side > 0 ? 1 : 0)) % 4], FRILL, j.depth, fog);
      }
    }
  }

  // The bell, ray-traced.
  pen.shape({ x: j.x, y: j.y, heading: 0, span: j.span, depth: j.depth, id: j.id }, 1.4, (_u, _v, px, py) => {
    const hit = cast(j, px, py, a, b);
    if (!hit) return false;
    shadeBell(j, hit === 2, t);
    return true;
  }, { fog: base, light: (0.9 + 0.18 * j.squeeze) * (1 + 0.65 * flash) });
}

// ── the ray caster ──────────────────────────────────────────────────

/** Where the last ray hit, on the unit dome (the bell's own frame, scaled to a sphere). */
const H = { x: 0, y: 0, z: 0, ndv: 0, lit: 0, spec: 0 };

/**
 * Cast a ray from the camera through screen point (px, py) at the bell (radii a across, b up).
 * 0: missed; 1: the outside of the dome; 2: the inside, seen through the opening.
 */
function cast(j: Jelly3D, px: number, py: number, a: number, b: number) {
  // Ray direction in the world, then everything in the jelly's frame, scaled to a unit sphere.
  const dx = (px - cam.cx) / cam.f;
  const dy = -(py - cam.cy) / cam.f;
  const dz = 1;
  const ox = cam.x - j.X, oy = cam.y - j.Y, oz = cam.z - j.Z;
  const lox = (ox * EX[0] + oy * EX[1] + oz * EX[2]) / a;
  const loy = (ox * EY[0] + oy * EY[1] + oz * EY[2]) / a;
  const loz = (ox * EZ[0] + oy * EZ[1] + oz * EZ[2]) / b;
  const ldx = (dx * EX[0] + dy * EX[1] + dz * EX[2]) / a;
  const ldy = (dx * EY[0] + dy * EY[1] + dz * EY[2]) / a;
  const ldz = (dx * EZ[0] + dy * EZ[1] + dz * EZ[2]) / b;
  const A = ldx * ldx + ldy * ldy + ldz * ldz;
  const B = 2 * (lox * ldx + loy * ldy + loz * ldz);
  const C = lox * lox + loy * loy + loz * loz - 1;
  const disc = B * B - 4 * A * C;
  if (disc < 0) return 0;
  const sq = Math.sqrt(disc);
  const t0 = (-B - sq) / (2 * A);
  const t1 = (-B + sq) / (2 * A);
  if (t1 <= 0) return 0;
  let kind = 0;
  let tt = t0;
  if (t0 > 0 && loz + t0 * ldz >= CUT) kind = 1;
  else if (loz + t1 * ldz >= CUT) {
    kind = 2;
    tt = t1;
  } else return 0;
  H.x = lox + tt * ldx;
  H.y = loy + tt * ldy;
  H.z = loz + tt * ldz;
  // The surface normal in the world (the gradient of the ellipsoid), against the view ray.
  const nx = H.x / a, ny = H.y / a, nz = H.z / b;
  const wx = EX[0] * nx + EY[0] * ny + EZ[0] * nz;
  const wy = EX[1] * nx + EY[1] * ny + EZ[1] * nz;
  const wz = EX[2] * nx + EY[2] * ny + EZ[2] * nz;
  const nl = Math.hypot(wx, wy, wz) || 1;
  const dl = Math.hypot(dx, dy, dz);
  const sgn = kind === 2 ? -1 : 1;
  const nwx = (sgn * wx) / nl, nwy = (sgn * wy) / nl, nwz = (sgn * wz) / nl;
  const vx = -dx / dl, vy = -dy / dl, vz = -dz / dl;
  H.ndv = nwx * vx + nwy * vy + nwz * vz;
  H.lit = nwx * LIGHT[0] + nwy * LIGHT[1] + nwz * LIGHT[2];
  // Blinn highlight: the normal against the half-way vector between the light and you.
  const hx = LIGHT[0] + vx, hy = LIGHT[1] + vy, hz = LIGHT[2] + vz;
  const hl = Math.hypot(hx, hy, hz) || 1;
  H.spec = Math.max(0, (nwx * hx + nwy * hy + nwz * hz) / hl) ** 60;
  return kind;
}

/** Four gonads, horseshoes around the crown: their centres on the unit dome. */
const GONADS = [0, 1, 2, 3].map((i) => {
  const th = 0.42;
  const ph = (i * Math.PI) / 2 + Math.PI / 4;
  return [Math.sin(th) * Math.cos(ph), Math.sin(th) * Math.sin(ph), Math.cos(th)];
});

/** The pen's ink, for shadeBell (set at the start of each frame's drawing). */
let penInk: Pen["ink"] | null = null;

/** Paint the bell where the ray hit (H). */
function shadeBell(j: Jelly3D, inside: boolean, t: number) {
  const ink0 = penInk!;
  const th = Math.acos(clamp(H.z, -1, 1));
  const ph = Math.atan2(H.y, H.x);
  // Body-anchored texture coordinates, so the glyphs ride along as it turns.
  ink0.au = ph * Math.sin(th) * 0.5;
  ink0.av = th * 0.5;
  // Glow where the surface turns away from you: the silhouette lights up, the middle stays clear.
  const facing = Math.abs(H.ndv);
  const rim = (1 - facing) ** 1.6;

  if (inside) {
    const g = 0.3 + 0.5 * rim + 0.25 * Math.max(0, H.lit);
    ink(ink0, INNER[0] * g, INNER[1] * g, INNER[2] * g, INK_GLASS, " .:");
    return;
  }
  // The margin: a bright scalloped band.
  if (H.z < CUT + 0.11) {
    const lobe = frac(((ph + Math.PI) / TAU) * 28) < 0.5;
    ink(ink0, ...MARGIN, INK_LIT, lobe ? "o" : ":");
    return;
  }
  // Gonads: four horseshoes, seen through the bell.
  for (const g of GONADS) {
    const ang = Math.acos(clamp(H.x * g[0] + H.y * g[1] + H.z * g[2], -1, 1));
    if (Math.abs(ang - 0.15) < 0.045) {
      ink(ink0, ...GONAD, INK_LIT, "o°");
      return;
    }
  }
  // Radial canals.
  if (th > 0.3 && frac(((ph + Math.PI) / TAU) * 16) < 0.09) {
    ink(ink0, ...CANAL, INK_LIT, "|:");
    return;
  }
  // The highlight: the light catching the wet dome.
  if (H.spec > 0.45) {
    ink(ink0, 255, 246, 252, INK_LIT, "*@");
    return;
  }
  // A dusting of dots on the crown.
  if (th < 0.6 && hash3(Math.round(H.x * 14), Math.round(H.y * 14), j.id) > 0.82) {
    ink(ink0, 255, 240, 250, INK_LIT, ".'");
    return;
  }
  const c = th < 0.9 ? lerp(1, 0, th / 0.9) : 0;
  const col: RGB = [lerp(BODY[0], CROWN[0], c * 0.7), lerp(BODY[1], CROWN[1], c * 0.7), lerp(BODY[2], CROWN[2], c * 0.7)];
  // Lit from the upper left, glowing toward the silhouette; clear where it faces you in shadow.
  const lit = Math.max(0, H.lit);
  const g = 0.38 + 0.45 * lit + 0.75 * rim + 0.6 * H.spec;
  const clear = rim < 0.2 && lit < 0.55;
  ink(ink0, col[0] * g, col[1] * g, col[2] * g, clear ? INK_GLASS : INK_LIT, clear ? " .'" : " .:");
}

/** Marine snow at every depth, drifting up; the camera's drift slides near specks past far ones. */
function drawSnow(flock: Flock<Jelly3D>, pen: Pen) {
  penInk = pen.ink;
  const { width: Wd, height: Ht } = flock;
  const n = Math.round((Wd * Ht) / 6500);
  const t = pen.t;
  for (let i = 0; i < n; i++) {
    const Z = 1.5 + (FAR - 1.5) * hash3(i, 7, 2);
    const halfW = ((Wd / 2) * Z) / cam.f;
    const halfH = ((Ht / 2) * Z) / cam.f;
    const X = (hash3(i, 1, 2) * 2 - 1) * halfW * 1.15 + 0.08 * Math.sin(t * 0.3 + i);
    const rise = 0.05 + 0.1 * hash3(i, 3, 2);
    const Y = ((((hash3(i, 2, 2) * 2 * halfH * 1.2 + t * rise) % (2 * halfH * 1.2)) + 2 * halfH * 1.2) % (2 * halfH * 1.2)) - halfH * 1.2;
    project(X, Y, Z);
    const twinkle = 0.5 + 0.5 * Math.sin(t * (0.8 + 1.6 * hash3(i, 4, 2)) + i);
    const near = Z < 3.2;
    pen.dot(S[0], S[1], near ? "*" : ".", SNOW, 1, Math.min(0.95, 0.25 + 0.55 * (Z / FAR) + 0.3 * (1 - twinkle)));
  }
}
