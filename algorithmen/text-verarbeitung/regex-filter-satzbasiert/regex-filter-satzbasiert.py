"""
Regex-Filter auf Satzebene mit konfigurierbaren Wortlisten und Entschärfern (Python-Fassung)

Wozu:      Einen Text ohne LLM danach bewerten, ob er eine harte Anforderung enthält (Beispiel:
           "mindestens 3 Jahre Berufserfahrung"). Eine Zahl allein sagt nichts ("seit 20 Jahren am
           Markt"); erst der Satz drumherum entscheidet. Die Wortlisten kommen aus JSON.
Ablauf:    1. Text klein schreiben und in Sätze zerlegen (Satzzeichen, Zeilenumbruch, Aufzählungszeichen).
           2. Satz mit Entschärfer ("idealerweise", "keine", ...) überspringen.
           3. Enthält der Satz eine harte Phrase ("mehrjährige"), ist das ein Treffer.
           4. Sonst: nur wenn ein Kontextwort im Satz steht, die Jahreszahl herausziehen
              (Bereich "3-5" zuerst, untere Zahl zählt) und mit der Schwelle vergleichen.
           5. Kein Satz hat getroffen -> nicht disqualifiziert (im Zweifel durchlassen).
Herkunft:  eigenes Projekt (privat): lib/experience-regex.ts, config/experience-rules.json (TypeScript-Original)
Braucht:   nichts (geprüft mit Python 3.13).
Starten:   python3 regex-filter-satzbasiert.py
Geprüft:   ja, am 2026-11-15 mit python3 regex-filter-satzbasiert.py
"""
import json
import re
from dataclasses import dataclass


@dataclass(frozen=True)
class FilterRules:
    min_years: int
    context_words: list[str]  # die Zahl zählt nur, wenn eines davon im selben Satz steht
    hard_phrases: list[str]   # genügen sich selbst, auch ohne Zahl
    softeners: list[str]      # "optional"- und Verneinungsmarker: entschärfen den ganzen Satz


# Im Projekt eine eigene JSON-Datei. Alles klein geschrieben, weil gegen klein geschriebenen Text verglichen wird.
RULES_JSON = """{
  "min_years": 3,
  "context_words": ["erfahrung", "experience"],
  "hard_phrases": ["mehrjährige", "langjährige", "proven experience"],
  "softeners": ["von vorteil", "wünschenswert", "idealerweise", "nice to have",
                "keine", "ohne", "nicht erforderlich", "erste erfahrung"]
}"""

# Reihenfolge ist entscheidend: der Bereich "3-5 Jahre" MUSS vor der einfachen Regel stehen, die
# in "3-5 Jahre" sonst "5 Jahre" findet (obere statt untere Grenze).
# \d{1,2}: Jahreszahlen wie "ab 2020" sind keine Erfahrungsjahre.
YEAR_PATTERNS = [
    re.compile(r"(\d{1,2})\s*[-–]\s*\d{1,2}\s*\+?\s*(?:jahr\w*|years?)"),  # "3-5 jahre": Gruppe 1 = untere Zahl
    re.compile(r"(\d{1,2})\s*\+\s*(?:jahr\w*|years?)"),                     # "3+ jahre"
    re.compile(r"\b(\d{1,2})\s*(?:jahr\w*|years?)"),                        # "3 jahre"
    re.compile(r"\b(?:mind\.?|mindestens|ab)\s*(\d{1,2})\b"),               # "mindestens 3"
]
# Aufzählungszeichen (" - ", " • ") trennen wie Satzenden: aus einer <li>-Liste wird beim
# HTML-Entfernen oft EINE Zeile, und ein "idealerweise" im letzten Punkt würde sonst alles davor
# entschärfen. Bindestrich nur MIT Leerzeichen drumherum, sonst würde "3-5 Jahre" zerrissen.
SENTENCE_SPLIT = re.compile(r"[.!?;\n]+|\s[-–•·]\s")


def extract_years(sentence: str) -> tuple[int, str] | None:
    for pattern in YEAR_PATTERNS:
        if m := pattern.search(sentence):  # search, nicht match: match prüft nur den Satzanfang
            return int(m.group(1)), m.group(0)
    return None


def check_requirement(text: str, rules: FilterRules) -> str | None:
    """Gibt die Fundstelle zurück (zum Nachvollziehen) oder None, wenn nichts disqualifiziert."""
    for raw in SENTENCE_SPLIT.split(text.lower()):
        sentence = raw.strip()
        if not sentence:
            continue
        # Entschärfer gilt für den ganzen Satz und kommt zuerst: lieber einen Treffer verpassen
        # als fälschlich aussortieren.
        if any(s in sentence for s in rules.softeners):
            continue
        for phrase in rules.hard_phrases:
            if phrase in sentence:
                return phrase
        if any(w in sentence for w in rules.context_words):
            found = extract_years(sentence)
            if found and found[0] >= rules.min_years:
                return found[1]
    return None


if __name__ == "__main__":
    rules = FilterRules(**json.loads(RULES_JSON))

    def hit(text: str) -> str | None:
        return check_requirement(text, rules)

    assert hit("Du bringst mindestens 3 Jahre Berufserfahrung mit.") == "3 jahre"
    assert hit("Wir sind seit 20 Jahren am Markt. Erfahrung mit Java hilft.") is None
    assert hit("Idealerweise 5 Jahre Erfahrung.") is None
    assert hit("Keine Berufserfahrung nötig, 3 Jahre Erfahrung sind kein Muss.") is None
    assert hit("2-4 Jahre Erfahrung") is None            # die untere Zahl (2) zählt, nicht die 4
    assert hit("3-5 Jahre Erfahrung") == "3-5 jahre"
    assert hit("Erfahrung: 5+ years") == "5+ years"
    assert hit("Mehrjährige Praxis im Vertrieb") == "mehrjährige"
    assert hit("Erfahrung im Team ab 2020 aufgebaut") is None  # Jahreszahl ist keine Dauer
    assert hit("Langjährige Erfahrung in Java - idealerweise Kenntnisse in Kotlin") == "langjährige"
    print("ok")
