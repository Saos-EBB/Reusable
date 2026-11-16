/*
 * three.js-Grundgerüst: Renderer, Kamera, Licht, EffectComposer mit Bloom und eigenem Post-Shader, Resize
 *
 * Wozu:      Startpunkt für jede three.js-Szene mit Nachbearbeitung: ein Renderer, der auf Handys nicht zu viele Pixel
 *            rechnet, eine Grundbeleuchtung und eine Pass-Kette (Szene -> Bloom -> eigener Shader -> Ausgabe).
 * Ablauf:    1. Renderer anlegen, Pixel-Ratio deckeln, Tonemapping wählen.
 *            2. Szene mit Nebel, Kamera, Hemisphärenlicht (Füllung) und Richtungslicht (Sonne).
 *            3. Composer mit EIGENEM RenderTarget (HalfFloat + Tiefentextur) anlegen.
 *            4. Pässe in fester Reihenfolge: RenderPass, UnrealBloomPass, eigener ShaderPass, OutputPass als letzter.
 *            5. Pro Frame: Uniforms des eigenen Shaders setzen, `composer.render()` statt `renderer.render()`.
 *            6. Bei Resize Kamera, Renderer UND Composer anpassen.
 * Herkunft:  AoeGrinder: src/render.ts, src/camera.ts (Orbit-Position der Kamera)
 * Braucht:   three 0.170 (npm i three @types/three), esbuild zum Bündeln. Geprüft mit TypeScript 6, Chromium (Playwright).
 * Starten:   npx esbuild three-renderer-postprocessing-setup.ts --bundle --format=esm --outfile=three-renderer-postprocessing-setup.js
 *            dann in einer HTML-Seite: <script type="module" src="three-renderer-postprocessing-setup.js"></script>
 * Geprüft:   ja, am 2026-11-16 mit tsc --noEmit --strict, esbuild-Bundle und Playwright/Chromium headless (SwiftShader),
 *            Demo am Dateiende ohne Konsolenfehler
 */

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

// Ein Handy mit devicePixelRatio 3 rechnet sonst 9-mal so viele Pixel wie nötig. 2 sieht man kaum, kostet aber die Hälfte.
const MAX_PIXEL_RATIO = 2;

// Sichtfläche an EINER Stelle bestimmen. Im Original liefert das bei einem per CSS gedrehten Handy-Layout
// Breite und Höhe vertauscht; wer überall direkt innerWidth/innerHeight schreibt, findet später nicht alle Stellen.
const viewW = () => window.innerWidth;
const viewH = () => window.innerHeight;

