/*
 * Produkte aus Drehprofilen modellieren: LatheGeometry aus Profilpunkten, Henkel als TubeGeometry mit ovalem
 * Querschnitt, Spiralrippen als dünne Röhren
 *
 * Wozu:      Tasse, Dose, Flasche, Trichter, Vase: fast alles Gedrehte lässt sich ohne Modellierprogramm aus einer
 *            Handvoll Zahlen bauen. Ein Profil (Radius, Höhe) wird um die y-Achse gedreht. Henkel und Rippen sind
 *            Röhren entlang einer Kurve. Ergebnis: wenige KB Code statt GLB-Datei, Maße sind direkt editierbar.
 * Ablauf:    1. Profil als Liste von (Radius, Höhe), von innen-unten über die Außenwand zum Rand und innen zurück:
 *               so entsteht eine Wand MIT Dicke und eine gerundete Lippe in einem Mesh.
 *            2. LatheGeometry(profil, segmente). Viele Segmente (96 bis 128) für glatte Silhouetten.
 *            3. Henkel: CatmullRomCurve3 durch wenige Punkte in der xz-Ebene, TubeGeometry darum, dann in z
 *               zusammendrücken (scale(1, 1, 0.5)): ovaler Querschnitt wie gezogener Ton. Beide Enden beginnen
 *               ein Stück IN der Wand, so sieht man die offenen Röhrenenden nie.
 *            4. Spiralrippen: je Rippe Punkte entlang der Innenwand (Radius aus dem Profil an dieser Höhe), mit
 *               wachsendem Winkel; TubeGeometry mit wenig Querschnitts-Segmenten.
 *            5. side: DoubleSide für Teile, in die man hineinsieht (Lathe erzeugt nur eine Seite je Fläche).
 * Herkunft:  myWebLib: clients/halde/scene.ts (Henkel, Rippen, Trichter) und clients/zirbn/scene.ts (Dose aus
 *            Profilen); dort mit Studio-Licht, Kamera-Fahrt und Etikett-Textur
 * Braucht:   three (geprüft mit 0.170, @types/three zum Bauen)
 * Starten:   npm i three @types/three
 *            tsc --target es2022 --module es2022 --moduleResolution bundler --lib es2022,dom --strict --skipLibCheck koerper-aus-drehprofilen-lathe-tube.ts
 *            Seite über einen lokalen Server öffnen, die `three` per Import-Map auflöst:
 *              <script type="importmap">{"imports":{"three":"./node_modules/three/build/three.module.js"}}</script>
 *              <script type="module" src="koerper-aus-drehprofilen-lathe-tube.js"></script>
 *            ?selftest führt die Prüfungen aus.
 * Geprüft:   ja, am 2026-12-02 mit tsc (Befehl oben) und Playwright/Chromium headless (WebGL über SwiftShader,
 *            ?selftest: keine NaN, Maße der Körper, Henkelenden in der Wand, alle drei Körper im Bild)
 */
import * as THREE from 'three';

const V = (r: number, y: number): THREE.Vector2 => new THREE.Vector2(r, y);

/** Henkel: glatte Schlaufe durch Punkte (x, y) in der xz-Ebene, ovaler Querschnitt. */
export function strap(pts: [number, number][], radius: number, material: THREE.Material): THREE.Mesh {
  const curve = new THREE.CatmullRomCurve3(pts.map(([x, y]) => new THREE.Vector3(x, y, 0)));
  const geo = new THREE.TubeGeometry(curve, 72, radius, 20, false);
  geo.scale(1, 1, 0.5); // flach gedrückt, quer zur Schlaufe
  return new THREE.Mesh(geo, material);
}

/** Tasse: Wand mit Dicke und Lippe, Boden, Henkel. Höhe ~0.8, Außenradius oben ~0.64. */
export function mug(material: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  // innen-unten → außen → Lippe → innen zurück nach unten
  g.add(new THREE.Mesh(new THREE.LatheGeometry([V(0, 0), V(0.46, 0), V(0.5, 0.03), V(0.61, 0.74), V(0.64, 0.77), V(0.6, 0.79), V(0.56, 0.76), V(0.46, 0.08), V(0, 0.08)], 120), material));
  g.add(strap(MUG_HANDLE, 0.05, material));
  return g;
}
export const MUG_HANDLE: [number, number][] = [[0.57, 0.62], [0.69, 0.67], [0.81, 0.62], [0.87, 0.46], [0.83, 0.3], [0.7, 0.2], [0.5, 0.19]];

/** Trichter mit Fuß, innen 12 Spiralrippen. */
export function funnel(material: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  g.add(new THREE.Mesh(new THREE.LatheGeometry([V(0, 0.16), V(0.3, 0.16), V(0.98, 0.98), V(1.06, 1), V(1.06, 1.05), V(0.98, 1.06), V(0.27, 0.22), V(0, 0.22)], 120), material));
  const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.58, 0.6, 0.07, 96), material);
  foot.position.y = 0.05;
  g.add(foot);
  const innerRadius = (y: number): number => 0.27 + 0.845 * (y - 0.22); // Innenwand: Gerade von (0.27, 0.22) nach (0.98, 1.06)
  for (let k = 0; k < 12; k++) {
    const a0 = (k / 12) * Math.PI * 2, pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 24; i++) {
      const t = i / 24, y = 0.3 + t * 0.7, a = a0 + t * 1.15, r = innerRadius(y) - 0.012; // knapp vor der Wand
      pts.push(new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r));
    }
    g.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 48, 0.016, 6, false), material));
  }
  return g;
}

