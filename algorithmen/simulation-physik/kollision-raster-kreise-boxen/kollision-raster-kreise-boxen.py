"""
Kollision mit Raster-Beschleunigung: Kreise, gedrehte Boxen, begehbare Oberkanten mit Stufenhöhe

Wozu:      Eine Spielfigur (Kreis mit Radius, Füße auf Höhe y) soll nicht durch Bäume und Mauern
           laufen, aber auf niedrige Dinge hinaufsteigen und oben darauf stehen können. Bei
           hunderten Hindernissen darf nicht jedes pro Frame geprüft werden.
Ablauf:    1. Jedes Hindernis beim Anlegen in alle Rasterzellen eintragen, die es berührt.
           2. Abfrage: nur die Zellen um die Figur durchgehen, Doppelte überspringen.
           3. ground_at: höchste Oberkante unter dem Punkt, die höchstens eine Stufe über den
              Füßen liegt (sonst zählt nur das Gelände).
           4. resolve: aus jedem Hindernis herausschieben, dessen Oberkante MEHR als eine Stufe
              über den Füßen liegt. Kreis: entlang der Verbindungslinie. Box: Figur in das
              Koordinatensystem der Box drehen, nächsten Punkt per clamp bestimmen, zurückdrehen.
           5. Bis zu drei Durchgänge, weil das Herausschieben in ein anderes Hindernis führen kann.
Herkunft:  AoeGrinder: src/collision.ts (add, near, groundAt, push, resolve), dort TypeScript
           Weggelassen: Rampen mit Höhenfunktion, Unterkanten (Durchgänge), Ausweich-Steuerung,
           Treppen-Routen, Schwerkraft, Kartenrand.
Braucht:   nichts (Python 3.13, nur Standardbibliothek)
Starten:   python3 kollision-raster-kreise-boxen.py
Geprüft:   ja, am 2026-11-15 mit python3 kollision-raster-kreise-boxen.py
"""
import math
from collections import defaultdict
from dataclasses import dataclass
from typing import Callable

STEP = 0.6  # Stufenhöhe: so viel höher als die Füße darf eine Kante liegen, damit man hinaufkommt
# Kantenlänge einer Rasterzelle. Faustregel: etwas größer als die meisten Hindernisse. Zu klein:
# große Hindernisse stehen in sehr vielen Zellen. Zu groß: jede Zelle enthält fast alles.
# Im Original dieselbe Zellgröße wie im Kartengenerator, damit beide dasselbe Raster meinen.
CELL = 8
# Toleranz für "berührt gerade noch": nach dem Herausschieben ist der Abstand rechnerisch genau
# der Radius, durch Rundung manchmal ein Haar kleiner. Ohne Toleranz gäbe es Dauertreffer.
EPS = 1e-9


@dataclass
class Position:
    x: float
    y: float  # Höhe der Füße
    z: float


# eq=False: Vergleich und Hash laufen über die Identität. So kann ein Hindernis in einem set
# liegen, und zwei gleich große Bäume an derselben Stelle gelten nicht als ein Objekt.
@dataclass(eq=False)
class Circle:
    x: float
    z: float
    r: float
    top: float = math.inf  # absolute Höhe der Oberkante; inf = unüberwindbare Wand

    def contains(self, x: float, z: float) -> bool:
        return (x - self.x) ** 2 + (z - self.z) ** 2 <= self.r ** 2  # ohne Wurzel vergleichen

    def push(self, pos: Position, radius: float) -> bool:
        dx, dz = pos.x - self.x, pos.z - self.z
        distance = math.hypot(dx, dz)
        minimum = self.r + radius
        if distance >= minimum - EPS:
            return False
        # Genau im Mittelpunkt gibt es keine Richtung (Division durch 0): dann feste Richtung +x.
        nx, nz = (dx / distance, dz / distance) if distance > 1e-4 else (1.0, 0.0)
        pos.x = self.x + nx * minimum
        pos.z = self.z + nz * minimum
        return True


