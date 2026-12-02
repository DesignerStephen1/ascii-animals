/**
 * Undertone, the DJ's side: a mixer you play in the air.
 *
 * The webcam is the AR view and the mixer floats over it: EQ, filter, volume and tempo, as knobs
 * and faders that change the sound for real (Web Audio) and that the DJ works by hand. Pinch a
 * control to grab it, move to turn it, open the hand to let go. The mouse does the same.
 *
 * Around it, what a DJ reads off the decks: where the track is (section, bars to the drop), BPM,
 * the bar and beat in the phrase, band levels, a scrolling waveform and the whole-song map. The
 * track is analysed in the browser up front for that (see analyse.ts).
 *
 * The visuals the crowd sees (the ASCII creatures) are the audience side, a separate app.
 */
import { clamp } from "../src/math";
import { analyse, type Analysis, type Section, type SectionKind } from "./analyse";
import { mountDial } from "./dials";
import { startCamera, watchHands, type Hand } from "./hands";
import { createMixer, eqDb, eqGain, filterAmount, type Mixer } from "./mixer";
import { mountOrb } from "./orb";

/** The demo track, if it's there: it's a commercial release, so it's only ever a local file. */
const TRACK = `${import.meta.env.BASE_URL}rave/us-against-the-world.mp3`;

const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector<T>(s)!;

// ── the track ───────────────────────────────────────────────────────

const audio = new Audio();
audio.preload = "auto";
let analysis: Analysis | null = null;

async function load(src: string | File) {
  const status = $(".intro-status");
  const ready = (on: boolean) => {
    $<HTMLButtonElement>(".intro-start").disabled = !on;
    $<HTMLButtonElement>(".intro-muted").disabled = !on;
  };
  ready(false);
  status.textContent = "Listening to the track…";
  try {
    let data: ArrayBuffer;
    if (typeof src === "string") {
      const res = await fetch(src);
      // (A host with no such file may answer with a page instead: that isn't the track either.)
      if (!res.ok || (res.headers.get("content-type") ?? "").includes("text/html")) throw new Error("no track");
      data = await res.arrayBuffer();
    } else data = await src.arrayBuffer();
    const found = await analyse(data, (f) => (status.textContent = `Listening to the track… ${Math.round(f * 100)}%`));
    if (audio.src.startsWith("blob:")) URL.revokeObjectURL(audio.src);
    audio.src = typeof src === "string" ? src : URL.createObjectURL(src);
    analysis = found;
    if (typeof src !== "string") {
      $(".deck-title b").textContent = src.name.replace(/\.[^.]+$/, "");
      $(".deck-title span").textContent = "your track";
    }
    const drops = analysis.drops.length;
    status.textContent = `${Math.round(analysis.bpm)} BPM · ${drops} drop${drops === 1 ? "" : "s"} · ${analysis.sections.filter((s) => s.kind === "build").length} build-ups`;
    $(".hud-bpm").textContent = `${(analysis.bpm * tempoRate()).toFixed(1)} BPM`;
    paintTimeline();
  } catch (err) {
    if (typeof src === "string") {
      // No demo track here (it isn't published): the mixer and the gestures work without one, and
      // any audio file can be brought in.
      status.textContent = "No track loaded. Choose an audio file (or drop one here), or start without music.";
      if (!analysis) {
        $(".deck-title b").textContent = "No track";
        $(".deck-title span").textContent = "choose or drop an audio file";
      }
    } else {
      console.error(err);
      status.textContent = "Couldn't read that file. Try another audio file.";
    }
  }
  ready(true);
}
load(TRACK);

function start(muted: boolean) {
  audio.muted = muted;
  syncMute();
  $(".intro").classList.add("gone");
  soundOn();
  if (analysis) audio.play();
  cameraOn();
}

// Bring your own track: a file picker, as well as dropping one on the page.
const picker = $<HTMLInputElement>(".intro-file");
$(".intro-choose").addEventListener("click", () => picker.click());
picker.addEventListener("change", () => {
  const file = picker.files?.[0];
  if (!file) return;
  audio.pause();
  $(".intro").classList.remove("gone");
  load(file);
});
$(".intro-start").addEventListener("click", () => start(false));
$(".intro-muted").addEventListener("click", () => start(true));

