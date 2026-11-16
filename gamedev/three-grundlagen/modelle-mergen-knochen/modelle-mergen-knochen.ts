/*
 * Figuren aus Primitiven als ein SkinnedMesh pro Material, Ausrüstung an Bones ins Körper-Mesh gemergt
 *
 * Wozu:      Eine Figur aus 15 Boxen und Zylindern als 15 einzelne Meshes kostet 15 Draw Calls, bei 200 Gegnern 3000.
 *            Hier werden alle Teile einer Figur zu EINER Geometrie je Material verschmolzen und starr an Knochen
 *            gebunden. Die Figur bleibt animierbar, kostet aber nur so viele Draw Calls, wie sie Materialien hat.
 *            Ausrüstung wird genauso ins Körper-Mesh gemergt und kostet nichts zusätzlich.
 * Ablauf:    1. Geometrien der Bauteile über einen Schlüssel aus ihren Maßen memoisieren (alle Figuren teilen sie).
 *            2. Gelenke als Bone-Baum anlegen. Jedes Bauteil merkt sich: Knochen, Geometrie, Lage im Knochen, Farbe.
 *            3. Bake: jedes Bauteil in die Bind-Lage transformieren, Vertex-Farbe, Knochenindex (Gewicht 1) und ein
 *               Leucht-Attribut anhängen, je Material mit mergeGeometries verschmelzen.
 *            4. Ein SkinnedMesh je Material an dasselbe Skelett binden.
 *            5. Animieren heißt nur noch: Knochen drehen. Schnittstelle nach außen: { root, update(dt, anim) }.
 *            6. Ausrüstung = weitere Bauteile an vorhandenen Knochen, bewegte Gruppen bekommen einen eigenen Knochen;
 *               danach neu backen.
 * Herkunft:  AoeGrinder: src/models/creatures.ts (Schnittstelle, Geometrie-Cache), src/models/partKit.ts (Teile an Bones),
 *            src/models/gearParts.ts (Kopfkommentar), src/models/strichKit.ts (Vertex-Farben), src/toon.ts (Rand im Shader)
 * Braucht:   three 0.170 (npm i three @types/three), esbuild zum Bündeln. Geprüft mit TypeScript 6, Chromium (Playwright).
 * Starten:   npx esbuild modelle-mergen-knochen.ts --bundle --format=esm --outfile=modelle-mergen-knochen.js
 *            dann in einer HTML-Seite: <script type="module" src="modelle-mergen-knochen.js"></script>
 * Geprüft:   ja, am 2026-11-16 mit tsc --noEmit --strict, esbuild-Bundle und Playwright/Chromium headless (SwiftShader):
 *            Demo zählt 2 Draw Calls für die Figur vor und nach dem Anlegen von Ausrüstung, ohne Konsolenfehler
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// ---------- 1. Geometrie-Cache ----------
// Gleiche Maße = dasselbe Geometrie-Objekt. Die gecachten Geometrien sind nur Vorlagen: beim Backen werden sie kopiert.
// Deshalb darf niemand sie verändern oder dispose() darauf aufrufen.
const cache = new Map<string, THREE.BufferGeometry>();
function memo(key: string, make: () => THREE.BufferGeometry) {
  let g = cache.get(key);
  if (!g) { g = make(); cache.set(key, g); }
  return g;
}
const Box = (w: number, h: number, d: number) => memo(`b${w},${h},${d}`, () => new THREE.BoxGeometry(w, h, d));
const Cyl = (r1: number, r2: number, h: number) => memo(`c${r1},${r2},${h}`, () => new THREE.CylinderGeometry(r1, r2, h, 6));
const Ball = (r: number) => memo(`s${r}`, () => new THREE.SphereGeometry(r, 8, 6));

// ---------- Material ----------
// EIN Material für beleuchtete und leuchtende Teile. Ob ein Teil leuchtet, steht im Vertex-Attribut aGlow.
// Ein eigenes Leucht-Material wäre ein zweites Mesh und damit ein weiterer Draw Call je Figur.
// Die Kontur entsteht im Shader als dunkler Rand, wo die Fläche fast seitlich zur Kamera steht (Fresnel).
// Die übliche Alternative "Inverted Hull" zeichnet jede Figur ein zweites Mal und verdoppelt die Draw Calls.
const gradient = new THREE.DataTexture(new Uint8Array([80, 80, 80, 255, 170, 170, 170, 255, 255, 255, 255, 255]), 3, 1);
gradient.minFilter = gradient.magFilter = THREE.NearestFilter;   // Nearest = harte Stufen statt weichem Verlauf
gradient.needsUpdate = true;

function bodyMaterial() {
  const m = new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: gradient });
  m.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', 'attribute float aGlow;\nvarying float vGlow;\n#include <common>')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = aGlow;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', 'varying float vGlow;\n#include <common>')
      .replace('#include <opaque_fragment>', /* glsl */`
        float rim = 1.0 - clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0);
        outgoingLight = mix(outgoingLight, vec3(0.05, 0.04, 0.03), step(0.62, rim) * 0.85 * (1.0 - vGlow));
        // Leuchtteile: unbeleuchtete Farbe, über 1 verstärkt, damit ein Bloom-Pass sie erfasst.
        outgoingLight = mix(outgoingLight, vColor.rgb * 2.5, vGlow);
        #include <opaque_fragment>`);
  };
  // Pflicht bei onBeforeCompile: three.js erkennt gleiche Shader am Cache-Schlüssel. Ohne eigenen Schlüssel kann ein
  // normales MeshToonMaterial das veränderte Programm bekommen oder umgekehrt.
  m.customProgramCacheKey = () => 'body-rim-glow';
  return m;
}
// Geteilt von allen Figuren: gleiche Materialien lassen den Renderer weniger Zustand wechseln.
const BODY_MAT = bodyMaterial();
const GLASS_MAT = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.45, depthWrite: false });

