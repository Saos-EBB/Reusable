/*
 * Soft Particles: Partikel in einem kleineren Puffer rendern und gegen die Szenen-Tiefe ausblenden
 *
 * Wozu:      Durchsichtige Partikel haben zwei Probleme: wo sie Boden oder Wände schneiden, sieht man eine harte Kante,
 *            und große, sich überlagernde Partikel kosten viel Füllrate. Beides löst ein eigener Pass: Partikel werden
 *            in ein kleineres RenderTarget gezeichnet und blenden dort aus, wo sie nahe an der Szenen-Geometrie liegen.
 * Ablauf:    1. Composer mit eigenem RenderTarget samt DepthTexture anlegen (sonst gibt es keine lesbare Tiefe).
 *            2. Partikel NICHT in die Hauptszene, sondern in eine eigene Szene `softScene` legen.
 *            3. Eigener Pass direkt nach dem RenderPass: kleines Target leeren, `softScene` mit der Hauptkamera hineinrendern.
 *            4. Partikel-Shader: Szenen-Tiefe an der Pixelposition lesen, in View-Z umrechnen, Abstand zum Partikel -> Alpha.
 *            5. Das kleine Target als Vollbild-Viereck mit vormultipliziertem Alpha über das Bild legen.
 *            6. Lichtblitze kommen aus einem Pool fester Größe (siehe LightPool unten).
 * Herkunft:  AoeGrinder: src/fx/softPass.ts, src/render.ts (Target mit Tiefentextur), src/fx/impact.ts (Licht-Pool)
 * Braucht:   three 0.170 (npm i three @types/three), esbuild zum Bündeln. Geprüft mit TypeScript 6, Chromium (Playwright).
 * Starten:   npx esbuild weiche-partikel-eigener-pass.ts --bundle --format=esm --outfile=weiche-partikel-eigener-pass.js
 *            dann in einer HTML-Seite: <script type="module" src="weiche-partikel-eigener-pass.js"></script>
 * Geprüft:   ja, am 2026-11-16 mit tsc --noEmit --strict, esbuild-Bundle und Playwright/Chromium headless (SwiftShader);
 *            die Demo misst, dass weiche Partikel am Boden weniger Deckung haben als harte, ohne Konsolenfehler
 */

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

// Gemeinsame Uniforms für ALLE Partikel-Materialien: dieselben Objekte in jedes Material hängen,
// dann reicht es, die Werte einmal pro Frame im Pass zu setzen.
const softUniforms = {
  tDepth: { value: null as THREE.Texture | null },
  uDepthRes: { value: new THREE.Vector2(1, 1) },   // Größe des KLEINEN Targets in Pixeln
  uSoft: { value: 1 },                             // Übergangsbreite in Welt-Einheiten; 0 = harte Kante
  uNear: { value: 0.1 }, uFar: { value: 100 },
};

// GLSL-Baustein zum Einfügen in jeden Partikel-Fragment-Shader.
// - gl_FragCoord zählt in Pixeln des Targets, in das gerade gezeichnet wird. Deshalb durch uDepthRes teilen,
//   nicht durch die Bildschirmgröße; sonst liest man bei halber Auflösung die falsche Stelle.
// - Der Tiefenpuffer ist nicht linear. perspectiveDepthToViewZ (aus <packing>) rechnet ihn mit near/far der Kamera
//   in View-Z um (negativ vor der Kamera). Falsche near/far-Werte ergeben einen falschen Übergang, keinen Fehler.
const SOFT_GLSL = /* glsl */`
  #include <packing>
  uniform sampler2D tDepth; uniform vec2 uDepthRes; uniform float uSoft; uniform float uNear; uniform float uFar;
  float softFade(float viewZ) {
    float scene = perspectiveDepthToViewZ(texture2D(tDepth, gl_FragCoord.xy / uDepthRes).x, uNear, uFar);
    // viewZ - scene: 0 = Partikel liegt genau auf der Geometrie, negativ = dahinter (bleibt 0, ersetzt den Tiefentest).
    return clamp((viewZ - scene) / max(uSoft, 0.01), 0.0, 1.0);
  }`;

