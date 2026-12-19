/*
 * Verkettete Liste, Variante: doppelt verkettet mit head/tail (generisch)
 * Wozu:      Liste, bei der Einfügen und Entfernen an beiden Enden O(1) kostet, weil jeder Knoten Vorgänger und
 *            Nachfolger kennt. Grundlage für Queue und Deque. Die einfache Vorstufe steht in SinglyLinkedList.java.
 * Ablauf:    1. Knoten mit value, prev, next; die Liste merkt sich head, tail und size.
 *            2. Anhängen: neuen Knoten hinter tail hängen, tail weiterrücken (kein Durchlaufen).
 *            3. Einfügen/Entfernen in der Mitte: Knoten suchen (vom näheren Ende aus), dann vier bzw. zwei
 *               Zeiger umhängen.
 *            4. Ränder gesondert behandeln: leere Liste, Index 0, Index size, letztes Element.
 * Herkunft:  eigenes Projekt (privat): datastructures/MyDoubleLinkedList.java, datastructures/Node.java
 * Braucht:   nichts (geprüft mit OpenJDK 21)
 * Starten:   java DoublyLinkedList.java
 * Geprüft:   ja, am 2026-11-15 mit java DoublyLinkedList.java
 */
import java.util.NoSuchElementException;

public class DoublyLinkedList<T> {
    // Der Knoten ist privat. Das Original gab Node<T> nach außen: damit kann ein Aufrufer an next/prev drehen
    // und die Liste zerstören, ohne dass size es merkt. Nach außen gehen hier nur Werte (T).
    private static final class Node<T> {
        T value;
        Node<T> prev, next;
        Node(T value) { this.value = value; }
    }

    private Node<T> head, tail;
    private int size = 0;

    public int size() { return size; }

    /** Hinten anhängen, O(1) dank tail. */
    public void add(T value) {
        Node<T> node = new Node<>(value);
        if (head == null) {
            head = tail = node;           // leere Liste: der Knoten ist Anfang UND Ende
        } else {
            node.prev = tail;
            tail.next = node;
            tail = node;
        }
        size++;
    }

    /** Einfügen vor dem Element an idx. idx == size ist erlaubt und heißt anhängen. */
    public void add(int idx, T value) {
        if (idx < 0 || idx > size) throw new IndexOutOfBoundsException("Index out of bounds: " + idx);
        if (idx == size) { add(value); return; }   // deckt auch die leere Liste ab (0 == 0)
        Node<T> after = nodeAt(idx);               // das Original lief hier immer von vorn; nodeAt nimmt das nähere Ende
        Node<T> node = new Node<>(value);
        // Vier Zeiger: zwei am neuen Knoten, je einer an den Nachbarn.
        node.next = after;
        node.prev = after.prev;
        if (after.prev == null) head = node;       // Einfügen ganz vorn: es gibt keinen Vorgänger, head rückt um
        else after.prev.next = node;
        after.prev = node;
        size++;
    }

    public T get(int idx) {
        checkIndex(idx);
        return nodeAt(idx).value;
    }

    public T removeFirst() {
        if (head == null) throw new NoSuchElementException("List is empty");
        T value = head.value;
        head = head.next;
        if (head != null) head.prev = null;
        else tail = null;                          // das war das letzte Element: head UND tail müssen null werden,
        size--;                                    // sonst zeigt tail auf einen Knoten, der nicht mehr zur Liste gehört
        return value;
    }

    public T removeLast() {
        if (tail == null) throw new NoSuchElementException("List is empty");
        T value = tail.value;
        tail = tail.prev;
        if (tail != null) tail.next = null;
        else head = null;
        size--;
        return value;
    }

    public T remove(int idx) {
        checkIndex(idx);
        if (idx == 0) return removeFirst();        // Ränder an die Spezialfälle abgeben,
        if (idx == size - 1) return removeLast();  // danach hat der Knoten sicher zwei Nachbarn
        Node<T> node = nodeAt(idx);
        node.prev.next = node.next;
        node.next.prev = node.prev;
        size--;
        return node.value;
    }

    /** Vom näheren Ende loslaufen: höchstens size/2 Schritte. Das ist der Gewinn der prev-Zeiger beim Suchen. */
    private Node<T> nodeAt(int idx) {
        Node<T> current;
        if (idx < size / 2) {
            current = head;
            for (int i = 0; i < idx; i++) current = current.next;
        } else {
            current = tail;
            for (int i = size - 1; i > idx; i--) current = current.prev;
        }
        return current;
    }

    private void checkIndex(int idx) {
        if (idx < 0 || idx >= size) throw new IndexOutOfBoundsException("Index out of bounds: " + idx);
    }

    @Override
    public String toString() {
        StringBuilder sb = new StringBuilder("[");
        for (Node<T> n = head; n != null; n = n.next) {
            if (n != head) sb.append(", ");
            sb.append(n.value);
        }
        return sb.append("]").toString();
    }

    /** Läuft über die prev-Zeiger. Als Probe gedacht: vergisst eine Methode einen prev-Zeiger, sieht toString()
     *  noch richtig aus, diese Ausgabe aber nicht. */
    public String toStringReverse() {
        StringBuilder sb = new StringBuilder("[");
        for (Node<T> n = tail; n != null; n = n.prev) {
            if (n != tail) sb.append(", ");
            sb.append(n.value);
        }
        return sb.append("]").toString();
    }

    // ---- Demo ----
    private static void check(boolean ok, String what) {
        if (!ok) throw new AssertionError(what);
    }

    public static void main(String[] args) {
        DoublyLinkedList<String> list = new DoublyLinkedList<>();
        list.add("b");
        list.add("d");
        list.add(0, "a");            // vorn
        list.add(2, "c");            // Mitte
        list.add(list.size(), "e");  // idx == size
        check(list.toString().equals("[a, b, c, d, e]"), list.toString());
        check(list.toStringReverse().equals("[e, d, c, b, a]"), "prev-Zeiger stimmen");
        check(list.get(1).equals("b") && list.get(3).equals("d"), "get von beiden Seiten");

        check(list.remove(2).equals("c"), "Mitte entfernen");
        check(list.removeFirst().equals("a") && list.removeLast().equals("e"), "Ränder entfernen");
        check(list.toString().equals("[b, d]") && list.toStringReverse().equals("[d, b]"), list.toString());

        list.remove(1);
        list.remove(0);              // letztes Element: head und tail null
        check(list.size() == 0 && list.toString().equals("[]"), "leer");
        list.add("x");               // nach dem Leeren wieder benutzbar
        check(list.toStringReverse().equals("[x]"), "tail nach dem Leeren richtig");

        try { list.get(1); check(false, "get(size) muss werfen"); }
        catch (IndexOutOfBoundsException expected) { }
        System.out.println("ok");
    }
}
