/*
Bild in Punkte oder ASCII-Zeichen zerlegen, jedes Teilchen an einer Feder

Wozu:      Ein Bild mit transparentem Hintergrund (Logo, freigestelltes Porträt) wird zu einer Wolke aus
           Punkten oder Zeichen, die dem Zeiger ausweicht und zurückfedert. Kommt ohne Bibliothek aus und
           kostet keine Rechenzeit, solange sich nichts bewegt.
Ablauf:    1. Bild auf eine winzige Hilfs-Canvas zeichnen (eine Rasterzelle = ein Pixel) und auslesen.
           2. Jede nicht transparente Zelle wird ein Teilchen mit Heimatposition, Größe nach Helligkeit
              und einem von 16 Farbtöpfen.
           3. Pro Frame: Federkraft zur Heimat, Abstoßung vom Zeiger, Dämpfung, Position fortschreiben.
           4. Zeichnen pro Farbtopf: ein Pfad mit allen Kreisen dieses Topfs, ein `fill`.
           5. Bewegt sich nichts mehr und ist kein Zeiger da, wird kein weiterer Frame angefordert.
           6. `wake()` startet die Schleife wieder (Zeiger, neues Bild, Größenänderung).
Herkunft:  eigenes Projekt (privat): src/dots.ts (identisch in eigenes Projekt (privat): packages/face-dots/src/dots.ts)
Braucht:   nichts (Browser mit Canvas 2D, Pointer Events, ResizeObserver)
Starten:   npx tsc --target es2022 --module es2022 bild-zu-partikeln-federn.ts
           Dann eine HTML-Datei daneben mit: <script type="module" src="bild-zu-partikeln-federn.js"></script>
           und über einen lokalen Webserver öffnen (python3 -m http.server), Module laden nicht von file://.
           Die Demo am Dateiende baut sich Canvas und Testbild selbst.
Geprüft:   ja, am 2026-11-15 mit tsc --strict und Playwright (Chromium headless): Teilchen entstehen, Schleife
           kommt zur Ruhe, Zeiger verdrängt Teilchen und weckt die Schleife, danach wieder Ruhe; keine Konsolenfehler
*/

export type ParticleMode = "dots" | "ascii";

export interface ParticleOptions {
  mode?: ParticleMode;
  columns?: number; // Rasterspalten über die Bildbreite
  fit?: number; // Anteil der Canvas, den das Bild füllen darf (0..1)
  pushRadius?: number; // Reichweite des Zeigers in CSS-Pixeln
  ascii?: string; // Zeichen von dunkel nach hell
}

export interface ParticleField {
  setImage(image: CanvasImageSource & { width: number; height: number }): void;
  setMode(mode: ParticleMode): void;
  readonly count: number;
  readonly running: boolean; // false = es läuft kein requestAnimationFrame
  maxOffset(): number; // größter Abstand eines Teilchens von seiner Heimat (für Tests)
  destroy(): void;
}

const SPRING = 0.06; // Anteil des Abstands zur Heimat, der pro Frame als Beschleunigung wirkt
const DAMPING = 0.84; // < 1, sonst schwingt die Feder ewig
const PUSH_FORCE = 9;
// Jede Änderung von fillStyle und jedes fill() ist teuer. Mit 16 Farbtöpfen sind es pro Frame
// 16 Füllungen statt einer pro Teilchen; die Abstufung sieht man bei kleinen Punkten nicht.
const BUCKETS = 16;

