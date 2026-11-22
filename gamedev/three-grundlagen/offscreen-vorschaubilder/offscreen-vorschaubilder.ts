/*
 * Item-Vorschaubilder aus dem echten 3D-Modell rendern und als data-URL merken
 *
 * Wozu:      Inventar, Shop und Beute-Fenster sollen jedes Teil so zeigen, wie es im Spiel aussieht, ohne gemalte Icons
 *            zu pflegen und ohne 60 kleine 3D-Ansichten gleichzeitig laufen zu lassen. Das Bild wird einmal aus dem
 *            echten Modell gerendert, als data-URL gemerkt und danach als gewöhnliches <img> angezeigt.
 * Ablauf:    1. EIN Offscreen-Renderer für alle Vorschaubilder, erst beim ersten Bedarf angelegt.
 *            2. Cache-Schlüssel aus den SICHTBAREN Eigenschaften bilden (Form, Farbe, Leuchten), nicht aus der Item-ID.
 *            3. Fenster bauen: ist das Bild im Cache, sofort <img>; sonst Platzhalter mit data-Attribut und ein Auftrag.
 *            4. Ein rAF-Loop arbeitet Aufträge ab, pro Frame nur wenige Millisekunden, und nur solange etwas wartet.
 *            5. Je Auftrag: Modell bauen, Geometrien je Material verschmelzen, Kamera auf die Bounding Box einpassen,
 *               rendern, canvas.toDataURL(), Geometrien freigeben.
 *            6. Platzhalter, die noch im Dokument hängen, gegen das <img> tauschen.
 * Herkunft:  AoeGrinder: src/ui/itemThumb.ts
 * Braucht:   three 0.170 (npm i three @types/three), esbuild zum Bündeln. Geprüft mit TypeScript 6, Chromium (Playwright).
 * Starten:   npx esbuild offscreen-vorschaubilder.ts --bundle --format=esm --outfile=offscreen-vorschaubilder.js
 *            dann in einer HTML-Seite: <script type="module" src="offscreen-vorschaubilder.js"></script>
 * Geprüft:   ja, am 2026-11-16 mit tsc --noEmit --strict, esbuild-Bundle und Playwright/Chromium headless (SwiftShader):
 *            Demo baut ein Raster mit 12 Items, prüft Cache-Treffer, Bildinhalt und Abbruch bei geschlossenem Fenster
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const THUMB = {
  px: 128,          // Kantenlänge des Bildes
  yaw: 0.5, pitch: 0.22,   // leicht schräg von vorn und oben: flache Teile wirken sonst wie ein Strich
  pad: 1.1,         // Rand um das Modell
  budgetMs: 6,      // so lange darf der Loop pro Frame Modelle bauen
  batch: 8,         // höchstens so viele Bilder pro Frame
};

// ---------- Das Item und sein Aussehen ----------
type Item = { id: number; shape: 'sword' | 'shield' | 'orb'; color: number; glow: boolean; damage: number };

// Schlüssel nach AUSSEHEN. Zwei Schwerter mit verschiedener ID und verschiedenem Schaden, aber gleicher Form und Farbe
// teilen sich ein Bild. Mit der ID als Schlüssel würde jedes gefundene Teil neu gerendert und der Cache wüchse endlos.
// Umgekehrt muss ALLES Sichtbare in den Schlüssel, sonst zeigt ein Teil das Bild eines anderen.
const lookKey = (it: Item) => `${it.shape}:${it.color.toString(16)}:${it.glow ? 1 : 0}`;

// ---------- Modell bauen: wenige Meshes ----------
// Geteilte Materialien, einmal angelegt. Farbe kommt aus Vertex-Farben, also reicht ein Material je Art.
let materials: { lit: THREE.Material; glow: THREE.Material } | null = null;
const mats = () => materials ??= {
  lit: new THREE.MeshToonMaterial({ vertexColors: true }),
  glow: new THREE.MeshBasicMaterial({ vertexColors: true }),     // unbeleuchtet = leuchtet
};

type Part = { geo: THREE.BufferGeometry; color: number; glow?: boolean; at?: [number, number, number] };

function partsOf(it: Item): Part[] {
  if (it.shape === 'sword') return [
    { geo: new THREE.BoxGeometry(0.08, 1, 0.02), color: it.color, glow: it.glow, at: [0, 0.6, 0] },
    { geo: new THREE.BoxGeometry(0.34, 0.05, 0.05), color: 0x6a5020, at: [0, 0.08, 0] },
    { geo: new THREE.CylinderGeometry(0.025, 0.025, 0.22, 6), color: 0x3a2a18, at: [0, -0.05, 0] },
  ];
  if (it.shape === 'shield') return [
    { geo: new THREE.CylinderGeometry(0.4, 0.4, 0.05, 20).rotateX(Math.PI / 2), color: it.color },
    { geo: new THREE.SphereGeometry(0.09, 10, 8), color: 0xd0d0d8, glow: it.glow, at: [0, 0, 0.05] },
  ];
  return [{ geo: new THREE.SphereGeometry(0.3, 16, 12), color: it.color, glow: it.glow }];
}

// Teile je Material zu einer Geometrie verschmelzen: ein Draw Call je Material statt einem je Teil.
// Für ein einzelnes Bild wäre das egal; es zählt, wenn beim Öffnen eines Fensters 60 Bilder nacheinander entstehen.
function buildModel(it: Item) {
  const buckets: Record<'lit' | 'glow', THREE.BufferGeometry[]> = { lit: [], glow: [] };
  for (const p of partsOf(it)) {
    // Ohne Index und nur position/normal/color: mergeGeometries verlangt überall dieselben Attribute.
    const g = p.geo.index ? p.geo.toNonIndexed() : p.geo.clone();
    p.geo.dispose();
    g.deleteAttribute('uv');
    if (p.at) g.translate(...p.at);
    const c = new THREE.Color(p.color), col = new Float32Array(g.attributes.position.count * 3);
    for (let i = 0; i < col.length; i += 3) col.set([c.r, c.g, c.b], i);
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    buckets[p.glow ? 'glow' : 'lit'].push(g);
  }
  const root = new THREE.Group(), own: THREE.BufferGeometry[] = [];
  for (const kind of ['lit', 'glow'] as const) {
    if (!buckets[kind].length) continue;
    const merged = mergeGeometries(buckets[kind]);
    for (const g of buckets[kind]) g.dispose();
    own.push(merged);
    root.add(new THREE.Mesh(merged, mats()[kind]));
  }
  // dispose: Geometrien liegen auf der Grafikkarte, der Garbage Collector räumt sie NICHT weg.
  return { root, dispose: () => { for (const g of own) g.dispose(); } };
}

// ---------- Geteilter Offscreen-Renderer ----------
// Einer für alle Bilder: Browser erlauben nur etwa 8 bis 16 WebGL-Kontexte je Seite und verwerfen dann den ältesten,
// das wäre der des Spiels. Die Zeichenfläche hängt nicht im Dokument und kostet keinen Draw Call in der Spielszene.
let studio: { renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.OrthographicCamera; pivot: THREE.Group } | null = null;
export const stats = { renders: 0 };   // nur für die Prüfung

function getStudio() {
  if (studio) return studio;
  // alpha: true = durchsichtiger Hintergrund, das Bild passt auf jedes Feld im Inventar.
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
  renderer.setPixelRatio(1);                       // feste Bildgröße, unabhängig vom Display
  renderer.setSize(THUMB.px, THUMB.px, false);
  renderer.setClearColor(0x000000, 0);
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x505060, 1.6));
  const key = new THREE.DirectionalLight(0xffffff, 1.8);
  key.position.set(1, 2, 3);
  scene.add(key);
  const pivot = new THREE.Group();
  pivot.rotation.set(THUMB.pitch, THUMB.yaw, 0);
  scene.add(pivot);
  // Orthografisch: kein perspektivisches Verzerren, das Einpassen ist reine Bounding-Box-Rechnung.
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
  return (studio = { renderer, scene, camera, pivot });
}

// Rendert ein Modell und liefert die data-URL. Wirft, wenn WebGL fehlt; der Aufrufer fängt das ab.
function snap(it: Item): string {
  const s = getStudio(), model = buildModel(it);
  try {
    s.pivot.add(model.root);
    s.pivot.updateMatrixWorld(true);
    // Box NACH der Drehung messen, sonst ragt das schräg gestellte Modell aus dem Bild.
    const box = new THREE.Box3().setFromObject(s.pivot);
    const size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
    const half = Math.max(size.x, size.y) / 2 * THUMB.pad;
    s.camera.left = -half; s.camera.right = half; s.camera.top = half; s.camera.bottom = -half;
    s.camera.position.set(center.x, center.y, center.z + 10);
    s.camera.lookAt(center);
    s.camera.updateProjectionMatrix();
    s.renderer.render(s.scene, s.camera);
    stats.renders++;
    // toDataURL im selben Durchlauf wie render(): ohne preserveDrawingBuffer darf der Browser den Puffer danach leeren.
    // Ein späterer Aufruf (z. B. nach einem await) liefert dann ein leeres Bild.
    return s.renderer.domElement.toDataURL('image/png');
  } finally {
    s.pivot.remove(model.root);
    model.dispose();
  }
}

// ---------- Cache und Nachladen ----------
// '' = Rendern ist gescheitert; auch das wird gemerkt, damit ein kaputtes Teil nicht in jedem Frame neu versucht wird.
const cache = new Map<string, string>();
const jobs = new Map<string, Item>();
let loopId = 0;

const imgHtml = (src: string) => `<img class="thumb" src="${src}" alt="" draggable="false" width="${THUMB.px}" height="${THUMB.px}">`;
// Der Schlüssel landet in einem HTML-Attribut und in einem CSS-Selektor: alles außer harmlosen Zeichen ersetzen.
const attr = (key: string) => key.replace(/[^\w:.,-]/g, '_');
const spotsOf = (key: string) => document.querySelectorAll<HTMLElement>(`[data-thumb="${attr(key)}"]`);

function finish(key: string, src: string) {
  cache.set(key, src);
  for (const spot of spotsOf(key)) {
    if (src) spot.outerHTML = imgHtml(src);
    else spot.removeAttribute('data-thumb');       // ohne Bild bleibt der Ersatzinhalt stehen
  }
}

function pump() {
  loopId = 0;
  const start = performance.now();
  let made = 0;
  for (const [key, item] of jobs) {
    jobs.delete(key);
    // Fenster inzwischen geschlossen oder neu gebaut: kein Platzhalter mehr da, also nichts rechnen.
    if (!spotsOf(key).length) continue;
    let src = '';
    try { src = snap(item); } catch { src = ''; }
    finish(key, src);
    // Zeitbudget pro Frame: 60 Bilder am Stück würden das Öffnen des Fensters sichtbar stocken lassen.
    if (++made >= THUMB.batch || performance.now() - start > THUMB.budgetMs) break;
  }
  if (jobs.size) loopId = requestAnimationFrame(pump);   // der Loop läuft nur, solange etwas wartet
}

// HTML für ein Feld: fertiges Bild oder Platzhalter mit Ersatzinhalt (Text, SVG), der später getauscht wird.
// `trustedFallbackHtml` landet ungeprüft im innerHTML: nur eigene Konstanten ('?', ein SVG aus dem Code),
// nie Item-Namen oder anderen Text von Nutzern oder Servern (XSS). Solchen Text vorher HTML-escapen.
export function thumbHtml(it: Item, trustedFallbackHtml: string): string {
  const key = lookKey(it), hit = cache.get(key);
  if (hit !== undefined) return hit ? imgHtml(hit) : trustedFallbackHtml;
  jobs.set(key, it);                               // Map: derselbe Schlüssel zweimal im Fenster ergibt EINEN Auftrag
  if (!loopId) loopId = requestAnimationFrame(pump);
  return `<span class="thumb-wait" data-thumb="${attr(key)}">${trustedFallbackHtml}</span>`;
}

// Sofort-Variante für ein einzelnes Bild (z. B. gerade gefundenes Teil).
export function thumbNow(it: Item): string {
  const key = lookKey(it), hit = cache.get(key);
  if (hit !== undefined) return hit;
  let src = '';
  try { src = snap(it); } catch { src = ''; }
  cache.set(key, src);
  return src;
}

// ---------------------------------------------------------------- Demo
function assert(ok: boolean, msg: string) { if (!ok) throw new Error('Assertion: ' + msg); }
const frames = (n: number) => new Promise<void>(done => { const step = () => (n-- > 0 ? requestAnimationFrame(step) : done()); step(); });

// Zählt deckende Pixel eines Bildes: ein leeres (durchsichtiges) Bild hätte 0.
async function opaquePixels(src: string): Promise<number> {
  const img = new Image();
  img.src = src;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = c.height = THUMB.px;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(img, 0, 0);
  const data = ctx.getImageData(0, 0, THUMB.px, THUMB.px).data;
  let n = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] > 200) n++;
  return n;
}

async function demo() {
  document.body.style.cssText = 'margin:0;background:#20242c;color:#ccc;font:12px sans-serif';
  // 12 Items, aber nur 4 verschiedene Aussehen: IDs und Schaden unterscheiden sich, das Bild nicht.
  const looks: Pick<Item, 'shape' | 'color' | 'glow'>[] = [
    { shape: 'sword', color: 0xb8c4d0, glow: false }, { shape: 'sword', color: 0x66ccff, glow: true },
    { shape: 'shield', color: 0x8a4a2a, glow: false }, { shape: 'orb', color: 0xff8040, glow: true },
  ];
  const items: Item[] = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, damage: 10 + i, ...looks[i % looks.length] }));

  const grid = document.createElement('div');
  grid.style.cssText = 'display:grid;grid-template-columns:repeat(6,136px);gap:4px;padding:8px';
  grid.innerHTML = items.map(it => `<div class="cell">${thumbHtml(it, '?')}</div>`).join('');
  document.body.append(grid);
  assert(grid.querySelectorAll('.thumb-wait').length === 12 && stats.renders === 0, 'erst Platzhalter, noch nichts gerendert');

  await frames(6);
  assert(grid.querySelectorAll('img.thumb').length === 12 && !grid.querySelector('.thumb-wait'), 'alle Platzhalter getauscht');
  assert(stats.renders === 4, `12 Items, 4 Aussehen, ${stats.renders} Renderläufe`);

  // Bildinhalt: echte PNGs mit Inhalt, verschiedene Aussehen ergeben verschiedene Bilder.
  const srcs = [...grid.querySelectorAll<HTMLImageElement>('img.thumb')].map(i => i.src);
  assert(srcs.every(s => s.startsWith('data:image/png;base64,')), 'data-URLs');
  assert(srcs[0] === srcs[4] && srcs[0] !== srcs[1], 'gleiches Aussehen = gleiches Bild');
  const filled = await opaquePixels(srcs[0]);
  assert(filled > 200 && filled < THUMB.px * THUMB.px, `Modell im Bild, Hintergrund durchsichtig (${filled} Pixel)`);

  // Zweites Fenster mit denselben Teilen: sofort Bilder, kein Renderlauf.
  const again = thumbHtml({ id: 99, shape: 'sword', color: 0xb8c4d0, glow: false, damage: 500 }, '?');
  assert(again.startsWith('<img') && stats.renders === 4, 'Cache-Treffer trotz anderer ID und anderem Schaden');

  // Fenster wird geschlossen, bevor das Bild dran war: der Auftrag verfällt, ohne zu rendern.
  const closed = document.createElement('div');
  closed.innerHTML = thumbHtml({ id: 100, shape: 'orb', color: 0x40ff80, glow: false, damage: 1 }, '?');
  document.body.append(closed);
  closed.remove();
  await frames(3);
  assert(stats.renders === 4, 'kein Rendern für ein geschlossenes Fenster');

  // Sofort-Variante rendert und merkt.
  assert(thumbNow({ id: 101, shape: 'orb', color: 0x40ff80, glow: false, damage: 1 }).startsWith('data:image/png') && stats.renders === 5, 'thumbNow');
  assert(thumbNow({ id: 102, shape: 'orb', color: 0x40ff80, glow: false, damage: 2 }) !== '' && stats.renders === 5, 'thumbNow aus dem Cache');

  console.log(`demo ok: 12 Felder, ${stats.renders} Renderläufe, ${cache.size} Bilder im Cache`);
}

demo();
