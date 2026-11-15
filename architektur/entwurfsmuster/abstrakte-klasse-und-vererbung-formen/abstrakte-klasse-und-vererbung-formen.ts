/*
 * Abstrakte Basisklasse, Unterklassen, Polymorphie (Formen)
 *
 * Wozu:      Eine abstrakte Klasse legt fest, was jede Form können muss (Fläche, Umfang), und enthält, was
 *            alle gemeinsam haben. Der Aufrufer arbeitet nur mit dem Basistyp.
 * Ablauf:    1. abstract class Shape mit gemeinsamen Feldern und abstrakten Methoden.
 *            2. Circle und Rectangle erben und füllen die Methoden aus; Argumente prüft der Konstruktor.
 *            3. Square erbt von Rectangle und reicht nur die Seitenlänge doppelt durch.
 *            4. Der Aufrufer hält ein Shape[] und ruft dieselbe Methode auf jeder Form auf.
 * Herkunft:  java-learning: ausbildung-uebungen/src/main/java/Shapes/ (Java-Original, hier übertragen)
 * Braucht:   nichts (Node 22 führt .ts direkt aus)
 * Starten:   node abstrakte-klasse-und-vererbung-formen.ts
 * Geprüft:   ja, am 2026-11-15 mit node abstrakte-klasse-und-vererbung-formen.ts
 */
import assert from 'node:assert/strict';

// "abstract" gibt es nur für den Compiler; zur Laufzeit ist Shape eine gewöhnliche Klasse.
// Wenn es keinen gemeinsamen Code gäbe, wäre in TypeScript ein interface die bessere Wahl.
abstract class Shape {
  // Felder ausgeschrieben statt als Parameter-Eigenschaft (constructor(readonly color …)):
  // Node entfernt beim direkten Ausführen nur Typen und lehnt diese Kurzform ab.
  readonly color: string;
  readonly filled: boolean;

  constructor(color: string, filled: boolean) {
    this.color = color;
    this.filled = filled;
  }

  abstract get area(): number;      // als Getter: liest sich wie eine Eigenschaft, wird aber berechnet
  abstract get perimeter(): number;

  // Gemeinsamer Code in der Basis, der die abstrakten Teile benutzt (Schablonenmethode im Kleinen).
  describe(): string {
    return `${this.constructor.name}: Fläche ${this.area.toFixed(2)}, Umfang ${this.perimeter.toFixed(2)}`;
  }
}

class Circle extends Shape {
  readonly radius: number;

  constructor(color: string, filled: boolean, radius: number) {
    super(color, filled); // vor dem ersten Zugriff auf this, sonst Fehler
    // !(x > 0) statt x <= 0: so fällt auch NaN durch, das bei Zahlen aus Eingaben schnell entsteht.
    if (!(radius > 0)) throw new RangeError('Radius has to be > 0');
    this.radius = radius;
  }

  // "override" prüft der Compiler: gibt es die Methode in der Basis nicht (Tippfehler), ist das ein Fehler.
  override get area(): number { return Math.PI * this.radius ** 2; }
  override get perimeter(): number { return 2 * Math.PI * this.radius; }
}

class Rectangle extends Shape {
  readonly width: number;
  readonly length: number;

  constructor(color: string, filled: boolean, width: number, length: number) {
    super(color, filled);
    if (!(width > 0) || !(length > 0)) throw new RangeError('Value has to be > 0');
    this.width = width;
    this.length = length;
  }

  override get area(): number { return this.width * this.length; }
  override get perimeter(): number { return 2 * (this.width + this.length); }
}

// Standardbeispiel zum Ersetzbarkeitsprinzip: mit veränderlicher Breite wäre ein Square kein vollwertiges
// Rectangle mehr. Hier unkritisch, weil alle Felder readonly sind.
class Square extends Rectangle {
  constructor(color: string, filled: boolean, side: number) {
    super(color, filled, side, side);
  }
}

// ---------- Demo ----------
const shapes: Shape[] = [new Circle('blue', true, 3), new Rectangle('yellow', true, 10, 5), new Square('purple', false, 10)];
for (const s of shapes) console.log(s.describe()); // welches area läuft, entscheidet das Objekt

const close = (a: number, b: number) => Math.abs(a - b) < 1e-9;
// Im Java-Original waren Kreisfläche/-umfang vertauscht und der Rechteck-Umfang (w * l) * 2: deshalb mit Zahlen.
assert.ok(close(shapes[0].area, Math.PI * 9) && close(shapes[0].perimeter, 2 * Math.PI * 3));
assert.ok(close(shapes[1].area, 50) && close(shapes[1].perimeter, 30));
assert.ok(close(shapes[2].area, 100) && close(shapes[2].perimeter, 40));
assert.ok(shapes[2] instanceof Rectangle && shapes[2] instanceof Shape);
assert.throws(() => new Square('red', false, 0), RangeError);
assert.throws(() => new Circle('red', false, Number.NaN), RangeError);
console.log('ok');
