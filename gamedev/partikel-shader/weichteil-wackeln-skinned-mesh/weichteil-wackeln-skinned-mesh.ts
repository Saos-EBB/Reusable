/*
 * Weichteil-Wackeln auf einem Skinned Mesh: Cluster per k-means, eine gedämpfte Feder je Cluster aus der
 * Knochenbeschleunigung, Versatz im Vertex-Shader (onBeforeCompile)
 *
 * Wozu:      Weiche Stellen einer Figur oder eines Objekts (Bauch, Backen, Wackelpudding, Antenne, Kissen) sollen bei
 *            Bewegung nachschwingen, ohne Physik-Engine und ohne jeden Vertex auf der CPU anzufassen. Ein paar
 *            Federn reichen, wenn jede einen Klumpen Vertices mitzieht.
 * Ablauf:    1. "Weichheit" je Vertex als Attribut (0 = fest, 1 = ganz weich), z. B. aus Knochen-Tabelle und Abstand
 *               zum Knochen. Hier: in der Mitte des Körpers am weichsten.
 *            2. Klumpen: k-means über die weichen Vertices in der Ruhelage. Start mit Farthest-Point (der weichste
 *               Vertex, dann immer der entfernteste): gut verteilt und bei jedem Laden gleich. Radius aus der
 *               Streuung, Knochen per Mehrheit der Vertices im Klumpen.
 *            3. Je Frame: Ankerpunkt des Klumpens mit dem Knochen mitbewegen, Beschleunigung per Differenzen
 *               (gedeckelt). Feder v += (-k·p - c·v - Trägheit·a)·dt, p += v·dt, Auslenkung gedeckelt.
 *               Der Knochen beschleunigt, das Fett bleibt zurück und schwingt nach.
 *            4. Shader: je Vertex die Klumpen-Versätze mit Gauß-Gewicht um den Klumpen mischen (wo sich Klumpen
 *               überlappen, teilen sie sich, statt sich zu addieren), mal Weichheit, nach dem Skinning addieren.
 *               Uniform-Arrays: ein Update je Frame, kein Buffer-Upload.
 * Herkunft:  eigenes Projekt (privat): src/games/fatty/fatty.ts (findClumps, mass(), jiggle im Shader-Header; dort zusätzlich
 *            Schlag-Wellen und gebogene Normalen, hier weggelassen)
 * Braucht:   three (geprüft mit 0.170, @types/three zum Bauen)
 * Starten:   npm i three @types/three
 *            tsc --target es2022 --module es2022 --moduleResolution bundler --lib es2022,dom --strict --skipLibCheck weichteil-wackeln-skinned-mesh.ts
 *            Seite über einen lokalen Server öffnen, die `three` per Import-Map auflöst:
 *              <script type="importmap">{"imports":{"three":"./node_modules/three/build/three.module.js"}}</script>
 *              <script type="module" src="weichteil-wackeln-skinned-mesh.js"></script>
 *            ?selftest führt die Prüfungen aus; sonst pendelt der Körper und wackelt.
 * Geprüft:   ja, am 2026-12-02 mit tsc (Befehl oben) und Playwright/Chromium headless (WebGL über SwiftShader,
 *            ?selftest: Klumpen gefunden, Feder schlägt beim Ruck aus und klingt ab, Bild weicht vom starren ab)
 */
import * as THREE from 'three';

export const SOFT = { clumps: 4, k: 60, damping: 6, inertia: 1, max: 0.15, maxAcc: 80 };

export interface Clump { center: THREE.Vector3; radius: number; bone: number }

