/*
 * Interaktives Stoffgitter mit Verlet-Integration und Distanz-Constraints
 *
 * Wozu:      Ein Gitter aus Knoten, das sich wie Stoff anfühlt: Man greift einen Knoten, zieht,
 *            und die Nachbarn folgen als Kegel. Ohne Physik-Bibliothek, stabil bei jedem Ziehen.
 *            Verfahren nach Thomas Jakobsen, "Advanced Character Physics" (2001).
 * Ablauf:    1. Verlet-Schritt: Es wird keine Geschwindigkeit gespeichert. Jeder Knoten merkt sich
 *               seine vorige Position; Geschwindigkeit = aktuelle minus vorige Position.
 *            2. Anker-Feder: jeder Knoten wird ein Stück zu seinem Ruhepunkt gezogen (der Ruhepunkt
 *               darf selbst wandern: "Drift").
 *            3. Genau EIN Knoten wird pro Schritt zum Zeiger (oder zu einem geskripteten Ziel) gezogen.
 *            4. Constraints: für jede Gitterkante den Abstand in Richtung Ruhelänge korrigieren,
 *               mehrmals pro Schritt. Erst dadurch folgen die Nachbarn.
 *            5. Zeichnen: Linien nach Dehnung in wenige Farbstufen sortieren, je Stufe ein Pfad.
 * Herkunft:  kev.dev: src/hero/cloth.ts, src/hero/cloth-drift.ts, src/hero/cloth-pulls.ts, src/colors.ts
 *            Weggelassen: verzerrter Text auf dem Gitter, Leuchtfleck, Sonderwerte für Handys.
 * Braucht:   Browser mit Canvas; zum Übersetzen tsc 6 (oder esbuild). Die Selbstprüfung läuft mit Node 22.
 * Starten:   Selbstprüfung der Physik:  node verlet-stoff.ts
 *            Im Browser:  tsc --target es2022 --module es2022 --skipLibCheck verlet-stoff.ts
 *                         (erzeugt verlet-stoff.js), dann verlet-stoff.html öffnen.
 * Geprüft:   ja, am 2026-11-15 mit tsc --noEmit --strict, node verlet-stoff.ts und im Chromium
 *            (Playwright: Seite geladen, Knoten gezogen, keine Konsolenfehler)
 */

// ---------------------------------------------------------------- Physik (ohne Browser nutzbar)

const SPACING = 23; // Ruheabstand zweier Nachbarknoten in px
const ITERATIONS = 4; // Constraint-Durchgänge pro Schritt: mehr = steiferer Stoff, mehr Rechenzeit
const DAMPING = 0.98; // Anteil der Geschwindigkeit, der pro Schritt erhalten bleibt
const ANCHOR_K = 0.02; // Stärke der Feder zum Ruhepunkt; 0 = Stoff bleibt liegen, wo man ihn loslässt

/** Der eine Knoten, der in diesem Schritt gezogen wird. strength 0..1 = Anteil des Wegs pro Schritt. */
interface Pin {
  index: number;
  x: number;
  y: number;
  strength: number;
}

/** Verschiebung des Ruhepunkts (x, y); schreibt in out, weil das pro Knoten und Schritt läuft. */
type RestOffset = (x: number, y: number, out: { x: number; y: number }) => void;

class ClothSim {
  readonly cols: number;
  readonly rows: number;
  readonly count: number;
  // Ein flaches Array je Feld statt eines Objekts je Knoten: die Schleifen laufen pro Schritt
  // mehrmals über alle Knoten und Kanten, und Objektzugriffe waren im Original der größte Posten.
  readonly x: Float64Array;
  readonly y: Float64Array;
  private readonly prevX: Float64Array;
  private readonly prevY: Float64Array;
  readonly restX: Float64Array;
  readonly restY: Float64Array;
  /** Jede Gitterkante als Paar von Knotenindizes; alle haben die Ruhelänge SPACING. */
  readonly edgeA: Int32Array;
  readonly edgeB: Int32Array;
  private readonly offset = { x: 0, y: 0 };