export function createParticleField(canvas: HTMLCanvasElement, options: ParticleOptions = {}): ParticleField {
  const ctx = canvas.getContext("2d")!;
  const columns = options.columns ?? 80;
  const fit = options.fit ?? 0.9;
  const pushRadius = options.pushRadius ?? 80;
  const ascii = options.ascii ?? " .:-=+*#%@";
  let mode: ParticleMode = options.mode ?? "dots";
  let image: (CanvasImageSource & { width: number; height: number }) | null = null;

  // Ein Array pro Eigenschaft statt ein Objekt pro Teilchen: nichts für den Garbage Collector,
  // und die Schleife läuft über dicht gepackten Speicher.
  let count = 0;
  let homeX = new Float32Array(0), homeY = new Float32Array(0);
  let x = new Float32Array(0), y = new Float32Array(0);
  let vx = new Float32Array(0), vy = new Float32Array(0);
  let size = new Float32Array(0);
  let bucket = new Uint8Array(0);
  let palette: string[] = [];
  let step = 6;
  let width = 0, height = 0;
  let pointer: { x: number; y: number } | null = null;
  let running = false;
  let destroyed = false;

  function resize(): void {
    // Über 2 lohnt die Schärfe den Aufwand nicht (vierfache Pixelzahl bei dpr 3 gegenüber 1,5).
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    if (!width || !height) return; // versteckt (display:none): später kommt ein neues Resize
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); // ab hier in CSS-Pixeln rechnen
    build();
  }

  function build(): void {
    if (!image || !width || !height) return;
    const aspect = image.width / image.height;
    const boxW = Math.min(width * fit, height * fit * aspect);
    const boxH = boxW / aspect;
    const left = (width - boxW) / 2, top = (height - boxH) / 2;
    // Zeichen sind breiter als Punkte, darum weniger Spalten im ASCII-Modus.
    step = boxW / (mode === "ascii" ? Math.round(columns * 0.68) : columns);
    const cols = Math.max(1, Math.floor(boxW / step));
    const rows = Math.max(1, Math.floor(boxH / step));

    // Abtasten heißt hier: das Bild auf cols x rows Pixel verkleinern. Der Browser mittelt dabei.
    const sampler = document.createElement("canvas");
    sampler.width = cols;
    sampler.height = rows;
    const sctx = sampler.getContext("2d", { willReadFrequently: true })!;
    sctx.drawImage(image, 0, 0, cols, rows);
    const px = sctx.getImageData(0, 0, cols, rows).data;

    const keep: number[] = [];
    for (let i = 0; i < cols * rows; i++) if (px[i * 4 + 3] > 40) keep.push(i);

    const oldX = x, oldY = y;
    count = keep.length;
    homeX = new Float32Array(count); homeY = new Float32Array(count);
    x = new Float32Array(count); y = new Float32Array(count);
    vx = new Float32Array(count); vy = new Float32Array(count);
    size = new Float32Array(count);
    bucket = new Uint8Array(count);

    const sums = Array.from({ length: BUCKETS }, () => [0, 0, 0, 0]);
    keep.forEach((cell, k) => {
      homeX[k] = left + ((cell % cols) + 0.5) * step;
      homeY[k] = top + (Math.floor(cell / cols) + 0.5) * step;
      const r = px[cell * 4], g = px[cell * 4 + 1], b = px[cell * 4 + 2];
      const lum = ((0.299 * r + 0.587 * g + 0.114 * b) / 255) * (px[cell * 4 + 3] / 255);
      size[k] = lum;
      const bk = Math.min(BUCKETS - 1, Math.floor(lum * BUCKETS));
      bucket[k] = bk;
      sums[bk][0] += r; sums[bk][1] += g; sums[bk][2] += b; sums[bk][3]++;
      // Bild- oder Moduswechsel: von der alten Position losfliegen, das ergibt den Übergang gratis.
      if (k < oldX.length) { x[k] = oldX[k]; y[k] = oldY[k]; }
      else { x[k] = homeX[k]; y[k] = homeY[k]; }
    });
    // Farbe eines Topfs = Mittel aller Proben darin, so bleibt der Farbton des Bildes erhalten.
    palette = sums.map(([r, g, b, n]) => (n ? `rgb(${Math.round(r / n)}, ${Math.round(g / n)}, ${Math.round(b / n)})` : "#000"));
    wake();
  }

  function frame(): void {
    if (destroyed) return;
    let moving = false;
    const r2 = pushRadius * pushRadius;
    for (let i = 0; i < count; i++) {
      let ax = (homeX[i] - x[i]) * SPRING;
      let ay = (homeY[i] - y[i]) * SPRING;
      if (pointer) {
        const dx = x[i] - pointer.x, dy = y[i] - pointer.y;
        const d2 = dx * dx + dy * dy;
        // d2 > 0.01: liegt das Teilchen genau unter dem Zeiger, gäbe dx/d eine Division durch 0.
        if (d2 < r2 && d2 > 0.01) {
          const d = Math.sqrt(d2);
          const force = (1 - d / pushRadius) * PUSH_FORCE; // am Rand 0, in der Mitte am stärksten
          ax += (dx / d) * force;
          ay += (dy / d) * force;
        }
      }
      vx[i] = (vx[i] + ax) * DAMPING;
      vy[i] = (vy[i] + ay) * DAMPING;
      x[i] += vx[i];
      y[i] += vy[i];
      // Ruheschwelle: ohne sie nähert sich die Feder ewig an und die Schleife hört nie auf.
      if (!moving && (Math.abs(vx[i]) > 0.02 || Math.abs(vy[i]) > 0.02 || Math.abs(homeX[i] - x[i]) > 0.1)) moving = true;
    }

    ctx.clearRect(0, 0, width, height);
    if (mode === "dots") {
      for (let b = 0; b < BUCKETS; b++) {
        ctx.fillStyle = palette[b];
        ctx.beginPath();
        for (let i = 0; i < count; i++) {
          if (bucket[i] !== b) continue;
          const r = Math.max(0.45, size[i] * step * 0.6);
          ctx.moveTo(x[i] + r, y[i]); // ohne moveTo verbindet der Pfad die Kreise mit Linien
          ctx.arc(x[i], y[i], r, 0, Math.PI * 2);
        }
        ctx.fill();
      }
    } else {
      ctx.font = `${Math.round(step * 1.25)}px ui-monospace, monospace`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (let b = 0; b < BUCKETS; b++) {
        ctx.fillStyle = palette[b];
        for (let i = 0; i < count; i++) {
          if (bucket[i] !== b) continue;
          const ch = ascii[Math.min(ascii.length - 1, Math.round(size[i] * (ascii.length - 1)))];
          if (ch !== " ") ctx.fillText(ch, x[i], y[i]);
        }
      }
    }

    // Solange der Zeiger auf der Fläche ist, weiterlaufen: er kann stillstehen und trotzdem drücken.
    if (moving || pointer) requestAnimationFrame(frame);
    else running = false;
  }

  function wake(): void {
    if (running || destroyed) return; // nie zwei Schleifen gleichzeitig
    running = true;
    requestAnimationFrame(frame);
  }

  const local = (e: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };
  const onMove = (e: PointerEvent) => {
    // Maus: Schweben genügt. Finger/Stift: nur während der Berührung (buttons != 0).
    if (e.pointerType !== "mouse" && e.buttons === 0) return;
    pointer = local(e);
    wake();
  };
  const onDown = (e: PointerEvent) => { pointer = local(e); wake(); };
  // Ein Finger hinterlässt nach dem Loslassen keinen Zeiger, die Maus bleibt stehen.
  const onUp = (e: PointerEvent) => { if (e.pointerType !== "mouse") pointer = null; };
  const onLeave = () => { pointer = null; };
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointerup", onUp);
  canvas.addEventListener("pointercancel", onLeave);
  canvas.addEventListener("pointerleave", onLeave);

  // Beobachtet die Canvas selbst, nicht das Fenster: fängt auch Layoutwechsel ohne window-resize.
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();

  return {
    setImage(next) { image = next; build(); },
    setMode(next) { mode = next; build(); },
    get count() { return count; },
    get running() { return running; },
    maxOffset() {
      let max = 0;
      for (let i = 0; i < count; i++) max = Math.max(max, Math.hypot(x[i] - homeX[i], y[i] - homeY[i]));
      return max;
    },
    // Wichtig in Single-Page-Apps: ohne das Abräumen hält der Observer die Canvas am Leben.
    destroy() {
      destroyed = true;
      observer.disconnect();
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onLeave);
      canvas.removeEventListener("pointerleave", onLeave);
    },
  };
}

