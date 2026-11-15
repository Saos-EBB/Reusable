/*
 * Abstrakte Basisklasse, Unterklassen, Polymorphie (Formen)
 *
 * Wozu:      Eine abstrakte Klasse legt fest, was jede Form können muss (Fläche, Umfang), und enthält, was
 *            alle gemeinsam haben. Der Aufrufer arbeitet nur mit dem Basistyp und muss die konkreten
 *            Formen nicht kennen.
 * Ablauf:    1. Abstrakte Basisklasse Shape mit gemeinsamen Feldern und abstrakten Methoden.
 *            2. Circle und Rectangle erben und füllen die Methoden aus; Argumente prüft der Konstruktor.
 *            3. Square erbt von Rectangle und reicht nur die Seitenlänge doppelt durch.
 *            4. Der Aufrufer hält eine Liste von Shape und ruft dieselbe Methode auf jeder Form auf.
 * Herkunft:  java-learning: ausbildung-uebungen/src/main/java/Shapes/ (Shapes.java, Circle.java,
 *            Rectangle.java, Square.java, Main.java)
 * Braucht:   Java 17 oder neuer (geprüft mit OpenJDK 21), sonst nichts
 * Starten:   java Shapes.java
 * Geprüft:   ja, am 2026-11-15 mit java Shapes.java
 */
import java.util.List;

// Steht als Erstes in der Datei: "java Datei.java" startet die erste Klasse.
public class Shapes {
    public static void main(String[] args) {
        // Der Aufrufer kennt nur Shape. Welche getArea() läuft, entscheidet sich zur Laufzeit am Objekt.
        List<Shape> shapes = List.of(
                new Circle("blue", true, 3),
                new Rectangle("yellow", true, 10, 5),
                new Square("purple", false, 10));
        for (Shape s : shapes) {
            System.out.printf("%-9s Fläche %7.2f  Umfang %6.2f%n", s.getClass().getSimpleName(), s.getArea(), s.getPerimeter());
        }

        // Im Original waren genau diese Formeln falsch (Fläche und Umfang beim Kreis vertauscht,
        // Rechteck-Umfang als (w * l) * 2). Deshalb hier mit Zahlen geprüft.
        check(close(shapes.get(0).getArea(), Math.PI * 9), "Kreisfläche = pi * r^2");
        check(close(shapes.get(0).getPerimeter(), 2 * Math.PI * 3), "Kreisumfang = 2 * pi * r");
        check(close(shapes.get(1).getArea(), 50), "Rechteckfläche = w * l");
        check(close(shapes.get(1).getPerimeter(), 30), "Rechteckumfang = 2 * (w + l)");
        check(close(shapes.get(2).getArea(), 100) && close(shapes.get(2).getPerimeter(), 40), "Quadrat erbt beide Formeln");

        // Ungültige Werte scheitern im Konstruktor, auch über Square (die Prüfung sitzt in Rectangle).
        boolean rejected = false;
        try {
            new Square("red", false, 0);
        } catch (IllegalArgumentException e) {
            rejected = true;
        }
        check(rejected, "Seite 0 muss abgelehnt werden");
        System.out.println("ok");
    }

    static boolean close(double a, double b) { return Math.abs(a - b) < 1e-9; }

    // Eigene Prüfung statt assert: assert ist ohne -ea abgeschaltet und würde dann still nichts prüfen.
    static void check(boolean condition, String what) {
        if (!condition) throw new AssertionError(what);
    }
}

// abstract: von Shape selbst gibt es keine Objekte. Die Klasse sammelt das Gemeinsame und gibt vor,
// was jede Unterklasse liefern MUSS. Fehlt eine der abstrakten Methoden, übersetzt die Unterklasse nicht.
abstract class Shape {
    private final String color;
    private final boolean filled; // boolean statt Boolean: das Objekt-Boolean könnte null sein

    protected Shape(String color, boolean filled) {
        this.color = color;
        this.filled = filled;
    }

    public abstract double getArea();
    public abstract double getPerimeter();

    public String getColor() { return color; }
    public boolean isFilled() { return filled; }
}

class Circle extends Shape {
    private final double radius;

    Circle(String color, boolean filled, double radius) {
        super(color, filled); // muss die erste Anweisung sein: erst der Teil der Basisklasse, dann der eigene
        if (radius <= 0) throw new IllegalArgumentException("Radius has to be > 0");
        this.radius = radius;
    }

    // @Override ist freiwillig, aber nützlich: bei einem Tippfehler im Namen (getArae) meldet der Compiler
    // einen Fehler, statt still eine neue Methode anzulegen.
    @Override
    public double getArea() { return Math.PI * radius * radius; }

    @Override
    public double getPerimeter() { return 2 * Math.PI * radius; }
}

class Rectangle extends Shape {
    private final double width;
    private final double length;

    Rectangle(String color, boolean filled, double width, double length) {
        super(color, filled);
        if (width <= 0 || length <= 0) throw new IllegalArgumentException("Value has to be > 0");
        this.width = width;
        this.length = length;
    }

    @Override
    public double getArea() { return width * length; }

    @Override
    public double getPerimeter() { return 2 * (width + length); }
}

// Quadrat-erbt-von-Rechteck ist das Standardbeispiel zum Ersetzbarkeitsprinzip (Liskov): Sobald Rectangle
// setWidth() hätte, könnte man ein Square damit "unquadratisch" machen, oder Square müsste setWidth so
// überschreiben, dass Code für Rechtecke überrascht wird. Hier geht es gut, weil die Felder final sind:
// ein unveränderliches Quadrat IST ein Rechteck.
class Square extends Rectangle {
    Square(String color, boolean filled, double side) {
        super(color, filled, side, side);
    }
}