  constructor(cols: number, rows: number, originX: number, originY: number) {
    this.cols = cols;
    this.rows = rows;
    this.count = cols * rows;
    this.restX = new Float64Array(this.count);
    this.restY = new Float64Array(this.count);
    for (let i = 0; i < this.count; i++) {
      this.restX[i] = originX + (i % cols) * SPACING;
      this.restY[i] = originY + Math.floor(i / cols) * SPACING;
    }
    // Vorige = aktuelle Position heißt: Startgeschwindigkeit 0.
    this.x = this.restX.slice();
    this.y = this.restY.slice();
    this.prevX = this.restX.slice();
    this.prevY = this.restY.slice();

    const edges = (cols - 1) * rows + cols * (rows - 1);
    this.edgeA = new Int32Array(edges);
    this.edgeB = new Int32Array(edges);
    let edge = 0;
    for (let i = 0; i < this.count; i++) {
      if (i % cols < cols - 1) {
        this.edgeA[edge] = i;
        this.edgeB[edge++] = i + 1; // nach rechts
      }
      if (i + cols < this.count) {
        this.edgeA[edge] = i;
        this.edgeB[edge++] = i + cols; // nach unten
      }
    }
  }

  /** Nächster Knoten zu (px, py) innerhalb von maxDistance, sonst -1. */
  nearest(px: number, py: number, maxDistance: number): number {
    let best = -1;
    let bestSq = maxDistance * maxDistance; // Quadrate vergleichen spart die Wurzel
    for (let i = 0; i < this.count; i++) {
      const dx = this.x[i]! - px;
      const dy = this.y[i]! - py;
      const distSq = dx * dx + dy * dy;
      if (distSq < bestSq) {
        bestSq = distSq;
        best = i;
      }
    }
    return best;
  }

  step(pin: Pin | null = null, restOffset: RestOffset | null = null): void {
    const { x, y, prevX, prevY, restX, restY, offset } = this;
    for (let i = 0; i < this.count; i++) {
      const cx = x[i]!;
      const cy = y[i]!;
      // Verlet: die Geschwindigkeit steckt im Unterschied zur vorigen Position. Wird ein Knoten
      // später von einem Constraint verschoben, ändert sich seine Geschwindigkeit automatisch
      // mit. Deshalb bleibt das Verfahren stabil, wo "Position += Geschwindigkeit" explodiert.
      const vx = (cx - prevX[i]!) * DAMPING;
      const vy = (cy - prevY[i]!) * DAMPING;
      prevX[i] = cx;
      prevY[i] = cy;
      offset.x = offset.y = 0;
      restOffset?.(restX[i]!, restY[i]!, offset);
      const mx = cx + vx;
      const my = cy + vy; // hier käme Schwerkraft dazu (my += g); das Original lässt den Stoff schweben
      x[i] = mx + (restX[i]! + offset.x - mx) * ANCHOR_K;
      y[i] = my + (restY[i]! + offset.y - my) * ANCHOR_K;
    }

    if (pin) {
      x[pin.index]! += (pin.x - x[pin.index]!) * pin.strength;
      y[pin.index]! += (pin.y - y[pin.index]!) * pin.strength;
    }
    for (let pass = 0; pass < ITERATIONS; pass++) this.satisfyConstraints(pin ? pin.index : -1);
  }

  private satisfyConstraints(pinned: number): void {
    const { x, y, edgeA, edgeB } = this;
    for (let k = 0; k < edgeA.length; k++) {
      const a = edgeA[k]!;
      const b = edgeB[k]!;
      const dx = x[b]! - x[a]!;
      const dy = y[b]! - y[a]!;
      // Math.sqrt statt Math.hypot: hypot schützt vor Überläufen, die hier nicht vorkommen, und
      // ist mehrfach langsamer. Die Zeile läuft pro Kante, pro Durchgang, pro Schritt.
      // "|| 0.0001": liegen zwei Knoten exakt aufeinander, gäbe es sonst eine Division durch 0.
      const dist = Math.sqrt(dx * dx + dy * dy) || 0.0001;
      const diff = (dist - SPACING) / dist;
      const halfX = dx * 0.5 * diff;
      const halfY = dy * 0.5 * diff;
      // Normal teilen sich beide Enden die Korrektur. Der gezogene Knoten gilt als unbeweglich:
      // sein Nachbar übernimmt die ganze Korrektur. Sonst würden die Constraints den Knoten
      // vom Zeiger wegziehen und das Greifen fühlte sich schwammig an.
      if (a === pinned) {
        x[b]! -= halfX * 2;
        y[b]! -= halfY * 2;
      } else if (b === pinned) {
        x[a]! += halfX * 2;
        y[a]! += halfY * 2;
      } else {
        x[a]! += halfX;
        y[a]! += halfY;
        x[b]! -= halfX;
        y[b]! -= halfY;
      }
    }
  }
}

