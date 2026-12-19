"""
Konfig-Einträge gegen ein Feldschema prüfen, fehlerhafte überspringen statt abbrechen

Wozu:      Eine Konfigdatei enthält eine Liste gleichartiger Einträge (hier: Suchanfragen pro Portal), die
           ein Mensch pflegt. Ein Tippfehler in einem von zwanzig Einträgen soll weder still verschluckt
           werden noch den ganzen Lauf kosten. Jeder Adapter beschreibt seine Felder als Daten.
Ablauf:    1. Schema pro Adapter: Liste von QueryField (key, required).
           2. check_query(schema, query) liefert Probleme als Daten: Missing oder Unknown.
           3. describe_problem macht daraus Text (match auf den Typ).
           4. usable_queries filtert beim Lauf: fehlerhafte Einträge fallen mit Warnung heraus.
           5. Beim Speichern dieselbe Prüfung streng anwenden: irgendein Problem → nichts schreiben.
Herkunft:  eigenes Projekt (privat): lib/query-schema.ts, lib/config-store.ts (validateSources); hier nach Python übertragen
Braucht:   nichts (Python 3.10+ wegen match)
Starten:   python query-schema-pruefung-an-der-grenze.py
Geprüft:   ja, am 2026-11-15 mit python3 query-schema-pruefung-an-der-grenze.py (Python 3.13)
"""

import logging
from collections.abc import Callable
from dataclasses import dataclass

logger = logging.getLogger("sources")


@dataclass(frozen=True)
class QueryField:
    key: str
    required: bool = False


@dataclass(frozen=True)
class Adapter:
    name: str
    query_schema: tuple[QueryField, ...]


# Probleme als kleine Datenklassen statt als fertige Sätze: Tests vergleichen Werte, und eine Oberfläche
# kann auf die Art reagieren (Feld rot markieren), ohne Text zu zerlegen.
@dataclass(frozen=True)
class Missing:
    key: str


@dataclass(frozen=True)
class Unknown:
    key: str
    expected: tuple[str, ...]


QueryProblem = Missing | Unknown


def check_query(schema: tuple[QueryField, ...], query: dict[str, str]) -> list[QueryProblem]:
    """Leere Liste = in Ordnung."""
    known = tuple(f.key for f in schema)
    problems: list[QueryProblem] = []
    for f in schema:
        # Nur Leerzeichen zählt als fehlend, sonst geht eine leere Suche hinaus.
        if f.required and not query.get(f.key, "").strip():
            problems.append(Missing(f.key))
    # Unbekannte Schlüssel sind fast immer Tippfehler ("locaton"); still ignoriert liefe die Anfrage
    # ohne den gemeinten Filter.
    problems += [Unknown(key, known) for key in query if key not in known]
    return problems


def describe_problem(p: QueryProblem) -> str:
    match p:
        case Missing(key):
            return f'Pflichtfeld "{key}" fehlt'
        case Unknown(key, expected):
            return f'unbekannter Schlüssel "{key}", erwartet: {", ".join(expected)}'


def usable_queries(
    adapter: Adapter, queries: list[dict[str, str]], warn: Callable[[str], None] = logger.warning
) -> list[dict[str, str]]:
    """Beim Lauf nachsichtig: Der Rest läuft weiter. `warn` ist ein Parameter, damit Tests die
    Meldungen einsammeln können, ohne das Logging umzubiegen."""
    usable = []
    for i, query in enumerate(queries, start=1):
        problems = check_query(adapter.query_schema, query)
        if problems:
            warn(f"[{adapter.name}] Anfrage {i} übersprungen: {'; '.join(map(describe_problem, problems))}")
        else:
            usable.append(query)
    return usable


def validate_for_save(adapter: Adapter, queries: list[dict[str, str]]) -> list[str]:
    """Beim Speichern streng: Jede Meldung zurückgeben; ist die Liste nicht leer, wird nichts geschrieben.
    Der Server ruft das auch dann auf, wenn das Formular im Browser schon geprüft hat."""
    return [
        f"Anfrage {i}: {describe_problem(p)}"
        for i, query in enumerate(queries, start=1)
        for p in check_query(adapter.query_schema, query)
    ]


if __name__ == "__main__":
    jobs = Adapter("jobs", (QueryField("keyword", required=True), QueryField("location")))

    assert check_query(jobs.query_schema, {"keyword": "python", "location": "Wien"}) == []
    assert check_query(jobs.query_schema, {"keyword": "   ", "locaton": "Wien"}) == [
        Missing("keyword"),
        Unknown("locaton", ("keyword", "location")),
    ]

    warnings: list[str] = []
    queries = [{"keyword": "python"}, {"location": "Graz"}, {"keyword": "java", "location": "Linz"}]
    assert usable_queries(jobs, queries, warnings.append) == [queries[0], queries[2]]  # zwei von drei laufen
    assert warnings == ['[jobs] Anfrage 2 übersprungen: Pflichtfeld "keyword" fehlt']

    assert validate_for_save(jobs, [queries[0]]) == []
    assert validate_for_save(jobs, [{"keyword": "x", "page": "2"}]) == [
        'Anfrage 1: unbekannter Schlüssel "page", erwartet: keyword, location'
    ]
    print("ok: Probleme als Daten, Lauf überspringt, Speichern lehnt ab")
