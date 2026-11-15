r"""
Vereinigung, Schnitt und Differenz mit HashSet

Wozu:      Fragen wie "wer steht in beiden Listen?", "wer fehlt in der zweiten?" oder "alle aus
           beiden, ohne Doppelte" sind Mengenoperationen. Mit einem HashSet kostet jede davon
           nur einen Durchlauf statt zweier verschachtelter Schleifen.
Ablauf:    1. Vereinigung A ∪ B: alles aus A und alles aus B; Doppelte fallen von selbst weg.
           2. Schnitt A ∩ B: nur was in beiden vorkommt.
           3. Differenz A \ B: A ohne alles, was auch in B steht. Nicht symmetrisch: A \ B ≠ B \ A.
           Jede Funktion liefert eine NEUE Menge und lässt ihre Eingaben unverändert; nur so
           lassen sich die Aufrufe verschachteln, z. B. A ∪ (B ∪ C).
Herkunft:  java-learning: first-steps-in-java/src/Mengenlehre.java, dort Java
Braucht:   nichts (Python 3.13, nur Standardbibliothek)
Starten:   python3 mengenoperationen-hashset.py
Geprüft:   ja, am 2026-11-15 mit python3 mengenoperationen-hashset.py
"""

# In Python sind die drei Operationen eingebaut, als Operator und als Methode:
#
#   a | b   a.union(b)          Vereinigung       -> neue Menge
#   a & b   a.intersection(b)   Schnitt           -> neue Menge
#   a - b   a.difference(b)     Differenz         -> neue Menge
#   a ^ b                       symmetrische Differenz (in genau einer der beiden)
#
# Daneben gibt es die VERÄNDERNDEN Fassungen. Sie entsprechen addAll/retainAll/removeAll aus der
# Java-Vorlage und ändern die Menge, auf der sie aufgerufen werden:
#
#   a |= b  a.update(b)   |   a &= b  a.intersection_update(b)   |   a -= b  a.difference_update(b)
#
# Die Falle: "a |= b" sieht fast aus wie "a | b", verändert aber a auch für jeden anderen, der
# dieselbe Menge in der Hand hat.


def members_of_any(*groups: set[int]) -> set[int]:
    """Beispiel für beliebig viele Mengen: set().union(...) nimmt mehrere Argumente auf einmal."""
    return set().union(*groups)


if __name__ == "__main__":
    a, b, c = {1, 3, 5}, {3, 5, 7}, {5, 7, 9}

    assert a | b == {1, 3, 5, 7}
    assert a & b == {3, 5}
    assert a - b == {1}
    assert b - a == {7}  # Differenz ist nicht symmetrisch

    # Verschachtelt, weil jeder Operator eine neue Menge liefert.
    assert a | (b | c) == {1, 3, 5, 7, 9} == members_of_any(a, b, c)
    assert a & b & c == {5}
    assert (a | b) - (a & b) == a ^ b == {1, 7}

    assert a & set() == set() and a | set() == a
    assert a == {1, 3, 5} and b == {3, 5, 7}  # Eingaben unverändert

    # Die verändernde Fassung wirkt auf alle, die dieselbe Menge kennen.
    shared = a
    shared |= b
    assert a == {1, 3, 5, 7}  # a wurde mit verändert: shared und a sind dieselbe Menge
    # frozenset ist die unveränderliche Menge: damit kann das nicht passieren. "|=" baut dann
    # eine neue Menge und bindet nur den Namen um.
    frozen = frozenset({1, 3, 5})
    alias = frozen
    alias |= b
    assert frozen == {1, 3, 5} and alias == {1, 3, 5, 7}

    # {} ist ein leeres dict, keine leere Menge. Die leere Menge schreibt man set().
    assert isinstance({}, dict) and isinstance(set(), set)

    # Mengen haben keine feste Reihenfolge. Für die Ausgabe sortieren.
    print("A ∪ B ∪ C =", sorted({1, 3, 5} | b | c))
    print("ok")
