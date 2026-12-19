"""
Mandant anlegen per Kommando: eigene DB, eigene Rolle, erzeugte Schlüssel

Wozu:      Jeder Mandant (Kunde, Instanz) bekommt eine eigene Datenbank und eine eigene Login-Rolle.
           Ein Fehler oder Einbruch in einer Instanz kommt so nicht an die Daten der anderen. Das
           Anlegen ist ein einziges Kommando, damit kein Schritt vergessen wird.
Ablauf:    1. Slug prüfen (nur a-z, 0-9, Bindestrich) und daraus den DB-/Rollennamen ableiten.
           2. Als Admin prüfen, dass es Rolle und Datenbank noch nicht gibt.
           3. Als Admin: CREATE ROLE ... LOGIN PASSWORD, CREATE DATABASE ... OWNER,
              REVOKE ALL ON DATABASE ... FROM PUBLIC.
           4. Als Admin IN der neuen DB: Extensions anlegen, die die Mandanten-Rolle nicht anlegen darf.
           5. Als Mandanten-Rolle migrieren, damit die Tabellen ihr gehören.
           6. Geht irgendetwas schief: nur Datenbank und Rolle wieder entfernen, die DIESER Aufruf selbst
              angelegt hat (kein halber Mandant, aber nie ein bestehender, auch nicht bei zwei
              gleichzeitigen Aufrufen mit demselben Slug).
           7. Den .env-Block mit Passwort und frisch erzeugten Schlüsseln genau einmal ausgeben.
           8. Später: alle Mandanten nacheinander migrieren, jeden unter seiner Rolle; ein Fehler
              bei einem stoppt die anderen nicht.
Herkunft:  eigenes Projekt (privat): backend/accounts/management/commands/create_tenant.py, _tenant_db.py,
           migrate_all_tenants.py, check_db_connections.py; docker-compose.yml (Dienst "tools")
Braucht:   Python 3.13, psycopg 3.3 (pip install "psycopg[binary]"), PostgreSQL 16 mit einem
           Admin-Zugang (Superuser oder CREATEROLE + CREATEDB). Im Original Django-Kommandos und
           PostGIS; hier ohne Django, und "pageinspect" steht für die Extension, die nur ein
           Admin anlegen darf.
Starten:   python mandant-anlegen-eigene-db-rolle.py
           (Admin-Zugang über PGHOST/PGUSER/PGPASSWORD der Umgebung; die Demo legt zwei Mandanten
           "ref-tenant-a"/"ref-tenant-b" an und entfernt sie wieder)
Geprüft:   ja, am 2026-11-15 mit python mandant-anlegen-eigene-db-rolle.py (PostgreSQL 16.15, psycopg 3.3.9)

Fallstricke:
  * Bezeichner (Rollen-, DB-Name) lassen sich nicht als Parameter binden. Mit sql.Identifier
    zusammensetzen, nie per f-String. Das Passwort in CREATE ROLE ist ebenfalls kein Bindeparameter
    (Utility-Befehl), dafür sql.Literal.
  * CREATE DATABASE und DROP DATABASE laufen nicht in einer Transaktion: Verbindung mit autocommit.
    Deshalb gibt es auch kein Rollback, das Aufräumen im Fehlerfall muss man selbst schreiben.
  * Ohne REVOKE darf sich JEDE Rolle des Servers mit der neuen DB verbinden (CONNECT für PUBLIC ist
    Voreinstellung). Der Besitzer behält seine Rechte trotz REVOKE.
  * Die Mandanten-Rolle ist kein Superuser und darf nur "trusted" Extensions anlegen (pg_trgm,
    pgcrypto, ...). PostGIS gehört nicht dazu, also legt der Admin es vor der Migration an.
  * Migriert der Admin unter eigenem Namen, gehören die neuen Tabellen dem Admin und die App-Rolle
    bekommt "permission denied". Darum entweder als Mandanten-Rolle anmelden oder nach dem
    Anmelden SET ROLE setzen.
  * Der Admin-Zugang gehört in eine eigene Env-Datei, die nur der Werkzeug-Container lädt
    (im Original: compose-Dienst "tools" mit eigenem Profil, wird von "up" nie gestartet). Die
    laufende Anwendung kennt nur das Mandanten-Passwort.
  * Die Rolle hat kein CREATEDB. Ein Testlauf, der eine Test-DB anlegt, braucht den Admin-Zugang.
"""

import base64
import os
import re
import secrets
from typing import Callable

import psycopg
from psycopg import sql

