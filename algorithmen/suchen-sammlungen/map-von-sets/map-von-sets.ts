/*
 * Ein Schlüssel, viele Werte: Map mit Set als Wert
 *
 * Wozu:      Eine Map hält pro Schlüssel genau einen Wert. Gehören zu einem Schlüssel mehrere
 *            Werte ohne Doppelte (Autor -> seine Titel, Tag -> Artikel, Nutzer -> Rollen), nimmt
 *            man als Wert ein Set.
 * Ablauf:    1. Einfügen: Set zum Schlüssel holen oder neu anlegen, dann den Wert hineinlegen.
 *            2. Lesen: Werte zum Schlüssel liefern; für unbekannte Schlüssel eine leere Liste.
 *            3. Löschen: Wert aus dem Set nehmen; wird es leer, den Schlüssel mit entfernen.
 *            4. Rückwärtssuche (Wert -> Schlüssel): entweder alle Schlüssel durchgehen (langsam)
 *               oder eine zweite Map in Gegenrichtung mitführen (schnell).
 * Herkunft:  java-learning: first-steps-in-java/src/BibFixed.java (Vorfassung Bibliothek.java), dort Java
 * Braucht:   nichts (Node 22)
 * Starten:   node map-von-sets.ts
 * Geprüft:   ja, am 2026-11-15 mit tsc --noEmit --strict und node map-von-sets.ts
 */

/**
 * Der eigentliche Baustein, unabhängig vom Beispiel: Map<K, Set<V>> mit den drei Handgriffen,
 * die man sonst an jeder Stelle neu (und irgendwann falsch) hinschreibt.
 */
class SetMultimap<K, V> {
  private readonly sets = new Map<K, Set<V>>();

  /** Liefert true, wenn der Wert für diesen Schlüssel neu war. */
  add(key: K, value: V): boolean {
    // Holen oder anlegen. Ohne das Anlegen ist get(key) beim ersten Wert eines neuen Schlüssels
    // undefined und .add() wirft einen TypeError.
    let values = this.sets.get(key);
    if (values === undefined) {
      values = new Set<V>();
      this.sets.set(key, values);
    }
    // Set.add() gibt in JavaScript das Set zurück, nicht "war neu". Deshalb die Größe vergleichen.
    const sizeBefore = values.size;
    values.add(value);
    return values.size > sizeBefore;
  }

  /**
   * Für unbekannte Schlüssel eine leere Liste statt undefined: Der Aufrufer kann ohne Sonderfall
   * darüber iterieren. Zurück geht eine KOPIE; mit dem inneren Set könnte der Aufrufer die
   * Struktur an dieser Klasse vorbei verändern.
   */
  get(key: K): V[] {
    return [...(this.sets.get(key) ?? [])];
  }

  has(key: K, value: V): boolean {
    return this.sets.get(key)?.has(value) ?? false;
  }

  delete(key: K, value: V): boolean {
    const values = this.sets.get(key);
    if (values === undefined || !values.delete(value)) return false;
    // Leere Sets mit entfernen. Sonst bleibt der Schlüssel stehen und taucht in keys() weiter
    // auf, obwohl nichts mehr dazugehört.
    if (values.size === 0) this.sets.delete(key);
    return true;
  }

  keys(): K[] {
    return [...this.sets.keys()];
  }
}

class Library {
  private readonly titlesByAuthor = new SetMultimap<string, string>();
  // Dieselbe Bauart in Gegenrichtung. Auch hier Sets, weil ein Titel mehrere Autoren haben kann.
  private readonly authorsByTitle = new SetMultimap<string, string>();

  // Eine Funktion für alle Zugriffe, damit die Vereinheitlichung an keiner Stelle vergessen wird.
  private static authorKey(author: string): string {
    return author.trim().toUpperCase();
  }

  add(author: string, title: string): boolean {
    const key = Library.authorKey(author);
    this.authorsByTitle.add(title, key);
    return this.titlesByAuthor.add(key, title);
  }

  // Sortiert, damit die Ausgabe nicht von der Einfügereihenfolge abhängt.
  titlesOf(author: string): string[] {
    return this.titlesByAuthor.get(Library.authorKey(author)).sort();
  }

  /** Rückwärtssuche über die zweite Map: ein Zugriff, egal wie viele Autoren es gibt. */
  authorsOf(title: string): string[] {
    return this.authorsByTitle.get(title).sort();
  }

  /**
   * Rückwärtssuche ohne zweite Map, wie im Original: jeden Autor fragen. Ein Schritt pro Autor.
   * Für seltene Abfragen und kleine Datenmengen reicht das und spart die Pflege der zweiten Map.
   */
  authorsOfByScan(title: string): string[] {
    return this.titlesByAuthor.keys().filter((author) => this.titlesByAuthor.has(author, title)).sort();
  }

  remove(author: string, title: string): boolean {
    const key = Library.authorKey(author);
    this.authorsByTitle.delete(title, key);
    return this.titlesByAuthor.delete(key, title);
  }

  authors(): string[] {
    return this.titlesByAuthor.keys().sort();
  }
}

// --- Demo ---
function check(condition: boolean, what: string): void {
  if (!condition) throw new Error(`Prüfung fehlgeschlagen: ${what}`);
}
const same = (a: string[], b: string[]): boolean => a.length === b.length && a.every((value, i) => value === b[i]);

const library = new Library();
check(library.add("Kafka", "Der Prozess"), "erster Titel eines neuen Autors");
check(library.add("kafka", "Das Schloss"), "Schreibweise des Autors egal");
check(!library.add("KAFKA", "Der Prozess"), "doppelter Titel wird abgelehnt");
library.add("Orwell", "1984");
library.add("Autorin A", "Gemeinsames Werk");
library.add("Autor B", "Gemeinsames Werk");

check(same(library.titlesOf("Kafka"), ["Das Schloss", "Der Prozess"]), "zwei Titel, kein Doppelter");
check(library.titlesOf("Unbekannt").length === 0, "unbekannter Autor: leere Liste");
check(same(library.authorsOf("1984"), ["ORWELL"]), "Rückwärtssuche über zweite Map");
check(same(library.authorsOf("Gemeinsames Werk"), ["AUTOR B", "AUTORIN A"]), "ein Titel, zwei Autoren");
for (const title of ["1984", "Gemeinsames Werk", "Gibt es nicht"]) {
  check(same(library.authorsOf(title), library.authorsOfByScan(title)), "beide Rückwärtssuchen gleich");
}

check(library.remove("Orwell", "1984"), "löschen");
check(!library.remove("Orwell", "1984"), "zweimal löschen geht nicht");
check(!library.authors().includes("ORWELL"), "Autor ohne Titel verschwindet");
check(library.authorsOf("1984").length === 0, "Gegenrichtung ist mit aufgeräumt");
console.log("ok");
