/*
 * Statuseffekte: Aussetzen, Aufheben, Selbsttreffer, Schaden am Rundenende
 *
 * Wozu:      Brand, Gift, Schlaf, Lähmung, Verwirrung, Einfrieren und Zurückschrecken folgen alle demselben Schema.
 *            Statt eines switch mit fest verdrahteten Zahlen beschreibt eine Tabelle jeden Effekt, und drei kleine
 *            Funktionen wenden sie an.
 * Ablauf:    1. Auslösen (tryApply): nur wenn das Ziel noch keinen Status hat und der Wurf gelingt.
 *            2. Vor dem eigenen Zug (beforeTurn): erst Chance auf Aufheben, dann Chance auf Aussetzen,
 *               dann Chance auf Selbsttreffer. Ergebnis: 'act', 'skip' oder 'selfHit'.
 *            3. Am Rundenende (endOfRound): Dauerschaden als Bruchteil der Maximal-KP, Dauer herunterzählen,
 *               bei 0 aufheben.
 *            4. Zurückschrecken ist ein Status mit Dauer 1, der nur wirkt, wenn das Ziel in dieser Runde noch nicht dran war.
 * Herkunft:  eigenes Projekt (privat): src/Logik/BattleLogic.java (turn, applyEnd, StatusHit), src/Persistierung/Effect.java,
 *            src/Logik/DmgCalc.java (burn, poison) (dort Java)
 * Braucht:   nichts (geprüft mit Node 22 und TypeScript 6).
 * Starten:   node statuseffekte-im-kampf.ts
 * Geprüft:   ja, am 2026-11-16 mit node statuseffekte-im-kampf.ts und tsc --noEmit --strict
 *
 * Gegenüber dem Original bewusst anders: alle Wahrscheinlichkeiten stehen in der Tabelle (dort nur die Chance fürs
 * Auslösen, der Rest als nackte Zahlen im switch), die Dauer wird wirklich heruntergezählt (dort nie gelesen), und
 * die Verwirrung prüft den Status nach dem Aufheben (sonst trifft sich ein gerade Geheilter noch selbst).
 * Wie ein Zug und eine Runde drumherum aussehen, steht im Eintrag rundenbasiertes-kampfsystem.
 */

/** Zufallsquelle: liefert eine ganze Zahl von 0 bis n-1. */
type Dice = (n: number) => number;

/**
 * Ein Effekt als Daten. Alle Chancen in Prozent, 0 = kommt nicht vor.
 * damageDivisor: Schaden am Rundenende = maxHp / damageDivisor. maxRounds: 0 = hält, bis er aufgehoben wird.
 */
interface EffectRule {
  applyChance: number; cureChance: number; skipChance: number; selfHitChance: number;
  damageDivisor: number; maxRounds: number;
}

const rule = (applyChance: number, cureChance: number, skipChance: number, selfHitChance: number, damageDivisor: number, maxRounds: number): EffectRule =>
  ({ applyChance, cureChance, skipChance, selfHitChance, damageDivisor, maxRounds });

// `satisfies` prüft jede Zeile gegen EffectRule, lässt die Schlüssel aber als genaue Namen stehen.
// Daraus entsteht unten der Typ Effect: ein neuer Effekt ist eine neue Zeile, sonst nichts.
const EFFECTS = {
  //               auslösen aufheben aussetzen selbsttreffer schaden dauer
  none:      rule( 0,       0,       0,        0,            0,      0),
  burn:      rule( 30,      0,       0,        0,            16,     0),
  poison:    rule( 60,      0,       0,        0,            8,      0),
  freeze:    rule( 20,      20,      100,      0,            0,      0),
  sleep:     rule( 50,      50,      100,      0,            0,      3),
  paralyze:  rule( 25,      0,       25,       0,            0,      0),
  confusion: rule( 50,      30,      0,        50,           0,      5),
  flinch:    rule( 100,     0,       100,      0,            0,      1),
} satisfies Record<string, EffectRule>;

type Effect = keyof typeof EFFECTS;
type Outcome = 'act' | 'skip' | 'selfHit';

interface Combatant {
  name: string; hp: number; maxHp: number;
  status: Effect;
  roundsLeft: number;        // nur von Bedeutung, wenn der Effekt eine Dauer hat
  actedThisRound: boolean;   // für das Zurückschrecken
}

/**
 * Wurf 0..99, Treffer wenn kleiner als die Prozentzahl. 0 und 100 würfeln gar nicht erst:
 * das spart Würfe und macht "nie" und "immer" unabhängig von der Zufallsquelle.
 */
function chance(percent: number, dice: Dice): boolean {
  if (percent <= 0) return false;
  if (percent >= 100) return true;
  return dice(100) < percent;
}

function cure(c: Combatant): void { c.status = 'none'; c.roundsLeft = 0; }

/** Status auslösen. Ein vorhandener Status wird nie überschrieben. */
function tryApply(target: Combatant, effect: Effect, dice: Dice): boolean {
  if (effect === 'none' || target.status !== 'none') return false;
  // Zurückschrecken heißt "du verlierst deinen Zug in dieser Runde". Wer schon dran war, hat keinen mehr.
  if (effect === 'flinch' && target.actedThisRound) return false;
  if (!chance(EFFECTS[effect].applyChance, dice)) return false;
  target.status = effect;
  target.roundsLeft = EFFECTS[effect].maxRounds;
  return true;
}

