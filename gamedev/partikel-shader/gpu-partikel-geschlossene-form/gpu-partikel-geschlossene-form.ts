/*
 * Partikel ohne CPU-Schritt: Flugbahn als Funktion der Zeit im Vertex-Shader
 *
 * Wozu:      Ein Spritzer aus tausenden Tropfen, ohne dass JavaScript pro Frame auch nur einen Tropfen anfasst.
 *            Jeder Tropfen kennt nur seine Startwerte; wo er zur Zeit t ist, rechnet die Grafikkarte aus.
 * Ablauf:    1. Einmal beim Erzeugen: je Tropfen Geburtszeit, Lebensdauer, Richtung, Tempo, Größe als Vertex-Attribute.
 *            2. Pro Frame wird nur EIN Uniform gesetzt: die Zeit seit dem Auslösen.
 *            3. Vertex-Shader: Alter = Zeit - Geburt. Position = Start + v0 * t - g/2 * t² (Wurfparabel, geschlossene Form).
 *            4. Mit Boden: Landezeit aus der quadratischen Gleichung y(t) = Boden; ab dann bleibt t stehen, der Tropfen liegt.
 *            5. Noch nicht geborene oder abgelaufene Tropfen werden aus dem sichtbaren Bereich geschoben.
 *            6. Pulse wie ein Herzschlag entstehen allein durch gestaffelte Geburtszeiten.
 * Herkunft:  eigenes Projekt (privat): src/contact/skull/blood.ts, src/contact/skull/skull-scene.ts (nur der Kopfkommentar, Z. 1-40)
 * Braucht:   three 0.187 (und @types/three zum Bauen). Geprüft mit TypeScript 6 und Chromium (Playwright, WebGL über SwiftShader).
 * Starten:   npm i three @types/three
 *            tsc --target es2022 --module es2022 --moduleResolution bundler --lib es2022,dom --strict --skipLibCheck gpu-partikel-geschlossene-form.ts
 *            Seite über einen lokalen Server öffnen, die `three` per Import-Map auflöst:
 *              <script type="importmap">{"imports":{"three":"./node_modules/three/build/three.module.js"}}</script>
 *              <script type="module" src="gpu-partikel-geschlossene-form.js"></script>
 *            (oder mit einem Bundler bauen). Klick startet den Spritzer neu; ?selftest führt die Assertions aus.
 * Geprüft:   ja, am 2026-11-16 mit tsc (Befehl oben) und Playwright/Chromium headless (?selftest: Shader kompiliert,
 *            Pixel vor, während und nach dem Spritzer gezählt)
 *
 * Warum das mehr ist als eine Optimierung: weil alles eine Funktion der Zeit ist, kann man zu jedem Zeitpunkt springen.
 * "Bewegung reduzieren" setzt die Zeit einfach ans Ende und zeigt das fertige Bild. Zurückspulen, Pausieren und
 * Standbilder kosten nichts. Der Preis: Tropfen können nicht aufeinander oder auf bewegte Dinge reagieren.
 */
import * as THREE from 'three';

const GRAVITY = 5.2;                               // Szenen-Einheiten / s²
const LIFE: readonly [number, number] = [0.8, 1.7];   // s
const SPEED: readonly [number, number] = [1.8, 4.8];

const VERT = /* glsl */ `
  uniform float uTime;      // Sekunden seit dem Auslösen
  uniform float uPx;        // Pixel-Verhältnis des Renderers
  uniform float uGravity;
  uniform float uFloor;     // Höhe des Bodens
  uniform float uPool;      // 1 = es gibt einen Boden, Tropfen bleiben liegen
  attribute float aBirth;
  attribute float aLife;
  attribute float aSpeed;
  attribute vec3 aDir;
  attribute float aSize;
  varying float vAge01;     // 0..1 über die Lebensdauer
  varying float vLanded;
  void main() {
    float age = uTime - aBirth;
    vAge01 = clamp(age / aLife, 0.0, 1.0);
    // Noch nicht geboren, oder (ohne Boden) abgelaufen: Punkt außerhalb des Sichtwürfels, er wird verworfen.
    // Ein "if" im Shader ist hier billiger als jede CPU-Buchführung über lebende Partikel.
    if (age < 0.0 || (uPool < 0.5 && age > aLife)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
    vec3 v0 = aDir * aSpeed;
    // Landezeit: y0 + v0.y*t - g/2*t² = Boden, nach t aufgelöst (die positive Lösung).
    // max(..., 0.0) schützt die Wurzel, falls der Start unter dem Boden liegt.
    float tLand = uPool > 0.5 ? (v0.y + sqrt(max(v0.y * v0.y + 2.0 * uGravity * (position.y - uFloor), 0.0))) / uGravity : 1e6;
    float t = min(age, tLand);                     // nach der Landung bleibt die Zeit des Tropfens stehen
    vLanded = step(tLand, age);
    vec3 offset = v0 * t;
    offset.y -= 0.5 * uGravity * t * t;
    vec4 mv = modelViewMatrix * vec4(position + offset, 1.0);
    gl_Position = projectionMatrix * mv;
    // Größe mit der Entfernung; gedeckelt, sonst füllt ein Tropfen direkt vor der Kamera den Bildschirm.
    gl_PointSize = min(aSize * mix(1.0 - 0.25 * vAge01, 1.3, vLanded) / -mv.z, 110.0) * uPx;
  }
`;

const FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uPool;
  varying float vAge01;
  varying float vLanded;
  void main() {
    vec2 c = gl_PointCoord - 0.5;                  // gl_PointCoord: 0..1 über das Punkt-Quadrat
    float d = dot(c, c) * 4.0;
    if (d > 1.0) discard;                          // aus dem Quadrat einen Kreis machen
    vec3 col = uColor * (1.0 - 0.35 * vAge01 - 0.2 * vLanded);
    // Ohne Boden blendet der Tropfen im letzten Fünftel seines Lebens aus.
    float alpha = smoothstep(1.0, 0.8, d) * mix(1.0 - smoothstep(0.8, 1.0, vAge01), 1.0, uPool);
    gl_FragColor = vec4(col, alpha);
  }
`;

const rand = ([a, b]: readonly [number, number]): number => a + Math.random() * (b - a);

export interface Spray {
  points: THREE.Points;
  /** Sekunden seit dem Auslösen. Negativ: noch nichts zu sehen. */
  setTime(seconds: number): void;
  /** Sekunden, bis jeder Tropfen fertig ist (gelandet oder ausgeblendet). */
  readonly duration: number;
}

export function createSpray(o: {
  origin: THREE.Vector3;      // Quelle
  axis: THREE.Vector3;        // Hauptrichtung (Einheitsvektor)
  count: number;
  color: THREE.Color;
  pixelRatio: number;
  floorY?: number;            // Boden, auf dem die Tropfen liegen bleiben; ohne: sie blenden in der Luft aus
  jet?: number;               // s, so lange spritzt die Quelle
  pulses?: number;            // Anzahl der Stöße
}): Spray {
  const pool = o.floorY !== undefined, jet = o.jet ?? 3.6, pulses = o.pulses ?? 7;
  let weights = 0;
  for (let n = 0; n < pulses; n++) weights += 1 / (n + 1);

  const pos = new Float32Array(o.count * 3), dirs = new Float32Array(o.count * 3);
  const birth = new Float32Array(o.count), life = new Float32Array(o.count);
  const speed = new Float32Array(o.count), size = new Float32Array(o.count);
  const dir = new THREE.Vector3();
  for (let i = 0; i < o.count; i++) {
    pos.set([o.origin.x, o.origin.y, o.origin.z], i * 3);
    // Welcher Stoß? Frühe Stöße bekommen mehr Tropfen (Gewicht 1/(n+1)) und mehr Druck.
    let n = 0;
    for (let r = Math.random() * weights; n < pulses - 1 && r > 1 / (n + 1); n++) r -= 1 / (n + 1);
    const strength = 1 - n / pulses;
    // Der Herzschlag: alle Tropfen eines Stoßes werden fast gleichzeitig geboren, die Stöße liegen jet/pulses auseinander.
    birth[i] = (n * jet) / pulses + Math.random() * 0.12;
    life[i] = rand(LIFE);
    speed[i] = rand(SPEED) * (0.55 + 0.6 * strength);
    size[i] = Math.random() < 0.12 ? 90 + Math.random() * 80 : 18 + Math.random() * 45;   // meist feiner Nebel, ab und zu ein dicker Tropfen
    dir.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(0.9).add(o.axis).normalize();
    dirs.set([dir.x, dir.y, dir.z], i * 3);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aBirth', new THREE.BufferAttribute(birth, 1));
  geo.setAttribute('aLife', new THREE.BufferAttribute(life, 1));
  geo.setAttribute('aSpeed', new THREE.BufferAttribute(speed, 1));
  geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  geo.setAttribute('aDir', new THREE.BufferAttribute(dirs, 3));

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: -1 },
      uPx: { value: o.pixelRatio },
      uGravity: { value: GRAVITY },
      uFloor: { value: o.floorY ?? 0 },
      uPool: { value: pool ? 1 : 0 },
      uColor: { value: o.color },
    },
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,          // halbtransparente Punkte würden sich sonst gegenseitig ausstanzen
  });
  const points = new THREE.Points(geo, mat);
  // three.js prüft die Sichtbarkeit anhand der Geometrie. Die kennt nur den Startpunkt aller Tropfen, nicht die
  // Flugbahnen aus dem Shader: ohne das hier verschwindet der ganze Spritzer, sobald die Quelle aus dem Bild ist.
  points.frustumCulled = false;

  // Mit Boden: letzter Stoß plus die längste mögliche Fallzeit (schnellster Tropfen senkrecht nach oben).
  const fall = (SPEED[1] + Math.sqrt(SPEED[1] ** 2 + 2 * GRAVITY * Math.max(0, o.origin.y - (o.floorY ?? 0)))) / GRAVITY;
  return {
    points,
    setTime(seconds) { mat.uniforms.uTime.value = seconds; },
    duration: jet + 0.12 + (pool ? fall : LIFE[1]),
  };
}

// Dieselbe Rechnung wie im Shader, in TypeScript. Nur zum Nachvollziehen und Testen: im Betrieb rechnet die GPU.
export function landingTime(startY: number, velocityY: number, floorY: number, gravity = GRAVITY): number {
  return (velocityY + Math.sqrt(Math.max(velocityY * velocityY + 2 * gravity * (startY - floorY), 0))) / gravity;
}
export const heightAt = (startY: number, velocityY: number, t: number, gravity = GRAVITY): number =>
  startY + velocityY * t - 0.5 * gravity * t * t;

// ---- Demo ----------------------------------------------------------------------------------------------------------

function assert(cond: boolean, msg: string): void { if (!cond) throw new Error('Assertion: ' + msg); }

function demo(): void {
  const test = new URLSearchParams(location.search).has('selftest');
  // preserveDrawingBuffer nur für den Test, damit readPixels nach dem Rendern noch etwas findet.
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: test });
  const W = 640, H = 480;
  renderer.setPixelRatio(1);
  renderer.setSize(W, H);
  document.body.style.cssText = 'margin: 0; background: #000';
  document.body.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, W / H, 0.1, 50);
  camera.position.set(0, 0, 7);
  const FLOOR = -1.6;
  const spray = createSpray({
    origin: new THREE.Vector3(-1.5, 1, 0), axis: new THREE.Vector3(0.8, 0.6, 0).normalize(),
    count: 3000, color: new THREE.Color(0x49e06a), pixelRatio: renderer.getPixelRatio(), floorY: FLOOR,
  });
  scene.add(spray.points);

  const drawAt = (seconds: number): void => { spray.setTime(seconds); renderer.render(scene, camera); };

  if (test) {
    // Formel: zur Landezeit ist die Höhe genau der Boden, auch bei Start nach oben oder nach unten.
    for (const vy of [4.8, 0, -3]) {
      const t = landingTime(1, vy, FLOOR);
      assert(t > 0 && Math.abs(heightAt(1, vy, t) - FLOOR) < 1e-9, `Landezeit stimmt für vy = ${vy}`);
    }
    assert(landingTime(-5, 0, FLOOR) === 0, 'Start unter dem Boden: Wurzel geschützt, Landung sofort');

    // Bild: Pixel zählen, über und unter dem Horizont getrennt. Die Kamera schaut waagrecht und der Boden liegt
    // unter ihr: alles, was am Boden liegt, erscheint unter der Bildmitte. readPixels zählt die Zeilen von unten.
    const gl = renderer.getContext(), px = new Uint8Array(W * H * 4);
    const horizon = H / 2 + 4;
    const lit = (): { above: number; below: number } => {
      gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
      let above = 0, below = 0;
      for (let i = 0; i < W * H; i++) if (px[i * 4 + 1] > 30) { if (Math.floor(i / W) > horizon) above++; else below++; }
      return { above, below };
    };
    drawAt(-1);
    assert(lit().above + lit().below === 0, 'vor dem Auslösen ist nichts zu sehen');
    drawAt(0.5);
    const mid = lit();
    assert(mid.above > 200, `mitten im Spritzer fliegen Tropfen (${mid.above} Pixel über dem Horizont)`);
    drawAt(spray.duration);
    const end = lit();
    assert(end.below > 200 && end.above === 0, `am Ende liegt alles am Boden (${end.above} oben, ${end.below} unten)`);
    drawAt(spray.duration + 100);
    const later = lit();
    assert(later.below === end.below && later.above === end.above, 'danach ändert sich das Bild nicht mehr');
    drawAt(0.5);
    assert(lit().above === mid.above, 'zurückspringen ergibt wieder genau dasselbe Bild');
    assert(gl.getError() === gl.NO_ERROR, 'kein WebGL-Fehler');
    console.log(`OK gpu-partikel-geschlossene-form (Dauer ${spray.duration.toFixed(2)} s)`);
    return;
  }

  // Bewegung reduzieren: kein Sonderweg in der Animation, nur ein anderer Zeitpunkt.
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { drawAt(spray.duration); return; }
  let start = performance.now();
  addEventListener('click', () => { start = performance.now(); });
  renderer.setAnimationLoop(now => drawAt((now - start) / 1000 - 0.3));
}

demo();
