/*
 * Zwei Datenstände zusammenführen: nur ergänzen, Konflikte melden statt entscheiden
 * Wozu:      Ein Bestand (hier: ein Lebenslauf-Profil) bekommt einen zweiten Import, etwa aus einem neueren
 *            Dokument. Der Import darf nur hinzufügen oder anreichern. Wo beide Seiten etwas Verschiedenes
 *            behaupten, entscheidet nicht der Code: der bestehende Wert bleibt, der Widerspruch geht als
 *            Konflikt an die Oberfläche. Falsch geraten stünde sonst eine falsche Angabe im Profil.
 * Ablauf:    1. Für jeden neuen Eintrag den passenden bestehenden suchen (normalisierter Name, bei Zeiträumen
 *               zusätzlich Überlappung).
 *            2. Kein Treffer: anhängen (bei ID-Kollision neue ID vergeben).
 *            3. Treffer: Feld für Feld zusammenführen. Leer + Wert = Wert. Gleich = bleibt. Verschieden = Konflikt
 *               melden, bestehender Wert bleibt. Listen werden vereinigt.
 *            4. Ergebnis: neuer Bestand, Konfliktliste, Zähler. Der alte Bestand wird nicht verändert.
 * Herkunft:  eigenes Projekt (privat): profile/merge.ts, test/merge.test.ts
 * Braucht:   node:crypto für randomUUID (geprüft mit node v22, tsc 6)
 * Starten:   node verlustfreier-merge-mit-konflikten.ts
 * Geprüft:   ja, am 2026-11-15 mit node verlustfreier-merge-mit-konflikten.ts und tsc --noEmit --strict
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export interface Conflict {
  id: string;
  label: string; // lesbar, damit die Oberfläche zeigen kann, welcher Eintrag gemeint ist
  field: string;
  existing: string;
  incoming: string;
}

// ---- Bausteine ----
/** "ACME GmbH" und "Acme-GmbH " sind derselbe Name: klein, ohne Diakritika, nur Buchstaben und Ziffern. */
export function normalizeName(value: string): string {
  return value.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, "");
}

// Kurzformen, die Leute wirklich schreiben. Absichtlich klein gehalten: eine lange Liste fängt an, Dinge
// zusammenzulegen, die sich nur ähnlich sehen.
const SKILL_ALIASES: Readonly<Record<string, string>> = { js: "javascript", ts: "typescript", postgres: "postgresql", k8s: "kubernetes" };

export function normalizeSkill(name: string): string {
  const key = normalizeName(name);
  return SKILL_ALIASES[key] ?? key;
}

/** Monate seit dem Jahr 0. Damit lassen sich "2021" und "2021-03" miteinander vergleichen: ein bloßes Jahr
 *  steht als Anfang für Januar und als Ende für Dezember. */
function toMonth(point: string, asEnd: boolean): number {
  const [year, month] = point.split("-");
  if (month === undefined) return Number(year) * 12 + (asEnd ? 11 : 0);
  return Number(year) * 12 + Number(month) - 1;
}

interface Period {
  from: string;
  to: string | null; // null = läuft noch
}

export function periodsOverlap(a: Period, b: Period): boolean {
  const end = (p: Period) => (p.to === null ? Infinity : toMonth(p.to, true));
  return toMonth(a.from, false) <= end(b) && toMonth(b.from, false) <= end(a);
}

/** Vereinigt zwei Listen; die Schreibweise des ersten Vorkommens bleibt ("TypeScript" vor "typescript"). */
function union(a: readonly string[], b: readonly string[]): string[] {
  const seen = new Map<string, string>();
  for (const value of [...a, ...b]) {
    const key = normalizeName(value);
    if (key !== "" && !seen.has(key)) seen.set(key, value);
  }
  return [...seen.values()];
}

interface ConflictSink {
  conflicts: Conflict[];
  id: string;
  label: string;
}

/** Das Herz des Musters. Übernimmt den neuen Wert nur, wo vorher nichts stand. Zwei verschiedene gefüllte
 *  Werte sind ein Konflikt; der bestehende bleibt, bis ein Mensch entscheidet.
 *  Achtung: null zählt als "leer". Ein Feld, in dem null eine eigene Aussage ist (to = null heißt "läuft noch"),
 *  wird deshalb von einem Enddatum aus dem Import gefüllt. Das ist hier gewollt. */
function mergeField<T extends string | null | undefined>(sink: ConflictSink, field: string, existing: T, incoming: T): T {
  const isEmpty = (v: T) => v === undefined || v === null || v === "";
  if (isEmpty(existing)) return isEmpty(incoming) ? existing : incoming;
  if (isEmpty(incoming) || existing === incoming) return existing;
  sink.conflicts.push({ id: sink.id, label: sink.label, field, existing: String(existing), incoming: String(incoming) });
  return existing;
}

/** Allgemeiner Listen-Merge. Was "derselbe Eintrag" heißt und wie zwei Einträge verschmelzen, kommt als
 *  Funktion herein; der Ablauf (suchen, anhängen oder verschmelzen, zählen) ist für alle Arten gleich. */
