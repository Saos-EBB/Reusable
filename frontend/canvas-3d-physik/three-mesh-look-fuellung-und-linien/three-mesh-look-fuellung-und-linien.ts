/*
Mesh-Look in three.js: Füllung plus Linien, schnelles Drahtgitter für indizierte Meshes, 16 Tiefenstufen

Wozu:      Ein Modell soll als leuchtendes Drahtgitter erscheinen ("Blaupause", Retro-Vektor-Look), aber
           ohne die Linien der Rückseite. Dazu kommen gestufte Helligkeit nach Tiefe (vorn hell, hinten
           blass) und ein Drahtgitter, das auch bei großen Meshes ohne Ruckler entsteht.
Ablauf:    1. Füllmesh in Hintergrundfarbe mit polygonOffset (schiebt die Füllung minimal nach hinten),
              darauf LineSegments. Die Füllung verdeckt die Linien der Rückseite, ohne die vorderen
              Linien per Z-Fighting anzuknabbern.
           2. `indexedWire`: Kanten aus dem Index sammeln, Schlüssel als Zahl (min * n + max) in einem
              Set<number>. WireframeGeometry baut String-Schlüssel und braucht bei großen Meshes
              hunderte Millisekunden. Die Positionen werden geteilt, nicht kopiert.
           3. `outline`: bei flachen Formen (Extrusionen) nur echte Kanten (EdgesGeometry, 30°),
              sonst laufen Triangulierungslinien quer über die Fläche.
           4. `depthSteps`: per onBeforeCompile wird im Linien-Shader die Sichttiefe relativ zum
              Modellmittelpunkt berechnet und in 16 Stufen auf die Deckkraft abgebildet. Läuft auf
              der GPU, bleibt beim Drehen richtig. Die Rückgabe ändert vorn/hinten später (Theme).
Herkunft:  kev-active: src/contact/skull/parts.ts (indexedWire, wireMesh, depthSteps)
Braucht:   three (geprüft mit 0.170.0); Bundler wie Vite oder eine Import-Map für "three"
Starten:   npx tsc --target es2022 --module es2022 --moduleResolution bundler --skipLibCheck three-mesh-look-fuellung-und-linien.ts
           HTML daneben mit <script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script>
           und <script type="module" src="three-mesh-look-fuellung-und-linien.js"></script>, über python3 -m http.server öffnen.
           Die Demo zeigt einen Torusknoten (alle Dreiecke) und eine Zahnscheibe (nur Umriss), beide drehen sich.
Geprüft:   ja, am 2026-12-02 mit tsc --strict gegen three 0.170.0 und Playwright (Chromium headless, SwiftShader):
           Bild geprüft (Rückseiten-Linien verdeckt, hinten blasser, Scheibe nur als Umriss); indexedWire 4,8 ms
           gegen WireframeGeometry 83 ms bei 58 000 Kanten; keine Konsolenfehler
*/
import * as THREE from "three";

