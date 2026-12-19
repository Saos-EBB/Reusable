/*
 * Objekt aus einer Textzeile bauen (statische Fabrikmethode)
 * Wozu:      Datensätze liegen als Textzeilen vor ("7;Squirtle;Water;44;48"). Das Wissen über das
 *            Format (Trennzeichen, Spaltenreihenfolge, Umwandlung) soll in der Modellklasse stehen;
 *            wer die Datei liest, reicht nur Zeile für Zeile durch.
 * Ablauf:    1. Statische Methode Monster.parse(line) zerlegt die Zeile am Trennzeichen.
 *            2. Spaltenzahl prüfen, jedes Feld trimmen und umwandeln.
 *            3. Den privaten Konstruktor aufrufen; abgeleitete Werte (hpMax) setzt der Konstruktor.
 *            4. Fehler als eigene Fehlerklasse mit der fehlerhaften Zeile melden.
 * Herkunft:  eigenes Projekt (privat): src/Persistierung/Pokemon.java, src/Persistierung/Attack.java (dort read(csvLine))
 * Braucht:   nichts (geprüft mit Node 22, tsc 6)
 * Starten:   node statische-fabrikmethode-aus-csv-zeile.ts
 * Geprüft:   ja, am 2026-11-15 mit node statische-fabrikmethode-aus-csv-zeile.ts und tsc --noEmit --strict
 */

class LineFormatError extends Error {
  override name = 'LineFormatError';
}

// Number("") ist 0, Number(" ") ist 0, parseInt("44abc") ist 44: beide sind als Prüfung zu nachsichtig.
// Deshalb erst die Form prüfen, dann umwandeln.
function toInt(field: string, line: string): number {
  if (!/^-?\d+$/.test(field)) throw new LineFormatError(`Keine ganze Zahl '${field}' in Zeile: '${line}'`);
  return Number(field);
}

class Monster {
  // Das Format ist "CSV" mit Semikolon (so exportiert es ein deutsches Excel).
  static readonly SEPARATOR = ';';
  static readonly COLUMNS = 5;

  readonly id: number;
  readonly name: string;
  readonly type: string;
  hp: number;
  readonly hpMax: number;
  readonly attack: number;

  // Privat: Objekte entstehen nur über die Fabrikmethoden. TypeScript erlaubt ohnehin nur einen
  // Konstruktor; statische Methoden mit sprechenden Namen sind hier der übliche Weg für
  // "mehrere Arten, ein Objekt zu bauen".
  private constructor(id: number, name: string, type: string, hp: number, attack: number) {
    this.id = id;
    this.name = name;
    this.type = type;
    this.hp = hp;
    this.hpMax = hp; // abgeleitet: steht nicht in der Datei
    this.attack = attack;
  }

  /** Für Code, der die Werte schon hat (Tests). */
  static of(id: number, name: string, type: string, hp: number, attack: number): Monster {
    return new Monster(id, name, type, hp, attack);
  }

  /** Für eine Zeile aus der Datei: "id;name;type;hp;attack". */
  static parse(line: string): Monster {
    const p = line.split(Monster.SEPARATOR).map((field) => field.trim());
    // Das Original prüfte die Spaltenzahl nicht. In TS wäre p[4] dann undefined und die Zahl NaN,
    // ganz ohne Fehler; das fiele erst viel später auf.
    if (p.length !== Monster.COLUMNS) {
      throw new LineFormatError(`Erwartet ${Monster.COLUMNS} Spalten, gefunden ${p.length}: '${line}'`);
    }
    // Destrukturieren mit Typ-Zusicherung: die Länge ist oben geprüft.
    const [id, name, type, hp, attack] = p as [string, string, string, string, string];
    return new Monster(toInt(id, line), name, type, toInt(hp, line), toInt(attack, line));
  }
}

// --- Demo ---
function check(condition: boolean, what: string): asserts condition {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}
function fails(line: string): boolean {
  try {
    Monster.parse(line);
    return false;
  } catch (e) {
    return e instanceof LineFormatError;
  }
}

// Der Aufrufer weiß nichts über Spalten: Kopfzeile überspringen, Rest durchreichen.
// Fallstrick: lines.map(Monster.parse) geht hier, weil parse kein `this` benutzt. Mit `this.SEPARATOR`
// im Rumpf würde es brechen, denn map ruft die Funktion ohne Empfänger auf.
const text = 'id;name;type;hp;attack\n7; Squirtle ;Water; 44 ;48\n4;Charmander;Fire;39;52\n';
const monsters = text.split('\n').slice(1).filter((l) => l.trim() !== '').map((l) => Monster.parse(l));

const first = monsters[0]!;
check(monsters.length === 2 && first.id === 7, 'zwei Zeilen gelesen');
check(first.name === 'Squirtle' && first.hp === 44, 'Felder getrimmt und umgewandelt');
first.hp -= 10;
check(first.hpMax === 44, 'hpMax im Konstruktor abgeleitet');
check(fails('7;Squirtle;Water'), 'zu wenige Spalten');
check(fails('7;Squirtle;Water;44;48;extra'), 'zu viele Spalten');
check(fails('7;Squirtle;Water;viel;48'), 'keine Zahl');
check(fails('7;Squirtle;Water;44;'), 'leeres Feld ist keine 0');
check(Monster.of(1, 'A', 'B', 5, 6).hpMax === 5, 'of()');
console.log('ok');
