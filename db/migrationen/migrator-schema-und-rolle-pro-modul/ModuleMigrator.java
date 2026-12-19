/*
 * Migrator für Module: pro Modul ein Schema, eine eigene Login-Rolle und nummerierte SQL-Dateien mit Checksumme
 * Wozu:      Ein modularer Monolith auf einer Postgres-DB. Jedes Modul bekommt ein Schema und eine Login-Rolle
 *            gleichen Namens, keine Rolle ist Mitglied einer anderen. Eine SQL-Injection in einem Modul kommt so
 *            nicht an die Tabellen eines anderen (kein SET ROLE möglich). Migrationen liegen als
 *            db/<modul>/001.sql, 002.sql, … im Classpath und laufen beim Start.
 * Ablauf:    1. Eine Verbindung als Migrator (Owner der DB mit CREATEROLE), pg_advisory_lock mit festem Schlüssel:
 *               starten zwei Instanzen gleichzeitig (Blue-Green), wartet die zweite und findet danach nichts zu tun.
 *            2. Pro Modul: Rolle anlegen (LOGIN NOINHERIT) oder, wenn sie schon da ist, ablehnen, falls sie
 *               Superuser, CREATEROLE oder BYPASSRLS hat. Passwort = HMAC-SHA256(secret, "db-module:" + name) als
 *               Hex, bei jedem Start neu gesetzt (Rotation = Secret tauschen, neu starten). Schema anlegen, USAGE.
 *            3. 001.sql, 002.sql, … per getResourceAsStream laden, bis eine Nummer fehlt. So muss kein Ordner im
 *               JAR aufgelistet werden. Erste Zeile muss "-- Beschreibung" sein.
 *            4. Schon angewandte Versionen: Datei fehlt oder SHA-256 weicht ab → Abbruch, Start scheitert.
 *            5. Neue Dateien: jede in eigener Transaktion mit SET LOCAL search_path = <modul>, Eintrag in
 *               migrator.migrations in derselben Transaktion. Fehler → Rollback, nichts eingetragen.
 * Herkunft:  YourBrand.Java: kernel/src/main/java/yb/kernel/db/Migrator.java, ModulePasswords.java, Ident.java,
 *            kernel/src/test/java/yb/kernel/db/MigratorTest.java; docs/decisions.md („Login-Rolle und Pool pro
 *            Modul statt SET ROLE“, „Modul-Passwörter per HMAC“, „Migrationsdateien heißen nur NNN.sql“,
 *            „Advisory-Lock beim Migrieren“). Kernel-eigene GRANTs (Jobs, Settings) weggelassen.
 * Grenzen:   - Rechte auf Tabellen vergibt jede Migration selbst (GRANT … TO <modul>), siehe Demo-Dateien.
 *            - ALTER ROLE … PASSWORD kennt keine Bind-Parameter, das Passwort steht als Literal im SQL und damit in
 *              Server-Logs, falls log_statement = ddl/all. Daher Hex und Formatprüfung. Wer das nicht will:
 *              PGConnection.alterUserPassword(name, pw, "scram-sha-256") hasht schon im Client.
 *            - Modulnamen müssen unquotiert gültige Postgres-Bezeichner sein (Regex), sie kommen nie aus Eingaben.
 *            - Lücke in den Nummern: alles dahinter wird nicht geladen; war es schon angewandt, bricht der Start ab.
 * Nachbar:   db/migrationen/migrations-runner-sql-dateien (TypeScript, ohne Checksumme und ohne Rollen).
 * Braucht:   JDK 21+, PostgreSQL-JDBC-Treiber (BSD-2), Postgres 16+ (getestet mit 17).
 * Starten:   docker run -d --rm --name stur-modul-migrator -p 127.0.0.1::5432 -e POSTGRES_PASSWORD=x \
 *              -e POSTGRES_DB=demo_migrator postgres:17      # Port: docker port stur-modul-migrator
 *            java -ea -cp postgresql-42.7.15.jar ModuleMigrator.java jdbc:postgresql://127.0.0.1:<port>/demo_migrator
 *            Die Demo legt Rollen an und läuft nur gegen eine Datenbank, deren Name mit demo_ beginnt.
 * Geprüft:   ja, am 2026-12-07 mit dem Aufruf oben (JDK 25, PostgreSQL 17.12, pgjdbc 42.7.15)
 */
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.sql.*;
import java.util.*;
import java.util.regex.Pattern;