// Drop your own track anywhere.
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => {
  e.preventDefault();
  const file = e.dataTransfer?.files[0];
  if (!file || !file.type.startsWith("audio")) return;
  audio.pause();
  $(".intro").classList.remove("gone");
  load(file);
});

// ── deck: play, mute, jump, the song map ────────────────────────────

const play = $<HTMLButtonElement>(".deck-play");
play.addEventListener("click", () => {
  // Nothing to play yet: ask for a track.
  if (!analysis) return picker.click();
  soundOn();
  audio.paused ? audio.play() : audio.pause();
});
audio.addEventListener("play", () => document.body.classList.add("playing"));
audio.addEventListener("pause", () => document.body.classList.remove("playing"));

const mute = $<HTMLButtonElement>(".deck-mute");
function syncMute() {
  mute.setAttribute("aria-pressed", String(audio.muted));
}
mute.addEventListener("click", () => {
  audio.muted = !audio.muted;
  syncMute();
});

/** Jump to a couple of bars before the next build-up (wrapping round to the first). */
function jumpToBuild() {
  if (!analysis) return;
  const builds = analysis.sections.filter((s) => s.kind === "build");
  if (!builds.length) return;
  const next = builds.find((b) => b.start > audio.currentTime + 1) ?? builds[0];
  seek(Math.max(0, next.start - 2 * 4 * analysis.period));
}
$(".deck-jump").addEventListener("click", jumpToBuild);

function seek(t: number) {
  if (!analysis) return;
  audio.currentTime = clamp(t, 0, analysis.duration - 0.1);
  lastBeat = Number.NaN;
}

window.addEventListener("keydown", (e) => {
  if (e.target instanceof HTMLTextAreaElement) return;
  if (e.key === " ") {
    e.preventDefault();
    if ($(".intro").classList.contains("gone")) audio.paused ? audio.play() : audio.pause();
  } else if (e.key === "ArrowRight") seek(audio.currentTime + 5);
  else if (e.key === "ArrowLeft") seek(audio.currentTime - 5);
  else if (e.key === "b" || e.key === "B") jumpToBuild();
  else if (e.key === "m" || e.key === "M") mute.click();
});

const timeline = $<HTMLCanvasElement>("canvas.timeline");
const timelineWrap = $(".timeline-wrap");
const SECTION_COLOURS: Record<SectionKind, string> = {
  intro: "rgba(150,160,200,0.10)",
  calm: "rgba(150,160,200,0.10)",
  outro: "rgba(150,160,200,0.10)",
  groove: "rgba(150,160,220,0.2)",
  build: "rgba(255,170,70,0.32)",
  drop: "rgba(var(--accent-rgb),0.4)",
};

function paintTimeline() {
  const a = analysis;
  const g = timeline.getContext("2d");
  if (!a || !g) return;
  const dpr = Math.min(2, devicePixelRatio || 1);
  const W = timeline.clientWidth;
  const H = timeline.clientHeight;
  timeline.width = W * dpr;
  timeline.height = H * dpr;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent-rgb").trim() || "232,56,182";
  const x = (t: number) => (t / a.duration) * W;
  for (const s of a.sections) {
    g.fillStyle = SECTION_COLOURS[s.kind].replace("var(--accent-rgb)", accent);
    g.fillRect(x(s.start) + 0.5, 0, Math.max(1, x(s.end) - x(s.start) - 1), H);
  }
  // The bass, as a skyline.
  g.fillStyle = "rgba(255,255,255,0.5)";
  const per = a.low.length / W;
  for (let px = 0; px < W; px += 2) {
    let v = 0;
    for (let f = Math.floor(px * per); f < Math.floor((px + 2) * per); f++) v += a.low[f] ?? 0;
    v /= Math.max(1, Math.floor(2 * per));
    const h = Math.max(1, Math.min(1, v) * (H - 4));
    g.fillRect(px, H - h - 2, 1.2, h);
  }
}
window.addEventListener("resize", paintTimeline);

let scrubbing = false;
const scrubTo = (e: PointerEvent) => {
  if (!analysis) return;
  const r = timeline.getBoundingClientRect();
  seek(((e.clientX - r.left) / r.width) * analysis.duration);
};
timeline.addEventListener("pointerdown", (e) => {
  scrubbing = true;
  timeline.setPointerCapture(e.pointerId);
  scrubTo(e);
});
timeline.addEventListener("pointermove", (e) => scrubbing && scrubTo(e));
timeline.addEventListener("pointerup", () => (scrubbing = false));

