/*
 * TypeScript direkt mit Node ausführen und testen (Type-Stripping, eingebauter Test-Runner)
 *
 * Wozu:      Kleine Werkzeuge und Spiele in TypeScript ohne Build-Schritt, ohne ts-node/tsx, ohne
 *            Jest: Node entfernt die Typen beim Laden selbst ("Type-Stripping") und bringt einen
 *            Test-Runner mit. Einzige Entwicklungs-Abhängigkeit bleibt @types/node (für den Editor).
 * Ablauf:    1. package.json mit "type": "module" und zwei Skripten (siehe unten).
 *            2. Nur "löschbare" Typ-Syntax schreiben; tsconfig erzwingt das (erasableSyntaxOnly).
 *            3. Relative Importe MIT Endung .ts schreiben, reine Typen mit `import type`.
 *            4. Starten: `node main.ts`. Testen: `node --test "test/**\/*.test.ts"`.
 *            5. Typprüfung getrennt: `npx tsc` (noEmit). Node prüft KEINE Typen, es löscht sie nur.
 * Herkunft:  eigenes Projekt (privat): PainInTextForm/package.json, start.sh, PainInTextForm/tsconfig.json;
 *            eigenes Projekt (privat): agent-tile/agentd/agentd.ts (Kopfzeilen: Node >= 22.18)
 * Braucht:   Node >= 22.18 (dort ist Type-Stripping ohne Flag an; 22.6 bis 22.17 brauchen
 *            `--experimental-strip-types`). Optional typescript >= 5.8 für die Typprüfung.
 * Starten:   node node-typescript-ohne-build.ts          (führt die Tests unten aus)
 *            node --test node-typescript-ohne-build.ts   (dasselbe mit Test-Bericht)
 * Geprüft:   ja, am 2026-11-16 mit beiden Befehlen (Node 22.23) und mit `tsc` 6 und der tsconfig
 *            unten in einem Temp-Ordner (mit package.json "type": "module" und @types/node 22).
 *
 * --- package.json ---------------------------------------------------------------------------
 *   {
 *     "name": "my-tool", "private": true,
 *     "type": "module",
 *     "scripts": {
 *       "start": "node main.ts",
 *       "test": "node --test \"test/**\/*.test.ts\"",
 *       "check": "tsc"
 *     },
 *     "devDependencies": { "@types/node": "^22", "typescript": "^5.8" }
 *   }
 *   (Im Glob oben steht in echt `**` direkt vor `/`; hier ist der Schrägstrich maskiert, weil die
 *   Zeichenfolge sonst diesen Kommentar beenden würde.)
 *   - "type": "module": Ohne die Zeile hält tsc die Dateien für CommonJS und lehnt mit
 *     verbatimModuleSyntax jedes `import` ab. Node selbst käme zurecht, der Editor nicht.
 *   - Das Glob in Anführungszeichen: Node löst es selbst auf. Ohne sie expandiert die Shell, und
 *     `**` findet je nach Shell nur eine Ordnerebene.
 *
 * --- tsconfig.json --------------------------------------------------------------------------
 *   {
 *     "compilerOptions": {
 *       "target": "ES2022", "module": "nodenext", "moduleResolution": "nodenext",
 *       "noEmit": true,                       // tsc prüft nur, Node führt die .ts selbst aus
 *       "allowImportingTsExtensions": true,   // erlaubt `import './x.ts'`
 *       "verbatimModuleSyntax": true,         // zwingt zu `import type` für reine Typen
 *       "erasableSyntaxOnly": true,           // meldet enum, namespace, Parameter-Properties
 *       "strict": true, "noUncheckedIndexedAccess": true,
 *       "skipLibCheck": true, "types": ["node"]
 *     },
 *     "include": ["**\/*.ts"], "exclude": ["node_modules"]
 *   }
 *
 * --- start.sh (Doppelklick/Autostart aus beliebigem Ordner) -----------------------------------
 *   #!/bin/sh
 *   cd "$(dirname "$0")/my-tool" && exec node main.ts
 *   - `cd` relativ zum Skript, nicht zum Aufrufer: Sonst findet das Programm seine Daten-Dateien
 *     nicht, wenn man es von woanders startet.
 *   - `exec` ersetzt die Shell durch Node: ein Prozess weniger, Strg+C und Signale kommen direkt an.
 */

