/*
 * Gegner-KI als kleiner Zustandsautomat: idle, combat, evade, flee
 *
 * Wozu:      Ein Gegner steht herum, greift an, wenn der Spieler zu nah kommt, holt Nachbarn dazu, flieht bei wenig
 *            Leben und läuft nach Hause, wenn der Kampf vorbei ist. Vier Zustände und wenige Übergangsfunktionen
 *            reichen dafür; es braucht keine Bibliothek und keine Klassen je Zustand.
 * Ablauf:    1. Der Zustand ist ein Feld am Gegner (String-Union). Eine Tabelle sagt, welche Wechsel erlaubt sind.
 *            2. Jeder Wechsel läuft über eine Übergangsfunktion (enterCombat, startFlee, startEvade, arriveHome), die
 *               alles setzt, was zum neuen Zustand gehört. Niemand schreibt `mob.state = ...` von außen.
 *            3. `updateMob` läuft pro Frame und enthält je Zustand einen Zweig: was tut der Gegner, wann wechselt er.
 *            4. idle -> combat: Spieler im Aggro-Radius, oder ein Nachbar hat um Hilfe gerufen (mit Verzögerung).
 *            5. combat -> flee: einmal pro Kampf wird unter 15 % Leben gewürfelt; der Fliehende läuft zu einem
 *               untätigen Gegner und zieht ihn in den Kampf.
 *            6. combat -> evade: Spieler tot oder Gegner zu weit von zu Hause. Auf dem Heimweg ist er unverwundbar
 *               und heilt voll; zu Hause wird er wieder idle.
 * Herkunft:  AoeGrinder: src/mobs.ts (Ausschnitte: enterCombat, startEvade, startFlee, Zustandszweige in der
 *            Update-Funktion, Treffer-Abweisung), src/state.ts (nur MobState und die Felder von Mob)
 * Braucht:   nichts (geprüft mit Node 22 und TypeScript 6).
 * Starten:   node mob-zustandsautomat.ts
 * Geprüft:   ja, am 2026-11-16 mit node mob-zustandsautomat.ts und tsc --noEmit --strict
 *
 * Abweichung vom Original: dort gibt es keine Leine (Gegner geben nur auf, wenn die Figur stirbt), und die Wechsel
 * werden nicht gegen eine Tabelle geprüft. Beides ist hier ergänzt, weil es zum üblichen Muster gehört.
 */

type MobState = 'idle' | 'combat' | 'evade' | 'flee';
type Vec = { x: number; y: number };

// Erlaubte Wechsel als Daten. Daraus lässt sich ein Diagramm zeichnen, ein Debug-Overlay füllen, und setState kann
// unsinnige Wechsel (z. B. evade -> flee) sofort melden, statt dass sie still zu seltsamem Verhalten führen.
const TRANSITIONS: Record<MobState, readonly MobState[]> = {
  idle: ['combat'],
  combat: ['flee', 'evade'],
  flee: ['combat', 'evade'],
  evade: ['idle'],
};

const CFG = {
  aggroRadius: 8,
  leashRadius: 40,          // weiter weg von zu Hause gibt der Gegner auf
  meleeRange: 1.5,
  swingMs: 2000, firstSwingMs: 500, hitDmg: 5,
  speed: 6, evadeSpeedMul: 1.6,
  socialRadius: 10, socialDelayMs: 1500,   // Nachbarn helfen, aber nicht im selben Moment
  fleeHpPct: 0.15, fleeChance: 0.3, fleeMs: 7000, fleeAssistRadius: 30,
  homeEpsilon: 0.5,
};

interface Mob {
  name: string;
  pos: Vec;
  home: Vec;                // Platz im Rudel; evade läuft dorthin zurück
  hp: number; maxHp: number; dead: boolean;
  state: MobState;
  assistAt: number;         // Zeitpunkt, zu dem ein gerufener Helfer in den Kampf geht (0 = nicht gerufen)
  nextSwing: number;
  rootUntil: number;        // Festhalte-Effekt des Spielers
  fleeRolled: boolean;      // Flucht-Wurf in diesem Kampf schon gemacht
  fleeTarget: Mob | null;
  fleeUntil: number;
}

