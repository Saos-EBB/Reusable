"""
Gegencheck nur bei Verdacht und Report-Zusammenführung: bestätigt/widerlegt/ungeprüft, Dedupe, Widerlegtes nach hinten

Wozu:      Ein Modell meldet Funde (Sicherheitslücken, Fehler, Auffälligkeiten) als JSON-Zeilen. Ein großer
           Prompt, der zusätzlich "prüf dich selbst kritisch" verlangt, wird bei kleinen lokalen Modellen
           schlechter. Stattdessen läuft ein zweiter, kleiner Modellschritt, der den Fund widerlegen soll,
           und zwar nur für Funde, die der erste Schritt selbst als Verdacht markiert hat. Ein Schritt ohne
           Modell führt danach alles zu einem Bericht zusammen: doppelte Funde raus, Widerlegtes und
           nicht Belegtes nach hinten, nichts wird stillschweigend gelöscht.
Ablauf:    Dateien je Abschnitt <id> im Ergebnisordner: <id>.answer.jsonl (Funde des ersten Schritts),
           <id>.evidence.txt (gesammelte Belege), <id>.verified.jsonl (Urteile, schreibt Schritt 1).
           1. gegencheck: für jede answer-Datei ohne nicht-leere verified-Datei jeden Fund lesen; nur bei
              "verdacht": true (echtes JSON-true, kein String) den Verifier mit Prompt, Fund und DENSELBEN
              Belegen aufrufen. Nur "bestaetigt" oder "widerlegt" zählen; Fehler, leere oder kaputte
              Antwort → kein Urteil (später "ungeprueft"). ziel und klasse kommen aus dem Fund, nicht aus der
              Modellantwort, damit ein Modell den Schlüssel nicht verbiegen kann. Vorhandene verified-Dateien
              werden nicht neu erzeugt (Wiederaufnahme nach Abbruch ohne neue Modellaufrufe).
           2. zusammenfuehren: Urteile je (ziel, klasse) sammeln; ein "widerlegt" sticht jedes "bestaetigt",
              ohne Urteil "ungeprueft". Jeden Fund gegen die Belege seines Abschnitts erden (Zitat in
              "beweis" muss dort stehen, normiert, ganz oder als Fenster von 16 Zeichen), sonst
              verdacht_flag setzen. Zeilen mit "keine_befunde" überspringen, kaputte Zeilen zählen.
           3. Dedupe nach (ziel, klasse, kategorie): die höhere Schwere gewinnt, bei Gleichstand der erste
              (Dateien sortiert, also reproduzierbar).
           4. Sortieren nach (widerlegt, ungeerdet, Schwere, ziel): Widerlegtes ganz hinten, davor
              Ungeerdetes, vorne die belegten Funde nach Schwere.
           5. findings.json (alle Felder plus verify und verdacht_flag) und report.md (nach Schwere
              gruppiert, Markierungen als Text) schreiben.
           Verwandt: architektur/entwurfsmuster/strategie-mit-vorgelagerten-gates (billige Prüfung zuerst,
           teurer Schritt nur für den Rest; dort ebenfalls ein Dreiwert-Urteil, Fehler → "unsicher" statt
           Ablehnung). Abhängigkeit: llm/ausgabe-pruefung/beweiszitat-gegen-quelle-erden (die Erdung aus
           Schritt 2 mit allen Randfällen) liegt erst auf dem offenen Branch
           claude/beweiszitat-gegen-quelle-erden (Commit 382b117, noch nicht gemergt); bis dahin gilt die
           Kurzfassung in geerdet() hier.
Herkunft:  Saos' eigener Code, ARTEXLight (Stand 681b447, die drei Dateien zuletzt
           geändert in 6804c00): bin/al-verify (nur verdacht:true, dieselben
           Belege, je Fund ein Aufruf, verified-Datei überspringen), prompts/verify.txt (hier in eigenen
           Worten neu geschrieben), bin/al-report (Urteile je ziel+klasse, Dedupe, Sortierung, report.md und
           findings.json). Das Pipeline-Konzept von ARTEXLight geht auf eine Analyse von ARTEX (BaaRai,
           AGPL-3.0) zurück, nur Idee; kein Code und keine Formulierung aus ARTEX übernommen.
           Abweichungen vom Original: ziel/klasse des Urteils aus dem Fund statt aus der Modellantwort,
           Urteil nur bei gültigem Wert, verdacht per JSON statt per grep, Dateien sortiert gelesen,
           Markierungen im Bericht ohne Sonderzeichen.
Braucht:   nichts (Standardbibliothek). Kein echtes Modell: der Verifier ist eine eingesetzte Funktion
           (prompt, nutzertext) -> Rohantwort oder None; im Betrieb ein Aufruf an Ollama o. ä.
Starten:   python3 -I gegencheck-nur-bei-verdacht.py
Geprüft:   ja, am 2026-12-17 mit python3 -I gegencheck-nur-bei-verdacht.py (Python 3.15.2): feste
           answer.jsonl, evidence.txt und eine vorab geschriebene verified.jsonl in einem Temp-Verzeichnis;
           Verifier nur für die 4 Verdachtsfunde ohne Urteil aufgerufen (nicht für verdacht:false,
           verdacht:"true" und den Abschnitt mit fertiger verified-Datei), zweiter Lauf 0 Aufrufe;
           widerlegt sticht bestätigt, kaputte Verifier-Antwort → ungeprueft, Dedupe behält die höhere
           Schwere, Reihenfolge belegt < ungeerdet < widerlegt, Flags in findings.json, Abschnitte in report.md
"""
import json
import re
import tempfile
from pathlib import Path
from typing import Callable

