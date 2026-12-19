/*
 * Job in derselben Transaktion einplanen: DataSource, die die laufende Verbindung als Proxy herausgibt
 * Wozu:      Eine Bestellung wird gespeichert und soll eine Mail per Job auslösen. Ein fremder Scheduler
 *            (z. B. db-scheduler) holt sich dafür eine Verbindung aus "seiner" DataSource. Ist das ein eigener
 *            Pool, committet er den Job sofort: rollt die Bestellung danach zurück, geht die Mail trotzdem raus.
 *            Gibt man ihm stattdessen die Verbindung der laufenden Transaktion, committen bzw. rollen Job-Zeile
 *            und Geschäftszeile gemeinsam (wie eine Outbox, nur mit der Tabelle des Schedulers).
 * Ablauf:    1. tx(...) holt eine Verbindung, setzt autoCommit=false und legt sie in ein ThreadLocal.
 *            2. TxDataSource.getConnection() gibt genau diese Verbindung zurück, verpackt in einen
 *               java.lang.reflect.Proxy: close() tut nichts (die tx gehört dem Aufrufer), commit(),
 *               rollback() ohne Savepoint und setAutoCommit() werfen. Ohne laufende tx: Fehler.
 *            3. schedule(...) setzt vorher einen Savepoint auf der echten Verbindung. Scheitert das Einplanen
 *               (Unique-Key einer parallelen tx, RLS), rollt es nur bis dahin zurück, die tx des Aufrufers
 *               bleibt benutzbar (in Postgres bricht sonst jeder Fehler die ganze tx ab).
 *            4. Zusätzlich RLS auf der Job-Tabelle (SQL unten in main): eine Modul-Rolle darf nur Jobs mit
 *               eigenem Präfix sehen und einplanen, split_part(task_name, '.', 1) = current_user.
 * Fallstricke: - db-scheduler committet nur nicht selbst, wenn die Verbindung autoCommit=false hat und
 *              commitWhenAutocommitDisabled beim Client aus ist. Die DB-Erkennung holt beim Bau eine
 *              Verbindung (außerhalb jeder tx → Fehler), daher die Postgres-Anpassung fest setzen.
 *              - ThreadLocal nur, solange die tx auf einem Thread läuft; mit JDK 25 geht auch ScopedValue
 *              (yb-java nimmt das, kein remove() nötig).
 *              - Der Scheduler-Prozess selbst (Polling, Ausführung) braucht einen echten Pool, nicht diese Quelle.
 * Herkunft:  YourBrand.Java: kernel/src/main/java/yb/kernel/jobs/TxDataSource.java, jobs/Jobs.java (Savepoint),
 *            events/Events.java (Savepoint bei emit), kernel/src/main/resources/db/kernel/002.sql (RLS);
 *            docs/decisions.md („TxDataSource: Jobs landen in der Transaktion des Moduls“, „kernel.scheduled_tasks
 *            mit RLS“). Der Scheduler ist hier durch einen kleinen Stellvertreter ersetzt (gleiche zwei Statements
 *            wie db-scheduler scheduleIfNotExists: SELECT, dann INSERT, danach close()).
 * Nachbarn:  backend/mail-dokumente/mail-outbox-skip-locked (eigene Outbox-Tabelle),
 *            backend/queues-jobs/job-runner-registry-advisory-lock (eigener Runner).
 * Braucht:   JDK 21+, PostgreSQL-JDBC-Treiber (BSD-2), Postgres (getestet mit 17).
 * Starten:   docker run -d --rm --name stur-tx-datasource -p 127.0.0.1::5432 -e POSTGRES_PASSWORD=x \
 *              -e POSTGRES_DB=demo_jobs postgres:17          # Port: docker port stur-tx-datasource
 *            java -ea -cp postgresql-42.7.15.jar TxDataSource.java jdbc:postgresql://127.0.0.1:<port>/demo_jobs
 *            Die Demo legt Tabellen und eine Rolle an und läuft nur gegen eine DB, deren Name mit demo_ beginnt.
 * Geprüft:   ja, am 2026-12-07 mit dem Aufruf oben (JDK 25, PostgreSQL 17.12, pgjdbc 42.7.15)
 */
import javax.sql.DataSource;
import java.io.PrintWriter;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Proxy;
import java.sql.*;
import java.util.Set;
import java.util.logging.Logger;

public final class TxDataSource implements DataSource {

    private static final ThreadLocal<Connection> CURRENT = new ThreadLocal<>();
    private static final Set<String> FORBIDDEN = Set.of("commit", "rollback", "setAutoCommit");

