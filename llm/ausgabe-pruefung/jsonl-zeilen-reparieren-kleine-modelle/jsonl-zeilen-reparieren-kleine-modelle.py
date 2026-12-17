r"""
JSONL-Funde aus kleinen lokalen Modellen retten: Zeile für Zeile reparieren und deduplizieren

Wozu:      Ein kleines lokales Modell soll "ein JSON-Objekt pro Zeile" liefern (z. B. Funde einer Analyse) und
           hält sich nur halb daran: Prosa davor, ```json-Fences, die letzte Zeile ist bei max_tokens
           abgeschnitten, ein Objekt endet mit ")" statt "}", und im Freitextfeld (Beweis, Zitat) stehen rohe
           Anführungszeichen aus der Evidence, die das JSON brechen. Dazu wiederholt es Funde. Statt die ganze
           Antwort zu verwerfen, wird jede Zeile einzeln gerettet; was sich nicht retten lässt, fällt weg.
           Für EIN Objekt in einer Antwort reicht llm/ausgabe-pruefung/json-aus-llm-antwort (nimmt nur das
           erste vollständige Objekt, repariert nichts).
Ablauf:    1. Fence-Zeilen (```…) und alles, was nicht mit "{" beginnt (Prosa, Aufzählungen), fallen weg.
           2. Jede Zeile wird zuerst unverändert geparst. Erst wenn das scheitert, kommen Varianten dazu:
              a. ")" am Ende wird als "}" umgedeutet.
              b. Schemaverankert: Das Freitextfeld zwischen zwei bekannten Schlüsseln ("beweis":" … ","fix":)
                 wird neu maskiert (\ → \\, " → \"). Ohne die zwei Anker wäre nicht entscheidbar, welches
                 Anführungszeichen den Wert beendet.
           3. Für jede Variante: Komma am Ende weg, fehlende "}" nach Zählung ergänzen, offenen String mit '"'
              schließen. Jeder Kandidat geht durch json.loads (strikt): nur echtes JSON kommt durch, nie ein
              halb geratenes Objekt. Nur Objekte (dict) zählen; Pflichtschlüssel sind optional prüfbar.
           4. Dedupe über die kanonische Serialisierung (sort_keys, kompakte Trenner): gleiche Funde mit
              anderer Schlüsselreihenfolge oder anderen Leerzeichen gelten als eine Zeile. Ausgegeben wird
              die erste Fassung in ihrer Schlüsselreihenfolge.
           Grenzen: Das Zählen der Klammern kennt keine Strings ("{" im Text zählt mit); das ist Absicht,
           der strikte Parser fängt falsche Kandidaten ab. Eine abgeschnittene Zeile wird als vollständiges
           Objekt gerettet, ihr fehlen aber Felder: dafür `pflicht` setzen. Kein allgemeiner JSON5-Parser
           (keine Kommentare, einfachen Quotes, Kommas vor "}").
Herkunft:  Saos' eigener Code: ARTEXLight, lib/common.sh (al_extract_json mit eingebettetem Python, Stand
           681b447). Hier als eigenständiges Modul: Fences/Pflichtschlüssel/konfigurierbare Anker neu,
           Dedupe mit sort_keys statt in Original-Reihenfolge, Escape-Variante auch kombiniert mit Abschluss.
Braucht:   nichts (Standardbibliothek), Python ≥ 3.9
Starten:   python3 -I jsonl-zeilen-reparieren-kleine-modelle.py [--frei beweis,fix] [--pflicht titel,beweis]
             < antwort.txt > funde.jsonl     (oder per jsonl-zeilen-reparieren-kleine-modelle.sh)
           Demo: python3 -I jsonl-zeilen-reparieren-kleine-modelle.demo.py
Geprüft:   ja, am 2026-12-17 mit Python 3.15.2: python3 -I jsonl-zeilen-reparieren-kleine-modelle.demo.py gegen
           eine feste Fake-Modellantwort (Prosa, Fences, abgeschnittene Zeile, ")"-Ende, rohe Quotes im beweis,
           Komma am Ende, Dublette mit anderer Schlüsselreihenfolge, unrettbarer Müll) → genau 6 saubere Zeilen
           per assert, dazu derselbe Lauf über das sh-Skript (bash 5) mit Exit-Code 0 bzw. 1 ohne Fund;
           kein echtes Sprachmodell, kein shellcheck (nicht installiert).
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from typing import Iterable, Iterator

FENCE = re.compile(r"^\s*```")


def _anker_variante(zeile: str, frei: tuple[str, str]) -> str | None:
    """Freitextfeld frei[0] bis zum Anker ","frei[1]": neu maskieren; None, wenn nichts zu tun ist."""
    feld, naechstes = (re.escape(k) for k in frei)
    m = re.search(rf'("{feld}"\s*:\s*")(.*?)("\s*,\s*"{naechstes}"\s*:)', zeile, re.S)
    if not m:
        return None
    innen = m.group(2)
    neu = innen.replace("\\", "\\\\").replace('"', '\\"')
    if neu == innen:
        return None
    return zeile[: m.start(2)] + neu + zeile[m.start(3):]


