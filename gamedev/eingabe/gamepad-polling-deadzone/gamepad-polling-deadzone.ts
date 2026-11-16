/*
 * Gamepad API: einmal pro Frame abfragen, radiale Deadzone, Flanken erkennen, Rumble
 *
 * Wozu:      Die Gamepad API kennt keine Ereignisse für Knöpfe und Sticks (nur für Ein- und Ausstecken).
 *            Man liest den Zustand deshalb einmal pro Frame und leitet daraus "gerade gedrückt" und saubere Stick-Werte ab.
 * Ablauf:    1. Pro Frame `navigator.getGamepads()` lesen und das erste Pad mit `mapping === 'standard'` nehmen.
 *            2. Knopf-Zustände des Vorframes aufheben (`prev`), neue lesen (`down`).
 *            3. Flanke: `down && !prev` löst genau einmal pro Druck aus.
 *            4. Sticks durch eine radiale Deadzone schicken und den Rest wieder auf 0..1 strecken.
 *            5. Y-Achse des Lauf-Sticks umdrehen (die API meldet "nach oben" als negativ).
 *            6. Andere Quellen (Touch-Steuerung) in dieselbe Struktur mischen: sie wirken wie ein zweites Pad.
 *            7. Wechsel der Eingabeart merken, damit die Oberfläche Tasten- oder Pad-Beschriftungen zeigt.
 * Herkunft:  AoeGrinder: src/gamepad.ts
 * Braucht:   nichts (Browser mit Gamepad API). Geprüft mit TypeScript 6 und Chromium (Playwright).
 * Starten:   tsc --target es2022 --module es2022 --lib es2022,dom --strict gamepad-polling-deadzone.ts
 *            und die erzeugte .js mit <script type="module" src="gamepad-polling-deadzone.js"> einbinden.
 *            Die Demo am Dateiende füttert `pollGamepad` mit nachgebauten Pads; mit echtem Pad zeigt die Seite die Werte live.
 * Geprüft:   ja, am 2026-11-16 mit tsc (Befehl oben) und Playwright/Chromium headless (nachgebaute Pads, kein echtes Gerät)
 */

const DEADZONE = 0.18;   // Sticks ruhen nie exakt auf 0; darunter gilt alles als Mitte

type Stick = { x: number; y: number };
// Nur der Teil von `Gamepad`, den wir brauchen. So lässt sich im Test ein Pad nachbauen.
type PadSnapshot = Pick<Gamepad, 'mapping' | 'axes'> & { buttons: readonly { pressed: boolean }[]; vibrationActuator?: unknown };

export const pad = {
  move: { x: 0, y: 0 } as Stick,   // linker Stick: x rechts, y VORWÄRTS (schon umgedreht), Länge 0..1
  look: { x: 0, y: 0 } as Stick,   // rechter Stick: x rechts, y unten (wie die API), Länge 0..1
  down: [] as boolean[],
  prev: [] as boolean[],
};

// Zweite Quelle mit derselben Form: Touch-Knöpfe und Touch-Stick schreiben hier hinein.
export const touch = { held: new Set<number>(), move: { x: 0, y: 0 } as Stick, look: { x: 0, y: 0 } as Stick };

export let lastInput: 'key' | 'pad' = 'key';
let activePad: PadSnapshot | null = null;

// Flanke: wahr nur in dem Frame, in dem der Knopf heruntergeht. Für "halten" stattdessen pad.down[i] lesen.
export const pressed = (i: number): boolean => !!pad.down[i] && !pad.prev[i];
export const released = (i: number): boolean => !pad.down[i] && !!pad.prev[i];

// Radiale Deadzone: die LÄNGE des Vektors entscheidet, nicht jede Achse einzeln. Eine Deadzone je Achse würde
// Diagonalen an den Achsen "einrasten" lassen. Danach wird neu skaliert, damit direkt hinter der Deadzone bei 0
// begonnen wird und nicht mit einem Sprung auf 0.18.
export function deadzone(x: number, y: number, zone = DEADZONE): Stick {
  const len = Math.hypot(x, y);
  if (len < zone) return { x: 0, y: 0 };
  const scale = Math.min(1, (len - zone) / (1 - zone)) / len;   // min: Sticks melden in den Ecken Längen über 1
  return { x: x * scale, y: y * scale };
}

