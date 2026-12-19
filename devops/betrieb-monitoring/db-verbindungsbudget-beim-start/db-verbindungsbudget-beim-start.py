"""
Verbindungsbudget beim Start prüfen: Worker × Pool + Jobs ≤ Budget

Wozu:      PostgreSQL hat eine harte Obergrenze (max_connections). Jeder Web-Prozess hält einen eigenen
           Verbindungspool. Wer nur die Zahl der Worker hochdreht, sprengt die Grenze erst unter Last, und
           dann mit "too many clients already" mitten im Betrieb. Die Rechnung gehört deshalb in den Start:
           passt sie nicht, startet die App gar nicht und nennt die Rechnung.
Ablauf:    1. Vier Zahlen aus der Umgebung lesen: Worker-Prozesse, Poolgröße pro Prozess, Verbindungen des
              Job-Runners, erlaubtes Budget.
           2. Reine Funktion `budget_error()` rechnet `workers * pool_max + job_pool` und liefert None oder
              eine Meldung mit der ganzen Rechnung.
           3. Beim Laden der Einstellungen: Meldung vorhanden → `sys.exit(meldung)` (Exit-Code 1, Text auf stderr).
           4. Ein Prüfkommando zeigt dieselbe Rechnung neben den echten Werten der Datenbank
              (`SHOW max_connections`, Zeilen in `pg_stat_activity`).
Herkunft:  eigenes Projekt (privat): backend/config/db_budget.py, backend/config/settings.py (Abschnitt DATABASES),
           backend/accounts/management/commands/check_db_connections.py, backend/tests/test_db_budget.py,
           docs/capacity.md (Abschnitt Verbindungsbudget)
Braucht:   nichts (Python 3.13). Im Original Django mit psycopg-Pool (`OPTIONS["pool"]`).
Starten:   python3 db-verbindungsbudget-beim-start.py
Geprüft:   ja, am 2026-11-15 mit `python3 db-verbindungsbudget-beim-start.py` (Rechnung, Abbruch beim Start und
           Pool-Abschaltung; das Prüfkommando gegen eine echte Datenbank ist hier nur als SQL im Kommentar gezeigt)

Fallstricke:
  - Poolgröße = Threads pro Worker. Ein Thread braucht pro Request höchstens eine Verbindung; ein größerer
    Pool bringt nichts und kostet Budget. Im Original stand der Vorgabewert auf 5 bei 2 Threads: mit
    24 Prozessen wären das 24 × 5 + 2 = 122 > 100 gewesen. Genau das fängt die Prüfung ab.
  - Das Budget ist nicht max_connections, sondern der ANTEIL dieser App. Teilen sich mehrere Apps oder
    Mandanten eine Datenbank, muss die Summe ihrer Budgets unter max_connections bleiben, mit Reserve
    für psql, Migrationen und Backup (PostgreSQL hält zusätzlich `superuser_reserved_connections` frei).
  - Jeder Prozesstyp mit eigenem Pool gehört in die Rechnung. Im Original zählte der WebSocket-Dienst
    nicht mit und stand nur in der Kapazitätsdoku; hier ist er als `extra` in der Funktion.
  - Die Einstellungen werden auch von Einmal-Prozessen geladen (Migration, Shell). `DB_POOL_MAX=0` schaltet
    dort den Pool ab: ein Pool, der beim Prozessende noch offene Verbindungen hält, hilft keinem Einmal-Lauf.
    Die Rechnung ergibt dann nur noch die Job-Verbindungen und blockiert solche Läufe nicht.
  - Die Prüfung ist eine reine Funktion ohne Framework und ohne Umgebung: so lässt sie sich testen, ohne
    die Einstellungen zu laden (die sich bei einem Fehler ja selbst beenden).
"""

import sys
from collections.abc import Mapping


def budget_error(workers: int, pool_max: int, job_pool: int, budget: int, extra: int = 0) -> str | None:
    """None, wenn alles passt; sonst die Meldung mit der ganzen Rechnung (damit man sieht, an welcher Zahl es liegt)."""
    needed = workers * pool_max + job_pool + extra
    if needed <= budget:
        return None
    extra_part = f" + {extra} extra" if extra else ""
    return (
        f"Connection budget exceeded: {workers} workers × {pool_max} pool "
        f"+ {job_pool} job-runner{extra_part} = {needed} > {budget} budget (DB_CONN_BUDGET)"
    )