interface World {
  now: number;              // Spielzeit in ms. Alle Fristen sind Zeitpunkte ("ab wann"), keine Zähler, die jemand herunterzählen muss.
  player: { pos: Vec; hp: number; dead: boolean };
  mobs: Mob[];
  rng: () => number;
  log: string[];            // Protokoll der Wechsel: "Wolf: idle -> combat"
}

const dist = (a: Vec, b: Vec): number => Math.hypot(a.x - b.x, a.y - b.y);

// Einzige Stelle, die `state` schreibt.
function setState(w: World, mob: Mob, next: MobState): void {
  if (!TRANSITIONS[mob.state].includes(next)) throw new Error(`${mob.name}: Wechsel ${mob.state} -> ${next} ist nicht erlaubt`);
  w.log.push(`${mob.name}: ${mob.state} -> ${next}`);
  mob.state = next;
}

// ---- Übergänge: je eine Funktion, die den Zustand UND seine Begleitdaten setzt -------------------------------------

function enterCombat(w: World, mob: Mob, callForHelp: boolean): void {
  if (mob.dead || mob.state === 'combat' || mob.state === 'evade') return;   // mehrfach aufrufbar, ohne Schaden
  setState(w, mob, 'combat');
  mob.nextSwing = w.now + CFG.firstSwingMs;
  mob.assistAt = 0;
  if (!callForHelp) return;
  // Nachbarn bekommen einen Zeitpunkt statt sofort mitzukämpfen. Sie rufen selbst NICHT weiter (callForHelp false
  // beim Einlösen), sonst zieht ein einzelner Gegner über Ketten die ganze Karte.
  for (const other of w.mobs) {
    if (other === mob || other.dead || other.state !== 'idle' || other.assistAt) continue;
    if (dist(other.pos, mob.pos) <= CFG.socialRadius) other.assistAt = w.now + CFG.socialDelayMs;
  }
}

function startFlee(w: World, mob: Mob): void {
  // Ziel: der nächste untätige Gegner in Reichweite. Ohne Ziel rennt er einfach vom Spieler weg.
  let helper: Mob | null = null, best = CFG.fleeAssistRadius;
  for (const other of w.mobs) {
    if (other === mob || other.dead || other.state !== 'idle') continue;
    const d = dist(other.pos, mob.pos);
    if (d < best) { best = d; helper = other; }
  }
  setState(w, mob, 'flee');
  mob.fleeTarget = helper;
  mob.fleeUntil = w.now + CFG.fleeMs;
}

function startEvade(w: World, mob: Mob): void {
  setState(w, mob, 'evade');
  mob.rootUntil = 0;        // Festhalten und Ähnliches fallen ab, sonst steht er unverwundbar in der Gegend
  mob.fleeTarget = null;
}

function arriveHome(w: World, mob: Mob): void {
  setState(w, mob, 'idle');
  // Alles zurücksetzen, was zum vergangenen Kampf gehörte. Vergisst man fleeRolled, flieht der Gegner nur im
  // allerersten Kampf seines Lebens; vergisst man assistAt, greift er später grundlos an.
  mob.fleeRolled = false;
  mob.assistAt = 0;
}

// ---- Verhalten je Zustand, einmal pro Frame ------------------------------------------------------------------------

function moveToward(w: World, mob: Mob, target: Vec, dtMs: number, speedMul = 1, ignoreRoot = false): void {
  if (!ignoreRoot && mob.rootUntil > w.now) return;
  const d = dist(mob.pos, target), step = CFG.speed * speedMul * dtMs / 1000;
  if (d <= step) { mob.pos = { ...target }; return; }
  mob.pos = { x: mob.pos.x + (target.x - mob.pos.x) / d * step, y: mob.pos.y + (target.y - mob.pos.y) / d * step };
}

