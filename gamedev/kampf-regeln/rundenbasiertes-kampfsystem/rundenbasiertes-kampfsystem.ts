/*
 * Rundenbasierter Kampf: Zugreihenfolge, Treffer, Schaden
 *
 * Wozu:      Zwei Kämpfer wählen pro Runde je eine Attacke. Die Regeln (wer zuerst, trifft es, wie viel Schaden,
 *            was passiert am Rundenende) stehen an einer Stelle und sind ohne Zufall testbar.
 * Ablauf:    1. Reihenfolge: der Schnellere zuerst, bei Gleichstand der Spieler.
 *            2. Ein Zug in festen Schritten: Status prüfen (zurückgeschreckt = aussetzen), Trefferwurf, Schaden
 *               berechnen (physisch oder speziell), Volltreffer/Mehrfachtreffer, Schaden abziehen, Status auslösen.
 *            3. Der Zweite greift nur an, wenn er noch lebt.
 *            4. Ist jemand besiegt, endet die Runde sofort.
 *            5. Sonst Rundenende: Dauerschaden (Brand), Zurückschrecken löschen.
 * Herkunft:  eigenes Projekt (privat): src/Logik/BattleLogic.java, src/Logik/DmgCalc.java, src/Persistierung/Effect.java (dort Java)
 * Braucht:   nichts (geprüft mit Node 22 und TypeScript 6).
 * Starten:   node rundenbasiertes-kampfsystem.ts
 * Geprüft:   ja, am 2026-11-16 mit node rundenbasiertes-kampfsystem.ts und tsc --noEmit --strict
 *
 * Gegenüber dem Original bewusst anders: jeder Kämpfer trägt seinen Status selbst (kein "ist es der Spieler?"-Flag
 * mit doppelten Zweigen), besiegt heißt `hp <= 0` (das Original prüfte `< 0` und übersah genau 0), der Zufall kommt
 * von außen. Der volle Satz Statuseffekte steht im Eintrag statuseffekte-im-kampf.
 */

// String-Unions statt enum: `node datei.ts` entfernt nur Typen und kann kein enum ausführen.
type Status = 'none' | 'burn' | 'flinch';
type Extra = 'none' | 'crit' | 'multiHit';

/** Zufallsquelle: liefert eine ganze Zahl von 0 bis n-1. */
type Dice = (n: number) => number;

interface Move {
  name: string; power: number; accuracy: number; special: boolean;
  extra: Extra; inflicts: Status; inflictChance: number;
}

interface Fighter {
  name: string; hp: number; maxHp: number;
  atk: number; def: number; spAtk: number; spDef: number; speed: number;
  status: Status;
}

const CRIT_CHANCE = 33, MULTI_CHANCE = 75;

const fainted = (f: Fighter): boolean => f.hp <= 0;   // <= und nicht <: genau 0 ist auch besiegt

/** Wahrscheinlichkeit immer in dieser Form: Wurf 0..99, Treffer wenn kleiner als die Prozentzahl. */
const chance = (percent: number, dice: Dice): boolean => dice(100) < percent;

/** Schaden = Stärke * (Angriff / Verteidigung) / Teiler, abgerundet, mindestens 1. */
function damage(att: Fighter, move: Move, def: Fighter): number {
  // JavaScript teilt immer als Kommazahl. Die Falle liegt hier am anderen Ende: ohne Math.floor
  // entstehen krumme Lebenspunkte wie 53.333.
  const ratio = move.special ? att.spAtk / def.spDef : att.atk / def.def;
  return Math.max(1, Math.floor(move.power * ratio / (move.special ? 10 : 15)));   // mindestens 1, sonst endet ein Kampf nie
}

