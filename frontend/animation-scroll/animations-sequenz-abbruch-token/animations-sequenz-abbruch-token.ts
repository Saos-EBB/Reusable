/*
 * Mehrstufige Animations-Sequenz mit Abbruch-Token (TypeScript, async/await)
 *
 * Wozu:      Ein Klick startet eine Sequenz aus Wartezeiten und rAF-Schleifen (aufladen, dann
 *            pro Icon: zielen, Strahl, Icon fliegt). Ein zweiter Klick mittendrin muss alles
 *            sofort stoppen. Statt Timer-IDs zu sammeln, vergleicht jeder Schritt ein Token.
 * Ablauf:    1. open() erzeugt ein frisches Objekt als Token und legt es in `current`.
 *            2. Die Sequenz ist eine async-Funktion. Nach JEDEM await prüft sie
 *               `current !== token` und kehrt zurück, wenn sie überholt wurde.
 *            3. close() ersetzt `current`; damit enden alle laufenden Sequenzen und
 *               rAF-Schleifen beim nächsten Vergleich von selbst.
 *            4. close() räumt den sichtbaren Zustand auf.
 *            5. Zielen mit außermittiger Mündung: sitzt die Spitze der Grafik nicht in ihrer Mitte,
 *               zeigt nach rotate(Winkel zum Ziel) die Mitte aufs Ziel, nicht die Mündung. Die Mündung
 *               als Abstand + Winkel zur Bildmitte messen (als Anteil der Bildgröße, skaliert mit), dann
 *               um (Winkel zum Ziel − Mündungswinkel) drehen; der Strahl startet an der Mündung, nicht
 *               in der Mitte des Knopfs (`rotationDeg`, `nozzlePoint`).
 * Herkunft:  eigenes Projekt (privat): src/raygun/raygun.ts (Port von eigenes Projekt (privat): JavaScript/SocialButton.js);
 *            Mündungs-Versatz: YourBrand concept-page: src/lib/raygunGeometry.ts, src/lib/RaygunButton.tsx
 * Braucht:   nichts (Browser). Geprüft mit tsc 6.0.2.
 * Starten:   npx tsc --target es2022 --module es2022 animations-sequenz-abbruch-token.ts
 *            dann die erzeugte .js in eine HTML-Seite einbinden, die ein
 *            <button id="shotButton"> und mehrere <a class="shot-icon"> enthält
 *            (Icons brauchen position:fixed). Hinweis: Im selben Ordner liegt eine
 *            handgeschriebene .js gleichen Namens; mit --outDir in einen anderen Ordner bauen.
 * Geprüft:   ja, am 2026-11-15 mit tsc --strict und Playwright (headless Chromium):
 *            Klick, Icons fliegen; Abbruch mitten in der Sequenz stoppt die restlichen Schüsse.
 *            Mündungs-Versatz am 2026-12-02 (tsc --strict, Playwright): mit data-nozzle="191.5 -58.5 512"
 *            dreht der Knopf für ein Ziel genau rechts um 16,99° (statt 0°), der Strahl beginnt 23 px
 *            rechts der Mitte an der Mündung; Abbruch funktioniert weiter.
 *
 * Token oder AbortController? Ein AbortSignal ist die bessere Wahl, sobald etwas
 * Abbrechbares dranhängt (fetch, addEventListener mit { signal }). Für reine
 * Timer- und rAF-Ketten reicht der Objektvergleich und braucht keine Fehlerbehandlung.
 */

interface Point { x: number; y: number }

interface SequenceOptions {
  chargeMs?: number;
  shotDelayMs?: number;
  radius?: number;
  /** Mündung relativ zur Bildmitte, in Pixeln der Vorlage (z. B. gemessen im 512er-PNG: x 191.5, y -58.5). */
  nozzle?: { x: number; y: number; artSize: number };
}

// ── Zielen mit außermittiger Mündung (reine Geometrie, ohne DOM) ──────────────
const DEG = 180 / Math.PI;

/** Drehung der Grafik, damit ihre Mündung (bei `nozzleAngleDeg` von der Mitte aus) aufs Ziel zeigt. */
export function rotationDeg(c: Point, to: Point, nozzleAngleDeg: number): number {
  // atan2 statt atan: richtiger Winkel in allen vier Quadranten, auch bei dx = 0.
  return Math.atan2(to.y - c.y, to.x - c.x) * DEG - nozzleAngleDeg;
}