function readPad(): PadSnapshot | null {
  try {
    // Nur das Standard-Mapping hat feste Knopf-Nummern (0 = unten, 1 = rechts, 12-15 = Steuerkreuz ...).
    // Die Liste enthält null für leere Plätze.
    return [...navigator.getGamepads()].find(p => p && p.mapping === 'standard') ?? null;
  } catch {
    return null;   // getGamepads() wirft, wenn eine Permissions-Policy die API verbietet (z. B. im fremden iframe)
  }
}

// Einmal pro Frame aufrufen, vor der Spiellogik. `source` ist nur für Tests austauschbar.
export function pollGamepad(source: () => PadSnapshot | null = readPad): void {
  const gp = source();
  activePad = gp;
  pad.prev = pad.down;                                   // altes Array wird zum Vorframe, kein Kopieren nötig
  pad.down = gp ? gp.buttons.map(b => b.pressed) : [];
  const left = gp ? deadzone(gp.axes[0], gp.axes[1]) : { x: 0, y: 0 };
  pad.move = { x: left.x, y: left.y && -left.y };        // `&&` vermeidet -0 in der Mitte
  pad.look = gp ? deadzone(gp.axes[2], gp.axes[3]) : { x: 0, y: 0 };

  // Touch überlagert das Pad, statt einen eigenen Weg durch die Spiellogik zu bekommen.
  for (const i of touch.held) pad.down[i] = true;
  if (touch.move.x || touch.move.y) pad.move = { ...touch.move };
  if (touch.look.x || touch.look.y) pad.look = { ...touch.look };

  // Erste Pad-Eingabe schaltet die Beschriftungen um (das Gegenstück steht im keydown-Handler).
  if (lastInput !== 'pad' && (pad.down.some(Boolean) || pad.move.x || pad.move.y || pad.look.x || pad.look.y)) {
    lastInput = 'pad';
    onInputKindChange(lastInput);
  }
}

// Platzhalter: hier würde das HUD seine Tastenbeschriftungen neu zeichnen.
let onInputKindChange: (kind: 'key' | 'pad') => void = () => {};
addEventListener('keydown', () => { if (lastInput !== 'key') { lastInput = 'key'; onInputKindChange(lastInput); } });

// Rumble nur, wenn der Browser 'dual-rumble' für dieses Pad meldet. Ältere Chrome-Versionen haben `type`,
// neuere die Liste `effects`. playEffect gibt ein Promise zurück, das abgelehnt werden kann (Pad gerade abgezogen).
type Actuator = { type?: string; effects?: string[]; playEffect(kind: string, o: object): Promise<unknown> | undefined };
export function rumble(strong: number, weak: number, ms: number): boolean {
  const v = activePad?.vibrationActuator as Actuator | undefined;
  if (v?.type !== 'dual-rumble' && !v?.effects?.includes('dual-rumble')) return false;
  v.playEffect('dual-rumble', { duration: ms, strongMagnitude: strong, weakMagnitude: weak })?.catch(() => {});
  return true;
}

// Neu belegen: der erste Knopf, der in diesem Frame heruntergeht. -1 = noch keiner.
export const captureButton = (): number => pad.down.findIndex((d, i) => d && !pad.prev[i]);

// Ereignisse gibt es nur hierfür. Ein Pad taucht in Chrome erst auf, nachdem ein Knopf gedrückt wurde.
addEventListener('gamepadconnected', e => {
  console.log(e.gamepad.mapping === 'standard' ? 'Pad verbunden' : 'Pad ohne Standard-Mapping, wird ignoriert');
});
addEventListener('gamepaddisconnected', () => console.log('Pad getrennt'));   // hier z. B. Auto-Lauf beenden

// ---- Demo ---------------------------------------------------------------------------------------------------------

function assert(cond: boolean, msg: string): void { if (!cond) throw new Error('Assertion: ' + msg); }
const near = (a: number, b: number): boolean => Math.abs(a - b) < 1e-9;

function fakePad(axes: number[], pressedButtons: number[] = [], extra: Partial<PadSnapshot> = {}): PadSnapshot {
  return { mapping: 'standard', axes, buttons: Array.from({ length: 16 }, (_, i) => ({ pressed: pressedButtons.includes(i) })), ...extra };
}