SCHWERE = {"kritisch": 0, "hoch": 1, "mittel": 2, "niedrig": 3}
URTEILE = ("bestaetigt", "widerlegt")
UNGEPRUEFT = "ungeprueft"
NICHT_IN_BELEGEN = "beweis_nicht_in_belegen"
FENSTER = 16  # normierte Zeichen, Wert aus ARTEXLight
PROMPT_DATEI = Path(__file__).with_name("gegencheck.prompt.txt")

# (prompt, nutzertext) -> Rohantwort des Modells oder None
Verifier = Callable[[str, str], "str | None"]


# ---- Hilfen --------------------------------------------------------------------------------

def lies_jsonl(pfad: Path) -> tuple[list[dict], int]:
    """Objekte einer JSONL-Datei und die Zahl kaputter Zeilen (leere Zeilen zählen nicht)."""
    objekte, kaputt = [], 0
    for zeile in pfad.read_text(encoding="utf-8", errors="replace").splitlines():
        zeile = zeile.strip()
        if not zeile:
            continue
        try:
            o = json.loads(zeile)
        except json.JSONDecodeError:
            kaputt += 1
            continue
        if isinstance(o, dict):
            objekte.append(o)
        else:
            kaputt += 1
    return objekte, kaputt


def lies_belege(ordner: Path, abschnitt: str) -> str:
    pfad = ordner / f"{abschnitt}.evidence.txt"
    return pfad.read_text(encoding="utf-8", errors="replace") if pfad.exists() else ""


def ist_verdacht(fund: dict) -> bool:
    return fund.get("verdacht") is True


def als_text(x) -> str:
    if isinstance(x, str):
        return x
    if isinstance(x, (list, tuple)):
        return " ".join(map(str, x))
    return "" if x is None else str(x)


def norm(s) -> str:
    return re.sub(r"[^a-z0-9]", "", als_text(s).lower())


def geerdet(beweis, belege: str) -> bool:
    """Beweis normiert ganz oder als Fenster von 16 Zeichen in den Belegen (Kurzfassung der Erdung)."""
    b, q = norm(beweis), norm(belege)
    if not (b and q):
        return False
    if b in q:
        return True
    return len(b) >= FENSTER and any(b[i:i + FENSTER] in q for i in range(len(b) - FENSTER + 1))


