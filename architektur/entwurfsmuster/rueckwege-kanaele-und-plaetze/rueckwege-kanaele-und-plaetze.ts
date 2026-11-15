/*
 * Rückwege ohne Import-Kreis: Kanäle (viele Abonnenten, fester Rang) und Plätze (eine Umsetzung)
 * Wozu:      Module sind geschichtet (unten Logik, oben UI). Manchmal muss unten etwas oben auslösen
 *            ("Gegner tot" -> Beute, Anzeige). Importiert unten dafür oben, entsteht ein Import-Kreis,
 *            und was beim Laden schon existiert, hängt dann von der Import-Reihenfolge ab.
 *            Lösung: ein Modul OHNE eigene Imports, über das alle Rückwege laufen.
 * Ablauf:    1. hooks-Modul ohne Imports anlegen. Es wird immer vor jedem Modul ausgewertet, das es
 *               importiert; seine Kanäle und Plätze sind also beim Laden jedes anderen Moduls schon da.
 *            2. Kanal = Liste von Abonnenten mit Rang. on(fn, rank) sortiert stabil ein; der Auslöser
 *               ruft alle in Rang-Reihenfolge. Die Reihenfolge hängt am Rang, nicht am Laden.
 *            3. Platz = genau eine Umsetzung mit Ersatzwert. Bis jemand set(fn) ruft, gilt der Ersatz
 *               (No-op), deshalb läuft die Logik auch ohne UI (Tests).
 *            4. Wer reagiert, meldet sich an; wer auslöst, ruft. Beide importieren nur hooks.
 * Herkunft:  AoeGrinder: src/hooks.ts, src/feedback.ts, src/ui/connect.ts, docs/architecture.md („Rückwege (E6)“)
 * Braucht:   nichts (geprüft mit Node 22, tsc 6)
 * Starten:   node rueckwege-kanaele-und-plaetze.ts
 * Geprüft:   ja, am 2026-11-15 mit node rueckwege-kanaele-und-plaetze.ts und tsc --noEmit --strict
 *
 * Die Abschnitte unten stehen für einzelne Dateien; im echten Projekt ist jeder ein eigenes Modul.
 */

// ===================== hooks.ts (KEINE Imports) =====================
type Fn = (...args: never[]) => unknown;

interface Channel<F extends Fn> {
  /** Abonnenten in Aufruf-Reihenfolge. Der Auslöser iteriert selbst darüber. */
  readonly fns: readonly F[];
  /** Kleiner Rang zuerst. Ohne Rang hinten an, in Anmelde-Reihenfolge. */
  on(fn: F, rank?: number): void;
}

function channel<F extends Fn>(): Channel<F> {
  const fns: F[] = [];
  const ranks: number[] = [];
  return {
    fns,
    on(fn, rank = Infinity) {
      // Einfügen statt nachträglich sortieren: von hinten die erste Stelle suchen, deren Rang nicht
      // größer ist. `>` (nicht `>=`) macht es stabil: gleicher Rang bleibt in Anmelde-Reihenfolge.
      let i = ranks.length;
      while (i > 0 && ranks[i - 1]! > rank) i--;
      fns.splice(i, 0, fn);
      ranks.splice(i, 0, rank);
    },
  };
}

interface Slot<F> {
  fn: F;
  set(fn: F): void;
}

function slot<F>(fallback: F): Slot<F> {
  // Aufrufer schreiben hooks.ui.fn.showResult() und lesen `fn` damit bei jedem Aufruf neu.
  // Wer sich `const f = hooks.x.fn` beim Laden merkt, behält den Ersatz für immer.
  const s: Slot<F> = { fn: fallback, set: (fn) => void (s.fn = fn) };
  return s;
}

interface Mob {
  name: string;
}
interface UiApi {
  showResult(text: string): void;
  menuOpen(): boolean;
}
// Ersatz für den UI-Platz: tut nichts, antwortet "nein". Damit laufen Tests und Werkzeuge ohne DOM.
const UI_NONE: UiApi = { showResult: () => {}, menuOpen: () => false };

