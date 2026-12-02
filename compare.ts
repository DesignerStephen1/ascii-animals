// Candidate looks for picking one: all of them side by side ("All", the default), or one at a time
// full page. compare.html?animal=frogs picks the set (the sets live in src/animals/candidates.ts)
// and &idea=2 one option (&idea=all for the grid); the bars at the top switch between them, and so
// do the arrow and number keys.
import { AnimalEngine } from "./src";
import { CANDIDATES } from "./src/animals/candidates";
import { mountChoices } from "./ui";

const sets = Object.keys(CANDIDATES);
const params = new URLSearchParams(location.search);
let set = params.get("animal") ?? "";
if (!(set in CANDIDATES)) set = sets[0];
/** Which option is showing full page, or ALL for every option side by side. */
const ALL = -1;
const asked = params.get("idea");
let idea = asked === null || asked === "all" ? ALL : Number(asked) || 0;

const canvas = document.querySelector("canvas")!;
const note = document.querySelector<HTMLElement>(".note")!;
const ideasBar = document.querySelector<HTMLElement>(".ideas")!;
const gallery = document.querySelector<HTMLElement>(".gallery")!;
const letter = (i: number) => String.fromCharCode(65 + i);
const swatchOf = (rgb: [number, number, number]) => `rgb(${rgb.join(" ")})`;

if (!set) {
  note.textContent = "Nothing to compare right now: add a set in src/animals/candidates.ts.";
} else {
  const engine = new AnimalEngine(canvas, { animal: CANDIDATES[set][0].animal, theme: "dark" });

  const remember = () => {
    const url = new URL(location.href);
    url.searchParams.set("animal", set);
    url.searchParams.set("idea", idea === ALL ? "all" : String(idea));
    history.replaceState(null, "", url);
  };

  // The grid: a tile per option, each its own engine, sized as if the tile were the window.
  let tiles: AnimalEngine[] = [];
  const clearTiles = () => {
    for (const t of tiles) t.destroy();
    tiles = [];
    gallery.replaceChildren();
  };
  const showAll = () => {
    clearTiles();
    const list = CANDIDATES[set];
    gallery.style.setProperty("--cols", String(list.length <= 4 ? 2 : 3));
    // Lay out every tile first, then size each engine to its tile: measured one by one while the
    // grid is still filling, the first tiles come out taller than they end up.
    const cells = list.map(({ animal, note: text }, i) => {
      const cell = document.createElement("div");
      cell.className = "cell";
      const tile = document.createElement("canvas");
      const label = document.createElement("div");
      label.className = "label";
      label.innerHTML = `<b>${letter(i)}</b>${animal.label}<span>${text}</span>`;
      cell.append(tile, label);
      gallery.append(cell);
      return { cell, tile };
    });
    cells.forEach(({ cell, tile }, i) => {
      const { animal, count = 3 } = list[i];
      const { width, height } = cell.getBoundingClientRect();
      const detail = width / 124 / 9;
      // A touch smaller than the full page would draw them, so a few fit with room round them.
      const size = (0.72 * Math.min(innerWidth, innerHeight)) / Math.min(width, height);
      // Near ones only, drifting slowly, so each option's shape reads at tile size and stays in view.
      const speed = 0.3 * ((animal.defaults.speed as number) ?? 1);
      tiles.push(new AnimalEngine(tile, { animal, count, theme: "dark", tuning: { detail, size, speed, farthest: 0.75, farBias: 1 } }));
    });
  };

  const show = () => {
    const list = CANDIDATES[set];
    document.body.classList.toggle("all", idea === ALL);
    if (idea === ALL) {
      showAll();
      note.innerHTML = `All ${list.length} side by side. Pick one at the top to see it full screen. <kbd>← → to switch</kbd>`;
    } else {
      clearTiles();
      idea = Math.min(Math.max(0, idea), list.length - 1);
      const { animal, note: text } = list[idea];
      engine.setAnimal(animal);
      note.innerHTML = `<b>${letter(idea)} · ${animal.label}</b>: ${text} <kbd>← → to switch</kbd>`;
    }
    remember();
  };

  // The ideas bar is rebuilt for each set.
  let pickIdea: (i: number) => void = () => {};
  const mountIdeas = () => {
    ideasBar.replaceChildren();
    const list = CANDIDATES[set];
    mountChoices(
      ideasBar,
      [
        { value: String(ALL), label: "All" },
        ...list.map((c, i) => ({ value: String(i), label: `<b>${letter(i)}</b>${c.animal.label}`, swatch: swatchOf(c.animal.swatch) })),
      ],
      String(idea),
      (v) => {
        idea = Number(v);
        show();
      },
    );
    // Steps through All, A, B, …, wrapping round.
    pickIdea = (i) => {
      const n = list.length + 1;
      const next = ((((i + 1) % n) + n) % n) - 1;
      ideasBar.querySelector<HTMLButtonElement>(`button[data-value="${next}"]`)?.click();
    };
  };

  mountChoices(
    document.querySelector<HTMLElement>(".sets")!,
    sets.map((s) => ({ value: s, label: s[0].toUpperCase() + s.slice(1), swatch: swatchOf(CANDIDATES[s][0].animal.swatch) })),
    set,
    (v) => {
      set = v;
      idea = ALL;
      mountIdeas();
      show();
    },
  );
  mountIdeas();
  show();

  // Arrow keys and 1–9 switch ideas from anywhere (the bars handle arrows themselves when focused).
  window.addEventListener("keydown", (e) => {
    if ((e.target as HTMLElement).closest?.(".choices")) return;
    if (e.key === "ArrowRight") pickIdea(idea + 1);
    else if (e.key === "ArrowLeft") pickIdea(idea - 1);
    else if (/^[1-9]$/.test(e.key) && Number(e.key) <= CANDIDATES[set].length) pickIdea(Number(e.key) - 1);
  });
}
