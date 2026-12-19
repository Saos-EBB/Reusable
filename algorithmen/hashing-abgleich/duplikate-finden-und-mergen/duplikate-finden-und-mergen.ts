/*
 * Duplikate nach neu berechnetem Schlüssel gruppieren, Merge erst planen, dann ausführen
 * Wozu:      Im Bestand liegen Datensätze doppelt, weil sich die Regel für die ID geändert hat oder weil
 *            dieselbe Sache zweimal eingesammelt wurde. Dieses Muster findet die Gruppen, entscheidet nachvollziehbar,
 *            welcher Datensatz bleibt, und räumt erst dann auf. Finden und Planen ändern nichts.
 * Ablauf:    1. findDuplicates: Schlüssel für jeden Datensatz NEU berechnen (nicht die gespeicherte ID nehmen),
 *               danach gruppieren. Datensätze mit zu wenig Angaben überspringen.
 *            2. planMerge (reine Funktion): der neueste bleibt, übernimmt aber das älteste Erstdatum; alle anderen gehen.
 *            3. mergeGroups: Plan ausführen. Abhängige Dateien (hier: ein Anhang je Datensatz) über injizierte
 *               Operationen retten, dann den zusammengeführten Datensatz unter dem alten Datum SPEICHERN, erst danach
 *               die alten Stände löschen. Schlägt das Speichern fehl, ist noch nichts gelöscht.
 * Herkunft:  eigenes Projekt (privat): lib/duplicates.ts, scripts/find-duplicates.ts, scripts/routes/duplicates.ts,
 *            test/duplicates.test.ts
 * Braucht:   nichts (geprüft mit node v22, tsc 6)
 * Starten:   node duplikate-finden-und-mergen.ts
 * Geprüft:   ja, am 2026-11-15 mit node duplikate-finden-und-mergen.ts und tsc --noEmit --strict;
 *            Reihenfolge speichern-dann-löschen und Fehlerfall (save wirft) am 2026-11-25
 */
import assert from "node:assert/strict";

export interface Item {
  id: string; // gespeicherte ID; kann aus einer älteren Fassung der Schlüsselregel stammen
  title: string;
  company: string;
  firstSeen: string; // ISO-Zeitstempel; ISO-Strings sortieren als Text richtig
  updatedAt: string;
}

/** Aktuelle Schlüsselregel (hier bewusst simpel; ausführlich im Eintrag stabile-id-per-hash). */
export function keyOf(item: Pick<Item, "title" | "company">): string {
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return JSON.stringify([norm(item.title), norm(item.company)]);
}

export interface DuplicateGroup {
  key: string;
  items: Item[]; // aufsteigend nach firstSeen
}

/** Reine Leseoperation. Gruppiert nach keyOf(item) statt item.id: Datensätze, die VOR einer Änderung der
 *  Schlüsselregel gespeichert wurden, tragen noch die alte ID und würden über item.id nie zusammenfinden. */
export function findDuplicates(items: Item[]): DuplicateGroup[] {
  const byKey = new Map<string, Item[]>();
  for (const item of items) {
    // Fehlt ein Schlüsselfeld, trägt der Schlüssel zu wenig: zwei verschiedene "Entwickler" ohne Firma würden
    // verschmolzen. Ein Merge löscht Daten, ein übersehenes Duplikat nicht. Im Zweifel also nicht mergen.
    if (!item.company.trim() || !item.title.trim()) continue;
    const key = keyOf(item);
    const group = byKey.get(key);
    if (group) group.push(item);
    else byKey.set(key, [item]);
  }
  return [...byKey]
    .filter(([, group]) => group.length > 1)
    .map(([key, group]) => ({ key, items: group.sort((a, b) => a.firstSeen.localeCompare(b.firstSeen)) }));
}

export interface MergePlan {
  keep: Item;
  firstSeen: string;
  remove: Item[];
}