const fmt = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

// ── the mixer: knobs and faders that change the sound ───────────────

/** Where each control sits, 0 → 1 (EQ and filter centred, volume up, tempo centred). */
const mix = { low: 0.5, mid: 0.5, high: 0.5, filter: 0.5, volume: 1, tempo: 0.5 };
let mixer: Mixer | null = null;

/** Build the audio chain on the first click (browsers won't start audio before one). */
function soundOn() {
  if (!mixer) {
    mixer = createMixer(audio);
    mixer.setLow(mix.low);
    mixer.setMid(mix.mid);
    mixer.setHigh(mix.high);
    mixer.setFilter(mix.filter);
    mixer.setVolume(mix.volume);
  }
  mixer.resume();
}

const db = (v: number) => {
  const d = eqDb(v);
  return Math.abs(d) < 0.05 ? "0 dB" : d <= -25.9 ? "kill" : `${d > 0 ? "+" : ""}${d.toFixed(0)} dB`;
};
/** Track speed from the tempo fader: ±8%. */
const tempoRate = () => 1 + (mix.tempo - 0.5) * 0.16;

mountDial($(".dial-high"), { value: 0.5, detent: 0.5, format: db, onChange: (v) => ((mix.high = v), mixer?.setHigh(v)) });
mountDial($(".dial-mid"), { value: 0.5, detent: 0.5, format: db, onChange: (v) => ((mix.mid = v), mixer?.setMid(v)) });
mountDial($(".dial-low"), { value: 0.5, detent: 0.5, format: db, onChange: (v) => ((mix.low = v), mixer?.setLow(v)) });
const filterDial = mountDial($(".dial-filter"), {
  value: 0.5,
  detent: 0.5,
  travel: 220,
  format: (v) => {
    const f = filterAmount(v);
    return f === 0 ? "off" : `${f < 0 ? "low-pass" : "high-pass"} ${Math.round(Math.abs(f) * 100)}`;
  },
  onChange: (v) => ((mix.filter = v), mixer?.setFilter(v)),
});
const volumeDial = mountDial($(".dial-volume"), { value: 1, travel: 160, format: (v) => `${Math.round(v * 100)}`, onChange: (v) => ((mix.volume = v), mixer?.setVolume(v)) });
mountDial($(".dial-tempo"), {
  value: 0.5,
  detent: 0.5,
  travel: 160,
  format: (v) => `${v >= 0.5 ? "+" : ""}${((v - 0.5) * 16).toFixed(1)}%`,
  onChange(v) {
    mix.tempo = v;
    audio.playbackRate = tempoRate();
    if (analysis) $(".hud-bpm").textContent = `${(analysis.bpm * tempoRate()).toFixed(1)} BPM`;
  },
});

// ── the orb: which animal the audience side shows ───────────────────

/**
 * The pick goes out on a BroadcastChannel ("undertone": { type: "animal", animal, label }), for an
 * audience page on this origin to listen to, and is remembered between visits.
 */
const channel = "BroadcastChannel" in window ? new BroadcastChannel("undertone") : null;
const orb = mountOrb($(".orb"), (animal, label) => {
  $(".gesture-animal").textContent = label;
  channel?.postMessage({ type: "animal", animal, label });
});
/** The orb's chip in the legend: it shows the pick, and a click on it opens the orb too. */
const dock = $(".orb-dock");
/** When the orb last opened and closed (ms), and whether a pointing finger opened it (then lowering the finger closes it). */
let orbOpenedAt = 0;
let orbClosedAt = -Infinity;
let orbByFinger = false;
const openOrb = (byFinger = false) => {
  orb.show();
  orbOpenedAt = performance.now();
  orbByFinger = byFinger;
  document.body.classList.add("orb-open");
  dock.classList.add("on");
};
const closeOrb = () => {
  orb.hide();
  orbClosedAt = performance.now();
  document.body.classList.remove("orb-open");
  dock.classList.remove("on");
};
dock.addEventListener("click", () => (orb.open ? closeOrb() : openOrb()));
// A click on the dimmed backdrop (not the ball or a name) closes it.
$(".orb").addEventListener("click", (e) => e.target === e.currentTarget && closeOrb());
window.addEventListener("keydown", (e) => {
  if (e.key === "a" || e.key === "A") orb.open ? closeOrb() : openOrb();
  else if (!orb.open) return;
  else if (e.key === "ArrowDown") orb.scroll(1);
  else if (e.key === "ArrowUp") orb.scroll(-1);
  else if (e.key === "Enter" || e.key === "Escape") closeOrb();
  else return;
  e.preventDefault();
});