// Vormultipliziertes Alpha: die Farbe ist schon mit Alpha multipliziert. Nur so stimmt das Ergebnis, wenn man erst in ein
// durchsichtiges Target zeichnet und dieses später über das Bild legt (normales Alpha-Blending würde doppelt abdunkeln).
const premultipliedBlend = {
  blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
  blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
  blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
} as const;

class SoftParticlePass extends Pass {
  readonly scene = new THREE.Scene();
  resolution = 0.5;   // Anteil der Bildauflösung. Rauch und Glühen sind unscharf, die halbe Auflösung fällt nicht auf.
  soft = 1.2;
  // Kein eigener Tiefenpuffer: die Tiefe kommt aus der Textur der Hauptszene. HalfFloat, damit helle Partikel über 1 bleiben (Bloom).
  readonly target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  private readonly quad = new FullScreenQuad(new THREE.ShaderMaterial({
    uniforms: { map: { value: this.target.texture } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: 'uniform sampler2D map; varying vec2 vUv; void main(){ gl_FragColor = texture2D(map, vUv); }',
    depthTest: false, depthWrite: false, transparent: true, ...premultipliedBlend,
  }));
  private readonly savedClear = new THREE.Color();

  constructor(private readonly camera: THREE.PerspectiveCamera) {
    super();
    // Dieser Pass malt direkt auf den Lesepuffer (das fertige Szenenbild), statt in den Schreibpuffer zu kopieren.
    this.needsSwap = false;
  }

  render(renderer: THREE.WebGLRenderer, _write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget) {
    const w = Math.max(1, Math.round(read.width * this.resolution)), h = Math.max(1, Math.round(read.height * this.resolution));
    if (this.target.width !== w || this.target.height !== h) this.target.setSize(w, h);
    // read ist direkt nach dem RenderPass der Puffer, in den die Szene gezeichnet wurde: seine Tiefe ist frisch.
    // Weiter hinten in der Kette (nach einem Pass mit Swap) wäre read der ANDERE Puffer mit alter Tiefe.
    softUniforms.tDepth.value = read.depthTexture;
    softUniforms.uDepthRes.value.set(w, h);
    softUniforms.uSoft.value = this.soft;
    softUniforms.uNear.value = this.camera.near;
    softUniforms.uFar.value = this.camera.far;

    // Renderer-Zustand merken und wiederherstellen, sonst stört der Pass alle folgenden.
    const autoClear = renderer.autoClear, alpha = renderer.getClearAlpha();
    renderer.getClearColor(this.savedClear);
    renderer.autoClear = false;
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(0x000000, 0);          // durchsichtig schwarz = "kein Partikel"
    renderer.clear();
    renderer.render(this.scene, this.camera);
    renderer.setClearColor(this.savedClear, alpha);
    renderer.setRenderTarget(read);
    this.quad.render(renderer);                   // hochskaliert über das Szenenbild legen
    renderer.autoClear = autoClear;
  }

  dispose() { this.target.dispose(); this.quad.dispose(); }
}

// Partikel als Punkte. Wichtig sind nur zwei Dinge: vViewZ an den Fragment-Shader geben und softFade damit aufrufen.
function createParticles(positions: number[], color: THREE.ColorRepresentation, size: number) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...softUniforms, uColor: { value: new THREE.Color(color) }, uSize: { value: size } },
    vertexShader: /* glsl */`
      uniform float uSize; uniform vec2 uDepthRes; varying float vViewZ;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vViewZ = mv.z;
        gl_Position = projectionMatrix * mv;
        // Punktgröße in Pixeln des kleinen Targets: an dessen Höhe hängen, nicht an der Bildschirmhöhe.
        gl_PointSize = uSize * projectionMatrix[1][1] * 0.5 * uDepthRes.y / -mv.z;
      }`,
    fragmentShader: /* glsl */`
      ${SOFT_GLSL}
      uniform vec3 uColor; varying float vViewZ;
      void main() {
        float d = length(gl_PointCoord - 0.5) * 2.0;
        float a = smoothstep(1.0, 0.0, d) * 0.8 * softFade(vViewZ);
        gl_FragColor = vec4(uColor * a, a);       // vormultipliziert
      }`,
    // Kein Tiefentest möglich (das Target hat keinen Tiefenpuffer); softFade liefert hinter Geometrie 0.
    depthTest: false, depthWrite: false, transparent: true, ...premultipliedBlend,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;                   // Partikel bewegen sich, die Bounding Sphere wäre veraltet
  return points;
}

