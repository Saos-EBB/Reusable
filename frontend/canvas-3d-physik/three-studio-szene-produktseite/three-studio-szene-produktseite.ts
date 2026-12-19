/*
three.js-Produktszene: Studio-Licht, Scroll-gesteuerte Explosionsansicht, lazy pro Tab

Wozu:      Eine Produktseite zeigt ein 3D-Modell wie ein Produktfoto (weiches Umgebungslicht, echter
           Schatten auf unsichtbarem Boden). Beim Scrollen fährt es in seine Teile auseinander und hebt
           je Textabschnitt ein Teil hervor. Mehrere Produkte liegen in Tabs; jede Szene entsteht erst,
           wenn ihr Tab zum ersten Mal offen ist, und rendert nur, solange sie sichtbar ist.
Ablauf:    1. `makeStudio`: Renderer, neutrales Tone Mapping, `RoomEnvironment` als Lichtquelle für
              Spiegelungen, ein Richtungslicht für den Schatten.
           2. `makeGround`: Boden aus `ShadowMaterial` (zeigt nur den Schatten).
           3. `buildProduct`: Teile als Gruppen mit Ruheposition, Hubhöhe und eigener Material-Liste.
           4. `update(progress, dt)`: Fortschritt glätten, Teile anheben, das aktive Teil deckend lassen
              und die anderen durchsichtig machen.
           5. `ensureScene(id)`: Szene beim ersten Öffnen bauen, Shader asynchron kompilieren,
              Resize- und IntersectionObserver anhängen.
           6. Ein rAF-Loop: Scroll-Fortschritt aus den Textabschnitten lesen, aktive Szene rendern.
           7. Tabs stehen im URL-Hash (#flask) und sind damit verlinkbar.
Herkunft:  eigenes Projekt (privat): src/demos/shared.ts (makeStudio, makeGround), src/demos/kern.ts (Explosionsansicht),
           src/demos/main.ts (Tabs, lazy, Loop)
Braucht:   three (geprüft mit 0.187.0); Bundler wie Vite oder eine Import-Map für "three" und "three/addons/"
Starten:   In ein Vite-Projekt legen (`npm i three`), in index.html: <script type="module" src="/three-studio-szene-produktseite.ts"></script>,
           dann `npx vite`. Die Demo am Dateiende baut Tabs, Canvas und Textabschnitte selbst.
           Ohne Bundler: mit tsc zu .js bauen und in der HTML-Datei eine Import-Map setzen:
             <script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js",
               "three/addons/":"/node_modules/three/examples/jsm/"}}</script>
Geprüft:   ja, am 2026-11-15 mit tsc --strict gegen three 0.187.0 und Playwright (Chromium headless, WebGL per Software,
           Import-Map): nur die Szene des offenen Tabs wird gebaut, Scrollen hebt die Teile an und wechselt das
           hervorgehobene Teil, Tabwechsel baut die zweite Szene und setzt den Hash; keine Konsolenfehler
*/
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smoothstep = (a: number, b: number, x: number) => { const k = clamp((x - a) / (b - a)); return k * k * (3 - 2 * k); };

// ---------------------------------------------------------------- 1. Studio
// `reach`: halbe Kantenlänge der Fläche, die der Schatten abdecken muss. So klein wie möglich,
// denn die Schattenkarte verteilt ihre Pixel auf genau diese Fläche.
export function makeStudio(canvas: HTMLCanvasElement, reach = 3) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  // Neutral (Khronos-Kurve für Produktdarstellung) lässt Produktfarben, wie sie sind.
  // ACES, die übliche Wahl, entsättigt und verschiebt sie sichtbar.
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.setClearColor(0x000000, 0); // durchsichtig: der Seitenhintergrund scheint durch
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  // RoomEnvironment ist ein kleiner, im Code gebauter Raum mit Leuchtflächen. PMREM macht daraus
  // eine Umgebungstextur. Vorteil gegenüber einem HDRI: keine Datei, die geladen werden muss.
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();

  // Die Umgebung beleuchtet, wirft aber keinen Schatten. Dafür ein einzelnes Richtungslicht.
  const key = new THREE.DirectionalLight(0xffffff, 2.2);
  key.position.set(3, 6, 4);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.bias = -0.0004; // gegen Streifen auf beleuchteten Flächen ("shadow acne")
  key.shadow.normalBias = 0.02;
  const cam = key.shadow.camera;
  cam.left = cam.bottom = -reach;
  cam.right = cam.top = reach;
  cam.near = 0.5;
  cam.far = 30;
  scene.add(key);
  return { renderer, scene };
}

