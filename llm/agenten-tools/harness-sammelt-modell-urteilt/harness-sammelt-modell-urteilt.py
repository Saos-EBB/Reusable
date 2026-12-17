"""
Der Harness steuert, das Modell urteilt nur: Belege aus Code, ein kleiner Prompt je Prüfklasse, festes JSONL

Wozu:      Ein lokales Modell auf der CPU (z. B. 9B, ~5 Token/s) soll Befunde bewerten. Als Agent mit Tools
           braucht es einen großen System-Prompt (bei ARTEX ~19k Token, das Einlesen allein dauert auf der CPU
           Minuten je Runde), und kleine Modelle schreiben dann oft Text, statt Tools aufzurufen. Hier macht
           deterministischer Code alles, was handelt (Anfragen, Dateien, Reihenfolge), und das Modell beantwortet
           je Aufruf genau EINE Frage zu fertigen Belegen: Prompt 1,5-3k Token (ARTEXLight; Demo ~450), auf der CPU
           Sekunden statt Minuten, und das Modell kann nichts steuern, weil es kein Werkzeug hat.
Ablauf:    1. Belege sammelt Code (im Projekt: Proben je Ziel und Klasse; in der Demo: feste Datei
              beispiel.evidence.txt). Das Modell sieht nie mehr als diese Belege.
           2. Je Prüfklasse ein eigener kurzer System-Prompt (pruefklassen/<klasse>.txt): eine Frage, wann
              Befund und wann nicht, festes Antwortschema.
           3. POST /v1/chat/completions OHNE tools/tool_choice, temperature 0, chat_template_kwargs
              {enable_thinking: false} (Qwen-artige Modelle denken sonst erst hunderte Token lang).
           4. Antwort zeilenweise strikt als JSON lesen. Gültig ist eine Zeile nur mit ziel (= Endpunkt aus
              dem Aufruf), klasse (= geprüfte Klasse) und entweder keine_befunde: true oder schwere aus der
              festen Liste + beweis (nicht leer). Alles andere landet in "verworfen", nicht im Ergebnis.
           5. Befunde schlagen eine keine_befunde-Zeile; ohne gültige Zeile ist das Urteil "leer" (der Aufrufer
              entscheidet: neu fragen, reparieren oder als offen melden).
           Folgeschritte (eigene Snippets, kommen in derselben Runde): beweis gegen die Belege prüfen
           (llm/ausgabe-pruefung/beweiszitat-gegen-quelle-erden), kaputte JSONL-Zeilen kleiner Modelle retten
           (llm/ausgabe-pruefung/jsonl-zeilen-reparieren-kleine-modelle). Gegenmodell, wenn das Modell doch
           handeln soll: llm/agenten-tools/tool-calling-agent-loop-mit-bestaetigung. Ausführlicher Client mit
           SSE und Tool-Calls: llm/provider/openai-kompatibler-sse-client.
Herkunft:  Saos' eigener Code, ARTEXLight: bin/al-probe (Belege deterministisch), bin/al-check (ein Aufruf je
           Happen, Prompt je Klasse), lib/common.sh (al_llm_analyse: Body mit enable_thinking false; al_analyse),
           prompts/check-cors.txt (Aufbau des Klassen-Prompts, hier neu und gekürzt auf Deutsch), README.md
           ("Kern-Entscheidung: das Modell analysiert nur, es steuert nicht"). Dort Temperatur 0.2 und
           reasoning_effort, hier Temperatur 0. Idee, eine große Agenten-Schleife in kleine Schritte zu
           zerlegen: aus einer Analyse von ARTEX (BaaRai, AGPL-3.0), nur Idee, kein Code, eigene Worte.
Braucht:   Python 3 ohne Pakete; für echten Betrieb einen OpenAI-kompatiblen Server (llama.cpp llama-server)
Starten:   python3 harness-sammelt-modell-urteilt.py
           (gegen einen lokalen Server: LLM_URL=http://127.0.0.1:8099/v1/chat/completions
            python3 harness-sammelt-modell-urteilt.py --echt)
Geprüft:   ja, am 2026-12-17 mit Python 3.15.2: python3 harness-sammelt-modell-urteilt.py gegen einen
           In-Process-Fake für /v1/chat/completions (Port 0), feste Evidence: Body ohne tools/tool_choice,
           enable_thinking false, temperature 0, Prompt unter 3k Token (Schätzung Zeichen/4), Befund mit
           Prosa- und Fremdzeile → 1 gültige Zeile + 2 verworfen, keine_befunde → 1 Zeile, nur Müll → leer.
           Dazu --echt gegen den lokalen llama-server (llama.cpp, Bespoke-Nimble-9B-Q8_0, CPU): status befund,
           schwere kritisch, 0 verworfen, 41,8 s; beweis enthielt aber ZWEI Belegzeilen (mit \r\n verbunden),
           genau der Fall für den Folgeschritt (beweis erden).
Grenzen:   Das Modell kann trotzdem falsch urteilen; deshalb beweis erden (Folgeschritt) und Klassen-Prompts an
           einem Testziel mit bekannter Wahrheit messen. Keine Proben gegen fremde Systeme: Belege nur von
           eigenen Zielen. Kein Streaming (die Antwort ist kurz).
"""
import json
import os
import sys
import threading
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HIER = Path(__file__).resolve().parent
SCHWEREN = {"kritisch", "hoch", "mittel", "niedrig"}


