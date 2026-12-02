/*
 * fetch-Wrapper mit Bearer-Token, einmaligem Refresh bei 401 und geteiltem Refresh-Promise
 *
 * Wozu:      Das kurzlebige Access-Token läuft irgendwann ab. Statt den Nutzer auszuloggen,
 *            holt der Wrapper über das Refresh-Cookie still ein neues und wiederholt die
 *            Anfrage. Alle Aufrufe im Frontend gehen durch diese eine Funktion.
 * Ablauf:    1. request() hängt `Authorization: Bearer <token>` aus dem Store an.
 *            2. Antwort 401: tryRefresh() ruft POST /auth/refresh (Cookie) und speichert das neue Token.
 *            3. Die Anfrage wird GENAU EINMAL wiederholt, mit neu gebauten Headern.
 *            4. Scheitert der Refresh: ausloggen und Fehler werfen.
 *            5. Laufen mehrere Anfragen gleichzeitig in 401, teilen sie sich EIN Refresh-Promise.
 *            6. fetchApi<T>() setzt darauf das JSON-Parsing (204 und leerer Body → undefined).
 *            7. Das Access-Token liegt nur im Speicher. Nach F5 ist es weg: ensureSession() holt
 *               über dasselbe geteilte Refresh ein neues, Seiten mit Rollenprüfung warten darauf.
 * Herkunft:  YourBrand: frontend/lib/api.ts; myWebLib: skeletons/s4-community/frontend/lib/api.ts
 *            und lib/store/authStore.ts (ensureSession, persist nur mit user)
 * Braucht:   nichts (Node >= 22 mit eingebautem fetch; im Browser identisch). Im Original
 *            liegt das Token in einem zustand-Store; hier ein schlichtes Objekt.
 * Starten:   node fetch-wrapper-401-refresh.ts
 *            (startet für die Demo einen kleinen Testserver auf localhost, zufälliger Port)
 * Geprüft:   ja, am 2026-12-02 mit node fetch-wrapper-401-refresh.ts (Node 22, inkl. ensureSession)
 *            und tsc --strict
 *
 * Warum das geteilte Promise: Refresh-Tokens sind meist Einmal-Tokens (jede Benutzung gibt
 * ein neues aus und entwertet das alte). Lädt eine Seite fünf Dinge parallel und alle bekommen
 * 401, würden ohne Sperre fünf Refreshs starten. Der erste gewinnt, die anderen vier schicken
 * ein schon verbrauchtes Token, scheitern und loggen den Nutzer aus.
 *
 * Warum das Token nur im Speicher: Was in localStorage steht, kann jedes eingeschleuste Script
 * lesen. Gespeichert wird höchstens, WER angemeldet ist (für die Anzeige direkt nach dem Laden).
 * Mit zustand sieht das so aus:
 *
 *   persist(storeFn, {
 *     name: "auth",
 *     partialize: (s) => ({ user: s.user }),             // Token wird nie geschrieben
 *     // Alte Einträge, die noch ein Token enthalten, nicht wieder einlesen:
 *     merge: (saved, current) => ({ ...current, user: (saved as { user?: User })?.user ?? null }),
 *   })
 *
 * `merge` statt `migrate`: migrate läuft nur bei Versionswechsel, merge bei jedem Laden.
 */

// ── Token-Store (im echten Projekt: zustand, Signal o. Ä.) ───────────────────
const auth = {
  accessToken: null as string | null,
  setAccessToken(token: string) { this.accessToken = token; },
  logout() { this.accessToken = null; /* im Browser zusätzlich: zur Login-Seite */ },
};

let BASE_URL = "http://localhost:3000/api/v1";

// ── Refresh: höchstens einer gleichzeitig ────────────────────────────────────
let refreshPromise: Promise<boolean> | null = null;

