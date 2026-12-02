/**
 * The mixer's sound: what the knobs and faders do to the track, in Web Audio.
 *
 *   track → low shelf → mid peak → high shelf → low-pass → high-pass → volume → speakers
 *
 * Every setter takes the control's position, 0 → 1.
 */

/** An EQ knob's gain in dB: centre is flat, all the way down nearly kills the band, up is +6. */
export const eqDb = (v: number) => (v < 0.5 ? -26 * (1 - v / 0.5) : 6 * ((v - 0.5) / 0.5));
/** The same as a plain factor (1 = flat). */
export const eqGain = (v: number) => 10 ** (eqDb(v) / 20);
/**
 * The filter knob, −1 → 1: left of centre closes a low-pass, right of centre opens a high-pass,
 * and a little either side of centre it's off.
 */
export const filterAmount = (v: number) => {
  const f = (v - 0.5) * 2;
  return Math.abs(f) < 0.06 ? 0 : (f - Math.sign(f) * 0.06) / 0.94;
};

export interface Mixer {
  setLow(v: number): void;
  setMid(v: number): void;
  setHigh(v: number): void;
  setFilter(v: number): void;
  setVolume(v: number): void;
  /** Browsers start audio suspended until the user does something; call this from a click. */
  resume(): void;
}

export function createMixer(audio: HTMLAudioElement): Mixer {
  const ctx = new AudioContext();
  const source = ctx.createMediaElementSource(audio);
  const shelf = (type: BiquadFilterType, hz: number, q = 0.8) => {
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = hz;
    f.Q.value = q;
    return f;
  };
  const low = shelf("lowshelf", 220);
  const mid = shelf("peaking", 1100, 0.7);
  const high = shelf("highshelf", 4200);
  const lowPass = shelf("lowpass", 20000, 0.9);
  const highPass = shelf("highpass", 20, 0.9);
  const volume = ctx.createGain();
  source.connect(low).connect(mid).connect(high).connect(lowPass).connect(highPass).connect(volume).connect(ctx.destination);

  // Glide to each new setting over a few ms, so a moving hand doesn't zipper.
  const glide = (param: AudioParam, value: number) => param.setTargetAtTime(value, ctx.currentTime, 0.02);
  return {
    setLow: (v) => glide(low.gain, eqDb(v)),
    setMid: (v) => glide(mid.gain, eqDb(v)),
    setHigh: (v) => glide(high.gain, eqDb(v)),
    setFilter(v) {
      const f = filterAmount(v);
      // Sweep on a log scale, as the ear hears it: 20 kHz down to 180 Hz, or 20 Hz up to 5 kHz.
      glide(lowPass.frequency, f < 0 ? 20000 * (180 / 20000) ** -f : 20000);
      glide(highPass.frequency, f > 0 ? 20 * (5000 / 20) ** f : 20);
      const q = 0.9 + 3 * Math.abs(f);
      glide(lowPass.Q, f < 0 ? q : 0.9);
      glide(highPass.Q, f > 0 ? q : 0.9);
    },
    setVolume: (v) => glide(volume.gain, v * v),
    resume: () => void ctx.resume(),
  };
}