// ── the DJ's hands ──────────────────────────────────────────────────
//
// Two gestures work from anywhere in the air:
//
//   pinch, then move up or down         the volume fader
//   three-finger grip, then twist       the filter knob
//
// And one finger works the orb: point (index finger out, the rest curled) and it opens; move the
// finger up or down and its wheel turns; lower the finger and the orb closes on the pick.
//
// And a pinch that starts on a control takes that control instead (any knob, fader or button).

const camVideo = $<HTMLVideoElement>("video.cam");
const statusEl = $(".cam-status");
const status = (state: string, text: string) => {
  statusEl.dataset.state = state;
  $(".cam-status span").textContent = text;
};
const chipVolume = $(".gesture-volume");
const chipFilter = $(".gesture-filter");

/** A pinch closes under this thumb-to-finger gap (in palm widths) and opens again over the second. */
const PINCH = [0.4, 0.62];
/** How near a control (px) a pinch has to be to take it. */
const REACH = 34;
/** Hold the grip this long (ms) before it takes the knob, so a hand passing through the shape doesn't. */
const GRIP_HOLD = 140;
/** How far the knob turns for a turn of the hand: a comfortable twist of the wrist is the whole range. */
const TWIST_GAIN = 2.2;
/** Point for this long (ms) before the orb opens, so a finger passing through the shape doesn't. */
const POINT_HOLD = 260;
/** With the orb open, this long (ms) without a pointing finger closes it on the pick. */
const POINT_REST = 750;
/** In the orb, how far (px) the hand moves per name on the wheel. */
const WHEEL_STEP = 70;

interface HandState {
  id: number;
  el: HTMLElement;
  seen: boolean;
  seenAt: number;
  x: number;
  y: number;
  pinched: boolean;
  /** The control it's holding, and the one it's over. */
  held: HTMLElement | null;
  over: HTMLElement | null;
  /** The grip: when it was first and last seen, and whether it has the knob. */
  gripSince: number;
  gripLast: number;
  twisting: boolean;
  /** While twisting: the hand's roll last frame, how far it has turned in all (radians), and where the knob started. */
  roll: number;
  turned: number;
  from: number;
  /** Pointing: when it started (ms, 0 if it isn't) and when it was last seen. */
  pointSince: number;
  pointLast: number;
  /** In the orb: the fingertip's height last frame, or NaN if it wasn't pointing then. */
  wheelY: number;
}
const handStates: HandState[] = [...document.querySelectorAll<HTMLElement>(".hand")].map((el, id) => ({
  id, el, seen: false, seenAt: 0, x: 0, y: 0, pinched: false, held: null, over: null,
  gripSince: 0, gripLast: 0, twisting: false, roll: 0, turned: 0, from: 0, pointSince: 0, pointLast: 0, wheelY: NaN,
}));

/** The control a hand at (x, y) would take: the nearest one within reach. */
function controlAt(x: number, y: number) {
  let best: HTMLElement | null = null;
  let bestD = REACH;
  for (const el of document.querySelectorAll<HTMLElement>("[data-hand]")) {
    const r = el.getBoundingClientRect();
    if (!r.width) continue;
    const d = Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));
    if (d < bestD) {
      bestD = d;
      best = el;
    }
  }
  return best;
}

/** A hand works a control the way a pointer does: the control can't tell them apart. */
function point(st: HandState, el: HTMLElement, type: string) {
  el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: st.x, clientY: st.y, pointerId: 900 + st.id, pointerType: "touch", isPrimary: false }));
}

function letGo(st: HandState) {
  const el = st.held;
  if (!el) return;
  st.held = null;
  point(st, el, "pointerup");
  el.classList.remove("hand-held");
  // A pinch on a button clicks it (if the hand is still on it when it opens).
  if (el instanceof HTMLButtonElement && controlAt(st.x, st.y) === el) el.click();
}

function endTwist(st: HandState) {
  if (!st.twisting) return;
  st.twisting = false;
  filterDial.el.classList.remove("hand-held");
}

