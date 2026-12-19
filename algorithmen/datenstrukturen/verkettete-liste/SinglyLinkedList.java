/*
 * Verkettete Liste, Variante: einfach verkettet (Vorstufe, mit den typischen Fehlern)
 * Wozu:      Kleinste Form der verketteten Liste: jeder Knoten kennt nur seinen Nachfolger. Zeigt, warum Anhängen
 *            und hinten Entfernen hier teuer sind und welche Fehler beim ersten Versuch fast immer passieren.
 *            Das Gegenstück mit prev-Zeiger steht in DoublyLinkedList.java.
 * Ablauf:    1. Knoten mit value und next; die Liste merkt sich nur head und size.
 *            2. Anhängen: die ganze Kette bis zum letzten Knoten ablaufen (O(n)).
 *            3. Einfügen/Entfernen an idx: bis zum VORGÄNGER (idx - 1) laufen, denn nur er hat den Zeiger,
 *               der umgehängt werden muss.
 *            4. Hinten entfernen: den vorletzten Knoten suchen (current.next.next == null).
 * Herkunft:  eigenes Projekt (privat): LinkedList/src/MyLinkedList.java, LinkedList/src/Node.java
 * Braucht:   nichts (geprüft mit OpenJDK 21)
 * Starten:   java SinglyLinkedList.java
 * Geprüft:   ja, am 2026-11-15 mit java SinglyLinkedList.java
 */
import java.util.NoSuchElementException;

public class SinglyLinkedList<T> {
    private static final class Node<T> {
        final T value;
        Node<T> next;
        Node(T value) { this.value = value; }
    }

    // SO NICHT: ein Feld "tail" anlegen und es nur in manchen Methoden pflegen (im Original setzte add() es nie).
    // Ein halb gepflegtes Feld ist schlimmer als keines. Entweder in JEDER ändernden Methode nachführen oder,
    // wie hier, weglassen und das Ende bei Bedarf suchen.
    private Node<T> head;
    private int size = 0;

    public int size() { return size; }

    /** O(n): ohne tail muss man jedes Mal bis ans Ende laufen. n-mal anhängen kostet damit O(n²). */
    public void add(T value) {
        Node<T> node = new Node<>(value);
        if (head == null) {
            head = node;
        } else {
            Node<T> last = head;
            while (last.next != null) last = last.next;
            last.next = node;
        }
        size++;
    }

    /** Einfügen vor dem Element an idx; idx == size heißt anhängen. */
    public void add(int idx, T value) {
        if (idx < 0 || idx > size) throw new IndexOutOfBoundsException("Index out of bounds: " + idx);
        Node<T> node = new Node<>(value);
        if (idx == 0) {
            node.next = head;
            head = node;
        } else {
            // SO NICHT: for (i = 0; i < idx; i++) -> landet AUF dem Knoten idx und fügt eine Stelle zu weit
            // hinten ein (und läuft bei idx == size in eine NullPointerException).
            // SO RICHTIG: bis idx - 1, zum Vorgänger.
            Node<T> before = nodeAt(idx - 1);
            node.next = before.next;   // Reihenfolge wichtig: erst den Rest an den neuen Knoten hängen,
            before.next = node;        // dann den Vorgänger umbiegen. Andersherum ist der Rest verloren.
        }
        size++;
    }

    /** SO NICHT: "idx > size" prüfen. Dann ist idx == size erlaubt und liefert null bzw. eine NullPointerException.
     *  Lesen und Entfernen brauchen ">=", nur Einfügen darf "== size". */
    public T get(int idx) {
        if (idx < 0 || idx >= size) throw new IndexOutOfBoundsException("Index out of bounds: " + idx);
        return nodeAt(idx).value;
    }

    public T removeFirst() {
        // Das Original druckte hier "Liste leer" und gab null zurück. Eine Datenstruktur schreibt nichts auf die
        // Konsole; der Aufrufer bekommt eine Ausnahme und entscheidet selbst.
        if (head == null) throw new NoSuchElementException("List is empty");
        T value = head.value;
        head = head.next;
        size--;
        return value;
    }

    /** O(n): man braucht den VORLETZTEN Knoten, um dessen next zu kappen, und zurücklaufen geht nicht. */
    public T removeLast() {
        if (head == null) throw new NoSuchElementException("List is empty");
        if (head.next == null) return removeFirst();   // nur ein Element: current.next.next gäbe eine NPE
        Node<T> current = head;
        while (current.next.next != null) current = current.next;
        T value = current.next.value;
        current.next = null;
        size--;
        return value;
    }

    public T remove(int idx) {
        if (idx < 0 || idx >= size) throw new IndexOutOfBoundsException("Index out of bounds: " + idx);
        if (idx == 0) return removeFirst();
        Node<T> before = nodeAt(idx - 1);
        Node<T> removed = before.next;
        before.next = removed.next;    // gilt auch fürs letzte Element (removed.next ist dann null)
        size--;
        return removed.value;
    }

    private Node<T> nodeAt(int idx) {
        Node<T> current = head;
        for (int i = 0; i < idx; i++) current = current.next;
        return current;
    }

    /** SO NICHT: vor jedes Element ", " setzen und den Überschuss mit sb.delete(1, 3) wieder wegschneiden.
     *  SO RICHTIG: das Trennzeichen nur setzen, wenn schon ein Element davor steht. Die leere Liste ist "[]",
     *  kein Sonderwort wie "Leer.", damit die Ausgabe immer dieselbe Form hat. */
    @Override
    public String toString() {
        StringBuilder sb = new StringBuilder("[");
        for (Node<T> n = head; n != null; n = n.next) {
            if (n != head) sb.append(", ");
            sb.append(n.value);
        }
        return sb.append("]").toString();
    }

    // ---- Demo ----
    private static void check(boolean ok, String what) {
        if (!ok) throw new AssertionError(what);
    }

    public static void main(String[] args) {
        SinglyLinkedList<Integer> list = new SinglyLinkedList<>();
        check(list.toString().equals("[]"), "leere Liste");
        list.add(10);
        list.add(30);
        list.add(1, 20);             // genau zwischen 10 und 30, nicht eine Stelle dahinter
        list.add(0, 5);
        list.add(list.size(), 40);
        check(list.toString().equals("[5, 10, 20, 30, 40]"), list.toString());

        check(list.remove(2) == 20 && list.removeLast() == 40 && list.removeFirst() == 5, "entfernen");
        check(list.toString().equals("[10, 30]") && list.size() == 2, list.toString());
        check(list.remove(1) == 30 && list.removeLast() == 10 && list.size() == 0, "bis leer");

        try { list.get(0); check(false, "get(size) muss werfen"); }
        catch (IndexOutOfBoundsException expected) { }
        try { list.removeLast(); check(false, "leere Liste muss werfen"); }
        catch (NoSuchElementException expected) { }
        System.out.println("ok");
    }
}
