/*
 * Balancing als Daten-Tabellen: Gewichte, Seltenheiten, Preise, Platzhalter markiert
 *
 * Wozu:      Alle Zahlen, an denen man beim Balancing dreht, stehen gesammelt in wenigen Tabellen statt verstreut im
 *            Code. Formeln lesen die Tabellen, enthalten aber selbst keine Zahlen. So findet man jeden Wert sofort,
 *            und Tests können die Tabellen prüfen, ohne das Spiel zu starten.
 * Ablauf:    1. Tabellen: reine Daten ohne Importe von Spiellogik (Seltenheiten, Beute-Würfe, Preise, Schwierigkeit, Gegner).
 *            2. Seltenheit ist ein Index. Gewichte, Faktoren und Rückerstattungen sind Listen in derselben Reihenfolge.
 *            3. Vorläufige Werte tragen den Kommentar `// PH` (Platzhalter): `grep -n "// PH"` listet, was noch offen ist.
 *            4. Formeln: kleine reine Funktionen, die aus Tabellenwerten Spielwerte machen.
 *            5. Gewichtete Auswahl: über kumulierte Schwellen, der Zufall kommt von außen.
 *            6. Prüfungen: passen die Listenlängen, hat jede Stufe einen Gegner, sind die Summen sinnvoll?
 * Herkunft:  AoeGrinder: src/rollTables.ts, src/meta.ts (Z. 1-34, Tabelle META), src/formulas.ts,
 *            src/config.ts (nur CARD_RARITIES); eigenes Projekt (privat): PainInTextForm/daten/difficulty.ts,
 *            PainInTextForm/daten/enemys/templates.ts, PainInTextForm/logik/spawn.ts
 * Braucht:   nichts (geprüft mit Node 22 und TypeScript 6).
 * Starten:   node balancing-tabellen.ts
 * Geprüft:   ja, am 2026-11-16 mit node balancing-tabellen.ts und tsc --noEmit --strict
 */

// ====================================================================================================================
// Tabellen. In einem echten Projekt ein eigenes Modul, das NICHTS aus der Spiellogik importiert (kein Renderer, kein
// Spielzustand). Nur dann können Tests, Spielstand-Bereinigung und Werkzeuge es laden, ohne das halbe Spiel mitzuziehen,
// und es entsteht kein Import-Kreis.
// ====================================================================================================================

// Seltenheit: die Position in dieser Liste ist die Seltenheit (0 = häufigste). Überall sonst steht nur der Index.
const RARITIES = [
  { id: 'common',    mult: 0.5, weight: 30 },
  { id: 'uncommon',  mult: 1,   weight: 35 },
  { id: 'rare',      mult: 2,   weight: 20 },
  { id: 'epic',      mult: 3,   weight: 10 },
  { id: 'legendary', mult: 5,   weight: 5 },
] as const;

// Beute. Listen mit einem Wert je Seltenheit stehen in derselben Reihenfolge wie RARITIES.
const LOOT = {
  price: 120,                                   // PH
  inventoryMax: 25,                             // PH
  refund: [5, 10, 15, 25, 60],                  // Verkaufswert je Seltenheit
  elementChance: [0, 0.25, 0.5, 1, 1],          // Anteil der Gegenstände mit Element je Seltenheit
  // Grundwerte bei Faktor 1. Der tatsächliche Wert ist Grundwert * RARITIES[r].mult.
  values: { dmg: 0.03, crit: 0.02, cooldown: 0.03, hp: 0.05 },   // PH
} as const;

// Fortschritt zwischen den Runden.
const META = {
  price: { rare: 40, epic: 70, legendary: 200, perBuy: 1.15 },   // perBuy: jeder Kauf verteuert den nächsten um 15 %
  dust: { perLevel: 1, bonusAtTier3: 50 },                       // PH
} as const;

// Schwierigkeit ist ein Satz Multiplikatoren, kein `if (hard)` im Code. Eine neue Stufe ist eine neue Zeile.
interface Difficulty { name: string; enemyHp: number; enemyDmg: number; heroHp: number }
const DIFFICULTIES: readonly Difficulty[] = [
  { name: 'Easy',   enemyHp: 0.7, enemyDmg: 0.7, heroHp: 1.3 },
  { name: 'Normal', enemyHp: 1,   enemyDmg: 1,   heroHp: 1 },
  { name: 'Hard',   enemyHp: 1.4, enemyDmg: 1.3, heroHp: 0.8 },
];

