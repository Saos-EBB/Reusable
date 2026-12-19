"""
RAG-Kontext packen: verschiedene Dateien zuerst, dann auffüllen, im Token-Budget; Antwort-Zitate [n] prüfen

Wozu:      Ein kleines lokales Modell (4B, 8k Kontext) sieht nur wenige Abschnitte. Welche, entscheidet mehr über
           die Antwortqualität als das Modell selbst: Eine lange Datei darf nicht alle Plätze belegen, der zweite
           passende Abschnitt derselben Datei soll trotzdem mit, und was nicht passt, wird übersprungen statt
           abgeschnitten. Danach wird geprüft, ob das Modell nur Quellen zitiert, die es wirklich gab.
Ablauf:    1. Budget = Kontext - Antwort-Tokens - System-Prompt - Frage - Reserve (lesen kostet auf der CPU die
              meiste Zeit: ~130 Tokens/s beim Prompt, darum kein Platz für Füllmaterial).
           2. Pass 1: höchstens 1 Abschnitt pro Datei, bis 4 verschiedene Dateien gewählt sind.
           3. Pass 2: weitere Abschnitte (auch aus schon gewählten Dateien), aber nur aus den ersten 8 Rängen.
           4. Pass 3: restliche Plätze (max. 6) wieder mit anderen Dateien.
           5. Passt gar nichts ins Budget → den besten Abschnitt gekürzt nehmen, nie leer antworten.
           6. Kontext als "[n] datei (lines a-b) - Überschrift" + Text; System-Prompt verlangt [n] für jede Aussage.
           7. Zitate aus der Antwort lesen ([1], [2][3], [1, 4]); Nummern außerhalb 1..n sind "ungültig" und
              werden dem Nutzer angezeigt statt still verschluckt.
Herkunft:  eigenes Projekt (privat): system/notebook.py (context_budget, pack, _context, citations, SYSTEM_PROMPT); die Zahlen
           4/8/6 stammen aus einem Parameter-Sweep (llm/benchmarks/suche-messen-statt-raten)
Braucht:   nichts (Standardbibliothek), geprüft mit Python 3.12
Starten:   python kontext-packen-und-zitate-pruefen.py
Geprüft:   ja, am 2026-11-27 mit python kontext-packen-und-zitate-pruefen.py
"""
import re
from collections import Counter
from dataclasses import dataclass

DISTINCT, FILL_RANKS, MAX_SOURCES, PER_FILE = 4, 8, 6, 1
SYSTEM_PROMPT = (
    "You answer questions using ONLY the numbered source passages provided. Cite every claim with the "
    "passage number in square brackets, e.g. [1] or [2][3]. If the passages do not contain the answer, say so "
    "plainly instead of guessing. Answer in the language of the question. Be brief."
)
CITE_RE = re.compile(r"\[(\d{1,2}(?:\s*[,;]\s*\d{1,2})*)\]")


@dataclass
class Passage:
    path: str
    start: int
    end: int
    heading: str
    text: str


def estimate_tokens(text: str) -> int:
    return len(text) // 3 + 1          # grob, eher zu viel; für Deutsch + Code ausreichend


def context_budget(ctx_size: int, answer_tokens: int, question: str) -> int:
    return ctx_size - answer_tokens - estimate_tokens(SYSTEM_PROMPT + question) - 60


def pack(ranked: list[Passage], budget: int) -> list[Passage]:
    chosen: dict[int, Passage] = {}
    used, per_file = 0, Counter()
    first = min(MAX_SOURCES, DISTINCT)
    for limit, depth, cap in ((PER_FILE, len(ranked), first),          # verschiedene Dateien zuerst
                              (MAX_SOURCES, FILL_RANKS, MAX_SOURCES),  # gute Ränge auch aus derselben Datei
                              (PER_FILE, len(ranked), MAX_SOURCES)):   # Rest wieder breit
        for i, p in enumerate(ranked[:depth]):
            if len(chosen) >= cap:
                break
            if i in chosen or per_file[p.path] >= limit:
                continue
            cost = estimate_tokens(p.text) + 25                       # + Kopfzeile "[n] datei (lines …)"
            if cost > budget - used:
                continue                                              # überspringen, nicht abschneiden
            chosen[i] = p
            per_file[p.path] += 1
            used += cost
    if not chosen and ranked and budget > 225:
        p = ranked[0]
        return [Passage(p.path, p.start, p.end, p.heading, p.text[: (budget - 25) * 3])]
    return [chosen[i] for i in sorted(chosen)]                        # Rangfolge behalten: [1] ist der beste


def context(passages: list[Passage]) -> str:
    return "\n\n".join(f"[{i}] {p.path} (lines {p.start}-{p.end}) - {p.heading}\n{p.text}"
                       for i, p in enumerate(passages, 1))


def citations(answer: str, n_sources: int) -> tuple[list[int], list[int]]:
    found = []
    for m in CITE_RE.finditer(answer):
        found += [int(x) for x in re.split(r"[,;]", m.group(1))]
    found = list(dict.fromkeys(found))
    return [n for n in found if 1 <= n <= n_sources], [n for n in found if not 1 <= n <= n_sources]


if __name__ == "__main__":
    long_file = [Passage("docs/betrieb.md", i * 20 + 1, i * 20 + 20, f"Teil {i}", "x" * 600) for i in range(5)]
    others = [Passage(f"docs/{n}.md", 1, 10, n, "y" * 300) for n in ("backup", "deploy", "env")]
    ranked = long_file[:2] + others + long_file[2:]                   # Ränge: betrieb, betrieb, backup, ...
    got = pack(ranked, budget=2000)
    assert [p.path for p in got][:1] == ["docs/betrieb.md"]
    assert len({p.path for p in got}) == 4, "vier verschiedene Dateien, nicht fünfmal betrieb.md"
    assert len(got) == 6 and sum(p.path == "docs/betrieb.md" for p in got) == 3, "weitere gute Abschnitte derselben Datei kommen mit"
    assert sum(estimate_tokens(p.text) + 25 for p in got) <= 2000

    tiny = pack([Passage("big.md", 1, 99, "Groß", "z" * 9000)], budget=400)
    assert len(tiny) == 1 and len(tiny[0].text) < 9000, "nichts passt → bester Abschnitt gekürzt"

    assert context(got[:1]).startswith("[1] docs/betrieb.md (lines 1-20) - Teil 0\n")
    assert citations("Erst gpg [1], dann restore [2][3], siehe auch [1, 7].", 3) == ([1, 2, 3], [7])
    assert context_budget(8192, 450, "Wie spiele ich ein Backup ein?") > 7000
    print("ok")
