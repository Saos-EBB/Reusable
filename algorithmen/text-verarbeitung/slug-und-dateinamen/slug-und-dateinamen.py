"""
Slugs für Dateinamen und URLs (Umlaute, Kürzung, zwei Varianten) (Python-Fassung)

Wozu:      Aus beliebigem Text einen Namen machen, der in Dateinamen und URL-Pfaden gefahrlos ist:
           nur a-z, 0-9 und Bindestrich.
Ablauf:    1. Gemeinsame Normalisierung: klein schreiben, Umlaute ausschreiben (ä -> ae), übrige
              Akzente abwerfen (é -> e), jede Folge anderer Zeichen zu EINEM "-", Ränder säubern.
           2. file_slug: zusätzlich auf 40 Zeichen kürzen und hängende "-" entfernen.
           3. search_slug: dieselbe Normalisierung OHNE Kürzung (URL-Pfade, Suchbegriffe).
Herkunft:  eigenes Projekt (privat): lib/slugify.ts (TypeScript-Original); eigenes Projekt (privat): web/api/_mail.js (ordner)
Braucht:   nichts (geprüft mit Python 3.13).
Starten:   python3 slug-und-dateinamen.py
Geprüft:   ja, am 2026-11-15 mit python3 slug-und-dateinamen.py
"""
import re
import unicodedata

MAX_FILE_SLUG = 40
# Ein Durchlauf für alle Umlaute. lower() lässt "ß" stehen, deshalb steht es in der Tabelle.
_UMLAUTS = str.maketrans({"ä": "ae", "ö": "oe", "ü": "ue", "ß": "ss"})


def _normalize(text: str) -> str:
    text = text.lower().translate(_UMLAUTS)  # Umlaute VOR der Akzent-Entfernung, sonst ä -> a
    # NFD zerlegt "é" in "e" + Akzentzeichen (combining); die Akzentzeichen fallen weg.
    text = "".join(c for c in unicodedata.normalize("NFD", text) if not unicodedata.combining(c))
    # Positivliste: alles außer a-z0-9 wird zu "-" ("/", "..", Leerzeichen, Steuerzeichen).
    # Kein \w verwenden: das trifft in Python auch Unicode-Buchstaben und den Unterstrich.
    return re.sub(r"[^a-z0-9]+", "-", text).strip("-")


def file_slug(text: str) -> str:
    """Für Dateinamen: gekürzt. Kann leer sein ("???"), der Aufrufer braucht dann einen Ersatzwert."""
    # rstrip nach dem Schnitt: sonst bleibt bei einem Schnitt an der Wortgrenze ein "-" hängen.
    return _normalize(text)[:MAX_FILE_SLUG].rstrip("-")


def search_slug(text: str) -> str:
    """Für URL-Pfade und Suchbegriffe: NICHT kürzen, sonst ändert sich still der Suchbegriff."""
    return _normalize(text)


if __name__ == "__main__":
    assert search_slug("Tante Bär") == "tante-baer"
    assert search_slug("  Größe & Maß: Übersicht!  ") == "groesse-mass-uebersicht"
    assert search_slug("Café Crème") == "cafe-creme"
    assert search_slug("../../etc/passwd") == "etc-passwd"
    assert search_slug("???") == ""

    long = "Junior Fullstack JavaScript TypeScript Entwickler"
    assert search_slug(long) == "junior-fullstack-javascript-typescript-entwickler"
    assert file_slug(long) == "junior-fullstack-javascript-typescript-e"
    assert len(file_slug(long)) == 40
    assert file_slug("a" * 39 + " bcd") == "a" * 39  # Schnitt fällt auf den Bindestrich
    print("ok")
