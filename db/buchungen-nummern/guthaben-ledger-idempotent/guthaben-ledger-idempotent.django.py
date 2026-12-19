"""
Guthaben-Ledger, Variante Django-Dienst: genau eine Buchungsfunktion (INSERT ON CONFLICT, dann bedingtes UPDATE)

Wozu:      Nur EINE Funktion darf den Saldo ändern. Sie ist idempotent (gleicher Schlüssel = gleiche
           Antwort, keine zweite Buchung) und kann das Konto auch bei parallelen Aufrufen nie überziehen.
           Kommt ohne SELECT ... FOR UPDATE aus.
Ablauf:    1. INSERT der Journalzeile mit ON CONFLICT (idempotency_key) DO NOTHING RETURNING id.
           2. Kam eine id zurück: UPDATE wallets ... WHERE balance + amount >= 0 RETURNING balance.
           3. Trifft das UPDATE keine Zeile: Fehler werfen, die Transaktion rollt auch den INSERT zurück.
           4. Kam keine id zurück: Schlüssel bekannt. Erste Buchung laden; weicht ihr Inhalt ab, ist das
              ein eigener Fehler (Schlüssel wiederverwendet), sonst erste Buchung als Duplikat zurückgeben.
           5. Prüffunktion vergleicht Saldo und Journalsumme.
Herkunft:  eigenes Projekt (privat): backend/coins/services.py (book, balance_mismatches), backend/coins/models.py
Braucht:   PostgreSQL 16, psycopg 3. Im Original Django: `with transaction.atomic(), connection.cursor()`;
           hier dieselben Statements direkt mit psycopg, damit die Datei ohne Django-Projekt läuft.
Starten:   pip install "psycopg[binary]" && PGDATABASE=ref_ledger python guthaben-ledger-idempotent.django.py
Geprüft:   ja, am 2026-11-15 mit python guthaben-ledger-idempotent.django.py (PostgreSQL 16, psycopg 3)
"""
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass

import psycopg

SCHEMA = """
CREATE TABLE IF NOT EXISTS wallets (
    user_id bigint PRIMARY KEY,
    balance bigint NOT NULL DEFAULT 0 CHECK (balance >= 0)   -- letzte Sicherung in der DB
);
CREATE TABLE IF NOT EXISTS coin_transactions (
    id bigserial PRIMARY KEY,
    user_id bigint NOT NULL,
    amount bigint NOT NULL CHECK (amount <> 0),
    kind text NOT NULL,
    -- Hier Pflichtfeld mit normalem UNIQUE: jede Buchung braucht einen Schlüssel, dann
    -- funktioniert ON CONFLICT (idempotency_key) ohne Zusatz.
    idempotency_key text NOT NULL UNIQUE
);
"""

INSERT_SQL = """
INSERT INTO coin_transactions (user_id, amount, kind, idempotency_key)
VALUES (%s, %s, %s, %s)
ON CONFLICT (idempotency_key) DO NOTHING
RETURNING id
"""
# Das UPDATE nimmt die Zeilensperre. Ein paralleler Aufruf wartet und wertet die WHERE-Bedingung
# danach gegen den neuen Saldo aus. Deshalb ist kein vorheriges Lesen nötig.
UPDATE_SQL = """
UPDATE wallets SET balance = balance + %s
WHERE user_id = %s AND balance + %s >= 0
RETURNING balance
"""


class InsufficientCoins(Exception):
    pass


class IdempotencyConflict(Exception):
    """Gleicher Schlüssel, aber anderer User/Betrag/Art: Fehler im Aufrufer, nicht stillschweigend schlucken."""


@dataclass(frozen=True)
class Booking:
    transaction_id: int
    balance: int
    duplicate: bool  # Schlüssel war schon gebucht, nichts hat sich geändert


