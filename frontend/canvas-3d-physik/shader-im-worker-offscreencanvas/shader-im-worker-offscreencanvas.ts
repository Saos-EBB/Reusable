/*
Hintergrund-Shader im Worker (OffscreenCanvas), Rückfall auf die Seite, Bremse für Software-Renderer

Wozu:      Ein bildschirmfüllender Shader als Seitenhintergrund läuft jeden Frame. Im Worker stört er
           den Hauptthread nicht (Scrollen, Eingaben, Layout). Wo der Browser das nicht kann, läuft
           dieselbe Schleife auf der Seite. Auf Rechnern ohne GPU (SwiftShader, llvmpipe) frisst er
           sonst die ganze CPU; dort läuft er mit 2/3 Auflösung und 20 fps.
Ablauf:    1. `createLoop(canvas, raf)` ist DOM-frei: WebGL2, ein Dreieck über den ganzen Schirm,
              Uniforms für Zeit und Farbe. Sie nimmt HTMLCanvasElement oder OffscreenCanvas.
           2. Seite: `canvas.transferControlToOffscreen()` und per postMessage (Transfer-Liste) an den
              Worker. Alle späteren Befehle (Größe, Farbe, sichtbar) sind kleine Nachrichten.
           3. `send()` merkt sich die letzte Nachricht JE TYP. Meldet der Worker "no-webgl" (z. B.
              Safari 16.4 ohne WebGL2 auf OffscreenCanvas) oder bricht er ab, entsteht eine frische
              Canvas (die alte ist schon übergeben), die Schleife läuft auf der Seite und die
              gemerkten Nachrichten werden nachgespielt.
           4. Software-Renderer am UNMASKED_RENDERER_WEBGL erkennen: Puffer 2/3 so groß, Frames im
              Mindestabstand von 50 ms. Überall sonst unverändert.
           5. Verdeckter Tab (visibilitychange): die Schleife hält an und startet bei Rückkehr neu.
           6. Der Worker hat nicht überall requestAnimationFrame; Ersatz mit setTimeout(16).
Herkunft:  eigenes Projekt (privat): pages/me/smoke.ts, pages/me/smoke-worker.ts, pages/me/smoke-gl.ts (createSmoke)
Braucht:   nichts (Browser mit Modul-Workern und WebGL2). Im Original Vite, siehe Hinweis unten.
Starten:   npx tsc --target es2022 --module es2022 --lib es2022,dom shader-im-worker-offscreencanvas.ts
           HTML daneben mit <script type="module" src="shader-im-worker-offscreencanvas.js"></script>,
           über python3 -m http.server öffnen. Mit ?fallback tut der Worker so, als hätte er kein WebGL2.
Geprüft:   ja, am 2026-12-02 mit tsc --strict und Playwright (Chromium headless, SwiftShader): Schleife läuft im
           Worker; mit ?fallback auf dem Hauptthread mit nachgespielter Farbe und Größe; SwiftShader erkannt
           (Puffer 500 statt 750 px breit, ~20 fps); keine Konsolenfehler

Hinweis zum Aufbau: Im echten Projekt sind es drei Dateien (Schleife, Worker, Seite). Mit Vite:
    new Worker(new URL("./bg.worker.ts", import.meta.url), { type: "module" })
Hier lädt die Datei sich selbst als Worker, damit das Beispiel ohne Bundler läuft.
*/

export type Msg =
  | { type: "init"; canvas: OffscreenCanvas; pretendNoGl?: boolean }
  | { type: "size"; w: number; h: number }
  | { type: "color"; rgb: [number, number, number] }
  | { type: "visible"; on: boolean };
type Raf = (cb: (t: number) => void) => unknown;

// ---------------------------------------------------------------- 1. Schleife (ohne DOM)
const VERT = `#version 300 es
in vec2 position;
void main() { gl_Position = vec4(position, 0.0, 1.0); }`;
// Weiche, langsam ziehende Bänder; hier steht der eigentliche Hintergrund.
const FRAG = `#version 300 es
precision highp float;
uniform vec2 res; uniform float t; uniform vec3 col;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy / res.y;
  float v = sin(p.x * 3.0 + t * 0.3) + sin(p.y * 4.0 - t * 0.2) + sin((p.x + p.y) * 2.0 + t * 0.1);
  float band = floor((v + 3.0) * 1.5) / 9.0; // in harte Stufen schneiden
  o = vec4(mix(vec3(0.05), col, band), 1.0);
}`;

export function createLoop(canvas: HTMLCanvasElement | OffscreenCanvas, raf: Raf) {
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false }) as WebGL2RenderingContext | null;
  if (!gl) return null;
  const prog = gl.createProgram()!;
  for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const) {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    gl.attachShader(prog, s);
  }
  gl.bindAttribLocation(prog, 0, "position");
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  gl.useProgram(prog);
  // Ein Dreieck, das den ganzen Schirm abdeckt (billiger als zwei für ein Rechteck).
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const U = { res: gl.getUniformLocation(prog, "res"), t: gl.getUniformLocation(prog, "t"), col: gl.getUniformLocation(prog, "col") };
  gl.uniform3f(U.col, 0.3, 0.5, 0.8);

  // Software-Renderer: weniger Pixel, weniger Frames. Die Erweiterung fehlt manchmal, dann "unbekannt" = normal.
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const rendererName = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
  const software = /swiftshader|llvmpipe|softpipe|software|basic render/i.test(rendererName);
  const scale = software ? 2 / 3 : 1;
  const minGap = software ? 1000 / 20 - 2 : 0; // -2 ms: sonst fällt jeder zweite 60-Hz-Frame knapp durch

  let w = 0, h = 0, visible = true, running = false, last = 0, frames = 0;
  const t0 = performance.now();
  const draw = (now: number) => {
    if (!w || !h) return;
    gl.uniform1f(U.t, (now - t0) / 1000);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    frames++;
  };
  const frame = (now: number) => {
    if (!visible) { running = false; return; }
    if (now - last >= minGap) { last = now; draw(now); }
    raf(frame);
  };
  const start = () => {
    if (running || !visible) return;
    running = true;
    raf(frame);
  };
  return {
    software,
    get frames() { return frames; },
    apply(m: Msg) {
      if (m.type === "size") {
        w = canvas.width = Math.max(1, Math.floor(m.w * scale));
        h = canvas.height = Math.max(1, Math.floor(m.h * scale));
        gl.viewport(0, 0, w, h);
        gl.uniform2f(U.res, w, h);
        start();
      } else if (m.type === "color") gl.uniform3f(U.col, ...m.rgb);
      else if (m.type === "visible") { visible = m.on; start(); }
    },
  };
}

