"""
Eigener Job-Runner: Registry per Decorator, Minuten-Tick, Postgres-Advisory-Lock

Wozu:      Wiederkehrende Aufgaben (Mails verschicken, Aufräumen, Fristen prüfen) ohne Celery und ohne
           Redis. Ein eigener kleiner Dienst prüft jede Minute, welche Jobs fällig sind. Läuft der
           Dienst versehentlich doppelt, verhindert ein Advisory-Lock, dass ein Job zweimal gleichzeitig läuft.
Ablauf:    1. Jedes Modul meldet seine Jobs mit @job(every_minutes=…) in einer Registry an.
           2. Der Runner tickt zur vollen Minute: für jeden aktiven Job "fällig?" aus der Tabelle job_runs lesen.
           3. Fälliger Job: pg_try_advisory_lock(Hash des Namens). Nicht bekommen → "locked", überspringen.
           4. Start, Erfolg oder Fehlertext in job_runs schreiben, Lock im finally freigeben.
           5. Bis zur nächsten vollen Minute in 1-Sekunden-Schritten schlafen; SIGTERM setzt nur ein Flag.
           6. Der Health-Endpunkt liest job_runs: ist der Herzschlag-Job zu alt, steht der Runner.
Herkunft:  eigenes Projekt (privat): backend/config/jobs.py, backend/notifications/management/commands/run_jobs.py,
           backend/notifications/services.py, backend/tests/test_jobs.py
Braucht:   Python 3.10+, psycopg 3 (pip install "psycopg[binary]"), PostgreSQL. Geprüft mit Python 3.13,
           psycopg 3.3, PostgreSQL 16. Im Original Django: der Runner ist dort ein Management-Kommando
           (python manage.py run_jobs), die Tabelle ein Model.
Starten:   createdb ref_demo && python job-runner-registry-advisory-lock.py "dbname=ref_demo"
           (führt die Demo mit Prüfungen aus; mit --run als zweitem Argument läuft der Dienst dauerhaft)
Geprüft:   ja, am 2026-11-15 mit python job-runner-registry-advisory-lock.py "dbname=ref_10_backend_jobrunner user=root"

Fallstricke:
- Advisory-Locks hängen an der DB-SITZUNG. Sperren und Freigeben müssen über dieselbe Verbindung laufen.
  Hinter einem PgBouncer im Transaction-Modus funktioniert das nicht (jede Anweisung kann auf einer
  anderen Verbindung landen). Stirbt der Prozess, gibt Postgres den Lock von selbst frei.
- Der Lock-Schlüssel ist eine 64-Bit-Zahl. Python-hash() ist pro Prozess zufällig gesalzen, deshalb
  ein fester Hash (sha256) des Jobnamens.
- "Fällig" mit ein paar Sekunden Toleranz rechnen: der Tick kommt nie exakt 60,000 s nach dem letzten,
  ein Minuten-Job fiele sonst jedes zweite Mal aus.
- SIGTERM darf den laufenden Job nicht abschießen: nur Flag setzen, der Job läuft zu Ende, danach
  beginnt kein neuer. In kurzen Schritten schlafen, sonst dauert das Beenden bis zu einer Minute.
- Ein Fehler in einem Job darf weder die anderen Jobs noch den Runner beenden.
- Jobs abgeschalteter Module laufen nicht (hier: ENABLED_MODULES). Unter Django nach jedem Tick
  close_old_connections() aufrufen, sonst hält der Dauerläufer eine tote Verbindung.
"""

from __future__ import annotations

import hashlib
import signal
import sys
import time
import traceback
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

import psycopg

# --- Registry -----------------------------------------------------------------------------------


@dataclass(frozen=True)
class Job:
    name: str
    func: Callable[[], None]
    every_minutes: int
    module: str


_registry: dict[str, Job] = {}

# Im Original entscheidet die Mandanten-Konfiguration, welche Module an sind.
ENABLED_MODULES = {"notifications", "chat"}


