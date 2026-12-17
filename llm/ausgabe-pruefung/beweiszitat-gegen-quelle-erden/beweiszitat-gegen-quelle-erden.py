"""
LLM-Beweiszitat gegen die Quelle prüfen: normiert (nur a-z0-9), ganz oder als zusammenhängendes Fenster ab 16 Zeichen

Wozu:      Ein Modell soll zu jedem Fund ein wörtliches Zitat aus der Quelle liefern (Log, HTTP-Antwort,
           Dokument). Kleine Modelle erfinden solche Zitate gern oder geben sie leicht verändert wieder:
           Zeilen zusammengezogen, Markup oder Anführungszeichen dazu, ein "..." in der Mitte, das Zitat als
           Liste statt als Text. Ein strenger Teilstring-Vergleich würde dann auch echte Zitate verwerfen,
           ein lockerer Vergleich lässt Erfundenes durch. Diese Prüfung liegt dazwischen und braucht kein
           zweites Modell.
Ablauf:    1. asstr: Beweis in Text wandeln (Liste/Tupel → mit Leerzeichen verbunden, None → "", sonst str).
           2. norm: Beweis und Quelle klein schreiben und alles außer a-z0-9 entfernen. Damit verschwinden
              Zeilenumbrüche, Leerzeichen, Satz- und Markup-Zeichen und Ellipsen; zusammengezogene Zeilen
              stehen danach genauso hintereinander wie in der Quelle. Umlaute und andere Nicht-ASCII-Zeichen
              fallen mit weg (bewusst, das Original prüft englische/technische Belege).
           3. geerdet, wenn der ganze normierte Beweis in der normierten Quelle steht.
           4. sonst: Beweis kürzer als 16 normierte Zeichen → nicht geerdet (zu kurz, um zufällige Treffer
              auszuschließen).
           5. sonst: geerdet, wenn irgendein zusammenhängendes Fenster aus 16 normierten Zeichen des Beweises
              in der Quelle steht. Ein Beweis mit "..." wird dabei nicht eigens zerlegt: die Punkte fallen in
              Schritt 2 weg, und jedes Stück vor oder nach der Ellipse, das mindestens 16 normierte Zeichen
              hat, liefert ein Fenster, das in der Quelle steht (so auch im Original).
              Abweichung vom Auftrag (bewusst, dem Original gefolgt): Der Auftrag sah vor, den Beweis an
              Ellipsen in Stücke zu teilen und jedes Stück einzeln zu prüfen. ARTEXLight tut das nicht
              (bin/al-report, grounded_norm: nur ganzer Beweis oder Fenstersuche), also auch dieses Snippet
              nicht. Folge: Ein Stück unter 16 normierten Zeichen vor oder nach der Ellipse wird nicht
              einzeln geprüft; es geht in Fenstern über die Ellipse hinweg auf, die meist nicht in der Quelle
              stehen, und zählt nur, wenn ein anderes Stück ein Treffer-Fenster liefert.
           6. Ungeerdete Funde werden markiert (Feld verdacht_flag = "beweis_nicht_in_quelle") und im Bericht
              nach hinten sortiert, nicht verworfen: ein Mensch entscheidet.
           Grenze: Ein einziges echtes Fenster reicht. Ein langer, zum Großteil erfundener Beweis, der 16
           Zeichen aus der Quelle enthält, gilt als geerdet (unten als bekannte Grenze geprüft). Wer strenger
           sein will, verlangt einen Anteil getroffener Fenster; das Original tut das nicht.
Herkunft:  Saos' eigener Code, ARTEXLight (Commit 681b447): bin/al-report (asstr, norm, grounded_norm,
           verdacht_flag "beweis_nicht_in_evidence", Sortierung), bin/al-improve (grade: PASS nur mit
           geerdetem Fund, sonst HALLUC), AGENTS.md Abschnitt "LLM-Backend", Absatz zur Groundedness. Konzept
           ursprünglich aus einer Analyse von ARTEX (BaaRai, AGPL-3.0), nur Idee; kein Code und keine
           Formulierung aus ARTEX übernommen.
           Verwandt: llm/suche-rag/kontext-packen-und-zitate-pruefen (prüft nur, ob [n]-Verweise auf
           vorhandene Quellen zeigen, nicht den Wortlaut), llm/ausgabe-pruefung/llm-ausgabe-pruefen-und-
           neu-generieren (harte Regeln am Text, bei Verstoß neu erzeugen).
Braucht:   nichts (Standardbibliothek), kein Modellaufruf
Starten:   python3 -I beweiszitat-gegen-quelle-erden.py
Geprüft:   ja, am 2026-12-17 mit python3 -I beweiszitat-gegen-quelle-erden.py (Python 3.15.2): Quelle plus
           Beweise wörtlich / zusammengezogene Zeilen / mit Ellipse / als Liste / erfunden → geerdet ×4,
           nicht geerdet ×1; dazu Randfälle (leer, None, zu kurz, Markup) und die bekannte Grenze
"""
import re

