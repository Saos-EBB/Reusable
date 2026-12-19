/*
 * Spiellogik als reine Funktionen mit injizierbarem Zufall, ein Kampf als Liste von Aktionen testbar
 *
 * Wozu:      Kampflogik, die selbst druckt, Tasten liest und `Math.random()` aufruft, lässt sich nur von
 *            Hand durchspielen. Hier ist eine Runde eine Funktion `resolveRound(state, action, rng)`,
 *            die einen NEUEN Zustand zurückgibt und ihre Textzeilen in `state.log` legt. Der Bildschirm
 *            rendert nur das Log. Ein ganzer Kampf ist damit im Test eine Liste von Aktionen.
 * Ablauf:    1. Zustand ist ein schlichtes Datenobjekt (keine Klassen, keine Funktionen darin).
 *            2. `resolveRound` kopiert den Zustand (`structuredClone`), ändert nur die Kopie, leert das Log.
 *            3. Jeder Zufallswurf geht über den Parameter `rng` (Default `Math.random`).
 *            4. Tests reichen entweder einen festen Wert (`() => 0.99` = nie Crit) oder einen
 *               Generator mit Seed hinein (`seeded(42)`) und spielen Aktionen per `reduce` durch.
 *            5. Der Held wird beim Start aus dem Preset KOPIERT, damit Schaden im Run das Preset
 *               für den nächsten Run nicht verändert.
 * Herkunft:  eigenes Projekt (privat): PainInTextForm/logik/combat.ts, PainInTextForm/test/combat.test.ts,
 *            PainInTextForm/test/run.test.ts (Anfang), PainInTextForm/test/seed.ts, docs/architecture.md
 * Braucht:   nichts außer Node (geprüft mit Node 22, node:test)
 * Starten:   node --test kampflogik-rein-und-testbar.ts
 * Geprüft:   ja, am 2026-11-16 mit `node --test kampflogik-rein-und-testbar.ts` und
 *            `tsc --noEmit --strict --target es2022 --module nodenext --skipLibCheck --types node` (mit @types/node)
 */
import assert from "node:assert/strict";
import test from "node:test";

// ── Logik (im Projekt eine eigene Datei ohne jede Ein-/Ausgabe) ─────────────

type Rng = () => number; // liefert wie Math.random eine Zahl in [0, 1)

interface Fighter {
  name: string;
  hp: number;
  attack: number;
  defense: number;
  speed: number;
  critChance: number; // Prozent
}

interface CombatState {
  hero: Fighter;
  enemy: Fighter;
  round: number;
  /** Nur die Zeilen der letzten Runde. Der Renderer liest sie, die Logik druckt nie selbst. */
  log: string[];
  result?: "win" | "lose";
}

type Action = { kind: "attack" } | { kind: "flee" };

const CRIT_MULTIPLIER = 1.5;
/** Daten statt Sonderfall im Code: neuer Spruch = neue Zeile. */
const FLEE_LINES: readonly string[] = ["Die Tür klemmt.", "Du stolperst.", "Nope."];

// Skalierung über EINE Kurve; den Sockel erst NACH dem Skalieren addieren. Davor würde er mit der
// Kurve mitwachsen. So sorgt er nur dafür, dass kein Wert auf 0 steht.
const STAT_FLOOR = 5;
function scale(base: number, tier: number): number {
  return Math.round(base * 1.12 ** tier) + STAT_FLOOR;
}

// Sichtbarkeit als eine Tabelle, die JEDE Anzeige fragt. Sonst entscheidet jeder Bildschirm selbst,
// was geheim ist, und die Anzeigen laufen auseinander. `satisfies` erzwingt: neuer Stat = neue Zeile.
const STAT_VISIBILITY = {
  name: "shown", hp: "shown", attack: "shown", defense: "shown", speed: "hidden", critChance: "hidden",
} as const satisfies Record<keyof Fighter, "shown" | "hidden">;
function visibleStats(fighter: Fighter, revealAll = false): Partial<Fighter> {
  const keys = (Object.keys(STAT_VISIBILITY) as (keyof Fighter)[])
    .filter((key) => revealAll || STAT_VISIBILITY[key] === "shown");
  return Object.fromEntries(keys.map((key) => [key, fighter[key]]));
}

function createCombat(heroPreset: Fighter, enemy: Fighter): CombatState {
  // Kopie des Presets: der Run arbeitet nie auf der Vorlage.
  return { hero: structuredClone(heroPreset), enemy: structuredClone(enemy), round: 1, log: [] };
}

function damage(attacker: Fighter, target: Fighter, rng: Rng): { amount: number; crit: boolean } {
  let amount = Math.max(1, attacker.attack - target.defense);
  const crit = rng() * 100 < attacker.critChance;
  if (crit) amount *= CRIT_MULTIPLIER;
  return { amount: Math.round(amount), crit };
}

function strike(attacker: Fighter, target: Fighter, log: string[], rng: Rng): void {
  const hit = damage(attacker, target, rng);
  target.hp = Math.max(0, target.hp - hit.amount);
  log.push(`${attacker.name} trifft für ${hit.amount}${hit.crit ? " (CRIT)" : ""}.`);
}