/** Getränkedose: offener Zylinder als Mantel (für ein Etikett), Schulter, Deckel mit Bördelrand, gewölbter Boden. */
export function can(body: THREE.Material, metal: THREE.Material): THREE.Group {
  const R = 0.62, Y0 = -1, Y1 = 0.88, g = new THREE.Group();
  const mantle = new THREE.Mesh(new THREE.CylinderGeometry(R, R, Y1 - Y0, 128, 1, true), body);
  mantle.position.y = (Y0 + Y1) / 2;
  g.add(mantle);
  g.add(new THREE.Mesh(new THREE.LatheGeometry([V(R, Y1), V(0.612, 0.95), V(0.585, 1.01), V(0.545, 1.06), V(0.52, 1.085), V(0.515, 1.1)], 128), body));
  g.add(new THREE.Mesh(new THREE.LatheGeometry([V(0.515, 1.1), V(0.53, 1.105), V(0.538, 1.125), V(0.53, 1.145), V(0.512, 1.15), V(0.498, 1.138), V(0.49, 1.1), V(0.47, 1.085), V(0, 1.085)], 128), metal));
  g.add(new THREE.Mesh(new THREE.LatheGeometry([V(R, Y0), V(0.61, -1.05), V(0.57, -1.1), V(0.5, -1.14), V(0.47, -1.15), V(0.44, -1.13), V(0.36, -1.07), V(0, -1.03)], 128), metal));
  return g;
}

function assert(ok: boolean, what: string): void {
  if (!ok) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
  console.log(`ok: ${what}`);
}

if (typeof document !== 'undefined') {
  const test = new URLSearchParams(location.search).has('selftest');
  const W = 720, H = 360;
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: test });
  renderer.setPixelRatio(test ? 1 : Math.min(devicePixelRatio, 2));
  renderer.setSize(W, H);
  document.body.style.cssText = 'margin: 0; background: #e9e4dc';
  document.body.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#e9e4dc');
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8070, 1.2));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(2, 4, 3);
  scene.add(sun);
  const glaze = new THREE.MeshPhysicalMaterial({ color: '#2f5d62', roughness: 0.42, clearcoat: 1, clearcoatRoughness: 0.1, side: THREE.DoubleSide });
  const paint = new THREE.MeshStandardMaterial({ color: '#b5462e', metalness: 0.55, roughness: 0.34 });
  const metal = new THREE.MeshStandardMaterial({ color: '#d9dbdd', metalness: 1, roughness: 0.24 });

  const objects = [mug(glaze), funnel(glaze), can(paint, metal)];
  objects[0]!.position.set(-2.6, -0.4, 0);
  objects[1]!.position.set(0, -0.6, 0);
  objects[2]!.position.set(2.6, 0, 0);
  objects.forEach((o) => scene.add(o));
  const camera = new THREE.PerspectiveCamera(32, W / H, 0.1, 50);
  camera.position.set(0, 2.2, 8.5);
  camera.lookAt(0, 0.1, 0);

  if (test) {
    try {
      let nan = false;
      scene.traverse((o) => {
        const pos = (o as THREE.Mesh).geometry?.getAttribute('position');
        if (pos) for (let i = 0; i < pos.array.length; i++) if (!Number.isFinite(pos.array[i]!)) nan = true;
      });
      assert(!nan, 'keine NaN in den Geometrien');
      const size = (o: THREE.Object3D): THREE.Vector3 => new THREE.Box3().setFromObject(o).getSize(new THREE.Vector3());
      const m = size(mug(glaze)), c = size(can(paint, metal));
      console.log(`Tasse ${m.x.toFixed(2)} x ${m.y.toFixed(2)}, Dose ${c.x.toFixed(2)} x ${c.y.toFixed(2)}`);
      assert(Math.abs(m.y - 0.79) < 0.02 && m.x > 1.3, 'Tasse: Höhe aus dem Profil, Henkel steht seitlich ab');
      assert(Math.abs(c.y - 2.3) < 0.02 && Math.abs(c.x - 1.24) < 0.02, 'Dose: Höhe (Boden -1.15 bis Deckel 1.15) und Durchmesser');
      // Henkelenden liegen in der Wand: Außenradius der Tasse in Endhöhe (lineare Wand 0.5→0.61 auf 0.03→0.74).
      const outer = (y: number): number => 0.5 + ((y - 0.03) / 0.71) * 0.11;
      const ends = [MUG_HANDLE[0]!, MUG_HANDLE[MUG_HANDLE.length - 1]!];
      assert(ends.every(([r, y]) => r < outer(y)), 'Henkelenden beginnen innerhalb der Außenwand');
      renderer.render(scene, camera);
      const gl = renderer.getContext(), px = new Uint8Array(W * H * 4);
      gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const thirds = [0, 0, 0];
      for (let i = 0; i < W * H; i++) {
        const differs = Math.abs(px[i * 4]! - 0xe9) + Math.abs(px[i * 4 + 1]! - 0xe4) + Math.abs(px[i * 4 + 2]! - 0xdc) > 40;
        if (differs) thirds[Math.min(2, Math.floor(((i % W) / W) * 3))]!++;
      }
      console.log(`Pixel je Drittel: ${thirds.join(', ')}`);
      assert(thirds.every((n) => n > 3000), 'alle drei Körper sind im Bild');
      console.log('SELFTEST OK');
    } catch (e) {
      console.error(String(e));
      console.log('SELFTEST FAILED');
    }
  } else {
    renderer.setAnimationLoop((t) => {
      objects.forEach((o, i) => { o.rotation.y = t / 2000 + i; });
      renderer.render(scene, camera);
    });
  }
}