function tryRefresh(): Promise<boolean> {
  // Läuft schon einer, bekommen alle weiteren Aufrufer dasselbe Promise.
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    try {
      const res = await fetch(`${BASE_URL}/auth/refresh`, {
        method: "POST",
        credentials: "include", // das Refresh-Token liegt im httpOnly-Cookie, JS sieht es nie
      });
      if (!res.ok) return false;
      const data = (await res.json()) as { accessToken: string };
      auth.setAccessToken(data.accessToken);
      return true;
    } catch {
      return false; // Netzwerkfehler zählt wie "nicht erneuert"
    } finally {
      // Zwingend im finally: Bleibt das Promise nach einem Fehler stehen, bekäme jeder
      // spätere Aufruf für immer das alte, gescheiterte Ergebnis.
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}

// ── Nach dem Neuladen: Sitzung einmal über das Cookie wiederherstellen ───────
/**
 * true = angemeldet (Token da oder frisch geholt), false = nicht angemeldet.
 * Seiten, die eine Rolle prüfen, warten darauf, bevor sie entscheiden. Sonst sieht eine
 * Admin-Seite direkt nach F5 kurz "kein Token" und leitet fälschlich zum Login um:
 *
 *   const [ready, setReady] = useState(false);
 *   useEffect(() => { ensureSession().finally(() => setReady(true)); }, []);
 *   if (!ready) return <Spinner />;
 *
 * Mehrere Komponenten dürfen gleichzeitig rufen: tryRefresh() teilt das Promise.
 */
async function ensureSession(): Promise<boolean> {
  return auth.accessToken ? true : tryRefresh();
}

// ── request: Token, einmal Refresh, Fehlertext ──────────────────────────────
interface ApiOptions extends RequestInit {
  /** Body unverändert senden, keinen JSON-Content-Type setzen. */
  rawBody?: boolean;
}

function buildHeaders(token: string | null, init: HeadersInit | undefined, skipContentType: boolean): Headers {
  const headers = new Headers(init);
  if (!skipContentType) headers.set("Content-Type", "application/json");
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return headers;
}

async function request(path: string, options: ApiOptions = {}): Promise<Response> {
  const { rawBody, ...fetchOptions } = options;
  // Bei FormData KEINEN Content-Type setzen: Der Browser ergänzt selbst
  // `multipart/form-data; boundary=…`. Ein eigener Header ohne Boundary macht den Upload unlesbar.
  const skipContentType = rawBody === true || fetchOptions.body instanceof FormData;
  const send = (token: string | null) =>
    fetch(`${BASE_URL}${path}`, {
      ...fetchOptions,
      credentials: "include",
      // Header pro Versuch neu bauen: Der zweite Versuch braucht das NEUE Token.
      headers: buildHeaders(token, fetchOptions.headers, skipContentType),
    });

  let res = await send(auth.accessToken);

  if (res.status === 401) {
    const refreshed = await tryRefresh();
    if (!refreshed) {
      auth.logout();
      throw new Error("Session expired");
    }
    // Genau eine Wiederholung, keine Schleife: Kommt wieder 401, stimmt etwas
    // Grundsätzliches nicht, und endloses Erneuern würde es nur verdecken.
    // Achtung: Ein Body, der ein Stream ist, lässt sich nicht ein zweites Mal senden.
    res = await send(auth.accessToken);
  }

  if (!res.ok) {
    // Fehlerseiten sind nicht immer JSON (Proxy, 502): dann leeres Objekt statt Parse-Fehler.
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(body.message ?? `Request failed (${res.status})`);
  }
  return res;
}

async function fetchApi<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const res = await request(path, options);
  // Kein Inhalt: res.json() würde werfen.
  if (res.status === 204 || res.headers.get("content-length") === "0") return undefined as T;
  return res.json() as Promise<T>;
}

// ── Demo: Testserver auf localhost ──────────────────────────────────────────
import assert from "node:assert/strict";
import http from "node:http";

// Der Server kennt genau ein gültiges Access-Token. Jeder Refresh gibt ein neues aus und
// entwertet das vorige, wie ein Einmal-Token. `refreshAllowed` simuliert eine abgelaufene Sitzung.
const server = { generation: 1, refreshCalls: 0, refreshAllowed: true, lastContentType: "" };