// Eigener Nachbearbeitungs-Shader: Hitzeflirren (verschiebt die Abtastposition), Farbtönung nach Helligkeit, Vignette.
// `tDiffuse` ist der feste Name, unter dem ShaderPass das Bild des vorigen Passes einhängt.
const GradeShader = {
  uniforms: { tDiffuse: { value: null }, heat: { value: 0 }, time: { value: 0 } },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse; uniform float heat; uniform float time;
    varying vec2 vUv;
    void main() {
      // Flirren: waagrechte Sinus-Verschiebung, nur wenn heat > 0, unten im Bild stärker (dort ist der heiße Boden).
      vec2 uv = vUv + vec2(sin(vUv.y * 90.0 + time * 3.0) * 0.0016 * heat * smoothstep(0.75, 0.3, vUv.y), 0.0);
      vec3 c = texture2D(tDiffuse, uv).rgb;
      // Tönung: Schatten kühl, Lichter warm. Billiger Ersatz für eine Farb-LUT.
      float lum = dot(c, vec3(0.299, 0.587, 0.114));
      c *= mix(vec3(0.92, 0.97, 1.08), vec3(1.06, 1.0, 0.92), clamp(lum, 0.0, 1.0));
      // Vignette: zum Rand hin abdunkeln.
      float v = smoothstep(0.95, 0.35, distance(vUv, vec2(0.5)));
      gl_FragColor = vec4(c * mix(0.62, 1.0, v), 1.0);
    }`,
};

export function createStage() {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO));
  renderer.setSize(viewW(), viewH());
  // Tonemapping staucht Werte über 1 (Bloom, helle Lichter) weich in den darstellbaren Bereich.
  // Mit Composer wendet es erst der OutputPass an, der Renderer selbst nur beim direkten Zeichnen auf den Bildschirm.
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  // Der Composer rendert mehrmals pro Frame. Mit autoReset = true zeigt renderer.info nur die Zahlen des letzten
  // Passes (ein Vollbild-Dreieck). Deshalb selbst einmal pro Frame `renderer.info.reset()` aufrufen (siehe frame()).
  renderer.info.autoReset = false;
  document.body.prepend(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x9fb6c8);
  // Nebel in der Hintergrundfarbe versteckt die Sichtgrenze der Kamera (far) und spart das Zeichnen ferner Dinge.
  scene.fog = new THREE.Fog(0x9fb6c8, 45, 185);

  // near nicht zu klein wählen: die Tiefengenauigkeit hängt am Verhältnis far/near.
  const camera = new THREE.PerspectiveCamera(55, viewW() / viewH(), 0.3, 700);

  // Hemisphärenlicht: Himmelsfarbe von oben, Bodenfarbe von unten, wirft keinen Schatten. Ersetzt "Umgebungslicht".
  scene.add(new THREE.HemisphereLight(0xcfe3ff, 0x4a3f33, 1.0));
  const sun = new THREE.DirectionalLight(0xfff0d8, 1.6);
  sun.position.set(30, 50, 20);
  scene.add(sun);

  // Eigenes RenderTarget statt des Standard-Targets des Composers:
  // - HalfFloatType: Farbwerte über 1 bleiben erhalten, sonst hat Bloom nichts, woran es "sehr hell" erkennt.
  // - DepthTexture: spätere Pässe (z. B. Soft Particles) können die Szenen-Tiefe als Textur lesen.
  // Der Composer klont dieses Target für seinen zweiten Puffer, die Tiefentextur wird mitgeklont.
  const target = new THREE.WebGLRenderTarget(viewW(), viewH(), {
    type: THREE.HalfFloatType,
    depthTexture: new THREE.DepthTexture(viewW(), viewH()),
  });
  const composer = new EffectComposer(renderer, target);
  // Der Composer liest das Pixel-Ratio nur im Konstruktor aus dem Renderer, und zwar für sein EIGENES Target.
  // Mit übergebenem Target muss man es selbst setzen, sonst rechnet er in CSS-Pixeln und das Bild wird unscharf.
  composer.setPixelRatio(renderer.getPixelRatio());

  composer.addPass(new RenderPass(scene, camera));
  // Stärke, Radius, Schwelle. Schwelle 1.5 heißt: nur Farben heller als "weiß" leuchten (emissive * Intensität > 1).
  const bloom = new UnrealBloomPass(new THREE.Vector2(viewW(), viewH()), 0.55, 0.4, 1.5);
  composer.addPass(bloom);
  const grade = new ShaderPass(GradeShader);
  composer.addPass(grade);
  // OutputPass muss der LETZTE sein: er macht Tonemapping und die Umwandlung nach sRGB. Davor wird linear gerechnet.
  composer.addPass(new OutputPass());

  function resize() {
    camera.aspect = viewW() / viewH();
    camera.updateProjectionMatrix();          // ohne diesen Aufruf bleibt das alte Seitenverhältnis wirksam
    renderer.setSize(viewW(), viewH());
    composer.setSize(viewW(), viewH());       // gibt die Größe an alle Pässe weiter (Bloom hat eigene Puffer)
  }
  window.addEventListener('resize', resize);

  // Orbit-Kamera: Position aus Gierwinkel, Neigung und Abstand um ein Ziel. Reicht für Third-Person ohne OrbitControls.
  function orbit(target: THREE.Vector3, yaw: number, pitch: number, dist: number) {
    const horiz = Math.cos(pitch) * dist;
    camera.position.set(target.x - Math.sin(yaw) * horiz, target.y + Math.sin(pitch) * dist, target.z - Math.cos(yaw) * horiz);
    camera.lookAt(target);
  }

  function frame(timeMs: number, heat = 0) {
    renderer.info.reset();
    grade.uniforms.time.value = timeMs / 1000;
    grade.uniforms.heat.value = heat;
    composer.render();
  }

  return { renderer, scene, camera, composer, bloom, grade, resize, orbit, frame };
}

// ---------------------------------------------------------------- Demo
function assert(ok: boolean, msg: string) { if (!ok) throw new Error('Assertion: ' + msg); }

const stage = createStage();
const ground = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), new THREE.MeshStandardMaterial({ color: 0x55704a }));
ground.rotation.x = -Math.PI / 2;
const box = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshStandardMaterial({ color: 0xb0553a }));
box.position.y = 1;
// Leuchtkugel: emissiveIntensity 4 liegt über der Bloom-Schwelle, nur sie bekommt einen Schein.
const orb = new THREE.Mesh(new THREE.SphereGeometry(0.6), new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0x66ccff, emissiveIntensity: 4 }));
orb.position.set(3, 2, 0);
stage.scene.add(ground, box, orb);

const center = new THREE.Vector3(0, 1.8, 0);
let frames = 0;
function loop(t: number) {
  stage.orbit(center, t / 4000, 0.45, 16);
  stage.frame(t, 1);
  if (++frames === 3) {
    assert(stage.composer.passes.length === 4, 'vier Pässe');
    assert(stage.composer.passes[3] instanceof OutputPass, 'OutputPass ist der letzte');
    assert(stage.composer.readBuffer.depthTexture !== null && stage.composer.writeBuffer.depthTexture !== null, 'beide Puffer haben eine Tiefentextur');
    assert(stage.renderer.info.render.calls > 3, 'Zähler umfasst alle Pässe: ' + stage.renderer.info.render.calls);
    const ratio = stage.renderer.getPixelRatio();
    assert(stage.composer.readBuffer.width === Math.floor(window.innerWidth * ratio), 'Composer rechnet in Gerätepixeln');
    console.log(`demo ok: ${stage.composer.passes.length} Pässe, ${stage.renderer.info.render.calls} Draw Calls pro Frame`);
  }
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
