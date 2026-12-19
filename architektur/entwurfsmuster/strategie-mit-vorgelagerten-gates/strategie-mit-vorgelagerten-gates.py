"""
Strategie-Muster: deterministische Gates zuerst, dann austauschbare Strategie, Dreiwert-Urteil
Wozu:      Eine Entscheidung ("passt diese Stellenanzeige?") kann billig per Regex oder teuer per
           Sprachmodell getroffen werden. Beide Wege sollen austauschbar sein und dasselbe Ergebnis
           liefern; eindeutige Fälle sollen den teuren Weg nicht erreichen; und ein Fehler darf nie
           dazu führen, dass etwas still aussortiert wird.
Ablauf:    1. decide() prüft zuerst deterministische Gates (Ausschlusswörter im Titel).
              Treffer -> sofort FILTERED_OUT, die Strategie wird nicht aufgerufen.
           2. Sonst ruft decide() die gewählte Strategie auf. In Python ist eine Strategie einfach
              eine Funktion Posting -> Decision; ein Interface mit einer Methode braucht es nicht.
           3. Jede Strategie liefert dieselbe Decision: MATCHED | UNCERTAIN | FILTERED_OUT (+ Grund).
           4. Die Modell-Strategie lässt das Modell nur Einzelkriterien mit ja/nein/unsicher
              beantworten; die Abbildung auf die Entscheidung macht Code (map_judgment).
           5. Ungültige Antwort oder Fehler -> UNCERTAIN (Prüfstapel), nie Ablehnung.
Herkunft:  eigenes Projekt (privat): lib/filter-decide.ts, lib/filter-types.ts, lib/filter-regex.ts,
           lib/filter-nimble.ts, lib/filter-judgment.ts, lib/title-filter.ts;
           eigenes Projekt (privat)/tools/scrape-to-mail: lib/filter-decide.ts, lib/filter-llm.ts
Braucht:   nichts (geprüft mit Python 3.13). Das Modell ist hier eine eingesetzte Funktion.
Starten:   python3 strategie-mit-vorgelagerten-gates.py
Geprüft:   ja, am 2026-11-15 mit python3 strategie-mit-vorgelagerten-gates.py
"""
import re
from dataclasses import dataclass
from enum import Enum
from typing import Any, Callable


@dataclass(frozen=True)
class Posting:
    title: str
    text: str = ""


class Status(Enum):
    MATCHED = "matched"
    UNCERTAIN = "uncertain"
    FILTERED_OUT = "filtered_out"


# Dieses Urteil getrennt vom Arbeitsstatus des Datensatzes speichern (Feld `fit` neben `status`),
# sonst überschreibt der nächste Arbeitsschritt, warum etwas im Stapel gelandet ist.
@dataclass(frozen=True)
class Decision:
    status: Status
    rejected_by: str | None = None  # nachvollziehbarer Grund, nur bei FILTERED_OUT


Strategy = Callable[[Posting], Decision]

# ---------- Gate: billig, deterministisch, für alle Strategien gleich ----------
HARD_EXCLUDE = ("senior", "lead", "principal")


def title_gate(title: str) -> Decision | None:
    # In Wörter zerlegen, dann "in" pro Wort: findet Zusammensetzungen ("Seniorentwickler").
    tokens = re.findall(r"[a-zäöüß]+", title.lower())
    for term in HARD_EXCLUDE:
        if any(term in token for token in tokens):
            return Decision(Status.FILTERED_OUT, f"Titel enthält '{term}'")
    return None


# ---------- Strategie 1: Regex ----------
def regex_strategy(posting: Posting) -> Decision:
    years = re.search(r"mindestens (\d+) jahre", posting.text, re.IGNORECASE)
    if years and int(years.group(1)) >= 3:
        return Decision(Status.FILTERED_OUT, f"Erfahrung: '{years.group(0)}'")
    if re.search(r"\bjunior\b|berufseinsteiger", posting.text, re.IGNORECASE):
        return Decision(Status.MATCHED)
    # Die Regex-Strategie lehnt nur ab, was sie SICHER erkennt. Alles andere ist UNCERTAIN.
    return Decision(Status.UNCERTAIN)


# ---------- Strategie 2: Modell urteilt über Einzelkriterien, Code entscheidet ----------
TRI = {"ja", "nein", "unsicher"}
CRITERIA = ("relevant_role", "needs_senior_experience")


