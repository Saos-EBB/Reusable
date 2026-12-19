/*
 * Punktwolke mit runden Punkten in echter Weltgröße: Licht im View-Space, Tiefenabdunklung, Größenstreuung per Hash
 *
 * Wozu:      Eine Oberfläche als Punkte zeichnen (Scan-Look, Hologramm, "aus Punkten gebaut"). Standard-Punkte sind
 *            Quadrate in fester Pixelgröße: beim Zoomen schrumpfen sie nicht mit, und ohne Licht wirkt alles flach.
 *            Ein kleiner eigener Shader macht daraus runde Punkte, die wie Kügelchen in der Szene liegen.
 * Ablauf:    1. Größe: gl_PointSize = Durchmesser in Welt-Einheiten * projectionMatrix[1][1] * (Pufferhöhe / 2) / -z.
 *               Das ist genau die Projektion einer Strecke dieser Länge in Pixel (perspektivisch korrekt).
 *            2. Streuung: Hash aus der Position (fract(sin(dot(...)))) gibt je Punkt 0.8 bis 1.2 der Größe, ohne Attribut.
 *            3. Licht: Normale per normalMatrix in den View-Space. Licht dort fest = es bleibt stehen, wenn sich das
 *               Modell dreht (Studio-Licht). Hauptlicht, Fülllicht, Randlicht (Fresnel-artig an der Silhouette).
 *            4. Tiefe: Punkte hinter der Mitte des Modells dunkeln zur Hintergrundfarbe hin ab.
 *            5. Rund: im Fragment-Shader Abstand zu gl_PointCoord-Mitte, außerhalb discard, Rand weich (smoothstep);
 *               alphaToCoverage glättet die Kante ohne Sortierung und ohne transparentes Blending.
 * Herkunft:  eigenes Projekt (privat): src/ct/dots.ts (DOT_VERT, DOT_FRAG), Nutzung in src/ct/skull.ts
 * Braucht:   three (geprüft mit 0.170, @types/three zum Bauen). Verteilen der Punkte auf einem Mesh: Eintrag
 *            algorithmen/zufall-prozedural/punkte-gleichmaessig-streuen; hier eine Fibonacci-Kugel.
 * Starten:   npm i three @types/three
 *            tsc --target es2022 --module es2022 --moduleResolution bundler --lib es2022,dom --strict --skipLibCheck runde-punkte-in-weltgroesse.ts
 *            Seite über einen lokalen Server öffnen, die `three` per Import-Map auflöst:
 *              <script type="importmap">{"imports":{"three":"./node_modules/three/build/three.module.js"}}</script>
 *              <script type="module" src="runde-punkte-in-weltgroesse.js"></script>
 *            (oder mit einem Bundler bauen). ?selftest führt die Prüfungen aus.
 * Geprüft:   ja, am 2026-12-02 mit tsc (Befehl oben) und Playwright/Chromium headless (WebGL über SwiftShader,
 *            ?selftest: Punktdurchmesser halbiert sich bei doppeltem Abstand, Lichtseite heller als Schattenseite)
 */
import * as THREE from 'three';

const DOT_VERT = /* glsl */ `
uniform float uSize;   // Durchmesser in Welt-Einheiten
uniform float uScale;  // Höhe des Zeichenpuffers / 2 (in Pixeln)
attribute vec3 tint;
varying vec3 vColor;
const vec3 KEY = vec3(-0.479, 0.622, 0.619);  // oben links vorn (normiert)
const vec3 FILL = vec3(0.744, -0.248, 0.620); // schwach von rechts unten
float dotLight(vec3 n, vec3 mv) {
  float key = max(dot(n, KEY), 0.0);
  float fill = max(dot(n, FILL), 0.0);
  float rim = pow(1.0 - abs(dot(n, normalize(-mv))), 3.0); // hell, wo die Fläche vom Blick wegkippt
  return 0.14 + 0.82 * pow(key, 1.15) + 0.14 * fill + 0.26 * rim;
}
float dotDepth(float z) {
  float centre = (modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0)).z;
  return mix(1.0, 0.42, smoothstep(-0.7, 1.0, centre - z)); // hinter der Mitte bis auf 42 %
}
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vec3 n = normalize(normalMatrix * normal);
  vColor = tint * dotLight(n, mv.xyz) * dotDepth(mv.z);
  float h = fract(sin(dot(position, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
  gl_PointSize = uSize * (0.8 + 0.4 * h) * projectionMatrix[1][1] * uScale / -mv.z;
  gl_Position = projectionMatrix * mv;
}`;

const DOT_FRAG = /* glsl */ `
varying vec3 vColor;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0;
  if (r > 1.0) discard;
  gl_FragColor = vec4(vColor, 1.0 - smoothstep(0.6, 1.0, r));
  #include <colorspace_fragment>
}`;

export interface DotCloud {
  points: THREE.Points;
  /** Nach jedem Resize aufrufen: Höhe des Zeichenpuffers in Pixeln (renderer.getDrawingBufferSize). */
  setBufferHeight(px: number): void;
}