SLUG_RE = re.compile(r"^[a-z0-9]([a-z0-9-]*[a-z0-9])?$")
DB_PREFIX = "tenant_"
# Extensions, die nur der Admin anlegen kann (im Original: postgis).
ADMIN_EXTENSIONS = ["pageinspect"]

# Eine "Migration" ist hier nur eine Funktion, die auf einer Verbindung SQL ausführt.
# Im Original startet an dieser Stelle "manage.py migrate" als eigener Prozess.
Migration = Callable[[psycopg.Connection], None]


class TenantError(Exception):
    pass


def db_name(slug: str) -> str:
    """Rolle und Datenbank heißen gleich; das hält die Zuordnung ohne Tabelle nachvollziehbar."""
    return DB_PREFIX + slug


def admin_connect(dbname: str = "postgres") -> psycopg.Connection:
    # Zugangsdaten kommen aus der Umgebung (PGHOST, PGUSER, PGPASSWORD), nie aus dem Code.
    # autocommit, weil CREATE/DROP DATABASE außerhalb einer Transaktion laufen müssen.
    return psycopg.connect(dbname=dbname, autocommit=True)


def tenant_connect(slug: str, password: str) -> psycopg.Connection:
    # Über TCP, damit die Passwort-Anmeldung greift (ein Unix-Socket prüft oft nur den OS-Benutzer).
    name = db_name(slug)
    return psycopg.connect(
        dbname=name,
        user=name,
        password=password,
        host=os.environ.get("TENANT_DB_HOST", "127.0.0.1"),
        port=os.environ.get("PGPORT", "5432"),
        autocommit=True,
    )


def database_exists(conn: psycopg.Connection, name: str) -> bool:
    # Hier ist der Name ein WERT, kein Bezeichner: normaler Bindeparameter.
    return conn.execute("SELECT 1 FROM pg_database WHERE datname = %s", [name]).fetchone() is not None


def role_exists(conn: psycopg.Connection, name: str) -> bool:
    return conn.execute("SELECT 1 FROM pg_roles WHERE rolname = %s", [name]).fetchone() is not None


def key32() -> str:
    """32 Zufallsbytes als base64, z. B. für einen AES-256- oder HMAC-Schlüssel."""
    return base64.b64encode(secrets.token_bytes(32)).decode()


def drop_tenant(slug: str) -> None:
    ident = sql.Identifier(db_name(slug))
    with admin_connect() as conn:
        # FORCE trennt noch offene Verbindungen, sonst scheitert das DROP daran.
        conn.execute(sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(ident))
        conn.execute(sql.SQL("DROP ROLE IF EXISTS {}").format(ident))


def create_tenant(slug: str, migrate: Migration) -> str:
    """Legt Rolle + DB an, migriert und gibt den .env-Block zurück (enthält die Geheimnisse)."""
    # Der Slug landet in Bezeichnern, Ordnernamen und Hostnamen: eng begrenzen.
    if not SLUG_RE.match(slug) or len(slug) > 50:
        raise TenantError("slug must match a-z0-9- (max 50 chars)")
    name = db_name(slug)
    ident = sql.Identifier(name)

    # Vorab prüfen für die freundliche Fehlermeldung. Die Prüfung ist nicht atomar mit CREATE ROLE:
    # zwei gleichzeitige Aufrufe können beide durchkommen. Darum räumt der Fehlerfall unten nur
    # auf, was dieser Aufruf selbst angelegt hat (created_role / created_db).
    with admin_connect() as conn:
        if database_exists(conn, name) or role_exists(conn, name):
            raise TenantError(f"database or role '{name}' already exists")

    password = secrets.token_urlsafe(32)
    created_role = created_db = False
    try:
        with admin_connect() as conn:
            conn.execute(sql.SQL("CREATE ROLE {} LOGIN PASSWORD {}").format(ident, sql.Literal(password)))
            created_role = True
            conn.execute(sql.SQL("CREATE DATABASE {} OWNER {}").format(ident, ident))
            created_db = True
            conn.execute(sql.SQL("REVOKE ALL ON DATABASE {} FROM PUBLIC").format(ident))
        # Extensions gelten pro Datenbank: dafür in die NEUE Datenbank verbinden.
        with admin_connect(name) as conn:
            for ext in ADMIN_EXTENSIONS:
                conn.execute(sql.SQL("CREATE EXTENSION IF NOT EXISTS {}").format(sql.Identifier(ext)))
        # Als Mandanten-Rolle anmelden: prüft nebenbei, dass das Passwort funktioniert,
        # und alle Tabellen gehören danach der Rolle.
        with tenant_connect(slug, password) as conn:
            migrate(conn)
    except BaseException:
        # BaseException, damit auch Strg+C keinen halben Mandanten hinterlässt.
        # Nur Eigenes entfernen: scheiterte schon CREATE ROLE, gehört der Name einem anderen Mandanten.
        with admin_connect() as conn:
            if created_db:
                conn.execute(sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(ident))
            if created_role:
                conn.execute(sql.SQL("DROP ROLE IF EXISTS {}").format(ident))
        raise

    # Die Geheimnisse werden nirgends gespeichert. Wer den Block nicht sichert, muss neu anlegen.
    return (
        f"# --- .env für Mandant {slug} ---\n"
        f"TENANT={slug}\n"
        f"DB_NAME={name}\n"
        f"DB_USER={name}\n"
        f"DB_PASSWORD={password}\n"
        f"APP_SECRET_KEY={secrets.token_urlsafe(50)}\n"
        f"FIELD_KEYS=1:{key32()}\n"  # Schlüssel-ID davor, damit man später rotieren kann
        "FIELD_KEY_CURRENT=1\n"
        f"HMAC_KEY={key32()}\n"
        "# ---\n"
    )