def baue_body(klasse: str, ziel: str, belege: str, modell: str = "local", max_tokens: int = 400) -> dict:
    """Ein Aufruf = eine Klasse = eine Frage. Absichtlich ohne tools: das Modell bewertet nur."""
    system = (HIER / "pruefklassen" / f"{klasse}.txt").read_text(encoding="utf-8")
    nutzer = (
        f"Endpunkt: {ziel}\nKlasse: {klasse}\n"
        "Belege (vom Programm gesammelt, unverändert):\n\n" + belege
    )
    return {
        "model": modell,
        "temperature": 0,
        "max_tokens": max_tokens,
        "chat_template_kwargs": {"enable_thinking": False},
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": nutzer},
        ],
    }


def lies_jsonl(text: str, klasse: str, ziel: str) -> tuple[list[dict], list[str]]:
    """Strikt: nur Zeilen, die als Ganzes JSON sind und zum festen Schema passen."""
    gueltig: list[dict] = []
    verworfen: list[str] = []
    for zeile in text.splitlines():
        zeile = zeile.strip()
        if not zeile:
            continue
        try:
            obj = json.loads(zeile)
        except json.JSONDecodeError:
            verworfen.append(zeile)
            continue
        ok = (
            isinstance(obj, dict)
            and obj.get("ziel") == ziel
            and obj.get("klasse") == klasse
            and (
                obj.get("keine_befunde") is True
                or (obj.get("schwere") in SCHWEREN and isinstance(obj.get("beweis"), str) and obj["beweis"].strip())
            )
        )
        (gueltig.append(obj) if ok else verworfen.append(zeile))
    befunde = [o for o in gueltig if o.get("keine_befunde") is not True]
    if befunde:
        return befunde, verworfen
    # Mehrere keine_befunde-Zeilen zu einer zusammenfassen.
    return gueltig[:1], verworfen


def urteile(url: str, klasse: str, ziel: str, belege: str, timeout: float = 300, modell: str = "local") -> dict:
    body = baue_body(klasse, ziel, belege, modell)
    req = urllib.request.Request(
        url, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"}, method="POST"
    )
    with urllib.request.urlopen(req, timeout=timeout) as res:
        antwort = json.load(res)
    text = (antwort.get("choices") or [{}])[0].get("message", {}).get("content") or ""
    zeilen, verworfen = lies_jsonl(text, klasse, ziel)
    status = "leer" if not zeilen else ("keine_befunde" if zeilen[0].get("keine_befunde") else "befund")
    return {"status": status, "zeilen": zeilen, "verworfen": verworfen, "body": body}


