# ascii animals

Animals drawn as ASCII on a canvas, crossing the screen along one course. Zero dependencies.

Pick one from the row of animals in the top bar. Dark mode only, and each animal has its own colour:

| Animal | How it moves |
|---|---|
| Butterfly | blue morphos on migration: flutter, zigzag, glide with wings flat |
| Koi | lazy S-curves on bendy spines; kohaku, sanke, showa, ogon and chagoi; tap to drop food and koi close by swim over to eat |
| Jellyfish | bioluminescent magenta: each pulse lights the bell up, then the glow eases out; frilly twisting arms, marine snow (made for dark mode) |
| Dragonfly | emerald hawkers: hover, dart, cruise along for a while; white eyes with black pupils on the nearer ones, a striped green thorax, a dark body banded emerald, clear veined wings with a sweeping glint (made for dark mode) |
| Frog | spotted leopard frogs that sit, breathe and blink, then leap in an arc (bigger at the top), with a splash on landing |
| Crane | red-crowned, after the paintings: each flies its own way along the course, flapping at its own pace and gliding now and then (Folding flap in Tweaks for a slow downstroke and a quick, wrist-folding upstroke); broad white wings with splayed fingers and black secondaries, a red crown, dark eyes on the nearer ones |
| Crab | scuttle sideways in bursts, legs stepping, footprints in the sand; tap and they bolt away, claws up |

Everywhere:

- smaller ones are farther away: they move slower and fade into the background
- whoever leaves downstream comes back in upstream
- **click** to startle the ones nearby (each animal reacts its own way)
- the last animal picked is remembered between visits
- a liquid-glass chat input in the middle, a concept redesign after Dia's AI input (not affiliated with Dia):
  Dia's dome (`public/dia-logo.png`, cut out of a screenshot) and a greeting by the time of day
  ("Still up, Stephen?" after 10pm) above it, then "Ask anything...",
  "Add tabs or files", voice and send (UI only: Enter fires a `chat:submit` event on the form with `{ text }`); the refraction
  uses an SVG filter in Chromium and falls back to frosted glass elsewhere
- a **Tweaks** panel (top right): shared Movement and Look sliders plus each animal's own,
  saved per animal; double-click a label to reset it, **Copy** exports what you changed as JSON

```sh
npm install && npm run dev
```

`?animal=koi` picks an animal, `?count=60` pins how many.

## Undertone, the DJ's side (a mixer you play in the air)

`/rave.html` on the dev server (`npm run dev`). The webcam is the AR view and a glass mixer floats over it: knobs and
faders built like hardware (knurled caps in recessed wells, LED rings, fader slots, a readout under each)
that change the sound for real and that the DJ works by hand. The creatures the crowd sees are the
audience side, a separate app; the only ASCII here is the preview in the orb that picks which animal
that side shows.

Start asks for the camera (localhost or https only). Hand tracking is MediaPipe's hand landmarker, bundled
in `public/rave/vendor/` (36 MB, Apache-2.0, works offline); `rave/hands.ts` reads two hand shapes off its
landmarks: a **pinch** (thumb and index fingertips together), a **point** (the index finger out on its own)
and the **three-finger grip** (index and middle out with the thumb, ring and little finger curled), plus how
the hand is rolled.

