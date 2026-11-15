"""
Suchraum einschränken über Abstands-Rückmeldung (Zahlenraten)

Wozu:      Gesucht ist eine geheime Zahl von 0 bis 100. Auf einen Tipp gibt es nur die Auskunft,
           wie weit er daneben liegt (1-3, 4-10, 11-20 oder mehr als 20), nicht in welche
           Richtung. Trotzdem lässt sich daraus ableiten, welche Zahlen noch möglich sind.
           Dasselbe Prinzip steckt in jedem Löser, der mit unscharfen Hinweisen arbeitet:
           Kandidatenliste führen und nach jedem Hinweis alles streichen, was nicht dazu passt.
Ablauf:    1. Alle Zahlen sind Kandidaten.
           2. Tipp wählen: der erste Kandidat ab der Mitte zwischen kleinstem und größtem.
           3. Rückmeldung in einen Abstandsbereich [min, max] übersetzen.
           4. Streichen: was näher als min am Tipp liegt (innerer Ring) und was weiter als max
              entfernt ist (alles außerhalb des äußeren Rings).
           5. Wiederholen, bis der Abstand 0 ist.
Herkunft:  java-learning: first-steps-in-java/src/ZahlenRatenV2.java, dort Java
Braucht:   nichts (Python 3.13, nur Standardbibliothek)
Starten:   python3 kandidaten-eliminierung-ratespiel.py
Geprüft:   ja, am 2026-11-15 mit python3 kandidaten-eliminierung-ratespiel.py
"""
MAX = 100

Band = tuple[int, int]  # (kleinster, größter) Abstand, den eine Rückmeldung zulässt
HIT: Band = (0, 0)


def feedback(guess: int, secret: int) -> Band:
    """Die Auskunft des Spielleiters: nur die Abstandsklasse, keine Richtung."""
    gap = abs(guess - secret)
    if gap == 0:
        return HIT
    for band in ((1, 3), (4, 10), (11, 20)):
        if gap <= band[1]:
            return band
    return (21, MAX)


def eliminate(candidates: list[int], guess: int, band: Band) -> list[int]:
    """Streicht in einem Durchgang beide Bereiche: zu nah am Tipp und zu weit weg. Übrig bleiben
    zwei Streifen links und rechts vom Tipp. Der Tipp selbst fällt immer heraus (Abstand 0 < min).

    Eine neue Liste bauen statt aus der alten zu löschen: remove() in einer Schleife über dieselbe
    Liste überspringt Elemente. Die Bedingung statt Zahlenbereichen spart außerdem das Begrenzen
    auf 0..100."""
    low, high = band
    return [c for c in candidates if low <= abs(c - guess) <= high]


def next_guess(candidates: list[int]) -> int:
    """Die Mitte zwischen kleinstem und größtem Kandidaten halbiert den Suchraum am ehesten. Die
    Liste hat aber Lücken, die rechnerische Mitte ist oft gar kein Kandidat mehr. Deshalb den
    ersten Kandidaten ab der Mitte nehmen (Liste ist aufsteigend sortiert)."""
    if not candidates:
        # Kann bei ehrlichen Rückmeldungen nicht passieren, bei widersprüchlichen schon.
        raise ValueError("keine Kandidaten mehr: Rückmeldungen widersprechen sich")
    middle = (candidates[0] + candidates[-1]) // 2
    return next((c for c in candidates if c >= middle), candidates[-1])


def solve(secret: int) -> int:
    """Lässt den Computer allein raten und liefert die Zahl der Versuche."""
    candidates = list(range(MAX + 1))
    rounds = 0
    while True:
        rounds += 1
        guess = next_guess(candidates)
        band = feedback(guess, secret)
        if band == HIT:
            return rounds
        candidates = eliminate(candidates, guess, band)


if __name__ == "__main__":
    # Tipp 50, Auskunft "4 bis 10 entfernt": es bleiben 40..46 und 54..60.
    left = eliminate(list(range(MAX + 1)), 50, (4, 10))
    assert left == [*range(40, 47), *range(54, 61)]
    # Die rechnerische Mitte (40 + 60) // 2 = 50 ist gestrichen; nächster Kandidat darüber ist 54.
    assert next_guess(left) == 54

    # Am Rand gibt es nur einen Streifen: Tipp 2, "11 bis 20 entfernt" -> 13..22.
    assert eliminate(list(range(MAX + 1)), 2, (11, 20)) == list(range(13, 23))

    worst = max(solve(secret) for secret in range(MAX + 1))
    print(f"jede Zahl gefunden, höchstens {worst} Versuche")
    assert worst <= 9  # statt bis zu 101 Versuchen beim Durchzählen
    print("ok")
