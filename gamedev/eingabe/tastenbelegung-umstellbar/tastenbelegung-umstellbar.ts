/*
 * Eingabe mit umstellbarer Tastenbelegung: Aktionen als Tabelle, Belegung im Storage, gehaltene Tasten als Set
 *
 * Wozu:      Das Spiel fragt nie nach einer festen Taste, sondern nach einer Aktion ("forward", "jump").
 *            Welche Taste dahinter liegt, kann der Spieler ändern, und die Änderung überlebt den Neustart.
 * Ablauf:    1. Eine Tabelle listet alle Aktionen mit Standard-Taste.
 *            2. Beim Laden: Standard-Belegung bauen, gespeicherte Belegung darüber legen.
 *            3. keydown/keyup pflegen ein Set der gehaltenen Tasten (`e.code`).
 *            4. `act(id)` fragt für Dauer-Aktionen (laufen), `runAction(id)` läuft einmal pro Druck (springen).
 *            5. Neu belegen: nächsten Tastendruck abfangen, Doppelbelegung aufheben, speichern.
 *            6. Bei `blur` alles loslassen.
 *            7. Eine zweite Belegung (anderer Spielmodus) entsteht aus der ersten plus eigenen Änderungen, mit eigenem Speicherplatz.
 * Herkunft:  AoeGrinder: src/input.ts, src/useKey.ts
 * Braucht:   nichts (Browser). Geprüft mit TypeScript 6 und Chromium (Playwright).
 * Starten:   tsc --target es2022 --module es2022 --lib es2022,dom --strict tastenbelegung-umstellbar.ts
 *            und die erzeugte .js mit <script type="module" src="tastenbelegung-umstellbar.js"> einbinden.
 * Geprüft:   ja, am 2026-11-16 mit tsc (Befehl oben) und Playwright/Chromium headless (Demo löst Tastatur-Ereignisse selbst aus);
 *            die Prüfung gespeicherter Einträge am 2026-11-25 in Node 22 mit nachgebauten Browser-Objekten (Storage, Events)
 */

// `code` ist die POSITION der Taste (KeyW liegt auf jeder Tastatur oben links), `key` nur der Text für die Anzeige.
// Gespeichert und verglichen wird immer `code`: sonst liegt WASD auf einer französischen Tastatur verstreut.
type Bind = { code: string; key: string };
type Action = { id: string; label: string; code: string; key: string };

// Die IDs sind der Schlüssel im Speicher. Nie umbenennen, sonst verlieren Spieler ihre Belegung.
const ACTIONS: Action[] = [
  { id: 'forward', label: 'Vorwärts',  code: 'KeyW',      key: 'W' },
  { id: 'back',    label: 'Rückwärts', code: 'KeyS',      key: 'S' },
  { id: 'jump',    label: 'Springen',  code: 'Space',     key: 'Leertaste' },
  { id: 'dodge',   label: 'Ausweichen', code: 'ShiftLeft', key: 'Shift' },
  { id: 'use',     label: 'Benutzen',  code: 'KeyG',      key: 'G' },
  { id: 'spell1',  label: 'Zauber 1',  code: 'Digit1',    key: '1' },
  { id: 'spell2',  label: 'Zauber 2',  code: 'Digit2',    key: '2' },
];
const STORAGE_KEY = 'demo.binds', STORAGE_KEY_ALT = 'demo.binds.alt';
const UNBOUND: Bind = { code: '', key: '–' };

// Jeden Eintrag einzeln prüfen: gültiges JSON mit falscher Form ({"forward":null}, {"forward":"x"}) käme sonst per
// Spread in `binds`, und `binds[id].code` würfe danach bei jeder Taste. Unbrauchbare Einträge fallen weg,
// für diese Aktion gilt dann der Standard; unbekannte Aktions-IDs (umbenannt, gelöscht) werden ignoriert.
const ACTION_IDS = new Set(ACTIONS.map(a => a.id));
function readStored(key: string): Record<string, Bind> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key) ?? '{}');
    if (!v || typeof v !== 'object') return {};
    const valid: Record<string, Bind> = {};
    for (const [id, entry] of Object.entries(v)) {
      const b = entry as Partial<Bind> | null;
      if (ACTION_IDS.has(id) && b && typeof b.code === 'string' && typeof b.key === 'string') valid[id] = { code: b.code, key: b.key };
    }
    return valid;
  } catch { return {}; }   // kaputtes JSON oder gesperrter Storage: Standard gilt
}

function defaultBinds(): Record<string, Bind> {
  return Object.fromEntries(ACTIONS.map(a => [a.id, { code: a.code, key: a.key }]));
}

// Über die Standards mischen statt nur das Gespeicherte zu nehmen: eine Aktion, die es beim Speichern noch nicht gab,
// bekommt so automatisch ihre Standard-Taste.
function loadBinds(): Record<string, Bind> {
  return { ...defaultBinds(), ...readStored(STORAGE_KEY) };
}

let binds = loadBinds();