const hooks = {
  // Die vergebenen Ränge stehen als Kommentar am Kanal, die einzige Stelle, an der man die
  // Reihenfolge überblickt. Zehnerschritte lassen Platz für später.
  // mobDeath, rank: 10 plague (Ansteckung, braucht den Mob noch unverändert), 30 loot (Beute), 50 stats (Zähler)
  mobDeath: channel<(mob: Mob) => void>(),
  // Plätze: genau eine Umsetzung
  ui: slot<UiApi>(UI_NONE), // ui/connect setzt, run fragt
  lootBonus: slot<(mob: Mob) => number>(() => 0), // legends setzt, loot fragt
};

// ===================== mobs.ts (unten; importiert nur hooks) =====================
const log: string[] = [];

function killMob(mob: Mob): void {
  // Der Auslöser kennt keinen Abonnenten. Neue Reaktion = neue Anmeldung, diese Datei bleibt gleich.
  for (const fn of hooks.mobDeath.fns) fn(mob);
}

// ===================== stats.ts, loot.ts, plague.ts (weiter oben; importieren nur hooks) =====================
// Absichtlich in "falscher" Reihenfolge angemeldet: so wie ein Bundler die Module zufällig laden könnte.
hooks.mobDeath.on((mob) => log.push(`stats:${mob.name}`), 50);
hooks.mobDeath.on((mob) => log.push(`loot:${mob.name}+${hooks.lootBonus.fn(mob)}`), 30);
hooks.mobDeath.on((mob) => log.push(`plague:${mob.name}`), 10);
hooks.mobDeath.on((mob) => log.push(`late:${mob.name}`)); // ohne Rang: hinten an

// ===================== run.ts (Logik; importiert nur hooks, kein ui/-Modul) =====================
function endRun(kills: number): void {
  if (hooks.ui.fn.menuOpen()) return;
  hooks.ui.fn.showResult(`${kills} Kills`);
}

// ===================== Demo (steht für main.ts und einen Test) =====================
function check(condition: boolean, what: string): asserts condition {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}

// 1. Ohne UI: der Ersatz greift, nichts wirft. So läuft ein Logik-Test.
endRun(3);

// 2. Rang bestimmt die Reihenfolge, nicht die Anmelde-Reihenfolge.
killMob({ name: 'rat' });
check(log.join() === 'plague:rat,loot:rat+0,stats:rat,late:rat', `Rang-Reihenfolge, war: ${log.join()}`);

// 3. Gleicher Rang bleibt in Anmelde-Reihenfolge (stabil).
const order: string[] = [];
const ch = channel<() => void>();
ch.on(() => order.push('b1'), 20);
ch.on(() => order.push('a'), 10);
ch.on(() => order.push('b2'), 20);
for (const fn of ch.fns) fn();
check(order.join() === 'a,b1,b2', 'stabil bei gleichem Rang');

// 4. main.ts setzt die echten Umsetzungen ein, als Erstes, vor jedem Ereignis.
const shown: string[] = [];
hooks.ui.set({ showResult: (text) => shown.push(text), menuOpen: () => false });
hooks.lootBonus.set((mob) => (mob.name === 'boss' ? 5 : 0));
endRun(7);
log.length = 0;
killMob({ name: 'boss' });
check(shown.join() === '7 Kills', 'UI-Platz gesetzt');
check(log[1] === 'loot:boss+5', 'Platz wird bei jedem Aufruf neu gelesen');

// Grenzen: Ein Kanal ist kein allgemeiner Event-Bus. Spielrelevante Folgen in fester Reihenfolge
// brauchen den Rang; für reine Optik reicht ein einfacher emit/on-Bus ohne Rang. Und: wer einen
// Platz zu setzen vergisst, bekommt still den Ersatz. Für Pflicht-Umsetzungen einen Ersatz nehmen, der wirft.
console.log(log.join(' -> '), '\nok');