function setOver(st: HandState, el: HTMLElement | null) {
  if (st.over === el) return;
  st.over?.classList.remove("hand-over");
  st.over = el;
  el?.classList.add("hand-over");
}

function onHands(hands: Hand[]) {
  const now = performance.now();
  for (const st of handStates) {
    const h = hands.find((o) => o.id === st.id);
    if (!h) {
      // Out of view for a moment: let go of whatever it had.
      if (st.seen && now - st.seenAt > 250) {
        st.seen = false;
        st.pinched = false;
        st.gripSince = 0;
        st.pointSince = 0;
        letGo(st);
        endTwist(st);
        setOver(st, null);
        st.el.className = "hand";
      }
      continue;
    }
    // Follow the hand, smoothed a little so a held control doesn't jitter.
    const ease = st.seen ? 0.5 : 1;
    st.x += (h.x - st.x) * ease;
    st.y += (h.y - st.y) * ease;
    const arrived = !st.seen;
    st.seen = true;
    st.seenAt = now;

    // The orb is open: the pointing finger turns its wheel. A pinch picks and closes it at once.
    if (orb.open) {
      const closing = h.gap < PINCH[0];
      const pointing = h.point && !closing;
      if (closing && !st.pinched) closeOrb();
      else if (pointing) {
        // The wheel follows the fingertip from wherever the finger was first seen pointing.
        if (!arrived && !Number.isNaN(st.wheelY)) orb.scroll((st.wheelY - h.tipY) / WHEEL_STEP);
        st.pointLast = now;
      }
      // (That pinch is spent: it won't take the volume as well.)
      st.pinched = closing || (st.pinched && h.gap < PINCH[1]);
      st.wheelY = pointing ? h.tipY : NaN;
      st.pointSince = 0;
      st.gripSince = 0;
      st.el.style.left = `${pointing ? h.tipX : st.x}px`;
      st.el.style.top = `${pointing ? h.tipY : st.y}px`;
      st.el.className = `hand seen${st.pinched ? " pinch" : pointing ? " point" : ""}`;
      continue;
    }

    // Pinch: on a control it takes that control; in the air it takes the volume fader. Either
    // way the control then follows the hand like a drag.
    const pinched = !st.twisting && (h.gap < PINCH[0] ? true : h.gap > PINCH[1] ? false : st.pinched);
    if (pinched && !st.pinched) {
      st.held = controlAt(st.x, st.y) ?? volumeDial.el;
      st.held.classList.add("hand-held");
      point(st, st.held, "pointerdown");
    } else if (!pinched && st.pinched) letGo(st);
    st.pinched = pinched;
    if (pinched && st.held) point(st, st.held, "pointermove");

    // Three-finger grip: after a moment it has the filter knob, which then turns with the hand.
    const gripping = h.grip && !pinched;
    if (gripping) {
      if (!st.gripSince) st.gripSince = now;
      st.gripLast = now;
      if (!st.twisting && now - st.gripSince >= GRIP_HOLD && !handStates.some((o) => o.twisting)) {
        st.twisting = true;
        st.roll = h.roll;
        st.turned = 0;
        st.from = filterDial.value;
        filterDial.el.classList.add("hand-held");
      }
    } else if (now - st.gripLast > 250) {
      // The grip has been gone for a moment (not just a dropped frame): the knob stays where it is.
      st.gripSince = 0;
      endTwist(st);
    }
    if (st.twisting && gripping) {
      // Add up the roll frame by frame (it wraps at ±180°); a jump that big is a misread, not a twist.
      let d = h.roll - st.roll;
      if (d > Math.PI) d -= 2 * Math.PI;
      else if (d < -Math.PI) d += 2 * Math.PI;
      st.roll = h.roll;
      if (Math.abs(d) < 0.7) st.turned += d;
      // The knob's whole range is 270°.
      filterDial.turnTo(st.from + (st.turned * TWIST_GAIN) / (1.5 * Math.PI));
    }

    setOver(st, pinched || st.twisting ? null : controlAt(st.x, st.y));

    // One finger out opens the orb (after a moment, and not straight after it closed).
    const pointing = h.point && !pinched && !st.twisting && h.gap > PINCH[1];
    if (pointing) {
      if (!st.pointSince) st.pointSince = now;
      st.pointLast = now;
      if (now - st.pointSince >= POINT_HOLD && now - orbClosedAt > 700) {
        st.pointSince = 0;
        st.wheelY = h.tipY;
        setOver(st, null);
        openOrb(true);
      }
    } else if (now - st.pointLast > 150) st.pointSince = 0;

    st.el.style.left = `${st.x}px`;
    st.el.style.top = `${st.y}px`;
    st.el.style.setProperty("--roll", `${st.twisting ? st.turned * TWIST_GAIN : 0}rad`);
    st.el.classList.add("seen");
    st.el.classList.toggle("pinch", pinched);
    st.el.classList.toggle("holding", pinched && !!st.held);
    st.el.classList.toggle("twist", st.twisting);
  }

  // The finger that opened the orb has been down for a moment: that's the pick.
  if (orb.open && orbByFinger && now - orbOpenedAt > POINT_REST && now - Math.max(...handStates.map((st) => st.pointLast)) > POINT_REST) closeOrb();

  const name = (el: HTMLElement) => el.getAttribute("aria-label") ?? el.textContent?.trim() ?? "control";
  const holding = handStates.find((st) => st.held);
  const twisting = handStates.some((st) => st.twisting);
  const over = handStates.find((st) => st.over);
  chipVolume.classList.toggle("on", handStates.some((st) => st.held === volumeDial.el));
  chipFilter.classList.toggle("on", twisting);
  if (orb.open) status("holding", `Audience animal: ${orb.label}. Move your finger up or down, lower it to pick`);
  else if (twisting) status("holding", `Filter: ${$(".dial-filter em").textContent}. Twist your hand, open it to let go`);
  else if (holding?.held === volumeDial.el) status("holding", `Volume ${$(".dial-volume em").textContent}. Move up or down, open your hand to let go`);
  else if (holding) status("holding", `Holding ${name(holding.held!)}. Move to change it, open your hand to let go`);
  else if (over) status("seen", `${name(over.over!)}: pinch to grab it`);
  else if (handStates.some((st) => st.seen)) status("seen", "Pinch for volume, three fingers for the filter, one finger for animals");
  else status("ready", "Show your hand");
}

