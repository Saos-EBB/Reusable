/*
 * Queue als Hülle um die verkettete Liste (Komposition)
 * Wozu:      Eine Warteschlange (FIFO) soll nur "hinten anstellen" und "vorn wegnehmen" können. Statt von der
 *            Liste zu erben, hält die Queue die Liste als privates Feld und reicht nur diese Operationen durch.
 * Ablauf:    1. Die Liste (hier java.util.LinkedList, doppelt verkettet) ist ein privates, finales Feld.
 *            2. enqueue -> hinten anhängen; dequeue -> vorn entfernen (beides O(1) auf einer verketteten Liste).
 *            3. dequeue(n) prüft ZUERST, ob n Elemente da sind, und entnimmt erst dann (alles oder nichts).
 *            4. Leere Queue ist ein Fehler mit eigener, klarer Ausnahme.
 * Herkunft:  eigenes Projekt (privat): datastructures/MyQueue.java (dort um die eigene MyDoubleLinkedList gebaut;
 *            die eigene Liste steht hier im Nachschlagewerk unter datenstrukturen/verkettete-liste)
 * Braucht:   nichts (geprüft mit OpenJDK 21)
 * Starten:   java LinkedQueue.java
 * Geprüft:   ja, am 2026-11-15 mit java LinkedQueue.java
 */
import java.util.ArrayList;
import java.util.LinkedList;
import java.util.List;
import java.util.NoSuchElementException;

/** Generisch, weil die Liste darunter es auch ist. Das Original war auf int festgelegt, ohne dass etwas dafür sprach. */
public class LinkedQueue<T> {
    // Komposition statt "extends LinkedList<T>": Mit Vererbung hätte die Queue auch add(index, e), remove(index),
    // removeLast() usw. Jeder könnte sich in der Mitte vordrängeln und die FIFO-Zusage wäre nichts wert.
    // So ist die öffentliche Fläche genau das, was hier steht, und die Liste dahinter lässt sich austauschen.
    private final LinkedList<T> items = new LinkedList<>();

    public void enqueue(T value) {
        items.addLast(value);
    }

    /** Nimmt das älteste Element. Prüfen und Entnehmen in EINEM Schritt: das Original las früher erst get(0) und
     *  rief danach getrennt behead() auf; bei leerer Queue kam so ein unklarer Fehler aus dem Inneren der Liste. */
    public T dequeue() {
        if (items.isEmpty()) throw new NoSuchElementException("Queue is empty!");
        return items.removeFirst();
    }

    /** Nimmt n Elemente auf einmal. Erst prüfen, dann entnehmen: Würde man einfach n-mal dequeue() rufen und
     *  mittendrin scheitern, wären die ersten Elemente schon weg und der Aufrufer hätte sie nie bekommen. */
    public List<T> dequeue(int n) {
        if (n < 0 || n > items.size())
            throw new IllegalArgumentException("Not enough elements in queue: wanted " + n + ", have " + items.size());
        List<T> result = new ArrayList<>(n);
        for (int i = 0; i < n; i++) result.add(items.removeFirst());
        return result;
    }

    public int size() { return items.size(); }

    @Override
    public String toString() { return items.toString(); }

    // ---- Demo ----
    private static void check(boolean ok, String what) {
        if (!ok) throw new AssertionError(what);
    }

    public static void main(String[] args) {
        LinkedQueue<Integer> queue = new LinkedQueue<>();
        for (int i = 1; i <= 5; i++) queue.enqueue(i);

        check(queue.dequeue() == 1, "FIFO: das älteste zuerst");
        check(queue.dequeue(2).equals(List.of(2, 3)), "zwei auf einmal, in Reihenfolge");

        try { queue.dequeue(3); check(false, "nur 2 da, 3 verlangt"); }
        catch (IllegalArgumentException expected) { }
        check(queue.size() == 2 && queue.toString().equals("[4, 5]"), "fehlgeschlagenes dequeue(n) nimmt nichts weg");

        queue.dequeue(2);
        try { queue.dequeue(); check(false, "leere Queue muss werfen"); }
        catch (NoSuchElementException expected) { }
        System.out.println("ok");
    }
}
