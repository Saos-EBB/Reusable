/*
Teile einer Punktwolke per Uniform-Arrays steuern (Farbe, Größe, Versatz, Ausblenden je Region)

Wozu:      Eine Punktwolke besteht aus benannten Teilen (Organe, Bauteile, Länder). Ein Teil soll
           aufleuchten, größer werden, herausfahren oder verschwinden, ohne dass Geometrie neu gebaut
           oder hochgeladen wird. Alles läuft über ein paar Uniforms: ein Highlight ist ein Array-Update.
Ablauf:    1. Jeder Punkt trägt seine Region als Vertex-Attribut (float, im Shader per int(r + 0.5)).
           2. Je Region ein Eintrag in `uniform vec4 uColor[N]` (rgb + Alpha), `uniform float uBig[N]`
              (Punktgröße) und `uniform vec3 uOff[N]` (Versatz beim Auseinanderziehen).
           3. Ausblenden: Alpha 0 schiebt den Punkt per gl_Position = vec4(2,2,2,1) aus dem Clip-Raum.
              Der Rasterizer verwirft ihn, es entsteht kein Fragment.
           4. `setHighlight`/`setExplode` setzen nur Zielwerte. `tick(dt)` gleitet die aktuellen Werte
              exponentiell hin und meldet, ob sich noch etwas bewegt (passt zu Render-auf-Anfrage).
           5. Die Uniform-Arrays sind dieselben Vector4/Vector3-Objekte, die tick() verändert: three lädt
              sie bei jedem Render neu hoch, ohne needsUpdate.
Herkunft:  eigenes Projekt (privat): src/ct/brain.ts (VERT, setHighlight, setExplode, tick)
Braucht:   three (geprüft mit 0.170.0); Bundler wie Vite oder eine Import-Map für "three"
Starten:   npx tsc --target es2022 --module es2022 --moduleResolution bundler --skipLibCheck punktwolke-regionen-per-uniform.ts
           HTML daneben mit <script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script>
           und <script type="module" src="punktwolke-regionen-per-uniform.js"></script>, über python3 -m http.server öffnen.
           Demo: vier Kugeln aus Punkten; Tasten 1-4 heben eine hervor, e zieht auseinander, h blendet Teil 4 aus.
Geprüft:   ja, am 2026-12-02 mit tsc --strict gegen three 0.170.0 und Playwright (Chromium headless, SwiftShader):
           nach 1, e, h ist Teil 1 gelb und größer, die Kugeln fahren auseinander, Teil 4 ist weg; weiterhin
           1 Geometrie und 1 Shader-Programm (renderer.info); keine Konsolenfehler
*/
import * as THREE from "three";

const VERT = (n: number) => /* glsl */ `
attribute float region;
uniform vec4 uColor[${n}];
uniform float uBig[${n}];
uniform vec3 uOff[${n}];
uniform float uSize;
varying vec4 vColor;
void main() {
  int r = int(region + 0.5);
  vec4 c = uColor[r];
  vec4 mv = modelViewMatrix * vec4(position + uOff[r], 1.0);
  vColor = c;
  gl_PointSize = uSize * uBig[r] / -mv.z; // perspektivisch kleiner werdend
  // Unsichtbare Region: außerhalb des Clip-Raums, wird vor dem Rasterisieren verworfen.
  gl_Position = c.a <= 0.0 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * mv;
}`;
const FRAG = /* glsl */ `
varying vec4 vColor;
void main() {
  if (length(gl_PointCoord - 0.5) > 0.5) discard; // runde Punkte
  gl_FragColor = vColor;
  #include <colorspace_fragment> // THREE.Color rechnet linear; hier zurück nach sRGB
}`;

export interface RegionCloud {
  points: THREE.Points;
  setHighlight(regions: number[], hot?: THREE.ColorRepresentation): void;
  setHidden(regions: number[]): void;
  setExplode(distance: number): void;
  /** true, solange noch etwas gleitet. */
  tick(dt: number): boolean;
}

/** `positions`: xyz je Punkt, `region`: Regionsnummer je Punkt, `base`: Grundfarbe je Region,
 *  `outward`: Richtung je Region beim Auseinanderziehen. */