function mergeList<T extends { id: string }>(
  existing: readonly T[],
  incoming: readonly T[],
  matches: (a: T, b: T) => boolean,
  label: (entry: T) => string,
  merge: (existing: T, incoming: T, sink: ConflictSink) => T,
  conflicts: Conflict[],
): { list: T[]; added: number; merged: number } {
  const list = [...existing]; // Kopie: der übergebene Bestand bleibt unverändert
  const usedIds = new Set(list.map((e) => e.id));
  let added = 0;
  let merged = 0;
  for (const candidate of incoming) {
    const index = list.findIndex((e) => matches(e, candidate));
    if (index === -1) {
      // Zwei Einträge mit derselben ID: beim nächsten Zugriff über die ID wäre einer still verschwunden.
      const id = usedIds.has(candidate.id) ? randomUUID() : candidate.id;
      usedIds.add(id);
      list.push({ ...candidate, id });
      added++;
    } else {
      const current = list[index]!;
      list[index] = merge(current, candidate, { conflicts, id: current.id, label: label(current) });
      merged++;
    }
  }
  return { list, added, merged };
}

// ---- Anwendung auf zwei Arten von Einträgen ----
export interface Experience extends Period {
  id: string;
  company: string;
  position: string;
  technologies: string[];
  confirmedAt: string | null; // vom Menschen bestätigt?
}

const LEVELS = ["basic", "good", "expert"] as const;
export interface Skill {
  id: string;
  name: string;
  level?: (typeof LEVELS)[number];
}

const rank = (level: Skill["level"]) => (level === undefined ? -1 : LEVELS.indexOf(level));

export interface Profile {
  experience: Experience[];
  skills: Skill[];
}

export function mergeProfile(base: Profile, incoming: Partial<Profile>) {
  const conflicts: Conflict[] = [];
  const experience = mergeList(
    base.experience,
    incoming.experience ?? [],
    // Name allein reicht nicht: wer zweimal bei derselben Firma war, hat zwei Einträge. Erst Name UND
    // überlappender Zeitraum heißt "dieselbe Station".
    (a, b) => normalizeName(a.company) === normalizeName(b.company) && periodsOverlap(a, b),
    (e) => `${e.company}, ${e.position}`,
    (old, neu, sink) => ({
      ...old,
      position: mergeField(sink, "position", old.position, neu.position),
      to: mergeField(sink, "to", old.to, neu.to),
      technologies: union(old.technologies, neu.technologies),
      // Bestätigt schlägt unbestätigt; sonst bleibt, was da war.
      confirmedAt: old.confirmedAt ?? neu.confirmedAt,
    }),
    conflicts,
  );
  const skills = mergeList(
    base.skills,
    incoming.skills ?? [],
    (a, b) => normalizeSkill(a.name) === normalizeSkill(b.name),
    (s) => s.name,
    // Beim Niveau gewinnt das höhere OHNE Konflikt: zwei Belege für dieselbe Fähigkeit widersprechen sich
    // nicht. Nicht jedes Feld braucht dieselbe Regel; welche gilt, ist eine fachliche Entscheidung je Feld.
    (old, neu) => ({ ...old, level: rank(neu.level) > rank(old.level) ? neu.level : old.level }),
    conflicts,
  );
  return {
    profile: { experience: experience.list, skills: skills.list },
    conflicts,
    added: { experience: experience.added, skills: skills.added },
    merged: { experience: experience.merged, skills: skills.merged },
  };
}

// ---- Demo ----
assert.equal(periodsOverlap({ from: "2020", to: "2021" }, { from: "2021-12", to: null }), true); // "2021" endet im Dezember
assert.equal(periodsOverlap({ from: "2020", to: "2021-06" }, { from: "2021-07", to: null }), false);

const base: Profile = {
  experience: [{ id: "e1", company: "Acme GmbH", from: "2020", to: null, position: "Developer", technologies: ["TypeScript"], confirmedAt: null }],
  skills: [{ id: "s1", name: "JS", level: "basic" }],
};
const snapshot = structuredClone(base);

const result = mergeProfile(base, {
  experience: [
    // dieselbe Station, anders geschrieben: füllt "to", widerspricht bei "position", bringt eine Technologie mit
    { id: "x1", company: "ACME-GmbH", from: "2021-03", to: "2022-06", position: "Senior Developer", technologies: ["typescript", "Docker"], confirmedAt: "2026-01-01" },
    // gleiche Firma, aber Jahre früher: eigene Station. Ihre ID kollidiert mit der bestehenden.
    { id: "e1", company: "Acme GmbH", from: "2015", to: "2016", position: "Intern", technologies: [], confirmedAt: null },
  ],
  skills: [{ id: "x2", name: "JavaScript", level: "expert" }, { id: "x3", name: "Rust" }],
});

assert.deepEqual(base, snapshot); // der alte Bestand ist unverändert
assert.deepEqual(result.added, { experience: 1, skills: 1 });
assert.deepEqual(result.merged, { experience: 1, skills: 1 });

const station = result.profile.experience[0]!;
assert.equal(station.to, "2022-06"); // Lücke gefüllt
assert.equal(station.position, "Developer"); // bestehender Wert bleibt ...
assert.deepEqual(result.conflicts, [ // ... und der Widerspruch wird gemeldet
  { id: "e1", label: "Acme GmbH, Developer", field: "position", existing: "Developer", incoming: "Senior Developer" },
]);
assert.deepEqual(station.technologies, ["TypeScript", "Docker"]);
assert.equal(station.confirmedAt, "2026-01-01");

const intern = result.profile.experience[1]!;
assert.equal(intern.position, "Intern");
assert.notEqual(intern.id, "e1"); // kollidierende ID wurde ersetzt

assert.deepEqual(result.profile.skills.map((s) => [s.name, s.level]), [["JS", "expert"], ["Rust", undefined]]);
console.log("ok");
