"""
Stabile ID aus normalisierten Feldern per SHA-256
Wozu:      Derselbe Datensatz kommt aus mehreren Quellen in leicht anderer Schreibweise (hier: dieselbe Stelle
           auf zwei Jobportalen). Die ID wird nicht vergeben, sondern aus dem Inhalt berechnet: gleiche Stelle
           = gleiche ID, egal woher. Speichern unter dieser ID entfernt Dubletten von selbst.
Ablauf:    1. Die Felder wählen, die den Datensatz fachlich ausmachen (hier Titel + Firma, NICHT die URL).
           2. Jedes Feld normalisieren: Unwichtiges entfernen (Gender-Marker, Rechtsform, Diakritika),
              Kleinschreibung, Interpunktion und Leerraum zu EINEM Leerzeichen.
           3. Die Felder als JSON-Array serialisieren (eindeutige Feldgrenzen) und mit SHA-256 hashen.
           4. Den Hex-Wert auf 16 Zeichen (64 Bit) kürzen.
Herkunft:  eigenes Projekt (privat): lib/hash.ts, test/hash.test.ts (TypeScript, hier nach Python übertragen)
Braucht:   nichts (geprüft mit Python 3.13)
Starten:   python3 stabile-id-per-hash.py
Geprüft:   ja, am 2026-11-15 mit python3 stabile-id-per-hash.py; die IDs der Demo stimmen mit der TypeScript-
           und der Java-Fassung überein

Fallstrick: Wer die Normalisierung später ändert, ändert die IDs. Schon gespeicherte Datensätze tragen dann
die alte ID. Dagegen hilft ein Test mit fest eingetragenen IDs (siehe Demo).
Nicht hash() nehmen: der eingebaute Hash für Strings ist pro Prozess zufällig gesalzen (PYTHONHASHSEED) und
liefert bei jedem Programmstart andere Werte.
"""
import hashlib
import json
import re
import unicodedata

# Rechtsformen am Ende des Firmennamens. Die LÄNGSTE zuerst: sonst passt "kg" auf "GmbH & Co KG" und
# "GmbH & Co" bleibt stehen.
LEGAL_FORM_RE = re.compile(
    r"\s*[,.]?\s*\b(gmbh\s*(?:&|und)\s*co\s*kg|gesmbh|gmbh|mbh|co\s*kg|ohg|ag|kg|og|e\.?u\.?)\b\.?\s*$", re.IGNORECASE)

# Gender-Marker im Stellentitel: "(m/w/d)", "w-m-d", "m/f/x" in jeder Reihenfolge.
GENDER_MARKER_RE = re.compile(r"\(?\b[mwfdx](?:[/-][mwfdx]){1,3}\b\)?", re.IGNORECASE)

# Angehängte Gender-Endungen: "Entwickler:in", "Expert*in", "Kolleg_innen". Der Anker ist das Satzzeichen;
# ein Wort, das nur auf "in" endet (Berlin, Marketing), bleibt unberührt.
# [^\W\d_] ist in Pythons re die Schreibweise für "ein Buchstabe" (\p{L} gibt es dort nicht).
GENDER_SUFFIX_RE = re.compile(r"([^\W\d_])[:*_/]in(?:nen)?\b", re.IGNORECASE)

# Alles außer Buchstaben und Ziffern. \W lässt den Unterstrich durch, darum steht er extra.
NOT_LETTER_OR_DIGIT_RE = re.compile(r"[\W_]+")


def strip_diacritics(s: str) -> str:
    """'RÜBIG' -> 'RUBIG': NFD zerlegt Ü in U + Trema-Zeichen, die fliegen dann raus. ß hat keine Zerlegung."""
    decomposed = unicodedata.normalize("NFD", s.replace("ß", "ss"))
    return "".join(ch for ch in decomposed if not "̀" <= ch <= "ͯ")


def collapse(s: str) -> str:
    """Alles, was kein Buchstabe und keine Ziffer ist, wird zu EINEM Leerzeichen."""
    return NOT_LETTER_OR_DIGIT_RE.sub(" ", s.lower()).strip()


def normalize_title(s: str) -> str:
    # Reihenfolge zählt: die Gender-Regeln hängen an Satzzeichen und müssen VOR collapse() laufen.
    return collapse(GENDER_SUFFIX_RE.sub(r"\1", GENDER_MARKER_RE.sub(" ", s)))


def normalize_company(s: str) -> str:
    return collapse(LEGAL_FORM_RE.sub("", strip_diacritics(s)))


def stable_id(title: str, company: str) -> str:
    # JSON statt "titel|firma": mit einem Trennzeichen ergäben ("a|b", "c") und ("a", "b|c") denselben Text.
    # separators und ensure_ascii so setzen, dass dieselben Bytes entstehen wie bei JSON.stringify in JavaScript
    # (kein Leerzeichen nach dem Komma, Umlaute nicht als \uXXXX). Nur nötig, wenn beide Sprachen dieselben
    # IDs erzeugen sollen; innerhalb eines Programms genügt, dass es immer gleich ist.
    canonical = json.dumps([normalize_title(title), normalize_company(company)], separators=(",", ":"), ensure_ascii=False)
    # 16 Hex-Zeichen = 64 Bit: für Millionen Datensätze kollisionsfrei genug, aber kein Sicherheitsmerkmal.
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]


if __name__ == "__main__":
    base = stable_id("Junior Dev", "ACME")
    assert re.fullmatch(r"[0-9a-f]{16}", base)
    assert stable_id(" junior   dev ", "acme") == base  # Leerraum, Groß/Klein
    assert stable_id("a|b", "c") != stable_id("a", "b|c")  # Trennzeichen im Inhalt kollidiert nicht

    assert stable_id("Dev", "RÜBIG GmbH & Co KG") == stable_id("Dev", "Rubig")  # Rechtsform + Diakritika
    assert stable_id("Dev", "Straßenbau Huber AG") == stable_id("Dev", "Strassenbau Huber")

    plain = stable_id("Junior-Projektleiter Elektrotechnik", "ACME")
    assert stable_id("Junior-Projektleiter Elektrotechnik (m/w/d)", "ACME") == plain
    assert stable_id("Junior-Projektleiter Elektrotechnik w-m-d", "ACME") == plain
    assert stable_id("Technical Support Engineer (m/w/d) – 1st Level", "ACME") == stable_id(
        "Technical Support Engineer 1st Level", "ACME")
    assert stable_id("Entwickler:in Backend", "ACME") == stable_id("Entwickler Backend", "ACME")
    assert stable_id("Marketing in Berlin", "ACME") != stable_id("Marketg Berl", "ACME")  # "in" bleibt
    assert stable_id("Dev", "") != stable_id("Dev", "ACME")  # leere Firma ist ein eigener Schlüssel

    # Festgeschriebene IDs: schlägt das fehl, wurde die Normalisierung geändert.
    second = stable_id("Softwareentwickler:in (m/w/d) – Köln", "Müller & Söhne GmbH")
    assert base == "dc6e706d7b4355ff", base
    assert second == "9e935a4f38dcafcb", second
    print("ok", base, second)