// ---------- 2. Bauteile ----------
type Piece = {
  bone: THREE.Bone;
  geo: THREE.BufferGeometry;
  m: THREE.Matrix4;            // Lage des Teils im Koordinatensystem seines Knochens
  color: THREE.Color;
  glow: boolean;
  glass: boolean;              // durchsichtig: braucht ein eigenes Material, also ein eigenes Mesh
};
type Anim = { state: 'idle' | 'run' | 'dead'; speed?: number };

export class Figure {
  readonly root = new THREE.Group();
  readonly bones: Record<string, THREE.Bone> = {};
  meshes: THREE.SkinnedMesh[] = [];
  private readonly pieces: Piece[] = [];
  private readonly boneList: THREE.Bone[] = [];
  private readonly spinners: THREE.Bone[] = [];
  private t = 0;
  private fall = 0;

  // Knochen = Gelenk. Position relativ zum Eltern-Knochen, wie bei verschachtelten Gruppen.
  bone(name: string, parent: string | null, x: number, y: number, z: number): THREE.Bone {
    const b = new THREE.Bone();
    b.name = name;
    b.position.set(x, y, z);
    (parent ? this.bones[parent] : this.root).add(b);
    this.bones[name] = b;
    this.boneList.push(b);
    return b;
  }

  part(bone: string, geo: THREE.BufferGeometry, color: number, x = 0, y = 0, z = 0, opts: { glow?: boolean; glass?: boolean } = {}) {
    this.pieces.push({ bone: this.bones[bone], geo, m: new THREE.Matrix4().makeTranslation(x, y, z), color: new THREE.Color(color), glow: !!opts.glow, glass: !!opts.glass });
  }

  // Bewegte Ausrüstung (kreisende Kugel, wehender Umhang) bekommt einen EIGENEN Knochen unter dem tragenden Knochen.
  // Teile ohne eigene Bewegung hängen direkt am vorhandenen Knochen und brauchen keinen.
  spinner(name: string, parent: string, x: number, y: number, z: number) {
    this.spinners.push(this.bone(name, parent, x, y, z));
  }