function updateMob(w: World, mob: Mob, dtMs: number): void {
  if (mob.dead) return;
  const d = dist(mob.pos, w.player.pos);

  switch (mob.state) {
    case 'idle':
      if (!w.player.dead && d < CFG.aggroRadius) enterCombat(w, mob, true);
      else if (mob.assistAt && w.now >= mob.assistAt) enterCombat(w, mob, false);
      break;

    case 'combat':
      if (w.player.dead || dist(mob.pos, mob.home) > CFG.leashRadius) { startEvade(w, mob); break; }
      if (d > CFG.meleeRange) moveToward(w, mob, w.player.pos, dtMs);
      else if (w.now >= mob.nextSwing && mob.rootUntil <= w.now) {
        mob.nextSwing = w.now + CFG.swingMs;
        w.player.hp -= CFG.hitDmg;
        if (w.player.hp <= 0) w.player.dead = true;
      }
      break;

    case 'flee': {
      const helper = mob.fleeTarget;
      if (dist(mob.pos, mob.home) > CFG.leashRadius) { startEvade(w, mob); break; }
      if (helper && !helper.dead) {
        moveToward(w, mob, helper.pos, dtMs);
        if (dist(mob.pos, helper.pos) < 3) { enterCombat(w, helper, true); setState(w, mob, 'combat'); }
      } else {
        // Vom Spieler weg: Punkt auf der anderen Seite (pos + (pos - player)).
        moveToward(w, mob, { x: 2 * mob.pos.x - w.player.pos.x, y: 2 * mob.pos.y - w.player.pos.y }, dtMs);
        if (w.now >= mob.fleeUntil) setState(w, mob, 'combat');   // Panik vorbei: kämpft weiter
      }
      break;
    }

    case 'evade':
      moveToward(w, mob, mob.home, dtMs, CFG.evadeSpeedMul, true);
      mob.hp = mob.maxHp;   // heilt auf dem Heimweg: der Spieler kann ihn nicht mit Weglaufen mürbe machen
      if (dist(mob.pos, mob.home) < CFG.homeEpsilon) arriveHome(w, mob);
      break;
  }
}

// Treffer des Spielers. Gibt false zurück, wenn der Treffer abgewiesen wurde.
function hitMob(w: World, mob: Mob, dmg: number): boolean {
  if (mob.dead) return false;
  // Auf dem Heimweg unverwundbar. Sonst lässt sich ein Gegner an der Leinen-Grenze gefahrlos herunterschießen.
  if (mob.state === 'evade') return false;
  mob.hp -= dmg;
  if (mob.hp <= 0) { mob.dead = true; return true; }
  enterCombat(w, mob, true);                           // wer getroffen wird, kämpft (auch außerhalb des Aggro-Radius)
  // Genau ein Flucht-Wurf pro Kampf. Ohne das Flag würde bei jedem weiteren Treffer neu gewürfelt, und praktisch
  // jeder Gegner würde irgendwann fliehen.
  if (mob.state === 'combat' && !mob.fleeRolled && mob.hp < mob.maxHp * CFG.fleeHpPct) {
    mob.fleeRolled = true;
    if (w.rng() < CFG.fleeChance) startFlee(w, mob);
  }
  return true;
}

// ---- Demo ----------------------------------------------------------------------------------------------------------

function check(cond: boolean, msg: string): void { if (!cond) throw new Error(`Assertion: ${msg}`); }

const mob = (name: string, x: number, y = 0): Mob => ({
  name, pos: { x, y }, home: { x, y }, hp: 100, maxHp: 100, dead: false, state: 'idle',
  assistAt: 0, nextSwing: 0, rootUntil: 0, fleeRolled: false, fleeTarget: null, fleeUntil: 0,
});

function run(w: World, ms: number): void {
  for (let t = 0; t < ms; t += 50) { w.now += 50; for (const m of w.mobs) updateMob(w, m, 50); }
}

