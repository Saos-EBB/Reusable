"""
Gewichteter Ablaufplan: Smooth Weighted Round-Robin (Python-Fassung)

Wozu:      Mehrere Ziele (Endpunkte im Lasttest, Server, Job-Arten) sollen in festen Anteilen
           drankommen, z. B. 70/20/10, aber gleichmäßig verstreut statt in Blöcken und ohne Zufall.
Ablauf:    1. Gewichte je Ziel bestimmen (je Key oder je Gruppe, Gruppenanteil gleich aufgeteilt).
           2. Ziele mit Gewicht 0 entfernen. Sind alle Gewichte gleich: einfaches Reihum, fertig.
           3. Sonst pro Slot: zu JEDEM Zähler sein Gewicht addieren, das Ziel mit dem größten Zähler
              gewinnt den Slot, sein Zähler wird um die GewichtsSUMME verringert.
           4. Den Plan (Liste von Indizes) zyklisch abarbeiten.
Herkunft:  eigenes Projekt (privat): engine/cpp/src/endpoints.cpp (apply_weights, build_schedule; C++-Original)
Braucht:   nichts (geprüft mit Python 3.13).
Starten:   python3 smooth-weighted-round-robin.py
Geprüft:   ja, am 2026-11-15 mit python3 smooth-weighted-round-robin.py
"""
from collections import Counter
from dataclasses import dataclass, field
from itertools import cycle, islice


def build_schedule(weights: list[int], length: int) -> list[int]:
    """Die Summe aller Zähler ist nach jedem Slot wieder 0. Wer gerade dran war, fällt weit zurück;
    ein schweres Ziel holt schneller wieder auf. Ganze Zahlen als Gewichte: mit float sammeln sich
    über tausende Slots Rundungsreste."""
    if not weights:
        return []
    # Abkürzung: Alle gleich schwer heißt schlichtes Reihum, ein Durchgang genügt als Plan.
    if len(set(weights)) == 1:
        return list(range(len(weights)))

    total = sum(weights)
    current = [0] * len(weights)
    schedule = []
    for _ in range(length):
        for i, w in enumerate(weights):
            current[i] += w
        # max() liefert bei Gleichstand das ERSTE Maximum, also den kleineren Index: der Plan ist eindeutig.
        best = max(range(len(weights)), key=current.__getitem__)
        current[best] -= total
        schedule.append(best)
    return schedule


@dataclass
class Endpoint:
    key: str
    group: str
    sendable: bool = True  # False z. B. wenn ein Platzhalter im Pfad nicht gefüllt werden kann


@dataclass
class WeightRules:
    by_key: dict[str, int] = field(default_factory=dict)    # gilt genau für diesen Endpunkt
    by_group: dict[str, int] = field(default_factory=dict)  # wird auf die Endpunkte der Gruppe aufgeteilt
    rest: int = 0                                           # für Gruppen ohne eigene Zeile (0 = fällt weg)


def resolve_weights(endpoints: list[Endpoint], rules: WeightRules) -> dict[str, int]:
    # Nicht sendbare ZUERST entfernen: nur so geht ihr Gruppenanteil an die übrigen der Gruppe.
    usable = [ep for ep in endpoints if ep.sendable]
    # Nur Mitglieder OHNE eigenen Key-Anteil teilen sich den Gruppenanteil.
    group_size = Counter(ep.group for ep in usable if ep.key not in rules.by_key)

    weights = {}
    for ep in usable:
        if ep.key in rules.by_key:
            weight = rules.by_key[ep.key]
        else:
            # // hält die Gewichte ganzzahlig; Gewichte fein genug wählen (z. B. Promille).
            weight = rules.by_group.get(ep.group, rules.rest) // group_size[ep.group]
        if weight > 0:
            weights[ep.key] = weight  # dict behält die Einfügereihenfolge
    return weights


if __name__ == "__main__":
    # Das klassische Beispiel 5:1:1. Geblockt wäre es "aaaaabc".
    pattern = "".join("abc"[i] for i in build_schedule([5, 1, 1], 7))
    print(pattern)
    assert pattern == "aabacaa"
    assert build_schedule([3, 3, 3], 10_000) == [0, 1, 2]
    assert build_schedule([], 10) == []

    # Anteile stimmen exakt, wenn die Planlänge ein Vielfaches der Gewichtssumme ist.
    schedule = build_schedule([70, 20, 10], 10_000)
    assert Counter(schedule) == {0: 7000, 1: 2000, 2: 1000}
    assert all(not (a == 2 and b == 2) for a, b in zip(schedule, schedule[1:]))  # kein Block beim seltenen Ziel

    weights = resolve_weights(
        [Endpoint("chat_list", "chat"), Endpoint("chat_read", "chat"), Endpoint("chat_send", "chat"),
         Endpoint("chat_export", "chat", sendable=False), Endpoint("profile_view", "profile"),
         Endpoint("admin_stats", "admin")],
        WeightRules(by_key={"chat_send": 200}, by_group={"chat": 300, "profile": 500}),  # Promille
    )
    print(weights)
    assert weights == {"chat_list": 150, "chat_read": 150, "chat_send": 200, "profile_view": 500}

    # Benutzung: Plan einmal bauen, dann mit cycle() endlos lesen.
    keys = list(weights)
    plan = cycle(build_schedule(list(weights.values()), 1000))
    first_ten = [keys[i] for i in islice(plan, 10)]
    assert first_ten.count("profile_view") == 5
    print("ok")