FENSTER = 16                     # normierte Zeichen; Wert aus ARTEXLight
NICHT_IN_QUELLE = "beweis_nicht_in_quelle"


def asstr(x) -> str:
    """Modelle liefern den Beweis manchmal als Liste von Zeilen: in einen Text wandeln."""
    if isinstance(x, str):
        return x
    if isinstance(x, (list, tuple)):
        return " ".join(map(str, x))
    return "" if x is None else str(x)


def norm(s) -> str:
    """Klein, nur a-z0-9: Umbrüche, Leerzeichen, Markup, Anführungszeichen und Ellipsen fallen weg."""
    return re.sub(r"[^a-z0-9]", "", asstr(s).lower())


def geerdet_norm(n_beweis: str, n_quelle: str, fenster: int = FENSTER) -> bool:
    """Beide Seiten schon normiert (die Quelle nur einmal normieren, wenn viele Funde dagegen laufen)."""
    if not (n_beweis and n_quelle):
        return False
    if n_beweis in n_quelle:
        return True
    if len(n_beweis) < fenster:
        return False
    return any(n_beweis[i:i + fenster] in n_quelle for i in range(len(n_beweis) - fenster + 1))


def geerdet(beweis, quelle: str, fenster: int = FENSTER) -> bool:
    return geerdet_norm(norm(beweis), norm(quelle), fenster)


def markieren(funde: list[dict], quelle: str) -> list[dict]:
    """Jeden Fund markieren statt verwerfen; ungeerdete nach hinten (stabile Sortierung)."""
    n_quelle = norm(quelle)
    for f in funde:
        f["beweis"] = asstr(f.get("beweis"))
        f["verdacht_flag"] = "" if geerdet_norm(norm(f["beweis"]), n_quelle) else NICHT_IN_QUELLE
    return sorted(funde, key=lambda f: f["verdacht_flag"] != "")


# ---- Demo -----------------------------------------------------------------------------------

QUELLE = """\
GET /api/konto/profil?id=17 HTTP/1.1
Host: demo.example
Cookie: session=abc

HTTP/1.1 200 OK
Content-Type: application/json
X-Powered-By: Express

{"id": 17, "email": "demo@example.org", "rolle": "admin",
 "passwort_hash": "$2b$10$wegwerfwegwerfwegwerf"}
"""

if __name__ == "__main__":
    funde = [
        {"name": "wörtlich", "beweis": 'X-Powered-By: Express'},
        {"name": "zusammengezogene Zeilen",
         "beweis": 'Content-Type: application/json X-Powered-By: Express'},
        {"name": "mit Ellipse",
         "beweis": 'GET /api/konto/profil?id=17 ... "passwort_hash": "$2b$10$'},
        {"name": "als Liste", "beweis": ['HTTP/1.1 200 OK', 'Content-Type: application/json']},
        {"name": "erfunden", "beweis": "Server: nginx/1.18.0 (Ubuntu) Set-Cookie: debug=true"},
    ]
    ergebnis = {f["name"]: geerdet(f["beweis"], QUELLE) for f in funde}
    for name, ok in ergebnis.items():
        print(f"{'geerdet      ' if ok else 'nicht geerdet'}  {name}")
    assert [ergebnis[f["name"]] for f in funde] == [True, True, True, True, False]
    assert sum(ergebnis.values()) == 4 and list(ergebnis.values()).count(False) == 1

    # Ellipse: das Ganze steht nicht in der Quelle, erst das Fenster trägt
    n_ell = norm(funde[2]["beweis"])
    assert n_ell not in norm(QUELLE) and geerdet_norm(n_ell, norm(QUELLE))

    # markieren: nichts verworfen, ungeerdetes nach hinten, Liste wurde zu Text
    markiert = markieren([dict(f) for f in reversed(funde)], QUELLE)
    assert len(markiert) == 5
    assert markiert[-1]["name"] == "erfunden" and markiert[-1]["verdacht_flag"] == NICHT_IN_QUELLE
    assert all(f["verdacht_flag"] == "" for f in markiert[:-1])
    assert any(f["beweis"] == "HTTP/1.1 200 OK Content-Type: application/json" for f in markiert)

    # Randfälle
    assert not geerdet("", QUELLE) and not geerdet(None, QUELLE) and not geerdet("abc", "")
    assert not geerdet("rolle: user", QUELLE)            # kurz (< 16 normiert) und nicht enthalten
    assert geerdet("rolle", QUELLE)                      # kurz, aber ganz enthalten
    assert geerdet('**`"rolle": "admin"`**', QUELLE)     # Markup und Anführungszeichen stören nicht
    assert norm("Ä…ß x-1") == "x1"                      # Nicht-ASCII fällt weg

    # Bekannte Grenze: ein echtes 16er-Fenster reicht, auch wenn der Rest erfunden ist
    halb = "X-Powered-By: Express und zusätzlich Set-Cookie: admin=true; Secure"
    assert geerdet(halb, QUELLE)

    print("ok: geerdet x4, nicht geerdet x1, Randfälle und bekannte Grenze geprüft")
