"""
Perzentile und Fehlerklassen für Lasttests, in mehreren Sprachen deckungsgleich (Python-Fassung)

Wozu:      Ein Lasttest wird an mehreren Stellen ausgewertet (Live-Ansicht, Abschlussbericht,
           Nachauswertung). Damit alle dieselben Zahlen zeigen, gibt es EINE festgelegte Rechenregel,
           die in jeder Sprache genau so umgesetzt wird.
Ablauf:    1. Status klassifizieren: 2xx = Erfolg, 4xx = erwartete Ablehnung, alles andere = Fehler
              (5xx, "000" = keine Verbindung/Timeout, nicht-numerisch).
           2. Dauern aufsteigend sortieren.
           3. Perzentil p: Element bei Index n * p // 100, geklemmt auf n - 1. Leere Liste -> 0.
           4. Mittelwert: Summe / n, kaufmännisch auf ganze ms gerundet. Leere Liste -> 0.
           5. Fehlerquote = Fehler / alle Requests. 4xx zählen NICHT als Fehler.
Herkunft:  eigenes Projekt (privat): engine/dashboard/lib/aggregator.js, engine/cpp/src/summary.cpp, engine/login-capacity.sh
Braucht:   nichts (geprüft mit Python 3.13).
Starten:   python3 perzentile-und-fehlerklassen.py
Geprüft:   ja, am 2026-11-15 mit python3 perzentile-und-fehlerklassen.py
"""
import re
from collections import Counter


def classify_status(status: str | int) -> str:
    """4xx ist bei einem Lasttest eine richtige Antwort eines gesunden Servers und kein Fehler."""
    # Nur genau drei Ziffern gelten als Status: int() liest auch "2_00" (200), " 7 " und Unicode-Ziffern.
    if not re.fullmatch(r"[0-9]{3}", str(status)):
        return "error"   # "FAIL", "2_00" und anderes Nicht-Dreistelliges
    n = int(status)      # "000" -> 0, landet unten bei "error"
    if 200 <= n < 300:
        return "success"
    if 400 <= n < 500:
        return "rejected"
    return "error"


def percentile(sorted_values: list[int], percent: int) -> int:
    """Ganzzahlig rechnen (n * 95 // 100), nicht int(n * 0.95): Gleitkomma liegt bei manchen
    Prozentwerten knapp daneben (int(100 * 0.57) == 56)."""
    if not sorted_values:
        return 0
    return sorted_values[min(len(sorted_values) - 1, len(sorted_values) * percent // 100)]
    # Nicht statistics.quantiles() nehmen: das interpoliert zwischen Werten und liefert damit
    # andere Zahlen als die übrigen Sprachfassungen.


def summarize(rows: list[tuple[str, int]]) -> dict[str, float]:
    """rows = [(status, dauer_ms)]"""
    counts = Counter(classify_status(status) for status, _ in rows)
    durations = sorted(ms for _, ms in rows)
    n = len(durations)
    total = sum(durations)
    return {
        "n": n,
        "ok": counts["success"],
        "rejected": counts["rejected"],
        "errors": counts["error"],
        "error_rate": counts["error"] / n if n else 0.0,
        # NICHT round(total / n): Python rundet .5 zur geraden Zahl (round(10.5) == 10), JavaScript
        # rundet auf (11). Ganzzahlig "halb aufrunden" ist in allen Sprachen gleich.
        "avg": (2 * total + n) // (2 * n) if n else 0,
        "p50": percentile(durations, 50),
        "p95": percentile(durations, 95),
        "max": durations[-1] if n else 0,
    }


def percent_text(errors: int, n: int) -> str:
    # Fehlerquote ganzzahlig in Promille, halb aufrunden (6,25 % -> 6.3), dann als Prozent mit einer Stelle.
    # toFixed/%.1f/F1/String.format runden je Sprache verschieden (6.25 -> 6.3 oder 6.2)
    # und machen die Summary-Zeilen unvergleichbar.
    tenths = (2 * errors * 1000 + n) // (2 * n) if n else 0
    return f"{tenths // 10}.{tenths % 10}"


def format_summary(s: dict[str, float]) -> str:
    """Eine Zeile in festem Format: die Ausgaben aller Sprachfassungen lassen sich per diff vergleichen."""
    return (f"n={s['n']} ok={s['ok']} rejected={s['rejected']} errors={s['errors']} "
            f"error_rate={percent_text(s['errors'], s['n'])} avg={s['avg']} p50={s['p50']} p95={s['p95']} max={s['max']}")


def sample_rows() -> list[tuple[str, int]]:
    """Dieselben 20 Messwerte wie in allen anderen Sprachfassungen."""
    rows = []
    for i in range(1, 21):
        status = "200"
        if i % 10 == 0:
            status = "500"
        elif i == 7:
            status = "000"
        elif i % 4 == 1:
            status = "404"
        rows.append((status, i * 7 % 20 + 1))  # 1..20 in gemischter Reihenfolge
    return rows


if __name__ == "__main__":
    line = format_summary(summarize(sample_rows()))
    print(line)
    assert line == "n=20 ok=12 rejected=5 errors=3 error_rate=15.0 avg=11 p50=11 p95=20 max=20"
    assert format_summary(summarize([])) == "n=0 ok=0 rejected=0 errors=0 error_rate=0.0 avg=0 p50=0 p95=0 max=0"
    assert [classify_status(s) for s in ("FAIL", 302, "429")] == ["error", "error", "rejected"]
    assert [classify_status(s) for s in ("2_00", "2e2", " 200", "200")] == ["error", "error", "error", "success"]
    assert "error_rate=6.3 " in format_summary(summarize([("200", 10)] * 15 + [("500", 10)]))  # 6,25 % wie in allen Fassungen
    assert percentile([42], 95) == 42
    assert round(10.5) == 10 and int(100 * 0.57) == 56  # die beiden Fallen, die die Regel umgeht
    print("ok")
