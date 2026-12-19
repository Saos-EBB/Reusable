"""
Lokale Web-UI absichern: nur 127.0.0.1, Host-Header prüfen, eigener Header + JSON für Änderungen, Body vor dem Ablehnen lesen

Wozu:      Ein Tool startet "mal eben" einen Webserver auf localhost (RAG-Notebook, Dashboard, Modell-Steuerung).
           Jede fremde Webseite im selben Browser kann Anfragen an http://127.0.0.1:PORT schicken, und per
           DNS-Rebinding sogar Antworten lesen. Ohne Framework, nur Standardbibliothek, abwehren.
Ablauf:    1. Nur an 127.0.0.1 binden (nie 0.0.0.0).
           2. Host-Header muss 127.0.0.1:PORT oder localhost:PORT sein - sonst 403 (gegen DNS-Rebinding: der
              Browser schickt dann den Namen der fremden Domain als Host).
           3. Ändernde Anfragen (POST) brauchen den eigenen Header X-LocalAI: 1 und Content-Type application/json.
              Beides kann eine fremde Seite nur mit CORS-Preflight senden - und der wird nie erlaubt (keine
              CORS-Header). Ein mitgeschicktes Origin muss das eigene sein.
           4. Body immer ganz lesen, BEVOR man ablehnt: antwortet der Server, während der Client noch sendet,
              setzt Windows die Verbindung zurück, und der Client sieht "connection reset" statt 403/415.
           5. Größenlimit für den Body (darüber: 413 ohne Lesen; unter Windows kommt dann oft nur der Abbruch
              an). Antworten mit nosniff, no-store und einer strengen CSP.
Herkunft:  eigenes Projekt (privat): system/notebook_server.py (Handler._host_ok, _json_body, _drain, _send)
Braucht:   nichts (Standardbibliothek), geprüft mit Python 3.12 unter Windows 11
Starten:   python lokale-web-ui-loopback-absichern.py
Geprüft:   ja, am 2026-11-27 mit python lokale-web-ui-loopback-absichern.py
"""
import json
import threading
import urllib.request
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MAX_BODY = 256 * 1024


def make_server(port: int = 0) -> ThreadingHTTPServer:
    state = {"notes": []}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):          # nichts ins Terminal, nichts nach draußen
            pass

        def _allowed(self):
            port = self.server.server_address[1]
            return {f"127.0.0.1:{port}", f"localhost:{port}"}, {f"http://127.0.0.1:{port}", f"http://localhost:{port}"}

        def _send(self, code: int, body: dict):
            data = json.dumps(body).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'")
            self.end_headers()
            self.wfile.write(data)

        def _json_body(self) -> dict | None:
            hosts, origins = self._allowed()
            try:
                length = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                self._send(400, {"error": "bad Content-Length"})
                return None
            if length > MAX_BODY:
                self.close_connection = True       # Rest nicht lesen, Verbindung danach schließen
                self._send(413, {"error": "body too large"})
                return None
            raw = self.rfile.read(length) if length else b""     # (4) erst lesen, dann urteilen
            if self.headers.get("Host", "") not in hosts:
                self._send(403, {"error": "foreign host"})
            elif self.headers.get("X-LocalAI") != "1":
                self._send(403, {"error": "missing X-LocalAI header"})
            elif self.headers.get("Origin") and self.headers["Origin"] not in origins:
                self._send(403, {"error": "foreign origin"})
            elif not self.headers.get("Content-Type", "").startswith("application/json"):
                self._send(415, {"error": "JSON body required"})
            else:
                try:
                    data = json.loads(raw or b"{}")
                    return data if isinstance(data, dict) else {}
                except json.JSONDecodeError:
                    self._send(400, {"error": "invalid JSON"})
            return None

        def do_GET(self):
            if self.headers.get("Host", "") not in self._allowed()[0]:
                return self._send(403, {"error": "foreign host"})
            self._send(200, {"notes": state["notes"]})

        def do_POST(self):
            data = self._json_body()
            if data is not None:
                state["notes"].append(str(data.get("text", ""))[:200])
                self._send(200, {"ok": True})

    return ThreadingHTTPServer(("127.0.0.1", port), Handler)   # (1) nur Loopback


def _post(port, body: bytes, headers: dict) -> int:
    c = HTTPConnection("127.0.0.1", port, timeout=5)
    c.request("POST", "/api/notes", body=body, headers=headers)
    code = c.getresponse().status
    c.close()
    return code


if __name__ == "__main__":
    srv = make_server()
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    ok = {"X-LocalAI": "1", "Content-Type": "application/json"}
    body = json.dumps({"text": "hallo"}).encode()

    assert _post(port, body, ok) == 200
    assert _post(port, body, {"Content-Type": "application/json"}) == 403              # fremde Seite: kein Header
    assert _post(port, b"text=x", {"X-LocalAI": "1", "Content-Type": "text/plain"}) == 415   # simple request
    assert _post(port, body, {**ok, "Origin": "https://evil.example"}) == 403
    assert _post(port, body, {**ok, "Host": "evil.example:80"}) == 403                 # DNS-Rebinding
    big = b"x" * (200 * 1024)                                                          # großer Body, abgelehnt:
    assert _post(port, big, {"Content-Type": "application/json"}) == 403               # 403 kommt an, kein Reset
    # Über dem Limit liest der Server absichtlich NICHT mit (sonst kann man ihn mit 1 GB beschäftigen). Unter
    # Windows sieht der Client dann oft den Abbruch statt der 413 - genau der Effekt aus Punkt 4. Akzeptiert.
    try:
        assert _post(port, b"x" * (MAX_BODY + 1), ok) == 413
    except ConnectionError:
        pass

    with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/notes") as r:
        assert json.load(r) == {"notes": ["hallo"]} and r.headers["X-Content-Type-Options"] == "nosniff"
    srv.shutdown()
    print("ok")
