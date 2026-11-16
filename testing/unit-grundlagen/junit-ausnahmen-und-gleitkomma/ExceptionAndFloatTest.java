/*
 * Ausnahmen und Kommazahlen testen (JUnit 5)
 *
 * Wozu:      Zwei Dinge, die in Tests regelmäßig schiefgehen: (1) prüfen, dass ein Aufruf die richtige
 *            Ausnahme wirft, und (2) Kommazahlen vergleichen, ohne dass der Test an der 15. Nachkommastelle
 *            scheitert.
 * Ablauf:    1. `assertThrows(Typ.class, () -> aufruf())`: der Aufruf steht in einem Lambda.
 *            2. `assertThrows` gibt die Ausnahme zurück: damit auch die Nachricht prüfen.
 *            3. Konstruktoren genauso: `() -> new Circle(-3)`.
 *            4. `assertEquals(erwartet, wert, toleranz)` für double.
 *            5. `assertDoesNotThrow` für "darf nicht abstürzen".
 * Herkunft:  java-learning: ausbildung-uebungen/src/test/java/PM/PersonTest.java, PM/PMExTest.java,
 *            Shapes/TestWorking.java, Shapes/TestFailure.java
 * Braucht:   JUnit 5 (geprüft mit junit-platform-console-standalone 1.11.4, Java 21)
 * Starten:   javac -cp junit-platform-console-standalone-1.11.4.jar -d out ExceptionAndFloatTest.java
 *            java -jar junit-platform-console-standalone-1.11.4.jar execute -cp out --select-class ExceptionAndFloatTest
 *            (in einem Maven/Gradle-Projekt: Datei nach src/test/java, dann `mvn test`)
 * Geprüft:   ja, am 2026-11-16 mit den beiden Befehlen oben (OpenJDK 21)
 *
 * Fallstricke:
 * - Ohne Lambda (`assertThrows(X.class, new Circle(-3))`) wird der Ausdruck ausgewertet, BEVOR assertThrows
 *   läuft. Die Ausnahme fliegt dann aus dem Test heraus, der Test ist rot statt grün.
 * - Im Lambda nur den EINEN Aufruf, der werfen soll. Steht die Vorbereitung mit drin und wirft dieselbe
 *   Ausnahme, ist der Test aus dem falschen Grund grün.
 * - Ein Test prüft nur, was man hineinschreibt. Im Original erwartet ein Test für einen Kreis mit Radius 3
 *   die Fläche 18,85. Das ist der Umfang (2·π·3); die Fläche ist 28,27 (π·3²). Die Formeln waren im Code
 *   vertauscht, und der Test hat den Fehler festgeschrieben, weil der Erwartungswert aus dem Programm
 *   abgelesen wurde. Erwartungswerte unabhängig ausrechnen (von Hand, Taschenrechner), nie kopieren.
 */

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/** Der Code unter Test. Im Projekt eine eigene Datei unter src/main/java. */
class Circle {
    private final double radius;

    Circle(double radius) {
        if (radius < 0) {
            throw new IllegalArgumentException("Radius darf nicht negativ sein: " + radius);
        }
        this.radius = radius;
    }

    double area() {
        return Math.PI * radius * radius;
    }

    double perimeter() {
        return 2 * Math.PI * radius;
    }

    /** Wirft eine geprüfte Ausnahme, damit auch dieser Fall vorkommt. */
    static Circle parse(String text) throws java.text.ParseException {
        try {
            return new Circle(Double.parseDouble(text.trim()));
        } catch (NumberFormatException e) {
            throw new java.text.ParseException("Keine Zahl: " + text, 0);
        }
    }
}

public class ExceptionAndFloatTest {

    // ── Ausnahmen ───────────────────────────────────────────────────────────

    @Test
    @DisplayName("negativer Radius wird im Konstruktor abgelehnt")
    void constructorRejectsNegativeRadius() {
        assertThrows(IllegalArgumentException.class, () -> new Circle(-3));
    }

    @Test
    @DisplayName("die Nachricht nennt den falschen Wert")
    void exceptionMessageNamesTheValue() {
        IllegalArgumentException e = assertThrows(IllegalArgumentException.class, () -> new Circle(-3));
        // Auf einen Teil der Nachricht prüfen, nicht auf den ganzen Satz: der Wortlaut ändert sich öfter.
        assertTrue(e.getMessage().contains("-3"), "Nachricht war: " + e.getMessage());
    }

    @Test
    @DisplayName("assertThrows akzeptiert auch Unterklassen des erwarteten Typs")
    void subclassCounts() {
        // IllegalArgumentException ist eine RuntimeException. Für "genau dieser Typ": assertThrowsExactly.
        assertThrows(RuntimeException.class, () -> new Circle(-1));
    }

    @Test
    @DisplayName("geprüfte Ausnahme: das Lambda darf sie werfen, der Test braucht kein throws")
    void checkedException() {
        java.text.ParseException e = assertThrows(java.text.ParseException.class, () -> Circle.parse("drei"));
        assertEquals("Keine Zahl: drei", e.getMessage());
    }

    @Test
    @DisplayName("gültige Eingaben werfen nicht")
    void validInputDoesNotThrow() {
        assertDoesNotThrow(() -> new Circle(0));
        // Gibt den Wert des Lambdas zurück, falls man damit weiterprüfen will.
        Circle circle = assertDoesNotThrow(() -> Circle.parse(" 2.5 "));
        assertEquals(15.708, circle.perimeter(), 0.001);
    }

    // ── Kommazahlen ─────────────────────────────────────────────────────────

    @Test
    @DisplayName("double nie exakt vergleichen")
    void doublesAreNotExact() {
        assertNotEquals(0.3, 0.1 + 0.2);          // 0.30000000000000004
        assertEquals(0.3, 0.1 + 0.2, 1e-9);       // drittes Argument = erlaubte Abweichung
    }

    @Test
    @DisplayName("Fläche und Umfang, Erwartungswerte von Hand gerechnet")
    void areaAndPerimeter() {
        Circle circle = new Circle(3);
        assertEquals(28.27, circle.area(), 0.01);       // π · 3² = 28,274...
        assertEquals(18.85, circle.perimeter(), 0.01);  // 2 · π · 3 = 18,849...
    }

    @Test
    @DisplayName("die Toleranz passt zur Größe der Zahl")
    void toleranceMatchesMagnitude() {
        // Die Toleranz ist absolut. 0.01 ist bei Radius 1000 strenger als nötig, bei 0.001 viel zu locker.
        Circle big = new Circle(1000);
        assertEquals(3_141_592.65, big.area(), 0.01);
        Circle tiny = new Circle(0.001);
        assertEquals(3.14159e-6, tiny.area(), 1e-10);
        assertNotEquals(0.0, tiny.area(), 1e-10, "mit Toleranz 0.01 wäre hier jede kleine Zahl 'gleich 0'");
    }
}
