"""
DSGVO über Hooks pro App: Export und Löschung mit Abdeckungstest

Wozu:      Auskunft (Art. 15) und Löschung (Art. 17) müssen ALLE Tabellen mit Personenbezug erfassen.
           Liegt die Logik zentral, vergisst man neue Tabellen. Hier bringt jede App ihre eigenen
           Hooks mit, und ein Test schlägt fehl, sobald eine Tabelle mit Verweis auf den User in
           keiner App gelistet ist.
Ablauf:    1. Jede App liefert PrivacyHooks: Listen EXPORTED / NOT_EXPORTED / HANDLED (welche Tabellen
              sie abdeckt) und die Funktionen export_user() und delete_user().
           2. Der Privacy-Dienst kennt die Apps in fester Reihenfolge und ruft immer alle auf.
           3. Export: ein Schlüssel pro App. Andere User erscheinen nur mit ihrer öffentlichen ID.
           4. Löschung: pro Konto EINE Transaktion: alle delete_user(), dann der "Grabstein"
              (Zeile und IDs bleiben, Personendaten weg). Scheitert ein Konto, laufen die anderen weiter.
           5. Abdeckungstest: jede Tabelle mit Fremdschlüssel auf users steht genau einmal in den
              Export-Listen und genau einmal in HANDLED.
Herkunft:  eigenes Projekt (privat): backend/privacy/services.py, backend/*/privacy_hooks.py,
           backend/tests/test_privacy_coverage.py (dort Django: Module per importlib, Modelle über _meta)
Braucht:   nichts (Standardbibliothek, sqlite3), geprüft mit Python 3.13. Das Original ist Django;
           hier steht dasselbe Muster ohne Framework, die "Apps" sind Objekte in einer Datei.
Starten:   python dsgvo-hooks-pro-app.py
Geprüft:   ja, am 2026-11-15 mit python dsgvo-hooks-pro-app.py
"""
import logging
import sqlite3
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Callable

logger = logging.getLogger("privacy")

SCHEMA = """
PRAGMA foreign_keys = ON;
CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    public_id TEXT NOT NULL UNIQUE,         -- das Einzige, was andere User je von einem Konto sehen
    email TEXT,
    deletion_requested_at TEXT,
    anonymized_at TEXT
);
CREATE TABLE posts (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), body TEXT NOT NULL);
CREATE TABLE messages (
    id INTEGER PRIMARY KEY,
    sender_id INTEGER NOT NULL REFERENCES users(id),
    recipient_id INTEGER NOT NULL REFERENCES users(id),
    body TEXT
);
CREATE TABLE purchases (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    amount_cents INTEGER NOT NULL,
    delete_after TEXT                       -- Aufbewahrungspflicht: bleibt bis zu diesem Datum
);
CREATE TABLE login_log (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), ip TEXT);
"""


@dataclass(frozen=True)
class PrivacyHooks:
    app: str
    exported: tuple[str, ...]       # Tabellen, die im Export erscheinen
    not_exported: tuple[str, ...]   # bewusst NICHT exportiert (Grund als Kommentar an der Liste)
    handled: tuple[str, ...]        # Tabellen, um die sich delete_user kümmert
    export_user: Callable[[sqlite3.Connection, int], object]
    delete_user: Callable[[sqlite3.Connection, int], None]


# ---- App "posts" ---------------------------------------------------------------------------
def _posts_export(conn, user_id):
    return [r[0] for r in conn.execute("SELECT body FROM posts WHERE user_id = ? ORDER BY id", [user_id])]


def _posts_delete(conn, user_id):
    conn.execute("DELETE FROM posts WHERE user_id = ?", [user_id])


# ---- App "chat" ----------------------------------------------------------------------------
def _chat_export(conn, user_id):
    # Der Gesprächspartner erscheint mit public_id, nie mit der internen id.
    rows = conn.execute(
        """SELECT u.public_id, m.body FROM messages m JOIN users u ON u.id = m.recipient_id
           WHERE m.sender_id = ? ORDER BY m.id""",
        [user_id],
    )
    return [{"to": to, "body": body} for to, body in rows]


def _chat_delete(conn, user_id):
    # Der Text verschwindet, die Zeile bleibt: der Empfänger behält seinen Gesprächsverlauf.
    conn.execute("UPDATE messages SET body = NULL WHERE sender_id = ?", [user_id])


