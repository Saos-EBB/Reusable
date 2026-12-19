"""
Duplikate nach neu berechnetem Schlüssel gruppieren, Merge erst planen, dann ausführen
Wozu:      Im Bestand liegen Datensätze doppelt, weil sich die Regel für die ID geändert hat oder weil
           dieselbe Sache zweimal eingesammelt wurde. Dieses Muster findet die Gruppen, entscheidet
           nachvollziehbar, welcher Datensatz bleibt, und räumt erst dann auf. Finden und Planen ändern nichts.
Ablauf:    1. find_duplicates: Schlüssel für jeden Datensatz NEU berechnen (nicht die gespeicherte ID nehmen),
              danach gruppieren. Datensätze mit zu wenig Angaben überspringen.
           2. plan_merge (reine Funktion): der neueste bleibt, übernimmt aber das älteste Erstdatum; alle anderen gehen.
           3. merge_groups: Plan ausführen. Abhängige Dateien (hier: ein Anhang je Datensatz) über übergebene
              Funktionen retten, dann den zusammengeführten Datensatz unter dem alten Datum SPEICHERN, erst danach
              die alten Stände löschen. Schlägt das Speichern fehl, ist noch nichts gelöscht.
Herkunft:  eigenes Projekt (privat): lib/duplicates.ts, test/duplicates.test.ts (TypeScript, hier nach Python übertragen)
Braucht:   nichts (geprüft mit Python 3.13)
Starten:   python3 duplikate-finden-und-mergen.py
Geprüft:   ja, am 2026-11-15 mit python3 duplikate-finden-und-mergen.py; Reihenfolge speichern-dann-löschen und
           Fehlerfall (save wirft) am 2026-11-25
"""
import re
from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import datetime, timezone
from typing import Protocol


@dataclass(frozen=True)
class Item:
    id: str  # gespeicherte ID; kann aus einer älteren Fassung der Schlüsselregel stammen
    title: str
    company: str
    first_seen: str  # ISO-Zeitstempel; ISO-Strings sortieren als Text richtig
    updated_at: str


def key_of(item: Item) -> tuple[str, str]:
    """Aktuelle Schlüsselregel (hier bewusst simpel; ausführlich im Eintrag stabile-id-per-hash)."""
    def norm(s: str) -> str:
        return re.sub(r"[\W_]+", " ", s.lower()).strip()
    return (norm(item.title), norm(item.company))  # Tupel als Schlüssel: Feldgrenzen sind eindeutig


@dataclass(frozen=True)
class DuplicateGroup:
    key: tuple[str, str]
    items: list[Item]  # aufsteigend nach first_seen


@dataclass(frozen=True)
class MergePlan:
    keep: Item
    first_seen: str
    remove: list[Item]


def find_duplicates(items: list[Item]) -> list[DuplicateGroup]:
    """Reine Leseoperation. Gruppiert nach key_of(item) statt item.id: Datensätze, die VOR einer Änderung der
    Schlüsselregel gespeichert wurden, tragen noch die alte ID und würden über die ID nie zusammenfinden."""
    by_key: dict[tuple[str, str], list[Item]] = {}
    for item in items:
        # Fehlt ein Schlüsselfeld, trägt der Schlüssel zu wenig: zwei verschiedene "Entwickler" ohne Firma
        # würden verschmolzen. Ein Merge löscht Daten, ein übersehenes Duplikat nicht. Im Zweifel nicht mergen.
        if not item.company.strip() or not item.title.strip():
            continue
        by_key.setdefault(key_of(item), []).append(item)
    return [DuplicateGroup(key, sorted(group, key=lambda i: i.first_seen))
            for key, group in by_key.items() if len(group) > 1]


def plan_merge(group: DuplicateGroup) -> MergePlan:
    """Rein funktional: entscheidet nur. So lässt sich der Plan anzeigen ("Probelauf") und ohne Dateisystem testen.
    Der neueste Datensatz bleibt (frischester Inhalt), das Erstdatum kommt vom ältesten."""
    oldest, newest = group.items[0], group.items[-1]
    # "is not" mit Absicht, weder != noch Vergleich der id: wurde dieselbe Sache zweimal eingesammelt, tragen beide
    # Datensätze dieselbe id, und zwei dataclass-Objekte mit gleichem Inhalt sind ==. In beiden Fällen bliebe ein
    # Duplikat stehen.
    return MergePlan(newest, oldest.first_seen, [i for i in group.items if i is not newest])


class Storage(Protocol):
    def save(self, item: Item) -> None: ...
    def delete(self, item: Item) -> None:
        """Löscht genau diesen gespeicherten Stand (die Datei, deren Name aus first_seen + id entsteht).
        merge_groups verlässt sich darauf: gleiche id + gleiches first_seen = dieselbe Datei."""


