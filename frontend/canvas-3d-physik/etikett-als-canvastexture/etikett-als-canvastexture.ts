/*
Produkt-Etikett als CanvasTexture: Wortmarke per measureText eingepasst, nach dem Schriftladen neu gezeichnet,
Sortenwechsel mit abklingendem Dreh-Impuls

Wozu:      Ein 3D-Produkt (Dose, Flasche, Box) trägt ein Etikett, das je Sorte anders aussieht. Statt je
           Sorte ein Bild zu exportieren, zeichnet Canvas 2D das Etikett: Texte bleiben änderbar, eine
           Textur genügt für alle Sorten, und die Webfont der Seite wird mitbenutzt.
Ablauf:    1. Eine Canvas im Format der abgerollten Mantelfläche (2:1), darauf das Etikett; die Vorderseite
              zweimal, damit sie von vorn und hinten gleich aussieht.
           2. Wortmarke einpassen: einmal in Wunschgröße messen (measureText), dann um das Verhältnis
              zur verfügbaren Breite verkleinern. Lange Marken werden kleiner statt abgeschnitten.
           3. CanvasTexture mit SRGBColorSpace und maximaler Anisotropie (schräg gesehene Schrift bleibt scharf).
              Nach jedem Neuzeichnen `needsUpdate = true`.
           4. Webfont: beim ersten Zeichnen ist sie oft noch nicht da (Ersatzschrift). Nach
              `document.fonts.load("900 200px Schrift")` neu zeichnen. Fehlt sie, bleibt der Ersatz.
           5. Sortenwechsel: Etikett neu zeichnen und einen Dreh-Impuls von einer vollen Umdrehung
              addieren; je Frame wird ein exponentiell abnehmender Anteil davon abgebaut.
Herkunft:  myWebLib: clients/zirbn/scene.ts (drawLabel, Schrift nachladen, setOption, spinBoost)
Braucht:   three (geprüft mit 0.170.0); Bundler wie Vite oder eine Import-Map für "three"
Starten:   npx tsc --target es2022 --module es2022 --moduleResolution bundler --skipLibCheck etikett-als-canvastexture.ts
           HTML daneben mit <script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script>
           und <script type="module" src="etikett-als-canvastexture.js"></script>, über python3 -m http.server öffnen.
           Die Demo zeigt eine Dose mit drei Sorten-Knöpfen; ?marke=LangerMarkenname prüft das Einpassen.
Geprüft:   teilweise, am 2026-12-02 mit tsc --strict gegen three 0.170.0 und Playwright (Chromium headless, SwiftShader):
           ein langer Markenname wird von 260 auf 47 px verkleinert und passt aufs Etikett, Sortenwechsel zeichnet
           neu, der Dreh-Impuls klingt von 2,2 auf 0,01 rad ab; keine Konsolenfehler. Das Neuzeichnen nach dem
           Laden der Webfont ist nicht geprüft (Testumgebung ohne Netz, die Ersatzschrift blieb).
*/
import * as THREE from "three";

export interface Flavor { name: string; can: string; ink: string; pop: string }

const LW = 2048, LH = 1024; // abgerollte Mantelfläche
const DISPLAY = '"Archivo Black", "Arial Black", sans-serif'; // erste Schrift = Webfont, Rest = Ersatz

/** Schriftgröße, bei der `text` höchstens `maxWidth` breit ist (ausgehend von `wanted`). */
export function fitFontSize(g: CanvasRenderingContext2D, text: string, font: (px: number) => string, wanted: number, maxWidth: number) {
  g.font = font(wanted);
  return wanted * Math.min(1, maxWidth / g.measureText(text).width);
}

