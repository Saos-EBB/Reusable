/*
 * Stack auf wachsendem Array
 * Wozu:      Stapel (LIFO) für double-Werte, wie ihn ein UPN-Rechner braucht: push, pop, peek und ein Blick auf
 *            tiefere Ebenen, ohne sie zu entfernen.
 * Ablauf:    1. Werte liegen in einem Array; das oberste Element steht immer bei size - 1.
 *            2. push: bei vollem Array verdoppeln, dann hinten anfügen.
 *            3. pop: size verkleinern und den Wert an der neuen Grenze zurückgeben (nichts verschieben).
 *            4. peek(i): von oben zählen, also Index size - 1 - i.
 * Herkunft:  eigenes Projekt (privat): RPNRechner/MyStack.java (Probelauf: java-learning: first-steps-in-java/src/Testing.java)
 * Braucht:   nichts (geprüft mit OpenJDK 21)
 * Starten:   java ArrayStack.java
 * Geprüft:   ja, am 2026-11-15 mit java ArrayStack.java
 */
public class ArrayStack {
    private double[] data = new double[1];
    private int size = 0;

    public void push(double value) {
        if (size == data.length) data = java.util.Arrays.copyOf(data, data.length * 2);
        data[size++] = value;
    }

    /** Das Original ging hier über ein allgemeines remove(idx), das Elemente verschiebt. Am oberen Ende gibt es
     *  nichts zu verschieben: Zähler herunterzählen genügt, pop ist O(1). */
    public double pop() {
        requireNotEmpty();
        return data[--size];
    }

    public double peek() {
        requireNotEmpty();
        return data[size - 1];
    }

    /** Tiefer liegende Ebene lesen: 0 = oberstes, 1 = das darunter. */
    public double peek(int indexFromTop) {
        // Zwei Fehlerarten mit Absicht: "leer" ist ein falscher Zustand des Stacks (IllegalStateException),
        // ein falscher Index ist ein falsches Argument des Aufrufers (IndexOutOfBoundsException).
        if (indexFromTop < 0 || indexFromTop >= size)
            throw new IndexOutOfBoundsException("Invalid index for peek: " + indexFromTop);
        return data[size - 1 - indexFromTop];
    }

    public int size() { return size; }

    public void clear() { size = 0; }

    private void requireNotEmpty() {
        if (size == 0) throw new IllegalStateException("Stack empty!");
    }

    // ---- Demo ----
    private static void check(boolean ok, String what) {
        if (!ok) throw new AssertionError(what);
    }

    public static void main(String[] args) {
        ArrayStack stack = new ArrayStack();
        stack.push(3);
        stack.push(4);
        stack.push(5);
        check(stack.peek() == 5 && stack.peek(0) == 5 && stack.peek(2) == 3, "peek zählt von oben");

        // UPN: "3 4 5 + *" -> 3 * (4 + 5)
        stack.push(stack.pop() + stack.pop());
        stack.push(stack.pop() * stack.pop());
        check(stack.pop() == 27 && stack.size() == 0, "3 * (4 + 5) = 27");

        try { stack.pop(); check(false, "pop auf leerem Stack muss werfen"); }
        catch (IllegalStateException expected) { }
        try { stack.peek(0); check(false, "peek(0) auf leerem Stack muss werfen"); }
        catch (IndexOutOfBoundsException expected) { }
        System.out.println("ok");
    }
}
