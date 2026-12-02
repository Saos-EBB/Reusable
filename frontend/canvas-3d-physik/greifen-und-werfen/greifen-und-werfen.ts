/*
Greifen und Werfen: Zeiger-Feder, Wurf oder Klick bei Links, Schlafzustand mit Aufwecken nur bei echtem Stoß

Wozu:      Dinge auf der Seite (hier echte Links) liegen auf einem Boden, man kann sie packen, schleudern
           und gegeneinander werfen. Ein Link soll trotzdem noch klickbar sein: kurzes Antippen öffnet
           ihn, Ziehen wirft ihn. Nach dem Werfen kommt alles bald zur Ruhe und kostet keine Rechenzeit.
Ablauf:    1. Gegriffen: das Ding folgt dem Zeiger als Feder (v = (Zeiger - Position) * GRAB). Seine
              Geschwindigkeit beim Loslassen IST der Wurf, gedeckelt auf THROW_MAX. Kein Mitschreiben
              von Zeigerpositionen nötig.
           2. Wurf oder Klick: pointerdown merkt die Startposition; mehr als MOVED px Weg = Wurf, dann
              verhindert der click-Handler die Navigation. draggable=false und dragstart abbrechen,
              sonst zieht der Browser den Link als URL heraus.
           3. Schwerkraft, Luftwiderstand (exp-Dämpfung je Sekunde), Boden mit Abprall und Haftung,
              Wände. Kreis-Kollision paarweise: Überlappung halbieren, Impuls entlang der Normalen.
           4. Schlaf: wer 0,5 s fast still ist, schläft (keine Integration mehr). Ein schlafendes Ding
              wacht nur bei einem echten Stoß auf (Relativgeschwindigkeit > KNOCK); etwas, das nur
              sanft darauf landet, wird von ihm getragen wie von einer Wand. 3,5 s nach dem letzten
              Wurf schläft alles, egal wie verkeilt.
           5. Greifen weckt alle: was auf dem gegriffenen Ding lag, fällt herunter.
           6. Steht alles still, hält auch die rAF-Schleife an; Greifen startet sie neu.
Herkunft:  kev-active: pages/adhdActivated/pinata-burst.ts (grab, onMove, onUp, step)
           Dort in three.js mit 3D-Objekten; hier dieselbe Logik in 2D mit DOM-Elementen, ohne Bibliothek.
Braucht:   nichts (Browser)
Starten:   npx tsc --target es2022 --module es2022 greifen-und-werfen.ts
           HTML daneben mit <script type="module" src="greifen-und-werfen.js"></script>, im Browser öffnen.
           Die Demo legt fünf Links auf einen Boden. Kurz klicken öffnet (hier: Hash), ziehen wirft.
Geprüft:   ja, am 2026-12-02 mit tsc --strict und Playwright (Chromium headless): nach dem Fallen schläft alles
           und die Schleife steht; kurzer Klick öffnet den Link (Hash), Ziehen wirft ohne Navigation, der Wurf
           stößt einen Liegenden an, nach gut 3,5 s steht die Schleife wieder; keine Konsolenfehler
*/

const GRAVITY = 1400; // px/s²
const BOUNCE = 0.22;
const AIR_DRAG = 0.5; // je Sekunde
const FLOOR_GRIP = 0.78; // Rest der Geschwindigkeit je Bodenkontakt
const THROW_MAX = 2200; // px/s
const GRAB = 22; // wie hart das Gehaltene dem Zeiger folgt (1/s)
const MOVED = 6; // px: mehr Weg als das, und ein Druck auf einen Link war ein Wurf
const KNOCK = 600; // px/s Relativgeschwindigkeit, ab der ein Schlafender aufwacht
const SLEEP_AFTER = 0.5, ALL_CALM_AFTER = 3.5; // s

interface Body { el: HTMLElement; x: number; y: number; vx: number; vy: number; r: number; quiet: number; asleep: boolean }

