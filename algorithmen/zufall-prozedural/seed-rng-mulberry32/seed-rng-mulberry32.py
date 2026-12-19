"""
Seed-Zufall (mulberry32) mit Helfern, Seed aus Text mischen, Seed aus der URL

Wozu:      Für erzeugte Karten, Tests mit Zufall oder "alle spielen dieselbe Runde" braucht man einen
           Generator, der aus demselben Seed immer dieselbe Zahlenfolge liefert, und einen Weg, aus
           einem Start-Seed beliebig viele weitere Seeds abzuleiten (Karte 1, Karte 2, Versuch 3 …).
           random.Random(seed) kann das auch, liefert aber andere Zahlen als ein Client in
           TypeScript. Mit mulberry32 rechnen Server und Browser dieselbe Karte aus.
Ablauf:    1. SeededRng(seed): jeder Aufruf rng() gibt eine Zahl in [0, 1)
              (mulberry32: ein 32-Bit-Zähler, dessen Wert durchgemischt wird).
           2. Helfer darauf: range (Kommazahl), int (beide Grenzen inklusive), pick, chance.
           3. mix_seed(*teile) macht per FNV-1a-Hash aus Text und Zahlen einen neuen Seed.
           4. seed_from_url liest ?seed=<n>; ohne gültigen Wert 0 = "kein fester Seed, selbst würfeln".
           5. Der Generator wird an alle Funktionen durchgereicht, die Zufall brauchen.
Herkunft:  AoeGrinder: src/mapgen/rng.ts, tests/rng.test.ts; eigenes Projekt (privat): PainInTextForm/test/seed.ts;
           eigenes Projekt (privat): src/ct/dots.ts (mulberry); dort TypeScript
Braucht:   nichts (geprüft mit Python 3.13)
Starten:   python3 seed-rng-mulberry32.py
Geprüft:   ja, am 2026-11-15 mit python3 seed-rng-mulberry32.py; Ausgabe zeichengleich mit der
           TypeScript-, Java- und C++-Fassung

Fallstricke:
- Die Reihenfolge der rng()-Aufrufe ist Teil des Formats. Ein zusätzlicher Aufruf mitten im Generator
  verschiebt alles danach: alte Seeds ergeben dann andere Karten. Die festen Werte in der Demo sind
  deshalb als Test gedacht, der nie rot werden darf.
- Nirgends daneben das Modul random verwenden, sonst ist der Lauf nicht mehr nachspielbar.
- Nicht für Sicherheit (Tokens, Passwörter): dafür das Modul secrets.
"""

import math
import re
from collections.abc import Sequence
from urllib.parse import parse_qs

_MASK = 0xFFFFFFFF  # Python-Ganzzahlen laufen nie über; die Maske stellt die 32-Bit-Rechnung her


class SeededRng:
    def __init__(self, seed: int) -> None:
        self._state = seed & _MASK

    def __call__(self) -> float:
        """0 <= x < 1"""
        self._state = (self._state + 0x6D2B79F5) & _MASK
        t = self._state
        t = ((t ^ (t >> 15)) * (t | 1)) & _MASK
        t = (t ^ (t + (t ^ (t >> 7)) * (t | 61))) & _MASK
        return (t ^ (t >> 14)) / 4294967296  # durch 2^32: die 1 wird nie erreicht

    def range(self, a: float, b: float) -> float:
        """a <= x < b"""
        return a + self() * (b - a)

    def int(self, a: int, b: int) -> int:
        """a … b, beide inklusive (+1, damit b selbst vorkommt)."""
        return math.floor(a + self() * (b - a + 1))

    def pick[T](self, items: Sequence[T]) -> T:
        if not items:
            raise ValueError("pick: leere Liste")
        return items[math.floor(self() * len(items))]

    def chance(self, p: float) -> bool:
        """True mit Wahrscheinlichkeit p"""
        return self() < p


