/*
 * Virtueller Joystick für Touch-Geräte, der Tastatur-Ereignisse simuliert
 *
 * Wozu:      Ein eingebettetes Spiel (DOS-Emulator, altes Canvas-Spiel) hört nur auf Tastatur. Statt das Spiel umzubauen,
 *            erzeugt ein Overlay echte `KeyboardEvent`s am Fenster: für das Spiel sieht es aus wie eine Tastatur.
 * Ablauf:    1. Stick: Abstand und Richtung des Fingers zur Mitte des Sticks berechnen, Knubbel mitführen.
 *            2. Linker Stick: Richtung in eine Menge gewünschter Pfeiltasten übersetzen (Diagonale = zwei Tasten).
 *            3. Gewünschte Menge mit den gehaltenen Tasten abgleichen: erst loslassen, was nicht mehr gilt, dann Neues drücken.
 *            4. Rechter Stick: Berühren = Feuer, nach oben schieben = zusätzlich "Benutzen".
 *            5. Finger weg oder Berührung abgebrochen: alles loslassen, Knubbel zurück in die Mitte.
 *            6. Vollbild und Querformat-Sperre auf Knopfdruck (brauchen eine Nutzergeste).
 * Herkunft:  eigenes Projekt (privat)/frontend/b2b-cv: lib/easter/DoomEgg.tsx, public/vendor/js-dos/README.md
 * Braucht:   nichts (Browser). Geprüft mit TypeScript 6 und Chromium (Playwright). Markup: touch-joystick-ueber-emulator.html,
 *            Layout: touch-joystick-ueber-emulator.css. React-Fassung derselben Logik: touch-joystick-ueber-emulator.tsx.
 * Starten:   tsc --target es2022 --module es2022 --lib es2022,dom --strict touch-joystick-ueber-emulator.ts
 *            dann touch-joystick-ueber-emulator.html über einen lokalen Server öffnen (siehe dort).
 * Geprüft:   ja, am 2026-11-16 mit tsc (Befehl oben) und Playwright/Chromium headless (Touch-Kontext, ?selftest)
 *
 * Zum Emulator selbst (hier nicht eingebunden, die Demo nutzt einen Stellvertreter):
 *  - Die Bibliothek ins eigene Repo legen und von dort laden. Vom CDN geladen, geht bei jedem Aufruf die IP des
 *    Besuchers an einen Dritten.
 *  - Der Bibliothek den Ordner ihrer Emulator-Dateien ausdrücklich nennen (bei js-dos: `pathPrefix`). Sonst lädt sie
 *    ihr WASM trotz lokaler .js wieder vom CDN nach.
 *  - Die Content-Security-Policy muss für WASM `script-src 'wasm-unsafe-eval'` und für die Worker `worker-src blob:`
 *    erlauben. `connect-src 'self'` blockt nebenbei Telemetrie, die in der Bibliothek steckt.
 */

type Key = readonly [key: string, code: string];
const UP: Key = ['ArrowUp', 'ArrowUp'], DOWN: Key = ['ArrowDown', 'ArrowDown'];
const LEFT: Key = ['ArrowLeft', 'ArrowLeft'], RIGHT: Key = ['ArrowRight', 'ArrowRight'];
const FIRE: Key = ['Control', 'ControlLeft'], USE: Key = [' ', 'Space'];

// Emulatoren hören meist am Fenster. Solche Ereignisse haben `isTrusted === false`: Seiten-Code, der NUR auf echte
// Tasten reagieren soll (z. B. "Escape schließt das Overlay"), prüft `e.isTrusted` und ignoriert die simulierten.
function sendKey(type: 'keydown' | 'keyup', [key, code]: Key): void {
  window.dispatchEvent(new KeyboardEvent(type, { key, code, bubbles: true, cancelable: true }));
}

// Hält fest, welche Tasten dieses Bedienelement gerade "drückt", und gleicht gegen einen Wunschzustand ab.
// Reihenfolge ist wichtig: ERST loslassen, DANN drücken. Wer beim Wechsel von links nach rechts das keyup für links
// vergisst, hat eine hängende Taste und die Figur läuft für immer.
// Tasten, die gleich bleiben, werden nicht angefasst: kein keyup/keydown-Flattern bei jeder Fingerbewegung.
class HeldKeys {
  private readonly held = new Map<string, Key>();
  set(wanted: readonly Key[]): void {
    const codes = new Set(wanted.map(k => k[1]));
    for (const [code, k] of this.held) if (!codes.has(code)) { this.held.delete(code); sendKey('keyup', k); }
    for (const k of wanted) if (!this.held.has(k[1])) { this.held.set(k[1], k); sendKey('keydown', k); }
  }
}

