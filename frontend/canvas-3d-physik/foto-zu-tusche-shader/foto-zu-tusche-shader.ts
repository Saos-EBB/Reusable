/*
Foto live im Fragment-Shader zur Tusche-Zeichnung: Sobel-Linien, Schraffur, zerrissener Rand, Aufdecken in Flecken

Wozu:      Ein normales Foto (Porträt, Produkt) erscheint auf der Seite als Tuschezeichnung, die sich
           Fleck für Fleck selbst zeichnet. Kein vorbereitetes Bild: das Foto bleibt austauschbar, Linien-
           farbe, Papier und Strichabstand sind Uniforms und passen sich dem Theme an.
Ablauf:    1. Ein Vollbild-Quad, das Foto als Textur, `rect` sagt, wo es in Puffer-Pixeln liegt.
           2. `lum`: Helligkeit des Fotos (transparent = kein Strich). Auf dunklem Papier wird umgekehrt
              (helle Stellen bekommen Tusche, wie Schabkarton).
           3. Linien: Sobel-artiger Gradient (Differenz links/rechts, oben/unten), per smoothstep zu Strich.
           4. Schraffur: zwei diagonale Streifenmuster aus fract((x ± y) / hatch); das erste ab mittlerem
              Dunkel, das zweite (Kreuzschraffur) erst bei sehr dunklen Stellen, ganz dunkel = voll.
           5. Leicht zitternde UV (Rauschen) für die unruhige Hand, zerrissener Rand per fbm am Bildrand.
           6. `reveal` 0..1+: ein fbm-Feld entscheidet, welcher Fleck wann erscheint; ein schmaler Saum
              in der Akzentfarbe ist die noch nasse Tusche.
Herkunft:  eigenes Projekt (privat): pages/labs/tryout/stage.ts (Foto-Teil des Shaders, createStage)
           Weggelassen: der Rauch-Teil desselben Shaders, Looks, Szenenwechsel.
Braucht:   three (geprüft mit 0.170.0); Bundler wie Vite oder eine Import-Map für "three"
Starten:   npx tsc --target es2022 --module es2022 --moduleResolution bundler --skipLibCheck foto-zu-tusche-shader.ts
           HTML daneben mit <script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script>
           und <script type="module" src="foto-zu-tusche-shader.js"></script>, über python3 -m http.server öffnen.
           Mit ?img=foto.jpg (gleiche Herkunft) ein eigenes Foto; ohne malt die Demo ein Testbild.
           ?dark schaltet auf dunkles Papier. Klick zeichnet neu.
Geprüft:   ja, am 2026-12-02 mit tsc --strict gegen three 0.170.0 und Playwright (Chromium headless, SwiftShader):
           Testbild nach 1,5 s halb aufgedeckt mit nassem Saum, nach 4 s fertig mit Linien und Schraffur;
           mit ?dark umgekehrt mit zerrissenem Rand; keine Konsolenfehler
*/
import * as THREE from "three";

const FRAG = /* glsl */ `
precision highp float;
uniform float reveal, hatch, inverse;
uniform vec3 paper, ink, accent;
uniform sampler2D tex;
uniform vec4 rect; // Foto in Puffer-Pixeln: x, y (unten links), w, h
vec2 hash(vec2 p) { p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3))); return -1. + 2. * fract(sin(p) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3. - 2. * f);
  return mix(mix(dot(hash(i), f), dot(hash(i + vec2(1, 0)), f - vec2(1, 0)), u.x),
             mix(dot(hash(i + vec2(0, 1)), f - vec2(0, 1)), dot(hash(i + vec2(1, 1)), f - vec2(1, 1)), u.x), u.y) * .5 + .5;
}
float fbm(vec2 p) { float a = .5, s = 0.; for (int i = 0; i < 5; i++) { s += a * noise(p); p = p * 2.03 + 11.7; a *= .5; } return s; }
// Wie viel Tusche eine Stelle will: 1 = keine.
float lum(vec2 uv) {
  vec4 c = texture2D(tex, uv);
  float l = dot(c.rgb, vec3(.299, .587, .114));
  return mix(1., mix(l, 1. - l, inverse), c.a);
}
void main() {
  vec2 px = gl_FragCoord.xy;
  vec3 col = paper;
  vec2 local = (px - rect.xy) / rect.zw;
  if (local.x > 0. && local.x < 1. && local.y > 0. && local.y < 1.) {
    vec2 wob = vec2(noise(px * .015), noise(px * .015 + 7.)) - .5; // die Hand ist nicht ruhig
    vec2 uv = local + wob * .006;
    vec2 e = 1.3 / rect.zw;
    float L = lum(uv);
    float gx = lum(uv + vec2(e.x, 0.)) - lum(uv - vec2(e.x, 0.));
    float gy = lum(uv + vec2(0., e.y)) - lum(uv - vec2(0., e.y));
    float line = smoothstep(.07, .2, length(vec2(gx, gy)));
    float s1 = abs(fract((px.x + px.y) / hatch) - .5) * 2.;
    float s2 = abs(fract((px.x - px.y) / hatch) - .5) * 2.;
    float h1 = (1. - smoothstep(.55, .8, s1)) * (1. - smoothstep(.42, .58, L));
    float h2 = (1. - smoothstep(.55, .8, s2)) * (1. - smoothstep(.2, .32, L));
    float solid = 1. - smoothstep(.06, .12, L);
    float a = max(max(line, solid), max(h1, h2) * .85);
    float border = min(min(local.x, 1. - local.x), min(local.y, 1. - local.y));
    a *= smoothstep(0., .05, border + (fbm(px * .02) - .5) * .08); // zerrissener Rand
    float n = clamp((fbm(local * 3.5 + 3.) - .25) / .5, 0., 1.); // Reihenfolge der Flecken
    float shown = 1. - smoothstep(reveal - .05, reveal, n);
    float wet = shown * smoothstep(reveal - .12, reveal - .03, n);
    col = mix(col, ink, a * shown);
    col = mix(col, accent, a * wet);
  }
  gl_FragColor = vec4(col, 1.);
  #include <colorspace_fragment> // THREE.Color ist linear; ohne das wird das Papier zu dunkel
}`;