// Licht-Pool: three.js baut die Anzahl der Lichter fest in jeden Material-Shader ein. Fügt man bei einem Einschlag
// ein PointLight hinzu und entfernt es danach, werden ALLE beleuchteten Materialien neu kompiliert (Ruckler).
// Deshalb: feste Anzahl einmal anlegen, im Leerlauf Intensität 0, bei Bedarf das am ehesten fertige Licht umsetzen.
class LightPool {
  private readonly slots: { light: THREE.PointLight; start: number; dur: number; power: number }[] = [];
  constructor(scene: THREE.Scene, count: number) {
    for (let i = 0; i < count; i++) {
      const light = new THREE.PointLight(0xffffff, 0, 30, 2);
      scene.add(light);
      this.slots.push({ light, start: -1e9, dur: 1, power: 0 });
    }
  }
  flash(pos: THREE.Vector3, color: THREE.ColorRepresentation, now: number, power = 300, dur = 220) {
    const slot = this.slots.reduce((a, b) => (a.start + a.dur < b.start + b.dur ? a : b));
    slot.start = now; slot.dur = dur; slot.power = power;
    slot.light.color.set(color);
    slot.light.position.copy(pos);
  }
  update(now: number) {
    for (const s of this.slots) {
      const t = (now - s.start) / s.dur;
      s.light.intensity = t < 1 ? s.power * (1 - t) * (1 - t) : 0;   // quadratisch ausklingen
    }
  }
}

// ---------------------------------------------------------------- Demo
function assert(ok: boolean, msg: string) { if (!ok) throw new Error('Assertion: ' + msg); }

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
document.body.prepend(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x20242c);
const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.3, 200);
camera.position.set(0, 3, 10);
camera.lookAt(0, 0.5, 0);
scene.add(new THREE.HemisphereLight(0xffffff, 0x333333, 1));
const ground = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), new THREE.MeshStandardMaterial({ color: 0x4d5a45 }));
ground.rotation.x = -Math.PI / 2;
scene.add(ground);

// Target mit DepthTexture: ohne sie ist read.depthTexture null und softFade liest eine leere Textur.
const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(window.innerWidth, window.innerHeight, {
  type: THREE.HalfFloatType, depthTexture: new THREE.DepthTexture(window.innerWidth, window.innerHeight),
}));
composer.addPass(new RenderPass(scene, camera));
const softPass = new SoftParticlePass(camera);
composer.addPass(softPass);                       // direkt nach dem RenderPass, siehe Kommentar in render()
composer.addPass(new OutputPass());

// Rauchwolke knapp über dem Boden: die Punkte schneiden die Bodenfläche.
const cloud: number[] = [];
for (let i = 0; i < 40; i++) cloud.push((i % 8 - 3.5) * 0.7, 0.1, (Math.floor(i / 8) - 2) * 0.7);
softPass.scene.add(createParticles(cloud, 0xffb060, 2.5));
const lights = new LightPool(scene, 2);
lights.flash(new THREE.Vector3(0, 1.5, 0), 0xffb060, 0);

// Deckung messen: Summe des Alpha-Kanals im kleinen Target (Half-Float-Rohwerte, für den Vergleich reicht die Ordnung).
function coverage() {
  const { width, height } = softPass.target;
  const px = new Uint16Array(width * height * 4);
  renderer.readRenderTargetPixels(softPass.target, 0, 0, width, height, px);
  let sum = 0;
  for (let i = 3; i < px.length; i += 4) sum += px[i];
  return sum;
}

softPass.soft = 0;                                // harte Kante: jeder Partikel vor dem Boden zählt voll
lights.update(50);
composer.render();
const hard = coverage();
softPass.soft = 3;                                // breiter Übergang: Partikel dicht am Boden verschwinden
composer.render();
const soft = coverage();
softPass.soft = 1.2;
composer.render();
assert(softPass.target.width === Math.round(composer.readBuffer.width * 0.5), 'Partikel-Target hat halbe Auflösung');
assert(hard > 0, 'Partikel sind sichtbar');
assert(soft < hard, `weich deckt weniger als hart (${soft} < ${hard})`);
console.log(`demo ok: Target ${softPass.target.width}x${softPass.target.height}, Alpha-Summe hart ${hard}, weich ${soft}`);