/** positions/normals: je 3 Werte pro Punkt. `size`: Durchmesser in Welt-Einheiten (etwa 0.8 x Punktabstand). */
export function createDotCloud(positions: Float32Array, normals: Float32Array, size: number, color = new THREE.Color('#8fb8ff'), sizeJitter = true): DotCloud {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  const tint = new Float32Array(positions.length);
  for (let i = 0; i < tint.length; i += 3) color.toArray(tint, i);
  g.setAttribute('tint', new THREE.BufferAttribute(tint, 3));
  const uScale = { value: 300 };
  const material = new THREE.ShaderMaterial({
    uniforms: { uSize: { value: size }, uScale },
    vertexShader: sizeJitter ? DOT_VERT : DOT_VERT.replace('(0.8 + 0.4 * h)', '1.0'),
    fragmentShader: DOT_FRAG,
    alphaToCoverage: true, // braucht einen Renderer mit antialias: true; sonst harte Kante, aber kein Fehler
  });
  return { points: new THREE.Points(g, material), setBufferHeight: (px) => { uScale.value = px / 2; } };
}

// --- Demo ----------------------------------------------------------------------------------------------
function fibonacciSphere(n: number, radius: number): { pos: Float32Array; nrm: Float32Array } {
  const pos = new Float32Array(n * 3), nrm = new Float32Array(n * 3), golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * (i + 0.5)) / n, r = Math.sqrt(1 - y * y), a = i * golden;
    nrm.set([Math.cos(a) * r, y, Math.sin(a) * r], i * 3);
    pos.set([Math.cos(a) * r * radius, y * radius, Math.sin(a) * r * radius], i * 3);
  }
  return { pos, nrm };
}

function assert(ok: boolean, what: string): void {
  if (!ok) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
  console.log(`ok: ${what}`);
}

if (typeof document !== 'undefined') {
  const test = new URLSearchParams(location.search).has('selftest');
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: test });
  const W = 480, H = 480;
  renderer.setPixelRatio(test ? 1 : Math.min(devicePixelRatio, 2));
  renderer.setSize(W, H);
  document.body.style.cssText = 'margin: 0; background: #05070c';
  document.body.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#05070c');
  const camera = new THREE.PerspectiveCamera(40, W / H, 0.1, 100);
  const buffer = new THREE.Vector2();
  const height = (): number => renderer.getDrawingBufferSize(buffer).y;

  const { pos, nrm } = fibonacciSphere(3000, 1);
  const cloud = createDotCloud(pos, nrm, 0.045);
  cloud.setBufferHeight(height());
  scene.add(cloud.points);

  if (test) {
    try {
      const gl = renderer.getContext(), px = new Uint8Array(W * H * 4);
      const read = (): Uint8Array => { gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px); return px; };
      // 1. Ein einzelner Punkt ohne Streuung: Durchmesser in Pixeln bei Abstand 4 und 8.
      cloud.points.visible = false;
      const one = createDotCloud(new Float32Array([0, 0, 0]), new Float32Array([0, 0, 1]), 0.5, new THREE.Color('#ffffff'), false);
      one.setBufferHeight(height());
      scene.add(one.points);
      const width = (dist: number): number => {
        camera.position.set(0, 0, dist); camera.lookAt(0, 0, 0);
        renderer.render(scene, camera);
        const p = read(), row = H / 2;
        let n = 0;
        for (let x = 0; x < W; x++) if (p[(row * W + x) * 4]! > 5) n++; // niedrige Schwelle: der weiche Rand zählt mit
        return n;
      };
      const near = width(4), far = width(8);
      // Erwartet: 0.5 * cot(20°) * 240 / 4 ≈ 82 px
      const expected = 0.5 / Math.tan(THREE.MathUtils.degToRad(20)) * (H / 2) / 4;
      console.log(`Punkt: ${near} px bei Abstand 4, ${far} px bei 8, erwartet ${expected.toFixed(1)}`);
      // Der weiche Rand (alpha < ~0.2) fällt bei alphaToCoverage ganz weg: sichtbar sind etwa 85 bis 100 %.
      assert(near > 0.8 * expected && near <= expected + 2, 'Durchmesser entspricht der Weltgröße');
      assert(Math.abs(near / far - 2) < 0.15, 'doppelter Abstand, halber Durchmesser');
      scene.remove(one.points);

      // 2. Kugel: oben links (Hauptlicht) heller als unten rechts.
      cloud.points.visible = true;
      camera.position.set(0, 0, 4); camera.lookAt(0, 0, 0);
      renderer.render(scene, camera);
      const p = read();
      const lum = (x0: number, y0: number): number => { // Mittel der hellsten Pixel in einem Feld (readPixels: y von unten)
        const v: number[] = [];
        // Rotkanal: der Blaukanal der Farbe ist schon voll und würde auf der Lichtseite bei 255 abschneiden.
        for (let y = y0; y < y0 + 40; y++) for (let x = x0; x < x0 + 40; x++) v.push(p[(y * W + x) * 4]!);
        v.sort((a, b) => b - a);
        return v.slice(0, 80).reduce((a, b) => a + b, 0) / 80;
      };
      const lit = lum(170, 270), shade = lum(270, 170);
      console.log(`Helligkeit Lichtseite ${lit.toFixed(0)}, Schattenseite ${shade.toFixed(0)}`);
      assert(lit > shade * 1.15, 'Licht im View-Space: Lichtseite heller'); // in sRGB gemessen, daher flacher als linear
      console.log('SELFTEST OK');
    } catch (e) {
      console.error(String(e));
      console.log('SELFTEST FAILED');
    }
  } else {
    camera.position.set(0, 0, 4);
    const clock = new THREE.Clock();
    renderer.setAnimationLoop(() => {
      cloud.points.rotation.y += clock.getDelta() * 0.4; // das Licht bleibt stehen, die Kugel dreht sich darunter
      renderer.render(scene, camera);
    });
  }
}
