/**
 * Listens to a whole track once, up front, and turns it into what the animals need:
 *
 *   bands     low (kick + bass), mid (vocals, chords, snares), high (hats, risers), per frame
 *   hits      onsets: lowHit (kicks), snap (snares, claps, rolls)
 *   tempo     BPM and a beat grid, with bar lines (beat 1 is where the drops land)
 *   drops     where the bass comes back in hard after being held out
 *   sections  intro / breakdown / groove / build-up / drop / outro, bar by bar
 *
 * Everything here runs in the browser on the decoded audio: no server, no ML. A live version (AR
 * glasses at a gig) would compute the same features from the microphone as they arrive, and predict
 * the drop from the build-up's shape (bass held out, rolls speeding up, 8- and 16-bar phrases)
 * instead of knowing it from the file.
 */

export type SectionKind = "intro" | "calm" | "groove" | "build" | "drop" | "outro";

export interface Section {
  kind: SectionKind;
  start: number;
  end: number;
}

export interface Analysis {
  duration: number;
  /** Feature frames per second. */
  fps: number;
  /** Band levels per frame, about 0 → 1 (1 = loud for this track). */
  low: Float32Array;
  mid: Float32Array;
  high: Float32Array;
  /** Onset strength per frame, 0 → 1: kicks and bass hits. */
  lowHit: Float32Array;
  /** Onset strength per frame, 0 → 1: snares, claps, hats, rolls. */
  snap: Float32Array;
  bpm: number;
  /** Seconds per beat. */
  period: number;
  /** Time of a downbeat (beat 1 of a bar); every 4 beats from here is another. */
  downbeat: number;
  /** Times the drops hit, on a downbeat. */
  drops: number[];
  sections: Section[];
}

const SR = 22050;
const N = 1024;
const HOP = 512;

export async function analyse(data: ArrayBuffer, onProgress?: (f: number) => void): Promise<Analysis> {
  // Decoding into a 22.05kHz context resamples for us.
  const decoder = new OfflineAudioContext(1, 1, SR);
  const buf = await decoder.decodeAudioData(data);
  const len = buf.length;
  const mono = new Float32Array(len);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const ch = buf.getChannelData(c);
    for (let i = 0; i < len; i++) mono[i] += ch[i] / buf.numberOfChannels;
  }

  // ── short-time spectrum → three bands ─────────────────────────────
  const frames = Math.max(1, Math.floor((len - N) / HOP));
  const fps = SR / HOP;
  const low = new Float32Array(frames);
  const mid = new Float32Array(frames);
  const high = new Float32Array(frames);
  const fft = makeFFT(N);
  const win = new Float32Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)));
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const bin = (hz: number) => Math.round((hz * N) / SR);
  const [l0, l1, m0, m1, h0, h1] = [bin(30), bin(150), bin(150), bin(2000), bin(4000), bin(11000)];
  const mean = (a: number, b: number) => {
    let s = 0;
    for (let k = a; k < b; k++) s += Math.hypot(re[k], im[k]);
    return s / (b - a);
  };
  for (let f = 0; f < frames; f++) {
    const o = f * HOP;
    for (let i = 0; i < N; i++) {
      re[i] = mono[o + i] * win[i];
      im[i] = 0;
    }
    fft(re, im);
    low[f] = mean(l0, l1);
    mid[f] = mean(m0, m1);
    high[f] = mean(h0, Math.min(h1, N / 2));
    if (f % 2000 === 0) {
      onProgress?.(f / frames);
      await new Promise((r) => setTimeout(r));
    }
  }
  normalise(low, 0.98);
  normalise(mid, 0.98);
  normalise(high, 0.98);

  // ── onsets: rises in level, on a log scale ────────────────────────
  const lowHit = flux(low);
  const snapRaw = new Float32Array(frames);
  for (let f = 0; f < frames; f++) snapRaw[f] = 0.6 * mid[f] + 0.4 * high[f];
  const snap = flux(snapRaw);

  // ── tempo and beat grid ───────────────────────────────────────────
  const duration = len / SR;
  const { bpm, phase } = tempo(lowHit, fps, duration);
  const period = 60 / bpm;

  // ── drops: the bass slams back in after being held out ────────────
  const sum = prefix(low);
  const avg = (t0: number, t1: number) => {
    const a = clampInt(Math.round(t0 * fps), 0, frames);
    const b = clampInt(Math.round(t1 * fps), 0, frames);
    return b > a ? (sum[b] - sum[a]) / (b - a) : 0;
  };
  const candidates: { t: number; score: number }[] = [];
  for (let t = phase; t < duration; t += period) {
    const before = avg(t - 4, t - 0.4);
    const after = avg(t, t + 4);
    if (after > 0.6 && before < 0.3 && after - before > 0.45) candidates.push({ t, score: after - before });
  }
  const drops: number[] = [];
  // The best candidate in each cluster; and a bar or two of bass cut inside a drop isn't a new drop
  // (drops are far apart: nothing within 30s of the last one counts).
  let lastScore = 0;
  for (const c of candidates) {
    const last = drops.length ? drops[drops.length - 1] : -Infinity;
    if (c.t - last > 30) {
      drops.push(c.t);
      lastScore = c.score;
    } else if (c.t - last < 4 && c.score > lastScore) {
      drops[drops.length - 1] = c.t;
      lastScore = c.score;
    }
  }
  // Land each drop on the beat with the biggest kick nearby.
  for (let d = 0; d < drops.length; d++) {
    let best = drops[d];
    let hit = -1;
    for (let k = -3; k <= 3; k++) {
      const t = drops[d] + k * period;
      const v = peak(lowHit, Math.round(t * fps));
      if (v > hit) {
        hit = v;
        best = t;
      }
    }
    drops[d] = best;
  }
  // Bar lines: the first drop is beat 1. With no drops, the beat with the strongest kicks every 4 beats.
  let downbeat = phase;
  if (drops.length) downbeat = drops[0];
  else {
    let best = -1;
    for (let k = 0; k < 4; k++) {
      let s = 0;
      for (let t = phase + k * period; t < duration; t += 4 * period) s += peak(lowHit, Math.round(t * fps));
      if (s > best) {
        best = s;
        downbeat = phase + k * period;
      }
    }
  }
  downbeat = ((downbeat % (4 * period)) + 4 * period) % (4 * period);

  const sections = sectionise({ low, mid, high, fps, duration, period, downbeat, drops });
  onProgress?.(1);
  return { duration, fps, low, mid, high, lowHit, snap, bpm, period, downbeat, drops, sections };
}

