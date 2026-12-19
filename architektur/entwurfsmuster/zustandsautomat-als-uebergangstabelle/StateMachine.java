/*
 * Zustandsautomat als Übergangstabelle (EnumMap)
 * Wozu:      Ein Datensatz durchläuft feste Zustände (hier eine Herausforderung: beantragt, wartend,
 *            aktiv, beendet, abgelaufen). Statt if-Ketten in jedem Service stehen alle erlaubten
 *            Wechsel in EINER Tabelle; alles, was dort nicht steht, ist verboten.
 * Ablauf:    1. Tabelle Status -> Ereignis -> Folgestatus als EnumMap<Status, Map<Event, Status>>.
 *            2. transition(status, event) schlägt nach und wirft bei unbekannter Kombination eine eigene Ausnahme.
 *            3. Der Service schreibt den neuen Status mit einem bedingten Update
 *               (UPDATE ... SET status = neu WHERE id = ? AND status = alt): trifft es 0 Zeilen, war
 *               jemand anderes schneller.
 *            4. Ein Zeitgeber (Cron) löst zeitgesteuerte Ereignisse aus (Ablauf, Auto-Abbruch nach 24 h).
 * Herkunft:  eigenes Projekt (privat)/backend/xxx: src/modules/(intern)/(intern), (intern);
 *            YourBrand: backend/src/modules/(intern)/(intern)
 * Braucht:   nichts (geprüft mit Java 21)
 * Starten:   javac -d /tmp/out StateMachine.java && java -cp /tmp/out StateMachine
 * Geprüft:   ja, am 2026-11-15 mit javac -d <tmp> StateMachine.java && java -cp <tmp> StateMachine
 */
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.Map;

public class StateMachine {

    enum Status { PENDING, WAITING, ACTIVE, CLOSED, EXPIRED }
    enum Event { APPROVE, ACCEPT, EXPIRE, CLOSE }

    static class BadTransitionException extends RuntimeException {
        BadTransitionException(Status status, Event event) {
            super("Ungültiger Übergang: " + status + " + " + event);
        }
    }

    static class ConflictException extends RuntimeException {
        ConflictException(String message) { super(message); }
    }

    // EnumMap: Array-schnell und nach Enum-Reihenfolge sortiert.
    private static final Map<Status, Map<Event, Status>> TRANSITIONS = new EnumMap<>(Status.class);
    static {
        TRANSITIONS.put(Status.PENDING, Map.of(Event.APPROVE, Status.WAITING));
        TRANSITIONS.put(Status.WAITING, Map.of(Event.ACCEPT, Status.ACTIVE, Event.EXPIRE, Status.EXPIRED));
        TRANSITIONS.put(Status.ACTIVE, Map.of(Event.CLOSE, Status.CLOSED));
        // Endzustände stehen mit leerer Map da: sichtbar, dass sie bewusst keine Ausgänge haben.
        TRANSITIONS.put(Status.CLOSED, Map.of());
        TRANSITIONS.put(Status.EXPIRED, Map.of());
        // TypeScript erzwingt mit Record<Status, …> eine Zeile je Status. Java nicht; diese Prüfung
        // holt es beim Laden der Klasse nach, statt irgendwann als NullPointerException.
        if (TRANSITIONS.size() != Status.values().length) {
            throw new IllegalStateException("Jeder Status braucht eine Zeile in TRANSITIONS");
        }
    }

    /** Rein: liefert den Folgestatus, ändert nichts. */
    static Status transition(Status status, Event event) {
        Status next = TRANSITIONS.get(status).get(event);
        if (next == null) throw new BadTransitionException(status, event);
        return next;
    }

    /** Unveränderlicher Stand, wie ihn ein Aufrufer gelesen hat. */
    record Challenge(int id, Status status, long createdAt, long endsAt) {}

    /** Steht für die Datenbank. */
    static class ChallengeStore {
        final Map<Integer, Challenge> rows = new LinkedHashMap<>();

