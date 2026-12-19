/*
 * Desktop- oder Lite-Modus einmal beim Laden entscheiden, bei Wechsel neu laden
 *
 * Wozu:      Statt jedes Modul responsiv umzubauen, entscheidet eine Media-Query beim Laden, ob die schwere
 *            Desktop-Fassung oder eine leichte Fassung gebaut wird. Kippt die Query später, lädt die Seite neu.
 * Ablauf:    1. Query einmal auswerten.
 *            2. Klasse auf <html> setzen (CSS hängt nur an dieser Klasse, nicht an einer eigenen @media-Kopie).
 *            3. Nur die passende Fassung bauen (im Bundler: dynamischer Import, damit die andere nicht geladen wird).
 *            4. Auf "change" der Query: location.reload().
 * Herkunft:  eigenes Projekt (privat): src/viewport.ts, src/main.ts; eigenes Projekt (privat): src/main.ts
 * Braucht:   nichts. Im Browser als Modul einbinden; unter Node läuft die Demo mit nachgebautem matchMedia.
 * Starten:   node geraetemodus-einmal-entscheiden.ts
 * Geprüft:   ja, am 2026-11-15 mit node geraetemodus-einmal-entscheiden.ts (nachgebautes matchMedia,
 *            nicht im Browser); am 2026-11-25 zusätzlich tsc --strict ohne Fehler
 */

// max-height gehört dazu: ein 1280×720-Laptop ist breit genug, hat aber zu wenig Höhe für gepinnte Szenen.
export const LITE_QUERY = '(max-width: 900px), (max-height: 760px)';

export type Mode = 'desktop' | 'lite';

// Nur das, was das Muster vom Browser braucht. So lässt es sich ohne Browser prüfen.
interface MediaQueryLike { matches: boolean; addEventListener(type: 'change', listener: () => void): void }
export interface Env {
  matchMedia(query: string): MediaQueryLike;
  rootClasses: { add(name: string): void };
  reload(): void;
}

export async function initDeviceMode(env: Env, builders: Record<Mode, () => void | Promise<void>>): Promise<Mode> {
  const query = env.matchMedia(LITE_QUERY);
  const mode: Mode = query.matches ? 'lite' : 'desktop'; // einmal gelesen, danach nie wieder abgefragt
  if (mode === 'lite') env.rootClasses.add('lite');

  // "change" statt "resize": feuert nur beim Überschreiten der Grenze. Ein resize-Listener würde auf dem
  // Handy bei jedem Ein- und Ausfahren der Adressleiste anspringen.
  // Kein Umbau im laufenden Betrieb: die Szenen haben beim Start gemessen und passen nur zu ihrem Modus.
  query.addEventListener('change', () => env.reload());

  await builders[mode]();
  return mode;
}

// Einstieg im Browser. Die dynamischen Importe sorgen dafür, dass der Bundler zwei Pakete baut und das Handy
// den Desktop-Code gar nicht herunterlädt:
//
//   initDeviceMode(
//     { matchMedia: q => window.matchMedia(q), rootClasses: document.documentElement.classList, reload: () => location.reload() },
//     { desktop: () => import('./desktop').then(m => m.build()), lite: () => import('./lite').then(m => m.build()) },
//   );

// ---------- Demo (Node): matchMedia nachgebaut, Fensterbreite von Hand geändert ----------
if (typeof window === 'undefined') {
  // Typannotation nötig: ohne sie meldet tsc --strict TS2775 bei jedem assert.*; ein statischer Import ginge im Browser-Bundle nicht.
  const assert: typeof import('node:assert/strict') = (await import('node:assert/strict')).default;

  function fakeEnv(width: number, height: number) {
    const listeners: (() => void)[] = [];
    const size = { width, height };
    const matches = () => size.width <= 900 || size.height <= 760;
    let last = matches();
    const classes: string[] = [];
    let reloads = 0;
    const env: Env = {
      matchMedia: () => ({ get matches() { return matches(); }, addEventListener: (_t, l) => { listeners.push(l); } }),
      rootClasses: { add: name => { classes.push(name); } },
      reload: () => { reloads++; },
    };
    // Wie der Browser: "change" nur, wenn sich das Ergebnis der Query ändert.
    const resize = (w: number, h: number) => { size.width = w; size.height = h; if (matches() !== last) { last = matches(); listeners.forEach(l => l()); } };
    return { env, classes, resize, reloads: () => reloads };
  }

  const built: Mode[] = [];
  const builders = { desktop: () => { built.push('desktop'); }, lite: () => { built.push('lite'); } };

  const desktop = fakeEnv(1920, 1080);
  assert.equal(await initDeviceMode(desktop.env, builders), 'desktop');
  assert.deepEqual(desktop.classes, []);
  desktop.resize(1600, 900); // Resize innerhalb des Modus: nichts passiert
  assert.equal(desktop.reloads(), 0);
  desktop.resize(800, 900);  // Grenze überschritten: neu laden, nicht umbauen
  assert.equal(desktop.reloads(), 1);

  const laptop = fakeEnv(1280, 720); // breit, aber zu niedrig
  assert.equal(await initDeviceMode(laptop.env, builders), 'lite');
  assert.deepEqual(laptop.classes, ['lite']);

  assert.deepEqual(built, ['desktop', 'lite']); // je Laden genau eine Fassung gebaut
  console.log('ok: Modus einmal entschieden, Reload nur beim Überschreiten der Grenze');
}