// Zweite Belegung: einige Aktionen wandern auf andere Tasten. Was diese Tasten vorher belegt hat, wird frei.
const ALT_SLOTS: Record<string, Bind> = { spell1: { code: 'KeyG', key: 'G' }, spell2: { code: 'Mouse3', key: 'Maus 4' } };
let altActive = false, normalBinds = binds;
function altDefaults(): Record<string, Bind> {
  const b = { ...normalBinds }, taken = Object.values(ALT_SLOTS).map(s => s.code);
  for (const id in b) if (taken.includes(b[id].code)) b[id] = UNBOUND;
  return { ...b, ...ALT_SLOTS };
}
export function useAltBinds(on: boolean): void {
  if (on === altActive) return;
  if (on) { normalBinds = binds; binds = { ...altDefaults(), ...readStored(STORAGE_KEY_ALT) }; }
  else binds = normalBinds;
  altActive = on;
}

export function saveBinds(): void {
  try { localStorage.setItem(altActive ? STORAGE_KEY_ALT : STORAGE_KEY, JSON.stringify(binds)); } catch { /* gilt dann nur bis zum Neuladen */ }
}
export function resetBinds(): void {
  if (altActive) { normalBinds = defaultBinds(); binds = altDefaults(); } else binds = defaultBinds();
}

// Anzeigename einer Taste: einzelne Zeichen groß, Sondertasten wie gemeldet ("Enter", "Shift").
const keyName = (e: KeyboardEvent): string => (e.code === 'Space' ? 'Leertaste' : e.key.length === 1 ? e.key.toUpperCase() : e.key);
const actionForCode = (code: string): string | undefined => Object.keys(binds).find(id => binds[id].code === code);

export function setBind(id: string, bind: Bind): void {
  for (const other in binds) if (binds[other].code === bind.code) binds[other] = UNBOUND;   // eine Taste, eine Aktion
  binds[id] = bind;
  saveBinds();
}

// ---- Laufende Eingabe ---------------------------------------------------------------------------------------------

const held = new Set<string>();                      // gedrückte Tasten als e.code, auch Maustasten als "Mouse3"
let rebinding: string | null = null;                 // Aktion, die auf ihre neue Taste wartet

// Dauer-Aktion: jeden Frame fragen, z. B. `if (act('forward')) player.z -= speed * dt`.
export const act = (id: string): boolean => held.has(binds[id].code);

// Einmal-Aktionen. Im Projekt ein if-Block pro Aktion; als Tabelle bleibt es übersichtlicher.
const onPress: Record<string, () => void> = {};

function press(code: string, key: string, repeat = false): boolean {
  if (rebinding) {                                   // Neu belegen fängt den nächsten Druck ab
    if (code !== 'Escape') setBind(rebinding, { code, key });   // Escape bricht ab und bleibt damit unbelegbar
    rebinding = null;
    return true;
  }
  const id = actionForCode(code);
  held.add(code);
  if (id && !repeat) onPress[id]?.();                // e.repeat: Tastenwiederholung des Betriebssystems ignorieren
  return id !== undefined;
}

addEventListener('keydown', e => {
  // Tippt der Nutzer in ein Textfeld, gehören die Tasten dem Feld.
  if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) return;
  // preventDefault nur für belegte Tasten: Leertaste soll nicht scrollen, F5 und F12 sollen weiter gehen.
  if (press(e.code, keyName(e), e.repeat)) e.preventDefault();
});
addEventListener('keyup', e => { held.delete(e.code); });

// Mittlere Maustaste und Seitentasten sind belegbar wie Tasten.
const MOUSE_KEYS: Record<number, string> = { 1: 'Maus Mitte', 3: 'Maus 4', 4: 'Maus 5' };
addEventListener('mousedown', e => {
  const key = MOUSE_KEYS[e.button];
  if (!key) return;
  e.preventDefault();                                // sonst startet die mittlere Taste das Autoscrollen
  press(`Mouse${e.button}`, key);
});
addEventListener('mouseup', e => { if (MOUSE_KEYS[e.button]) held.delete(`Mouse${e.button}`); });
// Die Seitentasten lösen "Zurück/Vor" im Browser über auxclick aus, nicht über mousedown.
addEventListener('auxclick', e => { if (MOUSE_KEYS[e.button]) e.preventDefault(); });

// Verliert das Fenster den Fokus (Alt+Tab), kommt das keyup nie an. Ohne das hier läuft die Figur ewig weiter.
addEventListener('blur', () => held.clear());

// ---- "Benutzen" mit mehreren Quellen ------------------------------------------------------------------------------
// Truhen, Hebel, Gegenstände am Boden melden je ihr nächstes Ziel; die Taste nimmt das insgesamt nächste.
// So muss die Eingabe die Objektarten nicht kennen.

type UseTarget = { dist: number; label: string; act: () => void };
const useSources: (() => UseTarget | null)[] = [];
export const addUseSource = (fn: () => UseTarget | null): void => { useSources.push(fn); };
export function nearestUse(): UseTarget | null {
  let best: UseTarget | null = null;
  for (const fn of useSources) { const u = fn(); if (u && (!best || u.dist < best.dist)) best = u; }
  return best;
}
onPress.use = () => nearestUse()?.act();
// Der Hinweis liest die aktuelle Belegung: `[${binds.use.key}] ${nearestUse()?.label}`.