  // ---------- 3./4. Backen ----------
  // Muss in der Bind-Lage laufen: alle Knochen in Grundstellung, root ohne Drehung. Nach jeder Änderung an den Teilen neu aufrufen.
  build() {
    for (const mesh of this.meshes) { this.root.remove(mesh); mesh.geometry.dispose(); mesh.skeleton.dispose(); }
    this.root.updateMatrixWorld(true);
    const toRoot = this.root.matrixWorld.clone().invert();
    const groups = new Map<THREE.Material, THREE.BufferGeometry[]>();
    const world = new THREE.Matrix4();

    for (const p of this.pieces) {
      // Kopie ohne Index und ohne UV: mergeGeometries verlangt, dass ALLE Teile dieselben Attribute haben
      // und entweder alle einen Index haben oder keins.
      const g = p.geo.index ? p.geo.toNonIndexed() : p.geo.clone();
      g.deleteAttribute('uv');
      // Vertex in den Raum der Figur bringen: Lage im Knochen, dann Knochen in Bind-Lage.
      g.applyMatrix4(world.copy(toRoot).multiply(p.bone.matrixWorld).multiply(p.m));
      const n = g.attributes.position.count;
      const color = new Float32Array(n * 3), skinIndex = new Uint16Array(n * 4), skinWeight = new Float32Array(n * 4), glow = new Float32Array(n);
      const boneIndex = this.boneList.indexOf(p.bone);
      for (let i = 0; i < n; i++) {
        color.set([p.color.r, p.color.g, p.color.b], i * 3);
        // Starr gebunden: jeder Vertex folgt genau einem Knochen mit Gewicht 1. Das reicht für kantige Figuren
        // und ist der Grund, warum die Gelenke wie bei einer Gliederpuppe aussehen.
        skinIndex[i * 4] = boneIndex;
        skinWeight[i * 4] = 1;
        glow[i] = p.glow ? 1 : 0;
      }
      g.setAttribute('color', new THREE.BufferAttribute(color, 3));
      g.setAttribute('skinIndex', new THREE.BufferAttribute(skinIndex, 4));
      g.setAttribute('skinWeight', new THREE.BufferAttribute(skinWeight, 4));
      g.setAttribute('aGlow', new THREE.BufferAttribute(glow, 1));
      const mat = p.glass ? GLASS_MAT : BODY_MAT;
      if (!groups.has(mat)) groups.set(mat, []);
      groups.get(mat)!.push(g);
    }

    // Ein Skelett für alle Meshes der Figur. Der Konstruktor berechnet die Bind-Matrizen aus der jetzigen Lage der Knochen.
    const skeleton = new THREE.Skeleton(this.boneList);
    this.meshes = [...groups].map(([mat, geos]) => {
      const merged = mergeGeometries(geos);
      for (const g of geos) g.dispose();          // die Einzelkopien werden nicht mehr gebraucht
      const mesh = new THREE.SkinnedMesh(merged, mat);
      this.root.add(mesh);
      mesh.bind(skeleton, new THREE.Matrix4());   // Bind-Matrix = Einheit: die Vertices liegen schon im Raum der Figur
      return mesh;
    });
  }

  // ---------- 5. Einheitliche Schnittstelle: das Spiel kennt nur root und update ----------
  update(dt: number, anim: Anim) {
    this.t += dt * (anim.speed ?? 1);
    const swing = anim.state === 'run' ? Math.sin(this.t * 9) * 0.7 : 0;
    const b = this.bones;
    b.legL.rotation.x = swing;
    b.legR.rotation.x = -swing;
    b.armL.rotation.x = -swing * 0.8;
    b.armR.rotation.x = swing * 0.8;
    b.spine.scale.y = anim.state === 'idle' ? 1 + Math.sin(this.t * 2) * 0.02 : 1;   // atmen
    this.fall = anim.state === 'dead' ? Math.min(1, this.fall + dt * 2.5) : 0;
    b.hips.rotation.x = -this.fall * Math.PI / 2;                                    // umfallen
    for (const s of this.spinners) s.rotation.y += dt * 3;
  }

  get pieceCount() { return this.pieces.length; }
  get boneCount() { return this.boneList.length; }
}

// Eine Figur aus Primitiven. Alle Maße in Metern, Boden bei y = 0.
export function createGoblin(skin = 0x6f9a4a): Figure {
  const f = new Figure();
  f.bone('hips', null, 0, 0.75, 0);
  f.bone('spine', 'hips', 0, 0.05, 0);
  f.bone('head', 'spine', 0, 0.55, 0);
  f.bone('armL', 'spine', -0.32, 0.45, 0);
  f.bone('armR', 'spine', 0.32, 0.45, 0);
  f.bone('legL', 'hips', -0.14, 0, 0);
  f.bone('legR', 'hips', 0.14, 0, 0);

  f.part('hips', Box(0.42, 0.18, 0.26), 0x4a3a2a);
  f.part('spine', Box(0.5, 0.5, 0.3), 0x7a5a36, 0, 0.27, 0);
  f.part('head', Ball(0.2), skin, 0, 0.2, 0);
  f.part('head', Ball(0.035), 0xffe060, -0.08, 0.23, 0.17, { glow: true });   // Augen leuchten über aGlow
  f.part('head', Ball(0.035), 0xffe060, 0.08, 0.23, 0.17, { glow: true });
  // Arme und Beine hängen vom Gelenk nach unten: Geometrie um die halbe Länge nach unten versetzt,
  // damit die Drehung um den Knochen-Ursprung an der Schulter bzw. Hüfte ansetzt.
  for (const side of ['L', 'R']) {
    f.part('arm' + side, Cyl(0.07, 0.055, 0.5), skin, 0, -0.25, 0);
    f.part('leg' + side, Cyl(0.09, 0.07, 0.7), 0x4a3a2a, 0, -0.35, 0);
    f.part('leg' + side, Box(0.14, 0.08, 0.24), 0x2a2018, 0, -0.71, 0.04);
  }
  f.build();
  return f;
}

