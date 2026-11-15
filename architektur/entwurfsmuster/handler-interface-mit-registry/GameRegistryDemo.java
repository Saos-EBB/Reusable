/*
 * Erweiterbare Spiele über Handler-Interface, Registry und Zustand als Schlüssel-Wert-Dokument
 * Wozu:      Mehrere Varianten derselben Sache (hier Mini-Spiele) sollen dazukommen können, ohne dass
 *            der aufrufende Dienst oder das Datenbankschema sich ändert. Jede Variante steckt hinter
 *            demselben Interface; der Zustand liegt als Dokument (JSONB) in EINER Tabelle mit Typ-Spalte.
 * Ablauf:    1. Interface GameHandler: createInitialState, applyMove, getWinner, shapeBoardUpdate.
 *            2. Jedes Spiel implementiert es und wird unter seinem gameType in der Registry angemeldet.
 *            3. Der Dienst lädt die Zeile {gameType, state}, holt den Handler aus der Registry,
 *               ruft applyMove und speichert den neuen Zustand zurück.
 *            4. Nach außen geht nie der rohe Zustand, sondern shapeBoardUpdate(state): der Handler
 *               entscheidet, was alle sehen dürfen.
 * Herkunft:  YourBrand: backend/src/modules/(intern)/games/game-handler.interface.ts, game.registry.ts,
 *            rps.handler.ts, tictactoe.handler.ts; Begründung: backend/docs/adr/0001-(intern)
 * Braucht:   nichts (geprüft mit Java 21). Map<String,Object> steht für das, was z. B. Jackson aus JSONB liest.
 * Starten:   javac -d /tmp/out GameRegistryDemo.java && java -cp /tmp/out GameRegistryDemo
 * Geprüft:   ja, am 2026-11-15 mit javac -d <tmp> GameRegistryDemo.java && java -cp <tmp> GameRegistryDemo
 */
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

public class GameRegistryDemo {

    enum Role { INITIATOR, TARGET;
        Role other() { return this == INITIATOR ? TARGET : INITIATOR; }
    }

    record MoveResult(Map<String, Object> newState, boolean finished) {}

    static class InvalidMoveException extends RuntimeException {
        InvalidMoveException(String message) { super(message); }
    }

    interface GameHandler {
        String gameType();
        Map<String, Object> createInitialState();
        /** Rein: ändert state nicht, liefert einen neuen. Wirft InvalidMoveException bei Regelverstoß. */
        MoveResult applyMove(Map<String, Object> state, Map<String, Object> move, Role role);
        /** null = unentschieden oder noch offen. */
        Role getWinner(Map<String, Object> state);
        /** Momentaufnahme, die an ALLE gehen darf (auch Zuschauer). */
        Map<String, Object> shapeBoardUpdate(Map<String, Object> state);
    }

    static class GameRegistry {
        private final Map<String, GameHandler> handlers = new LinkedHashMap<>();

        void register(GameHandler handler) {
            // putIfAbsent liefert den alten Wert, wenn schon einer da war. Doppelt = Verdrahtungsfehler,
            // sofort melden (das Original überschreibt still).
            if (handlers.putIfAbsent(handler.gameType(), handler) != null) {
                throw new IllegalStateException("Doppelter Spieltyp: " + handler.gameType());
            }
        }

        GameHandler get(String gameType) {
            GameHandler handler = handlers.get(gameType);
            if (handler == null) throw new IllegalArgumentException("Unbekannter Spieltyp: " + gameType);
            return handler;
        }
        // Alternative ohne eigene Registry: java.util.ServiceLoader findet Implementierungen über
        // META-INF/services; in Spring reicht ein Konstruktor-Parameter List<GameHandler>.
    }

    // ---- Spiel 1: Schere-Stein-Papier (beide ziehen verdeckt) ----
    static class RpsHandler implements GameHandler {
        private static final Map<String, String> BEATS = Map.of("rock", "scissors", "paper", "rock", "scissors", "paper");

        public String gameType() { return "rps"; }

        public Map<String, Object> createInitialState() {
            // HashMap, weil Map.of keine null-Werte erlaubt.
            Map<String, Object> state = new HashMap<>();
            state.put("INITIATOR", null);
            state.put("TARGET", null);
            return state;
        }

        public MoveResult applyMove(Map<String, Object> state, Map<String, Object> move, Role role) {
            // Der Zug kommt vom Client: Typ und Wert prüfen.
            if (!(move.get("choice") instanceof String choice) || !BEATS.containsKey(choice)) {
                throw new InvalidMoveException("Unbekannte Wahl");
            }
            if (state.get(role.name()) != null) throw new InvalidMoveException("Schon gezogen");
            Map<String, Object> next = new HashMap<>(state);  // Kopie, Eingabe bleibt unberührt
            next.put(role.name(), choice);
            return new MoveResult(next, next.get("INITIATOR") != null && next.get("TARGET") != null);
        }

        public Role getWinner(Map<String, Object> state) {
            Object i = state.get("INITIATOR"), t = state.get("TARGET");
            if (i == null || t == null || i.equals(t)) return null;
            return Objects.equals(BEATS.get(i), t) ? Role.INITIATOR : Role.TARGET;
        }