// ── sections, bar by bar ─────────────────────────────────────────────

function sectionise(a: {
  low: Float32Array; mid: Float32Array; high: Float32Array; fps: number; duration: number;
  period: number; downbeat: number; drops: number[];
}): Section[] {
  const bar = 4 * a.period;
  const bars: { start: number; end: number; low: number; energy: number; kind: SectionKind }[] = [];
  for (let t = a.downbeat - bar; t < a.duration; t += bar) {
    const s = Math.max(0, t);
    const e = Math.min(a.duration, t + bar);
    if (e - s < 0.05) continue;
    const f0 = Math.floor(s * a.fps);
    const f1 = Math.max(f0 + 1, Math.min(a.low.length, Math.floor(e * a.fps)));
    let l = 0, m = 0, h = 0;
    for (let f = f0; f < f1; f++) {
      l += a.low[f];
      m += a.mid[f];
      h += a.high[f];
    }
    const n = f1 - f0;
    const low = l / n;
    const energy = 0.5 * low + 0.3 * (m / n) + 0.2 * (h / n);
    bars.push({ start: s, end: e, low, energy, kind: energy >= 0.33 ? "groove" : "calm" });
  }
  // Judge bars against this track's own loud bars, not its loudest instants.
  const ref = (vals: number[]) => [...vals].sort((x, y) => x - y)[Math.floor(0.95 * (vals.length - 1))] || 1;
  const lowRef = ref(bars.map((b) => b.low));
  const energyRef = ref(bars.map((b) => b.energy));
  for (const b of bars) {
    b.low /= lowRef;
    b.energy /= energyRef;
    b.kind = b.energy >= 0.5 ? "groove" : "calm";
  }
  const barAt = (t: number) => bars.findIndex((b) => t >= b.start - 0.01 && t < b.end - 0.01);

  // Each drop runs while the bass stays up (a break of a bar or two is part of it); the 16 bars before it build.
  for (const d of a.drops) {
    const at = barAt(d);
    if (at < 0) continue;
    let end = at;
    const loud = (i: number) => i < bars.length && bars[i].low >= 0.5;
    while (end + 1 < bars.length && (loud(end + 1) || loud(end + 2) || loud(end + 3))) end++;
    for (let i = at; i <= end; i++) bars[i].kind = "drop";
    for (let i = at - 1; i >= Math.max(0, at - 16) && bars[i].kind !== "drop"; i--) bars[i].kind = "build";
  }

  // Bars → runs; a run under 2 bars joins the one before it.
  let runs: Section[] = [];
  for (const b of bars) {
    const last = runs[runs.length - 1];
    if (last && last.kind === b.kind) last.end = b.end;
    else runs.push({ kind: b.kind, start: b.start, end: b.end });
  }
  const merged: Section[] = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    const keep = r.kind === "build" || r.kind === "drop";
    if (last && (r.end - r.start < 2 * bar && !keep)) last.end = r.end;
    else if (last && last.kind === r.kind) last.end = r.end;
    else merged.push({ ...r });
  }
  runs = merged;
  if (runs.length && runs[0].kind !== "build" && runs[0].kind !== "drop") runs[0].kind = "intro";
  const tail = runs[runs.length - 1];
  if (runs.length > 1 && tail.kind === "calm") tail.kind = "outro";
  return runs;
}

