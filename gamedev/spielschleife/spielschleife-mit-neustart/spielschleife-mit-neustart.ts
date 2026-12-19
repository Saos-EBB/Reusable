/*
 * Äußere Spielschleife: Aufbau, Partie, Zurücksetzen, nochmal?
 *
 * Wozu:      Gerüst für jedes Konsolenspiel, das man mehrmals hintereinander spielen kann, ohne das Programm neu zu
 *            starten. Trennt, was einmal passiert (Daten laden), was pro Partie passiert (Auswahl, Kampf) und was
 *            zwischen zwei Partien wieder auf Anfang muss.
 * Ablauf:    1. Einmal vor der Schleife: Daten laden.
 *            2. Äußere Schleife, solange der Spieler weiterspielen will:
 *               a) Auswahl treffen, Gegner würfeln.
 *               b) Partie spielen (innere Schleife: bis jemand gewonnen hat ODER die Runden aufgebraucht sind).
 *               c) Zustand der Partie zurücksetzen, auch wenn die Partie mit einem Fehler endete.
 *               d) Fragen, ob es weitergeht.
 * Herkunft:  eigenes Projekt (privat): src/Logik/GameEngine.java, src/Main.java; eigenes Projekt (privat): MasterMind/MasterMind.java (main)
 *            (Java; hier nach TypeScript übertragen). Anders als im Original spielt die Partie mit KOPIEN der Figuren
 *            aus dem Datenbestand, statt die Bestandsobjekte nach dem Kampf zu heilen.
 * Braucht:   nichts. Geprüft mit node v22.
 * Starten:   node spielschleife-mit-neustart.ts          (Prüfungen mit eingespielten Eingaben)
 *            node spielschleife-mit-neustart.ts play     (spielen im Terminal)
 * Geprüft:   ja, am 2026-11-16 mit node v22 (Demo mit Assertions, "play" mit eingespielten Eingaben) und tsc --noEmit --strict
 */

import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';

const MAX_ROUNDS = 20;

// Vorlage im Datenbestand; `Readonly` verhindert, dass eine Partie sie verändert.
type FighterTemplate = Readonly<{ name: string; maxHp: number; attack: number }>;
// Figur in einer laufenden Partie: eine Kopie mit eigenem `hp`.
type Fighter = { name: string; attack: number; hp: number };
type Result = 'win' | 'loss' | 'draw';

// Eingabe, Ausgabe und Zufall kommen von außen. Im Spiel sind das Terminal und Math.random, im Test feste Werte.
type Io = {
  readLine: () => Promise<string | null>;   // null = Eingabe zu Ende
  print: (text: string) => void;
  random: () => number;                     // 0 <= x < 1 wie Math.random
};

const spawn = (t: FighterTemplate): Fighter => ({ name: t.name, attack: t.attack, hp: t.maxHp });

class GameLoop {
  loadCount = 0;                            // nur für die Prüfung
  results: Result[] = [];
  status = '';                              // Zustand, der zur Partie gehört und danach weg muss
  private io: Io;
  constructor(io: Io) { this.io = io; }

  // Im echten Spiel liest das eine Datei. Pfade relativ zum Arbeitsverzeichnis brechen, sobald man aus einem anderen
  // Ordner startet; besser relativ zur Datei auflösen: new URL('./fighters.json', import.meta.url).
  async loadRoster(): Promise<FighterTemplate[]> {
    this.loadCount++;
    return [{ name: 'Glutkatze', maxHp: 30, attack: 9 }, { name: 'Moosbär', maxHp: 42, attack: 6 }, { name: 'Sturmfink', maxHp: 24, attack: 12 }];
  }

  private pick<T>(list: readonly T[]): T { return list[Math.floor(this.io.random() * list.length)]; }

  async run() {
    const roster = await this.loadRoster();                 // 1. einmal, VOR der Schleife
    let again = true;
    while (again) {
      const chosen = await this.choose(roster);
      if (!chosen) return;                                  // Eingabe zu Ende
      const rolled = this.pick(roster);
      try {
        const result = this.battle(spawn(chosen), spawn(rolled));   // frische Kopien je Partie
        this.results.push(result);
        this.io.print(`Ergebnis: ${result}`);
      } finally {
        this.status = '';                                   // Zurücksetzen auch nach einer Ausnahme in der Partie
      }
      again = await this.askYesNo('Nochmal? (j/n)');
    }
    this.io.print('Bis bald.');
  }