        public Map<String, Object> shapeBoardUpdate(Map<String, Object> state) {
            // Solange nur einer gezogen hat, darf dessen Wahl nicht hinaus, sonst liest der Zweite mit.
            boolean both = state.get("INITIATOR") != null && state.get("TARGET") != null;
            Map<String, Object> view = new HashMap<>();
            view.put("bothSubmitted", both);
            view.put("INITIATOR", both ? state.get("INITIATOR") : null);
            view.put("TARGET", both ? state.get("TARGET") : null);
            return view;
        }
    }

    // ---- Spiel 2: Nim (abwechselnd 1-3 Hölzer nehmen, wer das letzte nimmt, gewinnt) ----
    static class NimHandler implements GameHandler {
        public String gameType() { return "nim"; }

        public Map<String, Object> createInitialState() {
            return Map.of("left", 7, "turn", "INITIATOR", "lastMover", "");
        }

        public MoveResult applyMove(Map<String, Object> state, Map<String, Object> move, Role role) {
            int left = (Integer) state.get("left");
            if (!role.name().equals(state.get("turn"))) throw new InvalidMoveException("Nicht am Zug");
            if (!(move.get("take") instanceof Integer take) || take < 1 || take > 3 || take > left) {
                throw new InvalidMoveException("1 bis 3 Hölzer, höchstens so viele wie da sind");
            }
            Map<String, Object> next = Map.of("left", left - take, "turn", role.other().name(), "lastMover", role.name());
            return new MoveResult(next, left - take == 0);
        }

        public Role getWinner(Map<String, Object> state) {
            return (Integer) state.get("left") == 0 ? Role.valueOf((String) state.get("lastMover")) : null;
        }

        public Map<String, Object> shapeBoardUpdate(Map<String, Object> state) {
            return Map.of("left", state.get("left"), "turn", state.get("turn"));
        }
    }

    /** Steht für eine Tabellenzeile: game_type text, state jsonb, winner text. */
    static class GameRow {
        final String gameType;
        Map<String, Object> state;
        String winner;  // "INITIATOR", "TARGET", "draw" oder null

        GameRow(String gameType, Map<String, Object> state) { this.gameType = gameType; this.state = state; }
    }

    /** Der Dienst kennt nur das Interface. */
    static class GameService {
        private final GameRegistry registry;

        GameService(GameRegistry registry) { this.registry = registry; }  // hereingereicht, nicht mit new erzeugt

        GameRow start(String gameType) {
            return new GameRow(gameType, registry.get(gameType).createInitialState());
        }

        Map<String, Object> move(GameRow row, Role role, Map<String, Object> move) {
            if (row.winner != null) throw new InvalidMoveException("Spiel ist beendet");
            GameHandler handler = registry.get(row.gameType);
            MoveResult result = handler.applyMove(row.state, move, role);
            // Echte DB: Lesen und Schreiben in einer Transaktion mit SELECT ... FOR UPDATE.
            row.state = result.newState();
            if (result.finished()) {
                Role winner = handler.getWinner(row.state);
                row.winner = winner == null ? "draw" : winner.name();
            }
            return handler.shapeBoardUpdate(row.state);
        }
    }

    public static void main(String[] args) {
        GameRegistry registry = new GameRegistry();
        for (GameHandler h : List.of(new RpsHandler(), new NimHandler())) registry.register(h);
        GameService service = new GameService(registry);

        GameRow rps = service.start("rps");
        Map<String, Object> first = service.move(rps, Role.INITIATOR, Map.of("choice", "rock"));
        check(first.get("INITIATOR") == null, "erste Wahl bleibt verdeckt");
        check(throwsInvalid(() -> service.move(rps, Role.INITIATOR, Map.of("choice", "paper"))), "zweimal ziehen");
        Map<String, Object> second = service.move(rps, Role.TARGET, Map.of("choice", "scissors"));
        check("rock".equals(second.get("INITIATOR")) && "INITIATOR".equals(rps.winner), "aufgedeckt, Sieger steht");

        GameRow nim = service.start("nim");
        check(throwsInvalid(() -> service.move(nim, Role.TARGET, Map.of("take", 1))), "falscher Spieler");
        check(throwsInvalid(() -> service.move(nim, Role.INITIATOR, Map.of("take", 4))), "zu viele");
        check(throwsInvalid(() -> service.move(nim, Role.INITIATOR, Map.of("take", "2"))), "falscher Typ");
        service.move(nim, Role.INITIATOR, Map.of("take", 3));
        service.move(nim, Role.TARGET, Map.of("take", 1));
        service.move(nim, Role.INITIATOR, Map.of("take", 3));
        check("INITIATOR".equals(nim.winner), "letztes Holz gewinnt");

        boolean duplicateRejected = false;
        try { registry.register(new NimHandler()); } catch (IllegalStateException e) { duplicateRejected = true; }
        check(duplicateRejected, "doppelte Anmeldung wirft");
        System.out.println("rps: " + second + " winner=" + rps.winner + "\nnim: winner=" + nim.winner + "\nok");
    }

    private static boolean throwsInvalid(Runnable r) {
        try { r.run(); return false; } catch (InvalidMoveException e) { return true; }
    }

    private static void check(boolean condition, String what) {
        if (!condition) throw new AssertionError(what);
    }
}