let cameraStarted = false;
/** Turn the camera on (it becomes the backdrop) and start watching for hands. */
async function cameraOn() {
  if (cameraStarted) return;
  cameraStarted = true;
  status("loading", "Turning the camera on…");
  try {
    await startCamera(camVideo);
    document.body.classList.add("cam-on");
  } catch (err) {
    console.warn(err);
    cameraStarted = false;
    const refused = err instanceof DOMException && err.name === "NotAllowedError";
    status("off", refused ? "Camera blocked. Allow it for this page, then click here" : "No camera found. Click to try again (the mouse works too)");
    return;
  }
  status("loading", "Loading hand tracking…");
  try {
    await watchHands(camVideo, onHands);
    status("ready", "Show your hand");
  } catch (err) {
    console.error(err);
    status("off", "Hand tracking didn't load (the mouse and keys still work)");
  }
}
statusEl.addEventListener("click", cameraOn);

// ── the track, read out: section, beat, levels ──────────────────────

const hudSection = $(".hud-section");
const hudNext = $(".hud-next");
const hudKicker = $(".hud-kicker");
const hudBeats = [...document.querySelectorAll<HTMLElement>(".hud-beats i")];
const hudMeter = $(".hud-meter-fill");
const hudBar = $(".hud-bar");
const eq = [...document.querySelectorAll<HTMLElement>(".hud-eq i")];

const LABELS: Record<SectionKind, string> = {
  intro: "Intro",
  calm: "Breakdown",
  groove: "Groove",
  build: "Build-up",
  drop: "Drop",
  outro: "Outro",
};

/** Band levels after the mixer, 0 → 1: quick to rise, slower to fall. */
let bass = 0;
let mids = 0;
let hats = 0;
let lastBeat = Number.NaN;
/** 1 on each beat, fading: the mixer's lights breathe with it. */
let beatGlow = 0;
let lastTick = performance.now();

const sectionAt = (a: Analysis, t: number) => a.sections.find((s) => t >= s.start && t < s.end) ?? a.sections[a.sections.length - 1];