public final class ModuleMigrator {

    static final Pattern NAME = Pattern.compile("^[a-z][a-z0-9_]{1,30}$");
    static final Set<String> RESERVED = Set.of("migrator", "public", "information_schema", "postgres");
    static final Pattern HEX64 = Pattern.compile("^[0-9a-f]{64}$");
    static final long LOCK_KEY = 0x4D49_4752_4154_4F52L; // "MIGRATOR"

    record Migration(int version, String description, String checksum, String sql) {}

    static final class MigrationException extends RuntimeException {
        MigrationException(String msg, Throwable cause) { super(msg, cause); }
    }

    /** Migriert die Module in der gegebenen Reihenfolge. {@code c} ist die Migrator-Verbindung (autoCommit an). */
    static void run(Connection c, String moduleSecret, List<String> modules, ClassLoader res) throws SQLException {
        exec(c, "SELECT pg_advisory_lock(" + LOCK_KEY + ")");
        try {
            exec(c, "CREATE SCHEMA IF NOT EXISTS migrator");
            exec(c, """
                    CREATE TABLE IF NOT EXISTS migrator.migrations (
                        module text NOT NULL, version int NOT NULL, checksum text NOT NULL,
                        description text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now(),
                        PRIMARY KEY (module, version))""");
            for (String m : modules) {
                setUpModule(c, m, moduleSecret);
                migrate(c, m, res);
            }
        } finally {
            exec(c, "SELECT pg_advisory_unlock(" + LOCK_KEY + ")");
        }
    }

    /** Bezeichner prüfen und quoten. Modulnamen kommen nie aus Eingaben, werden trotzdem geprüft. */
    static String quote(String name) {
        if (name == null || !NAME.matcher(name).matches()) {
            throw new MigrationException("Ungültiger SQL-Bezeichner: '" + name + "'", null);
        }
        return "\"" + name + "\"";
    }