function demo(): void {
  // Deadzone: darunter 0, am Rand 1, Richtung bleibt erhalten, dazwischen stetig ab 0.
  assert(deadzone(0.1, 0.1).x === 0, 'kleiner Ausschlag ist Mitte');
  assert(near(Math.hypot(deadzone(1, 0).x, deadzone(1, 0).y), 1), 'voller Ausschlag ist 1');
  assert(near(Math.hypot(deadzone(1, 1).x, deadzone(1, 1).y), 1), 'Ecke (Länge 1.41) wird auf 1 gekappt');
  const d = deadzone(0.3, 0.3);
  assert(near(d.x, d.y) && d.x > 0, 'Diagonale bleibt Diagonale');
  assert(deadzone(DEADZONE + 0.001, 0).x < 0.01, 'direkt hinter der Deadzone beginnt es bei 0, kein Sprung');

  // Flanken: gedrückt halten löst nur im ersten Frame aus.
  let changes = 0;
  onInputKindChange = () => { changes++; };
  pollGamepad(() => fakePad([0, 0, 0, 0]));
  assert(lastInput === 'key', 'ruhendes Pad schaltet nicht um');
  pollGamepad(() => fakePad([0, 0, 0, 0], [0]));
  assert(pressed(0) && captureButton() === 0, 'Frame 1: Flanke');
  assert(lastInput === 'pad' && changes === 1, 'erste Pad-Eingabe schaltet die Beschriftung um');
  pollGamepad(() => fakePad([0, 0, 0, 0], [0]));
  assert(!pressed(0) && pad.down[0], 'Frame 2: gehalten, aber keine Flanke');
  pollGamepad(() => fakePad([0, 0, 0, 0]));
  assert(released(0), 'Frame 3: losgelassen');

  // Y-Achse: Stick nach oben (-1) heißt vorwärts (+1).
  pollGamepad(() => fakePad([0, -1, 0, 0]));
  assert(near(pad.move.y, 1) && pad.move.x === 0, 'nach oben gedrückt = vorwärts');

  // Kein Standard-Mapping, kein Pad oder verbotene API: alles bleibt still.
  pollGamepad(() => null);
  assert(pad.down.length === 0 && pad.move.x === 0 && pad.move.y === 0, 'ohne Pad ist alles neutral');
  assert(!rumble(1, 1, 100), 'ohne Pad kein Rumble');

  // Touch als zweites Pad.
  touch.held.add(3);
  touch.move = { x: 0.5, y: 0 };
  pollGamepad(() => null);
  assert(pressed(3) && pad.move.x === 0.5, 'Touch speist dieselbe Struktur');
  touch.held.clear();
  touch.move = { x: 0, y: 0 };

  // Rumble nur bei gemeldetem dual-rumble.
  let played = 0;
  const actuator = { effects: ['dual-rumble'], playEffect: () => { played++; return Promise.resolve(); } };
  pollGamepad(() => fakePad([0, 0, 0, 0], [], { vibrationActuator: actuator }));
  assert(rumble(0.8, 0.4, 120) && played === 1, 'Rumble wird ausgelöst');
  pollGamepad(() => fakePad([0, 0, 0, 0], [], { vibrationActuator: { type: 'vibration', playEffect: () => undefined } }));
  assert(!rumble(0.8, 0.4, 120), 'anderer Aktuator-Typ: kein Rumble');

  // Die echte API darf im Test-Browser kein Pad liefern, aber auch nicht abstürzen.
  pollGamepad();

  // Live-Anzeige für ein echtes Pad.
  const out = document.body.appendChild(document.createElement('pre'));
  const frame = (): void => {
    pollGamepad();
    out.textContent = `Eingabe: ${lastInput}\nmove ${pad.move.x.toFixed(2)} ${pad.move.y.toFixed(2)}\nlook ${pad.look.x.toFixed(2)} ${pad.look.y.toFixed(2)}\n`
      + `gedrückt: ${pad.down.flatMap((b, i) => (b ? [i] : [])).join(' ')}`;
    if (pressed(0)) rumble(0.6, 0.3, 80);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  console.log('OK gamepad-polling-deadzone');
}

demo();