/** Ein Zug. Die Reihenfolge der Schritte ist die Regel; sie zu vertauschen ändert das Spiel. */
function takeTurn(att: Fighter, move: Move, def: Fighter, dice: Dice, log: string[]): void {
  // 1. Status: wer zurückgeschreckt ist, setzt aus.
  if (att.status === 'flinch') { log.push(`${att.name} flinched`); return; }
  // 2. Trefferwurf.
  if (!chance(move.accuracy, dice)) { log.push(`${att.name} missed`); return; }
  // 3. Grundschaden.
  let dmg = damage(att, move, def);
  // 4. Volltreffer oder Mehrfachtreffer, je nach Attacke.
  if (move.extra === 'crit' && chance(CRIT_CHANCE, dice)) dmg *= 2;
  if (move.extra === 'multiHit' && chance(MULTI_CHANCE, dice)) dmg *= 2 + dice(4);   // 2 bis 5 Treffer
  // 5. Schaden abziehen. Bei 0 kappen, damit Anzeigen nie negative KP zeigen.
  def.hp = Math.max(0, def.hp - dmg);
  log.push(`${att.name} uses ${move.name}: ${dmg}`);
  // 6. Status auslösen: nur bei einem lebenden Ziel, das noch keinen Status hat.
  if (fainted(def) || move.inflicts === 'none' || def.status !== 'none') return;
  if (chance(move.inflictChance, dice)) def.status = move.inflicts;
}

/** Eine Runde. Gibt den Sieger zurück oder null, wenn beide noch stehen. */
function playRound(player: Fighter, playerMove: Move, enemy: Fighter, enemyMove: Move, dice: Dice, log: string[]): Fighter | null {
  // >= : bei gleichem Tempo ist der Spieler zuerst dran. Das ist eine Entscheidung, kein Versehen.
  const playerFirst = player.speed >= enemy.speed;
  const [first, firstMove, second, secondMove] = playerFirst
    ? [player, playerMove, enemy, enemyMove] as const
    : [enemy, enemyMove, player, playerMove] as const;

  takeTurn(first, firstMove, second, dice, log);
  if (!fainted(second)) takeTurn(second, secondMove, first, dice, log);
  if (fainted(second)) return first;
  if (fainted(first)) return second;

  // Rundenende, nur wenn beide noch stehen.
  for (const f of [first, second]) {
    if (f.status === 'burn') {
      f.hp = Math.max(0, f.hp - Math.max(1, Math.floor(f.maxHp / 16)));
      log.push(`${f.name} burns`);
    }
    // Zurückschrecken gilt genau eine Runde. Ohne dieses Löschen setzt der Kämpfer für immer aus.
    if (f.status === 'flinch') f.status = 'none';
  }
  // Dauerschaden kann ebenfalls besiegen.
  if (fainted(first)) return second;
  if (fainted(second)) return first;
  return null;
}

// ---- Demo ----------------------------------------------------------------------------------------------------------

/** Würfel mit fester Folge: jeder Test legt genau die Würfe hin, die er erwartet. */
function scripted(...rolls: number[]): Dice & { used: () => boolean } {
  const dice = (): number => {
    const v = rolls.shift();
    if (v === undefined) throw new Error('mehr Würfe verlangt als geplant');
    return v;
  };
  return Object.assign(dice, { used: () => rolls.length === 0 });
}

function check(cond: boolean, msg: string): void { if (!cond) throw new Error(`Assertion: ${msg}`); }

const fighter = (name: string, maxHp: number, atk: number, def: number, spAtk: number, spDef: number, speed: number): Fighter =>
  ({ name, hp: maxHp, maxHp, atk, def, spAtk, spDef, speed, status: 'none' });

const quickBite: Move = { name: 'Quick Bite', power: 45, accuracy: 95, special: false, extra: 'none', inflicts: 'flinch', inflictChance: 100 };
const ember: Move = { name: 'Ember', power: 40, accuracy: 100, special: true, extra: 'none', inflicts: 'burn', inflictChance: 30 };
const flurry: Move = { name: 'Flurry', power: 15, accuracy: 90, special: false, extra: 'multiHit', inflicts: 'none', inflictChance: 0 };
const slam: Move = { name: 'Slam', power: 80, accuracy: 75, special: false, extra: 'crit', inflicts: 'none', inflictChance: 0 };

