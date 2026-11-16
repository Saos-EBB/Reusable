/*
 * Spielstand laden: Schritt für Schritt säubern, kaputten Stand sichern, Schema-Version für Migrationen
 *
 * Wozu:      Ein Spielstand im localStorage lebt jahrelang und wurde von alten Programmversionen geschrieben. Beim Laden
 *            darf weder ein einzelnes kaputtes Feld den ganzen Stand kosten noch ein unlesbarer Stand still durch einen
 *            leeren ersetzt werden.
 * Ablauf:    1. Rohtext lesen und parsen. Ist er kein JSON-Objekt: Rohtext unter einem Backup-Key sichern, mit Standard starten.
 *            2. Standardwerte und Gespeichertes mischen (neue Felder bekommen so ihren Standard).
 *            3. Säubern in einzelnen Schritten, jeder mit try/catch: schlägt einer fehl, fällt nur SEIN Feld auf Standard.
 *            4. Umbenannte IDs über Ersetzungstabellen auf die heutigen Namen bringen.
 *            5. Doppelte IDs neu vergeben; Verweise (angelegtes Teil) vorher merken und danach neu setzen.
 *            6. Migrationen ausführen, deren Nummer über der Schema-Version des Stands liegt, dann die Version setzen.
 *            7. Speichern verweigern, wenn ein nötiges Backup nicht geschrieben werden konnte.
 * Herkunft:  AoeGrinder: src/meta.ts (backupMeta, load, cleanWeapon), src/metaNormalize.ts, src/storage.ts
 * Braucht:   nichts. Im Browser ist der Speicher `localStorage`, die Demo benutzt einen Nachbau im Arbeitsspeicher.
 * Starten:   node spielstand-saeubern-backup-schema.ts
 * Geprüft:   ja, am 2026-11-16 mit node v22 (Demo mit Assertions) und tsc --noEmit --strict
 */

// ---------- Speicherzugriff: darf fehlschlagen (privater Modus, Speicher voll, gesperrt) ----------
// Nur die vier Methoden, die gebraucht werden; `localStorage` erfüllt diese Schnittstelle.
type KeyValueStore = { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void; key(i: number): string | null; readonly length: number };

// Keys sind gespeicherte Spielerdaten: NIE umbenennen, sonst ist der Stand weg. Version im Namen (v1) für den Notfall.
const KEYS = { save: 'demo.save.v1', backupPrefix: 'demo.save.v1.backup-' } as const;
const MAX_BACKUPS = 3;

class Storage {
  store: KeyValueStore;
  constructor(store: KeyValueStore) { this.store = store; }
  read(key: string): string | null { try { return this.store.getItem(key); } catch { return null; } }
  // Schreiben meldet Erfolg zurück, statt zu werfen: der Aufrufer entscheidet, ob das schlimm ist.
  write(key: string, value: string): boolean { try { this.store.setItem(key, value); return true; } catch { return false; } }
  remove(key: string) { try { this.store.removeItem(key); } catch { /* kein Speicher */ } }
  keysWith(prefix: string): string[] {
    try {
      const keys: string[] = [];
      for (let i = 0; i < this.store.length; i++) { const k = this.store.key(i); if (k?.startsWith(prefix)) keys.push(k); }
      return keys.sort();   // ISO-Zeit im Key: alphabetisch sortiert = zeitlich sortiert
    } catch { return []; }
  }
}

// ---------- Der Stand ----------
type Item = { id: number; kind: string; element: string };
type Save = { schema: number; coins: number; items: Item[]; equipped: number | null; nextId: number; stats: { kills: number } };

// Als Funktion, nicht als Konstante: jeder Aufruf liefert frische Arrays, sonst teilen sich zwei Stände dieselbe Liste.
const defaults = (): Save => ({ schema: 0, coins: 0, items: [], equipped: null, nextId: 0, stats: { kills: 0 } });

