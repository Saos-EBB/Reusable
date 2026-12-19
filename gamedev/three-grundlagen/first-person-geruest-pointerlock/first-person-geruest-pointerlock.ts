/*
 * First-Person-Gerüst mit three.js: Renderer nach Gerät, Pointer Lock, Tasten, Loop, Resize
 *
 * Wozu:      Kleinstes vollständiges Gerüst für ein Spiel aus der Ich-Perspektive im Browser: umsehen mit der Maus,
 *            laufen mit WASD, Wände aus einer Textkarte, die zugleich die Kollision liefert.
 * Ablauf:    1. Renderer passend zum Gerät anlegen (Antialiasing nur bei niedrigem Pixel-Ratio, Pixel-Ratio gedeckelt).
 *            2. Karte als Zeichen-Raster: '#' wird zu einem Wandwürfel UND ist die Kollisionsabfrage.
 *            3. Tasten als "gerade gehalten"-Tabelle merken (keydown/keyup), nicht auf einzelne Ereignisse reagieren.
 *            4. Klick auf die Zeichenfläche fordert Pointer Lock an; mousemove liefert dann relative Bewegung.
 *            5. Verliert die Seite den Pointer Lock (Esc, Tab-Wechsel), ist das das Signal für die Pause.
 *            6. rAF-Loop: dt deckeln, bewegen mit Kollision je Achse, Kamera setzen, rendern.
 *            7. Bei Resize Puffergröße und Seitenverhältnis der Kamera anpassen.
 * Herkunft:  eigenes Projekt (privat): src/eigenes Projekt (privat)/horror.ts (Abschnitte Renderer/Resize, Input/Pointer Lock, Loop)
 * Braucht:   three 0.170 (npm i three @types/three), esbuild zum Bündeln. Geprüft mit TypeScript 6, Chromium (Playwright).
 * Starten:   npx esbuild first-person-geruest-pointerlock.ts --bundle --format=esm --outfile=first-person-geruest-pointerlock.js
 *            dann in einer HTML-Seite: <script type="module" src="first-person-geruest-pointerlock.js"></script>
 *            Klick ins Bild fängt die Maus, WASD läuft, Esc gibt die Maus frei und pausiert.
 * Geprüft:   ja, am 2026-11-16 mit tsc --noEmit --strict, esbuild-Bundle und Playwright/Chromium headless (SwiftShader):
 *            Demo am Dateiende (Laufen, Wandkollision, Blickgrenzen, abgelehnter Pointer Lock) ohne Konsolenfehler.
 *            Echte Mausbewegung mit Pointer Lock lässt sich headless nicht prüfen.
 */

import * as THREE from 'three';

// ---------- Karte: eine Zeichenkette je Reihe. '#' = Wand, 'S' = Start, '.' = frei ----------
const MAP = [
  '#######',
  '#.....#',
  '#.#.#.#',
  '#..S..#',
  '#######',
];
const CELL = 2;            // Kantenlänge einer Zelle in Metern
const RADIUS = 0.3;        // Körperradius: so nah kommt die Kamera an eine Wand
const SPEED = 3;           // m/s
const EYE = 1.6;

// Alles außerhalb der Karte gilt als Wand, dann braucht die Karte keinen lückenlosen Rand.
const isWall = (x: number, z: number) => (MAP[Math.floor(z / CELL)]?.[Math.floor(x / CELL)] ?? '#') === '#';
// Körper als Quadrat mit Seitenlänge 2·RADIUS: frei, wenn keine der vier Ecken in einer Wand steckt.
const blocked = (x: number, z: number) =>
  isWall(x - RADIUS, z - RADIUS) || isWall(x + RADIUS, z - RADIUS) || isWall(x - RADIUS, z + RADIUS) || isWall(x + RADIUS, z + RADIUS);