    static String password(String secret, String module) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            return HexFormat.of().formatHex(mac.doFinal(("db-module:" + module).getBytes(StandardCharsets.UTF_8)));
        } catch (Exception e) {
            throw new IllegalStateException("HmacSHA256 fehlt", e);
        }
    }

    private static void setUpModule(Connection c, String module, String secret) throws SQLException {
        String q = quote(module);
        if (RESERVED.contains(module) || module.startsWith("pg_")) {
            throw new MigrationException("Modulname '" + module + "' ist reserviert", null);
        }
        try (PreparedStatement p = c.prepareStatement(
                "SELECT rolsuper OR rolcreaterole OR rolbypassrls FROM pg_roles WHERE rolname = ?")) {
            p.setString(1, module);
            try (ResultSet rs = p.executeQuery()) {
                if (!rs.next()) {
                    exec(c, "CREATE ROLE " + q + " LOGIN NOINHERIT");
                } else if (rs.getBoolean(1)) {
                    throw new MigrationException("Modul '" + module + "': Rolle existiert schon und ist privilegiert "
                            + "(Superuser, CREATEROLE oder BYPASSRLS)", null);
                }
            }
        }
        String pw = password(secret, module);
        if (!HEX64.matcher(pw).matches()) throw new IllegalStateException("Passwortformat unerwartet");
        exec(c, "ALTER ROLE " + q + " WITH LOGIN NOINHERIT PASSWORD '" + pw + "'"); // Literal: geprüftes Hex
        exec(c, "GRANT CONNECT ON DATABASE " + quote(scalar(c, "SELECT current_database()")) + " TO " + q);
        exec(c, "CREATE SCHEMA IF NOT EXISTS " + q);
        exec(c, "GRANT USAGE ON SCHEMA " + q + " TO " + q);
    }

    private static void migrate(Connection c, String module, ClassLoader res) throws SQLException {
        List<Migration> files = load(module, res);
        Map<Integer, String> applied = new TreeMap<>();
        try (PreparedStatement p = c.prepareStatement(
                "SELECT version, checksum FROM migrator.migrations WHERE module = ?")) {
            p.setString(1, module);
            try (ResultSet rs = p.executeQuery()) {
                while (rs.next()) applied.put(rs.getInt(1), rs.getString(2));
            }
        }
        for (var e : applied.entrySet()) {
            if (e.getKey() > files.size()) {
                throw new MigrationException("Migration " + module + "/" + e.getKey()
                        + " ist eingetragen, aber " + path(module, e.getKey()) + " fehlt", null);
            }
            if (!files.get(e.getKey() - 1).checksum().equals(e.getValue())) {
                throw new MigrationException("Migration " + module + "/" + e.getKey()
                        + " wurde nach dem Anwenden geändert (Checksumme weicht ab)", null);
            }
        }
        for (Migration m : files) {
            if (applied.containsKey(m.version())) continue;
            c.setAutoCommit(false);
            try (Statement s = c.createStatement(); PreparedStatement log = c.prepareStatement(
                    "INSERT INTO migrator.migrations (module, version, checksum, description) VALUES (?, ?, ?, ?)")) {
                s.execute("SET LOCAL search_path = " + quote(module));
                s.execute(m.sql());
                log.setString(1, module);
                log.setInt(2, m.version());
                log.setString(3, m.checksum());
                log.setString(4, m.description());
                log.executeUpdate();
                c.commit();
            } catch (SQLException e) {
                c.rollback();
                throw new MigrationException("Migration " + module + "/" + m.version() + " fehlgeschlagen: "
                        + e.getMessage(), e);
            } finally {
                c.setAutoCommit(true);
            }
        }
    }

    /** 001.sql, 002.sql, … bis eine Nummer fehlt. */
    private static List<Migration> load(String module, ClassLoader res) {
        List<Migration> out = new ArrayList<>();
        for (int v = 1; ; v++) {
            String path = path(module, v);
            try (InputStream in = res.getResourceAsStream(path)) {
                if (in == null) return out;
                byte[] bytes = in.readAllBytes();
                String sql = new String(bytes, StandardCharsets.UTF_8);
                String first = sql.lines().findFirst().orElse("");
                if (!first.startsWith("--")) {
                    throw new MigrationException(path + ": erste Zeile muss '-- Beschreibung' sein", null);
                }
                String sha = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
                out.add(new Migration(v, first.substring(2).trim(), sha, sql));
            } catch (IOException | java.security.NoSuchAlgorithmException e) {
                throw new MigrationException(path + " nicht lesbar", e);
            }
        }
    }

    private static String path(String module, int v) { return "db/" + module + "/%03d.sql".formatted(v); }

    private static void exec(Connection c, String sql) throws SQLException {
        try (Statement s = c.createStatement()) { s.execute(sql); }
    }

    private static String scalar(Connection c, String sql) throws SQLException {
        try (Statement s = c.createStatement(); ResultSet rs = s.executeQuery(sql)) { rs.next(); return rs.getString(1); }
    }

    // ---- Demo ---------------------------------------------------------------------------------------------

    static final String SECRET = "demo-secret-mindestens-32-zeichen-lang";

    static String expectFail(Connection c, List<String> modules, ClassLoader res) throws SQLException {
        try { run(c, SECRET, modules, res); } catch (MigrationException e) { return e.getMessage(); }
        throw new AssertionError("Migration hätte abbrechen müssen: " + modules);
    }

    static String sqlState(String url, String user, String sql) {
        try (Connection c = DriverManager.getConnection(url, user, password(SECRET, user))) {
            exec(c, sql);
            return "ok";
        } catch (SQLException e) {
            return e.getSQLState();
        }
    }

    public static void main(String[] args) throws Exception {
        String url = args[0];
        if (!url.matches(".*/demo_[a-z0-9_]+(\\?.*)?$")) throw new IllegalArgumentException("Demo nur gegen DB demo_*");
        Path dir = Files.createTempDirectory("migr");
        Files.createDirectories(dir.resolve("db/blog"));
        Files.createDirectories(dir.resolve("db/shop"));
        Files.createDirectories(dir.resolve("db/broken"));
        Files.writeString(dir.resolve("db/blog/001.sql"), "-- Beiträge\nCREATE TABLE posts (id int PRIMARY KEY, title text);\n"
                + "GRANT SELECT, INSERT ON posts TO blog;\nINSERT INTO posts VALUES (1, 'geheim');\n");
        String shop1 = "-- Artikel\nCREATE TABLE items (id int PRIMARY KEY);\nGRANT SELECT ON items TO shop;\n";
        Files.writeString(dir.resolve("db/shop/001.sql"), shop1);
        Files.writeString(dir.resolve("db/shop/002.sql"), "-- Preis\nALTER TABLE items ADD COLUMN price_cents int;\n");
        Files.writeString(dir.resolve("db/broken/001.sql"), "-- kaputt\nCREATE TABLE x (id int);\nSELECT * FROM gibts_nicht;\n");

        try (var res = new URLClassLoader(new URL[]{dir.toUri().toURL()}, null);
             Connection c = DriverManager.getConnection(url, "postgres", System.getenv().getOrDefault("PGPASSWORD", "x"))) {
            String allRows = "SELECT string_agg(module || '/' || version || '@' || applied_at, ',' ORDER BY module, version) FROM migrator.migrations";
            run(c, SECRET, List.of("blog", "shop"), res);
            assert scalar(c, "SELECT string_agg(module || '/' || version, ',' ORDER BY module, version) FROM migrator.migrations")
                    .equals("blog/1,shop/1,shop/2");
            String before = scalar(c, allRows);
            run(c, SECRET, List.of("blog", "shop"), res);
            assert scalar(c, allRows).equals(before) : "zweiter Lauf darf nichts tun";

            // Rollen: eigenes Schema ja, fremdes nein, SET ROLE nein
            assert sqlState(url, "shop", "SELECT * FROM shop.items").equals("ok");
            assert sqlState(url, "shop", "SELECT * FROM blog.posts").equals("42501") : "fremdes Schema muss gesperrt sein";
            assert sqlState(url, "shop", "SET ROLE blog").equals("42501");

            // Geänderte Datei, fehlende Datei
            Files.writeString(dir.resolve("db/shop/001.sql"), shop1.replace("int PRIMARY", "bigint PRIMARY"));
            assert expectFail(c, List.of("shop"), res).contains("shop/1 wurde nach dem Anwenden geändert");
            Files.writeString(dir.resolve("db/shop/001.sql"), shop1);
            Files.move(dir.resolve("db/shop/002.sql"), dir.resolve("db/shop/002.weg"));
            assert expectFail(c, List.of("shop"), res).contains("shop/2 ist eingetragen, aber db/shop/002.sql fehlt");
            Files.move(dir.resolve("db/shop/002.weg"), dir.resolve("db/shop/002.sql"));
            run(c, SECRET, List.of("shop"), res); // wieder heil

            // Fehler in der Datei: nichts eingetragen, Tabelle zurückgerollt
            assert expectFail(c, List.of("broken"), res).contains("broken/1 fehlgeschlagen");
            assert scalar(c, "SELECT count(*) FROM migrator.migrations WHERE module = 'broken'").equals("0");
            assert scalar(c, "SELECT count(*) FROM pg_tables WHERE schemaname = 'broken'").equals("0");

            // Privilegierte Rolle gleichen Namens und ungültige Namen
            exec(c, "DROP ROLE IF EXISTS evil; CREATE ROLE evil LOGIN CREATEROLE");
            assert expectFail(c, List.of("evil"), res).contains("privilegiert");
            assert expectFail(c, List.of("public"), res).contains("reserviert");
            assert expectFail(c, List.of("x\"; DROP"), res).contains("Ungültig");
        }
        System.out.println("ModuleMigrator: alle Prüfungen bestanden");
    }
}
