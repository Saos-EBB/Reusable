/*
 * Gewichteter Ablaufplan: Smooth Weighted Round-Robin (TypeScript-Fassung)
 *
 * Wozu:      Mehrere Ziele (Endpunkte im Lasttest, Server, Job-Arten) sollen in festen Anteilen
 *            drankommen, z. B. 70/20/10, aber gleichmäßig verstreut statt in Blöcken und ohne Zufall.
 * Ablauf:    1. Gewichte je Ziel bestimmen (je Key oder je Gruppe, Gruppenanteil gleich aufgeteilt).
 *            2. Ziele mit Gewicht 0 entfernen. Sind alle Gewichte gleich: einfaches Reihum, fertig.
 *            3. Sonst pro Slot: zu JEDEM Zähler sein Gewicht addieren, das Ziel mit dem größten Zähler
 *               gewinnt den Slot, sein Zähler wird um die GewichtsSUMME verringert.
 *            4. Den Plan (Liste von Indizes) zyklisch abarbeiten.
 * Herkunft:  loadtest: engine/cpp/src/endpoints.cpp (apply_weights, build_schedule; C++-Original)
 * Braucht:   nichts (geprüft mit Node 22, tsc 6).
 * Starten:   node smooth-weighted-round-robin.ts
 * Geprüft:   ja, am 2026-11-15 mit node smooth-weighted-round-robin.ts und tsc --noEmit --strict
 */

// Die Summe aller Zähler ist nach jedem Slot wieder 0. Wer gerade dran war, fällt weit zurück; ein
// schweres Ziel holt schneller wieder auf. Nach sum(weights) Slots wiederholt sich das Muster.
// Gewichte als GANZE Zahlen übergeben: mit Kommazahlen sammeln sich über tausende Slots Rundungsreste.
function buildSchedule(weights: readonly number[], length: number): number[] {
  if (weights.length === 0) return [];
  // Abkürzung: Alle gleich schwer heißt schlichtes Reihum, ein Durchgang genügt als Plan.
  if (weights.every((w) => w === weights[0])) return weights.map((_, i) => i);

  const total = weights.reduce((a, b) => a + b, 0);
  const current = weights.map(() => 0);
  const schedule: number[] = [];
  for (let slot = 0; slot < length; slot++) {
    let best = 0;
    for (let i = 0; i < weights.length; i++) {
      current[i]! += weights[i]!;
      // Striktes ">": bei Gleichstand gewinnt der kleinere Index, der Plan ist damit eindeutig.
      if (current[i]! > current[best]!) best = i;
    }
    current[best]! -= total;
    schedule.push(best);
  }
  return schedule;
}

interface Endpoint {
  key: string;
  group: string;
  sendable?: boolean; // false z. B. wenn ein Platzhalter im Pfad nicht gefüllt werden kann
}

interface WeightRules {
  byKey: Record<string, number>; // gilt genau für diesen Endpunkt
  byGroup: Record<string, number>; // wird auf die Endpunkte der Gruppe aufgeteilt
  rest: number; // für Gruppen ohne eigene Zeile (0 = fällt weg)
}

function resolveWeights(endpoints: readonly Endpoint[], rules: WeightRules): { key: string; weight: number }[] {
  // Nicht sendbare ZUERST entfernen: nur so geht ihr Gruppenanteil an die übrigen der Gruppe.
  const usable = endpoints.filter((ep) => ep.sendable !== false);

  // Nur Mitglieder OHNE eigenen Key-Anteil teilen sich den Gruppenanteil.
  const groupSize = new Map<string, number>();
  for (const ep of usable) {
    if (!(ep.key in rules.byKey)) groupSize.set(ep.group, (groupSize.get(ep.group) ?? 0) + 1);
  }

  return usable
    .map((ep) => {
      const own = rules.byKey[ep.key];
      const share = rules.byGroup[ep.group] ?? rules.rest;
      // Math.floor hält die Gewichte ganzzahlig; Gewichte fein genug wählen (z. B. Promille).
      return { key: ep.key, weight: own ?? Math.floor(share / groupSize.get(ep.group)!) };
    })
    .filter((ep) => ep.weight > 0);
}

// --- Demo ---
function check(condition: boolean, what: string): void {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}

// Das klassische Beispiel 5:1:1. Geblockt wäre es "aaaaabc".
const pattern = buildSchedule([5, 1, 1], 7).map((i) => 'abc'[i]).join('');
console.log(pattern);
check(pattern === 'aabacaa', '5:1:1 ergibt aabacaa');
check(buildSchedule([3, 3, 3], 10000).join() === '0,1,2', 'gleiche Gewichte: Reihum');
check(buildSchedule([], 10).length === 0, 'keine Ziele');

// Anteile stimmen exakt, wenn die Planlänge ein Vielfaches der Gewichtssumme ist.
const schedule = buildSchedule([70, 20, 10], 10000);
const counts = [0, 0, 0];
for (const i of schedule) counts[i]!++;
check(counts.join() === '7000,2000,1000', 'Anteile 70/20/10');
check(schedule.every((v, s) => !(v === 2 && schedule[s - 1] === 2)), 'das seltene Ziel kommt nie doppelt hintereinander');

const resolved = resolveWeights(
  [
    { key: 'chat_list', group: 'chat' },
    { key: 'chat_read', group: 'chat' },
    { key: 'chat_send', group: 'chat' },
    { key: 'chat_export', group: 'chat', sendable: false },
    { key: 'profile_view', group: 'profile' },
    { key: 'admin_stats', group: 'admin' },
  ],
  { byKey: { chat_send: 200 }, byGroup: { chat: 300, profile: 500 }, rest: 0 }, // Promille
);
const summary = resolved.map((ep) => `${ep.key}=${ep.weight}`).join(' ');
console.log(summary);
check(summary === 'chat_list=150 chat_read=150 chat_send=200 profile_view=500', 'Gewichte aufgelöst');

// Benutzung: Plan einmal bauen, dann zyklisch lesen.
const plan = buildSchedule(resolved.map((ep) => ep.weight), 1000);
let cursor = 0;
const nextKey = (): string => resolved[plan[cursor++ % plan.length]!]!.key;
const firstTen = Array.from({ length: 10 }, nextKey);
check(firstTen.filter((k) => k === 'profile_view').length === 5, 'die Hälfte der ersten zehn geht an profile_view');
console.log('ok');
