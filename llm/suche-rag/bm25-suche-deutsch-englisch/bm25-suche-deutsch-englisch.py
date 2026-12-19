"""
BM25-Suche für gemischt deutsch/englische Repos: Umlaute falten, leicht stemmen, Komposita finden, Zusatzbegriffe gewichten

Wozu:      Die Suche hinter einem lokalen "Frag dein Repo" (RAG) ohne Embeddings und ohne Vektor-DB. Fragen sind
           deutsch oder englisch, Doku und Code gemischt ("wie spiele ich ein Backup wieder ein" muss
           "## Backup einspielen" finden, "paginate" muss "pagination" finden, camelCase muss zerfallen).
Ablauf:    1. tokenize: camelCase trennen, klein, ä→ae (Frage und Text treffen sich, egal wie geschrieben),
              Stoppwörter de+en raus, leichtes Stemming (bis zu 2 Endungen, Stamm >= 4 Zeichen, "ss" bleibt).
           2. Felder gewichten: Überschrift x2, Dateiname x3, Ordner x1 - sie sagen, worum es im Abschnitt geht.
           3. Invertierter Index (Wort -> [(Abschnitt, Häufigkeit)]), BM25 (k1 1.4, b 0.75).
           4. Varianten aus dem Vokabular: gleicher Präfix (Gewicht 0.6) und Wort im Kompositum (0.4, ab 5
              Buchstaben: "spiel" in "einspiel"); pro Abschnitt zählt die beste Form, nicht die Summe.
           5. Zusatzbegriffe (z. B. vom Modell vorgeschlagen) zählen 0.3 und NICHT zur Abdeckung - die Abdeckung
              (Anteil der Fragewörter im Abschnitt) bleibt ein ehrliches Signal für "gar nichts gefunden".
Herkunft:  eigenes Projekt (privat): system/notebook.py (tokenize, _stem, Index.forms, Index.search); gemessen mit 52 Fragen an
           zwei echten Repos: richtige Datei im Modell-Kontext 54 % -> 87 % (siehe
           llm/benchmarks/suche-messen-statt-raten)
Braucht:   nichts (Standardbibliothek), geprüft mit Python 3.12
Starten:   python bm25-suche-deutsch-englisch.py
Geprüft:   ja, am 2026-11-27 mit python bm25-suche-deutsch-englisch.py
"""
import math
import re
from collections import Counter
from dataclasses import dataclass, field

UMLAUTS = str.maketrans({"ä": "ae", "ö": "oe", "ü": "ue", "ß": "ss"})
TOKEN_RE = re.compile(r"[a-z0-9]+")
# Kurz gehalten; das Original hat ~250 Wörter inkl. Umgangssprache ("gibts", "nen", "bekomm", "kriege").
STOP = {w.translate(UMLAUTS) for w in """a an and are as at be by can do does for from get has have how i if in is it
of on or the this to was what when where which why will with you your aber als auch auf aus bei bin das dass den der
des die ein eine einen für gibt hab habe hat ich im in ist kann man mit nach nicht oder sich sind so und von was
welche wenn wie wieder wir wird wo zu zum zur""".split()}
SUFFIXES = ("ungen", "ung", "heiten", "heit", "keiten", "keit", "ieren", "iert", "ern", "en", "er", "em", "es",
            "ing", "ed", "e", "s")
WEIGHTS = {"heading": 2, "file": 3, "dirs": 1}
W_PREFIX, W_INFIX, W_EXTRA = 0.6, 0.4, 0.3


def stem(w: str) -> str:
    if w.isdigit():
        return w
    for _ in range(2):                  # "containers" -> "container" -> "contain", genau wie "container"
        for suf in SUFFIXES:
            if w.endswith(suf) and len(w) - len(suf) >= 4 and not (suf == "s" and w.endswith("ss")):
                w = w[:-len(suf)]
                break
        else:
            break
    return w


def tokenize(text: str) -> list[str]:
    # Rückverweise \1 \2 nicht vergessen: r" " statt r"\1 \2" machte aus keepAliveTimeout "kee liv imeout".
    text = re.sub(r"([a-z])([A-Z])", r"\1 \2", text).lower().translate(UMLAUTS)
    return [stem(t) for t in TOKEN_RE.findall(text) if t not in STOP and len(t) > 1]


@dataclass
class Passage:
    path: str
    heading: str
    text: str
    tokens: Counter = field(default_factory=Counter)
    length: int = 0


