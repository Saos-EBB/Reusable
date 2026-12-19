"""
Elo-Wertung aus Ereignissen, stapelweise mit Wasserzeichen (Python-Fassung)

Wozu:      Wertungen (Elo/MMR) nicht bei jedem Klick im Request ändern, sondern alle paar Minuten in
           einem Job aus den seither angefallenen Ereignissen nachrechnen. Das Wasserzeichen merkt sich,
           bis wohin schon gezählt wurde: nichts doppelt, nichts vergessen.
Ablauf:    1. Transaktion öffnen und das Wasserzeichen sperren (zwei Läufe dürfen nie dasselbe Fenster rechnen).
           2. Fenster (letzter Lauf, jetzt] festlegen und die Ereignisse darin lesen.
           3. Wertungen aller Beteiligten EINMAL lesen; Änderungen je Spieler in Python summieren.
           4. Gerundete Änderungen in einem Stapel schreiben (nie unter 0).
           5. Wasserzeichen auf "jetzt" setzen, in derselben Transaktion.
           6. Änderungen protokollieren und auffällige Sprünge der letzten 24 h markieren.
Herkunft:  eigenes Projekt (privat): backend/league/services.py (update_mmr, _deltas, _flag_jumps), backend/league/jobs.py,
           Tests backend/tests/test_league.py (dort Django + PostgreSQL)
Braucht:   nichts (Python 3.13, sqlite3 aus der Standardbibliothek, damit die Datei ohne Dienste läuft).
           Die PostgreSQL-Fassung mit FOR UPDATE steht in der .sql-Datei daneben. In Django heißt es:
           with transaction.atomic(): mark = JobRun.objects.select_for_update().get(name=...)
Starten:   python3 elo-aus-ereignissen-mit-wasserzeichen.py
Geprüft:   ja, am 2026-11-15 mit python3 elo-aus-ereignissen-mit-wasserzeichen.py
"""
import sqlite3
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

SCHEMA = """
CREATE TABLE players (id INTEGER PRIMARY KEY, rating INTEGER NOT NULL DEFAULT 1000, flagged_at REAL);
-- kind = 'win': giver ist der Verlierer, receiver der Gewinner (so passen alle Arten in eine Form)
CREATE TABLE rating_events (id INTEGER PRIMARY KEY, giver_id INTEGER, receiver_id INTEGER,
                            kind TEXT CHECK (kind IN ('like', 'superlike', 'skip', 'win')), created_at REAL);
CREATE INDEX rating_events_created_at ON rating_events (created_at);
CREATE TABLE job_watermarks (name TEXT PRIMARY KEY, last_ok_at REAL);
-- kleines Protokoll der geschriebenen Änderungen, nur für die Sprung-Erkennung
CREATE TABLE rating_changes (player_id INTEGER, delta INTEGER, run_at REAL);
"""
WATERMARK = "rating"

Event = tuple[int, int, str]  # (giver_id, receiver_id, kind)


@dataclass(frozen=True)
class Config:
    k: float = 16            # Gewicht für like/skip
    k_win: float = 24        # Gewicht für Siege
    first_window: timedelta = timedelta(minutes=15)
    flag_daily_gain: int = 150


def expected(giver: float, receiver: float) -> float:
    """Erwartungswert des Empfängers gegen den Geber (0..1); gleiche Wertung -> 0.5."""
    return 1 / (1 + 10 ** ((giver - receiver) / 400))


def compute_deltas(events: list[Event], rating: dict[int, int], cfg: Config) -> dict[int, float]:
    """Reine Funktion ohne Datenbank: Änderung je Spieler, ungerundet.
    Gerechnet wird mit den Wertungen zu BEGINN des Laufs. Die Reihenfolge der Ereignisse ist damit egal,
    und derselbe Lauf liefert immer dasselbe Ergebnis."""
    delta: dict[int, float] = defaultdict(float)
    for giver, receiver, kind in events:
        if giver not in rating or receiver not in rating:
            continue  # gelöschte Konten überspringen statt den ganzen Lauf abzubrechen
        e = expected(rating[giver], rating[receiver])
        if kind == "skip":
            delta[receiver] -= cfg.k * e                # ein erwarteter Korb kostet wenig
        elif kind == "win":
            gain = cfg.k_win * (1 - e)                  # Nullsummenspiel: Verlierer zahlt den Gewinn
            delta[receiver] += gain
            delta[giver] -= gain
        else:
            delta[receiver] += cfg.k * (1 - e) * (2 if kind == "superlike" else 1)
    return delta