def urteil_lesen(roh: "str | None") -> "dict | None":
    """Erste JSON-Zeile mit gültigem urteil; alles andere ist kein Urteil."""
    if not roh:
        return None
    for zeile in roh.splitlines():
        zeile = zeile.strip()
        if not zeile.startswith("{"):
            continue
        try:
            o = json.loads(zeile)
        except json.JSONDecodeError:
            continue
        if isinstance(o, dict) and o.get("urteil") in URTEILE:
            return o
    return None


def nutzertext(fund: dict, belege: str) -> str:
    return f"Fund (JSON):\n{json.dumps(fund, ensure_ascii=False)}\n\nBelege:\n{belege}"


# ---- Schritt 1: Gegencheck ----------------------------------------------------------------

def gegencheck(ordner: Path, verifier: Verifier, prompt: str) -> int:
    """Schreibt <id>.verified.jsonl; gibt die Zahl der Verifier-Aufrufe zurück."""
    aufrufe = 0
    for af in sorted(ordner.glob("*.answer.jsonl")):
        abschnitt = af.name[: -len(".answer.jsonl")]
        vf = ordner / f"{abschnitt}.verified.jsonl"
        if vf.exists() and vf.stat().st_size > 0:
            continue  # schon geprüft
        belege = lies_belege(ordner, abschnitt)
        funde, _ = lies_jsonl(af)
        zeilen = []
        for fund in funde:
            if not ist_verdacht(fund):
                continue
            aufrufe += 1
            try:
                roh = verifier(prompt, nutzertext(fund, belege))
            except Exception:  # Modell weg, Timeout: Fund bleibt ungeprüft, Lauf geht weiter
                roh = None
            u = urteil_lesen(roh)
            if u is None:
                continue
            zeilen.append({
                "ziel": fund.get("ziel"), "klasse": fund.get("klasse"),  # Schlüssel aus dem Fund
                "urteil": u["urteil"],
                "begruendung": als_text(u.get("begruendung")),
                "beweis": als_text(u.get("beweis")),
            })
        vf.write_text("".join(json.dumps(z, ensure_ascii=False) + "\n" for z in zeilen), encoding="utf-8")
    return aufrufe


# ---- Schritt 2 bis 4: Zusammenführen ------------------------------------------------------

def verify_wert(urteile: list[str]) -> str:
    if "widerlegt" in urteile:
        return "widerlegt"  # widerlegt sticht bestätigt
    if "bestaetigt" in urteile:
        return "bestaetigt"
    return UNGEPRUEFT


def schwere_rang(fund: dict) -> int:
    return SCHWERE.get(fund.get("schwere"), 9)


def schluessel_normieren(o: dict, felder=("ziel", "klasse", "kategorie", "schwere")) -> None:
    """Schlüsselfelder aus Modellausgabe (Liste, Zahl, null) zu Text machen, damit sie hashbar sind."""
    for f in felder:
        if f in o and not isinstance(o[f], str):
            o[f] = als_text(o[f])


def zusammenfuehren(ordner: Path) -> tuple[list[dict], int]:
    urteile: dict[tuple, list[str]] = {}
    for vf in sorted(ordner.glob("*.verified.jsonl")):
        for u in lies_jsonl(vf)[0]:
            schluessel_normieren(u, ("ziel", "klasse"))
            urteile.setdefault((u.get("ziel"), u.get("klasse")), []).append(als_text(u.get("urteil")))

    funde, unparsbar = [], 0
    for af in sorted(ordner.glob("*.answer.jsonl")):
        abschnitt = af.name[: -len(".answer.jsonl")]
        belege = lies_belege(ordner, abschnitt)
        objekte, kaputt = lies_jsonl(af)
        unparsbar += kaputt
        for o in objekte:
            if o.get("keine_befunde"):
                continue
            schluessel_normieren(o)
            o["beweis"] = als_text(o.get("beweis"))
            o["verdacht_flag"] = "" if geerdet(o["beweis"], belege) else NICHT_IN_BELEGEN
            o["verify"] = verify_wert(urteile.get((o.get("ziel"), o.get("klasse")), []))
            o["_abschnitt"] = abschnitt
            funde.append(o)

    beste: dict[tuple, dict] = {}
    for o in funde:
        k = (o.get("ziel"), o.get("klasse"), o.get("kategorie"))
        if k not in beste or schwere_rang(o) < schwere_rang(beste[k]):
            beste[k] = o
    ergebnis = list(beste.values())
    ergebnis.sort(key=lambda o: (o["verify"] == "widerlegt", o["verdacht_flag"] != "",
                                 schwere_rang(o), als_text(o.get("ziel"))))
    return ergebnis, unparsbar


