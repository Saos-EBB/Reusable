/*
 * Punktwolke aufschneiden und Teile herausziehen: Schnitt per Uniform, unsichtbarer Tiefen-Okkluder, der mitwandert
 *
 * Wozu:      Ein Modell aus Punkten (Scan-Look, Röntgen, Explosionszeichnung) ist durchsichtig: durch die Lücken der
 *            Vorderseite sieht man die Punkte der Rückseite, alles wird zu Rauschen. Ein Mesh, das NUR in den
 *            Tiefenpuffer schreibt, verdeckt die Rückseite. Dazu: ein Schnitt, der per Uniform wandert (Innenseite
 *            wird dann beleuchtet), und Teile, die sich herausziehen lassen, ohne eine unsichtbare Wand zu hinterlassen.
 * Ablauf:    1. Okkluder: dasselbe Mesh mit ShaderMaterial, colorWrite: false (schreibt nur Tiefe), renderOrder -1
 *               (zuerst gezeichnet), polygonOffset (Faktor 2, Einheiten 4) schiebt seine Tiefe minimal nach hinten,
 *               damit die Punkte AUF der Fläche nicht mit ihr flackern (z-fighting), die Rückseite aber verdeckt bleibt.
 *            2. Schnitt: uCut im Vertex-Shader als Abstand zur Ebene durchreichen, im Fragment-Shader discard. Punkte
 *               UND Okkluder bekommen dasselbe Uniform-Objekt, sonst verdeckt der Okkluder hinter dem Schnitt weiter.
 *            3. Innenseite: zeigt die Normale vom Betrachter weg (dot(n, mv) > 0), sieht man die Wand von innen durch
 *               den Schnitt. Normale umdrehen, dann wird sie beleuchtet statt schwarz.
 *            4. Teile: Region je Vertex als Attribut, Versatz je Region als uniform vec3[]. Punkte und Okkluder
 *               lesen DASSELBE Array, also wandert die Tiefe mit dem Teil mit.
 * Herkunft:  eigenes Projekt (privat): src/ct/skull.ts (Schnitt, Okkluder, Innenseite) und src/ct/brain.ts (Okkluder folgt den Versätzen)
 * Braucht:   three (geprüft mit 0.170, @types/three zum Bauen). Runde Punkte in Weltgröße mit Licht: Eintrag
 *            gamedev/partikel-shader/runde-punkte-in-weltgroesse; Punkte auf einem Mesh verteilen:
 *            algorithmen/zufall-prozedural/punkte-gleichmaessig-streuen.
 * Starten:   npm i three @types/three
 *            tsc --target es2022 --module es2022 --moduleResolution bundler --lib es2022,dom --strict --skipLibCheck punktwolke-schnitt-und-tiefen-okkluder.ts
 *            Seite über einen lokalen Server öffnen, die `three` per Import-Map auflöst:
 *              <script type="importmap">{"imports":{"three":"./node_modules/three/build/three.module.js"}}</script>
 *              <script type="module" src="punktwolke-schnitt-und-tiefen-okkluder.js"></script>
 *            ?selftest führt die Prüfungen aus.
 * Geprüft:   ja, am 2026-12-02 mit tsc (Befehl oben) und Playwright/Chromium headless (WebGL über SwiftShader,
 *            ?selftest: Okkluder verdeckt die Rückseite, Schnitt leert eine Hälfte, Innenseite beleuchtet,
 *            mitwandernder Okkluder gibt die freie Stelle frei)
 */
import * as THREE from 'three';

const MAX_PARTS = 4;

const DOTS_VERT = /* glsl */ `
uniform float uCut;        // behalten wird position.x >= uCut
uniform float uPx;         // Punktgröße in Pixeln (hier fest; Weltgröße siehe runde-punkte-in-weltgroesse)
uniform float uInsideLit;  // 1 = Innenseite beleuchten
uniform vec3 uOff[${MAX_PARTS}];
attribute float region;
varying float vKeep;
varying float vLight;
void main() {
  vKeep = position.x - uCut;                     // vor dem Versatz: der Schnitt gehört zum Modell, nicht zur Welt
  vec4 mv = modelViewMatrix * vec4(position + uOff[int(region + 0.5)], 1.0);
  vec3 n = normalize(normalMatrix * normal);
  if (uInsideLit > 0.5 && dot(n, mv.xyz) > 0.0) n = -n; // von innen gesehen
  vLight = 0.15 + 0.85 * max(dot(n, normalize(vec3(-0.4, 0.6, 0.7))), 0.0);
  gl_PointSize = uPx;
  gl_Position = projectionMatrix * mv;
}`;
const DOTS_FRAG = /* glsl */ `
varying float vKeep;
varying float vLight;
void main() {
  if (vKeep < 0.0) discard;
  if (length(gl_PointCoord - 0.5) > 0.5) discard;
  gl_FragColor = vec4(vec3(0.55, 0.75, 1.0) * vLight, 1.0);
}`;
const OCC_VERT = /* glsl */ `
uniform float uCut;
uniform vec3 uOff[${MAX_PARTS}];
attribute float region;
varying float vKeep;
void main() {
  vKeep = position.x - uCut;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position + uOff[int(region + 0.5)], 1.0);
}`;
const OCC_FRAG = /* glsl */ `
varying float vKeep;
void main() {
  if (vKeep < 0.0) discard;
  gl_FragColor = vec4(0.0); // wird wegen colorWrite: false nie geschrieben
}`;