// ---- Drift (abschaltbares Extra): ein paar langsame Wellen verschieben die Ruhepunkte um wenige
// Pixel. Die Anker-Feder zieht die Knoten hinterher, die Constraints glätten das zu einem sanften
// Wogen. Richtung, Wellenlänge, Tempo und Phase werden einmal pro Seitenaufruf gewürfelt.
const DRIFT_ENABLED = true;
const DRIFT_AMPLITUDE = 5; // px je Welle und Achse

function makeDrift(random: () => number = Math.random): (seconds: number) => RestOffset {
  const between = (min: number, max: number) => min + random() * (max - min);
  const waves = Array.from({ length: 3 }, () => {
    const angle = between(0, Math.PI * 2);
    const k = (Math.PI * 2) / between(300, 900); // Wellenlänge 300..900 px
    return {
      kx: Math.cos(angle) * k,
      ky: Math.sin(angle) * k,
      speed: between(0.15, 0.45) * (random() < 0.5 ? -1 : 1), // rad/s
      phaseX: between(0, Math.PI * 2), // getrennte Phasen, damit x und y nicht im Gleichtakt laufen
      phaseY: between(0, Math.PI * 2),
    };
  });
  // Das Original rechnet die Sinuswerte je Spalte und Zeile vor (sin(a+b) = sin a cos b + cos a sin b)
  // und spart so etwa das Hundertfache an Sinus-Aufrufen. Lohnt sich ab einigen tausend Knoten.
  return (seconds) => (x, y, out) => {
    for (const w of waves) {
      const arg = w.kx * x + w.ky * y + w.speed * seconds;
      out.x += Math.sin(arg + w.phaseX) * DRIFT_AMPLITUDE;
      out.y += Math.sin(arg + w.phaseY) * DRIFT_AMPLITUDE;
    }
  };
}

// ---------------------------------------------------------------- Browser: Canvas und Zeiger

// Das Gitter ruht auf einer Fläche, die so viel größer ist als das sichtbare Canvas. Die Knoten
// außerhalb sieht man erst, wenn man am Rand zieht: der Stoff hört nicht an der Kante auf.
const REST_EXPANSE = 1.6;
// Die Simulation läuft fest mit 60 Schritten pro Sekunde, egal wie schnell der Bildschirm ist.
// Sonst liefe sie auf 120 Hz doppelt so schnell. Ein langsames Bild holt mit einem zweiten
// Schritt auf; ein längerer Hänger wird verworfen statt nachgeholt.
const STEP_MS = 1000 / 60;
const MAX_STEPS = 2;
// Hover und Klick benutzen dieselbe Mechanik (ein Knoten wird gezogen). Hover wählt den nächsten
// Knoten in jedem Schritt neu und zieht sanft; der Klick hält seinen Knoten fest und zieht hart.
const HOVER_RADIUS = 110;
const HOVER_PULL = 0.08;
const GRAB_RADIUS = 140;
const DRAG_PULL = 0.5;
// Touch: senkrechtes Wischen muss die Seite weiter scrollen. Ein Finger greift deshalb erst, wenn
// er sich seitwärts bewegt oder so lange ruht. (Dazu im CSS: touch-action: pan-y.)
const LONG_PRESS_MS = 350;
const TOUCH_SLOP = 8; // px, die ein Finger wackeln darf
// Geskripteter Zug: derselbe Mechanismus, nur von einer Uhr statt vom Zeiger gesteuert.
const PULLS_ENABLED = true;
const PULL_MS = 650;
const PULL_HOLD_MS = 150;
const PULL_STRENGTH = 0.4;
const LIGHT_STEPS = 5; // Farbstufen: stärker gedehnte Linien werden heller