// ---------------------------------------------------------------- 2. Worker-Seite
if (typeof document === "undefined") {
  const scope = self as unknown as { requestAnimationFrame?: (cb: (t: number) => void) => number; postMessage(m: unknown): void };
  const raf: Raf = scope.requestAnimationFrame
    ? (cb) => scope.requestAnimationFrame!(cb)
    : (cb) => setTimeout(() => cb(performance.now()), 16);
  let loop: ReturnType<typeof createLoop> = null;
  const queue: Msg[] = []; // Nachrichten, die vor "init" ankommen
  self.onmessage = (e: MessageEvent<Msg>) => {
    const m = e.data;
    if (m.type === "init") {
      loop = m.pretendNoGl ? null : createLoop(m.canvas, raf);
      if (!loop) { scope.postMessage("no-webgl"); return; }
      queue.splice(0).forEach((q) => loop!.apply(q));
      scope.postMessage({ software: loop.software });
    } else if (loop) loop.apply(m);
    else queue.push(m);
  };
}

// ---------------------------------------------------------------- 3. Seite
export function mountBackground(host: HTMLElement, opts: { pretendNoGl?: boolean } = {}) {
  let canvas = document.createElement("canvas");
  canvas.style.cssText = "position:fixed;inset:0;width:100%;height:100%;z-index:-1";
  const state = { where: "none" as "worker" | "page" | "none", loop: null as ReturnType<typeof createLoop> };

  const last = new Map<Msg["type"], Msg>(); // je Typ die neueste, für das Nachspielen
  let deliver: ((m: Msg) => void) | null = null;
  const send = (m: Msg) => { last.set(m.type, m); deliver?.(m); };

  const onPage = (c: HTMLCanvasElement) => {
    const loop = createLoop(c, requestAnimationFrame);
    if (!loop) return false;
    state.where = "page";
    state.loop = loop;
    deliver = (m) => loop.apply(m);
    return true;
  };

  if ("transferControlToOffscreen" in canvas && typeof Worker !== "undefined") {
    const off = canvas.transferControlToOffscreen(); // ab hier kann die Seite diese Canvas nicht mehr zeichnen
    const worker = new Worker(import.meta.url, { type: "module" });
    const fallback = () => {
      worker.terminate();
      deliver = null;
      const fresh = document.createElement("canvas");
      fresh.style.cssText = canvas.style.cssText;
      if (!onPage(fresh)) { canvas.remove(); state.where = "none"; return; } // kein WebGL: CSS-Hintergrund bleibt
      canvas.replaceWith(fresh);
      canvas = fresh;
      for (const type of ["color", "size", "visible"] as const) { const m = last.get(type); if (m) deliver!(m); }
    };
    worker.onmessage = (e) => {
      if (e.data === "no-webgl") fallback();
      else state.where = "worker";
    };
    worker.onerror = fallback; // Worker lädt nicht oder bricht ab
    worker.postMessage({ type: "init", canvas: off, pretendNoGl: opts.pretendNoGl } satisfies Msg, [off]);
    deliver = (m) => worker.postMessage(m);
  } else if (!onPage(canvas)) {
    return { state, send }; // kein WebGL: CSS-Hintergrund bleibt, send läuft ins Leere
  }
  host.prepend(canvas);

  // Halbe bis Dreiviertel-Auflösung reicht für weiche Flächen; CSS streckt die Canvas.
  const resize = () => {
    const pr = innerWidth < 700 ? 0.5 : 0.75;
    send({ type: "size", w: Math.floor(innerWidth * pr), h: Math.floor(innerHeight * pr) });
  };
  addEventListener("resize", resize);
  resize();
  document.addEventListener("visibilitychange", () => send({ type: "visible", on: !document.hidden }));
  return { state, send };
}

// ---------------------------------------------------------------- Demo
if (typeof document !== "undefined") {
  document.body.style.cssText = "margin:0;min-height:100vh;background:#123;color:#fff;font:16px system-ui";
  document.body.innerHTML = `<p style="padding:2rem">Hintergrund läuft im <b id="where">…</b>. <button id="c">Farbe</button></p>`;
  const bg = mountBackground(document.body, { pretendNoGl: location.search.includes("fallback") });
  bg.send({ type: "color", rgb: [0.9, 0.35, 0.1] }); // vor der Antwort des Workers: wird gepuffert bzw. nachgespielt
  document.getElementById("c")!.addEventListener("click", () => bg.send({ type: "color", rgb: [Math.random(), Math.random(), Math.random()] }));
  setInterval(() => { document.getElementById("where")!.textContent = bg.state.where === "page" ? "Hauptthread" : bg.state.where === "worker" ? "Worker" : "…"; }, 200);
  Object.assign(window, { bgDemo: bg });
}