export interface CutModel {
  group: THREE.Group;
  setCut(x: number | null): void;
  setOffset(part: number, v: THREE.Vector3): void;
  dotsMaterial: THREE.ShaderMaterial;
  occluder: THREE.Mesh;
}

/**
 * `mesh`: nicht indiziertes Dreiecksnetz mit Attribut `region` (je Dreieck gleich, sonst reißt es).
 * `dots`: Punkte auf diesem Netz mit position, normal, region.
 */
export function createCutModel(mesh: THREE.BufferGeometry, dots: THREE.BufferGeometry, px: number): CutModel {
  // Geteilte Uniform-OBJEKTE: ein Wert ändern ändert ihn in beiden Materialien.
  const uCut = { value: -1e9 };
  const uOff = { value: Array.from({ length: MAX_PARTS }, () => new THREE.Vector3()) };
  const dotsMaterial = new THREE.ShaderMaterial({
    uniforms: { uCut, uOff, uPx: { value: px }, uInsideLit: { value: 1 } },
    vertexShader: DOTS_VERT, fragmentShader: DOTS_FRAG,
  });
  const occluder = new THREE.Mesh(mesh, new THREE.ShaderMaterial({
    uniforms: { uCut, uOff }, vertexShader: OCC_VERT, fragmentShader: OCC_FRAG,
    colorWrite: false, side: THREE.DoubleSide, // DoubleSide: auch durch den Schnitt gesehen verdeckt die Wand
    polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 4,
  }));
  occluder.renderOrder = -1;
  const group = new THREE.Group();
  group.add(occluder, new THREE.Points(dots, dotsMaterial));
  return {
    group, dotsMaterial, occluder,
    setCut: (x) => { uCut.value = x ?? -1e9; },
    setOffset: (part, v) => { uOff.value[part]!.copy(v); },
  };
}

// --- Demo-Modell: Kugel, oberes Drittel als eigenes Teil; Punkte auf den Dreiecken (liegen exakt in der Fläche) ---
export function demoGeometry(): { mesh: THREE.BufferGeometry; dots: THREE.BufferGeometry } {
  const mesh = new THREE.IcosahedronGeometry(1, 6); // Polyeder-Geometrien sind schon nicht indiziert
  const pos = mesh.getAttribute('position');
  const triCount = pos.count / 3;
  const region = new Float32Array(pos.count);
  const P: number[] = [], N: number[] = [], R: number[] = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3(), p = new THREE.Vector3();
  for (let t = 0; t < triCount; t++) {
    a.fromBufferAttribute(pos, t * 3); b.fromBufferAttribute(pos, t * 3 + 1); c.fromBufferAttribute(pos, t * 3 + 2);
    const r = (a.y + b.y + c.y) / 3 > 0.45 ? 1 : 0; // Region je Dreieck
    region.fill(r, t * 3, t * 3 + 3);
    n.subVectors(b, a).cross(c.clone().sub(a)).normalize();
    p.copy(a).add(b).add(c).divideScalar(3); // ein Punkt je Dreieck, in der Mitte
    P.push(p.x, p.y, p.z); N.push(n.x, n.y, n.z); R.push(r);
  }
  mesh.setAttribute('region', new THREE.BufferAttribute(region, 1));
  const dots = new THREE.BufferGeometry();
  dots.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  dots.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  dots.setAttribute('region', new THREE.Float32BufferAttribute(R, 1));
  return { mesh, dots };
}

function assert(ok: boolean, what: string): void {
  if (!ok) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
  console.log(`ok: ${what}`);
}