def make_passage(path: str, heading: str, text: str) -> Passage:
    parts = path.replace("-", " ").replace("_", " ").split("/")
    toks = (tokenize(text) + WEIGHTS["heading"] * tokenize(heading)
            + WEIGHTS["file"] * tokenize(parts[-1].rsplit(".", 1)[0]) + WEIGHTS["dirs"] * tokenize(" ".join(parts[:-1])))
    p = Passage(path, heading, text, Counter(toks))
    p.length = sum(p.tokens.values())
    return p


class Index:
    k1, b = 1.4, 0.75

    def __init__(self, passages: list[Passage]):
        self.passages = passages
        self.postings: dict[str, list[tuple[int, int]]] = {}
        for i, p in enumerate(passages):
            for t, tf in p.tokens.items():
                self.postings.setdefault(t, []).append((i, tf))
        self.avgdl = sum(p.length for p in passages) / max(len(passages), 1)
        self.vocab = [v for v in self.postings if len(v) >= 4 and not v.isdigit()]

    def forms(self, t: str) -> list[tuple[str, float]]:
        out = [(t, 1.0)]
        if len(t) < 5 or t.isdigit():
            return out
        for v in self.vocab:
            if v == t:
                continue
            if (v.startswith(t) or (t.startswith(v) and len(v) >= 5)) and abs(len(v) - len(t)) <= 4:
                out.append((v, W_PREFIX))                       # paginat ~ pagination
            elif t in v and len(v) <= len(t) + 10:
                out.append((v, W_INFIX))                        # spiel ~ einspiel, gast ~ gastzugang
        return out

    def search(self, query: str, k: int = 5, extra: list[str] | None = None) -> list[tuple[float, Passage, float]]:
        """[(score, passage, coverage)]; coverage = Anteil der Fragewörter (nicht der Zusatzbegriffe) im Abschnitt."""
        terms = list(dict.fromkeys(tokenize(query)))
        extra_terms = [t for t in dict.fromkeys(tokenize(" ".join(extra or []))) if t not in terms]
        n = len(self.passages)
        scores: dict[int, float] = {}
        hits: Counter = Counter()
        for t in terms + extra_terms:
            tw = 1.0 if t in terms else W_EXTRA
            best: dict[int, float] = {}
            for form, w in self.forms(t):
                post = self.postings.get(form)
                if not post:
                    continue
                idf = math.log(1 + (n - len(post) + 0.5) / (len(post) + 0.5)) * w * tw
                for i, tf in post:
                    dl = self.passages[i].length
                    v = idf * tf * (self.k1 + 1) / (tf + self.k1 * (1 - self.b + self.b * dl / self.avgdl))
                    best[i] = max(best.get(i, 0.0), v)          # beste Form zählt, Varianten addieren sich nicht
            for i, v in best.items():
                scores[i] = scores.get(i, 0.0) + v
                if tw == 1.0:
                    hits[i] += 1
        ranked = sorted(scores.items(), key=lambda x: -x[1])[:k]
        return [(s, self.passages[i], hits[i] / max(len(terms), 1)) for i, s in ranked]


if __name__ == "__main__":
    assert tokenize("keepAliveTimeout") == ["keep", "aliv", "timeout"]
    assert tokenize("Aufräumen") == tokenize("aufraeumen")
    assert tokenize("containers") == tokenize("container")
    assert tokenize("Wie funktioniert das Caching?") == ["funktion", "cach"]

    idx = Index([
        make_passage("docs/betrieb.md", "Backup einspielen", "Zum Einspielen gpg -d und danach pg_restore."),
        make_passage("docs/betrieb.md", "Backup erstellen", "Nachts um 3 Uhr, 14 Tage aufbewahrt."),
        make_passage("db/keyset-pagination.md", "Keyset pagination", "Opaque cursor instead of OFFSET."),
        make_passage("api/shutdown.ts", "shutdown.ts", "process.on('SIGTERM', () => server.close())"),
    ])
    top = idx.search("wie spiele ich ein backup wieder ein")
    assert top[0][1].heading == "Backup einspielen", top          # Kompositum: spiel -> einspiel
    assert idx.search("how do I paginate a list")[0][1].path == "db/keyset-pagination.md"   # Präfix-Variante

    # "sauber runterfahren" hat kein gemeinsames Wort mit dem Code; Zusatzbegriffe (vom Modell) überbrücken das,
    # zählen aber nicht als Abdeckung: die Antwort bleibt als "schwacher Treffer" erkennbar.
    plain = idx.search("node sauber runterfahren")
    helped = idx.search("node sauber runterfahren", extra=["graceful shutdown", "SIGTERM"])
    assert not plain and helped[0][1].path == "api/shutdown.ts" and helped[0][2] == 0.0
    print("ok")
