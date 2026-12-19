/*
 * JUnit 5: Aufbau, frisches Objekt je Test, Grundzusicherungen
 *
 * Wozu:      Grundgerüst einer Testklasse. Jeder Test prüft genau ein Verhalten und bekommt ein eigenes,
 *            frisches Objekt, damit kein Test vom Ergebnis eines anderen abhängt.
 * Ablauf:    1. Feld für das Objekt unter Test, `@BeforeEach` legt es vor JEDEM Test neu an.
 *            2. Pro Verhalten eine `@Test`-Methode: vorbereiten, ausführen, zusichern.
 *            3. Normalfälle: Größe nach Einfügen, Reihenfolge beim Entnehmen, mehrere entnehmen.
 *            4. Randfälle ausdrücklich: leere Queue, null, nicht vorhandener Eintrag, Groß-/Kleinschreibung.
 * Herkunft:  eigenes Projekt (privat): datastructures/MyQueueTest.java
 *            java-learning: ausbildung-uebungen/src/test/java/PM/PMTest.java
 * Braucht:   JUnit 5 (geprüft mit junit-platform-console-standalone 1.11.4, Java 21)
 * Starten:   javac -cp junit-platform-console-standalone-1.11.4.jar -d out QueueBasicsTest.java
 *            java -jar junit-platform-console-standalone-1.11.4.jar execute -cp out --select-class QueueBasicsTest
 *            (in einem Maven/Gradle-Projekt: Datei nach src/test/java, dann `mvn test`)
 * Geprüft:   ja, am 2026-11-16 mit den beiden Befehlen oben (OpenJDK 21)
 *
 * Fallstricke:
 * - Reihenfolge der Argumente: `assertEquals(erwartet, tatsächlich, meldung)`. Vertauscht läuft der Test
 *   zwar gleich, aber die Fehlermeldung ("expected <x> but was <y>") lügt dann.
 * - Arrays mit `assertArrayEquals` vergleichen. `assertEquals` auf zwei Arrays vergleicht die Referenzen
 *   und scheitert auch bei gleichem Inhalt.
 * - Ohne `@BeforeEach` (z. B. ein `static`-Objekt für alle Tests) hängt das Ergebnis von der Reihenfolge
 *   der Tests ab, und die ist bei JUnit 5 nicht zugesichert.
 * - Die Meldung (3. Argument) sagt, was gelten SOLL. Sie erscheint nur, wenn der Test scheitert.
 */

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.NoSuchElementException;

import static org.junit.jupiter.api.Assertions.*;

// ---- Code unter Test (im echten Projekt in src/main/java) -----------------------------------------------

/** Warteschlange für Namen: vorne entnehmen, hinten anstellen. */
class NameQueue {
    private final List<String> items = new ArrayList<>();

    void enqueue(String name) {
        items.add(name);
    }

    String dequeue() {
        if (items.isEmpty()) throw new NoSuchElementException("queue is empty");
        return items.remove(0);
    }

    String[] dequeue(int count) {
        String[] out = new String[count];
        for (int i = 0; i < count; i++) out[i] = dequeue();
        return out;
    }

    /** Entfernt alle Einträge mit diesem Namen, Groß-/Kleinschreibung egal. null und Unbekanntes: nichts tun. */
    void remove(String name) {
        if (name == null) return;
        items.removeIf(item -> item.equalsIgnoreCase(name));
    }

    int size() {
        return items.size();
    }

    /** Kopie, damit Aufrufer (auch Tests) den inneren Zustand nicht verändern können. */
    List<String> items() {
        return List.copyOf(items);
    }
}

// ---- Tests ----------------------------------------------------------------------------------------------

public class QueueBasicsTest {
    private NameQueue queue;

    // Läuft vor jedem einzelnen Test. JUnit legt zusätzlich je Test eine neue Instanz der Testklasse an.
    @BeforeEach
    void setUp() {
        queue = new NameQueue();
    }

    @Test
    @DisplayName("Einfügen erhöht die Größe")
    void enqueueIncreasesSize() {
        queue.enqueue("Ada");
        queue.enqueue("Bob");

        assertEquals(2, queue.size());
    }

    @Test
    @DisplayName("Entnommen wird, wer zuerst kam")
    void dequeueReturnsOldestFirst() {
        queue.enqueue("Ada");
        queue.enqueue("Bob");

        String first = queue.dequeue();

        assertEquals("Ada", first, "Das erste Element muss Ada sein.");
        assertEquals(1, queue.size(), "Nach dem Entnehmen bleibt ein Element.");
    }

    @Test
    @DisplayName("Mehrere entnehmen liefert ein Array in Einfüge-Reihenfolge")
    void dequeueManyReturnsArray() {
        queue.enqueue("Ada");
        queue.enqueue("Bob");
        queue.enqueue("Cy");

        assertArrayEquals(new String[] {"Ada", "Bob"}, queue.dequeue(2));
        assertEquals(1, queue.size());
    }

    @Test
    @DisplayName("Entnehmen aus leerer Queue wirft")
    void dequeueOnEmptyThrows() {
        // Aufruf als Lambda, sonst fliegt die Ausnahme, bevor assertThrows sie fangen kann.
        assertThrows(NoSuchElementException.class, () -> queue.dequeue());
    }

    @Test
    @DisplayName("Entfernen ignoriert Groß-/Kleinschreibung")
    void removeIsCaseInsensitive() {
        queue.enqueue("Ada");

        queue.remove("ADA");

        assertTrue(queue.items().isEmpty(), "Nach dem Entfernen muss die Queue leer sein.");
    }

    @Test
    @DisplayName("Entfernen eines unbekannten Namens ändert nichts")
    void removeUnknownChangesNothing() {
        queue.enqueue("Ada");

        queue.remove("Zoe");

        assertEquals(List.of("Ada"), queue.items());
    }

    @Test
    @DisplayName("Entfernen von null stürzt nicht ab und ändert nichts")
    void removeNullDoesNotThrow() {
        queue.enqueue("Ada");

        assertDoesNotThrow(() -> queue.remove(null));
        assertEquals(1, queue.size());
    }

    @Test
    @DisplayName("Jeder Test beginnt mit leerer Queue")
    void startsEmpty() {
        // Wäre die Queue zwischen den Tests geteilt, stünde hier je nach Reihenfolge etwas anderes.
        assertEquals(0, queue.size());
    }
}