Gestures (in `onHands`, `rave/main.ts`; a small legend in the bottom-left corner lights each one while it's in use):

| Gesture | Does |
|---|---|
| Pinch anywhere, move up or down | the VOL fader |
| Three-finger grip, twist like turning a knob | the FILTER knob (about 120° of wrist for the whole range) |
| One finger out | opens the orb (after a quarter of a second). Moving that finger up or down turns its wheel; lowering it (or opening the hand) for three quarters of a second closes the orb on the pick. A pinch closes it at once |
| Pinch on a control | grabs that knob, fader or button instead |

A ring follows each hand: it closes to a dot on a pinch, lights when it has hold of something, grows
a pointer while twisting, and sits on the fingertip while pointing. Nothing else is on screen for the
hands unless the camera needs a click (off, blocked or tracking failed), when a pill says so. Both hands work at once. The mouse and keys do it all too (drag a control,
double-click to reset it; **A** opens the orb, ↑/↓ or the scroll wheel turn it, Enter closes), so it can
be demoed without a camera.

### The orb

Picks the animal the audience side shows (`rave/orb.ts`). A glass ball with the animal alive in it, and
the animals' names on a wheel curving round its side, the pick in brackets at 3 o'clock. Inside is the
real ASCII engine (`src/`) drawing one animal, held in the middle as on a treadmill so it never swims
out, to a small hidden canvas; a WebGL shader wraps that
onto a sphere (magnified in the middle, colours splitting toward the rim, a slow fluid in the animal's
colour behind the characters, a rim light and a highlight) and sends a ripple through it on each change.
The pick goes out on a BroadcastChannel named `undertone` as `{ type: "animal", animal, label }`; an
audience page has to be on the same origin to hear it.

| Control | What it does to the sound (`rave/mixer.ts`, Web Audio) |
|---|---|
| EQ: HI, MID, LOW | +6 dB at the top, −26 dB (a kill) at the bottom, flat at 12 o'clock |
| FILTER | left of centre a low-pass closes, right of centre a high-pass opens, with resonance |
| VOL | channel volume |
| TEMPO | ±8% speed, pitch kept; the BPM readout follows |

What's read off the track (analysed in the browser up front, `rave/analyse.ts`): the section and the bars
to the next build-up or drop, a beat counter, BPM, the bar and beat in the 16-bar phrase, LOW / MID / HI
levels after the mixer, a scrolling waveform under a fixed playhead (bass, mids and highs in three colours,
beat ticks, numbered bar lines, BUILD and DROP flags), the whole-song map, and time elapsed / left.

- `rave/dials.ts`: a knob or fader as a draggable value (`--v` drives all of its CSS).
- `rave/rave.css`: the hardware. Light comes from the top left throughout; the LEDs breathe with the beat (`--beat`).
- `rave/main.ts`: the track, the mixer's wiring, the hands and gestures, the readouts.

Space plays, ←/→ seek, B jumps to the next build-up, M mutes, A opens the orb. Drop any audio file on the page to use your
own. The demo track is expected at `public/rave/us-against-the-world.mp3`; it's a commercial release, so
it's gitignored: don't commit or publish it.

Live: https://designerstephen1.github.io/ascii-animals/ (the `gh-pages` branch). It has no track of its
own: **Choose a track** on the start card (or drop a file) to bring one, or start without music to try the
mixer and the gestures. To update it:

```sh
npm run build:dj -- --base=/ascii-animals/
rm -f dist-rave/rave/*.mp3          # the local demo track must never be published
cp dist-rave/rave.html dist-rave/index.html && touch dist-rave/.nojekyll
```

and push the contents of `dist-rave/` to the `gh-pages` branch.

(`src/animals/jellyfish3d.ts`, the 3D jellyfish from an earlier version of this page, is still in the repo
but no longer used here.)

## Chrome extension (new tab)

The animals as your new tab: just the animals, with the animal bar and Tweaks (no logo, greeting or chat box;
typing goes straight to the address bar, as on any new tab). No permissions.

```sh
npm run build:extension
```

Then in Chrome: `chrome://extensions` → turn on **Developer mode** → **Load unpacked** → pick the `dist-extension`
folder, and open a new tab. After a change, build again and hit the extension's reload button.
The page is `newtab.html`; the manifest and icons are in `extension/public/`.

```ts
import { AnimalEngine } from "./src";

const engine = new AnimalEngine(canvas, { animal: "jellyfish", theme: "dark", tuning: { speed: 1.4 } });
engine.setAnimal("cranes");
engine.set("density", 2);
```

## How it's put together

- `src/flock.ts`: the world every animal shares (population, depth, the course, re-entry,
  startle, steering helpers) and the shared knobs
- `src/renderer.ts`: the ASCII renderer and the `Pen` animals draw with (supersampled
  silhouettes, line glyphs, dots, the trail)
- `src/animals/*.ts`: one file per animal: its behaviour, shape, paint and its own knobs
- `src/engine.ts`: the loop, resizing, input and switching animals

## Publishing to Pocket Studio

It's live at [pocketstudio.design/ascii-animals-app](https://pocketstudio.design/ascii-animals-app/index.html),
as a static build inside the studio site ([Sumin-Studio/Studio-site](https://github.com/Sumin-Studio/Studio-site)),
next to the butterflies app. To update it, build with the site's path as the base, straight into
the site's `public/` (here with Studio-site checked out next to this repo):

```sh
npx vite build --base=/ascii-animals-app/ --outDir ../Studio-site/public/ascii-animals-app --emptyOutDir
cp LICENSE ../Studio-site/public/ascii-animals-app/
```

Then commit that in Studio-site and open a PR. Its Pocket Labs card (image, description, the
"Try it out" link) is the `ascii-animals` entry in `components/pocket-labs-data.ts`, with its
images in `public/labs/ascii-animals*`. If a squash merge's production build is blocked because
Vercel doesn't recognise the commit's email, push an empty "Trigger production deploy" commit
to `main` from an email on the Vercel team.

The app keeps its settings in localStorage under `ascii-animals:` keys, so it doesn't pick up
the butterflies app's on the same domain.

Built on the engine and renderer from [ascii-sharks](https://github.com/stackedlol/ascii-sharks). MIT