def migrate_all_tenants(slugs: list[str], migrate: Migration) -> list[str]:
    """Migriert jeden Mandanten unter seiner eigenen Rolle. Gibt die fehlgeschlagenen Slugs zurück."""
    failed = []
    for slug in sorted(slugs):
        name = db_name(slug)
        try:
            # Die Passwörter der Mandanten kennt das Werkzeug nicht mehr. Also als Admin
            # anmelden und die Rolle wechseln: ab SET ROLE gehört Neues der Mandanten-Rolle.
            with admin_connect(name) as conn:
                conn.execute(sql.SQL("SET ROLE {}").format(sql.Identifier(name)))
                migrate(conn)
            print(f"{slug}: ok")
        except Exception as exc:
            # Weiterlaufen: ein kaputter Mandant darf die anderen nicht blockieren.
            failed.append(slug)
            print(f"{slug}: FEHLER - {str(exc).splitlines()[0]}")
    return failed


def role_problems(current: str, session: str, superuser: bool, expected: str) -> list[str]:
    """Prüft, unter welcher Identität die ANWENDUNG verbunden ist (für einen Startcheck).

    session_user ist die Rolle der Anmeldung, current_user die nach einem SET ROLE.
    Die Anwendung soll direkt als Mandanten-Rolle angemeldet sein: nicht als Superuser
    und nicht als Admin mit Rollenwechsel (den könnte sie mit RESET ROLE wieder aufheben).
    """
    problems = []
    if superuser:
        problems.append(f"login role '{session}' is a superuser")
    if current != session:
        problems.append(f"role switched: session_user '{session}' != current_user '{current}'")
    if session != expected:
        problems.append(f"login role is '{session}', expected tenant role '{expected}'")
    return problems


def identity(conn: psycopg.Connection) -> tuple[str, str, bool]:
    return conn.execute(
        "SELECT current_user, session_user, "
        "(SELECT rolsuper FROM pg_roles WHERE rolname = session_user)"
    ).fetchone()


# ----------------------------------------------------------------------------------------------
# Demo
# ----------------------------------------------------------------------------------------------

def migration_v1(conn: psycopg.Connection) -> None:
    conn.execute("CREATE TABLE IF NOT EXISTS notes (id bigserial PRIMARY KEY, body text NOT NULL)")


def migration_v2(conn: psycopg.Connection) -> None:
    conn.execute("ALTER TABLE notes ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now()")


def broken_migration(conn: psycopg.Connection) -> None:
    conn.execute("CREATE TABLE broken (id int REFERENCES does_not_exist(id))")


def env_value(block: str, key: str) -> str:
    return next(line.split("=", 1)[1] for line in block.splitlines() if line.startswith(key + "="))