def book(conn: psycopg.Connection, user_id: int, amount: int, kind: str, idempotency_key: str) -> Booking:
    if amount == 0:
        raise ValueError("amount darf nicht 0 sein")
    # conn.transaction() = BEGIN ... COMMIT, bei Exception ROLLBACK (wie transaction.atomic()).
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(INSERT_SQL, [user_id, amount, kind, idempotency_key])
        inserted = cur.fetchone()
        if inserted is not None:
            cur.execute(UPDATE_SQL, [amount, user_id, amount])
            updated = cur.fetchone()
            if updated is None and amount > 0:
                # Gutschrift an einen User ohne Konto: Konto anlegen und noch einmal.
                cur.execute("INSERT INTO wallets (user_id) VALUES (%s) ON CONFLICT DO NOTHING", [user_id])
                cur.execute(UPDATE_SQL, [amount, user_id, amount])
                updated = cur.fetchone()
            if updated is None:
                raise InsufficientCoins()  # rollt den INSERT von oben zurück
            return Booking(inserted[0], updated[0], duplicate=False)
        # Bekannter Schlüssel. ON CONFLICT hat ggf. auf das COMMIT des ersten Aufrufs gewartet,
        # die erste Buchung ist jetzt also sichtbar.
        cur.execute(
            "SELECT id, user_id, amount, kind FROM coin_transactions WHERE idempotency_key = %s",
            [idempotency_key],
        )
        tx_id, first_user, first_amount, first_kind = cur.fetchone()
        if (first_user, first_amount, first_kind) != (user_id, amount, kind):
            raise IdempotencyConflict(idempotency_key)
        cur.execute("SELECT balance FROM wallets WHERE user_id = %s", [user_id])
        row = cur.fetchone()
        return Booking(tx_id, row[0] if row else 0, duplicate=True)


def balance_mismatches(conn: psycopg.Connection) -> list[int]:
    """Invariante: Konten, deren Saldo nicht der Summe ihrer Buchungen entspricht (soll leer sein)."""
    rows = conn.execute(
        """
        SELECT w.user_id FROM wallets w
        LEFT JOIN coin_transactions t USING (user_id)
        GROUP BY w.user_id, w.balance
        HAVING w.balance <> COALESCE(sum(t.amount), 0)
        """
    ).fetchall()
    return [r[0] for r in rows]


if __name__ == "__main__":
    # Leerer Verbindungs-String: psycopg liest PGHOST/PGDATABASE/PGUSER aus der Umgebung.
    with psycopg.connect("", autocommit=True) as conn:
        conn.execute(SCHEMA)
        conn.execute("TRUNCATE wallets, coin_transactions")

        first = book(conn, 1, 100, "purchase", "session_abc")
        again = book(conn, 1, 100, "purchase", "session_abc")
        assert (first.balance, first.duplicate) == (100, False)
        assert (again.balance, again.duplicate, again.transaction_id) == (100, True, first.transaction_id)

        try:
            book(conn, 1, 999, "purchase", "session_abc")
            raise AssertionError("anderer Inhalt unter gleichem Schlüssel muss scheitern")
        except IdempotencyConflict:
            pass

        # Zwei parallele Abbuchungen von je 60 bei Saldo 100, jede auf eigener Verbindung.
        def spend(key: str) -> bool:
            with psycopg.connect("", autocommit=True) as c:
                try:
                    book(c, 1, -60, "spend", key)
                    return True
                except InsufficientCoins:
                    return False

        with ThreadPoolExecutor(2) as pool:
            outcomes = list(pool.map(spend, ["order_1", "order_2"]))
        assert sorted(outcomes) == [False, True], outcomes

        assert book(conn, 1, -40, "spend", "order_3").balance == 0
        # Die gescheiterte Abbuchung hat keine Journalzeile hinterlassen.
        assert conn.execute("SELECT count(*) FROM coin_transactions").fetchone()[0] == 3
        assert balance_mismatches(conn) == []
        print("ok")