def mix_seed(*parts: str | int) -> int:
    """FNV-1a über die mit "|" verbundenen Teile. Das Trennzeichen sorgt dafür, dass ("ab", "c") und
    ("a", "bc") verschiedene Seeds ergeben. Gehasht werden die UTF-8-Bytes, damit Umlaute in jeder
    Sprache denselben Seed ergeben. Nur Text und ganze Zahlen übergeben: Kommazahlen schreibt jede
    Sprache anders als Text. Das eingebaute hash() taugt hierfür nicht: es ist für Text bei jedem
    Programmstart anders gesalzen."""
    h = 2166136261
    for byte in "|".join(str(p) for p in parts).encode("utf-8"):
        h ^= byte
        h = (h * 16777619) & _MASK
    return h


def seed_from_url(search: str) -> int:
    """?seed=<n> aus dem Query-Teil einer Adresse. Nur 1 bis 9 Ziffern gelten; alles andere ergibt
    0 = kein fester Seed. [0-9] statt \\d, weil \\d in Python auch Ziffern anderer Schriften annimmt."""
    raw = parse_qs(search.removeprefix("?")).get("seed", [""])[0]
    return int(raw) if re.fullmatch(r"[0-9]{1,9}", raw) else 0


def build_row(rng: SeededRng, length: int) -> str:
    """Eine Funktion mit Zufall bekommt den Generator als Parameter, statt selbst zu würfeln."""
    return "".join("#" if rng.chance(0.2) else rng.pick([".", ".", "~"]) for _ in range(length))


if __name__ == "__main__":
    fixed = SeededRng(4242)
    first = [math.floor(fixed() * 1e9 + 0.5) for _ in range(3)]  # round() würde bei ,5 zur geraden Zahl runden
    print("first=" + ",".join(map(str, first)))
    assert first == [546706134, 278608789, 931236917], "feste Werte mulberry32 (dürfen sich nie ändern)"

    mixed = [mix_seed("wald", 4242, 0), mix_seed(4242, "portal", 1), mix_seed()]
    print("mix=" + ",".join(map(str, mixed)))
    assert mixed == [2037677191, 3029907482, 2166136261], "feste Werte FNV-1a (dürfen sich nie ändern)"
    assert mix_seed("ab", "c") != mix_seed("a", "bc"), "Trennzeichen hält die Teile auseinander"

    rng = SeededRng(7)
    dice = [rng.int(1, 6) for _ in range(8)]
    picked = rng.pick(["a", "b", "c"])
    coin = rng.chance(0.5)
    ranged = math.floor(rng.range(-3, 5) * 1000)
    print(f"dice={','.join(map(str, dice))} pick={picked} chance={str(coin).lower()} range={ranged}")
    assert all(1 <= d <= 6 for d in dice), "int bleibt in den Grenzen"
    assert -3000 <= ranged < 5000, "range bleibt in den Grenzen"

    # Ein Start-Seed, daraus je Karte ein eigener Seed: derselbe Start-Seed spielt denselben Lauf nach.
    RUN_SEED = 4242
    rows = [build_row(SeededRng(mix_seed(RUN_SEED, "map", n)), 16) for n in (1, 2, 3)]
    print("maps=" + "|".join(rows))
    assert build_row(SeededRng(mix_seed(RUN_SEED, "map", 1)), 16) == rows[0], "gleicher Seed, gleiche Karte"
    assert len(set(rows)) == 3, "abgeleitete Seeds ergeben verschiedene Karten"

    from_url = [seed_from_url(s) for s in ("?seed=4242", "?seed=abc", "?other=1", "?seed=-5", "")]
    print("url=" + ",".join(map(str, from_url)))
    assert from_url == [4242, 0, 0, 0, 0], "Seed aus der URL"

    try:
        rng.pick([])
        raise AssertionError("pick auf leerer Liste wirft")
    except ValueError:
        pass
    print("ok")
