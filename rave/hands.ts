/**
 * The camera and the DJ's hands.
 *
 * The webcam is the AR view. MediaPipe's hand landmarker (bundled in public/rave/vendor, so it works
 * offline) finds up to two hands in it, 21 points each, and we read three hand shapes off them:
 *
 *   pinch          thumb and index fingertips together
 *   point          the index finger out on its own, the others curled
 *   three fingers  index and middle out with the thumb, ring and little finger curled: the grip
 *                  you'd turn a knob with. With it comes the hand's roll, so the grip can be twisted.
 */

export interface Point {
  x: number;
  y: number;
  z: number;
}

export interface Hand {
  /** Which hand, steady from frame to frame: 0 or 1. */
  id: number;
  /** Where it would grab: between the thumb tip and the index fingertip. Screen px, mirrored. */
  x: number;
  y: number;
  /** The gap between thumb tip and index fingertip, in palm widths: under ~0.4 is a pinch. */
  gap: number;
  /** It's holding the three-finger grip. */
  grip: boolean;
  /** It's pointing: the index finger out on its own. */
  point: boolean;
  /** Where the index fingertip is. Screen px, mirrored. */
  tipX: number;
  tipY: number;
  /**
   * How the hand is turned, radians: the angle of the line of its knuckles on screen (mirrored, as
   * the DJ sees it). It grows as the DJ twists clockwise, the way a knob turns up.
   */
  roll: number;
}

const VENDOR = `${import.meta.env.BASE_URL}rave/vendor`;

/** Ask for the camera and play it in `video`. Throws if it's refused or there isn't one. */
export async function startCamera(video: HTMLVideoElement) {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" },
    audio: false,
  });
  video.srcObject = stream;
  await video.play();
}

const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/**
 * How straight a finger is, 0 → 1: the distance from its knuckle to its tip against the length of
 * its three bones. Straight out is ~1; curled into the palm is under ~0.7.
 */
function straightness(p: Point[], mcp: number) {
  const bones = dist(p[mcp], p[mcp + 1]) + dist(p[mcp + 1], p[mcp + 2]) + dist(p[mcp + 2], p[mcp + 3]);
  return bones > 0 ? dist(p[mcp], p[mcp + 3]) / bones : 0;
}

/**
 * The three-finger grip, from a hand's 21 landmarks (wrist 0, thumb 1-4, index 5-8, middle 9-12,
 * ring 13-16, little 17-20): index and middle fingers out, ring and little finger curled in, their
 * tips nearer the wrist than the two that are out. The thumb is the third finger of the grip, but
 * it isn't checked: it reads unreliably, and the other four are enough to tell the shape apart.
 */
export function isGrip(p: Point[]) {
  if (p.length < 21) return false;
  if (straightness(p, 5) < 0.82 || straightness(p, 9) < 0.82) return false;
  const palm = dist(p[0], p[9]);
  const out = Math.min(dist(p[0], p[8]), dist(p[0], p[12]));
  const tucked = Math.max(dist(p[0], p[16]), dist(p[0], p[20]));
  return out > palm * 1.4 && tucked < out * 0.8;
}

/**
 * Pointing: the index finger straight out and the other three curled in, their tips nearer the
 * wrist than its tip. (The thumb can be anywhere.)
 */
export function isPoint(p: Point[]) {
  if (p.length < 21) return false;
  if (straightness(p, 5) < 0.85) return false;
  const palm = dist(p[0], p[9]);
  const out = dist(p[0], p[8]);
  const tucked = Math.max(dist(p[0], p[12]), dist(p[0], p[16]), dist(p[0], p[20]));
  return out > palm * 1.45 && tucked < out * 0.78;
}

/**
 * Watch `video` for hands and report the ones in view, every reading (an empty list when there are
 * none). Resolves once the model is loaded; the returned function stops watching.
 */
export async function watchHands(video: HTMLVideoElement, onHands: (hands: Hand[]) => void) {
  // The bundle is a plain file in public/, which Vite won't let source code import. So ask the
  // browser itself for it, where Vite's import rewriting can't see.
  const load = new Function("address", "return import(address)") as (address: string) => Promise<any>;
  const { FilesetResolver, HandLandmarker } = await load(`${VENDOR}/vision_bundle.mjs`);
  const files = await FilesetResolver.forVisionTasks(`${VENDOR}/wasm`);
  const make = (delegate: "GPU" | "CPU") =>
    HandLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: `${VENDOR}/hand_landmarker.task`, delegate },
      runningMode: "VIDEO",
      numHands: 2,
    });
  const tracker = await make("GPU").catch(() => make("CPU"));

  let stopped = false;
  let lastTime = -1;
  let tick = 0;
  const loop = () => {
    if (stopped) return;
    requestAnimationFrame(loop);
    // Every other frame is plenty for gestures, and leaves the frame budget to the jellyfish.
    if (tick++ % 2 || video.readyState < 2 || video.currentTime === lastTime) return;
    lastTime = video.currentTime;
    const res = tracker.detectForVideo(video, performance.now());
    const found: Point[][] = res.landmarks ?? [];
    const world: Point[][] = res.worldLandmarks ?? [];
    // Video → screen: the video covers the window (cropped to fit) and is mirrored.
    const W = window.innerWidth;
    const H = window.innerHeight;
    const scale = Math.max(W / video.videoWidth, H / video.videoHeight);
    const w = video.videoWidth * scale;
    const h = video.videoHeight * scale;
    const sx = (x: number) => (W - w) / 2 + (1 - x) * w;
    const sy = (y: number) => (H - h) / 2 + y * h;
    const hands: Hand[] = [];
    for (let i = 0; i < found.length; i++) {
      const p = found[i];
      const m = world[i] ?? p;
      // Left or right keeps a hand's identity steady; two of the same get one slot each.
      let id = res.handedness?.[i]?.[0]?.categoryName === "Left" ? 0 : 1;
      if (hands.some((o) => o.id === id)) id = 1 - id;
      hands.push({
        id,
        x: sx((p[4].x + p[8].x) / 2),
        y: sy((p[4].y + p[8].y) / 2),
        gap: dist(m[4], m[8]) / (dist(m[5], m[17]) || 1),
        grip: isGrip(m),
        point: isPoint(m),
        tipX: sx(p[8].x),
        tipY: sy(p[8].y),
        // The knuckle line, index to little finger, on the mirrored screen.
        roll: Math.atan2(sy(p[17].y) - sy(p[5].y), sx(p[17].x) - sx(p[5].x)),
      });
    }
    onHands(hands);
  };
  requestAnimationFrame(loop);
  return () => {
    stopped = true;
    tracker.close();
  };
}