def job(module: str, every_minutes: int = 1):
    """Meldet eine Funktion als Job an. Der Name ist '<modul>.<funktion>' und damit eindeutig."""

    def decorator(func: Callable[[], None]):
        _registry[f"{module}.{func.__name__}"] = Job(f"{module}.{func.__name__}", func, every_minutes, module)
        return func

    return decorator


def active_jobs() -> list[Job]:
    return [j for j in _registry.values() if j.module in ENABLED_MODULES]


# --- Zustand in der Datenbank -------------------------------------------------------------------

SCHEMA = """
CREATE TABLE IF NOT EXISTS job_runs (
    name            text PRIMARY KEY,
    last_started_at timestamptz,
    last_ok_at      timestamptz,
    last_error      text NOT NULL DEFAULT ''
)
"""

# Toleranz, damit ein Tick, der ein paar Millisekunden zu früh kommt, den Job nicht auslässt.
DUE_SLACK = timedelta(seconds=5)


def lock_key(name: str) -> int:
    return int.from_bytes(hashlib.sha256(name.encode()).digest()[:8], "big", signed=True)


class JobStore:
    """Eine Verbindung für alles, mit autocommit: der Lock gehört zu genau dieser Sitzung."""

    def __init__(self, conn: psycopg.Connection):
        self.conn = conn

    def try_lock(self, name: str) -> bool:
        return self.conn.execute("SELECT pg_try_advisory_lock(%s)", [lock_key(name)]).fetchone()[0]

    def unlock(self, name: str) -> None:
        self.conn.execute("SELECT pg_advisory_unlock(%s)", [lock_key(name)])

    def is_due(self, name: str, every_minutes: int, now: datetime) -> bool:
        row = self.conn.execute("SELECT last_started_at FROM job_runs WHERE name = %s", [name]).fetchone()
        return row is None or row[0] is None or now - row[0] >= timedelta(minutes=every_minutes) - DUE_SLACK

    def record_start(self, name: str, now: datetime) -> None:
        self.conn.execute(
            "INSERT INTO job_runs (name, last_started_at) VALUES (%s, %s) "
            "ON CONFLICT (name) DO UPDATE SET last_started_at = EXCLUDED.last_started_at",
            [name, now],
        )

    def record_ok(self, name: str) -> None:
        self.conn.execute("UPDATE job_runs SET last_ok_at = now(), last_error = '' WHERE name = %s", [name])

    def record_error(self, name: str, error: str) -> None:
        self.conn.execute("UPDATE job_runs SET last_error = %s WHERE name = %s", [error[-2000:], name])

    def health(self, heartbeat_job: str, max_age_minutes: int = 3) -> str:
        """Für den Health-Endpunkt: lief der Herzschlag-Job vor Kurzem erfolgreich?"""
        row = self.conn.execute(
            "SELECT last_ok_at > now() - make_interval(mins => %s) FROM job_runs WHERE name = %s",
            [max_age_minutes, heartbeat_job],
        ).fetchone()
        return "ok" if row and row[0] else "stale"


# --- Tick und Dauerlauf -------------------------------------------------------------------------


def run_job(store: JobStore, j: Job, now: datetime) -> str:
    if not store.try_lock(j.name):
        return "locked"  # ein anderer Runner hat ihn gerade
    try:
        store.record_start(j.name, now)
        try:
            j.func()
        except Exception:
            store.record_error(j.name, traceback.format_exc())
            return "error"
        store.record_ok(j.name)
        return "ok"
    finally:
        store.unlock(j.name)


def tick(store: JobStore, now: datetime, should_stop: Callable[[], bool] = lambda: False) -> dict[str, str]:
    results: dict[str, str] = {}
    for j in active_jobs():
        if should_stop():
            break
        if store.is_due(j.name, j.every_minutes, now):
            results[j.name] = run_job(store, j, now)
    return results


