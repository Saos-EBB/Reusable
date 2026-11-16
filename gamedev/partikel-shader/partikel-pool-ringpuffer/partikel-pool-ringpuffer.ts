/*
 * Partikel und Blitze als fester Pool in einem Puffer (ein Draw Call, ältester Platz wird überschrieben)
 *
 * Wozu:      Effekte entstehen in Schüben (Treffer, Kettenblitz). Für jeden ein eigenes Objekt anzulegen und wieder
 *            zu löschen kostet Speicherbereinigung und Draw Calls. Ein Pool mit festen Plätzen in EINEM Puffer hat
 *            feste Kosten: Speicher wird einmal belegt, gezeichnet wird in einem Aufruf.
 * Ablauf:    1. Einmal: Puffer für N Plätze anlegen, ein einziges Mesh (THREE.Points bzw. ein Mesh aus Vierecken).
 *            2. Neuer Partikel: in den Platz `next % N` schreiben. Ist der Pool voll, trifft das den ältesten.
 *            3. Punkte-Pool (CPU): `update` bewegt nur lebende Plätze; tote parken weit weg bei y = -1000.
 *               Ohne lebende Partikel ist das Mesh unsichtbar und `update` kehrt sofort zurück.
 *            4. Blitz-Pool (GPU): jeder Abschnitt schreibt Geburtszeit und Lebensdauer mit in den Puffer. Danach
 *               rechnet nur noch der Shader (Ausblenden, Flackern); pro Frame wird ein Uniform gesetzt.
 *            5. Beim Schreiben nur den geänderten Bereich des Puffers zur Grafikkarte schicken.
 * Herkunft:  AoeGrinder: src/fx/pointPool.ts, src/fx/bolts.ts, src/fx/particles.ts
 * Braucht:   three 0.187 (und @types/three zum Bauen). Geprüft mit TypeScript 6 und Chromium (Playwright, WebGL über SwiftShader).
 * Starten:   npm i three @types/three
 *            tsc --target es2022 --module es2022 --moduleResolution bundler --lib es2022,dom --strict --skipLibCheck partikel-pool-ringpuffer.ts
 *            Seite über einen lokalen Server öffnen, die `three` per Import-Map auflöst:
 *              <script type="importmap">{"imports":{"three":"./node_modules/three/build/three.module.js"}}</script>
 *              <script type="module" src="partikel-pool-ringpuffer.js"></script>
 *            Klick erzeugt einen Funkenstoß und einen Blitz; ?selftest führt die Assertions aus.
 * Geprüft:   ja, am 2026-11-16 mit tsc (Befehl oben) und Playwright/Chromium headless (?selftest)
 */
import * as THREE from 'three';