  // Innere Schleife. Die Bedingung trennt die zwei Gründe fürs Ende: jemand ist besiegt ODER die Runden sind
  // aufgebraucht. Danach wird ausgewertet, welcher Grund es war.
  battle(player: Fighter, opponent: Fighter): Result {
    this.status = `${player.name} gegen ${opponent.name}`;
    this.io.print(this.status);
    const hit = (attack: number) => 1 + Math.floor(this.io.random() * attack);
    let round = 0;
    while (player.hp > 0 && opponent.hp > 0 && round < MAX_ROUNDS) {
      opponent.hp -= hit(player.attack);
      if (opponent.hp > 0) player.hp -= hit(opponent.attack);
      round++;
    }
    return opponent.hp <= 0 ? 'win' : player.hp <= 0 ? 'loss' : 'draw';
  }

  // Auswahl mit Wiederholung bei ungültiger Eingabe. null = Eingabe zu Ende.
  private async choose(roster: readonly FighterTemplate[]): Promise<FighterTemplate | null> {
    for (;;) {
      this.io.print(['Wähle deine Figur:', ...roster.map((f, i) => `  ${i + 1}. ${f.name}`), '  z. Zufall'].join('\n'));
      const line = await this.io.readLine();
      if (line === null) return null;
      const text = line.trim().toLowerCase();
      if (text === 'z') return this.pick(roster);
      // Number('') ist 0 und parseInt('3x') ist 3: deshalb erst die Form prüfen, dann umwandeln.
      const index = /^\d+$/.test(text) ? Number(text) - 1 : -1;
      if (index >= 0 && index < roster.length) return roster[index];
      this.io.print(`Bitte 1-${roster.length} oder z.`);
    }
  }

  // Nur klare Antworten zählen. Alles andere wird nochmal gefragt, statt still als "nein" zu gelten.
  private async askYesNo(question: string): Promise<boolean> {
    for (;;) {
      this.io.print(question);
      const line = await this.io.readLine();
      if (line === null) return false;                      // Eingabe zu Ende: aufhören statt endlos fragen
      const text = line.trim().toLowerCase();
      if (['j', 'ja', 'y'].includes(text)) return true;
      if (['n', 'nein'].includes(text)) return false;
      this.io.print('Bitte j oder n.');
    }
  }
}

// ---------------------------------------------------------------- Terminal
async function play() {
  const rl = createInterface({ input: process.stdin });
  // Zeilen über den Iterator holen: liefert jede Zeile genau einmal, auch wenn mehrere auf einmal ankommen,
  // und meldet das Ende der Eingabe (rl.question bleibt dann einfach hängen).
  const lines = rl[Symbol.asyncIterator]();
  const readLine = async () => { const next = await lines.next(); return next.done ? null : next.value; };
  try { await new GameLoop({ readLine, print: console.log, random: Math.random }).run(); }
  finally { rl.close(); }                                   // sonst hält readline den Prozess offen
}

// ---------------------------------------------------------------- Demo
// Kleiner Zufallsgenerator mit Startwert (mulberry32), damit die Demo immer gleich läuft.
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function demo() {
  // Figur 1, nochmal; ungültig, dann Zufall, unklare Antwort, nochmal; Figur 3, Schluss.
  const inputs = ['1', 'j', '9', 'z', 'vielleicht', 'ja', '3', 'n'];
  const output: string[] = [];
  const game = new GameLoop({ readLine: async () => inputs.shift() ?? null, print: t => output.push(t), random: seeded(42) });
  await game.run();

  assert.equal(game.loadCount, 1, 'Daten nur einmal geladen');
  assert.equal(game.results.length, 3);
  assert.equal(inputs.length, 0);
  assert.equal(game.status, '', 'Partie-Zustand zurückgesetzt');
  assert.ok(output.includes('Bitte 1-3 oder z.') && output.includes('Bitte j oder n.'));
  assert.equal(output.at(-1), 'Bis bald.');

  // Der Datenbestand bleibt unberührt: eine veränderte Kopie ändert die Vorlage nicht.
  const [template] = await game.loadRoster();
  spawn(template).hp = 1;
  assert.equal(spawn(template).hp, template.maxHp);

  // Rundengrenze: zwei Figuren, die sich kaum schaden, enden unentschieden statt endlos.
  assert.equal(game.battle({ name: 'A', attack: 1, hp: 1000 }, { name: 'B', attack: 1, hp: 1000 }), 'draw');

  // Eingabe bricht mitten in der Auswahl ab: die Schleife endet ohne Ausnahme.
  const cut = new GameLoop({ readLine: async () => null, print: () => {}, random: seeded(1) });
  await cut.run();
  assert.equal(cut.results.length, 0);

  console.log(`demo ok: ${game.results.join(', ')}, einmal geladen, Zustand zurückgesetzt`);
}

(process.argv[2] === 'play' ? play() : demo()).catch(e => { console.error(e); process.exitCode = 1; });
