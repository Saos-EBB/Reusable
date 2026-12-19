/*
Textmenü mit Schleife und switch als Verteiler

Wozu:      Das Grundgerüst jedes Konsolenprogramms mit mehreren Funktionen: Menü zeigen, Wahl lesen,
           passende Funktion aufrufen, wiederholen, bis "Beenden" gewählt wird.
Ablauf:    1. Schleife: Menü ausgeben, eine Zeile lesen (readline als asynchroner Iterator).
           2. `switch` über die Wahl: je Menüpunkt genau ein Funktionsaufruf mit `return`. Die Funktion
              holt sich ihre weiteren Eingaben selbst und gibt einen Text zurück.
           3. Der Rückgabetext wird an einer Stelle ausgegeben.
           4. Eine Wahl beendet die Schleife; unbekannte Wahl -> Hinweis und weiter.
           5. try/catch um den ganzen Befehl: ein Fehler in einem Menüpunkt beendet nicht das Programm.
Herkunft:  java-learning: ausbildung-uebungen/src/main/java/PM/Main.java, first-steps-in-java/src/BibFixed.java;
           eigenes Projekt (privat): calc/calc/CalculatorApp.java (aus Java übertragen)
Braucht:   Node >= 22.18 (führt .ts direkt aus), sonst nichts
Starten:   node konsolenmenue-befehlsverteiler.ts               (Selbsttest mit vorgegebenen Eingaben)
           node konsolenmenue-befehlsverteiler.ts --interaktiv  (selbst tippen)
Geprüft:   ja, am 2026-11-16 mit `node konsolenmenue-befehlsverteiler.ts` und
           `tsc --noEmit --strict --target es2022 --module esnext --moduleResolution bundler --types node` (Befehl am 2026-12-03 korrigiert: mit nodenext scheitert await auf oberster Ebene, TS1309)

Fallstricke:
- JavaScript-`switch` fällt durch wie das alte Java-switch: ohne `break`/`return` läuft der nächste Zweig
  mit. Am sichersten ist ein switch in einer eigenen Funktion, in der jeder Zweig mit `return` endet.
  tsc warnt mit `--noFallthroughCasesInSwitch`.
- `switch` vergleicht mit `===`: die Eingabe "1" (Text) passt nicht auf `case 1` (Zahl).
- TypeScript hat kein switch als Ausdruck. Für Zuordnungen Wert -> Wert ist ein Objekt (`Record`) kürzer,
  und bei einem Union-Typ als Schlüssel meldet der Compiler fehlende Einträge.
- Vollständigkeit bei einem switch über einen Union-Typ: im default `const x: never = wert` zuweisen.
  Kommt später ein neuer Wert dazu, bricht genau dort die Übersetzung.
- Funktionen, die Text zurückgeben statt zu drucken, prüft man mit einem einfachen Vergleich.
- Eingabeende (Iterator fertig) wie "Beenden" behandeln.
*/
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';

const MENU = `
--- MENÜ ---
[1] Aufgaben anzeigen
[2] Aufgabe hinzufügen
[3] Aufgabe erledigen
[0] Beenden
Wahl: `;

type Priority = 'high' | 'normal' | 'low';
interface Task { title: string; priority: Priority }

// Zuordnung als Objekt: `Record<Priority, string>` erzwingt einen Eintrag für JEDEN Wert des Union-Typs.
const PRIORITY_LABEL: Record<Priority, string> = { high: 'hoch', normal: 'normal', low: 'tief' };

/** Eingabe -> Wert als switch in einer eigenen Funktion; mehrere Werte pro Zweig durch gestapelte cases. */
export function parsePriority(input: string): Priority {
  switch (input.trim().toUpperCase()) {
    case 'H':
    case 'HOCH':          // gewolltes Durchfallen: leere cases direkt untereinander sind in Ordnung
      return 'high';
    case 'T':
    case 'TIEF':
      return 'low';
    default:
      return 'normal';
  }
}

/** Dasselbe über einen Union-Typ, mit Vollständigkeitsprüfung durch `never`. */
export function sortRank(priority: Priority): number {
  switch (priority) {
    case 'high': return 0;
    case 'normal': return 1;
    case 'low': return 2;
    default: {
      const unreachable: never = priority; // neuer Priority-Wert ohne case -> Compilerfehler hier
      throw new Error(`unbekannte Priorität: ${String(unreachable)}`);
    }
  }
}