if (typeof document !== 'undefined') {
  const test = new URLSearchParams(location.search).has('selftest');
  const W = 400, H = 400;
  const renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: test });
  renderer.setPixelRatio(1);
  renderer.setSize(W, H);
  document.body.style.cssText = 'margin: 0; background: #000';
  document.body.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, W / H, 0.1, 50);
  const { mesh, dots } = demoGeometry();
  const model = createCutModel(mesh, dots, 3);
  scene.add(model.group);
  const look = (x: number, y: number, z: number): void => { camera.position.set(x, y, z); camera.lookAt(0, 0, 0); };

  if (test) {
    try {
      const gl = renderer.getContext(), px = new Uint8Array(W * H * 4);
      // Summe der Helligkeit (Rot) in einem Rechteck; readPixels zählt y von unten.
      const sum = (x0: number, y0: number, x1: number, y1: number): number => {
        renderer.render(scene, camera);
        gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
        let s = 0;
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) s += px[(y * W + x) * 4]!;
        return s;
      };
      const all = (): number => sum(0, 0, W, H);
      look(0, 0, 4);

      // 1. Okkluder verdeckt die Rückseite; mit polygonOffset bleibt die Vorderseite ganz sichtbar.
      const withOcc = all();
      model.occluder.visible = false;
      const without = all();
      model.occluder.visible = true;
      (model.occluder.material as THREE.ShaderMaterial).polygonOffset = false;
      const noOffset = all();
      (model.occluder.material as THREE.ShaderMaterial).polygonOffset = true;
      console.log(`Helligkeit: mit Okkluder ${withOcc}, ohne ${without}, ohne polygonOffset ${noOffset}`);
      assert(without > withOcc * 1.15, 'ohne Okkluder scheint die Rückseite durch');
      assert(noOffset < withOcc * 0.9, 'ohne polygonOffset verschluckt der Okkluder Punkte der Vorderseite');

      // 2. Schnitt bei x = 0: linke Bildhälfte leer.
      model.setCut(0);
      assert(sum(0, 0, W / 2 - 4, H) === 0, 'Schnitt: links nichts mehr');
      assert(sum(W / 2 + 4, 0, W, H) > 0, 'Schnitt: rechts bleibt');

      // 3. Von links-vorn durch den Schnitt auf die Innenwand schauen: mit Umdrehen der Normale heller.
      look(-3.2, 0.6, 2.2);
      const inside = all();
      model.dotsMaterial.uniforms.uInsideLit!.value = 0;
      const insideDark = all();
      model.dotsMaterial.uniforms.uInsideLit!.value = 1;
      console.log(`Innenseite: beleuchtet ${inside}, ohne Umdrehen ${insideDark}`);
      assert(inside > insideDark * 1.3, 'Innenseite wird beleuchtet');
      model.setCut(null);

      // 4. Kappe zur Seite ziehen und von schräg oben schauen: folgt der Okkluder, sieht man in die offene Kugel.
      // Die Punkte der Kappe sind in beiden Fällen gleich, Unterschiede kommen also nur von der Verdeckung.
      look(0, 3.2, 2.2);
      model.setOffset(1, new THREE.Vector3(1.6, 0.6, 0));
      const follows = all();
      // Gegenprobe: Okkluder mit eigenen Versätzen (alle 0), er bleibt also stehen. Achtung: material.clone()
      // reicht dafür nicht, es kopiert ein Array-Uniform nur flach, die Vector3 darin bleiben geteilt.
      const shared = model.occluder.material as THREE.ShaderMaterial;
      const own = shared.clone();
      own.uniforms.uOff = { value: Array.from({ length: MAX_PARTS }, () => new THREE.Vector3()) };
      model.occluder.material = own;
      const stays = all();
      model.occluder.material = shared;
      console.log(`Kappe draußen: Okkluder folgt ${follows}, bleibt stehen ${stays}`);
      assert(follows > stays * 1.2, 'mitwandernder Okkluder hinterlässt keine unsichtbare Wand');
      console.log('SELFTEST OK');
    } catch (e) {
      console.error(String(e));
      console.log('SELFTEST FAILED');
    }
  } else {
    look(-2.6, 1.2, 3);
    const clock = new THREE.Clock();
    renderer.setAnimationLoop(() => {
      const t = clock.getElapsedTime();
      model.setCut(Math.sin(t * 0.6) * 0.9);                              // Schnitt wandert hin und her
      model.setOffset(1, new THREE.Vector3(0, 0.6 * Math.max(0, Math.sin(t * 0.4)), 0)); // Kappe hebt sich
      renderer.render(scene, camera);
    });
  }
}
