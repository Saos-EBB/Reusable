/*
Buchstaben als Physik-Körper fallen lassen (Schwerkraft, Abprallen, Stöße, Maus-Schub)

Wozu:      Ein Schriftzug zerbricht nach ein paar Klicks: jeder Buchstabe wird ein kleiner Körper mit
           Position, Geschwindigkeit und Drehung. Reicht für Effekte mit ein paar Dutzend Teilen, ohne
           eine Physik-Bibliothek zu laden.
Ablauf:    1. Zustandsautomat IDLE -> SHAKING -> BREAKING -> OPEN (Klicks zählen, beim dritten bricht es).
           2. Text in ein <span> pro Zeichen zerlegen; die Spans bleiben an ihrem Platz im DOM.
           3. Beim Bruch die Ruhelage jedes Spans messen und daraus Boden und Wände im
              "Abstand von der Ruhelage" ableiten.
           4. Pro Schritt: Luftreibung, Schwerkraft, Position fortschreiben, an Wänden und Boden abprallen.
           5. Kreis-gegen-Kreis für jedes Paar: Überlappung auflösen, Impuls nur bei Annäherung.
           6. Im Zustand OPEN schiebt die Mausgeschwindigkeit nahe Buchstaben an.
           7. Liegt alles ruhig, hält die Schleife an; Maus oder Reset wecken sie wieder.
Herkunft:  eigenes Projekt (privat): JavaScript/SaosAnimation.js (Original); eigenes Projekt (privat): src/contact/contact-physics.ts (Port in den
           Offset-Raum); YourBrand: frontend/lib/physics/letterPhysics.ts (laut Inventur, nicht gegengelesen)
Braucht:   nichts (Browser); buchstaben-physik.html und buchstaben-physik.css im selben Ordner
Starten:   npx tsc --target es2022 --module es2022 buchstaben-physik.ts   (erzeugt buchstaben-physik.js)
           dann buchstaben-physik.html im Browser öffnen.
Geprüft:   ja, am 2026-11-15 mit tsc --strict und Playwright (Chromium headless) über buchstaben-physik.html

Gegenüber den Originalen geändert:
- Der Stoßimpuls hatte dort das falsche Vorzeichen (er wirkte nur, wenn sich zwei Teile schon
  voneinander entfernten). Hier wirkt er, wenn sie sich nähern.
- Fester Zeitschritt statt "ein Schritt pro Frame": sonst fällt alles auf einem 120-Hz-Bildschirm
  doppelt so schnell.
- Die Schleife hält an, wenn alles liegt, statt für immer weiterzulaufen.
*/