const KINDS = new Set(['staff', 'sword', 'bow']);
const ELEMENTS = new Set(['none', 'frost', 'fire', 'plague', 'arcane']);
// Umbenannte IDs: alte Namen bleiben in alten Ständen stehen. Die Tabelle bildet sie auf die heutigen ab,
// statt sie als "unbekannt" zu verwerfen. Einträge hier nie löschen: irgendwo liegt noch ein Stand von damals.
const ELEMENT_REPLACE: Record<string, string> = { poison: 'plague', void: 'arcane', blood: 'plague' };

// Ganze Zahl >= 0; NaN, Infinity, Texte und Negatives werden 0.
const count = (v: unknown) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n > 0 ? n : 0; };

// Säubert EIN Item an Ort und Stelle. Wirft, wenn es nicht zu retten ist (dann fliegt nur dieses Item raus).
function cleanItem(raw: any): void {
  if (!raw || typeof raw !== 'object') throw new TypeError('Item ist kein Objekt');
  if (!KINDS.has(raw.kind)) raw.kind = 'staff';                       // unbekannt -> Rückfalltyp, nicht löschen
  raw.element = ELEMENT_REPLACE[raw.element] ?? raw.element;
  if (!ELEMENTS.has(raw.element)) raw.element = 'none';
}

// Schema-Version: fehlt = 0 (Stand aus der Zeit vor dem Feld). Migration N läuft nur, wenn der Stand unter N liegt.
const SCHEMA = 2;
const schemaOf = (m: unknown): number => { const v = (m as { schema?: unknown } | null)?.schema; return Number.isInteger(v) && (v as number) >= 0 ? (v as number) : 0; };
const MIGRATIONS: { to: number; run: (m: any) => void }[] = [
  // 1: früher hieß das Feld `gold`. Nur übernehmen, wenn `coins` noch fehlt, damit die Migration wiederholbar ist.
  { to: 1, run: m => { if (m.gold !== undefined && !m.coins) m.coins = m.gold; delete m.gold; } },
  // 2: Münzen wurden früher in Zehnteln gespeichert. So etwas darf genau EINMAL laufen: dafür ist die Versionsnummer da.
  { to: 2, run: m => { m.coins = Math.floor(count(m.coins) / 10); } },
];

type Warn = (msg: string) => void;

// Ein Schritt: schlägt er fehl, fällt nur sein Feld auf Standard. `onFail` meldet es (Backup, Konsole).
function step(name: string, fn: () => void, reset: () => void, onFail: Warn) {
  try { fn(); } catch (e) { onFail(`Säubern "${name}" fehlgeschlagen, Feld auf Standard: ${(e as Error).message}`); reset(); }
}

// EINE Säuberung für alles, was von außen kommt: Laden aus dem Speicher UND Import eines Spielstand-Codes.
// Jeder Schritt ist wiederholbar: normalize(normalize(x)) ergibt dasselbe wie normalize(x). Nur deshalb darf man
// sie gefahrlos mehrfach aufrufen (z. B. früh beim Modulstart und noch einmal, wenn alle Daten-Tabellen geladen sind).
export function normalize(m: any, onFail: Warn = () => {}): Save {
  // Migrationen zuerst: sie bringen alte Feldnamen und Einheiten auf den heutigen Stand, die Schritte danach prüfen den.
  const from = schemaOf(m);
  for (const mig of MIGRATIONS) if (from < mig.to) step(`migration ${mig.to}`, () => mig.run(m), () => {}, onFail);

  step('coins', () => { m.coins = count(m.coins); }, () => { m.coins = 0; }, onFail);
  step('stats', () => { m.stats = { kills: count(m.stats?.kills) }; }, () => { m.stats = { kills: 0 }; }, onFail);

  if (!Array.isArray(m.items)) { if (m.items !== undefined) onFail('items ist keine Liste'); m.items = []; }
  // Rückwärts, weil splice die Indizes dahinter verschiebt. An Ort und Stelle: die Liste selbst bleibt dasselbe Objekt.
  for (let i = m.items.length - 1; i >= 0; i--) step(`items[${i}]`, () => cleanItem(m.items[i]), () => m.items.splice(i, 1), onFail);

  // Doppelte oder fehlende IDs (alter Stand ohne Zähler, zusammenkopierte Stände): neu vergeben.
  // Vorher merken, WELCHES Objekt angelegt ist, und den Verweis danach auf dessen neue ID stellen.
  // Ohne das zeigt `equipped` nach dem Neu-Vergeben ins Leere oder auf das falsche Teil.
  m.nextId = count(m.nextId);
  const equippedItem = m.items.find((it: Item) => it.id === m.equipped);
  const seen = new Set<number>();
  for (const it of m.items as Item[]) {
    if (!Number.isInteger(it.id) || it.id <= 0 || seen.has(it.id)) it.id = ++m.nextId;
    seen.add(it.id);
    m.nextId = Math.max(m.nextId, it.id);     // Zähler nie unter einer vergebenen ID lassen
  }
  m.equipped = equippedItem?.id ?? null;

  // Ein Stand aus einer NEUEREN Programmversion behält seine höhere Zahl (max), sonst liefen dort Migrationen doppelt.
  m.schema = Math.max(from, SCHEMA);
  return m as Save;
}

