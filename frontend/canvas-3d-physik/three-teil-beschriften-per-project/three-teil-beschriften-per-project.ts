/*
3D-Teil mit HTML beschriften: Anker-Punkt per project(camera) in CSS-Pixel

Wozu:      Ein Teil einer three.js-Szene bekommt eine echte HTML-Beschriftung (Text, gern auch ein
           klickbarer Link), die beim Drehen und Zoomen am Teil klebt. HTML statt Sprite: scharfe
           Schrift, markierbar, verlinkbar, per CSS gestaltet. Ohne CSS2DRenderer, nur project().
Ablauf:    1. Jedes Teil bekommt ein leeres Object3D als Anker (dort, wo der Punkt sitzen soll).
              Der Anker hängt im Teil und fährt mit, wenn das Teil sich bewegt.
           2. Nach dem Rendern: Anker-Weltposition holen, `project(camera)` gibt -1..1 (NDC),
              daraus CSS-Pixel relativ zur Canvas.
           3. Die Beschriftung (Punkt, Strich, Etikett) wird per transform verschoben.
              Nahe am rechten Rand klappt sie nach links um (flex row-reverse).
           4. Schmale Bühne (Handy): nur der Punkt sitzt am Teil, das Etikett steht fest oben links
              (gedacht für eine Beschriftung zur Zeit, z. B. das gerade hervorgehobene Teil).
           5. Liegt der Punkt hinter der Kamera (z > 1 nach project), wird die Beschriftung versteckt.
           6. Punktwolken haben keinen festen Anker: `nearestPoint` nimmt von einigen Kandidaten
              den kameranächsten, damit der Punkt auf der sichtbaren Seite sitzt.
Herkunft:  myWebLib: clients/kern/scene.ts + scene.css (Callout); eigenes Projekt (privat): src/ct/brain.ts (anchor);
           kev-active: src/contact/skull/skull-scene.ts (toScreen)
Braucht:   three (geprüft mit 0.170.0); Bundler wie Vite oder eine Import-Map für "three"
Starten:   npx tsc --target es2022 --module es2022 --moduleResolution bundler --skipLibCheck three-teil-beschriften-per-project.ts
           HTML daneben mit <script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script>
           und <script type="module" src="three-teil-beschriften-per-project.js"></script>, über python3 -m http.server öffnen.
           Die Demo am Dateiende baut Canvas und drei Teile selbst; die Szene dreht sich.
Geprüft:   ja, am 2026-12-02 mit tsc --strict gegen three 0.170.0 und Playwright (Chromium headless, WebGL per
           SwiftShader, Import-Map): die Beschriftungen folgen der drehenden Szene, die rechte klappt um (flip),
           bei 400 px Breite schaltet sie auf narrow; keine Konsolenfehler
*/
import * as THREE from "three";

// ---------------------------------------------------------------- 1. Weltpunkt -> CSS-Pixel
const tmp = new THREE.Vector3();

/** Weltpunkt in CSS-Pixel der Canvas. `behind` = Punkt liegt hinter der Kamera oder jenseits von far. */
export function toCss(world: THREE.Vector3, camera: THREE.Camera, canvas: HTMLCanvasElement) {
  tmp.copy(world).project(camera);
  return {
    x: ((tmp.x + 1) / 2) * canvas.clientWidth,
    y: ((1 - tmp.y) / 2) * canvas.clientHeight, // NDC-y zeigt nach oben, CSS-y nach unten
    behind: tmp.z > 1,
  };
}

/** Punktwolke: von den Kandidaten (x,y,z hintereinander, lokal zu `obj`) den kameranächsten. */
export function nearestPoint(candidates: Float32Array, obj: THREE.Object3D, camera: THREE.Camera, out: THREE.Vector3) {
  obj.updateWorldMatrix(true, false);
  let best = Infinity;
  for (let i = 0; i < candidates.length; i += 3) {
    tmp.set(candidates[i], candidates[i + 1], candidates[i + 2]).applyMatrix4(obj.matrixWorld);
    const d = tmp.distanceToSquared(camera.position);
    if (d < best) { best = d; out.copy(tmp); }
  }
  return out;
}

