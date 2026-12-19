/*
 * Stoffgitter mit Verlet-Integration und Distanz-Constraints (nur die Physik, ohne Anzeige)
 *
 * Wozu:      Ein Gitter aus Knoten, das sich wie Stoff verhält: Ein Knoten wird gezogen, die Nachbarn
 *            folgen als Kegel, losgelassen schwingt alles in die Ruhelage zurück. Ohne
 *            Physik-Bibliothek und stabil bei jedem Ziehen.
 *            Verfahren nach Thomas Jakobsen, "Advanced Character Physics" (2001).
 * Ablauf:    1. Verlet-Schritt: Es wird keine Geschwindigkeit gespeichert. Jeder Knoten merkt sich
 *               seine vorige Position; Geschwindigkeit = aktuelle minus vorige Position.
 *            2. Anker-Feder: jeder Knoten wird ein Stück zu seinem Ruhepunkt gezogen.
 *            3. Genau EIN Knoten wird pro Schritt zu einem Zielpunkt gezogen (Zeiger oder Skript).
 *            4. Constraints: für jede Gitterkante den Abstand in Richtung Ruhelänge korrigieren,
 *               mehrmals pro Schritt. Erst dadurch folgen die Nachbarn.
 * Herkunft:  eigenes Projekt (privat): src/hero/cloth.ts (update, satisfyConstraints, buildGrid), dort TypeScript.
 *            Canvas, Zeiger-Bedienung, Drift und geskriptete Züge stehen in verlet-stoff.ts daneben.
 * Braucht:   nichts (Java 21, nur Standardbibliothek)
 * Starten:   java VerletCloth.java
 * Geprüft:   ja, am 2026-11-15 mit java VerletCloth.java
 */
public class VerletCloth {

    static final double SPACING = 23;    // Ruheabstand zweier Nachbarknoten
    static final int ITERATIONS = 4;     // Constraint-Durchgänge pro Schritt: mehr = steiferer Stoff
    static final double DAMPING = 0.98;  // Anteil der Geschwindigkeit, der pro Schritt erhalten bleibt
    static final double ANCHOR_K = 0.02; // Stärke der Feder zum Ruhepunkt; 0 = Stoff bleibt liegen

    /** Der eine Knoten, der in diesem Schritt gezogen wird. strength 0..1 = Anteil des Wegs pro Schritt. */
    record Pin(int index, double x, double y, double strength) { }

    final int cols, rows, count;
    // Ein Array je Feld statt eines Objekts je Knoten: die Schleifen laufen pro Schritt mehrmals
    // über alle Knoten und Kanten; double[] liegt dicht im Speicher, Objekte wären verstreut.
    final double[] x, y, restX, restY;
    private final double[] prevX, prevY;
    /** Jede Gitterkante als Paar von Knotenindizes; alle haben die Ruhelänge SPACING. */
    final int[] edgeA, edgeB;

    VerletCloth(int cols, int rows) {
        this.cols = cols;
        this.rows = rows;
        count = cols * rows;
        restX = new double[count];
        restY = new double[count];
        for (int i = 0; i < count; i++) {
            restX[i] = (i % cols) * SPACING;
            restY[i] = (i / cols) * SPACING;
        }
        // clone(), nicht "x = restX": sonst wären es dieselben Arrays.
        // Vorige = aktuelle Position heißt: Startgeschwindigkeit 0.
        x = restX.clone();
        y = restY.clone();
        prevX = restX.clone();
        prevY = restY.clone();

        int edges = (cols - 1) * rows + cols * (rows - 1);
        edgeA = new int[edges];
        edgeB = new int[edges];
        int edge = 0;
        for (int i = 0; i < count; i++) {
            if (i % cols < cols - 1) { edgeA[edge] = i; edgeB[edge++] = i + 1; }     // nach rechts
            if (i + cols < count)    { edgeA[edge] = i; edgeB[edge++] = i + cols; }  // nach unten
        }
    }

    /** Nächster Knoten zu (px, py) innerhalb von maxDistance, sonst -1. */
    int nearest(double px, double py, double maxDistance) {
        int best = -1;
        double bestSq = maxDistance * maxDistance; // Quadrate vergleichen spart die Wurzel
        for (int i = 0; i < count; i++) {
            double dx = x[i] - px, dy = y[i] - py;
            if (dx * dx + dy * dy < bestSq) {
                bestSq = dx * dx + dy * dy;
                best = i;
            }
        }
        return best;
    }