/** Rein funktional: entscheidet nur. So lässt sich der Plan anzeigen ("Probelauf") und ohne Dateisystem testen.
 *  Der neueste Datensatz bleibt (frischester Inhalt), das Erstdatum kommt vom ältesten, damit "seit wann bekannt"
 *  beim Merge nicht verloren geht. */
export function planMerge(group: DuplicateGroup): MergePlan {
  const oldest = group.items[0]!;
  const newest = group.items[group.items.length - 1]!;
  return {
    keep: newest,
    firstSeen: oldest.firstSeen,
    // Objektidentität (!==) statt Vergleich der id: wurde dieselbe Sache zweimal eingesammelt, tragen BEIDE
    // Datensätze dieselbe id. Ein Filter über die id ließe dann nichts zum Löschen übrig.
    remove: group.items.filter((item) => item !== newest),
  };
}

export interface Storage {
  save(item: Item): Promise<void>;
  /** Löscht genau diesen gespeicherten Stand (hier: die Datei, deren Name aus firstSeen + id entsteht).
   *  mergeGroups verlässt sich darauf: gleiche id + gleiches firstSeen = dieselbe Datei. */
  delete(item: Item): Promise<void>;
}

/** Der Anhang liegt nicht im Datensatz, sondern als eigene Datei. Wie man ihn findet und umhängt, weiß der
 *  Aufrufer; hier kommen nur zwei Funktionen herein. Damit läuft der Ablauf im Test gegen Attrappen. */
export interface AttachmentOps {
  find(item: Item): Promise<string | null>;
  carry(from: string, to: Item): Promise<void>;
}

export async function mergeGroups(
  groups: DuplicateGroup[],
  storage: Storage,
  attachments: AttachmentOps,
  now: () => Date = () => new Date(), // Uhr injiziert, damit Tests ein festes Datum prüfen können
): Promise<number> {
  for (const group of groups) {
    const plan = planMerge(group);
    // Hat der behaltene Datensatz keinen Anhang, den des JÜNGSTEN entfernten übernehmen (remove ist aufsteigend
    // sortiert, darum rückwärts). Das muss VOR dem Löschen passieren.
    if (!(await attachments.find(plan.keep))) {
      for (const twin of [...plan.remove].reverse()) {
        const found = await attachments.find(twin);
        if (!found) continue;
        await attachments.carry(found, plan.keep);
        break;
      }
    }
    // ERST speichern, DANN löschen: wirft save (Platte voll, Absturz), sind alle alten Stände noch da. In der
    // umgekehrten Reihenfolge wäre bei einem Fehler der ganze Gruppenbestand weg.
    const merged: Item = { ...plan.keep, firstSeen: plan.firstSeen, updatedAt: now().toISOString() };
    await storage.save(merged);
    // Alte Stände exakt löschen, NICHT "update": der Dateiname hängt vom Datum ab, ein geändertes firstSeen
    // schriebe eine neue Datei und ließe die alte als Leiche liegen. Ausnahme: hat ein alter Stand denselben
    // Namen (gleiche id UND gleiches firstSeen) wie der neue, hat save ihn schon überschrieben; löschen würde
    // dann den neuen Datensatz entfernen.
    for (const old of [...plan.remove, plan.keep]) {
      if (old.id === merged.id && old.firstSeen === merged.firstSeen) continue;
      await storage.delete(old);
    }
  }
  return groups.length;
}

// ---- Demo ----
/** Attrappe: "Dateien" in einer Map, Dateiname aus Datum + id wie im echten Speicher. */
class MemoryStorage implements Storage {
  files = new Map<string, Item>();
  static fileName = (item: Item) => `${item.firstSeen.slice(0, 10)}_${item.id}.json`;
  async save(item: Item) {
    this.files.set(MemoryStorage.fileName(item), item);
  }
  async delete(item: Item) {
    this.files.delete(MemoryStorage.fileName(item));
  }
}

const item = (id: string, title: string, company: string, day: string): Item => ({
  id, title, company, firstSeen: `2026-07-${day}T08:00:00.000Z`, updatedAt: `2026-07-${day}T08:00:00.000Z`,
});