export function createGame() {
  // ---------- Renderer ----------
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'display:block;width:100vw;height:100vh';
  document.body.prepend(canvas);
  const dpr = window.devicePixelRatio || 1;
  const renderer = new THREE.WebGLRenderer({
    canvas,
    // MSAA nur dort, wo es billig ist. Auf hochauflösenden Displays sind Kanten ohnehin fein, MSAA kostet dort viel.
    antialias: dpr < 1.5,
    // Laptops mit zwei Grafikchips nehmen sonst oft den sparsamen.
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(dpr, 1.5));
  renderer.shadowMap.enabled = true;
  // PCFShadowMap statt PCFSoftShadowMap: Soft kostet deutlich mehr und ist in neueren three.js-Versionen abgekündigt.
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x101418);
  scene.fog = new THREE.FogExp2(0x101418, 0.06);
  // far knapp hinter der Nebelgrenze: was der Nebel verschluckt, muss nicht gezeichnet werden.
  const camera = new THREE.PerspectiveCamera(72, 1, 0.08, 40);
  // Reihenfolge YXZ: erst um die Hochachse drehen (yaw), dann nicken (pitch). Mit der Vorgabe XYZ kippt der Horizont.
  camera.rotation.order = 'YXZ';

  // false als drittes Argument: three.js setzt dann NICHT style.width/height. Die Größe auf der Seite bestimmt das CSS,
  // setSize legt nur die Auflösung des Zeichenpuffers fest.
  const resize = () => {
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
  };
  window.addEventListener('resize', resize);
  resize();

  // ---------- Welt aus der Karte ----------
  scene.add(new THREE.HemisphereLight(0x8090a0, 0x202018, 0.8));
  const sun = new THREE.DirectionalLight(0xfff0e0, 1.5);
  sun.position.set(4, 10, 2);
  sun.castShadow = true;
  sun.shadow.camera.left = sun.shadow.camera.bottom = -12;   // Schattenkamera auf die Kartengröße zuschneiden,
  sun.shadow.camera.right = sun.shadow.camera.top = 12;      // sonst verteilt sich die Schattenauflösung auf Leere
  scene.add(sun);

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(MAP[0].length * CELL, MAP.length * CELL), new THREE.MeshStandardMaterial({ color: 0x3a3f44 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(MAP[0].length * CELL / 2, 0, MAP.length * CELL / 2);
  floor.receiveShadow = true;
  scene.add(floor);

  // Alle Wände als EIN InstancedMesh: ein Draw Call statt einem je Würfel.
  const wallCells = MAP.flatMap((row, r) => [...row].flatMap((ch, c) => (ch === '#' ? [{ r, c }] : [])));
  const walls = new THREE.InstancedMesh(new THREE.BoxGeometry(CELL, 3, CELL), new THREE.MeshStandardMaterial({ color: 0x8a7f70 }), wallCells.length);
  const m = new THREE.Matrix4();
  wallCells.forEach(({ r, c }, i) => walls.setMatrixAt(i, m.makeTranslation((c + 0.5) * CELL, 1.5, (r + 0.5) * CELL)));
  walls.castShadow = walls.receiveShadow = true;
  scene.add(walls);

  // ---------- Spielerzustand ----------
  const startRow = MAP.findIndex(row => row.includes('S'));
  const pos = new THREE.Vector3((MAP[startRow].indexOf('S') + 0.5) * CELL, EYE, (startRow + 0.5) * CELL);
  let yaw = 0, pitch = 0;          // yaw 0 blickt nach -z (Vorgabe der three.js-Kamera)
  let locked = false, paused = false, running = true;

  // ---------- Tasten ----------
  // e.code statt e.key: code ist die Lage der Taste auf der Tastatur. WASD liegt so auch auf AZERTY richtig,
  // und Shift oder Feststelltaste ändern nichts (e.key wäre dann "W" statt "w").
  const keys: Record<string, boolean> = {};
  window.addEventListener('keydown', e => { keys[e.code] = true; });
  window.addEventListener('keyup', e => { keys[e.code] = false; });
  // Verliert das Fenster den Fokus, kommt das keyup nie an und die Figur läuft für immer weiter.
  window.addEventListener('blur', () => { for (const code in keys) keys[code] = false; });

  // ---------- Maus-Blick ----------
  const look = (dx: number, dy: number, sensitivity = 0.0022) => {
    yaw -= dx * sensitivity;
    // Nicken begrenzen: bei ±90° würde die Kamera überschlagen und links/rechts vertauschen.
    pitch = Math.max(-1.3, Math.min(1.3, pitch - dy * sensitivity));
  };

  // requestPointerLock ist je nach Browser unterschiedlich: ältere geben nichts zurück, neuere ein Promise, das
  // abgelehnt wird (kein Nutzer-Klick, zu schnell nach Esc), manche werfen direkt. Alle drei Fälle abfangen,
  // sonst steht ein "Uncaught (in promise)" in der Konsole. Als Ausweichweg bleibt Ziehen mit gedrückter Maustaste.
  const lock = () => {
    try {
      const p = canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      p?.catch?.(() => {});
    } catch { /* Ziehen bleibt als Ausweichweg */ }
  };

  let dragging = false;
  // pointerlockchange ist die einzige verlässliche Quelle für "Maus gefangen?". Der Nutzer kann den Lock jederzeit
  // mit Esc lösen, ohne dass die Seite ein keydown für Escape sieht. Deshalb hier pausieren, nicht in keydown.
  document.addEventListener('pointerlockchange', () => {
    locked = document.pointerLockElement === canvas;
    if (!locked && running) paused = true;
  });
  // movementX/Y: relative Bewegung seit dem letzten Ereignis; nur damit geht "endlos drehen" ohne Bildschirmrand.
  document.addEventListener('mousemove', e => {
    if (locked) look(e.movementX, e.movementY);
    else if (dragging) look(e.movementX, e.movementY, 0.004);
  });
  canvas.addEventListener('mousedown', () => { paused = false; if (!locked) { lock(); dragging = true; } });
  window.addEventListener('mouseup', () => { dragging = false; });
  canvas.addEventListener('contextmenu', e => e.preventDefault());   // Rechtsklick ist im Spiel eine Taste

  // ---------- Simulation ----------
  function update(dt: number) {
    const forward = (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0);
    const strafe = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0);
    if (forward || strafe) {
      // Diagonal nicht schneller als geradeaus: Richtungsvektor auf Länge 1 bringen.
      const len = Math.hypot(forward, strafe);
      const step = SPEED * dt / len;
      const dx = (-Math.sin(yaw) * forward + Math.cos(yaw) * strafe) * step;
      const dz = (-Math.cos(yaw) * forward - Math.sin(yaw) * strafe) * step;
      // Je Achse einzeln prüfen: läuft man schräg gegen eine Wand, gleitet man an ihr entlang, statt zu kleben.
      if (!blocked(pos.x + dx, pos.z)) pos.x += dx;
      if (!blocked(pos.x, pos.z + dz)) pos.z += dz;
    }
    camera.position.copy(pos);
    camera.rotation.set(pitch, yaw, 0);
  }

  // ---------- Loop ----------
  let last = performance.now(), drewPaused = false;
  function frame(t: number) {
    if (!running) return;
    requestAnimationFrame(frame);
    // dt in Sekunden, auf 50 ms gedeckelt: nach einem Tab-Wechsel springt man sonst durch Wände.
    const dt = Math.min(0.05, (t - last) / 1000);
    last = t;
    if (!paused) { update(dt); drewPaused = false; }
    else if (drewPaused) return;              // Pause: ein Bild zeichnen, danach nichts mehr tun (spart Akku)
    else drewPaused = true;
    renderer.render(scene, camera);
  }
  requestAnimationFrame(frame);

  return {
    renderer, camera, pos, keys, update, look, lock,
    get yaw() { return yaw; }, get pitch() { return pitch; }, get paused() { return paused; },
    stop() { running = false; },
  };
}

// ---------------------------------------------------------------- Demo
function assert(ok: boolean, msg: string) { if (!ok) throw new Error('Assertion: ' + msg); }

const game = createGame();
const press = (code: string, down = true) => window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code }));

