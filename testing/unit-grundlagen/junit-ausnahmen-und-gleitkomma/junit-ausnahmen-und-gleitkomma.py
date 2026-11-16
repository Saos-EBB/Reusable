"""
Ausnahmen und Kommazahlen testen (Python, unittest)

Wozu:      Prüfen, dass ein Aufruf die richtige Ausnahme wirft, und Kommazahlen mit Toleranz
           vergleichen. Entspricht `assertThrows` und `assertEquals(a, b, delta)` aus JUnit.
Ablauf:    1. `with self.assertRaises(Typ):` um genau den einen Aufruf, der werfen soll.
           2. Die Ausnahme steht danach in `ctx.exception`: damit die Nachricht prüfen.
              Kurzform mit Muster: `assertRaisesRegex(Typ, r"...")`.
           3. Kommazahlen: `assertAlmostEqual(wert, erwartet, delta=0.01)` oder `math.isclose`.
Herkunft:  java-learning: ausbildung-uebungen/src/test/java/PM/PersonTest.java, PM/PMExTest.java,
           Shapes/TestWorking.java, Shapes/TestFailure.java (dort Java/JUnit 5; hier übertragen)
Braucht:   nichts außer Python (geprüft mit Python 3.13)
Starten:   python3 junit-ausnahmen-und-gleitkomma.py
Geprüft:   ja, am 2026-11-16 mit `python3 junit-ausnahmen-und-gleitkomma.py`

Mit pytest sieht dasselbe so aus:
    with pytest.raises(ValueError, match="-3"):
        Circle(-3)
    assert circle.area() == pytest.approx(28.27, abs=0.01)

Fallstricke:
- Im `with`-Block nur den einen Aufruf. Zeilen NACH dem werfenden Aufruf im Block laufen nie,
  Prüfungen dort sind tot.
- `assertAlmostEqual(a, b)` ohne `delta` rundet die Differenz auf 7 Stellen (`places=7`). Das ist eine
  absolute Grenze und passt nicht für sehr große oder sehr kleine Zahlen. `delta=` ausdrücklich angeben.
- `math.isclose(a, b)` ist standardmäßig RELATIV (rel_tol=1e-9) und `abs_tol=0`: ein Vergleich mit 0.0
  ist damit nie "nahe". Für Vergleiche gegen 0 `abs_tol` setzen.
- Erwartungswerte unabhängig ausrechnen. Im Original stand als erwartete Kreisfläche für Radius 3 der
  Wert 18,85. Das ist der Umfang; die Formeln im Code waren vertauscht und der Test schrieb das fest.
"""

import math
import unittest


class Circle:
    def __init__(self, radius: float):
        if radius < 0:
            raise ValueError(f"Radius darf nicht negativ sein: {radius}")
        self.radius = radius

    def area(self) -> float:
        return math.pi * self.radius**2

    def perimeter(self) -> float:
        return 2 * math.pi * self.radius


class ExceptionTests(unittest.TestCase):
    def test_constructor_rejects_negative_radius(self):
        with self.assertRaises(ValueError):
            Circle(-3)

    def test_message_names_the_value(self):
        with self.assertRaises(ValueError) as ctx:
            Circle(-3)
        self.assertIn("-3", str(ctx.exception))  # Prüfung NACH dem Block, nicht darin

    def test_message_by_pattern(self):
        with self.assertRaisesRegex(ValueError, r"nicht negativ"):
            Circle(-0.5)

    def test_base_class_counts_too(self):
        # ValueError ist eine Exception. So breit nur prüfen, wenn es wirklich egal ist:
        # `assertRaises(Exception)` wird auch bei einem Tippfehler im Test grün (NameError).
        with self.assertRaises(Exception):
            Circle(-1)

    def test_valid_input_does_not_raise(self):
        # Kein eigenes assert nötig: eine unerwartete Ausnahme lässt den Test als Fehler enden.
        Circle(0)


class FloatTests(unittest.TestCase):
    def test_floats_are_not_exact(self):
        self.assertNotEqual(0.1 + 0.2, 0.3)  # 0.30000000000000004
        self.assertAlmostEqual(0.1 + 0.2, 0.3, delta=1e-9)

    def test_area_and_perimeter_calculated_by_hand(self):
        circle = Circle(3)
        self.assertAlmostEqual(circle.area(), 28.27, delta=0.01)       # π · 3² = 28,274...
        self.assertAlmostEqual(circle.perimeter(), 18.85, delta=0.01)  # 2 · π · 3 = 18,849...

    def test_isclose_is_relative_by_default(self):
        self.assertTrue(math.isclose(Circle(1000).area(), 3_141_592.6536, rel_tol=1e-9))
        self.assertFalse(math.isclose(1e-12, 0.0))                  # relativ zu 0 ist nichts nahe
        self.assertTrue(math.isclose(1e-12, 0.0, abs_tol=1e-9))

    def test_wrong_expectation_is_caught(self):
        with self.assertRaises(AssertionError):
            self.assertAlmostEqual(Circle(3).area(), 18.85, delta=0.01)


if __name__ == "__main__":
    unittest.main()
