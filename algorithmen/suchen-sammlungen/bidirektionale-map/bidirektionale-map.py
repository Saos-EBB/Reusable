"""
Nachschlagen in beide Richtungen mit zwei HashMaps

Wozu:      Eine Map findet nur vom Schlüssel zum Wert schnell. Soll auch die Gegenrichtung in
           O(1) gehen (Wörterbuch Deutsch <-> Englisch, ID <-> Name, Kürzel <-> Langform), führt
           man eine zweite Map mit vertauschten Rollen.
Ablauf:    1. Einfügen: Paar in beide Maps eintragen ("über Kreuz"). Vorher alte Paare entfernen,
              an denen eines der beiden Wörter schon beteiligt ist.
           2. Suchen: erst in der einen, dann in der anderen Map nachsehen.
           3. Löschen: erst den Gegenwert holen, dann beide Einträge entfernen.
           Regel: Jede Schreiboperation fasst immer BEIDE Maps an, sonst laufen sie auseinander.
Herkunft:  java-learning: first-steps-in-java/src/Wörterbuch.java, dort Java
Braucht:   nichts (Python 3.13, nur Standardbibliothek)
Starten:   python3 bidirektionale-map.py
Geprüft:   ja, am 2026-11-15 mit python3 bidirektionale-map.py
"""


def _key(word: str) -> str:
    """Schlüssel vereinheitlichen, damit 'Haus', 'haus' und ' HAUS ' dasselbe Wort sind.
    casefold() statt lower(): es behandelt auch Sonderfälle wie 'ß' und 'SS' gleich."""
    return word.strip().casefold()


class BidirectionalDictionary:
    def __init__(self) -> None:
        # Unterstrich = privat: nur die Methoden dieser Klasse schreiben. Sonst könnte jemand
        # nur eines der beiden dicts ändern.
        self._german_to_english: dict[str, str] = {}
        self._english_to_german: dict[str, str] = {}

    def add(self, german: str, english: str) -> None:
        # Erst aufräumen: Hat eines der Wörter schon einen Partner, muss dessen Gegeneintrag weg.
        # Sonst bliebe nach add("Haus","house") und add("Haus","home") in der Rückrichtung
        # "house" -> "Haus" stehen, obwohl "Haus" jetzt "home" heißt.
        # Richtungsgenau aufräumen: nur das Paar mit diesem DEUTSCHEN und das mit diesem
        # ENGLISCHEN Wort. self.remove(english) wäre falsch: es würde auch ein deutsches Wort
        # gleicher Schreibweise löschen ("Gift" beim Eintragen von "Geschenk" -> "gift").
        self._remove_german(_key(german))
        self._remove_english(_key(english))
        # Schlüssel sind vereinheitlicht, die Werte behalten die Schreibweise der Eingabe.
        self._german_to_english[_key(german)] = english.strip()
        self._english_to_german[_key(english)] = german.strip()

    def translate(self, word: str) -> str | None:
        """Sucht in beiden Richtungen; None, wenn unbekannt (kein Platzhalter-String wie 'Nope',
        der von einer echten Übersetzung nicht zu unterscheiden wäre).

        Steht ein Wort in beiden Sprachen (deutsch 'Gift' und englisch 'gift'), gewinnt die
        Richtung Deutsch -> Englisch."""
        key = _key(word)
        # Nicht "a.get(key) or b.get(key)": ein leerer String als Wert würde als "fehlt" gelten.
        if key in self._german_to_english:
            return self._german_to_english[key]
        return self._english_to_german.get(key)

    def remove(self, word: str) -> bool:
        """Entfernt das Wort samt Partner aus beiden dicts. Liefert, ob es etwas zu entfernen gab."""
        key = _key(word)
        # Beide Aufrufe einzeln ausführen. "a() or b()" würde b() überspringen, sobald a() True liefert.
        removed_german = self._remove_german(key)
        removed_english = self._remove_english(key)
        return removed_german or removed_english

    def _remove_german(self, german_key: str) -> bool:
        # pop(key, None) entfernt und liefert den Wert: genau der Schlüssel für das andere dict.
        # Ohne den zweiten Parameter gäbe es bei unbekanntem Wort einen KeyError.
        english = self._german_to_english.pop(german_key, None)
        if english is None:
            return False
        self._english_to_german.pop(_key(english), None)
        return True

    def _remove_english(self, english_key: str) -> bool:
        german = self._english_to_german.pop(english_key, None)
        if german is None:
            return False
        self._german_to_english.pop(_key(german), None)
        return True

    def __len__(self) -> int:
        return len(self._german_to_english)

    def is_consistent(self) -> bool:
        """Die Zusicherung der Klasse: beide dicts beschreiben dieselben Paare."""
        return len(self._german_to_english) == len(self._english_to_german) and all(
            _key(self._english_to_german.get(_key(english), "")) == german_key
            for german_key, english in self._german_to_english.items()
        )


if __name__ == "__main__":
    dictionary = BidirectionalDictionary()
    dictionary.add("Haus", "house")
    dictionary.add("Baum", "tree")

    assert dictionary.translate("haus") == "house"  # Deutsch -> Englisch, Schreibweise egal
    assert dictionary.translate("TREE") == "Baum"   # Englisch -> Deutsch
    assert dictionary.translate("Katze") is None

    # Zweite Übersetzung für dasselbe Wort ersetzt die erste, in BEIDEN Richtungen.
    dictionary.add("Haus", "home")
    assert dictionary.translate("Haus") == "home"
    assert dictionary.translate("house") is None    # kein verwaister Rückeintrag
    assert len(dictionary) == 2 and dictionary.is_consistent()

    # Löschen über die englische Seite entfernt auch die deutsche.
    assert dictionary.remove("tree")
    assert dictionary.translate("Baum") is None and not dictionary.remove("tree")

    # Gleiches Wort in beiden Sprachen: Deutsch -> Englisch hat Vorrang.
    dictionary.add("Gift", "poison")
    dictionary.add("Geschenk", "gift")
    assert dictionary.translate("gift") == "poison"
    assert dictionary.is_consistent()
    print("ok")