export class SaveFile {
  save: Save;
  // Backup ließ sich nicht schreiben: dann in dieser Sitzung nicht speichern. Der kaputte Rohtext im Speicher ist
  // die einzige Kopie; ein leerer Stand darüber wäre endgültiger Datenverlust.
  saveBlocked = false;
  readonly warnings: string[] = [];
  private storage: Storage;
  private now: () => Date;

  constructor(store: KeyValueStore, now: () => Date = () => new Date()) {
    this.storage = new Storage(store);
    this.now = now;
    this.save = this.load();
  }

  private backup(raw: string, why: string) {
    const key = KEYS.backupPrefix + this.now().toISOString();
    if (!this.storage.write(key, raw)) {
      this.saveBlocked = true;
      this.warnings.push(`Spielstand ${why}, Sicherung fehlgeschlagen: es wird nicht gespeichert`);
      return;
    }
    // Höchstens MAX_BACKUPS behalten, die ältesten zuerst löschen. Ohne Deckel füllt ein dauerhaft kaputter
    // Stand bei jedem Start den Speicher weiter.
    const all = this.storage.keysWith(KEYS.backupPrefix);
    for (const k of all.slice(0, Math.max(0, all.length - MAX_BACKUPS))) this.storage.remove(k);
    this.warnings.push(`Spielstand ${why}, Rohtext gesichert unter ${key}`);
  }

  private load(): Save {
    const raw = this.storage.read(KEYS.save);
    let saved: any = {};
    let backedUp = false;
    // Höchstens ein Backup pro Laden, egal wie viele Felder kaputt sind.
    const backupOnce = (why: string) => { if (!backedUp && raw) this.backup(raw, why); backedUp = true; };
    if (raw) {
      try { saved = JSON.parse(raw); } catch { saved = null; }
      // JSON.parse liefert auch für "null", "5" oder "[1]" etwas Gültiges: ausdrücklich auf Objekt prüfen.
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) { backupOnce('nicht lesbar'); saved = {}; }
    }
    return normalize({ ...defaults(), ...saved }, msg => { this.warnings.push(msg); backupOnce('teilweise kaputt'); });
  }

  // true = geschrieben
  persist(): boolean {
    if (this.saveBlocked) return false;
    return this.storage.write(KEYS.save, JSON.stringify(this.save));
  }
}

// ---------------------------------------------------------------- Demo
import assert from 'node:assert/strict';

// Nachbau von localStorage; `full = true` lässt jedes Schreiben scheitern wie ein voller Speicher.
class MemoryStore implements KeyValueStore {
  data = new Map<string, string>();
  full = false;
  get length() { return this.data.size; }
  key(i: number) { return [...this.data.keys()][i] ?? null; }
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { if (this.full) throw new Error('QuotaExceededError'); this.data.set(k, v); }
  removeItem(k: string) { this.data.delete(k); }
}
let clock = Date.UTC(2026, 0, 1);
const tick = () => new Date(clock += 1000);

// 1. Leerer Speicher: Standardwerte, heutiges Schema, kein Backup.
const empty = new MemoryStore();
const fresh = new SaveFile(empty, tick);
assert.deepEqual(fresh.save, { ...defaults(), schema: SCHEMA });
assert.equal(empty.length, 0);

