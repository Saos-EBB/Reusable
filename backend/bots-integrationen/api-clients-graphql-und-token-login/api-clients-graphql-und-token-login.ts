/*
 * Schlanke API-Clients: GraphQL per fetch, Login-Token im Modul cachen
 *
 * Wozu:      Für zwei, drei Aufrufe gegen eine fremde API braucht man kein SDK. Ein GraphQL-Client ist eine
 *            Funktion um fetch; ein REST-Client mit Login holt sich das Token einmal und merkt es sich im Modul.
 * Ablauf:    1. GraphQL: Query und Variablen als JSON per POST senden, `data` zurückgeben, Fehler auswerten.
 *            2. REST: getToken() meldet sich beim ersten Gebrauch mit dem API-Key an und cached das Token.
 *            3. get(path, params) hängt den Bearer-Header an; bei 401 Token verwerfen und genau einmal neu anmelden.
 *            4. Der API-Key wird erst beim ersten Gebrauch aus der Umgebung gelesen (requireEnv).
 * Herkunft:  ReleaseWatcher: src/sources/anilist.ts, src/sources/tvdb.ts, src/core/env.ts
 * Braucht:   nichts außer Node (fetch ist eingebaut); geprüft mit Node 22.
 * Starten:   node api-clients-graphql-und-token-login.ts
 * Geprüft:   ja, am 2026-11-15 mit node api-clients-graphql-und-token-login.ts (gegen einen lokalen Attrappen-Server)
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import assert from "node:assert/strict";

// Wirft erst beim Aufruf, nicht beim Import. So laufen Programmteile, die diese API gar nicht
// brauchen (andere Kommandos, Tests), auch ohne gesetzten Schlüssel.
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

// Zeitlimit für JEDEN fetch: ohne Limit hält ein hängender Dienst den Aufrufer für immer fest.
const REQUEST_TIMEOUT_MS = 15_000;

// ---------- GraphQL ----------

interface GraphqlBody<T> {
  data?: T | null;
  errors?: Array<{ message: string }>;
}

export async function graphqlQuery<T>(
  endpoint: string,
  query: string,
  variables: Record<string, unknown>,
): Promise<T> {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    // Variablen nie in den Query-Text einbauen: getrennt schicken, der Server setzt sie typgeprüft ein.
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const body = (await response.json()) as GraphqlBody<T>;
  // GraphQL meldet Fehler im Body, nicht (nur) über den Status: Manche Server antworten mit 404
  // und trotzdem brauchbarem `data` ("nicht gefunden" = data mit null-Feld), andere mit 200 und
  // nur `errors`. Deshalb: Fehler ist, wenn kein `data` da ist.
  if (body.data == null) {
    const detail = body.errors?.map((e) => e.message).join("; ") ?? "no data";
    throw new Error(`GraphQL request failed: ${response.status} ${detail}`);
  }
  return body.data;
}

// ---------- REST mit Login-Token ----------

export function createTokenClient(baseUrl: string, apiKeyEnv: string) {
  // Ein Token pro Client (im Original eine Modulvariable). Gecacht wird das Promise, nicht der
  // String: starten zwei Aufrufe gleichzeitig, teilen sie sich denselben Login.
  let tokenPromise: Promise<string> | null = null;

  async function login(): Promise<string> {
    const response = await fetch(`${baseUrl}/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apikey: requireEnv(apiKeyEnv) }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Login failed: ${response.status}`);
    const body = (await response.json()) as { data: { token: string } };
    return body.data.token;
  }

  function getToken(): Promise<string> {
    if (!tokenPromise) {
      tokenPromise = login().catch((error) => {
        tokenPromise = null; // fehlgeschlagenen Login nicht cachen, sonst scheitert jeder spätere Aufruf
        throw error;
      });
    }
    return tokenPromise;
  }

  async function get<T>(path: string, params: Record<string, string> = {}): Promise<T> {
    const url = new URL(`${baseUrl}${path}`);
    url.search = new URLSearchParams(params).toString();
    // Das Original hatte keine Ablaufbehandlung: lief das Token ab, blieb jeder Aufruf bis zum
    // Neustart bei 401 hängen. Hier: bei 401 Token verwerfen und genau einmal neu versuchen.
    for (let attempt = 0; ; attempt++) {
      const token = await getToken();
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (response.status === 401 && attempt === 0) {
        tokenPromise = null;
        continue;
      }
      if (!response.ok) throw new Error(`Request failed: ${response.status} ${path}`);
      return (await response.json()) as T;
    }
  }

  return { get };
}

// ---------- Demo gegen einen lokalen Attrappen-Server ----------

async function main() {
  let logins = 0;
  let validToken = "";
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    const send = (status: number, payload: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    if (req.url === "/graphql") {
      if (body.variables.id === 1) return send(200, { data: { show: { title: "Demo", airingAt: 1_700_000_000 } } });
      if (body.variables.id === 2) return send(404, { data: { show: null }, errors: [{ message: "Not Found." }] });
      return send(400, { errors: [{ message: "Syntax Error" }] });
    }
    if (req.url === "/login") {
      if (body.apikey !== "demo-key") return send(401, {});
      validToken = `token-${++logins}`;
      return send(200, { data: { token: validToken } });
    }
    if (req.headers.authorization !== `Bearer ${validToken}`) return send(401, {});
    send(200, { data: { query: new URL(req.url!, "http://x").searchParams.get("query") } });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    type Show = { show: { title: string; airingAt: number } | null };
    const query = `query ($id: Int) { show(id: $id) { title airingAt } }`;

    const found = await graphqlQuery<Show>(`${base}/graphql`, query, { id: 1 });
    // Viele APIs liefern Unix-SEKUNDEN, Date erwartet Millisekunden.
    assert.equal(new Date(found.show!.airingAt * 1000).toISOString(), "2023-11-14T22:13:20.000Z");

    const missing = await graphqlQuery<Show>(`${base}/graphql`, query, { id: 2 });
    assert.equal(missing.show, null); // 404, aber mit data: kein Fehler

    await assert.rejects(graphqlQuery(`${base}/graphql`, "kaputt", { id: 3 }), /400 Syntax Error/);

    const client = createTokenClient(base, "DEMO_API_KEY");
    await assert.rejects(client.get("/search"), /Missing required environment variable/);
    process.env.DEMO_API_KEY = "demo-key";

    const [a, b] = await Promise.all([
      client.get<{ data: { query: string } }>("/search", { query: "eins" }),
      client.get<{ data: { query: string } }>("/search", { query: "zwei" }),
    ]);
    assert.deepEqual([a.data.query, b.data.query], ["eins", "zwei"]);
    assert.equal(logins, 1); // zwei parallele Aufrufe, ein Login

    validToken = "abgelaufen-auf-dem-server"; // Token läuft ab
    await client.get("/search", { query: "drei" });
    assert.equal(logins, 2); // 401 -> einmal neu angemeldet
    console.log("ok");
  } finally {
    server.close();
  }
}

main();