// ---------------------------------------------------------------- 2. Beschriftung im DOM
export const CALLOUT_CSS = `
.callout { position: absolute; left: 0; top: 0; display: flex; align-items: center; pointer-events: none; will-change: transform; transition: opacity .3s; }
.callout i { flex: none; width: 10px; height: 10px; margin-left: -5px; border-radius: 50%; background: #e8501c; box-shadow: 0 0 0 3px #fff; }
.callout em { flex: none; width: 44px; height: 1px; margin-left: 4px; background: currentColor; }
.callout a, .callout span { pointer-events: auto; padding: 8px 12px; border-radius: 8px; background: #fff; color: #111; white-space: nowrap; font: 600 13px system-ui; box-shadow: 0 8px 24px rgba(0,0,0,.15); }
.callout.flip { flex-direction: row-reverse; }
.callout.flip i { margin: 0 -5px 0 0; }
.callout.flip em { margin: 0 4px 0 0; }
.callout.narrow em { display: none; }
.callout.narrow i { margin: -5px 0 0 -5px; }
.callout.narrow a, .callout.narrow span { position: absolute; }`;

/** Legt die Beschriftung über die Canvas (Eltern-Element braucht position: relative). */
export function createCallout(canvas: HTMLCanvasElement, html: string, opts = { flipMargin: 240, narrowBelow: 560 }) {
  const el = document.createElement("div");
  el.className = "callout";
  el.innerHTML = `<i></i><em></em>${html}`; // html z. B. "<span>Akku</span>" oder '<a href="/akku">Akku</a>'
  canvas.parentElement!.append(el);
  const label = el.lastElementChild as HTMLElement;

  return {
    el,
    /** Nach jedem Rendern aufrufen. */
    place(world: THREE.Vector3, camera: THREE.Camera) {
      const { x, y, behind } = toCss(world, camera, canvas);
      el.style.opacity = behind ? "0" : "1";
      const narrow = canvas.clientWidth < opts.narrowBelow;
      el.classList.toggle("narrow", narrow);
      if (narrow) {
        // Punkt am Teil, Etikett fest bei (12, 12) der Bühne: gegen den Versatz des Elternteils rechnen.
        el.classList.remove("flip");
        label.style.left = `${(12 - x).toFixed(1)}px`;
        label.style.top = `${(12 - y).toFixed(1)}px`;
        el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      } else {
        label.style.left = label.style.top = "";
        const flip = x > canvas.clientWidth - opts.flipMargin;
        el.classList.toggle("flip", flip);
        // -50 %: Punkt sitzt auf halber Höhe; bei flip zusätzlich die ganze Breite nach links.
        el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(${flip ? "-100%" : "0"}, -50%)`;
      }
    },
  };
}

// ---------------------------------------------------------------- Demo
if (typeof document !== "undefined") {
  document.body.style.cssText = "margin:0;background:#eceae4";
  const style = document.createElement("style");
  style.textContent = CALLOUT_CSS;
  document.head.append(style);
  const stage = document.createElement("div");
  stage.style.cssText = "position:relative;width:100%;height:100vh;overflow:hidden";
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "display:block;width:100%;height:100%";
  stage.append(canvas);
  document.body.append(stage);

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 50);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x666666, 2.5));

  // Drei Teile, jedes mit einem Anker an seiner Oberkante.
  const parts = [["#3a4a5a", -1.4, "<span>Gehäuse</span>"], ["#c8ccd2", 0, '<a href="#akku">Akku</a>'], ["#e8501c", 1.4, "<span>Lüfter</span>"]] as const;
  const anchors: THREE.Object3D[] = [];
  const callouts = parts.map(([color, x, html]) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.8, 0.8), new THREE.MeshStandardMaterial({ color }));
    mesh.position.x = x;
    const anchor = new THREE.Object3D();
    anchor.position.set(0.4, 0.4, 0); // Ecke oben rechts
    mesh.add(anchor);
    anchors.push(anchor);
    scene.add(mesh);
    return createCallout(canvas, html);
  });

  const world = new THREE.Vector3();
  function frame(t: number) {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== w || canvas.height !== h) { renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); }
    camera.position.set(Math.sin(t / 3000) * 6, 2, Math.cos(t / 3000) * 6);
    camera.lookAt(0, 0, 0);
    renderer.render(scene, camera);
    callouts.forEach((c, i) => c.place(anchors[i].getWorldPosition(world), camera));
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  Object.assign(window, { calloutDemo: { callouts, anchors, camera, canvas } });
}