export type Placement = { x: number; y: number; w: number; h: number }; // CSS-Pixel, Ursprung oben links

export function createInkStage(host: HTMLElement, colors: { paper: string; ink: string; accent: string }) {
  const renderer = new THREE.WebGLRenderer({ antialias: false });
  host.append(renderer.domElement);
  const color = (hex: string) => ({ value: new THREE.Color(hex) });
  const uniforms = {
    reveal: { value: 0 }, hatch: { value: 6 },
    // Dunkles Papier: helle Bildteile bekommen die (helle) Tusche.
    inverse: { value: new THREE.Color(colors.paper).getHSL({ h: 0, s: 0, l: 0 }).l < 0.5 ? 1 : 0 },
    tex: { value: null as THREE.Texture | null },
    rect: { value: new THREE.Vector4() },
    paper: color(colors.paper), ink: color(colors.ink), accent: color(colors.accent),
  };
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    uniforms, fragmentShader: FRAG, vertexShader: "void main(){gl_Position=vec4(position,1.);}",
  })));
  const camera = new THREE.Camera();
  let ratio = 1;
  const resize = () => {
    ratio = Math.min(devicePixelRatio, 1.5); // scharf genug für die Striche, gedeckelt wegen des Rauschens
    renderer.setPixelRatio(ratio);
    renderer.setSize(host.clientWidth, host.clientHeight, false);
    uniforms.hatch.value = 5 * ratio; // Strichabstand in Bildschirm-, nicht Puffer-Pixeln konstant
  };
  addEventListener("resize", resize);
  resize();

  const prep = <T extends THREE.Texture>(tx: T) => { tx.generateMipmaps = false; tx.minFilter = THREE.LinearFilter; return tx; };
  return {
    /** Lädt ein Foto; null, wenn es fehlt. */
    load: (url: string) => new Promise<THREE.Texture | null>((ok) => new THREE.TextureLoader().load(url, (tx) => ok(prep(tx)), undefined, () => ok(null))),
    fromCanvas: (c: HTMLCanvasElement) => prep(new THREE.CanvasTexture(c)),
    draw(tex: THREE.Texture, at: Placement, reveal: number) {
      uniforms.tex.value = tex;
      uniforms.reveal.value = reveal;
      // CSS-Ursprung oben links -> gl_FragCoord unten links
      uniforms.rect.value.set(at.x * ratio, (host.clientHeight - at.y - at.h) * ratio, at.w * ratio, at.h * ratio);
      renderer.render(scene, camera);
    },
  };
}

// ---------------------------------------------------------------- Demo
if (typeof document !== "undefined") {
  const dark = location.search.includes("dark");
  const colors = dark ? { paper: "#14121a", ink: "#efe6d8", accent: "#ff4f6d" } : { paper: "#f2ecdf", ink: "#1b1a22", accent: "#d8452b" };
  document.body.style.cssText = `margin:0;background:${colors.paper}`;
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0";
  document.body.append(host);
  const stage = createInkStage(host, colors);

  // Testbild: Kugel mit Licht von links oben, Schatten, ein dunkler Balken
  const c = document.createElement("canvas");
  c.width = c.height = 400;
  const g = c.getContext("2d")!;
  const sphere = g.createRadialGradient(150, 140, 10, 200, 200, 170);
  sphere.addColorStop(0, "#fff"); sphere.addColorStop(0.6, "#777"); sphere.addColorStop(1, "#111");
  g.fillStyle = "#ddd"; g.fillRect(0, 0, 400, 400);
  g.fillStyle = "#555"; g.beginPath(); g.ellipse(220, 360, 150, 30, 0, 0, Math.PI * 2); g.fill();
  g.fillStyle = sphere; g.beginPath(); g.arc(200, 200, 150, 0, Math.PI * 2); g.fill();
  g.fillStyle = "#222"; g.fillRect(20, 20, 60, 300);

  const img = new URLSearchParams(location.search).get("img");
  const texPromise = img ? stage.load(img) : Promise.resolve(stage.fromCanvas(c));
  texPromise.then((tex) => {
    if (!tex) return;
    let start = performance.now();
    host.addEventListener("click", () => { start = performance.now(); });
    const frame = (now: number) => {
      const size = Math.min(innerWidth, innerHeight) * 0.8;
      const reveal = Math.min(1.15, (now - start) / 3000); // etwas über 1, damit auch der nasse Saum trocknet
      stage.draw(tex, { x: (innerWidth - size) / 2, y: (innerHeight - size) / 2, w: size, h: size }, reveal);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
}
