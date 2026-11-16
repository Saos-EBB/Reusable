/*
 * Maven-Projekt: Ordneraufbau und `mvn test` (die Klasse unter Test)
 *
 * Wozu:      Zeigt die Produktiv-Klasse eines Maven-Projekts, so wie sie unter
 *            src/main/java/demo/queue/BoundedQueue.java liegt. Der Aufbau drumherum (Ordnerbaum,
 *            pom.xml, JUnit-Testklasse, Befehle) steht in maven-standardaufbau.md daneben.
 * Ablauf:    1. `package demo.queue;` muss zum Ordnerpfad unter src/main/java passen.
 *            2. Öffentliche Methoden sind die Schnittstelle.
 *            3. Paketsichtbare Methoden (ohne Modifier) sind für den Test gedacht: Die Testklasse
 *               liegt unter src/test/java im SELBEN Paket und darf sie aufrufen, fremder Code nicht.
 *            4. Die main-Methode unten ist nur die Demo für dieses Nachschlagewerk; im Maven-Projekt
 *               übernimmt das die Testklasse.
 * Herkunft:  java-learning: ausbildung-uebungen/src/main/java/LinkedLists/src/MyQueue.java (Anfang),
 *            ausbildung-uebungen/src/test/java/LinkedLists/src/MyQueueTest.java (Anfang)
 * Braucht:   JDK 17 oder neuer; für `mvn test` Maven 3.9 und JUnit 5 (siehe .md).
 * Starten:   java BoundedQueue.java            (einzeln, ohne Maven)
 *            mvn test                          (im Maven-Projekt, siehe maven-standardaufbau.md)
 * Geprüft:   ja, am 2026-11-16 mit `java BoundedQueue.java` und mit `mvn test` in einem Temp-Projekt,
 *            das aus dieser Datei und den Blöcken der .md aufgebaut wurde (Maven 3.9.11, 3 Tests grün).
 */
package demo.queue;

import java.util.ArrayDeque;
import java.util.NoSuchElementException;

public class BoundedQueue {
    private final ArrayDeque<Integer> items = new ArrayDeque<>();
    private final int capacity;

    public BoundedQueue(int capacity) {
        if (capacity < 1) {
            throw new IllegalArgumentException("capacity muss mindestens 1 sein");
        }
        this.capacity = capacity;
    }

    /** Hängt hinten an. false, wenn die Schlange voll ist. */
    public boolean enqueue(int value) {
        if (items.size() == capacity) {
            return false;
        }
        items.addLast(value);
        return true;
    }

    /** Nimmt das vorderste Element heraus. */
    public int dequeue() {
        if (items.isEmpty()) {
            throw new NoSuchElementException("Schlange ist leer");
        }
        return items.removeFirst();
    }

    public int size() {
        return items.size();
    }

    // Kein Modifier = paketsichtbar. Gehört nicht zur öffentlichen Schnittstelle, aber der Test im
    // selben Paket kann damit den inneren Zustand prüfen, ohne dass man die Methode public machen
    // oder mit Reflection arbeiten müsste.
    int freeSlots() {
        return capacity - items.size();
    }

    public static void main(String[] args) {
        BoundedQueue queue = new BoundedQueue(2);
        check(queue.enqueue(10) && queue.enqueue(20), "zwei Elemente passen hinein");
        check(!queue.enqueue(30), "das dritte wird abgelehnt");
        check(queue.freeSlots() == 0, "voll");
        check(queue.dequeue() == 10, "FIFO: das erste kommt zuerst heraus");
        check(queue.size() == 1 && queue.freeSlots() == 1, "ein Platz frei");
        queue.dequeue();
        try {
            queue.dequeue();
            check(false, "leere Schlange muss werfen");
        } catch (NoSuchElementException expected) {
            // gewollt
        }
        System.out.println("ok");
    }

    // Eigene Prüfung statt `assert`: Das Schlüsselwort ist ohne `java -ea` wirkungslos.
    private static void check(boolean condition, String message) {
        if (!condition) {
            throw new AssertionError(message);
        }
    }
}