def run_forever(store: JobStore) -> None:
    stop = False

    def request_stop(signum, frame):
        nonlocal stop
        stop = True  # nur merken; der laufende Job darf fertig werden

    signal.signal(signal.SIGTERM, request_stop)
    signal.signal(signal.SIGINT, request_stop)
    print("runner started, active jobs:", ", ".join(j.name for j in active_jobs()) or "-")
    while not stop:
        try:
            for name, status in tick(store, datetime.now(timezone.utc), lambda: stop).items():
                print(f"{name}: {status}")
        except Exception:
            traceback.print_exc()  # z. B. DB kurz weg: nächste Minute wieder versuchen
        deadline = (int(time.time()) // 60 + 1) * 60  # nächste volle Minute
        while not stop and time.time() < deadline:
            time.sleep(1)
    print("runner stopped")


# --- Demo-Jobs (im Projekt: je Modul eine jobs.py, die beim Start importiert wird) --------------

calls: list[str] = []


@job("notifications")
def heartbeat():
    calls.append("heartbeat")


@job("notifications", every_minutes=5)
def send_emails():
    calls.append("send_emails")


@job("chat")
def broken():
    raise RuntimeError("boom")


@job("shop")  # Modul ist abgeschaltet
def expire_orders():
    calls.append("expire_orders")


def demo(dsn: str) -> None:
    with psycopg.connect(dsn, autocommit=True) as conn, psycopg.connect(dsn, autocommit=True) as other:
        conn.execute("DROP TABLE IF EXISTS job_runs")
        conn.execute(SCHEMA)
        store = JobStore(conn)
        t0 = datetime.now(timezone.utc)

        # Erster Tick: alles Aktive ist fällig; der Fehler in einem Job stoppt die anderen nicht.
        assert tick(store, t0) == {
            "notifications.heartbeat": "ok",
            "notifications.send_emails": "ok",
            "chat.broken": "error",
        }
        assert calls == ["heartbeat", "send_emails"], "Job des abgeschalteten Moduls lief nicht"
        error = conn.execute("SELECT last_error FROM job_runs WHERE name = 'chat.broken'").fetchone()[0]
        assert "RuntimeError: boom" in error
        assert store.health("notifications.heartbeat") == "ok"
        assert store.health("chat.broken") == "stale"

        # Gleich danach ist nichts fällig. Eine Minute minus 3 ms später der Minuten-Job, nicht der 5-Minuten-Job.
        assert tick(store, t0 + timedelta(seconds=10)) == {}
        almost = t0 + timedelta(seconds=59, milliseconds=997)
        assert set(tick(store, almost)) == {"notifications.heartbeat", "chat.broken"}

        # Zweiter Runner (andere DB-Sitzung) hält den Lock: der Job wird übersprungen, nicht doppelt ausgeführt.
        calls.clear()
        other.execute("SELECT pg_advisory_lock(%s)", [lock_key("notifications.heartbeat")])
        assert tick(store, t0 + timedelta(minutes=2))["notifications.heartbeat"] == "locked"
        assert calls == []
        other.execute("SELECT pg_advisory_unlock(%s)", [lock_key("notifications.heartbeat")])
        assert tick(store, t0 + timedelta(minutes=2))["notifications.heartbeat"] == "ok"

        # Stopp-Flag: nach dem Signal beginnt kein weiterer Job.
        assert tick(store, t0 + timedelta(minutes=10), should_stop=lambda: True) == {}

        conn.execute("DROP TABLE job_runs")
    print("ok: Registry, Fälligkeit, Fehler-Isolation und Advisory-Lock geprüft")


if __name__ == "__main__":
    dsn = sys.argv[1] if len(sys.argv) > 1 else "dbname=ref_demo"
    if "--run" in sys.argv:
        with psycopg.connect(dsn, autocommit=True) as conn:
            conn.execute(SCHEMA)
            run_forever(JobStore(conn))
    else:
        demo(dsn)