// ---------------------------------------------------------------- 2. Boden
// ShadowMaterial ist überall durchsichtig, außer wo Schatten fällt. Das Produkt steht damit
// scheinbar direkt auf der Seite. depthWrite aus, damit der Boden nichts verdeckt.
export function makeGround(size: number, strength = 0.18): THREE.Mesh {
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(size, size),
    new THREE.ShadowMaterial({ opacity: strength, depthWrite: false }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  return floor;
}

// Text auf eine 2D-Canvas zeichnen und als Textur verwenden: Etiketten und Displays ohne Bilddatei.
function labelTexture(text: string, background: string): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 128;
  const g = canvas.getContext("2d")!;
  g.fillStyle = background;
  g.fillRect(0, 0, 512, 128);
  g.fillStyle = "#fff";
  g.font = "bold 64px system-ui, sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(text, 256, 68);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace; // sonst wirken die Farben ausgewaschen
  return texture;
}

// ---------------------------------------------------------------- 3. + 4. Produkt mit Explosionsansicht
export interface ProductScene {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  visible: boolean; // vom IntersectionObserver gepflegt
  ready: boolean; // Shader fertig kompiliert
  highlighted: string; // Name des hervorgehobenen Teils, "" = keins
  lift(name: string): number; // aktuelle Höhe über der Ruheposition (für Tests)
  update(progress: number, dt: number): void;
}

interface PartSpec { name: string; color: string; y: number; height: number; lift: number }