// Verbindet ein Stick-Element mit einer Funktion, die aus der Auslenkung Tasten macht.
// dx/dy sind Bruchteile der Stick-Breite (-0.5 .. 0.5 am Rand), `touching` ist beim Loslassen false.
function attachStick(base: HTMLElement, toKeys: (dx: number, dy: number, touching: boolean) => readonly Key[]): void {
  const nub = base.querySelector<HTMLElement>('.pad-nub');
  const keys = new HeldKeys();
  let pointerId: number | null = null;

  const move = (e: PointerEvent): void => {
    if (e.pointerId !== pointerId) return;           // zweiter Finger auf demselben Stick zählt nicht
    e.preventDefault();
    const rect = base.getBoundingClientRect();       // jedes Mal neu: das Layout ändert sich beim Drehen des Geräts
    const dx = e.clientX - (rect.left + rect.width / 2), dy = e.clientY - (rect.top + rect.height / 2);
    const r = Math.min(Math.hypot(dx, dy), rect.width * 0.4), angle = Math.atan2(dy, dx);
    if (nub) nub.style.transform = `translate(${Math.cos(angle) * r}px, ${Math.sin(angle) * r}px)`;
    keys.set(toKeys(dx / rect.width, dy / rect.width, true));
  };
  const end = (e: PointerEvent): void => {
    if (e.pointerId !== pointerId) return;
    pointerId = null;
    keys.set(toKeys(0, 0, false));
    if (nub) nub.style.transform = 'translate(0, 0)';
  };

  // Pointer-Ereignisse statt touchstart/touchmove: jeder Finger hat seine eigene pointerId, und mit setPointerCapture
  // kommen seine Bewegungen weiter hier an, auch wenn er den Stick verlässt. Bei Touch-Ereignissen ist `touches[0]`
  // der zuerst aufgesetzte Finger der ganzen Seite: mit zwei Sticks liest man so leicht den Finger des anderen Sticks.
  base.addEventListener('pointerdown', e => {
    if (pointerId !== null) return;
    pointerId = e.pointerId;
    base.setPointerCapture(e.pointerId);
    move(e);
  });
  base.addEventListener('pointermove', move);
  base.addEventListener('pointerup', end);
  base.addEventListener('pointercancel', end);       // Anruf, Systemgeste, Tab-Wechsel: ohne das bleibt die Taste hängen
}

// Linker Stick: acht Richtungen aus zwei Achsen. Kleine Auslenkungen (Deadzone) zählen nicht.
const MOVE_DEAD = 0.15;
function moveKeys(dx: number, dy: number, touching: boolean): Key[] {
  if (!touching || Math.hypot(dx, dy) < MOVE_DEAD) return [];
  const keys: Key[] = [];
  if (dy < -MOVE_DEAD) keys.push(UP);
  if (dy > MOVE_DEAD) keys.push(DOWN);
  if (dx < -MOVE_DEAD) keys.push(LEFT);
  if (dx > MOVE_DEAD) keys.push(RIGHT);
  return keys;
}

// Rechter Stick: schon das Berühren feuert, nach oben geschoben kommt "Benutzen" dazu. Zwei Aktionen, ein Daumen.
const ACTION_DEAD = 0.12;
function actionKeys(_dx: number, dy: number, touching: boolean): Key[] {
  if (!touching) return [];
  return dy < -ACTION_DEAD ? [FIRE, USE] : [FIRE];
}

// Einfacher Knopf: gedrückt halten = Taste gehalten.
function attachButton(el: HTMLElement, key: Key): void {
  const keys = new HeldKeys();
  el.addEventListener('pointerdown', e => { e.preventDefault(); el.setPointerCapture(e.pointerId); keys.set([key]); });
  el.addEventListener('pointerup', () => keys.set([]));
  el.addEventListener('pointercancel', () => keys.set([]));
}

// Vollbild und Querformat. Beides nur aus einer Nutzergeste heraus erlaubt und beides darf fehlschlagen
// (iOS Safari kennt für beliebige Elemente kein Vollbild, die Sperre gibt es fast nur auf Android).
async function toggleFullscreen(el: HTMLElement): Promise<void> {
  try {
    if (document.fullscreenElement) { await document.exitFullscreen(); return; }
    await el.requestFullscreen();
    const orientation = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
    await orientation.lock?.('landscape');           // fehlt in den TypeScript-Typen und in vielen Browsern
  } catch { /* nicht verfügbar oder abgelehnt: dann eben ohne */ }
}