// In einer Funktion statt auf oberster Ebene: Top-Level-await geht nur in ES-Modulen, und ob eine .ts-Datei als
// solches gilt, hängt von der package.json daneben ab.
async function demo(): Promise<void> {
  const a = item("old-rule-1", "Junior Developer (m/w/d)", "Test GmbH", "01"); // ID nach alter Regel
  const b = item("new-rule-9", "JUNIOR DEVELOPER – m/w/d", "Test GmbH", "05"); // gleiche Stelle, andere ID
  const c = item("new-rule-9", "Junior Developer (m/w/d)", "Test GmbH", "03"); // erneut eingesammelt: gleiche ID wie b
  const other = item("x", "Senior Developer", "Test GmbH", "02");
  const noCompany1 = item("y", "Developer", "", "01");
  const noCompany2 = item("z", "Developer", " ", "02");

  const groups = findDuplicates([b, other, a, noCompany1, c, noCompany2]);
  assert.equal(groups.length, 1); // die beiden ohne Firma bilden KEINE Gruppe
  assert.deepEqual(groups[0]!.items, [a, c, b]); // aufsteigend nach firstSeen

  const plan = planMerge(groups[0]!);
  assert.equal(plan.keep, b);
  assert.equal(plan.firstSeen, a.firstSeen);
  assert.deepEqual(plan.remove, [a, c]); // c hat dieselbe id wie b und wird trotzdem entfernt

  const storage = new MemoryStorage();
  for (const it of [a, b, c, other]) await storage.save(it);
  const notes = new Map<Item, string>([[a, "note-a.md"], [c, "note-c.md"]]); // b hat keinen Anhang
  const carried: string[] = [];
  const ops: AttachmentOps = {
    find: async (it) => notes.get(it) ?? null,
    carry: async (from, to) => { carried.push(`${from} -> ${to.id}`); },
  };

  const merged = await mergeGroups(groups, storage, ops, () => new Date("2026-08-01T00:00:00Z"));
  assert.equal(merged, 1);
  assert.deepEqual(carried, ["note-c.md -> new-rule-9"]); // vom jüngsten Zwilling mit Anhang, nicht vom ältesten
  assert.deepEqual([...storage.files.keys()].sort(), ["2026-07-01_new-rule-9.json", "2026-07-02_x.json"]); // keine Leiche vom 05.
  const kept = storage.files.get("2026-07-01_new-rule-9.json")!;
  assert.equal(kept.title, b.title); // Inhalt vom neuesten
  assert.equal(kept.firstSeen, a.firstSeen); // Erstdatum vom ältesten
  assert.equal(kept.updatedAt, "2026-08-01T00:00:00.000Z");

  // Fehlerfall: save wirft (Platte voll). Nichts darf gelöscht sein, die Datensätze bleiben alle da.
  const broken = new MemoryStorage();
  for (const it of [a, b, c, other]) await broken.save(it);
  const before = [...broken.files.keys()].sort();
  const failing: Storage = { save: async () => { throw new Error("Platte voll"); }, delete: (it) => broken.delete(it) };
  await assert.rejects(mergeGroups(groups, failing, ops), /Platte voll/);
  assert.deepEqual([...broken.files.keys()].sort(), before);

  // Gleicher Dateiname: der behaltene Stand hat schon das älteste Datum. Nichts darf versehentlich gelöscht werden.
  const d = item("same", "Dev", "Co", "01");
  const e = item("same", "DEV", "Co", "01");
  const sameName = new MemoryStorage();
  await sameName.save(d);
  await mergeGroups(findDuplicates([d, e]), sameName, { find: async () => null, carry: async () => {} }, () => new Date("2026-08-01T00:00:00Z"));
  assert.deepEqual([...sameName.files.keys()], ["2026-07-01_same.json"]);

  console.log("ok");
}

demo().catch((err) => {
  console.error(err);
  process.exit(1);
});