def merge_groups(
    groups: list[DuplicateGroup],
    storage: Storage,
    # Der Anhang liegt nicht im Datensatz, sondern als eigene Datei. Wie man ihn findet und umhängt, weiß der
    # Aufrufer; hier kommen nur zwei Funktionen herein. Damit läuft der Ablauf im Test gegen Attrappen.
    find_attachment: Callable[[Item], str | None],
    carry_attachment: Callable[[str, Item], None],
    now: Callable[[], datetime] = lambda: datetime.now(timezone.utc),  # Uhr injiziert, für Tests mit festem Datum
) -> int:
    for group in groups:
        plan = plan_merge(group)
        # Hat der behaltene Datensatz keinen Anhang, den des JÜNGSTEN entfernten übernehmen (remove ist aufsteigend
        # sortiert, darum rückwärts). Das muss VOR dem Löschen passieren.
        if not find_attachment(plan.keep):
            for twin in reversed(plan.remove):
                if found := find_attachment(twin):
                    carry_attachment(found, plan.keep)
                    break
        # ERST speichern, DANN löschen: wirft save (Platte voll, Absturz), sind alle alten Stände noch da. In der
        # umgekehrten Reihenfolge wäre bei einem Fehler der ganze Gruppenbestand weg.
        merged = replace(plan.keep, first_seen=plan.first_seen, updated_at=now().isoformat())
        storage.save(merged)
        # Alte Stände exakt löschen, NICHT "update": der Dateiname hängt vom Datum ab, ein geändertes first_seen
        # schriebe eine neue Datei und ließe die alte liegen. Ausnahme: gleiche id UND gleiches first_seen wie der
        # neue Stand = dieselbe Datei, die save schon überschrieben hat; löschen würde den neuen Datensatz entfernen.
        for old in [*plan.remove, plan.keep]:
            if old.id == merged.id and old.first_seen == merged.first_seen:
                continue
            storage.delete(old)
    return len(groups)


# ---- Demo ----
class MemoryStorage:
    """Attrappe: "Dateien" in einem dict, Dateiname aus Datum + id wie im echten Speicher."""

    def __init__(self) -> None:
        self.files: dict[str, Item] = {}

    @staticmethod
    def file_name(item: Item) -> str:
        return f"{item.first_seen[:10]}_{item.id}.json"

    def save(self, item: Item) -> None:
        self.files[self.file_name(item)] = item

    def delete(self, item: Item) -> None:
        self.files.pop(self.file_name(item), None)


if __name__ == "__main__":
    def make(id_: str, title: str, company: str, day: str) -> Item:
        stamp = f"2026-07-{day}T08:00:00+00:00"
        return Item(id_, title, company, stamp, stamp)

    a = make("old-rule-1", "Junior Developer (m/w/d)", "Test GmbH", "01")  # ID nach alter Regel
    b = make("new-rule-9", "JUNIOR DEVELOPER – m/w/d", "Test GmbH", "05")  # gleiche Stelle, andere ID
    c = make("new-rule-9", "Junior Developer (m/w/d)", "Test GmbH", "03")  # erneut eingesammelt: gleiche ID wie b
    other = make("x", "Senior Developer", "Test GmbH", "02")
    no_company = [make("y", "Developer", "", "01"), make("z", "Developer", " ", "02")]

    groups = find_duplicates([b, other, a, no_company[0], c, no_company[1]])
    assert len(groups) == 1  # die beiden ohne Firma bilden KEINE Gruppe
    assert groups[0].items == [a, c, b]  # aufsteigend nach first_seen

    plan = plan_merge(groups[0])
    assert plan.keep is b and plan.first_seen == a.first_seen
    assert plan.remove == [a, c]  # c hat dieselbe id wie b und wird trotzdem entfernt

    storage = MemoryStorage()
    for it in (a, b, c, other):
        storage.save(it)
    notes = {id(a): "note-a.md", id(c): "note-c.md"}  # b hat keinen Anhang; id() = Objektidentität
    carried: list[str] = []
    merged = merge_groups(
        groups, storage,
        find_attachment=lambda it: notes.get(id(it)),
        carry_attachment=lambda src, to: carried.append(f"{src} -> {to.id}"),
        now=lambda: datetime(2026, 8, 1, tzinfo=timezone.utc),
    )
    assert merged == 1
    assert carried == ["note-c.md -> new-rule-9"]  # vom jüngsten Zwilling mit Anhang, nicht vom ältesten
    assert sorted(storage.files) == ["2026-07-01_new-rule-9.json", "2026-07-02_x.json"]  # keine Leiche vom 05.
    kept = storage.files["2026-07-01_new-rule-9.json"]
    assert kept.title == b.title and kept.first_seen == a.first_seen  # Inhalt neu, Erstdatum alt
    assert kept.updated_at == "2026-08-01T00:00:00+00:00"

    # Fehlerfall: save wirft (Platte voll). Nichts darf gelöscht sein, alle Datensätze bleiben da.
    class FailingStorage(MemoryStorage):
        def save(self, item: Item) -> None:
            raise OSError("Platte voll")

    broken = FailingStorage()
    for it in (a, b, c, other):
        broken.files[MemoryStorage.file_name(it)] = it
    before = sorted(broken.files)
    try:
        merge_groups(groups, broken, lambda it: None, lambda src, to: None)
        raise AssertionError("save hätte werfen müssen")
    except OSError:
        pass
    assert sorted(broken.files) == before

    # Gleicher Dateiname: der behaltene Stand hat schon das älteste Datum. Nichts darf versehentlich gelöscht werden.
    d, e = make("same", "Dev", "Co", "01"), make("same", "DEV", "Co", "01")
    same = MemoryStorage()
    same.save(d)
    merge_groups(find_duplicates([d, e]), same, lambda it: None, lambda src, to: None,
                 now=lambda: datetime(2026, 8, 1, tzinfo=timezone.utc))
    assert sorted(same.files) == ["2026-07-01_same.json"]
    print("ok")