export function buildProduct(canvas: HTMLCanvasElement, title: string, specs: PartSpec[]): ProductScene {
  const { renderer, scene } = makeStudio(canvas, 3);
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 80);
  const root = new THREE.Group();
  scene.add(root, makeGround(8));

  const parts = specs.map((spec, i) => {
    const group = new THREE.Group();
    group.position.y = spec.y;
    // transparent von Anfang an: beim späteren Umschalten müsste three den Shader neu bauen.
    const material = new THREE.MeshStandardMaterial({ color: spec.color, metalness: 0.4, roughness: 0.4, transparent: true });
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.8, spec.height, 48), material);
    mesh.position.y = spec.height / 2;
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
    if (i === specs.length - 1) {
      const label = new THREE.Mesh(
        new THREE.PlaneGeometry(1.2, 0.3),
        new THREE.MeshBasicMaterial({ map: labelTexture(title, spec.color) }),
      );
      label.rotation.x = -Math.PI / 2;
      label.position.y = spec.height + 0.001; // knapp über der Fläche, sonst flimmert es (z-fighting)
      group.add(label);
    }
    root.add(group);
    return { spec, group, mesh, material };
  });

  const state = { smoothed: 0 };
  const target = new THREE.Vector3(0, 0.6, 0);
  const scene3d: ProductScene = {
    renderer, scene, camera, visible: true, ready: false, highlighted: "",
    lift: (name) => { const p = parts.find((x) => x.spec.name === name)!; return p.group.position.y - p.spec.y; },
    // progress: 0 = zusammengebaut; 1, 2, 3 … = Abschnitt für Teil 1, 2, 3 … ist aktiv.
    update(progress, dt) {
      // Exponentielles Nachziehen, unabhängig von der Bildrate (ein fester Faktor pro Frame wäre
      // bei 120 Hz doppelt so schnell).
      const s = (state.smoothed = lerp(state.smoothed, progress, 1 - Math.exp(-dt * 6)));
      const open = smoothstep(0.2, 1, s); // ab dem ersten Abschnitt auseinanderfahren

      // Gewicht je Teil: kurz einblenden, lange halten, kurz ausblenden. So ist immer nur ein Teil
      // hervorgehoben statt zwei halb.
      let top = "", topWeight = 0;
      const weights = parts.map((p, i) => {
        const step = i + 1, last = step === parts.length;
        const weight = smoothstep(step - 0.05, step + 0.25, s) * (last ? 1 : 1 - smoothstep(step + 0.75, step + 1.05, s));
        if (weight > topWeight) { topWeight = weight; top = p.spec.name; }
        return weight;
      });
      scene3d.highlighted = topWeight > 0.5 ? top : "";

      parts.forEach((p, i) => {
        p.group.position.y = p.spec.y + p.spec.lift * open;
        const opacity = lerp(1, 0.2, topWeight * (1 - weights[i]));
        const lit = weights[i] > 0.5;
        p.material.opacity = opacity;
        // Durchsichtige Flächen dürfen nicht in den Tiefenpuffer schreiben, sonst verdecken sie,
        // was hinter ihnen liegt. Das hervorgehobene Teil schreibt und wird zuletzt gezeichnet.
        p.material.depthWrite = opacity > 0.99 || lit;
        p.mesh.renderOrder = lit ? 10 : 0;
      });

      // Kamera fährt mit der wachsenden Höhe zurück; schmale Fenster brauchen mehr Abstand.
      target.y = lerp(0.6, 1.6, open);
      const distance = lerp(7, 10, open) / Math.min(1, camera.aspect);
      camera.position.set(Math.sin(0.7) * distance, target.y + distance * 0.35, Math.cos(0.7) * distance);
      camera.lookAt(target);
    },
  };
  return scene3d;
}

// ---------------------------------------------------------------- 5. Szenen erst bei Bedarf bauen
const scenes = new Map<string, ProductScene>();

function sizeScene(sc: ProductScene): void {
  const canvas = sc.renderer.domElement;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return; // versteckter Tab: Größe 0, ein Seitenverhältnis von NaN würde die Kamera zerstören
  sc.renderer.setSize(w, h, false); // false: three soll die CSS-Größe nicht überschreiben
  sc.camera.aspect = w / h;
  sc.camera.updateProjectionMatrix();
}

export function ensureScene(id: string, canvas: HTMLCanvasElement, build: (canvas: HTMLCanvasElement) => ProductScene): ProductScene | undefined {
  const existing = scenes.get(id);
  if (existing) return existing;
  try {
    const sc = build(canvas);
    // Shader im Hintergrund kompilieren und erst danach zeichnen. Der erste render() kompiliert
    // sonst synchron und friert die Seite auf Handys spürbar ein. Schlägt es fehl, trotzdem zeichnen.
    sc.renderer.compileAsync(sc.scene, sc.camera).then(() => { sc.ready = true; }, () => { sc.ready = true; });
    new ResizeObserver(() => sizeScene(sc)).observe(canvas);
    new IntersectionObserver((records) => { sc.visible = records[records.length - 1].isIntersecting; }).observe(canvas);
    sizeScene(sc);
    scenes.set(id, sc);
    return sc;
  } catch (error) {
    // Kein WebGL (alte Geräte, abgeschaltete Hardwarebeschleunigung): Seite bleibt ohne 3D lesbar.
    console.warn("3D nicht verfügbar:", error);
    return undefined;
  }
}