@dataclass(eq=False)
class Box:
    x: float
    z: float
    hw: float  # halbe Breite (lokale x-Achse)
    hd: float  # halbe Tiefe (lokale z-Achse)
    cos: float  # Drehung einmal beim Anlegen ausrechnen, nicht bei jeder Abfrage
    sin: float
    top: float = math.inf

    def to_local(self, x: float, z: float) -> tuple[float, float]:
        """Punkt in das Koordinatensystem der Box drehen; dort ist sie achsparallel."""
        dx, dz = x - self.x, z - self.z
        return dx * self.cos - dz * self.sin, dx * self.sin + dz * self.cos

    def contains(self, x: float, z: float) -> bool:
        lx, lz = self.to_local(x, z)
        return abs(lx) <= self.hw and abs(lz) <= self.hd

    def push(self, pos: Position, radius: float) -> bool:
        lx, lz = self.to_local(pos.x, pos.z)
        ox = lx - max(-self.hw, min(self.hw, lx))  # Abstand zum nächsten Punkt der Box
        oz = lz - max(-self.hd, min(self.hd, lz))
        distance = math.hypot(ox, oz)
        if distance >= radius - EPS:
            return False
        if distance > 1e-4:
            # Mittelpunkt liegt außerhalb: von der nächsten Kante oder Ecke weg.
            px = ox / distance * (radius - distance)
            pz = oz / distance * (radius - distance)
        else:
            # Mittelpunkt liegt in der Box: über die nächstgelegene Seite hinaus.
            exit_x, exit_z = self.hw - abs(lx), self.hd - abs(lz)
            px = math.copysign(exit_x + radius, lx) if exit_x < exit_z else 0.0
            pz = 0.0 if exit_x < exit_z else math.copysign(exit_z + radius, lz)
        # Verschiebung zurück ins Weltsystem drehen (Umkehrung von to_local).
        pos.x += px * self.cos + pz * self.sin
        pos.z += -px * self.sin + pz * self.cos
        return True


Collider = Circle | Box


def _cells(x: float, z: float, reach: float):
    """Alle Zellen, die der Kreis um (x, z) mit Radius reach berührt."""
    # math.floor, nicht int(): int() schneidet zur 0 hin ab und legt -0.5 und +0.5 in dieselbe Zelle.
    for ix in range(math.floor((x - reach) / CELL), math.floor((x + reach) / CELL) + 1):
        for iz in range(math.floor((z - reach) / CELL), math.floor((z + reach) / CELL) + 1):
            yield ix, iz  # ein Tupel ist in Python der natürliche Schlüssel, kein Zahlen-Packen nötig


class CollisionWorld:
    def __init__(self, terrain: Callable[[float, float], float] = lambda x, z: 0.0) -> None:
        self._grid: defaultdict[tuple[int, int], list[Collider]] = defaultdict(list)
        self._terrain = terrain

    def _add(self, collider: Collider, reach: float) -> Collider:
        for cell in _cells(collider.x, collider.z, reach):
            self._grid[cell].append(collider)
        return collider

    def add_circle(self, x: float, z: float, r: float, top: float = math.inf) -> Collider:
        return self._add(Circle(x, z, r, top), r)

    def add_box(self, x: float, z: float, w: float, d: float, ry: float = 0.0, top: float = math.inf) -> Collider:
        """Box mit Breite w, Tiefe d, um den Winkel ry (Bogenmaß) um die Hochachse gedreht."""
        box = Box(x, z, w / 2, d / 2, math.cos(ry), math.sin(ry), top)
        # Reichweite = halbe Diagonale: der Umkreis deckt die Box in jeder Drehung ab.
        return self._add(box, math.hypot(w, d) / 2)

    def near(self, x: float, z: float, r: float) -> list[Collider]:
        """Hindernisse aus allen Zellen, die der Kreis um (x, z) berührt. Jedes genau einmal."""
        # Ein Hindernis steht in mehreren Zellen. dict.fromkeys entfernt Doppelte und behält die
        # Reihenfolge (ein set täte das nicht, die Ergebnisse wären nicht reproduzierbar).
        # .get statt [..]: der Zugriff per Index würde im defaultdict leere Zellen anlegen.
        found = dict.fromkeys(c for cell in _cells(x, z, r) for c in self._grid.get(cell, ()))
        return list(found)

    def ground_at(self, x: float, z: float, current_y: float) -> float:
        """Höhe, auf der man an (x, z) steht, wenn die Füße gerade auf current_y sind."""
        ground = self._terrain(x, z)
        for c in self.near(x, z, 0):
            # Nur Oberkanten, die man von current_y aus erreicht. Ein Dach über dem Kopf zählt nicht.
            if c.contains(x, z) and ground < c.top <= current_y + STEP:
                ground = c.top
        return ground

    def resolve(self, pos: Position, radius: float) -> bool:
        """Schiebt pos aus allen blockierenden Hindernissen. Weil nur senkrecht zur Oberfläche
        geschoben wird, bleibt die Bewegung parallel zur Wand erhalten: die Figur gleitet."""
        hit = False
        # Mehrere Durchgänge: das Herausschieben aus A kann in B hineinführen (Ecke zwischen zwei
        # Mauern). Drei reichen in der Praxis; die feste Grenze verhindert eine Endlosschleife.
        for _ in range(3):
            moved = False
            for c in self.near(pos.x, pos.z, radius):
                # Niedrig genug zum Hinaufsteigen: blockiert nicht, ground_at hebt die Figur an.
                if pos.y + STEP < c.top and c.push(pos, radius):
                    moved = hit = True
            if not moved:
                break
        return hit


