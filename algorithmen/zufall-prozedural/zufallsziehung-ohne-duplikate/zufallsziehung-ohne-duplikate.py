"""
Zufallszahlen ohne Wiederholung ziehen

Wozu:      Lottozahlen, Bingo-Karten, "zwei verschiedene Angriffe": Zufallswerte aus einem Bereich,
           von denen keiner doppelt vorkommen darf.
Ablauf:    Variante A, neu ziehen bis es passt (draw_unique):
           1. Zahl im Bereich würfeln.
           2. Steht sie schon in der Merkliste (set), verwerfen und noch einmal würfeln.
           3. Sonst übernehmen und merken, bis genug Zahlen beisammen sind.
           Variante B (draw_by_sample): random.sample aus der Standardbibliothek. In Python ist das
           der normale Weg; Variante A steht hier, um das Muster zu zeigen.
           Darauf aufgebaut: Bingo-Karte (je Spalte ein eigener Zahlenbereich, Mitte frei) und
           "irgendein Index außer diesem" (index_except, ganz ohne Wiederholen).
Herkunft:  java-learning: first-steps-in-java/src/Lotto.java (createNumbers),
           first-steps-in-java/src/Bingo.java (createCard, verifyCard); eigenes Projekt (privat): src/Logik/GameEngine.java
           (rollIdxExcept); dort Java
Braucht:   nichts (geprüft mit Python 3.13)
Starten:   python3 zufallsziehung-ohne-duplikate.py
Geprüft:   ja, am 2026-11-15 mit python3 zufallsziehung-ohne-duplikate.py

Fallstricke:
- random.Random(0) ist ein fester Startwert: jede Ziehung ist gleich. Gut für Tests, falsch im Betrieb.
  Deshalb kommt der Generator als Parameter herein: der Test gibt einen mit Seed, der Betrieb
  random.Random() (oder random.SystemRandom(), wenn es um Geld geht).
- Mehr Zahlen verlangen als der Bereich hergibt, endet in einer Endlosschleife. Vorher prüfen.
- Die Merkliste als list macht jede Prüfung O(n) ("in" läuft die Liste ab). Ein set ist O(1).
- Variante A wird langsam, wenn fast der ganze Bereich gezogen wird (die letzten Zahlen trifft man
  kaum noch). Dann Variante B nehmen.
- randint(a, b) schließt b EIN, randrange(a, b) schließt b AUS.
"""

import random


def draw_unique(count: int, low: int, high: int, rng: random.Random) -> list[int]:
    """Variante A: count verschiedene Zahlen aus low … high (beide inklusive), in der Reihenfolge der Ziehung."""
    span = high - low + 1
    if not 0 <= count <= span:
        raise ValueError(f"{count} verschiedene Zahlen aus {span} gibt es nicht")
    seen: set[int] = set()
    numbers: list[int] = []  # eigene Liste für die Reihenfolge: ein set hat keine verlässliche
    while len(numbers) < count:
        candidate = rng.randint(low, high)
        if candidate not in seen:
            seen.add(candidate)
            numbers.append(candidate)
    return numbers


def draw_by_sample(count: int, low: int, high: int, rng: random.Random) -> list[int]:
    """Variante B: sample zieht ohne Zurücklegen und wirft selbst ValueError, wenn count zu groß ist.
    range(...) wird dabei nicht als Liste aufgebaut, das geht auch für riesige Bereiche."""
    return rng.sample(range(low, high + 1), count)


def bingo_card(rng: random.Random) -> list[list[int]]:
    """Bingo-Karte 5 x 5, card[spalte][zeile]. Spalte B hat 1-15, I 16-30, N 31-45, G 46-60, O 61-75,
    die Mitte ist das Freifeld 0. Weil sich die Bereiche der Spalten nicht überschneiden, genügt es,
    je Spalte ohne Wiederholung zu ziehen."""
    card = [draw_unique(5, col * 15 + 1, col * 15 + 15, rng) for col in range(5)]
    card[2][2] = 0
    return card


def index_except(forbidden: int, size: int, rng: random.Random) -> int:
    """Irgendein Index aus 0 … size-1 außer forbidden. Naheliegend wäre "würfeln, bis etwas anderes
    kommt"; das hängt aber für immer, wenn es nur einen Index gibt. Ohne Schleife: aus size-1
    Möglichkeiten ziehen und alles ab der verbotenen Stelle um eins nach oben schieben."""
    if size < 2:
        raise ValueError("neben dem verbotenen Index gibt es keinen anderen")
    index = rng.randrange(size - 1)
    return index + 1 if index >= forbidden else index


if __name__ == "__main__":
    # 6 aus 45. Sortiert wird erst hier: das ist Sache der Anzeige, nicht der Ziehung.
    lotto = sorted(draw_unique(6, 1, 45, random.Random(0)))
    print("6 aus 45 (Seed 0):", *lotto)
    assert len(lotto) == 6 and len(set(lotto)) == 6, "sechs verschiedene Zahlen"
    assert all(1 <= n <= 45 for n in lotto), "alle im Bereich 1-45"
    assert sorted(draw_unique(6, 1, 45, random.Random(0))) == lotto, "gleicher Seed, gleiche Ziehung"

    # Ganzer Bereich: beide Varianten liefern jede Zahl genau einmal.
    assert sorted(draw_unique(45, 1, 45, random.Random(1))) == list(range(1, 46)), "Variante A schafft den ganzen Bereich"
    sampled = draw_by_sample(6, 1, 45, random.Random(2))
    assert len(set(sampled)) == 6 and all(1 <= n <= 45 for n in sampled), "Variante B zieht ohne Wiederholung"

    for too_many in (draw_unique, draw_by_sample):
        try:
            too_many(46, 1, 45, random.Random())
            raise AssertionError("zu viele Zahlen verlangt: Fehler statt Endlosschleife")
        except ValueError:
            pass

    card = bingo_card(random.Random(3))
    print("Bingo-Spalte B:", *card[0], "| Spalte N:", *card[2])
    assert card[2][2] == 0, "Mitte ist das Freifeld"
    on_card = [n for col in card for n in col if n != 0]
    assert len(on_card) == 24 and len(set(on_card)) == 24, "24 verschiedene Zahlen und ein Freifeld"
    assert all(col * 15 + 1 <= n <= col * 15 + 15 for col in range(5) for n in card[col] if n != 0), "Zahl liegt im Bereich ihrer Spalte"

    rng = random.Random(4)
    assert {index_except(2, 5, rng) for _ in range(1000)} == {0, 1, 3, 4}, "jeder Index außer dem verbotenen kommt vor"
    assert index_except(0, 2, rng) == 1 and index_except(1, 2, rng) == 0, "bei zwei Möglichkeiten bleibt genau eine"
    print("ok")