        /**
         * Steht für: UPDATE challenges SET status = ? WHERE id = ? AND status = ?  (executeUpdate() == 1).
         * synchronized spielt hier die Rolle der Datenbank, die das Update atomar ausführt.
         */
        synchronized boolean updateStatusIf(int id, Status expected, Status next) {
            Challenge row = rows.get(id);
            if (row == null || row.status() != expected) return false;
            rows.put(id, new Challenge(row.id(), next, row.createdAt(), row.endsAt()));
            return true;
        }
    }

    static class ChallengeService {
        private final ChallengeStore store;

        ChallengeService(ChallengeStore store) { this.store = store; }

        /**
         * Fallstrick: Die Tabelle prüft nur die REGEL, auf dem Stand `seen`. Kommen zwei Anfragen
         * gleichzeitig (Annehmen und Ablauf-Cron), lesen beide WAITING, beide Übergänge sind erlaubt,
         * und der spätere Schreiber gewinnt still. Dem Original fehlte dieser Schutz. Das bedingte
         * Update lässt nur den schreiben, der den erwarteten Status noch vorfindet.
         */
        Status apply(Challenge seen, Event event) {
            Status next = transition(seen.status(), event);                 // 1. Regel prüfen
            if (!store.updateStatusIf(seen.id(), seen.status(), next)) {    // 2. atomar schreiben
                throw new ConflictException("Status von " + seen.id() + " hat sich inzwischen geändert");  // HTTP 409
            }
            return next;
        }

        /** Vom Cron aufgerufen. now wird hereingereicht (im echten Code eine java.time.Clock), damit Tests die Zeit bestimmen. */
        void tick(long now) {
            final long day = 24 * 3600;
            for (Challenge row : new ArrayList<>(store.rows.values())) {
                Event event = row.status() == Status.ACTIVE && row.endsAt() < now ? Event.CLOSE
                        : row.status() == Status.WAITING && row.createdAt() < now - day ? Event.EXPIRE
                        : null;
                if (event == null) continue;
                try {
                    apply(row, event);
                } catch (ConflictException e) {
                    // Jemand war schneller; der nächste Lauf sieht den neuen Stand.
                }
            }
        }
    }

    public static void main(String[] args) {
        check(transition(Status.PENDING, Event.APPROVE) == Status.WAITING, "erlaubter Übergang");
        check(fails(BadTransitionException.class, () -> transition(Status.PENDING, Event.CLOSE)), "nicht in der Tabelle");
        check(fails(BadTransitionException.class, () -> transition(Status.CLOSED, Event.APPROVE)), "Endzustand");

        final long hour = 3600;
        ChallengeStore store = new ChallengeStore();
        ChallengeService service = new ChallengeService(store);
        store.rows.put(1, new Challenge(1, Status.WAITING, 0, 48 * hour));
        store.rows.put(2, new Challenge(2, Status.ACTIVE, 0, 2 * hour));
        store.rows.put(3, new Challenge(3, Status.WAITING, 20 * hour, 99 * hour));

        // Rennen: zwei Aufrufer haben denselben Stand WAITING gelesen.
        Challenge seenByUser = store.rows.get(1), seenByCron = store.rows.get(1);
        check(service.apply(seenByUser, Event.ACCEPT) == Status.ACTIVE, "der Erste gewinnt");
        check(fails(ConflictException.class, () -> service.apply(seenByCron, Event.EXPIRE)), "der Zweite: Konflikt");
        check(store.rows.get(1).status() == Status.ACTIVE, "nichts still überschrieben");

        service.tick(3 * hour);
        check(store.rows.get(2).status() == Status.CLOSED && store.rows.get(3).status() == Status.WAITING, "nur Fälliges");
        service.tick(45 * hour);
        check(store.rows.get(3).status() == Status.EXPIRED, "Auto-Abbruch nach 24 h");
        service.tick(45 * hour);  // idempotent
        store.rows.values().forEach(r -> System.out.print(r.id() + ":" + r.status() + " "));
        System.out.println("\nok");
    }

    private static boolean fails(Class<? extends RuntimeException> type, Runnable r) {
        try { r.run(); return false; } catch (RuntimeException e) { return type.isInstance(e); }
    }

    private static void check(boolean condition, String what) {
        if (!condition) throw new AssertionError(what);
    }
}