    /** Ein Simulationsschritt; pin darf null sein. */
    void step(Pin pin) {
        for (int i = 0; i < count; i++) {
            double cx = x[i], cy = y[i];
            // Verlet: die Geschwindigkeit steckt im Unterschied zur vorigen Position. Wird ein
            // Knoten später von einem Constraint verschoben, ändert sich seine Geschwindigkeit
            // automatisch mit. Deshalb bleibt das Verfahren stabil, wo
            // "Position += Geschwindigkeit" explodiert.
            double vx = (cx - prevX[i]) * DAMPING;
            double vy = (cy - prevY[i]) * DAMPING;
            prevX[i] = cx;
            prevY[i] = cy;
            double mx = cx + vx, my = cy + vy; // hier käme Schwerkraft dazu (my += g)
            x[i] = mx + (restX[i] - mx) * ANCHOR_K;
            y[i] = my + (restY[i] - my) * ANCHOR_K;
        }
        if (pin != null) {
            x[pin.index()] += (pin.x() - x[pin.index()]) * pin.strength();
            y[pin.index()] += (pin.y() - y[pin.index()]) * pin.strength();
        }
        for (int pass = 0; pass < ITERATIONS; pass++) satisfyConstraints(pin != null ? pin.index() : -1);
    }

    private void satisfyConstraints(int pinned) {
        for (int k = 0; k < edgeA.length; k++) {
            int a = edgeA[k], b = edgeB[k];
            double dx = x[b] - x[a], dy = y[b] - y[a];
            double dist = Math.sqrt(dx * dx + dy * dy);
            if (dist == 0) dist = 0.0001; // zwei Knoten exakt aufeinander: sonst Division durch 0
            double diff = (dist - SPACING) / dist;
            double halfX = dx * 0.5 * diff, halfY = dy * 0.5 * diff;
            // Normal teilen sich beide Enden die Korrektur. Der gezogene Knoten gilt als
            // unbeweglich: sein Nachbar übernimmt die ganze Korrektur. Sonst würden die
            // Constraints den Knoten vom Zielpunkt wegziehen.
            if (a == pinned) {
                x[b] -= halfX * 2;
                y[b] -= halfY * 2;
            } else if (b == pinned) {
                x[a] += halfX * 2;
                y[a] += halfY * 2;
            } else {
                x[a] += halfX;
                y[a] += halfY;
                x[b] -= halfX;
                y[b] -= halfY;
            }
        }
    }

    /** Auslenkung eines Knotens aus seiner Ruhelage. */
    double moved(int i) {
        return Math.hypot(x[i] - restX[i], y[i] - restY[i]);
    }

    double maxMoved() {
        double max = 0;
        for (int i = 0; i < count; i++) max = Math.max(max, moved(i));
        return max;
    }

    // ---- Demo ----
    static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    public static void main(String[] args) {
        int cols = 15;
        VerletCloth sim = new VerletCloth(cols, 11);
        int center = 5 * cols + 7;

        check(sim.edgeA.length == 14 * 11 + 15 * 10, "Kantenzahl");
        for (int i = 0; i < 10; i++) sim.step(null);
        check(sim.maxMoved() < 1e-9, "in Ruhe bewegt sich nichts");

        // Mittleren Knoten 30 Schritte lang 100 Einheiten nach rechts ziehen.
        check(sim.nearest(sim.restX[center] + 3, sim.restY[center] - 2, 50) == center, "nächster Knoten");
        Pin target = new Pin(center, sim.restX[center] + 100, sim.restY[center], 0.5);
        for (int i = 0; i < 30; i++) sim.step(target);
        check(Math.abs(sim.x[center] - target.x()) < 5, "gezogener Knoten ist am Ziel");
        // Kegel: je weiter weg vom gezogenen Knoten, desto weniger Auslenkung.
        check(sim.moved(center) > sim.moved(center + 1) && sim.moved(center + 1) > sim.moved(center + 4), "abgestuft");
        check(sim.moved(center + 1) > 20 && sim.x[center + 1] > sim.restX[center + 1], "Nachbar wird mitgezogen");

        // Auslenkung in x entlang der mittleren Zeile: links vom Griff wird der Stoff mitgezogen, rechts staucht er sich.
        StringBuilder row = new StringBuilder();
        for (int c = 0; c < cols; c++) row.append(String.format("%4.0f ", sim.x[5 * cols + c] - sim.restX[5 * cols + c]));
        System.out.println(row);

        // Loslassen: Anker-Feder und Dämpfung bringen alles zurück in die Ruhelage.
        for (int i = 0; i < 1500; i++) sim.step(null);
        check(sim.maxMoved() < 0.5, "kehrt in die Ruhelage zurück");
        System.out.println("ok");
    }
}