export function createThrowables(stage: HTMLElement, elements: HTMLElement[]) {
  const W = () => stage.clientWidth, H = () => stage.clientHeight;
  const bodies: Body[] = elements.map((el, i) => {
    el.style.position = "absolute";
    el.style.left = el.style.top = "0";
    el.style.touchAction = "none"; // sonst scrollt der Finger die Seite statt zu werfen
    const r = Math.max(el.offsetWidth, el.offsetHeight) / 2;
    return { el, x: 80 + i * 110, y: 60, vx: 0, vy: 0, r, quiet: 0, asleep: false };
  });

  let held: { b: Body; x: number; y: number; id: number; sx: number; sy: number } | null = null;
  let moved = false, calm = 0, raf = 0, last = 0;

  const local = (e: PointerEvent) => { const r = stage.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };

  bodies.forEach((b) => {
    if (b.el instanceof HTMLAnchorElement) b.el.draggable = false;
    b.el.addEventListener("dragstart", (e) => e.preventDefault());
    b.el.addEventListener("pointerdown", (e) => {
      const [x, y] = local(e);
      held = { b, x, y, id: e.pointerId, sx: e.clientX, sy: e.clientY };
      moved = false;
      for (const o of bodies) { o.asleep = false; o.quiet = 0; } // was darauf lag, fällt
      wake();
    });
    // Nach einem Wurf ist der folgende click keine Absicht.
    b.el.addEventListener("click", (e) => { if (moved) e.preventDefault(); });
  });
  addEventListener("pointermove", (e) => {
    if (!held || e.pointerId !== held.id) return;
    [held.x, held.y] = local(e);
    if (Math.hypot(e.clientX - held.sx, e.clientY - held.sy) > MOVED) moved = true;
  });
  const up = (e: PointerEvent) => {
    if (!held || e.pointerId !== held.id) return;
    const b = held.b;
    b.vx = Math.max(-THROW_MAX, Math.min(THROW_MAX, b.vx));
    b.vy = Math.max(-THROW_MAX, Math.min(THROW_MAX, b.vy));
    held = null;
    calm = 0;
  };
  addEventListener("pointerup", up);
  addEventListener("pointercancel", up);

  function step(dt: number) {
    calm += dt;
    if (calm > ALL_CALM_AFTER && !held) for (const b of bodies) { b.asleep = true; b.vx = b.vy = 0; }
    const floor = H(), width = W();
    for (const b of bodies) {
      if (b.asleep) continue;
      if (held?.b === b) {
        b.vx = (held.x - b.x) * GRAB;
        b.vy = (held.y - b.y) * GRAB;
      } else b.vy += GRAVITY * dt;
      b.vx *= Math.exp(-AIR_DRAG * dt);
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      if (b.y > floor - b.r) {
        b.y = floor - b.r;
        b.vy = Math.abs(b.vy) < 70 ? 0 : -b.vy * BOUNCE; // kleine Hüpfer gleich beenden
        b.vx *= FLOOR_GRIP;
      }
      if (b.x < b.r) { b.x = b.r; b.vx = Math.abs(b.vx) * BOUNCE; }
      if (b.x > width - b.r) { b.x = width - b.r; b.vx = -Math.abs(b.vx) * BOUNCE; }
      if (b.y < b.r) { b.y = b.r; b.vy = Math.abs(b.vy) * BOUNCE; }
      b.quiet = Math.abs(b.vx) + Math.abs(b.vy) < 75 && held?.b !== b ? b.quiet + dt : 0;
      if (b.quiet > SLEEP_AFTER) { b.asleep = true; b.vx = b.vy = 0; }
    }
    for (let i = 0; i < bodies.length; i++) {
      for (let j = i + 1; j < bodies.length; j++) {
        const a = bodies[i]!, b = bodies[j]!;
        const dx = b.x - a.x, dy = b.y - a.y, min = a.r + b.r, d = Math.hypot(dx, dy) || 0.001;
        if (d >= min || (a.asleep && b.asleep)) continue;
        if (Math.hypot(b.vx - a.vx, b.vy - a.vy) > KNOCK) { a.asleep = b.asleep = false; a.quiet = b.quiet = 0; }
        // Gehaltene und Schlafende sind wie Wände: sie geben nicht nach.
        const aFix = held?.b === a || a.asleep, bFix = held?.b === b || b.asleep;
        const nx = dx / d, ny = dy / d, push = (min - d) / (aFix || bFix ? 1 : 2);
        if (!aFix) { a.x -= nx * push; a.y -= ny * push; }
        if (!bFix) { b.x += nx * push; b.y += ny * push; }
        const rel = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
        if (rel > 0) continue; // laufen schon auseinander
        const imp = (-(1 + BOUNCE) * rel) / 2;
        if (!aFix) { a.vx -= imp * nx; a.vy -= imp * ny; }
        if (!bFix) { b.vx += imp * nx; b.vy += imp * ny; }
      }
    }
  }

  function render() {
    for (const b of bodies) b.el.style.transform = `translate(${(b.x - b.el.offsetWidth / 2).toFixed(1)}px, ${(b.y - b.el.offsetHeight / 2).toFixed(1)}px)`;
  }
  function frame(now: number) {
    const dt = Math.min((now - last) / 1000, 1 / 30);
    last = now;
    step(dt);
    render();
    raf = bodies.every((b) => b.asleep) && !held ? 0 : requestAnimationFrame(frame);
  }
  function wake() {
    calm = 0;
    if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); }
  }
  wake();
  return { bodies, get running() { return raf !== 0; } };
}

// ---------------------------------------------------------------- Demo
if (typeof document !== "undefined") {
  document.body.style.cssText = "margin:0;font:600 15px system-ui;background:#f3efe6";
  const stage = document.createElement("div");
  stage.style.cssText = "position:relative;height:100vh;overflow:hidden;user-select:none";
  document.body.append(stage);
  const links = ["Start", "Arbeiten", "Kontakt", "Notizen", "Impressum"].map((t, i) => {
    const a = document.createElement("a");
    a.href = `#${t.toLowerCase()}`;
    a.textContent = t;
    a.style.cssText = `display:grid;place-items:center;width:96px;height:96px;border-radius:50%;color:#fff;text-decoration:none;cursor:grab;background:hsl(${i * 60} 60% 45%)`;
    stage.append(a);
    return a;
  });
  Object.assign(window, { throwables: createThrowables(stage, links) });
}