/** k-means über die weichen Vertices (Ruhelage, Modell-Einheiten). `domBone[v]`: Knochen mit dem größten Gewicht. */
export function findClumps(pos: THREE.BufferAttribute, soft: ArrayLike<number>, domBone: ArrayLike<number>, count: number, minSoft = 0.45): Clump[] {
  const idx: number[] = [];
  for (let v = 0; v < pos.count; v++) if (soft[v]! > minSoft) idx.push(v);
  if (idx.length < count) throw new Error('zu wenige weiche Vertices für die Klumpen');
  const P = idx.map((v) => new THREE.Vector3().fromBufferAttribute(pos, v));
  let first = 0;
  idx.forEach((v, i) => { if (soft[v]! > soft[idx[first]!]!) first = i; });
  const C = [P[first]!.clone()];
  const near = P.map((x) => x.distanceToSquared(C[0]!));
  while (C.length < count) {
    let far = 0;
    near.forEach((d, i) => { if (d > near[far]!) far = i; });
    C.push(P[far]!.clone());
    P.forEach((x, i) => { near[i] = Math.min(near[i]!, x.distanceToSquared(P[far]!)); });
  }
  const of = new Int32Array(P.length);
  for (let it = 0; it < 10; it++) {
    P.forEach((x, i) => {
      let b = 0;
      for (let c = 1; c < C.length; c++) if (x.distanceToSquared(C[c]!) < x.distanceToSquared(C[b]!)) b = c;
      of[i] = b;
    });
    const sum = C.map(() => new THREE.Vector3()), cnt = C.map(() => 0);
    P.forEach((x, i) => { sum[of[i]!]!.add(x); cnt[of[i]!]!++; });
    C.forEach((c, k) => { if (cnt[k]) c.copy(sum[k]!.divideScalar(cnt[k]!)); }); // leerer Klumpen bleibt stehen
  }
  return C.map((center, k) => {
    let spread = 0, n = 0;
    const votes = new Map<number, number>();
    P.forEach((x, i) => {
      if (of[i] !== k) return;
      spread += x.distanceToSquared(center); n++;
      const b = domBone[idx[i]!]!;
      votes.set(b, (votes.get(b) ?? 0) + 1);
    });
    const bone = [...votes].sort((a, z) => z[1] - a[1])[0]?.[0] ?? 0;
    return { center, radius: Math.max(Math.sqrt(spread / Math.max(n, 1)) * 1.6, 0.05), bone };
  });
}

const HEADER = (n: number): string => /* glsl */ `
uniform vec3 uClumpC[${n}];
uniform float uClumpR[${n}];
uniform vec3 uClumpOff[${n}];
attribute float soft;
vec3 jiggle(vec3 rest) {
  vec3 m = vec3(0.0);
  float gs = 0.0;
  for (int c = 0; c < ${n}; c++) {
    vec3 q = rest - uClumpC[c];
    float g = exp(-2.0 * dot(q, q) / (uClumpR[c] * uClumpR[c]));
    m += uClumpOff[c] * g;
    gs += g;
  }
  return m * soft / max(gs, 1.0);
}`;

export interface Jiggle {
  update(dt: number): void;
  /** größte aktuelle Auslenkung (Modell-Einheiten) */
  amplitude(): number;
  uniforms: { uClumpOff: { value: THREE.Vector3[] } };
}