export function mountTouchControls(root: ParentNode, frame: HTMLElement): void {
  for (const el of root.querySelectorAll<HTMLElement>('[data-stick]')) attachStick(el, el.dataset.stick === 'move' ? moveKeys : actionKeys);
  for (const el of root.querySelectorAll<HTMLElement>('[data-key]')) attachButton(el, [el.dataset.key ?? '', el.dataset.code ?? '']);
  root.querySelector('#fullscreen')?.addEventListener('pointerdown', e => { e.preventDefault(); void toggleFullscreen(frame); });
}

// ---- Demo: ein Stellvertreter für den Emulator ---------------------------------------------------------------------

function assert(cond: boolean, msg: string): void { if (!cond) throw new Error('Assertion: ' + msg); }

const screenEl = document.getElementById('screen');
const frameEl = document.getElementById('frame');
const down = new Set<string>();
const log: string[] = [];
// So hört ein Emulator zu: am Fenster, auf keydown/keyup. Er merkt nicht, dass keine Tastatur dahinter steckt.
for (const type of ['keydown', 'keyup'] as const) {
  window.addEventListener(type, e => {
    if (type === 'keydown') down.add(e.code); else down.delete(e.code);
    log.push(`${type === 'keydown' ? '+' : '-'}${e.code}`);
    if (screenEl) screenEl.textContent = `Gehaltene Tasten: ${[...down].join(' ') || '–'}`;
  });
}
if (frameEl) mountTouchControls(document, frameEl);

function selftest(): void {
  const stick = (name: string): HTMLElement => document.querySelector<HTMLElement>(`[data-stick="${name}"]`)!;
  const center = (el: HTMLElement): { x: number; y: number; w: number } => {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width };
  };
  const fire = (el: HTMLElement, type: string, id: number, x = 0, y = 0): void => {
    el.dispatchEvent(new PointerEvent(type, { pointerId: id, clientX: x, clientY: y, bubbles: true, cancelable: true }));
  };
  // setPointerCapture verlangt einen aktiven Zeiger; bei nachgebauten Ereignissen gibt es keinen.
  HTMLElement.prototype.setPointerCapture = () => {};

  const move = stick('move'), c = center(move);
  assert(c.w > 0, 'Overlay ist sichtbar (pointer: coarse)');
  fire(move, 'pointerdown', 1, c.x, c.y);
  assert(down.size === 0, 'Mitte: Deadzone, keine Taste');
  fire(move, 'pointermove', 1, c.x - c.w * 0.4, c.y);
  assert(down.has('ArrowLeft') && down.size === 1, 'links');
  fire(move, 'pointermove', 1, c.x - c.w * 0.35, c.y);
  assert(log.join(' ') === '+ArrowLeft', 'gleiche Richtung: kein erneutes keydown');
  fire(move, 'pointermove', 1, c.x + c.w * 0.4, c.y - c.w * 0.4);
  assert(!down.has('ArrowLeft') && down.has('ArrowRight') && down.has('ArrowUp'), 'Wechsel nach rechts oben lässt links los');
  assert(log.indexOf('-ArrowLeft') < log.indexOf('+ArrowRight'), 'erst loslassen, dann drücken');

  // Zweiter Finger auf dem anderen Stick, gleichzeitig.
  const action = stick('action'), a = center(action);
  fire(action, 'pointerdown', 2, a.x, a.y);
  assert(down.has('ControlLeft') && down.has('ArrowRight'), 'Feuer, während der andere Daumen weiter lenkt');
  fire(action, 'pointermove', 2, a.x, a.y - a.w * 0.3);
  assert(down.has('Space'), 'nach oben: zusätzlich Benutzen');
  fire(action, 'pointermove', 1, a.x, a.y);
  assert(down.has('Space'), 'fremde pointerId wird ignoriert');
  fire(action, 'pointercancel', 2);
  fire(move, 'pointerup', 1);
  assert(down.size === 0, 'nach dem Loslassen hängt keine Taste');

  const esc = document.querySelector<HTMLElement>('[data-key="Escape"]')!;
  fire(esc, 'pointerdown', 3);
  assert(down.has('Escape'), 'Knopf hält die Taste');
  fire(esc, 'pointerup', 3);
  assert(down.size === 0, 'Knopf losgelassen');
  console.log('OK touch-joystick-ueber-emulator');
}

if (new URLSearchParams(location.search).has('selftest')) selftest();