// ---- Demo ---------------------------------------------------------------------------------------------------------

function assert(cond: boolean, msg: string): void { if (!cond) throw new Error('Assertion: ' + msg); }
const key = (type: 'keydown' | 'keyup', code: string, k = code, repeat = false): boolean =>
  dispatchEvent(new KeyboardEvent(type, { code, key: k, repeat, cancelable: true }));   // false = preventDefault wurde gerufen

function demo(): void {
  localStorage.removeItem(STORAGE_KEY);
  localStorage.removeItem(STORAGE_KEY_ALT);
  binds = loadBinds();

  // Gehaltene Taste und Einmal-Aktion.
  let jumps = 0;
  onPress.jump = () => { jumps++; };
  assert(key('keydown', 'KeyW', 'w') === false, 'belegte Taste: preventDefault');
  assert(key('keydown', 'F5') === true, 'unbelegte Taste bleibt beim Browser');
  assert(act('forward') && !act('back'), 'forward wird gehalten');
  key('keydown', 'Space', ' ');
  key('keydown', 'Space', ' ', true);
  assert(jumps === 1, 'Tastenwiederholung löst nicht erneut aus');
  dispatchEvent(new Event('blur'));
  assert(!act('forward'), 'blur lässt alles los');

  // Neu belegen: "jump" auf W. W gehörte "forward", das wird frei.
  rebinding = 'jump';
  key('keydown', 'KeyW', 'w');
  assert(binds.jump.code === 'KeyW' && binds.jump.key === 'W', 'neue Taste, Anzeige groß geschrieben');
  assert(binds.forward.code === '', 'Doppelbelegung aufgehoben');
  assert(!held.has('KeyW'), 'der Druck zum Belegen zählt nicht als Eingabe');
  rebinding = 'back';
  key('keydown', 'Escape');
  assert(binds.back.code === 'KeyS' && rebinding === null, 'Escape bricht ab');

  // Speichern und laden. Im Speicher fehlt "use" (als wäre die Aktion später dazugekommen): Standard gilt.
  const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, Bind>;
  delete stored.use;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
  binds = loadBinds();
  assert(binds.jump.code === 'KeyW', 'gespeicherte Belegung geladen');
  assert(binds.use.code === 'KeyG', 'neue Aktion bekommt den Standard');
  // Gültiges JSON mit falscher Form: nur der kaputte Eintrag fällt auf den Standard, der gute bleibt, nichts wirft.
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ forward: null, back: 'x', jump: { code: 5, key: 'x' }, dodge: {}, use: { code: 'KeyT', key: 'T' }, ghost: { code: 'KeyZ', key: 'Z' } }));
  binds = loadBinds();
  assert(binds.forward.code === 'KeyW' && binds.back.code === 'KeyS' && binds.jump.code === 'Space' && binds.dodge.code === 'ShiftLeft', 'falsche Form: Standard');
  assert(binds.use.code === 'KeyT' && !('ghost' in binds), 'guter Eintrag bleibt, unbekannte Aktion wird ignoriert');
  assert(key('keydown', 'KeyW', 'w') === false && act('forward'), 'Tasten funktionieren trotz kaputtem Speicher');
  key('keyup', 'KeyW', 'w');
  localStorage.setItem(STORAGE_KEY, '{kaputt');
  assert(loadBinds().jump.code === 'Space', 'kaputter Speicher: Standard');

  // Maus-Seitentaste und zweite Belegung.
  resetBinds();
  useAltBinds(true);
  assert(binds.use.code === '' && binds.spell1.code === 'KeyG', 'zweite Belegung verdrängt "use" von G');
  let casts = 0;
  onPress.spell2 = () => { casts++; };
  dispatchEvent(new MouseEvent('mousedown', { button: 3, cancelable: true }));
  assert(casts === 1 && act('spell2'), 'Maus 4 löst spell2 aus');
  dispatchEvent(new MouseEvent('mouseup', { button: 3 }));
  assert(!act('spell2'), 'Maus 4 losgelassen');
  useAltBinds(false);
  assert(binds.use.code === 'KeyG', 'zurück zur ersten Belegung');

  // Benutzen: die nähere Quelle gewinnt.
  let used = '';
  addUseSource(() => ({ dist: 4, label: 'Truhe öffnen', act: () => { used = 'chest'; } }));
  addUseSource(() => ({ dist: 2, label: 'Hebel ziehen', act: () => { used = 'lever'; } }));
  addUseSource(() => null);
  key('keydown', 'KeyG', 'g');
  assert(used === 'lever', 'nächstes Ziel wird benutzt');
  key('keyup', 'KeyG', 'g');

  localStorage.removeItem(STORAGE_KEY);
  document.body.appendChild(document.createElement('pre')).textContent =
    ACTIONS.map(a => `${a.label.padEnd(12)} ${binds[a.id].key}`).join('\n');
  console.log('OK tastenbelegung-umstellbar');
}

demo();