// Gegner-Vorlagen. Unterschiede kommen aus den Grundwerten, nicht aus Sonderregeln. tierRange = wo er auftauchen darf.
interface Template { name: string; tierRange: readonly [number, number]; hp: number; atk: number; weight: number }
const TEMPLATES: readonly Template[] = [
  { name: 'Goblin',  tierRange: [0, 6],  hp: 20, atk: 6,  weight: 6 },
  { name: 'Shaman',  tierRange: [2, 9],  hp: 14, atk: 10, weight: 3 },
  { name: 'Brute',   tierRange: [5, 14], hp: 40, atk: 8,  weight: 3 },
  { name: 'Bomber',  tierRange: [8, 14], hp: 10, atk: 18, weight: 1 },   // PH
];

const SCALE = {
  base: 1.12,        // EINE Zahl für die ganze Kurve: 1.12^14 ist etwa 4,9-fach bis zur letzten Stufe
  statFloor: 5,      // Sockel, der NACH dem Skalieren dazukommt
  eliteMult: 1.35,
  maxTier: 14,
} as const;

// ====================================================================================================================
// Formeln. Getrennt von den Zahlen: hier steht nur, WIE gerechnet wird. Kommt eine Formel aus einem Regelwerk oder
// einer Spezifikation, gehört der Verweis auf den Abschnitt als Kommentar an die Funktion.
// ====================================================================================================================

/** Zufallsquelle wie Math.random: Zahl in [0, 1). Von außen übergeben, damit Tests feste Werte nehmen können. */
type Rng = () => number;

const rarityFactor = (rarity: number): number => RARITIES[rarity].mult;

/** Wert eines Gegenstands: Grundwert mal Seltenheits-Faktor. */
const itemValue = (stat: keyof typeof LOOT.values, rarity: number): number => LOOT.values[stat] * rarityFactor(rarity);

/** Preis des n-ten Kaufs (n ab 0), kaufmännisch gerundet. */
const shopPrice = (rarity: 'rare' | 'epic' | 'legendary', bought: number): number =>
  Math.round(META.price[rarity] * META.price.perBuy ** bought);

/**
 * Gegnerwert auf einer Stufe. Reihenfolge fest: Grundwert * Kurve * Faktoren, DANACH der Sockel.
 * Läge der Sockel vor dem Skalieren, wüchse er mit der Kurve und würde auf hohen Stufen alles überdecken.
 * Durch den Sockel steht außerdem kein Wert je auf 0.
 */
const scaleStat = (base: number, tier: number, factor = 1): number =>
  Math.round(base * SCALE.base ** tier * factor) + SCALE.statFloor;

/**
 * Gewichtete Auswahl über kumulierte Schwellen. Aus den Gewichten [30, 35, 20] werden die Schwellen [30, 65, 85];
 * ein Wurf in [0, 85) gehört zum ersten Eintrag, dessen Schwelle über ihm liegt.
 * Die Schwellen werden einmal gebaut, nicht bei jedem Wurf. Gewichte müssen nicht 100 ergeben.
 */
function weightedPicker<T>(items: readonly T[], weightOf: (item: T) => number): (rng: Rng) => T {
  if (items.length === 0) throw new Error('weightedPicker: leere Liste');
  const thresholds: number[] = [];
  let total = 0;
  for (const item of items) { total += Math.max(0, weightOf(item)); thresholds.push(total); }
  if (total <= 0) throw new Error('weightedPicker: Summe der Gewichte ist 0');
  return rng => {
    const roll = rng() * total;
    const i = thresholds.findIndex(t => roll < t);
    return items[i === -1 ? items.length - 1 : i];   // -1 nur bei rng() === 1 oder Rundungsfehlern am Rand
  };
}

const rollRarityEntry = weightedPicker(RARITIES, r => r.weight);
const rollRarity = (rng: Rng): number => RARITIES.indexOf(rollRarityEntry(rng));

/** Gegner für eine Stufe: nur Vorlagen, deren Bereich die Stufe enthält, gewichtet gezogen. */
function spawnEnemy(tier: number, diff: Difficulty, rng: Rng, elite = false): { name: string; hp: number; atk: number } {
  const fits = TEMPLATES.filter(t => tier >= t.tierRange[0] && tier <= t.tierRange[1]);
  const template = weightedPicker(fits.length ? fits : TEMPLATES, t => t.weight)(rng);
  const mult = elite ? SCALE.eliteMult : 1;
  return {
    name: template.name,
    hp: scaleStat(template.hp, tier, diff.enemyHp * mult),
    atk: scaleStat(template.atk, tier, diff.enemyDmg * mult),
  };
}