// 6. Ausrüstung: weitere Bauteile an vorhandenen Knochen, dann neu backen.
export function equip(f: Figure) {
  f.part('head', Cyl(0.02, 0.2, 0.3), 0x8a2a2a, 0, 0.5, 0);                    // Hut: starr am Kopfknochen
  f.part('armR', Cyl(0.02, 0.02, 0.9), 0x5a4026, 0, -0.5, 0.25);               // Stab in der Hand
  f.spinner('orb', 'armR', 0, -0.5, 0.25);                                     // kreist um den Stab: eigener Knochen
  f.part('orb', Ball(0.06), 0x66ccff, 0.18, 0.45, 0, { glow: true });
  f.part('orb', Ball(0.11), 0xaaddff, 0.18, 0.45, 0, { glass: true });         // Glashülle: zweites Material
  f.build();
}

// ---------------------------------------------------------------- Demo
function assert(ok: boolean, msg: string) { if (!ok) throw new Error('Assertion: ' + msg); }

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
document.body.prepend(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x232a33);
scene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 1.2));
const sun = new THREE.DirectionalLight(0xffffff, 2);
sun.position.set(2, 4, 3);
scene.add(sun);
const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 50);
camera.position.set(0, 1.2, 5);
camera.lookAt(0, 0.9, 0);

assert(Box(1, 2, 3) === Box(1, 2, 3) && Box(1, 2, 3) !== Box(3, 2, 1), 'gleiche Maße liefern dieselbe Geometrie');

const goblin = createGoblin();
scene.add(goblin.root);
const drawCalls = () => { renderer.render(scene, camera); return renderer.info.render.calls; };

// Viele Bauteile, ein Mesh: ohne Glas-Teile gibt es nur das Körper-Material.
assert(goblin.pieceCount === 11 && goblin.meshes.length === 1, `${goblin.pieceCount} Bauteile in ${goblin.meshes.length} Mesh`);
assert(drawCalls() === 1, 'ein Draw Call für die ganze Figur');

// Ausrüstung mit Glas: ein zweites Material, also zwei Meshes. Mehr wird es nie, egal wie viele Teile dazukommen.
equip(goblin);
assert(goblin.pieceCount === 15 && goblin.meshes.length === 2, 'Ausrüstung liegt in den vorhandenen Meshes');
assert(drawCalls() === 2, 'ein Draw Call je Material');
assert(goblin.meshes[0].skeleton === goblin.meshes[1].skeleton && goblin.meshes[0].skeleton.bones.length === goblin.boneCount, 'ein gemeinsames Skelett');
assert(goblin.boneCount === 8, 'nur die bewegte Gruppe hat einen eigenen Knochen bekommen');

// Jeder Vertex hängt an genau einem Knochen; das Leucht-Attribut markiert Augen und Kugel.
const body = goblin.meshes[0].geometry;
const weights = body.attributes.skinWeight, glowAttr = body.attributes.aGlow;
let glowing = 0;
for (let i = 0; i < weights.count; i++) { assert(weights.getX(i) === 1 && weights.getY(i) === 0, 'starr gebunden'); glowing += glowAttr.getX(i); }
assert(glowing > 0 && glowing < weights.count, 'ein Teil der Vertices leuchtet');

// Animation dreht nur Knochen; die Geometrie wird nie wieder angefasst.
const positions = body.attributes.position as THREE.BufferAttribute;
const version = positions.version;
for (let i = 0; i < 10; i++) goblin.update(1 / 60, { state: 'run' });
assert(goblin.bones.legL.rotation.x !== 0 && goblin.bones.legL.rotation.x === -goblin.bones.legR.rotation.x, 'Beine schwingen gegenläufig');
assert(goblin.bones.orb.rotation.y > 0, 'Ausrüstung mit eigenem Knochen bewegt sich');
assert(positions.version === version, 'keine Geometrie-Änderung pro Frame');

// Zweite Figur mit anderer Farbe: teilt Material und Vorlagen-Geometrien, kommt mit einem weiteren Draw Call aus.
const second = createGoblin(0x9a6a4a);
second.root.position.x = 1.5;
scene.add(second.root);
assert(drawCalls() === 3 && second.meshes[0].material === goblin.meshes[0].material, 'Material geteilt, Farbe über Vertex-Farben');

for (let i = 0; i < 30; i++) second.update(1 / 60, { state: 'dead' });
assert(Math.abs(second.bones.hips.rotation.x + Math.PI / 2) < 1e-6, 'umgefallen');

let frames = 0;
function loop() {
  goblin.update(1 / 60, { state: 'run' });
  renderer.render(scene, camera);
  if (++frames === 3) console.log(`demo ok: ${goblin.pieceCount} Bauteile, ${goblin.boneCount} Knochen, ${goblin.meshes.length} Draw Calls je Figur`);
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