# ---- App "shop" ----------------------------------------------------------------------------
def _shop_export(conn, user_id):
    return [r[0] for r in conn.execute("SELECT amount_cents FROM purchases WHERE user_id = ? ORDER BY id", [user_id])]


def _shop_delete(conn, user_id):
    # Käufe dürfen nicht sofort weg (Aufbewahrungsfrist). Sie bekommen ein Ablaufdatum, ein
    # eigener Job löscht sie später. Möglich nur, weil der User als Grabstein bestehen bleibt.
    conn.execute(
        "UPDATE purchases SET delete_after = ? WHERE user_id = ? AND delete_after IS NULL",
        [f"{datetime.now(timezone.utc).year + 8}-01-01", user_id],
    )


# ---- App "accounts" ------------------------------------------------------------------------
def _accounts_export(conn, user_id):
    public_id, email = conn.execute("SELECT public_id, email FROM users WHERE id = ?", [user_id]).fetchone()
    return {"public_id": public_id, "email": email}


def _accounts_delete(conn, user_id):
    conn.execute("DELETE FROM login_log WHERE user_id = ?", [user_id])


# Feste Reihenfolge, "accounts" zuletzt. Immer ALLE Apps, auch wenn ein Modul per Feature-Schalter
# abgeschaltet ist: seine Tabellen können trotzdem noch Personendaten enthalten.
HOOKS: list[PrivacyHooks] = [
    PrivacyHooks("posts", ("posts",), (), ("posts",), _posts_export, _posts_delete),
    PrivacyHooks("chat", ("messages",), (), ("messages",), _chat_export, _chat_delete),
    PrivacyHooks("shop", ("purchases",), (), ("purchases",), _shop_export, _shop_delete),
    # login_log: technische Protokolle, nicht Teil der Auskunft, werden aber gelöscht.
    PrivacyHooks("accounts", ("users",), ("login_log",), ("users", "login_log"), _accounts_export, _accounts_delete),
]


# ---- Privacy-Dienst ------------------------------------------------------------------------
def export_user(conn: sqlite3.Connection, user_id: int) -> dict:
    return {h.app: h.export_user(conn, user_id) for h in HOOKS}


def _tombstone(conn: sqlite3.Connection, user_id: int, now: datetime) -> None:
    # Der User wird NIE gelöscht, damit alle Fremdschlüssel gültig bleiben. Übrig bleiben nur IDs
    # und Zeitstempel.
    conn.execute("UPDATE users SET email = NULL, anonymized_at = ? WHERE id = ?", [now.isoformat(), user_id])


def anonymize(conn: sqlite3.Connection, user_id: int, now: datetime) -> None:
    with conn:  # eine Transaktion: COMMIT am Ende, ROLLBACK bei Exception. Nie halb gelöscht.
        for h in HOOKS:
            h.delete_user(conn, user_id)
        _tombstone(conn, user_id, now)


def anonymize_due(conn: sqlite3.Connection, now: datetime, grace_days: int = 30) -> int:
    """Konten, deren Frist abgelaufen ist. Gibt die Zahl der erledigten Konten zurück."""
    cutoff = (now - timedelta(days=grace_days)).isoformat()
    due = conn.execute(
        "SELECT id FROM users WHERE deletion_requested_at <= ? AND anonymized_at IS NULL", [cutoff]
    ).fetchall()
    done = 0
    for (user_id,) in due:
        try:
            anonymize(conn, user_id, now)
            done += 1
        except Exception as exc:
            # Ohne Personendaten loggen (nur id und Fehlertyp). Das Konto bleibt fällig und wird
            # beim nächsten Lauf wieder versucht; die anderen Konten laufen weiter.
            logger.error("anonymize failed for user id %s: %s", user_id, type(exc).__name__)
    return done