    @FunctionalInterface interface SqlFn<T> { T apply(Connection c) throws Exception; }

    /** Führt fn in einer Transaktion aus; die Verbindung ist solange über TxDataSource erreichbar. */
    static <T> T tx(String url, String user, String pw, SqlFn<T> fn) throws Exception {
        try (Connection c = DriverManager.getConnection(url, user, pw)) {
            c.setAutoCommit(false);
            CURRENT.set(c);
            try {
                T result = fn.apply(c);
                c.commit();
                return result;
            } catch (Exception e) {
                c.rollback();
                throw e;
            } finally {
                CURRENT.remove();
            }
        }
    }

    @Override
    public Connection getConnection() {
        Connection tx = CURRENT.get();
        if (tx == null) throw new IllegalStateException("Einplanen geht nur innerhalb von tx(...)");
        return (Connection) Proxy.newProxyInstance(Connection.class.getClassLoader(), new Class<?>[]{Connection.class},
                (proxy, method, args) -> {
                    String name = method.getName();
                    if (name.equals("close")) return null;
                    // rollback(Savepoint) bleibt erlaubt: damit beendet niemand die tx, nur den eigenen Teil.
                    if (FORBIDDEN.contains(name) && !(name.equals("rollback") && args != null)) {
                        throw new IllegalStateException(name + "() ist gesperrt, die tx gehört dem Aufrufer");
                    }
                    try {
                        return method.invoke(tx, args);
                    } catch (InvocationTargetException e) {
                        throw e.getCause();
                    }
                });
    }

    /** Plant über den Scheduler ein; scheitert es, ist nur bis zum Savepoint zurückgerollt. */
    static boolean schedule(FakeScheduler scheduler, String name, String id) throws SQLException {
        Connection tx = CURRENT.get();
        if (tx == null) throw new IllegalStateException("Einplanen geht nur innerhalb von tx(...)");
        Savepoint sp = tx.setSavepoint();
        try {
            boolean created = scheduler.scheduleIfNotExists(name, id);
            tx.releaseSavepoint(sp);
            return created;
        } catch (SQLException | RuntimeException e) {
            tx.rollback(sp);
            throw e;
        }
    }

    @Override public Connection getConnection(String u, String p) { throw new UnsupportedOperationException(); }
    @Override public PrintWriter getLogWriter() { return null; }
    @Override public void setLogWriter(PrintWriter out) {}
    @Override public void setLoginTimeout(int seconds) {}
    @Override public int getLoginTimeout() { return 0; }
    @Override public Logger getParentLogger() throws SQLFeatureNotSupportedException { throw new SQLFeatureNotSupportedException(); }
    @Override public <T> T unwrap(Class<T> iface) { throw new UnsupportedOperationException(); }
    @Override public boolean isWrapperFor(Class<?> iface) { return false; }

    // ---- Demo ---------------------------------------------------------------------------------------------

    /** Stellvertreter für einen fremden Scheduler: holt sich pro Aufruf eine Verbindung und schließt sie wieder. */
    record FakeScheduler(DataSource ds) {
        boolean scheduleIfNotExists(String name, String id) throws SQLException {
            try (Connection c = ds.getConnection()) {
                try (PreparedStatement p = c.prepareStatement(
                        "SELECT 1 FROM jobs.scheduled_tasks WHERE task_name = ? AND task_instance = ?")) {
                    p.setString(1, name);
                    p.setString(2, id);
                    if (p.executeQuery().next()) return false;
                }
                try (PreparedStatement p = c.prepareStatement(
                        "INSERT INTO jobs.scheduled_tasks (task_name, task_instance, execution_time) VALUES (?, ?, now())")) {
                    p.setString(1, name);
                    p.setString(2, id);
                    p.executeUpdate();
                }
                return true;
            }
        }
    }

