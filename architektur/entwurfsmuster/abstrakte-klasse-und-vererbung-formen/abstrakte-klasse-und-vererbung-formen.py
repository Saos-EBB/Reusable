"""
Abstrakte Basisklasse, Unterklassen, Polymorphie (Formen)

Wozu:      Eine abstrakte Klasse legt fest, was jede Form können muss (Fläche, Umfang), und enthält, was
           alle gemeinsam haben. Der Aufrufer arbeitet nur mit dem Basistyp.
Ablauf:    1. Shape erbt von ABC, die Pflichtmethoden tragen @abstractmethod.
           2. Circle und Rectangle erben und füllen sie aus; Argumente prüft __init__.
           3. Square erbt von Rectangle und reicht nur die Seitenlänge doppelt durch.
           4. Der Aufrufer hält eine Liste von Shape und ruft dieselbe Eigenschaft auf jeder Form ab.
Herkunft:  java-learning: ausbildung-uebungen/src/main/java/Shapes/ (Java-Original, hier übertragen)
Braucht:   nichts (Python 3.13, nur Standardbibliothek)
Starten:   python3 abstrakte-klasse-und-vererbung-formen.py
Geprüft:   ja, am 2026-11-15 mit python3 abstrakte-klasse-und-vererbung-formen.py
"""
import math
from abc import ABC, abstractmethod


class Shape(ABC):
    # Ohne ABC als Basis wäre @abstractmethod wirkungslos: erst ABC verhindert, dass man Shape() oder eine
    # unvollständige Unterklasse anlegen kann. Der Fehler kommt beim Anlegen des Objekts, nicht beim Import.
    def __init__(self, color: str, filled: bool) -> None:
        self.color = color
        self.filled = filled

    @property
    @abstractmethod  # Reihenfolge wichtig: @property außen, @abstractmethod innen
    def area(self) -> float: ...

    @property
    @abstractmethod
    def perimeter(self) -> float: ...

    # Gemeinsamer Code in der Basis, der die abstrakten Teile benutzt.
    def describe(self) -> str:
        return f"{type(self).__name__}: Fläche {self.area:.2f}, Umfang {self.perimeter:.2f}"


class Circle(Shape):
    def __init__(self, color: str, filled: bool, radius: float) -> None:
        # Anders als in Java ruft Python den Basis-Konstruktor nicht von selbst auf. Vergisst man
        # super().__init__, fehlen color und filled, und das fällt erst beim ersten Zugriff auf.
        super().__init__(color, filled)
        if not radius > 0:  # "not x > 0" statt "x <= 0": fängt auch NaN
            raise ValueError("Radius has to be > 0")
        self.radius = radius

    @property
    def area(self) -> float:
        return math.pi * self.radius**2

    @property
    def perimeter(self) -> float:
        return 2 * math.pi * self.radius


class Rectangle(Shape):
    def __init__(self, color: str, filled: bool, width: float, length: float) -> None:
        super().__init__(color, filled)
        if not (width > 0 and length > 0):
            raise ValueError("Value has to be > 0")
        self.width = width
        self.length = length

    @property
    def area(self) -> float:
        return self.width * self.length

    @property
    def perimeter(self) -> float:
        return 2 * (self.width + self.length)


class Square(Rectangle):
    # Standardbeispiel zum Ersetzbarkeitsprinzip: Python-Attribute sind von außen änderbar, also kann man
    # square.width = 3 setzen und hat ein "Quadrat" mit zwei Seitenlängen. Wer das ausschließen will,
    # macht die Formen unveränderlich (z. B. @dataclass(frozen=True)) oder lässt Square nicht von
    # Rectangle erben.
    def __init__(self, color: str, filled: bool, side: float) -> None:
        super().__init__(color, filled, side, side)


if __name__ == "__main__":
    shapes: list[Shape] = [Circle("blue", True, 3), Rectangle("yellow", True, 10, 5), Square("purple", False, 10)]
    for s in shapes:
        print(s.describe())  # welches area läuft, entscheidet das Objekt

    # Im Java-Original waren Kreisfläche/-umfang vertauscht und der Rechteck-Umfang (w * l) * 2: mit Zahlen prüfen.
    circle, rectangle, square = shapes
    assert math.isclose(circle.area, math.pi * 9) and math.isclose(circle.perimeter, 2 * math.pi * 3)
    assert math.isclose(rectangle.area, 50) and math.isclose(rectangle.perimeter, 30)
    assert math.isclose(square.area, 100) and math.isclose(square.perimeter, 40)
    assert isinstance(square, Rectangle) and isinstance(square, Shape)

    for build in (lambda: Shape("x", True), lambda: Square("red", False, 0), lambda: Circle("red", False, math.nan)):
        try:
            build()
        except (TypeError, ValueError):  # TypeError: abstrakte Klasse lässt sich nicht anlegen
            pass
        else:
            raise AssertionError("hätte scheitern müssen")
    print("ok")