# ---- Abdeckungstest (gehört in die Testsuite, z. B. als pytest-Funktion) -------------------
def tables_referencing_users(conn: sqlite3.Connection) -> set[str]:
    tables = [r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")]
    found = {"users"}
    for table in tables:
        # PRAGMA foreign_key_list: Spalte 2 ist die Zieltabelle. In Django: model._meta.fields.
        if any(fk[2] == "users" for fk in conn.execute(f'PRAGMA foreign_key_list("{table}")')):
            found.add(table)
    return found


def check_coverage(conn: sqlite3.Connection) -> None:
    listed = [t for h in HOOKS for t in (*h.exported, *h.not_exported)]
    handled = [t for h in HOOKS for t in h.handled]
    assert len(listed) == len(set(listed)), "Tabelle steht doppelt in den Export-Listen"
    assert len(handled) == len(set(handled)), "Tabelle wird von zwei Apps gelöscht"
    user_tables = tables_referencing_users(conn)
    missing = sorted(user_tables - set(listed)), sorted(user_tables - set(handled))
    assert missing == ([], []), f"nicht abgedeckt (Export, Löschung): {missing}"


if __name__ == "__main__":
    conn = sqlite3.connect(":memory:")
    conn.executescript(SCHEMA)
    now = datetime(2026, 11, 15, tzinfo=timezone.utc)
    long_ago = (now - timedelta(days=40)).isoformat()
    conn.executemany(
        "INSERT INTO users (id, public_id, email, deletion_requested_at) VALUES (?, ?, ?, ?)",
        [
            (1, "pub-anna", "anna@example.com", long_ago),
            (2, "pub-ben", "ben@example.com", None),
            (3, "pub-cem", "cem@example.com", long_ago),
            (4, "pub-dana", "dana@example.com", (now - timedelta(days=5)).isoformat()),  # Frist läuft noch
        ],
    )
    conn.execute("INSERT INTO posts (user_id, body) VALUES (1, 'Hallo'), (3, 'Text von Cem')")
    conn.execute("INSERT INTO messages (sender_id, recipient_id, body) VALUES (1, 2, 'Hi Ben')")
    conn.execute("INSERT INTO purchases (user_id, amount_cents) VALUES (1, 499)")
    conn.execute("INSERT INTO login_log (user_id, ip) VALUES (1, '192.0.2.1')")
    conn.commit()

    check_coverage(conn)

    export = export_user(conn, 1)
    assert list(export) == ["posts", "chat", "shop", "accounts"]
    assert export["chat"] == [{"to": "pub-ben", "body": "Hi Ben"}]  # öffentliche ID, nicht 2

    # Eine App scheitert für Konto 3: dessen Transaktion rollt zurück, Konto 1 wird trotzdem fertig.
    def broken_delete(c, user_id):
        _posts_delete(c, user_id)
        if user_id == 3:
            raise RuntimeError("Fehler in der App")

    original = HOOKS[0]
    HOOKS[0] = PrivacyHooks("posts", ("posts",), (), ("posts",), _posts_export, broken_delete)
    logging.disable(logging.ERROR)
    assert anonymize_due(conn, now) == 1
    logging.disable(logging.NOTSET)
    HOOKS[0] = original

    one = lambda sql: conn.execute(sql).fetchone()[0]
    assert one("SELECT count(*) FROM users") == 4                                  # niemand gelöscht
    assert one("SELECT email FROM users WHERE id = 1") is None
    assert one("SELECT anonymized_at FROM users WHERE id = 1") is not None
    assert one("SELECT count(*) FROM posts WHERE user_id = 1") == 0
    assert one("SELECT body FROM messages WHERE sender_id = 1") is None
    assert one("SELECT delete_after FROM purchases WHERE user_id = 1") is not None  # Kauf bleibt befristet
    assert one("SELECT count(*) FROM login_log") == 0
    assert one("SELECT count(*) FROM posts WHERE user_id = 3") == 1                 # Rollback für Konto 3
    assert one("SELECT anonymized_at FROM users WHERE id = 3") is None
    assert one("SELECT email FROM users WHERE id = 4") == "dana@example.com"        # Frist nicht abgelaufen

    assert anonymize_due(conn, now) == 1  # nächster Lauf holt Konto 3 nach

    # Neue Tabelle mit User-Bezug, die niemand listet: der Abdeckungstest schlägt an.
    conn.execute("CREATE TABLE favorites (id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id))")
    try:
        check_coverage(conn)
        raise SystemExit("Abdeckungstest hätte fehlschlagen müssen")
    except AssertionError as exc:
        assert "favorites" in str(exc)
    print("ok")