function resolveRound(state: CombatState, action: Action, rng: Rng = Math.random): CombatState {
  // structuredClone reicht, solange der Zustand klein und reine Daten ist (keine Funktionen, keine
  // Klasseninstanzen, die würden beim Klonen verloren gehen bzw. einen Fehler werfen).
  const next = structuredClone(state);
  next.log = [];
  if (next.result) return next; // beendeter Kampf: weitere Aktionen ändern nichts

  const { hero, enemy } = next;
  if (action.kind === "flee") {
    // Auch die Textauswahl läuft über rng, sonst wäre das Log nicht reproduzierbar.
    next.log.push(FLEE_LINES[Math.floor(rng() * FLEE_LINES.length)]!);
    strike(enemy, hero, next.log, rng);
  } else {
    const order = hero.speed >= enemy.speed ? [[hero, enemy], [enemy, hero]] as const : [[enemy, hero], [hero, enemy]] as const;
    for (const [attacker, target] of order) {
      if (attacker.hp <= 0 || target.hp <= 0) break; // wer tot ist, schlägt nicht mehr zurück
      strike(attacker, target, next.log, rng);
    }
  }

  if (enemy.hp <= 0) next.result = "win";
  else if (hero.hp <= 0) next.result = "lose";
  next.round++;
  return next;
}

// ── Testhelfer ──────────────────────────────────────────────────────────────

/** mulberry32: kleiner Generator mit Seed. Reicht für reproduzierbare Läufe, nichts für Kryptografie. */
function seeded(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fester Wert knapp unter 1: kein Wurf "gelingt", also nie Crit. Damit sind die Zahlen von Hand nachrechenbar. */
const noLuck: Rng = () => 0.99;
const alwaysLucky: Rng = () => 0;

const HERO: Fighter = { name: "Hero", hp: 40, attack: 12, defense: 3, speed: 2, critChance: 10 };
const GOBLIN: Fighter = { name: "Goblin", hp: 20, attack: 8, defense: 2, speed: 1, critChance: 0 };

/** Ein ganzer Kampf ohne Tastatur: Aktionen der Reihe nach anwenden. */
function play(start: CombatState, actions: Action[], rng: Rng): CombatState {
  return actions.reduce((state, action) => resolveRound(state, action, rng), start);
}

// ── Tests ───────────────────────────────────────────────────────────────────

test("eine Runde mit exakten Zahlen: Held zuerst, dann Gegner", () => {
  const after = resolveRound(createCombat(HERO, GOBLIN), { kind: "attack" }, noLuck);
  assert.equal(after.enemy.hp, 20 - (12 - 2));
  assert.equal(after.hero.hp, 40 - (8 - 3));
  assert.deepEqual(after.log, ["Hero trifft für 10.", "Goblin trifft für 5."]);
});

test("resolveRound verändert weder den alten Zustand noch das Preset", () => {
  const before = createCombat(HERO, GOBLIN);
  const snapshot = structuredClone(before);
  resolveRound(before, { kind: "attack" }, noLuck);
  assert.deepEqual(before, snapshot);
  assert.equal(HERO.hp, 40);
});

test("ganzer Kampf als Liste von Aktionen", () => {
  const end = play(createCombat(HERO, GOBLIN), [{ kind: "flee" }, { kind: "attack" }, { kind: "attack" }], noLuck);
  assert.equal(end.result, "win");
  assert.equal(end.round, 4);
  // Flucht kostet 5, Runde 2 kostet 5, in Runde 3 stirbt der Goblin, bevor er zuschlägt.
  assert.equal(end.hero.hp, 30);
  assert.deepEqual(end.log, ["Hero trifft für 10."], "Log enthält nur die letzte Runde");
});

test("Crit lässt sich über rng erzwingen", () => {
  const after = resolveRound(createCombat(HERO, GOBLIN), { kind: "attack" }, alwaysLucky);
  assert.equal(after.enemy.hp, 20 - 15);
  assert.match(after.log[0]!, /CRIT/);
});

test("gleicher Seed, gleicher Verlauf; nach Kampfende ändert sich nichts mehr", () => {
  const actions: Action[] = Array.from({ length: 6 }, () => ({ kind: "attack" }));
  const first = play(createCombat(HERO, GOBLIN), actions, seeded(42));
  const second = play(createCombat(HERO, GOBLIN), actions, seeded(42));
  assert.deepEqual(first, second);
  assert.equal(first.result, "win");
  assert.equal(resolveRound(first, { kind: "attack" }, seeded(1)).enemy.hp, first.enemy.hp);
});

test("Sockel kommt nach dem Skalieren und wächst nicht mit", () => {
  assert.equal(scale(0, 0), STAT_FLOOR);
  assert.equal(scale(0, 14), STAT_FLOOR, "ein 0-Wert bleibt beim Sockel, egal wie hoch die Stufe ist");
  assert.equal(scale(100, 0), 100 + STAT_FLOOR);
  assert.ok(scale(100, 14) > scale(100, 7));
});

test("alle Anzeigen fragen dieselbe Sichtbarkeitstabelle", () => {
  assert.deepEqual(Object.keys(visibleStats(HERO)), ["name", "hp", "attack", "defense"]);
  assert.equal(visibleStats(HERO, true).speed, 2, "Auflösung am Ende zeigt auch Verstecktes");
});
