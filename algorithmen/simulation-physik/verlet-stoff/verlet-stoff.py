"""
Stoffgitter mit Verlet-Integration und Distanz-Constraints (nur die Physik, ohne Anzeige)

Wozu:      Ein Gitter aus Knoten, das sich wie Stoff verhält: Ein Knoten wird gezogen, die Nachbarn
           folgen als Kegel, losgelassen schwingt alles in die Ruhelage zurück. Ohne
           Physik-Bibliothek und stabil bei jedem Ziehen.
           Verfahren nach Thomas Jakobsen, "Advanced Character Physics" (2001).
Ablauf:    1. Verlet-Schritt: Es wird keine Geschwindigkeit gespeichert. Jeder Knoten merkt sich
              seine vorige Position; Geschwindigkeit = aktuelle minus vorige Position.
           2. Anker-Feder: jeder Knoten wird ein Stück zu seinem Ruhepunkt gezogen.
           3. Genau EIN Knoten wird pro Schritt zu einem Zielpunkt gezogen (Zeiger oder Skript).
           4. Constraints: für jede Gitterkante den Abstand in Richtung Ruhelänge korrigieren,
              mehrmals pro Schritt. Erst dadurch folgen die Nachbarn.
Herkunft:  eigenes Projekt (privat): src/hero/cloth.ts (update, satisfyConstraints, buildGrid), dort TypeScript.
           Canvas, Zeiger-Bedienung, Drift und geskriptete Züge stehen in verlet-stoff.ts daneben.
Braucht:   nichts (Python 3.13, nur Standardbibliothek)
Starten:   python3 verlet-stoff.py
Geprüft:   ja, am 2026-11-15 mit python3 verlet-stoff.py
"""
import math
from dataclasses import dataclass

SPACING = 23.0   # Ruheabstand zweier Nachbarknoten
ITERATIONS = 4   # Constraint-Durchgänge pro Schritt: mehr = steiferer Stoff, mehr Rechenzeit
DAMPING = 0.98   # Anteil der Geschwindigkeit, der pro Schritt erhalten bleibt
ANCHOR_K = 0.02  # Stärke der Feder zum Ruhepunkt; 0 = Stoff bleibt liegen, wo man ihn loslässt


@dataclass
class Pin:
    """Der eine Knoten, der in diesem Schritt gezogen wird. strength 0..1 = Anteil des Wegs pro Schritt."""
    index: int
    x: float
    y: float
    strength: float