// ---------------------------------------------------------------- 1. schnelles Drahtgitter
export function indexedWire(geo: THREE.BufferGeometry) {
  const index = geo.getIndex()!;
  const position = geo.getAttribute("position");
  const n = position.count;
  const seen = new Set<number>();
  const edges: number[] = [];
  const add = (a: number, b: number) => {
    const key = Math.min(a, b) * n + Math.max(a, b); // eindeutig, solange n² < 2^53
    if (seen.has(key)) return;
    seen.add(key);
    edges.push(a, b);
  };
  for (let t = 0; t < index.count; t += 3) {
    const a = index.getX(t), b = index.getX(t + 1), c = index.getX(t + 2);
    add(a, b); add(b, c); add(c, a);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", position); // geteilt
  g.setIndex(edges);
  return g;
}

// ---------------------------------------------------------------- 2. Füllung + Linien
export function wireMesh(geo: THREE.BufferGeometry, line: THREE.ColorRepresentation, fill: THREE.ColorRepresentation, opts: { outline?: boolean; opacity?: number } = {}) {
  const fillMat = new THREE.MeshBasicMaterial({ color: fill, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  const lineMat = new THREE.LineBasicMaterial({ color: line, transparent: true, opacity: opts.opacity ?? 0.85 });
  const lines = opts.outline ? new THREE.EdgesGeometry(geo, 30)
    : geo.getIndex() ? indexedWire(geo) : new THREE.WireframeGeometry(geo);
  const group = new THREE.Group();
  group.add(new THREE.Mesh(geo, fillMat), new THREE.LineSegments(lines, lineMat));
  return { group, fillMat, lineMat };
}

// ---------------------------------------------------------------- 3. Tiefenstufen im Linien-Shader
const DEPTH_STEPS = 16;
/** `radius`: Umkugel der Geometrie um ihren Ursprung. Gibt einen Setter für vorn/hinten zurück. */
export function depthSteps(lineMat: THREE.LineBasicMaterial, radius: number, front = 0.85, back = 0.08) {
  lineMat.opacity = 1; // die Deckkraft kommt jetzt aus dem Shader
  const ends = { uFront: { value: front }, uBack: { value: back } };
  lineMat.onBeforeCompile = (shader) => {
    shader.uniforms.uRadius = { value: radius };
    Object.assign(shader.uniforms, ends); // dieselben Objekte: spätere Änderungen wirken ohne Neukompilieren
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nuniform float uRadius;\nvarying float vDepth;")
      // 0 = vorderster Punkt der Umkugel, 1 = etwas hinter der Mitte (dahinter verdeckt die Füllung ohnehin)
      .replace("#include <project_vertex>", `#include <project_vertex>
        vDepth = ((modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0)).z + uRadius - mvPosition.z) / (uRadius * 1.25);`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uFront;\nuniform float uBack;\nvarying float vDepth;")
      .replace("#include <color_fragment>", `#include <color_fragment>
        float depthStep = min(floor(clamp(vDepth, 0.0, 1.0) * ${DEPTH_STEPS}.0), ${DEPTH_STEPS - 1}.0) / ${DEPTH_STEPS - 1}.0;
        diffuseColor.a = mix(uFront, uBack, depthStep);`);
  };
  return (f: number, b: number) => { ends.uFront.value = f; ends.uBack.value = b; };
}

// ---------------------------------------------------------------- Demo
if (typeof document !== "undefined") {
  const BG = "#140a1e";
  document.body.style.cssText = `margin:0;background:${BG}`;
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "display:block;width:100vw;height:100vh";
  document.body.append(canvas);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setClearColor(BG);
  renderer.setSize(innerWidth, innerHeight, false);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, 0.1, 50);
  camera.position.set(0, 0, 9);

  const knotGeo = new THREE.TorusKnotGeometry(1, 0.32, 400, 48); // ~38 000 Dreiecke
  let t0 = performance.now();
  const fast = indexedWire(knotGeo);
  const fastMs = performance.now() - t0;
  t0 = performance.now();
  const slow = new THREE.WireframeGeometry(knotGeo);
  const slowMs = performance.now() - t0;
  slow.dispose();

  const knot = wireMesh(knotGeo, "#ff7ad9", BG);
  knot.group.position.x = -1.6;
  knotGeo.computeBoundingSphere();
  const setDepth = depthSteps(knot.lineMat, knotGeo.boundingSphere!.radius);

  // Flache Zahnscheibe: hier nur der Umriss.
  const s = new THREE.Shape();
  for (let i = 0; i < 24; i++) {
    const a0 = (i / 24) * Math.PI * 2, a1 = ((i + 0.7) / 24) * Math.PI * 2;
    if (i === 0) s.moveTo(Math.cos(a0) * 0.8, Math.sin(a0) * 0.8); else s.lineTo(Math.cos(a0) * 0.8, Math.sin(a0) * 0.8);
    s.lineTo(Math.cos(a1) * 0.95, Math.sin(a1) * 0.95);
  }
  const disc = wireMesh(new THREE.ExtrudeGeometry(s, { depth: 0.05, bevelEnabled: false }), "#9b8cff", BG, { outline: true });
  disc.group.position.x = 1.8;
  scene.add(knot.group, disc.group);

  function frame(t: number) {
    knot.group.rotation.set(t / 4000, t / 3000, 0);
    disc.group.rotation.set(0.6, t / 2000, 0);
    renderer.render(scene, camera);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  console.log(`indexedWire ${fastMs.toFixed(1)} ms, WireframeGeometry ${slowMs.toFixed(1)} ms, Kanten ${fast.index!.count / 2}`);
  Object.assign(window, { meshLook: { setDepth, fastMs, slowMs } });
}