const wolf = mob('Wolf', 10), pup = mob('Pup', 18), loner = mob('Loner', 34);
const w: World = { now: 0, player: { pos: { x: -20, y: 0 }, hp: 100, dead: false }, mobs: [wolf, pup, loner], rng: () => 0.1, log: [] };

// 1. Spieler weit weg: nichts passiert.
run(w, 1000);
check(w.log.length === 0 && wolf.state === 'idle', 'ohne Spieler in der Nähe bleibt alles idle');

// 2. Spieler kommt in den Aggro-Radius von Wolf (Abstand 6 < 8). Pup steht 8 daneben und wird gerufen,
//    geht aber erst nach 1,5 s in den Kampf. Loner (24 entfernt) bekommt nichts mit.
w.player.pos = { x: 4, y: 0 };
run(w, 50);
check(wolf.state === 'combat' && pup.state === 'idle' && pup.assistAt > 0, 'Wolf kämpft, Pup ist gerufen');
run(w, 1500);
check(pup.state === 'combat' && loner.state === 'idle' && loner.assistAt === 0, 'Pup hilft nach der Verzögerung, ohne weiterzurufen');

// 3. Wolf erreicht den Spieler und schlägt zu.
run(w, 2000);
check(dist(wolf.pos, w.player.pos) <= CFG.meleeRange + 0.01 && w.player.hp < 100, 'Wolf steht am Spieler und trifft');

// 4. Wolf fällt unter 15 %: ein Wurf (0.1 < 0.3) schickt ihn auf die Flucht zum nächsten untätigen Gegner.
check(hitMob(w, wolf, 90) && w.log.at(-1) === 'Wolf: combat -> flee', 'Wolf flieht');
check(wolf.fleeTarget === loner, 'Fluchtziel ist der einzige untätige Gegner');
w.rng = () => 0.99;
hitMob(w, pup, 90);
check(pup.state === 'combat' && pup.fleeRolled, 'Pup hatte Pech beim Wurf und kämpft weiter');
w.rng = () => 0;
hitMob(w, pup, 1);
check(pup.state === 'combat', 'kein zweiter Wurf im selben Kampf');

// 5. Wolf erreicht Loner, zieht ihn in den Kampf und kämpft selbst weiter.
run(w, 6000);
check(loner.state === 'combat' && wolf.state === 'combat', 'Flucht endet beim Helfer, beide kämpfen');

// 6. Spieler rennt weit weg: über die Leine hinaus geben alle auf und laufen heim. Unterwegs unverwundbar.
w.player.pos = { x: 300, y: 0 };
run(w, 10000);
check([wolf, pup, loner].every(m => m.state === 'evade' || m.state === 'idle'), 'Leine: alle auf dem Heimweg oder schon da');
const evading = w.mobs.find(m => m.state === 'evade');
check(evading !== undefined && !hitMob(w, evading, 50) && evading.hp === evading.maxHp, 'Treffer im evade prallt ab, Leben ist voll');

// 7. Zu Hause angekommen: wieder idle, Flags des Kampfes sind zurückgesetzt.
run(w, 20000);
check(w.mobs.every(m => m.state === 'idle' && dist(m.pos, m.home) < CFG.homeEpsilon), 'alle stehen wieder an ihrem Platz');
check(!wolf.fleeRolled && wolf.hp === 100 && wolf.assistAt === 0, 'bereit für den nächsten Kampf, inklusive neuem Flucht-Wurf');

// 8. Stirbt der Spieler im Kampf, gehen die Gegner ebenfalls heim.
w.player.pos = { x: 11, y: 0 };
w.player.hp = 5;
run(w, 3000);
check(w.player.dead && wolf.state !== 'combat', 'Spieler tot: kein Kampf mehr');

// 9. Die Tabelle verhindert unsinnige Wechsel.
check((() => { try { setState(w, loner, 'flee'); return false; } catch { return true; } })(), 'idle -> flee ist nicht erlaubt');

console.log(`OK: Mob-Zustandsautomat, ${w.log.length} Wechsel, z. B. ${w.log.slice(0, 4).join(' | ')}`);
