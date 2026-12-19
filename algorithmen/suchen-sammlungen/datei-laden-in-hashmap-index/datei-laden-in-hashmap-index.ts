/*
 * Stammdaten aus Datei laden und über mehrere Schlüssel auffindbar machen
 *
 * Wozu:      Stammdaten (Artikel, Figuren, Länder ...) liegen als Textdatei vor und werden im
 *            Programm ständig nachgeschlagen, mal über die Nummer, mal über den Namen. Einmal
 *            beim Start laden und in zwei Maps ablegen macht jeden Zugriff zu O(1), statt bei
 *            jeder Frage das Array mit find() zu durchsuchen.
 * Ablauf:    1. Datei lesen, in Zeilen teilen, Leer- und Kommentarzeilen überspringen.
 *            2. Jede Zeile über eine Fabrikfunktion (parseItem) in ein Objekt verwandeln.
 *            3. DASSELBE Objekt in zwei Maps eintragen: nach Nummer und nach vereinheitlichtem Namen.
 *            4. Nachschlagen über den passenden Schlüssel; "nicht gefunden" ist undefined.
 * Herkunft:  eigenes Projekt (privat): src/Persistierung/PokemonData.java (Namenssuche: src/UI/Menu.java, pokeChoice), dort Java
 * Braucht:   nichts (Node 22, nur eingebaute Module; für tsc die Typen aus @types/node)
 * Starten:   node datei-laden-in-hashmap-index.ts
 * Geprüft:   ja, am 2026-11-15 mit tsc --noEmit --strict --types node (@types/node 22) und node datei-laden-in-hashmap-index.ts
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Ein Datensatz. Zeilenformat der Datei: id;name;stock */
interface Item {
  readonly id: number;
  readonly name: string;
  stock: number; // absichtlich veränderbar, siehe Demo
}

/** Fabrikfunktion: Nur hier steht, wie eine Zeile aufgebaut ist. */
function parseItem(line: string): Item {
  const parts = line.split(";").map((part) => part.trim());
  if (parts.length !== 3) throw new Error(`erwartet 3 Felder, gefunden ${parts.length}`);
  const [idText, name, stockText] = parts as [string, string, string];
  // Number("") ist 0 und parseInt("12abc") ist 12: Beides würde kaputte Zeilen durchwinken.
  // Deshalb erst das Muster prüfen, dann umwandeln.
  if (!/^\d+$/.test(idText) || !/^\d+$/.test(stockText)) throw new Error("id und stock müssen ganze Zahlen sein");
  return { id: Number(idText), name, stock: Number(stockText) };
}

// Der Schlüssel wird beim Eintragen UND beim Suchen durch dieselbe Funktion geschickt.
// Im Original stand der Name so in der Map, wie er in der Datei stand, das Menü suchte aber
// kleingeschrieben und fand deshalb nichts.
const nameKey = (name: string): string => name.trim().toLowerCase();

class Catalog {
  // Map statt einfachem Objekt: Schlüssel dürfen Zahlen sein (ein Objekt macht daraus Strings),
  // und Namen wie "constructor" oder "__proto__" stoßen nicht mit geerbten Eigenschaften zusammen.
  private readonly byId = new Map<number, Item>();
  private readonly byName = new Map<string, Item>();

  /**
   * Lädt in einen NEUEN Katalog und gibt ihn erst zurück, wenn alles gelesen ist. So sieht
   * niemand einen halb gefüllten Katalog, wenn Zeile 500 kaputt ist.
   * readFileSync holt die ganze Datei auf einmal; für Stammdaten beim Programmstart ist das in
   * Ordnung. Für sehr große Dateien: node:readline mit createReadStream, Zeile für Zeile.
   */
  static load(path: string): Catalog {
    const catalog = new Catalog();
    // /\r?\n/ statt "\n": Unter Windows gespeicherte Dateien enden auf \r\n, sonst klebt am
    // letzten Feld jeder Zeile ein unsichtbares \r.
    const lines = readFileSync(path, "utf8").split(/\r?\n/);
    lines.forEach((line, index) => {
      if (line.trim() === "" || line.startsWith("#")) return;
      try {
        catalog.add(parseItem(line));
      } catch (error) {
        throw new Error(`${path} Zeile ${index + 1}: ${(error as Error).message}`, { cause: error });
      }
    });
    return catalog;
  }

  /**
   * Erst beide Schlüssel prüfen, dann in beide Maps schreiben. Ein stilles Überschreiben per
   * set() ließe den alten Datensatz über den anderen Schlüssel weiter erreichbar.
   */
  add(item: Item): void {
    const key = nameKey(item.name);
    if (this.byId.has(item.id)) throw new Error(`Nummer doppelt: ${item.id}`);
    if (this.byName.has(key)) throw new Error(`Name doppelt: ${item.name}`);
    this.byId.set(item.id, item);
    this.byName.set(key, item);
  }

  /** Eine Funktion für beide Suchwege; der Typ des Arguments entscheidet, welche Map gefragt wird. */
  find(idOrName: number | string): Item | undefined {
    return typeof idOrName === "number" ? this.byId.get(idOrName) : this.byName.get(nameKey(idOrName));
  }

  get size(): number {
    return this.byId.size;
  }
}

// --- Demo ---
const dir = mkdtempSync(join(tmpdir(), "items-"));
const file = join(dir, "items.txt");
try {
  writeFileSync(file, "# id;name;stock\r\n1;Hammer;12\r\n2;Wasserwaage;3\n\n3;Zange;7\n");
  const catalog = Catalog.load(file);

  assert.equal(catalog.size, 3);
  assert.equal(catalog.find(2)?.name, "Wasserwaage");
  assert.equal(catalog.find("  ZANGE ")?.id, 3);
  assert.equal(catalog.find(3)?.stock, 7); // kein \r am letzten Feld hängen geblieben
  assert.equal(catalog.find(99), undefined);
  assert.equal(catalog.find("Säge"), undefined);

  // Beide Maps zeigen auf dasselbe Objekt, nicht auf zwei Kopien.
  const viaId = catalog.find(1)!;
  const viaName = catalog.find("hammer")!;
  assert.equal(viaId, viaName);
  viaId.stock -= 2;
  assert.equal(viaName.stock, 10);

  writeFileSync(file, "1;Hammer;12\n2;Zange\n");
  assert.throws(() => Catalog.load(file), /Zeile 2: erwartet 3 Felder/);
  writeFileSync(file, "1;Hammer;12\n2;hammer;5\n");
  assert.throws(() => Catalog.load(file), /Name doppelt/);
  console.log("ok");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