// Weicher Kreis als Textur, aus einem Canvas-Verlauf gezeichnet: keine Bilddatei nötig.
function makeGlowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const gradient = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gradient.addColorStop(0, 'rgba(255,255,255,1)');
  gradient.addColorStop(0.25, 'rgba(255,255,255,0.7)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gradient;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

// ====================================================================================================================
// 1. Punkte-Pool: Bewegung auf der CPU, feste Plätze
// Dieses Stück importiert bewusst nur three (keinen Renderer, keine Szene des Spiels). So lässt es sich auch auf
// einer Testseite oder in einem Modell-Betrachter nutzen, ohne das ganze Spiel zu laden.
// ====================================================================================================================

const PARKED = -1000;   // tote Punkte liegen weit unter der Welt: kein eigenes "sichtbar"-Attribut nötig

export function makePointPool(n: number, size: number, o: { floor?: () => number; map?: THREE.Texture } = {}) {
  const pos = new Float32Array(n * 3).fill(PARKED), col = new Float32Array(n * 3), vel = new Float32Array(n * 3);
  const life = new Float32Array(n), grav = new Float32Array(n);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const points = new THREE.Points(geo, new THREE.PointsMaterial({
    size, vertexColors: true, map: o.map ?? null, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  // Die Punkte wandern, die Hüllkugel der Geometrie nicht: ohne das hier blendet three den Pool je nach Blickwinkel aus.
  points.frustumCulled = false;
  points.visible = false;
  let next = 0, live = 0;

  // Ein Punkt: Lage, Farbe, Geschwindigkeit, Lebensdauer in s, Schwerkraft.
  function put(x: number, y: number, z: number, c: THREE.Color, vx: number, vy: number, vz: number, lifeSeconds: number, gravity: number): void {
    const j = next++ % n;                 // Ring: nach dem letzten Platz kommt wieder der erste, also der älteste
    if (life[j] <= 0) live++;             // nur zählen, wenn der Platz frei war; ein überschriebener lebte schon
    pos.set([x, y, z], j * 3);
    col.set([c.r, c.g, c.b], j * 3);
    vel.set([vx, vy, vz], j * 3);
    life[j] = lifeSeconds;
    grav[j] = gravity;
  }

  function update(dt: number): void {
    points.visible = live > 0;
    if (!live) return;                    // Normalfall zwischen zwei Effekten: keine Schleife, kein Upload
    const floorY = o.floor ? o.floor() : null;
    for (let j = 0; j < n; j++) {
      if (life[j] <= 0) continue;
      life[j] -= dt;
      if (life[j] <= 0) { pos[j * 3 + 1] = PARKED; live--; continue; }
      vel[j * 3 + 1] -= grav[j] * dt;
      for (let k = 0; k < 3; k++) pos[j * 3 + k] += vel[j * 3 + k] * dt;
      // Mit Boden bleiben Punkte liegen und rutschen aus, statt durchzufallen.
      if (floorY !== null && pos[j * 3 + 1] < floorY) { pos[j * 3 + 1] = floorY; vel[j * 3] *= 0.5; vel[j * 3 + 2] *= 0.5; vel[j * 3 + 1] = 0; }
    }
    // three lädt einen Puffer nur neu hoch, wenn man es ihm sagt.
    geo.attributes.position.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
  }

  return { points, put, update, live: () => live };
}

// ====================================================================================================================
// 2. Blitz-Pool: ein interleaved Buffer, nach dem Schreiben rechnet nur der Shader
// Jeder Abschnitt eines Blitzes ist ein Viereck (4 Ecken, 2 Dreiecke) zwischen den Punkten a und b.
// ====================================================================================================================

// Felder je Ecke: a(3) b(3) quad(2) farbe(3) geburt, leben, breite, seed (4) = 15 Zahlen.
// "Interleaved" heißt: alle Felder einer Ecke liegen hintereinander in EINEM Array. Ein Abschnitt ist dadurch ein
// zusammenhängender Bereich, und ein einziger Teil-Upload reicht, statt je Attribut einer.
const STRIDE = 15;

export function makeBoltPool(maxSegments: number, time: { value: number }) {
  // Uint16-Index: höchstens 65536 Ecken, also 16384 Abschnitte. Darüber Uint32Array nehmen.
  if (maxSegments * 4 > 65536) throw new Error('zu viele Abschnitte für einen Uint16-Index');
  const data = new Float32Array(maxSegments * 4 * STRIDE);
  // DynamicDrawUsage sagt dem Treiber, dass sich der Inhalt laufend ändert. Der Standard (Static) ist für
  // Geometrie gedacht, die einmal hochgeladen wird.
  const buffer = new THREE.InterleavedBuffer(data, STRIDE).setUsage(THREE.DynamicDrawUsage);
  const geo = new THREE.BufferGeometry();
  const attr = (name: string, size: number, offset: number): void => {
    geo.setAttribute(name, new THREE.InterleavedBufferAttribute(buffer, size, offset));
  };
  attr('position', 3, 0); attr('aB', 3, 3); attr('aQuad', 2, 6); attr('aTint', 3, 8); attr('aT', 4, 11);
  // Der Index steht ein für alle Mal fest: Viereck i nutzt die Ecken 4i .. 4i+3.
  const index = new Uint16Array(maxSegments * 6);
  for (let i = 0; i < maxSegments; i++) index.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 2, i * 4 + 1, i * 4 + 3], i * 6);
  geo.setIndex(new THREE.BufferAttribute(index, 1));

  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: time },            // dasselbe Objekt wie die Uhr des Spiels: ein Schreibzugriff pro Frame für alle Effekte
    vertexShader: /* glsl */ `
      attribute vec3 aB; attribute vec2 aQuad; attribute vec3 aTint; attribute vec4 aT;
      uniform float uTime; varying float vSide; varying vec3 vTint; varying float vAlpha;
      void main() {
        float t = (uTime - aT.x) / aT.y;                       // 0..1 über das Leben des Abschnitts
        vec4 a = viewMatrix * vec4(position, 1.0), b = viewMatrix * vec4(aB, 1.0);
        vec2 dir = normalize(b.xy - a.xy + vec2(0.00001));     // + winziger Wert: kein normalize(0) bei a == b
        vec4 p = mix(a, b, aQuad.x);                           // aQuad.x: 0 = Anfang, 1 = Ende
        // Quer zur Blickrichtung aufziehen (aQuad.y = -1 oder 1), an den Enden etwas überlappen: das schließt die Knicke.
        p.xy += vec2(-dir.y, dir.x) * aQuad.y * aT.z + dir * (aQuad.x * 2.0 - 1.0) * aT.z * 0.4;
        vSide = aQuad.y; vTint = aTint;
        float flicker = 0.72 + 0.28 * sin(uTime * 110.0 + aT.w * 60.0) * sin(uTime * 37.0 + aT.w * 13.0);
        // Ungeboren, abgelaufen und nie beschriebene Plätze (leben = 0 ergibt t = unendlich) sind unsichtbar.
        vAlpha = (aT.y <= 0.0 || t < 0.0 || t > 1.0) ? 0.0 : pow(1.0 - t, 1.6) * flicker;
        gl_Position = projectionMatrix * p;
      }`,
    fragmentShader: /* glsl */ `
      varying float vSide; varying vec3 vTint; varying float vAlpha;
      void main() {
        if (vAlpha <= 0.0) discard;
        float x = abs(vSide);
        float core = 1.0 - smoothstep(0.04, 0.2, x);           // heller Kern in der Mitte
        float glow = pow(1.0 - x, 2.6);                        // Glühen zum Rand hin
        gl_FragColor = vec4((vTint * glow * 0.55 + vec3(1.7) * core) * vAlpha, 1.0);
      }`,
    blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;

  let head = 0;
  function pushSegment(a: THREE.Vector3, b: THREE.Vector3, color: THREE.Color, life: number, width: number, seed: number): void {
    for (let v = 0; v < 4; v++) {
      const o = (head * 4 + v) * STRIDE;
      data[o] = a.x; data[o + 1] = a.y; data[o + 2] = a.z;
      data[o + 3] = b.x; data[o + 4] = b.y; data[o + 5] = b.z;
      data[o + 6] = v >> 1; data[o + 7] = v & 1 ? 1 : -1;      // Ecke 0..3 -> (Anfang/Ende, links/rechts)
      data[o + 8] = color.r; data[o + 9] = color.g; data[o + 10] = color.b;
      data[o + 11] = time.value; data[o + 12] = life; data[o + 13] = width; data[o + 14] = seed;
    }
    // Nur die 4 Ecken dieses Abschnitts hochladen, nicht den ganzen Puffer.
    buffer.addUpdateRange(head * 4 * STRIDE, 4 * STRIDE);
    buffer.needsUpdate = true;
    head = (head + 1) % maxSegments;                           // Ring: der älteste Abschnitt wird überschrieben
  }

  // Zackenlinie durch Mittelpunkt-Versatz: Strecke halbieren, Mitte quer versetzen, für beide Hälften wiederholen.
  function fractal(a: THREE.Vector3, b: THREE.Vector3, depth: number, jitter: number, out: THREE.Vector3[]): void {
    if (depth === 0) { out.push(b.clone()); return; }
    const mid = a.clone().lerp(b, 0.5);
    mid.x += (Math.random() * 2 - 1) * jitter; mid.y += (Math.random() * 2 - 1) * jitter * 0.7; mid.z += (Math.random() * 2 - 1) * jitter;
    fractal(a, mid, depth - 1, jitter * 0.55, out);
    fractal(mid, b, depth - 1, jitter * 0.55, out);
  }

  // Ein Blitz von a nach b: 2^depth Abschnitte. Rückgabe: Anzahl geschriebener Abschnitte.
  function bolt(from: THREE.Vector3, to: THREE.Vector3, color: THREE.Color, o: { life?: number; width?: number; depth?: number } = {}): number {
    const pts = [from.clone()];
    fractal(from, to, o.depth ?? 4, Math.min(1.6, from.distanceTo(to) * 0.14), pts);
    const seed = Math.random();                                // ein Wert je Blitz: alle Abschnitte flackern gemeinsam
    for (let i = 1; i < pts.length; i++) pushSegment(pts[i - 1], pts[i], color, o.life ?? 0.26, o.width ?? 0.25, seed);
    return pts.length - 1;
  }

  return { mesh, bolt, pushSegment, data, buffer, head: () => head };
}

// ---- Demo ----------------------------------------------------------------------------------------------------------

function assert(cond: boolean, msg: string): void { if (!cond) throw new Error('Assertion: ' + msg); }

function demo(): void {
  const test = new URLSearchParams(location.search).has('selftest');
  const W = 640, H = 480;
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: test });
  renderer.setPixelRatio(1);
  renderer.setSize(W, H);
  document.body.style.cssText = 'margin: 0; background: #000';
  document.body.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, W / H, 0.1, 100);
  camera.position.set(0, 1, 9);

  const clock = { value: 0 };             // Sekunden; gemeinsames Uniform aller Shader-Effekte
  const sparks = makePointPool(400, 0.35, { floor: () => -2, map: makeGlowTexture() });
  const bolts = makeBoltPool(600, clock);
  scene.add(sparks.points, bolts.mesh);

  const burst = (at: THREE.Vector3): void => {
    const c = new THREE.Color();
    for (let i = 0; i < 60; i++) {
      c.setHSL(0.08 + Math.random() * 0.06, 1, 0.55);
      sparks.put(at.x, at.y, at.z, c, (Math.random() - 0.5) * 6, Math.random() * 6, (Math.random() - 0.5) * 6, 0.6 + Math.random() * 0.9, 9);
    }
  };

  if (test) {
    const white = new THREE.Color(1, 1, 1);
    // --- Punkte-Pool: 4 Plätze, 6 Punkte. Die Punkte 5 und 6 überschreiben die Plätze der Punkte 1 und 2.
    const pool = makePointPool(4, 1);
    const position = pool.points.geometry.getAttribute('position') as THREE.BufferAttribute;
    pool.update(0.016);
    assert(!pool.points.visible && position.version === 0, 'leerer Pool: unsichtbar, kein Upload');
    for (let i = 1; i <= 6; i++) pool.put(i, 0, 0, white, 0, 0, 0, i <= 4 ? 1 : 5, 0);
    assert(pool.live() === 4, 'nie mehr lebende Punkte als Plätze');
    assert(position.getX(0) === 5 && position.getX(1) === 6 && position.getX(2) === 3, 'der älteste Platz wird überschrieben');
    pool.update(0.5);
    assert(pool.points.visible && position.version === 1, 'lebende Punkte: sichtbar, Upload angefordert');
    pool.update(1);
    assert(pool.live() === 2 && position.getY(2) === PARKED && position.getY(0) === 0, 'abgelaufene Punkte werden geparkt');
    pool.update(10);
    pool.update(0.016);
    const versionAtRest = position.version;
    pool.update(0.016);
    assert(pool.live() === 0 && !pool.points.visible && position.version === versionAtRest, 'alles tot: unsichtbar, update tut nichts mehr');
    // Boden: ein fallender Punkt bleibt auf der Bodenhöhe liegen.
    const ground = makePointPool(1, 1, { floor: () => -2 });
    ground.put(0, 0, 0, white, 1, 0, 0, 100, 10);
    for (let i = 0; i < 120; i++) ground.update(1 / 60);
    assert(ground.points.geometry.getAttribute('position').getY(0) === -2, 'Punkt liegt auf dem Boden');

    // --- Blitz-Pool: Ring mit 3 Plätzen.
    const small = makeBoltPool(3, clock);
    const a = new THREE.Vector3(0, 0, 0), b = new THREE.Vector3(1, 0, 0);
    for (let i = 1; i <= 4; i++) small.pushSegment(a, b, white, i, 0.1, 0);
    assert(small.head() === 1 && small.data[12] === 4 && small.data[4 * STRIDE + 12] === 2, 'vierter Abschnitt überschreibt den ersten');
    assert(small.data[6] === 0 && small.data[7] === -1 && small.data[3 * STRIDE + 6] === 1 && small.data[3 * STRIDE + 7] === 1, 'Ecken tragen ihre Lage im Viereck');

    // --- Bild: Blitz ist direkt nach dem Schreiben sichtbar und verschwindet allein durch die Zeit.
    const gl = renderer.getContext(), px = new Uint8Array(W * H * 4);
    const lit = (): number => {
      renderer.render(scene, camera);
      gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
      let n = 0;
      for (let i = 0; i < W * H; i++) if (px[i * 4] + px[i * 4 + 1] + px[i * 4 + 2] > 40) n++;
      return n;
    };
    assert(lit() === 0, 'leere Pools zeichnen nichts (auch nie beschriebene Plätze nicht)');
    clock.value = 10;
    assert(bolts.bolt(new THREE.Vector3(-4, 3, 0), new THREE.Vector3(4, -1, 0), new THREE.Color(0.5, 0.7, 1)) === 16, 'Tiefe 4 ergibt 16 Abschnitte');
    clock.value = 10.05;
    const during = lit();
    assert(during > 300, `Blitz ist sichtbar (${during} Pixel)`);
    const uploads = bolts.buffer.version;
    clock.value = 10.5;                   // Leben 0,26 s ist vorbei; niemand hat den Puffer angefasst
    assert(lit() === 0 && bolts.buffer.version === uploads, 'Blitz verschwindet ohne weiteren Upload');
    burst(new THREE.Vector3(0, 0, 0));
    sparks.update(0.05);
    assert(lit() > 100 && sparks.live() === 60, 'Funken sind sichtbar');
    for (let i = 0; i < 30; i++) for (let k = 0; k < 60; k++) sparks.put(0, 0, 0, white, 0, 0, 0, 1, 0);
    assert(sparks.live() === 400, '1800 weitere Punkte: der Pool bleibt bei 400');
    assert(gl.getError() === gl.NO_ERROR, 'kein WebGL-Fehler');
    console.log('OK partikel-pool-ringpuffer');
    return;
  }

  addEventListener('click', e => {
    const at = new THREE.Vector3((e.clientX / W - 0.5) * 10, (0.5 - e.clientY / H) * 7 + 1, 0);
    burst(at);
    bolts.bolt(new THREE.Vector3(0, 4.5, 0), at, new THREE.Color(0.5, 0.7, 1));
  });
  let last = performance.now();
  renderer.setAnimationLoop(now => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    clock.value += dt;
    sparks.update(dt);
    renderer.render(scene, camera);
  });
}

demo();