// ---------------------------------------------------------------- 6. Scroll-Fortschritt aus den Textabschnitten
// 0 vor dem ersten Abschnitt, 1.0 wenn Abschnitt 1 die Ankerlinie erreicht, 1.5 auf halbem Weg zu Abschnitt 2 …
export function stepProgress(steps: NodeListOf<Element> | Element[]): number {
  const anchor = innerHeight * 0.55;
  let progress = 0;
  Array.from(steps).forEach((el, i) => {
    const rect = el.getBoundingClientRect();
    if (rect.top <= anchor) progress = i + 1 + clamp((anchor - rect.top) / rect.height);
    else if (i === 0) progress = clamp(1 - (rect.top - anchor) / anchor); // Anlauf vor dem ersten Abschnitt
  });
  return progress;
}

// ---------------------------------------------------------------- Demo
if (typeof document !== "undefined") {
  const PRODUCTS: Record<string, { title: string; parts: PartSpec[] }> = {
    flask: { title: "FLASK", parts: [
      { name: "Boden", color: "#3a4a5a", y: 0, height: 0.25, lift: 0 },
      { name: "Körper", color: "#c8ccd2", y: 0.25, height: 0.7, lift: 0.7 },
      { name: "Deckel", color: "#e8501c", y: 0.95, height: 0.2, lift: 1.5 },
    ] },
    lamp: { title: "LAMP", parts: [
      { name: "Fuß", color: "#22262b", y: 0, height: 0.15, lift: 0 },
      { name: "Schirm", color: "#f0c060", y: 0.15, height: 0.9, lift: 1.1 },
    ] },
  };
  const ids = Object.keys(PRODUCTS);

  document.body.style.cssText = "margin:0;font:16px system-ui;background:#f3f1ec";
  const nav = document.createElement("nav");
  nav.style.cssText = "position:fixed;top:8px;left:8px;z-index:2";
  document.body.append(nav);
  const sections = new Map<string, HTMLElement>();
  for (const id of ids) {
    const tab = document.createElement("button");
    tab.id = `tab-${id}`;
    tab.textContent = PRODUCTS[id].title;
    tab.addEventListener("click", () => show(id));
    nav.append(tab);

    const section = document.createElement("section");
    section.id = id;
    section.hidden = true;
    // Canvas bleibt beim Scrollen stehen (sticky), der Text läuft daran vorbei.
    section.innerHTML = `<canvas style="position:sticky;top:0;display:block;width:100%;height:100vh"></canvas>`
      + PRODUCTS[id].parts.map((p) => `<p class="step" style="height:80vh;margin:0 0 0 60%;position:relative">${p.name}</p>`).join("");
    document.body.append(section);
    sections.set(id, section);
  }

  let active = "";
  function show(id: string): void {
    if (!ids.includes(id)) id = ids[0];
    active = id;
    for (const [key, section] of sections) {
      section.hidden = key !== id;
      document.getElementById(`tab-${key}`)!.setAttribute("aria-selected", String(key === id));
    }
    scrollTo(0, 0);
    // Erst NACH dem Einblenden bauen: eine Canvas in einem versteckten Abschnitt hat die Größe 0.
    const product = PRODUCTS[id];
    const sc = ensureScene(id, sections.get(id)!.querySelector("canvas")!, (canvas) => buildProduct(canvas, product.title, product.parts));
    if (sc) sizeScene(sc);
    // replaceState statt location.hash: kein Verlaufseintrag pro Tab und kein Sprung zum Element mit dieser id.
    history.replaceState(null, "", `#${id}`);
  }

  let last = performance.now();
  function frame(now: number): void {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const sc = scenes.get(active);
    if (sc && sc.visible && sc.ready) {
      sc.update(stepProgress(sections.get(active)!.querySelectorAll(".step")), dt);
      sc.renderer.render(sc.scene, sc.camera);
    }
    requestAnimationFrame(frame);
  }

  show(location.hash.slice(1));
  requestAnimationFrame(frame);
  Object.assign(window, { productDemo: { scenes, show } });
}