/** Hängt das Wackeln an ein SkinnedMesh mit Attribut `soft` und einem Material, das Skinning kann. */
export function attachJiggle(mesh: THREE.SkinnedMesh, clumps: Clump[], material: THREE.Material): Jiggle {
  const n = clumps.length;
  const uniforms = {
    uClumpC: { value: clumps.map((c) => c.center.clone()) },
    uClumpR: { value: clumps.map((c) => c.radius) },
    uClumpOff: { value: clumps.map(() => new THREE.Vector3()) },
  };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${HEADER(n)}`)
      .replace('#include <skinning_vertex>', '#include <skinning_vertex>\ntransformed += jiggle(position);');
  };
  mesh.frustumCulled = false; // das Wackeln ragt etwas über die Bounding-Box hinaus
  const skel = mesh.skeleton;
  mesh.updateMatrixWorld(true);
  const state = clumps.map((c) => {
    const bone = skel.bones[c.bone]!;
    // Ruhepunkt in den lokalen Raum seines Knochens: Bind-Matrix, dann inverse Knochen-Bindung.
    const local = c.center.clone().applyMatrix4(mesh.bindMatrix).applyMatrix4(skel.boneInverses[c.bone]!);
    const at = local.clone().applyMatrix4(bone.matrixWorld);
    return { bone, local, at, lastAt: at.clone(), lastVel: new THREE.Vector3(), p: new THREE.Vector3(), v: new THREE.Vector3() };
  });
  const vel = new THREE.Vector3(), acc = new THREE.Vector3(), m3 = new THREE.Matrix3(), inv = new THREE.Matrix4();
  return {
    uniforms,
    amplitude: () => Math.max(...uniforms.uClumpOff.value.map((v) => v.length())),
    update(dt) {
      mesh.updateMatrixWorld(true);
      m3.setFromMatrix4(inv.copy(mesh.matrixWorld).invert()); // nur der lineare Teil: Welt → Modell-Einheiten
      state.forEach((c, i) => {
        c.at.copy(c.local).applyMatrix4(c.bone.matrixWorld);
        vel.copy(c.at).sub(c.lastAt).divideScalar(dt);
        acc.copy(vel).sub(c.lastVel).divideScalar(dt).clampLength(0, SOFT.maxAcc);
        c.lastAt.copy(c.at);
        c.lastVel.copy(vel);
        c.v.addScaledVector(c.p, -SOFT.k * dt).addScaledVector(c.v, -SOFT.damping * dt).addScaledVector(acc, -SOFT.inertia * dt);
        c.p.addScaledVector(c.v, dt).clampLength(0, SOFT.max);
        uniforms.uClumpOff.value[i]!.copy(c.p).applyMatrix3(m3);
      });
    },
  };
}

// --- Demo-Körper: Zylinder mit drei Knochen, in der Mitte weich -------------------------------------------
export function demoBody(material: THREE.Material): { mesh: THREE.SkinnedMesh; bones: THREE.Bone[]; soft: Float32Array; dom: Int32Array } {
  const geo = new THREE.CylinderGeometry(0.5, 0.5, 2, 32, 24);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const skinIndex: number[] = [], skinWeight: number[] = [];
  const soft = new Float32Array(pos.count), dom = new Int32Array(pos.count);
  for (let v = 0; v < pos.count; v++) {
    const y = pos.getY(v) + 1; // 0..2
    const i = Math.min(Math.floor(y), 1), w = y - i;
    skinIndex.push(i, i + 1, 0, 0);
    skinWeight.push(1 - w, w, 0, 0);
    dom[v] = w < 0.5 ? i : i + 1;
    soft[v] = Math.sin((Math.PI * y) / 2) * Math.min(1, Math.hypot(pos.getX(v), pos.getZ(v)) / 0.5); // Mitte, außen
  }
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeight, 4));
  geo.setAttribute('soft', new THREE.BufferAttribute(soft, 1));
  const bones = [new THREE.Bone(), new THREE.Bone(), new THREE.Bone()];
  bones[0]!.position.y = -1;
  bones[1]!.position.y = 1;
  bones[2]!.position.y = 1;
  bones[0]!.add(bones[1]!);
  bones[1]!.add(bones[2]!);
  const mesh = new THREE.SkinnedMesh(geo, material);
  mesh.add(bones[0]!);
  mesh.bind(new THREE.Skeleton(bones));
  return { mesh, bones, soft, dom };
}

function assert(ok: boolean, what: string): void {
  if (!ok) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
  console.log(`ok: ${what}`);
}

if (typeof document !== 'undefined') {
  const test = new URLSearchParams(location.search).has('selftest');
  const W = 400, H = 400;
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: test });
  renderer.setPixelRatio(test ? 1 : Math.min(devicePixelRatio, 2));
  renderer.setSize(W, H);
  document.body.style.cssText = 'margin: 0; background: #20242c';
  document.body.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#20242c');
  scene.add(new THREE.HemisphereLight(0xffffff, 0x404050, 1.5));
  const sun = new THREE.DirectionalLight(0xffffff, 2);
  sun.position.set(2, 3, 4);
  scene.add(sun);
  const material = new THREE.MeshStandardMaterial({ color: '#e0a080', roughness: 0.6 });
  const body = demoBody(material);
  scene.add(body.mesh);
  const clumps = findClumps(body.mesh.geometry.getAttribute('position') as THREE.BufferAttribute, body.soft, body.dom, SOFT.clumps);
  const jiggle = attachJiggle(body.mesh, clumps, material);
  const camera = new THREE.PerspectiveCamera(40, W / H, 0.1, 50);
  camera.position.set(0, 0, 5);

  if (test) {
    try {
      console.log(`Klumpen: ${clumps.map((c) => `(${c.center.toArray().map((x) => x.toFixed(2)).join(', ')}) r=${c.radius.toFixed(2)} Knochen ${c.bone}`).join('; ')}`);
      assert(clumps.length === SOFT.clumps && clumps.every((c) => c.radius > 0 && c.bone >= 0 && c.bone <= 2), 'Klumpen mit Radius und Knochen');
      const dt = 1 / 60;
      let peak = 0;
      // Ruck: Wurzel in 6 Frames um 0.6 zur Seite, dann stehen lassen.
      for (let f = 0; f < 60; f++) {
        body.bones[0]!.position.x = Math.min(f, 6) * 0.1;
        jiggle.update(dt);
        peak = Math.max(peak, jiggle.amplitude());
        if (f === 12) {
          renderer.render(scene, camera);
          const gl = renderer.getContext(), moved = new Uint8Array(W * H * 4), rigid = new Uint8Array(W * H * 4);
          gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, moved);
          const saved = jiggle.uniforms.uClumpOff.value.map((v) => v.clone());
          jiggle.uniforms.uClumpOff.value.forEach((v) => v.set(0, 0, 0));
          renderer.render(scene, camera);
          gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, rigid);
          jiggle.uniforms.uClumpOff.value.forEach((v, i) => v.copy(saved[i]!));
          let diff = 0;
          for (let i = 0; i < W * H; i++) if (Math.abs(moved[i * 4]! - rigid[i * 4]!) > 30) diff++;
          console.log(`Pixel, die sich gegenüber starr unterscheiden: ${diff}`);
          assert(diff > 200, 'Shader-Versatz wirkt (Bild weicht vom starren ab)');
        }
      }
      console.log(`größte Auslenkung ${peak.toFixed(3)}`);
      assert(peak > 0.02 && peak <= SOFT.max + 1e-9, 'Feder schlägt beim Ruck aus, gedeckelt');
      for (let f = 0; f < 300; f++) jiggle.update(dt);
      console.log(`nach 5 s: ${jiggle.amplitude().toExponential(1)}`);
      assert(jiggle.amplitude() < 1e-3, 'klingt ab, wenn der Knochen ruht');
      console.log('SELFTEST OK');
    } catch (e) {
      console.error(String(e));
      console.log('SELFTEST FAILED');
    }
  } else {
    const clock = new THREE.Clock();
    renderer.setAnimationLoop(() => {
      const dt = Math.min(clock.getDelta(), 1 / 30); // dt deckeln: nach Tab-Wechsel keine Riesen-Beschleunigung
      const t = clock.elapsedTime;
      body.bones[0]!.position.x = Math.sign(Math.sin(t * 1.5)) * 0.4; // ruckartig hin und her
      body.bones[1]!.rotation.z = Math.sin(t * 2.3) * 0.25;
      jiggle.update(dt);
      renderer.render(scene, camera);
    });
  }
}