def load_settings(env: Mapping[str, str]) -> dict:
    """Steht im Original direkt auf Modulebene der Settings-Datei, läuft also bei jedem Prozessstart."""
    pool_max = int(env.get("DB_POOL_MAX", "2"))  # = Threads pro Worker
    workers = int(env.get("WEB_WORKERS", "1"))
    job_pool = int(env.get("JOB_RUNNER_POOL", "2"))
    budget = int(env.get("DB_CONN_BUDGET", "100"))

    error = budget_error(workers, pool_max, job_pool, budget)
    if error:
        # sys.exit(str) schreibt den Text auf stderr und endet mit Code 1: kein Traceback, der die
        # eigentliche Aussage verdeckt, und der Prozessmanager sieht einen fehlgeschlagenen Start.
        sys.exit(error)

    return {
        "WEB_WORKERS": workers,
        "DB_POOL_MAX": pool_max,
        "JOB_RUNNER_POOL": job_pool,
        "DB_CONN_BUDGET": budget,
        # Django ab 5.1 mit psycopg 3: der Schlüssel "pool" schaltet den Pool ein. 0 → Schlüssel weglassen.
        "DATABASE_OPTIONS": {"pool": {"min_size": 1, "max_size": pool_max}} if pool_max > 0 else {},
    }


def report(settings: dict, max_connections: int, active: int) -> str:
    """
    Text des Prüfkommandos. Die beiden Messwerte kommen aus der Datenbank:
        SHOW max_connections;
        SELECT count(*) FROM pg_stat_activity WHERE datname = current_database();
    """
    needed = settings["WEB_WORKERS"] * settings["DB_POOL_MAX"] + settings["JOB_RUNNER_POOL"]
    budget = settings["DB_CONN_BUDGET"]
    lines = [
        f"DB max_connections: {max_connections}",
        f"Active (this DB):   {active}",
        f"Budget / need:      {budget} / {needed}",
    ]
    # Zweite Prüfung, die beim Start nicht geht, weil sie die Datenbank braucht.
    if budget > max_connections:
        lines.append(f"PROBLEM: budget {budget} is larger than max_connections {max_connections}")
    else:
        lines.append(f"OK: {budget - needed} connections spare")
    return "\n".join(lines)


# ---------------------------------------------------------------------------------------------------------
# Demo
# ---------------------------------------------------------------------------------------------------------
if __name__ == "__main__":
    assert budget_error(workers=2, pool_max=5, job_pool=2, budget=12) is None  # genau am Rand ist erlaubt
    message = budget_error(workers=2, pool_max=5, job_pool=2, budget=11)
    assert message is not None and "2 workers × 5 pool + 2 job-runner = 12 > 11" in message
    assert "+ 8 extra = 58 > 50" in (budget_error(24, 2, 2, 50, extra=8) or "")

    # Der Fall aus der Kapazitätsrechnung: 24 Prozesse, Pool versehentlich auf 5 gelassen.
    try:
        load_settings({"WEB_WORKERS": "24", "DB_POOL_MAX": "5"})
        raise AssertionError("start should have been refused")
    except SystemExit as stop:
        assert "24 workers × 5 pool + 2 job-runner = 122 > 100" in str(stop.code)

    settings = load_settings({"WEB_WORKERS": "24", "DB_POOL_MAX": "2"})
    assert settings["DATABASE_OPTIONS"] == {"pool": {"min_size": 1, "max_size": 2}}
    assert "OK: 50 connections spare" in report(settings, max_connections=100, active=7)
    assert "PROBLEM" in report({**settings, "DB_CONN_BUDGET": 150}, max_connections=100, active=7)

    # Einmal-Prozess: Pool aus, Start wird auch bei kleinem Budget nicht blockiert.
    one_shot = load_settings({"WEB_WORKERS": "24", "DB_POOL_MAX": "0", "DB_CONN_BUDGET": "5"})
    assert one_shot["DATABASE_OPTIONS"] == {}

    print(report(settings, max_connections=100, active=7))
    print("ok: Rechnung, Abbruch beim Start und Pool-Abschaltung geprüft")