def _events(db: sqlite3.Connection, since: float, until: float) -> list[Event]:
    # Links offen (>), rechts geschlossen (<=): ein Ereignis genau auf der Grenze gehört zu genau einem Lauf.
    return db.execute(
        "SELECT giver_id, receiver_id, kind FROM rating_events WHERE created_at > ? AND created_at <= ?",
        (since, until),
    ).fetchall()


def _ratings(db: sqlite3.Connection, events: list[Event]) -> dict[int, int]:
    ids = sorted({pid for giver, receiver, _ in events for pid in (giver, receiver)})
    if not ids:
        return {}
    marks = ",".join("?" * len(ids))  # nur die Platzhalter werden gebaut, die Werte gehen getrennt mit
    return dict(db.execute(f"SELECT id, rating FROM players WHERE id IN ({marks})", ids))


def update_ratings(db: sqlite3.Connection, now: datetime, cfg: Config = Config()) -> int:
    """Ein Lauf. Gibt zurück, wie viele Wertungen sich geändert haben."""
    until = now.timestamp()
    # BEGIN IMMEDIATE nimmt in SQLite sofort die Schreibsperre: ein zweiter Lauf wartet hier, bis der
    # erste fertig ist, und liest dann das neue Wasserzeichen. In PostgreSQL leistet das
    # SELECT ... FOR UPDATE auf der Wasserzeichen-Zeile (Django: select_for_update()).
    db.execute("BEGIN IMMEDIATE")
    try:
        db.execute("INSERT OR IGNORE INTO job_watermarks (name) VALUES (?)", (WATERMARK,))
        (last_ok,) = db.execute("SELECT last_ok_at FROM job_watermarks WHERE name = ?", (WATERMARK,)).fetchone()
        since = last_ok if last_ok is not None else (now - cfg.first_window).timestamp()
        # Zeitpunkt nicht nach dem Wasserzeichen (Uhr-Sprung, Handaufruf mit älterer Zeit): nichts rechnen. Das Wasserzeichen darf nie zurückwandern, sonst würden schon gewertete Ereignisse im nächsten Lauf noch einmal zählen.
        if until <= since:
            db.execute("ROLLBACK")
            return 0

        events = _events(db, since, until)
        raw = compute_deltas(events, _ratings(db, events), cfg)
        # Erst summieren, dann einmal runden; Nullen nicht schreiben.
        # (round() rundet .5 zur geraden Zahl; bei einer Wertung ist das unerheblich.)
        delta = {pid: round(d) for pid, d in raw.items() if round(d) != 0}

        # EIN Stapel statt einer Abfrage pro Spieler. MAX(0, ...) verhindert negative Wertungen.
        # PostgreSQL: UPDATE ... FROM (VALUES (%s::bigint, %s::int), ...) AS v(id, delta), siehe .sql-Datei.
        db.executemany("UPDATE players SET rating = MAX(0, rating + ?) WHERE id = ?",
                       [(d, pid) for pid, d in delta.items()])

        # Das Wasserzeichen wandert in derselben Transaktion wie die Wertungen. Bricht der Lauf ab,
        # rollt beides zurück und der nächste Lauf rechnet das Fenster vollständig neu.
        db.execute("UPDATE job_watermarks SET last_ok_at = ? WHERE name = ?", (until, WATERMARK))
        db.executemany("INSERT INTO rating_changes (player_id, delta, run_at) VALUES (?, ?, ?)",
                       [(pid, d, until) for pid, d in delta.items()])
        if delta:
            _flag_jumps(db, set(delta), now, cfg.flag_daily_gain)
        db.execute("COMMIT")
        return len(delta)
    except BaseException:
        db.execute("ROLLBACK")
        raise


