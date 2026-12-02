/**
 * The orb: a picker for which animal the audience side shows.
 *
 * A glass ball with the animal alive inside it, and the animals' names on a wheel that curves round
 * its right side. Scrolling turns the wheel; the name at 3 o'clock, in brackets, is the pick.
 *
 * Inside the ball is the real thing: the ASCII animal engine (src/) drawing one animal, held in the
 * middle, to a hidden canvas, which a WebGL shader then wraps onto a sphere. The ball magnifies its middle, splits the colours toward
 * its rim, and has a slow fluid in the animal's colour behind the characters, a rim light and a
 * highlight. Changing animal sends a ripple through it.
 */
import { ANIMAL_KEYS, ANIMALS, AnimalEngine, type AnimalKey } from "../src";

export interface OrbPicker {
  readonly open: boolean;
  readonly animal: AnimalKey;
  readonly label: string;
  show(): void;
  hide(): void;
  /** Turn the wheel by this many names (fractions too: it follows a moving hand, then settles). */
  scroll(steps: number): void;
}

const VERTEX = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const FRAGMENT = `
precision highp float;
uniform sampler2D u_tex;
uniform float u_time;
uniform vec3 u_tint;
uniform float u_kick;
varying vec2 v_uv;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + 7.1; a *= 0.5; }
  return v;
}

void main() {
  vec2 p = v_uv * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) { gl_FragColor = vec4(0.0); return; }
  // The ball's surface: z toward you.
  float z = sqrt(1.0 - r * r);
  // A glass ball magnifies its middle and squeezes its edge.
  vec2 q = p / (1.0 + 0.62 * z);
  // Changing animal sends a ripple out through it.
  q *= 1.0 + 0.16 * u_kick * sin(r * 16.0 - u_time * 16.0);
  vec2 uv = q * 0.5 + 0.5;
  // The colours split apart, a touch, toward the rim (and more while the ripple passes).
  float split = 0.012 * r * r * r + 0.035 * u_kick;
  vec3 tex = vec3(texture2D(u_tex, uv + q * split).r, texture2D(u_tex, uv).g, texture2D(u_tex, uv - q * split).b);
  // Behind the characters, a slow fluid in the animal's colour.
  vec2 f = q * 1.7 + vec2(u_time * 0.06, -u_time * 0.045);
  float n = fbm(f + 1.6 * fbm(f * 1.4 - u_time * 0.08));
  vec3 fluid = u_tint * (0.05 + 0.5 * smoothstep(0.38, 0.85, n)) * (0.3 + 0.7 * r);
  vec3 col = fluid + tex * 1.3;
  // Faint scanlines, as on a display.
  col *= 0.93 + 0.07 * sin(gl_FragCoord.y * 3.14159);
  // The rim catches the light, and there's a highlight up and to the left.
  float rim = pow(1.0 - z, 2.4);
  col += u_tint * rim * 1.1 + vec3(rim * 0.18);
  vec3 normal = normalize(vec3(p, z));
  col += vec3(pow(max(0.0, dot(normal, normalize(vec3(-0.5, 0.6, 0.62)))), 60.0) * 0.5);
  col += vec3(pow(max(0.0, dot(normal, normalize(vec3(0.55, -0.6, 0.58)))), 22.0) * 0.1);
  gl_FragColor = vec4(col, smoothstep(1.0, 0.985, r));
}`;

/**
 * How an animal is drawn in the ball: one specimen, near, about half the view across whatever the
 * animal's usual size, and no grid. (Its canvas is small, see .orb-src: the ball blows it up, so the
 * characters come out big enough to read.)
 */
const preview = (key: AnimalKey) => ({ grid: 0, farthest: 1, fog: 0, speed: 0.6, size: 1.2 / ANIMALS[key].scale });

/**
 * Keep the specimen in the middle of the ball. It still swims (flaps, pulses, hops, leaves a trail
 * behind it), but the world slides back under it, as on a treadmill, so it never leaves. The pull is
 * a spring, not a pin: a leap or a surge carries it off-centre a little and it eases back.
 */
function hold(engine: AnimalEngine, dt: number) {
  const flock = engine.flock;
  const pull = 1 - Math.exp(-dt * 4);
  for (const c of flock.creatures) {
    // Its middle: for a long animal with a spine (a koi), halfway down it, not the head.
    const spine = c.nodes instanceof Float32Array ? c.nodes : null;
    const mid = spine ? (spine.length >> 2) * 2 : 0;
    const dx = (flock.width / 2 - (spine ? spine[mid] : c.x)) * pull;
    const dy = (flock.height / 2 - (spine ? spine[mid + 1] : c.y)) * pull;
    c.x += dx;
    c.y += dy;
    // What else an animal remembers in world space moves with it: a koi's spine, a frog's leap.
    if (spine) {
      for (let i = 0; i < spine.length; i += 2) {
        spine[i] += dx;
        spine[i + 1] += dy;
      }
    }
    if (typeof c.fromX === "number") {
      c.fromX += dx;
      c.fromY += dy;
      c.toX += dx;
      c.toY += dy;
    }
  }
}