/** "#rrggbb" oder "#rgb" -> [r, g, b]. Die Kurzform kommt wirklich vor: Minifier machen aus #ffffff ein #fff. */
function hexToRgb(hex: string): [number, number, number] {
  const h = hex.trim().slice(1);
  const n = parseInt(h.length === 3 ? h.replace(/./g, "$&$&") : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mountCloth(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D-Canvas nicht verfügbar");

  let sim: ClothSim;
  let width = 0;
  let height = 0;
  let stepColors: string[] = [];

  function resize(): void {
    // Gedeckelt: bei 3-facher Pixeldichte wären es 9-mal so viele Pixel für Haarlinien, die
    // bei 2-fach genauso aussehen.
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx!.setTransform(dpr, 0, 0, dpr, 0, 0); // ab jetzt in CSS-Pixeln zeichnen
    const cols = Math.max(2, Math.floor((width * REST_EXPANSE) / SPACING));
    const rows = Math.max(2, Math.floor((height * REST_EXPANSE) / SPACING));
    // Gitter mittig über das Canvas legen; der Überstand ragt auf allen Seiten gleich weit hinaus.
    sim = new ClothSim(cols, rows, (width - (cols - 1) * SPACING) / 2, (height - (rows - 1) * SPACING) / 2);
  }

  function readColor(): void {
    // Die Farbe bei jedem Aufruf frisch aus der CSS-Variable lesen, damit ein Theme-Wechsel wirkt.
    const token = getComputedStyle(document.documentElement).getPropertyValue("--grid-color").trim();
    const [r, g, b] = hexToRgb(token || "#c80032");
    // Je Stufe eine fertige Farbe vorab mischen (Richtung Weiß), nicht pro Linie pro Bild.
    stepColors = Array.from({ length: LIGHT_STEPS }, (_, i) => {
      const t = i / (LIGHT_STEPS - 1);
      const mix = (c: number) => Math.round(c + (255 - c) * t * 0.65);
      // Dunkle Linien auf hellem Grund brauchen mehr Deckkraft, sonst verschwinden sie.
      const light = document.documentElement.dataset.theme === "light";
      const alpha = light ? 0.6 + t * 0.4 : 0.12 + t * 0.68;
      return `rgba(${mix(r)}, ${mix(g)}, ${mix(b)}, ${alpha.toFixed(2)})`;
    });
  }

  const buckets: number[][] = Array.from({ length: LIGHT_STEPS }, () => []);
  function draw(): void {
    ctx!.clearRect(0, 0, width, height);
    ctx!.lineWidth = 1;
    for (const bucket of buckets) bucket.length = 0;
    const { x, y, edgeA, edgeB } = sim;
    for (let k = 0; k < edgeA.length; k++) {
      const ax = x[edgeA[k]!]!, ay = y[edgeA[k]!]!, bx = x[edgeB[k]!]!, by = y[edgeB[k]!]!;
      // Der Großteil des Gitters liegt außerhalb: Linien, die ganz jenseits einer Seite liegen, auslassen.
      if ((ax < 0 && bx < 0) || (ax > width && bx > width) || (ay < 0 && by < 0) || (ay > height && by > height)) continue;
      const stretch = Math.abs(Math.sqrt((bx - ax) ** 2 + (by - ay) ** 2) - SPACING) / SPACING;
      buckets[Math.min(Math.floor((stretch / 0.5) * LIGHT_STEPS), LIGHT_STEPS - 1)]!.push(k);
    }
    // strokeStyle nur LIGHT_STEPS-mal pro Bild wechseln und je Stufe EINEN Pfad zeichnen. Der
    // Wechsel der Farbe pro Linie war im Original der eigentliche Zeitfresser, nicht die Linienzahl.
    buckets.forEach((bucket, step) => {
      if (bucket.length === 0) return;
      ctx!.strokeStyle = stepColors[step]!;
      ctx!.beginPath();
      for (const k of bucket) {
        ctx!.moveTo(x[edgeA[k]!]!, y[edgeA[k]!]!);
        ctx!.lineTo(x[edgeB[k]!]!, y[edgeB[k]!]!);
      }
      ctx!.stroke();
    });
  }

  // ---- Zeiger
  const pointer = { x: 0, y: 0, active: false };
  let grabbed = -1;
  let touchPending: { id: number; x: number; y: number } | null = null;
  let longPressTimer: ReturnType<typeof setTimeout> | undefined;
  let autoPull: { index: number; fromX: number; fromY: number; toX: number; toY: number; start: number } | null = null;

  function setPointer(e: PointerEvent): void {
    const rect = canvas.getBoundingClientRect();
    // Auf das Canvas begrenzen: ein Knoten wird nie zu einem Punkt außerhalb gezogen.
    pointer.x = Math.min(Math.max(e.clientX - rect.left, 0), width);
    pointer.y = Math.min(Math.max(e.clientY - rect.top, 0), height);
    pointer.active = true;
  }
  function clearTouchPending(): void {
    touchPending = null;
    clearTimeout(longPressTimer);
  }
  function grabAt(e: { clientX: number; clientY: number }): boolean {
    clearTouchPending();
    const rect = canvas.getBoundingClientRect();
    grabbed = sim.nearest(e.clientX - rect.left, e.clientY - rect.top, GRAB_RADIUS);
    return grabbed !== -1;
  }

  // Die Listener hängen am window, nicht am Canvas: so kann das Canvas pointer-events: none
  // tragen und Links, die darüber liegen, bekommen ihre Klicks weiter.
  window.addEventListener("pointerdown", (e) => {
    if (e.target instanceof Element && e.target.closest("a, button")) return; // Klicks auf Bedienelemente nicht schlucken
    const rect = canvas.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) return;
    if (e.pointerType === "touch") {
      // Noch kein Griff: erst abwarten, ob der Finger scrollt, seitwärts zieht oder ruht.
      clearTouchPending();
      const pending = (touchPending = { id: e.pointerId, x: e.clientX, y: e.clientY });
      longPressTimer = setTimeout(() => {
        if (touchPending === pending && grabAt({ clientX: pending.x, clientY: pending.y })) setPointer(e);
      }, LONG_PRESS_MS);
      return;
    }
    if (grabAt(e)) {
      setPointer(e);
      e.preventDefault(); // kein Textmarkieren beim Ziehen
    }
  });
  window.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "touch" || grabbed !== -1) return setPointer(e);
    // Touch ohne Griff: kein "Hover" an der Stelle des letzten Wischens zurücklassen.
    if (!touchPending || touchPending.id !== e.pointerId) return;
    const dx = Math.abs(e.clientX - touchPending.x);
    const dy = Math.abs(e.clientY - touchPending.y);
    if (dy > TOUCH_SLOP) clearTouchPending(); // senkrecht: das ist Scrollen
    else if (dx > TOUCH_SLOP && dx > dy * 1.5 && grabAt({ clientX: touchPending.x, clientY: touchPending.y })) setPointer(e);
  }, { passive: true });
  const release = (e: PointerEvent) => {
    clearTouchPending();
    grabbed = -1;
    if (e.pointerType === "touch") pointer.active = false;
  };
  window.addEventListener("pointerup", release);
  window.addEventListener("pointercancel", release);
  document.addEventListener("pointerout", (e) => {
    if (!e.relatedTarget) pointer.active = false; // Maus hat das Fenster verlassen
  });
  // Nicht passiv: die einzige Stelle, an der ein Touch-Ziehen das Scrollen der Seite anhält.
  window.addEventListener("touchmove", (e) => {
    if (grabbed !== -1 && e.cancelable) e.preventDefault();
  }, { passive: false });

  /** Welcher Knoten wird in diesem Schritt wohin gezogen? Echter Griff vor Skript vor Hover. */
  function currentPin(now: number): Pin | null {
    if (grabbed !== -1) return { index: grabbed, x: pointer.x, y: pointer.y, strength: DRAG_PULL };
    if (autoPull) {
      const elapsed = now - autoPull.start;
      const t = 1 - Math.pow(1 - Math.min(elapsed / PULL_MS, 1), 3); // easeOutCubic: zügig hin, sanft ankommen
      const pin = {
        index: autoPull.index,
        x: autoPull.fromX + (autoPull.toX - autoPull.fromX) * t,
        y: autoPull.fromY + (autoPull.toY - autoPull.fromY) * t,
        strength: PULL_STRENGTH,
      };
      if (elapsed > PULL_MS + PULL_HOLD_MS) autoPull = null; // loslassen
      return pin;
    }
    if (pointer.active) {
      const index = sim.nearest(pointer.x, pointer.y, HOVER_RADIUS);
      if (index !== -1) return { index, x: pointer.x, y: pointer.y, strength: HOVER_PULL };
    }
    return null;
  }

  // ---- Schleife
  const drift = DRIFT_ENABLED ? makeDrift() : null;
  let lastFrame = 0;
  let backlog = 0;
  let raf = 0;
  function frame(now: number): void {
    if (lastFrame) backlog += now - lastFrame;
    lastFrame = now;
    let steps = 0;
    while (backlog >= STEP_MS && steps < MAX_STEPS) {
      sim.step(currentPin(now), drift ? drift(now / 1000) : null);
      backlog -= STEP_MS;
      steps++;
    }
    if (backlog >= STEP_MS) backlog = 0; // langer Hänger: Rückstand verwerfen statt hinterherzurennen
    draw();
    raf = requestAnimationFrame(frame);
  }
  function syncRunning(): void {
    cancelAnimationFrame(raf);
    lastFrame = 0; // sonst zählt die Pause als ein riesiger Zeitsprung
    if (!document.hidden) raf = requestAnimationFrame(frame);
  }

  resize();
  readColor();
  let lastWidth = window.innerWidth;
  window.addEventListener("resize", () => {
    // Ändert sich nur die Höhe, ist das auf Handys die ein- und ausfahrende Adressleiste.
    // Ein Neuaufbau würde den Stoff bei jedem Scrollen zurücksetzen.
    if (window.innerWidth === lastWidth) return;
    lastWidth = window.innerWidth;
    resize();
  }, { passive: true });
  new MutationObserver(readColor).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    draw(); // nur das ruhende Gitter zeigen, keine Schleife, keine Zeiger-Wirkung
    return;
  }
  document.addEventListener("visibilitychange", syncRunning); // im Hintergrund-Tab nicht rechnen
  syncRunning();

  if (PULLS_ENABLED) {
    setTimeout(() => {
      // Einmal kurz nach dem Laden an der Mitte ziehen: zeigt, dass man das Gitter anfassen kann.
      const index = sim.nearest(width / 2, height / 2, Infinity);
      autoPull = { index, fromX: sim.x[index]!, fromY: sim.y[index]!, toX: width * 0.8, toY: height * 0.2, start: performance.now() };
    }, 400);
  }
}

