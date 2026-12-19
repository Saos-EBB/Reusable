/*
Ladebildschirm: Flüssigkeit füllt die Buchstaben, danach zerspringt das Standbild in Scherben

Wozu:      Ein Ladebildschirm, der echten Fortschritt zeigt, aber nie hektisch springt und nie zu kurz
           aufblitzt: ein Wort füllt sich wie ein Glas, und wenn es voll ist, zerbricht der ganze
           Bildschirm in Scherben und gibt die Seite darunter frei.
Ablauf:    1. Eine Canvas malt jeden Frame: Hintergrund, blasses Wort, darüber die Flüssigkeit.
           2. Flüssigkeit: auf einer zweiten Canvas das Wort deckend malen, dann mit
              globalCompositeOperation "source-in" eine Fläche unter einer Wellenlinie darüber: übrig
              bleibt nur der Teil der Fläche, der im Wort liegt. Ein heller Meniskus per "source-atop".
           3. Füllstand = min(echter Fortschritt, vergangene Zeit / MIN_MS, 1), exponentiell geglättet.
              So wird die Mindestdauer nie unterschritten, und Sprünge im Fortschritt fließen ein.
              setProgress nimmt nur steigende Werte an.
           4. Voll: kurze Pause, dann Scherben. Jede Scherbe ist eine kleine Canvas mit ihrem Ausschnitt
              des Standbilds (drawImage aus der großen Canvas, kein toDataURL: das blockierte über 1 s),
              per clip-path auf ihr Polygon zugeschnitten.
           5. Die Scherben fallen per Web Animations API: Verzögerung nach Abstand zum Einschlagpunkt
              plus fester Pseudo-Zufall je Scherbe (gleiches Bild bei jedem Besuch), Drehung, Ausblenden.
           6. Escape oder Leertaste = Notausgang, falls das Laden hängt.
           7. Wort und Schrift sind nicht vom Laden der Webfont abhängig: erst mit dem, was da ist,
              nach document.fonts.ready neu vermessen.
Herkunft:  eigenes Projekt (privat): src/intro/saos-intro.ts (mountSaosLoader, SHARDS). Dort fallen die Scherben per GSAP;
           hier mit element.animate, damit das Beispiel ohne Bibliothek läuft.
Braucht:   nichts (Browser)
Starten:   npx tsc --target es2022 --module es2022 ladebildschirm-fluessigkeit-scherben.ts
           HTML daneben mit <script type="module" src="ladebildschirm-fluessigkeit-scherben.js"></script>, im Browser öffnen.
Geprüft:   ja, am 2026-12-02 mit tsc --strict und Playwright (Chromium headless): Füllstand steigt trotz sofort
           fertigem Laden gleichmäßig über die Mindestdauer (0,5 nach 1,2 s, voll nach 2,2 s), danach 21 Scherben
           mit Bruchlinien im Standbild, am Ende Overlay entfernt und onDone gerufen; keine Konsolenfehler
*/

// Radiales Bruchmuster um den Einschlag (7 Strahlen x 3 Ringe), in Prozent des Bildschirms.
// Einmal erzeugt und eingefroren: deckt die Fläche lückenlos ab, sieht bei jedem Besuch gleich aus.
const SHARDS: [number, number][][] = [
  [[50, 46], [61.7, 44.9], [53.2, 57.3]], [[61.7, 44.9], [76.4, 43.5], [58.2, 75.4], [53.2, 57.3]],
  [[76.4, 43.5], [100, 41.2], [100, 100], [65.1, 100], [58.2, 75.4]], [[50, 46], [53.2, 57.3], [47, 56.3]],
  [[53.2, 57.3], [58.2, 75.4], [41.4, 75.1], [47, 56.3]], [[58.2, 75.4], [65.1, 100], [34.2, 100], [41.4, 75.1]],
  [[50, 46], [47, 56.3], [39.6, 50.8]], [[47, 56.3], [41.4, 75.1], [29.4, 55.4], [39.6, 50.8]],
  [[41.4, 75.1], [34.2, 100], [0, 100], [0, 68.9], [29.4, 55.4]], [[50, 46], [39.6, 50.8], [41.8, 38.4]],
  [[39.6, 50.8], [29.4, 55.4], [27.8, 25.5], [41.8, 38.4]], [[29.4, 55.4], [0, 68.9], [0, 0], [0.3, 0], [27.8, 25.5]],
  [[50, 46], [41.8, 38.4], [49.6, 33.9]], [[41.8, 38.4], [27.8, 25.5], [49.1, 18.4], [49.6, 33.9]],
  [[27.8, 25.5], [0.3, 0], [48.5, 0], [49.1, 18.4]], [[50, 46], [49.6, 33.9], [56.3, 39.3]],
  [[49.6, 33.9], [49.1, 18.4], [72.7, 21.9], [56.3, 39.3]], [[49.1, 18.4], [48.5, 0], [93.4, 0], [72.7, 21.9]],
  [[50, 46], [56.3, 39.3], [61.7, 44.9]], [[56.3, 39.3], [72.7, 21.9], [76.4, 43.5], [61.7, 44.9]],
  [[72.7, 21.9], [93.4, 0], [100, 0], [100, 41.2], [76.4, 43.5]],
];
const IMPACT = { x: 50, y: 46 };
const MIN_MS = 2000; // so lange dauert das Füllen mindestens
const SETTLE_MS = 220; // kurz voll stehen lassen, dann brechen