// 2. Alter Stand (Schema 0): Feld `gold` in Zehnteln, umbenanntes Element, doppelte IDs, ein kaputtes Item.
const old = new MemoryStore();
old.setItem(KEYS.save, JSON.stringify({
  gold: 1234, equipped: 1, stats: { kills: '17' },
  items: [{ id: 1, kind: 'staff', element: 'poison' }, null, { id: 1, kind: 'laser', element: 'fire' }, { kind: 'bow', element: '??' }],
}));
const loaded = new SaveFile(old, tick);
assert.equal(loaded.save.coins, 123);                                 // gold -> coins, dann Zehntel -> Ganze
assert.equal(loaded.save.stats.kills, 17);
assert.deepEqual(loaded.save.items, [
  { id: 1, kind: 'staff', element: 'plague' },                        // über die Ersetzungstabelle
  { id: 2, kind: 'staff', element: 'fire' },                          // doppelte ID neu vergeben, unbekannter Typ -> Rückfall
  { id: 3, kind: 'bow', element: 'none' },                            // fehlende ID vergeben
]);
assert.equal(loaded.save.equipped, 1);
assert.equal(loaded.save.nextId, 3);
assert.equal(loaded.save.schema, SCHEMA);
assert.equal(old.length, 2, 'das kaputte Item steht noch im Backup');
assert.match(loaded.warnings[0], /items\[1\]/);

// 3. Wiederholbar: gespeicherten Stand erneut laden und säubern ändert nichts mehr (Münzen werden nicht nochmal geteilt).
assert.ok(loaded.persist());
const again = new SaveFile(old, tick);
assert.deepEqual(again.save, loaded.save);
assert.deepEqual(normalize(structuredClone(again.save)), again.save);

// 4. Zwei Teile mit ID 5: angelegt gilt das erste (wie im Spiel). Das zweite bekommt eine neue ID, `equipped` bleibt beim ersten.
const dup = normalize({ ...defaults(), schema: SCHEMA, equipped: 5, items: [{ id: 5, kind: 'bow', element: 'none' }, { id: 5, kind: 'sword', element: 'none' }] });
assert.equal(dup.equipped, 5);
assert.deepEqual(dup.items.map(i => i.id), [5, 6]);

// 5. Unlesbarer Stand: Rohtext wird gesichert, höchstens 3 Backups bleiben.
const broken = new MemoryStore();
for (let i = 0; i < 5; i++) {
  broken.setItem(KEYS.save, `{"coins": 99, kaputt ${i}`);
  const f = new SaveFile(broken, tick);
  assert.deepEqual(f.save, { ...defaults(), schema: SCHEMA });
  assert.equal(f.saveBlocked, false);
}
const backups = [...broken.data.keys()].filter(k => k.startsWith(KEYS.backupPrefix)).sort();
assert.equal(backups.length, MAX_BACKUPS);
assert.equal(broken.getItem(backups[2]), '{"coins": 99, kaputt 4');   // das neueste ist dabei

// 6. Backup scheitert (Speicher voll): der kaputte Rohtext bleibt liegen, Speichern ist für die Sitzung gesperrt.
const fullStore = new MemoryStore();
fullStore.setItem(KEYS.save, '[1,2,3]');                              // gültiges JSON, aber kein Objekt
fullStore.full = true;
const blocked = new SaveFile(fullStore, tick);
assert.equal(blocked.saveBlocked, true);
fullStore.full = false;
assert.equal(blocked.persist(), false);
assert.equal(fullStore.getItem(KEYS.save), '[1,2,3]');

// 7. Stand aus einer neueren Version behält seine Schema-Nummer, alte Migrationen laufen nicht.
assert.equal(normalize({ ...defaults(), schema: 7, coins: 50 }).schema, 7);
assert.equal(normalize({ ...defaults(), schema: 7, coins: 50 }).coins, 50);

console.log('demo ok: Migration, Säubern, ID-Vergabe, Backups und Speichersperre geprüft');