// Regel 1: Reine Typen mit `import type`. Node löscht die Zeile komplett. Ein normales
// `import { TestContext } from 'node:test'` bliebe stehen und scheitert zur Laufzeit, weil es
// diesen Export nur als Typ gibt ("does not provide an export named ...").
import type { TestContext } from 'node:test';
import test from 'node:test';
import assert from 'node:assert/strict';

// Regel 2: Relative Importe mit der echten Endung, so wie die Datei heißt:
//   import { rollDice } from './logic/dice.ts';
//   import type { Player } from './logic/types.ts';
// Nicht './logic/dice' und nicht './logic/dice.js': Node sucht nichts und rät keine Endung.
// (Hier gibt es keinen solchen Import, weil die Datei für sich allein stehen soll.)

// Regel 3: Nur Syntax, die sich ersatzlos streichen lässt. Was Code ERZEUGT, geht nicht:

// enum  ->  Objekt mit `as const` plus abgeleiteter Typ. Verhält sich gleich, ist aber normales JS.
//   enum Direction { North = 'north', South = 'south' }      // SyntaxError beim Laden
const Direction = { North: 'north', South: 'south' } as const;
type Direction = (typeof Direction)[keyof typeof Direction];

// Parameter-Properties  ->  Feld ausschreiben und im Konstruktor zuweisen.
//   class Player { constructor(private name: string) {} }    // SyntaxError beim Laden
class Player {
  readonly name: string;
  position = 0;

  constructor(name: string) {
    this.name = name;
  }

  move(direction: Direction, steps: number): number {
    this.position += direction === Direction.North ? steps : -steps;
    return this.position;
  }
}

// namespace mit Inhalt  ->  einfach ein Modul (eigene Datei) nehmen.
// Erlaubt bleibt alles rein Beschreibende: interface, type, Generics, `as`, `satisfies`, `!`.
interface MoveResult {
  player: string;
  position: number;
}

function moveAll<T extends Player>(players: T[], direction: Direction, steps: number): MoveResult[] {
  return players.map((p) => ({ player: p.name, position: p.move(direction, steps) }));
}

// --- Tests mit dem eingebauten Runner ---------------------------------------------------------
// Im echten Projekt liegen sie in test/<name>.test.ts und importieren aus '../logic/....ts'.
// Stehen sie wie hier in der gestarteten Datei, laufen sie auch bei `node datei.ts`; ein roter
// Test setzt den Exit-Code auf 1.

test('move: Norden zählt hoch, Süden herunter', () => {
  const player = new Player('ada');
  assert.equal(player.move(Direction.North, 3), 3);
  assert.equal(player.move('south', 1), 2); // der String-Wert passt zum Typ, wie bei einem String-Enum
});

test('moveAll bewegt alle und meldet die Positionen', (t: TestContext) => {
  const players = [new Player('ada'), new Player('bob')];
  t.diagnostic(`${players.length} Spieler`); // erscheint im Bericht von `node --test`
  assert.deepEqual(moveAll(players, Direction.South, 2), [
    { player: 'ada', position: -2 },
    { player: 'bob', position: -2 },
  ]);
});

test('Typen sind zur Laufzeit weg', () => {
  // Fallstrick: Node prüft nichts. Das hier läuft, obwohl der Typ nicht stimmt; nur `tsc`
  // (bzw. der Editor) würde es ohne den Cast melden. Deshalb gehört `tsc` in den Check/CI.
  const player = new Player('eve');
  const wrong = 'up' as unknown as Direction;
  assert.equal(player.move(wrong, 5), -5);
});