class ClothSim:
    def __init__(self, cols: int, rows: int) -> None:
        self.cols, self.rows = cols, rows
        self.count = cols * rows
        # Eine flache Liste je Feld statt eines Objekts je Knoten: weniger Zugriffe in den
        # Schleifen, und die Daten ließen sich unverändert an numpy übergeben.
        self.rest_x = [(i % cols) * SPACING for i in range(self.count)]
        self.rest_y = [(i // cols) * SPACING for i in range(self.count)]
        self.x, self.y = self.rest_x.copy(), self.rest_y.copy()
        # Vorige = aktuelle Position heißt: Startgeschwindigkeit 0.
        self._prev_x, self._prev_y = self.rest_x.copy(), self.rest_y.copy()
        # Jede Gitterkante als Paar von Knotenindizes; alle haben die Ruhelänge SPACING.
        self.edges: list[tuple[int, int]] = []
        for i in range(self.count):
            if i % cols < cols - 1:
                self.edges.append((i, i + 1))     # nach rechts
            if i + cols < self.count:
                self.edges.append((i, i + cols))  # nach unten

    def nearest(self, px: float, py: float, max_distance: float) -> int:
        """Nächster Knoten zu (px, py) innerhalb von max_distance, sonst -1."""
        best, best_sq = -1, max_distance ** 2  # Quadrate vergleichen spart die Wurzel
        for i in range(self.count):
            dist_sq = (self.x[i] - px) ** 2 + (self.y[i] - py) ** 2
            if dist_sq < best_sq:
                best, best_sq = i, dist_sq
        return best

    def step(self, pin: Pin | None = None) -> None:
        x, y, prev_x, prev_y = self.x, self.y, self._prev_x, self._prev_y
        for i in range(self.count):
            cx, cy = x[i], y[i]
            # Verlet: die Geschwindigkeit steckt im Unterschied zur vorigen Position. Wird ein
            # Knoten später von einem Constraint verschoben, ändert sich seine Geschwindigkeit
            # automatisch mit. Deshalb bleibt das Verfahren stabil, wo
            # "Position += Geschwindigkeit" explodiert.
            vx = (cx - prev_x[i]) * DAMPING
            vy = (cy - prev_y[i]) * DAMPING
            prev_x[i], prev_y[i] = cx, cy
            mx, my = cx + vx, cy + vy  # hier käme Schwerkraft dazu (my += g)
            x[i] = mx + (self.rest_x[i] - mx) * ANCHOR_K
            y[i] = my + (self.rest_y[i] - my) * ANCHOR_K

        if pin:
            x[pin.index] += (pin.x - x[pin.index]) * pin.strength
            y[pin.index] += (pin.y - y[pin.index]) * pin.strength
        for _ in range(ITERATIONS):
            self._satisfy_constraints(pin.index if pin else -1)

    def _satisfy_constraints(self, pinned: int) -> None:
        x, y = self.x, self.y
        for a, b in self.edges:
            dx, dy = x[b] - x[a], y[b] - y[a]
            # "or 0.0001": liegen zwei Knoten exakt aufeinander, gäbe es sonst eine Division durch 0.
            dist = math.sqrt(dx * dx + dy * dy) or 0.0001
            diff = (dist - SPACING) / dist
            half_x, half_y = dx * 0.5 * diff, dy * 0.5 * diff
            # Normal teilen sich beide Enden die Korrektur. Der gezogene Knoten gilt als
            # unbeweglich: sein Nachbar übernimmt die ganze Korrektur. Sonst würden die
            # Constraints den Knoten vom Zielpunkt wegziehen.
            if a == pinned:
                x[b] -= half_x * 2
                y[b] -= half_y * 2
            elif b == pinned:
                x[a] += half_x * 2
                y[a] += half_y * 2
            else:
                x[a] += half_x
                y[a] += half_y
                x[b] -= half_x
                y[b] -= half_y

    def moved(self, i: int) -> float:
        """Auslenkung eines Knotens aus seiner Ruhelage."""
        return math.hypot(self.x[i] - self.rest_x[i], self.y[i] - self.rest_y[i])


if __name__ == "__main__":
    cols = 15
    sim = ClothSim(cols, 11)
    center = 5 * cols + 7
    max_moved = lambda: max(sim.moved(i) for i in range(sim.count))

    assert len(sim.edges) == 14 * 11 + 15 * 10
    for _ in range(10):
        sim.step()
    assert max_moved() < 1e-9  # in Ruhe bewegt sich nichts

    # Mittleren Knoten 30 Schritte lang 100 Einheiten nach rechts ziehen.
    assert sim.nearest(sim.rest_x[center] + 3, sim.rest_y[center] - 2, 50) == center
    target = Pin(center, sim.rest_x[center] + 100, sim.rest_y[center], 0.5)
    for _ in range(30):
        sim.step(target)
    assert abs(sim.x[center] - target.x) < 5
    # Kegel: je weiter weg vom gezogenen Knoten, desto weniger Auslenkung.
    assert sim.moved(center) > sim.moved(center + 1) > sim.moved(center + 4)
    assert sim.moved(center + 1) > 20 and sim.x[center + 1] > sim.rest_x[center + 1]

    # Auslenkung in x entlang der mittleren Zeile: links vom Griff wird der Stoff mitgezogen, rechts staucht er sich.
    print(" ".join(f"{sim.x[5 * cols + c] - sim.rest_x[5 * cols + c]:4.0f}" for c in range(cols)))

    # Loslassen: Anker-Feder und Dämpfung bringen alles zurück in die Ruhelage.
    for _ in range(1500):
        sim.step()
    assert max_moved() < 0.5
    print("ok")