function frame(now: number) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - lastTick) / 1000);
  lastTick = now;
  const a = analysis;
  if (!a) return;
  const t = audio.currentTime;
  const playing = !audio.paused;
  const f = clamp(Math.floor(t * a.fps), 0, a.low.length - 1);

  // The meters show what the mixer lets through: kill the bass and LOW empties, close the filter
  // and the band it cuts goes with it.
  const on = playing ? 1 : 0;
  const fall = (v: number, rate: number) => v * Math.exp(-dt * rate);
  const filt = filterAmount(mix.filter);
  const lowGain = Math.min(1.3, eqGain(mix.low)) * (1 - Math.max(0, filt)) * mix.volume;
  const midGain = Math.min(1.3, eqGain(mix.mid)) * (1 - 0.5 * Math.abs(filt)) * mix.volume;
  const highGain = Math.min(1.3, eqGain(mix.high)) * (1 - Math.max(0, -filt)) * mix.volume;
  bass = Math.max(a.low[f] * on * lowGain, fall(bass, 5));
  mids = Math.max(a.mid[f] * on * midGain, fall(mids, 6));
  hats = Math.max(a.high[f] * on * highGain, fall(hats, 6));

  // Where we are.
  const sec = sectionAt(a, t);
  const nextDrop = a.drops.find((d) => d > t - 0.02);
  const toDrop = nextDrop === undefined ? Infinity : nextDrop - t;
  const tension = sec.kind === "build" ? clamp((t - sec.start) / (sec.end - sec.start), 0, 1) : 0;
  const beat = Math.floor((t - a.downbeat) / a.period + 1e-3);
  const inBar = ((beat % 4) + 4) % 4;
  // Each beat gives the mixer's lights a small kick (see --beat in rave.css).
  beatGlow = playing && beat !== lastBeat ? 1 : fall(beatGlow, 7);
  document.body.style.setProperty("--beat", beatGlow.toFixed(3));
  lastBeat = beat;

  hud(a, t, sec, tension, toDrop, inBar, playing);
}
requestAnimationFrame(frame);

function hud(a: Analysis, t: number, sec: Section, tension: number, toDrop: number, inBar: number, playing: boolean) {
  const bar = 4 * a.period;
  hudKicker.textContent = playing ? "Now" : "Paused";
  hudSection.textContent = LABELS[sec.kind];
  document.body.dataset.section = sec.kind;

  let next = "";
  if (sec.kind === "build") {
    const bars = Math.ceil(toDrop / bar - 1e-3);
    next = bars <= 1 ? `Drop in ${4 - inBar}` : `Drop in ${bars} bars`;
  } else if (sec.kind === "drop") {
    next = t - sec.start < 2 * bar ? "Here it is" : "Full energy";
  } else {
    const nextBuild = a.sections.find((x) => x.kind === "build" && x.start > t);
    if (nextBuild) {
      const bars = Math.ceil((nextBuild.start - t) / bar);
      next = bars <= 8 ? `Build-up in ${bars} bar${bars === 1 ? "" : "s"}` : `Next build-up ${fmt(nextBuild.start)}`;
    } else next = sec.kind === "outro" ? "Winding down" : "";
  }
  hudNext.textContent = next;

  hudBeats.forEach((el, i) => el.classList.toggle("on", playing && i === inBar));
  const meter = sec.kind === "build" ? tension : sec.kind === "drop" ? 1 : clamp(bass, 0, 1) * 0.5;
  hudMeter.style.transform = `scaleX(${meter.toFixed(3)})`;
  // The mixer's three bands, and where we are in the 16-bar phrase (counted from the first drop).
  [bass, mids, hats].forEach((v, i) => (eq[i].style.transform = `scaleX(${clamp(v, 0, 1).toFixed(3)})`));
  const barsIn = Math.floor((t - a.downbeat) / bar + 1e-3) - Math.round(((a.drops[0] ?? a.downbeat) - a.downbeat) / bar);
  hudBar.textContent = `bar ${(((barsIn % 16) + 16) % 16) + 1}.${inBar + 1} / 16`;
  paintDeck(a, t);

  $(".deck-time").textContent = `${fmt(t)} / -${fmt(Math.max(0, a.duration - t))}`;
  timelineWrap.style.setProperty("--progress", (a.duration ? t / a.duration : 0).toFixed(4));
}

// ── the deck: a scrolling waveform, as on the players ───────────────

const deckCanvas = $<HTMLCanvasElement>("canvas.deckwave");
const deckCtx = deckCanvas.getContext("2d")!;
/** Seconds of the track across the deck's width; the playhead sits a third of the way in. */
const DECK_SPAN = 8;