def parse_judgment(raw: Any) -> dict[str, str] | None:
    """Die Antwort eines Modells ist fremde Eingabe: strikt prüfen."""
    if not isinstance(raw, dict):
        return None
    # isinstance(..., str) vor "in TRI": eine Liste als Wert wäre nicht hashbar und würde werfen.
    if not all(isinstance(raw.get(c), str) and raw[c] in TRI for c in CRITERIA):
        return None
    return {c: raw[c] for c in CRITERIA}


def map_judgment(j: dict[str, str] | None) -> Decision:
    """Kriterien -> Entscheidung, rein. Das Modell sagt nie 'ablehnen', es beantwortet Fragen."""
    if j is None:
        return Decision(Status.UNCERTAIN)  # keine gültige Antwort: nie ablehnen
    if j["relevant_role"] == "nein":
        return Decision(Status.FILTERED_OUT, "Rolle passt nicht")
    if j["needs_senior_experience"] == "ja":
        return Decision(Status.FILTERED_OUT, "Erfahrung gefordert")
    if j["relevant_role"] == "ja" and j["needs_senior_experience"] == "nein":
        return Decision(Status.MATCHED)
    return Decision(Status.UNCERTAIN)


def make_model_strategy(judge: Callable[[Posting], Any], retries: int = 1) -> Strategy:
    """judge schickt den Text ans Modell und liefert die rohe Antwort; eingesetzt, damit Tests kein Modell brauchen."""
    def strategy(posting: Posting) -> Decision:
        for _ in range(retries + 1):
            try:
                judgment = parse_judgment(judge(posting))
            except Exception:  # Netz- oder Serverfehler: wie ungültige Antwort behandeln. In echt loggen.
                judgment = None
            if judgment:
                return map_judgment(judgment)
        return map_judgment(None)
    return strategy


# ---------- Orchestrator ----------
def decide(posting: Posting, strategy: Strategy) -> Decision:
    return title_gate(posting.title) or strategy(posting)


def resolve_strategy(mode: str, judge: Callable[[Posting], Any]) -> Strategy:
    strategies = {"regex": regex_strategy, "model": make_model_strategy(judge)}
    if mode not in strategies:  # unbekannter Wert wirft, statt still auf einen Standard zu fallen
        raise ValueError(f"Ungültiger Modus {mode!r}. Erlaubt: {', '.join(strategies)}")
    return strategies[mode]


if __name__ == "__main__":
    calls = 0
    answers: list[Any] = []

    def fake_judge(_: Posting) -> Any:
        global calls
        calls += 1
        nxt = answers.pop(0)
        if isinstance(nxt, Exception):
            raise nxt
        return nxt

    model = resolve_strategy("model", fake_judge)

    # 1. Gate greift: das Modell wird nicht aufgerufen.
    assert decide(Posting("Senior Developer"), model).status is Status.FILTERED_OUT and calls == 0

    # 2. Gültige Antwort -> Code bildet ab.
    answers.append({"relevant_role": "ja", "needs_senior_experience": "nein"})
    assert decide(Posting("Developer"), model).status is Status.MATCHED
    answers.append({"relevant_role": "ja", "needs_senior_experience": "unsicher"})
    assert decide(Posting("Developer"), model).status is Status.UNCERTAIN

    # 3. Erst kaputt, dann gültig: der zweite Versuch zählt.
    calls = 0
    answers += ["kein JSON", {"relevant_role": "nein", "needs_senior_experience": "nein"}]
    assert decide(Posting("Koch"), model).status is Status.FILTERED_OUT and calls == 2

    # 4. Zweimal Fehler -> UNCERTAIN, nie FILTERED_OUT.
    answers += [ConnectionError("weg"), {"relevant_role": ["ja"]}]
    assert decide(Posting("Developer"), model).status is Status.UNCERTAIN

    # 5. Dieselbe Decision-Form aus der Regex-Strategie.
    regex = resolve_strategy("regex", fake_judge)
    assert decide(Posting("Dev", "Mindestens 5 Jahre Erfahrung"), regex).status is Status.FILTERED_OUT
    assert decide(Posting("Dev", "Junior willkommen"), regex).status is Status.MATCHED
    assert decide(Posting("Dev", "Wir suchen dich"), regex).status is Status.UNCERTAIN
    print("ok")