/** Vor dem eigenen Zug aufrufen. Sagt, ob der Kämpfer handeln darf, aussetzt oder sich selbst trifft. */
function beforeTurn(c: Combatant, dice: Dice): Outcome {
  c.actedThisRound = true;                       // auch ein ausgesetzter Zug ist verbraucht
  if (chance(EFFECTS[c.status].cureChance, dice)) cure(c);
  // Ab hier c.status frisch lesen: nach dem Aufheben ist er 'none' und alle Chancen sind 0.
  if (chance(EFFECTS[c.status].skipChance, dice)) return 'skip';
  if (chance(EFFECTS[c.status].selfHitChance, dice)) return 'selfHit';
  return 'act';
}

/** Am Rundenende für jeden Kämpfer aufrufen. Gibt den Dauerschaden zurück. */
function endOfRound(c: Combatant): number {
  const r = EFFECTS[c.status];
  let dmg = 0;
  if (r.damageDivisor > 0) {
    dmg = Math.max(1, Math.floor(c.maxHp / r.damageDivisor));   // vom MAXIMUM, nicht von den aktuellen KP
    c.hp = Math.max(0, c.hp - dmg);
  }
  if (r.maxRounds > 0 && --c.roundsLeft <= 0) cure(c);          // Dauer herunterzählen
  c.actedThisRound = false;
  return dmg;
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

const combatant = (name: string, status: Effect = 'none'): Combatant =>
  ({ name, hp: 80, maxHp: 80, status, roundsLeft: EFFECTS[status].maxRounds, actedThisRound: false });
// Liest den Status als allgemeinen Effect: TypeScript merkt sich sonst den zuletzt geprüften Wert und sieht nicht,
// dass ein Funktionsaufruf ihn geändert hat.
const statusOf = (c: Combatant): Effect => c.status;

const none = scripted();   // wirft, sobald doch gewürfelt wird

// Auslösen: Wurf muss unter der Chance liegen, ein vorhandener Status bleibt.
let c = combatant('Test');
check(!tryApply(c, 'burn', scripted(30)), '30 ist nicht < 30');
check(tryApply(c, 'burn', scripted(29)) && statusOf(c) === 'burn', '29 < 30: Brand');
check(!tryApply(c, 'poison', none) && statusOf(c) === 'burn', 'zweiter Status prallt ab, ohne Wurf');

// Dauerschaden vom Maximum, nie unter 0.
check(endOfRound(c) === 5 && c.hp === 75, 'Brand: 80 / 16');
const poisoned = combatant('Test', 'poison');
poisoned.hp = 4;
check(endOfRound(poisoned) === 10 && poisoned.hp === 0, 'Gift: 80 / 8, bei 0 gekappt');

// Einfrieren: 20 % Auftauen, sonst sicher aussetzen (kein zweiter Wurf).
c = combatant('Test', 'freeze');
let d = scripted(20);
check(beforeTurn(c, d) === 'skip' && d.used() && statusOf(c) === 'freeze', 'bleibt eingefroren');
check(beforeTurn(c, scripted(19)) === 'act' && statusOf(c) === 'none', 'aufgetaut, handelt sofort');

// Lähmung: hebt sich nie auf, lässt in 25 % der Züge aussetzen.
c = combatant('Test', 'paralyze');
check(beforeTurn(c, scripted(24)) === 'skip', 'gelähmt: setzt aus');
check(beforeTurn(c, scripted(25)) === 'act' && statusOf(c) === 'paralyze', 'handelt, bleibt gelähmt');

// Verwirrung: erst Aufheben (30 %), dann Selbsttreffer (50 %).
c = combatant('Test', 'confusion');
check(beforeTurn(c, scripted(30, 49)) === 'selfHit', 'verwirrt: trifft sich selbst');
check(beforeTurn(c, scripted(30, 50)) === 'act' && statusOf(c) === 'confusion', 'verwirrt, greift aber normal an');
d = scripted(29);
check(beforeTurn(c, d) === 'act' && d.used() && statusOf(c) === 'none', 'geheilt: kein Selbsttreffer-Wurf mehr');

// Schlaf mit Dauer 3: auch wer nie aufwacht (Wurf 99), ist nach drei Rundenenden wach.
c = combatant('Sleeper');
check(tryApply(c, 'sleep', scripted(0)) && c.roundsLeft === 3, 'schläft ein');
for (let round = 1; round <= 3; round++) {
  check(beforeTurn(c, scripted(99)) === 'skip', `schläft in Runde ${round}`);
  endOfRound(c);
}
check(statusOf(c) === 'none' && beforeTurn(c, none) === 'act', 'nach 3 Runden wach, ohne Wurf');
endOfRound(c);

// Zurückschrecken: wirkt nur auf den, der noch nicht dran war, und nur in dieser Runde.
const fast = combatant('Fast'), slow = combatant('Slow');
check(beforeTurn(fast, none) === 'act', 'der Schnelle handelt');
check(tryApply(slow, 'flinch', none), 'der Langsame war noch nicht dran: schreckt zurück');
check(beforeTurn(slow, none) === 'skip', 'und setzt aus');
check(!tryApply(fast, 'flinch', none), 'der Schnelle war schon dran: kein Zurückschrecken');
endOfRound(fast);
endOfRound(slow);
check(statusOf(slow) === 'none' && beforeTurn(slow, none) === 'act', 'nächste Runde wieder frei');

console.log('OK: Statuseffekte');