/** Wo die Mündung nach dieser Drehung liegt: auf der Linie Mitte → Ziel, im Abstand `nozzleDist`. */
export function nozzlePoint(c: Point, to: Point, nozzleDist: number): Point {
  const a = Math.atan2(to.y - c.y, to.x - c.x);
  return { x: c.x + Math.cos(a) * nozzleDist, y: c.y + Math.sin(a) * nozzleDist };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function createShotSequence(
  button: HTMLElement,
  icons: HTMLElement[],
  { chargeMs = 600, shotDelayMs = 300, radius = 160, nozzle = { x: 0, y: 0, artSize: 1 } }: SequenceOptions = {},
) {
  // Als Anteil + Winkel gespeichert, damit es bei jeder Darstellungsgröße passt.
  const nozzleRatio = Math.hypot(nozzle.x, nozzle.y) / nozzle.artSize;
  const nozzleAngleDeg = Math.atan2(nozzle.y, nozzle.x) * DEG;
  const nozzleDist = () => nozzleRatio * button.offsetWidth;
  // Vollbild-Canvas für den Strahl. pointer-events:none, sonst fängt es alle Klicks ab.
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none";
  document.body.appendChild(canvas);
  const ctx = canvas.getContext("2d")!;
  const fit = () => { canvas.width = innerWidth; canvas.height = innerHeight; };
  fit();
  addEventListener("resize", fit);

  let isOpen = false;
  let current: object | null = null; // das gültige Token; verglichen wird die Identität

  const center = (el: HTMLElement): Point => {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };

  // Ziel-Mittelpunkte auf einem Viertelkreis rechts oberhalb des Knopfs.
  const targets = (): Point[] => {
    const c = center(button);
    return icons.map((_, i) => {
      const angle = (Math.PI / 2) * (i / Math.max(icons.length - 1, 1));
      return { x: c.x + Math.cos(angle) * radius, y: c.y - Math.sin(angle) * radius };
    });
  };

  const place = (icon: HTMLElement, p: Point) => {
    icon.style.left = `${p.x - icon.offsetWidth / 2}px`;
    icon.style.top = `${p.y - icon.offsetHeight / 2}px`;
  };

  function snapIconsToButton() {
    const c = center(button);
    for (const icon of icons) {
      icon.style.transition = "none"; // das Zurücksetzen selbst soll nicht animieren
      icon.style.opacity = "0";
      // Unsichtbar heißt nicht unklickbar: ein Icon mit opacity 0 liegt sonst über dem
      // Knopf und fängt dessen Klicks ab.
      icon.style.pointerEvents = "none";
      place(icon, c);
    }
  }

  // Strahl verblasst in einer eigenen rAF-Schleife, die sich am Token selbst beendet.
  function fireBeam(to: Point, token: object) {
    const from = nozzlePoint(center(button), to, nozzleDist()); // an der Mündung, nicht in der Mitte
    const startedAt = performance.now();
    const frame = (now: number) => {
      if (current !== token) return;
      const t = Math.min((now - startedAt) / 120, 1);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      ctx.strokeStyle = `rgba(190, 70, 255, ${1 - t})`;
      ctx.lineWidth = 6;
      ctx.stroke();
      if (t < 1) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  async function open() {
    isOpen = true;
    const token = {};
    current = token;
    // Kleine Hilfe, damit die Prüfung nach jedem await gleich aussieht und nicht vergessen wird.
    const cancelled = () => current !== token;

    snapIconsToButton();
    button.classList.add("charging");
    const points = targets();

    await sleep(chargeMs);
    if (cancelled()) return;
    button.classList.remove("charging");

    for (const [i, icon] of icons.entries()) {
      const to = points[i]!;
      const c = center(button);

      button.style.transform = `rotate(${rotationDeg(c, to, nozzleAngleDeg)}deg)`;
      fireBeam(to, token);

      // Start ohne Transition setzen, Layout erzwingen, dann erst Transition + Ziel.
      // Ohne den erzwungenen Reflow sieht der Browser nur den Endwert und animiert nicht.
      icon.style.transition = "none";
      icon.style.opacity = "1";
      icon.style.pointerEvents = "auto";
      place(icon, c);
      icon.getBoundingClientRect();
      icon.style.transition = "left 150ms ease-out, top 150ms ease-out";
      place(icon, to);

      await sleep(shotDelayMs);
      if (cancelled()) return; // nach jedem await neu prüfen, nicht nur am Schleifenanfang
    }
  }

  function close() {
    isOpen = false;
    current = {}; // alle wartenden awaits und rAF-Schleifen sind damit überholt
    button.classList.remove("charging");
    button.style.transform = "";
    snapIconsToButton();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  // open() liefert ein Promise; es wird hier bewusst nicht abgewartet, der Klick bleibt sofort frei.
  const toggle = () => (isOpen ? close() : void open());
  button.addEventListener("click", toggle);
  snapIconsToButton();

  return { open, close, isOpen: () => isOpen };
}

// Verdrahtung, falls die Seite die erwarteten Elemente enthält.
const shotButton = document.getElementById("shotButton");
if (shotButton) {
  // Optional: <button id="shotButton" data-nozzle="191.5 -58.5 512"> = Mündung x, y relativ zur Mitte, Vorlagengröße.
  const [x = 0, y = 0, artSize = 1] = (shotButton.dataset.nozzle ?? "").split(" ").filter(Boolean).map(Number);
  createShotSequence(shotButton, Array.from(document.querySelectorAll<HTMLElement>(".shot-icon")), { nozzle: { x, y, artSize } });
}