/**
 * The track sliding under a fixed playhead: bass, mids and highs stacked in three colours, beat
 * ticks with bar numbers, and flags where a build-up starts and where the drop lands.
 */
function paintDeck(a: Analysis, t: number) {
  const g = deckCtx;
  const dpr = Math.min(2, devicePixelRatio || 1);
  const W = deckCanvas.clientWidth;
  const H = deckCanvas.clientHeight;
  if (deckCanvas.width !== Math.round(W * dpr) || deckCanvas.height !== Math.round(H * dpr)) {
    deckCanvas.width = Math.round(W * dpr);
    deckCanvas.height = Math.round(H * dpr);
  }
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent-rgb").trim() || "232,56,182";
  const head = W / 3;
  const pps = W / DECK_SPAN;
  const t0 = t - head / pps;
  const mid = H / 2 + 3;
  const half = H / 2 - 7;
  // Sections tint the background, so a build-up and a drop are seen coming.
  for (const s of a.sections) {
    if (s.kind !== "build" && s.kind !== "drop") continue;
    const x0 = (s.start - t0) * pps;
    const x1 = (s.end - t0) * pps;
    if (x1 < 0 || x0 > W) continue;
    g.fillStyle = s.kind === "drop" ? `rgba(${accent},0.16)` : "rgba(255,170,70,0.13)";
    g.fillRect(Math.max(0, x0), 0, Math.min(W, x1) - Math.max(0, x0), H);
  }
  // The waveform: bass widest, mids over it, highs a bright core.
  for (let x = 0; x < W; x += 2) {
    const f = Math.round((t0 + x / pps) * a.fps);
    if (f < 0 || f >= a.low.length) continue;
    const played = x < head ? 0.45 : 1;
    const lo = Math.min(1, a.low[f]) * half;
    const mi = Math.min(1, a.mid[f]) * half * 0.62;
    const hi = Math.min(1, a.high[f]) * half * 0.3;
    g.fillStyle = `rgba(${accent},${0.85 * played})`;
    g.fillRect(x, mid - lo, 1.4, lo * 2 || 1);
    g.fillStyle = `rgba(255,190,110,${0.9 * played})`;
    g.fillRect(x, mid - mi, 1.4, mi * 2);
    g.fillStyle = `rgba(255,255,255,${0.95 * played})`;
    g.fillRect(x, mid - hi, 1.4, hi * 2);
  }
  // Beat ticks; bar lines carry their number in the phrase.
  g.font = "600 8px Geist Mono, ui-monospace, monospace";
  g.textBaseline = "top";
  const firstDropBar = Math.round(((a.drops[0] ?? a.downbeat) - a.downbeat) / (4 * a.period));
  for (let b = Math.ceil((t0 - a.downbeat) / a.period); ; b++) {
    const x = (a.downbeat + b * a.period - t0) * pps;
    if (x > W) break;
    const bar = ((b % 4) + 4) % 4 === 0;
    g.fillStyle = bar ? "rgba(255,255,255,0.75)" : "rgba(255,255,255,0.28)";
    g.fillRect(Math.round(x), 0, 1, bar ? 7 : 4);
    if (bar) g.fillText(String(((((Math.floor(b / 4) - firstDropBar) % 16) + 16) % 16) + 1), Math.round(x) + 3, 0);
  }
  // Cue flags.
  for (const s of a.sections) {
    if (s.kind !== "build" && s.kind !== "drop") continue;
    const x = (s.start - t0) * pps;
    if (x < -40 || x > W) continue;
    const colour = s.kind === "drop" ? `rgb(${accent})` : "rgb(255,190,110)";
    g.fillStyle = colour;
    g.fillRect(Math.round(x), 0, 2, H);
    const label = s.kind === "drop" ? "DROP" : "BUILD";
    g.fillRect(Math.round(x), H - 11, g.measureText(label).width + 8, 11);
    g.fillStyle = "#0b0b10";
    g.fillText(label, Math.round(x) + 4, H - 9);
  }
  // The playhead.
  g.fillStyle = "#fff";
  g.fillRect(Math.round(head) - 1, 0, 2, H);
}

// For poking at from the console: rave.analysis, rave.audio, rave.mix, and rave.onHands (feed it
// hand readings to work the controls without a camera).
Object.assign(window, { rave: { get analysis() { return analysis; }, audio, mix, onHands, orb } });