export function drawLabel(g: CanvasRenderingContext2D, brand: string, f: Flavor) {
  g.fillStyle = f.can;
  g.fillRect(0, 0, LW, LH);
  g.textAlign = "center";
  g.textBaseline = "alphabetic";
  for (const x of [512, 1536]) { // zweimal die Vorderseite
    const size = fitFontSize(g, brand, (px) => `900 ${px}px ${DISPLAY}`, 260, 560);
    g.font = `900 ${size}px ${DISPLAY}`;
    g.fillStyle = f.ink;
    g.fillText(brand, x, 560);
    g.fillStyle = f.pop;
    g.fillRect(x - 44, 622, 88, 6);
    g.font = "800 44px system-ui, sans-serif";
    g.fillText(f.name.toUpperCase(), x, 706);
  }
  return g.canvas;
}

export function createLabeledCan(renderer: THREE.WebGLRenderer, brand: string, first: Flavor) {
  const canvas = document.createElement("canvas");
  canvas.width = LW;
  canvas.height = LH;
  const g = canvas.getContext("2d")!;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const can = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.62, 1.9, 96), [
    new THREE.MeshStandardMaterial({ map: tex, metalness: 0.5, roughness: 0.35 }), // Mantel
    new THREE.MeshStandardMaterial({ color: "#d9dbdd", metalness: 1, roughness: 0.25 }), // Deckel
    new THREE.MeshStandardMaterial({ color: "#d9dbdd", metalness: 1, roughness: 0.25 }), // Boden
  ]);

  let flavor = first, spinBoost = 0;
  const redraw = () => { drawLabel(g, brand, flavor); tex.needsUpdate = true; };
  redraw();
  // Webfont nachladen; danach mit der richtigen Schrift (und neu gemessener Breite) zeichnen.
  document.fonts?.load(`900 200px ${DISPLAY}`).then(redraw, () => {});

  return {
    can, canvas,
    setFlavor(f: Flavor) {
      flavor = f;
      redraw();
      spinBoost += Math.PI * 2; // eine volle Umdrehung als Impuls
    },
    update(dt: number) {
      const step = spinBoost * (1 - Math.exp(-dt * 3)); // klingt exponentiell ab, unabhängig von der Bildrate
      spinBoost -= step;
      can.rotation.y += step + dt * 0.3;
      return spinBoost;
    },
  };
}

// ---------------------------------------------------------------- Demo
if (typeof document !== "undefined") {
  const FLAVORS: Flavor[] = [
    { name: "Limette & Minze", can: "#1e5638", ink: "#f4efdc", pop: "#e9d94a" },
    { name: "Beere & Basilikum", can: "#54386f", ink: "#f6effa", pop: "#bfe3cb" },
    { name: "Pfirsich & Thymian", can: "#e2702f", ink: "#fff4e2", pop: "#ffe08a" },
  ];
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = "https://fonts.googleapis.com/css2?family=Archivo+Black&display=swap";
  document.head.append(link);
  document.body.style.cssText = "margin:0;background:#e9e6df;font:14px system-ui";
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "display:block;width:100vw;height:100vh";
  const nav = document.createElement("nav");
  nav.style.cssText = "position:fixed;top:8px;left:8px;display:flex;gap:6px";
  document.body.append(canvas, nav);

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setSize(innerWidth, innerHeight, false);
  renderer.setClearColor("#e9e6df");
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x777777, 3), new THREE.DirectionalLight(0xffffff, 3));
  const camera = new THREE.PerspectiveCamera(30, innerWidth / innerHeight, 0.1, 50);
  camera.position.set(0, 0.4, 5.5);
  camera.lookAt(0, 0, 0);

  const brand = new URLSearchParams(location.search).get("marke") ?? "Limo";
  const product = createLabeledCan(renderer, brand, FLAVORS[0]!);
  scene.add(product.can);
  FLAVORS.forEach((f) => {
    const b = document.createElement("button");
    b.textContent = f.name;
    b.addEventListener("click", () => product.setFlavor(f));
    nav.append(b);
  });

  let last = performance.now();
  function frame(now: number) {
    product.update(Math.min((now - last) / 1000, 0.05));
    last = now;
    renderer.render(scene, camera);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  Object.assign(window, { labelDemo: { product, fitFontSize } });
}