// ====================================================================================================================
// Prüfungen der Tabellen. Billig, laufen in jedem Testlauf und fangen den häufigsten Fehler: jemand ergänzt eine
// Seltenheit und vergisst eine der parallelen Listen.
// ====================================================================================================================

function tableProblems(): string[] {
  const problems: string[] = [];
  for (const [name, list] of Object.entries({ refund: LOOT.refund, elementChance: LOOT.elementChance })) {
    if (list.length !== RARITIES.length) problems.push(`LOOT.${name} hat ${list.length} Einträge, RARITIES hat ${RARITIES.length}`);
  }
  if (LOOT.elementChance.some(c => c < 0 || c > 1)) problems.push('LOOT.elementChance muss zwischen 0 und 1 liegen');
  for (let tier = 0; tier <= SCALE.maxTier; tier++) {
    if (!TEMPLATES.some(t => tier >= t.tierRange[0] && tier <= t.tierRange[1])) problems.push(`Stufe ${tier} hat keinen Gegner`);
  }
  for (const t of TEMPLATES) if (t.tierRange[0] > t.tierRange[1]) problems.push(`${t.name}: tierRange verkehrt herum`);
  return problems;
}

// ---- Demo ----------------------------------------------------------------------------------------------------------

function check(cond: boolean, msg: string): void { if (!cond) throw new Error(`Assertion: ${msg}`); }
const fixed = (...values: number[]): Rng => () => values.shift() ?? 0;

check(tableProblems().length === 0, `Tabellen stimmen: ${tableProblems().join('; ')}`);

// Schwellen: Gewichte 30, 35, 20, 10, 5 ergeben 30, 65, 85, 95, 100.
check(rollRarity(fixed(0)) === 0, 'Wurf 0 ist die häufigste Seltenheit');
check(rollRarity(fixed(0.299)) === 0 && rollRarity(fixed(0.30)) === 1, 'Grenze bei 30 von 100');
check(rollRarity(fixed(0.949)) === 3 && rollRarity(fixed(0.95)) === 4, 'Grenze bei 95 von 100');
check(rollRarity(fixed(0.999999)) === 4, 'oberes Ende');

// Verteilung mit echtem Zufall liegt nahe an den Gewichten.
const counts = RARITIES.map(() => 0);
for (let i = 0; i < 100_000; i++) counts[rollRarity(Math.random)]++;
RARITIES.forEach((r, i) => check(Math.abs(counts[i] / 1000 - r.weight) < 1.5, `${r.id}: etwa ${r.weight} %, gezogen ${counts[i] / 1000} %`));

// Formeln lesen nur Tabellen.
check(itemValue('dmg', 1) === 0.03 && itemValue('dmg', 4) === 0.15, 'Wert = Grundwert * Faktor der Seltenheit');
check(shopPrice('epic', 0) === 70 && shopPrice('epic', 2) === 93, 'jeder Kauf 15 % teurer: 70 * 1.15^2 = 92,6');

// Skalierung: Sockel nach der Kurve, nichts steht je auf 0.
check(scaleStat(20, 0) === 25 && scaleStat(0, 14) === 5, 'Stufe 0: Grundwert + Sockel; Grundwert 0 bleibt beim Sockel');
check(scaleStat(20, 14) === Math.round(20 * 1.12 ** 14) + 5, 'Stufe 14: etwa 4,9-fach, dann Sockel');

// Schwierigkeit und Elite sind nur Faktoren. Auf Stufe 0 passt allein der Goblin.
const [easy, normal, hard] = DIFFICULTIES;
const n = spawnEnemy(0, normal, fixed(0)), h = spawnEnemy(0, hard, fixed(0)), e = spawnEnemy(0, easy, fixed(0), true);
check(n.name === 'Goblin' && n.hp === 25 && h.hp === 33, 'Hard: 20 * 1.4 = 28, plus Sockel 5');
check(e.hp === Math.round(20 * 0.7 * 1.35) + 5, 'Easy + Elite: Faktoren multiplizieren sich');
// Stufe 8: Goblin (bis 6) fällt heraus, Shaman, Brute und Bomber bleiben mit Gewichten 3, 3, 1.
check(spawnEnemy(8, normal, fixed(0.99)).name === 'Bomber' && spawnEnemy(8, normal, fixed(0.5)).name === 'Brute', 'Auswahl nach Stufe und Gewicht');

check((() => { try { weightedPicker([], () => 1); return false; } catch { return true; } })(), 'leere Liste wird abgelehnt');

console.log(`OK: Balancing-Tabellen (Verteilung ${counts.map(c => (c / 1000).toFixed(1)).join(' / ')} %)`);