    static final String SETUP = """
            DROP SCHEMA IF EXISTS jobs, shop CASCADE; DROP ROLE IF EXISTS shop;
            CREATE ROLE shop LOGIN PASSWORD 'shop-pw';
            CREATE SCHEMA jobs; CREATE SCHEMA shop;
            CREATE TABLE jobs.scheduled_tasks (task_name text NOT NULL, task_instance text NOT NULL,
                execution_time timestamptz NOT NULL, PRIMARY KEY (task_name, task_instance));
            ALTER TABLE jobs.scheduled_tasks ENABLE ROW LEVEL SECURITY;
            ALTER TABLE jobs.scheduled_tasks FORCE ROW LEVEL SECURITY;
            CREATE POLICY module_select ON jobs.scheduled_tasks FOR SELECT TO PUBLIC
                USING (split_part(task_name, '.', 1) = current_user);
            CREATE POLICY module_insert ON jobs.scheduled_tasks FOR INSERT TO PUBLIC
                WITH CHECK (split_part(task_name, '.', 1) = current_user);
            GRANT USAGE ON SCHEMA jobs, shop TO shop;
            GRANT SELECT, INSERT ON jobs.scheduled_tasks TO shop;
            CREATE TABLE shop.orders (id int PRIMARY KEY);
            GRANT SELECT, INSERT ON shop.orders TO shop;
            INSERT INTO jobs.scheduled_tasks VALUES ('blog.cleanup', 'x', now());  -- fremder Job (als Superuser)
            """;

    static String count(String url, String sql) throws Exception {
        return tx(url, "shop", "shop-pw", c -> { var rs = c.createStatement().executeQuery(sql); rs.next(); return rs.getString(1); });
    }

    static <E extends Throwable> E fails(Class<E> type, SqlFn<?> fn) {
        try { fn.apply(null); } catch (Throwable e) { if (type.isInstance(e)) return type.cast(e); throw new AssertionError(e); }
        throw new AssertionError("hätte scheitern müssen");
    }

    public static void main(String[] args) throws Exception {
        String url = args[0];
        if (!url.matches(".*/demo_[a-z0-9_]+(\\?.*)?$")) throw new IllegalArgumentException("Demo nur gegen DB demo_*");
        try (Connection admin = DriverManager.getConnection(url, "postgres", System.getenv().getOrDefault("PGPASSWORD", "x"))) {
            admin.createStatement().execute(SETUP);
        }
        var scheduler = new FakeScheduler(new TxDataSource());
        SqlFn<Void> insertOrder1 = c -> { c.createStatement().execute("INSERT INTO shop.orders VALUES (1)"); return null; };

        // 1. Rollback nach dem Einplanen: weder Bestellung noch Job
        fails(IllegalStateException.class, x -> tx(url, "shop", "shop-pw", c -> {
            insertOrder1.apply(c);
            assert schedule(scheduler, "shop.send_mail", "order-1");
            throw new IllegalStateException("Fehler nach dem Einplanen");
        }));
        assert count(url, "SELECT count(*) FROM shop.orders").equals("0");
        assert count(url, "SELECT count(*) FROM jobs.scheduled_tasks").equals("0");

        // 2. Commit: beide Zeilen; zweites Einplanen derselben id liefert false
        tx(url, "shop", "shop-pw", c -> {
            insertOrder1.apply(c);
            assert schedule(scheduler, "shop.send_mail", "order-1");
            assert !schedule(scheduler, "shop.send_mail", "order-1");
            return null;
        });
        assert count(url, "SELECT count(*) FROM shop.orders").equals("1");
        assert count(url, "SELECT string_agg(task_name || '/' || task_instance, ',') FROM jobs.scheduled_tasks")
                .equals("shop.send_mail/order-1") : "RLS: der fremde Job blog.cleanup ist unsichtbar";

        // 3. Über den Proxy lässt sich die tx nicht beenden; ohne tx keine Verbindung
        tx(url, "shop", "shop-pw", c -> {
            Connection p = new TxDataSource().getConnection();
            fails(IllegalStateException.class, x -> { p.commit(); return null; });
            fails(IllegalStateException.class, x -> { p.rollback(); return null; });
            fails(IllegalStateException.class, x -> { p.setAutoCommit(true); return null; });
            Savepoint sp = p.setSavepoint();
            p.rollback(sp);                     // erlaubt
            p.close();                          // tut nichts
            assert !c.isClosed() && !c.getAutoCommit();
            return null;
        });
        fails(IllegalStateException.class, x -> new TxDataSource().getConnection());

        // 4. Fremdes Präfix: RLS lehnt ab, dank Savepoint läuft die tx weiter und committet die Bestellung
        tx(url, "shop", "shop-pw", c -> {
            c.createStatement().execute("INSERT INTO shop.orders VALUES (2)");
            SQLException e = fails(SQLException.class, x -> schedule(scheduler, "blog.cleanup", "y"));
            assert "42501".equals(e.getSQLState()) : e.getSQLState();
            return null;
        });
        assert count(url, "SELECT count(*) FROM shop.orders").equals("2");
        System.out.println("TxDataSource: alle Prüfungen bestanden");
    }
}