def _kandidaten(v: str) -> Iterator[str]:
    ohne_komma = v.rstrip().rstrip(",").rstrip()
    offen = ohne_komma.count("{") - ohne_komma.count("}")
    zu = "}" * max(offen, 1)
    yield from (v, ohne_komma, ohne_komma + zu, ohne_komma + '"' + zu)


def zeile_retten(zeile: str, frei: tuple[str, str] | None = ("beweis", "fix")) -> dict | None:
    """Eine Modellzeile als dict, oder None, wenn kein Kandidat striktes JSON ist."""
    s = zeile.strip()
    varianten = [s]
    if s.endswith(")"):
        varianten.append(s[:-1] + "}")
    if frei:
        for v in list(varianten):
            neu = _anker_variante(v, frei)
            if neu is not None:
                varianten.append(neu)
    for v in varianten:
        for k in _kandidaten(v):
            try:
                obj = json.loads(k)
            except ValueError:
                continue
            if isinstance(obj, dict):
                return obj
    return None


def kanonisch(obj: dict) -> str:
    return json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def jsonl_retten(
    text: str,
    frei: tuple[str, str] | None = ("beweis", "fix"),
    pflicht: Iterable[str] = (),
) -> list[dict]:
    """Alle rettbaren, eindeutigen Objekte der Antwort in Reihenfolge des ersten Auftretens."""
    pflicht = tuple(pflicht)
    gesehen: set[str] = set()
    funde: list[dict] = []
    for zeile in text.splitlines():
        if FENCE.match(zeile) or not zeile.lstrip().startswith("{"):
            continue
        obj = zeile_retten(zeile, frei)
        if obj is None or any(k not in obj for k in pflicht):
            continue
        schluessel = kanonisch(obj)
        if schluessel in gesehen:
            continue
        gesehen.add(schluessel)
        funde.append(obj)
    return funde


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="JSONL-Zeilen aus einer Modellantwort retten (stdin → stdout)")
    ap.add_argument("--frei", default="beweis,fix",
                    help="Freitextfeld und folgender Schlüssel als Anker, z. B. beweis,fix; leer = aus")
    ap.add_argument("--pflicht", default="", help="kommagetrennte Pflichtschlüssel")
    a = ap.parse_args(argv)
    frei = tuple(a.frei.split(",")) if a.frei else None
    if frei is not None and len(frei) != 2:
        ap.error("--frei braucht genau zwei Schlüssel: feld,naechster")
    pflicht = [k for k in a.pflicht.split(",") if k]
    text = sys.stdin.read()
    for obj in jsonl_retten(text, frei, pflicht):  # type: ignore[arg-type]
        sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