const spark = fighter('Spark', 60, 60, 30, 50, 40, 90), boulder = fighter('Boulder', 80, 60, 60, 20, 30, 30);
let log: string[] = [];

// Runde 1: Spark ist schneller, trifft (10 < 95), 3 Schaden, Zurückschrecken sicher. Boulder setzt aus (kein Wurf).
let d = scripted(10, 0);
check(playRound(spark, quickBite, boulder, slam, d, log) === null && d.used(), 'Runde 1 läuft durch');
check(boulder.hp === 77 && spark.hp === 60, 'Runde 1: nur Spark hat getroffen');
// (Typ auf string geweitet, weil TypeScript nicht sieht, dass playRound den Status ändert.)
check((boulder.status as string) === 'none' && log.includes('Boulder flinched'), 'Zurückschrecken wirkt eine Runde');

// Runde 2: Ember (speziell) 40 * 50/30 / 10 = 6, Brand bei Wurf 29 < 30. Slam trifft knapp (74 < 75):
// 80 * 60/30 / 15 = 10, Volltreffer (32 < 33) verdoppelt. Rundenende: Brand 80/16 = 5.
d = scripted(50, 29, 74, 32);
check(playRound(spark, ember, boulder, slam, d, log) === null && d.used(), 'Runde 2 läuft durch');
check(boulder.hp === 66 && (boulder.status as string) === 'burn', 'Runde 2: 6 Schaden, dann 5 Brand');
check(spark.hp === 40, 'Runde 2: Volltreffer 20');

// Runde 3: Flurry 1 Schaden mal 5 Treffer (2 + Wurf 3). Slam verfehlt bei Wurf 75 (nicht < 75).
d = scripted(0, 10, 3, 75);
check(playRound(spark, flurry, boulder, slam, d, log) === null && d.used(), 'Runde 3 läuft durch');
check(boulder.hp === 56 && spark.hp === 40, 'Runde 3: 5 Schaden, 5 Brand, Slam daneben');

// Genau 0 KP ist besiegt: kein Statuswurf mehr, kein Gegenangriff, kein Rundenende.
boulder.hp = 3;
d = scripted(10);
check(playRound(spark, quickBite, boulder, slam, d, log) === spark && d.used(), 'Sieger steht fest');
check(boulder.hp === 0 && fainted(boulder), 'genau 0 zählt als besiegt');

// Gleiches Tempo: der Spieler (erstes Argument) ist zuerst dran.
log = [];
playRound(fighter('A', 50, 50, 50, 50, 50, 40), flurry, fighter('B', 50, 50, 50, 50, 50, 40), flurry, scripted(0, 99, 0, 99), log);
check(log[0].startsWith('A uses'), 'Gleichstand geht an den Spieler');

check(damage(fighter('Weak', 50, 10, 50, 10, 50, 10), slam, fighter('Wall', 50, 50, 200, 50, 200, 10)) === 1, 'Mindestschaden 1');

// Ganzer Kampf mit echtem Zufall: endet immer, genau einer bleibt stehen.
const real: Dice = n => Math.floor(Math.random() * n);
const p = fighter('Spark', 60, 60, 30, 50, 40, 90), e = fighter('Boulder', 80, 60, 60, 20, 30, 30);
const pMoves = [quickBite, ember, flurry], eMoves = [slam, flurry];
let winner: Fighter | null = null, rounds = 0;
while (winner === null) {
  rounds++;
  winner = playRound(p, pMoves[real(pMoves.length)], e, eMoves[real(eMoves.length)], real, []);
}
check(fainted(p) !== fainted(e) && !fainted(winner), 'genau einer ist besiegt');
console.log(`OK: ${winner.name} gewinnt nach ${rounds} Runden`);