// ---------------------------------------------------------------- Demo
// Zeichnet ein Testbild (Ring mit Verlauf auf transparentem Grund) und macht Teilchen daraus.
// Taste "a" wechselt zwischen Punkten und ASCII.
if (typeof document !== "undefined") {
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "display:block;width:100vw;height:100vh;background:#0e0b16;touch-action:none";
  document.body.append(canvas);

  const source = document.createElement("canvas");
  source.width = source.height = 300;
  const sctx = source.getContext("2d")!;
  const gradient = sctx.createLinearGradient(0, 0, 300, 300);
  gradient.addColorStop(0, "#6a2a8a");
  gradient.addColorStop(1, "#9fd8ff");
  sctx.strokeStyle = gradient;
  sctx.lineWidth = 60;
  sctx.beginPath();
  sctx.arc(150, 150, 105, 0, Math.PI * 2);
  sctx.stroke();

  const field = createParticleField(canvas, { columns: 60 });
  field.setImage(source);
  let mode: ParticleMode = "dots";
  addEventListener("keydown", (e) => {
    if (e.key === "a") field.setMode((mode = mode === "dots" ? "ascii" : "dots"));
  });
  console.assert(field.count > 500, "Ring sollte einige hundert Teilchen ergeben");
  // Für die Prüfung von außen (Playwright) erreichbar.
  (window as unknown as { particleField: ParticleField }).particleField = field;
}