// ── tempo ────────────────────────────────────────────────────────────

/** BPM and the time of one beat, from the kick onsets: the grid that lands on the most kicks. */
function tempo(hits: Float32Array, fps: number, duration: number) {
  let best = { bpm: 120, phase: 0, score: -1 };
  const scores: { bpm: number; phase: number; score: number }[] = [];
  for (let bpm = 80; bpm <= 190; bpm += 0.05) {
    const period = 60 / bpm;
    let top = { phase: 0, score: -1 };
    for (let k = 0; k < 24; k++) {
      const phase = (k / 24) * period;
      let s = 0;
      let n = 0;
      for (let t = phase; t < duration; t += period) {
        s += peak(hits, Math.round(t * fps));
        n++;
      }
      s /= n;
      if (s > top.score) top = { phase, score: s };
    }
    scores.push({ bpm, ...top });
    if (top.score > best.score) best = { bpm, ...top };
  }
  // Half or double time scores about the same; take the fastest that's nearly as good.
  for (const s of scores) if (s.bpm > best.bpm && s.score > best.score * 0.92 && Math.abs(s.bpm / best.bpm - 2) < 0.02) best = s;
  // Fine phase.
  const period = 60 / best.bpm;
  let phase = best.phase;
  let top = -1;
  for (let k = 0; k < 96; k++) {
    const p = (k / 96) * period;
    let s = 0;
    for (let t = p; t < duration; t += period) s += hits[clampInt(Math.round(t * fps), 0, hits.length - 1)];
    if (s > top) {
      top = s;
      phase = p;
    }
  }
  return { bpm: Math.round(best.bpm * 20) / 20, phase };
}

// ── helpers ──────────────────────────────────────────────────────────

function normalise(a: Float32Array, q: number) {
  const sorted = Float32Array.from(a).sort();
  const ref = sorted[Math.floor(q * (sorted.length - 1))] || 1;
  for (let i = 0; i < a.length; i++) a[i] = Math.min(1.25, a[i] / ref);
}

function flux(a: Float32Array) {
  const out = new Float32Array(a.length);
  for (let i = 1; i < a.length; i++) out[i] = Math.max(0, Math.log1p(40 * a[i]) - Math.log1p(40 * a[i - 1]));
  normalise(out, 0.99);
  for (let i = 0; i < out.length; i++) out[i] = Math.min(1, out[i]);
  return out;
}

function prefix(a: Float32Array) {
  const s = new Float64Array(a.length + 1);
  for (let i = 0; i < a.length; i++) s[i + 1] = s[i] + a[i];
  return s;
}

/** The biggest value within a frame either side (beat times don't land exactly on frames). */
function peak(a: Float32Array, i: number) {
  let v = 0;
  for (let k = i - 1; k <= i + 1; k++) if (k >= 0 && k < a.length && a[k] > v) v = a[k];
  return v;
}

const clampInt = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** In-place radix-2 FFT for a fixed size. */
function makeFFT(n: number) {
  const levels = Math.log2(n);
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < levels; b++) r |= ((i >>> b) & 1) << (levels - 1 - b);
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2);
  const sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n);
    sin[i] = Math.sin((2 * Math.PI * i) / n);
  }
  return (re: Float64Array, im: Float64Array) => {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        [re[i], re[j]] = [re[j], re[i]];
        [im[i], im[j]] = [im[j], im[i]];
      }
    }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const tr = re[i + j + half] * cos[k] + im[i + j + half] * sin[k];
          const ti = -re[i + j + half] * sin[k] + im[i + j + half] * cos[k];
          re[i + j + half] = re[i + j] - tr;
          im[i + j + half] = im[i + j] - ti;
          re[i + j] += tr;
          im[i + j] += ti;
        }
      }
    }
  };
}