// Kein import/export in dieser Datei: tsc erzeugt dann ein klassisches Skript, das auch von
// file:// lädt. Die Funktion drumherum hält die Namen aus dem globalen Raum heraus.
(() => {
  const GRAVITY = 0.4; // Pixel pro Schritt²
  const RESTITUTION = 0.22; // Anteil der Geschwindigkeit, der einen Aufprall übersteht
  const FRICTION_AIR = 0.018;
  const FRICTION_FLOOR = 0.9; // seitliches Ausrollen am Boden
  const MOUSE_RADIUS = 60;
  const SHAKES_UNTIL_BREAK = 3;
  const FLOOR_PAD = 20;
  const STEP_MS = 1000 / 60;
  // Kollision prüft jedes Paar: n² / 2 Vergleiche. Bei 60 Teilen sind das 1770 pro Schritt, bei
  // 500 schon 125 000. Für längere Texte bräuchte es ein Raster; hier genügt eine Obergrenze.
  const MAX_LETTERS = 60;

  type State = "IDLE" | "SHAKING" | "BREAKING" | "OPEN";

  interface Body {
    el: HTMLElement;
    restX: number; // Mittelpunkt in der Ruhelage (Viewport-Koordinaten)
    restY: number;
    radius: number;
    minOx: number; // linke Wand, als Abstand von der Ruhelage
    maxOx: number; // rechte Wand
    maxOy: number; // Boden
    ox: number; // aktueller Abstand von der Ruhelage
    oy: number;
    rotation: number;
    vx: number;
    vy: number;
    spin: number;
    grounded: boolean; // liegt still und wird nicht mehr fortgeschrieben
  }

  const logo = document.getElementById("logo")!;
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let state: State = "IDLE";
  let shakes = 0;
  let bodies: Body[] = [];
  let rafId = 0; // 0 = Schleife steht
  let lastTime = 0;
  let backlog = 0;
  const mouse = { x: 0, y: 0, dx: 0, dy: 0 };

  function setState(next: State): void {
    state = next;
    document.documentElement.dataset.state = next; // für CSS und Tests sichtbar
  }

  // ------------------------------------------------------------ Text zerlegen
  // Die Spans bleiben Kinder des Schriftzugs und werden nur per transform versetzt. Die Alternative
  // (jeden Buchstaben mit position:fixed an den body hängen) hat zwei Haken: Buchstaben in einem
  // Link wären nicht mehr Teil des Links, und unter einem Vorfahren mit transform bezieht sich
  // position:fixed auf diesen Vorfahren statt auf das Fenster.
  function splitLetters(): HTMLElement[] {
    const text = (logo.textContent ?? "").slice(0, MAX_LETTERS);
    logo.textContent = "";
    return [...text].map((char) => {
      const span = document.createElement("span");
      span.className = "letter";
      span.textContent = char;
      span.setAttribute("aria-hidden", "true"); // vorgelesen wird das aria-label des Schriftzugs
      logo.append(span);
      return span;
    });
  }
  const letters = splitLetters();

  // ------------------------------------------------------------ Körper anlegen
  // Erst beim Bruch messen, nicht beim Laden: bis dahin können Schrift und Fenstergröße wechseln.
  function makeBody(el: HTMLElement): Body {
    const r = el.getBoundingClientRect();
    return {
      el,
      restX: r.left + r.width / 2,
      restY: r.top + r.height / 2,
      radius: (r.width + r.height) / 4, // Kreis mit dem Mittel aus halber Breite und halber Höhe
      minOx: -r.left,
      maxOx: innerWidth - r.right,
      maxOy: innerHeight - FLOOR_PAD - r.bottom,
      ox: 0, oy: 0, rotation: 0,
      // Kleiner Zufallsstoß, sonst fallen alle Buchstaben genau senkrecht und stapeln sich nicht.
      vx: (Math.random() - 0.5) * 6,
      vy: -Math.random() * 5,
      spin: (Math.random() - 0.5) * 8,
      grounded: false,
    };
  }

  // ------------------------------------------------------------ ein Physikschritt
  function step(): void {
    for (const b of bodies) {
      if (b.grounded) continue;
      b.vx *= 1 - FRICTION_AIR;
      b.vy *= 1 - FRICTION_AIR;
      b.spin *= 1 - FRICTION_AIR;
      b.vy += GRAVITY;
      b.ox += b.vx;
      b.oy += b.vy;
      b.rotation += b.spin;

      if (b.ox < b.minOx) { b.ox = b.minOx; b.vx = Math.abs(b.vx) * RESTITUTION; b.spin *= -0.7; }
      if (b.ox > b.maxOx) { b.ox = b.maxOx; b.vx = -Math.abs(b.vx) * RESTITUTION; b.spin *= -0.7; }
      if (b.oy > b.maxOy) {
        b.oy = b.maxOy;
        b.vy = -Math.abs(b.vy) * RESTITUTION;
        b.vx *= FRICTION_FLOOR;
        b.spin *= FRICTION_FLOOR;
        // Ruheschwelle: ohne sie hüpft der Körper mit immer kleineren Sprüngen ewig weiter,
        // weil die Schwerkraft ihn in jedem Schritt wieder in den Boden drückt.
        if (Math.abs(b.vy) < 1.2 && Math.abs(b.vx) < 0.5) {
          b.vx = b.vy = b.spin = 0;
          b.grounded = true;
        }
      }
    }
    resolveCollisions();
  }

  function resolveCollisions(): void {
    for (let i = 0; i < bodies.length; i++) {
      for (let j = i + 1; j < bodies.length; j++) {
        const a = bodies[i], b = bodies[j];
        if (a.grounded && b.grounded) continue; // zwei liegende Teile ändern nichts mehr
        const dx = b.restX + b.ox - (a.restX + a.ox);
        const dy = b.restY + b.oy - (a.restY + a.oy);
        const dist = Math.hypot(dx, dy) || 0.0001; // genau übereinander: Division durch 0 vermeiden
        const minDist = a.radius + b.radius;
        if (dist >= minDist) continue;

        // Normale von a nach b. Beide je um die halbe Überlappung auseinanderschieben.
        const nx = dx / dist, ny = dy / dist;
        const overlap = (minDist - dist) / 2;
        a.ox -= nx * overlap; a.oy -= ny * overlap;
        b.ox += nx * overlap; b.oy += ny * overlap;

        // Relativgeschwindigkeit entlang der Normalen: negativ = die beiden nähern sich.
        const approach = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
        if (approach >= 0) continue; // entfernen sich schon: kein Impuls, sonst kleben sie aneinander
        const impulse = (-(1 + RESTITUTION) * approach) / 2; // gleiche Masse: je die Hälfte
        a.vx -= impulse * nx; a.vy -= impulse * ny;
        b.vx += impulse * nx; b.vy += impulse * ny;
        // Nur ein spürbarer Stoß weckt ein liegendes Teil. Sonst hält ein Buchstabe, der auf
        // einem anderen ruht, beide für immer wach.
        if (impulse > 0.6) a.grounded = b.grounded = false;
      }
    }
  }

  // Schub aus der Mausgeschwindigkeit: eine ruhende Maus drückt nicht, eine schnelle wirft weit.
  function applyMouseForce(): void {
    const speed = Math.hypot(mouse.dx, mouse.dy);
    mouse.dx = mouse.dy = 0; // verbraucht, bis das nächste mousemove kommt
    if (speed < 0.5) return;
    for (const b of bodies) {
      const dx = b.restX + b.ox - mouse.x;
      const dy = b.restY + b.oy - mouse.y;
      const dist = Math.hypot(dx, dy) || 1;
      if (dist >= MOUSE_RADIUS) continue;
      const force = Math.min(speed, 40) * 0.3; // gedeckelt: ein Sprung der Maus soll nichts aus dem Fenster schießen
      b.vx += (dx / dist) * force;
      b.vy += (dy / dist) * force;
      b.spin += (Math.random() - 0.5) * force * 0.3;
      b.grounded = false;
    }
  }

  // ------------------------------------------------------------ Schleife
  function frame(now: number): void {
    // Fester Zeitschritt: die verstrichene Zeit wird in 60-Hz-Schritte zerlegt. Höchstens 5 pro
    // Frame, damit ein Tab-Wechsel nicht hunderte Schritte nachholt.
    backlog = Math.min(backlog + (now - lastTime), STEP_MS * 5);
    lastTime = now;
    while (backlog >= STEP_MS) {
      if (state === "OPEN") applyMouseForce();
      else mouse.dx = mouse.dy = 0; // vor dem Zustand OPEN zählt Mausbewegung nicht
      step();
      backlog -= STEP_MS;
    }
    // Schreiben nach dem Rechnen, einmal pro Frame. transform löst kein Layout aus (left/top täte es).
    for (const b of bodies) b.el.style.transform = `translate(${b.ox.toFixed(1)}px, ${b.oy.toFixed(1)}px) rotate(${b.rotation.toFixed(1)}deg)`;

    const allResting = bodies.every((b) => b.grounded);
    if (allResting && state === "BREAKING") setState("OPEN");
    // Liegt alles, keinen weiteren Frame anfordern. wake() startet wieder.
    // Fallstrick: der erste Frame nach wake() ist oft kürzer als ein Zeitschritt, dann lief noch
    // kein step() und der Mausschub ist noch nicht angewendet. Solange er aussteht, weiterlaufen.
    const pushPending = mouse.dx !== 0 || mouse.dy !== 0;
    rafId = allResting && !pushPending ? 0 : requestAnimationFrame(frame);
  }

  function wake(): void {
    if (rafId) return; // nie zwei Schleifen gleichzeitig, sonst läuft die Physik doppelt so schnell
    lastTime = performance.now();
    backlog = 0;
    rafId = requestAnimationFrame(frame);
  }

  // ------------------------------------------------------------ Bedienung
  function onActivate(): void {
    if (state === "BREAKING" || state === "OPEN" || reduceMotion) return;
    shakes++;
    if (shakes < SHAKES_UNTIL_BREAK) {
      setState("SHAKING");
      logo.classList.remove("shake");
      void logo.offsetWidth; // Reflow erzwingen, sonst startet dieselbe CSS-Animation nicht neu
      logo.classList.add("shake");
      return;
    }
    logo.classList.remove("shake"); // eine laufende Animation würde die Messung verschieben
    bodies = letters.map(makeBody);
    setState("BREAKING");
    wake();
  }

  function reset(): void {
    cancelAnimationFrame(rafId);
    rafId = 0;
    bodies = [];
    shakes = 0;
    for (const el of letters) {
      el.classList.add("returning"); // Transition nur für den Rückweg
      el.style.transform = "";
      el.addEventListener("transitionend", () => el.classList.remove("returning"), { once: true });
    }
    setState("IDLE");
  }

  logo.addEventListener("click", onActivate);
  logo.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onActivate(); }
  });
  document.getElementById("reset")?.addEventListener("click", reset);
  // Auf window, nicht auf dem Schriftzug: die Buchstaben liegen nach dem Fall weit außerhalb davon.
  addEventListener("mousemove", (e) => {
    mouse.dx += e.clientX - mouse.x; // aufsummieren, falls mehrere Events in einen Frame fallen
    mouse.dy += e.clientY - mouse.y;
    mouse.x = e.clientX;
    mouse.y = e.clientY;
    if (state === "OPEN") wake();
  });
  // Boden und Wände hängen an der Fenstergröße. Am einfachsten: zurück in die Ruhelage.
  addEventListener("resize", () => { if (state !== "IDLE") reset(); });
  setState("IDLE");
})();