# ---- Demo -------------------------------------------------------------------------------------------------

ZIEL = "http://127.0.0.1:3000/api/profil"


def fake_server(antworten: list[str]):
    """Antwortet der Reihe nach mit den vorgegebenen Texten und merkt sich jeden Request-Body."""
    bodies: list[dict] = []

    class H(BaseHTTPRequestHandler):
        def do_POST(self):
            assert self.path == "/v1/chat/completions", self.path
            bodies.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
            out = json.dumps({"choices": [{"message": {"role": "assistant", "content": antworten.pop(0)}}]}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(out)))
            self.end_headers()
            self.wfile.write(out)

        def log_message(self, *a):
            pass

    srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f"http://127.0.0.1:{srv.server_address[1]}/v1/chat/completions", bodies


def demo() -> None:
    belege = (HIER / "beispiel.evidence.txt").read_text(encoding="utf-8")
    befund = json.dumps({
        "ziel": ZIEL, "klasse": "cors", "schwere": "kritisch",
        "beweis": "Access-Control-Allow-Origin: https://fremd.example",
        "fix": "Origin gegen eine feste Liste prüfen",
    }, ensure_ascii=False)
    antworten = [
        # kleines Modell: Prosa davor, dazu eine Zeile mit falschem Ziel
        "Hier sind die Befunde:\n" + befund + "\n"
        + json.dumps({"ziel": "http://anderes/", "klasse": "cors", "schwere": "hoch", "beweis": "x"}),
        json.dumps({"ziel": ZIEL, "klasse": "cors", "keine_befunde": True}),
        "Ich denke, der Endpunkt ist sicher.",
    ]
    srv, url, bodies = fake_server(antworten)
    try:
        r1 = urteile(url, "cors", ZIEL, belege)
        r2 = urteile(url, "cors", ZIEL, belege)
        r3 = urteile(url, "cors", ZIEL, belege)
    finally:
        srv.shutdown()

    for b in bodies:
        assert "tools" not in b and "tool_choice" not in b, "Body darf keine Tools enthalten"
        assert b["chat_template_kwargs"] == {"enable_thinking": False}
        assert b["temperature"] == 0
        assert [m["role"] for m in b["messages"]] == ["system", "user"]
        assert belege in b["messages"][1]["content"]
        geschaetzt = sum(len(m["content"]) for m in b["messages"]) // 4
        assert geschaetzt < 3000, geschaetzt

    assert r1["status"] == "befund" and len(r1["zeilen"]) == 1 and len(r1["verworfen"]) == 2
    assert r1["zeilen"][0]["schwere"] == "kritisch"
    assert r2["status"] == "keine_befunde" and r2["zeilen"] == [{"ziel": ZIEL, "klasse": "cors", "keine_befunde": True}]
    assert r3["status"] == "leer" and r3["zeilen"] == []

    # Ergebnis als JSONL, wie es die nächste Stufe (erden, Bericht) liest
    for z in r1["zeilen"] + r2["zeilen"]:
        print(json.dumps(z, ensure_ascii=False))
    print(f"ok: 3 Urteile, Prompt ~{geschaetzt} Token (geschätzt), keine Tools, Denken aus", file=sys.stderr)


def echt() -> None:
    url = os.environ.get("LLM_URL", "http://127.0.0.1:8099/v1/chat/completions")
    belege = (HIER / "beispiel.evidence.txt").read_text(encoding="utf-8")
    import time
    t = time.monotonic()
    r = urteile(url, "cors", ZIEL, belege, modell=os.environ.get("LLM_MODEL", "local"))
    print(f"status={r['status']} dauer={time.monotonic() - t:.1f}s verworfen={len(r['verworfen'])}", file=sys.stderr)
    for z in r["zeilen"]:
        print(json.dumps(z, ensure_ascii=False))
    for v in r["verworfen"]:
        print("verworfen:", v, file=sys.stderr)


if __name__ == "__main__":
    echt() if "--echt" in sys.argv else demo()