const testServer = http.createServer((req, res) => {
  const json = (status: number, body?: unknown) => {
    const text = body === undefined ? "" : JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text) });
    res.end(text);
  };
  req.resume(); // Body verwerfen
  if (req.url === "/auth/refresh") {
    server.refreshCalls++;
    if (!server.refreshAllowed) return json(401, { message: "refresh token invalid" });
    server.generation++;
    // kleine Verzögerung, damit sich gleichzeitige Aufrufer wirklich überlappen
    return void setTimeout(() => json(200, { accessToken: `token-${server.generation}` }), 30);
  }
  if (req.headers.authorization !== `Bearer token-${server.generation}`) return json(401, { message: "expired" });
  server.lastContentType = req.headers["content-type"] ?? "";
  if (req.url === "/items") return json(200, [{ id: 1 }]);
  if (req.url === "/upload") return json(200, { ok: true });
  if (req.url === "/items/1" && req.method === "DELETE") return void res.writeHead(204).end();
  if (req.url === "/broken") return void res.writeHead(502, { "content-type": "text/html" }).end("<h1>Bad Gateway</h1>");
  return json(404, { message: "Not found" });
});

async function demo() {
  await new Promise<void>((resolve) => testServer.listen(0, "127.0.0.1", resolve));
  const { port } = testServer.address() as import("node:net").AddressInfo;
  BASE_URL = `http://127.0.0.1:${port}`;

  try {
    // 1. Gültiges Token: kein Refresh.
    auth.setAccessToken("token-1");
    assert.deepEqual(await fetchApi<{ id: number }[]>("/items"), [{ id: 1 }]);
    assert.equal(server.refreshCalls, 0);

    // 2. Token abgelaufen, drei Anfragen gleichzeitig: genau EIN Refresh, alle drei gelingen.
    auth.setAccessToken("token-stale");
    const results = await Promise.all([fetchApi("/items"), fetchApi("/items"), fetchApi("/items")]);
    assert.equal(results.length, 3);
    assert.equal(server.refreshCalls, 1);
    assert.equal(auth.accessToken, "token-2");

    // 3. 204 ohne Body → undefined statt Parse-Fehler.
    assert.equal(await fetchApi("/items/1", { method: "DELETE" }), undefined);

    // 4. JSON bekommt den Content-Type, FormData nicht (dort setzt fetch die Boundary selbst).
    await fetchApi("/upload", { method: "POST", body: JSON.stringify({ a: 1 }) });
    assert.equal(server.lastContentType, "application/json");
    const form = new FormData();
    form.append("file", new Blob(["x"]), "x.txt");
    await fetchApi("/upload", { method: "POST", body: form });
    assert.match(server.lastContentType, /^multipart\/form-data; boundary=/);

    // 5. Fehlertext aus dem JSON-Body; Fehler ohne JSON-Body bringt den Wrapper nicht zum Absturz.
    await assert.rejects(fetchApi("/nope"), /Not found/);
    await assert.rejects(fetchApi("/broken"), /Request failed \(502\)/);

    // 6. Refresh scheitert: ausgeloggt, Fehler. Auch hier nur ein Refresh für zwei Aufrufer,
    //    und danach ist die Sperre wieder frei (finally).
    auth.setAccessToken("token-stale");
    server.refreshAllowed = false;
    const failed = await Promise.allSettled([fetchApi("/items"), fetchApi("/items")]);
    assert.ok(failed.every((r) => r.status === "rejected" && /Session expired/.test(String(r.reason))));
    assert.equal(server.refreshCalls, 2);
    assert.equal(auth.accessToken, null);
    assert.equal(refreshPromise, null);

    // 7. "F5": Token weg, Cookie noch gültig. Zwei Seitenteile rufen ensureSession() gleichzeitig,
    //    es gibt genau einen Refresh. Mit Token ruft ensureSession() gar nicht erst den Server.
    server.refreshAllowed = true;
    auth.accessToken = null;
    const before = server.refreshCalls;
    assert.deepEqual(await Promise.all([ensureSession(), ensureSession()]), [true, true]);
    assert.equal(server.refreshCalls, before + 1);
    assert.equal(await ensureSession(), true);
    assert.equal(server.refreshCalls, before + 1);
    assert.deepEqual(await fetchApi("/items"), [{ id: 1 }]);
    // Abgelaufenes Cookie: false, aber kein Logout-Redirect (das entscheidet die Seite).
    server.refreshAllowed = false;
    auth.accessToken = null;
    assert.equal(await ensureSession(), false);

    console.log("alle Prüfungen bestanden (Refresh-Aufrufe insgesamt:", server.refreshCalls + ")");
  } finally {
    testServer.close();
  }
}

demo().catch((error) => { console.error(error); process.exitCode = 1; });
