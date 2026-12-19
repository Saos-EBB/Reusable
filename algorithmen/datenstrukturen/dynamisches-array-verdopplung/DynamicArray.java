/*
 * Dynamisches Array mit Verdopplung (eigene ArrayList)
 * Wozu:      Ein Array hat eine feste Länge. Diese Klasse zeigt, wie eine Liste trotzdem beliebig wachsen kann:
 *            ist der Speicher voll, wird ein doppelt so großer angelegt und umkopiert.
 * Ablauf:    1. Zwei Zahlen getrennt führen: Kapazität (data.length) und Größe (size = belegte Plätze).
 *            2. add: wenn size == Kapazität, erst grow() (neues Array mit doppelter Länge, alles umkopieren).
 *            3. Einfügen an Index: Elemente dahinter von HINTEN nach vorn um eins nach rechts schieben.
 *            4. Entfernen an Index: Elemente dahinter von VORN nach hinten um eins nach links schieben.
 * Herkunft:  eigenes Projekt (privat): RPNRechner/MyList.java
 * Braucht:   nichts (geprüft mit OpenJDK 21)
 * Starten:   java DynamicArray.java
 * Geprüft:   ja, am 2026-11-15 mit java DynamicArray.java
 */
public class DynamicArray {
    // Startkapazität 1: so sieht man die Verdopplung (1, 2, 4, 8 ...) schon nach wenigen add-Aufrufen.
    private double[] data = new double[1];
    private int size = 0;

    /** Hinten anhängen. Amortisiert O(1): Das teure Umkopieren passiert nur bei 1, 2, 4, 8 ... Elementen,
     *  in Summe also höchstens 2n Kopien für n Elemente. Würde man immer nur um 1 vergrößern, wäre es O(n) pro add. */
    public void add(double value) {
        if (size == data.length) grow();
        data[size++] = value;
    }

    /** Einfügen an Position. pos == size ist erlaubt (= anhängen), deshalb "pos > size" und nicht ">=". */
    public void add(int pos, double value) {
        if (pos < 0 || pos > size) throw new IndexOutOfBoundsException("Invalid index: " + pos);
        if (size == data.length) grow();
        // Von hinten nach vorn schieben. Andersherum würde data[pos] alle folgenden Plätze überschreiben.
        for (int i = size; i > pos; i--) data[i] = data[i - 1];
        data[pos] = value;
        size++;
    }

    /** Lesen: hier ist idx == size NICHT erlaubt, dort liegt kein Element (nur alter Speicher). */
    public double get(int idx) {
        checkIndex(idx);
        return data[idx];
    }

    public double remove(int idx) {
        checkIndex(idx);
        double removed = data[idx];
        // Von vorn nach hinten schieben (Spiegelbild zum Einfügen).
        for (int i = idx; i < size - 1; i++) data[i] = data[i + 1];
        size--;
        return removed;
    }

    public int size() { return size; }

    /** Nur zu Demonstrationszwecken sichtbar; eine echte Liste zeigt ihre Kapazität nicht. */
    public int capacity() { return data.length; }

    /** Bei double reicht size = 0, die alten Werte werden einfach überschrieben. Bei einem Object[] müsste man die
     *  Plätze auf null setzen, sonst hält das Array die Objekte fest und der Garbage Collector gibt sie nie frei. */
    public void clear() { size = 0; }

    @Override
    public String toString() {
        StringBuilder sb = new StringBuilder("[");
        for (int i = 0; i < size; i++) {
            if (i > 0) sb.append(", ");
            sb.append(data[i]);
        }
        return sb.append("]").toString();
    }

    private void checkIndex(int idx) {
        if (idx < 0 || idx >= size) throw new IndexOutOfBoundsException("Invalid index: " + idx);
    }

    private void grow() {
        double[] bigger = new double[data.length * 2];
        // Handkopie, damit man sieht, was passiert. Im Alltag: System.arraycopy(data, 0, bigger, 0, size)
        // oder gleich Arrays.copyOf(data, data.length * 2).
        for (int i = 0; i < size; i++) bigger[i] = data[i];
        data = bigger;
    }

    // ---- Demo ----
    private static void check(boolean ok, String what) {
        if (!ok) throw new AssertionError(what);   // eigenes check statt "assert", das ohne -ea stumm bleibt
    }

    public static void main(String[] args) {
        DynamicArray list = new DynamicArray();
        for (int i = 1; i <= 5; i++) list.add(i * 10);
        check(list.size() == 5 && list.capacity() == 8, "5 Elemente brauchen Kapazität 8 (1->2->4->8)");

        list.add(0, 5);              // vorn einfügen
        list.add(list.size(), 60);   // pos == size: anhängen
        check(list.toString().equals("[5.0, 10.0, 20.0, 30.0, 40.0, 50.0, 60.0]"), list.toString());

        check(list.remove(1) == 10.0, "remove liefert das entfernte Element");
        check(list.get(1) == 20.0, "Nachfolger ist aufgerückt");

        try {
            list.get(list.size());
            check(false, "get(size) muss werfen");
        } catch (IndexOutOfBoundsException expected) { }

        list.clear();
        check(list.size() == 0 && list.capacity() == 8, "clear behält den Speicher");
        System.out.println("ok");
    }
}