// Fester Pseudo-Zufall je Scherbe (0..1), ohne Math.random.
const noise = (i: number, salt: number) => { const v = Math.sin((i + 1) * 12.9898 + salt * 78.233) * 43758.5453; return v - Math.floor(v); };

/** font: nur die Schriftfamilie (Gewicht 900 ist fest), Farben als CSS-Farben. */
export interface LoaderOptions { word: string; font: string; bg: string; empty: string; fill: string }

export function mountLoader(overlay: HTMLElement, o: LoaderOptions, onDone: () => void) {
  const w = innerWidth, h = innerHeight, dpr = Math.min(devicePixelRatio || 1, 2);
  overlay.style.cssText = "position:fixed;inset:0;z-index:100;overflow:hidden;pointer-events:none";
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%";
  overlay.append(canvas);
  const ctx = canvas.getContext("2d")!;
  const liquid = document.createElement("canvas");
  liquid.width = canvas.width;
  liquid.height = canvas.height;
  const lctx = liquid.getContext("2d")!;

  const size = Math.min((w * 1.3) / Math.max(4, o.word.length), h * 0.4); // breite Wörter kleiner
  const textY = (h * IMPACT.y) / 100;
  let top = 0, bottom = 0;
  const setFont = (g: CanvasRenderingContext2D) => { g.font = `900 ${size}px ${o.font}`; g.textAlign = "center"; g.textBaseline = "middle"; };
  function measure() {
    lctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    setFont(lctx);
    const m = lctx.measureText(o.word);
    top = textY - m.actualBoundingBoxAscent;
    bottom = textY + m.actualBoundingBoxDescent;
  }
  measure();
  document.fonts?.ready.then(() => { if (!fired) measure(); });

  // Oberfläche: Höhenlinie plus zwei wandernde Sinuswellen, je voller desto ruhiger.
  const wave = (2 * Math.PI) / (size * 1.4);
  const surface = (level: number, t: number) => {
    const amp = size * (0.03 * (1 - level ** 3) + 0.006);
    const y0 = bottom + 8 - (bottom - top + 28) * level;
    return (x: number) => y0 + Math.sin(x * wave + t * 3.1) * amp + Math.sin(x * wave * 2.3 - t * 4.7) * amp * 0.45;
  };
  function render(level: number, t: number) {
    lctx.globalCompositeOperation = "source-over";
    lctx.clearRect(0, 0, w, h);
    lctx.fillStyle = "#000";
    lctx.fillText(o.word, w / 2, textY); // Maske: das Wort, deckend
    const surf = surface(level, t);
    lctx.globalCompositeOperation = "source-in"; // nur wo schon Wort ist, bleibt Flüssigkeit
    lctx.fillStyle = o.fill;
    lctx.beginPath();
    lctx.moveTo(0, h);
    for (let x = 0; x <= w; x += 6) lctx.lineTo(x, surf(x));
    lctx.lineTo(w, h);
    lctx.fill();
    lctx.globalCompositeOperation = "source-atop"; // Meniskus nur im Wort, ohne die Flüssigkeit zu löschen
    lctx.strokeStyle = "rgba(255,255,255,.55)";
    lctx.lineWidth = 2;
    lctx.beginPath();
    for (let x = 0; x <= w; x += 6) lctx.lineTo(x, surf(x));
    lctx.stroke();

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = o.bg;
    ctx.fillRect(0, 0, w, h);
    setFont(ctx);
    ctx.fillStyle = o.empty;
    ctx.fillText(o.word, w / 2, textY);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(liquid, 0, 0);
  }

  let progress = 0, shown = 0, fired = false, raf = 0, settle: ReturnType<typeof setTimeout> | undefined;
  const start = performance.now();
  let last = start;
  function frame() {
    if (fired) return;
    const now = performance.now(); // nicht der rAF-Zeitstempel: der erste kann vor dem Start liegen
    const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
    last = now;
    const target = Math.min(progress, (now - start) / MIN_MS, 1);
    shown += (target - shown) * (1 - Math.exp(-dt * 8));
    if (target >= 1 && shown > 0.97) shown = 1;
    render(shown, (now - start) / 1000);
    if (shown >= 1) settle ??= setTimeout(shatter, SETTLE_MS);
    else raf = requestAnimationFrame(frame);
  }
  raf = requestAnimationFrame(frame);

  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" || e.key === " ") { e.preventDefault(); shatter(); } };
  document.addEventListener("keydown", onKey);

  function shatter() {
    if (fired) return;
    fired = true;
    cancelAnimationFrame(raf);
    document.removeEventListener("keydown", onKey);
    const anims = SHARDS.map((poly, i) => {
      const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
      const cx = xs.reduce((a, b) => a + b, 0) / poly.length, cy = ys.reduce((a, b) => a + b, 0) / poly.length;
      // Rechteck der Scherbe in Canvas-Pixeln, alles Weitere in % dieses Rechtecks
      const sx = Math.floor((Math.min(...xs) / 100) * canvas.width), sy = Math.floor((Math.min(...ys) / 100) * canvas.height);
      const sw = Math.max(1, Math.ceil((Math.max(...xs) / 100) * canvas.width) - sx);
      const sh = Math.max(1, Math.ceil((Math.max(...ys) / 100) * canvas.height) - sy);
      const left = (sx / canvas.width) * 100, topP = (sy / canvas.height) * 100;
      const bw = (sw / canvas.width) * 100, bh = (sh / canvas.height) * 100;
      const local = (x: number, y: number) => [((x - left) / bw) * 100, ((y - topP) / bh) * 100];
      const el = document.createElement("canvas");
      el.width = sw;
      el.height = sh;
      el.getContext("2d")!.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
      const [ox, oy] = local(cx, cy);
      el.style.cssText = `position:absolute;left:${left}%;top:${topP}%;width:${bw}%;height:${bh}%;transform-origin:${ox}% ${oy}%;`
        + `clip-path:polygon(${poly.map(([x, y]) => local(x, y).map((v) => `${v}%`).join(" ")).join(", ")})`;
      overlay.append(el);

      const dx = ((cx - IMPACT.x) / 100) * w, dy = ((cy - IMPACT.y) / 100) * h;
      const delay = (Math.hypot(cx - IMPACT.x, cy - IMPACT.y) * 0.006 + noise(i, 1) * 0.08) * 1000;
      const duration = (1.1 + noise(i, 2) * 0.5) * 1000;
      const spin = (noise(i, 3) - 0.5) * 2;
      const fall = h * (0.9 + noise(i, 4) * 0.5) + dy * 0.3;
      return el.animate([
        { transform: "none", opacity: 1 },
        { transform: `translate(${dx * 0.25 + spin * 30}px, ${fall * 0.25}px) rotate(${spin * 20}deg) scale(.96)`, opacity: 1, offset: 0.5 },
        { transform: `translate(${dx * 0.5 + spin * 60}px, ${fall}px) rotate(${spin * 70}deg) scale(.85)`, opacity: 0 },
      ], { delay, duration, easing: "cubic-bezier(.55,0,.9,.6)", fill: "both" }); // beschleunigt wie ein Fall
    });
    canvas.remove();
    Promise.all(anims.map((a) => a.finished)).then(() => { overlay.remove(); onDone(); });
  }

  return {
    /** 0..1, nur steigende Werte zählen. */
    setProgress(p: number) { if (!fired && p > progress) progress = p; },
    get level() { return shown; },
  };
}

// ---------------------------------------------------------------- Demo
if (typeof document !== "undefined") {
  document.body.style.cssText = "margin:0;font:20px system-ui;background:#5c0f1f;color:#fff";
  document.body.innerHTML = `<main style="padding:3rem"><h1>Die Seite darunter</h1><p>Sie wird sichtbar, sobald das Glas bricht.</p></main>`;
  const overlay = document.createElement("div");
  document.body.append(overlay);
  const loader = mountLoader(overlay, { word: "LADEN", font: "system-ui, sans-serif", bg: "#ffffff", empty: "#eedde1", fill: "#5c0f1f" },
    () => document.documentElement.classList.add("is-ready"));
  // Meilensteine: Schriften da = 35 %, Seite geladen = 100 %.
  document.fonts.ready.then(() => loader.setProgress(0.35));
  const loaded = document.readyState === "complete" ? Promise.resolve() : new Promise((r) => addEventListener("load", r, { once: true }));
  loaded.then(() => loader.setProgress(1));
  Object.assign(window, { loaderDemo: loader });
}
