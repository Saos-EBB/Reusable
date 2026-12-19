/*
 * Enum mit Feldern und Parser aus Freitext
 * Wozu:      Eine feste Menge von Werten (hier Statuseffekte), bei der jeder Wert eigene Daten trägt
 *            (Chance, Dauer, Schaden). Die Daten stehen an einer Stelle; ein Parser leitet den Wert
 *            aus einem Beschreibungstext ab.
 * Ablauf:    1. Ein Objekt `EFFECTS` mit `as const satisfies ...`: Schlüssel = Name, Wert = Daten.
 *            2. Der Typ `Effect` wird aus den Schlüsseln abgeleitet (`keyof typeof EFFECTS`).
 *            3. parseEffect(text): Stichwortliste in fester Reihenfolge, erster Treffer gewinnt.
 *            4. Kein Treffer -> 'NONE' statt null/undefined.
 * Herkunft:  eigenes Projekt (privat): src/Persistierung/Effect.java (dort als Java-Enum mit Konstruktor)
 * Braucht:   nichts (geprüft mit Node 22, tsc 6)
 * Starten:   node enum-mit-daten-und-parser.ts
 * Geprüft:   ja, am 2026-11-15 mit node enum-mit-daten-und-parser.ts und tsc --noEmit --strict
 */
// Eigene Prüfung statt node:assert, damit die Datei ohne @types/node durch tsc geht.
function check(condition: boolean, what: string): asserts condition {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}

interface EffectData {
  readonly chance: number; // Prozent
  readonly duration: number; // Runden
  readonly damage: number; // Anteil der maximalen Lebenspunkte pro Runde
}

// Kein `enum`: TS-Enums können keine Daten tragen und laufen nicht mit Nodes Type-Stripping.
// `as const` hält die Schlüssel als Literaltypen fest, `satisfies` prüft trotzdem die Form
// jedes Eintrags, ohne den Typ auf Record<string, EffectData> zu verbreitern.
const EFFECTS = {
  NONE: { chance: 0, duration: 0, damage: 0 },
  BURN: { chance: 30, duration: 100, damage: 0.0625 },
  FREEZE: { chance: 20, duration: 100, damage: 0 },
  FLINCH: { chance: 100, duration: 1, damage: 0 },
  POISON: { chance: 60, duration: 3, damage: 0.125 },
} as const satisfies Record<string, EffectData>;

// Der Typ folgt dem Objekt: neuer Eintrag oben -> neuer erlaubter Wert, ohne zweite Liste.
type Effect = keyof typeof EFFECTS;

// Array von Paaren statt Objekt, weil die Reihenfolge hier Bedeutung hat:
// "may poison or burn" enthält zwei Stichwörter, der frühere Eintrag gewinnt.
const KEYWORDS: ReadonlyArray<readonly [string, Effect]> = [
  ['freeze', 'FREEZE'],
  ['flinch', 'FLINCH'],
  ['burn', 'BURN'],
  ['poison', 'POISON'],
];

// Fallstrick: Stichwortsuche im Freitext ist brüchig ("cannot be burned" ergäbe BURN).
// Bestimmt man das Datenformat selbst, lieber ein eigenes Feld mit dem Namen speichern (isEffect unten).
function parseEffect(text: string | null | undefined): Effect {
  const lower = (text ?? '').toLowerCase();
  return KEYWORDS.find(([keyword]) => lower.includes(keyword))?.[1] ?? 'NONE';
}

// Typwächter für exakte Namen aus JSON/DB. Object.hasOwn statt `in`, sonst gilt "toString" als Effekt.
function isEffect(value: string): value is Effect {
  return Object.hasOwn(EFFECTS, value);
}

// switch ohne default: Der Rückgabetyp string erzwingt, dass jeder Fall etwas zurückgibt.
// Kommt ein Effekt dazu, meldet tsc hier einen Fehler ("not all code paths return a value").
function describe(effect: Effect): string {
  switch (effect) {
    case 'NONE':
      return 'kein Effekt';
    case 'BURN':
    case 'POISON':
      return `Schaden über ${EFFECTS[effect].duration} Runden`;
    case 'FREEZE':
      return 'setzt aus';
    case 'FLINCH':
      return 'verliert eine Runde';
  }
}

// --- Demo ---
check(parseEffect('May BURN the target.') === 'BURN', 'Groß-/Kleinschreibung egal');
check(parseEffect('Deals damage.') === 'NONE', 'kein Stichwort -> NONE');
check(parseEffect(null) === 'NONE', 'null -> NONE');
check(parseEffect('May poison or burn.') === 'BURN', 'Tabellenreihenfolge, nicht Textreihenfolge');
check(EFFECTS.BURN.chance === 30, 'Daten hängen am Schlüssel');
check(isEffect('POISON') && !isEffect('toString'), 'Typwächter');
check(describe('FLINCH') === 'verliert eine Runde', 'switch ohne default');
for (const name of Object.keys(EFFECTS) as Effect[]) {
  console.log(name.padEnd(7), EFFECTS[name], describe(name));
}
console.log('ok');