# ---- Schritt 5: Bericht --------------------------------------------------------------------

def schreibe_bericht(aus: Path, ziel: str, funde: list[dict], unparsbar: int) -> None:
    (aus / "findings.json").write_text(json.dumps(
        {"ziel": ziel, "funde": funde, "unparsbar": unparsbar, "anzahl": len(funde)},
        ensure_ascii=False, indent=2), encoding="utf-8")
    zeilen = [f"# Bericht: {ziel}", "",
              f"{len(funde)} Funde, {unparsbar} nicht lesbare Modellzeilen.", "",
              "> Funde, deren Zitat nicht in den Belegen steht, tragen `" + NICHT_IN_BELEGEN + "`; "
              "im Gegencheck widerlegte tragen `widerlegt` und stehen am Ende ihrer Gruppe.", ""]
    # Funde mit fehlender oder unbekannter Schwere bekommen eine eigene Gruppe am Ende
    gruppen = [(s, [o for o in funde if o.get("schwere") == s]) for s in SCHWERE]
    gruppen.append(("ohne Schwere", [o for o in funde if o.get("schwere") not in SCHWERE]))
    for stufe, gruppe in gruppen:
        if not gruppe:
            continue
        zeilen += [f"## {stufe} ({len(gruppe)})", ""]
        for o in gruppe:
            marken = []
            if o["verify"] != UNGEPRUEFT:
                marken.append(o["verify"])
            if o["verdacht_flag"]:
                marken.append(o["verdacht_flag"])
            m = f" [{', '.join(marken)}]" if marken else ""
            zeilen += [f"- **{o.get('ziel')}** ({o.get('klasse')}/{o.get('kategorie')}){m}",
                       f"  - {o.get('beschreibung', '')}",
                       f"  - Beweis: `{o['beweis'][:300]}`"]
        zeilen.append("")
    (aus / "report.md").write_text("\n".join(zeilen), encoding="utf-8")


# ---- Demo mit festen Dateien ---------------------------------------------------------------

def _fund(ziel, klasse, kategorie, schwere, beweis, verdacht=True, **rest) -> str:
    return json.dumps({"ziel": ziel, "klasse": klasse, "kategorie": kategorie, "schwere": schwere,
                       "verdacht": verdacht, "beweis": beweis, "beschreibung": f"{klasse} an {ziel}",
                       **rest}, ensure_ascii=False)


