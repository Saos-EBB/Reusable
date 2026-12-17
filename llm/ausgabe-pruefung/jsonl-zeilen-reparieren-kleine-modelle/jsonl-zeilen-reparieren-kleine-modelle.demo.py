"""
Demo zu jsonl-zeilen-reparieren-kleine-modelle.py: feste Fake-Modellantwort, kein Modellaufruf.

Starten:   python3 -I jsonl-zeilen-reparieren-kleine-modelle.demo.py
           (-I nimmt den Skriptordner nicht in sys.path auf, darum wird das Modul per Pfad geladen.)
"""
import importlib.util
import json
import pathlib
import subprocess
import tempfile

HIER = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("jsonl_retten", HIER / "jsonl-zeilen-reparieren-kleine-modelle.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

ANTWORT = "\n".join([
    "Klar! Hier sind die Funde, je eine Zeile:",                                      # Prosa
    "```json",                                                                         # Fence
    '{"titel":"SQL-Injection","beweis":"id=1\' OR 1=1","fix":"Parameter binden","schwere":"hoch"}',
    '{"titel":"CSP fehlt","beweis":"Antwort {"ok":true} ohne Header","fix":"CSP setzen","schwere":"mittel"}',
    '{"titel":"Cookie ohne Secure","beweis":"Set-Cookie: sid=1","fix":"Secure setzen","schwere":"niedrig")',
    '{"titel":"Verzeichnisliste","beweis":"Index of /","fix":"autoindex aus","schwere":"mittel"},',
    '{"schwere": "hoch", "titel": "SQL-Injection", "fix": "Parameter binden", "beweis": "id=1\' OR 1=1"}',
    "```",
    "Außerdem noch:",                                                                  # Prosa
    '- {"titel":"in einer Aufzählung"}',                                               # beginnt nicht mit {
    '{"titel":"Offener Redirect","beweis":"Location: https://ziel.example","fix":"Ziel prüfen","schwere":"hoch',
    '{"titel":"Server-Banner","beweis":"Server: nginx/1.',                             # abgeschnitten, ohne fix
    '{"titel": kaputt ]]] nix',                                                        # Müll
    "{ das ist kein JSON }",                                                           # Müll
    "[1, 2, 3]",                                                                       # kein Objekt
])

# 1. Ohne Pflichtschlüssel: 6 Zeilen (Dublette und Müll fallen weg, abgeschnittene Zeilen werden gerettet).
funde = mod.jsonl_retten(ANTWORT)
for f in funde:
    print(json.dumps(f, ensure_ascii=False))
assert len(funde) == 6, len(funde)
titel = [f["titel"] for f in funde]
assert titel == ["SQL-Injection", "CSP fehlt", "Cookie ohne Secure", "Verzeichnisliste",
                 "Offener Redirect", "Server-Banner"], titel
assert funde[1]["beweis"] == 'Antwort {"ok":true} ohne Header'   # rohe Quotes neu maskiert, Inhalt gleich
assert funde[1]["fix"] == "CSP setzen"
assert funde[2]["schwere"] == "niedrig"                           # ")" als "}" gedeutet
assert funde[4]["schwere"] == "hoch"                              # String und Objekt geschlossen
assert titel.count("SQL-Injection") == 1                          # Dublette trotz anderer Reihenfolge

# 2. Mit Pflichtschlüsseln: das abgeschnittene Server-Banner (ohne fix/schwere) fällt weg.
streng = mod.jsonl_retten(ANTWORT, pflicht=("titel", "beweis", "fix", "schwere"))
assert len(streng) == 5, len(streng)
assert "Server-Banner" not in [f["titel"] for f in streng]

# 3. Ohne Anker bleibt die Zeile mit rohen Quotes unrettbar: die Reparatur rät nicht.
ohne_anker = mod.jsonl_retten(ANTWORT, frei=None)
assert "CSP fehlt" not in [f["titel"] for f in ohne_anker] and len(ohne_anker) == 5

# 4. Jede Ausgabezeile ist striktes JSON und kanonisch eindeutig.
assert len({mod.kanonisch(f) for f in funde}) == len(funde)

# 5. Derselbe Lauf über das sh-Skript (Antwortdatei rein, JSONL-Datei raus, Exit-Code).
sh = HIER / "jsonl-zeilen-reparieren-kleine-modelle.sh"
with tempfile.TemporaryDirectory() as tmp:
    ein, aus = pathlib.Path(tmp, "antwort.txt"), pathlib.Path(tmp, "funde.jsonl")
    ein.write_text(ANTWORT, encoding="utf-8")
    r = subprocess.run(["bash", str(sh), str(ein), str(aus), "--pflicht", "titel,beweis,fix,schwere"])
    assert r.returncode == 0
    zeilen = aus.read_text(encoding="utf-8").splitlines()
    assert [json.loads(z) for z in zeilen] == streng
    ein.write_text("Leider keine Funde.\n```json\n```\n", encoding="utf-8")
    assert subprocess.run(["bash", str(sh), str(ein), str(aus)]).returncode == 1

print("ok: 6 Zeilen gerettet (5 mit Pflichtschlüsseln), Dublette und Müll verworfen, sh-Aufruf gleich")
