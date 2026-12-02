/**
 * Knobs and faders: the mixer's controls, built to be worked by a hand in the air as well as a mouse.
 *
 * A dial is dragged, not pointed at: grab it anywhere and move (up/down for knobs and upright
 * faders, sideways for flat ones), and its value follows the movement from where it was. That
 * suits a pinching hand, which can't land on an exact spot but can move steadily.
 *
 * The element shows its value through the CSS variable --v (0 → 1) and an optional <em> readout.
 */

export interface DialOptions {
  /** Starting value, 0 → 1; double-click (or Backspace) comes back to it. */
  value: number;
  onChange(value: number): void;
  /** The readout for a value, e.g. "+3 dB". */
  format?(value: number): string;
  /** Which way it's dragged: "y" (up is more) or "x" (right is more). */
  axis?: "x" | "y";
  /** Pixels of movement for the whole range. */
  travel?: number;
  /** A value it clicks into as you pass it (the centre of an EQ knob, 0.5). */
  detent?: number;
}

export interface Dial {
  readonly el: HTMLElement;
  readonly value: number;
  set(value: number): void;
  /** Set it as a drag would: it clicks into its detent on the way past. */
  turnTo(value: number): void;
}

export function mountDial(el: HTMLElement, { value, onChange, format, axis = "y", travel = 170, detent }: DialOptions): Dial {
  const home = value;
  const readout = el.querySelector("em");
  let v = value;
  let grab: { id: number; at: number; from: number } | null = null;

  const show = () => {
    el.style.setProperty("--v", v.toFixed(4));
    el.setAttribute("aria-valuenow", v.toFixed(2));
    if (readout && format) readout.textContent = format(v);
    el.classList.toggle("home", Math.abs(v - home) < 1e-3);
  };
  const set = (next: number) => {
    next = next < 0 ? 0 : next > 1 ? 1 : next;
    if (next === v) return;
    v = next;
    show();
    onChange(v);
  };
  const turnTo = (next: number) => set(detent !== undefined && Math.abs(next - detent) < 0.035 ? detent : next);
  const along = (e: PointerEvent) => (axis === "y" ? -e.clientY : e.clientX);

  el.setAttribute("role", "slider");
  el.setAttribute("aria-valuemin", "0");
  el.setAttribute("aria-valuemax", "1");
  el.tabIndex = 0;
  el.addEventListener("pointerdown", (e) => {
    grab = { id: e.pointerId, at: along(e), from: v };
    el.classList.add("grabbed");
    // A hand's pointer isn't a real one, so it can't be captured; it sends its moves here itself.
    try {
      el.setPointerCapture(e.pointerId);
    } catch {}
    e.preventDefault();
  });
  el.addEventListener("pointermove", (e) => {
    if (!grab || e.pointerId !== grab.id) return;
    turnTo(grab.from + (along(e) - grab.at) / travel);
  });
  const release = (e: PointerEvent) => {
    if (!grab || e.pointerId !== grab.id) return;
    grab = null;
    el.classList.remove("grabbed");
  };
  el.addEventListener("pointerup", release);
  el.addEventListener("pointercancel", release);
  el.addEventListener("dblclick", () => set(home));
  el.addEventListener("keydown", (e) => {
    if (e.key === "ArrowUp") set(v + 0.04);
    else if (e.key === "ArrowDown") set(v - 0.04);
    else if (e.key === "Backspace") set(home);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });

  show();
  return {
    el,
    get value() {
      return v;
    },
    set,
    turnTo,
  };
}
