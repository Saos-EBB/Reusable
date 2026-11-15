/*
 * Nachschlagen in beide Richtungen mit zwei HashMaps
 *
 * Wozu:      Eine Map findet nur vom Schlüssel zum Wert schnell. Soll auch die Gegenrichtung in
 *            O(1) gehen (Wörterbuch Deutsch <-> Englisch, ID <-> Name, Kürzel <-> Langform), führt
 *            man eine zweite Map mit vertauschten Rollen.
 * Ablauf:    1. Einfügen: Paar in beide Maps eintragen ("über Kreuz"). Vorher alte Paare entfernen,
 *               an denen eines der beiden Wörter schon beteiligt ist.
 *            2. Suchen: erst in der einen, dann in der anderen Map nachsehen.
 *            3. Löschen: erst den Gegenwert holen, dann beide Einträge entfernen.
 *            Regel: Jede Schreiboperation fasst immer BEIDE Maps an, sonst laufen sie auseinander.
 * Herkunft:  java-learning: first-steps-in-java/src/Wörterbuch.java, dort Java
 * Braucht:   nichts (Node 22 führt .ts direkt aus)
 * Starten:   node bidirektionale-map.ts
 * Geprüft:   ja, am 2026-11-15 mit tsc --noEmit --strict und node bidirektionale-map.ts
 */

/**
 * Schlüssel vereinheitlichen, damit "Haus", "haus" und " HAUS " dasselbe Wort sind.
 * toLowerCase() ist (anders als toLocaleLowerCase) unabhängig von der Systemsprache.
 */
const key = (word: string) => word.trim().toLowerCase();

class BidirectionalDictionary {
  // Map statt einfachem Objekt: bei einem Objekt wären "constructor" oder "toString" schon
  // "vorhanden", und Schlüssel wie "__proto__" machen Ärger.
  // #privat: nur die Methoden dieser Klasse dürfen schreiben. Sonst könnte jemand nur eine der
  // beiden Maps ändern.
  readonly #germanToEnglish = new Map<string, string>();
  readonly #englishToGerman = new Map<string, string>();

  add(german: string, english: string): void {
    // Erst aufräumen: Hat eines der Wörter schon einen Partner, muss dessen Gegeneintrag weg.
    // Sonst bliebe nach add("Haus","house") und add("Haus","home") in der Rückrichtung
    // "house" -> "Haus" stehen, obwohl "Haus" jetzt "home" heißt.
    // Richtungsgenau aufräumen: nur das Paar mit diesem DEUTSCHEN und das mit diesem ENGLISCHEN
    // Wort. this.remove(english) wäre falsch: es würde auch ein deutsches Wort gleicher
    // Schreibweise löschen ("Gift" beim Eintragen von "Geschenk" -> "gift").
    this.#removeGerman(key(german));
    this.#removeEnglish(key(english));
    // Schlüssel sind vereinheitlicht, die Werte behalten die Schreibweise der Eingabe.
    this.#germanToEnglish.set(key(german), english.trim());
    this.#englishToGerman.set(key(english), german.trim());
  }

  /**
   * Sucht in beiden Richtungen; undefined, wenn unbekannt (kein Platzhalter-String wie "Nope",
   * der von einer echten Übersetzung nicht zu unterscheiden wäre).
   * Steht ein Wort in beiden Sprachen (deutsch "Gift" und englisch "gift"), gewinnt die
   * Richtung Deutsch -> Englisch.
   */
  translate(word: string): string | undefined {
    const k = key(word);
    // "??" statt "||": ein leerer String als Wert würde mit "||" als "fehlt" gelten.
    return this.#germanToEnglish.get(k) ?? this.#englishToGerman.get(k);
  }

  /** Entfernt das Wort samt Partner aus beiden Maps. Liefert, ob es etwas zu entfernen gab. */
  remove(word: string): boolean {
    const k = key(word);
    // Beide Aufrufe einzeln ausführen: "a() || b()" würde b() überspringen, sobald a() true liefert.
    const removedGerman = this.#removeGerman(k);
    const removedEnglish = this.#removeEnglish(k);
    return removedGerman || removedEnglish;
  }

  #removeGerman(germanKey: string): boolean {
    // Reihenfolge wichtig: erst den Gegenwert holen, dann löschen. Map.delete gibt nur
    // true/false zurück, nicht den Wert.
    const english = this.#germanToEnglish.get(germanKey);
    if (english === undefined) return false;
    this.#germanToEnglish.delete(germanKey);
    this.#englishToGerman.delete(key(english));
    return true;
  }

  #removeEnglish(englishKey: string): boolean {
    const german = this.#englishToGerman.get(englishKey);
    if (german === undefined) return false;
    this.#englishToGerman.delete(englishKey);
    this.#germanToEnglish.delete(key(german));
    return true;
  }

  get size(): number {
    return this.#germanToEnglish.size;
  }

  /** Die Zusicherung der Klasse: beide Maps beschreiben dieselben Paare. */
  isConsistent(): boolean {
    if (this.#germanToEnglish.size !== this.#englishToGerman.size) return false;
    for (const [germanKey, english] of this.#germanToEnglish) {
      if (key(this.#englishToGerman.get(key(english)) ?? "") !== germanKey) return false;
    }
    return true;
  }
}

// ---- Demo ----
function check(condition: boolean, message: string): void {
  if (!condition) throw new Error("Prüfung fehlgeschlagen: " + message);
}

const dictionary = new BidirectionalDictionary();
dictionary.add("Haus", "house");
dictionary.add("Baum", "tree");

check(dictionary.translate("haus") === "house", "Deutsch -> Englisch, Schreibweise egal");
check(dictionary.translate("TREE") === "Baum", "Englisch -> Deutsch");
check(dictionary.translate("Katze") === undefined && dictionary.translate("constructor") === undefined, "unbekannt");

// Zweite Übersetzung für dasselbe Wort ersetzt die erste, in BEIDEN Richtungen.
dictionary.add("Haus", "home");
check(dictionary.translate("Haus") === "home", "neue Übersetzung");
check(dictionary.translate("house") === undefined, "kein verwaister Rückeintrag");
check(dictionary.size === 2 && dictionary.isConsistent(), "Maps stimmen überein");

// Löschen über die englische Seite entfernt auch die deutsche.
check(dictionary.remove("tree"), "gelöscht");
check(dictionary.translate("Baum") === undefined && !dictionary.remove("tree"), "beide Richtungen weg");

// Gleiches Wort in beiden Sprachen: Deutsch -> Englisch hat Vorrang.
dictionary.add("Gift", "poison");
dictionary.add("Geschenk", "gift");
check(dictionary.translate("gift") === "poison", "Vorrang der deutschen Seite");
check(dictionary.isConsistent(), "weiterhin konsistent");
console.log("ok");
