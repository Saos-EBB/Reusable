/*
three.js nur bei Änderung rendern (dirty-Flag, höchstens ein rAF, Schleife nur solange etwas gleitet)

Wozu:      Eine 3D-Szene, die meist stillsteht (Produktansicht, Modell neben Text), soll nicht 60-mal
           pro Sekunde dasselbe Bild rendern. Sie rendert nur, wenn sich etwas geändert hat, und hält
           die Schleife nur am Leben, solange eine weiche Überblendung noch läuft. Spart Akku und Lüfter.
Ablauf:    1. Jede Änderung von außen (Pose, Farbe, Größe) setzt `dirty` und ruft `requestRender()`.
           2. `requestRender()` startet höchstens EINEN rAF (raf-Id merken; zweiter Aufruf tut nichts).
           3. Im Frame: `tick(dt)` schiebt die Übergänge weiter und meldet, ob sich noch etwas bewegt.
              Gerendert wird bei dirty ODER Bewegung.
           4. Nur bei Bewegung wird der nächste Frame bestellt. Steht alles, schläft die Schleife.
           5. Ein ResizeObserver passt Renderer und Kamera an und stößt ebenfalls neu an.
           6. dt ist auf 1/20 s gedeckelt: der erste Frame nach langer Pause springt nicht.
Herkunft:  eigenes Projekt (privat): src/ct/ct-scene.ts (requestRender, frame), src/ct/brain.ts (tick mit Rückgabe "bewegt sich")
Braucht:   three (geprüft mit 0.170.0); Bundler wie Vite oder eine Import-Map für "three"
Starten:   npx tsc --target es2022 --module es2022 --moduleResolution bundler --skipLibCheck three-nur-bei-aenderung-rendern.ts
           HTML daneben mit <script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script>
           und <script type="module" src="three-nur-bei-aenderung-rendern.js"></script>, über python3 -m http.server öffnen.
           Die Demo zeigt einen Würfel; Klick dreht ihn weich um 90°. Die Zahl oben links zählt die Renders.
Geprüft:   ja, am 2026-12-02 mit tsc --strict gegen three 0.170.0 und Playwright (Chromium headless, SwiftShader):
           im Stand bleibt der Zähler bei 2 Renders (Start + Resize), ein Klick ergibt eine Drehung mit ~70 Renders,
           danach wieder kein einziger; keine Konsolenfehler
*/
import * as THREE from "three";

export interface OnDemandScene {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** Nach jeder Änderung aufrufen. Mehrfach im selben Frame ist billig. */
  requestRender(): void;
  /** Wie oft bisher gerendert wurde (für Tests und Statistik). */
  readonly renders: number;
}

/** `tick(dt)` schiebt Übergänge weiter und gibt true zurück, solange noch etwas in Bewegung ist. */
export function createOnDemandScene(canvas: HTMLCanvasElement, tick: (dt: number) => boolean = () => false): OnDemandScene {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100);

  let dirty = true;
  let raf = 0; // 0 = kein Frame bestellt
  let last = performance.now();
  let renders = 0;

  function frame(now: number) {
    raf = 0;
    const dt = Math.min((now - last) / 1000, 1 / 20);
    last = now;
    const moving = tick(dt);
    if (dirty || moving) {
      dirty = false;
      renderer.render(scene, camera);
      renders++;
    }
    if (moving) raf = requestAnimationFrame(frame);
  }

  const api: OnDemandScene = {
    renderer, scene, camera,
    requestRender() {
      dirty = true;
      if (raf) return;
      // Nach einer Pause wäre now - last riesig; der Deckel in frame() fängt das ab,
      // aber last hier frisch zu setzen lässt den ersten Schritt realistisch klein.
      last = performance.now();
      raf = requestAnimationFrame(frame);
    },
    get renders() { return renders; },
  };

  function size() {
    const w = canvas.clientWidth || 1, h = canvas.clientHeight || 1;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  size();
  new ResizeObserver(() => { size(); api.requestRender(); }).observe(canvas);
  api.requestRender();
  return api;
}

/** Weicher Übergang zu einem Ziel: exponentiell, rastet unter `eps` ein, meldet "bewegt sich noch". */
export function approach(cur: { value: number }, target: number, dt: number, tau = 0.12, eps = 1e-4): boolean {
  if (Math.abs(target - cur.value) < eps) { cur.value = target; return false; }
  cur.value += (target - cur.value) * (1 - Math.exp(-dt / tau));
  return true;
}

// ---------------------------------------------------------------- Demo
if (typeof document !== "undefined") {
  document.body.style.cssText = "margin:0;background:#15181c;color:#ddd;font:14px system-ui";
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "display:block;width:100vw;height:100vh;cursor:pointer";
  const counter = document.createElement("div");
  counter.style.cssText = "position:fixed;top:8px;left:8px";
  document.body.append(canvas, counter);

  const angle = { value: 0 };
  let target = 0;
  let cube: THREE.Mesh;
  const s = createOnDemandScene(canvas, (dt) => {
    const moving = approach(angle, target, dt);
    cube.rotation.y = angle.value;
    counter.textContent = `Renders: ${s.renders + 1}`;
    return moving;
  });
  cube = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: "#e8501c" }));
  s.scene.add(cube, new THREE.HemisphereLight(0xffffff, 0x333333, 3));
  s.camera.position.set(2, 1.5, 3);
  s.camera.lookAt(0, 0, 0);

  canvas.addEventListener("click", () => { target += Math.PI / 2; s.requestRender(); });
  Object.assign(window, { onDemand: s });
}