// Vorwärts (nach -z): zwei Zellen frei, dann Wand. Die Figur bleibt RADIUS vor der Wand stehen.
const startZ = game.pos.z;
press('KeyW');
for (let i = 0; i < 200; i++) game.update(0.05);
assert(game.pos.z < startZ - 3, 'läuft vorwärts');
assert(Math.abs(game.pos.z - (CELL + RADIUS)) < SPEED * 0.05, `bleibt vor der Wand stehen: z = ${game.pos.z.toFixed(2)}`);
press('KeyW', false);

// Schräg in eine Ecke: an der Wand entlang gleiten statt hängen bleiben.
press('KeyW'); press('KeyD');
const beforeX = game.pos.x;
for (let i = 0; i < 20; i++) game.update(0.05);
assert(game.pos.x > beforeX + 1, 'gleitet an der Wand entlang');
press('KeyW', false); press('KeyD', false);

// Fokusverlust lässt keine Taste hängen.
press('KeyS');
window.dispatchEvent(new Event('blur'));
assert(!game.keys.KeyS, 'blur löst alle Tasten');

// Blick: Nicken ist begrenzt.
game.look(100, -100000);
assert(game.pitch === 1.3 && game.yaw < 0, 'pitch geklemmt, yaw frei');

// Pointer Lock ohne echten Klick wird vom Browser abgelehnt: darf weder werfen noch einen Konsolenfehler erzeugen.
game.lock();

requestAnimationFrame(() => requestAnimationFrame(() => {
  assert(game.renderer.info.render.calls >= 2, 'Boden und Wände werden gezeichnet');
  console.log(`demo ok: Position ${game.pos.x.toFixed(2)}/${game.pos.z.toFixed(2)}, ${game.renderer.info.render.calls} Draw Calls`);
}));