if __name__ == "__main__":
    close = lambda a, b: abs(a - b) < 1e-9

    world = CollisionWorld()
    tree = world.add_circle(0, 0, 1)  # Wand: top = inf
    world.add_circle(100, 100, 1)
    plaza = world.add_circle(40, 40, 15, top=0.3)  # großer flacher Kreis über viele Zellen

    # Raster: nur Nahes wird geliefert, und das große Hindernis trotz vieler Zellen nur einmal.
    assert world.near(0.5, 0, 0.5) == [tree]
    assert world.near(40, 40, 20).count(plaza) == 1
    assert world.near(-50, -50, 1) == []

    # Kreis: Figur (Radius 0.5) steckt im Baum und wird an den Rand geschoben.
    p = Position(0.5, 0, 0)
    assert world.resolve(p, 0.5) and close(p.x, 1.5) and close(p.z, 0)
    assert not world.resolve(p, 0.5)

    # Stufenhöhe: 0.3 hoch ist begehbar (keine Kollision, Boden hebt sich).
    assert not world.resolve(Position(40, 0, 40), 0.5)
    assert world.ground_at(40, 40, 0) == 0.3

    # Kiste 2 hoch: von unten eine Wand, von einer Höhe ab 1.4 aus begehbar.
    world.add_box(20, 0, 2, 2, top=2)
    assert world.ground_at(20, 0, 0) == 0
    assert world.ground_at(20, 0, 1.5) == 2  # 1.5 + 0.6 >= 2
    at_crate = Position(18.8, 0, 0)
    assert world.resolve(at_crate, 0.5) and close(at_crate.x, 18.5)
    assert not world.resolve(Position(18.8, 1.5, 0), 0.5)

    # Gleiten: Mauer bei x = 2..3. Die Figur wird nur in x zurückgeschoben, z bleibt erhalten.
    world.add_box(2.5, 30, 1, 10)
    slider = Position(1.8, 0, 31)
    assert world.resolve(slider, 0.5) and close(slider.x, 1.5) and slider.z == 31

    # Gedrehte Box: 4 x 1, um 45 Grad gedreht. Ihre lange Achse zeigt dann nach (cos, -sin).
    angle = math.pi / 4
    world.add_box(60, 0, 4, 1, angle)
    inside = Position(60 + 1.5 * math.cos(angle), 0, -1.5 * math.sin(angle))
    assert world.resolve(inside, 0.3)
    assert not world.resolve(inside, 0.3)
    assert not world.resolve(Position(61.9, 0, 0), 0.3)  # läge in der ungedrehten Box

    # Mittelpunkt genau im Kreiszentrum: keine Division durch 0.
    center = Position(0, 0, 0)
    assert world.resolve(center, 0.5) and close(center.x, 1.5)

    # Ecke aus zwei Mauern: nach EINEM Aufruf frei von beiden (dafür die Durchgänge in resolve).
    world.add_box(80, 0, 1, 6)       # senkrecht, x = 79.5..80.5
    world.add_box(82.5, -2.5, 6, 1)  # waagrecht, z = -3..-2
    corner = Position(80.8, 0, -1.8)
    world.resolve(corner, 0.5)
    assert not world.resolve(corner, 0.5)
    print("ok")