type ReadLine = (prompt: string) => Promise<string | null>; // null = Eingabe zu Ende

export function createMenu(read: ReadLine, write: (text: string) => void) {
  const tasks: Task[] = [];

  // ── Je Menüpunkt eine Funktion, Rückgabe = Text ────────────────────────────────────────────────
  function listTasks(): string {
    if (tasks.length === 0) return 'Keine Aufgaben.';
    return tasks.map((t, i) => `${i + 1}. ${t.title} (${PRIORITY_LABEL[t.priority]})`).join('\n');
  }

  async function addTask(): Promise<string> {
    const title = ((await read('Titel: ')) ?? '').trim();
    if (!title) return 'Abgebrochen: Titel fehlt.';
    tasks.push({ title, priority: parsePriority((await read('Priorität (H/N/T): ')) ?? '') });
    return `Hinzugefügt: ${title}`;
  }

  async function completeTask(): Promise<string> {
    const text = ((await read('Nummer: ')) ?? '').trim();
    // Number('abc') ist NaN und wirft nicht: selbst prüfen und selbst werfen.
    if (!/^\d+$/.test(text)) throw new Error(`"${text}" ist keine Nummer`);
    const [done] = tasks.splice(Number(text) - 1, 1);
    if (!done) throw new Error(`Nummer ${text} gibt es nicht`);
    return `Erledigt: ${done.title}`;
  }

  /** Der Verteiler: jeder Zweig endet mit return, also kein Durchfallen. */
  async function dispatch(choice: string): Promise<string> {
    switch (choice) {
      case '1': return listTasks();
      case '2': return addTask();
      case '3': return completeTask();
      default: return `Ungültige Wahl: ${choice}`;
    }
  }

  async function run(): Promise<void> {
    for (;;) {
      const choice = (await read(MENU))?.trim() ?? '0';
      if (choice === '0') {
        write('Tschüss.');
        return;
      }
      let result: string;
      try {
        result = await dispatch(choice);
      } catch (error) {
        // Netz um den ganzen Befehl; das Menü kommt wieder.
        result = `Fehler: ${error instanceof Error ? error.message : String(error)}`;
      }
      write(result); // die eine Ausgabestelle
    }
  }

  return { run, dispatch };
}

/** Zeilenleser über einem Stream (Tastatur oder vorgegebener Text). */
function lineReader(input: NodeJS.ReadableStream, showPrompt: boolean): { read: ReadLine; close: () => void } {
  const rl = createInterface({ input, crlfDelay: Infinity });
  const lines = rl[Symbol.asyncIterator]();
  return {
    async read(prompt) {
      if (showPrompt) process.stdout.write(prompt);
      const next = await lines.next();
      return next.done ? null : next.value;
    },
    close: () => rl.close(),
  };
}

async function selfTest(): Promise<void> {
  assert.equal(parsePriority(' h '), 'high');
  assert.equal(parsePriority('?'), 'normal');
  assert.deepEqual((['low', 'high', 'normal'] as Priority[]).sort((a, b) => sortRank(a) - sortRank(b)),
    ['high', 'normal', 'low']);

  const script = ['1', '2', 'Bericht schreiben', 'h', '2', 'Blumen gießen', '',
    '9', '3', 'abc', '3', '7', '3', '1', '1'].join('\n') + '\n'; // danach Eingabeende statt "0"
  const log: string[] = [];
  const { read, close } = lineReader(Readable.from([script]), false);
  await createMenu(read, (text) => log.push(text)).run();
  close();

  assert.equal(log[0], 'Keine Aufgaben.');
  assert.ok(log.includes('Ungültige Wahl: 9'));
  assert.ok(log.includes('Fehler: "abc" ist keine Nummer'), 'Fehler beendet das Programm nicht');
  assert.ok(log.includes('Fehler: Nummer 7 gibt es nicht'));
  assert.ok(log.includes('Erledigt: Bericht schreiben'));
  assert.equal(log.at(-2), '1. Blumen gießen (normal)');
  assert.equal(log.at(-1), 'Tschüss.');
  console.log(log.join('\n'));
  console.log('Demo ok');
}

if (process.argv.includes('--interaktiv')) {
  const { read, close } = lineReader(process.stdin, true);
  await createMenu(read, (text) => console.log(text)).run();
  close();
} else {
  await selfTest();
}
