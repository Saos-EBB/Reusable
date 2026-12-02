/*
Teure 3D-Szene in Häppchen aufbauen (requestIdleCallback mit Timeout) und nur ein Teil im Voraus

Wozu:      Der Aufbau einer Szene (Geometrie, Splitter, Partikel) kostet in Summe einige hundert ms.
           Am Stück friert das die Seite ein: Scrollen ruckelt, Animationen stehen. In Häppchen mit
           einer Pause dazwischen bleibt jeder Block kurz, und der Browser zeichnet zwischendurch.
           Teile, die erst auf Klick gebraucht werden, entstehen vorab im Leerlauf, aber nur EINES
           im Voraus, damit nicht alles auf einmal Speicher und Zeit frisst.
Ablauf:    1. `breathe()`: wartet auf requestIdleCallback (mit timeout 200 ms, damit es auch auf einer
              dauerbeschäftigten Seite weitergeht). Ohne rIC (Safari) ein setTimeout(16).
           2. Der Aufbau ist async: zwischen den teuren Schritten steht `await breathe()`.
           3. `partAt(i)`: je Teil eine gemerkte Promise (??=). Ein Klick wartet nur, falls das Teil
              noch nicht fertig ist; doppelte Aufrufe bauen nicht doppelt.
           4. `buildAhead()`: eine Sekunde nach einem Klick (nicht währenddessen, da läuft die
              Animation des gerade gezeigten Teils) im Leerlauf genau das nächste Teil bauen.
Herkunft:  kev-active: src/contact/skull/skull-scene.ts (breathe, hitAt, buildAhead)
Braucht:   nichts (Browser); das Muster passt zu three.js, ist aber davon unabhängig
Starten:   npx tsc --target es2022 --module es2022 --lib es2022,dom szene-in-haeppchen-bauen.ts
           HTML daneben mit <script type="module" src="szene-in-haeppchen-bauen.js"></script>, im Browser öffnen.
           Die Demo misst die längste Lücke zwischen zwei Frames: einmal am Stück gebaut, einmal in Häppchen.
Geprüft:   ja, am 2026-12-02 mit tsc --strict und Playwright (Chromium headless): 8 Schritte à 40 ms am Stück
           ergeben 331 ms längste Frame-Lücke, in Häppchen 33 ms; das vorgebaute Teil kommt nach 0 ms, ein
           sofort folgender zweiter Klick wartet 46 ms auf seinen Bau; keine Konsolenfehler
*/

/** Eine Pause, in der der Browser zeichnen und auf Eingaben reagieren kann. */
export const breathe = () =>
  new Promise<void>((resolve) => {
    if ("requestIdleCallback" in window) requestIdleCallback(() => resolve(), { timeout: 200 });
    else setTimeout(resolve, 16);
  });

/** Steht für einen teuren Bauschritt (Geometrie erzeugen, Puffer füllen): blockiert `ms` lang. */
function expensive(ms: number): number {
  const end = performance.now() + ms;
  let x = 0;
  while (performance.now() < end) x += Math.random();
  return x;
}

export interface Part { id: number }

/** Baut die Grundszene in Häppchen; Teile auf Abruf, eines im Voraus. */
export async function buildScene(steps: number, stepMs: number, parts: number) {
  for (let s = 0; s < steps; s++) {
    await breathe();
    expensive(stepMs);
  }

  const built: Part[] = [];
  const pending: (Promise<Part> | undefined)[] = [];
  const makePart = async (i: number): Promise<Part> => {
    await breathe();
    expensive(stepMs);
    return (built[i] = { id: i });
  };
  // Gemerkte Promise je Teil: wer zuerst fragt, startet den Bau; alle anderen warten auf denselben.
  const partAt = (i: number) => (pending[i] ??= makePart(i));
  let shown = 0;
  const buildAhead = () => window.setTimeout(() => void breathe().then(() => {
    if (shown < parts && !pending[shown]) void partAt(shown);
  }), 1000);
  buildAhead();

  return {
    built,
    /** Nächstes Teil zeigen; wartet nur, wenn es noch nicht vorgebaut ist. */
    async next(): Promise<Part | null> {
      if (shown >= parts) return null;
      const part = await partAt(shown++);
      buildAhead();
      return part;
    },
  };
}

// ---------------------------------------------------------------- Demo
if (typeof document !== "undefined") {
  document.body.style.cssText = "margin:2rem;font:16px system-ui";
  document.body.innerHTML = `<div id="spin" style="width:40px;height:40px;background:#e8501c;animation:r 1s linear infinite"></div>
    <style>@keyframes r{to{transform:rotate(360deg)}}</style><pre id="out"></pre><button id="next">Nächstes Teil</button>`;
  const out = document.getElementById("out")!;

  // Längste Lücke zwischen zwei Frames während fn läuft.
  async function worstGap(fn: () => Promise<unknown> | unknown) {
    let worst = 0, last = performance.now(), on = true;
    const tick = (t: number) => { worst = Math.max(worst, t - last); last = t; if (on) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    await fn();
    await new Promise((r) => setTimeout(r, 50));
    on = false;
    return Math.round(worst);
  }

  (async () => {
    const atOnce = await worstGap(() => { for (let s = 0; s < 8; s++) expensive(40); });
    let scene!: Awaited<ReturnType<typeof buildScene>>;
    const chunked = await worstGap(async () => { scene = await buildScene(8, 40, 5); });
    out.textContent = `Am Stück: längste Frame-Lücke ${atOnce} ms\nIn Häppchen: ${chunked} ms`;
    document.getElementById("next")!.addEventListener("click", async () => {
      const t = performance.now();
      const p = await scene.next();
      out.textContent += `\nTeil ${p?.id ?? "-"} nach ${Math.round(performance.now() - t)} ms (vorgebaut: ${scene.built.length})`;
    });
    Object.assign(window, { chunkDemo: { atOnce, chunked, scene } });
  })();
}
