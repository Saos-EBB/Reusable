"""
Wortfilter mit Leetspeak- und Sperrschrift-Normalisierung (Python-Fassung)

Wozu:      Eine Wortliste (unerwünschte Wörter in Chat, Profiltext, Nickname) lässt sich mit "m1st",
           "m!st" oder "m i s t" trivial umgehen. Vor dem Abgleich wird der Text deshalb normalisiert.
           Gedacht zum MARKIEREN für die Moderation, nicht zum harten Blockieren (Fehlalarme möglich).
Ablauf:    1. Wortliste beim Start aufbauen: feste Liste plus eigene Wörter aus der Datenbank
              (Ladefehler abfangen, der Dienst startet trotzdem).
           2. Leetspeak zurückübersetzen: 0->o, 1->i, 3->e, 4->a, 5->s, @->a, $->s ...
           3. Sperrschrift zusammenziehen: ab drei Einzelzeichen, getrennt durch Leerzeichen/Punkt/Strich.
           4. Text in Wörter zerlegen und GANZE Wörter gegen die Liste prüfen.
           5. Original UND Normalform prüfen; das erste gefundene Wort zurückgeben.
Herkunft:  XXX: src/modules/core/moderation/profanity.service.ts (TypeScript-Original, mit leo-profanity)
Braucht:   nichts (geprüft mit Python 3.13).
Starten:   python3 wortfilter-mit-leetspeak-normalisierung.py
Geprüft:   ja, am 2026-11-15 mit python3 wortfilter-mit-leetspeak-normalisierung.py
"""
import logging
import re
from collections.abc import Callable, Iterable

LEET = {"0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "6": "b", "7": "t", "8": "b", "9": "g",
        "@": "a", "$": "s", "!": "i"}
# Das "!" nur übersetzen, wenn direkt danach ein Buchstabe/eine Ziffer kommt ("m!st"). Sonst würde
# aus "m1st!" am Satzende "misti" und rutschte durch. [^\W_] = Buchstabe oder Ziffer (Unicode).
LEET_RE = re.compile(r"[013456789@$]|!(?=[^\W_])")
# Sperrschrift: ein Einzelzeichen, dann mindestens ZWEI weitere mit Trennern dazwischen.
# (?<!\S)/(?!\S): davor und danach Leerraum oder Textrand, sonst würde mitten in Wörtern angesetzt.
# {2,}: erst ab drei Zeichen, sonst verkleben zwei normale Einbuchstaben-Wörter.
SPACED_RE = re.compile(r"(?<!\S)\S(?:[.\-_* ]+\S){2,}(?!\S)")
SEPARATORS_RE = re.compile(r"[.\-_* ]+")
# Wörter: Folgen aus Buchstaben und Ziffern. \w enthält auch "_", deshalb [^\W_].
TOKEN_RE = re.compile(r"[^\W_]+")

log = logging.getLogger("wordfilter")


def normalize(text: str) -> str:
    unleeted = LEET_RE.sub(lambda m: LEET[m.group(0)], text)
    return SPACED_RE.sub(lambda m: SEPARATORS_RE.sub("", m.group(0)), unleeted)


class WordFilter:
    def __init__(self, static_words: Iterable[str]) -> None:
        self._words: set[str] = set()
        self.add(static_words)

    def add(self, words: Iterable[str]) -> None:
        self._words.update(w.casefold().strip() for w in words)

    def load_custom_words(self, load: Callable[[], Iterable[str]]) -> bool:
        """Eigene Wörter (z. B. aus der Datenbank) nachladen. Fehlt die Tabelle noch, startet der
        Dienst mit der festen Liste statt gar nicht; der Fehler wird gemeldet, nicht verschluckt."""
        try:
            self.add(load())
            return True
        except Exception as error:  # bewusst breit: jeder Ladefehler darf den Start nicht verhindern
            log.warning("Eigene Wörter nicht geladen, weiter mit fester Liste: %s", error)
            return False

    def _find_in_words(self, text: str) -> str | None:
        # Ganze Wörter vergleichen, keine Teilstrings: sonst schlägt "mist" in "Optimist" an.
        return next((t for t in TOKEN_RE.findall(text.casefold()) if t in self._words), None)

    def find(self, text: str) -> str | None:
        # BEIDE Fassungen: die Normalform fängt Verschleierung, das Original fängt Listeneinträge
        # mit Ziffern ("bl0ed") und alles, was die Normalisierung kaputt machen würde.
        return self._find_in_words(text) or self._find_in_words(normalize(text))


if __name__ == "__main__":
    logging.basicConfig(level=logging.ERROR)  # die erwartete Warnung in der Demo nicht ausgeben
    word_filter = WordFilter(["mist", "doof", "bl0ed"])  # harmlose Platzhalter

    assert normalize("ich b i n da") == "ich bin da"
    assert normalize("a b") == "a b"
    assert normalize("m.1.s-t") == "mist"

    assert word_filter.find("So ein Mist") == "mist"
    assert word_filter.find("so ein m1st") == "mist"
    assert word_filter.find("so ein m!st") == "mist"
    assert word_filter.find("M1st!") == "mist"
    assert word_filter.find("du bist d 0 0 f") == "doof"
    assert word_filter.find("total bl0ed") == "bl0ed"
    assert word_filter.find("Ich bin Optimist") is None
    assert word_filter.find("Treffen um 15 Uhr!") is None

    def broken_loader() -> list[str]:
        raise RuntimeError('relation "custom_words" does not exist')

    assert word_filter.load_custom_words(broken_loader) is False
    assert word_filter.find("mist") == "mist"  # läuft weiter
    assert word_filter.load_custom_words(lambda: ["Quatsch "]) is True
    assert word_filter.find("so ein qu4t5ch") == "quatsch"
    print("ok")