// ---------------------------------------------------------------- Selbstprüfung (Node)

function selfTest(): void {
  const check = (condition: boolean, message: string) => {
    if (!condition) throw new Error("Prüfung fehlgeschlagen: " + message);
  };
  const cols = 15;
  const sim = new ClothSim(cols, 11, 0, 0);
  const center = 5 * cols + 7;
  const moved = (i: number) => Math.hypot(sim.x[i]! - sim.restX[i]!, sim.y[i]! - sim.restY[i]!);
  const maxMoved = () => Math.max(...Array.from({ length: sim.count }, (_, i) => moved(i)));

  check(sim.edgeA.length === 14 * 11 + 15 * 10, "Kantenzahl");
  for (let i = 0; i < 10; i++) sim.step();
  check(maxMoved() < 1e-9, "in Ruhe bewegt sich nichts");

  // Mittleren Knoten 30 Schritte lang 100 px nach rechts ziehen.
  check(sim.nearest(sim.restX[center]! + 3, sim.restY[center]! - 2, 50) === center, "nächster Knoten");
  const target = { index: center, x: sim.restX[center]! + 100, y: sim.restY[center]!, strength: 0.5 };
  for (let i = 0; i < 30; i++) sim.step(target);
  check(Math.abs(sim.x[center]! - target.x) < 5, "gegriffener Knoten ist am Ziel");
  // Kegel: je weiter weg vom gegriffenen Knoten, desto weniger Auslenkung.
  check(moved(center) > moved(center + 1) && moved(center + 1) > moved(center + 4), "Nachbarn folgen abgestuft");
  check(moved(center + 1) > 20 && sim.x[center + 1]! > sim.restX[center + 1]!, "Nachbar wird mitgezogen");

  // Loslassen: Anker-Feder und Dämpfung bringen alles zurück in die Ruhelage.
  for (let i = 0; i < 1500; i++) sim.step();
  check(maxMoved() < 0.5, "kehrt in die Ruhelage zurück");

  // Drift verschiebt die Ruhepunkte nur wenig und bleibt stabil.
  let seed = 1;
  const drift = makeDrift(() => (seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 600; i++) sim.step(null, drift(i / 60));
  check(maxMoved() > 0.5 && maxMoved() < 3 * DRIFT_AMPLITUDE * Math.SQRT2 + 5, "Drift bewegt sanft");

  check(hexToRgb("#fff").join() === "255,255,255" && hexToRgb("#c80032").join() === "200,0,50", "Farbwerte");
  console.log("ok");
}

if (typeof document === "undefined") {
  selfTest();
} else {
  const canvas = document.querySelector<HTMLCanvasElement>("#cloth");
  if (canvas) mountCloth(canvas);
}