def demo() -> None:
    a, b = "ref-tenant-a", "ref-tenant-b"
    for slug in (a, b):
        drop_tenant(slug)  # Reste eines abgebrochenen Laufs
    try:
        # Ungültiger Slug wird abgelehnt, bevor irgendein SQL läuft.
        for bad in ('x"; DROP ROLE admin; --', "Upper", "-a", ""):
            try:
                create_tenant(bad, migration_v1)
                raise AssertionError("bad slug accepted")
            except TenantError:
                pass

        env_a = create_tenant(a, migration_v1)
        env_b = create_tenant(b, migration_v1)
        assert env_value(env_a, "DB_PASSWORD") != env_value(env_b, "DB_PASSWORD")
        assert len(base64.b64decode(env_value(env_a, "HMAC_KEY"))) == 32

        # Zweimal anlegen geht nicht, und der bestehende Mandant bleibt dabei unberührt.
        try:
            create_tenant(a, migration_v1)
            raise AssertionError("duplicate accepted")
        except TenantError:
            pass

        # Rennen: der zweite Aufruf besteht die Vorabprüfung (hier simuliert) und scheitert erst an
        # CREATE ROLE. Das Aufräumen darf den bestehenden Mandanten a nicht anrühren.
        real_db_exists, real_role_exists = database_exists, role_exists
        globals()["database_exists"] = lambda conn, name: False
        globals()["role_exists"] = lambda conn, name: False
        try:
            create_tenant(a, migration_v1)
            raise AssertionError("second create accepted")
        except psycopg.errors.DuplicateObject:
            pass
        finally:
            globals()["database_exists"], globals()["role_exists"] = real_db_exists, real_role_exists
        with admin_connect() as conn:
            assert database_exists(conn, db_name(a)) and role_exists(conn, db_name(a)), "race cleanup dropped tenant a"

        with admin_connect() as conn:
            # Trennung: Rolle b darf sich mit der DB von a nicht einmal verbinden.
            can = conn.execute(
                "SELECT has_database_privilege(%s, %s, 'CONNECT')", [db_name(b), db_name(a)]
            ).fetchone()[0]
            assert can is False
            own = conn.execute(
                "SELECT has_database_privilege(%s, %s, 'CONNECT')", [db_name(a), db_name(a)]
            ).fetchone()[0]
            assert own is True

        with tenant_connect(a, env_value(env_a, "DB_PASSWORD")) as conn:
            # Die Tabelle gehört der Mandanten-Rolle, die Extension hat der Admin angelegt.
            owner = conn.execute("SELECT tableowner FROM pg_tables WHERE tablename = 'notes'").fetchone()[0]
            assert owner == db_name(a)
            assert conn.execute("SELECT 1 FROM pg_extension WHERE extname = 'pageinspect'").fetchone()
            # Selbst anlegen dürfte sie eine solche Extension nicht.
            try:
                conn.execute("CREATE EXTENSION pg_buffercache")
                raise AssertionError("tenant role created an untrusted extension")
            except psycopg.errors.InsufficientPrivilege:
                pass
            # Startcheck der Anwendung: direkt als Mandanten-Rolle angemeldet -> keine Probleme.
            assert role_problems(*identity(conn), expected=db_name(a)) == []

        # Derselbe Check schlägt an, wenn die Anwendung als Admin mit SET ROLE liefe.
        with admin_connect(db_name(a)) as conn:
            conn.execute(sql.SQL("SET ROLE {}").format(sql.Identifier(db_name(a))))
            problems = role_problems(*identity(conn), expected=db_name(a))
            assert any("role switched" in p for p in problems)

        # Fehlschlag beim Migrieren räumt Rolle und Datenbank wieder ab.
        try:
            create_tenant("ref-tenant-c", broken_migration)
            raise AssertionError("broken migration did not fail")
        except psycopg.Error:
            pass
        with admin_connect() as conn:
            assert not database_exists(conn, db_name("ref-tenant-c"))
            assert not role_exists(conn, db_name("ref-tenant-c"))

        # Alle Mandanten migrieren; die neue Spalte gehört weiter zur Tabelle der Rolle.
        assert migrate_all_tenants([a, b], migration_v2) == []
        with admin_connect(db_name(b)) as conn:
            owner = conn.execute("SELECT tableowner FROM pg_tables WHERE tablename = 'notes'").fetchone()[0]
            assert owner == db_name(b)
        # Ein Fehler bei einem Mandanten wird gemeldet, der andere läuft trotzdem.
        assert migrate_all_tenants([a, b, "ref-tenant-missing"], migration_v2) == ["ref-tenant-missing"]

        # Ausgabe ohne die Geheimnisse (in echt: den ganzen Block einmal anzeigen).
        print(re.sub(r"(PASSWORD|KEY|KEYS)=.*", r"\1=<erzeugt>", env_a))
        print("ok: Mandanten angelegt, getrennt, migriert")
    finally:
        for slug in (a, b, "ref-tenant-c"):
            drop_tenant(slug)


if __name__ == "__main__":
    demo()