export function mountOrb(root: HTMLElement, onPick: (animal: AnimalKey, label: string) => void): OrbPicker {
  const source = root.querySelector<HTMLCanvasElement>("canvas.orb-src")!;
  const glass = root.querySelector<HTMLCanvasElement>("canvas.orb-gl")!;
  const wheel = root.querySelector<HTMLElement>(".orb-wheel")!;
  const ball = root.querySelector<HTMLElement>(".orb-ball")!;
  const keys = ANIMAL_KEYS;
  const n = keys.length;
  let picked = Math.max(0, keys.indexOf("jellyfish"));
  /** Where the wheel is (in names, unwrapped) and where it's heading. */
  let pos = picked;
  let target = picked;
  let lastScroll = 0;
  let open = false;
  let raf = 0;

  // ── the animal, alive, on a hidden canvas ──
  const engine = new AnimalEngine(source, { animal: keys[picked], count: 1, theme: "dark", tuning: preview(keys[picked]) });
  engine.beforeFrame = (dt) => hold(engine, dt);

  // ── the glass ball ──
  const gl = glass.getContext("webgl", { premultipliedAlpha: false, antialias: true });
  let draw = () => {};
  if (gl) {
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.error(gl.getShaderInfoLog(s));
      return s;
    };
    const program = gl.createProgram()!;
    gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const at = gl.getAttribLocation(program, "a_pos");
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) {
      gl.texParameteri(gl.TEXTURE_2D, k, v);
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    const uTime = gl.getUniformLocation(program, "u_time");
    const uTint = gl.getUniformLocation(program, "u_tint");
    const uKick = gl.getUniformLocation(program, "u_kick");
    const tint = ANIMALS[keys[picked]].swatch.map((c) => c / 255);
    const started = performance.now();
    let kick = 0;
    let last = started;
    draw = () => {
      const now = performance.now();
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const size = Math.round(glass.clientWidth * Math.min(2, devicePixelRatio || 1));
      if (!size || !source.width) return;
      if (glass.width !== size) glass.width = glass.height = size;
      // Ease the colour to the new animal's, and let the ripple die away.
      const want = ANIMALS[keys[picked]].swatch;
      for (let i = 0; i < 3; i++) tint[i] += (want[i] / 255 - tint[i]) * Math.min(1, dt * 5);
      kick *= Math.exp(-dt * 4);
      gl.viewport(0, 0, size, size);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.uniform1f(uTime, (now - started) / 1000);
      gl.uniform3f(uTint, tint[0], tint[1], tint[2]);
      gl.uniform1f(uKick, kick);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };
    engine.afterFrame = draw;
    root.addEventListener("orb:kick", () => (kick = 1));
  } else {
    // No WebGL: show the animal flat.
    source.style.opacity = "1";
  }

  // ── the wheel of names ──
  const items = keys.map((key, i) => {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "orb-item";
    el.textContent = ANIMALS[key].label;
    el.addEventListener("click", () => {
      // Go the short way round.
      let d = (((i - Math.round(target)) % n) + n) % n;
      if (d > n / 2) d -= n;
      target = Math.round(target) + d;
      lastScroll = 0;
    });
    wheel.append(el);
    return el;
  });

  const pick = (index: number) => {
    index = ((index % n) + n) % n;
    if (index === picked) return;
    picked = index;
    engine.setAnimal(keys[picked], preview(keys[picked]));
    root.dispatchEvent(new Event("orb:kick"));
    document.documentElement.style.setProperty("--orb-rgb", ANIMALS[keys[picked]].swatch.join(", "));
    onPick(keys[picked], ANIMALS[keys[picked]].label);
  };
  document.documentElement.style.setProperty("--orb-rgb", ANIMALS[keys[picked]].swatch.join(", "));

  /** Lay the names out round the ball: the pick at 3 o'clock, the rest fanning up and down from it. */
  const layout = () => {
    // Once the scrolling stops, the wheel clicks to the nearest name.
    if (performance.now() - lastScroll > 220) target = Math.round(target);
    pos += (target - pos) * 0.22;
    pick(Math.round(target));
    const radius = ball.offsetWidth / 2 + 46;
    for (let i = 0; i < n; i++) {
      // How many names from the pick, the short way round.
      let d = (((i - pos) % n) + n) % n;
      if (d > n / 2) d -= n;
      const a = d * 0.3;
      const el = items[i];
      el.style.transform = `translate(${Math.cos(a) * radius}px, ${Math.sin(a) * radius}px) rotate(${a}rad)`;
      el.style.opacity = String(Math.max(0, 1 - Math.abs(d) / 3.4) ** 1.5);
      el.classList.toggle("on", Math.abs(d) < 0.5);
    }
  };
  const loop = () => {
    if (!open) return;
    layout();
    raf = requestAnimationFrame(loop);
  };

  root.addEventListener("wheel", (e) => {
    e.preventDefault();
    target += e.deltaY / 90;
    lastScroll = performance.now();
  }, { passive: false });

  return {
    get open() {
      return open;
    },
    get animal() {
      return keys[picked];
    },
    get label() {
      return ANIMALS[keys[picked]].label;
    },
    show() {
      if (open) return;
      open = true;
      root.hidden = false;
      root.dispatchEvent(new Event("orb:kick"));
      cancelAnimationFrame(raf);
      loop();
    },
    hide() {
      if (!open) return;
      open = false;
      target = Math.round(target);
      root.hidden = true;
    },
    scroll(steps) {
      target += steps;
      lastScroll = performance.now();
    },
  };
}