def _demo() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        d = Path(tmp)
        # Abschnitt a: zwei Verdachtsfunde, ein Fund ohne Verdacht und mit erfundenem Zitat,
        # eine keine_befunde-Zeile, eine kaputte Zeile
        (d / "a.evidence.txt").write_text(
            "POST /login -> 500\nYou have an error in your SQL syntax near ''' at line 1\n"
            "GET /admin -> 200\n<title>Admin Bereich</title> Bitte anmelden\n", encoding="utf-8")
        (d / "a.answer.jsonl").write_text("\n".join([
            _fund("/login", "sqli", "injektion", "hoch", "error in your SQL syntax near"),
            _fund("/admin", "zugriff", "auth", "kritisch", "<title>Admin Bereich</title>"),
            _fund("/profil", "xss", "injektion", "mittel", "<script>alert(1)</script> reflektiert",
                  verdacht=False),
            '{"ziel":"/leer","klasse":"csrf","keine_befunde":true}',
            '{"ziel":"/kaputt", "klasse":',
        ]) + "\n", encoding="utf-8")
        # Abschnitt b: Dublette zu /login (niedriger), zweites Urteil zu /admin, kaputte
        # Verifier-Antwort, verdacht als String (zählt nicht), Fund ohne Verdacht
        (d / "b.evidence.txt").write_text(
            "GET /admin -> 200 Admin Bereich\nGET /suche?q=' -> 500 unterminated quoted string at or near\n"
            "GET /status -> 200 Server: nginx/1.18.0\nPOST /login -> 500 error in your SQL syntax near\n",
            encoding="utf-8")
        (d / "b.answer.jsonl").write_text("\n".join([
            _fund("/login", "sqli", "injektion", "niedrig", "error in your SQL syntax near", verdacht=False),
            _fund("/admin", "zugriff", "auth", "hoch", "GET /admin -> 200 Admin Bereich"),
            _fund("/suche", "sqli", "injektion", "mittel", "unterminated quoted string at or near"),
            _fund("/status", "info", "header", "niedrig", "Server: nginx/1.18.0", verdacht="true"),
        ]) + "\n", encoding="utf-8")
        # Abschnitt c: schon geprüft (feste verified.jsonl), darf keinen Aufruf auslösen
        (d / "c.evidence.txt").write_text("PUT /upload -> 201 stored as /files/shell.php\n", encoding="utf-8")
        (d / "c.answer.jsonl").write_text(
            _fund("/upload", "upload", "datei", "hoch", "stored as /files/shell.php") + "\n"
            + json.dumps({"ziel": "/ohne", "klasse": "info", "kategorie": "header", "verdacht": False,
                          "beweis": "PUT /upload -> 201", "beschreibung": "Schwere fehlt"}) + "\n",
            encoding="utf-8")
        (d / "c.verified.jsonl").write_text(
            '{"ziel":"/upload","klasse":"upload","urteil":"bestaetigt","begruendung":"fest","beweis":"x"}\n',
            encoding="utf-8")

        aufgerufen: list[tuple[str, str]] = []
        antworten = {  # (ziel, schwere) -> Rohantwort des Schein-Modells
            ("/login", "hoch"): 'Hier mein Urteil:\n{"urteil":"bestaetigt","begruendung":"SQL-Fehler steht drin","beweis":"error in your SQL syntax"}',
            ("/admin", "kritisch"): '{"urteil":"widerlegt","begruendung":"nur Anmeldeseite","beweis":"Bitte anmelden"}',
            ("/admin", "hoch"): '{"urteil":"bestaetigt","begruendung":"200","beweis":"200"}',
            ("/suche", "mittel"): '{"urteil":"vielleicht"}',  # ungültig -> kein Urteil
        }

        def verifier(prompt: str, text: str) -> str:
            assert "widerlegen" in prompt
            fund = json.loads(text.splitlines()[1])
            assert "Belege:" in text
            aufgerufen.append((fund["ziel"], fund["schwere"]))
            if fund["ziel"] == "/admin" and fund["schwere"] == "hoch":
                assert "Admin Bereich" in text  # dieselben Belege wie der erste Schritt (Abschnitt b)
            return antworten[(fund["ziel"], fund["schwere"])]

        prompt = PROMPT_DATEI.read_text(encoding="utf-8")
        n = gegencheck(d, verifier, prompt)
        assert n == 4, n
        assert aufgerufen == [("/login", "hoch"), ("/admin", "kritisch"), ("/admin", "hoch"),
                              ("/suche", "mittel")], aufgerufen
        # ohne verdacht:true (False, "true") und für Abschnitt c kein Aufruf
        assert not {z for z, _ in aufgerufen} & {"/profil", "/status", "/upload"}
        b_urteile = lies_jsonl(d / "b.verified.jsonl")[0]
        assert [(u["ziel"], u["urteil"]) for u in b_urteile] == [("/admin", "bestaetigt")], b_urteile

        # zweiter Lauf: alles schon geprüft
        def verboten(prompt: str, text: str) -> str:
            raise AssertionError("Verifier im zweiten Lauf aufgerufen")
        # b und a haben nicht-leere verified-Dateien; ein Abschnitt mit leerer Datei liefe erneut
        assert gegencheck(d, verboten, prompt) == 0

        funde, unparsbar = zusammenfuehren(d)
        schreibe_bericht(d, "http://127.0.0.1:8080", funde, unparsbar)

        reihenfolge = [(o["ziel"], o.get("schwere"), o["verify"], o["verdacht_flag"]) for o in funde]
        assert reihenfolge == [
            ("/login", "hoch", "bestaetigt", ""),             # belegt, hoch, Dublette (niedrig) entfernt
            ("/upload", "hoch", "bestaetigt", ""),            # belegt, hoch, Urteil aus fester Datei
            ("/suche", "mittel", UNGEPRUEFT, ""),             # kaputte Verifier-Antwort
            ("/status", "niedrig", UNGEPRUEFT, ""),           # verdacht "true" als String
            ("/ohne", None, UNGEPRUEFT, ""),                  # Schwere fehlt, landet ganz am Ende der Geerdeten
            ("/profil", "mittel", UNGEPRUEFT, NICHT_IN_BELEGEN),  # ungeerdet nach hinten
            ("/admin", "kritisch", "widerlegt", ""),          # widerlegt sticht bestätigt, ganz hinten
        ], reihenfolge
        assert unparsbar == 1

        daten = json.loads((d / "findings.json").read_text(encoding="utf-8"))
        assert daten["anzahl"] == 7 and daten["unparsbar"] == 1
        nach_ziel = {o["ziel"]: o for o in daten["funde"]}
        assert nach_ziel["/admin"]["verify"] == "widerlegt" and nach_ziel["/admin"]["_abschnitt"] == "a"
        assert nach_ziel["/profil"]["verdacht_flag"] == NICHT_IN_BELEGEN
        # nicht hashbare Schlüsselfelder aus der Modellausgabe brechen den Bericht nicht ab
        (d / "z.answer.jsonl").write_text(
            '{"ziel":["a"],"klasse":{"x":1},"kategorie":["k"],"schwere":["hoch"],"beweis":"x"}\n',
            encoding="utf-8")
        funde_z, _ = zusammenfuehren(d)
        assert any(o["ziel"] == "a" and o["schwere"] == "hoch" for o in funde_z), funde_z
        (d / "z").mkdir()
        schreibe_bericht(d / "z", "demo", funde_z, 0)
        (d / "z.answer.jsonl").unlink()
        assert nach_ziel["/login"]["_abschnitt"] == "a"  # Dedupe: höhere Schwere aus a gewinnt
        assert "/leer" not in nach_ziel and "/kaputt" not in nach_ziel

        bericht = (d / "report.md").read_text(encoding="utf-8")
        assert "## kritisch (1)" in bericht and "## hoch (2)" in bericht
        assert "## mittel (2)" in bericht and "## niedrig (1)" in bericht
        assert "## ohne Schwere (1)" in bericht and "**/ohne** (info/header)" in bericht
        assert "**/admin** (zugriff/auth) [widerlegt]" in bericht
        assert f"**/profil** (xss/injektion) [{NICHT_IN_BELEGEN}]" in bericht
        assert bericht.index("**/suche**") < bericht.index("**/profil**")  # in "mittel": ungeerdet hinten

        print("Reihenfolge:")
        for z in reihenfolge:
            print("  ", z)
        print(f"Verifier-Aufrufe: {n} (zweiter Lauf 0), unparsbar: {unparsbar}")
        print("ok")


if __name__ == "__main__":
    _demo()