def _flag_jumps(db: sqlite3.Connection, player_ids: set[int], now: datetime, limit: int) -> None:
    """Wer in 24 h mehr als limit gewonnen hat, wird für die Moderation markiert (Verdacht auf
    abgesprochene Bewertungen); höchstens eine Markierung pro 24 h.
    Das Original hatte kein Protokoll und rechnete den Tagesgewinn aus den Ereignissen der letzten 24 h
    mit den AKTUELLEN Wertungen nach. Das unterschätzt genau die Auffälligen: wer schon gestiegen ist,
    bekommt nachträglich pro Like weniger angerechnet. Die Summe der wirklich geschriebenen Änderungen
    ist exakt."""
    day_ago = (now - timedelta(hours=24)).timestamp()
    marks = ",".join("?" * len(player_ids))
    jumped = [pid for (pid,) in db.execute(
        f"SELECT player_id FROM rating_changes WHERE run_at > ? AND player_id IN ({marks}) "
        "GROUP BY player_id HAVING SUM(delta) > ?",
        (day_ago, *sorted(player_ids), limit),
    )]
    db.executemany(
        "UPDATE players SET flagged_at = ? WHERE id = ? AND (flagged_at IS NULL OR flagged_at < ?)",
        [(now.timestamp(), pid, day_ago) for pid in jumped],
    )


if __name__ == "__main__":
    # isolation_level=None: das Modul startet keine eigenen Transaktionen, BEGIN/COMMIT stehen im Code.
    db = sqlite3.connect(":memory:", isolation_level=None)
    db.executescript(SCHEMA)
    db.executemany("INSERT INTO players (id) VALUES (?)", [(i,) for i in range(1, 9)])

    t0 = datetime(2026, 1, 1, 12, 0, tzinfo=timezone.utc)  # feste Zeiten: die Demo rechnet immer gleich

    def at(minutes: int) -> datetime:
        return t0 + timedelta(minutes=minutes)

    db.execute("INSERT INTO job_watermarks VALUES (?, ?)", (WATERMARK, t0.timestamp()))
    db.executemany(
        "INSERT INTO rating_events (giver_id, receiver_id, kind, created_at) VALUES (?, ?, ?, ?)",
        [(2, 1, "like", at(5).timestamp()),
         (3, 4, "skip", at(6).timestamp()),
         (4, 2, "superlike", at(7).timestamp()),
         (6, 5, "win", at(8).timestamp()),       # 5 schlägt 6
         (2, 3, "like", at(15).timestamp()),     # genau auf der Grenze des ersten Laufs
         (1, 3, "like", at(20).timestamp())],    # gehört erst zum zweiten Lauf
    )

    def ratings() -> list[int]:
        return [r for (r,) in db.execute("SELECT rating FROM players WHERE id <= 6 ORDER BY id")]

    assert expected(1000, 1000) == 0.5
    assert 16 * (1 - expected(1400, 1000)) > 16 * (1 - expected(600, 1000))  # Zuspruch von oben zählt mehr

    assert update_ratings(db, at(15)) == 6
    assert ratings() == [1008, 1016, 1008, 992, 1012, 988], ratings()
    assert update_ratings(db, at(15)) == 0                 # leeres Fenster: nichts doppelt
    assert update_ratings(db, at(5)) == 0                  # älterer Zeitpunkt: Wasserzeichen wandert nicht zurück
    assert update_ratings(db, at(30)) == 1                 # nur das Ereignis von 12:20
    assert ratings()[2] == 1016

    # Sprung-Markierung: 30 Likes in einem Fenster auf Spieler 7 (30 x 8 = 240 > 150).
    db.executemany(
        "INSERT INTO rating_events (giver_id, receiver_id, kind, created_at) VALUES (8, 7, 'like', ?)",
        [(at(40).timestamp(),)] * 30,
    )
    update_ratings(db, at(45))
    flagged = [pid for (pid,) in db.execute("SELECT id FROM players WHERE flagged_at IS NOT NULL")]
    assert flagged == [7], flagged
    print("ok")
