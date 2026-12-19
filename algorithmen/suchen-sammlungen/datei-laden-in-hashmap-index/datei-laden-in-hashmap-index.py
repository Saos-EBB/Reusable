"""
Stammdaten aus Datei laden und über mehrere Schlüssel auffindbar machen

Wozu:      Stammdaten (Artikel, Figuren, Länder ...) liegen als Textdatei vor und werden im
           Programm ständig nachgeschlagen, mal über die Nummer, mal über den Namen. Einmal
           beim Start laden und in zwei Dicts ablegen macht jeden Zugriff zu O(1), statt bei
           jeder Frage die Liste zu durchsuchen.
Ablauf:    1. Datei zeilenweise lesen, Leer- und Kommentarzeilen überspringen.
           2. Jede Zeile über eine Fabrikmethode (Item.parse) in ein Objekt verwandeln.
           3. DASSELBE Objekt in zwei Dicts eintragen: nach Nummer und nach vereinheitlichtem Namen.
           4. Nachschlagen über den passenden Schlüssel; "nicht gefunden" ist None.
Herkunft:  eigenes Projekt (privat): src/Persistierung/PokemonData.java (Namenssuche: src/UI/Menu.java, pokeChoice), dort Java
Braucht:   nichts (Python 3.13, nur Standardbibliothek)
Starten:   python3 datei-laden-in-hashmap-index.py
Geprüft:   ja, am 2026-11-15 mit python3 datei-laden-in-hashmap-index.py
"""

from __future__ import annotations

import tempfile
from dataclasses import dataclass
from pathlib import Path


@dataclass
class Item:
    """Ein Datensatz. Zeilenformat der Datei: id;name;stock"""

    id: int
    name: str
    stock: int

    @classmethod
    def parse(cls, line: str) -> Item:
        """Fabrikmethode: Nur hier steht, wie eine Zeile aufgebaut ist."""
        parts = [part.strip() for part in line.split(";")]
        if len(parts) != 3:
            raise ValueError(f"erwartet 3 Felder, gefunden {len(parts)}")
        return cls(int(parts[0]), parts[1], int(parts[2]))  # int() wirft selbst ValueError


def name_key(name: str) -> str:
    # Der Schlüssel wird beim Eintragen UND beim Suchen durch dieselbe Funktion geschickt.
    # Im Original stand der Name so in der Map, wie er in der Datei stand, das Menü suchte aber
    # kleingeschrieben und fand deshalb nichts. casefold() ist lower() für Vergleiche: Es macht
    # zusätzlich aus "ß" ein "ss", sodass "STRASSE" und "Straße" gleich sind.
    return name.strip().casefold()


class Catalog:
    def __init__(self) -> None:
        self._by_id: dict[int, Item] = {}
        self._by_name: dict[str, Item] = {}

    @classmethod
    def load(cls, path: Path) -> Catalog:
        """
        Lädt in einen NEUEN Katalog und gibt ihn erst zurück, wenn alles gelesen ist. So sieht
        niemand einen halb gefüllten Katalog, wenn Zeile 500 kaputt ist.
        Wirft OSError bei Dateiproblemen, ValueError (mit Zeilennummer) bei Inhaltsfehlern.
        """
        catalog = cls()
        # "with" schließt die Datei auch dann, wenn mittendrin eine Ausnahme fliegt.
        # encoding immer angeben: Ohne hängt es vom Betriebssystem ab, und Umlaute gehen kaputt.
        with open(path, encoding="utf-8") as file:
            # Über die Datei iterieren liest Zeile für Zeile, ohne alles in den Speicher zu holen.
            for line_number, line in enumerate(file, start=1):
                line = line.strip()
                if not line or line.startswith("#"):
                    continue
                try:
                    catalog.add(Item.parse(line))
                except ValueError as error:
                    raise ValueError(f"{path.name} Zeile {line_number}: {error}") from error
        return catalog

    def add(self, item: Item) -> None:
        # Erst beide Schlüssel prüfen, dann in beide Dicts schreiben. Stilles Überschreiben
        # ließe den alten Datensatz über den anderen Schlüssel weiter erreichbar.
        key = name_key(item.name)
        if item.id in self._by_id:
            raise ValueError(f"Nummer doppelt: {item.id}")
        if key in self._by_name:
            raise ValueError(f"Name doppelt: {item.name}")
        self._by_id[item.id] = item
        self._by_name[key] = item

    def find(self, id_or_name: int | str) -> Item | None:
        # .get() statt [...]: Ein unbekannter Schlüssel ist hier kein Fehler, sondern "gibt es nicht".
        if isinstance(id_or_name, int):
            return self._by_id.get(id_or_name)
        return self._by_name.get(name_key(id_or_name))

    def __len__(self) -> int:
        return len(self._by_id)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "items.txt"
        path.write_text("# id;name;stock\n1;Hammer;12\n2;Wasserwaage;3\n\n3;Zange;7\n", encoding="utf-8")
        catalog = Catalog.load(path)

        assert len(catalog) == 3
        assert catalog.find(2).name == "Wasserwaage"
        assert catalog.find("  ZANGE ").id == 3
        assert catalog.find(99) is None and catalog.find("Säge") is None

        # Beide Dicts zeigen auf dasselbe Objekt, nicht auf zwei Kopien ("is" prüft Identität).
        via_id, via_name = catalog.find(1), catalog.find("hammer")
        assert via_id is via_name
        via_id.stock -= 2
        assert via_name.stock == 10

        for content, expected in [("1;Hammer;12\n2;Zange\n", "Zeile 2"), ("1;Hammer;12\n2;hammer;5\n", "Name doppelt")]:
            path.write_text(content, encoding="utf-8")
            try:
                Catalog.load(path)
            except ValueError as error:
                assert expected in str(error), error
            else:
                raise AssertionError("Fehler in der Datei muss auffallen")
    print("ok")