export function createRegionCloud(positions: Float32Array, region: Float32Array, base: THREE.ColorRepresentation[], outward: THREE.Vector3[]): RegionCloud {
  const n = base.length;
  const baseCol = base.map((c) => new THREE.Color(c));
  const cur = baseCol.map((c) => new THREE.Vector4(c.r, c.g, c.b, 1));
  const target = cur.map((v) => v.clone());
  const big = new Float32Array(n).fill(1);
  const off = outward.map(() => new THREE.Vector3());
  const offTarget = outward.map(() => new THREE.Vector3());
  const hidden = new Set<number>();
  let lit: number[] = [];
  let hot = new THREE.Color("#ffe08a");

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setAttribute("region", new THREE.BufferAttribute(region, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uColor: { value: cur }, uBig: { value: big }, uOff: { value: off }, uSize: { value: 16 } },
    vertexShader: VERT(n), fragmentShader: FRAG, transparent: true, depthWrite: false,
  });

  const retarget = () => baseCol.forEach((c, i) => {
    const on = lit.includes(i);
    const col = on ? hot : c;
    target[i].set(col.r, col.g, col.b, hidden.has(i) ? 0 : 1);
    big[i] = on ? 1.5 : 1; // Größe springt; wer will, gleitet sie wie die Farbe
  });

  return {
    points: new THREE.Points(geo, mat),
    setHighlight(regions, color = "#ffe08a") { lit = regions; hot = new THREE.Color(color); retarget(); },
    setHidden(regions) { hidden.clear(); regions.forEach((r) => hidden.add(r)); retarget(); },
    setExplode(d) { offTarget.forEach((o, i) => o.copy(outward[i]).multiplyScalar(d)); },
    tick(dt) {
      let moving = false;
      const k = 1 - Math.exp(-dt / 0.1); // ~300 ms bis zum Ziel
      cur.forEach((c, i) => {
        const t = target[i];
        // Alpha springt beim Ausblenden nicht weich (der Shader kennt nur an/aus): Schwelle statt Glätten
        if (Math.abs(c.x - t.x) + Math.abs(c.y - t.y) + Math.abs(c.z - t.z) + Math.abs(c.w - t.w) < 1e-3) { c.copy(t); return; }
        c.lerp(t, k);
        if (t.w === 0) c.w = 0;
        moving = true;
      });
      const g = 1 - Math.exp(-dt / 0.18);
      off.forEach((o, i) => {
        if (o.distanceToSquared(offTarget[i]) < 1e-7) { o.copy(offTarget[i]); return; }
        o.lerp(offTarget[i], g);
        moving = true;
      });
      return moving;
    },
  };
}

// ---------------------------------------------------------------- Demo
if (typeof document !== "undefined") {
  document.body.style.cssText = "margin:0;background:#0b0d12";
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "display:block;width:100vw;height:100vh";
  document.body.append(canvas);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setSize(innerWidth, innerHeight, false);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, 0.1, 50);
  camera.position.set(0, 1.5, 7);
  camera.lookAt(0, 0, 0);

  // Vier Kugeln aus je 1500 Punkten (Fibonacci-Spirale), eng beieinander.
  const centers = [[-0.6, 0.4, 0], [0.6, 0.4, 0], [-0.6, -0.5, 0], [0.6, -0.5, 0]];
  const per = 1500, pos = new Float32Array(centers.length * per * 3), reg = new Float32Array(centers.length * per);
  centers.forEach(([cx, cy, cz], r) => {
    for (let i = 0; i < per; i++) {
      const y = 1 - (2 * (i + 0.5)) / per, q = Math.sqrt(1 - y * y), a = i * 2.39996, j = (r * per + i);
      pos.set([cx + Math.cos(a) * q * 0.5, cy + y * 0.5, cz + Math.sin(a) * q * 0.5], j * 3);
      reg[j] = r;
    }
  });
  const cloud = createRegionCloud(pos, reg, ["#ff3a44", "#b81a28", "#ff6a5a", "#a3142a"],
    centers.map(([x, y, z]) => new THREE.Vector3(x, y, z).normalize()));
  scene.add(cloud.points);

  let exploded = false, hide = false, last = performance.now();
  addEventListener("keydown", (e) => {
    if (e.key >= "1" && e.key <= "4") cloud.setHighlight([+e.key - 1]);
    if (e.key === "e") cloud.setExplode((exploded = !exploded) ? 0.8 : 0);
    if (e.key === "h") cloud.setHidden((hide = !hide) ? [3] : []);
  });
  function frame(now: number) {
    const dt = Math.min((now - last) / 1000, 0.05);
    last = now;
    cloud.tick(dt);
    cloud.points.rotation.y = now / 5000;
    renderer.render(scene, camera);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  Object.assign(window, { regionCloud: { cloud, renderer } });
}
