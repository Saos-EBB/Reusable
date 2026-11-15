"""
Ein Schlüssel, viele Werte: dict mit set als Wert

Wozu:      Ein dict hält pro Schlüssel genau einen Wert. Gehören zu einem Schlüssel mehrere
           Werte ohne Doppelte (Autor -> seine Titel, Tag -> Artikel, Nutzer -> Rollen), nimmt
           man als Wert ein set.
Ablauf:    1. Einfügen: set zum Schlüssel holen oder neu anlegen, dann den Wert hineinlegen.
           2. Lesen: Werte zum Schlüssel liefern; für unbekannte Schlüssel eine leere Menge.
           3. Löschen: Wert aus dem set nehmen; wird es leer, den Schlüssel mit entfernen.
           4. Rückwärtssuche (Wert -> Schlüssel): entweder alle Schlüssel durchgehen (langsam)
              oder ein zweites dict in Gegenrichtung mitführen (schnell).
Herkunft:  java-learning: first-steps-in-java/src/BibFixed.java (Vorfassung Bibliothek.java), dort Java
Braucht:   nichts (Python 3.13, nur Standardbibliothek)
Starten:   python3 map-von-sets.py
Geprüft:   ja, am 2026-11-15 mit python3 map-von-sets.py
"""

from collections import defaultdict


class Library:
    def __init__(self) -> None:
        # defaultdict(set) legt beim ersten Zugriff auf einen fehlenden Schlüssel von selbst ein
        # leeres set an. Mit einem normalen dict wirft d[key].add(...) beim ersten Wert KeyError;
        # dort schreibt man d.setdefault(key, set()).add(...).
        self._titles_by_author: defaultdict[str, set[str]] = defaultdict(set)
        # Dieselbe Bauart in Gegenrichtung. Auch hier sets, weil ein Titel mehrere Autoren haben kann.
        self._authors_by_title: defaultdict[str, set[str]] = defaultdict(set)

    @staticmethod
    def _author_key(author: str) -> str:
        # Eine Funktion für alle Zugriffe, damit die Vereinheitlichung nirgends vergessen wird.
        return author.strip().upper()

    def add(self, author: str, title: str) -> bool:
        """Liefert True, wenn der Titel für diesen Autor neu war."""
        key = self._author_key(author)
        titles = self._titles_by_author[key]
        # set.add() gibt None zurück, nicht "war neu". Deshalb vorher nachsehen.
        is_new = title not in titles
        titles.add(title)
        self._authors_by_title[title].add(key)
        return is_new

    def titles_of(self, author: str) -> frozenset[str]:
        # FALLE: Auch LESEN mit [...] legt im defaultdict einen Eintrag an. Nach
        # self._titles_by_author["TIPPFEHLER"] stünde dieser Autor mit leerer Menge im dict
        # und würde in authors() auftauchen. Zum Lesen deshalb immer .get() mit Ersatzwert.
        # frozenset als Rückgabe: eine unveränderliche Kopie, der Aufrufer kann die innere
        # Menge nicht an dieser Klasse vorbei verändern.
        return frozenset(self._titles_by_author.get(self._author_key(author), ()))

    def authors_of(self, title: str) -> frozenset[str]:
        """Rückwärtssuche über das zweite dict: ein Zugriff, egal wie viele Autoren es gibt."""
        return frozenset(self._authors_by_title.get(title, ()))

    def authors_of_by_scan(self, title: str) -> frozenset[str]:
        """
        Rückwärtssuche ohne zweites dict, wie im Original: jeden Autor fragen. Ein Schritt pro
        Autor. Für seltene Abfragen und kleine Datenmengen reicht das.
        """
        return frozenset(author for author, titles in self._titles_by_author.items() if title in titles)

    def remove(self, author: str, title: str) -> bool:
        key = self._author_key(author)
        if title not in self._titles_by_author.get(key, ()):
            return False
        self._discard(self._titles_by_author, key, title)
        self._discard(self._authors_by_title, title, key)
        return True

    @staticmethod
    def _discard(index: dict[str, set[str]], key: str, value: str) -> None:
        index[key].discard(value)
        # Leere sets mit entfernen. Sonst bleibt der Schlüssel stehen und taucht in authors()
        # weiter auf, obwohl nichts mehr dazugehört.
        if not index[key]:
            del index[key]

    def authors(self) -> list[str]:
        return sorted(self._titles_by_author)


if __name__ == "__main__":
    library = Library()
    assert library.add("Kafka", "Der Prozess")
    assert library.add("kafka", "Das Schloss"), "Schreibweise des Autors egal"
    assert not library.add("KAFKA", "Der Prozess"), "doppelter Titel wird abgelehnt"
    library.add("Orwell", "1984")
    library.add("Autorin A", "Gemeinsames Werk")
    library.add("Autor B", "Gemeinsames Werk")

    assert library.titles_of("Kafka") == {"Der Prozess", "Das Schloss"}
    assert library.titles_of("Unbekannt") == set()
    assert "UNBEKANNT" not in library.authors(), "Lesen darf keinen Eintrag anlegen"
    assert library.authors_of("1984") == {"ORWELL"}
    assert library.authors_of("Gemeinsames Werk") == {"AUTORIN A", "AUTOR B"}
    for title in ("1984", "Gemeinsames Werk", "Gibt es nicht"):
        assert library.authors_of(title) == library.authors_of_by_scan(title)

    assert library.remove("Orwell", "1984")
    assert not library.remove("Orwell", "1984"), "zweimal löschen geht nicht"
    assert "ORWELL" not in library.authors(), "Autor ohne Titel verschwindet"
    assert library.authors_of("1984") == set(), "Gegenrichtung ist mit aufgeräumt"
    print("ok")
