/*
Server lädt vor, Client lädt nach: die frameworkfreien Teile

Wozu:      Eine öffentliche Seite soll schon mit Daten im HTML ankommen (Suchmaschinen, schneller erster
           Anblick), im Browser aber trotzdem frisch nachladen. Drei Entscheidungen dabei sind reine Logik
           und stehen hier ohne Next.js: "null statt Fehler" beim Server-Abruf, "nicht gefunden" gegen
           "Backend nicht erreichbar" abgrenzen, und den ersten Browser-Abruf überspringen, wenn der Server
           genau diese Abfrage schon geliefert hat. Die Next-Fassung liegt als .tsx daneben.
Ablauf:    1. `serverGet` fängt jeden Fehler ab und gibt null zurück. Die Seite rendert dann ohne Daten,
              der Browser versucht es selbst noch einmal.
           2. `resolveById` prüft die ID per Regex, bevor überhaupt eine Anfrage rausgeht.
           3. Kommt null zurück, klärt ein zweiter, billiger Abruf, ob das Backend lebt. Nur dann ist es ein 404.
           4. `FirstFetchGate` merkt sich, welche Abfrage der Server geliefert hat, und lässt genau einen
              identischen Abruf im Browser aus.
Herkunft:  eigenes Projekt (privat): frontend/lib/server-api.ts, frontend/app/(app)/shop/[id]/page.tsx,
           frontend/app/(app)/shop/ShopView.tsx
Braucht:   nichts (Node 22)
Starten:   node server-prefetch-client-refetch.ts
Geprüft:   ja, am 2026-11-15 mit node server-prefetch-client-refetch.ts (lokaler HTTP-Server auf 127.0.0.1) und tsc --noEmit --strict
*/
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

// null heißt: "keine Daten bekommen", egal ob 404, 500 oder Verbindung abgelehnt. Wer den Grund
// braucht, fragt gezielt nach (resolveById). So kann keine Server-Seite an einem Backend-Ausfall sterben.
export async function serverGet<T>(base: string, path: string, init?: RequestInit): Promise<T | null> {
  try {
    const res = await fetch(`${base}${path}`, init);
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

export type Resolved<T> =
  | { kind: "ok"; data: T }
  | { kind: "notFound" } // sicher 404: Fehlerseite zeigen
  | { kind: "unreachable" }; // Backend weg: Seite ohne Daten rendern, Browser lädt selbst

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function resolveById<T>(base: string, id: string, healthPath = "/health"): Promise<Resolved<T>> {
  // Unsinnige IDs (Scanner, Tippfehler) kosten so keine Backend-Anfrage und landen nicht im Pfad.
  if (!UUID.test(id)) return { kind: "notFound" };
  const data = await serverGet<T>(base, `/products/${id}`);
  if (data) return { kind: "ok", data };
  // Fallstrick: ohne diese Unterscheidung bekäme jede Produktseite während eines Backend-Neustarts
  // ein 404, und Suchmaschinen werfen Seiten mit 404 aus dem Index.
  const alive = (await serverGet(base, healthPath)) !== null;
  return alive ? { kind: "notFound" } : { kind: "unreachable" };
}

// Der Client-Effekt läuft nach dem Hydrieren sofort einmal. Hat der Server dieselbe Abfrage schon
// beantwortet, wäre das ein doppelter Abruf. Das Tor lässt genau diesen einen aus.
export class FirstFetchGate {
  private armed: boolean;
  private readonly initialQuery: string;

  constructor(hasInitialData: boolean, initialQuery: string) {
    this.armed = hasInitialData;
    this.initialQuery = initialQuery;
  }

  shouldFetch(query: string): boolean {
    const skip = this.armed && query === this.initialQuery;
    // Immer entschärfen: kommt der Nutzer später zur Startabfrage zurück, muss wieder geladen werden.
    this.armed = false;
    return !skip;
  }
}

// ---------------------------------------------------------------- Demo
const ID = "123e4567-e89b-12d3-a456-426614174000";
let hits = 0;
const server = createServer((req, res) => {
  hits++;
  const found = req.url === `/products/${ID}` || req.url === "/health";
  res.writeHead(found ? 200 : 404, { "content-type": "application/json" });
  res.end(found ? JSON.stringify({ id: ID, title: "Mütze" }) : "{}");
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

assert.deepEqual(await resolveById(base, ID), { kind: "ok", data: { id: ID, title: "Mütze" } });

hits = 0;
assert.deepEqual(await resolveById(base, "../admin"), { kind: "notFound" });
assert.equal(hits, 0, "ungültige ID löst keine Anfrage aus");

const other = "00000000-0000-0000-0000-000000000000";
assert.deepEqual(await resolveById(base, other), { kind: "notFound" });

await new Promise((done) => server.close(done));
assert.deepEqual(await resolveById(base, ID), { kind: "unreachable" }, "totes Backend ist kein 404");

const gate = new FirstFetchGate(true, "category=hats");
assert.equal(gate.shouldFetch("category=hats"), false, "Server hat das schon geliefert");
assert.equal(gate.shouldFetch("category=scarves"), true);
assert.equal(gate.shouldFetch("category=hats"), true, "Rückkehr zur Startabfrage lädt wieder");
assert.equal(new FirstFetchGate(false, "").shouldFetch(""), true, "ohne Server-Daten immer laden");
assert.equal(new FirstFetchGate(true, "a=1").shouldFetch("a=2"), true, "URL wich schon beim Start ab");

console.log("ok");
